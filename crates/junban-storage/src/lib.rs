//! SQLite persistence with one profile owner and one dedicated connection thread.

mod ai_ops;
mod ai_secrets;
mod automatic_backups;
mod backup_ops;
mod catalog_ops;
mod detail_ops;
mod event_validation;
mod helpers;
mod migration;
mod ops_types;
mod package_store;
mod plugin_ops;
mod plugin_query_ops;
mod plugin_validation;
#[cfg(windows)]
mod private_windows;
mod query_ops;
mod reminder_ops;
mod rows;
#[cfg(feature = "scale-bench")]
pub mod scale_seed;
mod settings_ops;
mod task_ops;
mod timeblock_ops;
mod transfer_ops;
mod tx;
mod undo_ops;

pub use ai_secrets::{AiSecretStore, AiSecretStoreError};
pub use automatic_backups::{
    AUTOMATIC_BACKUPS_DIR, AUTOMATIC_BACKUPS_KEPT, AutomaticBackup, AutomaticBackupRemoval,
    copy_automatic_backup_for_restore, ensure_room_for_automatic_backup,
    has_compatible_automatic_backup, keep_automatic_backup, list_automatic_backups,
    rotate_automatic_backups,
};
pub use junban_app::AiSecretBytes;
pub use package_store::{PackageStoreError, PluginPackageStore};
#[cfg(windows)]
pub use private_windows::{create_private_export_stage, publish_private_copy};

use std::{
    fs::{self, File, OpenOptions},
    io,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};

use fs4::FileExt;
use jiff::{Timestamp, civil::Date};
use junban_app::{
    AiCredentialBindResult, AiCredentialBindingTarget, AiMemoryCursor, AiMemoryListPage,
    AiResourceMutation, AiSessionCursor, AiSessionListPage, AnalysisTaskScope, AppSettings,
    BulkAction, CaptureDefaults, CatalogSnapshot, CommentPatch, CommittedMutation, EventCatchUp,
    ExportFormat, MoveTarget, PluginCatalogQuery, PluginQueryError, PluginQueryFuture,
    PluginQueryRepository, PluginRepository, PluginTaskQuery, PreparedAiResponse, ProjectDraft,
    ProjectListPage, ProjectPatch, ReorderScope, ReplanPastBlocksAction, ReplanPastBlocksPreview,
    Repository, RepositoryError, RepositoryFuture, ReserveDailyAiResponseRequest,
    RewriteAiResponseRequest, SavedFilterDraft, SavedFilterPatch, SectionDraft, SectionPatch,
    SettingsPatch, StagedFile, SyncState, TagDraft, TagListPage, TagPatch, TaskListAsOf,
    TaskListPage, TaskPatch, TemplateApply, TemplateDraft, TemplatePatch, TemporalContext,
    TimeBlockPatch, TimeBlockRangePatch, TimeSlotPatch, TimeblockingOwnerCursor,
    TimeblockingRangePage, TimeblockingRangeQuery,
};
use junban_domain::{
    AiApprovalId, AiApprovalStatus, AiCredentialId, AiMemory, AiMemoryId, AiMessage,
    AiMessageContent, AiMessageId, AiMessageRole, AiMessageStatus, AiRunId, AiRunState,
    AiSecretKind, AiSecretMetadata, AiSession, AiSessionId, AiToolApproval, AiTurnId,
    ClaimedReminder, Comment, CommentBody, CommentId, OperationId, Project, ProjectId,
    RelationKind, ReminderChannel, ReminderDeliveryLease, ReminderFailureCode, ReminderFenceTerm,
    ReminderOccurrence, SavedFilterId, SectionId, Tag, TagId, TagName, Task, TaskActivity,
    TaskDraft, TaskId, TaskQuery, TaskRelation, TemplateId, TimeBlockDraft, TimeBlockId,
    TimeSlotDraft, TimeSlotId, TransferApply, TransferFormat, TransferPreview,
};
use junban_plugin_sdk::private_body_types::{
    CompletionSummary, CompletionWindow, ProjectPage, TagPage, TaskPage,
};
use rusqlite::Connection;
use thiserror::Error;
use tokio::sync::{oneshot, watch};

const DATABASE_FILE: &str = "junban.sqlite3";
const LOCK_FILE: &str = "profile.lock";
/// Durable fail-closed flag left by a restore whose apply and rollback both failed.
pub const RECOVERY_REQUIRED_FILE: &str = "recovery-required.json";
const RECOVERY_CUTOVER_FILE: &str = "recovery-cutover.json";
const RECOVERY_STAGED_FILE: &str = ".junban.sqlite3.recovery-new";
const RECOVERY_MARKER_VERSION: u8 = 1;
const RECOVERY_CUTOVER_VERSION: u8 = 1;
const BUSY_TIMEOUT: Duration = Duration::from_millis(2_500);
/// Bounds pending commands retained ahead of the single SQLite owner.
const WORKER_QUEUE_CAPACITY: usize = 8;
/// How long a caller waits for a queue slot before giving up. A burst slows
/// down instead of failing; a wedged worker still ends in a retryable error.
/// The web app abandons a request after 8 s and a save that carries an event
/// epoch waits for a slot twice, so each wait stays well under half of that.
#[cfg(not(test))]
const QUEUE_WAIT: Duration = Duration::from_secs(3);
#[cfg(test)]
const QUEUE_WAIT: Duration = Duration::from_secs(1);

#[derive(Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct RecoveryRequiredMarker {
    version: u8,
    reason: String,
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct RecoveryCutoverMarker {
    version: u8,
    candidate_file: String,
    rollback_dir: String,
    candidate_len: u64,
    candidate_sha256: String,
    schema_version: i64,
    event_epoch: String,
}
/// WAL pages between automatic PASSIVE checkpoints (4 KiB pages → 1 MiB).
///
/// SQLite's default is 1000 pages (~4 MiB). On a representative host, PASSIVE
/// checkpoint of a ~4 MiB WAL measured 400–600 ms and produced bulk/reorder
/// p95 stalls well above the Phase 2 scale budget. Bounding the threshold keeps
/// commit-path checkpoints small. Tradeoff: checkpoints run more often, so
/// median write cost can rise slightly while multi-hundred-millisecond outliers
/// are avoided. Durability and the single-owner writer model are unchanged.
pub(crate) const WAL_AUTOCHECKPOINT_PAGES: i64 = 250;
/// After a checkpoint, keep the WAL file from retaining more than ~1 MiB.
const WAL_JOURNAL_SIZE_LIMIT_BYTES: i64 = WAL_AUTOCHECKPOINT_PAGES * 4096;

#[derive(Debug, Error)]
pub enum OpenError {
    #[error("profile is already owned by another Junban process")]
    AlreadyOwned,
    #[error("profile requires recovery before normal admission")]
    RecoveryRequired,
    #[error("could not prepare profile: {0}")]
    Io(#[from] io::Error),
    #[error("could not open database: {0}")]
    Database(String),
}

struct ProfileLock(File);

impl ProfileLock {
    fn acquire(profile_dir: &Path) -> Result<Self, OpenError> {
        let file = open_private_file(&profile_dir.join(LOCK_FILE))?;
        FileExt::try_lock(&file).map_err(|error| match error {
            fs4::TryLockError::WouldBlock => OpenError::AlreadyOwned,
            fs4::TryLockError::Error(error) => OpenError::Io(error),
        })?;
        Ok(Self(file))
    }
}

impl Drop for ProfileLock {
    fn drop(&mut self) {
        // A concurrently forked child may still hold this file description until
        // exec. Release ownership at shutdown, not when its last descriptor closes.
        let _ = FileExt::unlock(&self.0);
    }
}

/// Keeps a profile's lock and SQLite worker alive together.
pub struct ProfileOwner {
    repository: SqliteRepository,
}

/// Profile-lock owner used when the normal SQLite worker cannot be constructed.
///
/// Recovery mode deliberately has no repository or application service. It can only
/// preflight a complete backup and replace the unavailable database for next restart.
pub struct RecoveryOwner {
    profile_dir: PathBuf,
    _lock: ProfileLock,
}

impl RecoveryOwner {
    pub fn open(profile_dir: impl AsRef<Path>) -> Result<Self, OpenError> {
        let profile_dir = profile_dir.as_ref().to_path_buf();
        ensure_private_dir(&profile_dir)?;
        let lock = ProfileLock::acquire(&profile_dir)?;
        reconcile_recovery_cutover(&profile_dir)
            .map_err(|error| OpenError::Database(error.to_string()))?;
        Ok(Self {
            profile_dir,
            _lock: lock,
        })
    }

    #[must_use]
    pub fn profile_dir(&self) -> &Path {
        &self.profile_dir
    }

    /// Strictly validate and epoch-rotate a complete backup before cutover.
    pub fn prepare_restore(&self, upload: StagedFile) -> Result<StagedFile, RepositoryError> {
        backup_ops::prepare_restore(&self.profile_dir, upload)
    }

    /// Replace the unavailable database while retaining its exact files for rollback.
    pub fn complete_restore(&self, candidate: StagedFile) -> Result<(), RepositoryError> {
        recovery_replace_database(&self.profile_dir, &candidate)?;
        clear_recovery_required(&self.profile_dir)
    }
}

/// Whether startup must retain the profile lock without opening SQLite normally.
///
/// Both markers are checked before `ProfileOwner` can create a missing database.
pub fn profile_recovery_required(profile_dir: &Path) -> io::Result<bool> {
    marker_exists_and_valid::<RecoveryRequiredMarker>(
        &profile_dir.join(RECOVERY_REQUIRED_FILE),
        |marker| {
            marker.version == RECOVERY_MARKER_VERSION && marker.reason == "catastrophic_restore"
        },
    )
    .and_then(|required| {
        if required {
            Ok(true)
        } else {
            marker_exists_and_valid::<RecoveryCutoverMarker>(
                &profile_dir.join(RECOVERY_CUTOVER_FILE),
                validate_cutover_marker_basics,
            )
        }
    })
}

fn marker_exists_and_valid<T: serde::de::DeserializeOwned>(
    path: &Path,
    validate: impl FnOnce(&T) -> bool,
) -> io::Result<bool> {
    match fs::read(path) {
        Ok(bytes) => {
            let marker: T = serde_json::from_slice(&bytes).map_err(io::Error::other)?;
            if validate(&marker) {
                Ok(true)
            } else {
                Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "invalid recovery marker",
                ))
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

/// Whether this owner may touch installed packages and reconcile plugin state.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PluginAccess {
    Enabled,
    Unavailable,
}

impl ProfileOwner {
    pub fn open(profile_dir: impl AsRef<Path>) -> Result<Self, OpenError> {
        Self::open_for_owner(profile_dir, false, PluginAccess::Enabled)
    }

    /// Desktop defaults apply only during fresh schema creation under the owner lock.
    pub fn open_for_owner(
        profile_dir: impl AsRef<Path>,
        desktop: bool,
        plugins: PluginAccess,
    ) -> Result<Self, OpenError> {
        let profile_dir = profile_dir.as_ref();
        ensure_private_dir(profile_dir)?;

        let lock = ProfileLock::acquire(profile_dir)?;
        if profile_recovery_required(profile_dir)? {
            return Err(OpenError::RecoveryRequired);
        }

        let database_path = profile_dir.join(DATABASE_FILE);
        open_private_file(&database_path)
            .map_err(|error| OpenError::Database(error.to_string()))?;
        let repository = SqliteRepository::start(database_path, lock, desktop, plugins)?;
        Ok(Self { repository })
    }

    #[must_use]
    pub fn repository(&self) -> SqliteRepository {
        self.repository.clone()
    }
}

pub fn ensure_private_dir(path: &Path) -> io::Result<()> {
    create_missing_private_dirs(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, READ_CONTROL, WRITE_DAC,
        };
        let directory = OpenOptions::new()
            .access_mode(READ_CONTROL | WRITE_DAC)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)?;
        if !directory.metadata()?.is_dir() {
            return Err(io::Error::other("managed profile path is not a directory"));
        }
        protect_owner_only_windows(&directory, true)?;
    }
    Ok(())
}

fn file_parent(path: &Path) -> &Path {
    path.parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
}

/// Create missing private parents for an operator-selected filename. Do not
/// change the permissions of an existing parent (particularly `.`).
pub fn ensure_private_file_parent(path: &Path) -> io::Result<()> {
    create_missing_private_dirs(file_parent(path))
}

fn create_missing_private_dirs(path: &Path) -> io::Result<()> {
    match fs::metadata(path) {
        Ok(metadata) if metadata.is_dir() => return Ok(()),
        Ok(_) => {
            return Err(io::Error::new(
                io::ErrorKind::NotADirectory,
                "not a directory",
            ));
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    let parent = file_parent(path);
    create_missing_private_dirs(parent)?;
    match create_private_directory(path) {
        Ok(()) => sync_directory(parent),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists && path.is_dir() => Ok(()),
        Err(error) => Err(error),
    }
}

/// Exclusively create one private directory; an existing path is never reused.
#[cfg(not(windows))]
pub fn create_private_directory(path: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path)
}

/// Exclusively create a directory with a protected, inheritable owner-only DACL.
#[cfg(windows)]
pub fn create_private_directory(path: &Path) -> io::Result<()> {
    use std::{mem::size_of, os::windows::ffi::OsStrExt};
    use windows_sys::Win32::{
        Security::SECURITY_ATTRIBUTES, Storage::FileSystem::CreateDirectoryW,
    };
    let mut name: Vec<u16> = path.as_os_str().encode_wide().collect();
    if name.contains(&0) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "path contains NUL",
        ));
    }
    name.push(0);
    // OWNER RIGHTS applies to the object's owner; do not inherit a broader DACL.
    with_private_descriptor(windows_sys::w!("D:P(A;OICI;FA;;;OW)"), |descriptor| {
        let attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor,
            bInheritHandle: 0,
        };
        // SAFETY: name and descriptor are live; CreateDirectoryW copies the descriptor.
        #[allow(unsafe_code)]
        if unsafe { CreateDirectoryW(name.as_ptr(), &attributes) } == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    })
}

#[cfg(windows)]
fn with_private_descriptor<T>(
    sddl: windows_sys::core::PCWSTR,
    use_descriptor: impl FnOnce(windows_sys::Win32::Security::PSECURITY_DESCRIPTOR) -> io::Result<T>,
) -> io::Result<T> {
    use std::ptr;
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Authorization::{
            ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
        },
    };
    let mut descriptor = ptr::null_mut();
    // SAFETY: SDDL is static and NUL terminated; descriptor is a writable out-pointer.
    #[allow(unsafe_code)]
    if unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl,
            SDDL_REVISION_1,
            &mut descriptor,
            ptr::null_mut(),
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    let result = use_descriptor(descriptor);
    // SAFETY: successful SDDL conversion allocated this descriptor with LocalAlloc.
    #[allow(unsafe_code)]
    let _ = unsafe { LocalFree(descriptor) };
    result
}

pub fn write_private_file(path: &Path, contents: &[u8]) -> io::Result<()> {
    atomic_replace_private_file(path, contents)
}

/// Durably replace a private file without exposing a truncated intermediate value.
pub fn atomic_replace_private_file(path: &Path, contents: &[u8]) -> io::Result<()> {
    atomic_replace_private_file_with(path, contents, |_| Ok(()))
}

/// Create a new owner-private file without changing permissions on its parent.
///
/// The file is protected before callers can write bytes. This is used for
/// operator-selected artifact destinations, whose existing parent directories
/// must never be chmodded by Junban.
pub fn create_owner_private_file(path: &Path) -> io::Result<File> {
    create_owner_private_file_with(path, protect_file_owner_only)
}

fn create_owner_private_file_with(
    path: &Path,
    protect: impl FnOnce(&File) -> io::Result<()>,
) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.create_new(true).read(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::{
            Foundation::{GENERIC_READ, GENERIC_WRITE},
            Storage::FileSystem::WRITE_DAC,
        };
        options
            .access_mode(GENERIC_READ | GENERIC_WRITE | WRITE_DAC)
            .share_mode(0);
    }
    let file = options.open(path)?;
    if let Err(error) = protect(&file) {
        drop(file);
        let _ = fs::remove_file(path);
        return Err(error);
    }
    Ok(file)
}

/// Create a protected same-directory temporary file for a private artifact.
pub fn create_private_artifact_temp(destination: &Path) -> io::Result<(File, PathBuf)> {
    let parent = file_parent(destination);
    let name = destination
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("artifact");
    static ARTIFACT_SEQUENCE: AtomicU64 = AtomicU64::new(0);
    let temp = parent.join(format!(
        ".junban-{}-{}-{name}.part",
        std::process::id(),
        ARTIFACT_SEQUENCE.fetch_add(1, Ordering::Relaxed)
    ));
    let file = create_owner_private_file(&temp)?;
    Ok((file, temp))
}

/// Atomically publish a synced private same-directory temporary artifact.
///
/// With `overwrite=false`, publication atomically fails if the destination has
/// appeared. With `overwrite=true`, the old destination remains intact unless
/// replacement succeeds.
pub fn publish_private_artifact(
    temp: &Path,
    destination: &Path,
    overwrite: bool,
) -> io::Result<()> {
    publish_private_artifact_with(temp, destination, overwrite, publish_file, sync_directory)
}

fn publish_private_artifact_with(
    temp: &Path,
    destination: &Path,
    overwrite: bool,
    publish: impl FnOnce(&Path, &Path, bool) -> io::Result<()>,
    sync: impl FnOnce(&Path) -> io::Result<()>,
) -> io::Result<()> {
    publish(temp, destination, overwrite)?;
    sync(file_parent(destination)).map_err(uncertain_durability)
}

/// Atomically publish private bytes without mutating an existing parent mode.
pub fn atomic_publish_private_bytes(
    destination: &Path,
    contents: &[u8],
    overwrite: bool,
) -> io::Result<()> {
    atomic_publish_private_bytes_with(destination, contents, overwrite, |_| Ok(()))
}

fn atomic_publish_private_bytes_with(
    destination: &Path,
    contents: &[u8],
    overwrite: bool,
    before_publish: impl FnOnce(&Path) -> io::Result<()>,
) -> io::Result<()> {
    let (mut file, temp) = create_private_artifact_temp(destination)?;
    let result = (|| {
        io::Write::write_all(&mut file, contents)?;
        file.sync_all()?;
        drop(file);
        before_publish(&temp)?;
        publish_private_artifact(&temp, destination, overwrite)
    })();
    if result
        .as_ref()
        .is_err_and(|error| !durability_uncertain(error))
    {
        let _ = fs::remove_file(&temp);
    }
    result
}

/// Remove a private state file and durably publish the directory update on Unix.
pub fn remove_private_file_durable(path: &Path) -> io::Result<()> {
    fs::remove_file(path)?;
    sync_private_file_parent(path)
}

#[derive(Debug, Error)]
#[error("directory entry changed, but durability could not be confirmed: {0}")]
struct DurabilityUncertain(#[source] io::Error);

fn uncertain_durability(error: io::Error) -> io::Error {
    io::Error::new(error.kind(), DurabilityUncertain(error))
}

/// Whether the directory entry was already changed before the reported error.
#[must_use]
pub fn durability_uncertain(error: &io::Error) -> bool {
    error
        .get_ref()
        .is_some_and(|cause| cause.is::<DurabilityUncertain>())
}

/// Flush the parent of an already-created or removed file. On failure its
/// entry has changed, but its durability across a crash is not known.
pub fn sync_private_file_parent(path: &Path) -> io::Result<()> {
    sync_directory(file_parent(path)).map_err(uncertain_durability)
}

#[cfg(any(target_os = "linux", target_os = "android"))]
fn publish_file(source: &Path, destination: &Path, overwrite: bool) -> io::Result<()> {
    if overwrite {
        return fs::rename(source, destination);
    }

    use std::{ffi::CString, os::unix::ffi::OsStrExt};

    let source = CString::new(source.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "source path contains NUL"))?;
    let destination = CString::new(destination.as_os_str().as_bytes()).map_err(|_| {
        io::Error::new(io::ErrorKind::InvalidInput, "destination path contains NUL")
    })?;
    // SAFETY: both C strings are NUL-terminated and remain live for the call.
    #[allow(unsafe_code)]
    let renamed = unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            source.as_ptr(),
            libc::AT_FDCWD,
            destination.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if renamed == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(target_vendor = "apple")]
