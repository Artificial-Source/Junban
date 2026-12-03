//! Reusable in-process API-only owner runtime for CLI/MCP no-server fallback.
//!
//! Hosted `junban-server` keeps serving the React shell; this path binds loopback,
//! constructs the normal service stack once, and never serves frontend assets.

use std::{
    ffi::OsStr,
    io,
    net::SocketAddr,
    path::{Path, PathBuf},
};

use thiserror::Error;

use junban_storage::OpenError;

/// OS family used to resolve the default private profile directory.
///
/// All variants are retained so unit tests can exercise every host path on any
/// builder; production `default_profile_dir` only constructs the current target.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(dead_code)]
pub enum DataDirPlatform {
    /// Linux, BSD, and other non-macOS Unix hosts using XDG data dirs.
    Unix,
    MacOs,
    Windows,
}

/// Resolve the default profile directory from explicit environment inputs.
///
/// Prefer OS conventions without depending on process-global env mutation in tests:
/// - Unix: `$XDG_DATA_HOME/junban`, else `$HOME/.local/share/junban`
/// - macOS: `$HOME/Library/Application Support/Junban`
/// - Windows: `%LOCALAPPDATA%/ArtificialSource/Junban`, outside the NSIS install tree.
/// - Fallback when required environment data is missing: `./data`
#[must_use]
pub fn resolve_default_profile_dir(
    platform: DataDirPlatform,
    xdg_data_home: Option<&OsStr>,
    home: Option<&OsStr>,
    local_app_data: Option<&OsStr>,
) -> PathBuf {
    match platform {
        DataDirPlatform::Unix => {
            if let Some(xdg) = xdg_data_home.filter(|path| !path.is_empty()) {
                return PathBuf::from(xdg).join("junban");
            }
            if let Some(home) = home.filter(|path| !path.is_empty()) {
                return PathBuf::from(home).join(".local/share/junban");
            }
            PathBuf::from("data")
        }
        DataDirPlatform::MacOs => {
            if let Some(home) = home.filter(|path| !path.is_empty()) {
                return PathBuf::from(home).join("Library/Application Support/Junban");
            }
            PathBuf::from("data")
        }
        DataDirPlatform::Windows => {
            if let Some(local) = local_app_data.filter(|path| !path.is_empty()) {
                return PathBuf::from(local).join("ArtificialSource").join("Junban");
            }
            PathBuf::from("data")
        }
    }
}

/// Default private profile directory for the current host OS.
#[must_use]
pub fn default_profile_dir() -> PathBuf {
    #[cfg(windows)]
    {
        resolve_default_profile_dir(
            DataDirPlatform::Windows,
            None,
            None,
            std::env::var_os("LOCALAPPDATA").as_deref(),
        )
    }
    #[cfg(target_os = "macos")]
    {
        resolve_default_profile_dir(
            DataDirPlatform::MacOs,
            None,
            std::env::var_os("HOME").as_deref(),
            None,
        )
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        resolve_default_profile_dir(
            DataDirPlatform::Unix,
            std::env::var_os("XDG_DATA_HOME").as_deref(),
            std::env::var_os("HOME").as_deref(),
            None,
        )
    }
}

/// Failure starting a temporary API-only owner.
#[derive(Debug, Error)]
pub enum LocalApiOwnerError {
    #[error("profile is already owned by another Junban process")]
    AlreadyOwned,
    #[error("profile requires recovery before normal admission: {0}")]
    RecoveryRequired(String),
    #[error("could not prepare profile: {0}")]
    Io(#[from] io::Error),
    #[error("could not open database: {0}")]
    Database(String),
}

impl From<OpenError> for LocalApiOwnerError {
    fn from(error: OpenError) -> Self {
        match error {
            OpenError::AlreadyOwned => Self::AlreadyOwned,
            OpenError::Io(error) => Self::Io(error),
            OpenError::RecoveryRequired => {
                Self::RecoveryRequired("profile requires recovery before normal admission".into())
            }
            OpenError::Database(message) => Self::Database(message),
        }
    }
}

/// API-only facade for CLI and MCP; all lifecycle authority lives in HostedOwner.
pub struct LocalApiOwner {
    profile_dir: PathBuf,
    inner: crate::HostedOwner,
}

impl LocalApiOwner {
    pub async fn start(profile_dir: impl Into<PathBuf>) -> Result<Self, LocalApiOwnerError> {
        Self::start_with_lifetime(profile_dir, crate::OwnerLifetime::Shared).await
    }

