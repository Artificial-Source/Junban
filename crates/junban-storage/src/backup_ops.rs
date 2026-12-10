//! Complete profile backup and atomic restore via private disk staging.

use crate::event_validation::{
    parse_canonical_ai_id, validate_committed_event, validate_event_type, validate_task_ids,
    validate_task_value, validate_time_block_value, validate_time_slot_value,
};
use crate::migration::CURRENT_SCHEMA_VERSION;
use crate::rows::{TASK_COLUMNS, storage_error, task_from_row};
use crate::{advise_dont_need_pages, ensure_private_dir, migration};
use jiff::{Timestamp, ToSpan};
use junban_app::{
    CommittedEvent, CommittedMutation, CommittedPluginInvocation, EventType, RepositoryError,
    ResourceSnapshot, StagedFile,
};
use junban_domain::{
    AI_APPROVAL_LIFETIME_SECS, AI_MEMORIES_PER_PROFILE_MAX, AI_MEMORY_BYTES_MAX,
    AI_MEMORY_CONTENT_BYTES_MAX, AI_MESSAGE_CONTENT_JSON_BYTES_MAX, AI_MESSAGES_PER_SESSION_MAX,
    AI_PENDING_APPROVAL_CONTENT_BYTES_MAX, AI_PENDING_APPROVALS_MAX, AI_PROFILE_CONTENT_BYTES_MAX,
    AI_PROVIDER_ID_BYTES_MAX, AI_SESSION_CONTENT_BYTES_MAX, AI_SESSION_TITLE_BYTES_MAX,
    AI_SESSIONS_PER_PROFILE_MAX, AI_TOOL_ARGUMENTS_BYTES_MAX, AI_USER_INPUT_BYTES_MAX,
    AiApprovalId, AiApprovalStatus, AiMemory, AiMemoryId, AiMessageContent, AiMessageId,
    AiMessageRole, AiMessageStatus, AiRunId, AiRunPhase, AiSession, AiSessionId, AiSessionStatus,
    AiTurnId, AppSettings, BACKUP_HEADER_LEN, BACKUP_VERSION, BackupError, BackupHeader,
    BackupManifest, CommentBody, CommentId, EntityName, HexColor, MAX_BACKUP_MANIFEST_BYTES,
    MAX_BACKUP_PAYLOAD_BYTES, MAX_TAGS_PER_TASK, MarkdownText, OperationId, ProjectId,
    RecurrenceRule, ReminderFenceTerm, ReminderOccurrence, ReminderOccurrenceState, SavedFilterId,
    SectionId, TagId, TagName, Task, TaskId, TaskTitle, TemplateId, TimeBlockId, TimeSlotId,
    ai_approval_action_hash, decode_sha256_hex, read_backup_header, sha256_bytes,
    validate_backup_header, write_backup_header,
};
use rusqlite::backup::{Backup, NO_PROGRESS, StepResult};
use rusqlite::config::DbConfig;
use rusqlite::limits::Limit;
use rusqlite::{Connection, MAIN_DB, OpenFlags, OptionalExtension, Transaction, params};
use sha2::{Digest, Sha256};
use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use std::{fs, io};

pub(crate) const BACKUPS_DIR: &str = "backups";
const SETTINGS_KEY: &str = "settings_json";
const BACKUP_STEP_PAGES: i32 = 64;
const BACKUP_STEP_PAUSE: Duration = Duration::from_millis(0);
const COPY_BUFFER_BYTES: usize = 64 * 1024;

// A slow read on a quiet profile does not starve a checkpoint. Bound its age
// only after it pins more than about one normal checkpoint's worth of writes.
const MAX_SNAPSHOT_AGE: Duration = Duration::from_secs(120);
const AGED_SNAPSHOT_WAL_GROWTH: u64 = 1024 * 1024;
const MAX_PINNED_WAL_GROWTH: u64 = 64 * 1024 * 1024;
const SNAPSHOT_BUDGET_ERROR: &str = "live snapshot exceeded its time or WAL budget";

struct SnapshotBudget {
    wal: PathBuf,
    deadline: Instant,
    aged_wal_len: u64,
    max_wal_len: u64,
    interrupted: OnceLock<RepositoryError>,
}

impl SnapshotBudget {
    fn new(database: &Path) -> Result<Self, RepositoryError> {
        let mut wal = database.as_os_str().to_owned();
        wal.push("-wal");
        let wal = PathBuf::from(wal);
        let initial_len = Self::wal_len(&wal)?;
        Ok(Self {
            wal,
            deadline: Instant::now() + MAX_SNAPSHOT_AGE,
            aged_wal_len: initial_len.saturating_add(AGED_SNAPSHOT_WAL_GROWTH),
            max_wal_len: initial_len.saturating_add(MAX_PINNED_WAL_GROWTH),
            interrupted: OnceLock::new(),
        })
    }

