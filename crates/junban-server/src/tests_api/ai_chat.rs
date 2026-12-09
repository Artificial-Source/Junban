//! Loopback AI provider fixtures shared by the HTTP tests.

use std::net::SocketAddr;

use axum::{
    body::Body,
    http::{Method, StatusCode, header},
};
use jiff::Timestamp;
use serde_json::Value;

use super::{
    TestContext, authenticated, create_task_payload, default_voice_config, json, operation_header,
};

pub(super) async fn configure_loopback_ai_session(
    context: &TestContext,
    address: SocketAddr,
) -> String {
    let config = json!({
        "ai": {
            "enabled": true,
            "provider": "ollama",
            "model": "fixture-model",
            "base_url": format!("http://{address}/v1"),
            "custom_instructions": "Answer briefly.",
            "daily_briefing_enabled": false,
            "default_energy": null,
            "auto_send": false,
            "smart_endpoint": false
        },
        "voice": default_voice_config()
    });
    let configured = context
        .request(
            operation_header(authenticated(Method::PUT, "/api/v1/ai/config"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(config.to_string()))
                .unwrap(),
        )
        .await;
    assert_eq!(configured.status(), StatusCode::OK);
    let created = context
        .request(
            operation_header(authenticated(Method::POST, "/api/v1/ai/sessions"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"title":"Chat fixture"}).to_string()))
                .unwrap(),
        )
        .await;
    assert_eq!(created.status(), StatusCode::CREATED);
    json(created).await["session"]["id"]
        .as_str()
        .unwrap()
        .to_owned()
}

pub(super) async fn seed_ai_response_preflight(
    context: &TestContext,
    session_id: junban_domain::AiSessionId,
    identity: crate::ai_identity::AiResponseIdentity,
    stage: u8,
) {
    context
        .state
        .service
        .upsert_ai_message(
            identity.user_message_operation_id,
            junban_app::UpsertAiMessageRequest {
                message_id: identity.user_message_id,
                session_id,
                turn_id: identity.turn_id,
                role: junban_domain::AiMessageRole::User,
                status: junban_domain::AiMessageStatus::Completed,
                content: junban_domain::AiMessageContent::text("Recover me").unwrap(),
            },
        )
        .await
        .unwrap();
    if stage >= 2 {
        context
            .state
            .service
            .upsert_ai_message(
                identity.assistant_start_operation_id,
                junban_app::UpsertAiMessageRequest {
                    message_id: identity.assistant_message_id,
                    session_id,
                    turn_id: identity.turn_id,
                    role: junban_domain::AiMessageRole::Assistant,
                    status: junban_domain::AiMessageStatus::Streaming,
                    content: junban_domain::AiMessageContent::text("").unwrap(),
                },
            )
            .await
            .unwrap();
    }
    if stage >= 3 {
        let now = Timestamp::now();
        context
            .state
            .service
            .upsert_ai_run_state(
                identity.running_run_operation_id,
                junban_app::UpsertAiRunStateRequest {
                    state: junban_domain::AiRunState {
                        run_id: identity.run_id,
                        session_id,
                        turn_id: identity.turn_id,
                        assistant_message_id: identity.assistant_message_id,
                        generation: 1,
                        state: junban_domain::AiRunPhase::Running,
                        approval_id: None,
                        created_at: now,
                        updated_at: now,
                    },
                },
            )
            .await
            .unwrap();
    }
}

pub(super) async fn fragmented_chat_fixture(
    listener: tokio::net::TcpListener,
    chunks: &[&str],
) -> String {
    let (socket, _) = listener.accept().await.unwrap();
    fragmented_chat_socket(socket, chunks).await
}

