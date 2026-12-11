//! Create and navigate webviews within their assigned document and loopback
//! origin. A window label alone is not authority for native actions.

use super::{Desktop, Launch, Session};
use junban_server::Theme;
use std::{
    io,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{
    AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    ipc::CapabilityBuilder,
    webview::{DownloadEvent, NewWindowResponse, PermissionKind, PermissionResponse},
    window::Color,
};
use tokio::sync::Notify;

pub(super) fn document(label: &str, url: &Url, port: u16) -> bool {
    let path = match label {
        "main" => "/",
        "capture" => "/capture.html",
        _ => return false,
    };
    url.port_or_known_default() == Some(port)
        && url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.path() == path
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
}
/// What a window shows before its page paints: the page's own backdrop
/// (`--color-surface-secondary` in `src/ui/themes`) for the saved appearance.
fn backdrop(theme: Theme, system: tauri::Theme) -> Color {
    match (theme, system) {
        (Theme::Dark, _) | (Theme::System, tauri::Theme::Dark) => Color(0x14, 0x14, 0x14, 0xff),
        (Theme::Nord, _) => Color(0x3b, 0x42, 0x52, 0xff),
        _ => Color(0xf5, 0xf5, 0xf7, 0xff),
    }
}
pub(super) fn boot_url(url: &Url) -> bool {
    let authority = if cfg!(windows) {
        ("http", Some("tauri.localhost"))
    } else {
        ("tauri", Some("localhost"))
    };
    (url.scheme(), url.host_str()) == authority
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(url.path(), "" | "/" | "/index.html")
        && url.query().is_none()
}
#[derive(Clone, Copy)]
pub(super) enum Action {
    Download,
    Voice,
    Copy,
    Rotate,
    Install,
}
// This pairs an action with a recent physical click in our own UI. It is not
// an authority boundary against compromised same-document renderer code.
#[derive(Default)]
pub(super) struct Gestures {
    slots: [(Mutex<Option<Instant>>, Notify); 5],
}
impl Gestures {
    pub fn record(&self, action: Action) {
        let (slot, wake) = &self.slots[action as usize];
        *slot.lock().expect("gesture lock") = Some(Instant::now());
        wake.notify_one();
    }
    pub async fn consume(&self, action: Action) -> Result<(), String> {
        let (slot, wake) = &self.slots[action as usize];
        // The trusted capture listener and React handler invoke separately;
        // Tokio may schedule the actual command ahead of its gesture proof.
        tokio::time::timeout(Duration::from_millis(700), async {
            loop {
                if slot
                    .lock()
                    .expect("gesture lock")
                    .take()
                    .is_some_and(|t| t.elapsed() < Duration::from_secs(2))
                {
                    break;
                }
                wake.notified().await;
            }
        })
        .await
        .map_err(|_| "Please use the button in the main Junban window".to_string())
    }
    pub fn clear(&self) {
        for (slot, _) in &self.slots {
            slot.lock().expect("gesture lock").take();
        }
    }
}
pub(super) const MAIN_PERMISSIONS: &[&str] = &[
    "allow-desktop-bootstrap",
    "allow-desktop-status",
    "allow-desktop-window-action",
    "allow-desktop-set-autostart",
    "allow-desktop-set-shortcut",
    "allow-desktop-copy-token",
    "allow-desktop-rotate-token",
    "allow-desktop-quit",
    "allow-desktop-open-capture",
    "allow-desktop-voice-session",
    "allow-desktop-restart",
    "allow-desktop-check-update",
    "allow-desktop-install-update",
    "allow-desktop-trusted-gesture",
    "allow-desktop-prepare-download",
    "allow-desktop-bind-download",
    "allow-desktop-finish-download",
    "core:event:allow-listen",
    "core:event:allow-unlisten",
    "allow-desktop-admit-microphone",
];
pub(super) fn grant(app: &AppHandle, session: &Session) -> tauri::Result<()> {
    // Fetch IPC carries the Origin header (no document path). Navigation and
    // each application command independently check the live document path.
    for (label, permissions) in [
        ("main", MAIN_PERMISSIONS),
        (
            "capture",
            &[
                "allow-desktop-bootstrap",
                "allow-desktop-hide-capture",
                "allow-desktop-quit",
                "allow-desktop-recovered-capture-draft",
                "allow-desktop-clear-recovered-capture-draft",
            ][..],
        ),
    ] {
        let mut c = CapabilityBuilder::new(format!("{label}-{}", session.owner.instance_id))
            .webview(label)
            .remote(session.origin.clone())
            .local(false);
        for p in permissions {
            c = c.permission(*p);
        }
        app.add_capability(c)?;
    }
    Ok(())
}
const CAPTURE_WIDTH: i32 = 680;
const CAPTURE_HEIGHT: i32 = 140;

pub(super) fn show(window: &WebviewWindow) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    if window.label() != "capture" {
        window
            .app_handle()
            .set_activation_policy(tauri::ActivationPolicy::Regular)?;
    }
    window.unminimize()?;
    window.show()?;
    if window.label() == "capture"
        && let Some(monitor) = window.current_monitor()?
    {
        // A newly mapped GTK window need not have a current outer-size
        // configure event. Center using the capture's known logical size.
        let work = monitor.work_area();
        let size = tauri::LogicalSize::new(CAPTURE_WIDTH, CAPTURE_HEIGHT)
            .to_physical::<i32>(monitor.scale_factor());
        window.set_position(tauri::PhysicalPosition::new(
            work.position.x + (work.size.width as i32 - size.width) / 2,
            work.position.y + (work.size.height as i32 - size.height) / 2,
        ))?;
    }
    window.set_focus()
}
pub(super) async fn show_restored(app: &AppHandle, session: &Session) -> Result<(), String> {
    if let Some(capture) = app.get_webview_window("capture") {
        super::draft::preserve(app, session).await?;
        capture.destroy().map_err(super::err)?;
    }
    if let Some(main) = app.get_webview_window("main") {
        // Reload even when the path has not changed: after external restore
        // the owner serves only the restart document at the current URL.
        let (send, recv) = tokio::sync::oneshot::channel();
        let window = main.clone();
        main.run_on_main_thread(move || {
            let result = (|| {
                window.set_decorations(true)?;
                #[cfg(target_os = "macos")]
                {
                    use objc2_app_kit::{NSWindow, NSWindowStyleMask, NSWindowTitleVisibility};
                    // SAFETY: this is Tauri's live NSWindow, on its GUI thread.
                    #[allow(unsafe_code)]
                    let ns = unsafe { &*window.ns_window()?.cast::<NSWindow>() };
                    ns.setStyleMask(ns.styleMask() - NSWindowStyleMask::FullSizeContentView);
                    ns.setTitlebarAppearsTransparent(false);
                    ns.setTitleVisibility(NSWindowTitleVisibility::Visible);
                }
                window.reload()?;
                show(&window)
            })();
            let _ = send.send(result.map_err(super::err));
        })
        .map_err(super::err)?;
        recv.await.map_err(super::err)?
    } else {
        open(app, session, Launch::Main).map_err(super::err)
    }
}
pub(super) fn open(app: &AppHandle, session: &Session, launch: Launch) -> tauri::Result<()> {
    let (label, path) = match launch {
        Launch::Hidden => return Ok(()),
        Launch::Main => ("main", "/"),
        Launch::Capture
            if *session.restored.borrow()
                || session.owner.mode == junban_server::OwnerMode::Recovery =>
        {
            ("main", "/")
        }
        Launch::Capture => ("capture", "/capture.html"),
    };
    if let Some(window) = app.get_webview_window(label) {
        return show(&window);
    }
    let origin = &session.origin;
    let url = Url::parse(&format!("{origin}{path}")).expect("loopback address");
    // Set the Linux compositing policy before navigating: changing it during a
    // live navigation can leave WebKit showing a blank document.
    #[cfg(target_os = "linux")]
    let initial_url = Url::parse("about:blank").expect("static URL");
    #[cfg(not(target_os = "linux"))]
    let initial_url = url;
    let port = session.owner.address.port();
    let app_nav = app.clone();
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(initial_url))
        .visible(false)
        .user_agent("JunbanDesktop")
        .on_navigation(move |url| {
            let allowed = document(label, url, port);
            if allowed && label == "main" {
                let d = app_nav.state::<Desktop>();
                d.clear_interaction();
                d.downloads.lock().expect("download lock").cancel_pending();
            }
            allowed
        })
        .on_new_window(|_, _| NewWindowResponse::Deny);
    #[cfg(any(target_os = "linux", windows))]
    {
        builder = builder.initialization_script(include_str!("quit-key.js"));
    }
    // GTK attaches download policies to a WebContext, not to an individual view.
    #[cfg(target_os = "linux")]
    {
        builder = builder.data_directory(app.path().app_cache_dir()?.join("webviews").join(label));
    }
    #[cfg(windows)]
    {
        // WebView2 policies belong to each webview. Share its browser process
        // pool across the two workspace documents, but not with the boot page.
        builder = builder.data_directory(app.path().app_cache_dir()?.join("webviews/app"));
    }
    if label == "main" {
        let custom_frame =
            session.owner.mode == junban_server::OwnerMode::Normal && !*session.restored.borrow();
        #[cfg(any(target_os = "linux", windows))]
        {
            builder = builder.decorations(!custom_frame);
        }
        #[cfg(target_os = "macos")]
        if custom_frame {
            builder = builder
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true);
        }
        let js = include_str!("gestures.js")
            .replace("__ORIGIN__", &serde_json::to_string(&origin).unwrap())
            .replace("__PROOF__", &serde_json::to_string(&session.proof).unwrap());
        // Read by public/boot.js so the placeholder in index.html starts in the saved theme.
        let theme = format!(
            "window.__JUNBAN_THEME__ = {};",
            serde_json::to_string(session.theme.as_str()).unwrap()
        );
        builder = builder
            .initialization_script(theme)
            .title("Junban")
            // Workspace drags belong to HTML; Junban imports files through a picker.
            .disable_drag_drop_handler()
            .inner_size(1200., 800.)
            .min_inner_size(800., 600.)
            .initialization_script(js)
            .on_permission_request(move |web, kind| {
                // Native-document CSP forbids subframes; this callback has NO frame origin.
                let state = web.state::<Desktop>();
                if kind == PermissionKind::Microphone
                    && state.running()
                    && web.url().is_ok_and(|u| document(web.label(), &u, port))
                    && state
                        .voice
                        .lock()
                        .expect("voice lock")
                        .is_some_and(|t| t > Instant::now())
                {
                    PermissionResponse::Allow
                } else {
                    PermissionResponse::Deny
                }
            })
            .on_download(move |web, event| {
                let state = web.state::<Desktop>();
                let mut d = state.downloads.lock().expect("download lock");
                match event {
                    DownloadEvent::Requested { url, destination }
                        if state.running()
                            && web.url().is_ok_and(|u| document(web.label(), &u, port)) =>
                    {
                        if let Some(path) = web.path().download_dir().ok().and_then(|dir| {
                            #[cfg(windows)]
                            {
                                d.requested(&url, &dir, &web.path().app_local_data_dir().ok()?)
                            }
                            #[cfg(not(windows))]
                            {
                                d.requested(&url, &dir)
                            }
                        }) {
                            *destination = path;
                            true
                        } else {
                            false
                        }
                    }
                    DownloadEvent::Finished { url, success, .. } => {
                        d.finished(&url, success);
                        true
                    }
                    _ => false,
                }
            });
    } else {
        builder = builder
            .title("Junban Quick Capture")
            .inner_size(f64::from(CAPTURE_WIDTH), f64::from(CAPTURE_HEIGHT))
            .center()
            .decorations(false)
            .always_on_top(true)
            .resizable(false)
            .skip_taskbar(true)
            .on_permission_request(|_, _| PermissionResponse::Deny)
            .on_download(|_, _| false);
    }
    let window = builder.build()?;
    window.set_background_color(Some(backdrop(
        session.theme,
        window.theme().unwrap_or(tauri::Theme::Light),
    )))?;
    #[cfg(junban_startup_faults)]
    super::startup_fault()?;
    #[cfg(target_os = "linux")]
    window.with_webview(move |platform| {
        use webkit2gtk::{WebViewExt, glib::prelude::ObjectExt};
        let view = platform.inner();
        configure_workspace_view(&view, label == "main");
        if label == "capture" {
            // Nonresizable GTK windows use a 200px natural height without this request.
            view.set_property("height-request", CAPTURE_HEIGHT);
        }
        view.load_uri(url.as_str());
    })?;
    show(&window)
}

