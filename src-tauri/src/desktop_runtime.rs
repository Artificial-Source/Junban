use crate::desktop_runtime_config::{
    load_or_create_config, replace_config_port, DesktopRuntimeLaunchConfig, DesktopRuntimePaths,
};
use crate::desktop_sidecar::{
    launch_spec, verify_desktop_artifact, DesktopRuntimeError, DesktopSidecarManager,
    DESKTOP_SERVER_PROTOCOL_VERSION,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, WebviewWindow};

const MAIN_WINDOW_LABEL: &str = "main";
const QUICK_CAPTURE_WINDOW_LABEL: &str = "quick-capture";
const PRE_CUTOVER_BACKUP: &str = "backups/desktop-authority-v1/junban.db.pre-cutover.db";
const SERVER_DATABASE: &str = "server/junban.db";
const SERVER_DATABASE_RECOVERY_TEMP: &str = "server/junban.db.explicit-recovery.tmp";
const SERVER_DATABASE_WAL: &str = "server/junban.db-wal";
const SERVER_DATABASE_SHM: &str = "server/junban.db-shm";
const EXPLICIT_RECOVERY_ARCHIVE_DIRECTORY: &str = "backups/desktop-authority-v1/explicit-recovery";
const AUTHORITY_MARKER: &str = "server/storage-authority.json";
const AUTHORITY_MARKER_MAX_BYTES: u64 = 16 * 1024;
const DATABASE_MAX_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const SQLITE_HEADER: &[u8; 16] = b"SQLite format 3\0";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RecoveryAuthorityMarker {
    format: String,
    version: u8,
    protocol: u8,
    created_by_build_version: String,
    source: String,
    source_sha256: Option<String>,
    backup: Option<String>,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopRuntimeConfigResponse {
    protocol: u8,
    build_version: String,
    port: u16,
    api_base: String,
    api_token: String,
    log_location: String,
}

pub(crate) struct DesktopRuntimeState {
    manager: Arc<DesktopSidecarManager>,
}

impl Default for DesktopRuntimeState {
    fn default() -> Self {
        Self {
            manager: Arc::new(DesktopSidecarManager::default()),
        }
    }
}

fn require_main_window(window: &WebviewWindow) -> Result<(), DesktopRuntimeError> {
    if window.label() != MAIN_WINDOW_LABEL {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_RUNTIME_FORBIDDEN",
            "Only the main application renderer may mutate desktop runtime state",
        ));
    }
    Ok(())
}

fn runtime_config_window_allowed(label: &str) -> bool {
    label == MAIN_WINDOW_LABEL || label == QUICK_CAPTURE_WINDOW_LABEL
}

fn require_runtime_config_window(window: &WebviewWindow) -> Result<(), DesktopRuntimeError> {
    if !runtime_config_window_allowed(window.label()) {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_RUNTIME_FORBIDDEN",
            "Only a trusted application renderer may access desktop server credentials",
        ));
    }
    Ok(())
}

fn paths_for_app(app: &AppHandle) -> Result<DesktopRuntimePaths, DesktopRuntimeError> {
    let app_data = app.path().app_data_dir().map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_APP_DATA_UNAVAILABLE",
            "The desktop application data directory is unavailable",
        )
    })?;
    Ok(DesktopRuntimePaths::new(&app_data))
}

fn response(config: &DesktopRuntimeLaunchConfig) -> DesktopRuntimeConfigResponse {
    DesktopRuntimeConfigResponse {
        protocol: DESKTOP_SERVER_PROTOCOL_VERSION,
        build_version: env!("CARGO_PKG_VERSION").into(),
        port: config.port,
        api_base: format!("http://127.0.0.1:{}/api", config.port),
        api_token: config.api_token.clone(),
        log_location: "AppData/desktop-runtime/logs/sidecar.log".into(),
    }
}

