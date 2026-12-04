//! Present reminder notifications through the native OS while bounding the
//! lifetime and number of pending native deliveries.

use std::io;

#[derive(Default)]
pub(super) struct Reminders {
    #[cfg(target_os = "linux")]
    retained: Option<linux::Retained>,
    #[cfg(target_os = "linux")]
    session: Option<zbus::Connection>,
}
impl junban_server::NativeReminderPresenter for Reminders {
    fn present(&mut self, title: &str) -> io::Result<()> {
        #[cfg(target_os = "linux")]
        {
            if self.retained.is_none() {
                self.retained = Some(linux::Retained::new(8)?);
            }
            self.retained
                .as_ref()
                .expect("initialized presenter")
                .submit(|| linux::send(&mut self.session, title))
        }
        #[cfg(windows)]
        {
            notify_rust::Notification::new()
                .app_id("org.artificialsource.junban")
                .summary("Junban reminder")
                .body(title)
                .show()
                .map(drop)
                .map_err(io::Error::other)
        }
        #[cfg(target_os = "macos")]
        {
            use std::sync::LazyLock;
            static IDENTITY: LazyLock<Result<(), String>> = LazyLock::new(|| {
                notify_rust::set_application("org.artificialsource.junban")
                    .map_err(|e| e.to_string())
            });
            IDENTITY.as_ref().map_err(|e| io::Error::other(e.clone()))?;
            // notify-rust's default macOS handle sends only on Drop, suppressing
            // that result. Call its underlying backend's fallible submit instead.
            mac_notification_sys::Notification::new()
                .title("Junban reminder")
                .message(title)
                .asynchronous(true)
                .send()
                .map(drop)
                .map_err(|e| io::Error::other(e.to_string()))
        }
    }
}
#[cfg(target_os = "linux")]
mod linux {
    use futures_core::Stream;
    use std::{
        collections::HashMap,
        future::{Future, poll_fn},
        io,
        pin::Pin,
        sync::Arc,
        thread,
        time::Duration,
    };
    use tokio::{
        sync::{Semaphore, mpsc},
        task::JoinSet,
    };
    const LIFETIME: Duration = Duration::from_secs(12);
    const SERVICE: &str = "org.freedesktop.Notifications";
    const PATH: &str = "/org/freedesktop/Notifications";
    type Live = Pin<Box<dyn Future<Output = ()> + Send>>;
    pub(super) struct Retained {
        capacity: Arc<Semaphore>,
        tx: Option<mpsc::Sender<Live>>,
        worker: Option<thread::JoinHandle<()>>,
    }
    impl Retained {
        pub fn new(limit: usize) -> io::Result<Self> {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_time()
                .build()?;
            let (tx, mut rx) = mpsc::channel::<Live>(limit);
            let worker = thread::Builder::new()
                .name("junban-notifications".into())
                .spawn(move || {
                    runtime.block_on(async move {
                        let mut active = JoinSet::new();
                        loop {
                            tokio::select! {
                                notice = rx.recv() => match notice {
                                    Some(notice) => { active.spawn(notice); }
                                    None => break,
                                },
                                _ = active.join_next(), if !active.is_empty() => (),
                            }
                        }
                        active.shutdown().await;
                    });
                })?;
            Ok(Self {
                capacity: Arc::new(Semaphore::new(limit)),
                tx: Some(tx),
                worker: Some(worker),
            })
        }
        pub fn submit<F: Future<Output = ()> + Send + 'static>(
            &self,
            send: impl FnOnce() -> io::Result<F>,
        ) -> io::Result<()> {
            // Reserve before calling the backend. The permit covers both the
            // queue and the retained handle; no live banner is ever evicted.
            let permit = self
                .capacity
                .clone()
                .try_acquire_owned()
                .map_err(|_| io::Error::from(io::ErrorKind::WouldBlock))?;
            let live = send()?;
            self.tx
                .as_ref()
                .expect("running presenter")
                .try_send(Box::pin(async move {
                    let _permit = permit;
                    live.await;
                }))
                .map_err(|_| io::Error::other("notification service stopped"))
        }
    }
    impl Drop for Retained {
        fn drop(&mut self) {
            self.tx.take();
            if let Some(worker) = self.worker.take() {
                let _ = worker.join();
            }
        }
    }
    async fn wait_for_close_or_expiry(
        closed: impl Future<Output = bool>,
        expiry: impl Future<Output = ()>,
    ) {
        tokio::pin!(expiry);
        tokio::select! {
            signalled = closed => {
                if !signalled { expiry.await; }
            }
            () = &mut expiry => {}
        }
    }
    pub fn send(
        session: &mut Option<zbus::Connection>,
        title: &str,
    ) -> io::Result<impl Future<Output = ()> + Send + 'static + use<>> {
        let (id, close) = tauri::async_runtime::block_on(async {
            tokio::time::timeout(Duration::from_secs(5), notify(session, title, SERVICE))
                .await
                .map_err(|_| io::Error::from(io::ErrorKind::TimedOut))?
                .map_err(io::Error::other)
        })?;
        let expires = tokio::time::Instant::now() + LIFETIME;
        Ok(wait_for_close_or_expiry(
            wait_for_notification_closed(close, id),
            async move { tokio::time::sleep_until(expires).await },
        ))
    }

    async fn notify(
        session: &mut Option<zbus::Connection>,
        title: &str,
        destination: &str,
    ) -> zbus::Result<(u32, Option<zbus::proxy::SignalStream<'static>>)> {
        // GNOME removes an installed app's notification history when its D-Bus
        // sender disconnects. The presenter, not an individual live slot,
        // must own this connection until quit.
        if session.as_ref().is_none_or(zbus::Connection::is_closed) {
            *session = Some(zbus::Connection::session().await?);
        }
        let connection = session.as_ref().expect("session connected");
        let proxy = zbus::Proxy::new(connection, destination, PATH, SERVICE).await?;
        let close = proxy.receive_signal("NotificationClosed").await.ok();
        let escaped = webkit2gtk::glib::markup_escape_text(title);
        let hints = HashMap::from([("desktop-entry", zbus::Variant::from("Junban"))]);
        let actions: [&str; 0] = [];
        let id = proxy
            .call(
                "Notify",
                &(
                    "Junban",
                    0_u32,
                    "junban-desktop",
                    "Junban reminder",
                    escaped.as_str(),
                    actions.as_slice(),
                    hints,
                    LIFETIME.as_millis() as i32,
                ),
            )
            .await?;
        Ok((id, close))
    }

    async fn wait_for_notification_closed(
        close: Option<zbus::proxy::SignalStream<'static>>,
        id: u32,
    ) -> bool {
        let Some(mut close) = close else { return false };
        while let Some(message) = poll_fn(|cx| Pin::new(&mut close).poll_next(cx)).await {
            if message
                .body()
                .deserialize::<(u32, u32)>()
                .is_ok_and(|(closed_id, _)| closed_id == id)
            {
                return true;
            }
        }
        false
    }
    #[cfg(test)]
    mod tests {
        use super::*;
        use std::sync::mpsc as sync;

        #[tokio::test]
        async fn notification_sender_survives_local_slot_expiry_until_presenter_drops() {
            struct TestNotifications(sync::Sender<String>);
            #[zbus::interface(name = "org.freedesktop.Notifications")]
            impl TestNotifications {
                #[allow(clippy::too_many_arguments)]
                fn notify(
                    &self,
                    _app: &str,
                    _replaces: u32,
                    _icon: &str,
                    _summary: &str,
                    body: &str,
                    _actions: Vec<String>,
                    _hints: HashMap<String, zbus::OwnedVariant>,
                    _timeout_ms: i32,
                    #[zbus(header)] header: zbus::message::Header<'_>,
                ) -> u32 {
                    assert_eq!(body, "test &lt;body&gt;");
                    self.0.send(header.sender().unwrap().to_string()).unwrap();
                    1
                }
            }

            tokio::time::timeout(Duration::from_secs(4), async {
                let (record, sent) = sync::channel();
                let server = zbus::connection::Builder::session()
                    .serve_at(PATH, TestNotifications(record))
                    .build()
                    .await
                    .unwrap();
                let observer = zbus::fdo::DBusProxy::new(&server).await.unwrap();
                let mut presenter = super::super::Reminders::default();
                let destination = server.unique_name().unwrap().as_str();
                let (id, close) = notify(&mut presenter.session, "test <body>", destination)
                    .await
                    .unwrap();
                let sender = sent.try_recv().unwrap();
                wait_for_close_or_expiry(
                    wait_for_notification_closed(close, id),
                    std::future::ready(()),
                )
                .await;
                assert!(
                    observer
                        .name_has_owner(sender.as_str().try_into().unwrap())
                        .await
                        .unwrap()
                );
                let (id, close) = notify(&mut presenter.session, "test <body>", destination)
                    .await
                    .unwrap();
                assert_eq!(sent.try_recv().unwrap(), sender);
                server
                    .emit_signal(
                        None::<&str>,
                        PATH,
                        SERVICE,
                        "NotificationClosed",
                        &(id, 2_u32),
                    )
                    .await
                    .unwrap();
                assert!(wait_for_notification_closed(close, id).await);
                drop(presenter);
                while observer
                    .name_has_owner(sender.as_str().try_into().unwrap())
                    .await
                    .unwrap()
                {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
        }
        struct Handle(sync::Sender<()>);
        impl Drop for Handle {
            fn drop(&mut self) {
                let _ = self.0.send(());
            }
        }
        #[test]
        fn live_handle_survives_submission_and_saturation_until_close_expiry_or_quit() {
            let owner = Retained::new(1).unwrap();
            for signal_close in [true, false] {
                let (dropped, observed) = sync::channel();
                let (close, closed) = tokio::sync::oneshot::channel::<()>();
                let (advance_clock, expired) = tokio::sync::oneshot::channel::<()>();
                owner
                    .submit(|| {
                        let handle = Handle(dropped);
                        Ok(async move {
                            let _h = handle;
                            wait_for_close_or_expiry(async { closed.await.is_ok() }, async {
                                let _ = expired.await;
                            })
                            .await;
                        })
                    })
                    .unwrap();
                assert!(observed.try_recv().is_err());
                assert_eq!(
                    owner
                        .submit(|| -> io::Result<std::future::Ready<()>> {
                            panic!("sent over capacity")
                        })
                        .unwrap_err()
                        .kind(),
                    io::ErrorKind::WouldBlock
                );
                if signal_close {
                    close.send(()).unwrap();
                } else {
                    advance_clock.send(()).unwrap();
                }
                observed.recv_timeout(Duration::from_secs(2)).unwrap();
                // Handle destruction precedes releasing its slot. Synchronize
                // with both events before starting a distinct delivery.
                drop(tauri::async_runtime::block_on(owner.capacity.acquire()).unwrap());
            }
            let (dropped, observed) = sync::channel();
            owner
                .submit(|| {
                    let handle = Handle(dropped);
                    Ok(async move {
                        let _h = handle;
                        std::future::pending::<()>().await;
                    })
                })
                .unwrap();
            drop(owner);
            observed.try_recv().unwrap();
        }

        #[test]
        fn failed_close_subscription_still_retains_slot_until_expiry() {
            let owner = Retained::new(1).unwrap();
            let (dropped, observed) = sync::channel();
            let (started, subscribed) = sync::channel();
            let (advance_clock, expired) = tokio::sync::oneshot::channel::<()>();
            owner
                .submit(|| {
                    let handle = Handle(dropped);
                    Ok(async move {
                        let _handle = handle;
                        wait_for_close_or_expiry(std::future::ready(false), async {
                            started.send(()).unwrap();
                            expired.await.unwrap();
                        })
                        .await;
                    })
                })
                .unwrap();
            subscribed.recv_timeout(Duration::from_secs(2)).unwrap();
            assert!(observed.try_recv().is_err());
            advance_clock.send(()).unwrap();
            observed.recv_timeout(Duration::from_secs(2)).unwrap();
        }
    }
}
