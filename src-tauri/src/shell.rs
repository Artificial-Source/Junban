//! The Tauri process owns one hosted workspace; windows never own a server.
mod clipboard;
mod controls;
mod downloads;
mod draft;
mod login;
#[cfg(target_os = "macos")]
mod mac_instance;
mod notifications;
mod shortcut;
mod tray;
mod updates;
mod views;

use junban_server::{HostedConfig, HostedOwner, default_profile_dir};
use std::{
    path::{Path, PathBuf},
    process::Command,
    sync::{
        Mutex as StdMutex,
        atomic::{AtomicU8, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, Url, WebviewWindow};
use tauri_plugin_updater::Update;
use tokio::sync::{MappedMutexGuard, Mutex, MutexGuard, oneshot};

const ACTIVE: u8 = 0;
const STOPPING: u8 = 1;
const RESTART_ONLY: u8 = 2;
const EXIT: u8 = 3;
const PLUGIN_WARNING: &str = "Plugins cannot run from this installation. Reinstall Junban in a trusted location. Your tasks and backups remain available.";
struct Session {
    owner: HostedOwner,
    restored: tokio::sync::watch::Receiver<bool>,
    profile: PathBuf,
    origin: String,
    proof: String,
}
struct Desktop {
    session: std::sync::Arc<Mutex<Option<Session>>>,
    phase: AtomicU8,
    binary: std::io::Result<PathBuf>,
    installation_blocked: tokio::sync::watch::Receiver<bool>,
    has_tray: std::sync::atomic::AtomicBool,
    clipboard: clipboard::Clipboard,
    shortcut: Mutex<shortcut::ShortcutStateOs>,
    gestures: views::Gestures,
    voice: StdMutex<Option<Instant>>,
    downloads: StdMutex<downloads::Downloads>,
    update_configured: bool,
    offer: Mutex<Option<Update>>,
    destruction: StdMutex<Option<oneshot::Sender<()>>>,
}
impl Desktop {
    fn running(&self) -> bool {
        self.phase.load(Ordering::Acquire) == ACTIVE
    }
    fn reachable(&self, launch: Launch) -> Launch {
        if launch == Launch::Hidden && !self.has_tray.load(Ordering::Acquire) {
            Launch::Main
        } else {
            launch
        }
    }
    fn clear_interaction(&self) {
        self.gestures.clear();
        self.voice.lock().expect("voice lock").take();
    }
    async fn admit(
        &self,
        window: &WebviewWindow,
        label: &str,
    ) -> Result<MappedMutexGuard<'_, Session>, String> {
        let slot = self.session.lock().await;
        let url = window.url().map_err(err)?;
        MutexGuard::try_map(slot, |s| {
            s.as_mut().filter(|s| {
                self.running()
                    && !(label == "capture" && *s.restored.borrow())
                    && window.label() == label
                    && views::document(label, &url, s.owner.address.port())
            })
        })
        .map_err(|_| "Not the active Junban document".into())
    }
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Launch {
    Main,
    Hidden,
    Capture,
}
fn intent(mut args: impl Iterator<Item = impl AsRef<std::ffi::OsStr>>) -> Launch {
    match (args.next(), args.next()) {
        (Some(arg), None) if arg.as_ref() == "--hidden" => Launch::Hidden,
        (Some(arg), None) if arg.as_ref() == "--quick-capture" => Launch::Capture,
        _ => Launch::Main,
    }
}
async fn open(app: &AppHandle, launch: Launch) -> Result<(), String> {
    let desktop = app.state::<Desktop>();
    let mut slot = desktop.session.lock().await;
    if !desktop.running() {
        return Err("Junban is stopping".into());
    }
    if let Some(s) = slot.as_ref() {
        return views::open(app, s, desktop.reachable(launch)).map_err(err);
    }
    let profile = default_profile_dir();
    let config = HostedConfig {
        profile_dir: profile.clone(),
        bind: ([127, 0, 0, 1], 4219).into(),
        web_dir: Some(app.path().resource_dir().map_err(err)?.join("dist")),
        desktop: true,
        additional_hosts: Vec::new(),
        presenter: Some(Box::<notifications::Reminders>::default()),
    };
    let trusted = junban_server::plugin_host_process::desktop_installation_trusted(
        desktop.binary.as_deref().unwrap_or_else(|_| Path::new("")),
    );
    let owner = if trusted {
        HostedOwner::start(config).await
    } else {
        HostedOwner::start_without_plugins(config).await
    }
    .map_err(err)?;
    if owner.mode == junban_server::OwnerMode::Normal {
        desktop.shortcut.lock().await.load(app, &owner).await;
    }
    let session = slot.insert(Session {
        origin: format!("http://{}", owner.address),
        restored: owner.restart_required_signal(),
        owner,
        profile,
        proof: uuid::Uuid::new_v4().to_string(),
    });
    if let Err(e) = views::grant(app, session)
        .and_then(|()| views::open(app, session, desktop.reachable(launch)))
    {
        destroy_privileged(app).await?;
        slot.take()
            .expect("started owner")
            .owner
            .shutdown()
            .await
            .map_err(err)?;
        return Err(err(e));
    }
    let mut restored = session.restored.clone();
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if restored.wait_for(|complete| *complete).await.is_err() {
            return;
        }
        let desktop = handle.state::<Desktop>();
        let slot = desktop.session.lock().await;
        if let Some(session) = slot.as_ref()
            && desktop.running()
            && restored.same_channel(&session.restored)
        {
            desktop.clear_interaction();
            if let Err(error) = views::show_restored(&handle, session).await {
                report(&handle, &error);
            }
        }
    });
    Ok(())
}
fn activate(app: &AppHandle, launch: Launch) {
    if let Some(w) = app.get_webview_window("boot") {
        if launch != Launch::Hidden {
            let _ = views::show(&w);
        }
        return;
    }
    if app.try_state::<Desktop>().is_none_or(|s| !s.running()) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = open(&app, launch).await
            && app.state::<Desktop>().running()
        {
            report(&app, &e);
        }
    });
}
fn report(app: &AppHandle, text: &str) {
    if let Err(e) = views::boot(app, text) {
        eprintln!("Junban startup: {text}; cannot show startup window: {e}");
    }
}
fn boot_command(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "boot" && window.url().is_ok_and(|u| views::boot_url(&u)) {
        Ok(())
    } else {
        Err("Not the startup window".into())
    }
}
#[tauri::command]
async fn retry_start(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    boot_command(&window)?;
    if app.state::<Desktop>().phase.load(Ordering::Acquire) == RESTART_ONLY {
        return transition(&app, Next::Restart).await;
    }
    open(&app, Launch::Main).await?;
    window.destroy().map_err(err)
}
#[tauri::command]
fn quit_startup(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    boot_command(&window)?;
    quit(&app);
    Ok(())
}