fn publish_file(source: &Path, destination: &Path, overwrite: bool) -> io::Result<()> {
    if overwrite {
        return fs::rename(source, destination);
    }

    use std::{ffi::CString, os::unix::ffi::OsStrExt};

    let source = CString::new(source.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "source path contains NUL"))?;
    let destination = CString::new(destination.as_os_str().as_bytes()).map_err(|_| {
        io::Error::new(io::ErrorKind::InvalidInput, "destination path contains NUL")
    })?;
    // SAFETY: both C strings are NUL-terminated and remain live for this call.
    #[allow(unsafe_code)]
    let renamed =
        unsafe { libc::renamex_np(source.as_ptr(), destination.as_ptr(), libc::RENAME_EXCL) };
    if renamed == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(all(
    unix,
    not(any(target_os = "linux", target_os = "android")),
    not(target_vendor = "apple")
))]
fn publish_file(source: &Path, destination: &Path, overwrite: bool) -> io::Result<()> {
    if overwrite {
        fs::rename(source, destination)
    } else {
        // Junban does not publish immutable private artifacts through a temporary
        // hard link. Unsupported Unix targets fail closed until they provide an
        // atomic no-replace rename primitive.
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "atomic no-replace publication is unavailable",
        ))
    }
}

#[cfg(windows)]
fn publish_file(source: &Path, destination: &Path, overwrite: bool) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW,
    };

    fn wide(path: &Path) -> io::Result<Vec<u16>> {
        let mut value: Vec<u16> = path.as_os_str().encode_wide().collect();
        if value.contains(&0) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "path contains NUL",
            ));
        }
        value.push(0);
        Ok(value)
    }

    let source = wide(source)?;
    let destination = wide(destination)?;
    let flags = MOVEFILE_WRITE_THROUGH
        | if overwrite {
            MOVEFILE_REPLACE_EXISTING
        } else {
            0
        };
    // SAFETY: both values are live NUL-terminated UTF-16 paths.
    #[allow(unsafe_code)]
    let moved = unsafe { MoveFileExW(source.as_ptr(), destination.as_ptr(), flags) };
    if moved == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(any(unix, windows)))]
fn publish_file(source: &Path, destination: &Path, overwrite: bool) -> io::Result<()> {
    if overwrite {
        fs::rename(source, destination)
    } else {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "atomic no-replace publication is unavailable",
        ))
    }
}

fn persist_recovery_required(profile_dir: &Path) -> Result<(), RepositoryError> {
    let marker = RecoveryRequiredMarker {
        version: RECOVERY_MARKER_VERSION,
        reason: "catastrophic_restore".to_owned(),
    };
    let mut bytes =
        serde_json::to_vec(&marker).map_err(|error| RepositoryError::Storage(error.to_string()))?;
    bytes.push(b'\n');
    atomic_replace_private_file(&profile_dir.join(RECOVERY_REQUIRED_FILE), &bytes)
        .map_err(|error| RepositoryError::Storage(error.to_string()))
}

fn clear_recovery_required(profile_dir: &Path) -> Result<(), RepositoryError> {
    let path = profile_dir.join(RECOVERY_REQUIRED_FILE);
    match fs::remove_file(&path) {
        Ok(()) => {
            sync_directory(profile_dir).map_err(|error| RepositoryError::Storage(error.to_string()))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(RepositoryError::Storage(error.to_string())),
    }
}

fn atomic_replace_private_file_with(
    path: &Path,
    contents: &[u8],
    before_rename: impl FnOnce(&Path) -> io::Result<()>,
) -> io::Result<()> {
    ensure_private_file_parent(path)?;
    atomic_publish_private_bytes_with(path, contents, true, before_rename)
}

#[cfg(unix)]
fn sync_directory(path: &Path) -> io::Result<()> {
    File::open(path)?.sync_all()
}

#[cfg(not(unix))]
fn sync_directory(_path: &Path) -> io::Result<()> {
    Ok(())
}

/// Private host policy; legacy profiles contain a JSON array of active extra hosts.
pub const ALLOWED_HOSTS_FILE: &str = "allowed-hosts.json";

/// Private host policy. Disabling hosting retains the operator's configured names.
#[derive(Clone, Default, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HostPolicy {
    pub enabled: bool,
    pub custom_hosts: Vec<String>,
}

impl HostPolicy {
    pub fn load(profile: &Path) -> io::Result<Self> {
        #[derive(serde::Deserialize)]
        #[serde(untagged)]
        enum Stored {
            Policy(HostPolicy),
            Legacy(Vec<String>),
        }
        let bytes = match fs::read(profile.join(ALLOWED_HOSTS_FILE)) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(e) => return Err(e),
        };
        let mut policy = match serde_json::from_slice(&bytes).map_err(io::Error::other)? {
            Stored::Policy(policy) => policy,
            Stored::Legacy(hosts) => Self {
                enabled: !hosts.is_empty(),
                custom_hosts: hosts,
            },
        };
        policy.custom_hosts.sort_unstable();
        policy.custom_hosts.dedup();
        Ok(policy)
    }
    pub fn save(&self, profile: &Path) -> io::Result<()> {
        self.save_with(profile, |_| Ok(()))
    }
    fn save_with(
        &self,
        profile: &Path,
        before_rename: impl FnOnce(&Path) -> io::Result<()>,
    ) -> io::Result<()> {
        let mut bytes = serde_json::to_vec(self).map_err(io::Error::other)?;
        bytes.push(b'\n');
        atomic_replace_private_file_with(&profile.join(ALLOWED_HOSTS_FILE), &bytes, before_rename)
    }
}

fn open_private_file(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.create(true).read(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::{
            Foundation::{GENERIC_READ, GENERIC_WRITE},
            Storage::FileSystem::WRITE_DAC,
        };
        // Managed profile directory inheritance is already owner-only. Share
        // the lock handle so concurrent opens can observe normal lock contention.
        options.access_mode(GENERIC_READ | GENERIC_WRITE | WRITE_DAC);
    }
    let file = options.open(path)?;
    protect_file_owner_only(&file)?;
    Ok(file)
}

pub(crate) fn set_private_file_permissions(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

/// Remove inherited access from a completed staged file before publication.
/// The caller owns its private parent. Do not follow a final link or create a file.
pub fn restrict_private_file(path: &Path) -> io::Result<()> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, READ_CONTROL, WRITE_DAC,
        };
        options
            .access_mode(FILE_READ_ATTRIBUTES | READ_CONTROL | WRITE_DAC)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path)?;
    let metadata = file.metadata()?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes()
            & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT
            != 0
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "staged file is a reparse point",
            ));
        }
    }
    if !metadata.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "expected a regular staged file",
        ));
    }
    protect_file_owner_only(&file)
}

/// Protect an already-open file for its owner before private bytes are written.
///
/// Unix callers create files as `0600`; Windows callers replace inherited access
/// with one protected owner-only DACL.
pub fn protect_file_owner_only(file: &File) -> io::Result<()> {
    #[cfg(windows)]
    {
        protect_owner_only_windows(file, false)
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(0o600))
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = file;
        Ok(())
    }
}

#[cfg(windows)]
fn protect_owner_only_windows(file: &File, directory: bool) -> io::Result<()> {
    use std::{mem, os::windows::io::AsRawHandle, ptr};
    use windows_sys::Win32::{
        Foundation::{ERROR_SUCCESS, LocalFree},
        Security::{
            ACCESS_ALLOWED_ACE, ACL, ACL_REVISION, AddAccessAllowedAceEx,
            Authorization::{GetSecurityInfo, SE_FILE_OBJECT, SetSecurityInfo},
            CONTAINER_INHERIT_ACE, DACL_SECURITY_INFORMATION, GetLengthSid, InitializeAcl,
            OBJECT_INHERIT_ACE, OWNER_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION,
            PSECURITY_DESCRIPTOR, PSID,
        },
        Storage::FileSystem::FILE_ALL_ACCESS,
    };

    let handle = file.as_raw_handle();
    let mut owner: PSID = ptr::null_mut();
    let mut descriptor: PSECURITY_DESCRIPTOR = ptr::null_mut();
    // SAFETY: `handle` is a live file handle. Windows allocates `descriptor` and
    // points `owner` inside it; all unused output pointers are null.
    #[allow(unsafe_code)]
    let status = unsafe {
        GetSecurityInfo(
            handle,
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION,
            &mut owner,
            ptr::null_mut(),
            ptr::null_mut(),
            ptr::null_mut(),
            &mut descriptor,
        )
    };
    if status != ERROR_SUCCESS {
        return Err(io::Error::from_raw_os_error(status.cast_signed()));
    }
    if owner.is_null() || descriptor.is_null() {
        if !descriptor.is_null() {
            // SAFETY: a non-null descriptor returned by GetSecurityInfo uses LocalAlloc.
            #[allow(unsafe_code)]
            let _ = unsafe { LocalFree(descriptor) };
        }
        return Err(io::Error::other(
            "Windows did not return a file owner security descriptor",
        ));
    }

    let result = (|| {
        // SAFETY: a successful GetSecurityInfo returned a valid owner SID that
        // remains live until `descriptor` is freed below.
        #[allow(unsafe_code)]
        let sid_len = unsafe { GetLengthSid(owner) } as usize;
        if sid_len == 0 {
            return Err(io::Error::last_os_error());
        }
        let acl_len = mem::size_of::<ACL>()
            .checked_add(mem::size_of::<ACCESS_ALLOWED_ACE>() - mem::size_of::<u32>())
            .and_then(|length| length.checked_add(sid_len))
            .ok_or_else(|| io::Error::other("owner-only ACL size overflow"))?;
        let word_len = acl_len.div_ceil(mem::size_of::<usize>());
        let mut acl_words = vec![0_usize; word_len];
        let acl = acl_words.as_mut_ptr().cast::<ACL>();
        // SAFETY: `acl_words` is aligned and has at least `acl_len` writable
        // bytes; `owner` is valid for the duration of these calls.
        #[allow(unsafe_code)]
        let initialized = unsafe { InitializeAcl(acl, acl_len as u32, ACL_REVISION) };
        if initialized == 0 {
            return Err(io::Error::last_os_error());
        }
        let inheritance = if directory {
            CONTAINER_INHERIT_ACE | OBJECT_INHERIT_ACE
        } else {
            0
        };
        // SAFETY: the initialized ACL has enough room for exactly this owner ACE.
        #[allow(unsafe_code)]
        let added = unsafe {
            AddAccessAllowedAceEx(acl, ACL_REVISION, inheritance, FILE_ALL_ACCESS, owner)
        };
        if added == 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: the handle, owner SID, and ACL remain valid through the call.
        // A protected DACL disables inherited ACEs and this ACL contains only owner.
        #[allow(unsafe_code)]
        let status = unsafe {
            SetSecurityInfo(
                handle,
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                ptr::null_mut(),
                ptr::null_mut(),
                acl,
                ptr::null(),
            )
        };
        if status != ERROR_SUCCESS {
            return Err(io::Error::from_raw_os_error(status.cast_signed()));
        }
        Ok(())
    })();

    // SAFETY: GetSecurityInfo allocated this security descriptor with LocalAlloc.
    #[allow(unsafe_code)]
    let _ = unsafe { LocalFree(descriptor) };
    result
}

/// Flush an existing file without truncating it; retain the handle for optional cache advice.
fn sync_existing_file(path: &Path) -> io::Result<File> {
    // Windows requires write access for FlushFileBuffers.
    let file = File::options().write(true).open(path)?;
    file.sync_all()?;
    Ok(file)
}

/// Advise the kernel that clean pages for `file` may leave the page cache.
///
/// Used after restore stages a private rollback snapshot (fsync'd, then dropped
/// from cache so candidate + rollback + live images do not multiply cgroup file
/// charge) and after AI/speech reconfigure drains, when `PRAGMA shrink_memory`
/// has already released SQLite's heap pager cache but the kernel may still hold
/// clean DB/WAL pages. This is a Linux-authoritative optimization; other targets
/// are a documented no-op. Callers must not `sync_all` merely to enable advice:
/// DONTNEED discards clean pages and leaves dirty pages intact.
///
/// # Errors
///
/// On Linux, returns the OS error when `posix_fadvise` returns nonzero. The fd is
/// left open and the on-disk file is unchanged either way.
#[cfg(target_os = "linux")]
pub(crate) fn advise_dont_need_pages(file: &File) -> io::Result<()> {
    use std::os::fd::AsRawFd;

    // SAFETY: `file` is an open owned fd; offset and len of 0 mean the whole file
    // per POSIX; `POSIX_FADV_DONTNEED` is a valid advice constant. `posix_fadvise`
    // does not close the fd or free caller-owned memory. It returns an errno value
    // directly (does not set errno).
    #[allow(unsafe_code)]
    let rc = unsafe { libc::posix_fadvise(file.as_raw_fd(), 0, 0, libc::POSIX_FADV_DONTNEED) };
    if rc != 0 {
        Err(io::Error::from_raw_os_error(rc))
    } else {
        Ok(())
    }
}

/// Non-Linux platforms have no equivalent cgroup page-cache budget to enforce.
#[cfg(not(target_os = "linux"))]
pub(crate) fn advise_dont_need_pages(_file: &File) -> io::Result<()> {
    Ok(())
}

/// Release SQLite heap pager state, then drop clean live DB/WAL page-cache pages.
///
/// Does not checkpoint, truncate, sync, or open another connection. Profile paths
/// never appear in returned error strings.
fn release_cached_connection_memory(connection: &Connection) -> Result<(), RepositoryError> {
    connection
        .execute_batch("PRAGMA shrink_memory")
        .map_err(|error| RepositoryError::Storage(error.to_string()))?;
    let Some(db_path) = connection.path().filter(|path| !path.is_empty()) else {
        return Ok(());
    };
    advise_live_sqlite_page_cache(Path::new(db_path))
}

/// Issue DONTNEED against the live main database and its `-wal` sidecar.
///
/// The main database file must exist. A missing WAL is normal (pre-write or after
/// truncate). `-shm` is intentionally skipped: it is small, actively mmap'd by the
/// live connection, and advising it only forces immediate refaults. No `sync_all`.
fn advise_live_sqlite_page_cache(db_path: &Path) -> Result<(), RepositoryError> {
    advise_sqlite_file_pages(db_path, true)?;
    let mut wal_path = db_path.as_os_str().to_os_string();
    wal_path.push("-wal");
    advise_sqlite_file_pages(Path::new(&wal_path), false)?;
    Ok(())
}

fn advise_sqlite_file_pages(path: &Path, required: bool) -> Result<(), RepositoryError> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if !required && error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => {
            return Err(RepositoryError::Storage(format!(
                "live database page-cache open failed: {}",
                error.kind()
            )));
        }
    };
    advise_dont_need_pages(&file).map_err(|error| {
        RepositoryError::Storage(format!(
            "live database page-cache advice failed: {}",
            error.kind()
        ))
    })
}

#[derive(Clone)]
pub struct SqliteRepository {
    worker: Arc<Worker>,
}

struct Worker {
    _lock: ProfileLock,
    commit_subscribers: Arc<tx::CommitSubscribers>,
    backup_changes: watch::Sender<Option<bool>>,
    sender: Mutex<Option<tokio::sync::mpsc::Sender<Command>>>,
    join: Mutex<Option<thread::JoinHandle<()>>>,
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.sender.lock().expect("worker sender poisoned").take();
        if let Some(join) = self.join.lock().expect("worker join poisoned").take() {
            let _ = join.join();
        }
    }
}

enum QueueError {
    Full,
    Stopped,
}

tokio::task_local! {
    static FAIL_FAST: ();
    static IMPORT_ADMISSION: std::cell::Cell<Option<tokio::sync::OwnedSemaphorePermit>>;
}

/// Runs `work` so that storage calls fail at once when the worker queue is
/// full instead of waiting for a slot. Plugin callbacks have their own 1 s and
/// 250 ms deadlines, and overrunning one counts as a plugin failure.
pub async fn without_queue_wait<F: std::future::Future>(work: F) -> F::Output {
    FAIL_FAST.scope((), work).await
}

/// Charge a decoded HTTP import until its storage command is consumed, even if the
/// client drops its reply. Cancellation before dispatch simply drops the charge.
pub async fn with_import_admission<F: Future>(
    permit: tokio::sync::OwnedSemaphorePermit,
    work: F,
) -> F::Output {
    IMPORT_ADMISSION
        .scope(std::cell::Cell::new(Some(permit)), work)
        .await
}

fn take_import_admission() -> Option<tokio::sync::OwnedSemaphorePermit> {
    IMPORT_ADMISSION
        .try_with(std::cell::Cell::take)
        .ok()
        .flatten()
}

/// Waits up to `QUEUE_WAIT` for a free worker queue slot. Dropping the caller
/// abandons the wait, and slots are granted first come, first served.
async fn reserve_slot(
    sender: tokio::sync::mpsc::Sender<Command>,
) -> Result<tokio::sync::mpsc::OwnedPermit<Command>, QueueError> {
    let wait = if FAIL_FAST.try_with(|()| ()).is_ok() {
        Duration::ZERO
    } else {
        QUEUE_WAIT
    };
    match tokio::time::timeout(wait, sender.reserve_owned()).await {
        Ok(Ok(slot)) => Ok(slot),
        Ok(Err(_)) => Err(QueueError::Stopped),
        Err(_) => Err(QueueError::Full),
    }
}

async fn dispatch_reserved<T>(
    slot: tokio::sync::mpsc::OwnedPermit<Command>,
    command: impl FnOnce(oneshot::Sender<Result<T, RepositoryError>>) -> Command,
) -> Result<T, RepositoryError> {
    let (reply, response) = oneshot::channel();
    // Do not keep the worker alive while only waiting for its reply.
    drop(slot.send(command(reply)));
    response
        .await
        .map_err(|_| RepositoryError::Storage("database worker did not reply".to_owned()))?
}

impl SqliteRepository {
    fn start(
        database_path: PathBuf,
        lock: ProfileLock,
        desktop: bool,
        plugins: PluginAccess,
    ) -> Result<Self, OpenError> {
        let profile_dir = database_path
            .parent()
            .ok_or_else(|| {
                OpenError::Database(format!(
                    "database path '{}' has no parent profile directory",
                    database_path.display()
                ))
            })?
            .to_path_buf();
        let (sender, receiver) = tokio::sync::mpsc::channel(WORKER_QUEUE_CAPACITY);
        let (ready_sender, ready_receiver) = mpsc::sync_channel(1);
        let commit_subscribers = Arc::new(tx::CommitSubscribers::default());
        let backup_changes = watch::Sender::new(None);
        let scheduler_wake = backup_changes.clone();
        let live_subscribers = Arc::clone(&commit_subscribers);
        let join = thread::Builder::new()
            .name("junban-sqlite".to_owned())
            .spawn(move || {
                let connection = open_connection_for_owner(&database_path, desktop).and_then(
                    |mut connection| {
                        tx::CommitSubscribers::attach(&mut connection, live_subscribers)?;
                        Ok(connection)
                    },
                );
                match connection {
                    Ok(mut connection) => {
                        let startup = (plugins == PluginAccess::Enabled)
                            .then(|| {
                                PluginPackageStore::open_for_reconciliation(&profile_dir)
                                    .map_err(|error| RepositoryError::Storage(error.to_string()))
                                    .and_then(|store| {
                                        plugin_ops::lifecycle::reconcile_packages(
                                            &mut connection,
                                            &store,
                                            Timestamp::now(),
                                        )?;
                                        Ok(store)
                                    })
                            })
                            .transpose();
                        match startup {
                            Ok(package_store) => {
                                let _ = ready_sender.send(Ok(()));
                                run_worker(
                                    &mut connection,
                                    profile_dir,
                                    package_store,
                                    receiver,
                                    scheduler_wake,
                                );
                            }
                            Err(error) => {
                                let _ = ready_sender.send(Err(error.to_string()));
                            }
                        }
                    }
                    Err(error) => {
                        let _ = ready_sender.send(Err(error.to_string()));
                    }
                }
            })?;

        match ready_receiver.recv() {
            Ok(Ok(())) => Ok(Self {
                worker: Arc::new(Worker {
                    _lock: lock,
                    commit_subscribers,
                    backup_changes,
                    sender: Mutex::new(Some(sender)),
                    join: Mutex::new(Some(join)),
                }),
            }),
            Ok(Err(error)) => {
                let _ = join.join();
                Err(OpenError::Database(error))
            }
            Err(error) => {
                let _ = join.join();
                Err(OpenError::Database(error.to_string()))
            }
        }
    }

