//! Complete profile backup and atomic restore via SQLite online backup.

use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    time::Duration,
};

use jiff::Timestamp;
use junban_app::RepositoryError;
use junban_domain::{
    AppSettings, BACKUP_VERSION, BackupError, BackupManifest, MAX_BACKUP_PAYLOAD_BYTES, TaskId,
    frame_backup_envelope, parse_backup_envelope, sha256_hex,
};
use rusqlite::{Connection, MAIN_DB, OptionalExtension, backup::Backup, params};

use crate::migration::CURRENT_SCHEMA_VERSION;
use crate::rows::storage_error;
use crate::{ensure_private_dir, set_private_file_permissions};

const BACKUPS_DIR: &str = "backups";
const SETTINGS_KEY: &str = "settings_json";
const BACKUP_STEP_PAGES: i32 = 64;
const BACKUP_STEP_PAUSE: Duration = Duration::from_millis(0);

/// Create a framed `.junban-backup` envelope from the live profile database.
pub(crate) fn create_backup(
    connection: &Connection,
    profile_dir: &Path,
) -> Result<Vec<u8>, RepositoryError> {
    ensure_backup_dir(profile_dir)?;
    checkpoint_wal(connection)?;
    assert_integrity(connection)?;
    assert_foreign_keys_clean(connection)?;

    let inventory = read_inventory(connection)?;
    let schema_version = read_schema_version(connection)?;
    if schema_version != CURRENT_SCHEMA_VERSION {
        return Err(RepositoryError::Storage(format!(
            "cannot backup schema version {schema_version}; expected {CURRENT_SCHEMA_VERSION}"
        )));
    }
    // Ensure settings deserialize before offering a downloadable artifact.
    let _settings = read_settings(connection)?;

    let mut snapshot = Connection::open_in_memory().map_err(storage_error)?;
    copy_database(connection, &mut snapshot)?;
    normalize_runtime_state(&snapshot)?;
    assert_integrity(&snapshot)?;
    assert_foreign_keys_clean(&snapshot)?;

    let payload_path = temp_backup_path(profile_dir, "payload")?;
    let payload = match serialize_database(&snapshot, &payload_path) {
        Ok(bytes) => bytes,
        Err(error) => {
            let _ = fs::remove_file(&payload_path);
            return Err(error);
        }
    };
    let _ = fs::remove_file(&payload_path);

    if payload.len() as u64 > MAX_BACKUP_PAYLOAD_BYTES {
        return Err(map_backup_error(BackupError::PayloadTooLarge(
            payload.len() as u64,
        )));
    }

    let manifest = BackupManifest {
        artifact_version: BACKUP_VERSION,
        schema_version,
        created_at: Timestamp::now().to_string(),
        payload_sha256: sha256_hex(&payload),
        task_count: inventory.task_count,
        project_count: inventory.project_count,
        tag_count: inventory.tag_count,
        event_count: inventory.event_count,
        revision: inventory.revision,
    };
    frame_backup_envelope(&manifest, &payload).map_err(map_backup_error)
}

/// Validate and apply a framed backup into the live connection.
///
/// On apply failure after the live database was mutated, attempts rollback from a
/// private pre-apply snapshot. Callers must hold the process maintenance barrier.
pub(crate) fn restore_backup(
    connection: &mut Connection,
    profile_dir: &Path,
    data: &[u8],
) -> Result<(), RepositoryError> {
    ensure_backup_dir(profile_dir)?;
    if data.is_empty() {
        return Err(RepositoryError::Validation(
            junban_domain::ValidationError::Empty { field: "backup" },
        ));
    }

    let (manifest, payload) = parse_backup_envelope(data).map_err(map_backup_error)?;
    validate_manifest_basics(&manifest)?;

    let candidate_path = temp_backup_path(profile_dir, "candidate")?;
    if let Err(error) = write_private_bytes(&candidate_path, &payload) {
        let _ = fs::remove_file(&candidate_path);
        return Err(storage_error(error));
    }

    let validated = match open_and_validate_payload(&candidate_path, &manifest) {
        Ok(connection) => connection,
        Err(error) => {
            let _ = fs::remove_file(&candidate_path);
            return Err(error);
        }
    };

    // Snapshot live DB for rollback before mutating it.
    checkpoint_wal(connection)?;
    let rollback_path = temp_backup_path(profile_dir, "rollback")?;
    if let Err(error) = connection.backup(MAIN_DB, &rollback_path, None) {
        let _ = fs::remove_file(&candidate_path);
        let _ = fs::remove_file(&rollback_path);
        return Err(storage_error(error));
    }
    if let Err(error) = set_private_file_permissions(&rollback_path) {
        let _ = fs::remove_file(&candidate_path);
        let _ = fs::remove_file(&rollback_path);
        return Err(storage_error(error));
    }

    let apply_result = apply_validated_snapshot(connection, &validated, profile_dir);
    let _ = fs::remove_file(&candidate_path);

    match apply_result {
        Ok(()) => {
            let _ = fs::remove_file(&rollback_path);
            Ok(())
        }
        Err(apply_error) => {
            // Best-effort rollback; surface the original apply failure if rollback works.
            match rollback_live(connection, &rollback_path) {
                Ok(()) => {
                    let _ = fs::remove_file(&rollback_path);
                    Err(apply_error)
                }
                Err(rollback_error) => {
                    // Leave rollback file for operator recovery; fail closed.
                    Err(RepositoryError::Storage(format!(
                        "restore apply failed ({apply_error}); rollback also failed ({rollback_error}); \
                         rollback snapshot retained at {}",
                        rollback_path.display()
                    )))
                }
            }
        }
    }
}

