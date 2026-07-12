use tauri::Manager;

const MAIN_WINDOW_LABEL: &str = "main";
const TRAY_ID: &str = "junban";
const TRAY_SHOW_ID: &str = "tray-show";
const TRAY_HIDE_ID: &str = "tray-hide";
const TRAY_QUIT_ID: &str = "tray-quit";
const TRAY_ICON: tauri::image::Image<'_> = tauri::include_image!("./icons/tray-template.png");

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

fn handle_tray_menu_event<R: tauri::Runtime>(app: &tauri::AppHandle<R>, id: &tauri::menu::MenuId) {
    if id == TRAY_SHOW_ID {
        show_main_window(app);
    } else if id == TRAY_HIDE_ID {
        hide_main_window(app);
    } else if id == TRAY_QUIT_ID {
        app.exit(0);
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_process::init())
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
                api.prevent_close();
                hide_main_window(app);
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
