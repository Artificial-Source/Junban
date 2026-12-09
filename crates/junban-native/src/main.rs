//! Unshipped desktop pilot. The profile is owned by a normal Junban session, never by a widget.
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
use junban_server::{AppSettingsResponse, ThemeDto};
use junban_view::{CaptureState, Intent, Row, RowChange, Update};
use slint::winit_030::WinitWindowAccessor;
use slint::{CloseRequestResponse, Color, ComponentHandle, Model, ModelRc, VecModel};
use tokio::runtime::Builder;

slint::include_modules!();

const CAPTURE_UNCONFIRMED: &str = "Save not confirmed. Retry this same task.";

#[derive(Parser)]
struct Args {
    /// The profile to open. Required until the pilot ships, so a trial never touches the real one.
    #[arg(long)]
    data_dir: PathBuf,
    #[arg(long)]
    dark: bool,
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args = Args::parse();
    let runtime = Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()?;
    let mut session = runtime.block_on(Session::connect(TargetOptions::with_defaults(
        Some(args.data_dir),
        None,
        None,
    )))?;
    let settings: AppSettingsResponse =
        runtime.block_on(session.get_json_authenticated("/api/v1/settings"))?;
    let main = MainWindow::new()?;
    let capture = CaptureWindow::new()?;
    // Any requested position at creation marks the window as user-positioned, which makes window managers
    // keep the position set before each show instead of placing the window themselves (see `center_capture`).
    capture
        .window()
        .set_position(slint::PhysicalPosition::new(0, 0));
    let dark = args.dark || matches!(settings.appearance.theme, ThemeDto::Dark | ThemeDto::Nord);
    main.set_dark(dark);
    capture.set_dark(dark);
    // One model for the window's lifetime: rows change in place, so focus and scroll hold.
    main.set_tasks(ModelRc::new(VecModel::<TaskRow>::default()));
    let (send, recv) = tokio::sync::mpsc::unbounded_channel();
    let emit = {
        let main = main.as_weak();
        let capture = capture.as_weak();
        move |updates: Vec<Update>| {
            let capture = capture.clone();
            let _ = main.upgrade_in_event_loop(move |m| {
                if let Some(c) = capture.upgrade() {
                    show(&m, &c, updates);
                }
            });
        }
    };
    let worker = runtime.spawn(async move {
        junban_view::run(&mut session, recv, emit).await;
        session.shutdown().await;
    });
    let today_default = Arc::new(AtomicBool::new(false));
    let (m, c) = (main.as_weak(), capture.as_weak());
    let context = Arc::clone(&today_default);
    main.on_open_capture(move || {
        if let (Some(m), Some(c)) = (m.upgrade(), c.upgrade()) {
            open_capture(&m, &c, &context, true);
        }
    });
    let s = send.clone();
    main.on_complete(move |id| {
        let _ = s.send(Intent::Complete {
            task_id: id.to_string(),
        });
    });
    let s = send.clone();
    main.on_edit(move |id, revision, title| {
        let _ = s.send(Intent::Rename {
            task_id: id.to_string(),
            revision: revision
                .parse()
                .expect("task rows carry a numeric revision"),
            title: title.to_string(),
        });
    });
    let s = send.clone();
    main.on_undo(move || {
        let _ = s.send(Intent::Undo);
    });
    let s = send.clone();
    main.on_load_more(move || {
        let _ = s.send(Intent::LoadMore);
    });
    let s = send.clone();
    let context = Arc::clone(&today_default);
    capture.on_submit(move |input| {
        let _ = s.send(Intent::Capture {
            text: input.to_string(),
            today: context.load(Ordering::Relaxed),
        });
    });
    connect_dismissal(&capture);
    // The OS delivers this even while another application has keyboard focus.
    let shortcut = settings
        .capture_shortcut
        .enabled
        .then(|| {
            register_capture(
                main.as_weak(),
                capture.as_weak(),
                today_default,
                &settings.capture_shortcut.accelerator,
            )
        })
        .transpose()
        .map_err(|e| eprintln!("Quick Capture shortcut unavailable: {e}"))
        .ok();
    main.show()?;
    let outcome = slint::run_event_loop();
    drop(shortcut);
    // Close explicitly: widget callbacks retain senders until the component is dropped.
    let _ = send.send(Intent::Quit);
    runtime.block_on(worker)?;
    outcome?;
    Ok(())
}