impl DesktopRuntimeState {
    fn start_with_config(
        &self,
        app: &AppHandle,
        paths: DesktopRuntimePaths,
        config: DesktopRuntimeLaunchConfig,
    ) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
        // Tauri development renderers never invoke this command because their
        // VITE_TAURI_DEV gate stays on the isolated source Hono profile. A
        // packaged debug bundle is still a real artifact and must use the
        // verified server authority rather than sql.js fallback.
        let artifact = verify_desktop_artifact(app)?;
        let spec = launch_spec(app, artifact, config.clone(), paths)?;
        self.manager.ensure_started(spec)?;
        Ok(response(&config))
    }

    pub(crate) fn runtime_config(
        &self,
        app: &AppHandle,
    ) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
        let paths = paths_for_app(app)?;
        let config = load_or_create_config(&paths).map_err(DesktopRuntimeError::from)?;
        self.start_with_config(app, paths, config)
    }

    pub(crate) fn retry(
        &self,
        app: &AppHandle,
    ) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
        self.runtime_config(app)
    }

    pub(crate) fn set_port(
        &self,
        app: &AppHandle,
        port: u16,
    ) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
        self.manager.stop()?;
        let paths = paths_for_app(app)?;
        let config = replace_config_port(&paths, port).map_err(DesktopRuntimeError::from)?;
        self.start_with_config(app, paths, config)
    }

    pub(crate) fn stop(&self) -> Result<(), DesktopRuntimeError> {
        self.manager.stop()
    }
}

#[cfg(not(windows))]
fn atomic_replace(source: &Path, destination: &Path) -> Result<(), DesktopRuntimeError> {
    fs::rename(source, destination).map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_FAILED",
            "The explicit recovery image could not be published",
        )
    })
}

#[cfg(windows)]
fn atomic_replace(source: &Path, destination: &Path) -> Result<(), DesktopRuntimeError> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };
    let source: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
    let destination: Vec<u16> = destination
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    // SAFETY: both fixed AppData paths are live, NUL-terminated UTF-16 buffers.
    let moved = unsafe {
        MoveFileExW(
            source.as_ptr(),
            destination.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if moved == 0 {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_FAILED",
            "The explicit recovery image could not be published",
        ));
    }
    Ok(())
}

#[cfg(unix)]
fn sync_directory(path: &Path) -> Result<(), DesktopRuntimeError> {
    File::open(path)
        .and_then(|directory| directory.sync_all())
        .map_err(|_| {
            DesktopRuntimeError::new(
                "DESKTOP_RECOVERY_FAILED",
                "The explicit recovery namespace could not be synchronized",
            )
        })
}

#[cfg(not(unix))]
fn sync_directory(_path: &Path) -> Result<(), DesktopRuntimeError> {
    Ok(())
}

