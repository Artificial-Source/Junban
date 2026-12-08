//! Daily automatic backups made by a hosted owner (the web server or the desktop app).
//!
//! Each local day gets one complete backup, made by the same code as a downloaded
//! backup and kept by `junban_storage`. The first check runs shortly after start, so a
//! day missed while Junban was closed is caught up; later checks follow local midnight.
//! A backup never starts while a user's backup, export, check or restore owns the
//! staging area, and the scheduler ends once a restore begins, because this runtime
//! never resumes after one.

use std::{error::Error, sync::Mutex, time::Duration};

use jiff::{Timestamp, ZonedDateTime, civil::Date};
use junban_storage::{keep_automatic_backup, list_automatic_backups};
use tokio::{
    sync::{Mutex as AsyncMutex, MutexGuard, Notify},
    task::JoinHandle,
};
use tokio_util::sync::CancellationToken;

use crate::{ServerState, diagnostics::DiagnosticSeverity};

/// Let startup and the first screen load before a backup occupies the database worker.
const STARTUP_DELAY: Duration = Duration::from_secs(60);
/// Longest sleep toward the next day. The timer does not count time the computer
/// sleeps, and the clock or time zone can change, so the date is checked again.
const NEW_DAY_RECHECK: Duration = Duration::from_secs(10 * 60);
/// Another transfer is short; try again soon after it.
const BUSY_RETRY: Duration = Duration::from_secs(60);
/// A failure is tried again later, and at the next start because today's file is missing.
const FAILURE_RETRY: Duration = Duration::from_secs(60 * 60);

/// State shared by the scheduler, the Settings control and user transfers.
#[derive(Default)]
pub(crate) struct AutomaticBackups {
    /// Held for a whole automatic backup. A user transfer waits for it instead of
    /// being refused because of a backup the user did not start.
    running: AsyncMutex<()>,
    setting_changed: Notify,
    last_failure: Mutex<Option<Timestamp>>,
}

impl AutomaticBackups {
    /// Wait for a running automatic backup, then keep the next one from starting
    /// while the guard is held.
    pub(crate) async fn hold(&self) -> MutexGuard<'_, ()> {
        self.running.lock().await
    }

    /// Wake the scheduler to apply a changed setting.
    pub(crate) fn setting_changed(&self) {
        // One consumer; a stored permit covers a change made while a backup runs.
        self.setting_changed.notify_one();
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

pub(crate) fn start(state: ServerState, stop: CancellationToken) -> Participant {
    let joined = tokio::spawn(run(state, stop.clone()));
    Participant { stop, joined }
}

async fn run(state: ServerState, stop: CancellationToken) {
    let mut schedule = Schedule::default();
    let mut wait = Some(STARTUP_DELAY);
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
            () = state.automatic_backups.setting_changed.notified() => {}
            () = timer => {}
        }
        // A started backup is not cancelled: shutdown waits for it, so nothing is
        // written into the profile after its lock is released.
        let now = ZonedDateTime::now();
        wait = match schedule.step(&state, now.date()).await {
            Step::Stopped => return,
            Step::Disabled => None,
            Step::AlreadyKept | Step::Current | Step::Created => Some(until_next_day(&now)),
            Step::Busy => Some(BUSY_RETRY),
            Step::Failed => Some(FAILURE_RETRY),
        };
    }
}

/// How long to sleep before looking for a new local day.
fn until_next_day(now: &ZonedDateTime) -> Duration {
    now.tomorrow()
        .and_then(|tomorrow| tomorrow.start_of_day())
        .ok()
        .and_then(|midnight| Duration::try_from(now.duration_until(&midnight)).ok())
        .map_or(NEW_DAY_RECHECK, |delay| delay.min(NEW_DAY_RECHECK))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Step {
    /// This runtime already kept today's backup; nothing was touched.
    AlreadyKept,
    /// Today's backup was already on disk, from an earlier start.
    Current,
    Created,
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
}

impl Schedule {
    pub(crate) async fn step(&mut self, state: &ServerState, today: Date) -> Step {
        // Most wakes only compare dates, without touching the disk or database.
        if self.kept_for == Some(today) {
            return Step::AlreadyKept;
        }
        let step = back_up(state, today).await;
        if matches!(step, Step::Current | Step::Created) {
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
    match state.service.get_settings().await {
        Ok(settings) if !settings.automatic_backups => return Step::Disabled,
        Ok(_) => {}
        Err(error) => return failed(state, &error),
    }
    // Dropped in reverse order: the staging permit is free before waiting transfers wake.
    let _running = state.automatic_backups.hold().await;
    let Some(_staging) = state.try_acquire_staged_artifact() else {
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
    if kept.iter().any(|backup| backup.date == today) {
        return Ok(Step::Current);
    }
    let backup = state.service.create_backup().await?;
    let profile_dir = state.profile_dir.clone();
    tokio::task::spawn_blocking(move || keep_automatic_backup(&profile_dir, backup, today))
        .await??;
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
        assert_eq!(until_next_day(&at(23, 59, 30)), Duration::from_secs(30));
        assert_eq!(until_next_day(&at(9, 0, 0)), NEW_DAY_RECHECK);
    }
}
