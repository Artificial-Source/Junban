//! Optional platform participant. The server owns its lifetime, but never links a notification backend.
use crate::ServerState;
use jiff::Timestamp;
use junban_app::AppError;
use junban_domain::{
    ClaimedReminder, ReminderChannel, ReminderDeliveryLease, ReminderFenceTerm, TaskStatus,
    reminder_failure_backoff,
};
use std::{io, time::Duration};
use tokio::{
    task::{JoinError, JoinHandle},
    time::{Instant, sleep_until},
};
use tokio_util::sync::CancellationToken;

const RENEW_INTERVAL: Duration = Duration::from_secs(30);

#[derive(Debug)]
pub(crate) enum NativeAvailability {
    Absent,
    Ready,
    Delivering(ReminderFenceTerm),
    Saturated(Instant),
    Unavailable(Instant),
}

impl NativeAvailability {
    pub(crate) fn has_priority(&self) -> bool {
        matches!(self, Self::Ready | Self::Delivering(_) | Self::Saturated(_))
    }
}

/// Called serially on the blocking pool. Success means the backend accepted the
/// notification. The presenter retains any platform handles until expiry/stop.
pub trait NativeReminderPresenter: Send + 'static {
    fn present(&mut self, title: &str) -> io::Result<()>;
}

pub(crate) struct Participant {
    stop: CancellationToken,
    joined: JoinHandle<()>,
}
impl Participant {
    pub async fn stop(self) {
        self.stop.cancel();
        if let Err(error) = self.joined.await {
            tracing::error!(%error, "native reminder participant failed");
        }
    }
}

pub(crate) fn start(
    state: ServerState,
    presenter: Box<dyn NativeReminderPresenter>,
    stop: CancellationToken,
) -> Participant {
    // Registration happens before the owner starts serving requests.
    let mut availability = state
        .reminder_wakes
        .native
        .try_lock()
        .expect("starting owner");
    assert!(matches!(*availability, NativeAvailability::Absent));
    *availability = NativeAvailability::Ready;
    drop(availability);
    let joined = tokio::spawn(run(state, presenter, stop.clone()));
    Participant { stop, joined }
}

async fn run(
    state: ServerState,
    presenter: Box<dyn NativeReminderPresenter>,
    stop: CancellationToken,
) {
    let mut presenter = Some(presenter);
    let mut failures = 0;
    while !stop.is_cancelled() && presenter.is_some() {
        let Some(_admission) = state.maintenance().try_admit() else {
            break;
        };
        let retry_at = match deliver_due(&state, &mut presenter, &stop, &mut failures).await {
            Ok(retry_at) => retry_at,
            Err(error) => {
                tracing::warn!(%error, "native reminder work failed");
                Some(Instant::now() + RENEW_INTERVAL)
            }
        };
        if !state.maintenance().is_normal() {
            // Release platform resources before an admitted restore proceeds.
            drop(presenter.take());
        }
        drop(_admission);
        if presenter.is_none() {
            break;
        }
        let retry = async {
            match retry_at {
                Some(at) => sleep_until(at).await,
                None => std::future::pending::<()>().await,
            }
        };
        tokio::select! {
            biased;
            () = stop.cancelled() => break,
            // This participant is the only consumer; notify_one stores a
            // permit for changes that happened during the pass.
            () = state.reminder_wakes.native_notified() => {}
            () = retry => {}
        }
    }
    let previous = {
        let mut availability = state.reminder_wakes.native.lock().await;
        std::mem::replace(&mut *availability, NativeAvailability::Absent)
    };
    if previous.has_priority() && state.maintenance().is_normal() {
        state.reminder_wakes.wake_browsers();
    }
}

async fn native_selected(state: &ServerState) -> Result<bool, AppError> {
    Ok(state
        .service
        .reminder_preferences()
        .await?
        .channels
        .as_slice()
        .contains(&ReminderChannel::Native))
}

async fn deliver_due(
    state: &ServerState,
    presenter: &mut Option<Box<dyn NativeReminderPresenter>>,
    stop: &CancellationToken,
    failures: &mut u32,
) -> Result<Option<Instant>, AppError> {
    let hub = &state.reminder_wakes;
    let mut availability = hub.native.lock().await;
    // Check the persisted preference before taking a lease, while browser
    // admission is serialized against the transfer.
    if !native_selected(state).await? {
        return Ok(None);
    }
    match *availability {
        NativeAvailability::Saturated(at) | NativeAvailability::Unavailable(at)
            if at > Instant::now() =>
        {
            return Ok(Some(at));
        }
        _ => *availability = NativeAvailability::Ready,
    }
    if !state
        .service
        .next_reminder_wake_at()
        .await?
        .is_some_and(|wake| wake <= Timestamp::now())
        || stop.is_cancelled()
        || !state.maintenance().is_normal()
    {
        return Ok(None);
    }
    let mut lease = match state.service.acquire_native_reminder_lease().await {
        Ok(lease) => lease,
        // A browser can still settle or release its in-flight work, which
        // triggers recompute sooner than this periodic retry.
        Err(AppError::Conflict) => return Ok(Some(Instant::now() + RENEW_INTERVAL)),
        Err(error) => return Err(error),
    };
    *availability = NativeAvailability::Delivering(lease.fence_term.clone());
    drop(availability);

    let result = drain(state, presenter, stop, &mut lease, failures).await;

    let mut availability = hub.native.lock().await;
    let release = state.service.release_reminder_lease(lease.fence_term).await;
    let (next, retry_at, wake_browser) = match result {
        Ok(Drain::Empty) => (NativeAvailability::Ready, None, false),
        Ok(Drain::Yield) => (NativeAvailability::Ready, None, true),
        Ok(Drain::Saturated) => {
            let at = Instant::now() + RENEW_INTERVAL;
            (NativeAvailability::Saturated(at), Some(at), false)
        }
        Ok(Drain::BackendFailed) if presenter.is_some() => {
            *failures = failures.saturating_add(1);
            let at = Instant::now() + reminder_failure_backoff(*failures);
            (NativeAvailability::Unavailable(at), Some(at), true)
        }
        Ok(Drain::BackendFailed) => (NativeAvailability::Absent, None, true),
        Err(_) => (
            NativeAvailability::Ready,
            Some(Instant::now() + RENEW_INTERVAL),
            false,
        ),
    };
    *availability = next;
    drop(availability);
    if wake_browser && state.maintenance().is_normal() && !stop.is_cancelled() {
        hub.wake_browsers();
    } else {
        hub.notify_coordinator();
    }
    match release {
        Ok(()) | Err(AppError::Conflict) => {}
        Err(error) => tracing::warn!(%error, "native reminder lease release failed"),
    }
    match result {
        Ok(_) | Err(AppError::Conflict) => Ok(retry_at),
        Err(error) => Err(error),
    }
}

