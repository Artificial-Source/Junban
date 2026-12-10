//! Daily automatic backups kept inside the profile.
//!
//! Each one is a complete `.junban-backup` from the normal backup path, published as
//! `<profile>/automatic-backups/automatic-YYYY-MM-DD.junban-backup`. They live outside
//! `backups/`, which holds only short-lived staging files that startup and tests expect
//! to be empty at rest.

use std::{
    cmp::Reverse,
    fs::{self, File},
    io::{self, Read, Seek},
    path::Path,
};

use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::Dir;
use jiff::{Timestamp, civil::Date};
use junban_app::StagedFile;

use crate::{
    DATABASE_FILE,
    backup_ops::{BACKUPS_DIR, read_backup_frame, temp_backup_path},
    create_owner_private_file, ensure_private_dir,
};

/// Profile subdirectory holding the automatic backups.
pub const AUTOMATIC_BACKUPS_DIR: &str = "automatic-backups";
/// How many daily backups stay on disk.
pub const AUTOMATIC_BACKUPS_KEPT: usize = 7;

/// One kept automatic backup.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AutomaticBackup {
    /// Local calendar day the backup was made for.
    pub date: Date,
    pub created_at: Timestamp,
    pub size_bytes: u64,
    /// False for a file this version of Junban cannot restore, such as one made before
    /// a database upgrade.
    pub restorable: bool,
}

fn file_name(date: Date) -> String {
    format!("automatic-{date}.junban-backup")
}

/// Only names this module writes count; anything else in the folder is left alone.
fn backup_date(name: &str) -> Option<Date> {
    let date: Date = name
        .strip_prefix("automatic-")?
        .strip_suffix(".junban-backup")?
        .parse()
        .ok()?;
    (file_name(date) == name).then_some(date)
}

/// Open the managed child itself, never its link target. All entry operations use
/// this handle, even if the name is replaced while a listing or cleanup is in flight.
fn backup_directory(profile: &Path, create: bool) -> io::Result<Option<Dir>> {
    let path = profile.join(AUTOMATIC_BACKUPS_DIR);
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::*;
        if create {
            // Windows ignores share flags on a security-only handle. Include
            // directory-read access so denying FILE_SHARE_DELETE pins its name.
            options.access_mode(FILE_LIST_DIRECTORY | READ_CONTROL | WRITE_DAC);
        }
        // Also pin the directory name for MoveFileExW's write-through publication.
        options
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE);
    }
    let directory = match options.open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound && create => {
            match crate::create_private_directory(&path) {
                Ok(()) => crate::sync_directory(profile)?,
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
            options.open(&path)?
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    crate::package_store::validate_strict_private_directory(&directory.metadata()?).map_err(
        |_| {
            io::Error::new(
                io::ErrorKind::PermissionDenied,
                "unsafe automatic backup directory",
            )
        },
    )?;
    #[cfg(windows)]
    if create {
        // Harden the validated handle, not a pathname that could now name a link.
        crate::protect_owner_only_windows(&directory, true)?;
    }
    Ok(Some(Dir::from_std_file(directory)))
}

fn regular(metadata: &cap_std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use cap_std::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return false;
        }
    }
    metadata.is_file()
}

fn entries(
    directory: &Dir,
) -> io::Result<impl Iterator<Item = io::Result<(Date, cap_std::fs::Metadata)>>> {
    Ok(directory.entries()?.filter_map(|entry| {
        let dated = || -> io::Result<Option<(Date, cap_std::fs::Metadata)>> {
            let entry = entry?;
            let Some(date) = entry.file_name().to_str().and_then(backup_date) else {
                return Ok(None);
            };
            let metadata = entry.metadata()?;
            Ok(regular(&metadata).then_some((date, metadata)))
        };
        dated().transpose()
    }))
}

fn open_entry(directory: &Dir, date: Date) -> io::Result<Option<(File, cap_std::fs::Metadata)>> {
    let name = file_name(date);
    match directory.symlink_metadata(&name) {
        Ok(metadata) if !regular(&metadata) => return Ok(None),
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    }
    let mut options = cap_std::fs::OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    #[cfg(unix)]
    {
        use cap_std::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK);
    }
    let file = directory.open_with(name, &options)?;
    let metadata = file.metadata()?;
    Ok(regular(&metadata).then(|| (file.into_std(), metadata)))
}