/// Applies one batch of store updates in a single UI turn.
fn show(m: &MainWindow, c: &CaptureWindow, updates: Vec<Update>) {
    let tasks = m.get_tasks();
    let rows = tasks
        .as_any()
        .downcast_ref::<VecModel<TaskRow>>()
        .expect("the window keeps its row model");
    for update in updates {
        match update {
            Update::Rows(changes) => {
                for change in changes {
                    match change {
                        RowChange::Insert(index, row) => rows.insert(index, task_row(row)),
                        RowChange::Remove(index) => {
                            rows.remove(index);
                        }
                        RowChange::Set(index, row) => rows.set_row_data(index, task_row(row)),
                    }
                }
                let overdue = rows.iter().take_while(|row| row.overdue).count();
                m.set_overdue_count(overdue as i32);
            }
            Update::Heading(heading) => m.set_today_heading(heading.into()),
            Update::HasMore(more) => m.set_has_more(more),
            Update::Notice(notice) => m.set_status(notice.into()),
            Update::Undo { label, pending } => {
                m.set_can_undo(label.is_some());
                m.set_undo_pending(pending);
            }
            Update::Renamed { task_id, saved } => m.invoke_rename_done(task_id.into(), saved),
            Update::Capture(state) => {
                c.set_busy(state == CaptureState::Saving);
                c.set_locked(state == CaptureState::Unconfirmed);
                c.set_status(
                    match &state {
                        CaptureState::Failed(message) => message.as_str(),
                        CaptureState::Unconfirmed => CAPTURE_UNCONFIRMED,
                        CaptureState::Ready | CaptureState::Saving | CaptureState::Saved => "",
                    }
                    .into(),
                );
                if state == CaptureState::Saved {
                    c.set_draft("".into());
                    hide_capture(c);
                }
            }
        }
    }
}

fn task_row(row: Row) -> TaskRow {
    let color = |rgb: u32| Color::from_argb_encoded(0xff00_0000 | rgb);
    TaskRow {
        id: row.id.into(),
        revision: row.revision.to_string().into(),
        title: row.title.into(),
        due: row.due.into(),
        project: row.project.into(),
        project_color: color(row.project_color),
        tags: row.tags.into(),
        chips: if row.chips.is_empty() {
            ModelRc::default()
        } else {
            ModelRc::new(VecModel::from(
                row.chips
                    .into_iter()
                    .map(|chip| TagChip {
                        name: chip.name.into(),
                        color: color(chip.color),
                    })
                    .collect::<Vec<_>>(),
            ))
        },
        priority: row.priority.into(),
        overdue: row.overdue,
        pending: row.pending,
    }
}

fn hide_capture(c: &CaptureWindow) {
    match c.hide() {
        Ok(()) => c.set_presented(false),
        Err(e) => eprintln!("Cannot hide Quick Capture: {e}"),
    }
}

/// Esc, the Close button and the window manager all hide the window, even over an unconfirmed save:
/// that draft stays in memory, and reopening shows it ready to retry. Only a save in flight holds it.
fn connect_dismissal(capture: &CaptureWindow) {
    let dismiss = |c: &CaptureWindow| {
        if !c.get_busy() {
            hide_capture(c);
        }
    };
    let c = capture.as_weak();
    capture.on_dismiss(move || {
        if let Some(c) = c.upgrade() {
            dismiss(&c);
        }
    });
    let c = capture.as_weak();
    capture.window().on_close_requested(move || {
        if let Some(c) = c.upgrade() {
            dismiss(&c);
        }
        // Hidden above, or held while a save is in flight.
        CloseRequestResponse::KeepWindowShown
    });
}

fn open_capture(main: &MainWindow, c: &CaptureWindow, context: &AtomicBool, today: bool) {
    // Reopening a partially typed draft must not change its destination.
    if c.get_draft().is_empty() {
        context.store(today, Ordering::Relaxed);
    }
    center_capture(main, c);
    c.set_presented(true);
    if let Err(e) = c.show() {
        c.set_presented(false);
        eprintln!("Cannot open Quick Capture: {e}");
        return;
    }
    c.window().with_winit_window(|w| w.focus_window());
    c.invoke_focus_input();
}

/// Centres the window before it is shown. Moving a window that was just mapped races with the window
/// manager placing it: Openbox sometimes keeps its own vertical position instead. A window created with a
/// requested position (see `main`) is placed where it already is.
fn center_capture(main: &MainWindow, c: &CaptureWindow) {
    let Some(monitor) = main
        .window()
        .with_winit_window(|w| w.current_monitor().or_else(|| w.primary_monitor()))
        .flatten()
    else {
        return;
    };
    // Monitor origin, monitor size and window size are all physical, also on mixed-DPI and negative-origin monitors.
    let scale = monitor.scale_factor();
    let width = (f64::from(c.get_frame_width()) * scale).round() as i32;
    let height = (f64::from(c.get_frame_height()) * scale).round() as i32;
    let (origin, screen) = (monitor.position(), monitor.size());
    c.window().set_position(slint::PhysicalPosition::new(
        origin.x + (screen.width as i32 - width) / 2,
        origin.y + (screen.height as i32 - height) / 2,
    ));
}

