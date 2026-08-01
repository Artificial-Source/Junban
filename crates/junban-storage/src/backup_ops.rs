//! Complete profile backup and atomic restore via private disk staging.

use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};

use jiff::Timestamp;
use junban_app::{RepositoryError, StagedFile};
use junban_domain::{
    AppSettings, BACKUP_HEADER_LEN, BACKUP_VERSION, BackupError, BackupHeader, BackupManifest,
    MAX_BACKUP_MANIFEST_BYTES, MAX_BACKUP_PAYLOAD_BYTES, TaskId, decode_sha256_hex,
    read_backup_header, sha256_bytes, validate_backup_header, write_backup_header,
};
use rusqlite::{Connection, MAIN_DB, OptionalExtension, backup::Backup, params};
use sha2::{Digest, Sha256};

use crate::migration::{self, CURRENT_SCHEMA_VERSION};
use crate::rows::storage_error;
use crate::{ensure_private_dir, set_private_file_permissions};

const BACKUPS_DIR: &str = "backups";
const SETTINGS_KEY: &str = "settings_json";
const BACKUP_STEP_PAGES: i32 = 64;
const BACKUP_STEP_PAUSE: Duration = Duration::from_millis(0);
const COPY_BUFFER_BYTES: usize = 64 * 1024;

/// Create one complete framed `.junban-backup` staged file without a payload-sized buffer.
pub(crate) fn create_backup(
    connection: &Connection,
    profile_dir: &Path,
) -> Result<StagedFile, RepositoryError> {
    ensure_backup_dir(profile_dir)?;
    assert_integrity(connection)?;
    assert_foreign_keys_clean(connection)?;
    assert_canonical_schema(connection, profile_dir)?;

    let inventory = read_inventory(connection)?;
    let schema_version = read_schema_version(connection)?;
    if schema_version != CURRENT_SCHEMA_VERSION {
        return Err(RepositoryError::Storage(format!(
            "cannot backup schema version {schema_version}; expected {CURRENT_SCHEMA_VERSION}"
        )));
    }
    let _settings = read_settings(connection)?;

    let payload_path = temp_backup_path(profile_dir, "payload", "sqlite3");
    if let Err(error) = connection.backup(MAIN_DB, &payload_path, None) {
        let _ = fs::remove_file(&payload_path);
        return Err(storage_error(error));
    }
    set_private_file_permissions(&payload_path).map_err(storage_error)?;
    let payload = StagedFile::new(
        payload_path.clone(),
        fs::metadata(&payload_path).map_err(storage_error)?.len(),
    );

    let snapshot = Connection::open(payload.path()).map_err(storage_error)?;
    snapshot
        .pragma_update(None, "foreign_keys", true)
        .map_err(storage_error)?;
    normalize_runtime_state(&snapshot)?;
    checkpoint_wal(&snapshot)?;
    assert_integrity(&snapshot)?;
    assert_foreign_keys_clean(&snapshot)?;
    assert_canonical_schema(&snapshot, profile_dir)?;
    let normalized_inventory = read_inventory(&snapshot)?;
    drop(snapshot);

    let payload_len = fs::metadata(payload.path()).map_err(storage_error)?.len();
    if payload_len == 0 || payload_len > MAX_BACKUP_PAYLOAD_BYTES {
        return Err(map_backup_error(BackupError::PayloadTooLarge(payload_len)));
    }
    let payload_hash = hash_file(payload.path())?;
    let manifest = BackupManifest {
        artifact_version: BACKUP_VERSION,
        schema_version,
        created_at: Timestamp::now().to_string(),
        payload_sha256: hex_digest(payload_hash),
        task_count: normalized_inventory.task_count,
        project_count: normalized_inventory.project_count,
        tag_count: normalized_inventory.tag_count,
        event_count: normalized_inventory.event_count,
        revision: inventory.revision,
    };
    let manifest_json = serde_json::to_vec(&manifest).map_err(storage_error)?;
    let manifest_len = u32::try_from(manifest_json.len())
        .map_err(|_| map_backup_error(BackupError::ManifestTooLarge(u32::MAX)))?;
    if manifest_len == 0 || manifest_len > MAX_BACKUP_MANIFEST_BYTES {
        return Err(map_backup_error(BackupError::ManifestTooLarge(
            manifest_len,
        )));
    }

    let artifact_path = temp_backup_path(profile_dir, "download", "junban-backup");
    let mut artifact = create_private_new(&artifact_path).map_err(storage_error)?;
    let header = BackupHeader {
        magic: *junban_domain::BACKUP_MAGIC,
        version: BACKUP_VERSION,
        manifest_len,
        manifest_sha256: sha256_bytes(&manifest_json),
        payload_len,
    };
    if let Err(error) = (|| -> io::Result<()> {
        write_backup_header(&header, &mut artifact)?;
        artifact.write_all(&manifest_json)?;
        io::copy(&mut File::open(payload.path())?, &mut artifact)?;
        artifact.sync_all()
    })() {
        let _ = fs::remove_file(&artifact_path);
        return Err(storage_error(error));
    }
    let len = fs::metadata(&artifact_path).map_err(storage_error)?.len();
    Ok(StagedFile::new(artifact_path, len))
}

