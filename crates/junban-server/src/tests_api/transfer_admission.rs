use super::*;
use axum::body::Bytes;
use std::task::Waker;

async fn paused_backup(
    context: &TestContext,
) -> (
    tokio::task::JoinHandle<Response>,
    std::sync::mpsc::Sender<()>,
) {
    let (pinned, reached) = tokio::sync::oneshot::channel();
    let (release, resume) = std::sync::mpsc::channel();
    junban_storage::pause_next_backup(&context.state.profile_dir, pinned, resume);
    let request = authenticated(Method::GET, "/api/v1/backup")
        .body(Body::empty())
        .unwrap();
    let app = context.app.clone();
    let job = tokio::spawn(async move { app.oneshot(request).await.unwrap() });
    tokio::time::timeout(Duration::from_secs(5), reached)
        .await
        .unwrap()
        .unwrap();
    (job, release)
}

#[tokio::test]
async fn disconnected_backup_keeps_the_staging_slot_until_creation_finishes() {
    let context = TestContext::new();
    let (request, release) = paused_backup(&context).await;
    request.abort();
    assert!(request.await.unwrap_err().is_cancelled());
    assert!(context.state.try_acquire_staged_artifact().is_none());
    release.send(()).unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while context.state.try_acquire_staged_artifact().is_none() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("cancelled backup must clean up and release its slot");
}

#[tokio::test]
async fn epoch_fenced_save_finishes_while_the_backup_keeps_its_original_snapshot() {
    let context = TestContext::new();
    let original = create_task_payload(&context, json!({ "title": "Before backup" })).await;
    let repo = context._owner.repository();
    let before = repo.get_sync_state().await.unwrap();
    let (worker, release) = paused_backup(&context).await;

    let save = operation_header(authenticated(Method::POST, "/api/v1/tasks"))
        .header(header::CONTENT_TYPE, "application/json")
        .header("x-junban-event-epoch", &before.event_epoch)
        .body(Body::from(r#"{"title":"During backup"}"#))
        .unwrap();
    let response = tokio::time::timeout(Duration::from_secs(5), context.request(save))
        .await
        .expect("a save must not wait for the backup");
    assert_eq!(response.status(), StatusCode::CREATED);
    let later = json(response).await;
    release.send(()).unwrap();

    let target = TestContext::new();
    let download = worker.await.unwrap();
    assert_eq!(download.status(), StatusCode::OK);
    let upload = authenticated(Method::POST, "/api/v1/backup/restore")
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .body(download.into_body())
        .unwrap();
    assert_eq!(target.request(upload).await.status(), StatusCode::OK);
    let restored = target.reopen();
    let restored_repo = restored._owner.repository();
    assert_eq!(
        restored_repo.get_sync_state().await.unwrap().revision,
        before.revision
    );
    let get = |mutation: &Value| {
        authenticated(
            Method::GET,
            &format!("/api/v1/tasks/{}", task_id_from(mutation)),
        )
        .body(Body::empty())
        .unwrap()
    };
    assert_eq!(
        restored.request(get(&original)).await.status(),
        StatusCode::OK
    );
    assert_eq!(
        restored.request(get(&later)).await.status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn large_imports_are_refused_before_body_read_and_cancelled_waiters_free_the_budget() {
    let context = TestContext::new();
    let repo = context._owner.repository();
    let (entered, blocked) = std::sync::mpsc::channel();
    let (release, resume) = std::sync::mpsc::channel();
    let mut cx = Context::from_waker(Waker::noop());
    let mut blocker = repo.block_worker(entered, resume);
    assert!(blocker.as_mut().poll(&mut cx).is_pending());
    blocked.recv_timeout(Duration::from_secs(5)).unwrap();

    let csv = format!(
        "{}{}",
        junban_domain::CSV_TRANSFER_HEADER,
        format!("Task,{},,,,[]\n", "x".repeat(10_000)).repeat(128)
    );
    let bytes = Bytes::from(json!({"format":"csv", "content":csv}).to_string());
    assert!(bytes.len() > MAX_BODY_BYTES);
    let import = |path, body| {
        context.request(
            operation_header(authenticated(Method::POST, path))
                .header(header::CONTENT_TYPE, "application/json")
                .body(body)
                .unwrap(),
        )
    };
    let preview = "/api/v1/imports/preview";
    // A disconnected waiter must not uncharge input already in the storage queue.
    let mut dispatched = Box::pin(import(preview, Body::from(bytes.clone())));
    assert!(dispatched.as_mut().poll(&mut cx).is_pending());
    drop(dispatched);
    let mut queued: Vec<_> = (0..8).map(|_| repo.get_sync_state()).collect();
    for read in &mut queued {
        assert!(read.as_mut().poll(&mut cx).is_pending());
    }
    // These imports hold their decoded input while waiting outside the full FIFO.
    let mut pending: Vec<_> = (1..MAX_PENDING_IMPORTS)
        .map(|_| Box::pin(import(preview, Body::from(bytes.clone()))))
        .collect();
    for request in &mut pending {
        assert!(request.as_mut().poll(&mut cx).is_pending());
    }
    struct Unread;
    impl futures_core::Stream for Unread {
        type Item = Result<Bytes, Infallible>;
        fn poll_next(
            self: std::pin::Pin<&mut Self>,
            _: &mut Context<'_>,
        ) -> std::task::Poll<Option<Self::Item>> {
            panic!("excess import body was read")
        }
    }
    let refusal = import("/api/v1/imports/apply", Body::from_stream(Unread)).await;
    assert_eq!(refusal.status(), StatusCode::SERVICE_UNAVAILABLE);
    let error = json(refusal).await;
    assert_eq!(error["error"]["code"], "storage_unavailable");
    assert_eq!(error["error"]["retryable"], true);

    drop(pending.pop().unwrap());
    let mut replacement = Box::pin(import(preview, Body::from(bytes)));
    assert!(replacement.as_mut().poll(&mut cx).is_pending());
    release.send(()).unwrap();
    blocker.await.unwrap();
    assert_eq!(replacement.await.status(), StatusCode::OK);
    for request in pending {
        assert_eq!(request.await.status(), StatusCode::OK);
    }
}