fn verified_backup_checksum(legacy: &Path, backup: &Path) -> Result<(), DesktopRuntimeError> {
    let marker_path = legacy.join(AUTHORITY_MARKER);
    let marker_metadata = fs::symlink_metadata(&marker_path).map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_AUTHORITY_INVALID",
            "The desktop storage authority marker is unavailable",
        )
    })?;
    if !marker_metadata.is_file()
        || marker_metadata.file_type().is_symlink()
        || marker_metadata.len() > AUTHORITY_MARKER_MAX_BYTES
    {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_AUTHORITY_INVALID",
            "The desktop storage authority marker is invalid",
        ));
    }
    let marker: RecoveryAuthorityMarker =
        serde_json::from_slice(&fs::read(&marker_path).map_err(|_| {
            DesktopRuntimeError::new(
                "DESKTOP_RECOVERY_AUTHORITY_INVALID",
                "The desktop storage authority marker could not be read",
            )
        })?)
        .map_err(|_| {
            DesktopRuntimeError::new(
                "DESKTOP_RECOVERY_AUTHORITY_INVALID",
                "The desktop storage authority marker could not be parsed",
            )
        })?;
    if marker.format != "junban-desktop-storage-authority"
        || marker.version != 1
        || marker.protocol != DESKTOP_SERVER_PROTOCOL_VERSION
        || marker.created_by_build_version.is_empty()
        || !["legacy-final", "legacy-temp", "legacy-backup"].contains(&marker.source.as_str())
        || marker.backup.as_deref() != Some("junban.db.pre-cutover.db")
        || !marker.source_sha256.as_deref().is_some_and(|value| {
            value.len() == 64
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
        })
    {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_AUTHORITY_INVALID",
            "The desktop storage authority marker does not authorize this backup",
        ));
    }
    let backup_metadata = fs::symlink_metadata(backup).map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_BACKUP_INVALID",
            "The retained pre-cutover backup could not be inspected",
        )
    })?;
    if !backup_metadata.is_file()
        || backup_metadata.file_type().is_symlink()
        || backup_metadata.len() > DATABASE_MAX_BYTES
        || backup_metadata.len() < SQLITE_HEADER.len() as u64
    {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_BACKUP_INVALID",
            "The retained pre-cutover backup is not a bounded plain SQLite image",
        ));
    }
    let mut file = File::open(backup).map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_BACKUP_INVALID",
            "The retained pre-cutover backup could not be read",
        )
    })?;
    let mut header = [0_u8; 16];
    file.read_exact(&mut header).map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_BACKUP_INVALID",
            "The retained pre-cutover backup header could not be verified",
        )
    })?;
    if &header != SQLITE_HEADER {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_BACKUP_INVALID",
            "The retained pre-cutover backup is not a SQLite image",
        ));
    }
    let mut hash = Sha256::new();
    hash.update(header);
    let mut buffer = [0_u8; 1024 * 1024];
    loop {
        let count = file.read(&mut buffer).map_err(|_| {
            DesktopRuntimeError::new(
                "DESKTOP_RECOVERY_BACKUP_INVALID",
                "The retained pre-cutover backup could not be verified",
            )
        })?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    let actual = format!("{:x}", hash.finalize());
    if marker.source_sha256.as_deref() != Some(actual.as_str()) {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_BACKUP_INVALID",
            "The retained pre-cutover backup failed integrity verification",
        ));
    }
    Ok(())
}

