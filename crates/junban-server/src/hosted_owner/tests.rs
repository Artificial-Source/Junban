use super::*;
use junban_domain::{
    OperationId, ReminderChannel, ReminderChannelSet, SettingsPatch, TaskDraft, TaskTitle,
};
use std::{fs, sync::mpsc, time::Duration};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

struct Profile(PathBuf);
impl Profile {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("junban-hosted-owner-{}", uuid::Uuid::now_v7()));
        fs::create_dir_all(root.join("dist")).unwrap();
        fs::write(root.join("dist/index.html"), "Junban").unwrap();
        Self(root)
    }
    fn config(&self) -> HostedConfig {
        HostedConfig {
            profile_dir: self.0.join("data"),
            web_dir: Some(self.0.join("dist")),
            bind: ([127, 0, 0, 1], 0).into(),
            additional_hosts: vec!["remote.example".into()],
            desktop: true,
            presenter: None,
        }
    }
}
impl Drop for Profile {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

async fn status(addr: SocketAddr, host: &str, method: &str, path: &str, token: &str) -> u16 {
    let mut socket = tokio::net::TcpStream::connect(addr).await.unwrap();
    socket.write_all(format!("{method} {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\nAuthorization: Bearer {token}\r\nContent-Length: 0\r\n\r\n").as_bytes()).await.unwrap();
    let mut response = Vec::new();
    socket.read_to_end(&mut response).await.unwrap();
    std::str::from_utf8(&response[9..12])
        .unwrap()
        .parse()
        .unwrap()
}

#[tokio::test]
async fn bootstrap_is_ephemeral_and_exactly_scoped() {
    let root = Profile::new();
    let owner = HostedOwner::start(root.config()).await.unwrap();
    let addr = owner.address;
    let host = addr.to_string();
    let origin = format!("http://{addr}");
    let bearer = owner.bootstrap("main", &origin).unwrap().to_owned();
    assert!(owner.bootstrap("capture", &origin).is_some());
    assert!(owner.bootstrap("boot", &origin).is_none());
    assert!(owner.bootstrap("main", "https://remote.example").is_none());
    assert_eq!(
        status(addr, &host, "GET", "/api/v1/profile", &bearer).await,
        200
    );
    assert_eq!(
        status(addr, "remote.example", "GET", "/api/v1/profile", &bearer).await,
        401
    );
    for route in ["/api/v1/auth/rotate", "/api/v1/auth/credentials"] {
        assert_eq!(status(addr, &host, "POST", route, &bearer).await, 403);
    }
    owner.shutdown().await.unwrap();
    let next = HostedOwner::start(root.config()).await.unwrap();
    assert_eq!(
        status(
            next.address,
            &next.address.to_string(),
            "GET",
            "/api/v1/profile",
            &bearer
        )
        .await,
        401
    );
    next.shutdown().await.unwrap();
}

#[tokio::test]
async fn untrusted_installation_keeps_core_available_without_plugin_admission() {
    let root = Profile::new();
    let owner = HostedOwner::start_without_plugins(root.config()).await.unwrap();
    let addr = owner.address;
    let host = addr.to_string();
    let token = owner.bootstrap("main", &format!("http://{addr}")).unwrap();
    for path in ["/api/v1/plugins", "/api/v1/plugins/example/retry"] {
        assert_eq!(status(addr, &host, "POST", path, token).await, 503);
    }
    assert_eq!(status(addr, &host, "GET", "/api/v1/profile", token).await, 200);
    assert_eq!(status(addr, &host, "GET", "/api/v1/backup", token).await, 200);
    owner.shutdown().await.unwrap();
}

struct Presenter {
    entered: Option<tokio::sync::oneshot::Sender<()>>,
    resume: mpsc::Receiver<()>,
    dropped: Option<tokio::sync::oneshot::Sender<()>>,
}
impl NativeReminderPresenter for Presenter {
    fn present(&mut self, title: &str) -> io::Result<()> {
        assert_eq!(title, "reminder");
        self.entered.take().unwrap().send(()).unwrap();
        self.resume.recv_timeout(Duration::from_secs(5)).unwrap();
        Ok(())
    }
}
impl Drop for Presenter {
    fn drop(&mut self) {
        self.dropped.take().unwrap().send(()).unwrap();
    }
}

#[tokio::test]
async fn native_presentation_drains_before_profile_release() {
    let root = Profile::new();
    let mut config = root.config();
    let (entered, entry) = tokio::sync::oneshot::channel();
    let (resume, paused) = mpsc::channel();
    let (dropped, done) = tokio::sync::oneshot::channel();
    config.presenter = Some(Box::new(Presenter {
        entered: Some(entered),
        resume: paused,
        dropped: Some(dropped),
    }));
    let owner = HostedOwner::start(config).await.unwrap();
    let service = &owner.normal.as_ref().unwrap().service;
    let mut prefs = service.get_settings().await.unwrap().notifications;
    prefs.channels = ReminderChannelSet::new(vec![ReminderChannel::Native]).unwrap();
    service
        .patch_settings(
            OperationId::new(),
            SettingsPatch {
                notifications: Some(prefs),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    let task = service
        .create_task(
            OperationId::new(),
            TaskDraft::new(TaskTitle::new("reminder").unwrap()),
        )
        .await
        .unwrap();
    service
        .reschedule_reminder(
            OperationId::new(),
            task.task().unwrap().id,
            jiff::Timestamp::now(),
        )
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(3), entry)
        .await
        .unwrap()
        .unwrap();
    owner.request_shutdown();
    let shutdown = tokio::spawn(owner.shutdown());
    tokio::task::yield_now().await;
    assert!(!shutdown.is_finished());
    assert!(matches!(
        ProfileOwner::open(root.0.join("data")),
        Err(OpenError::AlreadyOwned)
    ));
    resume.send(()).unwrap();
    shutdown.await.unwrap().unwrap();
    done.await.unwrap();
    drop(ProfileOwner::open(root.0.join("data")).unwrap());
}

#[tokio::test]
async fn recovery_does_not_register_native_work() {
    let root = Profile::new();
    let mut config = root.config();
    fs::create_dir(&config.profile_dir).unwrap();
    fs::write(config.profile_dir.join("junban.sqlite3"), b"unavailable").unwrap();
    let (entered, _entry) = tokio::sync::oneshot::channel();
    let (_resume, paused) = mpsc::channel();
    let (dropped, done) = tokio::sync::oneshot::channel();
    config.presenter = Some(Box::new(Presenter {
        entered: Some(entered),
        resume: paused,
        dropped: Some(dropped),
    }));
    let owner = HostedOwner::start(config).await.unwrap();
    assert_eq!(owner.mode, OwnerMode::Recovery);
    done.await.unwrap();
    owner.shutdown().await.unwrap();
}
