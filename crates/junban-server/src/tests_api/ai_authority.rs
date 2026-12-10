//! Exercise provider and run authority at the real HTTP boundary with local fixtures.

use axum::response::IntoResponse;
use junban_ai::{ProviderEndpoint, ProviderPreset, SecretString, descriptor};
use junban_domain::{AiMessageStatus, AiSessionId};
use tokio::net::TcpListener;

use super::*;

async fn write_json(context: &TestContext, method: Method, uri: &str, value: Value) -> Response {
    context
        .request(
            operation_header(authenticated(method, uri))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(value.to_string()))
                .unwrap(),
        )
        .await
}

fn config_body(base_url: &str, voice: Value) -> Value {
    json!({
        "ai": {
            "enabled": true,
            "provider": "custom",
            "model": "fixture-model",
            "base_url": base_url,
            "custom_instructions": "",
            "daily_briefing_enabled": false,
            "default_energy": null,
            "auto_send": false,
            "smart_endpoint": false
        },
        "voice": voice
    })
}

async fn configure(context: &TestContext, base_url: &str, voice: Value) -> Value {
    let response = write_json(
        context,
        Method::PUT,
        "/api/v1/ai/config",
        config_body(base_url, voice),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    json(response).await
}

async fn bind(context: &TestContext, target: &str, destination: Value, secret: &str) -> Response {
    write_json(
        context,
        Method::PUT,
        &format!("/api/v1/ai/credentials/{target}"),
        json!({"kind":"api_key", "secret":secret, "expected_destination":destination}),
    )
    .await
}

async fn open_response(
    context: &TestContext,
    session_id: &str,
    operation_id: &str,
    message: &str,
) -> Vec<Value> {
    let response = context
        .request(
            operation_header_key(
                authenticated(
                    Method::POST,
                    &format!("/api/v1/ai/sessions/{session_id}/responses"),
                ),
                operation_id,
            )
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"message": message}).to_string()))
            .unwrap(),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    ai_sse_envelopes(&response_bytes(response).await)
}

fn assistant_text(events: &[Value]) -> String {
    events
        .iter()
        .filter(|event| event["type"] == "text_delta")
        .map(|event| event["payload"]["text"].as_str().unwrap())
        .collect()
}

fn tool_results(events: &[Value]) -> Vec<Value> {
    events
        .iter()
        .filter(|event| event["type"] == "tool_result")
        .map(|event| event["payload"].clone())
        .collect()
}

#[tokio::test]
async fn put_ai_config_returns_the_saved_model_and_credential_under_contention() {
    let context = TestContext::new();
    let base = "http://127.0.0.1:9111/v1";
    configure(&context, base, default_voice_config()).await;
    let destination = json!({"target":"ai_provider","provider":"custom","base_url":base});
    let bound = bind(&context, "ai_provider", destination, "config-fixture-key").await;
    assert_eq!(bound.status(), StatusCode::OK);
    let credential = json(bound).await["credential"].clone();
    let mut body = config_body(base, default_voice_config());
    body["ai"]["model"] = json!("new-model");
    let operation = Uuid::now_v7().to_string();
    let request = || {
        operation_header_key(authenticated(Method::PUT, "/api/v1/ai/config"), &operation)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    };
    let response = request_with_full_storage_after_commit(&context, request()).await;
    assert_eq!(response.status(), StatusCode::OK);
    let config = json(response).await;
    assert_eq!(config["ai"]["model"], "new-model");
    assert_eq!(config["credentials"]["ai_provider"], credential);

    // The same operation confirms its receipt, without rolling back the later edit.
    let later = configure(&context, base, default_voice_config()).await;
    let replay = context.request(request()).await;
    assert_eq!(replay.status(), StatusCode::OK);
    assert_eq!(json(replay).await, later);
}

