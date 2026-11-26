use super::*;
use crate::ai_identity::{AiApprovalDecisionIdentity, AiHttpDecisionIdentity, AiResponseIdentity};
use junban_app::{
    EventCatchUp, ProposeAiApprovalRequest, ReplanPastBlocksAction, SetAiApprovalStatusRequest,
};
use junban_domain::{
    AiApprovalId, AiApprovalStatus, AiMessageContent, AiSessionId, AiToolEventType, TimeBlockId,
    ai_approval_action_hash,
};
use tokio::net::TcpListener;

const REPLAN_TOOL: &str = "timeblocking_replan_day";

async fn get_approval(context: &TestContext, approval_id: &str) -> Value {
    let response = context
        .request(
            authenticated(Method::GET, &format!("/api/v1/ai/approvals/{approval_id}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    json(response).await
}

async fn approve_replan(
    context: &TestContext,
    approval_id: &str,
    action_hash: &str,
    key: &str,
) -> Value {
    let response = mutate_json(
        context,
        Method::POST,
        &format!("/api/v1/ai/approvals/{approval_id}/approve"),
        json!({"action_hash": action_hash}),
        Some(key),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    json(response).await
}

async fn replan_events(context: &TestContext) -> Vec<junban_app::CommittedEvent> {
    let EventCatchUp::Page {
        events,
        has_more: false,
        ..
    } = context.state.service.list_events(0).await.unwrap()
    else {
        panic!("disposable fixture should fit in one event page");
    };
    events
        .into_iter()
        .filter(|event| event.event_type.as_str() == EventType::TIME_BLOCK_REPLANNED)
        .collect()
}

async fn list_time_blocks(context: &TestContext, from: &str, to: &str) -> Value {
    let response = context
        .request(
            authenticated(
                Method::GET,
                &format!("/api/v1/time-blocks?from={from}&to={to}"),
            )
            .body(Body::empty())
            .unwrap(),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    json(response).await
}

fn close_context(mut context: TestContext) {
    let directory = context.directory.clone();
    context.preserve_directory = true;
    drop(context);
    fs::remove_dir_all(directory).unwrap();
}

#[tokio::test]
async fn ai_replan_approval_rejects_stale_targets() {
    assert_live_replan_dispatch(true).await;
}

#[tokio::test]
async fn ai_replan_approval_applies_unchanged_review_once() {
    assert_live_replan_dispatch(false).await;
}

async fn assert_live_replan_dispatch(change_eligibility: bool) {
    let context = TestContext::new();
    let today = jiff::ZonedDateTime::now().date();
    let older = today.checked_sub(2.days()).unwrap().to_string();
    let newer = today.checked_sub(1.day()).unwrap().to_string();
    // Create out of chronological order: the reviewed list follows calendar order.
    let later = create_block(
        &context,
        block_payload("Later", &newer, "09:00:00", "10:00:00"),
    )
    .await;
    let earlier = create_block(
        &context,
        block_payload("Earlier", &older, "09:00:00", "10:00:00"),
    )
    .await;
    let expected = replan_payload(&context, "delete").await;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let session_id = configure_loopback_ai_session(&context, listener.local_addr().unwrap()).await;
    let frame = format!(
        "data: {}\n\n",
        json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":"replan-call",
            "function":{"name":REPLAN_TOOL,"arguments":"{\"action\":\"delete\"}"}}]},
            "finish_reason":"tool_calls"}]})
    );
    let fixture = tokio::spawn(async move {
        fragmented_chat_fixture(listener, &[frame.as_str(), "data: [DONE]\n\n"]).await
    });
    let response = mutate_json(
        &context,
        Method::POST,
        &format!("/api/v1/ai/sessions/{session_id}/responses"),
        json!({"message":"Review the earlier blocks"}),
        None,
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    let mut body = response.into_body();
    let mut received = Vec::new();
    let proposed = tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let frame = body
                .frame()
                .await
                .expect("proposal before stream ends")
                .unwrap();
            if let Ok(data) = frame.into_data() {
                received.extend_from_slice(&data);
            }
            if let Some(event) = ai_sse_envelopes(&received)
                .into_iter()
                .find(|event| event["type"] == "tool_proposed")
            {
                break event["payload"].clone();
            }
        }
    })
    .await
    .unwrap();
    fixture.await.unwrap();
    let approval_id = proposed["approval_id"].as_str().unwrap();
    let hash = proposed["action_hash"].as_str().unwrap();
    let arguments = json!({
        "action": "delete",
        "as_of_date": expected["expected_as_of_date"],
        "candidate_ids": [block_id_from(&earlier), block_id_from(&later)],
    });
    assert_eq!(proposed["arguments"], arguments);
    assert_eq!(
        hash,
        ai_approval_action_hash(REPLAN_TOOL, &arguments.to_string()).unwrap()
    );
    let pending = get_approval(&context, approval_id).await;
    assert_eq!(pending["approval"]["arguments"], arguments);
    assert_eq!(pending["approval"]["action_hash"], hash);

    let added = if change_eligibility {
        Some(
            create_block(
                &context,
                block_payload("Added after review", &newer, "11:00:00", "12:00:00"),
            )
            .await,
        )
    } else {
        None
    };
    let key = OperationId::new().to_string();
    let approved = approve_replan(&context, approval_id, hash, &key).await;
    let result = &approved["result"];
    assert_eq!(approved["approval"]["arguments"], arguments);
    assert_eq!(
        approve_replan(&context, approval_id, hash, &key).await["result"],
        *result
    );
    let remaining = tokio::time::timeout(Duration::from_secs(3), body.collect())
        .await
        .unwrap()
        .unwrap()
        .to_bytes();
    received.extend_from_slice(&remaining);
    let streamed = ai_sse_envelopes(&received);
    let streamed_result = streamed
        .iter()
        .find(|event| event["type"] == "tool_result")
        .unwrap();
    assert_eq!(streamed_result["payload"], *result);

    let listed = list_time_blocks(&context, &older, &newer).await;
    let events = replan_events(&context).await;
    if let Some(added) = added {
        assert_eq!(approved["run"]["state"], "failed");
        assert_eq!(result["outcome"], "error");
        assert_eq!(result["data"]["code"], "stale_replan_preview");
        assert!(result.get("operation_id").is_none());
        assert!(result.get("revision").is_none());
        let blocks = listed["time_blocks"].as_array().unwrap();
        assert_eq!(blocks.len(), 3);
        for (id, date) in [
            (block_id_from(&earlier), &older),
            (block_id_from(&later), &newer),
            (block_id_from(&added), &newer),
        ] {
            let row = blocks.iter().find(|block| block["id"] == id).unwrap();
            assert_eq!(row["date"], date.as_str());
        }
        assert!(events.is_empty());
    } else {
        assert_eq!(approved["run"]["state"], "completed");
        assert_eq!(result["outcome"], "success");
        assert_eq!(
            result["data"]["affected"]["time_block_ids"],
            arguments["candidate_ids"]
        );
        assert_eq!(events.len(), 1);
        assert_eq!(result["revision"], events[0].revision);
        assert_eq!(listed["time_blocks"], json!([]));
    }
    close_context(context);
}

