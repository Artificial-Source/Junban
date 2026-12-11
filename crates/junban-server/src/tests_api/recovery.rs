//! HTTP recovery, restore cutover and ownership tests.

use std::{
    convert::Infallible,
    fs,
    path::Path,
    pin::Pin,
    sync::atomic::Ordering,
    task::{Context, Poll},
    time::{Duration, Instant},
};

use axum::{
    body::{Body, Bytes},
    http::{Method, StatusCode, header},
    response::IntoResponse,
};
use futures_core::Stream;
use http_body_util::BodyExt;
use junban_app::Repository;
use junban_domain::{frame_backup_envelope, parse_backup_envelope, sha256_hex};
use junban_storage::{OpenError, ProfileOwner, RecoveryOwner};
use tower::ServiceExt;

use super::{
    HOST, TOKEN, TestContext, authenticated, bearer, create_automation_via_api,
    create_task_payload, default_voice_config, json, operation_header, read_json, read_sse_chunk,
    request, response_bytes, task_id_from,
};
use crate::routes::recovery::{BackupValidationCheckpoint, restore_failure_after_quiescence};
use crate::{
    MAX_BODY_BYTES, RecoveryRestoreCheckpoint, RecoveryRestoreStage, RecoveryState, RequestId,
    recovery_router,
};

fn staged_file_count(profile_dir: &Path) -> usize {
    [profile_dir.join("backups"), profile_dir.join("transfers")]
        .into_iter()
        .filter_map(|directory| fs::read_dir(directory).ok())
        .flatten()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_name().to_string_lossy().starts_with('.'))
        .count()
}

struct HeldBodyStream {
    first: Option<Bytes>,
}

impl Stream for HeldBodyStream {
    type Item = Result<Bytes, Infallible>;

    fn poll_next(mut self: Pin<&mut Self>, _context: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.first
            .take()
            .map_or(Poll::Pending, |bytes| Poll::Ready(Some(Ok(bytes))))
    }
}

const VALIDATE: &str = "/api/v1/backup/validate";

fn validation_upload(body: Body) -> axum::http::Request<Body> {
    authenticated(Method::POST, VALIDATE)
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .body(body)
        .unwrap()
}

async fn download_backup(context: &TestContext) -> Vec<u8> {
    let response = context
        .request(
            authenticated(Method::GET, "/api/v1/backup")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    response_bytes(response).await
}

pub(super) async fn assert_busy_restore_preserves_profile(
    context: &TestContext,
    request: axum::http::Request<Body>,
    sentinel: &serde_json::Value,
) {
    let before = context.state.service.get_sync_state().await.unwrap();
    let checkpoint = BackupValidationCheckpoint::default();
    *context.state.test_hooks.restore_validated.lock().unwrap() = Some(checkpoint.clone());
    let mut restoring = tokio::spawn(context.app.clone().oneshot(request));
    tokio::select! {
        response = &mut restoring => panic!("restore returned before validation: {:?}", response.unwrap().unwrap().status()),
        () = checkpoint.reached.notified() => {}
    }
    let response = super::with_full_storage_queue(&context._owner.repository(), || {}, async {
        checkpoint.release.notify_one();
        restoring.await.unwrap().unwrap()
    })
    .await;
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    let error = json(response).await;
    assert_eq!(error["error"]["code"], "storage_busy");
    assert_eq!(error["error"]["retryable"], true);
    assert!(context.state.maintenance().is_normal());
    assert!(!context.state.maintenance().restart_required());
    assert_eq!(
        context.state.service.get_sync_state().await.unwrap(),
        before
    );
    read_json(
        context,
        &format!("/api/v1/tasks/{}", task_id_from(sentinel)),
    )
    .await;
}

#[tokio::test]
async fn busy_uploaded_restore_preserves_live_data_and_can_retry_without_restart() {
    let context = TestContext::new();
    let backup = Bytes::from(download_backup(&context).await);
    let sentinel = create_task_payload(&context, json!({ "title": "Added after backup" })).await;
    let request = || {
        authenticated(Method::POST, "/api/v1/backup/restore")
            .header(header::CONTENT_TYPE, "application/octet-stream")
            .body(Body::from(backup.clone()))
            .unwrap()
    };
    assert_busy_restore_preserves_profile(&context, request(), &sentinel).await;
    let retried = context.request(request()).await;
    assert_eq!(retried.status(), StatusCode::OK);
    assert_eq!(json(retried).await, json!({"restart_required": true}));
    let reopened = context.reopen();
    let response = reopened
        .request(
            authenticated(
                Method::GET,
                &format!("/api/v1/tasks/{}", task_id_from(&sentinel)),
            )
            .body(Body::empty())
            .unwrap(),
        )
        .await;
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn backup_restores_a_quick_capture_that_created_a_tag() {
    let donor = TestContext::new();
    let captured = donor
        .request(
            operation_header(authenticated(Method::POST, "/api/v1/tasks/capture"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "input": "Buy milk #errands" }).to_string(),
                ))
                .unwrap(),
        )
        .await;
    assert_eq!(captured.status(), StatusCode::CREATED);
    let task_path = format!("/api/v1/tasks/{}", task_id_from(&json(captured).await));
    let backup = download_backup(&donor).await;

    let target = TestContext::new();
    let restored = target
        .request(
            authenticated(Method::POST, "/api/v1/backup/restore")
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::from(backup))
                .unwrap(),
        )
        .await;
    assert_eq!(restored.status(), StatusCode::OK);
    let reopened = target.reopen();
    read_json(&reopened, &task_path).await;
    let catalog = read_json(&reopened, "/api/v1/catalog").await;
    assert_eq!(catalog["tags"][0]["name"], "errands");
}

#[tokio::test]
async fn backup_diagnostics_distinguish_prepared_response_from_refused_request() {
    let context = TestContext::new();
    let get = |path| {
        authenticated(Method::GET, path)
            .body(Body::empty())
            .unwrap()
    };
    // The first body has not been read, so the second request cannot acquire its slot.
    let prepared = context.request(get("/api/v1/backup")).await;
    let refused = context.request(get("/api/v1/backup")).await;
    assert_eq!(prepared.status(), StatusCode::OK);
    assert_eq!(refused.status(), StatusCode::CONFLICT);
    let diagnostics = json(context.request(get("/api/v1/diagnostics")).await).await;
    for response in [&prepared, &refused] {
        let id = response.headers()["x-request-id"].to_str().unwrap();
        let entries: Vec<_> = diagnostics["entries"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|entry| entry["request_id"] == id)
            .collect();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0]["code"], "backup_requested");
        assert_eq!(entries[1]["code"], "backup_response");
        assert_eq!(
            entries[1]["message"],
            format!(
                "Backup response headers ready: HTTP {}.",
                response.status().as_u16()
            )
        );
    }
}

