use serde::{Deserialize, Serialize};
#[cfg(not(windows))]
use std::fs::File;
use std::fs::{self, Metadata, OpenOptions};
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
use tauri::{ipc::InvokeBody, AppHandle, Manager, Runtime, WebviewWindow};

const MAIN_WINDOW_LABEL: &str = "main";
const DATABASE_DIRECTORY: &str = "ASF Junban";
const DATABASE_FILE: &str = "junban.db";
const DATABASE_TEMP_FILE: &str = "junban.db.tmp";
const DATABASE_BACKUP_FILE: &str = "junban.db.bak";
const DATABASE_CORRUPT_FILE: &str = "junban.db.corrupt";
const SAVE_MARKER_FILE: &str = "junban.db.save-in-progress.json";
const SAVE_MARKER_TEMP_FILE: &str = "junban.db.save-in-progress.json.tmp";
const MIGRATION_BACKUP_DIRECTORY: &str = "backups";
const MIGRATION_BACKUP_FILE: &str = "junban.db.pre-migration.db";
const MIGRATION_BACKUP_TEMP_FILE: &str = "junban.db.pre-migration.db.tmp";
const MIGRATION_BACKUP_PREVIOUS_FILE: &str = "junban.db.pre-migration.db.previous";

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum DurableDatabaseDirectory {
    Database,
    MigrationBackups,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RemovableDatabaseArtifact {
    DatabaseTemp,
    DatabaseBackup,
    SaveMarker,
    SaveMarkerTemp,
    MigrationBackupTemp,
    MigrationBackupPrevious,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum DatabaseRenameOperation {
    SaveMarkerTempToMarker,
    DatabaseToBackup,
    DatabaseTempToDatabase,
    DatabaseBackupToDatabase,
    DatabaseToCorrupt,
    MigrationBackupToPrevious,
    MigrationBackupTempToBackup,
    MigrationBackupPreviousToBackup,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NamespaceMutationOutcome {
    applied: bool,
    durable: bool,
    error: Option<String>,
}

impl NamespaceMutationOutcome {
    fn durable(applied: bool) -> Self {
        Self {
            applied,
            durable: true,
            error: None,
        }
    }

    fn failed(applied: bool, error: impl Into<String>) -> Self {
        Self {
            applied,
            durable: false,
            error: Some(error.into()),
        }
    }
}

fn validate_relative_path(path: &Path) -> Result<(), String> {
    if path.as_os_str().is_empty() || path.is_absolute() {
        return Err("database artifact path must be a non-empty relative path".into());
    }
    if path
        .components()
        .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err("database artifact path traversal is not allowed".into());
    }
    Ok(())
}

#[cfg(windows)]
fn is_reparse_point(metadata: &Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_reparse_point(_metadata: &Metadata) -> bool {
    false
}

fn reject_link_or_reparse(path: &Path, metadata: &Metadata) -> Result<(), String> {
    if metadata.file_type().is_symlink() || is_reparse_point(metadata) {
        return Err(format!(
            "refusing symlink or reparse point in Junban database storage: {}",
            path.display()
        ));
    }
    Ok(())
}

fn require_plain_directory(path: &Path) -> Result<(), String> {
    let metadata = fs::symlink_metadata(path)
        .map_err(|error| format!("failed to inspect directory {}: {error}", path.display()))?;
    reject_link_or_reparse(path, &metadata)?;
    if !metadata.is_dir() {
        return Err(format!(
            "refusing non-directory in Junban database storage: {}",
            path.display()
        ));
    }
    Ok(())
}

fn require_plain_file(path: &Path) -> Result<(), String> {
    let metadata = fs::symlink_metadata(path)
        .map_err(|error| format!("failed to inspect file {}: {error}", path.display()))?;
    reject_link_or_reparse(path, &metadata)?;
    if !metadata.is_file() {
        return Err(format!(
            "refusing non-file in Junban database storage: {}",
            path.display()
        ));
    }
    Ok(())
}

#[cfg(unix)]
fn sync_directory(path: &Path) -> Result<(), String> {
    File::open(path)
        .and_then(|directory| directory.sync_all())
        .map_err(|error| format!("failed to sync directory {}: {error}", path.display()))
}

#[cfg(windows)]
fn sync_directory(path: &Path) -> Result<(), String> {
    // Win32 has no supported equivalent of POSIX fsync for a directory
    // namespace. Staged files are FlushFileBuffers'd by File::sync_all and
    // renames use MoveFileExW(MOVEFILE_WRITE_THROUGH). Keep this
    // function as the explicit platform boundary rather than pretending a
    // general renderer fsync capability exists.
    require_plain_directory(path)
}

#[cfg(not(any(unix, windows)))]
fn sync_directory(path: &Path) -> Result<(), String> {
    File::open(path)
        .and_then(|directory| directory.sync_all())
        .map_err(|error| format!("failed to sync directory {}: {error}", path.display()))
}

fn ensure_plain_directory(path: &Path, parent: Option<&Path>) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => {
            reject_link_or_reparse(path, &metadata)?;
            if !metadata.is_dir() {
                return Err(format!(
                    "refusing non-directory in Junban database storage: {}",
                    path.display()
                ));
            }
            Ok(())
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            fs::create_dir(path).map_err(|error| {
                format!("failed to create directory {}: {error}", path.display())
            })?;
            require_plain_directory(path)?;
            if let Some(parent) = parent {
                sync_directory(parent)?;
            }
            Ok(())
        }
        Err(error) => Err(format!(
            "failed to inspect directory {}: {error}",
            path.display()
        )),
    }
}

#[derive(Debug, Clone)]
struct DatabasePaths {
    app_data: PathBuf,
    database: PathBuf,
    migration_backups: PathBuf,
}

impl DatabasePaths {
    fn new(app_data: PathBuf) -> Result<Self, String> {
        let database_relative = Path::new(DATABASE_DIRECTORY);
        validate_relative_path(database_relative)?;
        let database = app_data.join(database_relative);
        let migration_backups = database.join(MIGRATION_BACKUP_DIRECTORY);
        Ok(Self {
            app_data,
            database,
            migration_backups,
        })
    }

    fn ensure_app_data(&self) -> Result<(), String> {
        match fs::symlink_metadata(&self.app_data) {
            Ok(metadata) => {
                reject_link_or_reparse(&self.app_data, &metadata)?;
                if !metadata.is_dir() {
                    return Err(format!(
                        "Tauri AppData path is not a directory: {}",
                        self.app_data.display()
                    ));
                }
                Ok(())
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                fs::create_dir_all(&self.app_data).map_err(|error| {
                    format!(
                        "failed to create Tauri AppData directory {}: {error}",
                        self.app_data.display()
                    )
                })?;
                require_plain_directory(&self.app_data)?;
                if let Some(parent) = self.app_data.parent() {
                    sync_directory(parent)?;
                }
                Ok(())
            }
            Err(error) => Err(format!(
                "failed to inspect Tauri AppData directory {}: {error}",
                self.app_data.display()
            )),
        }
    }

    fn ensure_database(&self) -> Result<(), String> {
        self.ensure_app_data()?;
        ensure_plain_directory(&self.database, Some(&self.app_data))
    }

    fn ensure_migration_backups(&self) -> Result<(), String> {
        self.ensure_database()?;
        ensure_plain_directory(&self.migration_backups, Some(&self.database))
    }

    fn checked_relative(&self, relative: &Path) -> Result<PathBuf, String> {
        validate_relative_path(relative)?;
        self.ensure_database()?;
        let candidate = self.database.join(relative);
        if !candidate.starts_with(&self.database) {
            return Err("database artifact escaped the Junban AppData directory".into());
        }

        let mut current = self.database.clone();
        let components: Vec<_> = relative.components().collect();
        for component in components.iter().take(components.len().saturating_sub(1)) {
            let Component::Normal(component) = component else {
                return Err("database artifact path traversal is not allowed".into());
            };
            current.push(component);
            require_plain_directory(&current)?;
        }
        Ok(candidate)
    }

    fn artifact(&self, artifact: RemovableDatabaseArtifact) -> Result<PathBuf, String> {
        let relative = match artifact {
            RemovableDatabaseArtifact::DatabaseTemp => PathBuf::from(DATABASE_TEMP_FILE),
            RemovableDatabaseArtifact::DatabaseBackup => PathBuf::from(DATABASE_BACKUP_FILE),
            RemovableDatabaseArtifact::SaveMarker => PathBuf::from(SAVE_MARKER_FILE),
            RemovableDatabaseArtifact::SaveMarkerTemp => PathBuf::from(SAVE_MARKER_TEMP_FILE),
            RemovableDatabaseArtifact::MigrationBackupTemp => {
                Path::new(MIGRATION_BACKUP_DIRECTORY).join(MIGRATION_BACKUP_TEMP_FILE)
            }
            RemovableDatabaseArtifact::MigrationBackupPrevious => {
                Path::new(MIGRATION_BACKUP_DIRECTORY).join(MIGRATION_BACKUP_PREVIOUS_FILE)
            }
        };
        self.checked_relative(&relative)
    }

    fn rename_paths(
        &self,
        operation: DatabaseRenameOperation,
    ) -> Result<(PathBuf, PathBuf), String> {
        let (source, destination) = match operation {
            DatabaseRenameOperation::SaveMarkerTempToMarker => (
                PathBuf::from(SAVE_MARKER_TEMP_FILE),
                PathBuf::from(SAVE_MARKER_FILE),
            ),
            DatabaseRenameOperation::DatabaseToBackup => (
                PathBuf::from(DATABASE_FILE),
                PathBuf::from(DATABASE_BACKUP_FILE),
            ),
            DatabaseRenameOperation::DatabaseTempToDatabase => (
                PathBuf::from(DATABASE_TEMP_FILE),
                PathBuf::from(DATABASE_FILE),
            ),
            DatabaseRenameOperation::DatabaseBackupToDatabase => (
                PathBuf::from(DATABASE_BACKUP_FILE),
                PathBuf::from(DATABASE_FILE),
            ),
            DatabaseRenameOperation::DatabaseToCorrupt => (
                PathBuf::from(DATABASE_FILE),
                PathBuf::from(DATABASE_CORRUPT_FILE),
            ),
            DatabaseRenameOperation::MigrationBackupToPrevious => (
                Path::new(MIGRATION_BACKUP_DIRECTORY).join(MIGRATION_BACKUP_FILE),
                Path::new(MIGRATION_BACKUP_DIRECTORY).join(MIGRATION_BACKUP_PREVIOUS_FILE),
            ),
            DatabaseRenameOperation::MigrationBackupTempToBackup => (
                Path::new(MIGRATION_BACKUP_DIRECTORY).join(MIGRATION_BACKUP_TEMP_FILE),
                Path::new(MIGRATION_BACKUP_DIRECTORY).join(MIGRATION_BACKUP_FILE),
            ),
            DatabaseRenameOperation::MigrationBackupPreviousToBackup => (
                Path::new(MIGRATION_BACKUP_DIRECTORY).join(MIGRATION_BACKUP_PREVIOUS_FILE),
                Path::new(MIGRATION_BACKUP_DIRECTORY).join(MIGRATION_BACKUP_FILE),
            ),
        };
        Ok((
            self.checked_relative(&source)?,
            self.checked_relative(&destination)?,
        ))
    }

    fn database_temp(&self) -> Result<PathBuf, String> {
        self.checked_relative(Path::new(DATABASE_TEMP_FILE))
    }

    fn save_marker_temp(&self) -> Result<PathBuf, String> {
        self.checked_relative(Path::new(SAVE_MARKER_TEMP_FILE))
    }

    fn migration_backup_temp(&self) -> Result<PathBuf, String> {
        self.ensure_migration_backups()?;
        self.checked_relative(
            Path::new(MIGRATION_BACKUP_DIRECTORY)
                .join(MIGRATION_BACKUP_TEMP_FILE)
                .as_path(),
        )
    }
}

fn paths_for_app<R: Runtime>(app: &AppHandle<R>) -> Result<DatabasePaths, String> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("failed to resolve Tauri AppData: {error}"))?;
    DatabasePaths::new(app_data)
}