pub(super) async fn fragmented_chat_socket(
    mut socket: tokio::net::TcpStream,
    chunks: &[&str],
) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let mut request = Vec::new();
    let header_end = loop {
        let mut bytes = [0_u8; 1024];
        let read = socket.read(&mut bytes).await.unwrap();
        assert_ne!(read, 0, "provider request ended before headers");
        request.extend_from_slice(&bytes[..read]);
        if let Some(index) = request.windows(4).position(|window| window == b"\r\n\r\n") {
            break index + 4;
        }
    };
    let headers = String::from_utf8_lossy(&request[..header_end]);
    let content_length = headers
        .lines()
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            name.eq_ignore_ascii_case("content-length")
                .then(|| value.trim().parse::<usize>().unwrap())
        })
        .unwrap();
    while request.len() < header_end + content_length {
        let mut bytes = [0_u8; 1024];
        let read = socket.read(&mut bytes).await.unwrap();
        assert_ne!(read, 0, "provider request ended before body");
        request.extend_from_slice(&bytes[..read]);
    }

    let body = chunks.concat();
    let response_headers = format!(
        "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
        body.len()
    );
    socket.write_all(response_headers.as_bytes()).await.unwrap();
    'chunks: for chunk in chunks {
        for fragment in chunk.as_bytes().chunks(3) {
            if socket.write_all(fragment).await.is_err() {
                break 'chunks;
            }
            tokio::task::yield_now().await;
        }
    }
    let _ = socket.shutdown().await;
    String::from_utf8(request[header_end..header_end + content_length].to_vec()).unwrap()
}

pub(super) fn ai_sse_envelopes(bytes: &[u8]) -> Vec<Value> {
    String::from_utf8_lossy(bytes)
        .lines()
        .filter_map(|line| line.strip_prefix("data: "))
        .map(|data| serde_json::from_str(data).unwrap())
        .collect()
}

pub(super) async fn exact_auto_schedule_apply_fixture(context: &TestContext) -> (String, String) {
    let settings = context.state.service.get_settings().await.unwrap();
    let date = jiff::ZonedDateTime::now().date().to_string();
    create_task_payload(
        context,
        json!({
            "title": "Auto-schedule fixture",
            "due_date": date,
            "estimated_minutes": 30,
        }),
    )
    .await;
    let (preview_action, _) = crate::ai_tool_registry::validate_tool_call(
        "auto_schedule_day",
        &json!({"date": date}).to_string(),
    )
    .unwrap();
    let execution_context = crate::ai_tool_executor::ToolExecContext::with_confirmed_settings(
        jiff::ZonedDateTime::now(),
        &settings,
    );
    let preview = crate::ai_tool_executor::execute_tool(
        &context.state.service,
        &preview_action,
        &execution_context,
        None,
    )
    .await;
    assert_eq!(
        preview.outcome,
        crate::ai_tool_registry::ToolOutcome::Success
    );
    assert_eq!(preview.data["preview_only"], true);
    assert_eq!(preview.data["apply_supported"], true);
    assert!(
        !preview.data["proposed_blocks"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let apply = json!({
        "date": preview.data["date"].clone(),
        "blocks": preview.data["proposed_blocks"].clone(),
    });
    let (_, canonical_apply) =
        crate::ai_tool_registry::validate_tool_call("apply_auto_schedule_day", &apply.to_string())
            .unwrap();
    (date, canonical_apply)
}

pub(super) fn provider_tool_frame(call_id: &str, name: &str, canonical_arguments: &str) -> String {
    format!(
        "data: {}\n\n",
        json!({
            "choices": [{
                "delta": {
                    "tool_calls": [{
                        "index": 0,
                        "id": call_id,
                        "function": {
                            "name": name,
                            "arguments": canonical_arguments,
                        },
                    }],
                },
                "finish_reason": "tool_calls",
            }],
        })
    )
}

pub(super) async fn blocking_chat_fixture(
    listener: tokio::net::TcpListener,
    ready: tokio::sync::oneshot::Sender<()>,
    release: tokio::sync::oneshot::Receiver<()>,
) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let (mut socket, _) = listener.accept().await.unwrap();
    let mut request = Vec::new();
    loop {
        let mut bytes = [0_u8; 1024];
        let read = socket.read(&mut bytes).await.unwrap();
        assert_ne!(read, 0);
        request.extend_from_slice(&bytes[..read]);
        if request.windows(4).any(|window| window == b"\r\n\r\n") {
            break;
        }
    }
    socket
        .write_all(b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n")
        .await
        .unwrap();
    socket.flush().await.unwrap();
    ready.send(()).unwrap();
    let _ = release.await;
}