enum Next {
    Quit,
    Restart,
    Install(Box<Update>, Vec<u8>),
}
fn quit(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = transition(&app, Next::Quit).await;
    });
}
fn show_main_if_unreachable(app: &AppHandle) {
    let desktop = app.state::<Desktop>();
    if !desktop.has_tray.load(Ordering::Acquire)
        && desktop.running()
        && app
            .get_webview_window("main")
            .is_none_or(|w| !w.is_visible().unwrap_or(false))
    {
        activate(app, Launch::Main);
    }
}
async fn destroy_privileged(app: &AppHandle) -> Result<(), String> {
    let desktop = app.state::<Desktop>();
    let views = ["main", "capture"]
        .into_iter()
        .filter_map(|label| app.get_webview_window(label))
        .collect::<Vec<_>>();
    if views.is_empty() {
        return Ok(());
    }
    let (tx, rx) = oneshot::channel();
    *desktop.destruction.lock().expect("destruction lock") = Some(tx);
    for w in views {
        w.destroy().map_err(err)?;
    }
    // Destroy queues work. Wait until the event loop has processed Destroyed
    // and the manager has removed BOTH webviews before giving up their port.
    tokio::time::timeout(Duration::from_secs(10), rx)
        .await
        .map_err(|_| "Could not close Junban's windows; the owner is still running")?
        .map_err(err)
}
#[cfg(not(target_os = "macos"))]
async fn release_singleton(app: &AppHandle) -> Result<(), String> {
    let (tx, rx) = oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        tauri_plugin_single_instance::destroy(&handle);
        let _ = tx.send(());
    })
    .map_err(err)?;
    rx.await.map_err(err)
}
fn visible_successor(binary: &Path) -> Command {
    let command = Command::new(binary);
    #[cfg(target_os = "macos")]
    let command = {
        use std::os::unix::process::CommandExt;
        use std::process::Stdio;
        let mut command = command;
        // A successor of a LaunchAgent must outlive launchd's old job group.
        command
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        command
    };
    command
}
async fn transition(app: &AppHandle, next: Next) -> Result<(), String> {
    let desktop = app.state::<Desktop>();
    let previous = desktop
        .phase
        .try_update(Ordering::AcqRel, Ordering::Acquire, |p| {
            (p == ACTIVE || (p == RESTART_ONLY && !matches!(next, Next::Install(..))))
                .then_some(STOPPING)
        })
        .map_err(|_| "Junban is already restarting or stopping")?;
    let mut slot = desktop.session.lock().await;
    desktop.clear_interaction();
    let close = async {
        if let Some(s) = slot.as_ref().filter(|s| *s.restored.borrow()) {
            // Restart/Quit can win the session lock ahead of the restore watcher.
            draft::preserve(app, s).await?;
        }
        destroy_privileged(app).await
    };
    if let Err(e) = close.await {
        desktop.phase.store(previous, Ordering::Release);
        report(app, &e);
        return Err(e);
    }
    let publication = desktop.downloads.lock().expect("download lock").drain();
    if let Some(publication) = publication {
        let _ = publication.await;
    }
    let result = finish_transition(app, slot.take(), next).await;
    match result {
        Ok(()) => {
            desktop.phase.store(EXIT, Ordering::Release);
            app.exit(0);
            Ok(())
        }
        Err(e) => {
            desktop.phase.store(RESTART_ONLY, Ordering::Release);
            report(app, &e);
            Err(e)
        }
    }
}