    /// Owner-local scheduling state, not a portable user preference.
    pub fn automatic_backup_policy(
        &self,
        today: Date,
    ) -> RepositoryFuture<'_, (bool, Option<Date>)> {
        self.request(move |reply| Command::AutomaticBackupPolicy { today, reply })
    }

    /// Subscribe before starting the timer. Only committed changes to the daily
    /// backup switch or the current deletion decision wake the scheduler.
    pub fn automatic_backup_changes(&self) -> watch::Receiver<Option<bool>> {
        self.worker.backup_changes.subscribe()
    }

    /// The enabled switch at the latest committed policy change since opening this owner.
    pub fn latest_automatic_backup_setting(&self) -> Option<bool> {
        *self.worker.backup_changes.borrow()
    }

    /// Set the daily-backup switch and return its current value, including on receipt replay.
    pub fn set_automatic_backups(
        &self,
        operation_id: OperationId,
        enabled: bool,
    ) -> RepositoryFuture<'_, bool> {
        self.request(move |reply| Command::PatchSettings {
            operation_id,
            patch: SettingsPatch {
                automatic_backups: Some(enabled),
                ..SettingsPatch::default()
            },
            now: Timestamp::now(),
            reply: SettingsReply::BackupEnabled(reply),
        })
    }

    /// Record today's deletion decision and return whether daily backups are enabled.
    pub fn skip_automatic_backup_on(&self, date: Date) -> RepositoryFuture<'_, bool> {
        self.request(move |reply| Command::SkipAutomaticBackup { date, reply })
    }

    fn reserve_command_slot(
        &self,
    ) -> impl Future<Output = Result<tokio::sync::mpsc::OwnedPermit<Command>, RepositoryError>> + use<>
    {
        let sender = self
            .worker
            .sender
            .lock()
            .expect("worker sender poisoned")
            .as_ref()
            .cloned();
        async move {
            let sender = sender.ok_or_else(|| {
                RepositoryError::Storage("database worker has stopped".to_owned())
            })?;
            reserve_slot(sender).await.map_err(|error| match error {
                QueueError::Full => RepositoryError::Busy,
                QueueError::Stopped => {
                    RepositoryError::Storage("database worker has stopped".to_owned())
                }
            })
        }
    }

    fn request<T>(
        &self,
        command: impl FnOnce(oneshot::Sender<Result<T, RepositoryError>>) -> Command + Send + 'static,
    ) -> RepositoryFuture<'_, T>
    where
        T: Send + 'static,
    {
        let slot = self.reserve_command_slot();
        Box::pin(async move { dispatch_reserved(slot.await?, command).await })
    }

    fn plugin_query_request<T>(
        &self,
        operation: impl FnOnce(
            &Connection,
            &Path,
            &mut plugin_query_ops::PluginQueryKeyring,
        ) -> Result<T, PluginQueryError>
        + Send
        + 'static,
    ) -> PluginQueryFuture<'_, T>
    where
        T: Send + 'static,
    {
        let sender = self
            .worker
            .sender
            .lock()
            .expect("worker sender poisoned")
            .as_ref()
            .cloned();
        Box::pin(async move {
            let sender = sender.ok_or(PluginQueryError::Unavailable)?;
            let (reply_sender, reply_receiver) = oneshot::channel();
            let slot = reserve_slot(sender)
                .await
                .map_err(|_| PluginQueryError::Unavailable)?;
            slot.send(Command::PluginQuery {
                job: Box::new(move |connection, profile_dir, keys| {
                    let _ = reply_sender.send(
                        keys.ok_or(PluginQueryError::Unavailable)
                            .and_then(|keys| operation(connection, profile_dir, keys)),
                    );
                }),
            });
            reply_receiver
                .await
                .map_err(|_| PluginQueryError::Unavailable)?
        })
    }

    fn plugin_request<T>(
        &self,
        operation: impl FnOnce(&mut Connection, &PluginPackageStore) -> Result<T, RepositoryError>
        + Send
        + 'static,
    ) -> RepositoryFuture<'_, T>
    where
        T: Send + 'static,
    {
        self.request(move |reply| Command::Plugin {
            job: Box::new(move |connection, store| {
                let _ = reply.send(
                    store
                        .ok_or_else(|| {
                            RepositoryError::Storage("plugin storage unavailable".into())
                        })
                        .and_then(|store| operation(connection, store)),
                );
            }),
        })
    }

    #[cfg(any(test, feature = "test-support"))]
    #[doc(hidden)]
    pub fn block_worker(
        &self,
        entered: std::sync::mpsc::Sender<()>,
        release: std::sync::mpsc::Receiver<()>,
    ) -> RepositoryFuture<'_, ()> {
        self.plugin_request(move |_, _| {
            let _ = entered.send(());
            release
                .recv()
                .map_err(|_| RepositoryError::Storage("test worker release dropped".to_owned()))
        })
    }

    #[cfg(test)]
    async fn diagnostics(&self) -> Result<Diagnostics, RepositoryError> {
        self.request(Command::Diagnostics).await
    }

    #[cfg(test)]
    async fn execute_batch(&self, sql: String) -> Result<(), RepositoryError> {
        self.request(move |reply| Command::ExecuteBatch { sql, reply })
            .await
    }
}

macro_rules! mut_cmd {
    ($self:ident, $variant:ident { $($field:ident),* }) => {
        $self.request(move |reply| Command::$variant { $($field,)* reply })
    };
}

impl PluginQueryRepository for SqliteRepository {
    fn query_plugin_tasks(&self, query: PluginTaskQuery) -> PluginQueryFuture<'_, TaskPage> {
        self.plugin_query_request(move |connection, profile_dir, keys| {
            plugin_query_ops::query_tasks(connection, profile_dir, keys, query)
        })
    }

    fn query_plugin_projects(
        &self,
        query: PluginCatalogQuery,
    ) -> PluginQueryFuture<'_, ProjectPage> {
        self.plugin_query_request(move |connection, profile_dir, keys| {
            plugin_query_ops::query_projects(connection, profile_dir, keys, query)
        })
    }

    fn query_plugin_tags(&self, query: PluginCatalogQuery) -> PluginQueryFuture<'_, TagPage> {
        self.plugin_query_request(move |connection, profile_dir, keys| {
            plugin_query_ops::query_tags(connection, profile_dir, keys, query)
        })
    }

    fn count_completed(
        &self,
        window: Option<CompletionWindow>,
    ) -> PluginQueryFuture<'_, CompletionSummary> {
        self.plugin_query_request(move |connection, _, _| {
            plugin_query_ops::count_completed(connection, window)
        })
    }
}