// Seed the exact durable consume cut point without invoking a provider or adding an HTTP bypass.
async fn consume_replan_for_recovery(
    context: &TestContext,
    arguments: String,
    caller_operation: OperationId,
) -> (AiApprovalId, OperationId) {
    let created = mutate_json(
        context,
        Method::POST,
        "/api/v1/ai/sessions",
        json!({"title": "Reopen replan"}),
        None,
    )
    .await;
    assert_eq!(created.status(), StatusCode::CREATED);
    let session =
        AiSessionId::parse(json(created).await["session"]["id"].as_str().unwrap()).unwrap();
    let identity = AiResponseIdentity::derive(OperationId::new());
    seed_ai_response_preflight(context, session, identity, 3).await;
    let round = identity.round(1);
    let mut content = AiMessageContent::text("").unwrap();
    content.tool_name = Some(REPLAN_TOOL.to_owned());
    content.tool_arguments_json = Some(arguments.clone());
    let service = &context.state.service;
    service
        .propose_ai_approval(
            round.propose_operation_id,
            ProposeAiApprovalRequest {
                approval_id: round.approval_id,
                session_id: session,
                turn_id: identity.turn_id,
                run_id: identity.run_id,
                generation: 1,
                tool_name: REPLAN_TOOL.to_owned(),
                arguments_json: arguments,
                assistant_content: content,
            },
        )
        .await
        .unwrap();
    service
        .set_ai_approval_status(
            AiHttpDecisionIdentity::derive(caller_operation).receipt_operation_id,
            SetAiApprovalStatusRequest {
                approval_id: round.approval_id,
                status: AiApprovalStatus::Approved,
                dispatch_operation_id: None,
                assistant_content: None,
            },
        )
        .await
        .unwrap();
    let mut approved_content = service
        .get_ai_message(identity.assistant_message_id)
        .await
        .unwrap()
        .content;
    crate::ai_tool_transcript::push_tool_event(
        &mut approved_content,
        AiToolEventType::ToolApproved,
        json!({"approval_id": round.approval_id.to_string()}),
    )
    .unwrap();
    let dispatch_id = OperationId::new();
    service
        .set_ai_approval_status(
            AiApprovalDecisionIdentity::derive(round.approval_id).consume_operation_id,
            SetAiApprovalStatusRequest {
                approval_id: round.approval_id,
                status: AiApprovalStatus::Consumed,
                dispatch_operation_id: Some(dispatch_id),
                assistant_content: Some(approved_content),
            },
        )
        .await
        .unwrap();
    (round.approval_id, dispatch_id)
}

