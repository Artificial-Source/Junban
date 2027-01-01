//! Exercise authority changes while requests and event streams are already admitted.

use super::*;

async fn get_with(context: &TestContext, uri: &str, token: &str) -> Response {
    context
        .request(bearer(Method::GET, uri, token).body(Body::empty()).unwrap())
        .await
}

async fn stream(context: &TestContext, uri: &str, token: &str) -> Body {
    let response = get_with(context, uri, token).await;
    assert_eq!(response.status(), StatusCode::OK);
    response.into_body()
}

fn rotation(token: &str, op: OperationId) -> Request {
    operation_header_key(
        bearer(Method::POST, "/api/v1/auth/rotate", token),
        &op.to_string(),
    )
    .body(Body::empty())
    .unwrap()
}

async fn rotate(context: &TestContext, token: &str, op: OperationId) -> String {
    let response = context.request(rotation(token, op)).await;
    assert_eq!(response.status(), StatusCode::OK);
    json(response).await["token"].as_str().unwrap().to_owned()
}

// Pause a real admitted request between the security layer and the handler. No
// sleeps, fake identities or changes to the production authentication decision.
async fn pause_after_auth(
    state: &ServerState,
    handler: Router<ServerState>,
    request: Request,
) -> (tokio::task::JoinHandle<Response>, Arc<Notify>) {
    let admitted = Arc::new(Notify::new());
    let resume = Arc::new(Notify::new());
    let (signal, go) = (admitted.clone(), resume.clone());
    let app = handler
        .layer(middleware::from_fn(move |request: Request, next: Next| {
            let (signal, go) = (signal.clone(), go.clone());
            async move {
                signal.notify_one();
                go.notified().await;
                next.run(request).await
            }
        }))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            security_guard,
        ))
        .with_state(state.clone());
    let response = tokio::spawn(async move { app.oneshot(request).await.unwrap() });
    tokio::time::timeout(Duration::from_secs(3), admitted.notified())
        .await
        .unwrap();
    (response, resume)
}

#[tokio::test]
async fn superseded_rotation_replay_cannot_publish_or_return_a_bearer() {
    let context = TestContext::new();
    let op = OperationId::new();
    let current = rotate(&context, TOKEN, op).await;
    let (retry, resume) = pause_after_auth(
        &context.state,
        Router::new().route("/api/v1/auth/rotate", post(routes::rotate_token)),
        rotation(TOKEN, op),
    )
    .await;
    let next_op = OperationId::new();
    let next = rotate(&context, &current, next_op).await;
    resume.notify_one();
    let response = retry.await.unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let rejected = json(response).await;
    assert_eq!(rejected["error"]["code"], "authentication_required");
    assert!(!rejected.to_string().contains(&next));
    assert_eq!(&*context.state.current_token(), next);
    assert_eq!(
        fs::read_to_string(context.state.profile_dir.join(TOKEN_FILE))
            .unwrap()
            .trim(),
        next
    );
    assert_eq!(rotate(&context, &current, next_op).await, next);
}