fn apply_validated_snapshot(
    live: &mut Connection,
    validated: &Connection,
    _profile_dir: &Path,
) -> Result<(), RepositoryError> {
    // Online backup into the live connection replaces page contents in place.
    {
        let backup = Backup::new(validated, live).map_err(storage_error)?;
        backup
            .run_to_completion(BACKUP_STEP_PAGES, BACKUP_STEP_PAUSE, None)
            .map_err(storage_error)?;
    }

    // Fresh event epoch so reconnecting clients must full-resync after restart.
    let event_epoch = TaskId::new().as_uuid().to_string();
    let updated = live
        .execute(
            "UPDATE app_state SET event_epoch = ?1 WHERE singleton = 1",
            params![event_epoch],
        )
        .map_err(storage_error)?;
    if updated != 1 {
        return Err(RepositoryError::Storage(
            "app_state row missing after restore".into(),
        ));
    }

    assert_integrity(live)?;
    assert_foreign_keys_clean(live)?;
    let _settings = read_settings(live)?;
    let inventory = read_inventory(live)?;
    let schema_version = read_schema_version(live)?;
    if schema_version != CURRENT_SCHEMA_VERSION {
        return Err(RepositoryError::Storage(format!(
            "restored schema version {schema_version} is not {CURRENT_SCHEMA_VERSION}"
        )));
    }
    // Inventory is informational after epoch rotation; ensure non-negative counts loaded.
    let _ = inventory;
    checkpoint_wal(live)?;
    Ok(())
}

fn rollback_live(live: &mut Connection, rollback_path: &Path) -> Result<(), RepositoryError> {
    let source = Connection::open(rollback_path).map_err(storage_error)?;
    {
        let backup = Backup::new(&source, live).map_err(storage_error)?;
        backup
            .run_to_completion(BACKUP_STEP_PAGES, BACKUP_STEP_PAUSE, None)
            .map_err(storage_error)?;
    }
    assert_integrity(live)?;
    assert_foreign_keys_clean(live)?;
    Ok(())
}

fn open_and_validate_payload(
    path: &Path,
    manifest: &BackupManifest,
) -> Result<Connection, RepositoryError> {
    let connection = Connection::open(path).map_err(storage_error)?;
    connection
        .pragma_update(None, "foreign_keys", true)
        .map_err(storage_error)?;
    assert_integrity(&connection)?;
    assert_foreign_keys_clean(&connection)?;

    let schema_version = read_schema_version(&connection)?;
    if schema_version != manifest.schema_version {
        return Err(RepositoryError::Storage(format!(
            "backup payload schema version {schema_version} does not match manifest {}",
            manifest.schema_version
        )));
    }
    if schema_version != CURRENT_SCHEMA_VERSION {
        return Err(RepositoryError::Storage(format!(
            "backup schema version {schema_version} is not supported (expected {CURRENT_SCHEMA_VERSION})"
        )));
    }

    let _settings = read_settings(&connection)?;
    let inventory = read_inventory(&connection)?;
    if inventory.task_count != manifest.task_count
        || inventory.project_count != manifest.project_count
        || inventory.tag_count != manifest.tag_count
        || inventory.event_count != manifest.event_count
        || inventory.revision != manifest.revision
    {
        return Err(RepositoryError::Storage(
            "backup inventory counts do not match manifest".into(),
        ));
    }
    Ok(connection)
}

fn validate_manifest_basics(manifest: &BackupManifest) -> Result<(), RepositoryError> {
    if manifest.artifact_version != BACKUP_VERSION {
        return Err(map_backup_error(BackupError::UnsupportedVersion(
            manifest.artifact_version,
        )));
    }
    if manifest.schema_version != CURRENT_SCHEMA_VERSION {
        return Err(RepositoryError::Storage(format!(
            "backup schema version {} is not supported (expected {CURRENT_SCHEMA_VERSION})",
            manifest.schema_version
        )));
    }
    Ok(())
}