#[tokio::test]
async fn delete_ai_config_returns_the_reset_config_under_contention() {
    let context = TestContext::new();
    let before = configure(&context, "http://127.0.0.1:9111/v1", default_voice_config()).await;
    assert_eq!(before["ai"]["enabled"], true);
    let request = operation_header(authenticated(Method::DELETE, "/api/v1/ai/config"))
        .body(Body::empty())
        .unwrap();
    let response = request_with_full_storage_after_commit(&context, request).await;
    assert_eq!(response.status(), StatusCode::OK);
    let reset = json(response).await;
    assert_eq!(reset["ai"]["enabled"], false);
    assert!(reset["ai"]["provider"].is_null());
    assert_eq!(reset["voice"], before["voice"]);
}

#[tokio::test]
async fn binding_returns_credential_metadata_even_if_storage_fills_after_commit() {
    let context = TestContext::new();
    configure(&context, "http://127.0.0.1:9111/v1", default_voice_config()).await;
    let secret = "queue-full-fixture-key";
    let body = confirmed_credential(&context, "ai_provider", "api_key", secret)
        .await
        .to_string();
    let operation = Uuid::now_v7().to_string();
    let request = || {
        operation_header_key(
            authenticated(Method::PUT, "/api/v1/ai/credentials/ai_provider"),
            &operation,
        )
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.clone()))
        .unwrap()
    };
    let response = request_with_full_storage_after_commit(&context, request()).await;
    assert_eq!(response.status(), StatusCode::OK);
    let metadata = json(response).await;
    assert_eq!(metadata["credential"]["present"], true);
    assert_eq!(metadata["credential"]["kind"], "api_key");
    assert!(metadata["credential"]["id"].is_string());
    assert!(!metadata.to_string().contains(secret));

    let replay = context.request(request()).await;
    assert_eq!(replay.status(), StatusCode::OK);
    assert_eq!(json(replay).await, metadata);
}

#[tokio::test]
async fn stale_credential_destination_preserves_binding() {
    let context = TestContext::new();
    let mut voice = default_voice_config();
    voice["cloud_speech_enabled"] = json!(true);
    voice["stt_provider"] = json!("openai");
    voice["tts_provider"] = json!("groq");
    let configured = configure(&context, "http://127.0.0.1:9111/v1", voice).await;
    let base_url = &configured["ai"]["base_url"];
    assert_eq!(base_url, "http://127.0.0.1:9111/v1");
    for (target, destination) in [
        (
            "ai_provider",
            json!({"target":"ai_provider", "provider":"custom", "base_url":base_url}),
        ),
        (
            "voice_stt",
            json!({"target":"voice_stt", "provider":"openai"}),
        ),
        (
            "voice_tts",
            json!({"target":"voice_tts", "provider":"groq"}),
        ),
    ] {
        let response = bind(&context, target, destination, "existing-fixture-key").await;
        assert_eq!(response.status(), StatusCode::OK);
    }
    let before = context.state.service.get_settings().await.unwrap();
    assert!(before.ai.credential_id.is_some());
    assert!(before.voice.stt_credential_id.is_some());
    assert!(before.voice.tts_credential_id.is_some());
    let revision = context
        .state
        .service
        .get_sync_state()
        .await
        .unwrap()
        .revision;
    let sidecar = context.directory.join("profile/ai-secrets.json");
    let secret_bytes = fs::read(&sidecar).unwrap();
    let live = context
        .state
        .ai_runtime()
        .admit_run(junban_domain::AiRunId::new(), 1)
        .unwrap();

    for (target, destination) in [
        (
            "ai_provider",
            json!({"target":"ai_provider", "provider":"openai", "base_url":base_url}),
        ),
        (
            "ai_provider",
            json!({"target":"ai_provider", "provider":"custom", "base_url":"http://127.0.0.1:9222/v1"}),
        ),
        (
            "voice_stt",
            json!({"target":"voice_stt", "provider":"groq"}),
        ),
        (
            "voice_tts",
            json!({"target":"voice_tts", "provider":"openai"}),
        ),
        (
            "voice_tts",
            json!({"target":"voice_stt", "provider":"groq"}),
        ),
    ] {
        let response = bind(&context, target, destination, "replacement-fixture-key").await;
        assert_eq!(response.status(), StatusCode::CONFLICT);
        assert_eq!(
            json(response).await["error"]["code"],
            "credential_destination_changed"
        );
    }
    let missing = write_json(
        &context,
        Method::PUT,
        "/api/v1/ai/credentials/ai_provider",
        json!({"kind":"api_key", "secret":"replacement-fixture-key"}),
    )
    .await;
    assert!(missing.status().is_client_error());
    let after = context.state.service.get_settings().await.unwrap();
    assert_eq!(before.ai.credential_id, after.ai.credential_id);
    assert_eq!(
        before.voice.stt_credential_id,
        after.voice.stt_credential_id
    );
    assert_eq!(
        before.voice.tts_credential_id,
        after.voice.tts_credential_id
    );
    assert_eq!(
        context
            .state
            .service
            .get_sync_state()
            .await
            .unwrap()
            .revision,
        revision
    );
    assert!(fs::read(&sidecar).unwrap() == secret_bytes);
    assert!(
        live.is_live(),
        "rejected destinations must not drain AI runs"
    );
}

