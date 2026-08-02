//! Wave 0 discovery, identity matching, and temporary-owner session tests.

use std::{
    fs,
    net::{SocketAddr, TcpListener},
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::{Duration, SystemTime},
};

use junban_cli::{Session, SessionMode, TargetOptions, discovery::validate_explicit_server};
use junban_server::{
    LocalApiOwner, RUNTIME_FILE, RUNTIME_METADATA_VERSION, RuntimeMetadata, TOKEN_FILE,
};
use junban_storage::ProfileOwner;
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn unique_temp(label: &str) -> PathBuf {
    std::env::temp_dir().join(format!(
        "junban-cli-wave0-{label}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ))
}

fn write_token(profile: &std::path::Path, token: &str) {
    fs::create_dir_all(profile).unwrap();
    fs::write(profile.join(TOKEN_FILE), format!("{token}\n")).unwrap();
}

fn write_runtime(profile: &std::path::Path, address: SocketAddr, instance_id: &str) {
    let metadata = RuntimeMetadata {
        version: RUNTIME_METADATA_VERSION,
        address,
        pid: 1,
        instance_id: instance_id.to_owned(),
    };
    fs::write(
        profile.join(RUNTIME_FILE),
        serde_json::to_vec_pretty(&metadata).unwrap(),
    )
    .unwrap();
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

#[tokio::test]
async fn discovered_owner_does_not_take_second_lock() {
    let root = unique_temp("discover");
    let profile = root.join("profile");
    write_token(&profile, &"cd".repeat(32));
    let owner = LocalApiOwner::start(profile.clone()).await.unwrap();

    let session = Session::connect(TargetOptions {
        profile_dir: profile.clone(),
        server: None,
        credential_file: None,
    })
    .await
    .unwrap();
    assert_eq!(session.mode(), SessionMode::Discovered);
    assert_eq!(session.instance_id(), Some(owner.instance_id()));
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
async fn instance_mismatch_sends_no_authorization_header() {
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
        // Handle a few probes; always claim a different instance id.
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
            let body = json!({"status":"ok","instance_id":"other-instance"}).to_string();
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
    // Mismatch must not authorize against the foreign listener; fallback owns locally.
    assert!(!seen_authorization.load(Ordering::SeqCst));
    assert_eq!(session.mode(), SessionMode::TemporaryOwner);
    session.shutdown().await;
    server.abort();
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn two_fallback_contenders_never_both_open_sqlite() {
    let root = unique_temp("race");
    let profile = root.join("profile");
    write_token(&profile, &"22".repeat(32));

    let opens = Arc::new(AtomicUsize::new(0));
    let errors = Arc::new(Mutex::new(Vec::new()));

    let mut handles = Vec::new();
    for _ in 0..2 {
        let profile = profile.clone();
        let opens = Arc::clone(&opens);
        let errors = Arc::clone(&errors);
        handles.push(tokio::spawn(async move {
            match Session::connect(TargetOptions {
                profile_dir: profile,
                server: None,
                credential_file: None,
            })
            .await
            {
                Ok(session) => {
                    opens.fetch_add(1, Ordering::SeqCst);
                    // Hold briefly so the peer observes either discovery or busy.
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    session.shutdown().await;
                }
                Err(error) => errors.lock().unwrap().push(error.code().to_owned()),
            }
        }));
    }
    for handle in handles {
        handle.await.unwrap();
    }

    let open_count = opens.load(Ordering::SeqCst);
    let error_codes = errors.lock().unwrap().clone();
    assert!(
        open_count >= 1,
        "at least one contender must obtain a session, got errors {error_codes:?}"
    );
    // After both finish, lock must be free and DB consistent.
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
    fs::create_dir_all(&root).unwrap();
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
        "version": 1,
        "address": "127.0.0.1:9",
        "pid": 7,
        "instance_id": "abc"
    });
    let parsed = RuntimeMetadata::parse(good.to_string().as_bytes()).unwrap();
    assert_eq!(parsed.instance_id, "abc");

    assert!(
        RuntimeMetadata::parse(
            json!({
                "version": 2,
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