fn archive_current_database(
    legacy: &Path,
) -> Result<Option<std::path::PathBuf>, DesktopRuntimeError> {
    let sources = [
        (legacy.join(SERVER_DATABASE), "junban.db"),
        (legacy.join(SERVER_DATABASE_WAL), "junban.db-wal"),
        (legacy.join(SERVER_DATABASE_SHM), "junban.db-shm"),
    ];
    let mut present = Vec::new();
    for (source, name) in sources {
        match fs::symlink_metadata(&source) {
            Ok(metadata)
                if metadata.is_file()
                    && !metadata.file_type().is_symlink()
                    && metadata.len() <= DATABASE_MAX_BYTES =>
            {
                present.push((source, name));
            }
            Ok(_) => {
                return Err(DesktopRuntimeError::new(
                    "DESKTOP_RECOVERY_CURRENT_DATABASE_INVALID",
                    "The current desktop database contains an unsafe or oversized artifact",
                ));
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => {
                return Err(DesktopRuntimeError::new(
                    "DESKTOP_RECOVERY_CURRENT_DATABASE_INVALID",
                    "The current desktop database could not be inspected",
                ));
            }
        }
    }
    if present.is_empty() {
        return Ok(None);
    }

    let archive_root = legacy.join(EXPLICIT_RECOVERY_ARCHIVE_DIRECTORY);
    fs::create_dir_all(&archive_root).map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_ARCHIVE_FAILED",
            "The post-cutover recovery archive directory could not be created",
        )
    })?;
    let archive_metadata = fs::symlink_metadata(&archive_root).map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_ARCHIVE_FAILED",
            "The post-cutover recovery archive directory could not be inspected",
        )
    })?;
    if !archive_metadata.is_dir() || archive_metadata.file_type().is_symlink() {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_ARCHIVE_FAILED",
            "The post-cutover recovery archive directory is unsafe",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&archive_root, fs::Permissions::from_mode(0o700)).map_err(|_| {
            DesktopRuntimeError::new(
                "DESKTOP_RECOVERY_ARCHIVE_FAILED",
                "The post-cutover recovery archive permissions could not be restricted",
            )
        })?;
    }
    sync_directory(archive_root.parent().unwrap_or(&archive_root))?;

    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let mut archive = None;
    for suffix in 0_u8..10 {
        let candidate = archive_root.join(format!("{timestamp}-{suffix}"));
        match fs::create_dir(&candidate) {
            Ok(()) => {
                archive = Some(candidate);
                break;
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => {
                return Err(DesktopRuntimeError::new(
                    "DESKTOP_RECOVERY_ARCHIVE_FAILED",
                    "The post-cutover recovery archive could not be created",
                ));
            }
        }
    }
    let archive = archive.ok_or_else(|| {
        DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_ARCHIVE_FAILED",
            "A unique post-cutover recovery archive could not be allocated",
        )
    })?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&archive, fs::Permissions::from_mode(0o700)).map_err(|_| {
            DesktopRuntimeError::new(
                "DESKTOP_RECOVERY_ARCHIVE_FAILED",
                "The post-cutover recovery archive permissions could not be restricted",
            )
        })?;
    }

    for (source, name) in present {
        let destination = archive.join(name);
        fs::copy(&source, &destination).map_err(|_| {
            DesktopRuntimeError::new(
                "DESKTOP_RECOVERY_ARCHIVE_FAILED",
                "A current desktop database artifact could not be archived",
            )
        })?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&destination, fs::Permissions::from_mode(0o600)).map_err(|_| {
                DesktopRuntimeError::new(
                    "DESKTOP_RECOVERY_ARCHIVE_FAILED",
                    "A recovery archive artifact permission could not be restricted",
                )
            })?;
        }
        File::open(&destination)
            .and_then(|file| file.sync_all())
            .map_err(|_| {
                DesktopRuntimeError::new(
                    "DESKTOP_RECOVERY_ARCHIVE_FAILED",
                    "A recovery archive artifact could not be synchronized",
                )
            })?;
    }
    sync_directory(&archive)?;
    sync_directory(&archive_root)?;
    Ok(Some(archive))
}

fn restore_server_wal_sidecars(
    legacy: &Path,
    archive: Option<&Path>,
) -> Result<(), DesktopRuntimeError> {
    let Some(archive) = archive else {
        return Ok(());
    };
    for relative in [SERVER_DATABASE_WAL, SERVER_DATABASE_SHM] {
        let name = Path::new(relative)
            .file_name()
            .expect("fixed SQLite sidecar name");
        let source = archive.join(name);
        if source.exists() {
            let destination = legacy.join(relative);
            fs::copy(&source, &destination).map_err(|_| {
                DesktopRuntimeError::new(
                    "DESKTOP_RECOVERY_ROLLBACK_FAILED",
                    "A post-cutover SQLite sidecar could not be restored after recovery failed",
                )
            })?;
            File::open(&destination)
                .and_then(|file| file.sync_all())
                .map_err(|_| {
                    DesktopRuntimeError::new(
                        "DESKTOP_RECOVERY_ROLLBACK_FAILED",
                        "A restored post-cutover SQLite sidecar could not be synchronized",
                    )
                })?;
        }
    }
    sync_directory(&legacy.join("server"))
}

fn remove_server_wal_sidecars(legacy: &Path) -> Result<(), DesktopRuntimeError> {
    for relative in [SERVER_DATABASE_WAL, SERVER_DATABASE_SHM] {
        let artifact = legacy.join(relative);
        match fs::remove_file(&artifact) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => {
                return Err(DesktopRuntimeError::new(
                    "DESKTOP_RECOVERY_FAILED",
                    "A post-cutover SQLite sidecar could not be removed",
                ));
            }
        }
    }
    sync_directory(&legacy.join("server"))
}

