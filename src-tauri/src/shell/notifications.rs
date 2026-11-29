use std::io;

#[derive(Default)]
pub(super) struct Reminders {
    #[cfg(target_os = "linux")]
    retained: Option<linux::Retained>,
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
                .submit(|| linux::send(title))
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
    use std::{future::Future, io, pin::Pin, sync::Arc, thread, time::Duration};
    use tokio::{
        sync::{Semaphore, mpsc},
        task::JoinSet,
    };
    const LIFETIME: Duration = Duration::from_secs(12);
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
    pub fn send(title: &str) -> io::Result<impl Future<Output = ()> + Send + 'static> {
        let mut notification = notify_rust::Notification::new();
        notification
            .appname("Junban")
            .hint(notify_rust::Hint::DesktopEntry("Junban".into()))
            .icon("junban-desktop")
            .summary("Junban reminder")
            .body(&webkit2gtk::glib::markup_escape_text(title))
            .timeout(LIFETIME);
        let handle = tauri::async_runtime::block_on(async {
            tokio::time::timeout(Duration::from_secs(5), notification.show_async())
                .await
                .map_err(|_| io::Error::from(io::ErrorKind::TimedOut))?
                .map_err(io::Error::other)
        })?;
        let expires = tokio::time::Instant::now() + LIFETIME;
        Ok(async move {
            let handle = Arc::new(handle);
            let watching = handle.clone();
            // The pinned zbus watcher can panic if the notification daemon goes
            // away. A failed subscription is not a close signal: retain to expiry.
            let mut watcher = JoinSet::new();
            watcher.spawn(async move {
                let mut closed = false;
                watching
                    .wait_for_action_async(|response| {
                        closed = matches!(response, notify_rust::NotificationResponse::Closed(_))
                    })
                    .await;
                closed
            });
            wait_for_close_or_expiry(
                async { matches!(watcher.join_next().await, Some(Ok(true))) },
                tokio::time::sleep_until(expires),
            )
            .await;
            watcher.shutdown().await;
            // Dropping Junban's handle must not dismiss the daemon's notification.
            // GNOME may still list it after the banner disappears.
            drop(handle);
        })
    }
    #[cfg(test)]
    mod tests {
        use super::*;
        use std::sync::mpsc as sync;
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
