use tauri::Manager;

const MAIN_WINDOW_LABEL: &str = "main";

fn show_main_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn run() {
    tauri::Builder::default()
        .on_tray_icon_event(|app, event| {
            if matches!(
                event,
                tauri::tray::TrayIconEvent::Click {
                    button_state: tauri::tray::MouseButtonState::Up,
                    ..
                }
            ) {
                show_main_window(app);
            }
        })
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            #[cfg(not(target_os = "macos"))]
            let _ = app;

            #[cfg(target_os = "macos")]
            {
                app.handle()
                    .set_activation_policy(tauri::ActivationPolicy::Regular)?;
                app.handle().set_dock_visibility(true)?;
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Failed to build ASF Junban.")
        .run(|app, event| {
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);

            #[cfg(target_os = "macos")]
            match event {
                tauri::RunEvent::WindowEvent {
                    label,
                    event: tauri::WindowEvent::CloseRequested { api, .. },
                    ..
                } if label == MAIN_WINDOW_LABEL => {
                    api.prevent_close();
                    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                        let _ = window.hide();
                    }
                }
                tauri::RunEvent::Reopen {
                    has_visible_windows,
                    ..
                } => {
                    if !has_visible_windows {
                        show_main_window(app);
                    }
                }
                _ => {}
            }
        });
}