fn require_plain_directory(path: &Path) -> Result<(), DesktopRuntimeError> {
    let metadata = fs::symlink_metadata(path).map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_PATH_INVALID",
            "A desktop recovery directory is unavailable",
        )
    })?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_PATH_INVALID",
            "A desktop recovery directory is unsafe",
        ));
    }
    Ok(())
}

fn restore_pre_cutover_backup(app: &AppHandle) -> Result<(), DesktopRuntimeError> {
    let app_data = app.path().app_data_dir().map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_APP_DATA_UNAVAILABLE",
            "The desktop application data directory is unavailable",
        )
    })?;
    let legacy = app_data.join("ASF Junban");
    let backup = legacy.join(PRE_CUTOVER_BACKUP);
    let destination = legacy.join(SERVER_DATABASE);
    for directory in [
        legacy.clone(),
        legacy.join("backups"),
        legacy.join("backups/desktop-authority-v1"),
        legacy.join("server"),
    ] {
        require_plain_directory(&directory)?;
    }
    let temporary = legacy.join(SERVER_DATABASE_RECOVERY_TEMP);
    let backup_metadata = fs::symlink_metadata(&backup).map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_BACKUP_MISSING",
            "No verified pre-cutover desktop storage backup is available",
        )
    })?;
    if !backup_metadata.is_file() || backup_metadata.file_type().is_symlink() {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_BACKUP_INVALID",
            "The retained pre-cutover desktop storage backup is invalid",
        ));
    }
    verified_backup_checksum(&legacy, &backup)?;
    let parent = destination.parent().ok_or_else(|| {
        DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_FAILED",
            "The desktop server database directory is invalid",
        )
    })?;
    fs::create_dir_all(parent).map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_FAILED",
            "The desktop server database directory could not be created",
        )
    })?;
    let _ = fs::remove_file(&temporary);
    let mut source = File::open(&backup).map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_BACKUP_INVALID",
            "The retained pre-cutover backup could not be read",
        )
    })?;
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut target = options.open(&temporary).map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_FAILED",
            "The explicit recovery image could not be staged",
        )
    })?;
    std::io::copy(&mut source, &mut target).map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_FAILED",
            "The explicit recovery image could not be copied",
        )
    })?;
    target
        .flush()
        .and_then(|_| target.sync_all())
        .map_err(|_| {
            DesktopRuntimeError::new(
                "DESKTOP_RECOVERY_FAILED",
                "The explicit recovery image could not be synchronized",
            )
        })?;
    drop(target);
    verified_backup_checksum(&legacy, &temporary)?;

    let archive = archive_current_database(&legacy)?;
    if let Err(error) = remove_server_wal_sidecars(&legacy) {
        let rollback = restore_server_wal_sidecars(&legacy, archive.as_deref());
        let _ = fs::remove_file(&temporary);
        return rollback.map_or_else(Err, |_| Err(error));
    }
    if let Err(error) = atomic_replace(&temporary, &destination) {
        let rollback = restore_server_wal_sidecars(&legacy, archive.as_deref());
        let _ = fs::remove_file(&temporary);
        return rollback.map_or_else(Err, |_| Err(error));
    }
    sync_directory(parent)
}

#[tauri::command]
pub(crate) fn desktop_runtime_config(
    window: WebviewWindow,
    app: AppHandle,
    state: tauri::State<'_, DesktopRuntimeState>,
) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
    require_runtime_config_window(&window)?;
    state.runtime_config(&app)
}

#[tauri::command]
pub(crate) fn desktop_runtime_retry(
    window: WebviewWindow,
    app: AppHandle,
    state: tauri::State<'_, DesktopRuntimeState>,
) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
    require_main_window(&window)?;
    state.retry(&app)
}