    fn wal_len(path: &Path) -> Result<u64, RepositoryError> {
        match fs::metadata(path) {
            Ok(file) => Ok(file.len()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(0),
            Err(error) => Err(storage_error(error)),
        }
    }

    fn check(&self) -> Result<(), RepositoryError> {
        let wal_len = Self::wal_len(&self.wal)?;
        if wal_len > self.max_wal_len
            || (wal_len > self.aged_wal_len && Instant::now() >= self.deadline)
        {
            return Err(RepositoryError::Storage(SNAPSHOT_BUDGET_ERROR.into()));
        }
        Ok(())
    }
}

#[cfg(test)]
pub(crate) fn create_backup(
    source: &Connection,
    profile_dir: &Path,
) -> Result<StagedFile, RepositoryError> {
    create_snapshot_backup(
        Path::new(source.path().expect("file-backed backup fixture")),
        profile_dir,
        || {},
    )
}

/// Validate and copy the very same live read transaction. Release it before
/// touching runtime state, validating the normalized copy or doing file I/O for delivery.
pub(super) fn create_snapshot_backup(
    database: &Path,
    profile_dir: &Path,
    pinned: impl FnOnce(),
) -> Result<StagedFile, RepositoryError> {
    backup_with_budget(
        database,
        profile_dir,
        SnapshotBudget::new(database)?,
        pinned,
    )
}

fn backup_with_budget(
    database: &Path,
    profile_dir: &Path,
    budget: SnapshotBudget,
    pinned: impl FnOnce(),
) -> Result<StagedFile, RepositoryError> {
    let mut reader = Connection::open_with_flags(database, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(storage_error)?;
    reader.busy_timeout(Duration::ZERO).map_err(storage_error)?;
    let budget = Arc::new(budget);
    let sql_budget = Arc::clone(&budget);
    // Short keyset queries must see the deadline too, without stat-ing the WAL
    // on every row. The page copy below checks separately (it runs no SQL VM).
    let mut next_check = Instant::now();
    reader
        .progress_handler(
            256,
            Some(move || {
                let now = Instant::now();
                if now < next_check {
                    return false;
                }
                next_check = now + Duration::from_millis(50);
                if let Err(error) = sql_budget.check() {
                    // SQLite only reports "interrupted"; keep the actual reason.
                    let _ = sql_budget.interrupted.set(error);
                    return true;
                }
                false
            }),
        )
        .map_err(storage_error)?;
    backup_from_reader(reader, profile_dir, &budget, pinned)
        .map_err(|error| budget.interrupted.get().cloned().unwrap_or(error))
}

fn backup_from_reader(
    mut reader: Connection,
    profile_dir: &Path,
    budget: &SnapshotBudget,
    pinned: impl FnOnce(),
) -> Result<StagedFile, RepositoryError> {
    let source = reader.transaction().map_err(storage_error)?;
    let revision = crate::read_sync_state(&source)?.revision;
    pinned();
    ensure_backup_dir(profile_dir)?;
    let source_len: i64 = source
        .query_row(
            "SELECT page_count * page_size FROM pragma_page_count(), pragma_page_size()",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    let source_len = u64::try_from(source_len).map_err(storage_error)?;
    if source_len > MAX_BACKUP_PAYLOAD_BYTES {
        return Err(map_backup_error(BackupError::PayloadTooLarge(source_len)));
    }
    assert_canonical_schema(&source, profile_dir)?;
    assert_integrity(&source)?;
    assert_foreign_keys_clean(&source)?;
    validate_authoritative_transaction(&source)?;
    let schema_version = read_schema_version(&source)?;
    if schema_version != CURRENT_SCHEMA_VERSION {
        return Err(RepositoryError::Storage(format!(
            "cannot backup schema version {schema_version}; expected {CURRENT_SCHEMA_VERSION}"
        )));
    }

    let payload_path = temp_backup_path(profile_dir, "payload", "sqlite3");
    drop(crate::create_owner_private_file(&payload_path).map_err(storage_error)?);
    let payload = StagedFile::new(payload_path, 0);
    let mut snapshot = Connection::open(payload.path()).map_err(storage_error)?;
    {
        let backup = Backup::new(&source, &mut snapshot).map_err(storage_error)?;
        loop {
            budget.check()?;
            match backup.step(BACKUP_STEP_PAGES).map_err(storage_error)? {
                StepResult::Done => break,
                StepResult::More => (),
                _ => return Err(RepositoryError::Storage("backup snapshot is busy".into())),
            }
        }
    }
    source.commit().map_err(storage_error)?;
    drop(reader);
    snapshot
        .pragma_update(None, "foreign_keys", true)
        .map_err(storage_error)?;
    normalize_runtime_state(&snapshot)?;
    normalize_reconciliation_subjects(&snapshot, None)?;
    checkpoint_wal(&snapshot)?;
    assert_integrity(&snapshot)?;
    assert_foreign_keys_clean(&snapshot)?;
    assert_canonical_schema(&snapshot, profile_dir)?;
    validate_authoritative_rows(&snapshot)?;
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
        revision,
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
    let artifact_file = crate::create_owner_private_file(&artifact_path).map_err(storage_error)?;
    let artifact = StagedFile::new(
        artifact_path,
        BACKUP_HEADER_LEN as u64 + u64::from(manifest_len) + payload_len,
    );
    let mut file = artifact_file;
    let header = BackupHeader {
        magic: *junban_domain::BACKUP_MAGIC,
        version: BACKUP_VERSION,
        manifest_len,
        manifest_sha256: sha256_bytes(&manifest_json),
        payload_len,
    };
    write_backup_header(&header, &mut file).map_err(storage_error)?;
    file.write_all(&manifest_json).map_err(storage_error)?;
    let copied = io::copy(
        &mut File::open(payload.path()).map_err(storage_error)?,
        &mut file,
    )
    .map_err(storage_error)?;
    if copied != payload_len {
        return Err(RepositoryError::Storage(
            "backup snapshot length changed".into(),
        ));
    }
    file.sync_all().map_err(storage_error)?;
    Ok(artifact)
}

/// Whether a backup file was written by this version of Junban for the current database
/// layout, judged from its small header and manifest alone. Restore refuses any other.
pub(crate) fn is_restorable_backup(path: &Path) -> bool {
    let Ok(mut file) = File::open(path) else {
        return false;
    };
    let Ok(header) = read_backup_header(&mut file) else {
        return false;
    };
    if validate_backup_header(&header).is_err() {
        return false;
    }
    let mut manifest_json = vec![0; header.manifest_len as usize];
    if file.read_exact(&mut manifest_json).is_err()
        || sha256_bytes(&manifest_json) != header.manifest_sha256
    {
        return false;
    }
    serde_json::from_slice::<BackupManifest>(&manifest_json).is_ok_and(|manifest| {
        manifest.artifact_version == BACKUP_VERSION
            && manifest.schema_version == CURRENT_SCHEMA_VERSION
    })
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

    let expected_payload_hash =
        decode_sha256_hex(&manifest.payload_sha256).map_err(map_backup_error)?;
    let candidate_path = temp_backup_path(profile_dir, "candidate", "sqlite3");
    let file = crate::create_owner_private_file(&candidate_path).map_err(storage_error)?;
    let candidate = StagedFile::new(candidate_path, header.payload_len);
    // The open handle must drop before cleanup (including on Windows).
    let mut file = file;
    let actual_payload_hash = copy_exact_hashed(&mut source, &mut file, header.payload_len)
        .map_err(BackupError::from)
        .map_err(map_backup_error)?;
    if actual_payload_hash != expected_payload_hash {
        return Err(map_backup_error(BackupError::PayloadHashMismatch));
    }
    sync_candidate(&file).map_err(storage_error)?;
    drop(file);
    let sidecars = CandidateSidecars(candidate.path());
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
    // Candidate restore validation clears credential bindings and forces AI/cloud
    // speech disabled while preserving non-secret preferences/chat/memory data.
    normalize_runtime_state(&validated)?;
    sanitize_restored_ai_state(&validated)?;
    sanitize_restored_plugin_state(&validated, &event_epoch)?;
    normalize_reconciliation_subjects(&validated, None)?;
    checkpoint_wal(&validated)?;
    validate_payload(&validated, &manifest)?;
    drop(validated);
    drop(sidecars);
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
    let _sidecars = CandidateSidecars::for_private_candidate(candidate.path(), profile_dir);
    let validated = open_catalog_verified(candidate.path(), profile_dir)?;
    validate_recovery_database(&validated)?;

    checkpoint_wal(connection)?;
    let rollback_path = temp_backup_path(profile_dir, "rollback", "sqlite3");
    drop(crate::create_owner_private_file(&rollback_path).map_err(storage_error)?);
    if let Err(error) = connection.backup(MAIN_DB, &rollback_path, NO_PROGRESS) {
        let _ = fs::remove_file(&rollback_path);
        return Err(storage_error(error));
    }
    // Durability first, then drop clean rollback pages from the page cache so apply
    // does not retain three full DB images (candidate + rollback + live). The file
    // stays on disk and is re-read if apply fails.
    if let Err(error) = fsync_and_drop_page_cache(&rollback_path) {
        let _ = fs::remove_file(&rollback_path);
        return Err(storage_error(error));
    }

    let apply_result = apply_validated_snapshot(connection, &validated, profile_dir);
    match apply_result {
        Ok(()) => {
            let _ = fs::remove_file(&rollback_path);
            // A successful retry from the running recovery boundary is the only normal-worker
            // path that clears a prior catastrophic marker.
            crate::clear_recovery_required(profile_dir)?;
            Ok(())
        }
        Err(apply_error) => match rollback_live(connection, &rollback_path, profile_dir) {
            Ok(()) => {
                let _ = fs::remove_file(&rollback_path);
                Err(RepositoryError::RestoreRolledBack(apply_error.to_string()))
            }
            Err(rollback_error) => {
                // Fail closed across process death even when the damaged SQLite file remains
                // openable. The marker rename and parent-directory fsync complete before the
                // recovery_required error can leave this worker.
                crate::persist_recovery_required(profile_dir)?;
                Err(RepositoryError::CatastrophicRestore {
                    apply: apply_error.to_string(),
                    rollback: rollback_error.to_string(),
                    rollback_path: rollback_path.display().to_string(),
                })
            }
        },
    }
}

/// SQLite may create sidecars even on a read-only open of a WAL-mode candidate
/// and leave them behind on close. Keep this guard outside the connection's scope.
struct CandidateSidecars<'a>(&'a Path);

impl<'a> CandidateSidecars<'a> {
    fn for_private_candidate(path: &'a Path, profile_dir: &Path) -> Option<Self> {
        let dir = path.parent()?;
        let name = path.file_name()?.to_str()?;
        if dir.file_name() == Some(OsStr::new(BACKUPS_DIR))
            && dir.parent() == Some(profile_dir)
            && name.starts_with(".candidate-")
            && name.ends_with(".sqlite3")
        {
            Some(Self(path))
        } else {
            None
        }
    }
}

impl Drop for CandidateSidecars<'_> {
    fn drop(&mut self) {
        let mut sidecar = OsString::with_capacity(self.0.as_os_str().len() + "-journal".len());
        for suffix in ["-wal", "-shm", "-journal"] {
            sidecar.push(self.0);
            sidecar.push(suffix);
            let _ = fs::remove_file(&sidecar);
            sidecar.clear();
        }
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
    record_post_copy_epoch(live, profile_dir)?;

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

/// Fsync a private rollback snapshot, then advise the kernel to drop its clean pages.
fn fsync_and_drop_page_cache(path: &Path) -> io::Result<()> {
    advise_dont_need_pages(&crate::sync_existing_file(path)?)
}

#[cfg_attr(not(test), allow(unused_variables))]
fn rollback_live(
    live: &mut Connection,
    rollback_path: &Path,
    profile_dir: &Path,
) -> Result<(), RepositoryError> {
    #[cfg(test)]
    if take_fault(&FAIL_ROLLBACK, profile_dir) {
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

// The SQLite limits also apply while preparing the very first statement, when
// SQLite itself parses DDL. None of these catalog-only budgets limit user data.
const CATALOG_OBJECTS_MAX: i32 = 256;
const CATALOG_ROW_BYTES_MAX: i32 = 16 * 1024;

fn open_catalog_verified(path: &Path, profile_dir: &Path) -> Result<Connection, RepositoryError> {
    let mut catalog = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(storage_error)?;
    for (config, enabled) in [
        (DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true),
        (DbConfig::SQLITE_DBCONFIG_TRUSTED_SCHEMA, false),
        (DbConfig::SQLITE_DBCONFIG_ENABLE_TRIGGER, false),
        (DbConfig::SQLITE_DBCONFIG_ENABLE_VIEW, false),
    ] {
        catalog
            .set_db_config(config, enabled)
            .map_err(storage_error)?;
    }
    for (limit, bound) in [
        (Limit::SQLITE_LIMIT_SCHEMA, CATALOG_OBJECTS_MAX),
        (Limit::SQLITE_LIMIT_LENGTH, CATALOG_ROW_BYTES_MAX),
        (Limit::SQLITE_LIMIT_SQL_LENGTH, CATALOG_ROW_BYTES_MAX),
        (Limit::SQLITE_LIMIT_COLUMN, 128),
        (Limit::SQLITE_LIMIT_EXPR_DEPTH, 64),
        (Limit::SQLITE_LIMIT_PARSER_DEPTH, 128),
        (Limit::SQLITE_LIMIT_ATTACHED, 0),
    ] {
        catalog.set_limit(limit, bound).map_err(storage_error)?;
    }
    let mut ticks = 0;
    catalog
        .progress_handler(
            1000,
            Some(move || {
                ticks += 1;
                ticks > 1000
            }),
        )
        .map_err(storage_error)?;
    assert_canonical_schema(&catalog, profile_dir)?;
    drop(catalog);

    open_verified_connection(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
}

fn open_verified_connection(path: &Path, flags: OpenFlags) -> Result<Connection, RepositoryError> {
    let connection = Connection::open_with_flags(path, flags).map_err(storage_error)?;
    connection
        .set_db_config(DbConfig::SQLITE_DBCONFIG_TRUSTED_SCHEMA, false)
        .map_err(storage_error)?;
    connection
        .pragma_update(None, "foreign_keys", true)
        .map_err(storage_error)?;
    Ok(connection)
}

fn open_and_validate_payload(
    path: &Path,
    manifest: &BackupManifest,
    profile_dir: &Path,
) -> Result<Connection, RepositoryError> {
    let connection = open_catalog_verified(path, profile_dir).map_err(|_| invalid_backup())?;
    validate_payload(&connection, manifest)?;
    drop(connection);
    // No writable open until the private candidate has passed the full preflight.
    open_verified_connection(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
}

fn validate_payload(
    connection: &Connection,
    manifest: &BackupManifest,
) -> Result<(), RepositoryError> {
    assert_integrity(connection).map_err(|_| invalid_backup())?;
    assert_foreign_keys_clean(connection).map_err(|_| invalid_backup())?;

    let schema_version = read_schema_version(connection).map_err(|_| invalid_backup())?;
    if schema_version != manifest.schema_version || schema_version != CURRENT_SCHEMA_VERSION {
        return Err(invalid_backup());
    }

    // Portable backups have exactly one settings row. Never admit local scheduling
    // state from an uploaded database, even if the value happens to be well formed.
    if table_count(connection, "app_settings")? != 1 {
        return Err(invalid_backup());
    }
    validate_authoritative_rows(connection).map_err(|_| invalid_backup())?;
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
    manifest
        .created_at
        .parse::<Timestamp>()
        .map_err(|_| invalid_backup())?;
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

const VALIDATION_PAGE_ROWS: i64 = 128;

/// Validate authoritative row values, serialized mutation material, and the event head without
/// ever retaining more than one small keyset page plus one row payload.
fn validate_authoritative_rows(connection: &Connection) -> Result<(), RepositoryError> {
    let tx = connection.unchecked_transaction().map_err(storage_error)?;
    validate_authoritative_transaction(&tx)?;
    tx.commit().map_err(storage_error)
}

fn validate_authoritative_transaction(tx: &Transaction<'_>) -> Result<(), RepositoryError> {
    let (event_epoch, head): (String, i64) = tx
        .query_row(
            "SELECT event_epoch, global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(storage_error)?;
    if table_count(tx, "app_state")? != 1 {
        return Err(RepositoryError::Storage(
            "app_state must contain one row".to_owned(),
        ));
    }
    TaskId::parse(&event_epoch).map_err(storage_error)?;
    let head = u64::try_from(head).map_err(storage_error)?;

    validate_serialized_size_bounds(tx)?;
    validate_migration_rows(tx)?;
    validate_settings_rows(tx)?;
    validate_ai_rows(tx)?;
    validate_loaded_entities(tx, head)?;
    validate_relation_and_control_rows(tx, head)?;
    validate_event_rows(tx, head)?;
    validate_receipt_rows(tx, head)?;
    validate_graph_invariants(tx)?;
    crate::plugin_validation::validate_plugin_authority(tx)
}

fn validate_serialized_size_bounds(tx: &Transaction<'_>) -> Result<(), RepositoryError> {
    let oversized_event: bool = tx
        .query_row(
            "SELECT EXISTS(
                SELECT 1 FROM events
                WHERE LENGTH(CAST(event_json AS BLOB)) > ?1)",
            [i64::try_from(crate::tx::EVENT_JSON_MAX_BYTES).map_err(storage_error)?],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    let oversized_receipt: bool = tx
        .query_row(
            "SELECT EXISTS(
                SELECT 1 FROM operation_receipts AS receipt
                LEFT JOIN operation_undo AS undo
                    ON undo.source_operation_id = receipt.operation_id
                WHERE LENGTH(CAST(receipt.request_json AS BLOB))
                    + LENGTH(CAST(receipt.response_json AS BLOB))
                    + COALESCE(LENGTH(CAST(undo.inverse_json AS BLOB)), 0)
                    + COALESCE(LENGTH(CAST(undo.post_image_json AS BLOB)), 0) > ?1)",
            [i64::try_from(crate::tx::RECEIPT_MATERIAL_MAX_BYTES).map_err(storage_error)?],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    let oversized_settings: bool = tx
        .query_row(
            "SELECT EXISTS(
                SELECT 1 FROM app_settings
                WHERE LENGTH(CAST(value_json AS BLOB)) > ?1)",
            [i64::try_from(crate::tx::EVENT_JSON_MAX_BYTES).map_err(storage_error)?],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    if oversized_event || oversized_receipt || oversized_settings {
        return Err(RepositoryError::Storage(
            "serialized authoritative material exceeds its bound".to_owned(),
        ));
    }
    Ok(())
}

fn validate_migration_rows(tx: &Transaction<'_>) -> Result<(), RepositoryError> {
    let mut statement = tx
        .prepare("SELECT version, applied_at FROM schema_migrations ORDER BY version")
        .map_err(storage_error)?;
    let mut rows = statement.query([]).map_err(storage_error)?;
    let mut expected = 1_i64;
    while let Some(row) = rows.next().map_err(storage_error)? {
        let version: i64 = row.get(0).map_err(storage_error)?;
        let applied_at: String = row.get(1).map_err(storage_error)?;
        if version != expected {
            return Err(RepositoryError::Storage(
                "schema migration history is not contiguous".to_owned(),
            ));
        }
        applied_at.parse::<Timestamp>().map_err(storage_error)?;
        expected += 1;
    }
    if expected - 1 != CURRENT_SCHEMA_VERSION {
        return Err(RepositoryError::Storage(
            "schema migration history is incomplete".to_owned(),
        ));
    }
    Ok(())
}

fn validate_settings_rows(tx: &Transaction<'_>) -> Result<(), RepositoryError> {
    let mut statement = tx
        .prepare("SELECT key, value_json, updated_at FROM app_settings ORDER BY key")
        .map_err(storage_error)?;
    let mut rows = statement.query([]).map_err(storage_error)?;
    let mut found_settings = false;
    while let Some(row) = rows.next().map_err(storage_error)? {
        let key: String = row.get(0).map_err(storage_error)?;
        let json: String = row.get(1).map_err(storage_error)?;
        let updated_at: String = row.get(2).map_err(storage_error)?;
        updated_at.parse::<Timestamp>().map_err(storage_error)?;
        if key == crate::settings_ops::SKIPPED_BACKUP_DATE {
            serde_json::from_str::<jiff::civil::Date>(&json).map_err(storage_error)?;
            continue;
        }
        if key != SETTINGS_KEY {
            return Err(RepositoryError::Storage("unknown settings row".to_owned()));
        }
        let settings: AppSettings = serde_json::from_str(&json).map_err(storage_error)?;
        settings.validate().map_err(crate::helpers::validation)?;
        found_settings = true;
    }
    if !found_settings {
        return Err(RepositoryError::Storage(
            "settings_json row missing".to_owned(),
        ));
    }
    Ok(())
}

fn validate_ai_rows(tx: &Transaction<'_>) -> Result<(), RepositoryError> {
    // Reject oversized cells using SQLite's byte-length primitive before Rust loads
    // any hostile text. Every later row allocation is therefore independently bounded.
    let oversized: bool = tx
        .query_row(
            "SELECT
                EXISTS(SELECT 1 FROM ai_sessions WHERE
                    LENGTH(CAST(id AS BLOB)) > 64
                    OR LENGTH(CAST(title AS BLOB)) > ?1
                    OR LENGTH(CAST(status AS BLOB)) > 32
                    OR LENGTH(CAST(created_at AS BLOB)) > 64
                    OR LENGTH(CAST(updated_at AS BLOB)) > 64
                    OR LENGTH(CAST(COALESCE(last_message_at, '') AS BLOB)) > 64)
                OR EXISTS(SELECT 1 FROM ai_messages WHERE
                    LENGTH(CAST(id AS BLOB)) > 64
                    OR LENGTH(CAST(session_id AS BLOB)) > 64
                    OR LENGTH(CAST(turn_id AS BLOB)) > 64
                    OR LENGTH(CAST(role AS BLOB)) > 32
                    OR LENGTH(CAST(status AS BLOB)) > 32
                    OR LENGTH(CAST(content_json AS BLOB)) > ?2
                    OR LENGTH(CAST(created_at AS BLOB)) > 64
                    OR LENGTH(CAST(updated_at AS BLOB)) > 64)
                OR EXISTS(SELECT 1 FROM ai_memories WHERE
                    LENGTH(CAST(id AS BLOB)) > 64
                    OR LENGTH(CAST(content AS BLOB)) > ?3
                    OR LENGTH(CAST(created_at AS BLOB)) > 64
                    OR LENGTH(CAST(updated_at AS BLOB)) > 64)
                OR EXISTS(SELECT 1 FROM ai_session_memories WHERE
                    LENGTH(CAST(session_id AS BLOB)) > 64
                    OR LENGTH(CAST(memory_id AS BLOB)) > 64)
                OR EXISTS(SELECT 1 FROM ai_tool_approvals WHERE
                    LENGTH(CAST(id AS BLOB)) > 64
                    OR LENGTH(CAST(session_id AS BLOB)) > 64
                    OR LENGTH(CAST(turn_id AS BLOB)) > 64
                    OR LENGTH(CAST(run_id AS BLOB)) > 64
                    OR LENGTH(CAST(tool_name AS BLOB)) > ?4
                    OR LENGTH(CAST(arguments_json AS BLOB)) > ?5
                    OR LENGTH(CAST(action_hash AS BLOB)) > 64
                    OR LENGTH(CAST(status AS BLOB)) > 32
                    OR LENGTH(CAST(expires_at AS BLOB)) > 64
                    OR LENGTH(CAST(COALESCE(operation_id, '') AS BLOB)) > 64
                    OR LENGTH(CAST(created_at AS BLOB)) > 64
                    OR LENGTH(CAST(updated_at AS BLOB)) > 64)
                OR EXISTS(SELECT 1 FROM ai_response_invalidations WHERE
                    LENGTH(CAST(run_id AS BLOB)) > 64
                    OR LENGTH(CAST(session_id AS BLOB)) > 64
                    OR LENGTH(CAST(invalidating_operation_id AS BLOB)) > 64
                    OR LENGTH(CAST(expires_at AS BLOB)) > 64)
                OR EXISTS(SELECT 1 FROM ai_run_state WHERE
                    LENGTH(CAST(run_id AS BLOB)) > 64
                    OR LENGTH(CAST(session_id AS BLOB)) > 64
                    OR LENGTH(CAST(turn_id AS BLOB)) > 64
                    OR LENGTH(CAST(assistant_message_id AS BLOB)) > 64
                    OR LENGTH(CAST(state AS BLOB)) > 32
                    OR LENGTH(CAST(COALESCE(approval_id, '') AS BLOB)) > 64
                    OR LENGTH(CAST(created_at AS BLOB)) > 64
                    OR LENGTH(CAST(updated_at AS BLOB)) > 64)",
            params![
                i64::try_from(AI_SESSION_TITLE_BYTES_MAX).map_err(storage_error)?,
                i64::try_from(AI_MESSAGE_CONTENT_JSON_BYTES_MAX).map_err(storage_error)?,
                i64::try_from(AI_MEMORY_BYTES_MAX).map_err(storage_error)?,
                i64::try_from(AI_PROVIDER_ID_BYTES_MAX).map_err(storage_error)?,
                i64::try_from(AI_TOOL_ARGUMENTS_BYTES_MAX).map_err(storage_error)?,
            ],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    if oversized {
        return Err(RepositoryError::Storage(
            "AI row material exceeds its bound".to_owned(),
        ));
    }

    let session_count: i64 = tx
        .query_row("SELECT COUNT(*) FROM ai_sessions", [], |row| row.get(0))
        .map_err(storage_error)?;
    let profile_bytes: i64 = tx
        .query_row(
            "SELECT COALESCE(SUM(LENGTH(CAST(content_json AS BLOB))), 0)
             FROM ai_messages",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    let memory_count: i64 = tx
        .query_row("SELECT COUNT(*) FROM ai_memories", [], |row| row.get(0))
        .map_err(storage_error)?;
    let memory_bytes: i64 = tx
        .query_row(
            "SELECT COALESCE(SUM(LENGTH(CAST(content AS BLOB))), 0) FROM ai_memories",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    let (pending_count, pending_bytes): (i64, i64) = tx
        .query_row(
            "SELECT COUNT(*), COALESCE(SUM(LENGTH(CAST(arguments_json AS BLOB))), 0)
             FROM ai_tool_approvals WHERE status = 'pending'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(storage_error)?;
    if session_count > i64::from(AI_SESSIONS_PER_PROFILE_MAX)
        || profile_bytes > i64::try_from(AI_PROFILE_CONTENT_BYTES_MAX).map_err(storage_error)?
        || memory_count > i64::from(AI_MEMORIES_PER_PROFILE_MAX)
        || memory_bytes > i64::try_from(AI_MEMORY_CONTENT_BYTES_MAX).map_err(storage_error)?
        || pending_count > i64::from(AI_PENDING_APPROVALS_MAX)
        || pending_bytes
            > i64::try_from(AI_PENDING_APPROVAL_CONTENT_BYTES_MAX).map_err(storage_error)?
    {
        return Err(RepositoryError::Storage(
            "AI aggregate quota is exceeded".to_owned(),
        ));
    }

    crate::ai_ops::validate_ai_response_authority(tx)?;
    crate::ai_ops::validate_ai_approval_authority(tx)?;

    scan_text_ids(tx, "ai_sessions", |tx, raw| {
        let id = parse_canonical_ai_id(raw, AiSessionId::parse)?;
        let row = tx
            .query_row(
                "SELECT title, status, message_count, content_bytes, created_at, updated_at,
                        last_message_at,
                        (SELECT COUNT(*) FROM ai_messages WHERE session_id = ai_sessions.id),
                        (SELECT COALESCE(SUM(LENGTH(CAST(content_json AS BLOB))), 0)
                         FROM ai_messages WHERE session_id = ai_sessions.id),
                        (SELECT MAX(updated_at) FROM ai_messages WHERE session_id = ai_sessions.id),
                        (SELECT COALESCE(MAX(sequence), 0) FROM ai_messages
                         WHERE session_id = ai_sessions.id)
                 FROM ai_sessions WHERE id = ?1",
                [raw],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, i64>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, Option<String>>(6)?,
                        row.get::<_, i64>(7)?,
                        row.get::<_, i64>(8)?,
                        row.get::<_, Option<String>>(9)?,
                        row.get::<_, i64>(10)?,
                    ))
                },
            )
            .map_err(storage_error)?;
        let status = AiSessionStatus::parse(&row.1).map_err(storage_error)?;
        let created = parse_timestamp(&row.4)?;
        let updated = parse_timestamp(&row.5)?;
        let last = row.6.as_deref().map(parse_timestamp).transpose()?;
        AiSession::new(id, row.0, created).map_err(storage_error)?;
        if created > updated
            || last.is_some_and(|value| value < created || value > updated)
            || row.2 != row.7
            || row.3 != row.8
            || row.7 > i64::from(AI_MESSAGES_PER_SESSION_MAX)
            || row.8 > i64::try_from(AI_SESSION_CONTENT_BYTES_MAX).map_err(storage_error)?
            || row.9.as_deref() != row.6.as_deref()
            || row.10 != row.7
            || !matches!(status, AiSessionStatus::Active | AiSessionStatus::Archived)
        {
            return Err(RepositoryError::Storage(
                "AI session counters or timestamps are inconsistent".to_owned(),
            ));
        }
        Ok(())
    })?;

    scan_text_ids(tx, "ai_messages", |tx, raw| {
        parse_canonical_ai_id(raw, AiMessageId::parse)?;
        let row = tx
            .query_row(
                "SELECT session_id, turn_id, sequence, role, status, content_json,
                        content_bytes, created_at, updated_at
                 FROM ai_messages WHERE id = ?1",
                [raw],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, i64>(6)?,
                        row.get::<_, String>(7)?,
                        row.get::<_, String>(8)?,
                    ))
                },
            )
            .map_err(storage_error)?;
        parse_canonical_ai_id(&row.0, AiSessionId::parse)?;
        parse_canonical_ai_id(&row.1, AiTurnId::parse)?;
        let role = AiMessageRole::parse(&row.3).map_err(storage_error)?;
        AiMessageStatus::parse(&row.4).map_err(storage_error)?;
        let content: AiMessageContent = serde_json::from_str(&row.5).map_err(storage_error)?;
        content.validate().map_err(storage_error)?;
        if content.canonical_json().map_err(storage_error)? != row.5
            || row.6 != i64::try_from(row.5.len()).map_err(storage_error)?
            || (role == AiMessageRole::User && content.text.len() > AI_USER_INPUT_BYTES_MAX)
            || !embedded_json_is_canonical(content.tool_arguments_json.as_deref())
            || !embedded_json_is_canonical(content.tool_result_json.as_deref())
            || content
                .briefing_date
                .as_deref()
                .is_some_and(|date| date.parse::<jiff::civil::Date>().is_err())
            || row.2 <= 0
            || row.2 > i64::from(AI_MESSAGES_PER_SESSION_MAX)
            || parse_timestamp(&row.7)? > parse_timestamp(&row.8)?
        {
            return Err(RepositoryError::Storage(
                "AI message row is invalid".to_owned(),
            ));
        }
        Ok(())
    })?;

    scan_text_ids(tx, "ai_memories", |tx, raw| {
        let id = parse_canonical_ai_id(raw, AiMemoryId::parse)?;
        let row = tx
            .query_row(
                "SELECT content, content_bytes, created_at, updated_at
                 FROM ai_memories WHERE id = ?1",
                [raw],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                    ))
                },
            )
            .map_err(storage_error)?;
        let memory = AiMemory::new(id, row.0, parse_timestamp(&row.2)?).map_err(storage_error)?;
        if row.1 != i64::try_from(memory.content_bytes).map_err(storage_error)?
            || memory.created_at > parse_timestamp(&row.3)?
        {
            return Err(RepositoryError::Storage(
                "AI memory row is invalid".to_owned(),
            ));
        }
        Ok(())
    })?;

    {
        let mut statement = tx
            .prepare("SELECT session_id, memory_id FROM ai_session_memories")
            .map_err(storage_error)?;
        let mut rows = statement.query([]).map_err(storage_error)?;
        while let Some(row) = rows.next().map_err(storage_error)? {
            parse_canonical_ai_id(
                &row.get::<_, String>(0).map_err(storage_error)?,
                AiSessionId::parse,
            )?;
            parse_canonical_ai_id(
                &row.get::<_, String>(1).map_err(storage_error)?,
                AiMemoryId::parse,
            )?;
        }
    }

    scan_text_ids(tx, "ai_tool_approvals", |tx, raw| {
        let approval_id = parse_canonical_ai_id(raw, AiApprovalId::parse)?;
        let row = tx
            .query_row(
                "SELECT session_id, turn_id, run_id, generation, tool_name, arguments_json,
                        arguments_bytes, action_hash, status, expires_at, operation_id,
                        created_at, updated_at
                 FROM ai_tool_approvals WHERE id = ?1",
                [raw],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, i64>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, i64>(6)?,
                        row.get::<_, String>(7)?,
                        row.get::<_, String>(8)?,
                        row.get::<_, String>(9)?,
                        row.get::<_, Option<String>>(10)?,
                        row.get::<_, String>(11)?,
                        row.get::<_, String>(12)?,
                    ))
                },
            )
            .map_err(storage_error)?;
        parse_canonical_ai_id(&row.0, AiSessionId::parse)?;
        parse_canonical_ai_id(&row.1, AiTurnId::parse)?;
        parse_canonical_ai_id(&row.2, AiRunId::parse)?;
        u64::try_from(row.3).map_err(storage_error)?;
        validate_ai_token(&row.4, AI_PROVIDER_ID_BYTES_MAX)?;
        let arguments: serde_json::Value = serde_json::from_str(&row.5).map_err(storage_error)?;
        let status = AiApprovalStatus::parse(&row.8).map_err(storage_error)?;
        let created = parse_timestamp(&row.11)?;
        let updated = parse_timestamp(&row.12)?;
        let expires = parse_timestamp(&row.9)?;
        let expected_hash = ai_approval_action_hash(&row.4, &row.5).map_err(storage_error)?;
        let operation = row
            .10
            .as_deref()
            .map(|value| parse_canonical_operation_id(value).map(|_| value))
            .transpose()?;
        if !arguments.is_object()
            || serde_json::to_string(&arguments).map_err(storage_error)? != row.5
            || row.6 != i64::try_from(row.5.len()).map_err(storage_error)?
            || row.7 != expected_hash
            || created > updated
            || expires != created + AI_APPROVAL_LIFETIME_SECS.seconds()
            || (status == AiApprovalStatus::Consumed) != operation.is_some()
            || (status != AiApprovalStatus::Consumed && operation.is_some())
        {
            return Err(RepositoryError::Storage(
                "AI approval row is invalid".to_owned(),
            ));
        }

        let approval_key = approval_id.to_string();
        if matches!(
            status,
            AiApprovalStatus::Rejected | AiApprovalStatus::Expired
        ) {
            let actively_bound: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM ai_run_state WHERE approval_id = ?1)",
                    [&approval_key],
                    |run| run.get(0),
                )
                .map_err(storage_error)?;
            if actively_bound {
                return Err(RepositoryError::Storage(
                    "terminal AI approval remains actively bound".to_owned(),
                ));
            }
            return Ok(());
        }

        // Validate the reverse approval -> run edge before restore sanitization. Run-only
        // validation cannot detect orphan authority or a second approval cross-bound to an
        // otherwise valid run.
        let run = tx
            .query_row(
                "SELECT session_id, turn_id, generation, state, approval_id
                 FROM ai_run_state WHERE run_id = ?1",
                [&row.2],
                |run| {
                    Ok((
                        run.get::<_, String>(0)?,
                        run.get::<_, String>(1)?,
                        run.get::<_, i64>(2)?,
                        run.get::<_, String>(3)?,
                        run.get::<_, Option<String>>(4)?,
                    ))
                },
            )
            .optional()
            .map_err(storage_error)?
            .ok_or_else(|| RepositoryError::Storage("AI approval run is missing".to_owned()))?;
        let phase = AiRunPhase::parse(&run.3).map_err(storage_error)?;
        let exact_run = run.0 == row.0 && run.1 == row.1 && run.2 == row.3;
        let exact_binding = run.4.as_deref() == Some(approval_key.as_str());
        let legal_pair = match status {
            AiApprovalStatus::Pending | AiApprovalStatus::Approved => {
                exact_run && phase == AiRunPhase::AwaitingApproval && exact_binding
            }
            AiApprovalStatus::Consumed => {
                exact_run
                    && ((phase == AiRunPhase::Dispatching && exact_binding)
                        || (phase.is_terminal()
                            && run.4.as_deref().is_none_or(|bound| bound == approval_key)))
            }
            AiApprovalStatus::Rejected | AiApprovalStatus::Expired => false,
        };
        if !legal_pair {
            return Err(RepositoryError::Storage(
                "AI approval run binding is inconsistent".to_owned(),
            ));
        }
        Ok(())
    })?;

    scan_text_keys(tx, "ai_run_state", "run_id", |tx, raw| {
        parse_canonical_ai_id(raw, AiRunId::parse)?;
        let row = tx
            .query_row(
                "SELECT session_id, turn_id, generation, state, approval_id,
                        created_at, updated_at
                 FROM ai_run_state WHERE run_id = ?1",
                [raw],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, Option<String>>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, String>(6)?,
                    ))
                },
            )
            .map_err(storage_error)?;
        parse_canonical_ai_id(&row.0, AiSessionId::parse)?;
        parse_canonical_ai_id(&row.1, AiTurnId::parse)?;
        u64::try_from(row.2).map_err(storage_error)?;
        let phase = AiRunPhase::parse(&row.3).map_err(storage_error)?;
        if parse_timestamp(&row.5)? > parse_timestamp(&row.6)? {
            return Err(RepositoryError::Storage(
                "AI run timestamps are invalid".to_owned(),
            ));
        }
        if let Some(approval) = &row.4 {
            parse_canonical_ai_id(approval, AiApprovalId::parse)?;
            let binding: (String, String, String, i64, String, Option<String>) = tx
                .query_row(
                    "SELECT session_id, turn_id, run_id, generation, status, operation_id
                     FROM ai_tool_approvals WHERE id = ?1",
                    [approval],
                    |approval| {
                        Ok((
                            approval.get(0)?,
                            approval.get(1)?,
                            approval.get(2)?,
                            approval.get(3)?,
                            approval.get(4)?,
                            approval.get(5)?,
                        ))
                    },
                )
                .map_err(storage_error)?;
            let approval_status = AiApprovalStatus::parse(&binding.4).map_err(storage_error)?;
            if binding.0 != row.0
                || binding.1 != row.1
                || binding.2 != raw
                || binding.3 != row.2
                || (phase == AiRunPhase::AwaitingApproval
                    && !matches!(
                        approval_status,
                        AiApprovalStatus::Pending | AiApprovalStatus::Approved
                    ))
                || (phase == AiRunPhase::Dispatching
                    && (approval_status != AiApprovalStatus::Consumed || binding.5.is_none()))
                || (phase.is_terminal() && approval_status != AiApprovalStatus::Consumed)
                || phase == AiRunPhase::Running
            {
                return Err(RepositoryError::Storage(
                    "AI run approval binding is inconsistent".to_owned(),
                ));
            }
        } else if matches!(
            phase,
            AiRunPhase::AwaitingApproval | AiRunPhase::Dispatching
        ) {
            return Err(RepositoryError::Storage(
                "AI run phase requires an approval".to_owned(),
            ));
        }
        Ok(())
    })?;

    if table_count(tx, "ai_quota")? != 1 {
        return Err(RepositoryError::Storage(
            "ai_quota must contain one row".to_owned(),
        ));
    }
    let quota: (i64, i64, i64, i64, i64, i64) = tx
        .query_row(
            "SELECT session_count, total_content_bytes, memory_count, memory_content_bytes,
                    pending_approval_count, pending_approval_content_bytes
             FROM ai_quota WHERE singleton = 1",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            },
        )
        .map_err(storage_error)?;
    if quota
        != (
            session_count,
            profile_bytes,
            memory_count,
            memory_bytes,
            pending_count,
            pending_bytes,
        )
    {
        return Err(RepositoryError::Storage(
            "AI quota counters are inconsistent".to_owned(),
        ));
    }
    Ok(())
}

