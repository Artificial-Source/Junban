//! Daily automatic backups kept inside the profile.
//!
//! Each one is a complete `.junban-backup` from the normal backup path, published as
//! `<profile>/automatic-backups/automatic-YYYY-MM-DD.junban-backup`. They live outside
//! `backups/`, which holds only short-lived staging files that startup and tests expect
//! to be empty at rest.

use std::{
    cmp::Reverse,
    fs::{self, File},
    io,
    path::Path,
};

use jiff::{Timestamp, civil::Date};
use junban_app::StagedFile;

use crate::{
    DATABASE_FILE,
    backup_ops::{BACKUPS_DIR, is_restorable_backup, temp_backup_path},
    create_owner_private_file, ensure_private_dir, publish_private_artifact,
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

/// The kept automatic backups, newest day first.
pub fn list_automatic_backups(profile_dir: &Path) -> io::Result<Vec<AutomaticBackup>> {
    let entries = match fs::read_dir(profile_dir.join(AUTOMATIC_BACKUPS_DIR)) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut backups = Vec::new();
    for entry in entries {
        let entry = entry?;
        let Some(date) = entry.file_name().to_str().and_then(backup_date) else {
            continue;
        };
        // Entry metadata does not follow links, so a link is never listed or restored.
        let metadata = entry.metadata()?;
        if !metadata.is_file() {
            continue;
        }
        backups.push(AutomaticBackup {
            date,
            created_at: Timestamp::try_from(metadata.modified()?).map_err(io::Error::other)?,
            size_bytes: metadata.len(),
            restorable: is_restorable_backup(&entry.path()),
        });
    }
    backups.sort_unstable_by_key(|backup| Reverse(backup.date));
    Ok(backups)
}

/// Keep a finished backup as the automatic backup for `date`.
///
/// The backup appears under its final name in one rename, so a crash leaves either
/// the previous set or the complete new file, never a partial one.
pub fn keep_automatic_backup(profile_dir: &Path, backup: StagedFile, date: Date) -> io::Result<()> {
    let directory = profile_dir.join(AUTOMATIC_BACKUPS_DIR);
    ensure_private_dir(&directory)?;
    publish_private_artifact(backup.path(), &directory.join(file_name(date)), true)
}

/// Drop the oldest backups beyond [`AUTOMATIC_BACKUPS_KEPT`], after `date` was kept.
///
/// Kept apart from [`keep_automatic_backup`]: a backup that is safely on disk is a
/// success even when an old file cannot be removed, and the next day tries again.
pub fn rotate_automatic_backups(profile_dir: &Path, date: Date) -> io::Result<()> {
    let directory = profile_dir.join(AUTOMATIC_BACKUPS_DIR);
    let mut backups = list_automatic_backups(profile_dir)?;
    // A backup dated after this one was made while the clock was wrong. Those go
    // first, so a clock that was briefly ahead cannot crowd out real history.
    backups.sort_by_key(|backup| (backup.date > date, Reverse(backup.date)));
    for old in backups.iter().skip(AUTOMATIC_BACKUPS_KEPT) {
        fs::remove_file(directory.join(file_name(old.date)))?;
    }
    Ok(())
}

/// Delete every automatic backup Junban made, returning how many files were removed.
/// Other files in the folder are left alone.
pub fn delete_automatic_backups(profile_dir: &Path) -> io::Result<usize> {
    let directory = profile_dir.join(AUTOMATIC_BACKUPS_DIR);
    let backups = list_automatic_backups(profile_dir)?;
    for backup in &backups {
        fs::remove_file(directory.join(file_name(backup.date)))?;
    }
    Ok(backups.len())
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

/// A private staged copy of the automatic backup for `date`, or `None` if there is none.
///
/// Restore consumes and deletes its input, so it works on a copy and the kept backup stays.
pub fn copy_automatic_backup_for_restore(
    profile_dir: &Path,
    date: Date,
) -> io::Result<Option<StagedFile>> {
    let kept = profile_dir
        .join(AUTOMATIC_BACKUPS_DIR)
        .join(file_name(date));
    match fs::symlink_metadata(&kept) {
        Ok(metadata) if metadata.is_file() => {}
        Ok(_) => return Ok(None),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    }
    let mut source = File::open(&kept)?;
    ensure_private_dir(&profile_dir.join(BACKUPS_DIR))?;
    let path = temp_backup_path(profile_dir, "restore-upload", "junban-backup");
    let mut copy = create_owner_private_file(&path)?;
    let copied = io::copy(&mut source, &mut copy).and_then(|len| {
        copy.sync_all()?;
        Ok(len)
    });
    // Close before any cleanup; Windows cannot remove an open file.
    drop(copy);
    match copied {
        Ok(len) => Ok(Some(StagedFile::new(path, len))),
        Err(error) => {
            let _ = fs::remove_file(&path);
            Err(error)
        }
    }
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

    #[test]
    fn restore_gets_a_copy_and_the_kept_backup_stays() {
        let profile = Profile::new();
        let day = date(2026, 8, 1);
        profile.keep("kept backup", day);

        let copy = copy_automatic_backup_for_restore(&profile.0, day)
            .unwrap()
            .expect("a backup exists for that day");
        assert_eq!(copy.len(), "kept backup".len() as u64);
        assert_eq!(fs::read_to_string(copy.path()).unwrap(), "kept backup");
        assert_eq!(copy.path().parent().unwrap(), profile.0.join(BACKUPS_DIR));
        drop(copy);

        assert!(profile.staging_is_empty());
        assert_eq!(profile.read(day), "kept backup");
        assert!(
            copy_automatic_backup_for_restore(&profile.0, date(2026, 8, 2))
                .unwrap()
                .is_none()
        );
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
        profile.keep(framed(CURRENT_SCHEMA_VERSION), date(2026, 8, 3));
        profile.keep(framed(CURRENT_SCHEMA_VERSION - 1), date(2026, 8, 2));
        profile.keep("not a backup at all", date(2026, 8, 1));

        let restorable: Vec<(Date, bool)> = list_automatic_backups(&profile.0)
            .unwrap()
            .into_iter()
            .map(|backup| (backup.date, backup.restorable))
            .collect();
        assert_eq!(
            restorable,
            [
                (date(2026, 8, 3), true),
                (date(2026, 8, 2), false),
                (date(2026, 8, 1), false),
            ]
        );
    }

    #[test]
    fn deleting_removes_the_backups_and_nothing_else() {
        let profile = Profile::new();
        let directory = profile.0.join(AUTOMATIC_BACKUPS_DIR);
        profile.keep("one", date(2026, 8, 1));
        profile.keep("two", date(2026, 8, 2));
        fs::write(directory.join("my-notes.txt"), "mine").unwrap();

        assert_eq!(delete_automatic_backups(&profile.0).unwrap(), 2);
        assert!(profile.dates().is_empty());
        assert_eq!(
            fs::read_to_string(directory.join("my-notes.txt")).unwrap(),
            "mine"
        );
        // Nothing to delete is not an error, with or without the folder.
        assert_eq!(delete_automatic_backups(&profile.0).unwrap(), 0);
        assert_eq!(delete_automatic_backups(&Profile::new().0).unwrap(), 0);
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