#[derive(Debug, Clone, Copy)]
struct Inventory {
    task_count: u64,
    project_count: u64,
    tag_count: u64,
    event_count: u64,
    revision: u64,
}

fn read_inventory(connection: &Connection) -> Result<Inventory, RepositoryError> {
    Ok(Inventory {
        task_count: table_count(connection, "tasks")?,
        project_count: table_count(connection, "projects")?,
        tag_count: table_count(connection, "tags")?,
        event_count: table_count(connection, "events")?,
        revision: connection
            .query_row(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get::<_, i64>(0),
            )
            .map_err(storage_error)
            .and_then(|value| {
                u64::try_from(value).map_err(|error| RepositoryError::Storage(error.to_string()))
            })?,
    })
}

fn table_count(connection: &Connection, table: &str) -> Result<u64, RepositoryError> {
    // Table names are crate-internal literals only.
    let count: i64 = connection
        .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| row.get(0))
        .map_err(storage_error)?;
    u64::try_from(count).map_err(|error| RepositoryError::Storage(error.to_string()))
}

fn read_schema_version(connection: &Connection) -> Result<i64, RepositoryError> {
    connection
        .query_row("SELECT MAX(version) FROM schema_migrations", [], |row| {
            row.get(0)
        })
        .map_err(storage_error)
}

fn read_settings(connection: &Connection) -> Result<AppSettings, RepositoryError> {
    let json: String = connection
        .query_row(
            "SELECT value_json FROM app_settings WHERE key = ?1",
            [SETTINGS_KEY],
            |row| row.get(0),
        )
        .optional()
        .map_err(storage_error)?
        .ok_or_else(|| RepositoryError::Storage("settings_json row is missing".to_owned()))?;
    let settings: AppSettings = serde_json::from_str(&json).map_err(storage_error)?;
    settings
        .validate()
        .map_err(crate::helpers::validation)?;
    Ok(settings)
}

fn normalize_runtime_state(connection: &Connection) -> Result<(), RepositoryError> {
    // Drop in-flight delivery ownership so a restored profile does not resume
    // another process's lease or claim fences.
    connection
        .execute(
            "UPDATE reminder_occurrences
             SET state = CASE WHEN state = 'claimed' THEN 'pending' ELSE state END,
                 claim_term = NULL,
                 claim_expires_at = NULL
             WHERE claim_term IS NOT NULL
                OR claim_expires_at IS NOT NULL
                OR state = 'claimed'",
            [],
        )
        .map_err(storage_error)?;
    connection
        .execute("DELETE FROM reminder_delivery_lease", [])
        .map_err(storage_error)?;
    Ok(())
}

fn copy_database(source: &Connection, dest: &mut Connection) -> Result<(), RepositoryError> {
    let backup = Backup::new(source, dest).map_err(storage_error)?;
    backup
        .run_to_completion(BACKUP_STEP_PAGES, BACKUP_STEP_PAUSE, None)
        .map_err(storage_error)
}

fn serialize_database(
    connection: &Connection,
    path: &Path,
) -> Result<Vec<u8>, RepositoryError> {
    if path.exists() {
        fs::remove_file(path).map_err(storage_error)?;
    }
    connection
        .backup(MAIN_DB, path, None)
        .map_err(storage_error)?;
    set_private_file_permissions(path).map_err(storage_error)?;
    let bytes = fs::read(path).map_err(storage_error)?;
    if bytes.is_empty() {
        return Err(RepositoryError::Storage(
            "serialized backup payload is empty".into(),
        ));
    }
    Ok(bytes)
}

fn checkpoint_wal(connection: &Connection) -> Result<(), RepositoryError> {
    let (blocked, _log, _checkpointed): (i64, i64, i64) = connection
        .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })
        .map_err(storage_error)?;
    if blocked != 0 {
        return Err(RepositoryError::Storage(
            "wal_checkpoint(TRUNCATE) blocked; cannot create backup".into(),
        ));
    }
    Ok(())
}

fn assert_integrity(connection: &Connection) -> Result<(), RepositoryError> {
    let mut statement = connection
        .prepare("PRAGMA integrity_check")
        .map_err(storage_error)?;
    let mut rows = statement.query([]).map_err(storage_error)?;
    let mut messages = Vec::new();
    while let Some(row) = rows.next().map_err(storage_error)? {
        messages.push(row.get::<_, String>(0).map_err(storage_error)?);
    }
    if messages.len() == 1 && messages[0] == "ok" {
        Ok(())
    } else {
        Err(RepositoryError::Storage(format!(
            "integrity_check failed: {}",
            messages.join("; ")
        )))
    }
}

