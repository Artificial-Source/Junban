//! Wave 0 provider-contract spike tests against a deterministic loopback mock.

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use junban_ai::{
    ChatMessage, ChatRole, FrameNormalizer, MAX_PROVIDER_RESPONSE_BYTES,
    MAX_PROVIDER_STREAM_FRAME_BYTES, MAX_RETRY_AFTER, ModelId, NormalizedProviderFrame,
    NormalizedStreamEvent, ProviderChatRequest, ProviderEndpoint, ProviderError,
    ProviderHttpFactory, ProviderKind, ProviderPreset, RequestBodyPhase, RetryDecision, RunCancel,
    SecretString, ToolCall, bearer_authorization_header, classify_retry,
    consume_openai_compatible_sse, descriptor, prepare_chat_request, redact_sensitive,
};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;

async fn lm_studio_fixture() -> (TcpListener, ProviderEndpoint) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    let endpoint =
        ProviderEndpoint::resolve(descriptor(ProviderPreset::LmStudio), Some(&base), None).unwrap();
    (listener, endpoint)
}

async fn accept_lm_request(listener: &TcpListener, expected: &str, body: &str) -> TcpStream {
    let (socket, _) = listener.accept().await.unwrap();
    let mut socket = BufReader::new(socket);
    let mut line = String::new();
    socket.read_line(&mut line).await.unwrap();
    assert_eq!(line.trim_end(), format!("{expected} HTTP/1.1"));
    loop {
        line.clear();
        assert_ne!(socket.read_line(&mut line).await.unwrap(), 0);
        if line == "\r\n" {
            break;
        }
    }
    let mut bytes = vec![0; body.len()];
    socket.read_exact(&mut bytes).await.unwrap();
    assert_eq!(bytes, body.as_bytes());
    socket.into_inner()
}