fn compatible(file: &mut File) -> io::Result<bool> {
    match read_backup_frame(file) {
        Ok(_) => Ok(true),
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::InvalidData | io::ErrorKind::UnexpectedEof
            ) =>
        {
            Ok(false)
        }
        Err(error) => Err(error),
    }
}

/// Whether this day's file has a compatible frame; a read failure is not a reason to replace it.
pub fn has_compatible_automatic_backup(profile: &Path, date: Date) -> io::Result<bool> {
    let Some(directory) = backup_directory(profile, false)? else {
        return Ok(false);
    };
    let Some((mut file, _)) = open_entry(&directory, date)? else {
        return Ok(false);
    };
    compatible(&mut file)
}

/// A regular entry can be replaced after enumeration. Describe the opened
/// generation; use the directory metadata only if this file can't be opened.
fn listed_entry(
    directory: &Dir,
    date: Date,
    enumerated: cap_std::fs::Metadata,
) -> io::Result<Option<AutomaticBackup>> {
    let (metadata, check) = match open_entry(directory, date) {
        Ok(Some((mut file, metadata))) => (metadata, compatible(&mut file)),
        Ok(None) => return Ok(None),
        Err(error) => (enumerated, Err(error)),
    };
    let restorable = match check {
        Ok(compatible) => compatible,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => false,
    };
    Ok(Some(AutomaticBackup {
        date,
        created_at: Timestamp::try_from(metadata.modified()?.into_std())
            .map_err(io::Error::other)?,
        size_bytes: metadata.len(),
        restorable,
    }))
}

/// The kept automatic backups, newest day first.
pub fn list_automatic_backups(profile_dir: &Path) -> io::Result<Vec<AutomaticBackup>> {
    let Some(directory) = backup_directory(profile_dir, false)? else {
        return Ok(Vec::new());
    };
    let mut backups = Vec::new();
    for entry in entries(&directory)? {
        let (date, metadata) = match entry {
            Ok(entry) => entry,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        };
        if let Some(backup) = listed_entry(&directory, date, metadata)? {
            backups.push(backup);
        }
    }
    backups.sort_unstable_by_key(|backup| Reverse(backup.date));
    Ok(backups)
}

/// Keep a finished backup as the automatic backup for `date`.
///
/// The backup appears under its final name in one rename, so a crash leaves either
/// the previous set or the complete new file, never a partial one.
pub fn keep_automatic_backup(profile_dir: &Path, backup: StagedFile, date: Date) -> io::Result<()> {
    let directory = backup_directory(profile_dir, true)?.expect("created or opened");
    #[cfg(unix)]
    {
        let staging =
            Dir::open_ambient_dir(profile_dir.join(BACKUPS_DIR), cap_std::ambient_authority())?;
        let name = backup
            .path()
            .strip_prefix(profile_dir.join(BACKUPS_DIR))
            .map_err(io::Error::other)?;
        staging.rename(name, &directory, file_name(date))?;
    }
    #[cfg(windows)]
    crate::publish_file(
        backup.path(),
        &profile_dir
            .join(AUTOMATIC_BACKUPS_DIR)
            .join(file_name(date)),
        true,
    )?;
    sync_entries(directory).map_err(crate::uncertain_durability)
}

/// Drop the oldest backups beyond [`AUTOMATIC_BACKUPS_KEPT`], after `date` was kept.
///
/// Kept apart from [`keep_automatic_backup`]: a backup that is safely on disk is a
/// success even when an old file cannot be removed, and the next day tries again.
pub fn rotate_automatic_backups(profile_dir: &Path, date: Date) -> io::Result<()> {
    let Some(mut files) = AutomaticBackupRemoval::collect(profile_dir)? else {
        return Ok(());
    };
    // Keep real history before dates made while the clock was ahead.
    files
        .dates
        .sort_unstable_by_key(|day| (*day > date, Reverse(*day)));
    files
        .remove_after(AUTOMATIC_BACKUPS_KEPT, sync_entries)
        .map(|_| ())
}