fn parse_timestamp(raw: &str) -> Result<Timestamp, RepositoryError> {
    let parsed = raw.parse::<Timestamp>().map_err(storage_error)?;
    if parsed.to_string() != raw {
        return Err(RepositoryError::Storage(
            "timestamp is not canonical".to_owned(),
        ));
    }
    Ok(parsed)
}

fn parse_canonical_operation_id(raw: &str) -> Result<OperationId, RepositoryError> {
    let parsed = OperationId::parse(raw).map_err(storage_error)?;
    if parsed.to_string() != raw {
        return Err(RepositoryError::Storage(
            "operation ID is not canonical".to_owned(),
        ));
    }
    Ok(parsed)
}

fn validate_ai_token(raw: &str, max: usize) -> Result<(), RepositoryError> {
    if raw.is_empty() || raw.len() > max || raw != raw.trim() || raw.chars().any(char::is_control) {
        return Err(RepositoryError::Storage("AI token is invalid".to_owned()));
    }
    Ok(())
}

fn embedded_json_is_canonical(raw: Option<&str>) -> bool {
    raw.is_none_or(|raw| {
        serde_json::from_str::<serde_json::Value>(raw)
            .ok()
            .and_then(|value| serde_json::to_string(&value).ok())
            .is_some_and(|canonical| canonical == raw)
    })
}

fn validate_loaded_entities(tx: &Transaction<'_>, head: u64) -> Result<(), RepositoryError> {
    validate_stored_tasks(tx, head)?;
    scan_text_ids(tx, "projects", |tx, raw| {
        let project = crate::rows::load_project(tx, ProjectId::parse(raw).map_err(storage_error)?)?;
        EntityName::new(project.name.as_str()).map_err(storage_error)?;
        HexColor::new(project.color.as_str()).map_err(storage_error)?;
        if let Some(icon) = &project.icon {
            junban_domain::IconText::new(icon.as_str()).map_err(storage_error)?;
        }
        Ok(())
    })?;
    scan_text_ids(tx, "sections", |tx, raw| {
        let section = crate::rows::load_section(tx, SectionId::parse(raw).map_err(storage_error)?)?;
        EntityName::new(section.name.as_str()).map_err(storage_error)?;
        Ok(())
    })?;
    scan_text_ids(tx, "tags", |tx, raw| {
        let tag = crate::rows::load_tag(tx, TagId::parse(raw).map_err(storage_error)?)?;
        TagName::new(tag.name.as_str()).map_err(storage_error)?;
        HexColor::new(tag.color.as_str()).map_err(storage_error)?;
        Ok(())
    })?;
    scan_text_ids(tx, "templates", |tx, raw| {
        let template =
            crate::rows::load_template(tx, TemplateId::parse(raw).map_err(storage_error)?)?;
        EntityName::new(template.name.as_str()).map_err(storage_error)?;
        TaskTitle::new(template.title.as_str()).map_err(storage_error)?;
        MarkdownText::new(template.description.as_str()).map_err(storage_error)?;
        if let Some(rule) = &template.recurrence_rule {
            RecurrenceRule::new(rule.as_str()).map_err(storage_error)?;
        }
        Ok(())
    })?;
    scan_text_ids(tx, "saved_filters", |tx, raw| {
        let filter =
            crate::rows::load_saved_filter(tx, SavedFilterId::parse(raw).map_err(storage_error)?)?;
        EntityName::new(filter.name.as_str()).map_err(storage_error)?;
        junban_domain::FilterQuery::new(filter.query.as_str()).map_err(storage_error)?;
        Ok(())
    })?;
    scan_text_ids(tx, "comments", |tx, raw| {
        let comment = crate::rows::load_comment(tx, CommentId::parse(raw).map_err(storage_error)?)?;
        CommentBody::new(comment.content.as_str()).map_err(storage_error)?;
        Ok(())
    })?;
    scan_text_ids(tx, "time_blocks", |tx, raw| {
        let block = crate::timeblock_ops::load_time_block(
            tx,
            TimeBlockId::parse(raw).map_err(storage_error)?,
        )?;
        validate_time_block_value(&block)?;
        if block.revision > head {
            return Err(RepositoryError::Storage(
                "time block revision exceeds event head".to_owned(),
            ));
        }
        Ok(())
    })?;
    scan_text_ids(tx, "time_slots", |tx, raw| {
        let slot = crate::timeblock_ops::load_time_slot(
            tx,
            TimeSlotId::parse(raw).map_err(storage_error)?,
        )?;
        validate_time_slot_value(&slot)?;
        if slot.revision > head {
            return Err(RepositoryError::Storage(
                "time slot revision exceeds event head".to_owned(),
            ));
        }
        Ok(())
    })?;
    Ok(())
}

fn validate_stored_tasks(tx: &Connection, head: u64) -> Result<(), RepositoryError> {
    // Merge the two indexed streams. Validation never holds more than one task and its
    // bounded tag set, even when the uploaded database is malformed.
    let mut statement = tx
        .prepare(&format!("SELECT {TASK_COLUMNS} FROM tasks t ORDER BY t.id"))
        .map_err(storage_error)?;
    let mut links = tx
        .prepare("SELECT task_id, tag_id FROM task_tags ORDER BY task_id, tag_id")
        .map_err(storage_error)?;
    let mut rows = statement.query([]).map_err(storage_error)?;
    let mut links = links.query([]).map_err(storage_error)?;
    let mut next_link = links.next().map_err(storage_error)?;
    while let Some(row) = rows.next().map_err(storage_error)? {
        let raw_id = row_text(row, 0)?;
        let mut task = task_from_row(row).map_err(storage_error)?;
        if task.id.to_string() != raw_id {
            return Err(RepositoryError::Storage("task ID is not canonical".into()));
        }
        while let Some(link) = next_link {
            if row_text(link, 0)? != raw_id {
                break;
            }
            if task.tag_ids.len() == MAX_TAGS_PER_TASK {
                return Err(RepositoryError::Storage("too many task tags".into()));
            }
            task.tag_ids
                .push(TagId::parse(row_text(link, 1)?).map_err(storage_error)?);
            next_link = links.next().map_err(storage_error)?;
        }
        validate_task_value(&task)?;
        if task.revision > head {
            return Err(RepositoryError::Storage(
                "task revision exceeds event head".to_owned(),
            ));
        }
    }
    if next_link.is_some() {
        return Err(RepositoryError::Storage("task tag has no task".into()));
    }
    Ok(())
}

fn scan_text_ids(
    tx: &Transaction<'_>,
    table: &str,
    validate: impl FnMut(&Transaction<'_>, &str) -> Result<(), RepositoryError>,
) -> Result<(), RepositoryError> {
    scan_text_keys(tx, table, "id", validate)
}

fn scan_text_keys(
    tx: &Transaction<'_>,
    table: &str,
    column: &str,
    mut validate: impl FnMut(&Transaction<'_>, &str) -> Result<(), RepositoryError>,
) -> Result<(), RepositoryError> {
    let mut statement = tx
        .prepare(&format!("SELECT {column} FROM {table} ORDER BY {column}"))
        .map_err(storage_error)?;
    let mut rows = statement.query([]).map_err(storage_error)?;
    while let Some(row) = rows.next().map_err(storage_error)? {
        validate(tx, row_text(row, 0)?)?;
    }
    Ok(())
}

fn validate_relation_and_control_rows(
    tx: &Transaction<'_>,
    head: u64,
) -> Result<(), RepositoryError> {
    {
        let mut statement = tx
            .prepare("SELECT from_task_id, to_task_id, kind FROM task_relations")
            .map_err(storage_error)?;
        let mut rows = statement.query([]).map_err(storage_error)?;
        while let Some(row) = rows.next().map_err(storage_error)? {
            let from: String = row.get(0).map_err(storage_error)?;
            let to: String = row.get(1).map_err(storage_error)?;
            let kind: String = row.get(2).map_err(storage_error)?;
            let from = TaskId::parse(&from).map_err(storage_error)?;
            let to = TaskId::parse(&to).map_err(storage_error)?;
            if kind != "blocks" || from == to {
                return Err(RepositoryError::Storage("invalid task relation".to_owned()));
            }
        }
    }
    {
        let mut statement = tx
            .prepare("SELECT name, name_normalized FROM tags ORDER BY id")
            .map_err(storage_error)?;
        let mut rows = statement.query([]).map_err(storage_error)?;
        while let Some(row) = rows.next().map_err(storage_error)? {
            let name: String = row.get(0).map_err(storage_error)?;
            let normalized: String = row.get(1).map_err(storage_error)?;
            if normalized != crate::rows::normalize_tag_name(&name) {
                return Err(RepositoryError::Storage(
                    "tag normalized name is inconsistent".to_owned(),
                ));
            }
        }
    }
    {
        let mut statement = tx
            .prepare("SELECT template_id, tag_id FROM template_tags")
            .map_err(storage_error)?;
        let mut rows = statement.query([]).map_err(storage_error)?;
        while let Some(row) = rows.next().map_err(storage_error)? {
            let left: String = row.get(0).map_err(storage_error)?;
            let right: String = row.get(1).map_err(storage_error)?;
            TemplateId::parse(&left).map_err(storage_error)?;
            TagId::parse(&right).map_err(storage_error)?;
        }
    }
    {
        let mut statement = tx
            .prepare("SELECT slot_id, task_id, position FROM time_slot_tasks")
            .map_err(storage_error)?;
        let mut rows = statement.query([]).map_err(storage_error)?;
        while let Some(row) = rows.next().map_err(storage_error)? {
            TimeSlotId::parse(&row.get::<_, String>(0).map_err(storage_error)?)
                .map_err(storage_error)?;
            TaskId::parse(&row.get::<_, String>(1).map_err(storage_error)?)
                .map_err(storage_error)?;
            let position: i64 = row.get(2).map_err(storage_error)?;
            if position < 0 {
                return Err(RepositoryError::Storage("invalid slot position".to_owned()));
            }
        }
    }
    {
        let mut statement = tx
            .prepare(
                "SELECT revision, sequence, operation_id, task_id, action, field,
                        old_value, new_value, created_at FROM task_activity
                 ORDER BY revision, sequence",
            )
            .map_err(storage_error)?;
        let rows = statement
            .query_map([], crate::rows::activity_from_row)
            .map_err(storage_error)?;
        for row in rows {
            let activity = row.map_err(storage_error)?;
            if activity.revision == 0 || activity.revision > head {
                return Err(RepositoryError::Storage(
                    "task activity revision exceeds event head".to_owned(),
                ));
            }
        }
    }
    {
        let mut statement = tx
            .prepare(
                "SELECT revision, operation_id, kind, subject_type, subject_id, created_at
                 FROM activity ORDER BY revision",
            )
            .map_err(storage_error)?;
        let mut rows = statement.query([]).map_err(storage_error)?;
        let mut count = 0_u64;
        let mut last = 0_u64;
        while let Some(row) = rows.next().map_err(storage_error)? {
            let revision = u64::try_from(row.get::<_, i64>(0).map_err(storage_error)?)
                .map_err(storage_error)?;
            let operation_id = OperationId::parse(row_text(row, 1)?).map_err(storage_error)?;
            let kind = row_text(row, 2)?;
            validate_event_type(kind)?;
            let subject_type = row
                .get_ref(3)
                .map_err(storage_error)?
                .as_str_or_null()
                .map_err(storage_error)?;
            let subject_id = row
                .get_ref(4)
                .map_err(storage_error)?
                .as_str_or_null()
                .map_err(storage_error)?;
            let created_at = row_text(row, 5)?
                .parse::<Timestamp>()
                .map_err(storage_error)?;
            if (subject_type, subject_id) == (Some("plugin"), Some(LEGACY_RECONCILIATION_SUBJECT))
                && kind == EventType::PLUGIN_HEALTH_CHANGED
            {
                validate_legacy_reconciliation(tx, operation_id, revision, created_at)?;
            } else {
                validate_subject(subject_type, subject_id)?;
            }
            count += 1;
            last = revision;
        }
        if count != head || last != head {
            return Err(RepositoryError::Storage(
                "activity summary is inconsistent with app_state".to_owned(),
            ));
        }
    }
    {
        let mut statement = tx
            .prepare(
                "SELECT task_id, remind_at, state, claim_term, claim_expires_at, attempts,
                        next_attempt_at, terminal_channel, terminal_error_code, created_at, updated_at
                 FROM reminder_occurrences ORDER BY task_id, remind_at",
            )
            .map_err(storage_error)?;
        let rows = statement
            .query_map([], crate::reminder_ops::map_occurrence_row)
            .map_err(storage_error)?;
        for row in rows {
            validate_reminder_value(&row.map_err(storage_error)?)?;
        }
        let _ = crate::reminder_ops::read_lease(tx)?;
    }
    Ok(())
}

fn validate_event_rows(tx: &Transaction<'_>, head: u64) -> Result<(), RepositoryError> {
    let mut after = 0_u64;
    let mut first = None;
    let mut count = 0_u64;
    let mut statement = tx
        .prepare(
            "SELECT revision, event_type, operation_id, event_json, occurred_at
                  FROM events ORDER BY revision",
        )
        .map_err(storage_error)?;
    let mut rows = statement.query([]).map_err(storage_error)?;
    while let Some(row) = rows.next().map_err(storage_error)? {
        let revision =
            u64::try_from(row.get::<_, i64>(0).map_err(storage_error)?).map_err(storage_error)?;
        first.get_or_insert(revision);
        let json = row_text(row, 3)?;
        if json.len() > crate::tx::EVENT_JSON_MAX_BYTES {
            return Err(RepositoryError::Storage(
                "event payload is oversized".into(),
            ));
        }
        let event: CommittedEvent = serde_json::from_str(json).map_err(storage_error)?;
        validate_committed_event(&event)?;
        crate::transfer_ops::validate_legacy_import_tag_history(tx, &event)?;
        if event.revision != revision
            || event.event_type.as_str() != row_text(row, 1)?
            || event.operation_id.to_string() != row_text(row, 2)?
            || event.occurred_at.to_string() != row_text(row, 4)?
        {
            return Err(RepositoryError::Storage(
                "event columns disagree with serialized event".into(),
            ));
        }
        after = revision;
        count += 1;
    }
    if head == 0 {
        if count != 0 {
            return Err(RepositoryError::Storage(
                "events exist at revision zero".to_owned(),
            ));
        }
    } else if after != head
        || first.is_some_and(|oldest| count != head.saturating_sub(oldest).saturating_add(1))
    {
        return Err(RepositoryError::Storage(
            "retained event history is inconsistent with app_state".to_owned(),
        ));
    }
    let summary_mismatch: bool = tx
        .query_row(
            "SELECT EXISTS(
                SELECT 1 FROM events
                JOIN activity ON activity.revision = events.revision
                WHERE activity.operation_id != events.operation_id
                   OR activity.kind != events.event_type
                   OR activity.created_at != events.occurred_at)",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    if summary_mismatch {
        return Err(RepositoryError::Storage(
            "event and activity summary disagree".to_owned(),
        ));
    }
    Ok(())
}

fn validate_receipt_mutation(
    tx: &Transaction<'_>,
    response: &CommittedMutation,
    head: u64,
    expected_operation_id: Option<OperationId>,
) -> Result<(), RepositoryError> {
    validate_committed_event(&response.event)?;
    crate::transfer_ops::validate_legacy_import_tag_history(tx, &response.event)?;
    if expected_operation_id.is_some_and(|operation_id| response.event.operation_id != operation_id)
        || response.event.revision > head
    {
        return Err(RepositoryError::Storage(
            "receipt response identity is inconsistent".to_owned(),
        ));
    }
    let retained_event: Option<String> = tx
        .query_row(
            "SELECT event_json FROM events WHERE revision = ?1",
            [i64::try_from(response.event.revision).map_err(storage_error)?],
            |row| row.get(0),
        )
        .optional()
        .map_err(storage_error)?;
    if let Some(retained_event) = retained_event {
        let retained: CommittedEvent =
            serde_json::from_str(&retained_event).map_err(storage_error)?;
        if retained != response.event {
            return Err(RepositoryError::Storage(
                "receipt response disagrees with retained event".to_owned(),
            ));
        }
    }
    Ok(())
}

fn validate_plugin_invocation_receipt(
    tx: &Transaction<'_>,
    operation_id: OperationId,
    request_json: &str,
    response_json: &str,
    head: u64,
) -> Result<(), RepositoryError> {
    let _request = crate::plugin_ops::invocation::parse_invocation_receipt_request(
        operation_id,
        request_json,
    )?;
    let response: CommittedPluginInvocation =
        serde_json::from_str(response_json).map_err(storage_error)?;
    let in_flight: bool = tx
        .query_row(
            "SELECT EXISTS(
                SELECT 1 FROM plugin_invocations WHERE operation_id = ?1
             )",
            [operation_id.to_string()],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    if serde_json::to_string(&response).map_err(storage_error)? != response_json
        || in_flight
        || response.cursor.is_some()
        || !crate::plugin_ops::invocation::plugin_invocation_terminal_shape_is_valid(&response)
    {
        return Err(RepositoryError::Storage(
            "plugin invocation terminal receipt is inconsistent".to_owned(),
        ));
    }
    if let Some(mutation) = &response.mutation {
        if mutation.event.operation_id == operation_id {
            return Err(RepositoryError::Storage(
                "plugin invocation child receipt reuses terminal identity".to_owned(),
            ));
        }
        validate_receipt_mutation(tx, mutation, head, None)?;
    }
    Ok(())
}

fn row_text<'a>(row: &'a rusqlite::Row<'_>, column: usize) -> Result<&'a str, RepositoryError> {
    row.get_ref(column)
        .map_err(storage_error)?
        .as_str()
        .map_err(storage_error)
}

fn validate_receipt_rows(tx: &Transaction<'_>, head: u64) -> Result<(), RepositoryError> {
    {
        let mut statement = tx
            .prepare(
                "SELECT operation_id, request_json, response_json, created_at, expires_at
                      FROM operation_receipts ORDER BY operation_id",
            )
            .map_err(storage_error)?;
        let mut rows = statement.query([]).map_err(storage_error)?;
        while let Some(row) = rows.next().map_err(storage_error)? {
            let operation_id = OperationId::parse(row_text(row, 0)?).map_err(storage_error)?;
            let request_json = row_text(row, 1)?;
            let response_json = row_text(row, 2)?;
            let request: serde_json::Value =
                serde_json::from_str(request_json).map_err(storage_error)?;
            if !request.is_object() {
                return Err(RepositoryError::Storage(
                    "receipt request is not a contract object".to_owned(),
                ));
            }
            if request.get("op").and_then(serde_json::Value::as_str) == Some("fence_plugin_graph") {
                let outcome = crate::plugin_ops::lifecycle::validate_plugin_graph_fence_receipt(
                    operation_id,
                    request_json,
                    response_json,
                )?;
                validate_receipt_mutation(tx, &outcome.mutation, head, Some(operation_id))?;
            } else if request.get("op").and_then(serde_json::Value::as_str)
                == Some("mark_plugin_retention_loss")
            {
                crate::plugin_ops::resync::validate_plugin_retention_loss_receipt(
                    operation_id,
                    request_json,
                    response_json,
                )?;
            } else if request.get("op").and_then(serde_json::Value::as_str)
                == Some("mark_plugin_invalidating_event")
            {
                crate::plugin_ops::resync::validate_plugin_invalidating_event_receipt(
                    operation_id,
                    request_json,
                    response_json,
                )?;
            } else {
                match serde_json::from_str::<CommittedMutation>(response_json) {
                    Ok(response) => {
                        validate_receipt_mutation(tx, &response, head, Some(operation_id))?;
                    }
                    Err(_) => {
                        validate_plugin_invocation_receipt(
                            tx,
                            operation_id,
                            request_json,
                            response_json,
                            head,
                        )?;
                    }
                }
            }
            match (
                row.get_ref(3)
                    .map_err(storage_error)?
                    .as_str_or_null()
                    .map_err(storage_error)?,
                row.get_ref(4)
                    .map_err(storage_error)?
                    .as_str_or_null()
                    .map_err(storage_error)?,
            ) {
                (Some(created), Some(expires)) => {
                    created.parse::<Timestamp>().map_err(storage_error)?;
                    expires.parse::<Timestamp>().map_err(storage_error)?;
                }
                (None, None) => {}
                _ => {
                    return Err(RepositoryError::Storage(
                        "receipt retention timestamps are incomplete".to_owned(),
                    ));
                }
            }
        }
    }

    let mut statement = tx
        .prepare(
            "SELECT source_operation_id, source_revision, inverse_json, post_image_json,
                    undone_by_operation_id, undone_at
             FROM operation_undo ORDER BY source_operation_id",
        )
        .map_err(storage_error)?;
    let mut rows = statement.query([]).map_err(storage_error)?;
    while let Some(row) = rows.next().map_err(storage_error)? {
        OperationId::parse(&row.get::<_, String>(0).map_err(storage_error)?)
            .map_err(storage_error)?;
        let source_revision =
            u64::try_from(row.get::<_, i64>(1).map_err(storage_error)?).map_err(storage_error)?;
        if source_revision == 0 || source_revision > head {
            return Err(RepositoryError::Storage(
                "invalid undo source revision".to_owned(),
            ));
        }
        let source_operation_id: String = row.get(0).map_err(storage_error)?;
        let receipt_response: String = tx
            .query_row(
                "SELECT response_json FROM operation_receipts WHERE operation_id = ?1",
                [&source_operation_id],
                |row| row.get(0),
            )
            .map_err(storage_error)?;
        let source_response: CommittedMutation =
            serde_json::from_str(&receipt_response).map_err(storage_error)?;
        if source_response.event.revision != source_revision {
            return Err(RepositoryError::Storage(
                "undo source revision disagrees with receipt".to_owned(),
            ));
        }
        let inverse_json: String = row.get(2).map_err(storage_error)?;
        let post_json: String = row.get(3).map_err(storage_error)?;
        let inverse: crate::ops_types::Inverse =
            serde_json::from_str(&inverse_json).map_err(storage_error)?;
        let post: crate::ops_types::PostImage =
            serde_json::from_str(&post_json).map_err(storage_error)?;
        validate_inverse(&inverse)?;
        validate_post_image(&post)?;
        let undone_by: Option<String> = row.get(4).map_err(storage_error)?;
        let undone_at: Option<String> = row.get(5).map_err(storage_error)?;
        match (undone_by, undone_at) {
            (Some(id), Some(at)) => {
                OperationId::parse(&id).map_err(storage_error)?;
                at.parse::<Timestamp>().map_err(storage_error)?;
            }
            (None, None) => {}
            _ => return Err(RepositoryError::Storage("invalid undo state".to_owned())),
        }
    }
    Ok(())
}

fn validate_parent_graph(
    tx: &Transaction<'_>,
    table: &str,
    parent_column: &str,
) -> Result<(), RepositoryError> {
    let mut after: Option<String> = None;
    loop {
        let page_sql = format!(
            "SELECT id FROM {table}
             WHERE {parent_column} IS NOT NULL AND (?1 IS NULL OR id > ?1)
             ORDER BY id LIMIT ?2"
        );
        let mut statement = tx.prepare(&page_sql).map_err(storage_error)?;
        let roots = statement
            .query_map(params![after.as_deref(), VALIDATION_PAGE_ROWS], |row| {
                row.get::<_, String>(0)
            })
            .map_err(storage_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage_error)?;
        if roots.is_empty() {
            break;
        }
        let walk_sql = format!(
            "WITH RECURSIVE chain(node) AS (
                SELECT {parent_column} FROM {table}
                WHERE id = ?1 AND {parent_column} IS NOT NULL
                UNION
                SELECT row.{parent_column} FROM {table} AS row
                JOIN chain ON row.id = chain.node
                WHERE row.{parent_column} IS NOT NULL
             )
             SELECT EXISTS(SELECT 1 FROM chain WHERE node = ?1)"
        );
        for root in &roots {
            let cycle: bool = tx
                .query_row(&walk_sql, [root], |row| row.get(0))
                .map_err(storage_error)?;
            if cycle {
                return Err(RepositoryError::Storage(
                    "persisted hierarchy contains a cycle".to_owned(),
                ));
            }
        }
        after = roots.last().cloned();
        if roots.len() < VALIDATION_PAGE_ROWS as usize {
            break;
        }
    }
    Ok(())
}

