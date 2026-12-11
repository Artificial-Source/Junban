//! One listener, discovery record and ordered shutdown for every in-process owner.
use std::{
    io,
    net::SocketAddr,
    path::{Path, PathBuf},
};

use crate::{
    DiagnosticSeverity, LocalApiOwnerError, NativeReminderPresenter, OwnerKeyPin, OwnerLifetime,
    OwnerTransport, RecoveryState, RuntimeMetadataFile, ServerState, api_only_router,
    load_or_create_token, recovery_router, router,
};
use junban_storage::{OpenError, ProfileOwner, RecoveryOwner};
use tokio::{net::TcpListener, task::JoinHandle};
use tokio_util::sync::CancellationToken;

pub struct HostedConfig {
    pub profile_dir: PathBuf,
    pub bind: SocketAddr,
    /// None selects API-only mode: no static files or recovery-only fallback.
    pub web_dir: Option<PathBuf>,
    pub additional_hosts: Vec<String>,
    /// Only a desktop caller receives a launch-scoped credential.
    pub desktop: bool,
    pub presenter: Option<Box<dyn NativeReminderPresenter>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OwnerMode {
    Normal,
    Recovery,
}

pub struct HostedOwner {
    pub address: SocketAddr,
    pub instance_id: String,
    pub mode: OwnerMode,
    desktop_session: Option<crate::DesktopSession>,
    terminal_restart: tokio::sync::watch::Receiver<bool>,
    pub owner_key_pin: OwnerKeyPin,
    pub(crate) normal: Option<ServerState>,
    stop: CancellationToken,
    joined: JoinHandle<io::Result<()>>,
}

enum Stack {
    Normal(ServerState, ProfileOwner),
    Recovery(RecoveryState),
}

impl HostedOwner {
    pub async fn start(config: HostedConfig) -> Result<Self, LocalApiOwnerError> {
        Self::start_inner(config, true, OwnerLifetime::Shared).await
    }

    /// Start core services without reconciling or modifying any installed plugins.
    /// The desktop shell uses this when it cannot establish installation trust.
    pub async fn start_without_plugins(config: HostedConfig) -> Result<Self, LocalApiOwnerError> {
        Self::start_inner(config, false, OwnerLifetime::Shared).await
    }