async fn lm_reply(mut socket: TcpStream, status: &str, reply: &str) {
    socket
        .write_all(
            format!(
                "HTTP/1.1 {status}\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{reply}",
                reply.len()
            )
            .as_bytes(),
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn lm_studio_discovery_falls_back_when_native_listing_has_no_usable_models() {
    for (status, native) in [
        ("404 Not Found", ""),
        ("200 OK", r#"{"models":[]}"#),
        (
            "200 OK",
            r#"{"models":[{"key":"embedding","type":"embedding","loaded_instances":[]}]}"#,
        ),
    ] {
        let (listener, endpoint) = lm_studio_fixture().await;
        let fixture = tokio::spawn(async move {
            let socket = accept_lm_request(&listener, "GET /api/v1/models", "").await;
            lm_reply(socket, status, native).await;
            let socket = accept_lm_request(&listener, "GET /v1/models", "").await;
            lm_reply(socket, "200 OK", r#"{"data":[{"id":"chat-local"}]}"#).await;
        });
        let models =
            junban_ai::discover_models(&ProviderHttpFactory::new(), &endpoint, &RunCancel::new())
                .await
                .unwrap();
        assert_eq!(models[0].id.as_str(), "chat-local");
        fixture.await.unwrap();
    }
}

#[tokio::test]
async fn lm_studio_load_waits_up_to_two_minutes_for_confirmation() {
    for seconds in [119, 121] {
        let (listener, endpoint) = lm_studio_fixture().await;
        let fixture = tokio::spawn(async move {
            let socket = accept_lm_request(&listener, "GET /api/v1/models", "").await;
            lm_reply(
                socket,
                "200 OK",
                r#"{"models":[{"key":"large","type":"llm","loaded_instances":[]}]}"#,
            )
            .await;
            let socket = accept_lm_request(
                &listener,
                "POST /api/v1/models/load",
                r#"{"model":"large"}"#,
            )
            .await;
            // Advance only once the load reached the stub, not during connection setup.
            tokio::time::pause();
            tokio::time::advance(Duration::from_secs(seconds)).await;
            tokio::time::resume();
            lm_reply(socket, "200 OK", r#"{"status":"loaded","instance_id":"i"}"#).await;
        });
        let result = junban_ai::ProviderRuntime::new()
            .set_lm_studio_loaded(
                &endpoint,
                &ModelId::new("large").unwrap(),
                true,
                &RunCancel::new(),
            )
            .await;
        if seconds < 120 {
            result.unwrap();
        } else {
            assert_eq!(result, Err(ProviderError::Timeout));
        }
        fixture.await.unwrap();
    }
}

#[tokio::test]
async fn lm_studio_actions_use_installed_key_and_actual_instance_only_on_loopback() {
    let runtime = junban_ai::ProviderRuntime::new();
    let model = ModelId::new("installed/key").unwrap();
    let (listener, endpoint) = lm_studio_fixture().await;
    let mut other = endpoint.clone();
    other.base_url = "https://example.com/v1".into();
    assert!(
        runtime
            .set_lm_studio_loaded(&other, &model, true, &RunCancel::new())
            .await
            .is_err()
    );
    assert!(!runtime.is_client_constructed());
    let fixture = tokio::spawn(async move {
        for (expected, body, reply) in [
            (
                "GET /api/v1/models",
                "",
                r#"{"models":[{"key":"installed/key","type":"llm","loaded_instances":[]}]}"#,
            ),
            (
                "POST /api/v1/models/load",
                r#"{"model":"installed/key"}"#,
                r#"{"status":"loaded","instance_id":"local-2"}"#,
            ),
            (
                "GET /api/v1/models",
                "",
                r#"{"models":[{"key":"installed/key","type":"llm","loaded_instances":[{"id":"local-2"}]}]}"#,
            ),
            (
                "POST /api/v1/models/unload",
                r#"{"instance_id":"local-2"}"#,
                r#"{"instance_id":"local-2"}"#,
            ),
        ] {
            let socket = accept_lm_request(&listener, expected, body).await;
            lm_reply(socket, "200 OK", reply).await;
        }
    });
    for load in [true, false] {
        runtime
            .set_lm_studio_loaded(&endpoint, &model, load, &RunCancel::new())
            .await
            .unwrap();
    }
    fixture.await.unwrap();
}

#[tokio::test]
async fn default_factory_has_zero_client_construction() {
    let factory = ProviderHttpFactory::new();
    assert!(!factory.is_client_constructed());
    assert_eq!(factory.construct_calls(), 0);

    // Constructing the crate surface must not build a client either.
    let _run = RunCancel::new();
    assert!(!factory.is_client_constructed());
}

#[tokio::test]
async fn fragmented_openai_sse_normalizes_across_utf8_and_chunk_boundaries() {
    // "世界" = e4 b8 96 e7 95 8c — deliberately split mid-codepoint across TCP writes.
    let body = b"data: {\"choices\":[{\"delta\":{\"content\":\"Hello \"}}]}\n\n\
data: {\"choices\":[{\"delta\":{\"content\":\"\xe4\xb8\x96\xe7\x95\x8c\"}}]}\n\n\
data: [DONE]\n\n";

    let chunks = split_body_mid_utf8(body);
    let url = spawn_chunked_sse_server(chunks, Duration::from_millis(5)).await;

    let factory = ProviderHttpFactory::new();
    assert!(!factory.is_client_constructed());
    let client = factory.client().expect("lazy client");
    assert!(factory.is_client_constructed());
    assert_eq!(factory.construct_calls(), 1);

    let (header_name, header_value) =
        bearer_authorization_header("test-secret-key-not-for-logs").unwrap();
    assert!(header_value.is_sensitive());

    let run = RunCancel::new();
    let response = client
        .post(format!("{url}/v1/chat/completions"))
        .header(header_name, header_value)
        .header(reqwest::header::ACCEPT, "text/event-stream")
        .body("{}")
        .send()
        .await
        .expect("mock response");

    let events = consume_openai_compatible_sse(response, &run)
        .await
        .expect("normalized stream");

    assert_eq!(
        events,
        vec![
            NormalizedStreamEvent::RunStarted,
            NormalizedStreamEvent::TextDelta {
                text: "Hello ".into()
            },
            NormalizedStreamEvent::TextDelta {
                text: "世界".into()
            },
            NormalizedStreamEvent::Completed,
        ]
    );
}

#[tokio::test]
async fn rejects_malformed_unknown_and_oversized_frames() {
    // Unknown SSE field.
    let url = spawn_chunked_sse_server(vec![b"foo: bar\n\n".to_vec()], Duration::ZERO).await;
    let err = stream_url(&url).await.unwrap_err();
    assert!(
        matches!(err, ProviderError::Stream { .. }),
        "expected stream error, got {err:?}"
    );

    // Unknown JSON frame shape.
    let url =
        spawn_chunked_sse_server(vec![b"data: {\"nope\":true}\n\n".to_vec()], Duration::ZERO).await;
    let err = stream_url(&url).await.unwrap_err();
    assert!(
        matches!(err, ProviderError::Stream { .. }),
        "expected unknown frame rejection, got {err:?}"
    );

    // Oversized single frame.
    let oversized = format!(
        "data: {}\n\n",
        "x".repeat(MAX_PROVIDER_STREAM_FRAME_BYTES + 8)
    );
    let url = spawn_chunked_sse_server(vec![oversized.into_bytes()], Duration::ZERO).await;
    let err = stream_url(&url).await.unwrap_err();
    assert!(
        matches!(
            err,
            ProviderError::BoundExceeded {
                bound: "provider_stream_frame_bytes"
            }
        ),
        "expected frame bound error, got {err:?}"
    );

    // Oversized complete response (many small frames).
    let mut huge = String::new();
    while huge.len() <= MAX_PROVIDER_RESPONSE_BYTES {
        huge.push_str("data: {\"choices\":[{\"delta\":{\"content\":\"aaaaaaaa\"}}]}\n\n");
    }
    let url = spawn_chunked_sse_server(vec![huge.into_bytes()], Duration::ZERO).await;
    let err = stream_url(&url).await.unwrap_err();
    assert!(
        matches!(
            err,
            ProviderError::BoundExceeded {
                bound: "provider_response_bytes"
            }
        ),
        "expected response bound error, got {err:?}"
    );
}

#[tokio::test]
async fn done_terminates_and_timeout_maps_cleanly() {
    let url = spawn_chunked_sse_server(vec![b"data: [DONE]\n\n".to_vec()], Duration::ZERO).await;
    let events = stream_url(&url).await.expect("done stream");
    assert_eq!(events, vec![NormalizedStreamEvent::Completed]);

    // Server accepts then never writes the body.
    let url = spawn_hanging_body_server().await;
    let factory = ProviderHttpFactory::new();
    let client = factory.client().unwrap();
    let run = RunCancel::new();
    let result = tokio::time::timeout(Duration::from_millis(200), async {
        let response = client
            .get(format!("{url}/hang"))
            .timeout(Duration::from_millis(50))
            .send()
            .await
            .map_err(|error| {
                if error.is_timeout() {
                    ProviderError::Timeout
                } else {
                    ProviderError::connect(error.to_string())
                }
            })?;
        consume_openai_compatible_sse(response, &run).await
    })
    .await;

    match result {
        Ok(Err(ProviderError::Timeout)) => {}
        Ok(other) => panic!("expected timeout error, got {other:?}"),
        Err(_) => panic!("test harness timed out waiting for provider timeout"),
    }
}

#[tokio::test]
async fn cancel_stops_stream_before_late_effects() {
    let (gate_tx, gate_rx) = oneshot::channel::<()>();
    let url = spawn_gated_sse_server(gate_rx).await;

    let factory = ProviderHttpFactory::new();
    let client = factory.client().unwrap().clone();
    let run = Arc::new(RunCancel::new());
    let generation = run.generation();

    let run_for_task = Arc::clone(&run);
    let join = tokio::spawn(async move {
        let response = client
            .get(format!("{url}/stream"))
            .send()
            .await
            .expect("headers");
        consume_openai_compatible_sse(response, &run_for_task).await
    });

    // Allow the handler to emit the first event, then cancel before late bytes.
    tokio::time::sleep(Duration::from_millis(30)).await;
    run.cancel();
    let _ = gate_tx.send(());

    let err = join.await.expect("task").expect_err("cancelled");
    assert!(matches!(err, ProviderError::Cancelled));
    assert!(!run.is_live());
    assert!(run.token().is_cancelled());
    // The handle's captured generation is no longer authoritative after revoke.
    assert_eq!(run.generation(), generation);
    assert!(matches!(run.check_live(), Err(ProviderError::Cancelled)));
}

#[tokio::test]
async fn no_retry_after_body_acceptance_and_retry_after_is_capped() {
    let pre_body = ProviderError::http_status(429, Some(120_000));
    assert_eq!(
        classify_retry(RequestBodyPhase::PreBody, &pre_body, 1),
        RetryDecision::RetryAfter(MAX_RETRY_AFTER)
    );

    let after_body = ProviderError::connect("reset after accept");
    assert_eq!(
        classify_retry(RequestBodyPhase::BodyAccepted, &after_body, 1),
        RetryDecision::DoNotRetry
    );

    // End-to-end: once a body chunk is accepted mid-stream, classify as non-retryable.
    let url = spawn_chunked_sse_server(
        vec![
            b"data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n".to_vec(),
            // Malformed trailing frame after body acceptance.
            b"data: {\"nope\":true}\n\n".to_vec(),
        ],
        Duration::from_millis(5),
    )
    .await;
    let err = stream_url(&url).await.unwrap_err();
    assert_eq!(
        classify_retry(RequestBodyPhase::BodyAccepted, &err, 1),
        RetryDecision::DoNotRetry
    );
}

#[tokio::test]
async fn sensitive_error_redaction_strips_secrets() {
    let message =
        "upstream 401 for Authorization Bearer sk-live-super-secret and api_key=abcdEFGH1234";
    let error = ProviderError::connect(message);
    let display = error.to_string();
    let debug = format!("{error:?}");
    assert!(!display.contains("sk-live-super-secret"));
    assert!(!debug.contains("sk-live-super-secret"));
    assert!(!display.contains("abcdEFGH1234"));
    assert!(!debug.contains("abcdEFGH1234"));
    assert!(redact_sensitive(message).contains("[REDACTED]"));

    let (_name, value) = bearer_authorization_header("sk-live-super-secret").unwrap();
    assert!(value.is_sensitive());
    assert!(!format!("{value:?}").contains("sk-live-super-secret"));
}

#[test]
fn gemini_continuation_preserves_names_and_optional_ids() {
    let endpoint = ProviderEndpoint::resolve(
        descriptor(ProviderPreset::Gemini),
        None,
        Some(SecretString::new("fixture-key")),
    )
    .unwrap();
    let mut request = ProviderChatRequest {
        model: ModelId::new("gemini-fixture").unwrap(),
        messages: vec![ChatMessage::user("Read two things.")],
        tools: Vec::new(),
        max_output_tokens: None,
    };
    let first = prepare_chat_request(&endpoint, &request).unwrap();
    assert_eq!(
        first.body["contents"],
        serde_json::json!([
            {"role": "user", "parts": [{"text": "Read two things."}]}
        ])
    );

    let mut normalizer = FrameNormalizer::new(ProviderKind::GeminiGenerateContent);
    let NormalizedProviderFrame::Events(events) = normalizer
        .push_data(
            r#"{"candidates":[{"content":{"parts":[
            {"functionCall":{"id":"native-41","name":"list_projects","args":{}}},
            {"functionCall":{"name":"list_tags","args":{}}}
        ]}}]}"#,
        )
        .unwrap()
    else {
        panic!("expected tool proposals");
    };
    let mut calls = Vec::new();
    let mut responses = Vec::new();
    for event in events {
        if let NormalizedStreamEvent::ToolProposed {
            call_id,
            provider_call_id,
            name,
            arguments,
        } = event
        {
            let response = serde_json::json!({"tool": name}).to_string();
            responses.push(ChatMessage::tool_result(call_id.clone(), response));
            calls.push(ToolCall {
                call_id,
                provider_call_id,
                name,
                arguments,
            });
        }
    }
    request.messages.push(ChatMessage {
        role: ChatRole::Assistant,
        content: String::new(),
        tool_call_id: None,
        tool_calls: calls,
    });
    request.messages.extend(responses);
    let follow_up = prepare_chat_request(&endpoint, &request).unwrap();
    assert_eq!(
        &follow_up.body["contents"].as_array().unwrap()[1..],
        &[
            serde_json::json!({"role":"model","parts":[
                {"functionCall":{"id":"native-41","name":"list_projects","args":{}}},
                {"functionCall":{"name":"list_tags","args":{}}}
            ]}),
            serde_json::json!({"role":"user","parts":[
                {"functionResponse":{"id":"native-41","name":"list_projects","response":{"tool":"list_projects"}}},
                {"functionResponse":{"name":"list_tags","response":{"tool":"list_tags"}}}
            ]}),
        ]
    );
}