fn register_capture(
    main: slint::Weak<MainWindow>,
    capture: slint::Weak<CaptureWindow>,
    context: Arc<AtomicBool>,
    accelerator: &str,
) -> Result<GlobalHotKeyManager, Box<dyn std::error::Error>> {
    let manager = GlobalHotKeyManager::new()?;
    let key: HotKey = accelerator.parse()?;
    manager.register(key)?;
    GlobalHotKeyEvent::set_event_handler(Some(move |event: GlobalHotKeyEvent| {
        if event.id == key.id() && event.state == HotKeyState::Pressed {
            let (capture, context) = (capture.clone(), Arc::clone(&context));
            let _ = main.upgrade_in_event_loop(move |m| {
                if let Some(c) = capture.upgrade() {
                    open_capture(&m, &c, &context, false);
                }
            });
        }
    }));
    Ok(manager)
}

#[cfg(test)]
mod tests {
    use std::{cell::Cell, rc::Rc};

    use slint::{
        SharedString,
        platform::{
            Platform, PlatformError, WindowAdapter, WindowEvent,
            software_renderer::{MinimalSoftwareWindow, RepaintBufferType},
        },
    };

    use super::*;

    // Compiled without an edition, like the application, so the control behaves as it does there.
    #[allow(deprecated)]
    mod probe {
        slint::slint! {
            import { Pressable } from "ui/controls.slint";
            export component Probe inherits Window {
                in property <bool> usable;
                callback activated();
                public function focus-control() { control.focus(); }
                control := Pressable {
                    width: 40px; height: 40px; enabled: root.usable;
                    activated => { root.activated(); }
                }
            }
        }
    }
    use probe::Probe;

    /// Slint windows need a platform; this one draws nothing and needs no display.
    struct Headless;
    impl Platform for Headless {
        fn create_window_adapter(&self) -> Result<Rc<dyn WindowAdapter>, PlatformError> {
            Ok(MinimalSoftwareWindow::new(RepaintBufferType::NewBuffer))
        }
    }

    fn headless() {
        // Each test runs on its own thread, and Slint keeps its platform per thread.
        slint::platform::set_platform(Box::new(Headless)).unwrap();
    }

    fn press(window: &slint::Window, key: slint::platform::Key) {
        let text = SharedString::from(key);
        window.dispatch_event(WindowEvent::KeyPressed { text: text.clone() });
        window.dispatch_event(WindowEvent::KeyReleased { text });
    }

    fn open_draft(locked: bool, busy: bool) -> CaptureWindow {
        let capture = CaptureWindow::new().unwrap();
        connect_dismissal(&capture);
        capture.set_draft("buy milk".into());
        capture.set_locked(locked);
        capture.set_busy(busy);
        capture.set_presented(true);
        capture.show().unwrap();
        capture
            .window()
            .dispatch_event(WindowEvent::WindowActiveChanged(true));
        capture.invoke_focus_input();
        capture
    }

    #[test]
    fn an_unconfirmed_draft_can_still_be_dismissed_and_is_kept() {
        headless();
        for dismiss in [
            |c: &CaptureWindow| press(c.window(), slint::platform::Key::Escape),
            |c: &CaptureWindow| c.window().dispatch_event(WindowEvent::CloseRequested),
        ] {
            let capture = open_draft(true, false);
            dismiss(&capture);
            assert!(!capture.get_presented());
            assert_eq!(capture.get_draft(), "buy milk");
        }
    }

    #[test]
    fn a_save_in_flight_holds_the_capture_window() {
        headless();
        for dismiss in [
            |c: &CaptureWindow| press(c.window(), slint::platform::Key::Escape),
            |c: &CaptureWindow| c.window().dispatch_event(WindowEvent::CloseRequested),
        ] {
            let capture = open_draft(false, true);
            dismiss(&capture);
            assert!(capture.get_presented());
        }
    }

    #[test]
    fn a_disabled_control_ignores_the_keyboard_it_still_has_focus_for() {
        headless();
        let probe = Probe::new().unwrap();
        let fired = Rc::new(Cell::new(0));
        let count = Rc::clone(&fired);
        probe.on_activated(move || count.set(count.get() + 1));
        probe.show().unwrap();
        probe
            .window()
            .dispatch_event(WindowEvent::WindowActiveChanged(true));
        probe.set_usable(true);
        probe.invoke_focus_control();
        press(probe.window(), slint::platform::Key::Space);
        assert_eq!(fired.get(), 1);
        // A save starting disables the control without moving focus away from it.
        probe.set_usable(false);
        press(probe.window(), slint::platform::Key::Space);
        press(probe.window(), slint::platform::Key::Return);
        assert_eq!(fired.get(), 1);
    }
}
