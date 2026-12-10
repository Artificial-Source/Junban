use super::*;
use axum::{
    body::Body,
    http::{Request, StatusCode},
    response::Response,
};
use http_body_util::BodyExt;
use junban_app::Repository;
use tower::ServiceExt;

use crate::tests::{request_with_full_queue_after_commit, with_full_storage_queue};

struct Operator {
    state: crate::ServerState,
    owner: ProfileOwner,
    token: String,
    _host: HostFixture,
}

impl Operator {
    async fn new(config: Value) -> Self {
        let host = HostFixture::new("operator-contention", config);
        let directory = host.root.join("profile");
        let owner = ProfileOwner::open(&directory).unwrap();
        let token = crate::generate_access_token();
        let mut state = crate::ServerState::new(
            owner.repository(),
            token.clone(),
            ["localhost".to_owned()],
            &directory,
        )
        .unwrap();
        install_reopenable_plugin(&state.service, &directory).await;
        state.plugin_runtime = Arc::new(PluginRuntimeSupervisor::new(
            state.service.clone(),
            host.policy((1..=8).map(session).collect(), Arc::default()),
        ));
        Self {
            state,
            owner,
            token,
            _host: host,
        }
    }

    fn request(
        &self,
        method: &str,
        path: &str,
        operation: OperationId,
        payload: Option<&Value>,
    ) -> Request<Body> {
        Request::builder()
            .method(method)
            .uri(format!("/api/v1/plugins/{path}"))
            .header("host", "localhost")
            .header("authorization", format!("Bearer {}", self.token))
            .header("idempotency-key", operation.to_string())
            .header("content-type", "application/json")
            .body(payload.map_or_else(Body::empty, |value| Body::from(value.to_string())))
            .unwrap()
    }

    async fn call(&self, request: Request<Body>) -> Response {
        crate::api_only_router(self.state.clone())
            .oneshot(request)
            .await
            .unwrap()
    }

    async fn under_contention(&self, request: Request<Body>) -> Response {
        request_with_full_queue_after_commit(
            &self.owner,
            crate::api_only_router(self.state.clone()),
            request,
        )
        .await
    }

    async fn revision(&self) -> u64 {
        self.state.service.get_sync_state().await.unwrap().revision
    }

    async fn saved_before_resume(&self, request: impl Fn() -> Request<Body>, event_type: &str) {
        let before = self.revision().await;
        let partial = response_json(
            self.under_contention(request()).await,
            StatusCode::SERVICE_UNAVAILABLE,
        )
        .await;
        assert_eq!(partial["error"]["code"], "plugin_runtime_unavailable");
        assert!(
            partial["error"]["message"]
                .as_str()
                .unwrap()
                .contains("was saved"),
            "{event_type}: {partial}"
        );
        assert_eq!(partial["error"]["retryable"], true);
        let receipt = response_json(self.call(request()).await, StatusCode::OK).await;
        assert_eq!(receipt["event"]["event_type"], event_type);
        assert_eq!(receipt["event"]["revision"], before + 1);
        // Keep the next queue gate isolated from event-driven activation after this retry.
        self.state.shutdown_plugin_runtime().await.unwrap();
    }
}

async fn response_json(response: Response, expected_status: StatusCode) -> Value {
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(status, expected_status, "{body}");
    body
}