fn require_main_window<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
    if window.label() != MAIN_WINDOW_LABEL {
        return Err("Only the main window may mutate durable database artifacts".into());
    }
    Ok(())
}

fn raw_request_bytes<'request, 'body>(
    request: &'request tauri::ipc::Request<'body>,
) -> Result<&'request [u8], String> {
    match request.body() {
        InvokeBody::Raw(bytes) => Ok(bytes),
        InvokeBody::Json(_) => Err("durable database writes require a raw byte payload".into()),
    }
}

fn write_new_synced_file(path: &Path, data: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "database artifact has no containing directory".to_string())?;
    require_plain_directory(parent)?;

    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }

    let mut file = options
        .open(path)
        .map_err(|error| format!("failed to create staged file {}: {error}", path.display()))?;
    file.write_all(data)
        .map_err(|error| format!("failed to write staged file {}: {error}", path.display()))?;
    file.sync_all()
        .map_err(|error| format!("failed to sync staged file {}: {error}", path.display()))?;
    Ok(())
}

#[cfg(not(windows))]
fn rename_namespace_entry(source: &Path, destination: &Path) -> Result<(), String> {
    fs::rename(source, destination).map_err(|error| error.to_string())
}

#[cfg(windows)]
fn rename_namespace_entry(source: &Path, destination: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};

    let source_wide: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
    let destination_wide: Vec<u16> = destination
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    // SAFETY: both pointers reference NUL-terminated UTF-16 buffers that stay
    // alive for the call. Paths come only from the fixed Junban policy above.
    let moved = unsafe {
        MoveFileExW(
            source_wide.as_ptr(),
            destination_wide.as_ptr(),
            MOVEFILE_WRITE_THROUGH,
        )
    };
    if moved == 0 {
        Err(io::Error::last_os_error().to_string())
    } else {
        Ok(())
    }
}