fn validate_relation_graph(tx: &Transaction<'_>) -> Result<(), RepositoryError> {
    let mut after: Option<String> = None;
    loop {
        let mut statement = tx
            .prepare(
                "SELECT DISTINCT from_task_id FROM task_relations
                 WHERE (?1 IS NULL OR from_task_id > ?1)
                 ORDER BY from_task_id LIMIT ?2",
            )
            .map_err(storage_error)?;
        let roots = statement
            .query_map(params![after.as_deref(), VALIDATION_PAGE_ROWS], |row| {
                row.get::<_, String>(0)
            })
            .map_err(storage_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage_error)?;
        if roots.is_empty() {
            break;
        }
        for root in &roots {
            let cycle: bool = tx
                .query_row(
                    "WITH RECURSIVE chain(node) AS (
                        SELECT to_task_id FROM task_relations WHERE from_task_id = ?1
                        UNION
                        SELECT relation.to_task_id FROM task_relations AS relation
                        JOIN chain ON relation.from_task_id = chain.node
                     )
                     SELECT EXISTS(SELECT 1 FROM chain WHERE node = ?1)",
                    [root],
                    |row| row.get(0),
                )
                .map_err(storage_error)?;
            if cycle {
                return Err(RepositoryError::Validation(
                    junban_domain::ValidationError::Invalid {
                        field: "task_relations",
                        reason: "a blocking cycle was preserved; inspect task relations and explicitly remove the edge(s) you choose before retrying backup",
                    },
                ));
            }
        }
        after = roots.last().cloned();
        if roots.len() < VALIDATION_PAGE_ROWS as usize {
            break;
        }
    }
    Ok(())
}

fn validate_graph_invariants(tx: &Transaction<'_>) -> Result<(), RepositoryError> {
    // Walk one root at a time from keyset pages. A hostile deep chain can retain only that
    // chain in SQLite's recursive working set, never the whole profile's transitive closure.
    validate_parent_graph(tx, "tasks", "parent_id")?;
    validate_parent_graph(tx, "projects", "parent_id")?;
    validate_parent_graph(tx, "tasks", "recurrence_source_id")?;
    validate_parent_graph(tx, "time_blocks", "recurrence_parent_id")?;
    validate_parent_graph(tx, "time_slots", "recurrence_parent_id")?;
    validate_relation_graph(tx)?;

    let invalid_section: bool = tx
        .query_row(
            "SELECT EXISTS(
                SELECT 1 FROM tasks JOIN sections ON sections.id = tasks.section_id
                WHERE tasks.project_id IS NULL OR tasks.project_id != sections.project_id)",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    let invalid_slot_positions: bool = tx
        .query_row(
            "SELECT EXISTS(
                SELECT 1 FROM (
                    SELECT slot_id, COUNT(*) AS count, MAX(position) AS max_position
                    FROM time_slot_tasks GROUP BY slot_id
                ) WHERE max_position != count - 1 OR count > 100)",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    if invalid_section || invalid_slot_positions {
        return Err(RepositoryError::Storage(
            "persisted relationship invariant is invalid".to_owned(),
        ));
    }
    Ok(())
}
// Some v7 reconciliation activities used display text instead of the typed primary
// plugin ID. Only this historic subject can use independent retained evidence.
const LEGACY_RECONCILIATION_SUBJECT: &str = "plugin reconciliation changed material health";

fn validate_legacy_reconciliation(
    tx: &Transaction<'_>,
    operation_id: OperationId,
    revision: u64,
    created_at: Timestamp,
) -> Result<junban_plugin_sdk::PluginId, RepositoryError> {
    let invalid =
        || RepositoryError::Storage("uncorroborated plugin reconciliation activity".into());
    let revision_i64 = i64::try_from(revision).map_err(storage_error)?;
    // Normal-open repair uses this proof too, before any bulk backup size scan.
    // A present but mismatched/oversized row must never count as absent evidence.
    let mut retained = tx
        .prepare(
            "SELECT CASE WHEN operation_id = ?2 AND occurred_at = ?3 AND event_type = ?4
             AND octet_length(event_json) <= ?5 THEN event_json END
         FROM events WHERE revision = ?1",
        )
        .map_err(storage_error)?;
    let mut rows = retained
        .query(params![
            revision_i64,
            operation_id.to_string(),
            created_at.to_string(),
            EventType::PLUGIN_HEALTH_CHANGED,
            crate::tx::EVENT_JSON_MAX_BYTES as i64
        ])
        .map_err(storage_error)?;
    let event: Option<CommittedEvent> = rows
        .next()
        .map_err(storage_error)?
        .map(|row| serde_json::from_str(row_text(row, 0)?).map_err(storage_error))
        .transpose()?;
    let mut receipt = tx.prepare(
        "SELECT CASE WHEN octet_length(request_json) <= ?2 THEN request_json END,
                CASE WHEN octet_length(request_json) + octet_length(response_json) <= ?2 THEN response_json END
         FROM operation_receipts WHERE operation_id = ?1",
    ).map_err(storage_error)?;
    let mut receipts = receipt
        .query(params![
            operation_id.to_string(),
            crate::tx::RECEIPT_MATERIAL_MAX_BYTES as i64
        ])
        .map_err(storage_error)?;
    let response = if let Some(row) = receipts.next().map_err(storage_error)? {
        let response: CommittedMutation =
            serde_json::from_str(row_text(row, 1)?).map_err(storage_error)?;
        if !crate::plugin_ops::lifecycle::valid_reconciliation_health_request(
            operation_id,
            row_text(row, 0)?,
            &response.event.affected.plugin_ids,
        ) || event.as_ref().is_some_and(|event| event != &response.event)
        {
            return Err(invalid());
        }
        Some(response.event)
    } else {
        None
    };
    let mut event = event.or(response).ok_or_else(invalid)?;
    validate_committed_event(&event)?;
    let Some(ResourceSnapshot::Plugin { plugin }) = event.snapshot else {
        return Err(invalid());
    };
    let affected = std::mem::take(&mut event.affected.plugin_ids);
    if operation_id.as_uuid().get_version_num() != 8
        || event.operation_id != operation_id
        || event.revision != revision
        || event.occurred_at != created_at
        || event.event_type.as_str() != EventType::PLUGIN_HEALTH_CHANGED
        || affected.first() != Some(&plugin.plugin_id)
        || event.affected != junban_app::AffectedIds::default()
        || event.resync != junban_app::ResyncScope::PLUGINS
        || !matches!(
            (plugin.runtime_state, plugin.last_error_code.as_deref()),
            (
                junban_app::PluginRuntimeState::Suspended,
                Some("dependency_failed" | "http_ambiguous")
            ) | (
                junban_app::PluginRuntimeState::ReverifyRequired,
                Some("package_invalid")
            )
        )
    {
        return Err(invalid());
    }
    Ok(plugin.plugin_id)
}

/// Repair only the historical display-text subject when independent retained
/// material still identifies it. Unprovable rows stay untouched for diagnosis.
pub(crate) fn repair_legacy_reconciliation_subjects(
    connection: &Connection,
    profile_dir: &Path,
) -> Result<(), RepositoryError> {
    normalize_reconciliation_subjects(connection, Some(profile_dir))
}

fn normalize_reconciliation_subjects(
    connection: &Connection,
    mut preserve_original_in: Option<&Path>,
) -> Result<(), RepositoryError> {
    let tx = connection.unchecked_transaction().map_err(storage_error)?;
    {
        // Keyset iteration permits an in-place correction without relying on the
        // behavior of SQLite cursors over rows being updated, or collecting a history.
        let mut scan = tx
            .prepare(
                "SELECT revision, operation_id, created_at FROM activity
             WHERE revision > ?1 AND kind = ?2 AND subject_type = 'plugin' AND subject_id = ?3
             ORDER BY revision LIMIT 1",
            )
            .map_err(storage_error)?;
        let mut update = tx
            .prepare("UPDATE activity SET subject_id = ?1 WHERE revision = ?2")
            .map_err(storage_error)?;
        let mut after = 0_i64;
        loop {
            let mut rows = scan
                .query(params![
                    after,
                    EventType::PLUGIN_HEALTH_CHANGED,
                    LEGACY_RECONCILIATION_SUBJECT
                ])
                .map_err(storage_error)?;
            let Some(row) = rows.next().map_err(storage_error)? else {
                break;
            };
            after = row.get(0).map_err(storage_error)?;
            let Some((operation, created)) = row_text(row, 1)
                .ok()
                .and_then(|s| OperationId::parse(s).ok())
                .zip(row_text(row, 2).ok().and_then(|s| parse_timestamp(s).ok()))
            else {
                continue;
            };
            drop(rows);
            if let Ok(plugin_id) =
                validate_legacy_reconciliation(&tx, operation, after as u64, created)
            {
                if let Some(profile_dir) = preserve_original_in.take() {
                    migration::create_verified_pre_migration_backup(
                        &tx,
                        profile_dir,
                        CURRENT_SCHEMA_VERSION,
                        "pre-reconciliation-repair-",
                    )
                    .map_err(storage_error)?;
                }
                update
                    .execute(params![plugin_id.as_str(), after])
                    .map_err(storage_error)?;
            }
        }
    }
    tx.commit().map_err(storage_error)
}

fn validate_subject(
    subject_type: Option<&str>,
    subject_id: Option<&str>,
) -> Result<(), RepositoryError> {
    match (subject_type, subject_id) {
        (None, None) => Ok(()),
        (Some("task"), Some(id)) => TaskId::parse(id).map(|_| ()).map_err(storage_error),
        (Some("project"), Some(id)) => ProjectId::parse(id).map(|_| ()).map_err(storage_error),
        (Some("section"), Some(id)) => SectionId::parse(id).map(|_| ()).map_err(storage_error),
        (Some("tag"), Some(id)) => TagId::parse(id).map(|_| ()).map_err(storage_error),
        (Some("template"), Some(id)) => TemplateId::parse(id).map(|_| ()).map_err(storage_error),
        (Some("saved_filter"), Some(id)) => {
            SavedFilterId::parse(id).map(|_| ()).map_err(storage_error)
        }
        (Some("comment"), Some(id)) => CommentId::parse(id).map(|_| ()).map_err(storage_error),
        (Some("time_block"), Some("replan")) => Ok(()),
        (Some("time_block"), Some(id)) => TimeBlockId::parse(id).map(|_| ()).map_err(storage_error),
        (Some("time_slot"), Some(id)) => TimeSlotId::parse(id).map(|_| ()).map_err(storage_error),
        (Some("operation"), Some(id)) => OperationId::parse(id).map(|_| ()).map_err(storage_error),
        (Some("settings"), Some("settings")) | (Some("import"), Some(_)) => Ok(()),
        (Some("ai_credential"), Some(id)) => {
            parse_canonical_ai_id(id, junban_domain::AiCredentialId::parse).map(|_| ())
        }
        (Some("ai_session"), Some(id)) => parse_canonical_ai_id(id, AiSessionId::parse).map(|_| ()),
        (Some("ai_memory"), Some(id)) => parse_canonical_ai_id(id, AiMemoryId::parse).map(|_| ()),
        (Some("ai_approval"), Some(id)) => {
            parse_canonical_ai_id(id, AiApprovalId::parse).map(|_| ())
        }
        (Some("ai_message"), Some(id)) => parse_canonical_ai_id(id, AiMessageId::parse).map(|_| ()),
        (Some("ai_run" | "ai_response"), Some(id)) => {
            parse_canonical_ai_id(id, AiRunId::parse).map(|_| ())
        }
        (Some("ai_response_rewrite"), Some("edit" | "retry" | "regenerate")) => Ok(()),
        (Some("plugin"), Some(id)) => junban_plugin_sdk::PluginId::parse(id)
            .map(|_| ())
            .map_err(storage_error),
        (Some("ai_session_memory"), Some(id)) => {
            let (session, memory) = id.split_once(':').ok_or_else(|| {
                RepositoryError::Storage("invalid AI session-memory subject".to_owned())
            })?;
            parse_canonical_ai_id(session, AiSessionId::parse)?;
            parse_canonical_ai_id(memory, AiMemoryId::parse)?;
            Ok(())
        }
        _ => Err(RepositoryError::Storage(
            "invalid activity subject".to_owned(),
        )),
    }
}
fn validate_reminder_value(reminder: &ReminderOccurrence) -> Result<(), RepositoryError> {
    if let Some(term) = &reminder.claim_term {
        ReminderFenceTerm::parse(term.as_str()).map_err(storage_error)?;
    }
    let valid = match reminder.state {
        ReminderOccurrenceState::Pending => {
            reminder.claim_term.is_none()
                && reminder.claim_expires_at.is_none()
                && reminder.terminal_channel.is_none()
        }
        ReminderOccurrenceState::Claimed => {
            reminder.claim_term.is_some()
                && reminder.claim_expires_at.is_some()
                && reminder.next_attempt_at.is_none()
                && reminder.terminal_channel.is_none()
                && reminder.terminal_error_code.is_none()
        }
        ReminderOccurrenceState::Delivered => {
            reminder.claim_term.is_some()
                && reminder.claim_expires_at.is_none()
                && reminder.next_attempt_at.is_none()
                && reminder.terminal_channel.is_some()
                && reminder.terminal_error_code.is_none()
        }
        ReminderOccurrenceState::Failed => {
            reminder.claim_term.is_some()
                && reminder.claim_expires_at.is_none()
                && reminder.next_attempt_at.is_none()
                && reminder.terminal_channel.is_none()
                && reminder.terminal_error_code.is_some()
        }
        ReminderOccurrenceState::Cancelled => {
            reminder.claim_term.is_none()
                && reminder.claim_expires_at.is_none()
                && reminder.next_attempt_at.is_none()
                && reminder.terminal_channel.is_none()
        }
    };
    if valid {
        Ok(())
    } else {
        Err(RepositoryError::Storage(
            "invalid reminder claim state".to_owned(),
        ))
    }
}

fn validate_inverse(inverse: &crate::ops_types::Inverse) -> Result<(), RepositoryError> {
    use crate::ops_types::Inverse;
    match inverse {
        Inverse::DeleteTasks { task_ids } => validate_task_ids(task_ids),
        Inverse::DeleteImport {
            task_ids,
            projects,
            tags,
        } => {
            validate_task_ids(task_ids)?;
            for project in projects {
                validate_project_value(project)?;
            }
            for tag in tags {
                validate_tag_value(tag)?;
            }
            Ok(())
        }
        Inverse::RestoreImport {
            tasks,
            projects,
            tags,
        } => {
            validate_task_collection(tasks)?;
            for project in projects {
                validate_project_value(project)?;
            }
            for tag in tags {
                validate_tag_value(tag)?;
            }
            Ok(())
        }
        Inverse::RestoreClosure { closure } => {
            validate_task_collection(&closure.tasks)?;
            for comment in &closure.comments {
                validate_comment_value(comment)?;
            }
            for relation in &closure.relations {
                validate_relation_value(relation)?;
            }
            for activity in &closure.activity {
                if activity.revision == 0 {
                    return Err(RepositoryError::Storage(
                        "invalid activity in undo closure".to_owned(),
                    ));
                }
            }
            for reminder in &closure.reminders {
                validate_reminder_value(reminder)?;
            }
            validate_planning_links(&closure.slot_memberships, &closure.block_links)?;
            Ok(())
        }
        Inverse::RestoreTasks {
            tasks,
            reminders,
            slot_memberships,
            block_links,
        } => {
            validate_task_collection(tasks)?;
            for reminder in reminders {
                validate_reminder_value(reminder)?;
            }
            validate_planning_links(slot_memberships, block_links)?;
            Ok(())
        }
        Inverse::ReverseCompletion {
            sources,
            generated_ids,
            source_reminders,
        } => {
            validate_task_collection(sources)?;
            validate_task_ids(generated_ids)?;
            validate_disjoint_task_id_union(
                &sources.iter().map(|task| task.id).collect::<Vec<_>>(),
                generated_ids,
            )?;
            for reminder in source_reminders {
                validate_reminder_value(reminder)?;
            }
            Ok(())
        }
        Inverse::RestoreOrders { orders } => {
            validate_task_ids(&orders.iter().map(|(id, _)| *id).collect::<Vec<_>>())
        }
        Inverse::RestoreComment { before, .. } => {
            if let Some(comment) = before {
                validate_comment_value(comment)?;
            }
            Ok(())
        }
        Inverse::RestoreRelation { relation, .. } => validate_relation_value(relation),
    }
}

fn validate_project_value(project: &junban_domain::Project) -> Result<(), RepositoryError> {
    EntityName::new(project.name.as_str()).map_err(storage_error)?;
    HexColor::new(project.color.as_str()).map_err(storage_error)?;
    if let Some(icon) = &project.icon {
        junban_domain::IconText::new(icon.as_str()).map_err(storage_error)?;
    }
    if project.parent_id == Some(project.id) {
        return Err(RepositoryError::Storage(
            "invalid project parent".to_owned(),
        ));
    }
    Ok(())
}

fn validate_tag_value(tag: &junban_domain::Tag) -> Result<(), RepositoryError> {
    TagName::new(tag.name.as_str()).map_err(storage_error)?;
    HexColor::new(tag.color.as_str()).map_err(storage_error)?;
    Ok(())
}

fn validate_comment_value(comment: &junban_domain::Comment) -> Result<(), RepositoryError> {
    CommentBody::new(comment.content.as_str()).map_err(storage_error)?;
    Ok(())
}

fn validate_relation_value(relation: &junban_domain::TaskRelation) -> Result<(), RepositoryError> {
    if relation.from_task_id == relation.to_task_id {
        Err(RepositoryError::Storage("invalid undo relation".to_owned()))
    } else {
        Ok(())
    }
}

fn validate_planning_links(
    memberships: &[crate::ops_types::ClosureSlotMembership],
    links: &[crate::ops_types::ClosureBlockLink],
) -> Result<(), RepositoryError> {
    if memberships.len() > junban_domain::MAX_BULK_IDS
        || links.len() > junban_domain::MAX_BULK_IDS
        || memberships.iter().any(|membership| membership.position < 0)
    {
        return Err(RepositoryError::Storage(
            "invalid planning links in undo material".to_owned(),
        ));
    }
    Ok(())
}
/// Validate each task value and require a unique, bulk-bounded identity list.
fn validate_task_collection(tasks: &[Task]) -> Result<(), RepositoryError> {
    for task in tasks {
        validate_task_value(task)?;
    }
    validate_task_ids(&tasks.iter().map(|task| task.id).collect::<Vec<_>>())
}

/// Require two already-unique ID lists to be disjoint and bulk-bounded in union.
fn validate_disjoint_task_id_union(
    left: &[TaskId],
    right: &[TaskId],
) -> Result<(), RepositoryError> {
    let mut seen = std::collections::HashSet::with_capacity(left.len().saturating_add(right.len()));
    seen.extend(left.iter().copied());
    for id in right {
        if !seen.insert(*id) {
            return Err(RepositoryError::Storage(
                "overlapping task IDs in serialized material".to_owned(),
            ));
        }
    }
    if seen.len() > junban_domain::MAX_BULK_IDS {
        return Err(RepositoryError::Storage(
            "too many task IDs in serialized material".to_owned(),
        ));
    }
    Ok(())
}