    pub async fn start_with_lifetime(
        profile_dir: impl Into<PathBuf>,
        lifetime: crate::OwnerLifetime,
    ) -> Result<Self, LocalApiOwnerError> {
        let profile_dir = profile_dir.into();
        let config = crate::HostedConfig {
            profile_dir: profile_dir.clone(),
            bind: ([127, 0, 0, 1], 0).into(),
            additional_hosts: Vec::new(),
            web_dir: None,
            desktop: false,
            presenter: None,
        };
        let inner = crate::HostedOwner::start_inner(config, true, lifetime).await?;
        Ok(Self { profile_dir, inner })
    }
    #[must_use]
    pub fn owner_key_pin(&self) -> crate::OwnerKeyPin {
        self.inner.owner_key_pin
    }
    #[must_use]
    pub fn profile_dir(&self) -> &Path {
        &self.profile_dir
    }
    #[must_use]
    pub fn address(&self) -> SocketAddr {
        self.inner.address
    }
    #[must_use]
    pub fn instance_id(&self) -> &str {
        &self.inner.instance_id
    }
    #[must_use]
    pub fn base_url(&self) -> String {
        format!("http://{}", self.inner.address)
    }
    pub async fn shutdown(self) {
        if let Err(error) = self.inner.shutdown().await {
            tracing::warn!(%error, "API-only owner shutdown failed");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{DataDirPlatform, LocalApiOwner, resolve_default_profile_dir};
    use junban_storage::{OpenError, ProfileOwner};
    use std::ffi::OsStr;
    use std::fs;
    use std::path::PathBuf;
    use std::time::Duration;

    #[test]
    fn database_error_with_recovery_text_is_not_a_marker() {
        let error = super::LocalApiOwnerError::from(OpenError::Database(
            "unrelated recovery diagnostics".to_owned(),
        ));
        assert!(matches!(
            error,
            super::LocalApiOwnerError::Database(message)
                if message == "unrelated recovery diagnostics"
        ));
    }

    #[test]
    fn unix_prefers_xdg_data_home() {
        let path = resolve_default_profile_dir(
            DataDirPlatform::Unix,
            Some(OsStr::new("/custom/xdg")),
            Some(OsStr::new("/home/user")),
            None,
        );
        assert_eq!(path, PathBuf::from("/custom/xdg/junban"));
    }

    #[test]
    fn unix_falls_back_to_home_local_share() {
        let path = resolve_default_profile_dir(
            DataDirPlatform::Unix,
            None,
            Some(OsStr::new("/home/user")),
            None,
        );
        assert_eq!(path, PathBuf::from("/home/user/.local/share/junban"));
    }

    #[test]
    fn unix_ignores_empty_xdg_and_uses_home() {
        let path = resolve_default_profile_dir(
            DataDirPlatform::Unix,
            Some(OsStr::new("")),
            Some(OsStr::new("/home/user")),
            None,
        );
        assert_eq!(path, PathBuf::from("/home/user/.local/share/junban"));
    }

    #[test]
    fn unix_falls_back_to_relative_data_when_env_missing() {
        let path = resolve_default_profile_dir(DataDirPlatform::Unix, None, None, None);
        assert_eq!(path, PathBuf::from("data"));
    }

    #[test]
    fn macos_uses_application_support() {
        let path = resolve_default_profile_dir(
            DataDirPlatform::MacOs,
            Some(OsStr::new("/ignored/xdg")),
            Some(OsStr::new("/Users/ada")),
            None,
        );
        assert_eq!(
            path,
            PathBuf::from("/Users/ada/Library/Application Support/Junban")
        );
    }

    #[test]
    fn macos_falls_back_to_relative_data_when_home_missing() {
        let path = resolve_default_profile_dir(DataDirPlatform::MacOs, None, None, None);
        assert_eq!(path, PathBuf::from("data"));
    }

    #[test]
    fn windows_profile_is_outside_the_per_user_install_directory() {
        let local = PathBuf::from(r"C:\Users\ada\AppData\Local");
        let path = resolve_default_profile_dir(
            DataDirPlatform::Windows,
            None,
            None,
            Some(local.as_os_str()),
        );
        assert_eq!(path, local.join("ArtificialSource").join("Junban"));
        let install = local.join("Junban");
        assert!(!path.starts_with(&install) && !install.starts_with(&path));
    }

    #[test]
    fn windows_falls_back_to_relative_data_when_local_app_data_missing() {
        let path = resolve_default_profile_dir(DataDirPlatform::Windows, None, None, None);
        assert_eq!(path, PathBuf::from("data"));
    }

    #[tokio::test]
    async fn explicit_shutdown_cancels_ai_before_completion_and_retains_profile_lock() {
        let profile = std::env::temp_dir().join(format!(
            "junban-owner-explicit-cleanup-test-{}",
            uuid::Uuid::now_v7()
        ));
        let owner = LocalApiOwner::start(&profile).await.expect("start owner");
        let guard = owner
            .inner
            .normal
            .as_ref()
            .expect("state")
            .ai_runtime()
            .admit_run(junban_domain::AiRunId::new(), 1)
            .expect("admit held AI run");

        let shutdown = tokio::spawn(owner.shutdown());
        tokio::task::yield_now().await;
        assert!(!guard.is_live(), "AI cancellation must begin synchronously");
        assert!(!shutdown.is_finished(), "held AI guard must block cleanup");
        assert!(matches!(
            ProfileOwner::open(&profile),
            Err(OpenError::AlreadyOwned)
        ));

        drop(guard);
        tokio::time::timeout(Duration::from_secs(2), shutdown)
            .await
            .expect("shutdown released after guard drop")
            .expect("shutdown task");
        let reopened = ProfileOwner::open(&profile).expect("profile released after full drain");
        drop(reopened);
        fs::remove_dir_all(profile).expect("remove temp profile");
    }

    #[tokio::test]
    async fn drop_cleanup_retains_profile_lock_until_held_ai_guard_drops() {
        let profile = std::env::temp_dir().join(format!(
            "junban-owner-drop-cleanup-test-{}",
            uuid::Uuid::now_v7()
        ));
        let owner = LocalApiOwner::start(&profile).await.expect("start owner");
        let guard = owner
            .inner
            .normal
            .as_ref()
            .expect("state")
            .ai_runtime()
            .admit_run(junban_domain::AiRunId::new(), 1)
            .expect("admit held AI run");

        drop(owner);
        assert!(!guard.is_live(), "Drop must synchronously cancel AI");
        assert!(matches!(
            ProfileOwner::open(&profile),
            Err(OpenError::AlreadyOwned)
        ));
        drop(guard);

        let reopened = tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                match ProfileOwner::open(&profile) {
                    Ok(owner) => break owner,
                    Err(OpenError::AlreadyOwned) => tokio::task::yield_now().await,
                    Err(error) => panic!("unexpected profile reopen error: {error}"),
                }
            }
        })
        .await
        .expect("drop cleanup released after guard drop");
        drop(reopened);
        fs::remove_dir_all(profile).expect("remove temp profile");
    }

    #[tokio::test]
    async fn metadata_publication_failure_stops_runtime_and_releases_owner() {
        let profile = std::env::temp_dir().join(format!(
            "junban-owner-runtime-test-{}",
            uuid::Uuid::now_v7()
        ));
        fs::create_dir_all(&profile).expect("temp profile");
        fs::create_dir(profile.join(crate::RUNTIME_FILE))
            .expect("blocking runtime metadata directory");

        let error = match LocalApiOwner::start(&profile).await {
            Ok(owner) => {
                owner.shutdown().await;
                panic!("metadata publication must fail");
            }
            Err(error) => error,
        };
        assert!(error.to_string().contains("could not prepare profile"));

        fs::remove_dir(profile.join(crate::RUNTIME_FILE)).expect("remove blocking directory");
        let owner = ProfileOwner::open(&profile).expect("owner lock released after rollback");
        drop(owner);
        fs::remove_dir_all(profile).expect("remove temp profile");
    }
}
