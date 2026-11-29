//! The Tauri process owns one hosted workspace; windows never own a server.
mod clipboard;
mod controls;
mod downloads;
mod login;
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
    profile: PathBuf,
    origin: String,
    proof: String,
}
struct Desktop {
    session: Mutex<Option<Session>>,
    phase: AtomicU8,
    binary: std::io::Result<PathBuf>,
    installation_blocked: tokio::sync::watch::Receiver<bool>,
    has_tray: bool,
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
    let launch = if !desktop.has_tray && launch == Launch::Hidden {
        Launch::Main
    } else {
        launch
    };
    if let Some(s) = slot.as_ref() {
        return views::open(app, s, launch).map_err(err);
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
        owner,
        profile,
        proof: uuid::Uuid::new_v4().to_string(),
    });
    if let Err(e) = views::grant(app, session).and_then(|()| views::open(app, session, launch)) {
        destroy_privileged(app).await?;
        slot.take()
            .expect("started owner")
            .owner
            .shutdown()
            .await
            .map_err(err)?;
        return Err(err(e));
    }
    Ok(())
}
fn activate(app: &AppHandle, launch: Launch) {
    if app.try_state::<Desktop>().is_none_or(|s| !s.running()) {
        return;
    }
    if let Some(w) = app.get_webview_window("boot") {
        if launch != Launch::Hidden {
            let _ = views::show(&w);
        }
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
    Command::new(binary)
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
    if let Err(e) = destroy_privileged(app).await {
        desktop.phase.store(previous, Ordering::Release);
        report(app, &e);
        return Err(e);
    }
    *desktop.downloads.lock().expect("download lock") = Default::default();
    let result = async {
        if let Some(s)=slot.take() { s.owner.shutdown().await.map_err(err)?; }
        if matches!(next,Next::Quit) { return Ok(()); }
        let binary = desktop.binary.as_ref().map_err(err)?;
        #[cfg(windows)] release_singleton(app).await?;
        if let Next::Install(update,bytes)=next {
            tokio::task::spawn_blocking(move || update.install(bytes)).await.map_err(err)?.map_err(|e|format!("Installation failed: {e}. You can reopen the installed version or reinstall without deleting your data."))?;
        }
        #[cfg(not(windows))] release_singleton(app).await?;
        visible_successor(binary).spawn().map_err(|e| format!("Could not open installed Junban: {e}. Retry to restart, or open Junban manually."))?;
        Ok::<_,String>(())
    }.await;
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

pub fn run() {
    let context = tauri::generate_context!();
    let configured = updates::configuration(context.config().plugins.0.get("updater")).is_some();
    let initial = std::sync::Arc::new(StdMutex::new(intent(std::env::args_os().skip(1))));
    let pending = initial.clone();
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
    #[cfg(not(target_os = "linux"))]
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
                session: Mutex::new(None),
                phase: AtomicU8::new(ACTIVE),
                binary: tauri::process::current_binary(&app.env()),
                installation_blocked,
                has_tray,
                clipboard: Default::default(),
                shortcut: Mutex::new(shortcut),
                gestures: Default::default(),
                voice: Default::default(),
                downloads: Default::default(),
                update_configured: configured,
                offer: Mutex::new(None),
                destruction: Default::default(),
            });
            activate(app.handle(), *launch);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            retry_start,
            quit_startup,
            controls::desktop_bootstrap,
            controls::desktop_status,
            controls::desktop_set_autostart,
            controls::desktop_set_shortcut,
            controls::desktop_copy_token,
            controls::desktop_rotate_token,
            controls::desktop_open_capture,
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
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let desktop = app.state::<Desktop>();
                if window.label() == "boot" || !desktop.has_tray {
                    quit(app);
                } else {
                    if window.label() == "main" {
                        desktop.clear_interaction();
                    }
                    let _ = window.hide();
                }
            }
        })
        .build(context)
        .expect("could not initialize Junban desktop");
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
        RunEvent::ExitRequested { api, code, .. } => {
            if app
                .try_state::<Desktop>()
                .is_some_and(|s| s.phase.load(Ordering::Acquire) != EXIT)
            {
                api.prevent_exit();
                if code.is_some() {
                    quit(app);
                }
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
}
