//! Unshipped desktop pilot. The profile is owned by a normal Junban session, never by a widget.
// A packaged Windows app must not open a console beside its window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use std::{
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

use clap::Parser;
use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState, hotkey::HotKey};
use junban_cli::{Session, TargetOptions};
use slint::winit_030::WinitWindowAccessor;
use slint::{CloseRequestResponse, ComponentHandle};
use tokio::runtime::Builder;

mod update;
mod workspace;
slint::include_modules!();

#[derive(Parser)]
#[command(version = update::VERSION)]
struct Args {
    #[arg(long)]
    data_dir: Option<PathBuf>,
    #[arg(long)]
    dark: bool,
    /// Install a newer signed release when one is offered, then reopen Junban.
    #[arg(long)]
    update: bool,
}

#[derive(serde::Deserialize)]
struct Preferences {
    capture_shortcut: Shortcut,
    appearance: Appearance,
}
#[derive(serde::Deserialize)]
struct Shortcut {
    enabled: bool,
    accelerator: String,
}
#[derive(serde::Deserialize)]
struct Appearance {
    theme: String,
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args = Args::parse();
    let runtime = Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()?;
    if args.update {
        let reopen = std::env::args_os()
            .skip(1)
            .filter(|argument| argument != "--update")
            .collect();
        runtime.block_on(update::install_newer(reopen))?;
        println!("No update is available.");
        return Ok(());
    }
    let mut session = runtime.block_on(Session::connect(TargetOptions::with_defaults(
        args.data_dir,
        None,
        None,
    )))?;
    let settings: Preferences =
        runtime.block_on(session.get_json_authenticated("/api/v1/settings"))?;
    let main = MainWindow::new()?;
    let capture = CaptureWindow::new()?;
    let dark = args.dark || matches!(settings.appearance.theme.as_str(), "dark" | "nord");
    main.set_dark(dark);
    capture.set_dark(dark);
    let (send, recv) = tokio::sync::mpsc::unbounded_channel();
    let worker = runtime.spawn(workspace::serve(
        session,
        recv,
        main.as_weak(),
        capture.as_weak(),
    ));
    let dispatch = {
        let main = main.as_weak();
        let capture = capture.as_weak();
        let send = send.clone();
        move |command| {
            if let (Some(m), Some(c)) = (main.upgrade(), capture.upgrade()) {
                if m.get_busy() {
                    return;
                }
                if send.send(command).is_ok() {
                    m.set_busy(true);
                    c.set_busy(true);
                }
            }
        }
    };
    let today_default = Arc::new(AtomicBool::new(false));
    let c = capture.as_weak();
    let context = Arc::clone(&today_default);
    main.on_open_capture(move || {
        if let Some(c) = c.upgrade() {
            open_capture(&c, &context, true);
        }
    });
    let d = dispatch.clone();
    main.on_complete(move |id| d(workspace::Command::Complete(id.to_string())));
    let d = dispatch.clone();
    main.on_edit(move |id, revision, title| {
        d(workspace::Command::Edit(
            id.to_string(),
            revision.to_string(),
            title.to_string(),
        ))
    });
    let d = dispatch.clone();
    main.on_undo(move || d(workspace::Command::Undo));
    let d = dispatch.clone();
    main.on_load_more(move || d(workspace::Command::More));
    let d = dispatch.clone();
    let context = Arc::clone(&today_default);
    capture.on_submit(move |input| {
        d(workspace::Command::Capture(
            input.to_string(),
            context.load(Ordering::Relaxed),
        ))
    });
    let c = capture.as_weak();
    capture.on_dismiss(move || {
        if let Some(c) = c.upgrade()
            && !c.get_busy()
            && !c.get_locked()
        {
            hide_capture(&c);
        }
    });
    let c = capture.as_weak();
    capture.window().on_close_requested(move || {
        if let Some(c) = c.upgrade()
            && !c.get_busy()
            && !c.get_locked()
        {
            hide_capture(&c);
        }
        // We already hid it, or we must keep an unconfirmed draft visible.
        CloseRequestResponse::KeepWindowShown
    });
    // The OS delivers this even while another application has keyboard focus.
    let shortcut = settings
        .capture_shortcut
        .enabled
        .then(|| {
            register_capture(
                capture.as_weak(),
                today_default,
                &settings.capture_shortcut.accelerator,
            )
        })
        .transpose()
        .map_err(|e| eprintln!("Quick Capture shortcut unavailable: {e}"))
        .ok();
    main.show()?;
    dispatch(workspace::Command::Refresh);
    let outcome = slint::run_event_loop();
    drop(shortcut);
    // Close explicitly: widget callbacks retain senders until the component is dropped.
    let _ = send.send(workspace::Command::Quit);
    runtime.block_on(worker)?;
    outcome?;
    Ok(())
}

fn hide_capture(c: &CaptureWindow) {
    match c.hide() {
        Ok(()) => c.set_presented(false),
        Err(e) => eprintln!("Cannot hide Quick Capture: {e}"),
    }
}

fn open_capture(c: &CaptureWindow, context: &AtomicBool, today: bool) {
    // Reopening a partially typed draft must not change its destination.
    if c.get_draft().is_empty() {
        context.store(today, Ordering::Relaxed);
    }
    c.set_presented(true);
    if let Err(e) = c.show() {
        c.set_presented(false);
        eprintln!("Cannot open Quick Capture: {e}");
        return;
    }
    c.window().with_winit_window(|w| {
        if let Some(screen) = w.current_monitor().or_else(|| w.primary_monitor()) {
            // Both position and sizes are physical, including on mixed-DPI and negative-origin monitors.
            let mut center = screen.position();
            let (screen, window) = (screen.size(), w.outer_size());
            center.x += screen.width.saturating_sub(window.width) as i32 / 2;
            center.y += screen.height.saturating_sub(window.height) as i32 / 2;
            w.set_outer_position(center);
        }
        w.focus_window();
    });
    c.invoke_focus_input();
}

fn register_capture(
    capture: slint::Weak<CaptureWindow>,
    context: Arc<AtomicBool>,
    accelerator: &str,
) -> Result<GlobalHotKeyManager, Box<dyn std::error::Error>> {
    let manager = GlobalHotKeyManager::new()?;
    let key: HotKey = accelerator.parse()?;
    manager.register(key)?;
    GlobalHotKeyEvent::set_event_handler(Some(move |event: GlobalHotKeyEvent| {
        if event.id == key.id() && event.state == HotKeyState::Pressed {
            let context = Arc::clone(&context);
            let _ = capture.upgrade_in_event_loop(move |c| open_capture(&c, &context, false));
        }
    }));
    Ok(manager)
}
