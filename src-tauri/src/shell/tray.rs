//! Native menu and tray entry points let a hidden workspace window be reopened
//! or the owner be stopped explicitly.

use super::*;
use tauri::{
    menu::MenuBuilder,
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

#[cfg(target_os = "macos")]
pub(super) fn mac_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem};
    // Muda's predefined Quit sends terminate: directly to NSApplication,
    // bypassing the owner drain. Preserve the other standard Cocoa menus.
    let menu = Menu::default(app)?;
    if let Some(application) = menu
        .items()?
        .first()
        .and_then(|item| item.as_submenu())
        .cloned()
    {
        let items = application.items()?;
        if let Some(quit) = items.last() {
            application.remove(quit)?;
        }
        application.append(&MenuItem::with_id(
            app,
            "application-quit",
            "Quit Junban",
            true,
            Some("Cmd+Q"),
        )?)?;
    }
    Ok(menu)
}

pub(super) fn setup(app: &AppHandle) -> tauri::Result<()> {
    let menu = MenuBuilder::new(app)
        .text("show", "Show Junban")
        .text("hide", "Hide Junban")
        .text("capture", "Quick Capture")
        .separator()
        .text("quit", "Quit Junban")
        .build()?;

    let mut tray = TrayIconBuilder::with_id("junban")
        .menu(&menu)
        .tooltip("Junban")
        .show_menu_on_left_click(false);
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon_templated(icon.clone());
    }
    tray.on_menu_event(|app, event| match event.id().as_ref() {
        "show" => activate(app, Launch::Main),
        "capture" => activate(app, Launch::Capture),
        "hide" => {
            if app.state::<Desktop>().has_tray.load(Ordering::Acquire)
                && let Some(w) = app.get_webview_window("main")
            {
                app.state::<Desktop>().clear_interaction();
                let _ = w.hide();
            }
        }
        "quit" => quit(app),
        _ => (),
    })
    .on_tray_icon_event(|tray, event| {
        if matches!(
            event,
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
        ) {
            activate(tray.app_handle(), Launch::Main);
        }
    })
    .build(app)?;
    Ok(())
}

#[cfg(target_os = "linux")]
pub(super) mod host;
