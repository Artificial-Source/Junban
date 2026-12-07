//! Linux only: release a confirmed, empty capture after a quiet interval. Never
//! infer the main document's state from its visibility or from its inputs.
use super::*;

const GRACE: Duration = Duration::from_secs(180);

#[derive(Default)]
pub(super) struct CaptureIdle {
    presentation: u32,
    main_opened: bool,
    pending: Option<oneshot::Sender<()>>,
}

impl CaptureIdle {
    pub fn present(&mut self, main: bool) -> u32 {
        self.pending.take();
        self.main_opened |= main;
        if !main {
            self.presentation = self.presentation.wrapping_add(1);
        }
        self.presentation
    }

    pub fn current(&self, presentation: Option<u32>) -> bool {
        presentation == Some(self.presentation)
    }

    fn arm(&mut self, presentation: Option<u32>, confirmed: bool) -> Option<oneshot::Receiver<()>> {
        self.pending.take();
        if self.main_opened || !confirmed || !self.current(presentation) {
            return None;
        }
        let (cancel, pending) = oneshot::channel();
        self.pending = Some(cancel);
        Some(pending)
    }
}

/// Safety follows work owned by the retiring capture: a confirmed receipt, no draft,
/// and no in-flight request. Main is never touched and need not be idle for safety.
/// Any known native voice session or download blocks retirement, wherever it started;
/// unknown fetches inside main belong to its separate renderer. Independently, `arm`
/// retains capture once main has opened because that workload missed the memory gate.
fn workspace_quiet(voice: Option<Instant>, transfers: &downloads::Downloads) -> bool {
    voice.is_none() && !transfers.in_use()
}

pub(super) fn after_hide(app: &AppHandle, presentation: Option<u32>, confirmed: bool) {
    let state = app.state::<Desktop>();
    let Some(mut cancellation) = state
        .capture_idle
        .lock()
        .expect("capture lock")
        .arm(presentation, confirmed)
    else {
        return;
    };
    let id = presentation.expect("only a named presentation can arm retirement");
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::select! {
            _ = &mut cancellation => return,
            _ = tokio::time::sleep(GRACE) => (),
        }
        let state = app.state::<Desktop>();
        // Open, restore and shutdown use this same lock. A show racing destruction
        // either cancelled this ticket or waits for removal and creates a new view.
        let session = state.session.lock().await;
        let Some(session) = session.as_ref() else {
            return;
        };
        if !matches!(
            cancellation.try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        ) || !state.running()
            || *session.restored.borrow()
            || !state.has_tray.load(Ordering::Acquire)
            || app.get_webview_window("main").is_some()
            || !workspace_quiet(
                *state.voice.lock().expect("voice lock"),
                &state.downloads.lock().expect("download lock"),
            )
            || !draft::absent(&session.profile)
        {
            return;
        }
        let Some(view) = app.get_webview_window("capture") else {
            return;
        };
        if view.is_visible().ok() != Some(false)
            || !view
                .url()
                .is_ok_and(|url| views::document("capture", &url, session.owner.address.port()))
        {
            return;
        }
        // The renderer checks its *live* retry/recovery state and locks its input
        // in the same turn. Missing, busy, or unresponsive renderer: keep the view.
        let (send, mut receive) = tokio::sync::mpsc::channel(1);
        if view
            .eval_with_callback(
                format!("window.__JUNBAN_CLAIM_EMPTY_CAPTURE__?.({id}) === true"),
                move |reply| {
                    let _ = send.try_send(reply == "true");
                },
            )
            .is_ok()
            && matches!(
                tokio::time::timeout(Duration::from_secs(1), receive.recv()).await,
                Ok(Some(true))
            )
            && state.running()
            && !*session.restored.borrow()
        {
            let _ = destroy_windows(&app, &["capture"]).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_known_active_main_voice_session_keeps_capture_resident() {
        let transfers = downloads::Downloads::default();
        assert!(!workspace_quiet(Some(Instant::now()), &transfers));
    }

    #[test]
    fn a_known_native_download_keeps_capture_resident() {
        let mut transfers = downloads::Downloads::default();
        assert!(workspace_quiet(None, &transfers));
        transfers.prepare("junban.junban-backup".into()).unwrap();
        assert!(!workspace_quiet(None, &transfers));
    }

    #[test]
    fn unknown_recovery_state_never_counts_as_no_draft() {
        let profile = tempfile::tempdir().unwrap();
        assert!(draft::absent(profile.path()));
        let invalid = profile.path().join("not-a-directory");
        std::fs::write(&invalid, b"").unwrap();
        assert!(!draft::absent(&invalid));
    }

    #[test]
    fn reopening_during_grace_cancels_the_ticket_and_invalidates_the_old_save() {
        let mut state = CaptureIdle::default();
        let first = state.present(false);
        let mut ticket = state.arm(Some(first), true).unwrap();
        let second = state.present(false);
        assert!(matches!(
            ticket.try_recv(),
            Err(oneshot::error::TryRecvError::Closed)
        ));
        assert!(!state.current(Some(first)));
        assert!(state.arm(Some(first), true).is_none());
        assert!(state.arm(Some(second), true).is_some());
    }

    #[test]
    fn unconfirmed_hides_and_sessions_with_a_main_window_stay_warm() {
        let mut state = CaptureIdle::default();
        let first = state.present(false);
        assert!(state.arm(Some(first), false).is_none());
        let mut ticket = state.arm(Some(first), true).unwrap();
        state.present(true);
        assert!(matches!(
            ticket.try_recv(),
            Err(oneshot::error::TryRecvError::Closed)
        ));
        let next = state.present(false);
        assert!(state.arm(Some(next), true).is_none());
    }
}