fn validate_post_image(post: &crate::ops_types::PostImage) -> Result<(), RepositoryError> {
    // Primary affected-task footprint is the unique union of present tasks,
    // absent task IDs, and order keys. Repeated references across those views
    // count once; present/absent identity contradictions are rejected.
    let mut affected = std::collections::HashSet::with_capacity(
        post.tasks
            .len()
            .saturating_add(post.absent_task_ids.len())
            .saturating_add(post.orders.len()),
    );
    for (key, task) in &post.tasks {
        validate_task_value(task)?;
        if key != &task.id.to_string() {
            return Err(RepositoryError::Storage(
                "invalid task post-image key".to_owned(),
            ));
        }
        affected.insert(task.id);
        if affected.len() > junban_domain::MAX_BULK_IDS {
            return Err(RepositoryError::Storage(
                "too many task IDs in serialized material".to_owned(),
            ));
        }
    }
    validate_task_ids(&post.absent_task_ids)?;
    for id in &post.absent_task_ids {
        if post.tasks.contains_key(&id.to_string()) {
            return Err(RepositoryError::Storage(
                "overlapping present and absent task IDs in post-image".to_owned(),
            ));
        }
        affected.insert(*id);
        if affected.len() > junban_domain::MAX_BULK_IDS {
            return Err(RepositoryError::Storage(
                "too many task IDs in serialized material".to_owned(),
            ));
        }
    }
    for key in post.orders.keys() {
        let order_id = TaskId::parse(key).map_err(storage_error)?;
        affected.insert(order_id);
        if affected.len() > junban_domain::MAX_BULK_IDS {
            return Err(RepositoryError::Storage(
                "too many task IDs in serialized material".to_owned(),
            ));
        }
    }
    for (key, comment) in &post.comments {
        validate_comment_value(comment)?;
        if key != &comment.id.to_string() {
            return Err(RepositoryError::Storage(
                "invalid comment post-image key".to_owned(),
            ));
        }
    }
    for (key, project) in &post.projects {
        validate_project_value(project)?;
        if key != &project.id.to_string() {
            return Err(RepositoryError::Storage(
                "invalid project post-image key".to_owned(),
            ));
        }
    }
    for (key, tag) in &post.tags {
        validate_tag_value(tag)?;
        if key != &tag.id.to_string() {
            return Err(RepositoryError::Storage(
                "invalid tag post-image key".to_owned(),
            ));
        }
    }
    for relation in post.relations_present.iter().chain(&post.relations_absent) {
        validate_relation_value(relation)?;
    }
    for (key, reminder) in &post.reminders {
        validate_reminder_value(reminder)?;
        if key != &reminder.map_key() {
            return Err(RepositoryError::Storage(
                "invalid reminder post-image key".to_owned(),
            ));
        }
    }
    for (key, state) in &post.time_slots {
        TimeSlotId::parse(key).map_err(storage_error)?;
        junban_domain::OrderedSlotMembership::new(state.task_ids.clone()).map_err(storage_error)?;
        if state.revision == 0 {
            return Err(RepositoryError::Storage(
                "invalid slot post-image".to_owned(),
            ));
        }
    }
    for (key, state) in &post.time_blocks {
        TimeBlockId::parse(key).map_err(storage_error)?;
        if state.revision == 0 {
            return Err(RepositoryError::Storage(
                "invalid block post-image".to_owned(),
            ));
        }
    }
    Ok(())
}

fn normalize_runtime_state(connection: &Connection) -> Result<(), RepositoryError> {
    // A delete decision is local to the backups kept on this computer, not exported state.
    connection
        .execute(
            "DELETE FROM app_settings WHERE key = ?1",
            [crate::settings_ops::SKIPPED_BACKUP_DATE],
        )
        .map_err(storage_error)?;
    connection
        .execute(
            "UPDATE reminder_occurrences
             SET state = CASE WHEN EXISTS (
                     SELECT 1 FROM tasks WHERE tasks.id = reminder_occurrences.task_id
                     AND tasks.status = 'pending' AND tasks.remind_at = reminder_occurrences.remind_at
                 ) THEN 'pending' ELSE 'cancelled' END,
                 claim_term = NULL, claim_expires_at = NULL
             WHERE state = 'claimed'",
            [],
        )
        .map_err(storage_error)?;
    connection
        .execute("DELETE FROM reminder_delivery_lease", [])
        .map_err(storage_error)?;
    Ok(())
}

/// Disable and invalidate persisted plugin runtime authority on a restore candidate.
/// This never reads package/component files or constructs a plugin host.
fn sanitize_restored_plugin_state(
    connection: &Connection,
    event_epoch: &str,
) -> Result<(), RepositoryError> {
    let transaction = connection.unchecked_transaction().map_err(storage_error)?;
    let exhausted: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM plugins WHERE activation_epoch = ?1)",
            [i64::MAX],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    if exhausted {
        return Err(RepositoryError::Storage(
            "plugin activation epoch exhausted while sanitizing restore candidate".to_owned(),
        ));
    }
    let now = Timestamp::now();
    // Invocation rows fence the old activation epoch, so remove them before advancing
    // plugin epochs in this same transaction.
    transaction
        .execute("DELETE FROM plugin_invocations", [])
        .map_err(storage_error)?;
    // A single normalization instant must not predate any plugin/cursor it replaces.
    // SQLite text order differs from instant order for variable fractional seconds.
    let normalized_at = {
        let mut scan = transaction.prepare(
            "SELECT updated_at FROM plugins UNION ALL SELECT updated_at FROM plugin_event_cursors",
        ).map_err(storage_error)?;
        let mut rows = scan.query([]).map_err(storage_error)?;
        let mut latest = now;
        while let Some(row) = rows.next().map_err(storage_error)? {
            latest = latest.max(parse_timestamp(row_text(row, 0)?)?);
        }
        latest.to_string()
    };
    transaction
        .execute(
            "UPDATE plugins SET desired_enabled = 0, activation_epoch = activation_epoch + 1,
            runtime_state = 'reverify_required', failure_count = 0, last_error_code = NULL,
            next_retry_at = NULL, updated_at = ?1",
            [&normalized_at],
        )
        .map_err(storage_error)?;
    let head: i64 = transaction
        .query_row(
            "SELECT global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    transaction
        .execute(
            "UPDATE plugin_event_cursors
             SET event_epoch = ?1, revision = ?2, resync_required = 1, updated_at = ?3",
            params![event_epoch, head, normalized_at],
        )
        .map_err(storage_error)?;
    transaction.commit().map_err(storage_error)
}

/// Clear restored credentials and ephemeral dispatch authority without touching AI secrets.
fn sanitize_restored_ai_state(connection: &Connection) -> Result<(), RepositoryError> {
    let now = Timestamp::now();
    let mut settings = read_settings(connection)?;
    settings = settings.cleared_for_restore();
    settings.validate().map_err(crate::helpers::validation)?;
    let json = serde_json::to_string(&settings).map_err(storage_error)?;
    let updated = connection
        .execute(
            "UPDATE app_settings SET value_json = ?1, updated_at = ?2 WHERE key = ?3",
            params![json, now.to_string(), SETTINGS_KEY],
        )
        .map_err(storage_error)?;
    if updated != 1 {
        return Err(RepositoryError::Storage(
            "settings_json row missing while sanitizing restore candidate".into(),
        ));
    }
    crate::ai_ops::cancel_restored_ai_runtime_state(connection)?;
    crate::ai_ops::recompute_ai_quotas(connection)?;
    Ok(())
}

const CATALOG_SQL: &str = "SELECT name, type, tbl_name, sql FROM main.sqlite_schema";