    pub(super) async fn start_inner(
        config: HostedConfig,
        plugins_allowed: bool,
        lifetime: OwnerLifetime,
    ) -> Result<Self, LocalApiOwnerError> {
        let HostedConfig {
            profile_dir,
            bind,
            web_dir,
            additional_hosts,
            desktop,
            presenter,
        } = config;
        if desktop && (!profile_dir.is_absolute() || !bind.ip().is_loopback() || web_dir.is_none())
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "desktop requires an absolute profile, loopback listener and web assets",
            )
            .into());
        }
        let cli_hosting = !additional_hosts.is_empty();
        let (profile_dir, web_dir, mut stack, transport) = tokio::task::spawn_blocking(move || {
            let access = if plugins_allowed {
                junban_storage::PluginAccess::Enabled
            } else {
                junban_storage::PluginAccess::Unavailable
            };
            let opened = ProfileOwner::open_for_owner(&profile_dir, desktop, access);
            let stack = match opened {
                Ok(owner) => {
                    let token = load_or_create_token(&profile_dir)?;
                    let state = ServerState::new(
                        owner.repository(),
                        token,
                        additional_hosts,
                        &profile_dir,
                    )?;
                    Stack::Normal(state, owner)
                }
                Err(error @ (OpenError::RecoveryRequired | OpenError::Database(_)))
                    if web_dir.is_some() =>
                {
                    tracing::error!(%error, "database unavailable; starting recovery-only server");
                    let owner = RecoveryOwner::open(&profile_dir)?;
                    let token = load_or_create_token(&profile_dir)?;
                    Stack::Recovery(RecoveryState::new(owner, token, additional_hosts)?)
                }
                Err(error) => return Err(LocalApiOwnerError::from(error)),
            };
            let web_dir = web_dir
                .map(|web| separate_web_root(&profile_dir, &web))
                .transpose()?;
            if desktop && matches!(stack, Stack::Normal(..)) {
                let entry = web_dir
                    .as_ref()
                    .expect("desktop has assets")
                    .join("index.html");
                if !entry.symlink_metadata()?.is_file() {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        "desktop index.html is not a regular file",
                    )
                    .into());
                }
            }
            Ok((profile_dir, web_dir, stack, OwnerTransport::generate()?))
        })
        .await
        .map_err(io::Error::other)??;
        let hosting = cli_hosting
            || match &stack {
                Stack::Normal(state, _) => {
                    state
                        .hosts
                        .read()
                        .expect("host policy poisoned")
                        .policy
                        .enabled
                }
                Stack::Recovery(state) => state.hosting_enabled,
            };
        let listener = match TcpListener::bind(bind).await {
            Err(error) if desktop && error.kind() == io::ErrorKind::AddrInUse && !hosting => {
                TcpListener::bind(SocketAddr::new(bind.ip(), 0)).await?
            }
            Err(error) if desktop && error.kind() == io::ErrorKind::AddrInUse => {
                return Err(io::Error::new(error.kind(), format!("Hosted access requires {bind}, but it is already in use. Free the port and retry.")).into());
            }
            result => result?,
        };
        let address = listener.local_addr()?;
        let mut hosts = vec![address.to_string()];
        if address.ip().is_loopback() {
            hosts.push(format!("localhost:{}", address.port()));
        }
        let stop = match &stack {
            Stack::Normal(state, _) => state.shutdown_token(),
            Stack::Recovery(_) => CancellationToken::new(),
        };
        let desktop_session = desktop.then(|| crate::DesktopSession::new(address, stop.clone()));
        let terminal_restart = match &stack {
            Stack::Normal(state, _) => state.maintenance(),
            Stack::Recovery(state) => state.maintenance(),
        }
        .restart_required_signal();
        match &mut stack {
            Stack::Normal(state, _) => {
                state.desktop_session = desktop_session.clone();
                state.plugins_allowed = plugins_allowed;
                if desktop && bind.port() != 0 && bind.port() != address.port() {
                    state.unavailable_hosting_port = Some(bind.port());
                }
                state.recover_ai_dispatches().await?;
            }
            Stack::Recovery(state) => state.desktop_session = desktop_session.clone(),
        }
        let hosted = web_dir.is_some();
        let (app, instance_id, normal, mode) = match &stack {
            Stack::Normal(state, _) => {
                state.add_cli_hosts(hosts).await;
                let app = match web_dir {
                    Some(web) => router(state.clone(), web),
                    None => api_only_router(state.clone()),
                };
                (
                    app,
                    state.instance_id().to_owned(),
                    Some(state.clone()),
                    OwnerMode::Normal,
                )
            }
            Stack::Recovery(state) => {
                state
                    .allowed_hosts
                    .write()
                    .expect("allowed hosts poisoned")
                    .extend(hosts);
                (
                    recovery_router(state.clone(), web_dir.expect("recovery has assets")),
                    state.instance_id().to_owned(),
                    None,
                    OwnerMode::Recovery,
                )
            }
        };
        let owner_key_pin = transport.pin();
        // Publication happens before starting any asynchronous participant. A failure
        // here simply drops the bound socket and stack; nothing can outlive the lock.
        // Keep the lock in the blocking job until publication finishes even if
        // the caller cancels start. Discarded output drops metadata before stack.
        let (metadata, stack, instance_id) = tokio::task::spawn_blocking(move || {
            let metadata = RuntimeMetadataFile::create(
                &profile_dir,
                address,
                &instance_id,
                owner_key_pin,
                lifetime,
            )?;
            Ok::<_, io::Error>((metadata, stack, instance_id))
        })
        .await
        .map_err(io::Error::other)??;
        let mut native = None;
        let mut automatic_backups = None;
        #[cfg(feature = "plugin-sdk")]
        let mut plugins = None;
        if let Stack::Normal(state, _) = &stack {
            assert!(state.start_reminder_coordinator());
            native = presenter.map(|presenter| {
                crate::native_reminders::start(state.clone(), presenter, stop.child_token())
            });
            // Daily backups run with the web server and desktop app. The API-only
            // owner exists only while the CLI or MCP borrows the profile.
            if hosted {
                automatic_backups = Some(crate::automatic_backups::start(
                    state.clone(),
                    stop.child_token(),
                    crate::automatic_backups::Timing::PRODUCTION,
                ));
            }
            #[cfg(feature = "plugin-sdk")]
            if hosted && plugins_allowed {
                plugins = Some(state.spawn_plugin_startup());
            }
            state.log_diagnostic(
                DiagnosticSeverity::Info,
                if hosted {
                    "server_starting"
                } else {
                    "api_owner_starting"
                },
                None,
                &format!("listening on {address}"),
            );
            if hosted {
                state.reclaim_allocator_at_runtime_quiescence();
            }
        }
        tracing::info!(%address, ?mode, "Junban server listening");
        let shutdown = stop.clone();
        // If the executor itself disappears during cleanup, keep discovery and
        // the OS lock rather than allow a new writer over unfinished work.
        let guard = DrainGuard(Some((stack, metadata)));
        let joined = tokio::spawn(async move {
            let mut guard = guard;
            let result = transport.serve(listener, app, shutdown.clone()).await;
            match &guard.0.as_ref().expect("live owner").0 {
                Stack::Normal(state, _owner) => {
                    state.begin_ai_shutdown();
                    shutdown.cancel();
                    state.wait_for_restore().await;
                    state.join_manual_backup().await;
                    // A disconnected admin request may still own its blocking write.
                    // Keep discovery and the profile lock through that publication.
                    drop(state.admin_writer.lock().await);
                    if hosted && !desktop {
                        // The standalone executable exits after its bounded drain.
                        state
                            .shutdown_ai_runtime(crate::AI_SHUTDOWN_DRAIN_DEADLINE)
                            .await;
                    } else {
                        // An in-process caller can keep running after shutdown returns.
                        while !state
                            .drain_ai_runtime(crate::AI_SHUTDOWN_DRAIN_DEADLINE)
                            .await
                        {
                            tracing::warn!("provider still draining; retaining profile ownership");
                        }
                    }
                    #[cfg(feature = "plugin-sdk")]
                    {
                        if let Some(startup) = plugins
                            && startup.await.is_err()
                        {
                            tracing::warn!("optional plugin startup task ended unexpectedly");
                        }
                        if state.shutdown_plugin_runtime().await.is_err() {
                            tracing::warn!("plugin graph did not shut down cleanly");
                        }
                    }
                    if let Some(participant) = automatic_backups {
                        participant.stop().await;
                    }
                    if let Some(participant) = native {
                        participant.stop().await;
                    }
                    state.stop_reminder_coordinator().await;
                    state.log_diagnostic(
                        DiagnosticSeverity::Info,
                        "server_stopped",
                        None,
                        "server event loop exited",
                    );
                }
                Stack::Recovery(state) => state.wait_for_restore().await,
            }
            let (stack, metadata) = guard.0.take().expect("live owner");
            drop(metadata);
            drop(stack);
            result
        });
        Ok(Self {
            address,
            instance_id,
            mode,
            desktop_session,
            terminal_restart,
            owner_key_pin,
            normal,
            stop,
            joined,
        })
    }

    /// Sticky after a restore worker finishes and this owner cannot resume,
    /// whether cutover succeeded or failed. Preflight errors do not signal.
    pub fn restart_required_signal(&self) -> tokio::sync::watch::Receiver<bool> {
        self.terminal_restart.clone()
    }

    /// The caller supplies the window identity and document origin read by Rust,
    /// never values from the IPC payload. The durable operator token stays private.
    pub fn bootstrap(&self, label: &str, origin: &str) -> Option<&str> {
        let session = self.desktop_session.as_ref()?;
        (!self.stop.is_cancelled()
            && (label == "main" || (label == "capture" && self.mode == OwnerMode::Normal))
            && origin == session.origin.as_ref())
        .then_some(&session.bearer)
    }

    fn desktop_state(&self) -> io::Result<(&ServerState, crate::maintenance::NormalAdmission<'_>)> {
        let state = self
            .normal
            .as_ref()
            .filter(|_| self.desktop_session.is_some() && !self.stop.is_cancelled())
            .ok_or_else(|| io::Error::other("no active desktop workspace"))?;
        let admission = state.maintenance().try_admit().ok_or_else(|| {
            io::Error::other("desktop workspace is in maintenance; restart after restore")
        })?;
        Ok((state, admission))
    }

    /// Read SQLite preferences without opening a renderer (e.g. login startup).
    pub async fn capture_shortcut(&self) -> io::Result<junban_domain::CaptureShortcut> {
        let (state, _admission) = self.desktop_state()?;
        Ok(state
            .service
            .get_settings()
            .await
            .map_err(io::Error::other)?
            .capture_shortcut)
    }

    /// The saved appearance choice, read before any renderer exists so a window can start in its colours.
    pub async fn appearance_theme(&self) -> io::Result<junban_domain::Theme> {
        let (state, _admission) = self.desktop_state()?;
        Ok(state
            .service
            .get_settings()
            .await
            .map_err(io::Error::other)?
            .appearance
            .theme)
    }

    /// Change only after successfully registering the new system binding.
    pub async fn set_capture_shortcut(&self, enabled: bool, accelerator: String) -> io::Result<()> {
        let patch = junban_domain::SettingsPatch {
            capture_shortcut: Some(junban_domain::CaptureShortcut {
                enabled,
                accelerator,
            }),
            ..Default::default()
        };
        let (state, _admission) = self.desktop_state()?;
        state
            .service
            .patch_settings(junban_domain::OperationId::new(), patch)
            .await
            .map_err(io::Error::other)?;
        Ok(())
    }

    /// Invoked only by the native Copy action. Never return the secret through IPC.
    pub fn copy_access_token(&self, write: impl FnOnce(&str) -> io::Result<()>) -> io::Result<()> {
        let (state, _admission) = self.desktop_state()?;
        write(&state.current_token())
    }

    /// Rotate the durable operator credential without returning it to the renderer.
    pub async fn rotate_access_token(&self) -> io::Result<()> {
        let (state, _admission) = self.desktop_state()?;
        state
            .rotate_token(
                crate::RotationAuthority::Fresh(state.current_token()),
                junban_domain::OperationId::new(),
            )
            .await
            .map_err(io::Error::other)?;
        Ok(())
    }

    pub fn request_shutdown(&self) {
        if let Some(state) = &self.normal {
            state.begin_ai_shutdown();
        }
        self.stop.cancel();
    }

    /// Cancellation-safe: cancelling this wait does not abort teardown.
    pub async fn wait(&mut self) -> io::Result<()> {
        let result = (&mut self.joined).await.map_err(io::Error::other)?;
        self.normal.take();
        self.desktop_session.take();
        result
    }
    pub async fn shutdown(mut self) -> io::Result<()> {
        self.request_shutdown();
        self.wait().await
    }
}

impl Drop for HostedOwner {
    fn drop(&mut self) {
        self.request_shutdown();
    }
}

struct DrainGuard(Option<(Stack, RuntimeMetadataFile)>);
impl Drop for DrainGuard {
    fn drop(&mut self) {
        if let Some(live) = self.0.take() {
            std::mem::forget(live);
        }
    }
}

fn separate_web_root(data: &Path, web: &Path) -> io::Result<PathBuf> {
    let data = data.canonicalize()?;
    let web = web.canonicalize()?;
    if data.starts_with(&web) || web.starts_with(&data) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "data-dir and web-dir must not overlap",
        ));
    }
    Ok(web)
}

#[cfg(test)]
mod tests;