async fn finish_transition(
    app: &AppHandle,
    session: Option<Session>,
    next: Next,
) -> Result<(), String> {
    if let Some(session) = session {
        session.owner.shutdown().await.map_err(err)?;
    }
    if matches!(next, Next::Quit) {
        return Ok(());
    }
    let desktop = app.state::<Desktop>();
    let binary = desktop.binary.as_ref().map_err(err)?;
    #[cfg(windows)]
    release_singleton(app).await?;
    if let Next::Install(update, bytes) = next {
        let installed = tokio::task::spawn_blocking(move || update.install(bytes))
            .await
            .map_err(err)?;
        installed.map_err(|error| {
            format!("Installation failed: {error}. Reopen Junban or reinstall without deleting your data.")
        })?;
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    release_singleton(app).await?;
    visible_successor(binary).spawn().map_err(|error| {
        format!(
            "Could not open installed Junban: {error}. Retry to restart, or open Junban manually."
        )
    })?;
    Ok(())
}

/// GTK3 draws LCD subpixel text when the desktop prefers it (GNOME's
/// `font-antialiasing=rgba`). Under Wayland the compositor then resamples the
/// fractionally scaled buffer, and the subpixel colours become fringes around
/// every glyph. Grayscale antialiasing stays sharp at every scale and assumes
/// nothing about the panel layout. Only Junban's own GTK settings change.
/// Call it after the toolkit starts and before any webview exists: WebKit
/// reads the setting when it creates a view.
#[cfg(target_os = "linux")]
fn use_grayscale_text() {
    use gtk::prelude::GtkSettingsExt;
    if let Some(settings) = gtk::Settings::default() {
        settings.set_gtk_xft_rgba(Some("none"));
    }
}

pub fn run() {
    let context = tauri::generate_context!();
    let configured = updates::configuration(context.config().plugins.0.get("updater")).is_some();
    let initial = std::sync::Arc::new(StdMutex::new(intent(std::env::args_os().skip(1))));
    #[cfg(target_os = "macos")]
    let primary = match mac_instance::Primary::enter(*initial.lock().expect("initial intent")) {
        Ok(Some(instance)) => instance,
        Ok(None) => return,
        Err(error) => {
            eprintln!("Cannot establish this user's Junban instance: {error}");
            std::process::exit(1);
        }
    };
    #[cfg(target_os = "macos")]
    let mut builder = tauri::Builder::default();
    #[cfg(not(target_os = "macos"))]
    let pending = initial.clone();
    #[cfg(not(target_os = "macos"))]
    let mut builder = tauri::Builder::default().plugin(tauri_plugin_single_instance::init(
        move |app, args, _| {
            let launch = intent(args.iter().skip(1));
            if launch != Launch::Hidden {
                let mut queued = pending.lock().expect("startup intent lock");
                if app.try_state::<Desktop>().is_some() {
                    drop(queued);
                    activate(app, launch);
                } else {
                    *queued = launch;
                }
            }
        },
    ));
    #[cfg(target_os = "macos")]
    {
        builder = builder.plugin(
            tauri_plugin_autostart::Builder::new()
                .app_name("Junban")
                .arg("--hidden")
                .build(),
        );
    }
    #[cfg(target_os = "macos")]
    {
        builder = builder.menu(tray::mac_menu).on_menu_event(|app, event| {
            if event.id().as_ref() == "application-quit" {
                quit(app);
            }
        });
    }
    if configured {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }
    let app = builder
        .setup(move |app| {
            let launch = initial.lock().expect("startup intent lock");
            let has_tray = match tray::setup(app.handle()) {
                Ok(()) => true,
                Err(e) => {
                    eprintln!("Tray unavailable; Junban will remain accessible as a window: {e}");
                    false
                }
            };
            let shortcut = shortcut::ShortcutStateOs::setup(app.handle(), |app| {
                activate(app, Launch::Capture)
            });
            let mut blocked = junban_server::plugin_host_process::desktop_installation_blocked();
            let installation_blocked = blocked.clone();
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                // A failed check is sticky until exit. A main opened after this
                // notification sees the exact same value in desktop_status.
                if blocked.wait_for(|blocked| *blocked).await.is_ok() {
                    let _ = handle.emit_to("main", "desktop:plugin-warning", ());
                }
            });
            app.manage(Desktop {
                session: Default::default(),
                phase: AtomicU8::new(ACTIVE),
                // Junban ships a deb on Linux, never an AppImage. The image
                // the OS started, not a launcher's APPIMAGE environment, owns
                // our trust check, login registration, and restart target.
                binary: tauri::utils::platform::current_exe(),
                installation_blocked,
                has_tray: has_tray.into(),
                clipboard: Default::default(),
                shortcut: Mutex::new(shortcut),
                gestures: Default::default(),
                voice: Default::default(),
                downloads: Default::default(),
                update_configured: configured,
                offer: Mutex::new(None),
                destruction: Default::default(),
            });
            #[cfg(target_os = "linux")]
            tray::host::watch(app.handle());
            #[cfg(target_os = "macos")]
            primary.listen(app.handle());
            activate(app.handle(), *launch);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            retry_start,
            quit_startup,
            controls::desktop_bootstrap,
            controls::desktop_status,
            controls::desktop_window_action,
            controls::desktop_quit,
            controls::desktop_set_autostart,
            controls::desktop_set_shortcut,
            controls::desktop_copy_token,
            controls::desktop_rotate_token,
            controls::desktop_open_capture,
            controls::desktop_recovered_capture_draft,
            controls::desktop_clear_recovered_capture_draft,
            controls::desktop_hide_capture,
            controls::desktop_voice_session,
            controls::desktop_admit_microphone,
            controls::desktop_trusted_gesture,
            controls::desktop_prepare_download,
            controls::desktop_bind_download,
            controls::desktop_finish_download,
            controls::desktop_check_update,
            controls::desktop_install_update,
            controls::desktop_restart
        ])
        .on_window_event(|window, event| {
            let app = window.app_handle();
            // Only the Linux and Windows custom frame listens for this; macOS
            // keeps its native traffic lights.
            #[cfg(any(target_os = "linux", windows))]
            if matches!(event, tauri::WindowEvent::Resized(_))
                && window.label() == "main"
                && let Ok(maximized) = window.is_maximized()
            {
                let _ = app.emit_to("main", "desktop:window-state", maximized);
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let desktop = app.state::<Desktop>();
                if window.label() == "boot"
                    || (window.label() == "main" && !desktop.has_tray.load(Ordering::Acquire))
                {
                    quit(app);
                } else {
                    if window.label() == "main" {
                        desktop.clear_interaction();
                    }
                    let _ = window.hide();
                    if window.label() == "capture" {
                        show_main_if_unreachable(app);
                    }
                }
            }
        })
        .build(context)
        .expect("could not initialize Junban desktop");
    // Tao has started GTK, and the setup hook that creates the first webview has not run yet.
    #[cfg(target_os = "linux")]
    use_grayscale_text();
    // Tao applies its startup policy before the Ready/setup callback. Set it
    // before run so login has no Dock flash even with no webview at all.
    #[cfg(target_os = "macos")]
    let app = {
        let mut app = app;
        app.set_activation_policy(tauri::ActivationPolicy::Accessory);
        app.set_dock_visibility(false);
        app
    };
    app.run(|app, event| match event {
        RunEvent::MainEventsCleared => {
            if let Some(s) = app.try_state::<Desktop>() {
                let mut barrier = s.destruction.lock().expect("destruction lock");
                if barrier.is_some()
                    && app.get_webview_window("main").is_none()
                    && app.get_webview_window("capture").is_none()
                    && let Some(tx) = barrier.take()
                {
                    let _ = tx.send(());
                }
            }
        }
        RunEvent::ExitRequested { api, code, .. }
            if app
                .try_state::<Desktop>()
                .is_some_and(|s| s.phase.load(Ordering::Acquire) != EXIT) =>
        {
            api.prevent_exit();
            if code.is_some() {
                quit(app);
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => activate(app, Launch::Main),
        _ => (),
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restart_of_hidden_or_capture_launch_is_explicitly_visible() {
        assert_eq!(intent(["--hidden"].into_iter()), Launch::Hidden);
        assert_eq!(intent(["--quick-capture"].into_iter()), Launch::Capture);
        assert_eq!(intent(["--hidden", "other"].into_iter()), Launch::Main);
        let cmd = visible_successor(Path::new("/installed/junban"));
        assert_eq!(cmd.get_program(), "/installed/junban");
        assert_eq!(intent(cmd.get_args()), Launch::Main);
        assert_eq!(cmd.get_args().count(), 0);
    }

    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "requires an isolated GTK display; run by the desktop package workflow"]
    fn linux_text_is_grayscale_even_when_the_desktop_prefers_lcd() {
        use gtk::{gdk::cairo::Antialias, prelude::GtkSettingsExt};

        gtk::init().expect("use xvfb-run for native Linux tests");
        let settings = gtk::Settings::default().expect("GTK settings of the live display");
        // What a GNOME session with `font-antialiasing=rgba` hands to GTK.
        settings.set_gtk_xft_antialias(1);
        settings.set_gtk_xft_rgba(Some("rgb"));
        let screen = gtk::gdk::Screen::default().expect("default screen");
        let desktop = screen.font_options().expect("screen font options");
        assert_eq!(desktop.antialias(), Antialias::Subpixel);

        use_grayscale_text();

        assert_eq!(settings.gtk_xft_rgba().as_deref(), Some("none"));
        // The options WebKit reads when it creates a view.
        let applied = screen.font_options().expect("screen font options");
        assert_eq!(applied.antialias(), Antialias::Gray);
    }
}