/// A set of canonical regular entries, scoped to the directory we enumerated.
pub struct AutomaticBackupRemoval {
    directory: Dir,
    dates: Vec<Date>,
}

impl AutomaticBackupRemoval {
    pub fn collect(profile: &Path) -> io::Result<Option<Self>> {
        let Some(directory) = backup_directory(profile, false)? else {
            return Ok(None);
        };
        let dates = entries(&directory)?
            .map(|entry| entry.map(|(date, _)| date))
            .collect::<io::Result<_>>()?;
        Ok(Some(Self { directory, dates }))
    }

    pub fn remove_all(self) -> io::Result<usize> {
        self.remove_after(0, sync_entries)
    }

    fn remove_after(
        self,
        kept: usize,
        sync: impl FnOnce(Dir) -> io::Result<()>,
    ) -> io::Result<usize> {
        let mut removed = 0;
        let result = self.dates.into_iter().skip(kept).try_for_each(|date| {
            self.directory.remove_file(file_name(date))?;
            removed += 1;
            Ok::<(), io::Error>(())
        });
        let noun = if removed == 1 { "backup" } else { "backups" };
        let result = result.map(|()| removed).map_err(|error| {
            io::Error::new(
                error.kind(),
                format!(
                    "removed {removed} automatic {noun} before cleanup failed: {}",
                    error.kind()
                ),
            )
        });
        if removed != 0
            && let Err(flush) = sync(self.directory)
        {
            let progress = match &result {
                Ok(_) => format!("removed {removed} automatic {noun}"),
                Err(partial) => partial.to_string(),
            };
            return Err(crate::uncertain_durability(io::Error::new(
                flush.kind(),
                format!(
                    "{progress}; backup directory flush failed: {}",
                    flush.kind()
                ),
            )));
        }
        result
    }
}

fn sync_entries(directory: Dir) -> io::Result<()> {
    #[cfg(unix)]
    directory.into_std_file().sync_all()?;
    #[cfg(not(unix))]
    drop(directory);
    Ok(())
}

/// Spare room kept beyond the copies themselves, so a nearly full disk is not filled
/// to the last byte by a backup nobody asked for.
const FREE_SPACE_MARGIN_BYTES: u64 = 64 * 1024 * 1024;

/// Refuse to start an automatic backup the disk has no room for.
///
/// While one is made, a snapshot and the finished backup exist side by side, so about
/// twice the database is needed. Retrying a backup that cannot fit would only fill the
/// disk again and make ordinary saves fail.
pub fn ensure_room_for_automatic_backup(profile_dir: &Path) -> io::Result<()> {
    let database = fs::metadata(profile_dir.join(DATABASE_FILE))?.len();
    check_room(database, fs4::available_space(profile_dir)?)
}

fn check_room(database_bytes: u64, available_bytes: u64) -> io::Result<()> {
    let needed = database_bytes
        .saturating_mul(2)
        .saturating_add(FREE_SPACE_MARGIN_BYTES);
    if available_bytes >= needed {
        return Ok(());
    }
    Err(io::Error::new(
        io::ErrorKind::StorageFull,
        "not enough free disk space for an automatic backup",
    ))
}

/// Copy only the validated frame. Probe for growth without writing its extra bytes.
fn copy_checked_frame(
    mut source: impl Read,
    mut destination: impl io::Write,
    len: u64,
) -> io::Result<()> {
    if io::copy(&mut (&mut source).take(len), &mut destination)? != len
        || source.read(&mut [0])? != 0
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "backup length changed during copy",
        ));
    }
    Ok(())
}