#[tokio::test]
async fn backup_validate_keeps_the_live_profile_and_stream_unchanged() {
    let donor = TestContext::new();
    let source = create_task_payload(&donor, json!({ "title": "In the backup only" })).await;
    let backup = download_backup(&donor).await;

    let target = TestContext::new();
    let sentinel = create_task_payload(&target, json!({ "title": "Keep this live task" })).await;
    #[cfg(feature = "plugin-sdk")]
    let (plugin_policy, runtime) = {
        let changed = target
            .request(
                operation_header(authenticated(
                    Method::PUT,
                    "/api/v1/plugins/community-policy",
                ))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"enabled":true}"#))
                .unwrap(),
            )
            .await;
        assert_eq!(changed.status(), StatusCode::OK);
        (
            json(
                target
                    .request(
                        authenticated(Method::GET, "/api/v1/plugins/community-policy")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await,
            )
            .await,
            target.state.plugin_runtime.snapshot().await.unwrap(),
        )
    };
    let get = |path: &str| {
        authenticated(Method::GET, path)
            .body(Body::empty())
            .unwrap()
    };
    let sync_before = json(target.request(get("/api/v1/sync-state")).await).await;
    let recovery_before = json(target.request(get("/api/v1/recovery/status")).await).await;
    let maintenance_before = json(target.request(get("/api/v1/maintenance/status")).await).await;
    let sentinel_path = format!("/api/v1/tasks/{}", task_id_from(&sentinel));
    let source_path = format!("/api/v1/tasks/{}", task_id_from(&source));
    let sentinel_before = json(target.request(get(&sentinel_path)).await).await;

    let cursor = sync_before["revision"].as_u64().unwrap();
    let stream = target.request(get(&target.event_uri(cursor).await)).await;
    assert_eq!(stream.status(), StatusCode::OK);
    let mut stream = stream.into_body();
    target.wait_until_forwarders(1).await;

    let checked = target.request(validation_upload(Body::from(backup))).await;
    assert_eq!(checked.status(), StatusCode::NO_CONTENT);
    assert!(response_bytes(checked).await.is_empty());
    assert_eq!(staged_file_count(&target.directory.join("profile")), 0);
    assert_eq!(
        json(target.request(get("/api/v1/sync-state")).await).await,
        sync_before
    );
    assert_eq!(
        json(target.request(get("/api/v1/recovery/status")).await).await,
        recovery_before
    );
    assert_eq!(
        json(target.request(get("/api/v1/maintenance/status")).await).await,
        maintenance_before
    );
    assert_eq!(
        json(target.request(get(&sentinel_path)).await).await,
        sentinel_before
    );
    assert_eq!(
        target.request(get(&source_path)).await.status(),
        StatusCode::NOT_FOUND
    );
    #[cfg(feature = "plugin-sdk")]
    {
        assert_eq!(
            json(
                target
                    .request(get("/api/v1/plugins/community-policy"))
                    .await,
            )
            .await,
            plugin_policy,
        );
        assert_eq!(
            target.state.plugin_runtime.snapshot().await.unwrap(),
            runtime
        );
    }

    create_task_payload(&target, json!({ "title": "Delivered on the same stream" })).await;
    let frame = read_sse_chunk(&mut stream, Duration::from_secs(2)).await;
    assert!(frame.contains("Delivered on the same stream"), "{frame}");
    assert!(frame.contains(&format!("id: {}", cursor + 1)), "{frame}");
    drop(stream);
    target.wait_until_forwarders(0).await;
}

#[tokio::test]
async fn backup_validate_requires_operator_octet_stream_and_normal_admission() {
    let context = TestContext::new();
    let (_, scoped, _) = create_automation_via_api(&context, &["read", "write", "data"]).await;
    for (request, status, code) in [
        (
            request(Method::POST, VALIDATE).body(Body::empty()).unwrap(),
            StatusCode::UNAUTHORIZED,
            "authentication_required",
        ),
        (
            bearer(Method::POST, VALIDATE, &scoped)
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::empty())
                .unwrap(),
            StatusCode::FORBIDDEN,
            "operator_required",
        ),
        (
            authenticated(Method::POST, VALIDATE)
                .body(Body::empty())
                .unwrap(),
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported_media_type",
        ),
        (
            authenticated(Method::POST, VALIDATE)
                .header(header::CONTENT_TYPE, "multipart/form-data; boundary=junban")
                .body(Body::empty())
                .unwrap(),
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported_media_type",
        ),
        (
            authenticated(Method::POST, VALIDATE)
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .header(
                    header::CONTENT_LENGTH,
                    (crate::MAX_BACKUP_BODY_BYTES + 1).to_string(),
                )
                .body(Body::empty())
                .unwrap(),
            StatusCode::PAYLOAD_TOO_LARGE,
            "payload_too_large",
        ),
    ] {
        let response = context.request(request).await;
        assert_eq!(response.status(), status);
        assert_eq!(json(response).await["error"]["code"], code);
        assert_eq!(staged_file_count(&context.directory.join("profile")), 0);
    }

    assert!(context.state.maintenance().enter_maintenance());
    let response = context.request(validation_upload(Body::empty())).await;
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(json(response).await["error"]["code"], "maintenance_mode");

    let owner = RecoveryOwner::open(context.directory.join("recovery")).unwrap();
    let state = RecoveryState::new(owner, TOKEN.to_owned(), [HOST.to_owned()]).unwrap();
    let response = recovery_router(state, context.directory.join("web"))
        .oneshot(validation_upload(Body::empty()))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(json(response).await["error"]["code"], "recovery_mode");
}

#[tokio::test]
async fn backup_validate_cancelled_response_keeps_slot_until_candidate_cleanup() {
    let context = TestContext::new();
    let profile_dir = context.directory.join("profile");
    let backup = Bytes::from(download_backup(&context).await);
    let checkpoint = BackupValidationCheckpoint::default();
    let mut upload = validation_upload(Body::from(backup.clone()));
    upload.extensions_mut().insert(checkpoint.clone());
    let waiter = tokio::spawn(context.app.clone().oneshot(upload));
    tokio::time::timeout(Duration::from_secs(2), checkpoint.reached.notified())
        .await
        .expect("backup validation worker must own a prepared candidate");
    assert_eq!(staged_file_count(&profile_dir), 1);

    waiter.abort();
    assert!(matches!(waiter.await, Err(error) if error.is_cancelled()));
    let response = context
        .request(validation_upload(Body::from(backup.clone())))
        .await;
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(
        json(response).await["error"]["code"],
        "staged_artifact_conflict"
    );
    assert_eq!(staged_file_count(&profile_dir), 1);
    assert!(context.state.maintenance().is_normal());

    checkpoint.release.notify_one();
    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            let response = context
                .request(validation_upload(Body::from(backup.clone())))
                .await;
            if response.status() == StatusCode::NO_CONTENT {
                break;
            }
            assert_eq!(response.status(), StatusCode::CONFLICT);
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("cancelled response must not strand the artifact slot");
    assert_eq!(staged_file_count(&profile_dir), 0);
}