async fn assert_replan_recovery(legacy: bool, already_committed: bool) {
    let mut context = TestContext::new();
    let today = jiff::ZonedDateTime::now().date();
    let previous = today.checked_sub(2.days()).unwrap().to_string();
    let block = create_block(
        &context,
        block_payload("Recovery block", &previous, "09:00:00", "10:00:00"),
    )
    .await;
    let block_id = block_id_from(&block);
    let arguments = if legacy {
        json!({"action": "delete"})
    } else {
        json!({"action": "delete", "as_of_date": today.to_string(), "candidate_ids": [block_id]})
    };
    let caller_operation = OperationId::new();
    let (approval_id, dispatch_id) =
        consume_replan_for_recovery(&context, arguments.to_string(), caller_operation).await;
    let child_id = crate::ai_tool_executor::derive_child_operation_id(dispatch_id, "mutation", 0);
    let already_committed_revision = if already_committed {
        let mutation = context
            .state
            .service
            .replan_past_blocks(
                child_id,
                ReplanPastBlocksAction::Delete,
                today,
                vec![TimeBlockId::parse(block_id).unwrap()],
            )
            .await
            .unwrap();
        Some(mutation.event.revision)
    } else {
        None
    };
    let directory = context.directory.clone();
    context.preserve_directory = true;
    drop(context);

    let reopened = reopen_test_context(directory);
    reopened.state.recover_ai_dispatches().await.unwrap();
    reopened.state.recover_ai_dispatches().await.unwrap();
    assert_eq!(reopened.state.ai_provider_client_construct_calls(), 0);
    assert!(!reopened.state.ai_runtime().has_runtime());

    let approval_id = approval_id.to_string();
    let view = get_approval(&reopened, &approval_id).await;
    let hash = view["approval"]["action_hash"].as_str().unwrap();
    assert_eq!(view["approval"]["arguments"], arguments);
    let replay = approve_replan(&reopened, &approval_id, hash, &caller_operation.to_string()).await;
    assert_eq!(replay, view);
    let result = &view["result"];
    let events = replan_events(&reopened).await;
    let listed = list_time_blocks(&reopened, &previous, &previous).await;
    if legacy && !already_committed {
        assert_eq!(view["run"]["state"], "failed");
        assert_eq!(result["data"]["code"], "replan_preview_required");
        assert!(result.get("operation_id").is_none());
        assert!(events.is_empty());
        assert_eq!(listed["time_blocks"][0]["id"], block_id);
    } else {
        assert_eq!(view["run"]["state"], "completed");
        assert_eq!(result["outcome"], "success");
        assert_eq!(result["operation_id"], child_id.to_string());
        assert_eq!(
            result["data"]["affected"]["time_block_ids"],
            json!([block_id])
        );
        assert_eq!(events.len(), 1);
        assert_eq!(result["revision"], events[0].revision);
        if let Some(revision) = already_committed_revision {
            assert_eq!(result["revision"], revision);
        }
        assert_eq!(listed["time_blocks"], json!([]));
    }
    close_context(reopened);
}

#[tokio::test]
async fn ai_replan_approval_replays_exactly_once_after_reopen() {
    assert_replan_recovery(false, false).await;
    assert_replan_recovery(false, true).await;
}

#[tokio::test]
async fn ai_replan_legacy_recovery_replays_a_receipt_but_never_starts_an_effect() {
    assert_replan_recovery(true, false).await;
    assert_replan_recovery(true, true).await;
}