#[cfg(target_os = "linux")]
fn configure_workspace_view(view: &webkit2gtk::WebView, main: bool) {
    use webkit2gtk::{HardwareAccelerationPolicy, SettingsExt, WebViewExt};
    if let Some(settings) = view.settings() {
        // Neither task entry nor the task list needs dedicated GPU compositing surfaces.
        settings.set_hardware_acceleration_policy(HardwareAccelerationPolicy::Never);
        if main {
            settings.set_enable_media_stream(true);
        }
    }
}

fn render_boot(web: &WebviewWindow) -> tauri::Result<()> {
    let desktop = web.state::<Desktop>();
    let text = serde_json::to_string(&*desktop.boot_error.lock().expect("boot error lock"))
        .expect("error string");
    let restart = desktop.restart_only();
    web.eval(format!("showStartupError({text}, {restart})"))
}

pub(super) fn boot(app: &AppHandle, error: &str) -> tauri::Result<()> {
    let desktop = app.state::<Desktop>();
    error.clone_into(&mut desktop.boot_error.lock().expect("boot error lock"));
    if let Some(window) = app.get_webview_window("boot") {
        render_boot(&window)?;
        return show(&window);
    }
    let builder = WebviewWindowBuilder::new(app, "boot", WebviewUrl::App("index.html".into()));
    // An inaccessible profile is precisely when this page must still start.
    // Do not use the platform default (under AppData on GTK and WebView2).
    #[cfg(any(target_os = "linux", windows))]
    let builder = builder.data_directory(app.path().app_cache_dir()?.join("webviews/boot"));
    let w = builder
        .title("Junban")
        .inner_size(480., 300.)
        .resizable(false)
        .visible(false)
        .on_navigation(boot_url)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .on_download(|_, _| false)
        .on_page_load(|web, event| {
            if event.event() == tauri::webview::PageLoadEvent::Finished && boot_url(event.url()) {
                let _ = render_boot(&web);
            }
        })
        .build()?;
    show(&w)
}
fn safe_external(link: &str) -> Result<Url, String> {
    let u = Url::parse(link).map_err(|_| "Invalid link".to_string())?;
    if !matches!(u.scheme(), "http" | "https")
        || u.host().is_none()
        || !u.username().is_empty()
        || u.password().is_some()
    {
        return Err("Only HTTP(S) links without credentials can be opened".into());
    }
    Ok(u)
}
pub(super) fn open_external(link: &str) -> Result<(), String> {
    let url = safe_external(link)?;
    launch_url(&url).map_err(|e| format!("Could not open your browser: {e}"))
}
#[cfg(target_os = "linux")]
fn launch_url(url: &Url) -> io::Result<()> {
    use webkit2gtk::gio;
    gio::AppInfo::launch_default_for_uri(url.as_str(), None::<&gio::AppLaunchContext>)
        .map_err(io::Error::other)
}
#[cfg(target_os = "macos")]
fn launch_url(url: &Url) -> io::Result<()> {
    let status = std::process::Command::new("/usr/bin/open")
        .arg(url.as_str())
        .status()?;
    if status.success() {
        Ok(())
    } else {
        Err(io::Error::other("browser launch failed"))
    }
}
#[cfg(windows)]
#[allow(unsafe_code)]
fn launch_url(url: &Url) -> io::Result<()> {
    use std::ptr::null;
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let wide: Vec<u16> = url.as_str().encode_utf16().chain(Some(0)).collect();
    // SAFETY: wide is a live, NUL-terminated URL. The OS chooses the registered
    // HTTP(S) handler; there is no shell command line or separately parsed args.
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            null(),
            wide.as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        )
    } as isize;
    if result <= 32 {
        Err(io::Error::other("no browser could open this link"))
    } else {
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "requires an isolated WebKit display; run by the desktop package workflow"]
    fn workspace_uses_low_memory_compositing_and_keeps_voice() {
        use webkit2gtk::{
            HardwareAccelerationPolicy, SettingsExt, WebContext, WebView, WebViewExt,
        };

        gtk::init().expect("use xvfb-run for native Linux tests");
        let view = WebView::with_context(&WebContext::new_ephemeral());
        configure_workspace_view(&view, true);
        let settings = view.settings().expect("settings of the live WebKit view");
        assert_eq!(
            settings.hardware_acceleration_policy(),
            HardwareAccelerationPolicy::Never
        );
        assert!(settings.enables_media_stream());
    }

    #[test]
    fn window_backdrop_is_the_pages_own_background_in_every_theme() {
        // The page paints `--color-surface-secondary`; a window that starts in a
        // different colour would flash before the first paint.
        fn token(css: &str) -> Color {
            let hex = css
                .lines()
                .find_map(|line| line.trim().strip_prefix("--color-surface-secondary: #"))
                .and_then(|rest| rest.get(..6))
                .expect("surface-secondary token");
            let byte = |i: usize| u8::from_str_radix(&hex[i..i + 2], 16).unwrap();
            Color(byte(0), byte(2), byte(4), 0xff)
        }
        let light = token(include_str!("../../../src/ui/themes/light.css"));
        let dark = token(include_str!("../../../src/ui/themes/dark.css"));
        let nord = token(include_str!("../../../src/ui/themes/nord.css"));
        for system in [tauri::Theme::Light, tauri::Theme::Dark] {
            assert_eq!(backdrop(Theme::Light, system), light);
            assert_eq!(backdrop(Theme::Dark, system), dark);
            assert_eq!(backdrop(Theme::Nord, system), nord);
        }
        assert_eq!(backdrop(Theme::System, tauri::Theme::Light), light);
        assert_eq!(backdrop(Theme::System, tauri::Theme::Dark), dark);
    }

    #[test]
    fn native_authority_is_document_and_window_specific() {
        let origin = "http://127.0.0.1:4219";
        for (label, url, yes) in [
            ("main", "http://127.0.0.1:4219/#/settings", true),
            ("capture", "http://127.0.0.1:4219/capture.html", true),
            ("capture", "http://127.0.0.1:4219/", false),
            ("main", "http://127.0.0.1:4219/api/v1/tasks", false),
            ("main", "http://localhost:4219/", false),
            ("main", "http://user@127.0.0.1:4219/", false),
            ("main", "http://127.0.0.1:4220/", false),
            ("boot", "http://127.0.0.1:4219/", false),
        ] {
            assert_eq!(document(label, &Url::parse(url).unwrap(), 4219), yes);
        }
        assert!(!boot_url(&Url::parse(origin).unwrap()));
        for path in ["", "/", "/index.html"] {
            assert!(boot_url(
                &Url::parse(&format!(
                    "{}{path}",
                    if cfg!(windows) {
                        "http://tauri.localhost"
                    } else {
                        "tauri://localhost"
                    }
                ))
                .unwrap()
            ));
        }
    }
    #[test]
    fn only_web_links_without_credentials_can_leave_the_shell() {
        assert!(safe_external("https://example.org/help?q=a&b=c").is_ok());
        for link in [
            "file:///tmp/x",
            "https://a:b@example.org/",
            "javascript:1",
            "ms-settings:privacy",
            "data:text/html,abc",
        ] {
            assert!(safe_external(link).is_err());
        }
    }
}
