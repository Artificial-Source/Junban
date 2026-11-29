//! Process-wide maintenance barrier and recovery-mode gate.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::Notify;

#[derive(Clone, Copy, PartialEq, Eq)]
enum RestorePhase {
    Idle,
    Running,
    Complete,
}

pub(crate) struct LifecycleStatus {
    pub(crate) maintenance_active: bool,
    pub(crate) restart_required: bool,
    pub(crate) recovery_mode: bool,
}

/// Process-wide maintenance state.
///
/// Coordinates restore/cutover so normal API traffic stops admitting, drains,
/// and either resumes only after restart or serves a narrow recovery surface.
pub struct MaintenanceGate {
    /// When true, new normal API requests are rejected.
    maintenance_active: AtomicBool,
    /// The normal runtime cannot resume once restore quiescence has begun.
    restart_required: AtomicBool,
    /// When true, only health + recovery routes are available.
    recovery_mode: AtomicBool,
    /// Count of currently admitted normal requests.
    admitted: AtomicUsize,
    requests_drained: Notify,
    restore: Mutex<RestorePhase>,
    restore_finished: Notify,
    terminal_restart: tokio::sync::watch::Sender<bool>,
}

impl MaintenanceGate {
    /// Create a shared gate in the normal (open) state.
    #[must_use]
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            maintenance_active: AtomicBool::new(false),
            restart_required: AtomicBool::new(false),
            recovery_mode: AtomicBool::new(false),
            admitted: AtomicUsize::new(0),
            requests_drained: Notify::new(),
            restore: Mutex::new(RestorePhase::Idle),
            restore_finished: Notify::new(),
            terminal_restart: tokio::sync::watch::Sender::new(false),
        })
    }

    /// True if normal requests are currently allowed.
    #[must_use]
    pub fn is_normal(&self) -> bool {
        !self.maintenance_active.load(Ordering::SeqCst)
            && !self.restart_required.load(Ordering::Acquire)
            && !self.recovery_mode.load(Ordering::Acquire)
    }

    /// True while the restore/maintenance barrier holds.
    #[must_use]
    pub fn maintenance_active(&self) -> bool {
        self.maintenance_active.load(Ordering::SeqCst)
            || (self.recovery_mode() && self.restore_phase() == RestorePhase::Running)
    }

    /// True once the live runtime is non-resumable or recovery requires restart.
    #[must_use]
    pub fn restart_required(&self) -> bool {
        self.restart_required.load(Ordering::Acquire)
            || self.restore_phase() == RestorePhase::Complete
    }

    /// True when only health and recovery endpoints may be served.
    #[must_use]
    pub fn recovery_mode(&self) -> bool {
        self.recovery_mode.load(Ordering::Acquire)
    }

    pub(crate) fn lifecycle_status(&self) -> LifecycleStatus {
        let phase = self.restore_phase();
        let recovery_mode = self.recovery_mode();
        let restart_required =
            self.restart_required.load(Ordering::Acquire) || phase == RestorePhase::Complete;
        LifecycleStatus {
            maintenance_active: self.maintenance_active.load(Ordering::SeqCst)
                || (recovery_mode && phase == RestorePhase::Running),
            restart_required,
            recovery_mode,
        }
    }

    /// Snapshot of currently admitted normal requests.
    #[must_use]
    pub fn admitted_requests(&self) -> usize {
        self.admitted.load(Ordering::SeqCst)
    }

    /// Enter maintenance mode. Returns true if this call won the race.
    ///
    /// Sets `maintenance_active` and stops new admission.
    pub fn enter_maintenance(&self) -> bool {
        self.maintenance_active
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
    }

    /// Mark the normal runtime as non-resumable once quiescence starts.
    pub fn mark_restart_required(&self) {
        self.restart_required.store(true, Ordering::Release);
    }

    /// Enter recovery mode (only health + recovery endpoints).
    pub fn enter_recovery(&self) {
        self.recovery_mode.store(true, Ordering::Release);
    }

    /// Admit a normal request until its response headers or cancellation.
    pub fn try_admit(&self) -> Option<NormalAdmission<'_>> {
        if !self.is_normal() {
            return None;
        }
        self.admitted.fetch_add(1, Ordering::SeqCst);
        let admission = NormalAdmission(self);
        // The paired checks and drain use a single order with the maintenance transition.
        self.is_normal().then_some(admission)
    }

    /// Wait for all admitted requests to drain, up to `deadline`.
    pub async fn drain(&self, deadline: Duration) -> bool {
        tokio::time::timeout(deadline, async {
            loop {
                let drained = self.requests_drained.notified();
                if self.admitted_requests() == 0 {
                    break;
                }
                drained.await;
            }
        })
        .await
        .is_ok()
            || self.admitted_requests() == 0
    }

    fn restore_phase(&self) -> RestorePhase {
        *self.restore.lock().expect("restore phase lock poisoned")
    }

    pub(crate) fn try_begin_restore(self: &Arc<Self>) -> Option<RestorePermit> {
        let mut phase = self.restore.lock().expect("restore phase lock poisoned");
        if *phase != RestorePhase::Idle {
            return None;
        }
        *phase = RestorePhase::Running;
        Some(RestorePermit {
            gate: Arc::clone(self),
            restart_on_finish: false,
        })
    }

    pub(crate) fn restart_required_signal(&self) -> tokio::sync::watch::Receiver<bool> {
        self.terminal_restart.subscribe()
    }

    /// Called after the listener has stopped admitting uploads.
    pub(crate) async fn wait_for_restore(&self) {
        loop {
            let finished = self.restore_finished.notified();
            if self.restore_phase() != RestorePhase::Running {
                return;
            }
            finished.await;
        }
    }
}