#[tokio::test]
async fn operator_stream_admitted_before_rotation_never_joins_the_new_generation() {
    let context = TestContext::new();
    create_task(&context, "authorized catch-up").await;
    let events = context.event_uri(0).await;
    let (old, resume) = pause_after_auth(
        &context.state,
        Router::new().route("/api/v1/events", get(routes::events)),
        authenticated(Method::GET, &events)
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    let (_, reader, _) = create_automation_via_api(&context, &["read"]).await;
    let mut unaffected = stream(&context, &events, &reader).await;
    let mut old_reminders = stream(&context, "/api/v1/reminders/events", TOKEN).await;
    let fresh = rotate(&context, TOKEN, OperationId::new()).await;
    resume.notify_one();
    assert_eq!(old.await.unwrap().status(), StatusCode::UNAUTHORIZED);
    assert!(old_reminders.frame().await.is_none());
    assert!(
        read_sse_chunk(&mut unaffected, Duration::from_secs(2))
            .await
            .contains("authorized catch-up")
    );
    let mut current = stream(&context, &events, &fresh).await;
    let mut reminders = stream(&context, "/api/v1/reminders/events", &fresh).await;
    assert!(
        read_sse_chunk(&mut current, Duration::from_secs(2))
            .await
            .contains("authorized catch-up")
    );
    assert!(
        read_sse_chunk(&mut reminders, Duration::from_secs(2))
            .await
            .contains(REMINDER_WAKE_EVENT_TYPE)
    );
    context.state.shutdown_token().cancel();
    for body in [&mut unaffected, &mut current, &mut reminders] {
        assert!(body.frame().await.is_none());
    }
}

#[tokio::test]
async fn operator_rotation_ends_ai_setup_and_buffered_response() {
    let context = TestContext::new();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let session = configure_loopback_ai_session(&context, listener.local_addr().unwrap()).await;
    let (ready, started) = tokio::sync::oneshot::channel();
    let (release, blocked) = tokio::sync::oneshot::channel();
    let provider = tokio::spawn(blocking_chat_fixture(listener, ready, blocked));
    let uri = format!("/api/v1/ai/sessions/{session}/responses");
    let request = |op: OperationId| {
        operation_header_key(authenticated(Method::POST, &uri), &op.to_string())
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"message":"Fixture prompt"}"#))
            .unwrap()
    };
    let op = OperationId::new();
    let active = context.request(request(op)).await;
    assert_eq!(active.status(), StatusCode::OK);
    started.await.unwrap(); // The run has queued output; the provider now waits.
    let (setup, resume) = pause_after_auth(
        &context.state,
        Router::new().route(
            "/api/v1/ai/sessions/{session_id}/responses",
            post(create_ai_response),
        ),
        request(OperationId::new()),
    )
    .await;
    rotate(&context, TOKEN, OperationId::new()).await;
    resume.notify_one();
    assert_eq!(setup.await.unwrap().status(), StatusCode::UNAUTHORIZED);
    assert!(
        context
            .state
            .ai_runtime()
            .wait_drained(Duration::from_secs(2))
            .await
    );
    assert!(active.into_body().frame().await.is_none());
    let run_id = crate::ai_identity::AiResponseIdentity::derive(op).run_id;
    let run = context
        .state
        .service
        .get_ai_run_state(run_id)
        .await
        .unwrap();
    assert_eq!(run.state, junban_domain::AiRunPhase::Cancelled);
    let _ = release.send(());
    provider.await.unwrap();
}

