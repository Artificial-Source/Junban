//! A StatusNotifierItem export alone is not a tray: its watcher must have a host.
use super::{AppHandle, Desktop, Launch, Manager, Ordering, activate};
use glib::variant::ToVariant;
use std::{cell::Cell, rc::Rc};
use webkit2gtk::{gio, glib};
const WATCHER: &str = "org.kde.StatusNotifierWatcher";
const PATH: &str = "/StatusNotifierWatcher";
const PROPERTIES: &str = "org.freedesktop.DBus.Properties";
const HOST: &str = "IsStatusNotifierHostRegistered";
const BUS: &str = "org.freedesktop.DBus";
fn registered(reply: Result<glib::Variant, glib::Error>) -> bool {
    reply
        .ok()
        .and_then(|r| r.get::<(glib::Variant,)>())
        .and_then(|(v,)| v.get::<bool>())
        == Some(true)
}
fn update(app: &AppHandle, available: bool) {
    let desktop = app.state::<Desktop>();
    let lost = desktop.has_tray.swap(available, Ordering::AcqRel) && !available;
    if lost
        && desktop.running()
        && ["main", "capture", "boot"].into_iter().all(|l| {
            app.get_webview_window(l)
                .is_none_or(|w| !w.is_visible().unwrap_or(false))
        })
    {
        activate(app, Launch::Main);
    }
}
pub(in crate::shell) fn watch(app: &AppHandle) {
    let desktop = app.state::<Desktop>();
    if !desktop.has_tray.load(Ordering::Acquire) {
        return;
    }
    let Ok(bus) = gio::bus_get_sync(gio::BusType::Session, None::<&gio::Cancellable>) else {
        desktop.has_tray.store(false, Ordering::Release);
        return;
    };
    let revision = Rc::new(Cell::new(0u64));
    let mut subscriptions = Vec::with_capacity(4);
    // Subscribe before snapshotting. Refresh against the current name owner;
    // discard delayed replies superseded by subsequent ownership/host signals.
    for (sender, path, interface, member, arg0) in [
        (
            BUS,
            "/org/freedesktop/DBus",
            BUS,
            "NameOwnerChanged",
            Some(WATCHER),
        ),
        (WATCHER, PATH, WATCHER, "StatusNotifierHostRegistered", None),
        (
            WATCHER,
            PATH,
            WATCHER,
            "StatusNotifierHostUnregistered",
            None,
        ),
        (
            WATCHER,
            PATH,
            PROPERTIES,
            "PropertiesChanged",
            Some(WATCHER),
        ),
    ] {
        let app = app.clone();
        let revision = Rc::clone(&revision);
        subscriptions.push(bus.subscribe_to_signal(
            Some(sender),
            Some(interface),
            Some(member),
            Some(path),
            arg0,
            gio::DBusSignalFlags::NONE,
            move |signal| {
                let generation = revision.get().wrapping_add(1);
                revision.set(generation);
                if member == "NameOwnerChanged"
                    && signal
                        .parameters
                        .get::<(String, String, String)>()
                        .is_some_and(|(_, _, new)| new.is_empty())
                {
                    update(&app, false);
                    return;
                }
                let app = app.clone();
                let revision = Rc::clone(&revision);
                let reply = signal.connection.call_future(
                    Some(WATCHER),
                    PATH,
                    PROPERTIES,
                    "Get",
                    Some(&(WATCHER, HOST).to_variant()),
                    None,
                    gio::DBusCallFlags::NO_AUTO_START,
                    500,
                );
                glib::MainContext::ref_thread_default().spawn_local(async move {
                    let available = registered(reply.await);
                    if revision.get() == generation {
                        update(&app, available);
                    }
                });
            },
        ));
    }
    let reply = bus.call_sync(
        Some(WATCHER),
        PATH,
        PROPERTIES,
        "Get",
        Some(&(WATCHER, HOST).to_variant()),
        None,
        gio::DBusCallFlags::NO_AUTO_START,
        500,
        None::<&gio::Cancellable>,
    );
    desktop.has_tray.store(registered(reply), Ordering::Release);
    // GIO keeps the connection alive and unsubscribes when these guards drop.
    app.manage(subscriptions);
}