fn sync_namespace_parents(source: &Path, destination: &Path) -> Result<(), String> {
    let source_parent = source
        .parent()
        .ok_or_else(|| "database source has no containing directory".to_string())?;
    let destination_parent = destination
        .parent()
        .ok_or_else(|| "database destination has no containing directory".to_string())?;
    require_plain_directory(source_parent)?;
    require_plain_directory(destination_parent)?;
    sync_directory(source_parent)?;
    if destination_parent != source_parent {
        sync_directory(destination_parent)?;
    }
    Ok(())
}

fn rename_and_sync(source: &Path, destination: &Path) -> NamespaceMutationOutcome {
    if let Err(error) = require_plain_file(source) {
        return NamespaceMutationOutcome::failed(false, error);
    }
    match fs::symlink_metadata(destination) {
        Ok(_) => {
            return NamespaceMutationOutcome::failed(
                false,
                format!(
                    "refusing to replace existing database artifact {}",
                    destination.display()
                ),
            )
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => {
            return NamespaceMutationOutcome::failed(
                false,
                format!(
                    "failed to inspect database destination {}: {error}",
                    destination.display()
                ),
            )
        }
    }

    if let Err(error) = rename_namespace_entry(source, destination) {
        return NamespaceMutationOutcome::failed(
            false,
            format!(
                "failed to rename database artifact {} to {}: {error}",
                source.display(),
                destination.display()
            ),
        );
    }

    if let Err(error) = sync_namespace_parents(source, destination) {
        let rollback = rename_namespace_entry(destination, source)
            .and_then(|_| sync_namespace_parents(destination, source));
        return match rollback {
            Ok(()) => NamespaceMutationOutcome::failed(
                false,
                format!("{error}; the namespace change was rolled back and synced"),
            ),
            Err(rollback_error) => NamespaceMutationOutcome::failed(
                true,
                format!("{error}; rollback of the namespace change also failed: {rollback_error}"),
            ),
        };
    }

    NamespaceMutationOutcome::durable(true)
}

fn remove_and_sync(path: &Path) -> NamespaceMutationOutcome {
    match fs::symlink_metadata(path) {
        Ok(metadata) => {
            if let Err(error) = reject_link_or_reparse(path, &metadata) {
                return NamespaceMutationOutcome::failed(false, error);
            }
            if !metadata.is_file() {
                return NamespaceMutationOutcome::failed(
                    false,
                    format!("refusing to remove non-file artifact {}", path.display()),
                );
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return NamespaceMutationOutcome::durable(false)
        }
        Err(error) => {
            return NamespaceMutationOutcome::failed(
                false,
                format!("failed to inspect artifact {}: {error}", path.display()),
            )
        }
    }

    if let Err(error) = fs::remove_file(path) {
        return NamespaceMutationOutcome::failed(
            false,
            format!("failed to remove artifact {}: {error}", path.display()),
        );
    }
    let parent = match path.parent() {
        Some(parent) => parent,
        None => {
            return NamespaceMutationOutcome::failed(
                true,
                "removed database artifact had no containing directory",
            )
        }
    };
    if let Err(error) = sync_directory(parent) {
        return NamespaceMutationOutcome::failed(true, error);
    }
    NamespaceMutationOutcome::durable(true)
}

fn write_database_target<R: Runtime>(
    request: tauri::ipc::Request<'_>,
    window: WebviewWindow<R>,
    app: AppHandle<R>,
    target: fn(&DatabasePaths) -> Result<PathBuf, String>,
) -> Result<(), String> {
    require_main_window(&window)?;
    let paths = paths_for_app(&app)?;
    let path = target(&paths)?;
    write_new_synced_file(&path, raw_request_bytes(&request)?)
}

#[tauri::command]
pub(crate) fn durable_write_database_temp<R: Runtime>(
    request: tauri::ipc::Request<'_>,
    window: WebviewWindow<R>,
    app: AppHandle<R>,
) -> Result<(), String> {
    write_database_target(request, window, app, DatabasePaths::database_temp)
}

#[tauri::command]
pub(crate) fn durable_write_save_marker_temp<R: Runtime>(
    request: tauri::ipc::Request<'_>,
    window: WebviewWindow<R>,
    app: AppHandle<R>,
) -> Result<(), String> {
    write_database_target(request, window, app, DatabasePaths::save_marker_temp)
}

#[tauri::command]
pub(crate) fn durable_write_migration_backup_temp<R: Runtime>(
    request: tauri::ipc::Request<'_>,
    window: WebviewWindow<R>,
    app: AppHandle<R>,
) -> Result<(), String> {
    write_database_target(request, window, app, DatabasePaths::migration_backup_temp)
}

#[tauri::command]
pub(crate) fn durable_ensure_database_directory<R: Runtime>(
    directory: DurableDatabaseDirectory,
    window: WebviewWindow<R>,
    app: AppHandle<R>,
) -> Result<(), String> {
    require_main_window(&window)?;
    let paths = paths_for_app(&app)?;
    match directory {
        DurableDatabaseDirectory::Database => paths.ensure_database(),
        DurableDatabaseDirectory::MigrationBackups => paths.ensure_migration_backups(),
    }
}

#[tauri::command]
pub(crate) fn durable_rename_database_artifact<R: Runtime>(
    operation: DatabaseRenameOperation,
    window: WebviewWindow<R>,
    app: AppHandle<R>,
) -> Result<NamespaceMutationOutcome, String> {
    require_main_window(&window)?;
    let (source, destination) = paths_for_app(&app)?.rename_paths(operation)?;
    Ok(rename_and_sync(&source, &destination))
}

#[tauri::command]
pub(crate) fn durable_remove_database_artifact<R: Runtime>(
    artifact: RemovableDatabaseArtifact,
    window: WebviewWindow<R>,
    app: AppHandle<R>,
) -> Result<NamespaceMutationOutcome, String> {
    require_main_window(&window)?;
    let path = paths_for_app(&app)?.artifact(artifact)?;
    Ok(remove_and_sync(&path))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TestDirectory(PathBuf);

    impl TestDirectory {
        fn new(name: &str) -> Self {
            let nonce = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("clock should follow epoch")
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "junban-durable-persistence-{name}-{}-{nonce}",
                std::process::id()
            ));
            fs::create_dir_all(&path).expect("test directory should be created");
            Self(path)
        }
    }

    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn path_policy_rejects_absolute_and_traversal_paths() {
        assert!(validate_relative_path(Path::new("junban.db.tmp")).is_ok());
        assert!(validate_relative_path(Path::new("backups/junban.db.tmp")).is_ok());
        assert!(validate_relative_path(Path::new("../junban.db")).is_err());
        assert!(validate_relative_path(Path::new("backups/../../junban.db")).is_err());
        assert!(validate_relative_path(Path::new("/tmp/junban.db")).is_err());
        assert!(validate_relative_path(Path::new("")).is_err());
    }

    #[test]
    fn artifact_policy_never_resolves_outside_owned_database_directory() {
        let temporary = TestDirectory::new("scope");
        let paths = DatabasePaths::new(temporary.0.join("app-data"))
            .expect("fixed database paths should resolve");
        paths.ensure_migration_backups().expect("owned directories");

        for artifact in [
            RemovableDatabaseArtifact::DatabaseTemp,
            RemovableDatabaseArtifact::DatabaseBackup,
            RemovableDatabaseArtifact::SaveMarker,
            RemovableDatabaseArtifact::SaveMarkerTemp,
            RemovableDatabaseArtifact::MigrationBackupTemp,
            RemovableDatabaseArtifact::MigrationBackupPrevious,
        ] {
            let path = paths.artifact(artifact).expect("artifact should resolve");
            assert!(path.starts_with(&paths.database));
        }
    }

    #[test]
    fn staged_write_uses_create_new_and_rename_remove_are_synced() {
        let temporary = TestDirectory::new("operations");
        let paths = DatabasePaths::new(temporary.0.join("app-data")).expect("paths");
        paths.ensure_database().expect("database directory");
        let staged = paths.database_temp().expect("staged path");
        let final_path = paths.database.join(DATABASE_FILE);

        write_new_synced_file(&staged, b"current generation").expect("synced staged write");
        assert_eq!(
            fs::read(&staged).expect("staged bytes"),
            b"current generation"
        );
        assert!(write_new_synced_file(&staged, b"replacement").is_err());

        let rename = rename_and_sync(&staged, &final_path);
        assert!(rename.applied && rename.durable, "{rename:?}");
        let removal = remove_and_sync(&final_path);
        assert!(removal.applied && removal.durable, "{removal:?}");
    }

    #[cfg(unix)]
    #[test]
    fn path_policy_rejects_symlinked_owned_directories_and_files() {
        use std::os::unix::fs::symlink;

        let temporary = TestDirectory::new("symlink");
        let app_data = temporary.0.join("app-data");
        let outside = temporary.0.join("outside");
        fs::create_dir_all(&app_data).expect("app data");
        fs::create_dir_all(&outside).expect("outside");
        symlink(&outside, app_data.join(DATABASE_DIRECTORY)).expect("database symlink");
        let paths = DatabasePaths::new(app_data).expect("paths");
        assert!(paths.ensure_database().unwrap_err().contains("symlink"));

        fs::remove_file(&paths.database).expect("remove database symlink");
        paths.ensure_database().expect("real database directory");
        let outside_file = outside.join("outside.db");
        fs::write(&outside_file, b"outside").expect("outside file");
        let staged = paths.database.join(DATABASE_TEMP_FILE);
        symlink(&outside_file, &staged).expect("artifact symlink");
        let outcome = remove_and_sync(&staged);
        assert!(!outcome.applied && !outcome.durable);
        assert_eq!(
            fs::read(outside_file).expect("outside retained"),
            b"outside"
        );
    }
}