/// Fully validate a staged envelope and return its epoch-rotated SQLite candidate.
///
/// This performs all hostile-input work before the server enters maintenance.
pub(crate) fn prepare_restore(
    profile_dir: &Path,
    upload: StagedFile,
) -> Result<StagedFile, RepositoryError> {
    ensure_backup_dir(profile_dir)?;
    if upload.is_empty() {
        return Err(RepositoryError::Validation(
            junban_domain::ValidationError::Empty { field: "backup" },
        ));
    }

    let mut source = File::open(upload.path()).map_err(storage_error)?;
    let header = read_backup_header(&mut source)
        .map_err(BackupError::from)
        .map_err(map_backup_error)?;
    validate_backup_header(&header).map_err(map_backup_error)?;
    let expected_len = u64::try_from(BACKUP_HEADER_LEN)
        .unwrap_or(u64::MAX)
        .saturating_add(u64::from(header.manifest_len))
        .saturating_add(header.payload_len);
    if upload.len() != expected_len {
        return Err(map_backup_error(BackupError::Io(io::Error::new(
            io::ErrorKind::InvalidData,
            "backup length does not match framing",
        ))));
    }

    let mut manifest_json = vec![0; header.manifest_len as usize];
    source
        .read_exact(&mut manifest_json)
        .map_err(BackupError::from)
        .map_err(map_backup_error)?;
    if sha256_bytes(&manifest_json) != header.manifest_sha256 {
        return Err(map_backup_error(BackupError::ManifestHashMismatch));
    }
    let manifest: BackupManifest = serde_json::from_slice(&manifest_json)
        .map_err(|error| map_backup_error(BackupError::InvalidManifest(error.to_string())))?;
    validate_manifest_basics(&manifest)?;

    let candidate_path = temp_backup_path(profile_dir, "candidate", "sqlite3");
    let mut candidate_file = create_private_new(&candidate_path).map_err(storage_error)?;
    let expected_payload_hash =
        decode_sha256_hex(&manifest.payload_sha256).map_err(map_backup_error)?;
    let actual_payload_hash =
        match copy_exact_hashed(&mut source, &mut candidate_file, header.payload_len) {
            Ok(hash) => hash,
            Err(error) => {
                let _ = fs::remove_file(&candidate_path);
                return Err(map_backup_error(BackupError::Io(error)));
            }
        };
    if actual_payload_hash != expected_payload_hash {
        let _ = fs::remove_file(&candidate_path);
        return Err(map_backup_error(BackupError::PayloadHashMismatch));
    }
    candidate_file.sync_all().map_err(storage_error)?;
    drop(candidate_file);

    let candidate = StagedFile::new(candidate_path, header.payload_len);
    let validated = open_and_validate_payload(candidate.path(), &manifest, profile_dir)?;

    // The candidate carries its fresh epoch through the SQLite backup cutover. There is no
    // crash-sensitive post-copy epoch write.
    let event_epoch = TaskId::new().as_uuid().to_string();
    let updated = validated
        .execute(
            "UPDATE app_state SET event_epoch = ?1 WHERE singleton = 1",
            params![event_epoch],
        )
        .map_err(storage_error)?;
    if updated != 1 {
        return Err(RepositoryError::Storage(
            "app_state row missing while preparing restore".into(),
        ));
    }
    checkpoint_wal(&validated)?;
    validate_payload(&validated, &manifest, profile_dir)?;
    drop(validated);
    Ok(candidate)
}

