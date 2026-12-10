//! Daily automatic backups made by a hosted owner (the web server or the desktop app).
//!
//! Each local day gets one complete backup, made by the same code as a downloaded
//! backup and kept by `junban_storage`. The first check runs shortly after start, so a
//! day missed while Junban was closed is caught up; later checks follow local midnight.
//! A backup never starts while a user's backup, export, check or restore owns the
//! staging area, and the scheduler ends once a restore begins, because this runtime
//! never resumes after one.

use std::{error::Error, io, sync::Mutex, time::Duration};

use jiff::{Timestamp, ZonedDateTime, civil::Date};
use junban_storage::{
    ensure_room_for_automatic_backup, keep_automatic_backup, list_automatic_backups,
    rotate_automatic_backups,
};
use tokio::{
    sync::{Mutex as AsyncMutex, MutexGuard},
    task::JoinHandle,
};
use tokio_util::sync::CancellationToken;

use crate::{ServerState, diagnostics::DiagnosticSeverity};

/// How long the scheduler waits in each situation.
#[derive(Clone, Copy)]
pub(crate) struct Timing {
    /// Let startup and the first screen load before a backup occupies the database worker.
    startup: Duration,
    /// Longest sleep toward the next day. The timer does not count time the computer
    /// sleeps, and the clock or time zone can change, so the date is checked again.
    new_day_recheck: Duration,
    /// Another transfer is short; try again soon after it.
    busy_retry: Duration,
    /// Each retry is a full integrity check and copy, so a failure that keeps happening
    /// waits long between tries. The next start also tries, since today's file is missing.
    failure_retry: Duration,
}

impl Timing {
    pub(crate) const PRODUCTION: Self = Self {
        startup: Duration::from_secs(60),
        new_day_recheck: Duration::from_secs(10 * 60),
        busy_retry: Duration::from_secs(60),
        failure_retry: Duration::from_secs(6 * 60 * 60),
    };

    /// Short waits, so a test can watch the loop run.
    #[cfg(test)]
    pub(crate) const QUICK: Self = Self {
        startup: Duration::ZERO,
        new_day_recheck: Duration::from_millis(20),
        busy_retry: Duration::from_millis(20),
        failure_retry: Duration::from_millis(20),
    };
}

/// Another transfer that keeps the staging area busy this long is reported, because
/// backups would otherwise be postponed with nobody told.
const BLOCKED_REPORT_AFTER: Duration = Duration::from_secs(24 * 60 * 60);

/// State shared by the scheduler, the Settings control and user transfers.
pub(crate) struct AutomaticBackups {
    /// Held for a whole automatic backup. A user transfer waits for it instead of
    /// being refused because of a backup the user did not start.
    running: AsyncMutex<()>,
    pub(crate) repository: junban_storage::SqliteRepository,
    last_failure: Mutex<Option<Timestamp>>,
    #[cfg(test)]
    pub(crate) contended: tokio::sync::Notify,
    #[cfg(test)]
    pub(crate) steps: tokio::sync::watch::Sender<Option<Step>>,
    #[cfg(test)]
    pub(crate) clock: Mutex<Option<ZonedDateTime>>,
}

impl AutomaticBackups {
    pub(crate) fn new(repository: junban_storage::SqliteRepository) -> Self {
        Self {
            running: AsyncMutex::default(),
            repository,
            last_failure: Mutex::default(),
            #[cfg(test)]
            contended: Default::default(),
            #[cfg(test)]
            steps: Default::default(),
            #[cfg(test)]
            clock: Default::default(),
        }
    }

    pub(crate) fn now(&self) -> ZonedDateTime {
        #[cfg(test)]
        if let Some(now) = self.clock.lock().unwrap().as_ref() {
            return now.clone();
        }
        ZonedDateTime::now()
    }