#[tokio::test]
async fn contributions_deliver_the_retried_activation_without_readmitting_to_storage() {
    let api = Operator::new(json!({"loads": 1})).await;
    let id = PluginId::parse("plugin-00").unwrap();
    let prior = api
        .state
        .service
        .get_installed_plugin(id.clone())
        .await
        .unwrap();
    // A persisted retry whose deadline passed while the plugin host was stopped.
    Connection::open(api.state.profile_dir.join("junban.sqlite3"))
        .unwrap()
        .execute(
            "UPDATE plugins SET runtime_state = 'degraded', failure_count = 1,
         last_error_code = 'timeout', next_retry_at = ?1 WHERE plugin_id = ?2",
            params![Timestamp::now().to_string(), id.as_str()],
        )
        .unwrap();
    let mut events = api.state.events.subscribe();
    let mut get =
        std::pin::pin!(api.call(api.request("GET", "contributions", OperationId::new(), None)));
    let activated = async {
        let retry = events.recv().await.unwrap();
        assert_eq!(retry.event_type.as_str(), EventType::PLUGIN_RETRY_REQUESTED);
        let active = events.recv().await.unwrap();
        assert_eq!(active.event_type.as_str(), EventType::PLUGIN_HEALTH_CHANGED);
        active.revision
    };
    let revision = tokio::select! {
        biased;
        rev = tokio::time::timeout(Duration::from_secs(15), activated) => rev.unwrap(),
        response = &mut get => panic!("GET returned {} before activation committed", response.status()),
    };

    // The actor processes this snapshot after its final authority read. Keep the HTTP
    // future parked until the queue is full: a separate route read must be refused.
    let snapshot = api.state.plugin_runtime.snapshot().await.unwrap();
    assert_eq!(snapshot.admitting_plugins, [id]);
    let response = with_full_storage_queue(&api.owner.repository(), || {}, get).await;
    let body = response_json(response, StatusCode::OK).await;
    let contributions = body["contributions"].as_array().unwrap();
    let entries: Vec<_> = contributions
        .iter()
        .map(|entry| {
            assert_eq!(entry["activation_epoch"], prior.activation_epoch + 1);
            assert_eq!(
                entry["host_session_id"],
                snapshot.host_session_id.unwrap().to_string()
            );
            entry["local_id"].as_str().unwrap()
        })
        .collect();
    assert_eq!(entries, ["command", "main"]);
    assert_eq!(api.revision().await, revision);
    api.state.shutdown_plugin_runtime().await.unwrap();
}

#[tokio::test]
async fn contributions_do_not_publish_unverified_authority_after_activation_commits() {
    let api = Operator::new(json!({"loads": 1})).await;
    let before = api.revision().await;
    // Saturate earlier, before the actor itself can read the newly activated authority.
    let response = api
        .under_contention(api.request("GET", "contributions", OperationId::new(), None))
        .await;
    let body = response_json(response, StatusCode::CONFLICT).await;
    assert_eq!(body["error"]["code"], "stale_plugin_authority");
    let plugin = api
        .state
        .service
        .get_installed_plugin(PluginId::parse("plugin-00").unwrap())
        .await
        .unwrap();
    assert_eq!(plugin.runtime_state, PluginRuntimeState::Active);
    assert_eq!(api.revision().await, before + 1);
    let _ = api.state.shutdown_plugin_runtime().await; // The rejected authority fenced the host.
}

