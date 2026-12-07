use std::{
    io,
    net::SocketAddr,
    path::{Path, PathBuf},
};

use clap::Parser;
use junban_server::{
    DiagnosticSeverity, OwnerTransport, RecoveryState, RuntimeMetadataFile, ServerState,
    default_profile_dir, load_or_create_token, recovery_router, router,
};
use junban_storage::{OpenError, ProfileOwner, RecoveryOwner};

#[derive(Debug, Parser)]
#[command(name = "junban-server", version, about = "Junban hosted task server")]
struct Config {
    /// Address to listen on. Loopback is the secure default.
    #[arg(long, default_value = "127.0.0.1:4219")]
    bind: SocketAddr,
    /// Private profile directory containing SQLite, token, lock, and runtime metadata.
    #[arg(long)]
    data_dir: Option<PathBuf>,
    /// Directory containing the built React application.
    #[arg(long, default_value = "dist")]
    web_dir: PathBuf,
    /// Additional exact raw Host header value to permit (repeatable, including port).
    #[arg(long = "host")]
    additional_hosts: Vec<String>,
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(feature = "plugin-sdk")]
    std::hint::black_box(junban_plugin_sdk::product_linkage_authority());

    tracing_subscriber::fmt()
        .with_target(false)
        .compact()
        .init();
    let mut config = Config::parse();
    let data_dir = config.data_dir.clone().unwrap_or_else(default_profile_dir);
    let owner = match ProfileOwner::open(&data_dir) {
        Ok(owner) => owner,
        Err(OpenError::RecoveryRequired) => {
            let recovery_owner = RecoveryOwner::open(&data_dir)?;
            config.web_dir = separate_web_root(&data_dir, &config.web_dir)?;
            tracing::error!("durable recovery marker present; starting recovery-only server");
            return run_recovery_server(&config, &data_dir, recovery_owner).await;
        }
        Err(OpenError::Database(error)) => {
            let recovery_owner = RecoveryOwner::open(&data_dir)?;
            config.web_dir = separate_web_root(&data_dir, &config.web_dir)?;
            tracing::error!(%error, "database unavailable; starting recovery-only server");
            return run_recovery_server(&config, &data_dir, recovery_owner).await;
        }
        Err(error) => return Err(error.into()),
    };
    config.web_dir = separate_web_root(&data_dir, &config.web_dir)?;
    let token = load_or_create_token(&data_dir)?;
    // Recover consumed AI dispatch authority before opening any normal listener.
    let state = ServerState::new(
        owner.repository(),
        token,
        config.additional_hosts,
        &data_dir,
    )?;
    let transport = OwnerTransport::generate()?;
    state.recover_ai_dispatches().await?;

    let listener = tokio::net::TcpListener::bind(config.bind).await?;
    let address = listener.local_addr()?;
    let mut listener_hosts = vec![address.to_string()];
    if address.ip().is_loopback() {
        listener_hosts.push(format!("localhost:{}", address.port()));
    }
    state.add_cli_hosts(listener_hosts).await;
    let instance_id = state.instance_id().to_owned();
    let shutdown = state.shutdown_token();
    // Exactly one process-global reminder coordinator; not started by router tests.
    assert!(
        state.start_reminder_coordinator(),
        "new production state must start exactly one reminder coordinator"
    );
    state.log_diagnostic(
        DiagnosticSeverity::Info,
        "server_starting",
        None,
        &format!("listening on {address}"),
    );
    let app = router(state.clone(), config.web_dir);

    tracing::info!(%address, "Junban server listening");
    // Publish discovery metadata only after the listener is bound and the stack is ready.
    let runtime_metadata =
        match RuntimeMetadataFile::create(&data_dir, address, &instance_id, transport.pin()) {
            Ok(metadata) => metadata,
            Err(error) => {
                // Rollback revokes provider work before general shutdown and profile release.
                state.begin_ai_shutdown();
                shutdown.cancel();
                state
                    .shutdown_ai_runtime(junban_server::AI_SHUTDOWN_DRAIN_DEADLINE)
                    .await;
                #[cfg(feature = "plugin-sdk")]
                state.shutdown_plugin_runtime().await;
                state.stop_reminder_coordinator().await;
                drop(owner);
                return Err(error.into());
            }
        };
    #[cfg(feature = "plugin-sdk")]
    let plugin_startup = state.spawn_plugin_startup();
    // Router, background owners, and discovery metadata are fully composed. Reclaim
    // free startup arena pages once before request admission; never from a hot path.
    state.reclaim_allocator_at_runtime_quiescence();
    let serve = transport.serve(listener, app, shutdown.clone());
    tokio::pin!(serve);
    let serve_result = tokio::select! {
        result = &mut serve => result,
        () = shutdown_signal() => {
            state.log_diagnostic(
                DiagnosticSeverity::Info,
                "server_stopping",
                None,
                "graceful shutdown signal received",
            );
            state.begin_ai_shutdown();
            shutdown.cancel();
            serve.await
        }
    };
    // Idempotent if graceful shutdown already began; covers serve errors before
    // general cancellation as well.
    state.begin_ai_shutdown();
    shutdown.cancel();
    state.wait_for_restore().await;
    state.log_diagnostic(
        DiagnosticSeverity::Info,
        "server_stopped",
        None,
        "server event loop exited",
    );
    // AI cancel/drain/drop before reminder join and profile lock release.
    state
        .shutdown_ai_runtime(junban_server::AI_SHUTDOWN_DRAIN_DEADLINE)
        .await;
    #[cfg(feature = "plugin-sdk")]
    {
        if plugin_startup.await.is_err() {
            tracing::warn!("optional plugin startup task ended unexpectedly");
        }
        state.shutdown_plugin_runtime().await;
    }
    state.stop_reminder_coordinator().await;
    drop(runtime_metadata);
    drop(owner);
    serve_result?;
    Ok(())
}