    /// Wait for a running automatic backup, then keep the next one from starting
    /// while the guard is held.
    pub(crate) async fn hold(&self) -> MutexGuard<'_, ()> {
        #[cfg(test)]
        if self.running.try_lock().is_err() {
            self.contended.notify_one();
        }
        self.running.lock().await
    }

    /// When the latest attempt failed, while none has succeeded since.
    pub(crate) fn last_failure(&self) -> Option<Timestamp> {
        *self
            .last_failure
            .lock()
            .expect("automatic backup state poisoned")
    }

    fn set_last_failure(&self, failure: Option<Timestamp>) {
        *self
            .last_failure
            .lock()
            .expect("automatic backup state poisoned") = failure;
    }
}

pub(crate) struct Participant {
    stop: CancellationToken,
    joined: JoinHandle<()>,
}

impl Participant {
    pub(crate) async fn stop(self) {
        self.stop.cancel();
        if let Err(error) = self.joined.await {
            tracing::error!(%error, "automatic backup scheduler failed");
        }
    }
}

pub(crate) fn start(state: ServerState, stop: CancellationToken, timing: Timing) -> Participant {
    let changes = state
        .automatic_backups
        .repository
        .automatic_backup_changes();
    let joined = tokio::spawn(run(state, stop.clone(), timing, changes));
    Participant { stop, joined }
}