/// Apply a fully prepared SQLite candidate into the live connection.
///
/// On apply failure after the live database was mutated, attempts rollback from a
/// private pre-apply snapshot. Callers must hold the process maintenance barrier.
pub(crate) fn restore_backup(
    connection: &mut Connection,
    profile_dir: &Path,
    candidate: StagedFile,
) -> Result<(), RepositoryError> {
    ensure_backup_dir(profile_dir)?;
    let validated = Connection::open(candidate.path()).map_err(storage_error)?;
    validated
        .pragma_update(None, "foreign_keys", true)
        .map_err(storage_error)?;
    assert_integrity(&validated)?;
    assert_foreign_keys_clean(&validated)?;
    assert_canonical_schema(&validated, profile_dir)?;
    let _settings = read_settings(&validated)?;

    checkpoint_wal(connection)?;
    let rollback_path = temp_backup_path(profile_dir, "rollback", "sqlite3");
    if let Err(error) = connection.backup(MAIN_DB, &rollback_path, None) {
        let _ = fs::remove_file(&rollback_path);
        return Err(storage_error(error));
    }
    if let Err(error) = set_private_file_permissions(&rollback_path) {
        let _ = fs::remove_file(&rollback_path);
        return Err(storage_error(error));
    }

    let apply_result = apply_validated_snapshot(connection, &validated, profile_dir);
    match apply_result {
        Ok(()) => {
            let _ = fs::remove_file(&rollback_path);
            Ok(())
        }
        Err(apply_error) => match rollback_live(connection, &rollback_path) {
            Ok(()) => {
                let _ = fs::remove_file(&rollback_path);
                Err(apply_error)
            }
            Err(rollback_error) => Err(RepositoryError::CatastrophicRestore {
                apply: apply_error.to_string(),
                rollback: rollback_error.to_string(),
                rollback_path: rollback_path.display().to_string(),
            }),
        },
    }
}

fn apply_validated_snapshot(
    live: &mut Connection,
    validated: &Connection,
    profile_dir: &Path,
) -> Result<(), RepositoryError> {
    {
        let backup = Backup::new(validated, live).map_err(storage_error)?;
        backup
            .run_to_completion(BACKUP_STEP_PAGES, BACKUP_STEP_PAUSE, None)
            .map_err(storage_error)?;
    }

    #[cfg(test)]
    record_post_copy_epoch(live)?;

    assert_integrity(live)?;
    assert_foreign_keys_clean(live)?;
    assert_canonical_schema(live, profile_dir)?;
    let _settings = read_settings(live)?;
    let schema_version = read_schema_version(live)?;
    if schema_version != CURRENT_SCHEMA_VERSION {
        return Err(RepositoryError::Storage(format!(
            "restored schema version {schema_version} is not {CURRENT_SCHEMA_VERSION}"
        )));
    }
    checkpoint_wal(live)?;
    Ok(())
}

fn rollback_live(live: &mut Connection, rollback_path: &Path) -> Result<(), RepositoryError> {
    #[cfg(test)]
    if FAIL_ROLLBACK.swap(false, std::sync::atomic::Ordering::SeqCst) {
        return Err(RepositoryError::Storage(
            "injected rollback failure".to_owned(),
        ));
    }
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
    profile_dir: &Path,
) -> Result<Connection, RepositoryError> {
    let connection = Connection::open(path).map_err(storage_error)?;
    connection
        .pragma_update(None, "foreign_keys", true)
        .map_err(storage_error)?;
    validate_payload(&connection, manifest, profile_dir)?;
    Ok(connection)
}

fn validate_payload(
    connection: &Connection,
    manifest: &BackupManifest,
    profile_dir: &Path,
) -> Result<(), RepositoryError> {
    assert_integrity(connection).map_err(|_| invalid_backup())?;
    assert_foreign_keys_clean(connection).map_err(|_| invalid_backup())?;
    assert_canonical_schema(connection, profile_dir).map_err(|_| invalid_backup())?;

    let schema_version = read_schema_version(connection).map_err(|_| invalid_backup())?;
    if schema_version != manifest.schema_version || schema_version != CURRENT_SCHEMA_VERSION {
        return Err(invalid_backup());
    }

    let _settings = read_settings(connection).map_err(|_| invalid_backup())?;
    let inventory = read_inventory(connection).map_err(|_| invalid_backup())?;
    if inventory.task_count != manifest.task_count
        || inventory.project_count != manifest.project_count
        || inventory.tag_count != manifest.tag_count
        || inventory.event_count != manifest.event_count
        || inventory.revision != manifest.revision
    {
        return Err(invalid_backup());
    }
    Ok(())
}