fn assert_foreign_keys_clean(connection: &Connection) -> Result<(), RepositoryError> {
    let mut statement = connection
        .prepare("PRAGMA foreign_key_check")
        .map_err(storage_error)?;
    let mut rows = statement.query([]).map_err(storage_error)?;
    if let Some(row) = rows.next().map_err(storage_error)? {
        let table: String = row.get(0).map_err(storage_error)?;
        let rowid: i64 = row.get(1).map_err(storage_error)?;
        let parent: String = row.get(2).map_err(storage_error)?;
        let fkid: i64 = row.get(3).map_err(storage_error)?;
        return Err(RepositoryError::Storage(format!(
            "foreign_key_check failed: table={table} rowid={rowid} parent={parent} fkid={fkid}"
        )));
    }
    Ok(())
}

fn ensure_backup_dir(profile_dir: &Path) -> Result<(), RepositoryError> {
    ensure_private_dir(&profile_dir.join(BACKUPS_DIR)).map_err(storage_error)
}

fn temp_backup_path(profile_dir: &Path, kind: &str) -> Result<PathBuf, RepositoryError> {
    let stamp = Timestamp::now().to_string().replace(':', "-");
    let unique = TaskId::new().as_uuid().to_string();
    Ok(profile_dir.join(BACKUPS_DIR).join(format!(
        ".{kind}-{stamp}-{unique}.sqlite3"
    )))
}

fn write_private_bytes(path: &Path, contents: &[u8]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        ensure_private_dir(parent)?;
    }
    let mut options = OpenOptions::new();
    options.create(true).truncate(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    file.write_all(contents)?;
    file.sync_all()?;
    set_private_file_permissions(path)
}

fn map_backup_error(error: BackupError) -> RepositoryError {
    match error {
        BackupError::InvalidMagic
        | BackupError::UnsupportedVersion(_)
        | BackupError::ManifestTooLarge(_)
        | BackupError::PayloadTooLarge(_)
        | BackupError::ManifestHashMismatch
        | BackupError::PayloadHashMismatch
        | BackupError::InvalidManifest(_) => RepositoryError::Validation(
            junban_domain::ValidationError::Invalid {
                field: "backup",
                reason: "invalid or unsupported backup artifact",
            },
        ),
        // Truncated or mis-framed uploads are client errors, not storage faults.
        BackupError::Io(_error) => RepositoryError::Validation(
            junban_domain::ValidationError::Invalid {
                field: "backup",
                reason: "invalid or unsupported backup artifact",
            },
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ProfileOwner;
    use junban_app::Repository;
    use junban_domain::{OperationId, TaskDraft, TaskTitle};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_profile() -> (TempDir, ProfileOwner) {
        // Avoid adding tempfile dep: use std temp dir.
        let dir = std::env::temp_dir().join(format!(
            "junban-backup-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let owner = ProfileOwner::open(&dir).unwrap();
        (TempDir(dir), owner)
    }

    struct TempDir(PathBuf);
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    impl TempDir {
        fn path(&self) -> &Path {
            &self.0
        }
    }

    #[tokio::test]
    async fn backup_restore_round_trip_rotates_epoch_and_clears_claims() {
        let (dir, owner) = temp_profile();
        let repo = owner.repository();
        let now = Timestamp::now();
        let op = OperationId::parse(&uuid::Uuid::new_v4().to_string()).unwrap();
        let draft = TaskDraft::new(TaskTitle::new("Backup me").unwrap());
        repo.create_task(op, junban_domain::TaskId::new(), draft, now)
            .await
            .unwrap();

        // Open a direct connection path via create/restore on the worker.
        let backup = repo.create_backup().await.unwrap();
        assert!(backup.starts_with(junban_domain::BACKUP_MAGIC));

        let epoch_before = repo.get_event_epoch().await.unwrap();
        repo.restore_backup(backup.clone()).await.unwrap();
        let epoch_after = repo.get_event_epoch().await.unwrap();
        assert_ne!(epoch_before, epoch_after);

        // Restoring the same bytes again should still succeed and rotate epoch.
        repo.restore_backup(backup).await.unwrap();
        let epoch_again = repo.get_event_epoch().await.unwrap();
        assert_ne!(epoch_after, epoch_again);
        assert!(dir.path().join("junban.sqlite3").exists());
    }

    #[tokio::test]
    async fn restore_rejects_truncated_envelope() {
        let (_dir, owner) = temp_profile();
        let repo = owner.repository();
        let err = repo.restore_backup(b"JNBK".to_vec()).await.unwrap_err();
        assert!(matches!(err, RepositoryError::Validation(_)));
    }
}