#[tokio::test]
async fn revocation_discards_buffered_catch_up_and_reminders_only_for_that_reader() {
    let context = TestContext::new();
    let (id, first, _) = create_automation_via_api(&context, &["read"]).await;
    let (_, second, _) = create_automation_via_api(&context, &["read"]).await;
    // Page exceeds the forwarder's 32-event buffer. Don't drain it on revoke.
    for i in 0..35 {
        create_task(&context, &format!("catch-up {i}")).await;
    }
    let mut stopped = stream(&context, &context.event_uri(0).await, &first).await;
    assert!(
        read_sse_chunk(&mut stopped, Duration::from_secs(2))
            .await
            .contains("catch-up 0")
    );
    let mut stopped_wakes = stream(&context, "/api/v1/reminders/events", &first).await;
    let mut live = stream(&context, &context.event_uri(35).await, &second).await;
    let mut live_wakes = stream(&context, "/api/v1/reminders/events", &second).await;
    read_sse_chunk(&mut live_wakes, Duration::from_secs(2)).await;
    let response = context
        .request(
            authenticated(Method::DELETE, &format!("/api/v1/auth/credentials/{id}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    create_task(&context, "after revoke").await;
    context.state.reminder_wakes.publish_due_wake();
    for body in [&mut stopped, &mut stopped_wakes] {
        assert!(body.frame().await.is_none());
    }
    assert!(
        read_sse_chunk(&mut live, Duration::from_secs(2))
            .await
            .contains("after revoke")
    );
    assert!(
        read_sse_chunk(&mut live_wakes, Duration::from_secs(2))
            .await
            .contains(REMINDER_WAKE_EVENT_TYPE)
    );
    drop((live, live_wakes, stopped, stopped_wakes));
    context.wait_until_forwarders(0).await;
    context.wait_until_connections(0).await;
}

#[tokio::test]
async fn expiry_discards_queued_frames_and_wakes_idle_forwarders() {
    let context = TestContext::new();
    create_task(&context, "first").await;
    create_task(&context, "queued").await;
    let id = Uuid::now_v7();
    let token = mint_automation_token(&id);
    let payload = json!({"id":id,"label":"short-lived","scopes":["read"],"token":token,
        "expires_at":Timestamp::now().checked_add(Duration::from_secs(600)).unwrap()});
    let response = context
        .request(
            authenticated(Method::POST, "/api/v1/auth/credentials")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(payload.to_string()))
                .unwrap(),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    let mut events = stream(&context, &context.event_uri(0).await, &token).await;
    let mut reminders = stream(&context, "/api/v1/reminders/events", &token).await;
    assert!(
        read_sse_chunk(&mut events, Duration::from_secs(2))
            .await
            .contains("first")
    );
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(601)).await;
    context.wait_until_forwarders(0).await;
    for body in [&mut events, &mut reminders] {
        assert!(body.frame().await.is_none());
    }
    drop((events, reminders));
    context.wait_until_connections(0).await;
}

#[tokio::test]
async fn removed_host_ends_buffered_and_admitted_streams_without_disrupting_other_hosts() {
    let context = TestContext::new();
    let names = || vec!["old.example".to_owned(), "kept.example".to_owned()];
    context
        .state
        .set_persisted_hosts(names(), Some(true))
        .await
        .unwrap();
    let events = context.event_uri(0).await;
    let request = |host: &'static str| {
        Request::builder()
            .uri(&events)
            .header(header::HOST, host)
            .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
            .body(Body::empty())
            .unwrap()
    };
    let mut old = context.request(request("old.example")).await.into_body();
    let mut kept = context.request(request("kept.example")).await.into_body();
    let (setup, resume) = pause_after_auth(
        &context.state,
        Router::new().route("/api/v1/events", get(routes::events)),
        request("old.example"),
    )
    .await;
    create_task(&context, "before removal").await;
    assert!(
        read_sse_chunk(&mut old, Duration::from_secs(2))
            .await
            .contains("before removal")
    );
    create_task(&context, "buffered before removal").await;
    let failed = context
        .state
        .set_persisted_hosts_with(Vec::new(), Some(false), |_, _| {
            Err(io::Error::other("disk full"))
        })
        .await;
    assert!(failed.is_err());
    assert!(
        read_sse_chunk(&mut old, Duration::from_secs(2))
            .await
            .contains("buffered before removal")
    );
    create_task(&context, "queued").await;
    context
        .state
        .set_persisted_hosts(vec!["kept.example".into()], Some(true))
        .await
        .unwrap();
    assert_eq!(
        context.request(request("old.example")).await.status(),
        StatusCode::MISDIRECTED_REQUEST
    );
    context
        .state
        .set_persisted_hosts(names(), Some(true))
        .await
        .unwrap();
    resume.notify_one();
    assert_eq!(setup.await.unwrap().status(), StatusCode::UNAUTHORIZED);
    assert!(
        old.frame().await.is_none(),
        "removed host drained a prior generation"
    );
    assert!(
        read_sse_chunk(&mut kept, Duration::from_secs(2))
            .await
            .contains("before removal")
    );
    let mut fresh = context.request(request("old.example")).await.into_body();
    assert!(
        read_sse_chunk(&mut fresh, Duration::from_secs(2))
            .await
            .contains("before removal")
    );
    context
        .state
        .set_persisted_hosts(names(), Some(false))
        .await
        .unwrap();
    assert!(kept.frame().await.is_none() && fresh.frame().await.is_none());
    drop((old, kept, fresh));
    context.wait_until_connections(0).await;
    context.wait_until_forwarders(0).await;
}

#[tokio::test]
async fn host_writers_publish_in_order_even_after_request_disconnect() {
    let context = TestContext::new();
    let (_, reader, _) = create_automation_via_api(&context, &["read"]).await;
    let (persisted, writing) = tokio::sync::oneshot::channel();
    let (release, wait) = std::sync::mpsc::channel();
    let state = context.state.clone();
    let first = tokio::spawn(async move {
        state
            .set_persisted_hosts_with(
                vec!["first.example".to_owned()],
                Some(true),
                move |policy, dir| {
                    policy.save(dir)?;
                    persisted.send(()).unwrap();
                    wait.recv_timeout(Duration::from_secs(5)).unwrap();
                    Ok(())
                },
            )
            .await
    });
    writing.await.unwrap();
    first.abort();
    assert!(first.await.unwrap_err().is_cancelled());
    let second = context
        .state
        .set_persisted_hosts(vec!["second.example".to_owned()], None);
    tokio::pin!(second);
    tokio::select! { biased; _ = &mut second => panic!("writer passed unpublished predecessor"), () = std::future::ready(()) => {} }
    assert_eq!(
        get_with(&context, "/api/v1/health", TOKEN).await.status(),
        StatusCode::OK
    );
    assert_eq!(
        get_with(&context, "/api/v1/auth/principal", &reader)
            .await
            .status(),
        StatusCode::OK
    );
    assert!(context.state.host_list_response().custom_hosts.is_empty());
    release.send(()).unwrap();
    assert_eq!(second.await.unwrap().custom_hosts, ["second.example"]);
    let expected = HashSet::from([HOST.to_owned(), "second.example".to_owned()]);
    assert_eq!(
        HostPolicy::load(&context.state.profile_dir)
            .unwrap()
            .custom_hosts,
        ["second.example"]
    );
    assert_eq!(
        context
            .state
            .host_list_response()
            .hosts
            .into_iter()
            .collect::<HashSet<_>>(),
        expected
    );
}

#[cfg(feature = "plugin-sdk")]
#[tokio::test]
async fn plugin_contribution_feed_is_operator_only_and_resets_on_lag() {
    use junban_plugin_sdk::PluginId;

    let context = TestContext::new();
    let path = "/api/v1/plugins/contributions/events";
    let (_, reader, _) = create_automation_via_api(&context, &["read"]).await;
    assert_eq!(
        get_with(&context, path, &reader).await.status(),
        StatusCode::FORBIDDEN
    );
    let mut operator = stream(&context, path, TOKEN).await;
    let reset = "data: {\"plugin_id\":null}\n\n";
    assert_eq!(
        read_sse_chunk(&mut operator, Duration::from_secs(2)).await,
        reset
    );
    rotate(&context, TOKEN, OperationId::new()).await;
    assert!(operator.frame().await.is_none());
    drop(operator);

    let (changes, receiver) = broadcast::channel(1);
    for id in ["first", "last"] {
        changes.send(PluginId::parse(id).unwrap()).unwrap();
    }
    let lifetime =
        crate::sse::StreamAuthority::new(CancellationToken::new(), CancellationToken::new(), None);
    let response = crate::sse::authorized_sse(
        1,
        lifetime,
        context.state.try_acquire_sse().unwrap(),
        context.state.active_forwarders.clone(),
        move |sender| routes::forward_contribution_changes(receiver, sender, None),
    );
    let mut body = response.into_response().into_body();
    for expected in [reset, reset, "data: {\"plugin_id\":\"last\"}\n\n"] {
        assert_eq!(
            read_sse_chunk(&mut body, Duration::from_secs(2)).await,
            expected
        );
    }
    drop(body);
    context.wait_until_forwarders(0).await;
    context.wait_until_connections(0).await;
}

#[cfg(feature = "plugin-sdk")]
#[tokio::test]
async fn browser_snapshot_bounds_delivery_and_keeps_control_authorities_separate() {
    let mut context = TestContext::new();
    let desktop = crate::DesktopSession::new(HOST.parse().unwrap(), context.state.shutdown_token());
    context.state.desktop_session = Some(desktop.clone());
    context.app = router(context.state.clone(), context.directory.join("web"));
    let (id, reader, _) = create_automation_via_api(&context, &["read"]).await;
    let path = format!("{}&browser=snapshot", context.event_uri(0).await);
    let wake = context.state.reminder_wakes.publish_due_wake();
    for (token, operator) in [
        (TOKEN, true),
        (desktop.bearer.as_ref(), true),
        (reader.as_str(), false),
    ] {
        let response = get_with(&context, &path, token).await;
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = tokio::time::timeout(Duration::from_secs(2), response_bytes(response))
            .await
            .expect("a snapshot must end without a second wake");
        let body = std::str::from_utf8(&bytes).unwrap();
        assert!(body.contains(&format!("\"sequence\":{}", wake.sequence)));
        assert_eq!(body.contains("\"plugin_id\":null"), operator);
    }
    let mut queued = stream(&context, &path, &reader).await;
    let response = context
        .request(
            authenticated(Method::DELETE, &format!("/api/v1/auth/credentials/{id}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    assert!(queued.frame().await.is_none());
    assert_eq!(
        get_with(&context, &path, &reader).await.status(),
        StatusCode::UNAUTHORIZED
    );
    context.state.plugins_allowed = false;
    context.app = router(context.state.clone(), context.directory.join("web"));
    let restricted = response_bytes(get_with(&context, &path, TOKEN).await).await;
    let restricted = std::str::from_utf8(&restricted).unwrap();
    assert!(restricted.contains(REMINDER_WAKE_EVENT_TYPE));
    assert!(!restricted.contains("plugin_id"));
}

#[tokio::test]
async fn browser_live_reader_receives_reminder_without_a_workspace_commit() {
    let context = TestContext::new();
    let path = format!("{}&browser=live", context.event_uri(0).await);
    let mut reader = stream(&context, &path, TOKEN).await;
    // Consume the connect snapshot before publishing: only a subsequent live
    // notification can satisfy the assertion.
    while !read_sse_chunk(&mut reader, Duration::from_secs(2))
        .await
        .contains(REMINDER_WAKE_EVENT_TYPE)
    {}
    let sequence = context.state.reminder_wakes.publish_due_wake().sequence;
    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            let chunk = read_sse_chunk(&mut reader, Duration::from_secs(2)).await;
            if chunk.contains(REMINDER_WAKE_EVENT_TYPE)
                && chunk.contains(&format!("\"sequence\":{sequence}"))
            {
                break;
            }
        }
    })
    .await
    .expect("the due wake must not wait for a task write");
    rotate(&context, TOKEN, OperationId::new()).await;
    assert!(reader.frame().await.is_none());
}

#[tokio::test]
async fn browser_snapshot_replays_contiguous_revisions_across_finite_pages() {
    let context = TestContext::new();
    let count = junban_app::EVENT_CATCHUP_MAX_COUNT + 1;
    for _ in 0..count {
        create_task(&context, "Retained task").await;
    }
    let mut revisions = Vec::new();
    for end in ["more", "end"] {
        let after = revisions.last().copied().unwrap_or(0);
        let path = format!("{}&browser=snapshot", context.event_uri(after).await);
        let response = get_with(&context, &path, TOKEN).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["x-junban-page"], end);
        let bytes = tokio::time::timeout(Duration::from_secs(2), response_bytes(response))
            .await
            .expect("each page must finish without waiting for further writes");
        for line in std::str::from_utf8(&bytes).unwrap().lines() {
            if let Some(data) = line.strip_prefix("data:") {
                let value: serde_json::Value = serde_json::from_str(data).unwrap();
                if let Some(revision) = value["revision"].as_u64() {
                    revisions.push(revision);
                }
            }
        }
    }
    assert!(revisions.into_iter().eq(1..=count as u64));
}

async fn interrupted_snapshot(restore: bool) -> Response {
    let context = TestContext::new();
    let uri = format!("{}&browser=snapshot", context.event_uri(0).await);
    let (pending, resume) = pause_after_auth(
        &context.state,
        Router::new().route("/api/v1/events", get(routes::events)),
        authenticated(Method::GET, &uri)
            .body(Body::empty())
            .unwrap(),
    )
    .await;

    if restore {
        assert!(context.state.maintenance().enter_maintenance());
        context.state.maintenance().mark_restart_required();
        assert!(context.state.quiesce_streams(Duration::from_secs(1)).await);
    } else {
        context.state.shutdown_token().cancel();
    }
    resume.notify_one();
    pending.await.unwrap()
}

#[tokio::test]
async fn interrupted_snapshot_during_restore_keeps_the_observer_signed_in() {
    let response = interrupted_snapshot(true).await;
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(json(response).await["error"]["code"], "restart_required");
}

#[tokio::test]
async fn interrupted_snapshot_during_shutdown_is_retryable() {
    let response = interrupted_snapshot(false).await;
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(json(response).await["error"]["retryable"], true);
}