/// Owns one admitted request count, including when its handler is dropped.
pub struct NormalAdmission<'a>(&'a MaintenanceGate);

impl Drop for NormalAdmission<'_> {
    fn drop(&mut self) {
        if self.0.admitted.fetch_sub(1, Ordering::SeqCst) == 1 {
            self.0.requests_drained.notify_waiters();
        }
    }
}

pub(crate) struct RestorePermit {
    gate: Arc<MaintenanceGate>,
    restart_on_finish: bool,
}

impl RestorePermit {
    /// Keep restore admission closed upon exit, after the worker reaches a terminal result.
    pub(crate) fn require_restart_on_finish(&mut self) {
        self.restart_on_finish = true;
    }
}

impl Drop for RestorePermit {
    fn drop(&mut self) {
        *self
            .gate
            .restore
            .lock()
            .expect("restore phase lock poisoned") = if self.restart_on_finish {
            RestorePhase::Complete
        } else {
            RestorePhase::Idle
        };
        // Wait for the worker's terminal outcome, not the earlier quiescence
        // fence. A failed normal cutover can still allow a recovery-only retry.
        if self.restart_on_finish || self.gate.restart_required.load(Ordering::Acquire) {
            self.gate
                .terminal_restart
                .send_if_modified(|notified| !std::mem::replace(notified, true));
        }
        self.gate.restore_finished.notify_waiters();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enter_maintenance_is_single_winner() {
        let gate = MaintenanceGate::new();
        assert!(gate.is_normal());
        assert!(gate.enter_maintenance());
        assert!(!gate.enter_maintenance());
        assert!(gate.maintenance_active());
        assert!(!gate.is_normal());
    }

    #[test]
    fn try_admit_rejects_during_maintenance_and_tracks_count() {
        let gate = MaintenanceGate::new();
        let admission = gate.try_admit().unwrap();
        assert_eq!(gate.admitted_requests(), 1);
        assert!(gate.enter_maintenance());
        assert!(gate.try_admit().is_none());
        drop(admission);
        assert_eq!(gate.admitted_requests(), 0);
    }

    #[tokio::test]
    async fn drain_waits_for_release() {
        let gate = MaintenanceGate::new();
        let admission = gate.try_admit().unwrap();
        let mut drain = std::pin::pin!(gate.drain(Duration::from_secs(1)));
        let first_poll =
            std::future::poll_fn(|cx| std::task::Poll::Ready(drain.as_mut().poll(cx))).await;
        assert!(first_poll.is_pending());
        drop(admission);
        assert!(drain.await);
    }
}
