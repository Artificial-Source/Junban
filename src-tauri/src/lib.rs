mod durable_persistence;

use durable_persistence::{
    durable_ensure_database_directory, durable_remove_database_artifact,
    durable_rename_database_artifact, durable_write_database_temp,
    durable_write_migration_backup_temp, durable_write_save_marker_temp,
};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{Emitter, Manager};

const MAIN_WINDOW_LABEL: &str = "main";
const TRAY_ID: &str = "junban";
const TRAY_SHOW_ID: &str = "tray-show";
const TRAY_HIDE_ID: &str = "tray-hide";
const TRAY_QUIT_ID: &str = "tray-quit";
const SHUTDOWN_REQUESTED_EVENT: &str = "junban://shutdown-requested";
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
}

fn show_main_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn hide_main_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.hide();
    }
}

fn request_shutdown<R: tauri::Runtime>(app: &tauri::AppHandle<R>, action: ShutdownAction) {
    let state = app.state::<Mutex<ShutdownHandshake>>();
    {
        let mut handshake = state.lock().expect("shutdown handshake lock poisoned");
        if handshake.requested.is_some() {
            return;
        }
        handshake.requested = Some(action);
    }

    let payload = ShutdownRequestPayload { action };
    if let Err(error) = app.emit_to(MAIN_WINDOW_LABEL, SHUTDOWN_REQUESTED_EVENT, payload) {
        let mut handshake = state.lock().expect("shutdown handshake lock poisoned");
        handshake.requested = None;
        eprintln!("Failed to request a durable Junban shutdown: {error}");
        show_main_window(app);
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
        let mut handshake = state
            .lock()
            .map_err(|_| "shutdown handshake lock poisoned")?;
        if let Some(requested) = handshake.requested {
            if requested != action {
                return Err("Renderer shutdown action did not match the native request".into());
            }
        }
        handshake.requested = None;
        handshake.approved = true;
    }

    match action {
        ShutdownAction::Quit => app.exit(0),
        ShutdownAction::Restart => app.restart(),
    }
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

    let pending = app
        .state::<Mutex<ShutdownHandshake>>()
        .lock()
        .map_err(|_| "shutdown handshake lock poisoned")?
        .requested;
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
        .manage(Mutex::new(ShutdownHandshake::default()))
        .invoke_handler(tauri::generate_handler![
            complete_shutdown,
            cancel_shutdown,
            renderer_ready_for_shutdown,
            durable_ensure_database_directory,
            durable_write_database_temp,
            durable_write_save_marker_temp,
            durable_write_migration_backup_temp,
            durable_rename_database_artifact,
            durable_remove_database_artifact
        ])
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            #[cfg(target_os = "macos")]
            {
                app.handle()
                    .set_activation_policy(tauri::ActivationPolicy::Regular)?;
                app.handle().set_dock_visibility(true)?;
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

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Failed to build ASF Junban.")
        .run(|app, event| match event {
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::CloseRequested { api, .. },
                ..
            } if label == MAIN_WINDOW_LABEL => {
                // Closing the main window is explicitly close-to-tray, not a
                // process teardown and therefore not a durability boundary.
                api.prevent_close();
                hide_main_window(app);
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
    use super::{ShutdownAction, ShutdownRequestPayload};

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
}