impl PluginRepository for SqliteRepository {
    fn publish_plugin_package(
        &self,
        staged: StagedFile,
    ) -> RepositoryFuture<'_, junban_app::PluginPackageAuthority> {
        self.plugin_request(move |_, store| {
            store
                .publish(staged)
                .map_err(|error| RepositoryError::Storage(error.to_string()))
        })
    }

    fn install_plugin_admission(
        &self,
        operation_id: OperationId,
        admission: junban_app::PluginPackageAdmission,
        request: junban_app::InstallPluginRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, junban_app::PluginMutationOutcome> {
        self.plugin_request(move |connection, store| {
            plugin_ops::install_plugin_admission(
                connection,
                store,
                operation_id,
                admission,
                request,
                now,
            )
        })
    }

    fn install_bundled_plugin_admission(
        &self,
        operation_id: OperationId,
        admission: junban_app::VerifiedBundledPluginAdmission,
        replace_existing: bool,
        allow_downgrade: bool,
        now: Timestamp,
    ) -> RepositoryFuture<'_, junban_app::PluginMutationOutcome> {
        self.plugin_request(move |connection, store| {
            plugin_ops::install_bundled_plugin_admission(
                connection,
                store,
                operation_id,
                admission,
                replace_existing,
                allow_downgrade,
                now,
            )
        })
    }

    fn reconcile_plugin_packages(
        &self,
        now: Timestamp,
    ) -> RepositoryFuture<'_, junban_app::PluginPackageReconciliation> {
        self.plugin_request(move |connection, store| {
            plugin_ops::lifecycle::reconcile_packages(connection, store, now)
        })
    }

    fn get_installed_plugin_profile(
        &self,
    ) -> RepositoryFuture<'_, junban_app::InstalledPluginProfile> {
        self.plugin_request(|connection, _| plugin_ops::get_installed_plugin_profile(connection))
    }

    fn open_plugin_component_sources(
        &self,
        selected: Vec<junban_app::PluginComponentSelection>,
    ) -> RepositoryFuture<'_, Vec<junban_app::OpenedPluginComponentSource>> {
        self.plugin_request(move |connection, store| {
            plugin_ops::open_plugin_component_sources(connection, store, selected)
        })
    }

    fn get_installed_plugin(
        &self,
        plugin_id: junban_plugin_sdk::PluginId,
    ) -> RepositoryFuture<'_, junban_app::InstalledPlugin> {
        self.plugin_request(move |connection, _| {
            plugin_ops::get_installed_plugin(connection, plugin_id)
        })
    }

    fn install_plugin(
        &self,
        operation_id: OperationId,
        request: junban_app::InstallPluginRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, junban_app::PluginMutationOutcome> {
        self.plugin_request(move |connection, store| {
            plugin_ops::install_plugin(connection, store, operation_id, request, now)
        })
    }

    fn uninstall_plugin(
        &self,
        operation_id: OperationId,
        plugin_id: junban_plugin_sdk::PluginId,
        now: Timestamp,
    ) -> RepositoryFuture<'_, junban_app::PluginMutationOutcome> {
        self.plugin_request(move |connection, store| {
            plugin_ops::uninstall_plugin(connection, store, operation_id, plugin_id, now)
        })
    }

    fn set_plugin_desired_enabled(
        &self,
        operation_id: OperationId,
        plugin_id: junban_plugin_sdk::PluginId,
        enabled: bool,
        now: Timestamp,
    ) -> RepositoryFuture<'_, junban_app::PluginMutationOutcome> {
        self.plugin_request(move |connection, store| {
            plugin_ops::set_plugin_desired_enabled(
                connection,
                store,
                operation_id,
                plugin_id,
                enabled,
                now,
            )
        })
    }

    fn retry_plugin(
        &self,
        operation_id: OperationId,
        plugin_id: junban_plugin_sdk::PluginId,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        self.plugin_request(move |connection, store| {
            plugin_ops::retry_plugin(connection, store, operation_id, plugin_id, now)
        })
    }

    fn list_publisher_trust(&self) -> RepositoryFuture<'_, Vec<junban_app::PublisherTrust>> {
        self.plugin_request(|connection, _| plugin_ops::list_publisher_trust(connection))
    }

    fn trust_publisher(
        &self,
        operation_id: OperationId,
        request: junban_app::TrustPublisherRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        self.plugin_request(move |connection, _| {
            plugin_ops::trust_publisher(connection, operation_id, request, now)
        })
    }

    fn revoke_publisher(
        &self,
        operation_id: OperationId,
        key_id: junban_plugin_sdk::Sha256Digest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        self.plugin_request(move |connection, _| {
            plugin_ops::revoke_publisher(connection, operation_id, key_id, now)
        })
    }

    fn get_community_plugin_policy(
        &self,
    ) -> RepositoryFuture<'_, junban_app::CommunityPluginPolicy> {
        self.plugin_request(|connection, _| plugin_ops::get_community_plugin_policy(connection))
    }

    fn set_community_plugin_policy(
        &self,
        operation_id: OperationId,
        enabled: bool,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        self.plugin_request(move |connection, _| {
            plugin_ops::set_community_plugin_policy(connection, operation_id, enabled, now)
        })
    }

    fn list_plugin_grants(
        &self,
        plugin_id: junban_plugin_sdk::PluginId,
    ) -> RepositoryFuture<'_, Vec<junban_app::PluginGrant>> {
        self.plugin_request(move |connection, _| {
            plugin_ops::list_plugin_grants(connection, plugin_id)
        })
    }

    fn replace_plugin_grants(
        &self,
        operation_id: OperationId,
        request: junban_app::ReplacePluginGrantsRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        self.plugin_request(move |connection, _| {
            plugin_ops::replace_plugin_grants(connection, operation_id, request, now)
        })
    }

    fn revoke_plugin_grants(
        &self,
        operation_id: OperationId,
        request: junban_app::RevokePluginGrantsRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        self.plugin_request(move |connection, _| {
            plugin_ops::revoke_plugin_grants(connection, operation_id, request, now)
        })
    }

    fn list_plugin_settings(
        &self,
        plugin_id: junban_plugin_sdk::PluginId,
    ) -> RepositoryFuture<'_, Vec<junban_app::PluginSetting>> {
        self.plugin_request(move |connection, _| {
            plugin_ops::list_plugin_settings(connection, plugin_id)
        })
    }

    fn replay_plugin_mutation(
        &self,
        identity: junban_app::PluginMutationRequestIdentity,
        now: Timestamp,
    ) -> RepositoryFuture<'_, Option<CommittedMutation>> {
        self.plugin_request(move |connection, _| {
            plugin_ops::replay_plugin_mutation(connection, identity, now)
        })
    }

    fn set_plugin_setting(
        &self,
        operation_id: OperationId,
        request: junban_app::SetPluginSettingRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        self.plugin_request(move |connection, _| {
            plugin_ops::set_plugin_setting(connection, operation_id, request, now)
        })
    }

    fn delete_plugin_setting(
        &self,
        operation_id: OperationId,
        request: junban_app::DeletePluginSettingRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        self.plugin_request(move |connection, _| {
            plugin_ops::delete_plugin_setting(connection, operation_id, request, now)
        })
    }

    fn list_plugin_kv(
        &self,
        plugin_id: junban_plugin_sdk::PluginId,
    ) -> RepositoryFuture<'_, Vec<junban_app::PluginKvEntry>> {
        self.plugin_request(move |connection, _| plugin_ops::list_plugin_kv(connection, plugin_id))
    }

    fn get_plugin_cursor(
        &self,
        plugin_id: junban_plugin_sdk::PluginId,
    ) -> RepositoryFuture<'_, junban_app::PluginEventCursor> {
        self.plugin_request(move |connection, _| {
            plugin_ops::resync::get_plugin_cursor(connection, plugin_id)
        })
    }

    fn open_plugin_resync_session(
        &self,
        request: junban_app::BeginPluginResyncRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, junban_app::PluginResyncSession> {
        self.plugin_request(move |connection, _| {
            plugin_ops::resync::open_plugin_resync_session(connection, request, now)
        })
    }

    fn list_plugin_resync_page(
        &self,
        request: junban_app::PluginResyncPageRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, junban_app::PluginResyncPage> {
        self.plugin_request(move |connection, _| {
            plugin_ops::resync::list_plugin_resync_page(connection, request, now)
        })
    }

    fn finalize_plugin_resync(
        &self,
        request: junban_app::FinalizePluginResyncRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, junban_app::FinalizePluginResyncOutcome> {
        self.plugin_request(move |connection, _| {
            plugin_ops::resync::finalize_plugin_resync(connection, request, now)
        })
    }

    fn mark_plugin_retention_loss(
        &self,
        request: junban_app::MarkPluginRetentionLossRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, junban_app::PluginEventCursor> {
        self.plugin_request(move |connection, _| {
            plugin_ops::resync::mark_plugin_retention_loss(connection, request, now)
        })
    }

    fn mark_plugin_invalidating_event(
        &self,
        request: junban_app::MarkPluginInvalidatingEventRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, junban_app::PluginEventCursor> {
        self.plugin_request(move |connection, _| {
            plugin_ops::resync::mark_plugin_invalidating_event(connection, request, now)
        })
    }

    fn verified_skip_plugin_cursor(
        &self,
        request: junban_app::VerifiedPluginCursorSkipRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, junban_app::PluginEventCursor> {
        self.plugin_request(move |connection, _| {
            plugin_ops::resync::verified_skip_plugin_cursor(connection, request, now)
        })
    }

    fn replay_completed_plugin_operator(
        &self,
        identity: junban_app::PluginOperatorRequestIdentity,
        now: Timestamp,
    ) -> RepositoryFuture<'_, Option<junban_app::CommittedPluginInvocation>> {
        self.plugin_request(move |connection, _| {
            plugin_ops::invocation::replay_completed_plugin_operator(connection, identity, now)
        })
    }

    fn reserve_authorized_plugin_invocation(
        &self,
        request: junban_app::AuthorizedReservePluginInvocationRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, junban_app::ReservedPluginInvocation> {
        self.plugin_request(move |connection, _| {
            plugin_ops::invocation::reserve_authorized_plugin_invocation(connection, request, now)
        })
    }

    fn transition_authorized_plugin_invocation(
        &self,
        request: junban_app::AuthorizedTransitionPluginInvocationRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, junban_app::PluginInvocation> {
        self.plugin_request(move |connection, _| {
            plugin_ops::invocation::transition_authorized_plugin_invocation(
                connection, request, now,
            )
        })
    }

    fn list_plugin_invocations(&self) -> RepositoryFuture<'_, Vec<junban_app::PluginInvocation>> {
        self.plugin_request(|connection, _| {
            plugin_ops::invocation::list_plugin_invocations(connection)
        })
    }

    fn complete_authorized_plugin_invocation(
        &self,
        request: junban_app::CompletePluginInvocationRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, junban_app::CommittedPluginInvocation> {
        self.plugin_request(move |connection, _| {
            plugin_ops::invocation::complete_authorized_plugin_invocation(connection, request, now)
        })
    }

    fn commit_authorized_plugin_invocation(
        &self,
        request: junban_app::AuthorizedPlannedPluginInvocationCommit,
        now: Timestamp,
    ) -> RepositoryFuture<'_, junban_app::CommittedPluginInvocation> {
        self.plugin_request(move |connection, _| {
            plugin_ops::invocation::commit_authorized_plugin_invocation(connection, request, now)
        })
    }

    fn retry_due_plugin(
        &self,
        operation_id: OperationId,
        request: junban_app::DuePluginRetryRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        self.plugin_request(move |connection, _| {
            plugin_ops::lifecycle::retry_due_plugin(connection, operation_id, request, now)
        })
    }

    fn complete_plugin_activation(
        &self,
        operation_id: OperationId,
        request: junban_app::CompletePluginActivationRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        self.plugin_request(move |connection, _| {
            plugin_ops::lifecycle::complete_plugin_activation(
                connection,
                operation_id,
                request,
                now,
            )
        })
    }

    fn record_plugin_attempt_failure(
        &self,
        operation_id: OperationId,
        request: junban_app::RecordPluginAttemptFailureRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        self.plugin_request(move |connection, _| {
            plugin_ops::lifecycle::record_plugin_attempt_failure(
                connection,
                operation_id,
                request,
                now,
            )
        })
    }

    fn fence_plugin_graph(
        &self,
        request: junban_app::PluginGraphFenceRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, junban_app::PluginGraphFenceOutcome> {
        self.plugin_request(move |connection, _| {
            plugin_ops::lifecycle::fence_plugin_graph(connection, request, now)
        })
    }
}

impl Repository for SqliteRepository {
    fn subscribe_to_commits(&self, sink: std::sync::Weak<dyn junban_app::EventSink>) {
        self.worker.commit_subscribers.subscribe(sink);
    }

    fn capture_task(
        &self,
        operation_id: OperationId,
        input: String,
        defaults: CaptureDefaults,
        clock: jiff::ZonedDateTime,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            CaptureTask {
                operation_id,
                input,
                defaults,
                clock
            }
        )
    }

    fn create_task(
        &self,
        operation_id: OperationId,
        task_id: TaskId,
        draft: TaskDraft,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            CreateTask {
                operation_id,
                task_id,
                draft,
                now
            }
        )
    }
    fn duplicate_task(
        &self,
        operation_id: OperationId,
        source_id: TaskId,
        expected_revision: u64,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            DuplicateTask {
                operation_id,
                source_id,
                expected_revision,
                now
            }
        )
    }
    fn get_task(&self, task_id: TaskId) -> RepositoryFuture<'_, Task> {
        mut_cmd!(self, GetTask { task_id })
    }
    fn patch_task(
        &self,
        operation_id: OperationId,
        task_id: TaskId,
        patch: TaskPatch,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            PatchTask {
                operation_id,
                task_id,
                patch,
                now
            }
        )
    }
    fn complete_task(
        &self,
        operation_id: OperationId,
        task_id: TaskId,
        now: Timestamp,
        temporal: TemporalContext,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            CompleteTask {
                operation_id,
                task_id,
                now,
                temporal
            }
        )
    }
    fn uncomplete_task(
        &self,
        operation_id: OperationId,
        task_id: TaskId,
        now: Timestamp,
        temporal: TemporalContext,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            UncompleteTask {
                operation_id,
                task_id,
                now,
                temporal
            }
        )
    }
    fn cancel_task(
        &self,
        operation_id: OperationId,
        task_id: TaskId,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            CancelTask {
                operation_id,
                task_id,
                now
            }
        )
    }
    fn reopen_task(
        &self,
        operation_id: OperationId,
        task_id: TaskId,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            ReopenTask {
                operation_id,
                task_id,
                now
            }
        )
    }
    fn delete_task(
        &self,
        operation_id: OperationId,
        task_id: TaskId,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            DeleteTask {
                operation_id,
                task_id,
                now
            }
        )
    }
    fn move_task(
        &self,
        operation_id: OperationId,
        task_id: TaskId,
        target: MoveTarget,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            MoveTask {
                operation_id,
                task_id,
                target,
                now
            }
        )
    }
    fn reorder_tasks(
        &self,
        operation_id: OperationId,
        scope: ReorderScope,
        ordered_ids: Vec<TaskId>,
        expected_order: Option<Vec<TaskId>>,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            ReorderTasks {
                operation_id,
                scope,
                ordered_ids,
                expected_order,
                now
            }
        )
    }
    fn bulk_tasks(
        &self,
        operation_id: OperationId,
        task_ids: Vec<TaskId>,
        action: BulkAction,
        now: Timestamp,
        temporal: TemporalContext,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            BulkTasks {
                operation_id,
                task_ids,
                action,
                now,
                temporal
            }
        )
    }
    fn list_tasks(
        &self,
        query: TaskQuery,
        as_of: TaskListAsOf,
    ) -> RepositoryFuture<'_, TaskListPage> {
        mut_cmd!(self, ListTasks { query, as_of })
    }
    fn list_analysis_tasks(
        &self,
        as_of: TaskListAsOf,
        scope: AnalysisTaskScope,
    ) -> RepositoryFuture<'_, TaskListPage> {
        mut_cmd!(self, ListAnalysisTasks { as_of, scope })
    }
    fn list_catalog(&self) -> RepositoryFuture<'_, CatalogSnapshot> {
        self.request(Command::ListCatalog)
    }
    fn support_counts(&self) -> RepositoryFuture<'_, junban_app::SupportCounts> {
        self.request(Command::SupportCounts)
    }
    fn list_projects_bounded(&self, limit: u32) -> RepositoryFuture<'_, ProjectListPage> {
        mut_cmd!(self, ListProjectsBounded { limit })
    }
    fn list_tags_bounded(&self, limit: u32) -> RepositoryFuture<'_, TagListPage> {
        mut_cmd!(self, ListTagsBounded { limit })
    }
    fn get_project(&self, project_id: ProjectId) -> RepositoryFuture<'_, Project> {
        mut_cmd!(self, GetProject { project_id })
    }
    fn get_projects_by_ids(
        &self,
        project_ids: Vec<ProjectId>,
    ) -> RepositoryFuture<'_, ProjectListPage> {
        mut_cmd!(self, GetProjectsByIds { project_ids })
    }
    fn resolve_tags_by_names(&self, names: Vec<TagName>) -> RepositoryFuture<'_, Vec<Tag>> {
        mut_cmd!(self, ResolveTagsByNames { names })
    }
    fn create_project(
        &self,
        operation_id: OperationId,
        project_id: ProjectId,
        draft: ProjectDraft,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            CreateProject {
                operation_id,
                project_id,
                draft,
                now
            }
        )
    }
    fn patch_project(
        &self,
        operation_id: OperationId,
        project_id: ProjectId,
        patch: ProjectPatch,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            PatchProject {
                operation_id,
                project_id,
                patch,
                now
            }
        )
    }
    fn delete_project(
        &self,
        operation_id: OperationId,
        project_id: ProjectId,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            DeleteProject {
                operation_id,
                project_id,
                now
            }
        )
    }
    fn create_section(
        &self,
        operation_id: OperationId,
        section_id: SectionId,
        draft: SectionDraft,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            CreateSection {
                operation_id,
                section_id,
                draft,
                now
            }
        )
    }
    fn patch_section(
        &self,
        operation_id: OperationId,
        section_id: SectionId,
        patch: SectionPatch,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            PatchSection {
                operation_id,
                section_id,
                patch,
                now
            }
        )
    }
    fn delete_section(
        &self,
        operation_id: OperationId,
        section_id: SectionId,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            DeleteSection {
                operation_id,
                section_id,
                now
            }
        )
    }
    fn create_tag(
        &self,
        operation_id: OperationId,
        tag_id: TagId,
        draft: TagDraft,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            CreateTag {
                operation_id,
                tag_id,
                draft,
                now
            }
        )
    }
    fn patch_tag(
        &self,
        operation_id: OperationId,
        tag_id: TagId,
        patch: TagPatch,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            PatchTag {
                operation_id,
                tag_id,
                patch,
                now
            }
        )
    }
    fn delete_tag(
        &self,
        operation_id: OperationId,
        tag_id: TagId,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            DeleteTag {
                operation_id,
                tag_id,
                now
            }
        )
    }
    fn create_template(
        &self,
        operation_id: OperationId,
        template_id: TemplateId,
        draft: TemplateDraft,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            CreateTemplate {
                operation_id,
                template_id,
                draft,
                now
            }
        )
    }
    fn patch_template(
        &self,
        operation_id: OperationId,
        template_id: TemplateId,
        patch: TemplatePatch,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            PatchTemplate {
                operation_id,
                template_id,
                patch,
                now
            }
        )
    }
    fn delete_template(
        &self,
        operation_id: OperationId,
        template_id: TemplateId,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            DeleteTemplate {
                operation_id,
                template_id,
                now
            }
        )
    }
    fn apply_template(
        &self,
        operation_id: OperationId,
        task_id: TaskId,
        apply: TemplateApply,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            ApplyTemplate {
                operation_id,
                task_id,
                apply,
                now
            }
        )
    }
    fn create_saved_filter(
        &self,
        operation_id: OperationId,
        filter_id: SavedFilterId,
        draft: SavedFilterDraft,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            CreateSavedFilter {
                operation_id,
                filter_id,
                draft,
                now
            }
        )
    }
    fn patch_saved_filter(
        &self,
        operation_id: OperationId,
        filter_id: SavedFilterId,
        patch: SavedFilterPatch,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            PatchSavedFilter {
                operation_id,
                filter_id,
                patch,
                now
            }
        )
    }
    fn delete_saved_filter(
        &self,
        operation_id: OperationId,
        filter_id: SavedFilterId,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            DeleteSavedFilter {
                operation_id,
                filter_id,
                now
            }
        )
    }
    fn create_comment(
        &self,
        operation_id: OperationId,
        comment_id: CommentId,
        task_id: TaskId,
        content: CommentBody,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            CreateComment {
                operation_id,
                comment_id,
                task_id,
                content,
                now
            }
        )
    }
    fn patch_comment(
        &self,
        operation_id: OperationId,
        comment_id: CommentId,
        patch: CommentPatch,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            PatchComment {
                operation_id,
                comment_id,
                patch,
                now
            }
        )
    }
    fn delete_comment(
        &self,
        operation_id: OperationId,
        comment_id: CommentId,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            DeleteComment {
                operation_id,
                comment_id,
                now
            }
        )
    }
    fn list_comments(&self, task_id: TaskId) -> RepositoryFuture<'_, Vec<Comment>> {
        mut_cmd!(self, ListComments { task_id })
    }
    fn add_relation(
        &self,
        operation_id: OperationId,
        from_task_id: TaskId,
        to_task_id: TaskId,
        kind: RelationKind,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            AddRelation {
                operation_id,
                from_task_id,
                to_task_id,
                kind,
                now
            }
        )
    }
    fn remove_relation(
        &self,
        operation_id: OperationId,
        from_task_id: TaskId,
        to_task_id: TaskId,
        kind: RelationKind,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            RemoveRelation {
                operation_id,
                from_task_id,
                to_task_id,
                kind,
                now
            }
        )
    }
    fn list_relations(&self, task_id: TaskId) -> RepositoryFuture<'_, Vec<TaskRelation>> {
        mut_cmd!(self, ListRelations { task_id })
    }
    fn list_task_activity(
        &self,
        task_id: TaskId,
        after_revision: Option<u64>,
        after_sequence: Option<u32>,
        limit: u32,
    ) -> RepositoryFuture<'_, Vec<TaskActivity>> {
        mut_cmd!(
            self,
            ListTaskActivity {
                task_id,
                after_revision,
                after_sequence,
                limit
            }
        )
    }
    fn list_events(&self, since: u64) -> RepositoryFuture<'_, EventCatchUp> {
        mut_cmd!(self, ListEvents { since })
    }
    fn get_sync_state(&self) -> RepositoryFuture<'_, SyncState> {
        mut_cmd!(self, GetSyncState {})
    }
    fn undo(
        &self,
        source_operation_id: OperationId,
        new_operation_id: OperationId,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            Undo {
                source_operation_id,
                new_operation_id,
                now
            }
        )
    }
    fn list_task_reminders(
        &self,
        task_id: TaskId,
    ) -> RepositoryFuture<'_, Vec<ReminderOccurrence>> {
        // Compaction uses a sampled instant; list remains control-plane bookkeeping.
        let now = Timestamp::now();
        mut_cmd!(self, ListTaskReminders { task_id, now })
    }
    fn reschedule_reminder(
        &self,
        operation_id: OperationId,
        task_id: TaskId,
        remind_at: Timestamp,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            RescheduleReminder {
                operation_id,
                task_id,
                remind_at,
                now
            }
        )
    }
    fn dismiss_reminder(
        &self,
        operation_id: OperationId,
        task_id: TaskId,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            DismissReminder {
                operation_id,
                task_id,
                now
            }
        )
    }
    fn acquire_reminder_lease(
        &self,
        now: Timestamp,
        lease_secs: u64,
    ) -> RepositoryFuture<'_, ReminderDeliveryLease> {
        let native = false;
        mut_cmd!(
            self,
            AcquireReminderLease {
                now,
                lease_secs,
                native
            }
        )
    }
    fn acquire_native_reminder_lease(
        &self,
        now: Timestamp,
        lease_secs: u64,
    ) -> RepositoryFuture<'_, ReminderDeliveryLease> {
        let native = true;
        mut_cmd!(
            self,
            AcquireReminderLease {
                now,
                lease_secs,
                native
            }
        )
    }
    fn renew_reminder_lease(
        &self,
        fence_term: ReminderFenceTerm,
        now: Timestamp,
        lease_secs: u64,
    ) -> RepositoryFuture<'_, ReminderDeliveryLease> {
        mut_cmd!(
            self,
            RenewReminderLease {
                fence_term,
                now,
                lease_secs
            }
        )
    }
    fn release_reminder_lease(
        &self,
        fence_term: ReminderFenceTerm,
        now: Timestamp,
    ) -> RepositoryFuture<'_, ()> {
        let return_claims = false;
        mut_cmd!(
            self,
            ReleaseReminderLease {
                fence_term,
                now,
                return_claims
            }
        )
    }
    fn release_desktop_reminder_lease(
        &self,
        fence_term: ReminderFenceTerm,
        now: Timestamp,
    ) -> RepositoryFuture<'_, ()> {
        let return_claims = true;
        mut_cmd!(
            self,
            ReleaseReminderLease {
                fence_term,
                now,
                return_claims
            }
        )
    }
    fn claim_due_reminders(
        &self,
        fence_term: ReminderFenceTerm,
        now: Timestamp,
        limit: u32,
        claim_secs: u64,
    ) -> RepositoryFuture<'_, Vec<ClaimedReminder>> {
        mut_cmd!(
            self,
            ClaimDueReminders {
                fence_term,
                now,
                limit,
                claim_secs
            }
        )
    }
    fn settle_reminder_delivered(
        &self,
        fence_term: ReminderFenceTerm,
        task_id: TaskId,
        remind_at: Timestamp,
        claim_attempt: u32,
        channel: ReminderChannel,
        now: Timestamp,
    ) -> RepositoryFuture<'_, ()> {
        mut_cmd!(
            self,
            SettleReminderDelivered {
                fence_term,
                task_id,
                remind_at,
                claim_attempt,
                channel,
                now
            }
        )
    }
    fn settle_reminder_failed(
        &self,
        fence_term: ReminderFenceTerm,
        task_id: TaskId,
        remind_at: Timestamp,
        claim_attempt: u32,
        error: ReminderFailureCode,
        now: Timestamp,
    ) -> RepositoryFuture<'_, ()> {
        mut_cmd!(
            self,
            SettleReminderFailed {
                fence_term,
                task_id,
                remind_at,
                claim_attempt,
                error,
                now
            }
        )
    }
    fn defer_reminder(
        &self,
        claim: ClaimedReminder,
        now: Timestamp,
        retry_immediately: bool,
    ) -> RepositoryFuture<'_, ()> {
        mut_cmd!(
            self,
            DeferReminder {
                claim,
                now,
                retry_immediately
            }
        )
    }
    fn mark_owner_lost_reminders(
        &self,
        fence_term: ReminderFenceTerm,
        now: Timestamp,
        limit: u32,
    ) -> RepositoryFuture<'_, u32> {
        mut_cmd!(
            self,
            MarkOwnerLostReminders {
                fence_term,
                now,
                limit
            }
        )
    }
    fn next_reminder_wake_at(&self) -> RepositoryFuture<'_, Option<Timestamp>> {
        mut_cmd!(self, NextReminderWakeAt {})
    }
    fn read_timeblocking_owners(
        &self,
        query: TimeblockingRangeQuery,
        cursor: Option<TimeblockingOwnerCursor>,
    ) -> RepositoryFuture<'_, TimeblockingRangePage> {
        mut_cmd!(self, ListTimeblockingRange { query, cursor })
    }
    fn create_time_block(
        &self,
        operation_id: OperationId,
        block_id: TimeBlockId,
        draft: TimeBlockDraft,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            CreateTimeBlock {
                operation_id,
                block_id,
                draft,
                now
            }
        )
    }
    fn patch_time_block(
        &self,
        operation_id: OperationId,
        block_id: TimeBlockId,
        patch: TimeBlockPatch,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            PatchTimeBlock {
                operation_id,
                block_id,
                patch,
                now
            }
        )
    }
    fn delete_time_block(
        &self,
        operation_id: OperationId,
        block_id: TimeBlockId,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            DeleteTimeBlock {
                operation_id,
                block_id,
                now
            }
        )
    }
    fn create_time_slot(
        &self,
        operation_id: OperationId,
        slot_id: TimeSlotId,
        draft: TimeSlotDraft,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            CreateTimeSlot {
                operation_id,
                slot_id,
                draft,
                now
            }
        )
    }
    fn patch_time_slot(
        &self,
        operation_id: OperationId,
        slot_id: TimeSlotId,
        patch: TimeSlotPatch,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            PatchTimeSlot {
                operation_id,
                slot_id,
                patch,
                now
            }
        )
    }
    fn delete_time_slot(
        &self,
        operation_id: OperationId,
        slot_id: TimeSlotId,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            DeleteTimeSlot {
                operation_id,
                slot_id,
                now
            }
        )
    }
    fn append_slot_task(
        &self,
        operation_id: OperationId,
        slot_id: TimeSlotId,
        task_id: TaskId,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            AppendSlotTask {
                operation_id,
                slot_id,
                task_id,
                now
            }
        )
    }
    fn remove_slot_task(
        &self,
        operation_id: OperationId,
        slot_id: TimeSlotId,
        task_id: TaskId,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            RemoveSlotTask {
                operation_id,
                slot_id,
                task_id,
                now
            }
        )
    }
    fn reorder_slot_tasks(
        &self,
        operation_id: OperationId,
        slot_id: TimeSlotId,
        ordered_ids: Vec<TaskId>,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            ReorderSlotTasks {
                operation_id,
                slot_id,
                ordered_ids,
                now
            }
        )
    }
    fn set_time_block_range(
        &self,
        operation_id: OperationId,
        block_id: TimeBlockId,
        range: TimeBlockRangePatch,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            SetTimeBlockRange {
                operation_id,
                block_id,
                range,
                now
            }
        )
    }
    fn preview_replan_past_blocks(
        &self,
        temporal: TemporalContext,
    ) -> RepositoryFuture<'_, ReplanPastBlocksPreview> {
        mut_cmd!(self, PreviewReplanPastBlocks { temporal })
    }
    fn replan_past_blocks(
        &self,
        operation_id: OperationId,
        action: ReplanPastBlocksAction,
        expected_as_of_date: Date,
        expected_candidate_ids: Vec<TimeBlockId>,
        now: Timestamp,
        temporal: TemporalContext,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            ReplanPastBlocks {
                operation_id,
                action,
                expected_as_of_date,
                expected_candidate_ids,
                now,
                temporal
            }
        )
    }
    fn get_settings(&self) -> RepositoryFuture<'_, AppSettings> {
        mut_cmd!(self, GetSettings {})
    }
    fn patch_settings(
        &self,
        operation_id: OperationId,
        patch: SettingsPatch,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        self.request(move |reply| Command::PatchSettings {
            operation_id,
            patch,
            now,
            reply: SettingsReply::Mutation(reply),
        })
    }
    fn patch_ai_config(
        &self,
        operation_id: OperationId,
        patch: SettingsPatch,
        now: Timestamp,
    ) -> RepositoryFuture<'_, junban_app::AiConfigSnapshot> {
        self.request(move |reply| Command::PatchSettings {
            operation_id,
            patch,
            now,
            reply: SettingsReply::AiConfig(reply),
        })
    }
    fn preview_import(
        &self,
        format: TransferFormat,
        content: String,
    ) -> RepositoryFuture<'_, TransferPreview> {
        let admission = take_import_admission();
        mut_cmd!(
            self,
            PreviewImport {
                format,
                content,
                admission
            }
        )
    }
    fn apply_import(
        &self,
        operation_id: OperationId,
        apply: TransferApply,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        let admission = take_import_admission();
        mut_cmd!(
            self,
            ApplyImport {
                operation_id,
                admission,
                apply,
                now
            }
        )
    }
    fn create_export(&self, format: ExportFormat) -> RepositoryFuture<'_, StagedFile> {
        mut_cmd!(self, CreateExport { format })
    }
    fn create_backup(&self) -> RepositoryFuture<'_, StagedFile> {
        let start = mut_cmd!(self, CreateBackup {});
        Box::pin(async move {
            start
                .await?
                .await
                .map_err(|_| RepositoryError::Storage("backup worker did not reply".into()))?
        })
    }
    fn prepare_restore(&self, upload: StagedFile) -> RepositoryFuture<'_, StagedFile> {
        mut_cmd!(self, PrepareRestore { upload })
    }
    fn reserve_restore(
        &self,
        candidate: StagedFile,
    ) -> RepositoryFuture<'_, junban_app::ReservedRestore<'_>> {
        let slot = self.reserve_command_slot();
        Box::pin(async move {
            let slot = slot.await?;
            let cutover: junban_app::ReservedRestore<'_> =
                Box::pin(dispatch_reserved(slot, move |reply| {
                    Command::RestoreBackup { candidate, reply }
                }));
            Ok(cutover)
        })
    }

    fn create_ai_session(
        &self,
        operation_id: OperationId,
        session_id: AiSessionId,
        title: String,
        now: Timestamp,
    ) -> RepositoryFuture<'_, AiResourceMutation<AiSession>> {
        mut_cmd!(
            self,
            CreateAiSession {
                operation_id,
                session_id,
                title,
                now
            }
        )
    }

    fn rename_ai_session(
        &self,
        operation_id: OperationId,
        session_id: AiSessionId,
        title: String,
        now: Timestamp,
    ) -> RepositoryFuture<'_, AiResourceMutation<AiSession>> {
        mut_cmd!(
            self,
            RenameAiSession {
                operation_id,
                session_id,
                title,
                now
            }
        )
    }

    fn delete_ai_session(
        &self,
        operation_id: OperationId,
        session_id: AiSessionId,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            DeleteAiSession {
                operation_id,
                session_id,
                now
            }
        )
    }

    fn clear_ai_session(
        &self,
        operation_id: OperationId,
        session_id: AiSessionId,
        now: Timestamp,
    ) -> RepositoryFuture<'_, AiResourceMutation<AiSession>> {
        mut_cmd!(
            self,
            ClearAiSession {
                operation_id,
                session_id,
                now
            }
        )
    }

    fn get_ai_session(&self, session_id: AiSessionId) -> RepositoryFuture<'_, AiSession> {
        mut_cmd!(self, GetAiSession { session_id })
    }

    fn list_ai_sessions(
        &self,
        cursor: Option<AiSessionCursor>,
        limit: u32,
    ) -> RepositoryFuture<'_, AiSessionListPage> {
        mut_cmd!(self, ListAiSessions { cursor, limit })
    }

    fn upsert_ai_message(
        &self,
        operation_id: OperationId,
        message_id: AiMessageId,
        session_id: AiSessionId,
        turn_id: AiTurnId,
        role: AiMessageRole,
        status: AiMessageStatus,
        content: AiMessageContent,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            UpsertAiMessage {
                operation_id,
                message_id,
                session_id,
                turn_id,
                role,
                status,
                content,
                now
            }
        )
    }

    fn get_ai_message(&self, message_id: AiMessageId) -> RepositoryFuture<'_, AiMessage> {
        mut_cmd!(self, GetAiMessage { message_id })
    }

    fn list_ai_messages(
        &self,
        session_id: AiSessionId,
        after_sequence: Option<u32>,
        limit: u32,
    ) -> RepositoryFuture<'_, Vec<AiMessage>> {
        mut_cmd!(
            self,
            ListAiMessages {
                session_id,
                after_sequence,
                limit
            }
        )
    }

    fn create_ai_memory(
        &self,
        operation_id: OperationId,
        memory_id: AiMemoryId,
        content: String,
        now: Timestamp,
    ) -> RepositoryFuture<'_, AiResourceMutation<AiMemory>> {
        mut_cmd!(
            self,
            CreateAiMemory {
                operation_id,
                memory_id,
                content,
                now
            }
        )
    }

    fn update_ai_memory(
        &self,
        operation_id: OperationId,
        memory_id: AiMemoryId,
        content: String,
        now: Timestamp,
    ) -> RepositoryFuture<'_, AiResourceMutation<AiMemory>> {
        mut_cmd!(
            self,
            UpdateAiMemory {
                operation_id,
                memory_id,
                content,
                now
            }
        )
    }

    fn delete_ai_memory(
        &self,
        operation_id: OperationId,
        memory_id: AiMemoryId,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            DeleteAiMemory {
                operation_id,
                memory_id,
                now
            }
        )
    }

    fn link_ai_session_memory(
        &self,
        operation_id: OperationId,
        session_id: AiSessionId,
        memory_id: AiMemoryId,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            LinkAiSessionMemory {
                operation_id,
                session_id,
                memory_id,
                now
            }
        )
    }

    fn get_ai_memory(&self, memory_id: AiMemoryId) -> RepositoryFuture<'_, AiMemory> {
        mut_cmd!(self, GetAiMemory { memory_id })
    }

    fn list_ai_memories(
        &self,
        cursor: Option<AiMemoryCursor>,
        limit: u32,
    ) -> RepositoryFuture<'_, AiMemoryListPage> {
        mut_cmd!(self, ListAiMemories { cursor, limit })
    }

    fn select_ai_memories_for_context(
        &self,
        session_id: Option<AiSessionId>,
        limit: u32,
    ) -> RepositoryFuture<'_, Vec<AiMemory>> {
        mut_cmd!(self, SelectAiMemoriesForContext { session_id, limit })
    }

    fn propose_ai_approval(
        &self,
        operation_id: OperationId,
        approval_id: AiApprovalId,
        session_id: AiSessionId,
        turn_id: AiTurnId,
        run_id: AiRunId,
        generation: u64,
        tool_name: String,
        arguments_json: String,
        assistant_content: AiMessageContent,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            ProposeAiApproval {
                operation_id,
                approval_id,
                session_id,
                turn_id,
                run_id,
                generation,
                tool_name,
                arguments_json,
                assistant_content,
                now
            }
        )
    }

    fn set_ai_approval_status(
        &self,
        operation_id: OperationId,
        approval_id: AiApprovalId,
        status: AiApprovalStatus,
        dispatch_operation_id: Option<String>,
        assistant_content: Option<AiMessageContent>,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            SetAiApprovalStatus {
                operation_id,
                approval_id,
                status,
                dispatch_operation_id,
                assistant_content,
                now
            }
        )
    }

    fn write_ai_approval(
        &self,
        operation_id: OperationId,
        write: junban_app::AiApprovalWrite,
        now: Timestamp,
    ) -> RepositoryFuture<'_, junban_app::AiApprovalSnapshot> {
        mut_cmd!(
            self,
            WriteAiApproval {
                operation_id,
                write,
                now
            }
        )
    }

    fn get_ai_approval(&self, approval_id: AiApprovalId) -> RepositoryFuture<'_, AiToolApproval> {
        mut_cmd!(self, GetAiApproval { approval_id })
    }

    fn list_dispatching_ai_approvals(&self) -> RepositoryFuture<'_, Vec<AiToolApproval>> {
        mut_cmd!(self, ListDispatchingAiApprovals {})
    }

    fn recover_operation_receipt(
        &self,
        operation_id: OperationId,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(self, RecoverOperationReceipt { operation_id })
    }

    fn upsert_ai_run_state(
        &self,
        operation_id: OperationId,
        state: AiRunState,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            UpsertAiRunState {
                operation_id,
                state,
                now
            }
        )
    }

    fn get_ai_run_state(&self, run_id: AiRunId) -> RepositoryFuture<'_, AiRunState> {
        mut_cmd!(self, GetAiRunState { run_id })
    }

    fn get_ai_run_for_assistant(
        &self,
        assistant_message_id: AiMessageId,
    ) -> RepositoryFuture<'_, AiRunState> {
        mut_cmd!(
            self,
            GetAiRunForAssistant {
                assistant_message_id
            }
        )
    }

    fn ensure_ai_response_current(&self, run_id: AiRunId) -> RepositoryFuture<'_, ()> {
        mut_cmd!(self, EnsureAiResponseCurrent { run_id })
    }

    fn prepare_ai_chat(
        &self,
        run: AiRunState,
        setup: junban_app::AiChatSetup,
        now: Timestamp,
    ) -> RepositoryFuture<'_, junban_app::AiResponseSnapshot> {
        mut_cmd!(self, PrepareAiChat { run, setup, now })
    }

    fn reserve_daily_ai_response(
        &self,
        operation_id: OperationId,
        request: ReserveDailyAiResponseRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, PreparedAiResponse> {
        mut_cmd!(
            self,
            ReserveDailyAiResponse {
                operation_id,
                request,
                now
            }
        )
    }

    fn rewrite_ai_response(
        &self,
        operation_id: OperationId,
        request: RewriteAiResponseRequest,
        now: Timestamp,
    ) -> RepositoryFuture<'_, PreparedAiResponse> {
        mut_cmd!(
            self,
            RewriteAiResponse {
                operation_id,
                request,
                now
            }
        )
    }

    fn cancel_ai_response(
        &self,
        operation_id: OperationId,
        assistant_message_id: AiMessageId,
        session_id: AiSessionId,
        turn_id: AiTurnId,
        run_id: AiRunId,
        generation: u64,
        content: AiMessageContent,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            CancelAiResponse {
                operation_id,
                assistant_message_id,
                session_id,
                turn_id,
                run_id,
                generation,
                content,
                now
            }
        )
    }

    fn finish_ai_response(
        &self,
        operation_id: OperationId,
        assistant_message_id: AiMessageId,
        session_id: AiSessionId,
        turn_id: AiTurnId,
        run_id: AiRunId,
        generation: u64,
        message_status: AiMessageStatus,
        content: AiMessageContent,
        run_phase: junban_domain::AiRunPhase,
        dispatch_operation_id: Option<String>,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            FinishAiResponse {
                operation_id,
                assistant_message_id,
                session_id,
                turn_id,
                run_id,
                generation,
                message_status,
                content,
                run_phase,
                dispatch_operation_id,
                now
            }
        )
    }

    fn list_ai_secret_metadata(&self) -> RepositoryFuture<'_, Vec<AiSecretMetadata>> {
        mut_cmd!(self, ListAiSecretMetadata {})
    }

    fn resolve_ai_secret(
        &self,
        credential_id: AiCredentialId,
    ) -> RepositoryFuture<'_, AiSecretBytes> {
        mut_cmd!(self, ResolveAiSecret { credential_id })
    }

    fn bind_ai_credential(
        &self,
        operation_id: OperationId,
        target: AiCredentialBindingTarget,
        kind: AiSecretKind,
        secret: Option<AiSecretBytes>,
        now: Timestamp,
    ) -> RepositoryFuture<'_, AiCredentialBindResult> {
        mut_cmd!(
            self,
            BindAiCredential {
                operation_id,
                target,
                kind,
                secret,
                now
            }
        )
    }

    fn clear_ai_credential_binding(
        &self,
        operation_id: OperationId,
        target: AiCredentialBindingTarget,
        now: Timestamp,
    ) -> RepositoryFuture<'_, CommittedMutation> {
        mut_cmd!(
            self,
            ClearAiCredentialBinding {
                operation_id,
                target,
                now
            }
        )
    }

    fn release_cached_memory(&self) -> RepositoryFuture<'_, ()> {
        self.request(|reply| Command::ReleaseCachedMemory { reply })
    }
}