async fn run(
    state: ServerState,
    stop: CancellationToken,
    timing: Timing,
    mut changes: tokio::sync::watch::Receiver<()>,
) {
    let mut schedule = Schedule::default();
    let mut wait = Some(timing.startup);
    loop {
        let timer = async {
            match wait {
                Some(delay) => tokio::time::sleep(delay).await,
                // Turned off: nothing to do until the setting changes.
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            biased;
            () = stop.cancelled() => return,
            Ok(()) = changes.changed() => {
                schedule.kept_for = None;
            }
            () = timer => {}
        }
        // A started backup is not cancelled: shutdown waits for it, so nothing is
        // written into the profile after its lock is released.
        let now = state.automatic_backups.now();
        let step = schedule.step(&state, now.date(), now.timestamp()).await;
        #[cfg(test)]
        if step != Step::AlreadyKept {
            state.automatic_backups.steps.send_replace(Some(step));
        }
        wait = match step {
            Step::Stopped => return,
            Step::Disabled => None,
            Step::AlreadyKept | Step::Current | Step::Created | Step::Skipped => {
                Some(until_next_day(&now, timing.new_day_recheck))
            }
            Step::Busy => Some(timing.busy_retry),
            Step::Failed => Some(timing.failure_retry),
        };
    }
}

/// How long to sleep before looking for a new local day.
fn until_next_day(now: &ZonedDateTime, recheck: Duration) -> Duration {
    now.tomorrow()
        .and_then(|tomorrow| tomorrow.start_of_day())
        .ok()
        .and_then(|midnight| Duration::try_from(now.duration_until(&midnight)).ok())
        .map_or(recheck, |delay| delay.min(recheck))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Step {
    /// This runtime already kept today's backup; nothing was touched.
    AlreadyKept,
    /// Today's backup was already on disk, from an earlier start.
    Current,
    Created,
    /// The owner explicitly deleted backups on this day.
    Skipped,
    Disabled,
    /// Another transfer owns the staging area.
    Busy,
    Failed,
    /// A restore has begun; this runtime will not resume.
    Stopped,
}

/// Remembers the day this runtime already kept, so most wakes stay off the disk.
#[derive(Default)]
pub(crate) struct Schedule {
    kept_for: Option<Date>,
    /// Since when each attempt has found the staging area taken.
    blocked_since: Option<Timestamp>,
}

impl Schedule {
    pub(crate) async fn step(&mut self, state: &ServerState, today: Date, now: Timestamp) -> Step {
        // Most wakes only compare dates, without touching the disk or database.
        if self.kept_for == Some(today) {
            return Step::AlreadyKept;
        }
        let mut step = back_up(state, today).await;
        if step == Step::Busy {
            let since = *self.blocked_since.get_or_insert(now);
            if now.duration_since(since).unsigned_abs() >= BLOCKED_REPORT_AFTER {
                self.blocked_since = None;
                let error = io::Error::other("another transfer has kept the backup from starting");
                step = failed(state, &error);
            }
        } else {
            self.blocked_since = None;
        }
        if matches!(step, Step::Current | Step::Created | Step::Skipped) {
            self.kept_for = Some(today);
        }
        step
    }
}

async fn back_up(state: &ServerState, today: Date) -> Step {
    // The admission keeps a restore from cutting over during the backup.
    let Some(_admission) = state.maintenance().try_admit() else {
        return Step::Stopped;
    };
    // Take the transfer lease before reading the delete decision. A deletion
    // must not finish between a stale policy read and the start of a backup.
    let _running = state.automatic_backups.hold().await;
    let staging = state.try_acquire_staged_artifact();
    match state
        .automatic_backups
        .repository
        .automatic_backup_policy(today)
        .await
    {
        Ok((false, _)) => return Step::Disabled,
        Ok((true, Some(day))) if day == today => return Step::Skipped,
        Ok(_) => {}
        Err(error) => return failed(state, &error),
    }
    let Some(_staging) = staging else {
        return Step::Busy;
    };
    match create_unless_current(state, today).await {
        Ok(step) => {
            state.automatic_backups.set_last_failure(None);
            if step == Step::Created {
                tracing::info!(%today, "automatic backup kept");
            }
            step
        }
        Err(error) => failed(state, error.as_ref()),
    }
}

async fn create_unless_current(
    state: &ServerState,
    today: Date,
) -> Result<Step, Box<dyn Error + Send + Sync>> {
    let profile_dir = state.profile_dir.clone();
    let kept = tokio::task::spawn_blocking(move || list_automatic_backups(&profile_dir)).await??;
    // A file from before a database upgrade can't be restored, so it doesn't count.
    if kept
        .iter()
        .any(|backup| backup.date == today && backup.restorable)
    {
        return Ok(Step::Current);
    }
    let profile_dir = state.profile_dir.clone();
    tokio::task::spawn_blocking(move || ensure_room_for_automatic_backup(&profile_dir)).await??;
    let backup = state.service.create_backup().await?;
    let profile_dir = state.profile_dir.clone();
    let rotated = tokio::task::spawn_blocking(move || {
        keep_automatic_backup(&profile_dir, backup, today)?;
        // The backup is safe on disk; an old file that can't be removed is only logged.
        Ok::<_, io::Error>(rotate_automatic_backups(&profile_dir, today))
    })
    .await??;
    if let Err(error) = rotated {
        tracing::warn!(%error, "old automatic backups could not be removed");
        state.log_diagnostic(
            DiagnosticSeverity::Warning,
            "automatic_backup_cleanup_failed",
            None,
            &format!("An old automatic backup could not be removed: {error}"),
        );
    }
    Ok(Step::Created)
}

fn failed(state: &ServerState, error: &(dyn Error + 'static)) -> Step {
    state
        .automatic_backups
        .set_last_failure(Some(Timestamp::now()));
    tracing::warn!(%error, "automatic backup failed");
    state.log_diagnostic(
        DiagnosticSeverity::Warning,
        "automatic_backup_failed",
        None,
        &format!("Automatic backup failed and will be retried: {error}"),
    );
    Step::Failed
}

#[cfg(test)]
mod tests {
    use jiff::{civil::date, tz::TimeZone};

    use super::*;

    #[test]
    fn the_scheduler_wakes_at_local_midnight_but_rechecks_the_date_meanwhile() {
        let at = |hour, minute, second| {
            date(2026, 8, 1)
                .at(hour, minute, second, 0)
                .to_zoned_datetime(TimeZone::UTC)
                .unwrap()
        };
        let recheck = Timing::PRODUCTION.new_day_recheck;
        assert_eq!(
            until_next_day(&at(23, 59, 30), recheck),
            Duration::from_secs(30)
        );
        assert_eq!(until_next_day(&at(9, 0, 0), recheck), recheck);
    }
}
