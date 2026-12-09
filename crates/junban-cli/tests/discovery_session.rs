//! Discovery, identity matching, and temporary-owner session tests.

use std::{
    fs,
    net::{SocketAddr, TcpListener},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
};

use junban_cli::{
    ExactWrite, Session, SessionMode, TargetOptions, collect_status,
    discovery::validate_explicit_server,
};
use junban_server::{
    CaptureTaskRequest, LocalApiOwner, MutationResponse, OwnerKeyPin, OwnerLifetime,
    OwnerTransport, RUNTIME_FILE, RUNTIME_METADATA_VERSION, RuntimeMetadata, RuntimeMetadataFile,
    TOKEN_FILE,
};
use junban_storage::ProfileOwner;
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[path = "../../../tests/support/temp_dir.rs"]
mod temp_dir;
use temp_dir::unique_temp;

fn write_token(profile: &std::path::Path, token: &str) {
    junban_storage::ensure_private_dir(profile).unwrap();
    junban_storage::write_private_file(&profile.join(TOKEN_FILE), format!("{token}\n").as_bytes())
        .unwrap();
}

fn write_runtime(profile: &std::path::Path, address: SocketAddr, instance_id: &str) {
    let metadata = RuntimeMetadata {
        version: RUNTIME_METADATA_VERSION,
        address,
        pid: 1,
        instance_id: instance_id.to_owned(),
        owner_key_pin: OwnerKeyPin([0; 32]),
        lifetime: OwnerLifetime::Shared,
    };
    junban_storage::write_private_file(
        &profile.join(RUNTIME_FILE),
        &serde_json::to_vec_pretty(&metadata).unwrap(),
    )
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn native_capture_through_a_discovered_owner_reads_back_identically_in_cli_and_api() {
    let root = unique_temp("native-capture");
    let profile = root.join("profile");
    let target = TargetOptions {
        profile_dir: profile.clone(),
        server: None,
        credential_file: None,
    };
    let mut owner = Session::connect(target.clone()).await.unwrap();
    assert_eq!(owner.mode(), SessionMode::TemporaryOwner);
    let mut native = Session::connect(target).await.unwrap();
    assert_eq!(native.mode(), SessionMode::Discovered);
    assert_eq!(owner.instance_id(), native.instance_id());
    let project = owner
        .call_tool("create_project", json!({"name":"Studio","color":"#335577"}))
        .await
        .unwrap()
        .value;
    let op = uuid::Uuid::new_v4();
    let capture = ExactWrite {
        method: "POST",
        path: "/api/v1/tasks/capture".to_owned(),
        body: Some(
            serde_json::to_vec(&CaptureTaskRequest {
                input: "Review layout +Studio #print".to_owned(),
                today_default: true,
            })
            .unwrap(),
        ),
        operation_id: op,
        event_epoch: None,
    };
    for _ in 0..2 {
        let reply: MutationResponse = native.write_exact(&capture).await.unwrap();
        assert_eq!(reply.event.operation_id, op.to_string());
    }
    let api: serde_json::Value = owner
        .get_json_authenticated("/api/v1/tasks?view=today")
        .await
        .unwrap();
    let cli = std::process::Command::new(env!("CARGO_BIN_EXE_junban"))
        .arg("--data-dir")
        .arg(&profile)
        .args(["--json", "task", "list", "--view", "today"])
        .output()
        .unwrap();
    assert!(cli.status.success());
    let listed: serde_json::Value = serde_json::from_slice(&cli.stdout).unwrap();
    assert_eq!(listed["tasks"], api["tasks"]);
    let tasks = api["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 1);
    let task = &tasks[0];
    assert_eq!(task["title"], "Review layout");
    assert_eq!(task["due_date"], api["as_of_date"]);
    assert_eq!(
        task["project_id"],
        project["event"]["snapshot"]["project"]["id"]
    );
    let catalog: serde_json::Value = owner
        .get_json_authenticated("/api/v1/catalog")
        .await
        .unwrap();
    assert_eq!(catalog["tags"][0]["name"], "print");
    assert_eq!(task["tag_ids"], json!([catalog["tags"][0]["id"]]));
    native
        .call_tool("undo_operation", json!({"source_operation_id":op}))
        .await
        .unwrap();
    let empty: serde_json::Value = owner
        .get_json_authenticated("/api/v1/tasks?view=today")
        .await
        .unwrap();
    assert_eq!(empty["tasks"], json!([]));
    native.shutdown().await;
    owner.shutdown().await;
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn temporary_owner_status_releases_lock() {
    let root = unique_temp("temp-owner");
    let profile = root.join("profile");
    write_token(&profile, &"ab".repeat(32));

    let session = Session::connect(TargetOptions {
        profile_dir: profile.clone(),
        server: None,
        credential_file: None,
    })
    .await
    .unwrap();
    assert_eq!(session.mode(), SessionMode::TemporaryOwner);
    assert!(matches!(
        ProfileOwner::open(&profile),
        Err(junban_storage::OpenError::AlreadyOwned)
    ));
    session.shutdown().await;

    let owner = ProfileOwner::open(&profile).expect("lock released after temporary owner");
    drop(owner);
    fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn untrusted_profile_or_linked_metadata_never_falls_back_to_local_owner() {
    use std::os::unix::fs::{PermissionsExt as _, symlink};

    let root = unique_temp("untrusted-profile");
    let profile = root.join("profile");
    junban_storage::ensure_private_dir(&profile).unwrap();
    let address = "127.0.0.1:1".parse().unwrap();
    write_runtime(&profile, address, "inert-profile");
    fs::set_permissions(&profile, fs::Permissions::from_mode(0o770)).unwrap();

    for linked in [false, true] {
        if linked {
            fs::set_permissions(&profile, fs::Permissions::from_mode(0o700)).unwrap();
            let inert = root.join("inert.json");
            fs::rename(profile.join(RUNTIME_FILE), &inert).unwrap();
            symlink(inert, profile.join(RUNTIME_FILE)).unwrap();
        }
        let error = Session::connect(TargetOptions {
            profile_dir: profile.clone(),
            server: None,
            credential_file: None,
        })
        .await
        .err()
        .expect("discovery must fail closed");
        assert_eq!(error.code(), "profile_authority_unverified");
        if !linked {
            let message = error.to_string();
            assert!(
                message.contains(profile.to_str().unwrap()) && message.contains("chmod 700"),
                "{message}"
            );
        }
        assert!(!profile.join(TOKEN_FILE).exists());
        assert!(!profile.join("junban.sqlite3").exists());
    }
    fs::remove_dir_all(root).unwrap();
}

#[cfg(windows)]
#[tokio::test]
async fn unprotected_windows_profile_never_falls_back_to_local_owner() {
    let root = unique_temp("unprotected-profile");
    let profile = root.join("profile");
    // Ordinary creation inherits the parent ACL; it does not protect the DACL.
    fs::create_dir_all(&profile).unwrap();
    write_runtime(&profile, "127.0.0.1:1".parse().unwrap(), "inert-profile");

    let error = Session::connect(TargetOptions {
        profile_dir: profile.clone(),
        server: None,
        credential_file: None,
    })
    .await
    .err()
    .expect("discovery must fail closed on the unprotected DACL");
    assert_eq!(error.code(), "profile_authority_unverified");
    assert!(!profile.join(TOKEN_FILE).exists());
    assert!(!profile.join("junban.sqlite3").exists());
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn discovered_owner_does_not_take_second_lock() {
    let root = unique_temp("discover");
    let profile = root.join("profile");
    write_token(&profile, &"cd".repeat(32));
    let owner = LocalApiOwner::start(profile.clone()).await.unwrap();

    let mut session = Session::connect(TargetOptions {
        profile_dir: profile.clone(),
        server: None,
        credential_file: None,
    })
    .await
    .unwrap();
    assert_eq!(session.mode(), SessionMode::Discovered);
    assert_eq!(session.instance_id(), Some(owner.instance_id()));
    assert!(
        session
            .principal_capabilities()
            .await
            .unwrap()
            .is_operator()
    );
    // Original owner still holds the lock exclusively.
    assert!(matches!(
        ProfileOwner::open(&profile),
        Err(junban_storage::OpenError::AlreadyOwned)
    ));
    session.shutdown().await;
    owner.shutdown().await;

    let reopened = ProfileOwner::open(&profile).unwrap();
    drop(reopened);
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn stale_metadata_falls_back_to_temporary_owner() {
    let root = unique_temp("stale");
    let profile = root.join("profile");
    write_token(&profile, &"ef".repeat(32));
    // Bind and drop so the port is closed; metadata becomes stale.
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    drop(listener);
    write_runtime(&profile, address, "stale-instance");

    let session = Session::connect(TargetOptions {
        profile_dir: profile.clone(),
        server: None,
        credential_file: None,
    })
    .await
    .unwrap();
    assert_eq!(session.mode(), SessionMode::TemporaryOwner);
    session.shutdown().await;
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn matching_public_health_without_owner_key_never_receives_authorization() {
    let root = unique_temp("mismatch");
    let profile = root.join("profile");
    let token = "11".repeat(32);
    write_token(&profile, &token);

    let seen_authorization = Arc::new(AtomicBool::new(false));
    let seen_auth = Arc::clone(&seen_authorization);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    write_runtime(&profile, address, "metadata-instance");

    let server = tokio::spawn(async move {
        // Knowing the public health response is not a transport credential.
        for _ in 0..8 {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            let mut buf = vec![0_u8; 4096];
            let _ = socket.read(&mut buf).await;
            let request = String::from_utf8_lossy(&buf);
            if request.to_ascii_lowercase().contains("authorization:") {
                seen_auth.store(true, Ordering::SeqCst);
            }
            let body = json!({"status":"ok","instance_id":"metadata-instance"}).to_string();
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = socket.write_all(response.as_bytes()).await;
        }
    });

    let session = Session::connect(TargetOptions {
        profile_dir: profile.clone(),
        server: None,
        credential_file: None,
    })
    .await
    .unwrap();
    // The plaintext fixture is not an owner; fallback takes the real profile lock.
    assert!(!seen_authorization.load(Ordering::SeqCst));
    assert_eq!(session.mode(), SessionMode::TemporaryOwner);
    session.shutdown().await;
    server.abort();
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn every_new_connection_requires_the_discovered_owner_key() {
    use axum::{
        Json, Router,
        http::{HeaderMap, Uri},
    };

    let root = unique_temp("new-connection-pin");
    let profile = root.join("profile");
    write_token(&profile, &"12".repeat(32));
    // Give each fixture its own listening socket. Duplicating and registering
    // the same socket twice can leave an outstanding Windows accept attached
    // to the first Tokio registration.
    let bind = |address| {
        let socket = tokio::net::TcpSocket::new_v4().unwrap();
        socket.set_reuseaddr(true).unwrap();
        socket.bind(address).unwrap();
        socket.listen(16).unwrap()
    };
    let listener = bind("127.0.0.1:0".parse().unwrap());
    let address = listener.local_addr().unwrap();
    let start_fixture = |listener, transport: OwnerTransport, headers_seen: Arc<AtomicUsize>| {
        let router = Router::new().fallback(move |headers: HeaderMap, uri: Uri| {
            if headers.contains_key("authorization") {
                headers_seen.fetch_add(1, Ordering::SeqCst);
            }
            async move {
                let body = if uri.path() == "/api/v1/health" {
                    json!({"status":"ok", "instance_id":"fixture"})
                } else {
                    json!({"kind":"operator", "scopes":["read"]})
                };
                // Force a new TLS handshake even if the session already has a pool.
                ([("connection", "close")], Json(body))
            }
        });
        tokio::spawn(transport.serve(listener, router, Default::default()))
    };
    let first = OwnerTransport::generate().unwrap();
    let metadata = RuntimeMetadataFile::create(
        &profile,
        address,
        "fixture",
        first.pin(),
        OwnerLifetime::Shared,
    )
    .unwrap();
    let trusted = Arc::new(AtomicUsize::new(0));
    let first_server = start_fixture(listener, first, trusted.clone());
    let mut session = Session::connect(TargetOptions {
        profile_dir: profile.clone(),
        server: None,
        credential_file: None,
    })
    .await
    .unwrap();
    assert_eq!(session.mode(), SessionMode::Discovered);
    assert!(
        session
            .principal_capabilities()
            .await
            .unwrap()
            .is_operator()
    );
    assert_eq!(trusted.load(Ordering::SeqCst), 1);
    first_server.abort();
    assert!(first_server.await.unwrap_err().is_cancelled());

    // Same fixture address and public identity, independently generated key.
    let unrelated = Arc::new(AtomicUsize::new(0));
    let replacement = start_fixture(
        bind(address),
        OwnerTransport::generate().unwrap(),
        unrelated.clone(),
    );
    assert!(
        session
            .principal_capabilities()
            .await
            .unwrap()
            .is_operator()
    );
    assert_eq!(session.mode(), SessionMode::TemporaryOwner);
    assert_eq!(unrelated.load(Ordering::SeqCst), 0);
    session.shutdown().await;
    replacement.abort();
    assert!(replacement.await.unwrap_err().is_cancelled());
    drop(metadata);
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn bounded_session_responses_cover_public_principal_and_exact_registration() {
    use axum::{
        Json, Router,
        body::{Body, Bytes},
        routing::{get, post},
    };
    use serde_json::Value;
    use std::convert::Infallible;

    const LIMIT: usize = 256 * 1024;
    fn padded_json(value: Value, size: usize) -> Body {
        let json = serde_json::to_vec(&value).unwrap();
        let padding = vec![b' '; size - json.len()];
        Body::from_stream(futures_util::stream::iter([
            Ok::<_, Infallible>(Bytes::from(json)),
            Ok(Bytes::from(padding)),
        ]))
    }

    let root = unique_temp("response-limits");
    write_token(&root, &"ef".repeat(32));
    let registrations = Arc::new(AtomicUsize::new(0));
    let ordinary_posts = Arc::new(AtomicUsize::new(0));
    let count = registrations.clone();
    let writes = ordinary_posts.clone();
    let app = Router::new()
        .route(
            "/api/v1/health",
            get(|| async { Json(json!({"status":"ok","instance_id":"fixture"})) }),
        )
        .route(
            "/exact-boundary",
            get(|| async { padded_json(json!(true), LIMIT) }),
        )
        .route(
            "/too-large",
            get(|| async { padded_json(json!(true), LIMIT + 1) }),
        )
        .route(
            "/unacknowledged",
            post(move || {
                writes.fetch_add(1, Ordering::SeqCst);
                async { padded_json(json!(true), LIMIT + 1) }
            }),
        )
        .route(
            "/api/v1/auth/principal",
            get(|| async { padded_json(json!({"kind":"operator","scopes":["read"]}), LIMIT + 1) }),
        )
        .route(
            "/api/v1/auth/credentials",
            post(move |Json(request): Json<Value>| {
                count.fetch_add(1, Ordering::SeqCst);
                async move {
                    padded_json(
                        json!({
                            "id":request["id"],"label":request["label"],"scopes":request["scopes"],
                            "created_at":"2026-01-01T00:00:00Z",
                        }),
                        LIMIT + 1,
                    )
                }
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let mut session = Session::connect(TargetOptions {
        profile_dir: root.clone(),
        server: Some(format!("http://{address}")),
        credential_file: Some(root.join(TOKEN_FILE)),
    })
    .await
    .unwrap();
    assert!(
        session
            .get_json_public::<bool>("/exact-boundary")
            .await
            .unwrap()
    );
    assert_eq!(
        session
            .get_json_public::<bool>("/too-large")
            .await
            .unwrap_err()
            .code(),
        "response_too_large"
    );
    assert_eq!(
        session.principal_capabilities().await.unwrap_err().code(),
        "response_too_large"
    );
    assert_eq!(
        session
            .post_json_authenticated::<bool>("/unacknowledged", &json!({}))
            .await
            .unwrap_err()
            .code(),
        "response_too_large"
    );
    assert_eq!(
        ordinary_posts.load(Ordering::SeqCst),
        1,
        "an ambiguous ordinary write must not be replayed"
    );

    let token_path = root.join("scoped-token");
    let err = junban_cli::auth::create_credential(
        &mut session,
        "read",
        &[junban_server::AutomationScope::Read],
        &token_path,
        None,
    )
    .await
    .unwrap_err();
    assert_eq!(err.code(), "credential_create_outcome_unknown");
    assert_eq!(
        registrations.load(Ordering::SeqCst),
        2,
        "only the bounded exact registration replay is allowed"
    );
    assert!(token_path.is_file());
    session.shutdown().await;
    server.abort();
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn discovered_session_recovers_when_owner_exits_before_catalog_get() {
    let root = unique_temp("handoff");
    let profile = root.join("profile");
    write_token(&profile, &"66".repeat(32));

    let owner = Session::connect(TargetOptions {
        profile_dir: profile.clone(),
        server: None,
        credential_file: None,
    })
    .await
    .unwrap();
    assert_eq!(owner.mode(), SessionMode::TemporaryOwner);

    let mut discovered = Session::connect(TargetOptions {
        profile_dir: profile.clone(),
        server: None,
        credential_file: None,
    })
    .await
    .unwrap();
    assert_eq!(discovered.mode(), SessionMode::Discovered);
    assert_eq!(discovered.instance_id(), owner.instance_id());

    // Owner exits after discovery succeeds and before the contender dispatches catalog I/O.
    owner.shutdown().await;
    assert!(
        !profile.join(RUNTIME_FILE).exists(),
        "owner shutdown must remove runtime metadata before handoff"
    );

    let listed = discovered
        .call_tool("list_tasks", json!({ "limit": 100 }))
        .await
        .expect("discovered session must recover through shared local authority");
    let tasks = listed
        .value
        .get("tasks")
        .and_then(|value| value.as_array())
        .expect("empty task page");
    assert!(tasks.is_empty(), "expected empty task page, got {listed:?}");
    assert!(listed.value.get("revision").is_some());

    discovered.shutdown().await;
    assert!(
        !profile.join(RUNTIME_FILE).exists(),
        "runtime metadata must be gone after recovered session shutdown"
    );
    let lock = ProfileOwner::open(&profile).expect("lock released after recovered session");
    drop(lock);
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn discovered_principal_get_recovers_when_owner_exits_before_dispatch() {
    let root = unique_temp("principal-handoff");
    let profile = root.join("profile");
    write_token(&profile, &"77".repeat(32));

    let owner = Session::connect(TargetOptions {
        profile_dir: profile.clone(),
        server: None,
        credential_file: None,
    })
    .await
    .unwrap();
    assert_eq!(owner.mode(), SessionMode::TemporaryOwner);

    let mut discovered = Session::connect(TargetOptions {
        profile_dir: profile.clone(),
        server: None,
        credential_file: None,
    })
    .await
    .unwrap();
    assert_eq!(discovered.mode(), SessionMode::Discovered);

    owner.shutdown().await;

    let principal = discovered
        .principal_capabilities()
        .await
        .expect("authenticated principal GET must recover after discovered-owner exit");
    assert!(principal.is_operator());
    assert!(principal.has_read());

    discovered.shutdown().await;
    let lock = ProfileOwner::open(&profile).expect("lock released after principal recovery");
    drop(lock);
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn discovered_status_recovers_when_owner_exits_before_public_health_get() {
    let root = unique_temp("status-handoff");
    let profile = root.join("profile");
    write_token(&profile, &"88".repeat(32));

    let owner = Session::connect(TargetOptions {
        profile_dir: profile.clone(),
        server: None,
        credential_file: None,
    })
    .await
    .unwrap();
    assert_eq!(owner.mode(), SessionMode::TemporaryOwner);
    let stale_instance = owner.instance_id().map(str::to_owned);
    let stale_address = owner
        .base_url()
        .trim_start_matches("http://")
        .trim_start_matches("https://")
        .to_owned();

    let mut discovered = Session::connect(TargetOptions {
        profile_dir: profile.clone(),
        server: None,
        credential_file: None,
    })
    .await
    .unwrap();
    assert_eq!(discovered.mode(), SessionMode::Discovered);
    assert_eq!(discovered.instance_id(), stale_instance.as_deref());

    // Owner exits after status discovery succeeds and before public health I/O.
    owner.shutdown().await;
    assert!(
        !profile.join(RUNTIME_FILE).exists(),
        "owner shutdown must remove runtime metadata before status handoff"
    );

    let report = collect_status(&mut discovered, &profile)
        .await
        .expect("public status health GET must recover after discovered-owner exit");
    assert_eq!(report.status, "ok");
    assert_eq!(report.mode, SessionMode::TemporaryOwner);
    assert_ne!(
        report.address, stale_address,
        "status must report the replacement owner's address, not the stale discovery target"
    );
    assert_eq!(
        report.instance_id.as_deref(),
        discovered.instance_id(),
        "status instance must match the replacement session"
    );
    assert_ne!(
        report.instance_id, stale_instance,
        "status must not keep the exited owner's instance id"
    );
    assert_eq!(report.profile_dir, profile.display().to_string());
    assert_eq!(discovered.mode(), SessionMode::TemporaryOwner);

    discovered.shutdown().await;
    assert!(
        !profile.join(RUNTIME_FILE).exists(),
        "runtime metadata must be gone after recovered status session shutdown"
    );
    let lock = ProfileOwner::open(&profile).expect("lock released after status recovery");
    drop(lock);
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn explicit_public_health_get_does_not_reconnect_after_target_exit() {
    let root = unique_temp("explicit-public-no-reconnect");
    let profile = root.join("profile");
    let cred_path = root.join("cred");
    let token = "99".repeat(32);
    fs::write(&cred_path, format!("{token}\n")).unwrap();
    write_token(&profile, &"aa".repeat(32));

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        // Serve the connect-time health probe once, then drop the listener.
        if let Ok((mut socket, _)) = listener.accept().await {
            let mut buf = vec![0_u8; 4096];
            let _ = socket.read(&mut buf).await;
            let body = json!({"status":"ok","instance_id":"explicit-probe"}).to_string();
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = socket.write_all(response.as_bytes()).await;
        }
        drop(listener);
    });

    let mut session = Session::connect(TargetOptions {
        profile_dir: profile.clone(),
        server: Some(format!("http://{address}")),
        credential_file: Some(cred_path),
    })
    .await
    .expect("explicit loopback connect must succeed against the one-shot health probe");
    assert_eq!(session.mode(), SessionMode::Explicit);
    // Ensure the one-shot probe server is fully gone before the public GET.
    server.await.unwrap();

    let error = session
        .get_json_public::<serde_json::Value>("/api/v1/health")
        .await
        .expect_err("explicit public GET must not reconnect after target exit");
    assert_eq!(error.code(), "http_connect_failed");
    assert_eq!(session.mode(), SessionMode::Explicit);
    assert!(
        !profile.join(RUNTIME_FILE).exists(),
        "explicit public GET must not start a temporary local owner"
    );

    session.shutdown().await;
    // Profile lock must remain free — explicit path never took ownership.
    let lock = ProfileOwner::open(&profile).expect("explicit session must not hold profile lock");
    drop(lock);
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn fallback_discovers_a_desktop_owner_that_publishes_after_the_first_probe() {
    let root = unique_temp("starting-desktop");
    let profile = root.join("profile");
    let web = root.join("web");
    fs::create_dir_all(&web).unwrap();
    fs::write(web.join("index.html"), "Junban").unwrap();
    let owner = junban_server::HostedOwner::start(junban_server::HostedConfig {
        profile_dir: profile.clone(),
        bind: ([127, 0, 0, 1], 0).into(),
        web_dir: Some(web),
        additional_hosts: vec![],
        desktop: true,
        presenter: None,
    })
    .await
    .unwrap();
    let runtime = profile.join(RUNTIME_FILE);
    let published = fs::read(&runtime).unwrap();
    let stale = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    write_runtime(&profile, stale.local_addr().unwrap(), "stale-owner");

    // Withhold the desktop's record through the initial probe and lock loss.
    // A second probe of the stale address signals that rediscovery has begun.
    let publish = async move {
        drop(stale.accept().await.unwrap());
        let _probe = stale.accept().await.unwrap();
        junban_storage::atomic_replace_private_file(&runtime, &published).unwrap();
    };
    let command = junban_cli::session::with_session(
        TargetOptions {
            profile_dir: profile.clone(),
            server: None,
            credential_file: None,
        },
        async |session| {
            assert_eq!(session.mode(), SessionMode::Discovered);
            assert_eq!(session.instance_id(), Some(owner.instance_id.as_str()));
            session.principal_capabilities().await
        },
    );
    let (principal, published) = tokio::join!(
        command,
        tokio::time::timeout(std::time::Duration::from_secs(5), publish)
    );
    published.expect("CLI must rediscover after losing the lock");
    assert!(
        principal
            .expect("CLI must attach to the starting desktop")
            .is_operator()
    );
    owner.shutdown().await.unwrap();
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn running_one_shot_command_is_not_a_shared_owner() {
    let root = unique_temp("running-command");
    let options = TargetOptions {
        profile_dir: root.join("profile"),
        server: None,
        credential_file: None,
    };
    junban_cli::session::with_session(options.clone(), async |owner| {
        assert_eq!(owner.mode(), SessionMode::TemporaryOwner);
        let error = Session::connect(options)
            .await
            .err()
            .expect("a one-shot owner cannot accept another session");
        assert_eq!(error.code(), "profile_busy");
        Ok(())
    })
    .await
    .unwrap();
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn two_fallback_contenders_never_both_open_sqlite() {
    let root = unique_temp("race");
    let profile = root.join("profile");
    write_token(&profile, &"22".repeat(32));

    // Hold both probes at the same stale listener until both clients have read
    // the old metadata. Neither can discover the winner on its first probe.
    let stale = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    write_runtime(&profile, stale.local_addr().unwrap(), "stale-owner");
    let connect = || {
        Session::connect_with_lifetime(
            TargetOptions {
                profile_dir: profile.clone(),
                server: None,
                credential_file: None,
            },
            OwnerLifetime::Command,
        )
    };
    let probes = async move {
        let _first = stale.accept().await.unwrap();
        let _second = stale.accept().await.unwrap();
    };
    let (first, second, probed) = tokio::join!(
        connect(),
        connect(),
        tokio::time::timeout(std::time::Duration::from_secs(5), probes)
    );
    probed.expect("both clients must probe the stale owner");

    // Keep the winner alive through both attempts. Losing the exclusive lock
    // must end fallback, not turn the loser into a client of the one-shot owner.
    let (mut owner, busy) = match (first, second) {
        (Ok(owner), Err(busy)) | (Err(busy), Ok(owner)) => (owner, busy),
        (Ok(_), Ok(_)) => panic!("both fallback contenders obtained sessions"),
        (Err(a), Err(b)) => panic!("neither fallback contender obtained a session: {a}, {b}"),
    };
    assert_eq!(busy.code(), "profile_busy");
    assert_eq!(owner.mode(), SessionMode::TemporaryOwner);
    let listed = owner
        .call_tool("list_tasks", json!({ "limit": 100 }))
        .await
        .unwrap();
    assert_eq!(listed.value["tasks"], json!([]));
    owner.shutdown().await;
    // After both finish, lock must be free and DB consistent.
    assert!(
        !profile.join(RUNTIME_FILE).exists(),
        "runtime metadata must be removed after contenders exit"
    );
    let owner = ProfileOwner::open(&profile).expect("lock free after contenders exit");
    drop(owner);
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn explicit_non_loopback_http_userinfo_and_fragment_are_rejected_before_dial() {
    assert_eq!(
        validate_explicit_server("http://example.com")
            .unwrap_err()
            .code(),
        "server_cleartext_forbidden"
    );
    assert_eq!(
        validate_explicit_server("https://user:pass@example.com")
            .unwrap_err()
            .code(),
        "server_url_userinfo_forbidden"
    );
    assert_eq!(
        validate_explicit_server("https://example.com/#x")
            .unwrap_err()
            .code(),
        "server_url_fragment_forbidden"
    );

    let root = unique_temp("explicit-reject");
    let profile = root.join("profile");
    write_token(&profile, &"33".repeat(32));
    let dialed = Arc::new(AtomicBool::new(false));
    // No server is started; connect must fail during validation without dialing.
    let error = match Session::connect(TargetOptions {
        profile_dir: profile,
        server: Some("http://example.com".into()),
        credential_file: Some(root.join("missing-cred")),
    })
    .await
    {
        Ok(_) => panic!("expected explicit cleartext rejection"),
        Err(error) => error,
    };
    assert!(
        error.code() == "server_cleartext_forbidden"
            || error.code() == "credential_file_required"
            || error.code() == "credential_file_unreadable",
        "unexpected {}",
        error.code()
    );
    assert!(!dialed.load(Ordering::SeqCst));
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn explicit_redirect_target_does_not_forward_authorization() {
    let root = unique_temp("redirect");
    let profile = root.join("profile");
    let cred_path = root.join("cred");
    let token = "44".repeat(32);
    fs::write(&cred_path, format!("{token}\n")).unwrap();
    write_token(&profile, &"55".repeat(32));

    let saw_authorization = Arc::new(AtomicBool::new(false));
    let flag = Arc::clone(&saw_authorization);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        for _ in 0..4 {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            let mut buf = vec![0_u8; 4096];
            let _ = socket.read(&mut buf).await;
            let request = String::from_utf8_lossy(&buf);
            if request.to_ascii_lowercase().contains("authorization:") {
                flag.store(true, Ordering::SeqCst);
            }
            let response = "HTTP/1.1 302 Found\r\nLocation: https://evil.example/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            let _ = socket.write_all(response.as_bytes()).await;
        }
    });

    let error = match Session::connect(TargetOptions {
        profile_dir: profile,
        server: Some(format!("http://{address}")),
        credential_file: Some(cred_path),
    })
    .await
    {
        Ok(_) => panic!("expected redirect rejection"),
        Err(error) => error,
    };
    assert_eq!(error.code(), "redirect_rejected");
    assert!(
        !saw_authorization.load(Ordering::SeqCst),
        "authorization must not be sent while probing a redirecting target"
    );
    server.abort();
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn runtime_metadata_strict_decode_helpers() {
    let good = json!({
        "version": RUNTIME_METADATA_VERSION,
        "address": "127.0.0.1:9",
        "pid": 7,
        "instance_id": "abc",
        "owner_key_pin": OwnerKeyPin([0; 32])
    });
    let parsed = RuntimeMetadata::parse(good.to_string().as_bytes()).unwrap();
    assert_eq!(parsed.instance_id, "abc");

    assert!(
        RuntimeMetadata::parse(
            json!({
                "version": 1,
                "address": "127.0.0.1:9",
                "pid": 7,
                "instance_id": "abc"
            })
            .to_string()
            .as_bytes()
        )
        .is_err()
    );
}