async fn stream_url(url: &str) -> Result<Vec<NormalizedStreamEvent>, ProviderError> {
    let factory = ProviderHttpFactory::new();
    let client = factory.client()?;
    let run = RunCancel::new();
    let response = client
        .get(format!("{url}/v1/chat/completions"))
        .send()
        .await
        .map_err(|error| ProviderError::connect(error.to_string()))?;
    consume_openai_compatible_sse(response, &run).await
}

fn split_body_mid_utf8(body: &[u8]) -> Vec<Vec<u8>> {
    // Fixed awkward splits including mid-multibyte boundaries.
    let mut chunks = Vec::new();
    let mut index = 0;
    let pattern = [1usize, 2, 3, 5, 8, 13, 21, 34, 55];
    let mut step = 0;
    while index < body.len() {
        let width = pattern[step % pattern.len()].min(body.len() - index);
        chunks.push(body[index..index + width].to_vec());
        index += width;
        step += 1;
    }
    chunks
}

async fn spawn_chunked_sse_server(chunks: Vec<Vec<u8>>, delay: Duration) -> String {
    let listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
        .await
        .expect("bind");
    let addr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.expect("accept");
        let mut buf = vec![0u8; 4096];
        let _ = socket.read(&mut buf).await;
        let header =
            b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n";
        if socket.write_all(header).await.is_err() {
            return;
        }
        for chunk in chunks {
            if !delay.is_zero() {
                tokio::time::sleep(delay).await;
            }
            if socket.write_all(&chunk).await.is_err() {
                return;
            }
            let _ = socket.flush().await;
        }
    });
    format!("http://{addr}")
}

async fn spawn_hanging_body_server() -> String {
    let listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
        .await
        .expect("bind");
    let addr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.expect("accept");
        let mut buf = vec![0u8; 4096];
        let _ = socket.read(&mut buf).await;
        let header = b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n";
        let _ = socket.write_all(header).await;
        // Never write body chunks; hold the connection until client times out.
        tokio::time::sleep(Duration::from_secs(5)).await;
    });
    format!("http://{addr}")
}

async fn spawn_gated_sse_server(gate: oneshot::Receiver<()>) -> String {
    let listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
        .await
        .expect("bind");
    let addr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.expect("accept");
        let mut buf = vec![0u8; 4096];
        let _ = socket.read(&mut buf).await;
        let header =
            b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n";
        if socket.write_all(header).await.is_err() {
            return;
        }
        let first = b"data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n";
        if socket.write_all(first).await.is_err() {
            return;
        }
        let _ = socket.flush().await;
        let _ = gate.await;
        // Late effect that must not be applied after cancel.
        let late = b"data: {\"choices\":[{\"delta\":{\"content\":\"LATE\"}}]}\n\ndata: [DONE]\n\n";
        let _ = socket.write_all(late).await;
    });
    format!("http://{addr}")
}
