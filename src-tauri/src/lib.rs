mod desktop_runtime;
mod desktop_runtime_config;
mod desktop_sidecar;
mod durable_persistence;

use desktop_runtime::{
    desktop_restore_pre_cutover_backup, desktop_runtime_config, desktop_runtime_connection_config,
    desktop_runtime_retry, desktop_runtime_rotate_token, desktop_runtime_set_hosted_access,
    desktop_runtime_set_port, DesktopRuntimeState,
};
use durable_persistence::{
    durable_ensure_database_directory, durable_remove_database_artifact,
    durable_rename_database_artifact, durable_write_database_temp,
    durable_write_migration_backup_temp, durable_write_save_marker_temp,
};
use serde::{Deserialize, Serialize};
use std::{
    sync::{Arc, Condvar, Mutex},
    thread::JoinHandle,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager};
use tauri_plugin_notification::{NotificationExt, PermissionState};

const MAIN_WINDOW_LABEL: &str = "main";
const QUICK_CAPTURE_WINDOW_LABEL: &str = "quick-capture";
const TRAY_ID: &str = "junban";
const TRAY_SHOW_ID: &str = "tray-show";
const TRAY_HIDE_ID: &str = "tray-hide";
const TRAY_QUIT_ID: &str = "tray-quit";
const SHUTDOWN_REQUESTED_EVENT: &str = "junban://shutdown-requested";
const REMINDER_HEARTBEAT_EVENT: &str = "junban://reminder-heartbeat";
const REMINDER_HEARTBEAT_INTERVAL: Duration = Duration::from_secs(30);
const REMINDER_OCCURRENCE_ID_MAX_CHARS: usize = 1024;
const REMINDER_TASK_ID_MAX_CHARS: usize = 256;
const REMINDER_TITLE_MAX_CHARS: usize = 500;
const TRAY_ICON: tauri::image::Image<'_> = tauri::include_image!("./icons/tray-template.png");

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum ShutdownAction {
    Quit,
    Restart,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct ShutdownRequestPayload {
    action: ShutdownAction,
}

#[derive(Default)]
struct ShutdownHandshake {
    requested: Option<ShutdownAction>,
    approved: bool,
    // This becomes true only after the main renderer has installed its event
    // listener and native has positively accepted its readiness command.
    renderer_shutdown_bridge_ready: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ShutdownRequestDisposition {
    Ignore,
    EmitToRenderer(ShutdownAction),
    NativeFallback(ShutdownAction),
}

fn begin_shutdown_request(
    handshake: &mut ShutdownHandshake,
    action: ShutdownAction,
) -> ShutdownRequestDisposition {
    if handshake.requested.is_some() {
        return ShutdownRequestDisposition::Ignore;
    }
    if handshake.renderer_shutdown_bridge_ready {
        handshake.requested = Some(action);
        ShutdownRequestDisposition::EmitToRenderer(action)
    } else {
        // No renderer bridge is known to be able to acknowledge this request.
        // Do not leave a pending request that can wait forever.
        ShutdownRequestDisposition::NativeFallback(action)
    }
}

fn clear_shutdown_request(handshake: &mut ShutdownHandshake) {
    handshake.requested = None;
    handshake.approved = false;
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct NativeReminderPayload {
    occurrence_id: String,
    task_id: String,
    title: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeNotificationStatus {
    available: bool,
    permission: PermissionState,
    external_suppression_detectable: bool,
    windows_installed_app_required: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
struct NativeReminderDeliveryOutcome {
    accepted: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReminderHeartbeatPayload {
    sequence: u64,
    emitted_at_ms: u64,
}

#[derive(Debug, Default)]
struct ReminderHeartbeatState {
    running: bool,
    stop_requested: bool,
    sequence: u64,
}

impl ReminderHeartbeatState {
    fn begin(&mut self) -> bool {
        if self.running {
            return false;
        }
        self.running = true;
        self.stop_requested = false;
        self.sequence = 0;
        true
    }

    fn request_stop(&mut self) {
        self.stop_requested = true;
    }

    fn next_payload(&mut self, emitted_at_ms: u64) -> Option<ReminderHeartbeatPayload> {
        if !self.running || self.stop_requested {
            return None;
        }
        self.sequence = self.sequence.saturating_add(1);
        Some(ReminderHeartbeatPayload {
            sequence: self.sequence,
            emitted_at_ms,
        })
    }

    fn finish(&mut self) {
        self.running = false;
        self.stop_requested = false;
    }
}

#[derive(Default)]
struct ReminderHeartbeat {
    shared: Arc<(Mutex<ReminderHeartbeatState>, Condvar)>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl ReminderHeartbeat {
    fn start<R: tauri::Runtime>(&self, app: tauri::AppHandle<R>) {
        let mut worker = self
            .worker
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if worker.as_ref().is_some_and(|handle| !handle.is_finished()) {
            return;
        }
        if let Some(finished) = worker.take() {
            let _ = finished.join();
        }

        let (state_lock, _) = &*self.shared;
        if !state_lock
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .begin()
        {
            return;
        }

        let shared = Arc::clone(&self.shared);
        *worker = Some(std::thread::spawn(move || loop {
            let (state_lock, wake) = &*shared;
            let state = state_lock.lock().unwrap_or_else(|error| error.into_inner());
            let (mut state, wait) = wake
                .wait_timeout_while(state, REMINDER_HEARTBEAT_INTERVAL, |state| {
                    !state.stop_requested
                })
                .unwrap_or_else(|error| error.into_inner());
            if state.stop_requested {
                state.finish();
                break;
            }
            if !wait.timed_out() {
                continue;
            }

            let emitted_at_ms = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis()
                .min(u128::from(u64::MAX)) as u64;
            let payload = state.next_payload(emitted_at_ms);
            drop(state);
            if let Some(payload) = payload {
                // A hidden/temporarily unavailable webview is not fatal. The
                // next native tick is also a complete catch-up signal.
                let _ = app.emit_to(MAIN_WINDOW_LABEL, REMINDER_HEARTBEAT_EVENT, payload);
            }
        }));
    }

    fn stop(&self) {
        let (state_lock, wake) = &*self.shared;
        state_lock
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .request_stop();
        wake.notify_all();
        if let Some(worker) = self
            .worker
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .take()
        {
            let _ = worker.join();
        }
    }
}

fn validate_bounded_text(
    value: &str,
    field: &str,
    maximum_characters: usize,
) -> Result<(), String> {
    if value.trim().is_empty() {
        return Err(format!("{field} must not be empty"));
    }
    if value.chars().count() > maximum_characters {
        return Err(format!("{field} exceeds its maximum length"));
    }
    if value.chars().any(char::is_control) {
        return Err(format!("{field} contains control characters"));
    }
    Ok(())
}

fn validate_native_reminder_payload(payload: &NativeReminderPayload) -> Result<(), String> {
    validate_bounded_text(
        &payload.occurrence_id,
        "occurrenceId",
        REMINDER_OCCURRENCE_ID_MAX_CHARS,
    )?;
    validate_bounded_text(&payload.task_id, "taskId", REMINDER_TASK_ID_MAX_CHARS)?;
    validate_bounded_text(&payload.title, "title", REMINDER_TITLE_MAX_CHARS)
}

fn native_notification_body(title: &str) -> String {
    #[cfg(target_os = "linux")]
    {
        // Freedesktop bodies may be parsed as XML/Pango markup. The task title
        // occupies a text node, so quotes remain literal without attribute escaping.
        let mut escaped = String::with_capacity(title.len());
        for character in title.chars() {
            match character {
                '&' => escaped.push_str("&amp;"),
                '<' => escaped.push_str("&lt;"),
                '>' => escaped.push_str("&gt;"),
                _ => escaped.push(character),
            }
        }
        escaped
    }

    #[cfg(not(target_os = "linux"))]
    {
        title.to_owned()
    }
}

fn require_main_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != MAIN_WINDOW_LABEL {
        return Err("Only the main window may use native reminder delivery".into());
    }
    Ok(())
}

fn notification_status(app: &tauri::AppHandle) -> Result<NativeNotificationStatus, String> {
    let permission = app
        .notification()
        .permission_state()
        .map_err(|error| error.to_string())?;
    Ok(NativeNotificationStatus {
        available: true,
        permission,
        // The desktop plugin can report API permission, not whether an OS
        // focus/DND policy or per-app setting suppresses a particular banner.
        external_suppression_detectable: false,
        windows_installed_app_required: cfg!(target_os = "windows"),
    })
}

#[tauri::command]
fn native_notification_status(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<NativeNotificationStatus, String> {
    require_main_window(&window)?;
    notification_status(&app)
}

#[tauri::command]
fn native_request_notification_permission(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<NativeNotificationStatus, String> {
    require_main_window(&window)?;
    app.notification()
        .request_permission()
        .map_err(|error| error.to_string())?;
    notification_status(&app)
}

#[tauri::command]
fn deliver_native_reminder(
    payload: NativeReminderPayload,
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<NativeReminderDeliveryOutcome, String> {
    require_main_window(&window)?;
    validate_native_reminder_payload(&payload)?;
    let body = native_notification_body(&payload.title);
    app.notification()
        .builder()
        .title("Junban Reminder")
        .body(body)
        .show()
        .map_err(|error| error.to_string())?;
    // Accepted means the desktop plugin accepted an immediate show request;
    // it is not evidence that external OS policy rendered the banner.
    Ok(NativeReminderDeliveryOutcome { accepted: true })
}

fn launch_args_request_hidden<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<std::ffi::OsStr>,
{
    args.into_iter()
        .any(|argument| argument.as_ref() == std::ffi::OsStr::new("--hidden"))
}

fn show_main_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    #[cfg(target_os = "macos")]
    {
        let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
        let _ = app.set_dock_visibility(true);
    }
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn hide_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.hide();
    }
}

fn hide_main_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    hide_window(app, MAIN_WINDOW_LABEL);
}

fn hides_instead_of_closing(label: &str) -> bool {
    label == MAIN_WINDOW_LABEL || label == QUICK_CAPTURE_WINDOW_LABEL
}

fn finish_native_shutdown<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    action: ShutdownAction,
) -> Result<(), String> {
    app.state::<DesktopRuntimeState>()
        .stop()
        .map_err(|error| format!("{}: {}", error.code, error.message))?;

    let state = app.state::<Mutex<ShutdownHandshake>>();
    let mut handshake = state
        .lock()
        .map_err(|_| "shutdown handshake lock poisoned")?;
    handshake.requested = None;
    handshake.approved = true;
    drop(handshake);

    match action {
        ShutdownAction::Quit => app.exit(0),
        ShutdownAction::Restart => app.restart(),
    }
    Ok(())
}

fn request_shutdown<R: tauri::Runtime>(app: &tauri::AppHandle<R>, action: ShutdownAction) {
    let disposition = {
        let state = app.state::<Mutex<ShutdownHandshake>>();
        let mut handshake = state.lock().expect("shutdown handshake lock poisoned");
        begin_shutdown_request(&mut handshake, action)
    };

    match disposition {
        ShutdownRequestDisposition::Ignore => {}
        ShutdownRequestDisposition::NativeFallback(action) => {
            // Before native readiness there is no confirmed renderer listener.
            // Stop the owned runtime first; if that fails, retain authority,
            // clear the pending state, and reveal the recovery surface.
            if let Err(error) = finish_native_shutdown(app, action) {
                let state = app.state::<Mutex<ShutdownHandshake>>();
                let mut handshake = state.lock().expect("shutdown handshake lock poisoned");
                clear_shutdown_request(&mut handshake);
                drop(handshake);
                eprintln!("Junban could not stop desktop storage before native shutdown: {error}");
                show_main_window(app);
            }
        }
        ShutdownRequestDisposition::EmitToRenderer(action) => {
            let payload = ShutdownRequestPayload { action };
            if let Err(error) = app.emit_to(MAIN_WINDOW_LABEL, SHUTDOWN_REQUESTED_EVENT, payload) {
                let state = app.state::<Mutex<ShutdownHandshake>>();
                let mut handshake = state.lock().expect("shutdown handshake lock poisoned");
                clear_shutdown_request(&mut handshake);
                drop(handshake);
                eprintln!("Failed to request a durable Junban shutdown: {error}");
                show_main_window(app);
            }
        }
    }
}

fn handle_tray_menu_event<R: tauri::Runtime>(app: &tauri::AppHandle<R>, id: &tauri::menu::MenuId) {
    if id == TRAY_SHOW_ID {
        show_main_window(app);
    } else if id == TRAY_HIDE_ID {
        hide_main_window(app);
    } else if id == TRAY_QUIT_ID {
        request_shutdown(app, ShutdownAction::Quit);
    }
}

#[tauri::command]
fn complete_shutdown(
    action: ShutdownAction,
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<(), String> {
    if window.label() != MAIN_WINDOW_LABEL {
        return Err("Only the main window may complete application shutdown".into());
    }

    let state = app.state::<Mutex<ShutdownHandshake>>();
    {
        let handshake = state
            .lock()
            .map_err(|_| "shutdown handshake lock poisoned")?;
        if let Some(requested) = handshake.requested {
            if requested != action {
                return Err("Renderer shutdown action did not match the native request".into());
            }
        }
    }

    finish_native_shutdown(&app, action)
}

#[tauri::command]
fn desktop_runtime_request_restart(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<(), String> {
    if window.label() != MAIN_WINDOW_LABEL {
        return Err("Only the main window may request a desktop runtime restart".into());
    }
    request_shutdown(&app, ShutdownAction::Restart);
    Ok(())
}

#[tauri::command]
fn renderer_ready_for_shutdown(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<(), String> {
    if window.label() != MAIN_WINDOW_LABEL {
        return Err("Only the main window may acknowledge shutdown readiness".into());
    }

    let pending = {
        let state = app.state::<Mutex<ShutdownHandshake>>();
        let mut handshake = state
            .lock()
            .map_err(|_| "shutdown handshake lock poisoned")?;
        handshake.renderer_shutdown_bridge_ready = true;
        handshake.requested
    };
    if let Some(action) = pending {
        app.emit_to(
            MAIN_WINDOW_LABEL,
            SHUTDOWN_REQUESTED_EVENT,
            ShutdownRequestPayload { action },
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn cancel_shutdown(window: tauri::WebviewWindow, app: tauri::AppHandle) -> Result<(), String> {
    if window.label() != MAIN_WINDOW_LABEL {
        return Err("Only the main window may cancel application shutdown".into());
    }

    let state = app.state::<Mutex<ShutdownHandshake>>();
    let mut handshake = state
        .lock()
        .map_err(|_| "shutdown handshake lock poisoned")?;
    handshake.requested = None;
    handshake.approved = false;
    drop(handshake);
    show_main_window(&app);
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if !launch_args_request_hidden(args) {
                show_main_window(app);
            }
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .manage(Mutex::new(ShutdownHandshake::default()))
        .manage(ReminderHeartbeat::default())
        .manage(DesktopRuntimeState::default())
        .invoke_handler(tauri::generate_handler![
            complete_shutdown,
            cancel_shutdown,
            renderer_ready_for_shutdown,
            native_notification_status,
            native_request_notification_permission,
            deliver_native_reminder,
            durable_ensure_database_directory,
            durable_write_database_temp,
            durable_write_save_marker_temp,
            durable_write_migration_backup_temp,
            durable_rename_database_artifact,
            durable_remove_database_artifact,
            desktop_runtime_config,
            desktop_runtime_connection_config,
            desktop_runtime_retry,
            desktop_runtime_set_port,
            desktop_runtime_set_hosted_access,
            desktop_runtime_rotate_token,
            desktop_restore_pre_cutover_backup,
            desktop_runtime_request_restart
        ])
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let hidden_launch = launch_args_request_hidden(std::env::args_os());
            #[cfg(target_os = "macos")]
            if hidden_launch {
                app.handle()
                    .set_activation_policy(tauri::ActivationPolicy::Accessory)?;
                app.handle().set_dock_visibility(false)?;
            }

            let menu = tauri::menu::MenuBuilder::new(app)
                .text(TRAY_SHOW_ID, "Show Junban")
                .text(TRAY_HIDE_ID, "Hide Junban")
                .separator()
                .text(TRAY_QUIT_ID, "Quit Junban")
                .build()?;

            tauri::tray::TrayIconBuilder::with_id(TRAY_ID)
                .icon(TRAY_ICON)
                .icon_as_template(cfg!(target_os = "macos"))
                .menu(&menu)
                .tooltip("Junban")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| handle_tray_menu_event(app, event.id()))
                .on_tray_icon_event(|tray, event| {
                    if matches!(
                        event,
                        tauri::tray::TrayIconEvent::Click {
                            button: tauri::tray::MouseButton::Left,
                            button_state: tauri::tray::MouseButtonState::Up,
                            ..
                        }
                    ) {
                        show_main_window(tray.app_handle());
                    }
                })
                .build(app)?;

            app.state::<ReminderHeartbeat>().start(app.handle().clone());
            if !hidden_launch {
                show_main_window(app.handle());
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Failed to build ASF Junban.")
        .run(|app, event| match event {
            tauri::RunEvent::Exit => {
                app.state::<ReminderHeartbeat>().stop();
                let _ = app.state::<DesktopRuntimeState>().stop();
            }
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::CloseRequested { api, .. },
                ..
            } if hides_instead_of_closing(&label) => {
                // Main closes to tray. Quick Capture must also remain alive so
                // its draft, request identity, ACK listener, and timeout survive
                // Alt+F4/Cmd+W/window-X while the process is running.
                api.prevent_close();
                hide_window(app, &label);
            }
            tauri::RunEvent::ExitRequested { api, code, .. } => {
                let state = app.state::<Mutex<ShutdownHandshake>>();
                let approved = {
                    let mut handshake = state.lock().expect("shutdown handshake lock poisoned");
                    let approved = handshake.approved;
                    handshake.approved = false;
                    approved
                };

                if !approved {
                    api.prevent_exit();
                    let action = if code == Some(tauri::RESTART_EXIT_CODE) {
                        ShutdownAction::Restart
                    } else {
                        ShutdownAction::Quit
                    };
                    request_shutdown(app, action);
                }
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen {
                has_visible_windows,
                ..
            } => {
                if !has_visible_windows {
                    show_main_window(app);
                }
            }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::{
        begin_shutdown_request, clear_shutdown_request, hides_instead_of_closing,
        launch_args_request_hidden, native_notification_body, validate_native_reminder_payload,
        NativeReminderPayload, ReminderHeartbeatState, ShutdownAction, ShutdownHandshake,
        ShutdownRequestDisposition, ShutdownRequestPayload, REMINDER_OCCURRENCE_ID_MAX_CHARS,
        REMINDER_TASK_ID_MAX_CHARS, REMINDER_TITLE_MAX_CHARS,
    };

    #[test]
    fn only_the_exact_autostart_argument_requests_hidden_launch() {
        assert!(launch_args_request_hidden(["junban", "--hidden"]));
        assert!(!launch_args_request_hidden(["junban"]));
        assert!(!launch_args_request_hidden(["junban", "--hidden=true"]));
        assert!(!launch_args_request_hidden(["junban", "--Hidden"]));
    }

    #[test]
    fn main_and_quick_capture_hide_instead_of_destroying_on_window_close() {
        assert!(hides_instead_of_closing("main"));
        assert!(hides_instead_of_closing("quick-capture"));
        assert!(!hides_instead_of_closing("untrusted-window"));
    }

    #[test]
    fn shutdown_request_payload_serializes_as_typed_object() {
        let quit = serde_json::to_value(ShutdownRequestPayload {
            action: ShutdownAction::Quit,
        })
        .expect("quit payload should serialize");
        let restart = serde_json::to_value(ShutdownRequestPayload {
            action: ShutdownAction::Restart,
        })
        .expect("restart payload should serialize");

        assert_eq!(quit, serde_json::json!({ "action": "quit" }));
        assert_eq!(restart, serde_json::json!({ "action": "restart" }));
    }

    #[test]
    fn pre_readiness_shutdown_uses_native_fallback_without_leaving_a_pending_request() {
        let mut handshake = ShutdownHandshake::default();

        assert_eq!(
            begin_shutdown_request(&mut handshake, ShutdownAction::Quit),
            ShutdownRequestDisposition::NativeFallback(ShutdownAction::Quit)
        );
        assert_eq!(handshake.requested, None);
        assert!(!handshake.approved);
        assert!(!handshake.renderer_shutdown_bridge_ready);

        // A failed native fallback must leave the next Quit/Restart request
        // retryable rather than claiming it was approved.
        clear_shutdown_request(&mut handshake);
        assert_eq!(
            begin_shutdown_request(&mut handshake, ShutdownAction::Restart),
            ShutdownRequestDisposition::NativeFallback(ShutdownAction::Restart)
        );
        assert_eq!(handshake.requested, None);
        assert!(!handshake.approved);
    }

    #[test]
    fn ready_renderer_receives_one_pending_shutdown_request() {
        let mut handshake = ShutdownHandshake {
            renderer_shutdown_bridge_ready: true,
            ..ShutdownHandshake::default()
        };

        assert_eq!(
            begin_shutdown_request(&mut handshake, ShutdownAction::Quit),
            ShutdownRequestDisposition::EmitToRenderer(ShutdownAction::Quit)
        );
        assert_eq!(handshake.requested, Some(ShutdownAction::Quit));
        assert_eq!(
            begin_shutdown_request(&mut handshake, ShutdownAction::Restart),
            ShutdownRequestDisposition::Ignore
        );
    }

    #[test]
    fn native_reminder_payload_accepts_only_bounded_printable_fields() {
        let valid = NativeReminderPayload {
            occurrence_id: "occurrence-1".into(),
            task_id: "task-1".into(),
            title: "Prepare agenda".into(),
        };
        assert_eq!(validate_native_reminder_payload(&valid), Ok(()));

        for invalid in [
            NativeReminderPayload {
                occurrence_id: "x".repeat(REMINDER_OCCURRENCE_ID_MAX_CHARS + 1),
                ..valid.clone()
            },
            NativeReminderPayload {
                task_id: "x".repeat(REMINDER_TASK_ID_MAX_CHARS + 1),
                ..valid.clone()
            },
            NativeReminderPayload {
                title: "x".repeat(REMINDER_TITLE_MAX_CHARS + 1),
                ..valid.clone()
            },
            NativeReminderPayload {
                title: "unsafe\nbody".into(),
                ..valid.clone()
            },
            NativeReminderPayload {
                occurrence_id: "   ".into(),
                ..valid.clone()
            },
        ] {
            assert!(validate_native_reminder_payload(&invalid).is_err());
        }
    }

    #[test]
    fn native_reminder_payload_denies_unknown_fields() {
        let error = serde_json::from_value::<NativeReminderPayload>(serde_json::json!({
            "occurrenceId": "occurrence-1",
            "taskId": "task-1",
            "title": "Prepare agenda",
            "icon": "/tmp/untrusted.png"
        }))
        .expect_err("unknown native notification options must be rejected");
        assert!(error.to_string().contains("unknown field"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_native_notification_body_escapes_freedesktop_markup_payloads() {
        for (title, expected) in [
            (
                "<a href=\"https://attacker.example\">open</a>",
                "&lt;a href=\"https://attacker.example\"&gt;open&lt;/a&gt;",
            ),
            (
                "<img src=\"file:///etc/passwd\" alt=\"task\"/>",
                "&lt;img src=\"file:///etc/passwd\" alt=\"task\"/&gt;",
            ),
            (
                "&lt;b&gt;entity text&lt;/b&gt; &amp; &#60;b&#62;",
                "&amp;lt;b&amp;gt;entity text&amp;lt;/b&amp;gt; &amp;amp; &amp;#60;b&amp;#62;",
            ),
        ] {
            assert_eq!(native_notification_body(title), expected);
        }
    }

    #[cfg(not(target_os = "linux"))]
    #[test]
    fn non_linux_native_notification_body_is_not_markup_escaped() {
        let title = "<a href=\"https://example.com\">R&D</a>";
        assert_eq!(native_notification_body(title), title);
    }

    #[test]
    fn native_notification_body_preserves_ordinary_unicode() {
        let title = "Résumé — 東京で相談 👩‍💻 Привет";
        assert_eq!(native_notification_body(title), title);
    }

    #[test]
    fn heartbeat_state_starts_once_sequences_and_stops_without_more_ticks() {
        let mut state = ReminderHeartbeatState::default();
        assert!(state.begin());
        assert!(!state.begin());
        assert_eq!(
            state.next_payload(1_000),
            Some(super::ReminderHeartbeatPayload {
                sequence: 1,
                emitted_at_ms: 1_000,
            })
        );
        assert_eq!(
            state.next_payload(31_000).map(|payload| payload.sequence),
            Some(2)
        );
        state.request_stop();
        assert_eq!(state.next_payload(61_000), None);
        state.finish();
        assert!(!state.running);
        assert!(state.begin());
        assert_eq!(
            state.next_payload(91_000).map(|payload| payload.sequence),
            Some(1)
        );
    }
}
