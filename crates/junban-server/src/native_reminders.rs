//! Optional platform participant. The server owns its lifetime, but never links a notification backend.
use crate::ServerState;
use junban_domain::{ReminderChannel, ReminderFailureCode};
use std::{io, time::Duration};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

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
    mut presenter: Box<dyn NativeReminderPresenter>,
    stop: CancellationToken,
) -> Participant {
    let cancelled = stop.clone();
    let mut wakes = state.reminder_wakes.subscribe();
    let joined = tokio::spawn(async move {
        loop {
            if cancelled.is_cancelled() {
                break;
            }
            if let Ok(settings) = state.service.get_settings().await
                && settings
                    .notifications
                    .channels
                    .as_slice()
                    .contains(&ReminderChannel::Native)
                && let Ok(lease) = state.service.acquire_reminder_lease(None).await
            {
                let fence = lease.fence_term;
                if let Ok(claims) = state
                    .service
                    .claim_due_reminders(fence.clone(), Some(1), None)
                    .await
                {
                    for claim in claims {
                        if let Ok(task) = state.service.get_task(claim.task_id).await {
                            let presented = tokio::task::spawn_blocking(move || {
                                let sent = presenter.present(task.title.as_str());
                                (presenter, sent)
                            })
                            .await;
                            let Ok((returned, sent)) = presented else {
                                let _ = state.service.release_reminder_lease(fence).await;
                                state.notify_reminder_wake();
                                return;
                            };
                            presenter = returned;
                            match sent {
                                Ok(()) => {
                                    let _ = state
                                        .service
                                        .settle_reminder_delivered(
                                            fence.clone(),
                                            claim.task_id,
                                            claim.remind_at,
                                            claim.claim_attempt,
                                            ReminderChannel::Native,
                                        )
                                        .await;
                                }
                                Err(_) => {
                                    let _ = state
                                        .service
                                        .settle_reminder_failed(
                                            fence.clone(),
                                            claim.task_id,
                                            claim.remind_at,
                                            claim.claim_attempt,
                                            ReminderFailureCode::TemporarilyUnavailable,
                                        )
                                        .await;
                                }
                            }
                        }
                    }
                }
                let _ = state.service.release_reminder_lease(fence).await;
            }
            tokio::select! {
                biased;
                () = cancelled.cancelled() => break,
                _ = wakes.recv() => {},
                () = tokio::time::sleep(Duration::from_secs(30)) => {},
            }
        }
    });
    Participant { stop, joined }
}