enum Drain {
    Empty,
    Yield,
    Saturated,
    BackendFailed,
}

async fn drain(
    state: &ServerState,
    presenter: &mut Option<Box<dyn NativeReminderPresenter>>,
    stop: &CancellationToken,
    lease: &mut ReminderDeliveryLease,
    failures: &mut u32,
) -> Result<Drain, AppError> {
    let mut renew_at = Instant::now() + RENEW_INTERVAL;
    loop {
        if stop.is_cancelled()
            || !state.maintenance().is_normal()
            || !native_selected(state).await?
        {
            return Ok(Drain::Yield);
        }
        if Instant::now() >= renew_at {
            renew(state, lease, &mut renew_at).await?;
        }
        let Some(claim) = state
            .service
            .claim_due_reminders(lease.fence_term.clone(), Some(1), None)
            .await?
            .pop()
        else {
            return Ok(Drain::Empty);
        };
        let task = match state.service.get_task(claim.task_id).await {
            Ok(task)
                if task.status == TaskStatus::Pending
                    && task.remind_at == Some(claim.remind_at) =>
            {
                task
            }
            Ok(_) | Err(AppError::NotFound) => continue,
            Err(error) => return Err(error),
        };
        let now = Timestamp::now();
        if claim.claim_expires_at <= now || lease.expires_at <= now {
            // A suspended owner might wake after both TTLs have elapsed. Do
            // not start a presentation with a stale attempt.
            return Err(AppError::Conflict);
        }
        if stop.is_cancelled() || !state.maintenance().is_normal() {
            defer(state, claim, true).await;
            return Ok(Drain::Yield);
        }
        let mut backend = presenter.take().expect("only one native presentation");
        let joined = tokio::task::spawn_blocking(move || {
            let result = backend.present(task.title.as_str());
            (backend, result)
        });
        let sent = match join_presentation(state, stop, lease, &mut renew_at, joined).await {
            Ok((backend, sent)) => {
                *presenter = Some(backend);
                sent
            }
            Err(error) => {
                tracing::error!(
                    panicked = error.is_panic(),
                    "native reminder presenter stopped"
                );
                defer(state, claim, true).await;
                return Ok(Drain::BackendFailed);
            }
        };
        match sent {
            Ok(()) => {
                *failures = 0;
                match state
                    .service
                    .settle_reminder_delivered(
                        claim.claim_term,
                        claim.task_id,
                        claim.remind_at,
                        claim.claim_attempt,
                        ReminderChannel::Native,
                    )
                    .await
                {
                    Ok(()) | Err(AppError::Conflict | AppError::NotFound) => {}
                    Err(error) => return Err(error),
                }
            }
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                defer(state, claim, false).await;
                return Ok(Drain::Saturated);
            }
            Err(error) => {
                tracing::warn!(kind = ?error.kind(), "native reminder backend is unavailable");
                defer(state, claim, true).await;
                return Ok(Drain::BackendFailed);
            }
        }
    }
}

async fn renew(
    state: &ServerState,
    lease: &mut ReminderDeliveryLease,
    renew_at: &mut Instant,
) -> Result<(), AppError> {
    *lease = state
        .service
        .renew_reminder_lease(lease.fence_term.clone(), None)
        .await?;
    *renew_at = Instant::now() + RENEW_INTERVAL;
    Ok(())
}

type Presentation = (Box<dyn NativeReminderPresenter>, io::Result<()>);

/// Shutdown/restore may stop renewals, but never abandon an OS call. The
/// caller retains maintenance admission through the join, settle and release.
async fn join_presentation(
    state: &ServerState,
    stop: &CancellationToken,
    lease: &mut ReminderDeliveryLease,
    renew_at: &mut Instant,
    mut joined: JoinHandle<Presentation>,
) -> Result<Presentation, JoinError> {
    loop {
        tokio::select! {
            biased;
            result = &mut joined => return result,
            () = sleep_until(*renew_at) => {
                if stop.is_cancelled() || !state.maintenance().is_normal()
                    || !native_selected(state).await.unwrap_or(false)
                    || renew(state, lease, renew_at).await.is_err()
                {
                    return joined.await;
                }
            }
        }
    }
}

async fn defer(state: &ServerState, claim: ClaimedReminder, retry_immediately: bool) {
    match state.service.defer_reminder(claim, retry_immediately).await {
        Ok(()) | Err(AppError::Conflict | AppError::NotFound) => {}
        Err(error) => tracing::warn!(%error, "native reminder deferral failed"),
    }
}

#[cfg(test)]
mod tests;
