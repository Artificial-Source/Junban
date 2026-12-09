//! Hosted entry point: bind the shared owner and drain it on process shutdown.
//! Desktop and automation reuse the library rather than spawning this binary.

use clap::Parser;
use junban_server::{HostedConfig, HostedOwner, default_profile_dir};
use std::{net::SocketAddr, path::PathBuf};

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
    let config = Config::parse();
    let mut owner = HostedOwner::start(HostedConfig {
        profile_dir: config.data_dir.unwrap_or_else(default_profile_dir),
        bind: config.bind,
        web_dir: Some(config.web_dir),
        additional_hosts: config.additional_hosts,
        desktop: false,
        presenter: None,
    })
    .await?;
    tokio::select! {
        result = owner.wait() => result?,
        () = shutdown_signal() => owner.shutdown().await?,
    }
    Ok(())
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