#[tokio::test]
async fn large_backup_checks_without_cutover_and_restores_on_a_separate_profile() {
    let donor = TestContext::new();
    let original = create_task_payload(&donor, json!({ "title": "Backed-up task" })).await;
    for index in 0..64 {
        create_task_payload(
            &donor,
            json!({
                "title": format!("backup task {index}"),
                "description": "x".repeat(10_000),
            }),
        )
        .await;
    }
    let backup = download_backup(&donor).await;
    assert!(backup.len() > MAX_BODY_BYTES);

    let backup = Bytes::from(backup);
    let target = TestContext::new();
    let sentinel = create_task_payload(&target, json!({ "title": "Keep until restore" })).await;
    let original_path = format!("/api/v1/tasks/{}", task_id_from(&original));
    let sentinel_path = format!("/api/v1/tasks/{}", task_id_from(&sentinel));
    let get = |path: &str| {
        authenticated(Method::GET, path)
            .body(Body::empty())
            .unwrap()
    };
    let before = target.state.service.get_sync_state().await.unwrap();
    let checked = target
        .request(validation_upload(Body::from(backup.clone())))
        .await;
    assert_eq!(checked.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        target.request(get(&sentinel_path)).await.status(),
        StatusCode::OK
    );
    assert_eq!(
        target.request(get(&original_path)).await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(target.state.service.get_sync_state().await.unwrap(), before);

    let restored = target
        .request(
            authenticated(Method::POST, "/api/v1/backup/restore")
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::from(backup))
                .unwrap(),
        )
        .await;
    assert_eq!(restored.status(), StatusCode::OK);
    assert_eq!(json(restored).await, json!({ "restart_required": true }));
    assert_eq!(staged_file_count(&target.directory.join("profile")), 0);
    assert_eq!(
        target.request(get(&original_path)).await.status(),
        StatusCode::SERVICE_UNAVAILABLE
    );

    let reopened = target.reopen();
    let after = reopened.state.service.get_sync_state().await.unwrap();
    assert_ne!(after.event_epoch, before.event_epoch);
    assert_eq!(
        reopened.request(get(&original_path)).await.status(),
        StatusCode::OK
    );
    assert_eq!(
        reopened.request(get(&sentinel_path)).await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        donor.request(get(&original_path)).await.status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn markdown_download_preserves_attachment_headers_and_utf8_bytes() {
    let context = TestContext::new();
    create_task_payload(&context, json!({"title": "Café", "description": "Notes"})).await;
    let response = context
        .request(
            authenticated(Method::GET, "/api/v1/exports/tasks?format=markdown")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    let expected = "<!-- junban_tasks: markdown v2 -->\n- [ ] Café\n  Notes\n".as_bytes();
    assert_eq!(response.status(), StatusCode::OK);
    let headers = response.headers();
    assert_eq!(
        headers[header::CONTENT_TYPE],
        "text/markdown; charset=utf-8"
    );
    assert_eq!(
        headers[header::CONTENT_DISPOSITION],
        "attachment; filename=\"junban-tasks.md\""
    );
    assert_eq!(headers[header::CACHE_CONTROL], "no-store");
    assert_eq!(headers[header::CONTENT_LENGTH], expected.len().to_string());
    assert_eq!(response_bytes(response).await, expected);
}

#[tokio::test]
async fn held_download_rejects_other_staged_operations_without_creating_files() {
    let context = TestContext::new();
    let profile_dir = context.directory.join("profile");
    let held = context
        .request(
            authenticated(Method::GET, "/api/v1/backup")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(held.status(), StatusCode::OK);
    let held_count = staged_file_count(&profile_dir);
    assert_eq!(held_count, 1);

    for request in [
        authenticated(Method::GET, "/api/v1/backup")
            .body(Body::empty())
            .unwrap(),
        authenticated(Method::GET, "/api/v1/exports/tasks?format=json")
            .body(Body::empty())
            .unwrap(),
        authenticated(Method::POST, "/api/v1/backup/restore")
            .body(Body::from("must-not-be-staged"))
            .unwrap(),
        validation_upload(Body::from("must-not-be-staged")),
    ] {
        let response = context.request(request).await;
        assert_eq!(response.status(), StatusCode::CONFLICT);
        assert_eq!(
            json(response).await["error"]["code"],
            "staged_artifact_conflict"
        );
        assert_eq!(staged_file_count(&profile_dir), held_count);
    }

    drop(held);
    assert_eq!(staged_file_count(&profile_dir), 0);
    let next = context
        .request(
            authenticated(Method::GET, "/api/v1/exports/tasks?format=json")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(next.status(), StatusCode::OK);
    drop(next);
    assert_eq!(staged_file_count(&profile_dir), 0);
}

#[tokio::test]
async fn backup_validate_disconnected_upload_releases_staging() {
    use tokio::{
        io::AsyncWriteExt,
        net::{TcpListener, TcpStream},
    };
    use tokio_util::sync::CancellationToken;

    let context = TestContext::new();
    let profile = context.directory.join("profile");
    let backup = download_backup(&context).await;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut client = TcpStream::connect(listener.local_addr().unwrap())
        .await
        .unwrap();
    let stop = CancellationToken::new();
    let listener = tokio::spawn(crate::serve_http(
        listener,
        context.app.clone(),
        stop.clone(),
        |socket| std::future::ready(Ok(socket)),
    ));
    client.write_all(format!(
        "POST {VALIDATE} HTTP/1.1\r\nHost: {HOST}\r\nAuthorization: Bearer {TOKEN}\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\n\r\nJNBK",
        backup.len()
    ).as_bytes()).await.unwrap();

    let deadline = Instant::now() + Duration::from_secs(2);
    while staged_file_count(&profile) != 1 {
        assert!(Instant::now() < deadline, "upload never entered staging");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let response = context
        .request(validation_upload(Body::from(backup.clone())))
        .await;
    assert_eq!(response.status(), StatusCode::CONFLICT);
    drop(client);

    let deadline = Instant::now() + Duration::from_secs(2);
    while staged_file_count(&profile) != 0 {
        assert!(
            Instant::now() < deadline,
            "disconnected upload was not cleaned up"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    stop.cancel();
    listener.await.unwrap().unwrap();
    let valid = context.request(validation_upload(Body::from(backup))).await;
    assert_eq!(valid.status(), StatusCode::NO_CONTENT);
    assert_eq!(staged_file_count(&profile), 0);
}

#[tokio::test]
async fn held_restore_upload_rejects_staged_operations_and_cleans_up_on_cancel() {
    let context = TestContext::new();
    let profile_dir = context.directory.join("profile");
    let app = context.app.clone();
    let upload = tokio::spawn(async move {
        app.oneshot(
            authenticated(Method::POST, "/api/v1/backup/restore")
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::from_stream(HeldBodyStream {
                    first: Some(Bytes::from_static(b"JNBK")),
                }))
                .unwrap(),
        )
        .await
        .unwrap()
    });

    let deadline = Instant::now() + Duration::from_secs(1);
    while staged_file_count(&profile_dir) != 1 {
        assert!(Instant::now() < deadline, "backup upload was not staged");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let response = context
        .request(
            authenticated(Method::GET, "/api/v1/backup")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(
        json(response).await["error"]["code"],
        "staged_artifact_conflict"
    );
    assert_eq!(staged_file_count(&profile_dir), 1);

    upload.abort();
    let _ = upload.await;
    let deadline = Instant::now() + Duration::from_secs(1);
    while staged_file_count(&profile_dir) != 0 {
        assert!(
            Instant::now() < deadline,
            "cancelled upload was not removed"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let next = context
        .request(
            authenticated(Method::GET, "/api/v1/backup")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(next.status(), StatusCode::OK);
}

#[tokio::test(start_paused = true)]
async fn http_bounds_stalled_restore_releases_staging_while_sse_stays_healthy() {
    let context = TestContext::new();
    let mut sse = context.open_sse().await.into_body();
    let stalled = || {
        authenticated(Method::POST, "/api/v1/backup/restore")
            .header(header::CONTENT_TYPE, "application/octet-stream")
            .body(Body::from_stream(HeldBodyStream {
                first: Some(Bytes::from_static(b"JNBK")),
            }))
            .unwrap()
    };

    let (response, heartbeat) = tokio::join!(context.request(stalled()), async {
        // The SSE read is already pending when the finite upload times out.
        let started = tokio::time::Instant::now();
        let heartbeat = tokio::time::timeout(Duration::from_secs(30), sse.frame())
            .await
            .expect("SSE heartbeat")
            .expect("SSE remained open")
            .unwrap()
            .into_data()
            .unwrap();
        assert!(started.elapsed() > crate::http_listener::BODY_IDLE_DEADLINE);
        heartbeat
    });
    assert_eq!(response.status(), StatusCode::REQUEST_TIMEOUT);
    assert_eq!(
        json(response).await["error"]["code"],
        "request_body_timeout"
    );
    assert_eq!(staged_file_count(&context.directory.join("profile")), 0);
    assert!(String::from_utf8_lossy(&heartbeat).contains("keepalive"));

    let backup = context
        .request(
            authenticated(Method::GET, "/api/v1/backup")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(backup.status(), StatusCode::OK);
    let backup = response_bytes(backup).await;
    assert!(!backup.is_empty());

    let profile_dir = context.directory.join("recovery");
    let owner = RecoveryOwner::open(&profile_dir).unwrap();
    fs::write(profile_dir.join("junban.sqlite3"), b"not a database").unwrap();
    let state = RecoveryState::new(owner, TOKEN.to_owned(), [HOST.to_owned()]).unwrap();
    let recovery = recovery_router(state, context.directory.join("web"));
    let response = recovery.clone().oneshot(stalled()).await.unwrap();
    assert_eq!(response.status(), StatusCode::REQUEST_TIMEOUT);
    assert_eq!(
        json(response).await["error"]["code"],
        "request_body_timeout"
    );
    assert_eq!(staged_file_count(&profile_dir), 0);
    let recovered = recovery
        .oneshot(
            authenticated(Method::POST, "/api/v1/backup/restore")
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::from(backup))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(recovered.status(), StatusCode::OK);

    drop(sse);
    context.wait_until_forwarders(0).await;
}

#[tokio::test]
async fn restore_drains_streams_and_requests_then_stops_owned_coordinator() {
    let context = TestContext::new();
    assert!(context.state.start_reminder_coordinator());
    assert!(!context.state.start_reminder_coordinator());
    let stream = context.open_sse().await;
    let reminder_stream = context
        .request(
            authenticated(Method::GET, "/api/v1/reminders/events")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(reminder_stream.status(), StatusCode::OK);
    context.wait_until_forwarders(2).await;

    let backup_response = context
        .request(
            authenticated(Method::GET, "/api/v1/backup")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    let backup = response_bytes(backup_response).await;
    let admission = context.state.maintenance().try_admit().unwrap();
    let before = context.state.service.get_sync_state().await.unwrap();

    let app = context.app.clone();
    let restore = tokio::spawn(async move {
        app.oneshot(
            authenticated(Method::POST, "/api/v1/backup/restore")
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::from(backup))
                .unwrap(),
        )
        .await
        .unwrap()
    });
    // Allow headroom under full-suite CPU/disk contention after upload + prepare_restore.
    let deadline = Instant::now() + Duration::from_secs(10);
    while !context.state.maintenance().restart_required() {
        assert!(
            Instant::now() < deadline,
            "restore did not enter quiescence"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(
        !*context
            .state
            .maintenance()
            .restart_required_signal()
            .borrow(),
        "quiescence is not terminal"
    );
    context.wait_until_forwarders(0).await;
    assert!(
        !restore.is_finished(),
        "restore cut over before admitted request drained"
    );

    // The final replacement already owns one slot. In-flight work can still submit its
    // normal cleanup through the other seven; it does not wait for restore to cut over.
    let repo = context._owner.repository();
    let mut cx = Context::from_waker(std::task::Waker::noop());
    let (entered, blocked) = std::sync::mpsc::channel();
    let (release, resume) = std::sync::mpsc::channel();
    let mut blocker = repo.block_worker(entered, resume);
    assert!(blocker.as_mut().poll(&mut cx).is_pending());
    blocked.recv_timeout(Duration::from_secs(3)).unwrap();
    let mut queued: Vec<_> = (0..7).map(|_| repo.get_sync_state()).collect();
    for read in &mut queued {
        assert!(read.as_mut().poll(&mut cx).is_pending());
    }
    assert!(matches!(
        junban_storage::without_queue_wait(repo.get_sync_state()).await,
        Err(junban_app::RepositoryError::Busy)
    ));
    let mut flush = repo.release_cached_memory();
    assert!(flush.as_mut().poll(&mut cx).is_pending());
    release.send(()).unwrap();
    blocker.await.unwrap();
    flush
        .await
        .expect("in-flight cleanup obtains capacity before restore");
    assert!(!restore.is_finished());
    restore.abort();
    assert!(matches!(restore.await, Err(error) if error.is_cancelled()));

    drop(admission);
    tokio::time::timeout(Duration::from_secs(5), context.state.wait_for_restore())
        .await
        .expect("restore finished after its client disconnected");
    let after = context.state.service.get_sync_state().await.unwrap();
    assert_ne!(before.event_epoch, after.event_epoch);
    assert!(!context.state.reminder_coordinator_running());
    assert!(!context.state.start_reminder_coordinator());
    assert_eq!(context.state.active_forwarders.load(Ordering::SeqCst), 0);
    drop(reminder_stream);
    drop(stream);
}

#[tokio::test(start_paused = true)]
async fn restore_forwarder_timeout_is_fail_closed_without_cutover() {
    let context = TestContext::new();
    let before = context.state.service.get_sync_state().await.unwrap();
    let backup_response = context
        .request(
            authenticated(Method::GET, "/api/v1/backup")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    let backup = response_bytes(backup_response).await;
    context.state.active_forwarders.store(1, Ordering::SeqCst);
    let terminal = context.state.maintenance().restart_required_signal();

    let response = context
        .request(
            authenticated(Method::POST, "/api/v1/backup/restore")
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::from(backup))
                .unwrap(),
        )
        .await;
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        json(response).await["error"]["code"],
        "maintenance_forwarder_timeout"
    );
    assert!(context.state.maintenance().restart_required());
    assert!(terminal.has_changed().unwrap() && *terminal.borrow());
    let after = context.state.service.get_sync_state().await.unwrap();
    assert_eq!(after, before, "timed-out drain must not apply restore");
    assert_eq!(staged_file_count(&context.state.profile_dir), 0);
    context.state.active_forwarders.store(0, Ordering::SeqCst);
}

#[test]
fn recovery_state_does_not_own_ai_runtime() {
    // RecoveryState fields are intentionally AI-free; constructing recovery mode must not
    // pull a supervisor through ServerState.
    let directory = crate::temp_dir::unique_temp("recovery-ai");
    let owner = RecoveryOwner::open(&directory).unwrap();
    let state = RecoveryState::new(owner, TOKEN.to_owned(), [HOST.to_owned()]).unwrap();
    // Compile-time/ownership proof: RecoveryState has no ai_runtime accessor. Runtime
    // observation is limited to confirming recovery health still constructs.
    let _ = state.instance_id();
    drop(state);
    let _ = fs::remove_dir_all(&directory);
}

#[tokio::test(start_paused = true)]
async fn restore_ai_timeout_is_fail_closed_without_cutover() {
    let context = TestContext::new();
    let before = context.state.service.get_sync_state().await.unwrap();
    let backup_response = context
        .request(
            authenticated(Method::GET, "/api/v1/backup")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    let backup = response_bytes(backup_response).await;

    let stuck_guard = context
        .state
        .ai_runtime()
        .admit_run(junban_domain::AiRunId::new(), 1)
        .expect("active AI run");

    let response = context
        .request(
            authenticated(Method::POST, "/api/v1/backup/restore")
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::from(backup))
                .unwrap(),
        )
        .await;
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    let body = json(response).await;
    assert_eq!(body["error"]["code"], "maintenance_ai_timeout");
    assert!(
        !body["error"]["message"]
            .as_str()
            .unwrap_or_default()
            .contains('-')
    );
    assert!(context.state.maintenance().restart_required());
    assert!(context.state.maintenance().maintenance_active());
    assert!(!context.state.ai_runtime().is_accepting());
    assert!(context.state.ai_runtime().has_runtime());
    assert_eq!(context.state.ai_runtime().active_count(), 1);
    let after = context.state.service.get_sync_state().await.unwrap();
    assert_eq!(after, before, "AI drain timeout must not apply restore");
    drop(stuck_guard);
}

#[test]
fn restore_failures_after_quiescence_never_reopen_normal_admission() {
    let ordinary = TestContext::new();
    let gate = ordinary.state.maintenance();
    assert!(gate.enter_maintenance());
    gate.mark_restart_required();
    let response = restore_failure_after_quiescence(
        gate,
        junban_app::AppError::Storage,
        &RequestId("ordinary-rollback".to_owned()),
    )
    .into_response();
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert!(gate.restart_required());
    assert!(!gate.recovery_mode());
    assert!(!gate.is_normal());

    let catastrophic = TestContext::new();
    let gate = catastrophic.state.maintenance();
    assert!(gate.enter_maintenance());
    gate.mark_restart_required();
    let response = restore_failure_after_quiescence(
        gate,
        junban_app::AppError::CatastrophicRestore,
        &RequestId("catastrophic-rollback".to_owned()),
    )
    .into_response();
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert!(gate.restart_required());
    assert!(gate.recovery_mode());
    assert!(!gate.is_normal());
}

#[tokio::test]
async fn catastrophic_runtime_boundary_accepts_authenticated_recovery_restore() {
    let context = TestContext::new();
    let backup_response = context
        .request(
            authenticated(Method::GET, "/api/v1/backup")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    let backup = response_bytes(backup_response).await;

    fs::write(
        context
            .state
            .profile_dir
            .join(junban_storage::RECOVERY_REQUIRED_FILE),
        b"{\"version\":1,\"reason\":\"catastrophic_restore\"}\n",
    )
    .unwrap();
    let gate = context.state.maintenance();
    assert!(gate.enter_maintenance());
    gate.mark_restart_required();
    gate.enter_recovery();

    let response = context
        .request(
            authenticated(Method::POST, "/api/v1/backup/restore")
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::from(backup))
                .unwrap(),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(json(response).await["restart_required"], true);
    assert!(
        !context
            .state
            .profile_dir
            .join(junban_storage::RECOVERY_REQUIRED_FILE)
            .exists(),
        "durable successful recovery restore must clear the catastrophic marker"
    );
    assert!(
        gate.recovery_mode(),
        "normal admission stays closed until restart"
    );

    let repeated = context
        .request(
            authenticated(Method::POST, "/api/v1/backup/restore")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(repeated.status(), StatusCode::CONFLICT);
    assert_eq!(
        json(repeated).await["error"]["code"],
        "maintenance_conflict"
    );
}

struct SignaledPendingBody(Option<tokio::sync::oneshot::Sender<()>>);

impl Stream for SignaledPendingBody {
    type Item = Result<Bytes, Infallible>;

    fn poll_next(mut self: Pin<&mut Self>, _context: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        if let Some(polled) = self.0.take() {
            let _ = polled.send(());
        }
        Poll::Pending
    }
}

#[tokio::test]
async fn cancelled_normal_request_releases_admission_and_restore_drains() {
    let context = TestContext::new();
    let (polled, reached) = tokio::sync::oneshot::channel();
    let pending = tokio::spawn(
        context.app.clone().oneshot(
            operation_header(authenticated(Method::POST, "/api/v1/tasks"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from_stream(SignaledPendingBody(Some(polled))))
                .unwrap(),
        ),
    );
    tokio::time::timeout(Duration::from_secs(5), reached)
        .await
        .expect("normal handler polled its request body")
        .unwrap();
    assert_eq!(context.state.maintenance().admitted_requests(), 1);
    pending.abort();
    assert!(matches!(pending.await, Err(error) if error.is_cancelled()));
    assert_eq!(context.state.maintenance().admitted_requests(), 0);

    let before = context.state.service.get_sync_state().await.unwrap();
    let backup = context
        .request(
            authenticated(Method::GET, "/api/v1/backup")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(backup.status(), StatusCode::OK);
    let restore = context
        .request(
            authenticated(Method::POST, "/api/v1/backup/restore")
                .body(Body::from(response_bytes(backup).await))
                .unwrap(),
        )
        .await;
    assert_eq!(restore.status(), StatusCode::OK);
    assert_eq!(json(restore).await["restart_required"], true);
    let after = context.state.service.get_sync_state().await.unwrap();
    assert_ne!(before.event_epoch, after.event_epoch);
}

#[tokio::test]
async fn status_reads_keep_scope_in_maintenance_and_restart() {
    let context = TestContext::new();
    let (_, automation, _) = create_automation_via_api(&context, &["read"]).await;
    let gate = context.state.maintenance();
    for (active, restart_required) in [(false, false), (true, false), (true, true)] {
        if restart_required {
            gate.mark_restart_required();
        } else if active {
            assert!(gate.enter_maintenance());
        }
        let health = context
            .request(
                request(Method::GET, "/api/v1/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await;
        assert_eq!(health.status(), StatusCode::OK);
        let health = json(health).await;
        assert_eq!(health["status"], "ok");
        assert_eq!(health["maintenance_active"], active);
        assert_eq!(health["restart_required"], restart_required);

        let recovery = context
            .request(
                request(Method::GET, "/api/v1/recovery/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await;
        assert_eq!(recovery.status(), StatusCode::OK);
        assert_eq!(
            json(recovery).await,
            json!({"mode":"normal", "restart_required":restart_required})
        );

        let path = "/api/v1/maintenance/status";
        let missing = context
            .request(request(Method::GET, path).body(Body::empty()).unwrap())
            .await;
        assert_eq!(missing.status(), StatusCode::UNAUTHORIZED);
        let scoped = context
            .request(
                bearer(Method::GET, path, &automation)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await;
        assert_eq!(scoped.status(), StatusCode::FORBIDDEN);
        let operator = context
            .request(
                authenticated(Method::GET, path)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await;
        assert_eq!(operator.status(), StatusCode::OK);
        assert_eq!(
            json(operator).await,
            json!({
                "maintenance_active":active, "restart_required":restart_required,
                "recovery_mode":false, "admitted_requests":0
            })
        );
    }
}

#[tokio::test]
async fn invalid_backup_preflight_keeps_maintenance_and_active_streams_untouched() {
    let context = TestContext::new();
    create_task_payload(&context, json!({ "title": "hostile backup target" })).await;
    let sync_before = context.state.service.get_sync_state().await.unwrap();
    let stream = context.open_sse().await;
    context.wait_until_forwarders(1).await;

    let backup_response = context
        .request(
            authenticated(Method::GET, "/api/v1/backup")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(backup_response.status(), StatusCode::OK);
    let backup = response_bytes(backup_response).await;

    let mut bad_magic = backup.clone();
    bad_magic[0] ^= 0xff;
    let mut bad_version = backup.clone();
    let truncated = backup[..backup.len() - 1].to_vec();
    bad_version[4..6].copy_from_slice(&99_u16.to_le_bytes());
    let mut bad_hash = backup.clone();
    *bad_hash.last_mut().unwrap() ^= 0xff;

    let (manifest, payload) = parse_backup_envelope(&backup).unwrap();
    let mut hostile_rows = Vec::new();
    for (index, sql) in [
        "CREATE TABLE unexpected_restore_table(value TEXT);",
        "PRAGMA ignore_check_constraints=ON; UPDATE tasks SET title = '';",
        "UPDATE events SET event_json = '{}';",
        "UPDATE operation_receipts SET response_json = '{}';",
        "UPDATE operation_undo SET inverse_json = '{}';",
    ]
    .into_iter()
    .enumerate()
    {
        let sqlite_path = context
            .directory
            .join(format!("hostile-restore-{index}.sqlite3"));
        fs::write(&sqlite_path, &payload).unwrap();
        let connection = rusqlite::Connection::open(&sqlite_path).unwrap();
        connection.execute_batch(sql).unwrap();
        drop(connection);
        let hostile_payload = fs::read(&sqlite_path).unwrap();
        let mut hostile_manifest = manifest.clone();
        hostile_manifest.payload_sha256 = sha256_hex(&hostile_payload);
        hostile_rows.push(frame_backup_envelope(&hostile_manifest, &hostile_payload).unwrap());
    }

    let mut candidates = vec![Vec::new(), bad_magic, truncated, bad_version, bad_hash];
    candidates.extend(hostile_rows);
    for (case, candidate) in candidates.into_iter().map(Bytes::from).enumerate() {
        for path in [VALIDATE, "/api/v1/backup/restore"] {
            let response = context
                .request(
                    authenticated(Method::POST, path)
                        .header(header::CONTENT_TYPE, "application/octet-stream")
                        .body(Body::from(candidate.clone()))
                        .unwrap(),
                )
                .await;
            assert_eq!(
                response.status(),
                StatusCode::UNPROCESSABLE_ENTITY,
                "{path} rejected fixture {case}"
            );
            assert_eq!(
                staged_file_count(&context.directory.join("profile")),
                0,
                "{path} left staging files for rejected fixture {case}"
            );
            assert!(context.state.maintenance().is_normal());
            assert_eq!(
                context.state.service.get_sync_state().await.unwrap(),
                sync_before,
                "invalid preflight must not rotate the live epoch or revision"
            );
            context.wait_until_forwarders(1).await;
        }
    }

    drop(stream);
    context.wait_until_forwarders(0).await;
}

#[tokio::test]
async fn recovery_router_is_lock_retaining_minimal_authenticated_and_restart_only() {
    let directory = crate::temp_dir::unique_temp("recovery");
    let donor_dir = directory.join("donor");
    let donor = ProfileOwner::open(&donor_dir).unwrap();
    let backup = donor.repository().create_backup().await.unwrap();
    let backup_bytes = fs::read(backup.path()).unwrap();
    drop(backup);
    drop(donor);

    let profile_dir = directory.join("profile");
    fs::create_dir_all(&profile_dir).unwrap();
    fs::write(profile_dir.join("junban.sqlite3"), b"not a sqlite database").unwrap();
    assert!(matches!(
        ProfileOwner::open(&profile_dir),
        Err(OpenError::Database(_))
    ));
    let owner = RecoveryOwner::open(&profile_dir).unwrap();
    let web_dir = directory.join("web");
    fs::create_dir_all(&web_dir).unwrap();
    fs::write(web_dir.join("index.html"), "<main>Recovery</main>").unwrap();
    let state = RecoveryState::new(owner, TOKEN.to_owned(), [HOST.to_owned()]).unwrap();
    let app = recovery_router(state.clone(), &web_dir);

    let ui = app
        .clone()
        .oneshot(request(Method::GET, "/").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(ui.status(), StatusCode::OK);
    assert!(
        String::from_utf8(response_bytes(ui).await)
            .unwrap()
            .contains("Junban recovery")
    );

    let health = app
        .clone()
        .oneshot(
            request(Method::GET, "/api/v1/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(health.status(), StatusCode::OK);
    let health = json(health).await;
    assert_eq!(health["status"], "recovery");
    assert_eq!(health["maintenance_active"], false);
    assert_eq!(health["restart_required"], false);
    let status = app
        .clone()
        .oneshot(
            request(Method::GET, "/api/v1/recovery/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(status.status(), StatusCode::OK);
    assert_eq!(
        json(status).await,
        json!({"mode":"recovery","restart_required":false})
    );
    let maintenance = "/api/v1/maintenance/status";
    let missing = app
        .clone()
        .oneshot(
            request(Method::GET, maintenance)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(missing.status(), StatusCode::UNAUTHORIZED);
    let operator = app
        .clone()
        .oneshot(
            authenticated(Method::GET, maintenance)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(operator.status(), StatusCode::OK);
    assert_eq!(json(operator).await["recovery_mode"], true);
    let unavailable = app
        .clone()
        .oneshot(
            authenticated(Method::GET, "/api/v1/tasks")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unavailable.status(), StatusCode::SERVICE_UNAVAILABLE);
    let unauthenticated_restore = app
        .clone()
        .oneshot(
            request(Method::POST, "/api/v1/backup/restore")
                .body(Body::from(backup_bytes.clone()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauthenticated_restore.status(), StatusCode::UNAUTHORIZED);
    assert!(matches!(
        RecoveryOwner::open(&profile_dir),
        Err(OpenError::AlreadyOwned)
    ));

    let invalid_restore = app
        .clone()
        .oneshot(
            authenticated(Method::POST, "/api/v1/backup/restore")
                .body(Body::from("invalid backup"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(invalid_restore.status(), StatusCode::UNPROCESSABLE_ENTITY);

    let restored = app
        .clone()
        .oneshot(
            authenticated(Method::POST, "/api/v1/backup/restore")
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::from(backup_bytes))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(restored.status(), StatusCode::OK);
    assert_eq!(json(restored).await["restart_required"], true);
    let status = app
        .clone()
        .oneshot(
            request(Method::GET, "/api/v1/recovery/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(status.status(), StatusCode::OK);
    assert_eq!(
        json(status).await,
        json!({"mode":"recovery","restart_required":true})
    );
    let repeated_restore = app
        .clone()
        .oneshot(
            authenticated(Method::POST, "/api/v1/backup/restore")
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::from("not-used-after-terminal-restore"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(repeated_restore.status(), StatusCode::CONFLICT);
    assert_eq!(
        json(repeated_restore).await["error"]["code"],
        "maintenance_conflict"
    );
    let still_unavailable = app
        .clone()
        .oneshot(
            authenticated(Method::GET, "/api/v1/tasks")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(still_unavailable.status(), StatusCode::SERVICE_UNAVAILABLE);

    drop(app);
    drop(state);
    let reopened = ProfileOwner::open(&profile_dir).expect("restored profile opens after restart");
    drop(reopened);
    assert!(
        profile_dir
            .join("backups/pre-recovery")
            .read_dir()
            .unwrap()
            .next()
            .is_some()
    );
    fs::remove_dir_all(directory).unwrap();
}

#[tokio::test]
async fn failed_recovery_cutover_notifies_restart_but_rejected_backup_does_not() {
    let donor = TestContext::new();
    let backup = donor._owner.repository().create_backup().await.unwrap();
    let bytes = fs::read(backup.path()).unwrap();
    let profile = donor.directory.join("damaged");
    fs::create_dir_all(profile.join("backups")).unwrap();
    fs::write(profile.join("junban.sqlite3"), b"damaged database").unwrap();
    // Validation can succeed but cutover cannot create its rollback directory.
    fs::write(profile.join("backups/pre-recovery"), b"not a directory").unwrap();
    let state = RecoveryState::new(
        RecoveryOwner::open(&profile).unwrap(),
        TOKEN.to_owned(),
        [HOST.to_owned()],
    )
    .unwrap();
    let terminal = state.maintenance().restart_required_signal();
    let app = recovery_router(state.clone(), donor.directory.join("web"));
    let upload = |bytes| {
        authenticated(Method::POST, "/api/v1/backup/restore")
            .body(Body::from(bytes))
            .unwrap()
    };
    let rejected = app
        .clone()
        .oneshot(upload(b"invalid".to_vec()))
        .await
        .unwrap();
    assert_eq!(rejected.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert!(!terminal.has_changed().unwrap());
    let failed = app.oneshot(upload(bytes)).await.unwrap();
    assert_eq!(failed.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        json(failed).await["error"]["code"],
        "restore_outcome_unknown"
    );
    assert!(state.maintenance().restart_required());
    assert!(terminal.has_changed().unwrap() && *terminal.borrow());
    assert_eq!(
        fs::read(profile.join("junban.sqlite3")).unwrap(),
        b"damaged database"
    );
}

#[tokio::test]
async fn cancelled_recovery_response_before_cutover_preserves_single_winner() {
    assert_cancelled_recovery_preserves_single_winner(RecoveryRestoreStage::BeforeCutover).await;
}

#[tokio::test]
async fn cancelled_recovery_response_after_cutover_preserves_single_winner() {
    assert_cancelled_recovery_preserves_single_winner(RecoveryRestoreStage::AfterCutover).await;
}

async fn assert_cancelled_recovery_preserves_single_winner(stage: RecoveryRestoreStage) {
    let donor = TestContext::new();
    let backup = donor._owner.repository().create_backup().await.unwrap();
    let bytes = fs::read(backup.path()).unwrap();
    drop(backup);

    let profile = donor.directory.join("recovery");
    fs::create_dir(&profile).unwrap();
    let old_database = b"unavailable database fixture";
    let database = profile.join("junban.sqlite3");
    fs::write(&database, old_database).unwrap();
    let state = RecoveryState::new(
        RecoveryOwner::open(&profile).unwrap(),
        TOKEN.to_owned(),
        [HOST.to_owned()],
    )
    .unwrap();
    let (reached, worker_reached) = tokio::sync::oneshot::channel();
    let (release, wait_for_release) = tokio::sync::oneshot::channel();
    *state.restore_checkpoint.lock().unwrap() = Some(RecoveryRestoreCheckpoint {
        stage,
        reached,
        release: wait_for_release,
    });
    let app = recovery_router(state.clone(), donor.directory.join("web"));
    let restore_request = |body: Vec<u8>| {
        authenticated(Method::POST, "/api/v1/backup/restore")
            .header(header::CONTENT_TYPE, "application/octet-stream")
            .body(Body::from(body))
            .unwrap()
    };
    let upload = tokio::spawn(app.clone().oneshot(restore_request(bytes.clone())));
    tokio::time::timeout(Duration::from_secs(5), worker_reached)
        .await
        .expect("recovery worker reached the cutover checkpoint")
        .unwrap();
    upload.abort();
    assert!(matches!(upload.await, Err(error) if error.is_cancelled()));
    let current_database = fs::read(&database).unwrap();
    if stage == RecoveryRestoreStage::BeforeCutover {
        assert_eq!(current_database, old_database);
    } else {
        assert!(current_database.starts_with(b"SQLite format 3\0"));
    }
    assert!(matches!(
        ProfileOwner::open(&profile),
        Err(OpenError::AlreadyOwned)
    ));
    let competing = app
        .clone()
        .oneshot(restore_request(bytes.clone()))
        .await
        .unwrap();
    assert_eq!(competing.status(), StatusCode::CONFLICT);
    assert_eq!(
        json(competing).await["error"]["code"],
        "maintenance_conflict"
    );
    let status_request = || {
        request(Method::GET, "/api/v1/recovery/status")
            .body(Body::empty())
            .unwrap()
    };
    let running = app.clone().oneshot(status_request()).await.unwrap();
    assert_eq!(json(running).await["restart_required"], false);
    release.send(()).unwrap();
    tokio::time::timeout(Duration::from_secs(5), state.wait_for_restore())
        .await
        .expect("recovery worker reached its terminal result after cancellation");
    let complete = app.clone().oneshot(status_request()).await.unwrap();
    assert_eq!(
        json(complete).await,
        json!({"mode":"recovery","restart_required":true})
    );
    let repeat = app.clone().oneshot(restore_request(bytes)).await.unwrap();
    assert_eq!(repeat.status(), StatusCode::CONFLICT);
    assert_eq!(
        fs::read_dir(profile.join("backups/pre-recovery"))
            .unwrap()
            .count(),
        1,
        "exactly one restore published a rollback directory"
    );
    drop(app);
    drop(state);
    drop(ProfileOwner::open(&profile).expect("cancelled response did not prevent publication"));
}

#[test]
fn future_schema_profile_can_transfer_its_lock_to_recovery_owner() {
    let directory = crate::temp_dir::unique_temp("future-recovery");
    let connection = rusqlite::Connection::open(directory.join("junban.sqlite3")).unwrap();
    connection
        .execute_batch(
            "CREATE TABLE schema_migrations (
                version INTEGER PRIMARY KEY,
                applied_at TEXT NOT NULL
            );
            INSERT INTO schema_migrations(version, applied_at)
            VALUES (999, '2026-01-01T00:00:00Z');",
        )
        .unwrap();
    drop(connection);
    match ProfileOwner::open(&directory) {
        Err(OpenError::Database(_)) => {}
        Err(error) => panic!("expected future-schema database error, got {error:?}"),
        Ok(_) => panic!("future-schema profile unexpectedly opened"),
    }
    let recovery = RecoveryOwner::open(&directory).unwrap();
    assert!(matches!(
        RecoveryOwner::open(&directory),
        Err(OpenError::AlreadyOwned)
    ));
    drop(recovery);
    fs::remove_dir_all(directory).unwrap();
}

#[test]
fn database_file_open_failure_can_transfer_its_lock_to_recovery_owner() {
    let directory = crate::temp_dir::unique_temp("open-recovery");
    fs::create_dir_all(directory.join("junban.sqlite3")).unwrap();
    assert!(matches!(
        ProfileOwner::open(&directory),
        Err(OpenError::Database(_))
    ));
    let recovery = RecoveryOwner::open(&directory).unwrap();
    assert!(matches!(
        RecoveryOwner::open(&directory),
        Err(OpenError::AlreadyOwned)
    ));
    drop(recovery);
    fs::remove_dir_all(directory).unwrap();
}

#[tokio::test]
async fn restore_waits_for_owned_reconfigure_commit_then_permanently_drains() {
    let context = TestContext::new();
    let backup = response_bytes(
        context
            .request(
                authenticated(Method::GET, "/api/v1/backup")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await,
    )
    .await;
    let body = json!({
        "ai": {
            "enabled": true,
            "provider": "ollama",
            "model": "restore-overlap",
            "base_url": "http://127.0.0.1:11434/v1",
            "custom_instructions": "",
            "daily_briefing_enabled": false,
            "default_energy": null,
            "auto_send": false,
            "smart_endpoint": false
        },
        "voice": default_voice_config()
    });
    context.state.test_hooks.ai_reconfigure.arm();
    let app = context.app.clone();
    let config_request = operation_header(authenticated(Method::PUT, "/api/v1/ai/config"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let config = tokio::spawn(async move { app.oneshot(config_request).await.unwrap() });
    context.state.test_hooks.ai_reconfigure.wait_reached().await;

    let app = context.app.clone();
    let restore = tokio::spawn(async move {
        app.oneshot(
            authenticated(Method::POST, "/api/v1/backup/restore")
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::from(backup))
                .unwrap(),
        )
        .await
        .unwrap()
    });
    tokio::time::timeout(Duration::from_secs(2), async {
        while !context.state.maintenance().restart_required() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("restore entered maintenance");
    assert!(!restore.is_finished());
    assert!(!config.is_finished());
    assert!(!context.state.ai_runtime().is_accepting());

    context.state.test_hooks.ai_reconfigure.release();
    assert_eq!(config.await.unwrap().status(), StatusCode::OK);
    assert_eq!(restore.await.unwrap().status(), StatusCode::OK);
    assert!(!context.state.ai_runtime().is_accepting());
    assert!(!context.state.ai_runtime().has_runtime());
    assert!(context.state.maintenance().restart_required());
}
