//! Exercise owner startup and teardown over real listeners; failed startup
//! must not retain a lock or publish a usable desktop session.

use super::*;
use junban_domain::{OperationId, TaskDraft, TaskTitle};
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
    exchange(
        addr,
        method,
        path,
        &format!("Host: {host}\r\nAuthorization: Bearer {token}\r\n"),
        &[],
    )
    .await
    .0
}

async fn exchange(
    addr: SocketAddr,
    method: &str,
    path: &str,
    headers: &str,
    body: &[u8],
) -> (u16, Vec<u8>) {
    let mut socket = tokio::net::TcpStream::connect(addr).await.unwrap();
    socket.write_all(format!("{method} {path} HTTP/1.1\r\n{headers}Connection: close\r\nContent-Length: {}\r\n\r\n", body.len()).as_bytes()).await.unwrap();
    socket.write_all(body).await.unwrap();
    let mut response = Vec::new();
    socket.read_to_end(&mut response).await.unwrap();
    (
        std::str::from_utf8(&response[9..12])
            .unwrap()
            .parse()
            .unwrap(),
        response,
    )
}

#[tokio::test]
async fn desktop_owner_reports_the_saved_theme_without_a_renderer() {
    let root = Profile::new();
    let owner = HostedOwner::start(root.config()).await.unwrap();
    assert_eq!(
        owner.appearance_theme().await.unwrap(),
        junban_domain::Theme::Light
    );
    let (state, admission) = owner.desktop_state().unwrap();
    let mut appearance = state.service.get_settings().await.unwrap().appearance;
    appearance.theme = junban_domain::Theme::Nord;
    let patch = junban_domain::SettingsPatch {
        appearance: Some(appearance),
        ..Default::default()
    };
    state
        .service
        .patch_settings(OperationId::new(), patch)
        .await
        .unwrap();
    drop(admission);
    assert_eq!(
        owner.appearance_theme().await.unwrap(),
        junban_domain::Theme::Nord
    );
    owner.shutdown().await.unwrap();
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
    assert_eq!(
        status(addr, &host, "GET", "/api/v1/auth/credentials", &bearer).await,
        403
    );
    assert_eq!(
        status(
            addr,
            &host,
            "DELETE",
            "/api/v1/auth/credentials/any",
            &bearer
        )
        .await,
        403
    );
    let headers =
        format!("Host: {host}\r\nOrigin: https://{host}\r\nAuthorization: Bearer {bearer}\r\n");
    assert_eq!(
        exchange(addr, "GET", "/api/v1/profile", &headers, &[])
            .await
            .0,
        401
    );
    let mut previous = String::new();
    owner
        .copy_access_token(|token| {
            previous.push_str(token);
            Ok(())
        })
        .unwrap();
    owner.rotate_access_token().await.unwrap();
    assert_eq!(
        status(addr, &host, "GET", "/api/v1/profile", &previous).await,
        401
    );
    assert_eq!(
        status(addr, &host, "GET", "/api/v1/profile", &bearer).await,
        200
    );
    let native = format!("Host: {host}\r\nUser-Agent: JunbanDesktop\r\n");
    for path in ["/", "/capture.html"] {
        let (_, document) = exchange(addr, "GET", path, &native, &[]).await;
        let response = String::from_utf8(document).unwrap();
        assert!(response.contains(" ipc: http://ipc.localhost"));
        assert!(response.contains("frame-src 'none'"));
        assert!(response.contains(if path == "/" {
            "camera=(), display-capture=(), microphone=(self)"
        } else {
            "camera=(), display-capture=(), microphone=()"
        }));
    }
    for (path, headers) in [
        ("/", format!("Host: {host}\r\n")),
        ("/index.html", native),
        (
            "/",
            "Host: remote.example\r\nUser-Agent: JunbanDesktop\r\n".to_owned(),
        ),
    ] {
        let (_, document) = exchange(addr, "GET", path, &headers, &[]).await;
        assert!(
            !String::from_utf8(document)
                .unwrap()
                .contains("ipc.localhost")
        );
    }
    owner.request_shutdown();
    assert!(owner.bootstrap("main", &origin).is_none());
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
async fn busy_port_fallback_cannot_enable_hosting_and_legacy_hosting_requires_stable_port() {
    let root = Profile::new();
    let busy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let preferred = busy.local_addr().unwrap();
    let config = || {
        let mut config = root.config();
        config.bind = preferred;
        config.additional_hosts.clear();
        config
    };
    let owner = HostedOwner::start(config()).await.unwrap();
    assert_ne!(owner.address, preferred);
    assert!(
        owner
            .bootstrap("main", &format!("http://{preferred}"))
            .is_none()
    );
    let token = owner
        .bootstrap("main", &format!("http://{}", owner.address))
        .unwrap();
    let headers = format!(
        "Host: {}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\n",
        owner.address
    );
    let put = |body: &'static [u8]| exchange(owner.address, "PUT", "/api/v1/hosts", &headers, body);
    assert_eq!(
        put(br#"{"enabled":false,"hosts":["kept.example"]}"#)
            .await
            .0,
        200
    );
    let (code, error) = put(br#"{"enabled":true,"hosts":["changed.example"]}"#).await;
    assert_eq!(code, 409);
    assert!(
        String::from_utf8(error)
            .unwrap()
            .contains("hosting_port_unavailable")
    );
    let profile = config().profile_dir;
    let policy = junban_storage::HostPolicy::load(&profile).unwrap();
    assert!(!policy.enabled);
    assert_eq!(policy.custom_hosts, ["kept.example"]);
    assert!(matches!(
        HostedOwner::start(config()).await,
        Err(LocalApiOwnerError::AlreadyOwned)
    ));
    owner.shutdown().await.unwrap();
    let path = profile.join(junban_storage::ALLOWED_HOSTS_FILE);
    fs::write(&path, br#"["previous.example"]"#).unwrap();
    assert!(
        matches!(HostedOwner::start(config()).await, Err(LocalApiOwnerError::Io(e)) if e.kind() == io::ErrorKind::AddrInUse)
    );
    assert_eq!(fs::read(&path).unwrap(), br#"["previous.example"]"#);
    assert!(!profile.join(crate::RUNTIME_FILE).exists());
    drop(busy);
    let owner = HostedOwner::start(config()).await.unwrap();
    assert_eq!(owner.address, preferred);
    assert_eq!(
        status(preferred, "previous.example", "GET", "/api/v1/health", "").await,
        200
    );
    owner.shutdown().await.unwrap();
}

#[tokio::test]
async fn failed_publication_rolls_back_listener_lock_and_startup_participants() {
    let root = Profile::new();
    let mut config = root.config();
    let profile = config.profile_dir.clone();
    fs::create_dir_all(profile.join(crate::RUNTIME_FILE)).unwrap();
    let probe = TcpListener::bind("127.0.0.1:0").await.unwrap();
    config.bind = probe.local_addr().unwrap();
    let address = config.bind;
    drop(probe);
    assert!(matches!(
        HostedOwner::start(config).await,
        Err(LocalApiOwnerError::Io(_))
    ));
    drop(TcpListener::bind(address).await.unwrap());
    drop(ProfileOwner::open(&profile).unwrap());
    fs::remove_dir(profile.join(crate::RUNTIME_FILE)).unwrap();
    HostedOwner::start(root.config())
        .await
        .unwrap()
        .shutdown()
        .await
        .unwrap();
}

#[tokio::test]
async fn recovery_desktop_restores_without_operator_input_and_reopens_the_restored_task() {
    let root = Profile::new();
    let mut donor = HostedOwner::start(root.config()).await.unwrap();
    let service = &donor.normal.as_ref().unwrap().service;
    let ack = service
        .create_task(
            OperationId::new(),
            TaskDraft::new(TaskTitle::new("restored from backup").unwrap()),
        )
        .await
        .unwrap();
    let id = ack.task().unwrap().id;
    let backup = service.create_backup().await.unwrap();
    let bytes = fs::read(backup.path()).unwrap();
    drop(backup);
    let addr = donor.address;
    // An external CLI/browser restore must notify the desktop shell too.
    let operator = fs::read_to_string(root.config().profile_dir.join("access-token")).unwrap();
    let headers = format!(
        "Host: {addr}\r\nAuthorization: Bearer {}\r\n",
        operator.trim()
    );
    let mut restored_signal = donor.restart_required_signal();
    assert!(!*restored_signal.borrow_and_update());
    assert!(
        exchange(
            addr,
            "POST",
            "/api/v1/backup/restore",
            &headers,
            b"not a backup"
        )
        .await
        .0 >= 400
    );
    assert!(!restored_signal.has_changed().unwrap());
    assert_eq!(
        exchange(addr, "POST", "/api/v1/backup/restore", &headers, &bytes)
            .await
            .0,
        200
    );
    assert!(restored_signal.has_changed().unwrap());
    assert!(*restored_signal.borrow_and_update() && *donor.restart_required_signal().borrow());
    let native = format!("{headers}User-Agent: JunbanDesktop\r\n");
    let (code, document) = exchange(addr, "GET", "/", &native, &[]).await;
    assert_eq!(code, 200);
    let document = String::from_utf8(document).unwrap();
    assert!(document.contains("id=\"restart\"") && document.contains("microphone=()"));
    assert!(document.contains(r#"<button id="quit">Quit Junban</button>"#));
    assert!(!document.contains(operator.trim()));
    assert!(!document.contains("id=\"restore-form\""));
    assert_eq!(exchange(addr, "HEAD", "/", &native, &[]).await.0, 200);
    let (code, script) = exchange(addr, "GET", "/recovery.js", &native, &[]).await;
    assert_eq!(code, 200);
    let script = String::from_utf8(script).unwrap();
    assert!(script.contains("invoke('desktop_restart')"));
    assert!(script.contains("invoke('desktop_window_action',{action:'quit'})"));
    for path in ["/capture.html", "/assets/app.js", "/api/v1/profile"] {
        assert_eq!(exchange(addr, "GET", path, &native, &[]).await.0, 503);
    }
    for path in ["/", "/recovery.js"] {
        assert_eq!(exchange(addr, "GET", path, &headers, &[]).await.0, 503);
        let hosted = "Host: remote.example\r\nUser-Agent: JunbanDesktop\r\n";
        assert_eq!(exchange(addr, "GET", path, hosted, &[]).await.0, 503);
    }
    assert!(donor.capture_shortcut().await.is_err());
    assert!(
        donor
            .set_capture_shortcut(false, "Ctrl+K".to_owned())
            .await
            .is_err()
    );
    assert!(
        donor
            .copy_access_token(|_| panic!("credential exposed during restore"))
            .is_err()
    );
    assert!(donor.rotate_access_token().await.is_err());
    donor.request_shutdown();
    donor.wait().await.unwrap();
    drop(ProfileOwner::open(root.config().profile_dir).unwrap());

    let config = || {
        let mut config = root.config();
        config.profile_dir = root.0.join("damaged");
        config
    };
    fs::create_dir(config().profile_dir).unwrap();
    fs::write(config().profile_dir.join("junban.sqlite3"), b"corrupt").unwrap();
    let recovery = HostedOwner::start(config()).await.unwrap();
    assert_eq!(recovery.mode, OwnerMode::Recovery);
    let addr = recovery.address;
    assert!(
        recovery
            .bootstrap("capture", &format!("http://{addr}"))
            .is_none()
    );
    let native = format!("Host: {addr}\r\nUser-Agent: JunbanDesktop\r\n");
    let (_, page) = exchange(addr, "GET", "/", &native, &[]).await;
    let page = String::from_utf8(page).unwrap();
    assert!(page.contains("Restart Junban") && page.contains(" ipc:"));
    assert!(page.contains("camera=(), display-capture=(), microphone=()"));
    assert!(page.contains(r#"<button id="quit">Quit Junban</button>"#));
    assert!(!page.contains("type=\"password\""));
    let (_, browser) = exchange(addr, "GET", "/", &format!("Host: {addr}\r\n"), &[]).await;
    let browser = String::from_utf8(browser).unwrap();
    assert!(browser.contains("type=\"password\"") && !browser.contains(" ipc:"));
    assert!(!browser.contains("Quit Junban"));
    // Admission rejects the headers before requesting or staging any upload.
    assert_eq!(
        exchange(addr, "POST", "/api/v1/backup/restore", &native, &[])
            .await
            .0,
        401
    );
    let token = recovery
        .bootstrap("main", &format!("http://{addr}"))
        .unwrap();
    let auth = format!("{native}Authorization: Bearer {token}\r\n");
    let mut signal = recovery.restart_required_signal();
    assert!(!*signal.borrow_and_update());
    let (code, response) = exchange(addr, "POST", "/api/v1/backup/restore", &auth, &bytes).await;
    assert_eq!(code, 200);
    assert!(signal.has_changed().unwrap());
    assert!(*signal.borrow_and_update() && *recovery.restart_required_signal().borrow());
    assert!(
        String::from_utf8(response)
            .unwrap()
            .contains("\"restart_required\":true")
    );
    assert!(matches!(
        ProfileOwner::open(config().profile_dir),
        Err(OpenError::AlreadyOwned)
    ));
    assert!(TcpListener::bind(addr).await.is_err());
    recovery.shutdown().await.unwrap();
    let restored = HostedOwner::start(config()).await.unwrap();
    assert_eq!(restored.mode, OwnerMode::Normal);
    let addr = restored.address;
    let token = restored
        .bootstrap("main", &format!("http://{addr}"))
        .unwrap();
    let (_, task) = exchange(
        addr,
        "GET",
        &format!("/api/v1/tasks/{id}"),
        &format!("Host: {addr}\r\nAuthorization: Bearer {token}\r\n"),
        &[],
    )
    .await;
    assert!(
        String::from_utf8(task)
            .unwrap()
            .contains("restored from backup")
    );
    restored.shutdown().await.unwrap();
}

#[tokio::test]
async fn shutdown_joins_a_manual_backup_after_its_client_disconnects() {
    let root = Profile::new();
    let owner = HostedOwner::start(root.config()).await.unwrap();
    let state = owner.normal.as_ref().unwrap();
    let data = state.profile_dir.clone();
    // Observe the join without retaining the service or the profile lock ourselves.
    let transfers = std::sync::Arc::clone(&state.transfers);
    let (pinned, reached) = tokio::sync::oneshot::channel();
    let (release, resume) = mpsc::channel();
    junban_storage::pause_next_backup(&data, pinned, resume);
    let addr = owner.address;
    let token = fs::read_to_string(data.join("access-token")).unwrap();
    let mut socket = tokio::net::TcpStream::connect(addr).await.unwrap();
    socket
        .write_all(
            format!(
                "GET /api/v1/backup HTTP/1.1\r\nHost: {addr}\r\nAuthorization: Bearer {}\r\n\r\n",
                token.trim()
            )
            .as_bytes(),
        )
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(5), reached)
        .await
        .unwrap()
        .unwrap();
    drop(socket);
    assert!(transfers.manual_backup_job.lock().unwrap().is_some());
    let shutdown = tokio::spawn(owner.shutdown());
    tokio::time::timeout(Duration::from_secs(5), async {
        while transfers.manual_backup_job.lock().unwrap().is_some() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("owner must reach the backup join");
    assert!(!shutdown.is_finished());
    assert!(data.join(crate::RUNTIME_FILE).is_file());
    release.send(()).unwrap();
    shutdown.await.unwrap().unwrap();
    assert!(!data.join(crate::RUNTIME_FILE).exists());
    ProfileOwner::open(&data).expect("shutdown released the profile");
    assert_eq!(fs::read_dir(data.join("backups")).unwrap().count(), 0);
}

#[tokio::test]
async fn shutdown_cancels_progressing_restore_upload_and_releases_profile() {
    let root = Profile::new();
    let config = root.config();
    let data = config.profile_dir.clone();
    let owner = HostedOwner::start(config).await.unwrap();
    let addr = owner.address;
    let token = fs::read_to_string(data.join("access-token")).unwrap();
    let mut socket = tokio::net::TcpStream::connect(addr).await.unwrap();
    socket.write_all(format!("POST /api/v1/backup/restore HTTP/1.1\r\nHost: {addr}\r\nAuthorization: Bearer {}\r\nContent-Length: 1000000\r\n\r\nx", token.trim()).as_bytes()).await.unwrap();
    let staging = data.join("backups");
    let staged = || {
        staging
            .read_dir()
            .into_iter()
            .flatten()
            .flatten()
            .any(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with(".restore-upload-")
            })
    };
    tokio::time::timeout(Duration::from_secs(3), async {
        while !staged() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("restore body admitted");
    let mut signal = owner.restart_required_signal();
    assert!(!*signal.borrow_and_update());
    let trickle = async {
        loop {
            tokio::time::sleep(Duration::from_millis(100)).await;
            if socket.write_all(b"x").await.is_err() {
                break;
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(5), async {
        tokio::pin!(trickle);
        let closing = owner.shutdown();
        tokio::pin!(closing);
        tokio::select! {
            result = &mut closing => result.unwrap(),
            () = &mut trickle => closing.await.unwrap(),
        }
    })
    .await
    .expect("shutdown has an absolute grace independent of progress");
    assert!(!staged());
    assert!(!*signal.borrow());
    ProfileOwner::open(&data).expect("shutdown joined its worker and released the profile");
}

#[tokio::test]
async fn untrusted_installation_keeps_core_available_without_plugin_admission() {
    let root = Profile::new();
    let data = root.config().profile_dir;
    fs::create_dir_all(&data).unwrap();
    fs::write(data.join("plugins"), b"not a package directory").unwrap();
    let owner = HostedOwner::start_without_plugins(root.config())
        .await
        .unwrap();
    let addr = owner.address;
    let host = addr.to_string();
    let token = owner.bootstrap("main", &format!("http://{addr}")).unwrap();
    for (method, path) in [
        ("GET", "/api/v1/plugins"),
        ("POST", "/api/v1/plugins/example/retry"),
    ] {
        assert_eq!(status(addr, &host, method, path, token).await, 503);
    }
    assert_eq!(
        status(addr, &host, "GET", "/api/v1/profile", token).await,
        200
    );
    let headers = format!(
        "Host: {host}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nIdempotency-Key: {}\r\n",
        OperationId::new()
    );
    assert_eq!(
        exchange(
            addr,
            "POST",
            "/api/v1/tasks",
            &headers,
            br#"{"title":"plugins not required"}"#
        )
        .await
        .0,
        201
    );
    assert_eq!(
        status(addr, &host, "GET", "/api/v1/backup", token).await,
        200
    );
    owner.shutdown().await.unwrap();
    assert_eq!(
        fs::read(data.join("plugins")).unwrap(),
        b"not a package directory"
    );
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