fn validate_manifest_basics(manifest: &BackupManifest) -> Result<(), RepositoryError> {
    if manifest.artifact_version != BACKUP_VERSION {
        return Err(map_backup_error(BackupError::UnsupportedVersion(
            manifest.artifact_version,
        )));
    }
    if manifest.schema_version != CURRENT_SCHEMA_VERSION {
        return Err(map_backup_error(BackupError::UnsupportedVersion(
            manifest.artifact_version,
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
    let count: i64 = connection
        .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
            row.get(0)
        })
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
    settings.validate().map_err(crate::helpers::validation)?;
    Ok(settings)
}

fn normalize_runtime_state(connection: &Connection) -> Result<(), RepositoryError> {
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

#[derive(Debug, PartialEq, Eq)]
struct SchemaObject {
    object_type: String,
    name: String,
    table_name: String,
    sql: String,
}

fn assert_canonical_schema(
    connection: &Connection,
    profile_dir: &Path,
) -> Result<(), RepositoryError> {
    let canonical_path = temp_backup_path(profile_dir, "canonical-schema", "sqlite3");
    let mut canonical = Connection::open(&canonical_path).map_err(storage_error)?;
    let canonical_file = StagedFile::new(canonical_path, 0);
    migration::migrate(&mut canonical, profile_dir).map_err(storage_error)?;
    let expected = read_user_schema(&canonical)?;
    let actual = read_user_schema(connection)?;
    drop(canonical);
    drop(canonical_file);
    if actual != expected {
        return Err(RepositoryError::Storage(
            "backup payload schema does not match the canonical schema".into(),
        ));
    }
    Ok(())
}

fn read_user_schema(connection: &Connection) -> Result<Vec<SchemaObject>, RepositoryError> {
    let mut statement = connection
        .prepare(
            "SELECT type, name, tbl_name, sql
             FROM sqlite_schema
             WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
             ORDER BY type, name",
        )
        .map_err(storage_error)?;
    let rows = statement
        .query_map([], |row| {
            Ok(SchemaObject {
                object_type: row.get(0)?,
                name: row.get(1)?,
                table_name: row.get(2)?,
                sql: row.get::<_, Option<String>>(3)?.unwrap_or_default(),
            })
        })
        .map_err(storage_error)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(storage_error)
}

fn checkpoint_wal(connection: &Connection) -> Result<(), RepositoryError> {
    let (blocked, _log, _checkpointed): (i64, i64, i64) = connection
        .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })
        .map_err(storage_error)?;
    if blocked != 0 {
        return Err(RepositoryError::Storage(
            "wal_checkpoint(TRUNCATE) blocked; cannot stage backup".into(),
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

fn temp_backup_path(profile_dir: &Path, kind: &str, extension: &str) -> PathBuf {
    let stamp = Timestamp::now().to_string().replace(':', "-");
    let unique = TaskId::new().as_uuid().to_string();
    profile_dir
        .join(BACKUPS_DIR)
        .join(format!(".{kind}-{stamp}-{unique}.{extension}"))
}

fn create_private_new(path: &Path) -> io::Result<File> {
    if let Some(parent) = path.parent() {
        ensure_private_dir(parent)?;
    }
    let mut options = OpenOptions::new();
    options.create_new(true).write(true).read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options.open(path)?;
    set_private_file_permissions(path)?;
    Ok(file)
}

fn hash_file(path: &Path) -> Result<[u8; 32], RepositoryError> {
    let mut file = File::open(path).map_err(storage_error)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0; COPY_BUFFER_BYTES];
    loop {
        let read = file.read(&mut buffer).map_err(storage_error)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hasher.finalize().into())
}

fn copy_exact_hashed(
    reader: &mut impl Read,
    writer: &mut impl Write,
    len: u64,
) -> io::Result<[u8; 32]> {
    let mut remaining = len;
    let mut hasher = Sha256::new();
    let mut buffer = [0; COPY_BUFFER_BYTES];
    while remaining > 0 {
        let wanted =
            usize::try_from(remaining.min(COPY_BUFFER_BYTES as u64)).unwrap_or(COPY_BUFFER_BYTES);
        let read = reader.read(&mut buffer[..wanted])?;
        if read == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "truncated backup payload",
            ));
        }
        writer.write_all(&buffer[..read])?;
        hasher.update(&buffer[..read]);
        remaining -= read as u64;
    }
    Ok(hasher.finalize().into())
}

fn hex_digest(bytes: [u8; 32]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(64);
    for byte in bytes {
        output.push(char::from(HEX[(byte >> 4) as usize]));
        output.push(char::from(HEX[(byte & 0x0f) as usize]));
    }
    output
}

fn invalid_backup() -> RepositoryError {
    RepositoryError::Validation(junban_domain::ValidationError::Invalid {
        field: "backup",
        reason: "invalid or unsupported backup artifact",
    })
}

fn map_backup_error(error: BackupError) -> RepositoryError {
    match error {
        BackupError::InvalidMagic
        | BackupError::UnsupportedVersion(_)
        | BackupError::ManifestTooLarge(_)
        | BackupError::PayloadTooLarge(_)
        | BackupError::ManifestHashMismatch
        | BackupError::PayloadHashMismatch
        | BackupError::InvalidManifest(_)
        | BackupError::Io(_) => invalid_backup(),
    }
}

#[cfg(test)]
static RESTORE_FAULT_TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
#[cfg(test)]
static POST_COPY_EPOCH: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
#[cfg(test)]
static FAIL_AFTER_COPY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
#[cfg(test)]
static FAIL_ROLLBACK: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(test)]
fn record_post_copy_epoch(connection: &Connection) -> Result<(), RepositoryError> {
    let epoch: String = connection
        .query_row(
            "SELECT event_epoch FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    *POST_COPY_EPOCH.lock().expect("post-copy epoch poisoned") = Some(epoch);
    if FAIL_AFTER_COPY.swap(false, std::sync::atomic::Ordering::SeqCst) {
        return Err(RepositoryError::Storage(
            "injected failure immediately after SQLite copy".into(),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ProfileOwner;
    use junban_app::Repository;
    use junban_domain::{
        OperationId, TaskDraft, TaskTitle, frame_backup_envelope, parse_backup_envelope, sha256_hex,
    };
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_profile() -> (TempDir, ProfileOwner) {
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
    async fn backup_restore_round_trip_rotates_epoch_before_cutover() {
        let _serial = RESTORE_FAULT_TEST_LOCK.lock().await;
        *POST_COPY_EPOCH.lock().expect("post-copy epoch poisoned") = None;
        FAIL_AFTER_COPY.store(false, std::sync::atomic::Ordering::SeqCst);
        let (dir, owner) = temp_profile();
        let repo = owner.repository();
        let now = Timestamp::now();
        let op = OperationId::parse(&uuid::Uuid::new_v4().to_string()).unwrap();
        let draft = TaskDraft::new(TaskTitle::new("Backup me").unwrap());
        repo.create_task(op, junban_domain::TaskId::new(), draft, now)
            .await
            .unwrap();

        let epoch_before = repo.get_sync_state().await.unwrap().event_epoch;
        let backup = repo.create_backup().await.unwrap();
        assert!(
            fs::read(backup.path())
                .unwrap()
                .starts_with(junban_domain::BACKUP_MAGIC)
        );
        let prepared = repo.prepare_restore(backup).await.unwrap();
        repo.restore_backup(prepared).await.unwrap();
        let epoch_after = repo.get_sync_state().await.unwrap().event_epoch;
        assert_ne!(epoch_before, epoch_after);
        assert_eq!(
            POST_COPY_EPOCH.lock().unwrap().as_deref(),
            Some(epoch_after.as_str()),
            "the copied database already has the rotated epoch at the old post-copy boundary"
        );
        assert!(dir.path().join("junban.sqlite3").exists());
    }

    fn rewrite_backup_payload(dir: &TempDir, backup: &StagedFile, sql: &str) -> StagedFile {
        let bytes = fs::read(backup.path()).unwrap();
        let (mut manifest, payload) = parse_backup_envelope(&bytes).unwrap();
        let sqlite_path = dir.path().join("hostile.sqlite3");
        fs::write(&sqlite_path, payload).unwrap();
        let connection = Connection::open(&sqlite_path).unwrap();
        connection.execute_batch(sql).unwrap();
        drop(connection);
        let payload = fs::read(&sqlite_path).unwrap();
        manifest.payload_sha256 = sha256_hex(&payload);
        let framed = frame_backup_envelope(&manifest, &payload).unwrap();
        let path = dir
            .path()
            .join(format!("hostile-{}.junban-backup", TaskId::new()));
        fs::write(&path, &framed).unwrap();
        StagedFile::new(path, framed.len() as u64)
    }

    #[tokio::test]
    async fn post_copy_failure_has_rotated_candidate_epoch_and_reopens_rolled_back_live_state() {
        let _serial = RESTORE_FAULT_TEST_LOCK.lock().await;
        *POST_COPY_EPOCH.lock().expect("post-copy epoch poisoned") = None;
        FAIL_AFTER_COPY.store(false, std::sync::atomic::Ordering::SeqCst);
        let (dir, owner) = temp_profile();
        let repo = owner.repository();
        let epoch_before = repo.get_sync_state().await.unwrap().event_epoch;
        let backup = repo.create_backup().await.unwrap();

        let later_id = TaskId::new();
        repo.create_task(
            OperationId::parse(&uuid::Uuid::new_v4().to_string()).unwrap(),
            later_id,
            TaskDraft::new(TaskTitle::new("live after backup").unwrap()),
            Timestamp::now(),
        )
        .await
        .unwrap();
        let prepared = repo.prepare_restore(backup).await.unwrap();
        FAIL_AFTER_COPY.store(true, std::sync::atomic::Ordering::SeqCst);
        let error = repo.restore_backup(prepared).await.unwrap_err();
        assert!(matches!(error, RepositoryError::Storage(_)));
        let copied_epoch = POST_COPY_EPOCH.lock().unwrap().clone().unwrap();
        assert_ne!(copied_epoch, epoch_before);

        drop(repo);
        drop(owner);
        let reopened = ProfileOwner::open(dir.path()).unwrap();
        let reopened_repo = reopened.repository();
        assert_eq!(
            reopened_repo.get_sync_state().await.unwrap().event_epoch,
            epoch_before
        );
        assert!(reopened_repo.get_task(later_id).await.is_ok());
    }

    #[tokio::test]
    async fn apply_and_rollback_failure_is_typed_catastrophic_and_retains_snapshot() {
        let _serial = RESTORE_FAULT_TEST_LOCK.lock().await;
        FAIL_AFTER_COPY.store(false, std::sync::atomic::Ordering::SeqCst);
        FAIL_ROLLBACK.store(false, std::sync::atomic::Ordering::SeqCst);
        let (_dir, owner) = temp_profile();
        let repo = owner.repository();
        let prepared = repo
            .prepare_restore(repo.create_backup().await.unwrap())
            .await
            .unwrap();

        FAIL_AFTER_COPY.store(true, std::sync::atomic::Ordering::SeqCst);
        FAIL_ROLLBACK.store(true, std::sync::atomic::Ordering::SeqCst);
        let error = repo.restore_backup(prepared).await.unwrap_err();
        let RepositoryError::CatastrophicRestore { rollback_path, .. } = error else {
            panic!("expected catastrophic restore error, got {error}");
        };
        assert!(Path::new(&rollback_path).exists());
    }

    #[tokio::test]
    async fn restore_preflight_rejects_noncanonical_user_schema_without_mutating_live() {
        let attacks = [
            "CREATE TRIGGER hostile AFTER INSERT ON tasks BEGIN DELETE FROM tasks; END;",
            "CREATE TABLE hostile(value TEXT);",
            "DROP INDEX idx_tasks_status;",
            "PRAGMA writable_schema=ON; UPDATE sqlite_schema SET sql = sql || ' ' WHERE type='table' AND name='tasks'; PRAGMA writable_schema=OFF;",
        ];
        for attack in attacks {
            let (dir, owner) = temp_profile();
            let repo = owner.repository();
            let epoch_before = repo.get_sync_state().await.unwrap().event_epoch;
            let backup = repo.create_backup().await.unwrap();
            let hostile = rewrite_backup_payload(&dir, &backup, attack);
            let error = repo.prepare_restore(hostile).await.unwrap_err();
            assert!(
                matches!(error, RepositoryError::Validation(_)),
                "{attack}: {error}"
            );
            assert_eq!(
                repo.get_sync_state().await.unwrap().event_epoch,
                epoch_before
            );
        }
    }

    #[tokio::test]
    async fn restore_rejects_truncated_envelope() {
        let (dir, owner) = temp_profile();
        let path = dir.path().join("backups").join("bad.junban-backup");
        ensure_private_dir(path.parent().unwrap()).unwrap();
        fs::write(&path, b"JNBK").unwrap();
        let upload = StagedFile::new(path, 4);
        let err = owner
            .repository()
            .prepare_restore(upload)
            .await
            .unwrap_err();
        assert!(matches!(err, RepositoryError::Validation(_)));
    }
}