fn list_ai_secret_metadata(profile_dir: &Path) -> Result<Vec<AiSecretMetadata>, RepositoryError> {
    AiSecretStore::load(profile_dir)
        .map(|store| store.list_metadata())
        .map_err(|error| RepositoryError::Storage(format!("ai-secrets load failed: {error}")))
}

type PluginJob = Box<dyn FnOnce(&mut Connection, Option<&PluginPackageStore>) + Send>;
type PluginQueryJob =
    Box<dyn FnOnce(&Connection, &Path, Option<&mut plugin_query_ops::PluginQueryKeyring>) + Send>;

enum SettingsReply {
    Mutation(oneshot::Sender<Result<CommittedMutation, RepositoryError>>),
    BackupEnabled(oneshot::Sender<Result<bool, RepositoryError>>),
    AiConfig(oneshot::Sender<Result<junban_app::AiConfigSnapshot, RepositoryError>>),
}

#[allow(clippy::large_enum_variant)]
enum Command {
    Plugin {
        job: PluginJob,
    },
    PluginQuery {
        job: PluginQueryJob,
    },
    CaptureTask {
        operation_id: OperationId,
        input: String,
        defaults: CaptureDefaults,
        clock: jiff::ZonedDateTime,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    CreateTask {
        operation_id: OperationId,
        task_id: TaskId,
        draft: TaskDraft,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    DuplicateTask {
        operation_id: OperationId,
        source_id: TaskId,
        expected_revision: u64,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    GetTask {
        task_id: TaskId,
        reply: oneshot::Sender<Result<Task, RepositoryError>>,
    },
    PatchTask {
        operation_id: OperationId,
        task_id: TaskId,
        patch: TaskPatch,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    CompleteTask {
        operation_id: OperationId,
        task_id: TaskId,
        now: Timestamp,
        temporal: TemporalContext,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    UncompleteTask {
        operation_id: OperationId,
        task_id: TaskId,
        now: Timestamp,
        temporal: TemporalContext,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    CancelTask {
        operation_id: OperationId,
        task_id: TaskId,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    ReopenTask {
        operation_id: OperationId,
        task_id: TaskId,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    DeleteTask {
        operation_id: OperationId,
        task_id: TaskId,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    MoveTask {
        operation_id: OperationId,
        task_id: TaskId,
        target: MoveTarget,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    ReorderTasks {
        operation_id: OperationId,
        scope: ReorderScope,
        ordered_ids: Vec<TaskId>,
        expected_order: Option<Vec<TaskId>>,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    BulkTasks {
        operation_id: OperationId,
        task_ids: Vec<TaskId>,
        action: BulkAction,
        now: Timestamp,
        temporal: TemporalContext,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    ListTasks {
        query: TaskQuery,
        as_of: TaskListAsOf,
        reply: oneshot::Sender<Result<TaskListPage, RepositoryError>>,
    },
    ListAnalysisTasks {
        as_of: TaskListAsOf,
        scope: AnalysisTaskScope,
        reply: oneshot::Sender<Result<TaskListPage, RepositoryError>>,
    },
    ListCatalog(oneshot::Sender<Result<CatalogSnapshot, RepositoryError>>),
    SupportCounts(oneshot::Sender<Result<junban_app::SupportCounts, RepositoryError>>),
    ListProjectsBounded {
        limit: u32,
        reply: oneshot::Sender<Result<ProjectListPage, RepositoryError>>,
    },
    ListTagsBounded {
        limit: u32,
        reply: oneshot::Sender<Result<TagListPage, RepositoryError>>,
    },
    GetProject {
        project_id: ProjectId,
        reply: oneshot::Sender<Result<Project, RepositoryError>>,
    },
    GetProjectsByIds {
        project_ids: Vec<ProjectId>,
        reply: oneshot::Sender<Result<ProjectListPage, RepositoryError>>,
    },
    ResolveTagsByNames {
        names: Vec<TagName>,
        reply: oneshot::Sender<Result<Vec<Tag>, RepositoryError>>,
    },
    CreateProject {
        operation_id: OperationId,
        project_id: ProjectId,
        draft: ProjectDraft,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    PatchProject {
        operation_id: OperationId,
        project_id: ProjectId,
        patch: ProjectPatch,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    DeleteProject {
        operation_id: OperationId,
        project_id: ProjectId,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    CreateSection {
        operation_id: OperationId,
        section_id: SectionId,
        draft: SectionDraft,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    PatchSection {
        operation_id: OperationId,
        section_id: SectionId,
        patch: SectionPatch,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    DeleteSection {
        operation_id: OperationId,
        section_id: SectionId,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    CreateTag {
        operation_id: OperationId,
        tag_id: TagId,
        draft: TagDraft,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    PatchTag {
        operation_id: OperationId,
        tag_id: TagId,
        patch: TagPatch,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    DeleteTag {
        operation_id: OperationId,
        tag_id: TagId,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    CreateTemplate {
        operation_id: OperationId,
        template_id: TemplateId,
        draft: TemplateDraft,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    PatchTemplate {
        operation_id: OperationId,
        template_id: TemplateId,
        patch: TemplatePatch,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    DeleteTemplate {
        operation_id: OperationId,
        template_id: TemplateId,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    ApplyTemplate {
        operation_id: OperationId,
        task_id: TaskId,
        apply: TemplateApply,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    CreateSavedFilter {
        operation_id: OperationId,
        filter_id: SavedFilterId,
        draft: SavedFilterDraft,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    PatchSavedFilter {
        operation_id: OperationId,
        filter_id: SavedFilterId,
        patch: SavedFilterPatch,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    DeleteSavedFilter {
        operation_id: OperationId,
        filter_id: SavedFilterId,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    CreateComment {
        operation_id: OperationId,
        comment_id: CommentId,
        task_id: TaskId,
        content: CommentBody,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    PatchComment {
        operation_id: OperationId,
        comment_id: CommentId,
        patch: CommentPatch,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    DeleteComment {
        operation_id: OperationId,
        comment_id: CommentId,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    ListComments {
        task_id: TaskId,
        reply: oneshot::Sender<Result<Vec<Comment>, RepositoryError>>,
    },
    AddRelation {
        operation_id: OperationId,
        from_task_id: TaskId,
        to_task_id: TaskId,
        kind: RelationKind,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    RemoveRelation {
        operation_id: OperationId,
        from_task_id: TaskId,
        to_task_id: TaskId,
        kind: RelationKind,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    ListRelations {
        task_id: TaskId,
        reply: oneshot::Sender<Result<Vec<TaskRelation>, RepositoryError>>,
    },
    ListTaskActivity {
        task_id: TaskId,
        after_revision: Option<u64>,
        after_sequence: Option<u32>,
        limit: u32,
        reply: oneshot::Sender<Result<Vec<TaskActivity>, RepositoryError>>,
    },
    ListEvents {
        since: u64,
        reply: oneshot::Sender<Result<EventCatchUp, RepositoryError>>,
    },
    GetSyncState {
        reply: oneshot::Sender<Result<SyncState, RepositoryError>>,
    },
    Undo {
        source_operation_id: OperationId,
        new_operation_id: OperationId,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    ListTaskReminders {
        task_id: TaskId,
        now: Timestamp,
        reply: oneshot::Sender<Result<Vec<ReminderOccurrence>, RepositoryError>>,
    },
    RescheduleReminder {
        operation_id: OperationId,
        task_id: TaskId,
        remind_at: Timestamp,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    DismissReminder {
        operation_id: OperationId,
        task_id: TaskId,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    AcquireReminderLease {
        now: Timestamp,
        lease_secs: u64,
        native: bool,
        reply: oneshot::Sender<Result<ReminderDeliveryLease, RepositoryError>>,
    },
    RenewReminderLease {
        fence_term: ReminderFenceTerm,
        now: Timestamp,
        lease_secs: u64,
        reply: oneshot::Sender<Result<ReminderDeliveryLease, RepositoryError>>,
    },
    ReleaseReminderLease {
        fence_term: ReminderFenceTerm,
        now: Timestamp,
        return_claims: bool,
        reply: oneshot::Sender<Result<(), RepositoryError>>,
    },
    ClaimDueReminders {
        fence_term: ReminderFenceTerm,
        now: Timestamp,
        limit: u32,
        claim_secs: u64,
        reply: oneshot::Sender<Result<Vec<ClaimedReminder>, RepositoryError>>,
    },
    SettleReminderDelivered {
        fence_term: ReminderFenceTerm,
        task_id: TaskId,
        remind_at: Timestamp,
        claim_attempt: u32,
        channel: ReminderChannel,
        now: Timestamp,
        reply: oneshot::Sender<Result<(), RepositoryError>>,
    },
    SettleReminderFailed {
        fence_term: ReminderFenceTerm,
        task_id: TaskId,
        remind_at: Timestamp,
        claim_attempt: u32,
        error: ReminderFailureCode,
        now: Timestamp,
        reply: oneshot::Sender<Result<(), RepositoryError>>,
    },
    DeferReminder {
        claim: ClaimedReminder,
        now: Timestamp,
        retry_immediately: bool,
        reply: oneshot::Sender<Result<(), RepositoryError>>,
    },
    MarkOwnerLostReminders {
        fence_term: ReminderFenceTerm,
        now: Timestamp,
        limit: u32,
        reply: oneshot::Sender<Result<u32, RepositoryError>>,
    },
    NextReminderWakeAt {
        reply: oneshot::Sender<Result<Option<Timestamp>, RepositoryError>>,
    },
    ListTimeblockingRange {
        query: TimeblockingRangeQuery,
        cursor: Option<TimeblockingOwnerCursor>,
        reply: oneshot::Sender<Result<TimeblockingRangePage, RepositoryError>>,
    },
    CreateTimeBlock {
        operation_id: OperationId,
        block_id: TimeBlockId,
        draft: TimeBlockDraft,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    PatchTimeBlock {
        operation_id: OperationId,
        block_id: TimeBlockId,
        patch: TimeBlockPatch,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    DeleteTimeBlock {
        operation_id: OperationId,
        block_id: TimeBlockId,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    CreateTimeSlot {
        operation_id: OperationId,
        slot_id: TimeSlotId,
        draft: TimeSlotDraft,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    PatchTimeSlot {
        operation_id: OperationId,
        slot_id: TimeSlotId,
        patch: TimeSlotPatch,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    DeleteTimeSlot {
        operation_id: OperationId,
        slot_id: TimeSlotId,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    AppendSlotTask {
        operation_id: OperationId,
        slot_id: TimeSlotId,
        task_id: TaskId,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    RemoveSlotTask {
        operation_id: OperationId,
        slot_id: TimeSlotId,
        task_id: TaskId,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    ReorderSlotTasks {
        operation_id: OperationId,
        slot_id: TimeSlotId,
        ordered_ids: Vec<TaskId>,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    SetTimeBlockRange {
        operation_id: OperationId,
        block_id: TimeBlockId,
        range: TimeBlockRangePatch,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    PreviewReplanPastBlocks {
        temporal: TemporalContext,
        reply: oneshot::Sender<Result<ReplanPastBlocksPreview, RepositoryError>>,
    },
    ReplanPastBlocks {
        operation_id: OperationId,
        action: ReplanPastBlocksAction,
        expected_as_of_date: Date,
        expected_candidate_ids: Vec<TimeBlockId>,
        now: Timestamp,
        temporal: TemporalContext,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    AutomaticBackupPolicy {
        today: Date,
        reply: oneshot::Sender<Result<(bool, Option<Date>), RepositoryError>>,
    },
    SkipAutomaticBackup {
        date: Date,
        reply: oneshot::Sender<Result<bool, RepositoryError>>,
    },
    GetSettings {
        reply: oneshot::Sender<Result<AppSettings, RepositoryError>>,
    },
    PatchSettings {
        operation_id: OperationId,
        patch: SettingsPatch,
        now: Timestamp,
        reply: SettingsReply,
    },
    PreviewImport {
        format: TransferFormat,
        content: String,
        admission: Option<tokio::sync::OwnedSemaphorePermit>,
        reply: oneshot::Sender<Result<TransferPreview, RepositoryError>>,
    },
    ApplyImport {
        operation_id: OperationId,
        apply: TransferApply,
        admission: Option<tokio::sync::OwnedSemaphorePermit>,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    CreateExport {
        format: ExportFormat,
        reply: oneshot::Sender<Result<StagedFile, RepositoryError>>,
    },
    CreateBackup {
        reply: oneshot::Sender<Result<BackupResult, RepositoryError>>,
    },
    PrepareRestore {
        upload: StagedFile,
        reply: oneshot::Sender<Result<StagedFile, RepositoryError>>,
    },
    RestoreBackup {
        candidate: StagedFile,
        reply: oneshot::Sender<Result<(), RepositoryError>>,
    },
    CreateAiSession {
        operation_id: OperationId,
        session_id: AiSessionId,
        title: String,
        now: Timestamp,
        reply: oneshot::Sender<Result<AiResourceMutation<AiSession>, RepositoryError>>,
    },
    RenameAiSession {
        operation_id: OperationId,
        session_id: AiSessionId,
        title: String,
        now: Timestamp,
        reply: oneshot::Sender<Result<AiResourceMutation<AiSession>, RepositoryError>>,
    },
    DeleteAiSession {
        operation_id: OperationId,
        session_id: AiSessionId,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    ClearAiSession {
        operation_id: OperationId,
        session_id: AiSessionId,
        now: Timestamp,
        reply: oneshot::Sender<Result<AiResourceMutation<AiSession>, RepositoryError>>,
    },
    GetAiSession {
        session_id: AiSessionId,
        reply: oneshot::Sender<Result<AiSession, RepositoryError>>,
    },
    ListAiSessions {
        cursor: Option<AiSessionCursor>,
        limit: u32,
        reply: oneshot::Sender<Result<AiSessionListPage, RepositoryError>>,
    },
    UpsertAiMessage {
        operation_id: OperationId,
        message_id: AiMessageId,
        session_id: AiSessionId,
        turn_id: AiTurnId,
        role: AiMessageRole,
        status: AiMessageStatus,
        content: AiMessageContent,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    GetAiMessage {
        message_id: AiMessageId,
        reply: oneshot::Sender<Result<AiMessage, RepositoryError>>,
    },
    ListAiMessages {
        session_id: AiSessionId,
        after_sequence: Option<u32>,
        limit: u32,
        reply: oneshot::Sender<Result<Vec<AiMessage>, RepositoryError>>,
    },
    CreateAiMemory {
        operation_id: OperationId,
        memory_id: AiMemoryId,
        content: String,
        now: Timestamp,
        reply: oneshot::Sender<Result<AiResourceMutation<AiMemory>, RepositoryError>>,
    },
    UpdateAiMemory {
        operation_id: OperationId,
        memory_id: AiMemoryId,
        content: String,
        now: Timestamp,
        reply: oneshot::Sender<Result<AiResourceMutation<AiMemory>, RepositoryError>>,
    },
    DeleteAiMemory {
        operation_id: OperationId,
        memory_id: AiMemoryId,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    LinkAiSessionMemory {
        operation_id: OperationId,
        session_id: AiSessionId,
        memory_id: AiMemoryId,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    GetAiMemory {
        memory_id: AiMemoryId,
        reply: oneshot::Sender<Result<AiMemory, RepositoryError>>,
    },
    ListAiMemories {
        cursor: Option<AiMemoryCursor>,
        limit: u32,
        reply: oneshot::Sender<Result<AiMemoryListPage, RepositoryError>>,
    },
    SelectAiMemoriesForContext {
        session_id: Option<AiSessionId>,
        limit: u32,
        reply: oneshot::Sender<Result<Vec<AiMemory>, RepositoryError>>,
    },
    ProposeAiApproval {
        operation_id: OperationId,
        approval_id: AiApprovalId,
        session_id: AiSessionId,
        turn_id: AiTurnId,
        run_id: AiRunId,
        generation: u64,
        tool_name: String,
        arguments_json: String,
        assistant_content: AiMessageContent,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    SetAiApprovalStatus {
        operation_id: OperationId,
        approval_id: AiApprovalId,
        status: AiApprovalStatus,
        dispatch_operation_id: Option<String>,
        assistant_content: Option<AiMessageContent>,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    WriteAiApproval {
        operation_id: OperationId,
        write: junban_app::AiApprovalWrite,
        now: Timestamp,
        reply: oneshot::Sender<Result<junban_app::AiApprovalSnapshot, RepositoryError>>,
    },
    GetAiApproval {
        approval_id: AiApprovalId,
        reply: oneshot::Sender<Result<AiToolApproval, RepositoryError>>,
    },
    ListDispatchingAiApprovals {
        reply: oneshot::Sender<Result<Vec<AiToolApproval>, RepositoryError>>,
    },
    RecoverOperationReceipt {
        operation_id: OperationId,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    UpsertAiRunState {
        operation_id: OperationId,
        state: AiRunState,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    GetAiRunState {
        run_id: AiRunId,
        reply: oneshot::Sender<Result<AiRunState, RepositoryError>>,
    },
    GetAiRunForAssistant {
        assistant_message_id: AiMessageId,
        reply: oneshot::Sender<Result<AiRunState, RepositoryError>>,
    },
    EnsureAiResponseCurrent {
        run_id: AiRunId,
        reply: oneshot::Sender<Result<(), RepositoryError>>,
    },
    PrepareAiChat {
        run: AiRunState,
        setup: junban_app::AiChatSetup,
        now: Timestamp,
        reply: oneshot::Sender<Result<junban_app::AiResponseSnapshot, RepositoryError>>,
    },
    ReserveDailyAiResponse {
        operation_id: OperationId,
        request: ReserveDailyAiResponseRequest,
        now: Timestamp,
        reply: oneshot::Sender<Result<PreparedAiResponse, RepositoryError>>,
    },
    RewriteAiResponse {
        operation_id: OperationId,
        request: RewriteAiResponseRequest,
        now: Timestamp,
        reply: oneshot::Sender<Result<PreparedAiResponse, RepositoryError>>,
    },
    CancelAiResponse {
        operation_id: OperationId,
        assistant_message_id: AiMessageId,
        session_id: AiSessionId,
        turn_id: AiTurnId,
        run_id: AiRunId,
        generation: u64,
        content: AiMessageContent,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    FinishAiResponse {
        operation_id: OperationId,
        assistant_message_id: AiMessageId,
        session_id: AiSessionId,
        turn_id: AiTurnId,
        run_id: AiRunId,
        generation: u64,
        message_status: AiMessageStatus,
        content: AiMessageContent,
        run_phase: junban_domain::AiRunPhase,
        dispatch_operation_id: Option<String>,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    ListAiSecretMetadata {
        reply: oneshot::Sender<Result<Vec<AiSecretMetadata>, RepositoryError>>,
    },
    ResolveAiSecret {
        credential_id: AiCredentialId,
        reply: oneshot::Sender<Result<AiSecretBytes, RepositoryError>>,
    },
    BindAiCredential {
        operation_id: OperationId,
        target: AiCredentialBindingTarget,
        kind: AiSecretKind,
        secret: Option<AiSecretBytes>,
        now: Timestamp,
        reply: oneshot::Sender<Result<AiCredentialBindResult, RepositoryError>>,
    },
    ClearAiCredentialBinding {
        operation_id: OperationId,
        target: AiCredentialBindingTarget,
        now: Timestamp,
        reply: oneshot::Sender<Result<CommittedMutation, RepositoryError>>,
    },
    ReleaseCachedMemory {
        reply: oneshot::Sender<Result<(), RepositoryError>>,
    },
    #[cfg(test)]
    Diagnostics(oneshot::Sender<Result<Diagnostics, RepositoryError>>),
    #[cfg(test)]
    ExecuteBatch {
        sql: String,
        reply: oneshot::Sender<Result<(), RepositoryError>>,
    },
}

/// At most one backup thread per profile. The command worker waits only until the
/// reader has pinned its revision; restore and shutdown also join the finished file work.
#[derive(Default)]
struct BackupWorker {
    job: Option<(thread::JoinHandle<()>, mpsc::Receiver<()>)>,
}

type BackupResult = oneshot::Receiver<Result<StagedFile, RepositoryError>>;

impl BackupWorker {
    fn start(&mut self, profile_dir: &Path) -> Result<BackupResult, RepositoryError> {
        if self
            .job
            .as_ref()
            .is_some_and(|(_, active)| active.try_recv() == Err(mpsc::TryRecvError::Empty))
        {
            return Err(RepositoryError::Storage(
                "a backup is already running".into(),
            ));
        }
        self.join();
        let profile_dir = profile_dir.to_owned();
        let (pinned, active) = mpsc::sync_channel(1);
        let (reply, completed) = oneshot::channel();
        let thread = thread::Builder::new()
            .name("junban-backup".into())
            .spawn(move || {
                let result = backup_ops::create_snapshot_backup(
                    &profile_dir.join(DATABASE_FILE),
                    &profile_dir,
                    || {
                        let _ = pinned.send(());
                        #[cfg(feature = "test-support")]
                        pause_backup_for_test(&profile_dir);
                    },
                );
                // A subsequent backup can start as soon as its caller sees this reply.
                drop(pinned);
                let _ = reply.send(result);
            })
            .map_err(rows::storage_error)?;
        // BEGIN alone is deferred. This acknowledgment follows the first actual read.
        let _ = active.recv();
        self.job = Some((thread, active));
        Ok(completed)
    }

    fn join(&mut self) {
        if let Some((thread, _)) = self.job.take() {
            let _ = thread.join();
        }
    }
}

impl Drop for BackupWorker {
    fn drop(&mut self) {
        self.join();
    }
}

#[cfg(feature = "test-support")]
type BackupCheckpoint = (oneshot::Sender<()>, mpsc::Receiver<()>);

#[cfg(feature = "test-support")]
static BACKUP_CHECKPOINTS: Mutex<std::collections::BTreeMap<PathBuf, BackupCheckpoint>> =
    Mutex::new(std::collections::BTreeMap::new());

#[cfg(feature = "test-support")]
#[doc(hidden)]
pub fn pause_next_backup(profile: &Path, reached: oneshot::Sender<()>, resume: mpsc::Receiver<()>) {
    let old = BACKUP_CHECKPOINTS
        .lock()
        .unwrap()
        .insert(profile.to_owned(), (reached, resume));
    assert!(old.is_none());
}

#[cfg(feature = "test-support")]
fn pause_backup_for_test(profile: &Path) {
    let checkpoint = BACKUP_CHECKPOINTS.lock().unwrap().remove(profile);
    if let Some((reached, resume)) = checkpoint {
        let _ = reached.send(());
        let _ = resume.recv();
    }
}

fn run_worker(
    connection: &mut Connection,
    profile_dir: PathBuf,
    package_store: Option<PluginPackageStore>,
    mut receiver: tokio::sync::mpsc::Receiver<Command>,
    backup_changes: watch::Sender<Option<bool>>,
) {
    let mut plugin_query_keys = package_store
        .as_ref()
        .map(|_| plugin_query_ops::PluginQueryKeyring::default());
    let mut backup = BackupWorker::default();
    while let Some(command) = receiver.blocking_recv() {
        match command {
            Command::Plugin { job } => job(connection, package_store.as_ref()),
            Command::PluginQuery { job } => {
                job(connection, &profile_dir, plugin_query_keys.as_mut());
            }
            Command::CaptureTask {
                operation_id,
                input,
                defaults,
                clock,
                reply,
            } => {
                let _ = reply.send(task_ops::capture_task(
                    connection,
                    operation_id,
                    &input,
                    defaults,
                    &clock,
                ));
            }
            Command::CreateTask {
                operation_id,
                task_id,
                draft,
                now,
                reply,
            } => {
                let _ = reply.send(task_ops::create_task(
                    connection,
                    operation_id,
                    task_id,
                    draft,
                    now,
                ));
            }
            Command::DuplicateTask {
                operation_id,
                source_id,
                expected_revision,
                now,
                reply,
            } => {
                let _ = reply.send(task_ops::duplicate_task(
                    connection,
                    operation_id,
                    source_id,
                    expected_revision,
                    now,
                ));
            }
            Command::GetTask { task_id, reply } => {
                let _ = reply.send(task_ops::get_task(connection, task_id));
            }
            Command::PatchTask {
                operation_id,
                task_id,
                patch,
                now,
                reply,
            } => {
                let _ = reply.send(task_ops::patch_task(
                    connection,
                    operation_id,
                    task_id,
                    patch,
                    now,
                ));
            }
            Command::CompleteTask {
                operation_id,
                task_id,
                now,
                temporal,
                reply,
            } => {
                let _ = reply.send(task_ops::complete_task(
                    connection,
                    operation_id,
                    task_id,
                    now,
                    temporal,
                ));
            }
            Command::UncompleteTask {
                operation_id,
                task_id,
                now,
                temporal,
                reply,
            } => {
                let _ = reply.send(task_ops::uncomplete_task(
                    connection,
                    operation_id,
                    task_id,
                    now,
                    temporal,
                ));
            }
            Command::CancelTask {
                operation_id,
                task_id,
                now,
                reply,
            } => {
                let _ = reply.send(task_ops::cancel_task(
                    connection,
                    operation_id,
                    task_id,
                    now,
                ));
            }
            Command::ReopenTask {
                operation_id,
                task_id,
                now,
                reply,
            } => {
                let _ = reply.send(task_ops::reopen_task(
                    connection,
                    operation_id,
                    task_id,
                    now,
                ));
            }
            Command::DeleteTask {
                operation_id,
                task_id,
                now,
                reply,
            } => {
                let _ = reply.send(task_ops::delete_task(
                    connection,
                    operation_id,
                    task_id,
                    now,
                ));
            }
            Command::MoveTask {
                operation_id,
                task_id,
                target,
                now,
                reply,
            } => {
                let _ = reply.send(task_ops::move_task(
                    connection,
                    operation_id,
                    task_id,
                    target,
                    now,
                ));
            }
            Command::ReorderTasks {
                operation_id,
                scope,
                ordered_ids,
                expected_order,
                now,
                reply,
            } => {
                let _ = reply.send(task_ops::reorder_tasks(
                    connection,
                    operation_id,
                    scope,
                    ordered_ids,
                    expected_order,
                    now,
                ));
            }
            Command::BulkTasks {
                operation_id,
                task_ids,
                action,
                now,
                temporal,
                reply,
            } => {
                let _ = reply.send(task_ops::bulk_tasks(
                    connection,
                    operation_id,
                    task_ids,
                    action,
                    now,
                    temporal,
                ));
            }
            Command::ListTasks {
                query,
                as_of,
                reply,
            } => {
                let _ = reply.send(query_ops::list_tasks(connection, query, as_of));
            }
            Command::ListAnalysisTasks {
                as_of,
                scope,
                reply,
            } => {
                let _ = reply.send(query_ops::list_analysis_tasks(connection, as_of, scope));
            }
            Command::ListCatalog(reply) => {
                let _ = reply.send(catalog_ops::list_catalog(connection));
            }
            Command::SupportCounts(reply) => {
                let counts = connection.query_row(
                    "SELECT (SELECT COUNT(*) FROM tasks), (SELECT COUNT(*) FROM plugins)",
                    [],
                    |row| {
                        Ok(junban_app::SupportCounts {
                            tasks: row.get::<_, i64>(0)?.cast_unsigned(),
                            plugins: row.get::<_, i64>(1)?.cast_unsigned(),
                        })
                    },
                );
                let _ = reply.send(counts.map_err(rows::storage_error));
            }
            Command::ListProjectsBounded { limit, reply } => {
                let _ = reply.send(catalog_ops::list_projects_bounded(connection, limit));
            }
            Command::ListTagsBounded { limit, reply } => {
                let _ = reply.send(catalog_ops::list_tags_bounded(connection, limit));
            }
            Command::GetProject { project_id, reply } => {
                let _ = reply.send(catalog_ops::get_project(connection, project_id));
            }
            Command::GetProjectsByIds { project_ids, reply } => {
                let _ = reply.send(catalog_ops::get_projects_by_ids(connection, &project_ids));
            }
            Command::ResolveTagsByNames { names, reply } => {
                let _ = reply.send(catalog_ops::resolve_tags_by_names(connection, &names));
            }
            Command::CreateProject {
                operation_id,
                project_id,
                draft,
                now,
                reply,
            } => {
                let _ = reply.send(catalog_ops::create_project(
                    connection,
                    operation_id,
                    project_id,
                    draft,
                    now,
                ));
            }
            Command::PatchProject {
                operation_id,
                project_id,
                patch,
                now,
                reply,
            } => {
                let _ = reply.send(catalog_ops::patch_project(
                    connection,
                    operation_id,
                    project_id,
                    patch,
                    now,
                ));
            }
            Command::DeleteProject {
                operation_id,
                project_id,
                now,
                reply,
            } => {
                let _ = reply.send(catalog_ops::delete_project(
                    connection,
                    operation_id,
                    project_id,
                    now,
                ));
            }
            Command::CreateSection {
                operation_id,
                section_id,
                draft,
                now,
                reply,
            } => {
                let _ = reply.send(catalog_ops::create_section(
                    connection,
                    operation_id,
                    section_id,
                    draft,
                    now,
                ));
            }
            Command::PatchSection {
                operation_id,
                section_id,
                patch,
                now,
                reply,
            } => {
                let _ = reply.send(catalog_ops::patch_section(
                    connection,
                    operation_id,
                    section_id,
                    patch,
                    now,
                ));
            }
            Command::DeleteSection {
                operation_id,
                section_id,
                now,
                reply,
            } => {
                let _ = reply.send(catalog_ops::delete_section(
                    connection,
                    operation_id,
                    section_id,
                    now,
                ));
            }
            Command::CreateTag {
                operation_id,
                tag_id,
                draft,
                now,
                reply,
            } => {
                let _ = reply.send(catalog_ops::create_tag(
                    connection,
                    operation_id,
                    tag_id,
                    draft,
                    now,
                ));
            }
            Command::PatchTag {
                operation_id,
                tag_id,
                patch,
                now,
                reply,
            } => {
                let _ = reply.send(catalog_ops::patch_tag(
                    connection,
                    operation_id,
                    tag_id,
                    patch,
                    now,
                ));
            }
            Command::DeleteTag {
                operation_id,
                tag_id,
                now,
                reply,
            } => {
                let _ = reply.send(catalog_ops::delete_tag(
                    connection,
                    operation_id,
                    tag_id,
                    now,
                ));
            }
            Command::CreateTemplate {
                operation_id,
                template_id,
                draft,
                now,
                reply,
            } => {
                let _ = reply.send(catalog_ops::create_template(
                    connection,
                    operation_id,
                    template_id,
                    draft,
                    now,
                ));
            }
            Command::PatchTemplate {
                operation_id,
                template_id,
                patch,
                now,
                reply,
            } => {
                let _ = reply.send(catalog_ops::patch_template(
                    connection,
                    operation_id,
                    template_id,
                    patch,
                    now,
                ));
            }
            Command::DeleteTemplate {
                operation_id,
                template_id,
                now,
                reply,
            } => {
                let _ = reply.send(catalog_ops::delete_template(
                    connection,
                    operation_id,
                    template_id,
                    now,
                ));
            }
            Command::ApplyTemplate {
                operation_id,
                task_id,
                apply,
                now,
                reply,
            } => {
                let _ = reply.send(catalog_ops::apply_template(
                    connection,
                    operation_id,
                    task_id,
                    apply,
                    now,
                ));
            }
            Command::CreateSavedFilter {
                operation_id,
                filter_id,
                draft,
                now,
                reply,
            } => {
                let _ = reply.send(catalog_ops::create_saved_filter(
                    connection,
                    operation_id,
                    filter_id,
                    draft,
                    now,
                ));
            }
            Command::PatchSavedFilter {
                operation_id,
                filter_id,
                patch,
                now,
                reply,
            } => {
                let _ = reply.send(catalog_ops::patch_saved_filter(
                    connection,
                    operation_id,
                    filter_id,
                    patch,
                    now,
                ));
            }
            Command::DeleteSavedFilter {
                operation_id,
                filter_id,
                now,
                reply,
            } => {
                let _ = reply.send(catalog_ops::delete_saved_filter(
                    connection,
                    operation_id,
                    filter_id,
                    now,
                ));
            }
            Command::CreateComment {
                operation_id,
                comment_id,
                task_id,
                content,
                now,
                reply,
            } => {
                let _ = reply.send(detail_ops::create_comment(
                    connection,
                    operation_id,
                    comment_id,
                    task_id,
                    content,
                    now,
                ));
            }
            Command::PatchComment {
                operation_id,
                comment_id,
                patch,
                now,
                reply,
            } => {
                let _ = reply.send(detail_ops::patch_comment(
                    connection,
                    operation_id,
                    comment_id,
                    patch,
                    now,
                ));
            }
            Command::DeleteComment {
                operation_id,
                comment_id,
                now,
                reply,
            } => {
                let _ = reply.send(detail_ops::delete_comment(
                    connection,
                    operation_id,
                    comment_id,
                    now,
                ));
            }
            Command::ListComments { task_id, reply } => {
                let _ = reply.send(detail_ops::list_comments(connection, task_id));
            }
            Command::AddRelation {
                operation_id,
                from_task_id,
                to_task_id,
                kind,
                now,
                reply,
            } => {
                let _ = reply.send(detail_ops::add_relation(
                    connection,
                    operation_id,
                    from_task_id,
                    to_task_id,
                    kind,
                    now,
                ));
            }
            Command::RemoveRelation {
                operation_id,
                from_task_id,
                to_task_id,
                kind,
                now,
                reply,
            } => {
                let _ = reply.send(detail_ops::remove_relation(
                    connection,
                    operation_id,
                    from_task_id,
                    to_task_id,
                    kind,
                    now,
                ));
            }
            Command::ListRelations { task_id, reply } => {
                let _ = reply.send(detail_ops::list_relations(connection, task_id));
            }
            Command::ListTaskActivity {
                task_id,
                after_revision,
                after_sequence,
                limit,
                reply,
            } => {
                let _ = reply.send(detail_ops::list_task_activity(
                    connection,
                    task_id,
                    after_revision,
                    after_sequence,
                    limit,
                ));
            }
            Command::ListEvents { since, reply } => {
                let _ = reply.send(detail_ops::list_events(connection, since));
            }
            Command::GetSyncState { reply } => {
                let _ = reply.send(read_sync_state(connection));
            }
            Command::Undo {
                source_operation_id,
                new_operation_id,
                now,
                reply,
            } => {
                let _ = reply.send(undo_ops::undo(
                    connection,
                    source_operation_id,
                    new_operation_id,
                    now,
                ));
            }
            Command::ListTaskReminders {
                task_id,
                now,
                reply,
            } => {
                let _ = reply.send(reminder_ops::list_task_reminders(connection, task_id, now));
            }
            Command::RescheduleReminder {
                operation_id,
                task_id,
                remind_at,
                now,
                reply,
            } => {
                let _ = reply.send(reminder_ops::reschedule_reminder(
                    connection,
                    operation_id,
                    task_id,
                    remind_at,
                    now,
                ));
            }
            Command::DismissReminder {
                operation_id,
                task_id,
                now,
                reply,
            } => {
                let _ = reply.send(reminder_ops::dismiss_reminder(
                    connection,
                    operation_id,
                    task_id,
                    now,
                ));
            }
            Command::AcquireReminderLease {
                now,
                lease_secs,
                native,
                reply,
            } => {
                let result = if native {
                    reminder_ops::acquire_native_reminder_lease(connection, now, lease_secs)
                } else {
                    reminder_ops::acquire_reminder_lease(connection, now, lease_secs)
                };
                let _ = reply.send(result);
            }
            Command::RenewReminderLease {
                fence_term,
                now,
                lease_secs,
                reply,
            } => {
                let _ = reply.send(reminder_ops::renew_reminder_lease(
                    connection, fence_term, now, lease_secs,
                ));
            }
            Command::ReleaseReminderLease {
                fence_term,
                now,
                return_claims,
                reply,
            } => {
                let _ = reply.send(reminder_ops::release_reminder_lease(
                    connection,
                    fence_term,
                    now,
                    return_claims,
                ));
            }
            Command::ClaimDueReminders {
                fence_term,
                now,
                limit,
                claim_secs,
                reply,
            } => {
                let _ = reply.send(reminder_ops::claim_due_reminders(
                    connection, fence_term, now, limit, claim_secs,
                ));
            }
            Command::SettleReminderDelivered {
                fence_term,
                task_id,
                remind_at,
                claim_attempt,
                channel,
                now,
                reply,
            } => {
                let _ = reply.send(reminder_ops::settle_reminder_delivered(
                    connection,
                    fence_term,
                    task_id,
                    remind_at,
                    claim_attempt,
                    channel,
                    now,
                ));
            }
            Command::SettleReminderFailed {
                fence_term,
                task_id,
                remind_at,
                claim_attempt,
                error,
                now,
                reply,
            } => {
                let _ = reply.send(reminder_ops::settle_reminder_failed(
                    connection,
                    fence_term,
                    task_id,
                    remind_at,
                    claim_attempt,
                    error,
                    now,
                ));
            }
            Command::DeferReminder {
                claim,
                now,
                retry_immediately,
                reply,
            } => {
                let _ = reply.send(reminder_ops::defer_reminder(
                    connection,
                    claim,
                    now,
                    retry_immediately,
                ));
            }
            Command::MarkOwnerLostReminders {
                fence_term,
                now,
                limit,
                reply,
            } => {
                let _ = reply.send(reminder_ops::mark_owner_lost_reminders(
                    connection, fence_term, now, limit,
                ));
            }
            Command::NextReminderWakeAt { reply } => {
                let _ = reply.send(reminder_ops::next_reminder_wake_at(connection));
            }
            Command::ListTimeblockingRange {
                query,
                cursor,
                reply,
            } => {
                let _ = reply.send(timeblock_ops::list_timeblocking_range(
                    connection, query, cursor,
                ));
            }
            Command::CreateTimeBlock {
                operation_id,
                block_id,
                draft,
                now,
                reply,
            } => {
                let _ = reply.send(timeblock_ops::create_time_block(
                    connection,
                    operation_id,
                    block_id,
                    draft,
                    now,
                ));
            }
            Command::PatchTimeBlock {
                operation_id,
                block_id,
                patch,
                now,
                reply,
            } => {
                let _ = reply.send(timeblock_ops::patch_time_block(
                    connection,
                    operation_id,
                    block_id,
                    patch,
                    now,
                ));
            }
            Command::DeleteTimeBlock {
                operation_id,
                block_id,
                now,
                reply,
            } => {
                let _ = reply.send(timeblock_ops::delete_time_block(
                    connection,
                    operation_id,
                    block_id,
                    now,
                ));
            }
            Command::CreateTimeSlot {
                operation_id,
                slot_id,
                draft,
                now,
                reply,
            } => {
                let _ = reply.send(timeblock_ops::create_time_slot(
                    connection,
                    operation_id,
                    slot_id,
                    draft,
                    now,
                ));
            }
            Command::PatchTimeSlot {
                operation_id,
                slot_id,
                patch,
                now,
                reply,
            } => {
                let _ = reply.send(timeblock_ops::patch_time_slot(
                    connection,
                    operation_id,
                    slot_id,
                    patch,
                    now,
                ));
            }
            Command::DeleteTimeSlot {
                operation_id,
                slot_id,
                now,
                reply,
            } => {
                let _ = reply.send(timeblock_ops::delete_time_slot(
                    connection,
                    operation_id,
                    slot_id,
                    now,
                ));
            }
            Command::AppendSlotTask {
                operation_id,
                slot_id,
                task_id,
                now,
                reply,
            } => {
                let _ = reply.send(timeblock_ops::append_slot_task(
                    connection,
                    operation_id,
                    slot_id,
                    task_id,
                    now,
                ));
            }
            Command::RemoveSlotTask {
                operation_id,
                slot_id,
                task_id,
                now,
                reply,
            } => {
                let _ = reply.send(timeblock_ops::remove_slot_task(
                    connection,
                    operation_id,
                    slot_id,
                    task_id,
                    now,
                ));
            }
            Command::ReorderSlotTasks {
                operation_id,
                slot_id,
                ordered_ids,
                now,
                reply,
            } => {
                let _ = reply.send(timeblock_ops::reorder_slot_tasks(
                    connection,
                    operation_id,
                    slot_id,
                    ordered_ids,
                    now,
                ));
            }
            Command::SetTimeBlockRange {
                operation_id,
                block_id,
                range,
                now,
                reply,
            } => {
                let _ = reply.send(timeblock_ops::set_time_block_range(
                    connection,
                    operation_id,
                    block_id,
                    range,
                    now,
                ));
            }
            Command::PreviewReplanPastBlocks { temporal, reply } => {
                let _ = reply.send(timeblock_ops::preview_replan_past_blocks(
                    connection, temporal,
                ));
            }
            Command::ReplanPastBlocks {
                operation_id,
                action,
                expected_as_of_date,
                expected_candidate_ids,
                now,
                temporal,
                reply,
            } => {
                let _ = reply.send(timeblock_ops::replan_past_blocks(
                    connection,
                    operation_id,
                    action,
                    expected_as_of_date,
                    expected_candidate_ids,
                    now,
                    temporal,
                ));
            }
            Command::AutomaticBackupPolicy { today, reply } => {
                let _ = reply.send(settings_ops::automatic_backup_policy(connection, today));
            }
            Command::SkipAutomaticBackup { date, reply } => {
                let result =
                    settings_ops::skip_automatic_backup_on(connection, date).map(|policy| {
                        if policy.changed {
                            backup_changes.send_replace(Some(policy.enabled));
                        }
                        policy.enabled
                    });
                let _ = reply.send(result);
            }
            Command::GetSettings { reply } => {
                let _ = reply.send(settings_ops::get_settings(connection));
            }
            Command::PatchSettings {
                operation_id,
                patch,
                now,
                reply,
            } => {
                let result = settings_ops::patch_settings(connection, operation_id, patch, now);
                if let Ok((_, Some(update))) = &result
                    && update.backup_policy_changed
                {
                    backup_changes.send_replace(Some(update.settings.automatic_backups));
                }
                let committed_settings = |update: Option<settings_ops::SettingsUpdate>| match update
                {
                    Some(update) => Ok(update.settings),
                    // Receipt replay does not run the patch or revert a later change.
                    None => settings_ops::get_settings(connection),
                };
                match reply {
                    SettingsReply::Mutation(reply) => {
                        let _ = reply.send(result.map(|(mutation, _)| mutation));
                    }
                    SettingsReply::BackupEnabled(reply) => {
                        let _ = reply.send(result.and_then(|(_, update)| {
                            Ok(committed_settings(update)?.automatic_backups)
                        }));
                    }
                    SettingsReply::AiConfig(reply) => {
                        let _ = reply.send(result.and_then(|(_, update)| {
                            let settings = committed_settings(update)?;
                            Ok(junban_app::AiConfigSnapshot {
                                ai: settings.ai,
                                voice: settings.voice,
                                metadata: list_ai_secret_metadata(&profile_dir)?,
                            })
                        }));
                    }
                }
            }
            Command::PreviewImport {
                format,
                content,
                admission: _admission,
                reply,
            } => {
                let _ = reply.send(transfer_ops::preview_import(connection, format, &content));
            }
            Command::ApplyImport {
                operation_id,
                apply,
                admission: _admission,
                now,
                reply,
            } => {
                let _ = reply.send(transfer_ops::apply_import(
                    connection,
                    operation_id,
                    apply,
                    now,
                ));
            }
            Command::CreateExport { format, reply } => {
                let _ = reply.send(transfer_ops::create_export(
                    connection,
                    &profile_dir,
                    format,
                ));
            }
            Command::CreateBackup { reply } => {
                let _ = reply.send(backup.start(&profile_dir));
            }
            Command::PrepareRestore { upload, reply } => {
                let _ = reply.send(backup_ops::prepare_restore(&profile_dir, upload));
            }
            Command::RestoreBackup { candidate, reply } => {
                backup.join();
                let _ = reply.send(backup_ops::restore_backup(
                    connection,
                    &profile_dir,
                    candidate,
                ));
            }
            Command::CreateAiSession {
                operation_id,
                session_id,
                title,
                now,
                reply,
            } => {
                let _ = reply.send(ai_ops::create_ai_session(
                    connection,
                    operation_id,
                    session_id,
                    title,
                    now,
                ));
            }
            Command::RenameAiSession {
                operation_id,
                session_id,
                title,
                now,
                reply,
            } => {
                let _ = reply.send(ai_ops::rename_ai_session(
                    connection,
                    operation_id,
                    session_id,
                    title,
                    now,
                ));
            }
            Command::DeleteAiSession {
                operation_id,
                session_id,
                now,
                reply,
            } => {
                let _ = reply.send(ai_ops::delete_ai_session(
                    connection,
                    operation_id,
                    session_id,
                    now,
                ));
            }
            Command::ClearAiSession {
                operation_id,
                session_id,
                now,
                reply,
            } => {
                let _ = reply.send(ai_ops::clear_ai_session(
                    connection,
                    operation_id,
                    session_id,
                    now,
                ));
            }
            Command::GetAiSession { session_id, reply } => {
                let _ = reply.send(ai_ops::get_ai_session(connection, session_id));
            }
            Command::ListAiSessions {
                cursor,
                limit,
                reply,
            } => {
                let _ = reply.send(ai_ops::list_ai_sessions(connection, cursor, limit));
            }
            Command::UpsertAiMessage {
                operation_id,
                message_id,
                session_id,
                turn_id,
                role,
                status,
                content,
                now,
                reply,
            } => {
                let _ = reply.send(ai_ops::upsert_ai_message(
                    connection,
                    operation_id,
                    message_id,
                    session_id,
                    turn_id,
                    role,
                    status,
                    content,
                    now,
                ));
            }
            Command::GetAiMessage { message_id, reply } => {
                let _ = reply.send(ai_ops::get_ai_message(connection, message_id));
            }
            Command::ListAiMessages {
                session_id,
                after_sequence,
                limit,
                reply,
            } => {
                let _ = reply.send(ai_ops::list_ai_messages(
                    connection,
                    session_id,
                    after_sequence,
                    limit,
                ));
            }
            Command::CreateAiMemory {
                operation_id,
                memory_id,
                content,
                now,
                reply,
            } => {
                let _ = reply.send(ai_ops::create_ai_memory(
                    connection,
                    operation_id,
                    memory_id,
                    content,
                    now,
                ));
            }
            Command::UpdateAiMemory {
                operation_id,
                memory_id,
                content,
                now,
                reply,
            } => {
                let _ = reply.send(ai_ops::update_ai_memory(
                    connection,
                    operation_id,
                    memory_id,
                    content,
                    now,
                ));
            }
            Command::DeleteAiMemory {
                operation_id,
                memory_id,
                now,
                reply,
            } => {
                let _ = reply.send(ai_ops::delete_ai_memory(
                    connection,
                    operation_id,
                    memory_id,
                    now,
                ));
            }
            Command::LinkAiSessionMemory {
                operation_id,
                session_id,
                memory_id,
                now,
                reply,
            } => {
                let _ = reply.send(ai_ops::link_ai_session_memory(
                    connection,
                    operation_id,
                    session_id,
                    memory_id,
                    now,
                ));
            }
            Command::GetAiMemory { memory_id, reply } => {
                let _ = reply.send(ai_ops::get_ai_memory(connection, memory_id));
            }
            Command::ListAiMemories {
                cursor,
                limit,
                reply,
            } => {
                let _ = reply.send(ai_ops::list_ai_memories(connection, cursor, limit));
            }
            Command::SelectAiMemoriesForContext {
                session_id,
                limit,
                reply,
            } => {
                let _ = reply.send(ai_ops::select_ai_memories_for_context(
                    connection, session_id, limit,
                ));
            }
            Command::ProposeAiApproval {
                operation_id,
                approval_id,
                session_id,
                turn_id,
                run_id,
                generation,
                tool_name,
                arguments_json,
                assistant_content,
                now,
                reply,
            } => {
                let _ = reply.send(ai_ops::propose_ai_approval_with_content(
                    connection,
                    operation_id,
                    approval_id,
                    session_id,
                    turn_id,
                    run_id,
                    generation,
                    tool_name,
                    arguments_json,
                    assistant_content,
                    now,
                ));
            }
            Command::SetAiApprovalStatus {
                operation_id,
                approval_id,
                status,
                dispatch_operation_id,
                assistant_content,
                now,
                reply,
            } => {
                let _ = reply.send(ai_ops::set_ai_approval_status_with_content(
                    connection,
                    operation_id,
                    approval_id,
                    status,
                    dispatch_operation_id,
                    assistant_content,
                    now,
                ));
            }
            Command::WriteAiApproval {
                operation_id,
                write,
                now,
                reply,
            } => {
                let _ = reply.send(ai_ops::write_ai_approval(
                    connection,
                    operation_id,
                    write,
                    now,
                ));
            }
            Command::GetAiApproval { approval_id, reply } => {
                let _ = reply.send(ai_ops::get_ai_approval(connection, approval_id));
            }
            Command::ListDispatchingAiApprovals { reply } => {
                let _ = reply.send(ai_ops::list_dispatching_ai_approvals(connection));
            }
            Command::RecoverOperationReceipt {
                operation_id,
                reply,
            } => {
                let _ = reply.send(tx::recover_operation_receipt(connection, operation_id));
            }
            Command::UpsertAiRunState {
                operation_id,
                state,
                now,
                reply,
            } => {
                let _ = reply.send(ai_ops::upsert_ai_run_state(
                    connection,
                    operation_id,
                    state,
                    now,
                ));
            }
            Command::GetAiRunState { run_id, reply } => {
                let _ = reply.send(ai_ops::get_ai_run_state(connection, run_id));
            }
            Command::GetAiRunForAssistant {
                assistant_message_id,
                reply,
            } => {
                let _ = reply.send(ai_ops::get_ai_run_for_assistant(
                    connection,
                    assistant_message_id,
                ));
            }
            Command::EnsureAiResponseCurrent { run_id, reply } => {
                let _ = reply.send(ai_ops::ensure_ai_response_current(connection, run_id));
            }
            Command::PrepareAiChat {
                run,
                setup,
                now,
                reply,
            } => {
                let _ = reply.send(ai_ops::prepare_ai_chat(connection, run, setup, now));
            }
            Command::ReserveDailyAiResponse {
                operation_id,
                request,
                now,
                reply,
            } => {
                let _ = reply.send(ai_ops::reserve_daily_ai_response(
                    connection,
                    operation_id,
                    request,
                    now,
                ));
            }
            Command::RewriteAiResponse {
                operation_id,
                request,
                now,
                reply,
            } => {
                let _ = reply.send(ai_ops::rewrite_ai_response(
                    connection,
                    operation_id,
                    request,
                    now,
                ));
            }
            Command::CancelAiResponse {
                operation_id,
                assistant_message_id,
                session_id,
                turn_id,
                run_id,
                generation,
                content,
                now,
                reply,
            } => {
                let _ = reply.send(ai_ops::cancel_ai_response(
                    connection,
                    operation_id,
                    assistant_message_id,
                    session_id,
                    turn_id,
                    run_id,
                    generation,
                    content,
                    now,
                ));
            }
            Command::FinishAiResponse {
                operation_id,
                assistant_message_id,
                session_id,
                turn_id,
                run_id,
                generation,
                message_status,
                content,
                run_phase,
                dispatch_operation_id,
                now,
                reply,
            } => {
                let _ = reply.send(ai_ops::finish_ai_response(
                    connection,
                    operation_id,
                    assistant_message_id,
                    session_id,
                    turn_id,
                    run_id,
                    generation,
                    message_status,
                    content,
                    run_phase,
                    dispatch_operation_id,
                    now,
                ));
            }
            Command::ListAiSecretMetadata { reply } => {
                let _ = reply.send(list_ai_secret_metadata(&profile_dir));
            }
            Command::ResolveAiSecret {
                credential_id,
                reply,
            } => {
                let result = AiSecretStore::load(&profile_dir)
                    .map_err(|error| {
                        RepositoryError::Storage(format!("ai-secrets load failed: {error}"))
                    })
                    .and_then(|store| {
                        store
                            .get_secret(&credential_id)
                            .map_err(|error| {
                                RepositoryError::Storage(format!(
                                    "ai-secrets resolve failed: {error}"
                                ))
                            })?
                            .ok_or(RepositoryError::NotFound)
                    });
                let _ = reply.send(result);
            }
            Command::BindAiCredential {
                operation_id,
                target,
                kind,
                secret,
                now,
                reply,
            } => {
                let result = settings_ops::bind_ai_credential(
                    connection,
                    &profile_dir,
                    operation_id,
                    target,
                    kind,
                    secret,
                    now,
                )
                .map(|(mutation, credential)| AiCredentialBindResult {
                    mutation,
                    credential,
                });
                let _ = reply.send(result);
            }
            Command::ClearAiCredentialBinding {
                operation_id,
                target,
                now,
                reply,
            } => {
                let _ = reply.send(settings_ops::clear_ai_credential_binding(
                    connection,
                    &profile_dir,
                    operation_id,
                    target,
                    now,
                ));
            }
            Command::ReleaseCachedMemory { reply } => {
                // sqlite3_db_release_memory via PRAGMA, then Linux DONTNEED on the
                // live main DB + WAL page cache. No durable writes, checkpoint, or
                // WAL truncate; missing WAL is normal.
                let result = release_cached_connection_memory(connection);
                let _ = reply.send(result);
            }
            #[cfg(test)]
            Command::Diagnostics(reply) => {
                let _ = reply.send(read_diagnostics(connection));
            }
            #[cfg(test)]
            Command::ExecuteBatch { sql, reply } => {
                let result = connection
                    .execute_batch(&sql)
                    .map_err(|e| RepositoryError::Storage(e.to_string()));
                let _ = reply.send(result);
            }
        }
    }
}

fn recovery_replace_database(
    profile_dir: &Path,
    candidate: &StagedFile,
) -> Result<(), RepositoryError> {
    let source = File::open(candidate.path()).map_err(rows::storage_error)?;
    recovery_replace_database_with(profile_dir, source, |_| Ok(()))
}

fn recovery_replace_database_with(
    profile_dir: &Path,
    mut source: impl io::Read,
    mut after_rename: impl FnMut(usize) -> io::Result<()>,
) -> Result<(), RepositoryError> {
    use std::time::{SystemTime, UNIX_EPOCH};

    let backups_dir = profile_dir.join("backups").join("pre-recovery");
    ensure_private_dir(&backups_dir)
        .map_err(|error| RepositoryError::Storage(error.to_string()))?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| RepositoryError::Storage(error.to_string()))?
        .as_nanos();
    let rollback_name = format!("{stamp}-{}", std::process::id());
    let rollback_dir = backups_dir.join(&rollback_name);
    ensure_private_dir(&rollback_dir)
        .map_err(|error| RepositoryError::Storage(error.to_string()))?;

    let staged = profile_dir.join(RECOVERY_STAGED_FILE);
    let mut file = create_owner_private_file(&staged).map_err(rows::storage_error)?;
    let (candidate_len, candidate_sha256, schema_version, event_epoch) = (|| {
        io::copy(&mut source, &mut file).map_err(rows::storage_error)?;
        file.sync_all().map_err(rows::storage_error)?;
        drop(file);
        backup_ops::recovery_candidate_identity(&staged, profile_dir)
    })()
    .inspect_err(|_| {
        let _ = fs::remove_file(&staged);
    })?;
    // Once marker publication starts, only reconciliation may discard the staged file.
    let marker = RecoveryCutoverMarker {
        version: RECOVERY_CUTOVER_VERSION,
        candidate_file: RECOVERY_STAGED_FILE.to_owned(),
        rollback_dir: format!("backups/pre-recovery/{rollback_name}"),
        candidate_len,
        candidate_sha256,
        schema_version,
        event_epoch,
    };
    write_cutover_marker(profile_dir, &marker)?;
    finish_recovery_cutover(profile_dir, &marker, &mut after_rename)
}

fn write_cutover_marker(
    profile_dir: &Path,
    marker: &RecoveryCutoverMarker,
) -> Result<(), RepositoryError> {
    let mut bytes =
        serde_json::to_vec(marker).map_err(|error| RepositoryError::Storage(error.to_string()))?;
    bytes.push(b'\n');
    atomic_replace_private_file(&profile_dir.join(RECOVERY_CUTOVER_FILE), &bytes)
        .map_err(|error| RepositoryError::Storage(error.to_string()))
}

fn validate_cutover_marker_basics(marker: &RecoveryCutoverMarker) -> bool {
    marker.version == RECOVERY_CUTOVER_VERSION
        && marker.candidate_file == RECOVERY_STAGED_FILE
        && marker.schema_version == migration::CURRENT_SCHEMA_VERSION
        && marker.candidate_len > 0
        && marker.candidate_sha256.len() == 64
        && marker
            .candidate_sha256
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        && TaskId::parse(&marker.event_epoch).is_ok()
        && {
            let path = Path::new(&marker.rollback_dir);
            !path.is_absolute()
                && path.components().all(|component| {
                    matches!(
                        component,
                        std::path::Component::Normal(_) | std::path::Component::CurDir
                    )
                })
                && path.starts_with("backups/pre-recovery")
                && path.components().count() == 3
        }
}

fn read_cutover_marker(
    profile_dir: &Path,
) -> Result<Option<RecoveryCutoverMarker>, RepositoryError> {
    let path = profile_dir.join(RECOVERY_CUTOVER_FILE);
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(RepositoryError::Storage(error.to_string())),
    };
    let marker: RecoveryCutoverMarker = serde_json::from_slice(&bytes)
        .map_err(|error| RepositoryError::Storage(error.to_string()))?;
    if !validate_cutover_marker_basics(&marker) {
        return Err(RepositoryError::Storage(
            "invalid recovery cutover marker".to_owned(),
        ));
    }
    Ok(Some(marker))
}

fn reconcile_recovery_cutover(profile_dir: &Path) -> Result<(), RepositoryError> {
    let Some(marker) = read_cutover_marker(profile_dir)? else {
        // Opening the recovery owner just acquired the profile lock. Without a marker
        // no live files have moved, so even a partial copy from a crash is disposable.
        return match fs::remove_file(profile_dir.join(RECOVERY_STAGED_FILE)) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(rows::storage_error(error)),
        };
    };
    finish_recovery_cutover(profile_dir, &marker, &mut |_| Ok(()))
}

fn finish_recovery_cutover(
    profile_dir: &Path,
    marker: &RecoveryCutoverMarker,
    after_rename: &mut impl FnMut(usize) -> io::Result<()>,
) -> Result<(), RepositoryError> {
    let live = profile_dir.join(DATABASE_FILE);
    let staged = profile_dir.join(&marker.candidate_file);
    let rollback_dir = profile_dir.join(&marker.rollback_dir);
    ensure_private_dir(&rollback_dir)
        .map_err(|error| RepositoryError::Storage(error.to_string()))?;

    if !staged.exists() {
        if !live.exists() {
            return Err(RepositoryError::Storage(
                "recovery cutover lost both candidate and live database".to_owned(),
            ));
        }
        backup_ops::validate_recovery_candidate(
            &live,
            profile_dir,
            marker.candidate_len,
            &marker.candidate_sha256,
            marker.schema_version,
            &marker.event_epoch,
        )?;
        return finalize_recovery_cutover(profile_dir);
    }

    backup_ops::validate_recovery_candidate(
        &staged,
        profile_dir,
        marker.candidate_len,
        &marker.candidate_sha256,
        marker.schema_version,
        &marker.event_epoch,
    )?;
    let live_files = [
        (live.clone(), rollback_dir.join(DATABASE_FILE)),
        (
            profile_dir.join(format!("{DATABASE_FILE}-wal")),
            rollback_dir.join(format!("{DATABASE_FILE}-wal")),
        ),
        (
            profile_dir.join(format!("{DATABASE_FILE}-shm")),
            rollback_dir.join(format!("{DATABASE_FILE}-shm")),
        ),
    ];
    let mut boundary = 0usize;
    for (source, backup) in live_files {
        if source.exists() {
            if backup.exists() {
                return Err(RepositoryError::Storage(format!(
                    "recovery rollback destination already exists: {}",
                    backup.display()
                )));
            }
            fs::rename(&source, &backup)
                .map_err(|error| RepositoryError::Storage(error.to_string()))?;
            after_rename(boundary).map_err(|error| RepositoryError::Storage(error.to_string()))?;
            boundary += 1;
        }
    }
    sync_directory(&rollback_dir)
        .and_then(|()| sync_directory(profile_dir))
        .map_err(|error| RepositoryError::Storage(error.to_string()))?;
    fs::rename(&staged, &live).map_err(|error| RepositoryError::Storage(error.to_string()))?;
    after_rename(boundary).map_err(|error| RepositoryError::Storage(error.to_string()))?;
    backup_ops::validate_recovery_candidate(
        &live,
        profile_dir,
        marker.candidate_len,
        &marker.candidate_sha256,
        marker.schema_version,
        &marker.event_epoch,
    )?;
    finalize_recovery_cutover(profile_dir)
}

fn finalize_recovery_cutover(profile_dir: &Path) -> Result<(), RepositoryError> {
    sync_directory(profile_dir).map_err(|error| RepositoryError::Storage(error.to_string()))?;
    fs::remove_file(profile_dir.join(RECOVERY_CUTOVER_FILE))
        .map_err(|error| RepositoryError::Storage(error.to_string()))?;
    sync_directory(profile_dir).map_err(|error| RepositoryError::Storage(error.to_string()))?;
    clear_recovery_required(profile_dir)
}

fn read_sync_state(connection: &Connection) -> Result<SyncState, RepositoryError> {
    connection
        .query_row(
            "SELECT event_epoch, global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| {
                let revision = row.get::<_, i64>(1)?;
                let revision = u64::try_from(revision).map_err(|error| {
                    rusqlite::Error::FromSqlConversionFailure(
                        1,
                        rusqlite::types::Type::Integer,
                        Box::new(error),
                    )
                })?;
                Ok(SyncState {
                    event_epoch: row.get(0)?,
                    revision,
                })
            },
        )
        .map_err(|error| RepositoryError::Storage(error.to_string()))
}

#[cfg(test)]
fn open_connection(path: &Path) -> rusqlite::Result<Connection> {
    open_connection_for_owner(path, false)
}

fn open_connection_for_owner(path: &Path, desktop: bool) -> rusqlite::Result<Connection> {
    let mut connection = Connection::open(path)?;
    connection.busy_timeout(BUSY_TIMEOUT)?;
    connection.pragma_update(None, "foreign_keys", true)?;
    let profile_dir = path.parent().ok_or_else(|| {
        rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error {
                code: rusqlite::ErrorCode::Unknown,
                extended_code: 1,
            },
            Some(format!(
                "database path '{}' has no parent profile directory",
                path.display()
            )),
        )
    })?;
    migration::migrate_for_owner(&mut connection, profile_dir, desktop)?;
    detail_ops::preserve_cyclic_relation_profile(&connection, profile_dir)?;
    backup_ops::repair_legacy_reconciliation_subjects(&connection, profile_dir).map_err(
        |error| {
            rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_ERROR),
                Some(format!("historical plugin activity repair failed: {error}")),
            )
        },
    )?;
    // Enter WAL mode only after migration can no longer modify an unsnapshotted original.
    connection.pragma_update(None, "journal_mode", "WAL")?;
    connection.pragma_update(None, "synchronous", "NORMAL")?;
    connection.pragma_update(None, "wal_autocheckpoint", WAL_AUTOCHECKPOINT_PAGES)?;
    connection.pragma_update(None, "journal_size_limit", WAL_JOURNAL_SIZE_LIMIT_BYTES)?;
    // Recover ephemeral AI authority before final quota reconciliation on every normal
    // successful open. One timestamp makes the whole recovery transaction canonical;
    // neither recovery step emits a global event or operation receipt.
    let opened_at = Timestamp::now();
    if let Err(error) = ai_ops::validate_ai_response_authority(&connection) {
        return Err(ai_open_error("response authority validation", error));
    }
    if let Err(error) = ai_ops::expire_ai_runtime_state(&connection, opened_at) {
        return Err(ai_open_error("runtime expiration", error));
    }
    if let Err(error) = ai_ops::recompute_ai_quotas(&connection) {
        return Err(ai_open_error("quota recompute", error));
    }
    // Secret reconciliation is best-effort/diagnostic-only when the private file is dirty.
    let _ = reconcile_ai_secrets_on_open(&connection, profile_dir);
    Ok(connection)
}

fn ai_open_error(context: &str, error: RepositoryError) -> rusqlite::Error {
    rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error {
            code: rusqlite::ErrorCode::Unknown,
            extended_code: 1,
        },
        Some(format!("AI {context} failed: {error}")),
    )
}

fn reconcile_ai_secrets_on_open(
    connection: &Connection,
    profile_dir: &Path,
) -> Result<(), RepositoryError> {
    let settings = settings_ops::get_settings(connection)?;
    let referenced = junban_domain::referenced_ai_credential_ids(&settings.ai, &settings.voice);
    match AiSecretStore::load(profile_dir) {
        Ok(store) => {
            // Failure to clean unreferenced secrets is diagnostic-only: settings remain
            // the sole binding authority and cannot address orphan file entries.
            let _ = store.reconcile_unreferenced(&referenced);
            Ok(())
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(RepositoryError::Storage(error.to_string())),
    }
}

#[cfg(test)]
#[derive(Debug)]
struct Diagnostics {
    migration: i64,
    journal_mode: String,
    foreign_keys: i64,
    busy_timeout: i64,
    synchronous: i64,
    wal_autocheckpoint: i64,
    journal_size_limit: i64,
    tasks: i64,
    receipts: i64,
    activity: i64,
    events: i64,
    revision: i64,
}

#[cfg(test)]
fn read_diagnostics(connection: &Connection) -> Result<Diagnostics, RepositoryError> {
    Ok(Diagnostics {
        migration: connection
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |row| {
                row.get(0)
            })
            .map_err(|e| RepositoryError::Storage(e.to_string()))?,
        journal_mode: connection
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .map_err(|e| RepositoryError::Storage(e.to_string()))?,
        foreign_keys: connection
            .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
            .map_err(|e| RepositoryError::Storage(e.to_string()))?,
        busy_timeout: connection
            .query_row("PRAGMA busy_timeout", [], |row| row.get(0))
            .map_err(|e| RepositoryError::Storage(e.to_string()))?,
        synchronous: connection
            .query_row("PRAGMA synchronous", [], |row| row.get(0))
            .map_err(|e| RepositoryError::Storage(e.to_string()))?,
        wal_autocheckpoint: connection
            .query_row("PRAGMA wal_autocheckpoint", [], |row| row.get(0))
            .map_err(|e| RepositoryError::Storage(e.to_string()))?,
        journal_size_limit: connection
            .query_row("PRAGMA journal_size_limit", [], |row| row.get(0))
            .map_err(|e| RepositoryError::Storage(e.to_string()))?,
        tasks: table_count(connection, "tasks")?,
        receipts: table_count(connection, "operation_receipts")?,
        activity: table_count(connection, "activity")?,
        events: table_count(connection, "events")?,
        revision: connection
            .query_row(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .map_err(|e| RepositoryError::Storage(e.to_string()))?,
    })
}

#[cfg(test)]
fn table_count(connection: &Connection, table: &str) -> Result<i64, RepositoryError> {
    connection
        .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
            row.get(0)
        })
        .map_err(|e| RepositoryError::Storage(e.to_string()))
}

#[cfg(test)]
fn temp_profile() -> PathBuf {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let root = std::env::temp_dir();
    let pid = std::process::id();
    loop {
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let path = root.join(format!("junban-storage-test-{pid}-{n}"));
        match fs::create_dir(&path) {
            Ok(()) => return path,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => panic!("cannot create test profile {}: {error}", path.display()),
        }
    }
}

#[cfg(test)]
mod ai_wave1_tests;
#[cfg(test)]
mod ai_wave3a_tests;
#[cfg(test)]
mod tests;