/// A private staged copy of the automatic backup for `date`, or `None` if there is none.
///
/// Restore consumes and deletes its input, so it works on a copy and the kept backup stays.
pub fn copy_automatic_backup_for_restore(
    profile_dir: &Path,
    date: Date,
) -> io::Result<Option<StagedFile>> {
    let Some(directory) = backup_directory(profile_dir, false)? else {
        return Ok(None);
    };
    let Some((mut source, _)) = open_entry(&directory, date)? else {
        return Ok(None);
    };
    let len = read_backup_frame(&mut source)?.len;
    source.rewind()?;
    ensure_private_dir(&profile_dir.join(BACKUPS_DIR))?;
    let path = temp_backup_path(profile_dir, "restore-upload", "junban-backup");
    let copy = create_owner_private_file(&path)?;
    let staged = StagedFile::new(path, len);
    let mut copy = copy; // Close before staged cleanup on error.
    copy_checked_frame(source, &mut copy, len)?;
    copy.sync_all()?;
    Ok(Some(staged))
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use jiff::civil::date;
    use junban_domain::{
        BACKUP_MAGIC, BACKUP_VERSION, BackupHeader, BackupManifest, sha256_bytes,
        write_backup_header,
    };

    use super::*;
    use crate::migration::CURRENT_SCHEMA_VERSION;

    struct Profile(PathBuf);

    impl Profile {
        fn new() -> Self {
            Self(crate::temp_profile())
        }

        /// A finished staged backup, as the backup path leaves it.
        fn staged(&self, contents: impl AsRef<[u8]>) -> StagedFile {
            let contents = contents.as_ref();
            ensure_private_dir(&self.0.join(BACKUPS_DIR)).unwrap();
            let path = temp_backup_path(&self.0, "download", "junban-backup");
            fs::write(&path, contents).unwrap();
            StagedFile::new(path, contents.len() as u64)
        }

        fn keep(&self, contents: impl AsRef<[u8]>, date: Date) {
            keep_automatic_backup(&self.0, self.staged(contents), date).unwrap();
            rotate_automatic_backups(&self.0, date).unwrap();
        }

        fn dates(&self) -> Vec<Date> {
            list_automatic_backups(&self.0)
                .unwrap()
                .into_iter()
                .map(|backup| backup.date)
                .collect()
        }

        fn read(&self, date: Date) -> String {
            fs::read_to_string(self.0.join(AUTOMATIC_BACKUPS_DIR).join(file_name(date))).unwrap()
        }

        fn staging_is_empty(&self) -> bool {
            fs::read_dir(self.0.join(BACKUPS_DIR))
                .unwrap()
                .next()
                .is_none()
        }
    }

    impl Drop for Profile {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn no_folder_means_no_backups() {
        let profile = Profile::new();
        assert_eq!(list_automatic_backups(&profile.0).unwrap(), Vec::new());
    }

    #[test]
    fn rotation_keeps_exactly_seven_days_and_leaves_other_files_alone() {
        let profile = Profile::new();
        let directory = profile.0.join(AUTOMATIC_BACKUPS_DIR);
        for day in 1..=10 {
            profile.keep(format!("day {day}"), date(2026, 8, day));
            assert_eq!(
                profile.dates().len(),
                usize::from(day.unsigned_abs()).min(7)
            );
            if day == 1 {
                // Files Junban did not name are never listed or rotated away.
                fs::write(directory.join("my-notes.txt"), "mine").unwrap();
                fs::write(directory.join("automatic-2026-8-1.junban-backup"), "mine").unwrap();
                fs::write(
                    directory.join("automatic-2026-08-01.junban-backup.old"),
                    "mine",
                )
                .unwrap();
            }
        }

        let kept: Vec<Date> = (4..=10).rev().map(|day| date(2026, 8, day)).collect();
        assert_eq!(profile.dates(), kept);
        assert_eq!(profile.read(date(2026, 8, 10)), "day 10");
        assert_eq!(profile.read(date(2026, 8, 4)), "day 4");
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 7 + 3);
        assert!(profile.staging_is_empty());

        let newest = &list_automatic_backups(&profile.0).unwrap()[0];
        assert_eq!(newest.size_bytes, "day 10".len() as u64);
    }

    #[test]
    fn a_second_backup_for_the_same_day_replaces_the_first() {
        let profile = Profile::new();
        let day = date(2026, 8, 1);
        profile.keep("morning", day);
        profile.keep("evening", day);
        assert_eq!(profile.dates(), [day]);
        assert_eq!(profile.read(day), "evening");
        assert!(profile.staging_is_empty());
    }

    #[test]
    fn backups_dated_ahead_of_today_rotate_before_real_history() {
        let profile = Profile::new();
        // The clock ran a year ahead for three days, then was corrected.
        for day in 1..=3 {
            profile.keep("clock was ahead", date(2027, 8, day));
        }
        for day in 1..=7 {
            profile.keep(format!("day {day}"), date(2026, 8, day));
        }
        let real: Vec<Date> = (1..=7).rev().map(|day| date(2026, 8, day)).collect();
        assert_eq!(profile.dates(), real);
    }

    #[tokio::test]
    async fn only_exactly_framed_copies_are_offered_and_staged_for_restore() {
        use junban_app::Repository;
        let profile = Profile::new();
        let owner = crate::ProfileOwner::open(&profile.0).unwrap();
        let repo = owner.repository();
        let day = date(2026, 8, 1);
        let backup = repo.create_backup().await.unwrap();
        let len = backup.len();
        keep_automatic_backup(&profile.0, backup, day).unwrap();
        let copy = copy_automatic_backup_for_restore(&profile.0, day)
            .unwrap()
            .unwrap();
        assert_eq!(copy.len(), len);
        assert_eq!(copy.path().parent().unwrap(), profile.0.join(BACKUPS_DIR));
        drop(repo.prepare_restore(copy).await.unwrap());
        assert!(has_compatible_automatic_backup(&profile.0, day).unwrap());
        let path = profile.0.join(AUTOMATIC_BACKUPS_DIR).join(file_name(day));
        let file = fs::OpenOptions::new().write(true).open(path).unwrap();
        for changed in [len + 1, len - 1] {
            file.set_len(changed).unwrap();
            assert!(!list_automatic_backups(&profile.0).unwrap()[0].restorable);
            assert!(!has_compatible_automatic_backup(&profile.0, day).unwrap());
            assert!(copy_automatic_backup_for_restore(&profile.0, day).is_err());
            assert!(profile.staging_is_empty());
        }
    }

    #[test]
    fn listing_reports_the_opened_generation_or_skips_a_disappeared_entry() {
        let profile = Profile::new();
        let day = date(2026, 8, 1);
        profile.keep("partial", day);
        let path = profile.0.join(AUTOMATIC_BACKUPS_DIR).join(file_name(day));
        fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_600_000_000))
            .unwrap();
        let directory = backup_directory(&profile.0, false).unwrap().unwrap();
        let (_, old) = entries(&directory).unwrap().next().unwrap().unwrap();
        // Publication and rotation may happen between enumeration and inspection.
        profile.keep(framed(CURRENT_SCHEMA_VERSION), day);
        let current = fs::metadata(&path).unwrap();
        let item = listed_entry(&directory, day, old.clone()).unwrap().unwrap();
        assert!(item.restorable);
        assert_eq!(item.size_bytes, current.len());
        assert_eq!(
            item.created_at,
            Timestamp::try_from(current.modified().unwrap()).unwrap()
        );
        fs::remove_file(path).unwrap();
        assert!(listed_entry(&directory, day, old).unwrap().is_none());
    }

    #[test]
    fn a_file_that_grows_during_restore_copy_is_rejected_without_staging_its_tail() {
        struct GrowingFile {
            source: File,
            append: Option<File>,
        }
        impl Read for GrowingFile {
            fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
                let count = self.source.read(buffer)?;
                if let Some(mut append) = self.append.take() {
                    io::Write::write_all(&mut append, b"extra bytes")?;
                }
                Ok(count)
            }
        }
        let profile = Profile::new();
        let bytes = framed(CURRENT_SCHEMA_VERSION);
        let staged = profile.staged(&bytes);
        let mut source = File::open(staged.path()).unwrap();
        let len = read_backup_frame(&mut source).unwrap().len;
        source.rewind().unwrap();
        let append = Some(
            fs::OpenOptions::new()
                .append(true)
                .open(staged.path())
                .unwrap(),
        );
        let mut destination = Vec::new();
        let error =
            copy_checked_frame(GrowingFile { source, append }, &mut destination, len).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert_eq!(
            destination, bytes,
            "extra source bytes must never be staged"
        );
    }

    #[cfg(windows)]
    #[test]
    fn publication_pins_the_directory_name_until_its_handle_closes() {
        use windows_sys::Win32::Foundation::ERROR_SHARING_VIOLATION;
        let profile = Profile::new();
        let original = profile.0.join(AUTOMATIC_BACKUPS_DIR);
        let moved = profile.0.join("moved");
        let directory = backup_directory(&profile.0, true).unwrap().unwrap();
        assert_eq!(
            fs::rename(&original, &moved).unwrap_err().raw_os_error(),
            Some(ERROR_SHARING_VIOLATION.cast_signed())
        );
        drop(directory);
        fs::rename(&original, &moved).unwrap();
        assert!(moved.is_dir());
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_backup_folder_is_refused_without_changing_its_target() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let profile = Profile::new();
        let outside = Profile::new();
        let day = date(2026, 8, 1);
        let sentinel = outside.0.join(file_name(day));
        fs::write(&sentinel, b"keep me").unwrap();
        let mode = outside.0.metadata().unwrap().permissions().mode();
        symlink(&outside.0, profile.0.join(AUTOMATIC_BACKUPS_DIR)).unwrap();
        assert!(list_automatic_backups(&profile.0).is_err());
        assert!(copy_automatic_backup_for_restore(&profile.0, day).is_err());
        assert!(keep_automatic_backup(&profile.0, profile.staged("replacement"), day).is_err());
        assert!(rotate_automatic_backups(&profile.0, day).is_err());
        assert!(AutomaticBackupRemoval::collect(&profile.0).is_err());
        assert_eq!(outside.0.metadata().unwrap().permissions().mode(), mode);
        assert_eq!(fs::read(sentinel).unwrap(), b"keep me");
    }

    #[cfg(unix)]
    #[test]
    fn a_link_named_like_a_backup_is_never_listed_or_restored() {
        let profile = Profile::new();
        let day = date(2026, 8, 1);
        let directory = profile.0.join(AUTOMATIC_BACKUPS_DIR);
        ensure_private_dir(&directory).unwrap();
        let outside = profile.0.join("outside.txt");
        fs::write(&outside, "not a backup").unwrap();
        std::os::unix::fs::symlink(&outside, directory.join(file_name(day))).unwrap();

        assert!(profile.dates().is_empty());
        assert!(
            copy_automatic_backup_for_restore(&profile.0, day)
                .unwrap()
                .is_none()
        );
    }

    /// A framed backup file as far as its header and manifest go, for a database layout.
    fn framed(schema_version: i64) -> Vec<u8> {
        let manifest = serde_json::to_vec(&BackupManifest {
            artifact_version: BACKUP_VERSION,
            schema_version,
            created_at: "2026-08-01T00:00:00Z".into(),
            payload_sha256: "0".repeat(64),
            task_count: 0,
            project_count: 0,
            tag_count: 0,
            event_count: 0,
            revision: 0,
        })
        .unwrap();
        let mut bytes = Vec::new();
        write_backup_header(
            &BackupHeader {
                magic: *BACKUP_MAGIC,
                version: BACKUP_VERSION,
                manifest_len: manifest.len() as u32,
                manifest_sha256: sha256_bytes(&manifest),
                payload_len: 1,
            },
            &mut bytes,
        )
        .unwrap();
        bytes.extend_from_slice(&manifest);
        bytes.push(0);
        bytes
    }

    #[test]
    fn a_backup_from_another_database_version_is_listed_as_not_restorable() {
        let profile = Profile::new();
        profile.keep(framed(CURRENT_SCHEMA_VERSION - 1), date(2026, 8, 2));
        profile.keep("not a backup at all", date(2026, 8, 1));

        let restorable: Vec<(Date, bool)> = list_automatic_backups(&profile.0)
            .unwrap()
            .into_iter()
            .map(|backup| (backup.date, backup.restorable))
            .collect();
        assert_eq!(
            restorable,
            [(date(2026, 8, 2), false), (date(2026, 8, 1), false),]
        );
    }

    fn delete_all(profile: &Path) -> io::Result<usize> {
        AutomaticBackupRemoval::collect(profile)?.map_or(Ok(0), AutomaticBackupRemoval::remove_all)
    }

    #[test]
    fn deleting_removes_the_backups_and_nothing_else() {
        let profile = Profile::new();
        let directory = profile.0.join(AUTOMATIC_BACKUPS_DIR);
        profile.keep("one", date(2026, 8, 1));
        profile.keep("two", date(2026, 8, 2));
        fs::write(directory.join("my-notes.txt"), "mine").unwrap();

        assert_eq!(delete_all(&profile.0).unwrap(), 2);
        assert!(profile.dates().is_empty());
        assert_eq!(
            fs::read_to_string(directory.join("my-notes.txt")).unwrap(),
            "mine"
        );
        // Nothing to delete is not an error, with or without the folder.
        assert_eq!(delete_all(&profile.0).unwrap(), 0);
        assert_eq!(delete_all(&Profile::new().0).unwrap(), 0);
    }

    #[test]
    fn cleanup_flushes_successful_unlinks_even_on_partial_failure_and_reports_both_results() {
        for partial in [false, true] {
            let profile = Profile::new();
            let first = date(2026, 8, 1);
            let second = date(2026, 8, 2);
            profile.keep("first", first);
            profile.keep("second", second);
            let mut files = AutomaticBackupRemoval::collect(&profile.0)
                .unwrap()
                .unwrap();
            files.dates.sort_unstable();
            let changed = profile
                .0
                .join(AUTOMATIC_BACKUPS_DIR)
                .join(file_name(second));
            if partial {
                fs::remove_file(&changed).unwrap();
                fs::create_dir(&changed).unwrap();
            }
            let error = files
                .remove_after(0, |directory| {
                    assert_eq!(
                        directory
                            .symlink_metadata(file_name(first))
                            .unwrap_err()
                            .kind(),
                        io::ErrorKind::NotFound
                    );
                    assert_eq!(changed.is_dir(), partial);
                    assert!(entries(&directory)?.next().is_none());
                    Err(io::Error::from(io::ErrorKind::StorageFull))
                })
                .unwrap_err();
            assert!(crate::durability_uncertain(&error));
            let message = error.to_string();
            let progress = if partial {
                "removed 1 automatic backup before cleanup failed"
            } else {
                "removed 2 automatic backups"
            };
            assert!(message.contains(progress), "{message}");
            assert!(
                message.contains("backup directory flush failed"),
                "{message}"
            );
            assert_eq!(error.kind(), io::ErrorKind::StorageFull);
        }
    }

    #[test]
    fn a_backup_is_refused_when_the_disk_cannot_hold_two_copies() {
        let mib = 1024 * 1024;
        let refused = check_room(200 * mib, 400 * mib).unwrap_err();
        assert_eq!(refused.kind(), io::ErrorKind::StorageFull);
        assert!(check_room(200 * mib, 400 * mib + FREE_SPACE_MARGIN_BYTES).is_ok());
        assert!(check_room(0, FREE_SPACE_MARGIN_BYTES).is_ok());
    }

    #[test]
    fn a_profile_with_a_database_and_room_may_back_up() {
        let profile = Profile::new();
        fs::write(profile.0.join(DATABASE_FILE), "small database").unwrap();
        ensure_room_for_automatic_backup(&profile.0).unwrap();
    }

    #[test]
    fn a_failed_cleanup_does_not_undo_a_kept_backup() {
        let profile = Profile::new();
        for day in 1..=8 {
            keep_automatic_backup(&profile.0, profile.staged("x"), date(2026, 8, day)).unwrap();
        }
        // Without rotation every day is still there: keeping never removes anything.
        assert_eq!(profile.dates().len(), 8);
        rotate_automatic_backups(&profile.0, date(2026, 8, 8)).unwrap();
        assert_eq!(profile.dates().len(), AUTOMATIC_BACKUPS_KEPT);
    }
}