#[tauri::command]
pub(crate) fn desktop_runtime_set_port(
    window: WebviewWindow,
    app: AppHandle,
    state: tauri::State<'_, DesktopRuntimeState>,
    port: u16,
) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
    require_main_window(&window)?;
    state.set_port(&app, port)
}

#[tauri::command]
pub(crate) fn desktop_restore_pre_cutover_backup(
    window: WebviewWindow,
    app: AppHandle,
    state: tauri::State<'_, DesktopRuntimeState>,
    accept_post_cutover_data_loss: bool,
) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
    require_main_window(&window)?;
    if !accept_post_cutover_data_loss {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_CONFIRMATION_REQUIRED",
            "Explicit recovery requires accepting loss of all post-cutover changes",
        ));
    }
    state.stop()?;
    restore_pre_cutover_backup(&app)?;
    state.runtime_config(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn recovery_fixture() -> std::path::PathBuf {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let legacy = std::env::temp_dir().join(format!("junban-explicit-recovery-{suffix}"));
        fs::create_dir_all(legacy.join("server")).expect("server fixture");
        fs::create_dir_all(legacy.join("backups/desktop-authority-v1")).expect("backup fixture");
        legacy
    }

    #[test]
    fn only_trusted_renderer_labels_may_read_runtime_config() {
        assert!(runtime_config_window_allowed(MAIN_WINDOW_LABEL));
        assert!(runtime_config_window_allowed(QUICK_CAPTURE_WINDOW_LABEL));
        assert!(!runtime_config_window_allowed("untrusted-window"));
        assert!(!runtime_config_window_allowed("quick-capture-preview"));
    }

    #[test]
    fn public_runtime_config_uses_loopback_and_never_places_token_in_url() {
        let config = DesktopRuntimeLaunchConfig {
            port: 4822,
            api_token: "a".repeat(64),
        };
        let response = response(&config);
        assert_eq!(response.api_base, "http://127.0.0.1:4822/api");
        assert!(!response.api_base.contains(&response.api_token));
        assert_eq!(response.api_token.len(), 64);
    }

    #[test]
    fn explicit_recovery_archives_current_wal_generation_before_removal() {
        let legacy = recovery_fixture();
        fs::write(legacy.join(SERVER_DATABASE), b"current database").expect("database");
        fs::write(legacy.join(SERVER_DATABASE_WAL), b"current wal").expect("wal");
        fs::write(legacy.join(SERVER_DATABASE_SHM), b"current shm").expect("shm");

        let archive = archive_current_database(&legacy)
            .expect("archive")
            .expect("archive path");
        let archive_root = legacy.join(EXPLICIT_RECOVERY_ARCHIVE_DIRECTORY);
        let archives: Vec<_> = fs::read_dir(&archive_root)
            .expect("archives")
            .map(|entry| entry.expect("archive entry").path())
            .collect();
        assert_eq!(archives.len(), 1);
        assert_eq!(
            fs::read(archives[0].join("junban.db-wal")).expect("archived wal"),
            b"current wal"
        );

        remove_server_wal_sidecars(&legacy).expect("remove sidecars");
        assert!(legacy.join(SERVER_DATABASE).exists());
        assert!(!legacy.join(SERVER_DATABASE_WAL).exists());
        assert!(!legacy.join(SERVER_DATABASE_SHM).exists());

        restore_server_wal_sidecars(&legacy, Some(&archive)).expect("restore sidecars");
        assert_eq!(
            fs::read(legacy.join(SERVER_DATABASE_WAL)).expect("restored wal"),
            b"current wal"
        );
        assert_eq!(
            fs::read(legacy.join(SERVER_DATABASE_SHM)).expect("restored shm"),
            b"current shm"
        );
        fs::remove_dir_all(legacy).expect("cleanup");
    }
}