async fn run_recovery_server(
    config: &Config,
    data_dir: &Path,
    owner: RecoveryOwner,
) -> Result<(), Box<dyn std::error::Error>> {
    let token = load_or_create_token(data_dir)?;
    let listener = tokio::net::TcpListener::bind(config.bind).await?;
    let address = listener.local_addr()?;
    let mut allowed_hosts = config.additional_hosts.clone();
    allowed_hosts.push(address.to_string());
    if address.ip().is_loopback() {
        allowed_hosts.push(format!("localhost:{}", address.port()));
    }
    let state = RecoveryState::new(owner, token, allowed_hosts)?;
    let instance_id = state.instance_id().to_owned();
    let app = recovery_router(state.clone(), config.web_dir.clone());

    tracing::warn!(%address, "Junban recovery-only server listening");
    let transport = OwnerTransport::generate()?;
    let runtime_metadata =
        RuntimeMetadataFile::create(data_dir, address, &instance_id, transport.pin())?;
    let shutdown = tokio_util::sync::CancellationToken::new();
    let serve = transport.serve(listener, app, shutdown.clone());
    tokio::pin!(serve);
    let serve_result = tokio::select! {
        result = &mut serve => result,
        () = shutdown_signal() => {
            shutdown.cancel();
            serve.await
        }
    };
    state.wait_for_restore().await;
    drop(runtime_metadata);
    serve_result?;
    Ok(())
}

fn separate_web_root(data_dir: &Path, web_dir: &Path) -> io::Result<PathBuf> {
    let data_dir = data_dir.canonicalize()?;
    let web_dir = web_dir.canonicalize()?;
    if data_dir.starts_with(&web_dir) || web_dir.starts_with(&data_dir) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "data-dir and web-dir must not overlap",
        ));
    }
    Ok(web_dir)
}

async fn shutdown_signal() {
    let ctrl_c = async {
        if let Err(error) = tokio::signal::ctrl_c().await {
            tracing::error!(%error, "could not install Ctrl-C handler");
        }
    };

    #[cfg(unix)]
    {
        let mut sigterm =
            match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
                Ok(signal) => signal,
                Err(error) => {
                    tracing::error!(%error, "could not install SIGTERM handler");
                    ctrl_c.await;
                    return;
                }
            };

        tokio::select! {
            () = ctrl_c => {}
            _ = sigterm.recv() => {}
        }
    }

    #[cfg(windows)]
    {
        let mut ctrl_break = match tokio::signal::windows::ctrl_break() {
            Ok(signal) => signal,
            Err(error) => {
                tracing::error!(%error, "could not install Ctrl-Break handler");
                ctrl_c.await;
                return;
            }
        };

        tokio::select! {
            () = ctrl_c => {}
            _ = ctrl_break.recv() => {}
        }
    }

    #[cfg(all(not(unix), not(windows)))]
    {
        ctrl_c.await;
    }
}