fn assert_canonical_schema(
    connection: &Connection,
    profile_dir: &Path,
) -> Result<(), RepositoryError> {
    let mut canonical = Connection::open_in_memory().map_err(storage_error)?;
    migration::migrate(&mut canonical, profile_dir).map_err(storage_error)?;
    let mut expected = std::collections::HashMap::new();
    let mut statement = canonical.prepare(CATALOG_SQL).map_err(storage_error)?;
    let mut rows = statement.query([]).map_err(storage_error)?;
    while let Some(row) = rows.next().map_err(storage_error)? {
        expected.insert(
            row.get::<_, String>(0).map_err(storage_error)?,
            (
                row.get::<_, String>(1).map_err(storage_error)?,
                row.get::<_, String>(2).map_err(storage_error)?,
                row.get::<_, Option<String>>(3).map_err(storage_error)?,
            ),
        );
    }

    // Scan the physical catalog directly; never sort or collect uploaded SQL.
    let mismatch = || {
        RepositoryError::Storage("backup payload schema does not match the canonical schema".into())
    };
    let mut statement = connection.prepare(CATALOG_SQL).map_err(storage_error)?;
    let mut rows = statement.query([]).map_err(storage_error)?;
    while let Some(row) = rows.next().map_err(storage_error)? {
        let (kind, table, sql) = expected.remove(row_text(row, 0)?).ok_or_else(mismatch)?;
        if row_text(row, 1)? != kind
            || row_text(row, 2)? != table
            || row
                .get_ref(3)
                .map_err(storage_error)?
                .as_str_or_null()
                .map_err(storage_error)?
                != sql.as_deref()
        {
            return Err(mismatch());
        }
    }
    if !expected.is_empty() {
        return Err(mismatch());
    }
    Ok(())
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

pub(crate) fn temp_backup_path(profile_dir: &Path, kind: &str, extension: &str) -> PathBuf {
    let stamp = Timestamp::now().to_string().replace(':', "-");
    let unique = TaskId::new().as_uuid().to_string();
    profile_dir
        .join(BACKUPS_DIR)
        .join(format!(".{kind}-{stamp}-{unique}.{extension}"))
}

pub(crate) fn recovery_candidate_identity(
    path: &Path,
    profile_dir: &Path,
) -> Result<(u64, String, i64, String), RepositoryError> {
    let len = fs::metadata(path).map_err(storage_error)?.len();
    let sha256 = hex_digest(hash_file(path)?);
    let connection = open_catalog_verified(path, profile_dir)?;
    validate_recovery_database(&connection)?;
    let schema_version = read_schema_version(&connection)?;
    let event_epoch: String = connection
        .query_row(
            "SELECT event_epoch FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    Ok((len, sha256, schema_version, event_epoch))
}

pub(crate) fn validate_recovery_candidate(
    path: &Path,
    profile_dir: &Path,
    expected_len: u64,
    expected_sha256: &str,
    expected_schema_version: i64,
    expected_event_epoch: &str,
) -> Result<(), RepositoryError> {
    if fs::metadata(path).map_err(storage_error)?.len() != expected_len
        || hex_digest(hash_file(path)?) != expected_sha256
    {
        return Err(RepositoryError::Storage(
            "recovery candidate identity does not match cutover marker".to_owned(),
        ));
    }
    let connection = open_catalog_verified(path, profile_dir)?;
    validate_recovery_database(&connection)?;
    let schema_version = read_schema_version(&connection)?;
    let event_epoch: String = connection
        .query_row(
            "SELECT event_epoch FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    if schema_version != expected_schema_version || event_epoch != expected_event_epoch {
        return Err(RepositoryError::Storage(
            "recovery candidate state does not match cutover marker".to_owned(),
        ));
    }
    Ok(())
}

fn validate_recovery_database(connection: &Connection) -> Result<(), RepositoryError> {
    assert_integrity(connection)?;
    assert_foreign_keys_clean(connection)?;
    if read_schema_version(connection)? != CURRENT_SCHEMA_VERSION {
        return Err(RepositoryError::Storage(
            "recovery candidate schema version is unsupported".to_owned(),
        ));
    }
    validate_authoritative_rows(connection).map_err(|error| match error {
        RepositoryError::Validation(junban_domain::ValidationError::Invalid {
            field: "task_relations",
            ..
        }) => invalid_backup(),
        other => other,
    })?;
    Ok(())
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

fn sync_candidate(file: &File) -> io::Result<()> {
    #[cfg(test)]
    if FAIL_CANDIDATE_SYNC.with(|fail| fail.get()) {
        return Err(io::Error::other("injected candidate sync failure"));
    }
    file.sync_all()
}

#[cfg(test)]
thread_local! {
    static FAIL_CANDIDATE_SYNC: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

// Restore faults and observations are keyed on the profile directory, so restores of
// other profiles running in parallel tests never consume or overwrite them.
#[cfg(test)]
type ProfileFaults = std::sync::Mutex<std::collections::BTreeSet<PathBuf>>;
#[cfg(test)]
static POST_COPY_EPOCH: std::sync::Mutex<std::collections::BTreeMap<PathBuf, String>> =
    std::sync::Mutex::new(std::collections::BTreeMap::new());
#[cfg(test)]
static FAIL_AFTER_COPY: ProfileFaults = std::sync::Mutex::new(std::collections::BTreeSet::new());
#[cfg(test)]
static FAIL_ROLLBACK: ProfileFaults = std::sync::Mutex::new(std::collections::BTreeSet::new());

#[cfg(test)]
fn take_fault(faults: &ProfileFaults, profile_dir: &Path) -> bool {
    faults
        .lock()
        .expect("restore faults poisoned")
        .remove(profile_dir)
}

#[cfg(test)]
fn record_post_copy_epoch(
    connection: &Connection,
    profile_dir: &Path,
) -> Result<(), RepositoryError> {
    let epoch: String = connection
        .query_row(
            "SELECT event_epoch FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    POST_COPY_EPOCH
        .lock()
        .expect("post-copy epoch poisoned")
        .insert(profile_dir.to_owned(), epoch);
    if take_fault(&FAIL_AFTER_COPY, profile_dir) {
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
    use junban_app::{PluginRepository, Repository};
    use junban_domain::{
        OperationId, TaskDraft, TaskTitle, frame_backup_envelope, parse_backup_envelope, sha256_hex,
    };
    use junban_plugin_sdk::{
        Capability, CommandDeclaration, HttpMethod, HttpOrigin, HttpScope, Permission,
        PermissionScope, Publisher, RuntimeManifest, RuntimeProfile, UnscopedPermission,
        WitAuthority, scope_hash,
    };

    #[test]
    fn excessive_wal_growth_abandons_the_snapshot_and_releases_the_reader() {
        let (dir, _owner) = temp_profile();
        let db = dir.path().join(crate::DATABASE_FILE);
        let writer = Connection::open(&db).unwrap();
        checkpoint_wal(&writer).unwrap();
        let mut budget = SnapshotBudget::new(&db).unwrap();
        // Allow zero additional frames; one commit after the snapshot is enough.
        budget.max_wal_len = SnapshotBudget::wal_len(&budget.wal).unwrap();
        let backup = backup_with_budget(&db, dir.path(), budget, || {
            writer.pragma_update(None, "user_version", 1).unwrap();
        });
        assert_eq!(
            backup.unwrap_err(),
            RepositoryError::Storage(SNAPSHOT_BUDGET_ERROR.into())
        );
        checkpoint_wal(&writer).unwrap();
        assert_eq!(
            fs::read_dir(dir.path().join(BACKUPS_DIR)).unwrap().count(),
            0
        );
    }

    #[test]
    fn aged_snapshot_only_expires_when_writes_grow_the_wal() {
        let (dir, _owner) = temp_profile();
        let db = dir.path().join(crate::DATABASE_FILE);
        let writer = Connection::open(&db).unwrap();
        checkpoint_wal(&writer).unwrap();
        // Inject an elapsed age limit instead of sleeping for two minutes.
        let aged_budget = || {
            let mut budget = SnapshotBudget::new(&db).unwrap();
            budget.deadline = Instant::now();
            budget
        };
        let quiet = backup_with_budget(&db, dir.path(), aged_budget(), || {}).unwrap();
        drop(prepare_restore(dir.path(), quiet).unwrap());

        let busy = backup_with_budget(&db, dir.path(), aged_budget(), || {
            // Two real commits grow the pinned WAL beyond the age threshold,
            // leaving the profile schema unchanged and well below the hard cap.
            writer
                .execute(
                    "CREATE TABLE write_load AS SELECT zeroblob(?1) AS bytes",
                    [i64::try_from(AGED_SNAPSHOT_WAL_GROWTH).unwrap()],
                )
                .unwrap();
            writer.execute_batch("DROP TABLE write_load").unwrap();
        });
        assert_eq!(
            busy.unwrap_err(),
            RepositoryError::Storage(SNAPSHOT_BUDGET_ERROR.into())
        );
        checkpoint_wal(&writer).unwrap();
    }

    fn temp_profile() -> (TempDir, ProfileOwner) {
        let dir = temp_dir();
        let owner = ProfileOwner::open(dir.path()).unwrap();
        (dir, owner)
    }

    fn temp_dir() -> TempDir {
        TempDir(crate::temp_profile())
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

    fn inject_fault(faults: &ProfileFaults, dir: &TempDir) {
        faults.lock().unwrap().insert(dir.path().to_owned());
    }

    fn post_copy_epoch(dir: &TempDir) -> Option<String> {
        POST_COPY_EPOCH.lock().unwrap().get(dir.path()).cloned()
    }

    #[test]
    fn syncing_rollback_snapshot_preserves_its_contents() {
        let dir = temp_dir();
        let path = dir.path().join("rollback.sqlite3");
        let contents = b"original rollback contents";
        crate::create_owner_private_file(&path)
            .unwrap()
            .write_all(contents)
            .unwrap();

        fsync_and_drop_page_cache(&path).unwrap();
        assert_eq!(fs::read(&path).unwrap(), contents);
    }

    #[tokio::test]
    async fn restore_rejects_invalid_manifest_and_sync_failure_without_leaking_candidate() {
        let (dir, owner) = temp_profile();
        let repo = owner.repository();
        let initial = repo.get_sync_state().await.unwrap();
        let backup = repo.create_backup().await.unwrap();
        let (mut manifest, payload) =
            parse_backup_envelope(&fs::read(backup.path()).unwrap()).unwrap();
        manifest.payload_sha256 = "not a sha256".into();
        let json = serde_json::to_vec(&manifest).unwrap();
        let mut envelope = Vec::new();
        write_backup_header(
            &BackupHeader {
                magic: *junban_domain::BACKUP_MAGIC,
                version: BACKUP_VERSION,
                manifest_len: json.len() as u32,
                manifest_sha256: sha256_bytes(&json),
                payload_len: payload.len() as u64,
            },
            &mut envelope,
        )
        .unwrap();
        envelope.extend_from_slice(&json);
        envelope.extend_from_slice(&payload);
        let upload = dir.path().join("invalid-hash.backup");
        fs::write(&upload, &envelope).unwrap();
        let staging = || {
            fs::read_dir(dir.path().join(BACKUPS_DIR))
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect::<std::collections::BTreeSet<_>>()
        };
        let before = staging();
        assert!(matches!(
            repo.prepare_restore(StagedFile::new(upload, envelope.len() as u64))
                .await,
            Err(RepositoryError::Validation(_))
        ));
        assert_eq!(staging(), before);
        let upload = dir.path().join("sync-fault.backup");
        fs::copy(backup.path(), &upload).unwrap();
        FAIL_CANDIDATE_SYNC.with(|fail| fail.set(true));
        let result = prepare_restore(dir.path(), StagedFile::new(upload, backup.len()));
        FAIL_CANDIDATE_SYNC.with(|fail| fail.set(false));
        assert!(matches!(result, Err(RepositoryError::Storage(_))));
        assert_eq!(staging(), before);
        assert_eq!(repo.get_sync_state().await.unwrap(), initial);
        let candidate = repo.prepare_restore(backup).await.unwrap();
        drop(candidate);
    }

    #[tokio::test]
    async fn restore_catalog_gate_rejects_inert_noncanonical_and_oversized_metadata() {
        let (dir, owner) = temp_profile();
        let repo = owner.repository();
        let before = repo.get_sync_state().await.unwrap();
        let backup = repo.create_backup().await.unwrap();
        for metadata in [
            "inert".to_string(),
            "x".repeat(CATALOG_ROW_BYTES_MAX as usize),
        ] {
            let upload = rewrite_backup_payload(
                &dir,
                &backup,
                &format!("CREATE TABLE extra_metadata(value TEXT DEFAULT '{metadata}')"),
            );
            // Reject at the read-only physical gate itself, without call-through to
            // integrity_check, schema_migrations, inventory, or candidate sanitization.
            assert!(
                open_catalog_verified(&dir.path().join("hostile.sqlite3"), dir.path()).is_err()
            );
            assert!(matches!(
                repo.prepare_restore(upload).await,
                Err(RepositoryError::Validation(_))
            ));
        }
        assert_eq!(repo.get_sync_state().await.unwrap(), before);
    }

    #[test]
    fn stored_task_validation_keeps_tag_groups_separate_and_rejects_uuid_aliases() {
        let mut db = Connection::open_in_memory().unwrap();
        migration::migrate(&mut db, Path::new(".")).unwrap();
        let now = Timestamp::from_second(1_700_000_000).unwrap();
        let ids = [TaskId::new(), TaskId::new()];
        for id in ids {
            let task = Task::new(id, TaskTitle::new("Tagged task").unwrap(), None, now, 1);
            crate::rows::insert_task(&db, &task).unwrap();
        }
        // SQLite's text keys are distinct, but both links decode to the same domain UUID.
        let tag = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        for (id, name, raw) in [
            (ids[0], "one", tag.to_owned()),
            (ids[1], "two", tag.to_uppercase()),
        ] {
            db.execute(
                "INSERT INTO tags(id, name, name_normalized, color, created_at, updated_at)
                 VALUES (?1, ?2, ?2, '#123456', ?3, ?3)",
                params![raw, name, now.to_string()],
            )
            .unwrap();
            db.execute(
                "INSERT INTO task_tags VALUES (?1, ?2)",
                params![id.to_string(), raw],
            )
            .unwrap();
        }
        validate_stored_tasks(&db, 1).unwrap();
        db.execute(
            "INSERT INTO task_tags VALUES (?1, ?2)",
            params![ids[1].to_string(), tag],
        )
        .unwrap();
        assert!(validate_stored_tasks(&db, 1).is_err());
    }

    #[tokio::test]
    async fn backup_streams_large_rows_and_checks_the_row_after_the_old_page_boundary() {
        let (dir, owner) = temp_profile();
        let mut connection = Connection::open(dir.path().join(crate::DATABASE_FILE)).unwrap();
        let now = Timestamp::now();
        connection.execute_batch("BEGIN IMMEDIATE").unwrap();
        for i in 1..=VALIDATION_PAGE_ROWS + 1 {
            let id = OperationId::parse(&uuid::Uuid::from_u128(i as u128).to_string()).unwrap();
            let mut draft = TaskDraft::new(TaskTitle::new("receipt fixture").unwrap());
            draft.description = MarkdownText::new("x".repeat(if i > VALIDATION_PAGE_ROWS {
                10_000
            } else {
                4096
            }))
            .unwrap();
            crate::task_ops::create_task(&mut connection, id, TaskId::new(), draft, now).unwrap();
        }
        connection.execute_batch("COMMIT").unwrap();
        let row_bytes: usize = connection.query_row(
            "SELECT MAX(octet_length(request_json) + octet_length(response_json)) FROM operation_receipts",
            [], |row| row.get::<_, u32>(0),
        ).unwrap() as usize;
        // Measure the previous reader's retained raw String allocations on exactly
        // this small fixture. The streaming reader borrows only the current pair.
        let page_bytes: usize = {
            let mut stmt = connection.prepare(
                "SELECT request_json, response_json FROM operation_receipts ORDER BY operation_id LIMIT ?1",
            ).unwrap();
            let page = stmt
                .query_map([VALIDATION_PAGE_ROWS], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })
                .unwrap()
                .collect::<rusqlite::Result<Vec<_>>>()
                .unwrap();
            page.iter()
                .map(|(request, response)| request.capacity() + response.capacity())
                .sum()
        };
        eprintln!(
            "receipt raw material: largest borrowed pair {row_bytes} bytes; old page String capacities {page_bytes} bytes (not RSS)"
        );
        assert!(row_bytes > 20_000 && page_bytes > row_bytes * 40);
        let repo = owner.repository();
        let backup = repo.create_backup().await.unwrap();
        let candidate = repo.prepare_restore(backup).await.unwrap();
        drop(candidate);
        let last = VALIDATION_PAGE_ROWS + 1;
        let bad_receipt_id =
            OperationId::parse(&uuid::Uuid::from_u128(last as u128).to_string()).unwrap();
        connection
            .execute(
                "UPDATE events SET event_json = '{}' WHERE revision = ?1",
                [last],
            )
            .unwrap();
        assert!(repo.create_backup().await.is_err());
        connection
            .execute(
                "UPDATE events SET event_json = json_extract(
            (SELECT response_json FROM operation_receipts WHERE operation_id = ?1), '$.event')
            WHERE revision = ?2",
                params![bad_receipt_id.to_string(), last],
            )
            .unwrap();
        connection
            .execute(
                "UPDATE operation_receipts SET request_json = '[]' WHERE operation_id = ?1",
                [bad_receipt_id.to_string()],
            )
            .unwrap();
        let tx = connection.unchecked_transaction().unwrap();
        validate_event_rows(&tx, last as u64).unwrap();
        assert!(validate_receipt_rows(&tx, last as u64).is_err());
    }

    #[tokio::test]
    async fn restore_preserves_ahead_of_clock_plugin_timestamps_and_rotates_epoch() {
        let (dir, owner) = temp_profile();
        seed_plugin_backup_rows(&dir, 4);
        let db = Connection::open(dir.path().join(crate::DATABASE_FILE)).unwrap();
        db.execute_batch(
            "DELETE FROM plugin_invocations;
            UPDATE plugins SET installed_at = '2099-01-01T00:00:00Z',
                updated_at = '2099-01-01T00:00:00.001Z', next_retry_at = '2099-01-01T00:01:00Z';
            UPDATE plugin_grants SET granted_at = '2099-01-01T00:00:00Z';
            UPDATE plugin_kv SET updated_at = '2099-01-01T00:00:00Z';
            UPDATE plugin_event_cursors SET updated_at = '2099-01-01T00:00:00Z';",
        )
        .unwrap();
        drop(db);
        let repo = owner.repository();
        let before = repo.get_sync_state().await.unwrap();
        let backup = repo.create_backup().await.unwrap();
        let candidate = repo.prepare_restore(backup).await.unwrap();
        repo.restore_backup(candidate).await.unwrap();
        drop(repo);
        drop(owner);
        let owner = ProfileOwner::open(dir.path()).unwrap();
        let repo = owner.repository();
        let plugin = repo
            .get_installed_plugin(junban_plugin_sdk::PluginId::parse("restore-plugin").unwrap())
            .await
            .unwrap();
        assert_ne!(
            repo.get_sync_state().await.unwrap().event_epoch,
            before.event_epoch
        );
        assert_eq!(plugin.updated_at.to_string(), "2099-01-01T00:00:00.001Z");
        assert_eq!(plugin.activation_epoch, 5);
        assert_eq!(
            plugin.runtime_state,
            junban_app::PluginRuntimeState::ReverifyRequired
        );
        assert!(!plugin.desired_enabled);
    }

    #[tokio::test]
    async fn restore_accepts_only_corroborated_legacy_plugin_reconciliation() {
        let (dir, owner) = temp_profile();
        seed_plugin_backup_rows(&dir, 2);
        let repo = owner.repository();
        let now = Timestamp::now();
        let changes = repo.reconcile_plugin_packages(now).await.unwrap();
        assert_eq!(changes.disabled.len(), 1);
        let connection = Connection::open(dir.path().join(crate::DATABASE_FILE)).unwrap();
        let subject: String = connection
            .query_row(
                "SELECT subject_id FROM activity WHERE kind = 'plugin.health_changed'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(subject, "restore-plugin");
        drop(connection);
        repo.create_task(
            OperationId::new(),
            TaskId::new(),
            TaskDraft::new(TaskTitle::new("after reconciliation").unwrap()),
            now,
        )
        .await
        .unwrap();
        let backup = repo.create_backup().await.unwrap();
        let backup_copy = dir.path().join("new-reconciliation.backup");
        fs::copy(backup.path(), &backup_copy).unwrap();
        let candidate = repo
            .prepare_restore(StagedFile::new(backup_copy, backup.len()))
            .await
            .unwrap();
        repo.restore_backup(candidate).await.unwrap();
        let historic = format!(
            "UPDATE activity SET subject_id = '{LEGACY_RECONCILIATION_SUBJECT}' WHERE revision = 1;"
        );
        for prune in [
            "",
            "DELETE FROM events WHERE revision = 1;",
            "DELETE FROM operation_receipts WHERE operation_id = (SELECT operation_id FROM activity WHERE revision = 1);",
        ] {
            let upload = rewrite_backup_and_manifest(&dir, &backup, |connection, manifest| {
                connection
                    .execute_batch(&format!("{historic}{prune}"))
                    .unwrap();
                manifest.event_count = table_count(connection, "events").unwrap();
            });
            let candidate = repo.prepare_restore(upload).await.unwrap();
            let db = Connection::open(candidate.path()).unwrap();
            let canonical: String = db
                .query_row(
                    "SELECT subject_id FROM activity WHERE revision = 1",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(canonical, "restore-plugin");
            drop(db);
            repo.restore_backup(candidate).await.unwrap();
        }
        for bad in [
            "UPDATE activity SET subject_id = 'unrelated bad ID' WHERE revision = 1;",
            "UPDATE operation_receipts SET request_json = '{}' WHERE operation_id = (SELECT operation_id FROM activity WHERE revision = 1);",
            "DELETE FROM events WHERE revision = 1; DELETE FROM operation_receipts WHERE operation_id = (SELECT operation_id FROM activity WHERE revision = 1);",
        ] {
            let upload = rewrite_backup_payload(&dir, &backup, &format!("{historic}{bad}"));
            assert!(matches!(
                repo.prepare_restore(upload).await,
                Err(RepositoryError::Validation(_))
            ));
        }
    }

    #[tokio::test]
    async fn normal_open_preserves_original_before_correcting_legacy_reconciliation() {
        let (dir, owner) = temp_profile();
        seed_plugin_backup_rows(&dir, 2);
        let repo = owner.repository();
        repo.reconcile_plugin_packages(Timestamp::now())
            .await
            .unwrap();
        drop(repo);
        drop(owner);
        let path = dir.path().join(crate::DATABASE_FILE);
        let db = Connection::open(&path).unwrap();
        db.execute(
            "UPDATE activity SET subject_id = ?1 WHERE revision = 1",
            [LEGACY_RECONCILIATION_SUBJECT],
        )
        .unwrap();
        drop(db);
        let owner = ProfileOwner::open(dir.path()).unwrap();
        let db = Connection::open(&path).unwrap();
        let subject = |db: &Connection| {
            db.query_row(
                "SELECT subject_id FROM activity WHERE revision = 1",
                [],
                |row| row.get::<_, String>(0),
            )
            .unwrap()
        };
        assert_eq!(subject(&db), "restore-plugin");
        let original = fs::read_dir(dir.path().join("backups/pre-migration"))
            .unwrap()
            .filter_map(Result::ok)
            .find(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("pre-reconciliation-repair-")
            })
            .expect("verified original before label correction");
        assert_eq!(
            subject(&Connection::open(original.path()).unwrap()),
            LEGACY_RECONCILIATION_SUBJECT
        );
        // Once repaired the label no longer depends on retention of the receipt or event.
        let repo = owner.repository();
        repo.create_task(
            OperationId::new(),
            TaskId::new(),
            TaskDraft::new(TaskTitle::new("later").unwrap()),
            Timestamp::now(),
        )
        .await
        .unwrap();
        db.execute_batch("DELETE FROM events WHERE revision = 1;
            DELETE FROM operation_receipts WHERE operation_id = (SELECT operation_id FROM activity WHERE revision = 1);").unwrap();
        drop(db);
        let backup = repo.create_backup().await.unwrap();
        drop(backup);
    }

    #[tokio::test]
    async fn backup_restores_a_scheduled_retry_but_rejects_an_active_error_snapshot() {
        let (dir, owner) = temp_profile();
        seed_plugin_backup_rows(&dir, 2);
        let repo = owner.repository();
        let plugin_id = junban_plugin_sdk::PluginId::parse("restore-plugin").unwrap();
        let retry_at: Timestamp = "2020-08-04T12:01:00Z".parse().unwrap();
        let mut retry = repo
            .retry_due_plugin(
                OperationId::new(),
                junban_app::DuePluginRetryRequest {
                    plugin_id: plugin_id.clone(),
                    package_generation: 1,
                    activation_epoch: 2,
                    expected_runtime_state: junban_app::PluginRuntimeState::Failed,
                    expected_next_retry_at: retry_at,
                },
                retry_at,
            )
            .await
            .unwrap();
        let Some(ResourceSnapshot::Plugin { plugin }) = &mut retry.event.snapshot else {
            panic!("retry missing plugin snapshot");
        };
        assert_eq!(
            plugin.runtime_state,
            junban_app::PluginRuntimeState::Starting
        );
        assert_eq!(plugin.last_error_code.as_deref(), Some("guest_trap"));
        plugin.runtime_state = junban_app::PluginRuntimeState::Active;
        assert!(validate_committed_event(&retry.event).is_err());
        let backup = repo.create_backup().await.unwrap();
        let candidate = repo.prepare_restore(backup).await.unwrap();
        repo.restore_backup(candidate).await.unwrap();
        let restored = repo.get_installed_plugin(plugin_id).await.unwrap();
        assert!(!restored.desired_enabled);
        assert_eq!(
            restored.runtime_state,
            junban_app::PluginRuntimeState::ReverifyRequired
        );
    }

    #[tokio::test]
    async fn restored_reminder_claims_follow_current_tasks_and_keep_terminal_history() {
        let (dir, owner) = temp_profile();
        let repo = owner.repository();
        let now = Timestamp::now();
        let current = TaskId::new();
        let dismissed = TaskId::new();
        let delivered = TaskId::new();
        for id in [current, dismissed, delivered] {
            let mut draft = TaskDraft::new(TaskTitle::new("reminder").unwrap());
            draft.remind_at = Some(now);
            repo.create_task(OperationId::new(), id, draft, now)
                .await
                .unwrap();
        }
        let lease = repo.acquire_reminder_lease(now, 90).await.unwrap();
        let claims = repo
            .claim_due_reminders(lease.fence_term.clone(), now, 3, 60)
            .await
            .unwrap();
        assert_eq!(claims.len(), 3);
        let settled = claims
            .iter()
            .find(|claim| claim.task_id == delivered)
            .unwrap();
        repo.settle_reminder_delivered(
            lease.fence_term,
            delivered,
            now,
            settled.claim_attempt,
            junban_domain::ReminderChannel::InApp,
            now,
        )
        .await
        .unwrap();
        // Older owners could leave a live claim behind after its task was dismissed.
        let db = Connection::open(dir.path().join(crate::DATABASE_FILE)).unwrap();
        db.execute(
            "UPDATE tasks SET remind_at = NULL WHERE id = ?1",
            [dismissed.to_string()],
        )
        .unwrap();
        drop(db);
        let backup = repo.create_backup().await.unwrap();
        let candidate = repo.prepare_restore(backup).await.unwrap();
        repo.restore_backup(candidate).await.unwrap();
        let lease = repo.acquire_reminder_lease(now, 90).await.unwrap();
        let valid = repo
            .claim_due_reminders(lease.fence_term, now, 3, 60)
            .await
            .unwrap();
        assert_eq!(valid.len(), 1);
        assert_eq!(valid[0].task_id, current);
        let db = Connection::open(dir.path().join(crate::DATABASE_FILE)).unwrap();
        for (id, state) in [(dismissed, "cancelled"), (delivered, "delivered")] {
            let stored: String = db
                .query_row(
                    "SELECT state FROM reminder_occurrences WHERE task_id = ?1",
                    [id.to_string()],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(stored, state);
        }
    }

    #[tokio::test]
    async fn backup_restore_round_trip_rotates_epoch_before_cutover() {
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
            post_copy_epoch(&dir).as_deref(),
            Some(epoch_after.as_str()),
            "the copied database already has the rotated epoch at the old post-copy boundary"
        );
        assert!(dir.path().join("junban.sqlite3").exists());
    }

    /// Restore deliberately starts these runtime tables empty.
    const CLEARED_BY_RESTORE: [&str; 2] = ["plugin_invocations", "reminder_delivery_lease"];

    /// Columns restore deliberately rewrites: a fresh event epoch, settings saved again
    /// after clearing credentials, and plugin runtime authority that must be re-verified.
    const REWRITTEN_BY_RESTORE: &[(&str, &str)] = &[
        ("app_state", "event_epoch"),
        ("app_settings", "updated_at"),
        ("plugins", "desired_enabled"),
        ("plugins", "activation_epoch"),
        ("plugins", "runtime_state"),
        ("plugins", "failure_count"),
        ("plugins", "last_error_code"),
        ("plugins", "next_retry_at"),
        ("plugins", "updated_at"),
        ("plugin_event_cursors", "event_epoch"),
        ("plugin_event_cursors", "revision"),
        ("plugin_event_cursors", "resync_required"),
        ("plugin_event_cursors", "updated_at"),
    ];

    #[tokio::test]
    async fn restore_into_a_fresh_profile_keeps_every_row_of_every_table() {
        let (source_dir, source) = temp_profile();
        let repo = source.repository();
        fill_every_table(&source_dir, &repo).await;
        let source_epoch = repo.get_sync_state().await.unwrap().event_epoch;
        let backup = repo.create_backup().await.unwrap();
        let expected = dump_profile(source_dir.path());

        let (target_dir, target) = temp_profile();
        let target_repo = target.repository();
        let candidate = target_repo.prepare_restore(backup).await.unwrap();
        target_repo.restore_backup(candidate).await.unwrap();
        assert_ne!(
            target_repo.get_sync_state().await.unwrap().event_epoch,
            source_epoch
        );
        let restored = dump_profile(target_dir.path());

        assert_eq!(
            restored.keys().collect::<Vec<_>>(),
            expected.keys().collect::<Vec<_>>()
        );
        for (table, rows) in &expected {
            assert!(
                !rows.is_empty(),
                "fill table {table} in this test so it proves restore keeps that table"
            );
            if CLEARED_BY_RESTORE.contains(&table.as_str()) {
                assert_eq!(restored[table], Vec::<String>::new(), "table {table}");
            } else {
                assert_eq!(&restored[table], rows, "restore changed table {table}");
            }
        }
    }

    /// Every row of every table, as sorted text with the deliberately rewritten columns
    /// blanked. The table list comes from the schema, so a new table cannot be skipped.
    fn dump_profile(profile: &Path) -> std::collections::BTreeMap<String, Vec<String>> {
        use rusqlite::types::ValueRef;
        let connection = Connection::open_with_flags(
            profile.join(crate::DATABASE_FILE),
            OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .unwrap();
        let tables = connection
            .prepare(
                "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite%'",
            )
            .unwrap()
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        tables
            .into_iter()
            .map(|table| {
                let mut statement = connection
                    .prepare(&format!("SELECT * FROM \"{table}\""))
                    .unwrap();
                let columns: Vec<String> = statement.column_names().map(str::to_owned).collect();
                let mut rows = statement
                    .query_map([], |row| {
                        let mut fields = Vec::with_capacity(columns.len());
                        for (index, column) in columns.iter().enumerate() {
                            let value = if REWRITTEN_BY_RESTORE
                                .contains(&(table.as_str(), column.as_str()))
                            {
                                "<rewritten>".to_owned()
                            } else {
                                match row.get_ref(index)? {
                                    ValueRef::Null => "NULL".to_owned(),
                                    ValueRef::Integer(value) => value.to_string(),
                                    ValueRef::Real(value) => value.to_string(),
                                    ValueRef::Text(text) => {
                                        format!("{:?}", String::from_utf8_lossy(text))
                                    }
                                    ValueRef::Blob(blob) => {
                                        blob.iter().map(|byte| format!("{byte:02x}")).collect()
                                    }
                                }
                            };
                            fields.push(format!("{column}={value}"));
                        }
                        Ok(fields.join(" "))
                    })
                    .unwrap()
                    .collect::<Result<Vec<_>, _>>()
                    .unwrap();
                rows.sort();
                (table, rows)
            })
            .collect()
    }

    /// Put at least one row in every table, through the product's own write paths where
    /// they exist and as validated raw rows for plugin state.
    async fn fill_every_table(dir: &TempDir, repo: &crate::SqliteRepository) {
        let now = Timestamp::now();
        let op = || OperationId::parse(&uuid::Uuid::new_v4().to_string()).unwrap();
        let project_id = ProjectId::new();
        repo.create_project(
            op(),
            project_id,
            junban_app::ProjectDraft {
                name: EntityName::new("Garden").unwrap(),
                color: HexColor::new("#112233").unwrap(),
                icon: None,
                parent_id: None,
                favorite: true,
                archived: false,
                view: Default::default(),
                sort_order: Default::default(),
            },
            now,
        )
        .await
        .unwrap();
        let section_id = SectionId::new();
        repo.create_section(
            op(),
            section_id,
            junban_app::SectionDraft {
                project_id,
                name: EntityName::new("Beds").unwrap(),
                collapsed: false,
                sort_order: Default::default(),
            },
            now,
        )
        .await
        .unwrap();
        let tag_id = TagId::new();
        repo.create_tag(
            op(),
            tag_id,
            junban_app::TagDraft {
                name: TagName::new("outdoor").unwrap(),
                color: HexColor::new("#abcdef").unwrap(),
            },
            now,
        )
        .await
        .unwrap();
        let task_id = TaskId::new();
        let mut draft = TaskDraft::new(TaskTitle::new("Plant tomatoes").unwrap());
        draft.project_id = Some(project_id);
        draft.section_id = Some(section_id);
        draft.tag_ids = vec![tag_id];
        draft.remind_at = Some(now.checked_add(24.hours()).unwrap());
        repo.create_task(op(), task_id, draft, now).await.unwrap();
        let blocker = TaskId::new();
        repo.create_task(
            op(),
            blocker,
            TaskDraft::new(TaskTitle::new("Buy seeds").unwrap()),
            now,
        )
        .await
        .unwrap();
        repo.add_relation(
            op(),
            blocker,
            task_id,
            junban_domain::RelationKind::Blocks,
            now,
        )
        .await
        .unwrap();
        repo.create_comment(
            op(),
            CommentId::new(),
            task_id,
            CommentBody::new("Use the south bed").unwrap(),
            now,
        )
        .await
        .unwrap();
        repo.create_template(
            op(),
            TemplateId::new(),
            junban_app::TemplateDraft {
                name: EntityName::new("Weeding").unwrap(),
                title: TaskTitle::new("Weed {{bed}}").unwrap(),
                description: MarkdownText::empty(),
                priority: Some(junban_domain::Priority::new(2).unwrap()),
                tag_names: vec![TagName::new("outdoor").unwrap()],
                project_id: Some(project_id),
                recurrence_rule: None,
                sort_order: Default::default(),
            },
            now,
        )
        .await
        .unwrap();
        repo.create_saved_filter(
            op(),
            SavedFilterId::new(),
            junban_app::SavedFilterDraft {
                name: EntityName::new("Urgent").unwrap(),
                query: junban_domain::FilterQuery::new("priority:1").unwrap(),
                color: None,
                sort_order: Default::default(),
            },
            now,
        )
        .await
        .unwrap();
        let hour = |start: i8| {
            junban_domain::CivilTimeRange::new(
                "2026-12-14".parse().unwrap(),
                jiff::civil::Time::constant(start, 0, 0, 0),
                jiff::civil::Time::constant(start + 1, 0, 0, 0),
                junban_domain::TimeZoneName::new("UTC").unwrap(),
            )
            .unwrap()
        };
        let slot_id = TimeSlotId::new();
        repo.create_time_slot(
            op(),
            slot_id,
            junban_domain::TimeSlotDraft::new(EntityName::new("Morning").unwrap(), hour(9)),
            now,
        )
        .await
        .unwrap();
        repo.append_slot_task(op(), slot_id, blocker, now)
            .await
            .unwrap();
        let mut block =
            junban_domain::TimeBlockDraft::new(EntityName::new("Planting").unwrap(), hour(11));
        block.task_id = Some(task_id);
        repo.create_time_block(op(), TimeBlockId::new(), block, now)
            .await
            .unwrap();
        repo.patch_settings(
            op(),
            junban_domain::SettingsPatch {
                frog_morning_only: Some(true),
                ..Default::default()
            },
            now,
        )
        .await
        .unwrap();
        repo.acquire_reminder_lease(now, junban_domain::DEFAULT_REMINDER_LEASE_SECS)
            .await
            .unwrap();

        seed_plugin_backup_rows(dir, 1);
        seed_dependent_plugin_rows(dir);
        seed_ai_history_rows(dir);
    }

    /// A second, disabled plugin that depends on the seeded one and stores a setting.
    fn seed_dependent_plugin_rows(dir: &TempDir) {
        let connection = Connection::open(dir.path().join(crate::DATABASE_FILE)).unwrap();
        connection
            .pragma_update(None, "foreign_keys", true)
            .unwrap();
        let base_json: String = connection
            .query_row(
                "SELECT manifest_json FROM plugins WHERE plugin_id = 'restore-plugin'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let base = RuntimeManifest::parse_canonical(base_json.as_bytes()).unwrap();
        let manifest = RuntimeManifest {
            id: "restore-dependent".into(),
            name: "Restore dependent".into(),
            component_sha256: "55".repeat(32),
            permissions: vec![Permission {
                capability: Capability::Settings,
                scope: PermissionScope::Unscoped(UnscopedPermission::default()),
            }],
            commands: Vec::new(),
            dependencies: vec![junban_plugin_sdk::Dependency {
                id: base.id.clone(),
                requirement: "^1.0".into(),
                services: Vec::new(),
            }],
            settings: vec![junban_plugin_sdk::SettingDeclaration {
                id: "compact".into(),
                label: "Compact".into(),
                description: "Show less".into(),
                schema: junban_plugin_sdk::SettingSchema::Boolean { default: false },
            }],
            ..base
        };
        let manifest_json = String::from_utf8(manifest.canonical_bytes().unwrap()).unwrap();
        let permission_hash: String = manifest
            .permission_hash()
            .unwrap()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let (event_epoch, head): (String, i64) = connection
            .query_row(
                "SELECT event_epoch, global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        connection
            .execute(
                "UPDATE plugin_profile_state SET next_package_generation = 3",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO plugins(
                    plugin_id, package_generation, activation_epoch, package_sha256,
                    component_sha256, publisher_key_id, version, manifest_json,
                    permission_hash, compatibility, desired_enabled, runtime_state,
                    failure_count, last_error_code, next_retry_at, installed_at, updated_at
                 ) VALUES (?1, 2, 0, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, 'disabled', 0,
                    NULL, NULL, '2020-08-04T12:00:00Z', '2020-08-04T12:00:00Z')",
                params![
                    manifest.id,
                    "66".repeat(32),
                    manifest.component_sha256,
                    manifest.publisher.key_id,
                    manifest.version,
                    manifest_json,
                    permission_hash,
                    manifest.junban_compatibility,
                ],
            )
            .unwrap();
        connection
            .execute_batch(&format!(
                "INSERT INTO plugin_settings(plugin_id, setting_key, value_json, updated_at)
                 VALUES ('restore-dependent', 'compact', 'true', '2020-08-04T12:00:00Z');
                 INSERT INTO plugin_dependency_locks(
                    plugin_id, dependency_id, version_requirement, resolved_version,
                    dependency_package_generation, dependency_package_sha256, updated_at
                 ) VALUES ('restore-dependent', 'restore-plugin', '^1.0', '1.0.0', 1,
                    '{base_sha}', '2020-08-04T12:00:00Z');
                 INSERT INTO plugin_event_cursors(
                    plugin_id, event_epoch, revision, resync_required, updated_at
                 ) VALUES ('restore-dependent', '{event_epoch}', {head}, 0,
                    '2020-08-04T12:00:00Z');",
                base_sha = "33".repeat(32),
            ))
            .unwrap();
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
    }

    /// AI history in terminal states (a regenerated answer, an expired approval and a
    /// linked memory), which restore keeps as it was.
    fn seed_ai_history_rows(dir: &TempDir) {
        let mut connection = Connection::open(dir.path().join(crate::DATABASE_FILE)).unwrap();
        connection
            .pragma_update(None, "foreign_keys", true)
            .unwrap();
        let now = Timestamp::now();
        let op = || OperationId::parse(&uuid::Uuid::new_v4().to_string()).unwrap();
        let session_id = AiSessionId::new();
        crate::ai_ops::create_ai_session(&mut connection, op(), session_id, "Garden".into(), now)
            .unwrap();
        let start_run = |connection: &mut Connection, question: &str| {
            let turn_id = AiTurnId::new();
            let assistant_id = AiMessageId::new();
            let run_id = AiRunId::new();
            for (message_id, role, status, text) in [
                (
                    AiMessageId::new(),
                    AiMessageRole::User,
                    AiMessageStatus::Completed,
                    question,
                ),
                (
                    assistant_id,
                    AiMessageRole::Assistant,
                    AiMessageStatus::Streaming,
                    "",
                ),
            ] {
                crate::ai_ops::upsert_ai_message(
                    connection,
                    op(),
                    message_id,
                    session_id,
                    turn_id,
                    role,
                    status,
                    AiMessageContent::text(text).unwrap(),
                    now,
                )
                .unwrap();
            }
            crate::ai_ops::upsert_ai_run_state(
                connection,
                op(),
                junban_domain::AiRunState {
                    run_id,
                    session_id,
                    turn_id,
                    assistant_message_id: assistant_id,
                    generation: 1,
                    state: AiRunPhase::Running,
                    approval_id: None,
                    created_at: now,
                    updated_at: now,
                },
                now,
            )
            .unwrap();
            (turn_id, assistant_id, run_id)
        };
        let finish = |connection: &mut Connection,
                      turn_id: AiTurnId,
                      assistant_id: AiMessageId,
                      run_id: AiRunId,
                      answer: &str| {
            crate::ai_ops::finish_ai_response(
                connection,
                op(),
                assistant_id,
                session_id,
                turn_id,
                run_id,
                1,
                AiMessageStatus::Completed,
                AiMessageContent::text(answer).unwrap(),
                AiRunPhase::Completed,
                None,
                now,
            )
            .unwrap();
        };

        let question = "When should I plant?";
        let (turn_id, assistant_id, run_id) = start_run(&mut connection, question);
        finish(&mut connection, turn_id, assistant_id, run_id, "In spring");
        // Regenerating leaves a tombstone for the replaced run.
        let regenerated = crate::ai_ops::rewrite_ai_response(
            &mut connection,
            op(),
            junban_app::RewriteAiResponseRequest {
                kind: junban_domain::AiResponseRewriteKind::Regenerate,
                session_id,
                target_message_id: assistant_id,
                message: question.into(),
                focused_task_id: None,
                turn_id: AiTurnId::new(),
                user_message_id: AiMessageId::new(),
                assistant_message_id: AiMessageId::new(),
                run_id: AiRunId::new(),
                generation: 1,
            },
            now,
        )
        .unwrap();
        finish(
            &mut connection,
            regenerated.run.turn_id,
            regenerated.assistant_message.id,
            regenerated.run.run_id,
            "After the last frost",
        );

        let (turn_id, _, run_id) = start_run(&mut connection, "Add a watering task");
        let approval_id = AiApprovalId::new();
        crate::ai_ops::propose_ai_approval(
            &mut connection,
            op(),
            approval_id,
            session_id,
            turn_id,
            run_id,
            1,
            "create_task".into(),
            r#"{ "title": "Water" }"#.into(),
            now,
        )
        .unwrap();
        crate::ai_ops::set_ai_approval_status(
            &mut connection,
            op(),
            approval_id,
            AiApprovalStatus::Expired,
            None,
            now,
        )
        .unwrap();

        let memory_id = AiMemoryId::new();
        crate::ai_ops::create_ai_memory(
            &mut connection,
            op(),
            memory_id,
            "Prefers raised beds".into(),
            now,
        )
        .unwrap();
        crate::ai_ops::link_ai_session_memory(&mut connection, op(), session_id, memory_id, now)
            .unwrap();
    }

    #[tokio::test]
    async fn complete_backup_rejects_malformed_plugin_authority_without_truncation() {
        let (dir, owner) = temp_profile();
        seed_plugin_backup_rows(&dir, 2);
        let connection = Connection::open(dir.path().join(crate::DATABASE_FILE)).unwrap();
        connection
            .execute(
                "UPDATE plugins SET manifest_json = manifest_json || ' '",
                [],
            )
            .unwrap();
        drop(connection);
        let repo = owner.repository();
        assert!(repo.create_backup().await.is_err());
        let connection = Connection::open(dir.path().join(crate::DATABASE_FILE)).unwrap();
        let retained: String = connection
            .query_row(
                "SELECT manifest_json FROM plugins WHERE plugin_id = 'restore-plugin'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(retained.ends_with(' '));
    }

    #[tokio::test]
    async fn restore_disables_and_reverifies_plugins_without_constructing_runtime() {
        let (dir, owner) = temp_profile();
        seed_plugin_backup_rows(&dir, 9);
        let repo = owner.repository();
        let backup = repo.create_backup().await.unwrap();
        let candidate = repo.prepare_restore(backup).await.unwrap();
        let connection = Connection::open(candidate.path()).unwrap();
        let plugin: (i64, i64, String, i64, Option<String>, Option<String>) = connection
            .query_row(
                "SELECT desired_enabled, activation_epoch, runtime_state, failure_count,
                        last_error_code, next_retry_at
                 FROM plugins WHERE plugin_id = 'restore-plugin'",
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(plugin, (0, 10, "reverify_required".into(), 0, None, None));
        let invocation_count: i64 = connection
            .query_row("SELECT COUNT(*) FROM plugin_invocations", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(invocation_count, 0);
        let (epoch, head): (String, i64) = connection
            .query_row(
                "SELECT event_epoch, global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        let cursor: (String, i64, i64) = connection
            .query_row(
                "SELECT event_epoch, revision, resync_required
                 FROM plugin_event_cursors WHERE plugin_id = 'restore-plugin'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(cursor, (epoch, head, 1));
        let preserved: (i64, i64, i64, Vec<u8>, i64, i64) = connection
            .query_row(
                "SELECT p.package_generation, s.next_package_generation,
                        policy.community_enabled, kv.value,
                        (SELECT COUNT(*) FROM plugin_grants),
                        (SELECT COUNT(*) FROM plugin_publisher_trust)
                 FROM plugins AS p
                 CROSS JOIN plugin_profile_state AS s
                 CROSS JOIN plugin_policy AS policy
                 JOIN plugin_kv AS kv ON kv.plugin_id = p.plugin_id
                 WHERE p.plugin_id = 'restore-plugin'",
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(preserved, (1, 2, 1, vec![1, 2], 1, 1));
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
    }

    #[tokio::test]
    async fn restore_rejects_plugin_activation_epoch_overflow_before_cutover() {
        let (dir, owner) = temp_profile();
        seed_plugin_backup_rows(&dir, i64::MAX);
        let repo = owner.repository();
        let epoch_before = repo.get_sync_state().await.unwrap().event_epoch;
        let backup = repo.create_backup().await.unwrap();
        assert!(repo.prepare_restore(backup).await.is_err());
        assert_eq!(
            repo.get_sync_state().await.unwrap().event_epoch,
            epoch_before
        );
    }

    #[tokio::test]
    async fn restore_sanitization_advances_to_the_max_epoch_without_overflow() {
        let (dir, owner) = temp_profile();
        seed_plugin_backup_rows(&dir, i64::MAX - 1);
        let repo = owner.repository();
        let backup = repo.create_backup().await.unwrap();
        let candidate = repo.prepare_restore(backup).await.unwrap();
        repo.restore_backup(candidate).await.unwrap();

        let plugin = repo
            .get_installed_plugin(junban_plugin_sdk::PluginId::parse("restore-plugin").unwrap())
            .await
            .unwrap();
        assert_eq!(plugin.activation_epoch, i64::MAX as u64);
        assert_eq!(
            plugin.runtime_state,
            junban_app::PluginRuntimeState::ReverifyRequired
        );
        assert!(!plugin.desired_enabled);
    }

    #[tokio::test]
    async fn restore_rejects_malformed_plugin_authority_without_truncating_live() {
        let (dir, owner) = temp_profile();
        seed_plugin_backup_rows(&dir, 3);
        let repo = owner.repository();
        let epoch_before = repo.get_sync_state().await.unwrap().event_epoch;
        let backup = repo.create_backup().await.unwrap();
        let hostile = rewrite_backup_payload(
            &dir,
            &backup,
            "UPDATE plugins SET manifest_json = manifest_json || ' ';",
        );
        assert!(matches!(
            repo.prepare_restore(hostile).await,
            Err(RepositoryError::Validation(_))
        ));
        assert_eq!(
            repo.get_sync_state().await.unwrap().event_epoch,
            epoch_before
        );
        let connection = Connection::open(dir.path().join(crate::DATABASE_FILE)).unwrap();
        let count: i64 = connection
            .query_row("SELECT COUNT(*) FROM plugins", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }

    fn rewrite_backup_payload(dir: &TempDir, backup: &StagedFile, sql: &str) -> StagedFile {
        rewrite_backup_with(dir, backup, |connection| {
            connection.execute_batch(sql).unwrap();
        })
    }

    #[tokio::test]
    async fn restore_rejects_each_missing_v6_authority_without_repair_or_cutover() {
        let (dir, owner) = temp_profile();
        let repo = owner.repository();
        let backup = repo.create_backup().await.unwrap();
        let live = Connection::open(dir.path().join(crate::DATABASE_FILE)).unwrap();
        live.execute(
            "INSERT INTO ai_response_invalidations(
                run_id, session_id, invalidating_operation_id, expires_at
             ) VALUES ('retained-run', 'retained-session', 'retained-operation',
                '2026-08-04T12:00:00Z')",
            [],
        )
        .unwrap();
        drop(live);

        for (name, drop_sql) in [
            (
                "idx_ai_run_state_state",
                "DROP INDEX idx_ai_run_state_state;",
            ),
            (
                "idx_ai_messages_daily_briefing_active",
                "DROP INDEX idx_ai_messages_daily_briefing_active;",
            ),
            (
                "idx_ai_messages_briefing_date",
                "DROP INDEX idx_ai_messages_briefing_date;",
            ),
            (
                "ai_response_invalidations",
                "DROP TABLE ai_response_invalidations;",
            ),
        ] {
            let hostile = rewrite_backup_payload(&dir, &backup, drop_sql);
            assert!(
                matches!(
                    repo.prepare_restore(hostile).await,
                    Err(RepositoryError::Validation(_))
                ),
                "{name}"
            );
            let live = Connection::open(dir.path().join(crate::DATABASE_FILE)).unwrap();
            let retained: i64 = live
                .query_row(
                    "SELECT COUNT(*) FROM ai_response_invalidations",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(retained, 1, "{name}");
            assert_canonical_schema(&live, dir.path()).unwrap();
        }
    }

    #[test]
    fn normal_open_rejects_in_bound_text_plugin_kv_without_repair() {
        let (dir, owner) = temp_profile();
        seed_plugin_backup_rows(&dir, 3);
        let connection = Connection::open(dir.path().join(crate::DATABASE_FILE)).unwrap();
        connection
            .pragma_update(None, "ignore_check_constraints", true)
            .unwrap();
        connection
            .execute(
                "UPDATE plugin_kv SET value = CAST('within-bounds' AS TEXT)
                 WHERE plugin_id = 'restore-plugin' AND key = 'preserved'",
                [],
            )
            .unwrap();
        connection
            .pragma_update(None, "ignore_check_constraints", false)
            .unwrap();
        drop(connection);
        drop(owner);

        assert!(matches!(
            ProfileOwner::open(dir.path()),
            Err(crate::OpenError::Database(_))
        ));
        let retained = Connection::open(dir.path().join(crate::DATABASE_FILE)).unwrap();
        let storage_class: String = retained
            .query_row(
                "SELECT typeof(value) FROM plugin_kv
                 WHERE plugin_id = 'restore-plugin' AND key = 'preserved'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(storage_class, "text");
    }

    #[tokio::test]
    async fn restore_preflight_rejects_in_bound_text_plugin_kv_without_repair() {
        let (dir, owner) = temp_profile();
        seed_plugin_backup_rows(&dir, 3);
        let repo = owner.repository();
        let backup = repo.create_backup().await.unwrap();
        let hostile = rewrite_backup_payload(
            &dir,
            &backup,
            "PRAGMA ignore_check_constraints = ON;
             UPDATE plugin_kv SET value = CAST('within-bounds' AS TEXT)
             WHERE plugin_id = 'restore-plugin' AND key = 'preserved';
             PRAGMA ignore_check_constraints = OFF;",
        );

        assert!(matches!(
            repo.prepare_restore(hostile).await,
            Err(RepositoryError::Validation(_))
        ));
        let live = Connection::open(dir.path().join(crate::DATABASE_FILE)).unwrap();
        let storage_class: String = live
            .query_row(
                "SELECT typeof(value) FROM plugin_kv
                 WHERE plugin_id = 'restore-plugin' AND key = 'preserved'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(storage_class, "blob");
    }

    #[tokio::test]
    async fn restore_rejects_conflicting_v6_era_authority_object() {
        let (dir, owner) = temp_profile();
        let repo = owner.repository();
        let epoch_before = repo.get_sync_state().await.unwrap().event_epoch;
        let backup = repo.create_backup().await.unwrap();
        let hostile = rewrite_backup_payload(
            &dir,
            &backup,
            "DROP TABLE ai_response_invalidations;
             CREATE TABLE ai_response_invalidations(run_id TEXT PRIMARY KEY);",
        );

        assert!(matches!(
            repo.prepare_restore(hostile).await,
            Err(RepositoryError::Validation(_))
        ));
        assert_eq!(
            repo.get_sync_state().await.unwrap().event_epoch,
            epoch_before
        );
    }

    fn rewrite_backup_with(
        dir: &TempDir,
        backup: &StagedFile,
        rewrite: impl FnOnce(&Connection),
    ) -> StagedFile {
        rewrite_backup_and_manifest(dir, backup, |connection, _| rewrite(connection))
    }

    fn rewrite_backup_and_manifest(
        dir: &TempDir,
        backup: &StagedFile,
        rewrite: impl FnOnce(&Connection, &mut BackupManifest),
    ) -> StagedFile {
        let bytes = fs::read(backup.path()).unwrap();
        let (mut manifest, payload) = parse_backup_envelope(&bytes).unwrap();
        let sqlite_path = dir.path().join("hostile.sqlite3");
        fs::write(&sqlite_path, payload).unwrap();
        let connection = Connection::open(&sqlite_path).unwrap();
        rewrite(&connection, &mut manifest);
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

    fn sample_task(title: &str) -> Task {
        Task::new(
            TaskId::new(),
            TaskTitle::new(title).unwrap(),
            None,
            Timestamp::now(),
            1,
        )
    }

    fn seed_plugin_backup_rows(dir: &TempDir, activation_epoch: i64) {
        let connection = Connection::open(dir.path().join(crate::DATABASE_FILE)).unwrap();
        connection
            .pragma_update(None, "foreign_keys", true)
            .unwrap();
        let public_key = vec![9_u8; 32];
        let manifest = RuntimeManifest {
            schema_version: 1,
            id: "restore-plugin".into(),
            name: "Restore plugin".into(),
            description: "Backup restore fixture".into(),
            version: "1.0.0".into(),
            publisher: Publisher {
                id: "restore-publisher".into(),
                name: "Restore Publisher".into(),
                key_id: sha256_hex(&public_key),
            },
            license: "MIT".into(),
            junban_compatibility: "^0.1".into(),
            wit: WitAuthority {
                package: "junban:plugin".into(),
                world: "plugin".into(),
                version: "0.1.0".into(),
            },
            runtime_profile: RuntimeProfile::Typescript,
            component_sha256: "11".repeat(32),
            permissions: vec![
                Permission {
                    capability: Capability::Commands,
                    scope: PermissionScope::Unscoped(UnscopedPermission::default()),
                },
                Permission {
                    capability: Capability::Http,
                    scope: PermissionScope::Http(HttpScope {
                        origins: vec![HttpOrigin("https://example.test".to_owned())],
                        methods: vec![HttpMethod::Post],
                    }),
                },
            ],
            dependencies: Vec::new(),
            commands: vec![CommandDeclaration {
                id: "run".into(),
                title: "Run".into(),
                description: "Run the backup fixture".into(),
                icon: None,
                inputs: Vec::new(),
            }],
            subscriptions: Vec::new(),
            surfaces: Vec::new(),
            settings: Vec::new(),
            services: Vec::new(),
        };
        let manifest_json = String::from_utf8(manifest.canonical_bytes().unwrap()).unwrap();
        let permission_hash = {
            let bytes = manifest.permission_hash().unwrap();
            bytes
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>()
        };
        let (event_epoch, head): (String, i64) = connection
            .query_row(
                "SELECT event_epoch, global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        connection
            .execute(
                "UPDATE plugin_profile_state
                 SET next_package_generation = 2, updated_at = '2020-08-04T12:00:00Z'",
                [],
            )
            .unwrap();
        connection
            .execute("UPDATE plugin_policy SET community_enabled = 1", [])
            .unwrap();
        connection
            .execute(
                "INSERT INTO plugins(
                    plugin_id, package_generation, activation_epoch, package_sha256,
                    component_sha256, publisher_key_id, version, manifest_json,
                    permission_hash, compatibility, desired_enabled, runtime_state,
                    failure_count, last_error_code, next_retry_at, installed_at, updated_at
                 ) VALUES (?1, 1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 1, 'failed', 2,
                    'guest_trap', '2020-08-04T12:01:00Z', ?10, ?10)",
                params![
                    manifest.id,
                    activation_epoch,
                    "33".repeat(32),
                    manifest.component_sha256,
                    manifest.publisher.key_id,
                    manifest.version,
                    manifest_json,
                    permission_hash,
                    manifest.junban_compatibility,
                    "2020-08-04T12:00:00Z",
                ],
            )
            .unwrap();
        let permission = &manifest.permissions[0];
        let scope_json = serde_json::to_string(&permission.scope).unwrap();
        let scope_hash = scope_hash(permission)
            .unwrap()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        connection
            .execute(
                "INSERT INTO plugin_grants(
                    plugin_id, package_generation, capability, scope_json, scope_hash,
                    permission_hash, granted_at
                 ) VALUES ('restore-plugin', 1, ?1, ?2, ?3, ?4,
                    '2020-08-04T12:00:00Z')",
                params![
                    permission.capability.as_str(),
                    scope_json,
                    scope_hash,
                    permission_hash
                ],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO plugin_publisher_trust(
                    key_id, public_key, status, trusted_at, revoked_at
                 ) VALUES (?1, ?2, 'active', '2020-08-04T12:00:00Z', NULL)",
                params![sha256_hex(&public_key), public_key],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO plugin_kv(plugin_id, key, value, updated_at)
                 VALUES ('restore-plugin', 'preserved', X'0102', '2020-08-04T12:00:00Z')",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO plugin_event_cursors(
                    plugin_id, event_epoch, revision, resync_required, updated_at
                 ) VALUES ('restore-plugin', ?1, ?2, 0, '2020-08-04T12:00:00Z')",
                params![event_epoch, head],
            )
            .unwrap();
        if activation_epoch != i64::MAX {
            connection
                .execute(
                    "INSERT INTO plugin_invocations(
                        operation_id, plugin_id, package_generation, activation_epoch,
                        hook_kind, entry_id, request_hash, delivery_id, state, error_code,
                        created_at, updated_at, retain_until
                     ) VALUES (?1, 'restore-plugin', 1, ?2, 'invoke_command', 'run', ?3, ?4,
                        'ambiguous_http', 'http_ambiguous', '2020-08-04T12:00:00Z',
                        '2020-08-04T12:01:00Z', '2020-09-03T12:00:00Z')",
                    params![
                        uuid::Uuid::new_v4().to_string(),
                        activation_epoch,
                        "44".repeat(32),
                        uuid::Uuid::new_v4().to_string(),
                    ],
                )
                .unwrap();
        }
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
    }

    fn seed_ai_backup_rows(dir: &TempDir) {
        let mut connection = Connection::open(dir.path().join(crate::DATABASE_FILE)).unwrap();
        connection
            .pragma_update(None, "foreign_keys", true)
            .unwrap();
        let session_id = AiSessionId::new();
        let now = Timestamp::now();
        crate::ai_ops::create_ai_session(
            &mut connection,
            OperationId::parse(&uuid::Uuid::new_v4().to_string()).unwrap(),
            session_id,
            "backup chat".into(),
            now,
        )
        .unwrap();
        crate::ai_ops::upsert_ai_message(
            &mut connection,
            OperationId::parse(&uuid::Uuid::new_v4().to_string()).unwrap(),
            AiMessageId::new(),
            session_id,
            AiTurnId::new(),
            AiMessageRole::User,
            AiMessageStatus::Completed,
            AiMessageContent::text("bounded backup body").unwrap(),
            now,
        )
        .unwrap();
    }

    fn set_only_undo_inverse(connection: &Connection, inverse: &crate::ops_types::Inverse) {
        let inverse_json = serde_json::to_string(inverse).unwrap();
        let updated = connection
            .execute(
                "UPDATE operation_undo SET inverse_json = ?1",
                rusqlite::params![inverse_json],
            )
            .unwrap();
        assert_eq!(updated, 1, "expected exactly one undo row to rewrite");
    }

    fn set_only_undo_post_image(connection: &Connection, post: &crate::ops_types::PostImage) {
        let post_json = serde_json::to_string(post).unwrap();
        let updated = connection
            .execute(
                "UPDATE operation_undo SET post_image_json = ?1",
                rusqlite::params![post_json],
            )
            .unwrap();
        assert_eq!(updated, 1, "expected exactly one undo row to rewrite");
    }

    #[tokio::test]
    async fn post_copy_failure_has_rotated_candidate_epoch_and_reopens_rolled_back_live_state() {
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
        inject_fault(&FAIL_AFTER_COPY, &dir);
        let error = repo.restore_backup(prepared).await.unwrap_err();
        assert!(matches!(error, RepositoryError::RestoreRolledBack(_)));
        let copied_epoch = post_copy_epoch(&dir).unwrap();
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
    async fn an_injected_restore_fault_waits_for_its_own_profile() {
        let (faulty_dir, faulty) = temp_profile();
        let (other_dir, other) = temp_profile();
        let faulty_repo = faulty.repository();
        let other_repo = other.repository();
        let faulty_candidate = faulty_repo
            .prepare_restore(faulty_repo.create_backup().await.unwrap())
            .await
            .unwrap();
        let other_candidate = other_repo
            .prepare_restore(other_repo.create_backup().await.unwrap())
            .await
            .unwrap();
        inject_fault(&FAIL_AFTER_COPY, &faulty_dir);

        other_repo.restore_backup(other_candidate).await.unwrap();
        assert_eq!(post_copy_epoch(&faulty_dir), None);
        assert!(post_copy_epoch(&other_dir).is_some());
        assert!(matches!(
            faulty_repo.restore_backup(faulty_candidate).await,
            Err(RepositoryError::RestoreRolledBack(_))
        ));
    }

    #[tokio::test]
    async fn apply_and_rollback_failure_persists_recovery_across_owner_reopen() {
        let (dir, owner) = temp_profile();
        let repo = owner.repository();
        let prepared = repo
            .prepare_restore(repo.create_backup().await.unwrap())
            .await
            .unwrap();

        inject_fault(&FAIL_AFTER_COPY, &dir);
        inject_fault(&FAIL_ROLLBACK, &dir);
        let error = repo.restore_backup(prepared).await.unwrap_err();
        let RepositoryError::CatastrophicRestore { rollback_path, .. } = error else {
            panic!("expected catastrophic restore error, got {error}");
        };
        assert!(Path::new(&rollback_path).exists());
        let marker = dir.path().join(crate::RECOVERY_REQUIRED_FILE);
        assert!(marker.exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&marker).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }

        drop(repo);
        drop(owner);
        assert!(matches!(
            ProfileOwner::open(dir.path()),
            Err(crate::OpenError::RecoveryRequired)
        ));
        let recovery = crate::RecoveryOwner::open(dir.path()).unwrap();
        assert!(
            marker.exists(),
            "opening recovery must not clear catastrophe"
        );
        drop(recovery);
    }

    #[tokio::test]
    async fn recovery_retries_after_interrupted_staging_without_losing_live_data() {
        let (_donor_dir, donor) = temp_profile();
        let repo = donor.repository();
        let task_id = TaskId::new();
        repo.create_task(
            OperationId::parse(&uuid::Uuid::new_v4().to_string()).unwrap(),
            task_id,
            TaskDraft::new(TaskTitle::new("recovered task").unwrap()),
            Timestamp::now(),
        )
        .await
        .unwrap();
        let backup = repo.create_backup().await.unwrap();
        let dir = temp_dir();
        let live = dir.path().join(crate::DATABASE_FILE);
        fs::write(&live, b"damaged original").unwrap();
        let staged = dir.path().join(crate::RECOVERY_STAGED_FILE);
        let owner = crate::RecoveryOwner::open(dir.path()).unwrap();

        // Copy a prefix, then inject a read error using a write-only handle.
        let unreadable = File::options().write(true).open(&live).unwrap();
        let source = b"partial copy".as_slice().chain(unreadable);
        assert!(crate::recovery_replace_database_with(dir.path(), source, |_| Ok(())).is_err());
        assert!(!staged.exists());
        assert!(!dir.path().join(crate::RECOVERY_CUTOVER_FILE).exists());
        assert_eq!(fs::read(&live).unwrap(), b"damaged original");

        // A killed process cannot run error cleanup. Its successor, but not a competing
        // owner, may discard the unpublished prefix.
        fs::write(&staged, b"interrupted copy").unwrap();
        assert!(matches!(
            crate::RecoveryOwner::open(dir.path()),
            Err(crate::OpenError::AlreadyOwned)
        ));
        assert_eq!(fs::read(&staged).unwrap(), b"interrupted copy");
        drop(owner);
        let owner = crate::RecoveryOwner::open(dir.path()).unwrap();
        let candidate = owner.prepare_restore(backup).unwrap();
        owner.complete_restore(candidate).unwrap();
        drop(owner);

        let restored = ProfileOwner::open(dir.path()).unwrap();
        let task = restored.repository().get_task(task_id).await.unwrap();
        assert_eq!(task.title.as_str(), "recovered task");
    }

    #[tokio::test]
    async fn recovery_cutover_reconciles_every_rename_boundary_without_empty_profile() {
        for failed_boundary in 0..4 {
            let (dir, owner) = temp_profile();
            let repo = owner.repository();
            let task_id = TaskId::new();
            repo.create_task(
                OperationId::parse(&uuid::Uuid::new_v4().to_string()).unwrap(),
                task_id,
                TaskDraft::new(TaskTitle::new("survives cutover").unwrap()),
                Timestamp::now(),
            )
            .await
            .unwrap();
            let candidate = repo
                .prepare_restore(repo.create_backup().await.unwrap())
                .await
                .unwrap();
            let candidate_epoch = {
                let connection = Connection::open(candidate.path()).unwrap();
                connection
                    .query_row(
                        "SELECT event_epoch FROM app_state WHERE singleton = 1",
                        [],
                        |row| row.get::<_, String>(0),
                    )
                    .unwrap()
            };
            drop(repo);
            drop(owner);

            // Force all three old-file rename boundaries on every platform. These are
            // rollback artifacts only; recovery never opens them as SQLite sidecars.
            fs::write(
                dir.path().join(format!("{}-wal", crate::DATABASE_FILE)),
                b"old wal",
            )
            .unwrap();
            fs::write(
                dir.path().join(format!("{}-shm", crate::DATABASE_FILE)),
                b"old shm",
            )
            .unwrap();
            let source = File::open(candidate.path()).unwrap();
            let result = crate::recovery_replace_database_with(dir.path(), source, |boundary| {
                if boundary == failed_boundary {
                    Err(io::Error::other("injected process death boundary"))
                } else {
                    Ok(())
                }
            });
            assert!(result.is_err(), "boundary {failed_boundary} did not fault");
            let marker = dir.path().join(crate::RECOVERY_CUTOVER_FILE);
            assert!(marker.exists());
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(
                    fs::metadata(&marker).unwrap().permissions().mode() & 0o777,
                    0o600
                );
            }
            assert!(matches!(
                ProfileOwner::open(dir.path()),
                Err(crate::OpenError::RecoveryRequired)
            ));

            let recovery = crate::RecoveryOwner::open(dir.path()).unwrap();
            assert!(!dir.path().join(crate::RECOVERY_CUTOVER_FILE).exists());
            assert!(dir.path().join(crate::DATABASE_FILE).exists());
            drop(recovery);
            let reopened = ProfileOwner::open(dir.path()).unwrap();
            let reopened_repo = reopened.repository();
            assert_eq!(
                reopened_repo.get_sync_state().await.unwrap().event_epoch,
                candidate_epoch
            );
            assert_eq!(
                reopened_repo
                    .get_task(task_id)
                    .await
                    .unwrap()
                    .title
                    .as_str(),
                "survives cutover"
            );
        }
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
    async fn restore_preflight_rejects_domain_invalid_and_malformed_serialized_rows() {
        let attacks = [
            "PRAGMA ignore_check_constraints=ON; UPDATE tasks SET title = '';",
            "UPDATE events SET event_json = '{}';",
            "UPDATE operation_receipts SET response_json = '{}';",
            "UPDATE operation_undo SET inverse_json = '{}';",
        ];
        for attack in attacks {
            let (dir, owner) = temp_profile();
            let repo = owner.repository();
            repo.create_task(
                OperationId::parse(&uuid::Uuid::new_v4().to_string()).unwrap(),
                TaskId::new(),
                TaskDraft::new(TaskTitle::new("valid before hostile rewrite").unwrap()),
                Timestamp::now(),
            )
            .await
            .unwrap();
            let epoch_before = repo.get_sync_state().await.unwrap().event_epoch;
            let backup = repo.create_backup().await.unwrap();
            let hostile = rewrite_backup_payload(&dir, &backup, attack);
            assert!(
                matches!(
                    repo.prepare_restore(hostile).await,
                    Err(RepositoryError::Validation(_))
                ),
                "hostile row reached restore: {attack}"
            );
            assert_eq!(
                repo.get_sync_state().await.unwrap().event_epoch,
                epoch_before
            );
        }
    }

    #[tokio::test]
    async fn restore_preflight_rejects_forged_ai_byte_counters() {
        let (dir, owner) = temp_profile();
        seed_ai_backup_rows(&dir);
        let repo = owner.repository();
        let epoch_before = repo.get_sync_state().await.unwrap().event_epoch;
        let backup = repo.create_backup().await.unwrap();
        let hostile = rewrite_backup_payload(
            &dir,
            &backup,
            "PRAGMA ignore_check_constraints=ON;
             UPDATE ai_messages SET content_bytes = 0;
             UPDATE ai_sessions SET content_bytes = 0;
             UPDATE ai_quota SET total_content_bytes = 0;",
        );
        assert!(matches!(
            repo.prepare_restore(hostile).await,
            Err(RepositoryError::Validation(_))
        ));
        assert_eq!(
            repo.get_sync_state().await.unwrap().event_epoch,
            epoch_before
        );
    }

    #[tokio::test]
    async fn restore_preflight_rejects_malformed_ai_content_and_ids() {
        for attack in [
            "UPDATE ai_messages SET content_json = '{\"text\":', content_bytes = 8;",
            "UPDATE ai_messages SET id = 'not-a-uuid';",
        ] {
            let (dir, owner) = temp_profile();
            seed_ai_backup_rows(&dir);
            let repo = owner.repository();
            let epoch_before = repo.get_sync_state().await.unwrap().event_epoch;
            let backup = repo.create_backup().await.unwrap();
            let hostile = rewrite_backup_payload(&dir, &backup, attack);
            assert!(
                matches!(
                    repo.prepare_restore(hostile).await,
                    Err(RepositoryError::Validation(_))
                ),
                "hostile AI row reached restore: {attack}"
            );
            assert_eq!(
                repo.get_sync_state().await.unwrap().event_epoch,
                epoch_before
            );
        }
    }

    #[tokio::test]
    async fn restore_preflight_rejects_oversized_serialized_ai_message_before_loading_cell() {
        let (dir, owner) = temp_profile();
        seed_ai_backup_rows(&dir);
        let repo = owner.repository();
        let epoch_before = repo.get_sync_state().await.unwrap().event_epoch;
        let backup = repo.create_backup().await.unwrap();
        let hostile_bytes = AI_MESSAGE_CONTENT_JSON_BYTES_MAX + 1;
        assert!(hostile_bytes < AI_SESSION_CONTENT_BYTES_MAX as usize);
        let hostile = rewrite_backup_with(&dir, &backup, |connection| {
            connection
                .execute(
                    "UPDATE ai_messages
                     SET content_json = CAST(zeroblob(?1) AS TEXT), content_bytes = ?1",
                    [i64::try_from(hostile_bytes).unwrap()],
                )
                .unwrap();
            connection
                .execute(
                    "UPDATE ai_sessions SET content_bytes = ?1;",
                    [i64::try_from(hostile_bytes).unwrap()],
                )
                .unwrap();
            connection
                .execute(
                    "UPDATE ai_quota SET total_content_bytes = ?1 WHERE singleton = 1",
                    [i64::try_from(hostile_bytes).unwrap()],
                )
                .unwrap();
        });
        assert!(matches!(
            repo.prepare_restore(hostile).await,
            Err(RepositoryError::Validation(_))
        ));
        assert_eq!(
            repo.get_sync_state().await.unwrap().event_epoch,
            epoch_before
        );
    }

    #[tokio::test]
    async fn restore_preflight_rejects_actual_pending_approval_aggregate_overflow() {
        let (dir, owner) = temp_profile();
        seed_ai_backup_rows(&dir);
        let repo = owner.repository();
        let epoch_before = repo.get_sync_state().await.unwrap().event_epoch;
        let backup = repo.create_backup().await.unwrap();
        let hostile = rewrite_backup_with(&dir, &backup, |connection| {
            let session_id: String = connection
                .query_row("SELECT id FROM ai_sessions LIMIT 1", [], |row| row.get(0))
                .unwrap();
            let arguments_json = serde_json::to_string(&serde_json::json!({
                "value": "x".repeat(131_000)
            }))
            .unwrap();
            assert!(arguments_json.len() <= AI_TOOL_ARGUMENTS_BYTES_MAX);
            let created = Timestamp::now();
            let expires = created + AI_APPROVAL_LIFETIME_SECS.seconds();
            for _ in 0..9 {
                let approval_id = AiApprovalId::new();
                let turn_id = AiTurnId::new();
                let run_id = AiRunId::new();
                let generation = 1_u64;
                let action_hash = ai_approval_action_hash("create_task", &arguments_json).unwrap();
                connection
                    .execute(
                        "INSERT INTO ai_tool_approvals(
                            id, session_id, turn_id, run_id, generation, tool_name,
                            arguments_json, arguments_bytes, action_hash, status, expires_at,
                            operation_id, created_at, updated_at
                         ) VALUES (?1, ?2, ?3, ?4, ?5, 'create_task', ?6, ?7, ?8,
                                   'pending', ?9, NULL, ?10, ?10)",
                        params![
                            approval_id.to_string(),
                            session_id,
                            turn_id.to_string(),
                            run_id.to_string(),
                            generation as i64,
                            arguments_json,
                            arguments_json.len() as i64,
                            action_hash,
                            expires.to_string(),
                            created.to_string(),
                        ],
                    )
                    .unwrap();
            }
            // Correct-looking declared counters must not replace independent aggregation.
            connection
                .execute(
                    "UPDATE ai_quota
                     SET pending_approval_count = 0, pending_approval_content_bytes = 0
                     WHERE singleton = 1",
                    [],
                )
                .unwrap();
        });
        assert!(matches!(
            repo.prepare_restore(hostile).await,
            Err(RepositoryError::Validation(_))
        ));
        assert_eq!(
            repo.get_sync_state().await.unwrap().event_epoch,
            epoch_before
        );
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

    #[tokio::test]
    async fn restore_preflight_rejects_restore_tasks_inverse_over_bulk_ceiling() {
        let (dir, owner) = temp_profile();
        let repo = owner.repository();
        repo.create_task(
            OperationId::parse(&uuid::Uuid::new_v4().to_string()).unwrap(),
            TaskId::new(),
            TaskDraft::new(TaskTitle::new("seed undo row").unwrap()),
            Timestamp::now(),
        )
        .await
        .unwrap();
        let epoch_before = repo.get_sync_state().await.unwrap().event_epoch;
        let backup = repo.create_backup().await.unwrap();

        let tasks = (0..=junban_domain::MAX_BULK_IDS)
            .map(|index| sample_task(&format!("hostile-{index}")))
            .collect::<Vec<_>>();
        assert_eq!(tasks.len(), junban_domain::MAX_BULK_IDS + 1);
        let inverse = crate::ops_types::restore_tasks_inverse(tasks, Vec::new());
        let hostile = rewrite_backup_with(&dir, &backup, |connection| {
            set_only_undo_inverse(connection, &inverse);
        });

        assert!(
            matches!(
                repo.prepare_restore(hostile).await,
                Err(RepositoryError::Validation(_))
            ),
            "501-task RestoreTasks inverse must fail restore preflight"
        );
        assert_eq!(
            repo.get_sync_state().await.unwrap().event_epoch,
            epoch_before,
            "rejected bulk undo must not enter maintenance"
        );
    }

    #[tokio::test]
    async fn restore_preflight_rejects_duplicate_and_overlapping_undo_task_identities() {
        let (dir, owner) = temp_profile();
        let repo = owner.repository();
        repo.create_task(
            OperationId::parse(&uuid::Uuid::new_v4().to_string()).unwrap(),
            TaskId::new(),
            TaskDraft::new(TaskTitle::new("seed undo row").unwrap()),
            Timestamp::now(),
        )
        .await
        .unwrap();
        let epoch_before = repo.get_sync_state().await.unwrap().event_epoch;
        let backup = repo.create_backup().await.unwrap();

        let duplicate_id = TaskId::new();
        let duplicate_task = Task::new(
            duplicate_id,
            TaskTitle::new("duplicate").unwrap(),
            None,
            Timestamp::now(),
            1,
        );
        let duplicate_inverse = crate::ops_types::restore_tasks_inverse(
            vec![duplicate_task.clone(), duplicate_task],
            Vec::new(),
        );
        let hostile_duplicate = rewrite_backup_with(&dir, &backup, |connection| {
            set_only_undo_inverse(connection, &duplicate_inverse);
        });
        assert!(
            matches!(
                repo.prepare_restore(hostile_duplicate).await,
                Err(RepositoryError::Validation(_))
            ),
            "duplicate RestoreTasks identities must fail preflight"
        );

        let shared = TaskId::new();
        let source = Task::new(
            shared,
            TaskTitle::new("source").unwrap(),
            None,
            Timestamp::now(),
            1,
        );
        let overlap_inverse = crate::ops_types::Inverse::ReverseCompletion {
            sources: vec![source],
            generated_ids: vec![shared],
            source_reminders: Vec::new(),
        };
        let hostile_overlap = rewrite_backup_with(&dir, &backup, |connection| {
            set_only_undo_inverse(connection, &overlap_inverse);
        });
        assert!(
            matches!(
                repo.prepare_restore(hostile_overlap).await,
                Err(RepositoryError::Validation(_))
            ),
            "ReverseCompletion source/generated overlap must fail preflight"
        );

        let present = sample_task("present");
        let mut post = crate::ops_types::PostImage::default();
        post.tasks.insert(present.id.to_string(), present.clone());
        post.absent_task_ids.push(present.id);
        let hostile_post = rewrite_backup_with(&dir, &backup, |connection| {
            set_only_undo_post_image(connection, &post);
        });
        assert!(
            matches!(
                repo.prepare_restore(hostile_post).await,
                Err(RepositoryError::Validation(_))
            ),
            "present/absent post-image contradiction must fail preflight"
        );

        assert_eq!(
            repo.get_sync_state().await.unwrap().event_epoch,
            epoch_before
        );
    }
}