#[tokio::test]
async fn provider_reflection_never_reaches_transcript_or_backup() {
    const CANARY: &str = "synthetic-reflection-guard-key";
    let context = TestContext::new();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let fixture = tokio::spawn(async move {
        let (socket, _) = listener.accept().await.unwrap();
        let first = fragmented_chat_socket(socket, &[
            "data: {\"choices\":[{\"delta\":{\"content\":\"Public synthetic-\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"working\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"read-1\",\"function\":{\"name\":\"list_projects\",\"arguments\":\"{}\"}}]}}]}\n\n",
            "data: [DONE]\n\n",
        ]).await;
        let (socket, _) = listener.accept().await.unwrap();
        let second = fragmented_chat_socket(
            socket,
            &[
                "data: {\"choices\":[{\"delta\":{\"content\":\"reflection-guard-key\"}}]}\n\n",
                "data: [DONE]\n\n",
            ],
        )
        .await;
        let arguments = r#"{"title":"\u0073ynthetic-reflection-guard-key"}"#;
        let proposal = format!(
            "data: {}\n\n",
            json!({
                "choices": [{"delta": {"tool_calls": [{
                    "index": 0,
                    "id": "write-1",
                    "function": {"name": "create_task", "arguments": arguments}
                }]}}]
            })
        );
        fragmented_chat_fixture(listener, &[&proposal, "data: [DONE]\n\n"]).await;
        (first, second)
    });
    let base_url = format!("http://{address}/v1");
    configure(&context, &base_url, default_voice_config()).await;
    let bound = bind(
        &context,
        "ai_provider",
        json!({"target":"ai_provider", "provider":"custom", "base_url":base_url}),
        CANARY,
    )
    .await;
    assert_eq!(bound.status(), StatusCode::OK);
    let session = write_json(
        &context,
        Method::POST,
        "/api/v1/ai/sessions",
        json!({"title":"Reflection regression"}),
    )
    .await;
    assert_eq!(session.status(), StatusCode::CREATED);
    let session = json(session).await;
    let session_id = session["session"]["id"].as_str().unwrap();
    for (message, visible_text) in [("Observe progress", "Public "), ("Suggest a task", "")] {
        let operation = new_id();
        let live = open_response(&context, session_id, &operation, message).await;
        if !visible_text.is_empty() {
            assert!(live.iter().any(|event| event["type"] == "reasoning_status"));
            assert_eq!(tool_results(&live)[0]["tool"], "list_projects");
        }
        let replay = open_response(&context, session_id, &operation, message).await;
        for events in [&live, &replay] {
            assert_eq!(events.last().unwrap()["type"], "run_failed");
            assert_eq!(assistant_text(events), visible_text);
            assert!(!events.iter().any(|event| event["type"] == "tool_proposed"));
            assert!(!json!(events).to_string().contains(CANARY));
        }
        let identity =
            crate::ai_identity::AiResponseIdentity::derive(OperationId::parse(&operation).unwrap());
        let persisted = context
            .state
            .service
            .get_ai_message(identity.assistant_message_id)
            .await
            .unwrap();
        assert_eq!(persisted.status, AiMessageStatus::Failed);
        assert_eq!(persisted.content.text, visible_text);
        assert!(
            !serde_json::to_string(&persisted.content)
                .unwrap()
                .contains(CANARY)
        );
    }
    let (_, continuation) = fixture.await.unwrap();
    assert!(!continuation.contains("synthetic-"));

    let backup_response = context
        .request(
            authenticated(Method::GET, "/api/v1/backup")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(backup_response.status(), StatusCode::OK);
    let backup = response_bytes(backup_response).await;
    let (_, payload) = parse_backup_envelope(&backup).unwrap();
    assert!(
        !payload
            .windows(CANARY.len())
            .any(|window| window == CANARY.as_bytes())
    );
    let sqlite = context.directory.join("reflection-backup.sqlite3");
    fs::write(&sqlite, payload).unwrap();
    let database =
        rusqlite::Connection::open_with_flags(sqlite, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .unwrap();
    let failed_texts: Vec<Option<String>> = database
        .prepare("SELECT json_extract(content_json, '$.text') FROM ai_messages WHERE role='assistant' AND status='failed' ORDER BY sequence")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(failed_texts, [Some("Public ".to_owned()), None]);
    let proposals: i64 = database
        .query_row("SELECT COUNT(*) FROM ai_tool_approvals", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(proposals, 0);
}

#[tokio::test]
async fn gemini_read_batch_continues_and_replays_in_order() {
    let context = TestContext::new();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let session_id = configure_loopback_ai_session(&context, address).await;
    let fixture = tokio::spawn(async move {
        let (socket, _) = listener.accept().await.unwrap();
        let first = fragmented_chat_socket(socket, &[
            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Checking.\"},{\"functionCall\":{\"name\":\"list_projects\",\"args\":{},\"id\":\"native-17\"}},{\"functionCall\":{\"name\":\"list_tags\",\"args\":{}}}]}}]}\n\n",
        ]).await;
        let (socket, _) = listener.accept().await.unwrap();
        let second = fragmented_chat_socket(socket, &[
            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Done.\"}]},\"finishReason\":\"STOP\"}]}\n\n",
        ]).await;
        (first, second)
    });
    let operation = new_id();
    let message = "Read projects and tags";
    let response = crate::ai_chat::run_provider_fixture(
        &context.state,
        AiSessionId::parse(&session_id).unwrap(),
        OperationId::parse(&operation).unwrap(),
        ProviderEndpoint {
            descriptor: descriptor(ProviderPreset::Gemini),
            base_url: format!("http://{address}/v1beta"),
            credential: Some(SecretString::new("gemini-fixture-key")),
        },
        message,
    )
    .await
    .into_response();
    let live = ai_sse_envelopes(&response_bytes(response).await);
    assert_eq!(live.last().unwrap()["type"], "run_completed");
    let (first, second) = fixture.await.unwrap();
    let first: Value = serde_json::from_str(&first).unwrap();
    let second: Value = serde_json::from_str(&second).unwrap();
    let original = first["contents"].as_array().unwrap();
    let followed = second["contents"].as_array().unwrap();
    assert_eq!(&followed[..original.len()], original);
    let [calls, responses] = &followed[original.len()..] else {
        panic!("expected one grouped call and one grouped response");
    };
    assert_eq!(
        *calls,
        json!({"role":"model", "parts":[
            {"text":"Checking."},
            {"functionCall":{"name":"list_projects", "id":"native-17", "args":{}}},
            {"functionCall":{"name":"list_tags", "args":{}}}
        ]})
    );
    let results = tool_results(&live);
    assert_eq!(results.len(), 2);
    assert_eq!(results[0]["tool"], "list_projects");
    assert_eq!(results[1]["tool"], "list_tags");
    assert_eq!(
        *responses,
        json!({"role":"user", "parts":[
            {"functionResponse":{"name":"list_projects", "id":"native-17", "response":results[0]}},
            {"functionResponse":{"name":"list_tags", "response":results[1]}}
        ]})
    );
    let replay = open_response(&context, &session_id, &operation, message).await;
    assert_eq!(replay.last().unwrap()["type"], "run_completed");
    assert_eq!(tool_results(&replay), results);
    assert_eq!(assistant_text(&replay), "Checking.Done.");
}