#[tokio::test]
async fn operator_invocations_return_the_domain_receipt_with_storage_full() {
    for (path, entry) in [
        ("plugin-00/commands/command", "command"),
        ("plugin-00/surfaces/main/actions/apply", "main"),
    ] {
        let task = TaskId::new();
        let api = Operator::new(json!({"loads": 1, "invoke_modes": {"plugin-00": "domain_delete"}, "domain_delete_task_id": task.to_string()})).await;
        api.owner
            .repository()
            .create_task(
                OperationId::new(),
                task,
                TaskDraft::new(TaskTitle::new("before plugin deletion").unwrap()),
                Timestamp::now(),
            )
            .await
            .unwrap();
        let contributions = response_json(
            api.call(api.request("GET", "contributions", OperationId::new(), None))
                .await,
            StatusCode::OK,
        )
        .await;
        let plugin = contributions["contributions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|contribution| contribution["local_id"] == entry)
            .unwrap();
        let payload = json!({"package_generation": plugin["package_generation"], "activation_epoch": plugin["activation_epoch"], "host_session_id": plugin["host_session_id"], "values": []});
        let operation = OperationId::new();
        let request = || api.request("POST", path, operation, Some(&payload));
        let before = api.revision().await;
        let receipt = response_json(api.under_contention(request()).await, StatusCode::OK).await;
        assert_eq!(
            receipt,
            json!({"status":"completed", "terminal_kind":"domaineffect", "revision":before+1, "rejection":null})
        );
        assert!(matches!(
            api.state.service.get_task(task).await,
            Err(AppError::NotFound)
        ));
        assert_eq!(
            response_json(api.call(request()).await, StatusCode::OK).await,
            receipt
        );
        assert_eq!(api.revision().await, before + 1);
        api.state.shutdown_plugin_runtime().await.unwrap();
    }
}

#[tokio::test]
async fn refused_changes_after_a_durable_host_fence_can_be_retried() {
    for (method, path, payload) in [
        ("POST", "plugin-00/disable", None),
        ("DELETE", "plugin-00", None),
        ("PUT", "community-policy", Some(json!({"enabled":false}))),
    ] {
        let api = Operator::new(json!({"loads": 1, "deactivate":"exit"})).await;
        api.state.plugin_runtime.reconcile().await.unwrap();
        let before = api.revision().await;
        let operation = OperationId::new();
        let request = || api.request(method, path, operation, payload.as_ref());
        let refusal = response_json(
            api.under_contention(request()).await,
            StatusCode::SERVICE_UNAVAILABLE,
        )
        .await;
        assert_eq!(refusal["error"]["code"], "plugin_change_pending");
        assert_eq!(refusal["error"]["retryable"], true);
        let profile = api
            .state
            .service
            .get_installed_plugin_profile()
            .await
            .unwrap();
        assert!(profile.plugins[0].desired_enabled);
        assert!(profile.community_policy.community_registry_enabled);
        let junban_app::EventCatchUp::Page { events, .. } =
            api.state.service.list_events(before).await.unwrap()
        else {
            panic!("missing fence event")
        };
        assert_eq!(
            events
                .iter()
                .map(|event| event.event_type.as_str())
                .collect::<Vec<_>>(),
            [EventType::PLUGIN_HEALTH_CHANGED]
        );
        let receipt = response_json(api.call(request()).await, StatusCode::OK).await;
        assert_eq!(receipt["event"]["operation_id"], operation.to_string());
        let revision = api.revision().await;
        assert_eq!(
            response_json(api.call(request()).await, StatusCode::OK).await,
            receipt
        );
        assert_eq!(api.revision().await, revision);
        let _ = api.state.shutdown_plugin_runtime().await; // This guest deliberately exits during deactivation.
    }
}

#[tokio::test]
async fn saved_enable_is_not_reported_as_a_refusal_when_runtime_resume_is_busy() {
    let api = Operator::new(json!({"loads": 1})).await;
    let id = PluginId::parse("plugin-00").unwrap();
    api.state
        .service
        .set_plugin_desired_enabled(OperationId::new(), id.clone(), false, Timestamp::now())
        .await
        .unwrap();
    let operation = OperationId::new();
    let request = || api.request("POST", "plugin-00/enable", operation, None);
    let before = api.revision().await;
    let partial = response_json(
        api.under_contention(request()).await,
        StatusCode::SERVICE_UNAVAILABLE,
    )
    .await;
    assert_eq!(partial["error"]["code"], "plugin_runtime_unavailable");
    assert!(
        partial["error"]["message"]
            .as_str()
            .unwrap()
            .contains("was saved")
    );
    assert_eq!(partial["error"]["retryable"], true);
    assert!(
        api.state
            .service
            .get_installed_plugin(id.clone())
            .await
            .unwrap()
            .desired_enabled
    );
    let receipt = response_json(api.call(request()).await, StatusCode::OK).await;
    assert_eq!(receipt["event"]["revision"], before + 1);
    let plugin = api.state.service.get_installed_plugin(id).await.unwrap();
    assert!(plugin.desired_enabled);
    assert_eq!(plugin.runtime_state, PluginRuntimeState::Active);
    api.state.shutdown_plugin_runtime().await.unwrap();
}

#[tokio::test]
async fn sibling_plugin_changes_keep_the_committed_operation_when_resume_is_busy() {
    let api = Operator::new(json!({"loads":1, "accept_settings":true})).await;
    let id = PluginId::parse("plugin-00").unwrap();
    api.state.plugin_runtime.reconcile().await.unwrap();
    let plugin = api
        .state
        .service
        .get_installed_plugin(id.clone())
        .await
        .unwrap();
    let generation = plugin.package_generation;

    for (method, path, payload, event_type) in [
        (
            "PUT",
            "plugin-00/settings/notify".to_owned(),
            Some(json!({"package_generation":generation, "value":true})),
            EventType::PLUGIN_SETTING_UPDATED,
        ),
        (
            "DELETE",
            format!("plugin-00/settings/notify?package_generation={generation}"),
            None,
            EventType::PLUGIN_SETTING_DELETED,
        ),
    ] {
        api.state.plugin_runtime.reconcile().await.unwrap();
        let op = OperationId::new();
        api.saved_before_resume(
            || api.request(method, &path, op, payload.as_ref()),
            event_type,
        )
        .await;
    }

    api.state.plugin_runtime.reconcile().await.unwrap();
    api.state.plugin_runtime.shutdown().await.unwrap();
    api.state
        .service
        .record_plugin_attempt_failure(
            OperationId::new(),
            RecordPluginAttemptFailureRequest {
                plugin_id: id.clone(),
                package_generation: generation,
                activation_epoch: api
                    .state
                    .service
                    .get_installed_plugin(id.clone())
                    .await
                    .unwrap()
                    .activation_epoch,
                cause: PluginAttemptFailureCause::GuestTrap,
            },
            Timestamp::now(),
        )
        .await
        .unwrap();
    let op = OperationId::new();
    api.saved_before_resume(
        || api.request("POST", "plugin-00/retry", op, None),
        EventType::PLUGIN_RETRY_REQUESTED,
    )
    .await;

    let plugin = response_json(
        api.call(api.request("GET", "plugin-00", OperationId::new(), None))
            .await,
        StatusCode::OK,
    )
    .await;
    for (method, path, payload, event_type) in [
        (
            "PUT",
            "plugin-00/grants".to_owned(),
            Some(
                json!({"package_generation":generation, "permissions":plugin["requested_permissions"]}),
            ),
            EventType::PLUGIN_GRANTS_REPLACED,
        ),
        (
            "DELETE",
            format!("plugin-00/grants?package_generation={generation}"),
            None,
            EventType::PLUGIN_GRANTS_REVOKED,
        ),
        (
            "DELETE",
            format!(
                "publishers/{}",
                plugin["publisher_key_id"].as_str().unwrap()
            ),
            None,
            EventType::PLUGIN_PUBLISHER_REVOKED,
        ),
    ] {
        let op = OperationId::new();
        api.saved_before_resume(
            || api.request(method, &path, op, payload.as_ref()),
            event_type,
        )
        .await;
    }
    api.state.shutdown_plugin_runtime().await.unwrap();
}

#[tokio::test]
async fn local_package_install_keeps_the_commit_when_resume_is_busy() {
    let api = Operator::new(json!({"loads":1})).await;
    let id = PluginId::parse("plugin-00").unwrap();
    let plugin = api
        .state
        .service
        .get_installed_plugin(id.clone())
        .await
        .unwrap();
    let package = fs::read(
        api.state
            .profile_dir
            .join("plugins/packages/sha256")
            .join(format!("{}.jbp", plugin.package_sha256)),
    )
    .unwrap();
    api.state
        .service
        .uninstall_plugin(OperationId::new(), id, Timestamp::now())
        .await
        .unwrap();
    let path = format!(
        "packages/install?expected_plugin_id=plugin-00&expected_version={}&expected_package_sha256={}&expected_publisher_key_id={}&expected_permission_hash={}&expected_compatibility={}",
        plugin.version,
        plugin.package_sha256,
        plugin.publisher_key_id,
        Sha256Digest::from_bytes(permission_set_hash(&plugin.manifest.permissions).unwrap()),
        percent_encoding::utf8_percent_encode(
            &plugin.manifest.junban_compatibility,
            percent_encoding::NON_ALPHANUMERIC
        )
    );
    let op = OperationId::new();
    api.saved_before_resume(
        || {
            let mut request = api.request("POST", &path, op, None);
            request
                .headers_mut()
                .insert("content-type", "application/octet-stream".parse().unwrap());
            *request.body_mut() = Body::from(package.clone());
            request
        },
        EventType::PLUGIN_INSTALLED,
    )
    .await;
    api.state.shutdown_plugin_runtime().await.unwrap();
}
