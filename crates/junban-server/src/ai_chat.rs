//! Authenticated POST-response SSE chat orchestration.

use std::{
    convert::Infallible,
    pin::Pin,
    sync::{Arc, Mutex},
    task::{Context, Poll},
    time::Duration,
};

use axum::response::sse::{Event as SseEvent, KeepAlive, KeepAliveStream, Sse};
use futures_core::Stream;
use jiff::Timestamp;
use junban_ai::{
    ChatMessage, ChatRole, ModelId, NormalizedStreamEvent, ProviderChatRequest, ProviderEndpoint,
    ProviderError, ProviderKind, SecretString, ToolCall, descriptor,
};
use junban_app::{
    AppError, CancelAiResponseRequest, FinishAiResponseRequest, PreparedAiResponse,
    ProposeAiApprovalRequest, UpsertAiMessageRequest, UpsertAiRunStateRequest,
};
use junban_domain::{
    AI_ASSISTANT_TEXT_BYTES_MAX, AiMessage, AiMessageContent, AiMessageRole, AiMessageStatus,
    AiRunId, AiRunPhase, AiRunState, AiSessionId, AiSessionStatus, AiToolEvent, AiToolEventType,
    OperationId, TaskId,
};
use serde::Serialize;
use serde_json::{Value, json};
use tokio::sync::mpsc;
use utoipa::ToSchema;

use crate::{
    AiRunGuard, AiRuntimeSupervisor, AiTerminalOutcome, RequestId, ServerState,
    ai_context::{
        AiContextError, AiContextMetadata, assemble_context, assemble_daily_briefing_context,
        load_context_memories, load_recent_messages,
    },
    ai_identity::AiResponseIdentity,
    ai_tool_executor::{ToolExecContext, execute_tool},
    ai_tool_registry::{
        ToolEffect, ToolResultEnvelope, ValidatedToolAction, tool_specs, validate_tool_call,
    },
    ai_tool_transcript::bound_chat_read_result,
    error::{ApiError, validation_error},
    routes_ai::CreateAiResponseRequest,
    sse::{ChannelStream, SseConnectionPermit, StreamAuthority},
};

pub const AI_RESPONSE_CHANNEL_CAPACITY: usize = 64;
pub(crate) const RUN_GENERATION: u64 = 1;
const STATIC_FAILED_CODE: &str = "ai_run_failed";
const MAX_PROVIDER_ROUNDS: u8 = 8;
const MAX_GEMINI_CALLS_PER_ROUND: usize = 8;
const MAX_PROVIDER_CALL_ID_BYTES: usize = 256;
const AUTO_SCHEDULE_PREVIEW_TOOL: &str = "auto_schedule_day";
const AUTO_SCHEDULE_APPLY_TOOL: &str = "apply_auto_schedule_day";
const PREVIEW_REQUIRED_CODE: &str = "preview_required";
const PREVIEW_REQUIRED_MESSAGE: &str = "call auto_schedule_day immediately before apply_auto_schedule_day with the exact returned date and proposed_blocks";

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct AiRunSseEnvelope {
    pub version: u8,
    #[schema(value_type = String, format = Uuid)]
    pub run_id: String,
    pub generation: u64,
    pub sequence: u64,
    #[serde(rename = "type")]
    pub event_type: AiRunEventType,
    pub payload: Value,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AiRunEventType {
    RunStarted,
    TextDelta,
    ReasoningStatus,
    Usage,
    ToolProposed,
    ToolApproved,
    ToolRejected,
    ToolResult,
    RunCompleted,
    RunCancelled,
    RunFailed,
}

pub type AiSse = Sse<KeepAliveStream<AiResponseStream>>;

pub(crate) struct AiStreamPermit {
    connection: SseConnectionPermit,
    authority: StreamAuthority,
}

impl AiStreamPermit {
    pub(crate) async fn acquire(
        state: &ServerState,
        request_id: &RequestId,
        authority: StreamAuthority,
    ) -> Result<(Self, tokio::sync::OwnedMutexGuard<()>), ApiError> {
        let connection = crate::routes::stream_permit(state, request_id)?;
        let serial = authority
            .until_cancelled(Arc::clone(&state.ai_reconfigure).lock_owned())
            .await
            .ok_or_else(|| crate::routes::stream_ended(request_id))?;
        Ok((
            Self {
                connection,
                authority,
            },
            serial,
        ))
    }

    fn channel(&self) -> (AiOutput, mpsc::Receiver<Result<SseEvent, Infallible>>) {
        let (queue, receiver) = mpsc::channel(AI_RESPONSE_CHANNEL_CAPACITY);
        (
            AiOutput {
                queue,
                authority: self.authority.clone(),
            },
            receiver,
        )
    }

    fn response(
        self,
        receiver: mpsc::Receiver<Result<SseEvent, Infallible>>,
        cancel: Option<(Arc<AiRuntimeSupervisor>, AiRunId)>,
    ) -> AiSse {
        Sse::new(AiResponseStream {
            events: self.authority.bind(receiver, self.connection),
            cancel,
        })
        .keep_alive(chat_keep_alive())
    }
}

struct AiOutput {
    queue: mpsc::Sender<Result<SseEvent, Infallible>>,
    authority: StreamAuthority,
}

pub struct AiResponseStream {
    events: ChannelStream,
    cancel: Option<(Arc<AiRuntimeSupervisor>, AiRunId)>,
}

impl Stream for AiResponseStream {
    type Item = Result<SseEvent, Infallible>;

    fn poll_next(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        Pin::new(&mut self.events).poll_next(context)
    }
}

impl Drop for AiResponseStream {
    fn drop(&mut self) {
        if let Some((runtime, run_id)) = self.cancel.take() {
            let _ = runtime.cancel_run(run_id);
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) enum PreparedPrompt<'a> {
    User {
        message: &'a str,
        focused_task_id: Option<TaskId>,
    },
    DailyBriefing {
        briefing_date: &'a str,
    },
}

pub(crate) struct PreparedProviderResponse {
    endpoint: ProviderEndpoint,
    request: ProviderChatRequest,
    metadata: AiContextMetadata,
}

pub(crate) async fn preflight_prepared_response(
    state: &ServerState,
    request_id: &RequestId,
    session_id: AiSessionId,
    history: &[AiMessage],
    prompt: PreparedPrompt<'_>,
) -> Result<PreparedProviderResponse, ApiError> {
    let session = state
        .service
        .get_ai_session(session_id)
        .await
        .map_err(|error| ApiError::from_app(error, request_id))?;
    if session.status != AiSessionStatus::Active {
        return Err(ApiError::new(
            axum::http::StatusCode::CONFLICT,
            "ai_session_inactive",
            "AI session is not active",
            false,
            request_id,
        ));
    }
    let settings = state
        .service
        .get_settings()
        .await
        .map_err(|error| ApiError::from_app(error, request_id))?;
    let ai = settings.ai;
    if !ai.enabled {
        return Err(config_error(
            "confirmed AI configuration is disabled",
            request_id,
        ));
    }
    if matches!(prompt, PreparedPrompt::DailyBriefing { .. }) && !ai.daily_briefing_enabled {
        return Err(config_error(
            "confirmed daily briefing configuration is disabled",
            request_id,
        ));
    }
    let provider = ai
        .provider
        .ok_or_else(|| config_error("confirmed AI provider is unavailable", request_id))?;
    let model = ai
        .model
        .as_ref()
        .ok_or_else(|| config_error("confirmed AI model is unavailable", request_id))?;
    let base_url = ai
        .base_url
        .as_ref()
        .ok_or_else(|| config_error("confirmed AI base URL is unavailable", request_id))?;
    let memories = load_context_memories(&state.service, session_id)
        .await
        .map_err(|error| ApiError::from_app(error, request_id))?;
    let context = match prompt {
        PreparedPrompt::User {
            message,
            focused_task_id,
        } => {
            validate_user_message(message, request_id)?;
            let focused_task = match focused_task_id {
                Some(task_id) => Some(
                    state
                        .service
                        .get_task(task_id)
                        .await
                        .map_err(|error| ApiError::from_app(error, request_id))?,
                ),
                None => None,
            };
            let workspace =
                crate::ai_context::workspace_context(&state.service, focused_task.as_ref())
                    .await
                    .map_err(|error| ApiError::from_app(error, request_id))?;
            assemble_context(
                ai.custom_instructions.as_str(),
                &memories,
                focused_task.as_ref(),
                Some(workspace),
                history,
                message,
            )
        }
        PreparedPrompt::DailyBriefing { briefing_date } => assemble_daily_briefing_context(
            ai.custom_instructions.as_str(),
            &memories,
            history,
            briefing_date,
            ai.default_energy,
        ),
    }
    .map_err(|error| context_error(error, request_id))?;
    let credential = match ai.credential_id {
        Some(id) => Some(state.service.resolve_ai_secret(id).await.map_err(
            |error| match error {
                AppError::NotFound => {
                    config_error("confirmed AI credential is unavailable", request_id)
                }
                other => ApiError::from_app(other, request_id),
            },
        )?),
        None => None,
    };
    let endpoint = ProviderEndpoint::resolve(
        descriptor(provider),
        Some(base_url.as_str()),
        credential
            .as_ref()
            .map(|secret| SecretString::new(secret.expose())),
    )
    .map_err(|_| config_error("confirmed AI endpoint is invalid", request_id))?;
    let request = ProviderChatRequest {
        model: ModelId::new(model.as_str())
            .map_err(|_| config_error("confirmed AI model is invalid", request_id))?,
        messages: context.messages,
        tools: tool_specs().to_vec(),
        max_output_tokens: None,
    };
    request
        .validate_bounds()
        .map_err(|_| config_error("assembled AI request is invalid", request_id))?;
    Ok(PreparedProviderResponse {
        endpoint,
        request,
        metadata: context.metadata,
    })
}

pub(crate) async fn start_prepared_response<F>(
    state: ServerState,
    request_id: RequestId,
    identity: AiResponseIdentity,
    permit: AiStreamPermit,
    serial: tokio::sync::OwnedMutexGuard<()>,
    prepared_provider: PreparedProviderResponse,
    prepare: F,
) -> Result<AiSse, ApiError>
where
    F: std::future::Future<Output = Result<PreparedAiResponse, AppError>> + Send + 'static,
{
    let (sender, receiver) = permit.channel();
    let (ready_sender, ready_receiver) = tokio::sync::oneshot::channel();
    let setup_state = state.clone();
    let setup_request_id = request_id.clone();
    tokio::spawn(async move {
        #[cfg(test)]
        setup_state
            .test_hooks
            .ai_response_setup
            .pause(crate::AiResponseSetupStage::BeforeCommit)
            .await;
        let prepared = match prepare.await {
            Ok(prepared) => prepared,
            Err(error) => {
                let _ = ready_sender.send(Err(ApiError::from_app(error, &setup_request_id)));
                return;
            }
        };
        if prepared.assistant_message.id != identity.assistant_message_id
            || prepared.assistant_message.session_id != prepared.run.session_id
            || prepared.assistant_message.turn_id != identity.turn_id
            || prepared.assistant_message.status != AiMessageStatus::Streaming
            || prepared.run.run_id != identity.run_id
            || prepared.run.assistant_message_id != identity.assistant_message_id
            || prepared.run.turn_id != identity.turn_id
            || prepared.run.generation != RUN_GENERATION
            || prepared.run.state != AiRunPhase::Running
        {
            let _ = ready_sender.send(Err(response_state_conflict(&setup_request_id)));
            return;
        }
        let running = prepared.run;
        #[cfg(test)]
        setup_state
            .test_hooks
            .ai_response_setup
            .pause(crate::AiResponseSetupStage::AfterCommit)
            .await;
        let guard = match setup_state
            .ai_runtime()
            .admit_run(identity.run_id, RUN_GENERATION)
        {
            Ok(guard) => guard,
            Err(_) => {
                let result = finish_response(
                    &setup_state.service,
                    identity,
                    identity.finish_operation_id,
                    &running,
                    AiRunPhase::Failed,
                    prepared.assistant_message.content,
                )
                .await;
                let _ = ready_sender.send(match result {
                    Ok(_) => Ok(permit),
                    Err(error) => Err(ApiError::from_app(error, &setup_request_id)),
                });
                drop(serial);
                let mut sequence = 0;
                let _ = send_envelope(
                    &sender,
                    envelope(
                        identity.run_id,
                        1,
                        AiRunEventType::RunStarted,
                        json!({"replay": true}),
                    ),
                )
                .await;
                sequence += 1;
                send_static_failed(
                    &sender,
                    identity.run_id,
                    &mut sequence,
                    Some(identity.assistant_message_id),
                )
                .await;
                return;
            }
        };
        #[cfg(test)]
        setup_state
            .test_hooks
            .ai_response_setup
            .pause(crate::AiResponseSetupStage::AfterAdmission)
            .await;
        let _ = ready_sender.send(Ok(permit));
        drop(serial);
        orchestrate(
            DurableRun {
                service: setup_state.service.clone(),
                identity,
                running,
            },
            guard,
            prepared_provider,
            Arc::clone(setup_state.ai_runtime()),
            sender,
        )
        .await;
    });

    let permit = ready_receiver.await.map_err(|_| {
        ApiError::new(
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            "ai_setup_unavailable",
            "AI response setup is unavailable",
            true,
            &request_id,
        )
    })??;
    Ok(permit.response(
        receiver,
        Some((Arc::clone(state.ai_runtime()), identity.run_id)),
    ))
}

pub(crate) async fn start_response(
    state: ServerState,
    request_id: &RequestId,
    session_id: AiSessionId,
    operation_id: OperationId,
    body: CreateAiResponseRequest,
    permit: AiStreamPermit,
    serial: tokio::sync::OwnedMutexGuard<()>,
) -> Result<AiSse, ApiError> {
    validate_user_message(&body.message, request_id)?;
    let focused_task_id = body
        .focused_task_id
        .as_deref()
        .map(TaskId::parse)
        .transpose()
        .map_err(|error| validation_error(error, request_id))?;
    let identity = AiResponseIdentity::derive(operation_id);
    state
        .service
        .ensure_ai_response_current(identity.run_id)
        .await
        .map_err(|error| ApiError::from_app(error, request_id))?;

    match state.service.get_ai_run_state(identity.run_id).await {
        Ok(run) => {
            verify_user_receipt(
                &state,
                identity,
                session_id,
                &body.message,
                focused_task_id,
                request_id,
            )
            .await?;
            validate_run_identity(&run, identity, session_id, request_id)?;
            if !run.state.is_terminal() {
                if state
                    .ai_runtime()
                    .is_active_generation(identity.run_id, RUN_GENERATION)
                {
                    return Err(active_duplicate(request_id));
                }
                let run = reconcile_inactive_response(&state, identity, &run)
                    .await
                    .map_err(|error| ApiError::from_app(error, request_id))?;
                return replay_response(&state, identity, run, permit, serial, request_id).await;
            }
            return replay_response(&state, identity, run, permit, serial, request_id).await;
        }
        Err(AppError::NotFound) => {}
        Err(error) => return Err(ApiError::from_app(error, request_id)),
    }

    // A prior request may have stopped after the user or assistant-start receipt
    // but before creating its run row. Verify the exact user receipt, complete the
    // deterministic preflight, and reconcile without provider admission or egress.
    match state.service.get_ai_message(identity.user_message_id).await {
        Ok(_) => {
            verify_user_receipt(
                &state,
                identity,
                session_id,
                &body.message,
                focused_task_id,
                request_id,
            )
            .await?;
            persist_assistant_placeholder(&state, identity, session_id)
                .await
                .map_err(|error| ApiError::from_app(error, request_id))?;
            let running = persist_running(&state, identity, session_id)
                .await
                .map_err(|error| ApiError::from_app(error, request_id))?;
            let run = reconcile_inactive_response(&state, identity, &running)
                .await
                .map_err(|error| ApiError::from_app(error, request_id))?;
            return replay_response(&state, identity, run, permit, serial, request_id).await;
        }
        Err(AppError::NotFound) => {}
        Err(error) => return Err(ApiError::from_app(error, request_id)),
    }

    let history = load_recent_messages(&state.service, session_id)
        .await
        .map_err(|error| ApiError::from_app(error, request_id))?;
    let provider = preflight_prepared_response(
        &state,
        request_id,
        session_id,
        &history,
        PreparedPrompt::User {
            message: &body.message,
            focused_task_id,
        },
    )
    .await?;

    persist_user(&state, identity, session_id, &body.message, focused_task_id)
        .await
        .map_err(|error| ApiError::from_app(error, request_id))?;
    persist_assistant_placeholder(&state, identity, session_id)
        .await
        .map_err(|error| ApiError::from_app(error, request_id))?;
    let running = persist_running(&state, identity, session_id)
        .await
        .map_err(|error| ApiError::from_app(error, request_id))?;

    let guard = match state
        .ai_runtime()
        .admit_run(identity.run_id, RUN_GENERATION)
    {
        Ok(guard) => guard,
        Err(_) => {
            finish_response(
                &state.service,
                identity,
                identity.finish_operation_id,
                &running,
                AiRunPhase::Failed,
                AiMessageContent::text("").expect("empty assistant content is valid"),
            )
            .await
            .map_err(|error| ApiError::from_app(error, request_id))?;
            let run = state
                .service
                .get_ai_run_state(identity.run_id)
                .await
                .map_err(|error| ApiError::from_app(error, request_id))?;
            return replay_response(&state, identity, run, permit, serial, request_id).await;
        }
    };
    let (sender, receiver) = permit.channel();
    let runtime = Arc::clone(state.ai_runtime());
    let cancel = Some((Arc::clone(&runtime), identity.run_id));
    let durable = DurableRun {
        service: state.service.clone(),
        identity,
        running,
    };
    // Generation cannot start until the full preflight/persistence/admission
    // sequence releases the same permit used by AI reconfiguration.
    drop(serial);
    tokio::spawn(orchestrate(durable, guard, provider, runtime, sender));

    Ok(permit.response(receiver, cancel))
}

async fn verify_user_receipt(
    state: &ServerState,
    identity: AiResponseIdentity,
    session_id: AiSessionId,
    message: &str,
    focused_task_id: Option<TaskId>,
    request_id: &RequestId,
) -> Result<(), ApiError> {
    persist_user(state, identity, session_id, message, focused_task_id)
        .await
        .map(|_| ())
        .map_err(|error| ApiError::from_app(error, request_id))
}

async fn persist_user(
    state: &ServerState,
    identity: AiResponseIdentity,
    session_id: AiSessionId,
    message: &str,
    focused_task_id: Option<TaskId>,
) -> Result<junban_app::CommittedMutation, AppError> {
    let mut content = AiMessageContent::text(message.to_owned())?;
    content.focused_task_id = focused_task_id;
    state
        .service
        .upsert_ai_message(
            identity.user_message_operation_id,
            UpsertAiMessageRequest {
                message_id: identity.user_message_id,
                session_id,
                turn_id: identity.turn_id,
                role: AiMessageRole::User,
                status: AiMessageStatus::Completed,
                content,
            },
        )
        .await
}

async fn persist_assistant_placeholder(
    state: &ServerState,
    identity: AiResponseIdentity,
    session_id: AiSessionId,
) -> Result<junban_app::CommittedMutation, AppError> {
    state
        .service
        .upsert_ai_message(
            identity.assistant_start_operation_id,
            UpsertAiMessageRequest {
                message_id: identity.assistant_message_id,
                session_id,
                turn_id: identity.turn_id,
                role: AiMessageRole::Assistant,
                status: AiMessageStatus::Streaming,
                content: AiMessageContent::text("")?,
            },
        )
        .await
}

async fn persist_running(
    state: &ServerState,
    identity: AiResponseIdentity,
    session_id: AiSessionId,
) -> Result<AiRunState, AppError> {
    let now = Timestamp::now();
    let running = AiRunState {
        run_id: identity.run_id,
        session_id,
        turn_id: identity.turn_id,
        assistant_message_id: identity.assistant_message_id,
        generation: RUN_GENERATION,
        state: AiRunPhase::Running,
        approval_id: None,
        created_at: now,
        updated_at: now,
    };
    state
        .service
        .upsert_ai_run_state(
            identity.running_run_operation_id,
            UpsertAiRunStateRequest {
                state: running.clone(),
            },
        )
        .await?;
    Ok(running)
}

fn validate_run_identity(
    run: &AiRunState,
    identity: AiResponseIdentity,
    session_id: AiSessionId,
    request_id: &RequestId,
) -> Result<(), ApiError> {
    if run.run_id != identity.run_id
        || run.session_id != session_id
        || run.turn_id != identity.turn_id
        || run.assistant_message_id != identity.assistant_message_id
        || run.generation != RUN_GENERATION
    {
        return Err(response_state_conflict(request_id));
    }
    Ok(())
}

async fn reconcile_inactive_response(
    state: &ServerState,
    identity: AiResponseIdentity,
    running: &AiRunState,
) -> Result<AiRunState, AppError> {
    let assistant = state
        .service
        .get_ai_message(identity.assistant_message_id)
        .await
        .map_err(|error| match error {
            AppError::NotFound => AppError::Conflict,
            other => other,
        })?;
    if assistant.id != identity.assistant_message_id
        || assistant.session_id != running.session_id
        || assistant.turn_id != identity.turn_id
        || assistant.role != AiMessageRole::Assistant
        || assistant.status != AiMessageStatus::Streaming
    {
        return Err(AppError::Conflict);
    }
    finish_response(
        &state.service,
        identity,
        identity.finish_operation_id,
        running,
        AiRunPhase::Cancelled,
        assistant.content,
    )
    .await?;
    state.service.get_ai_run_state(identity.run_id).await
}

pub(crate) async fn resume_prepared_response(
    state: &ServerState,
    identity: AiResponseIdentity,
    mut run: AiRunState,
    permit: AiStreamPermit,
    serial: tokio::sync::OwnedMutexGuard<()>,
    request_id: &RequestId,
) -> Result<Sse<KeepAliveStream<AiResponseStream>>, ApiError> {
    if !run.state.is_terminal() {
        if state
            .ai_runtime()
            .is_active_generation(identity.run_id, RUN_GENERATION)
        {
            return Err(active_duplicate(request_id));
        }
        run = reconcile_inactive_response(state, identity, &run)
            .await
            .map_err(|error| ApiError::from_app(error, request_id))?;
    }
    replay_response(state, identity, run, permit, serial, request_id).await
}

async fn replay_response(
    state: &ServerState,
    identity: AiResponseIdentity,
    run: AiRunState,
    permit: AiStreamPermit,
    serial: tokio::sync::OwnedMutexGuard<()>,
    request_id: &RequestId,
) -> Result<Sse<KeepAliveStream<AiResponseStream>>, ApiError> {
    if run.run_id != identity.run_id
        || run.turn_id != identity.turn_id
        || run.assistant_message_id != identity.assistant_message_id
        || run.generation != RUN_GENERATION
    {
        return Err(replay_unavailable(request_id));
    }
    let assistant = state
        .service
        .get_ai_message(identity.assistant_message_id)
        .await
        .map_err(|_| replay_unavailable(request_id))?;
    validate_replay_message(&assistant, &run, identity, request_id)?;
    let (sender, receiver) = permit.channel();
    drop(serial);
    tokio::spawn(async move {
        let mut sequence = 1;
        if !send_envelope(
            &sender,
            envelope(
                identity.run_id,
                sequence,
                AiRunEventType::RunStarted,
                json!({"replay": true}),
            ),
        )
        .await
        {
            return;
        }
        let mut text_offset = 0_usize;
        for event in &assistant.content.tool_events {
            let event_offset = event.assistant_utf8_offset as usize;
            if text_offset < event_offset {
                sequence += 1;
                if !send_envelope(
                    &sender,
                    envelope(
                        identity.run_id,
                        sequence,
                        AiRunEventType::TextDelta,
                        json!({"text": &assistant.content.text[text_offset..event_offset]}),
                    ),
                )
                .await
                {
                    return;
                }
            }
            sequence += 1;
            if !send_envelope(
                &sender,
                envelope(
                    identity.run_id,
                    sequence,
                    replay_tool_event_type(event.event_type),
                    event.payload.clone(),
                ),
            )
            .await
            {
                return;
            }
            text_offset = event_offset;
        }
        if text_offset < assistant.content.text.len() {
            sequence += 1;
            if !send_envelope(
                &sender,
                envelope(
                    identity.run_id,
                    sequence,
                    AiRunEventType::TextDelta,
                    json!({"text": &assistant.content.text[text_offset..]}),
                ),
            )
            .await
            {
                return;
            }
        }
        sequence += 1;
        let (event_type, payload) = terminal_event(run.state, identity.assistant_message_id);
        let _ = send_envelope(
            &sender,
            envelope(identity.run_id, sequence, event_type, payload),
        )
        .await;
    });
    Ok(permit.response(receiver, None))
}

fn validate_replay_message(
    message: &AiMessage,
    run: &AiRunState,
    identity: AiResponseIdentity,
    request_id: &RequestId,
) -> Result<(), ApiError> {
    let expected_status = match run.state {
        AiRunPhase::Completed => AiMessageStatus::Completed,
        AiRunPhase::Cancelled => AiMessageStatus::Cancelled,
        AiRunPhase::Failed => AiMessageStatus::Failed,
        AiRunPhase::Running | AiRunPhase::AwaitingApproval | AiRunPhase::Dispatching => {
            return Err(replay_unavailable(request_id));
        }
    };
    if message.id != identity.assistant_message_id
        || run.assistant_message_id != identity.assistant_message_id
        || message.session_id != run.session_id
        || message.turn_id != run.turn_id
        || message.role != AiMessageRole::Assistant
        || message.status != expected_status
    {
        return Err(replay_unavailable(request_id));
    }
    Ok(())
}

struct DurableRun {
    service: crate::sse::AppService,
    identity: AiResponseIdentity,
    running: AiRunState,
}

#[derive(Debug, Clone)]
struct LastTool {
    name: String,
    canonical_arguments: String,
    result_json: Option<String>,
}

#[derive(Debug)]
struct ProposedTool {
    call_id: String,
    provider_call_id: Option<String>,
    name: String,
    arguments: String,
}

#[derive(Debug)]
struct RoundSnapshot {
    completed: bool,
    text: String,
    proposed: Vec<ProposedTool>,
}

async fn orchestrate(
    durable: DurableRun,
    guard: AiRunGuard,
    provider: PreparedProviderResponse,
    runtime: Arc<AiRuntimeSupervisor>,
    sender: AiOutput,
) {
    let run_id = guard.run_id();
    let authority = sender.authority.clone();
    let work = run_provider(
        durable,
        guard,
        provider.endpoint,
        provider.request,
        provider.metadata,
        sender,
    );
    tokio::pin!(work);
    if authority.until_cancelled(&mut work).await.is_none() {
        // Don't drop the run future: cancellation still has to terminalize its
        // durable message and any pending approval, just as on disconnect.
        let _ = runtime.cancel_run(run_id);
        work.await;
    }
}

async fn run_provider(
    durable: DurableRun,
    guard: AiRunGuard,
    endpoint: ProviderEndpoint,
    mut request: ProviderChatRequest,
    metadata: AiContextMetadata,
    sender: AiOutput,
) {
    let started = envelope(
        durable.identity.run_id,
        1,
        AiRunEventType::RunStarted,
        json!({"context": metadata}),
    );
    if !send_envelope(&sender, started).await {
        guard.cancel();
    }

    let accumulator = Mutex::new(StreamAccumulator::new(durable.identity.run_id, &endpoint));
    let mut last_tool: Option<LastTool> = None;
    let mut tool_events = Vec::<AiToolEvent>::new();
    let mut terminal: Option<AiTerminalOutcome> = None;
    let mut terminal_operation_id = durable.identity.finish_operation_id;
    let mut dispatched_terminal: Option<(AiTerminalOutcome, String)> = None;

    'rounds: for round in 1..=MAX_PROVIDER_ROUNDS {
        {
            accumulator
                .lock()
                .expect("AI stream accumulator poisoned")
                .begin_round();
        }
        request.tools = tool_specs().to_vec();
        if request.validate_bounds().is_err() {
            terminal = Some(AiTerminalOutcome::Failed);
            break;
        }

        let result = guard
            .chat_stream(&endpoint, &request, |event| {
                let queue = &sender.queue;
                let guard = &guard;
                let accumulator = &accumulator;
                async move {
                    let permit = tokio::select! {
                        () = guard.wait_cancelled() => return Err(ProviderError::Cancelled),
                        permit = queue.reserve() => permit.map_err(|_| ProviderError::Cancelled)?,
                    };
                    guard
                        .commit_provider_output(|| {
                            let mut accumulator =
                                accumulator.lock().expect("AI stream accumulator poisoned");
                            match accumulator.accept(event)? {
                                Some(envelope) => {
                                    let event = encode_envelope(envelope).ok_or_else(|| {
                                        ProviderError::stream("AI output encoding failed")
                                    })?;
                                    permit.send(Ok(event));
                                }
                                None => drop(permit),
                            }
                            Ok(())
                        })
                        .unwrap_or(Err(ProviderError::Cancelled))
                }
            })
            .await;

        let snapshot = accumulator
            .lock()
            .expect("AI stream accumulator poisoned")
            .take_round();
        match result {
            Err(ProviderError::Cancelled) => {
                terminal = Some(AiTerminalOutcome::Cancelled);
                break;
            }
            Err(_) => {
                terminal = Some(AiTerminalOutcome::Failed);
                break;
            }
            Ok(()) if !snapshot.completed => {
                terminal = Some(AiTerminalOutcome::Failed);
                break;
            }
            Ok(()) => {}
        }

        if snapshot.proposed.is_empty() {
            terminal = Some(AiTerminalOutcome::Completed);
            break;
        }

        // Validate the complete batch before any read, approval, or checkpoint.
        let mut validated = Vec::with_capacity(snapshot.proposed.len());
        for proposed in snapshot.proposed {
            let Ok((action, canonical_arguments)) =
                validate_tool_call(&proposed.name, &proposed.arguments)
            else {
                terminal = Some(AiTerminalOutcome::Failed);
                break 'rounds;
            };
            if canonical_arguments != proposed.arguments
                && !tool_arguments_are_safe(&accumulator, &canonical_arguments)
            {
                terminal = Some(AiTerminalOutcome::Failed);
                break 'rounds;
            }
            validated.push((proposed, action, canonical_arguments));
        }
        let all_reads = validated
            .iter()
            .all(|(_, action, _)| action.effect() == ToolEffect::Read);
        if !all_reads && validated.len() != 1 {
            terminal = Some(AiTerminalOutcome::Failed);
            break;
        }
        let (_, first_action, first_arguments) = &validated[0];
        let preview_required = first_action.name() == AUTO_SCHEDULE_APPLY_TOOL
            && !matches_immediate_auto_schedule_preview(last_tool.as_ref(), first_arguments);

        if all_reads || preview_required {
            let read_context = if all_reads {
                let Ok(settings) = durable.service.get_settings().await else {
                    terminal = Some(AiTerminalOutcome::Failed);
                    break;
                };
                Some(ToolExecContext::with_confirmed_settings(
                    jiff::ZonedDateTime::now(),
                    &settings,
                ))
            } else {
                None
            };
            let call_count = validated.len();
            let mut calls = Vec::with_capacity(call_count);
            let mut responses = Vec::with_capacity(call_count);
            let mut round_events = Vec::with_capacity(call_count);
            let mut read_tool = None;
            for (proposed, action, canonical_arguments) in validated {
                if !guard.is_live() {
                    terminal = Some(AiTerminalOutcome::Cancelled);
                    break 'rounds;
                }
                let result = if let Some(context) = &read_context {
                    execute_tool(&durable.service, &action, context, None).await
                } else {
                    ToolResultEnvelope::error(
                        AUTO_SCHEDULE_APPLY_TOOL,
                        PREVIEW_REQUIRED_CODE,
                        PREVIEW_REQUIRED_MESSAGE,
                    )
                };
                let result = bound_chat_read_result(result);
                if result.operation_id.is_some() || result.revision.is_some() {
                    terminal = Some(AiTerminalOutcome::Failed);
                    break 'rounds;
                }
                let Ok(result_value) = serde_json::to_value(result) else {
                    terminal = Some(AiTerminalOutcome::Failed);
                    break 'rounds;
                };
                let result_json = result_value.to_string();
                if !accumulator
                    .lock()
                    .expect("AI stream accumulator poisoned")
                    .reflection
                    .accepts_serialized_value(&result_json, &result_value)
                {
                    terminal = Some(AiTerminalOutcome::Failed);
                    break 'rounds;
                }
                let Ok(result_event) =
                    durable_tool_event(&accumulator, AiToolEventType::ToolResult, result_value)
                else {
                    terminal = Some(AiTerminalOutcome::Failed);
                    break 'rounds;
                };
                if calls.len() + 1 == call_count {
                    read_tool = Some(LastTool {
                        name: action.name().to_owned(),
                        canonical_arguments: canonical_arguments.clone(),
                        result_json: Some(result_json.clone()),
                    });
                }
                round_events.push(result_event);
                let (call, response) = tool_exchange(proposed, canonical_arguments, result_json);
                calls.push(call);
                responses.push(response);
            }
            let read_content = assistant_content(
                accumulator
                    .lock()
                    .expect("AI stream accumulator poisoned")
                    .assistant
                    .clone(),
                read_tool.clone(),
                tool_events.iter().chain(&round_events).cloned().collect(),
            );
            if durable
                .service
                .upsert_ai_message(
                    durable
                        .identity
                        .round(round)
                        .assistant_tool_update_operation_id,
                    UpsertAiMessageRequest {
                        message_id: durable.identity.assistant_message_id,
                        session_id: durable.running.session_id,
                        turn_id: durable.running.turn_id,
                        role: AiMessageRole::Assistant,
                        status: AiMessageStatus::Streaming,
                        content: read_content,
                    },
                )
                .await
                .is_err()
            {
                terminal = Some(AiTerminalOutcome::Failed);
                break;
            }
            last_tool = read_tool;
            let first_event = tool_events.len();
            tool_events.extend(round_events);
            for event in &tool_events[first_event..] {
                if !send_guarded_event(
                    &guard,
                    &sender,
                    &accumulator,
                    AiRunEventType::ToolResult,
                    event.payload.clone(),
                )
                .await
                {
                    terminal = Some(AiTerminalOutcome::Cancelled);
                    break 'rounds;
                }
            }
            append_tool_exchange(&mut request, snapshot.text, calls, responses);
            if round == MAX_PROVIDER_ROUNDS {
                terminal = Some(AiTerminalOutcome::Failed);
                break;
            }
            continue;
        }
        let (proposed, action, provider_arguments) = validated.pop().expect("one write call");

        // Snapshot calendar authority before constructing any durable or streamed proposal.
        // Continuation on rejection still uses only the provider's original arguments.
        let reviewed_arguments = if let ValidatedToolAction::TimeblockingReplanDay(intent) = &action
        {
            let preview = match durable.service.preview_replan_past_blocks().await {
                Ok(preview) => preview,
                Err(_) => {
                    terminal = Some(AiTerminalOutcome::Failed);
                    break;
                }
            };
            match intent.review(preview) {
                Ok(arguments) => Some(arguments),
                Err(_) => {
                    terminal = Some(AiTerminalOutcome::Failed);
                    break;
                }
            }
        } else {
            None
        };
        let canonical_arguments = reviewed_arguments.as_deref().unwrap_or(&provider_arguments);
        if !tool_arguments_are_safe(&accumulator, canonical_arguments) {
            terminal = Some(AiTerminalOutcome::Failed);
            break;
        }

        let round_identity = durable.identity.round(round);
        let proposal_permit = tokio::select! {
            () = guard.wait_cancelled() => {
                terminal = Some(AiTerminalOutcome::Cancelled);
                break;
            }
            permit = sender.queue.reserve() => match permit {
                Ok(permit) => permit,
                Err(_) => {
                    guard.cancel();
                    terminal = Some(AiTerminalOutcome::Cancelled);
                    break;
                }
            }
        };
        let pending_tool = LastTool {
            name: action.name().to_owned(),
            canonical_arguments: canonical_arguments.to_owned(),
            result_json: None,
        };
        last_tool = Some(pending_tool.clone());
        let proposal_content = assistant_content(
            accumulator
                .lock()
                .expect("AI stream accumulator poisoned")
                .assistant
                .clone(),
            Some(pending_tool),
            tool_events.clone(),
        );
        if guard.await_approval(round_identity.approval_id).is_err() {
            drop(proposal_permit);
            terminal = Some(AiTerminalOutcome::Cancelled);
            break;
        }
        let proposed_durably = durable
            .service
            .propose_ai_approval(
                round_identity.propose_operation_id,
                ProposeAiApprovalRequest {
                    approval_id: round_identity.approval_id,
                    session_id: durable.running.session_id,
                    turn_id: durable.running.turn_id,
                    run_id: durable.running.run_id,
                    generation: durable.running.generation,
                    tool_name: action.name().to_owned(),
                    arguments_json: canonical_arguments.to_owned(),
                    assistant_content: proposal_content,
                },
            )
            .await;
        if proposed_durably.is_err() {
            let _ = guard.abandon_approval(round_identity.approval_id);
            drop(proposal_permit);
            terminal = Some(if guard.is_live() {
                AiTerminalOutcome::Failed
            } else {
                AiTerminalOutcome::Cancelled
            });
            break;
        }
        let approval = match durable
            .service
            .get_ai_approval(round_identity.approval_id)
            .await
        {
            Ok(approval) => approval,
            Err(_) => {
                drop(proposal_permit);
                guard.cancel();
                terminal = Some(AiTerminalOutcome::Cancelled);
                break;
            }
        };
        let persisted_assistant = match durable
            .service
            .get_ai_message(durable.identity.assistant_message_id)
            .await
        {
            Ok(message) => message,
            Err(_) => {
                drop(proposal_permit);
                guard.cancel();
                terminal = Some(AiTerminalOutcome::Cancelled);
                break;
            }
        };
        let Some(proposal_event) = persisted_assistant
            .content
            .tool_events
            .last()
            .filter(|event| event.event_type == AiToolEventType::ToolProposed)
            .cloned()
        else {
            drop(proposal_permit);
            guard.cancel();
            terminal = Some(AiTerminalOutcome::Cancelled);
            break;
        };
        tool_events = persisted_assistant.content.tool_events;
        let proposal = envelope(
            durable.identity.run_id,
            next_sequence(&accumulator),
            AiRunEventType::ToolProposed,
            proposal_event.payload,
        );
        match encode_envelope(proposal) {
            Some(event) if guard.is_live() => {
                proposal_permit.send(Ok(event));
            }
            _ => {
                drop(proposal_permit);
                guard.cancel();
            }
        }

        let until_expiry = duration_until(approval.expires_at);
        let (notification, expired) = tokio::select! {
            decision = guard.wait_for_decision(approval.id) => (decision.ok(), false),
            () = tokio::time::sleep(until_expiry) => {
                guard.cancel();
                (
                    guard.wait_for_decision(approval.id).await.ok().or(Some(
                        crate::AiDecisionNotification::CancelRequested,
                    )),
                    true,
                )
            }
        };
        if expired {
            terminal_operation_id = round_identity.expire_operation_id;
        }
        match notification {
            Some(crate::AiDecisionNotification::Rejected) => {
                let persisted_assistant = match durable
                    .service
                    .get_ai_message(durable.identity.assistant_message_id)
                    .await
                {
                    Ok(message) => message,
                    Err(_) => {
                        terminal = Some(AiTerminalOutcome::Failed);
                        break;
                    }
                };
                let events = persisted_assistant.content.tool_events.as_slice();
                let [.., rejected_event, result_event] = events else {
                    terminal = Some(AiTerminalOutcome::Failed);
                    break;
                };
                if rejected_event.event_type != AiToolEventType::ToolRejected
                    || result_event.event_type != AiToolEventType::ToolResult
                {
                    terminal = Some(AiTerminalOutcome::Failed);
                    break;
                }
                let Some(result_json) = persisted_assistant.content.tool_result_json.clone() else {
                    terminal = Some(AiTerminalOutcome::Failed);
                    break;
                };
                if !send_guarded_event(
                    &guard,
                    &sender,
                    &accumulator,
                    AiRunEventType::ToolRejected,
                    rejected_event.payload.clone(),
                )
                .await
                    || !send_guarded_event(
                        &guard,
                        &sender,
                        &accumulator,
                        AiRunEventType::ToolResult,
                        result_event.payload.clone(),
                    )
                    .await
                {
                    terminal = Some(AiTerminalOutcome::Cancelled);
                    break;
                }
                tool_events = persisted_assistant.content.tool_events;
                last_tool = Some(LastTool {
                    name: action.name().to_owned(),
                    canonical_arguments: canonical_arguments.to_owned(),
                    result_json: Some(result_json.clone()),
                });
                let (call, response) = tool_exchange(proposed, provider_arguments, result_json);
                append_tool_exchange(&mut request, snapshot.text, vec![call], [response]);
                if round == MAX_PROVIDER_ROUNDS {
                    terminal = Some(AiTerminalOutcome::Failed);
                    break;
                }
            }
            Some(crate::AiDecisionNotification::Dispatched(payload)) => {
                dispatched_terminal = Some((
                    payload.terminal_outcome(),
                    payload.tool_result_json().to_owned(),
                ));
                break;
            }
            Some(crate::AiDecisionNotification::CancelRequested) | None => {
                terminal = Some(AiTerminalOutcome::Cancelled);
                break;
            }
        }
    }

    if let Some((outcome, tool_result_json)) = dispatched_terminal {
        let persisted_assistant = durable
            .service
            .get_ai_message(durable.identity.assistant_message_id)
            .await
            .ok();
        let persisted_events = persisted_assistant
            .as_ref()
            .map(|message| message.content.tool_events.as_slice())
            .unwrap_or_default();
        let durable_pair = match persisted_events {
            [.., approved_event, result_event]
                if approved_event.event_type == AiToolEventType::ToolApproved
                    && result_event.event_type == AiToolEventType::ToolResult
                    && serde_json::to_string(&result_event.payload)
                        .is_ok_and(|json| json == tool_result_json) =>
            {
                Some((approved_event.payload.clone(), result_event.payload.clone()))
            }
            _ => None,
        };
        let run_phase = match outcome {
            AiTerminalOutcome::Completed => AiRunPhase::Completed,
            AiTerminalOutcome::Failed => AiRunPhase::Failed,
            AiTerminalOutcome::Cancelled => AiRunPhase::Failed,
        };
        drop(guard);
        let Some((approved_payload, result_payload)) = durable_pair else {
            let mut sequence = next_sequence(&accumulator).saturating_sub(1);
            send_static_failed(
                &sender,
                durable.identity.run_id,
                &mut sequence,
                Some(durable.identity.assistant_message_id),
            )
            .await;
            return;
        };
        let _ = send_envelope(
            &sender,
            envelope(
                durable.identity.run_id,
                next_sequence(&accumulator),
                AiRunEventType::ToolApproved,
                approved_payload,
            ),
        )
        .await;
        let _ = send_envelope(
            &sender,
            envelope(
                durable.identity.run_id,
                next_sequence(&accumulator),
                AiRunEventType::ToolResult,
                result_payload,
            ),
        )
        .await;
        let (event_type, payload) =
            terminal_event(run_phase, durable.identity.assistant_message_id);
        let _ = send_envelope(
            &sender,
            envelope(
                durable.identity.run_id,
                next_sequence(&accumulator),
                event_type,
                payload,
            ),
        )
        .await;
        return;
    }

    let proposed = terminal.unwrap_or(AiTerminalOutcome::Failed);
    let Some(outcome) = guard.linearize_terminal(proposed) else {
        return;
    };
    let (_, proposed_phase) = outcome_states(outcome);
    let assistant = accumulator
        .lock()
        .expect("AI stream accumulator poisoned")
        .assistant
        .clone();
    let persisted_phase = finish_response(
        &durable.service,
        durable.identity,
        terminal_operation_id,
        &durable.running,
        proposed_phase,
        assistant_content(assistant, last_tool, tool_events),
    )
    .await;
    drop(guard);

    match persisted_phase {
        Ok(run_phase) => {
            let (event_type, payload) =
                terminal_event(run_phase, durable.identity.assistant_message_id);
            let _ = send_envelope(
                &sender,
                envelope(
                    durable.identity.run_id,
                    next_sequence(&accumulator),
                    event_type,
                    payload,
                ),
            )
            .await;
        }
        Err(_) => {
            let mut sequence = next_sequence(&accumulator).saturating_sub(1);
            send_static_failed(&sender, durable.identity.run_id, &mut sequence, None).await;
        }
    }
}

fn matches_immediate_auto_schedule_preview(
    last_tool: Option<&LastTool>,
    canonical_apply_arguments: &str,
) -> bool {
    let Some(last_tool) = last_tool.filter(|tool| tool.name == AUTO_SCHEDULE_PREVIEW_TOOL) else {
        return false;
    };
    let Some(result_json) = last_tool.result_json.as_deref() else {
        return false;
    };
    let Ok(result) = serde_json::from_str::<Value>(result_json) else {
        return false;
    };
    if result.get("tool").and_then(Value::as_str) != Some(AUTO_SCHEDULE_PREVIEW_TOOL)
        || result.get("outcome").and_then(Value::as_str) != Some("success")
    {
        return false;
    }
    let Some(data) = result.get("data").and_then(Value::as_object) else {
        return false;
    };
    if data.get("preview_only").and_then(Value::as_bool) != Some(true)
        || data.get("apply_supported").and_then(Value::as_bool) != Some(true)
    {
        return false;
    }
    let (Some(date), Some(blocks)) = (data.get("date"), data.get("proposed_blocks")) else {
        return false;
    };
    if !date.is_string() || !blocks.is_array() {
        return false;
    }
    let expected = json!({"date": date, "blocks": blocks});
    let Ok(expected_json) = serde_json::to_string(&expected) else {
        return false;
    };
    validate_tool_call(AUTO_SCHEDULE_APPLY_TOOL, &expected_json)
        .is_ok_and(|(_, expected_canonical)| expected_canonical == canonical_apply_arguments)
}

fn tool_exchange(
    proposed: ProposedTool,
    arguments: String,
    result_json: String,
) -> (ToolCall, ChatMessage) {
    let result = ChatMessage::tool_result(proposed.call_id.clone(), result_json);
    let call = ToolCall {
        call_id: proposed.call_id,
        provider_call_id: proposed.provider_call_id,
        name: proposed.name,
        arguments,
    };
    (call, result)
}

fn append_tool_exchange(
    request: &mut ProviderChatRequest,
    round_text: String,
    tool_calls: Vec<ToolCall>,
    responses: impl IntoIterator<Item = ChatMessage>,
) {
    request.messages.push(ChatMessage {
        role: ChatRole::Assistant,
        content: round_text,
        tool_call_id: None,
        tool_calls,
    });
    request.messages.extend(responses);
}

fn tool_arguments_are_safe(accumulator: &Mutex<StreamAccumulator<'_>>, arguments: &str) -> bool {
    accumulator
        .lock()
        .expect("AI stream accumulator poisoned")
        .reflection
        .accepts_json(arguments)
}

fn assistant_content(
    text: String,
    last_tool: Option<LastTool>,
    tool_events: Vec<AiToolEvent>,
) -> AiMessageContent {
    let mut content = AiMessageContent::text(text).expect("bounded assistant text");
    content.tool_events = tool_events;
    if let Some(last_tool) = last_tool {
        content.tool_name = Some(last_tool.name);
        content.tool_arguments_json = Some(last_tool.canonical_arguments);
        content.tool_result_json = last_tool.result_json;
    }
    content
}

fn durable_tool_event(
    accumulator: &Mutex<StreamAccumulator<'_>>,
    event_type: AiToolEventType,
    payload: Value,
) -> Result<AiToolEvent, junban_domain::ValidationError> {
    let offset = accumulator
        .lock()
        .expect("AI stream accumulator poisoned")
        .assistant
        .len();
    AiToolEvent::new(offset, event_type, payload)
}

fn duration_until(expires_at: Timestamp) -> Duration {
    let nanos = expires_at
        .as_nanosecond()
        .saturating_sub(Timestamp::now().as_nanosecond());
    Duration::from_nanos(u64::try_from(nanos).unwrap_or(u64::MAX))
}

fn next_sequence(accumulator: &Mutex<StreamAccumulator<'_>>) -> u64 {
    let mut accumulator = accumulator.lock().expect("AI stream accumulator poisoned");
    accumulator.sequence += 1;
    accumulator.sequence
}

fn next_envelope(
    accumulator: &Mutex<StreamAccumulator<'_>>,
    event_type: AiRunEventType,
    payload: Value,
) -> AiRunSseEnvelope {
    let run_id = accumulator
        .lock()
        .expect("AI stream accumulator poisoned")
        .run_id;
    envelope(run_id, next_sequence(accumulator), event_type, payload)
}

async fn send_guarded_event(
    guard: &AiRunGuard,
    sender: &AiOutput,
    accumulator: &Mutex<StreamAccumulator<'_>>,
    event_type: AiRunEventType,
    payload: Value,
) -> bool {
    let permit = tokio::select! {
        () = guard.wait_cancelled() => return false,
        permit = sender.queue.reserve() => match permit {
            Ok(permit) => permit,
            Err(_) => {
                guard.cancel();
                return false;
            }
        }
    };
    guard
        .commit_provider_output(|| {
            let envelope = next_envelope(accumulator, event_type, payload);
            let Some(event) = encode_envelope(envelope) else {
                return false;
            };
            permit.send(Ok(event));
            true
        })
        .unwrap_or(false)
}

async fn finish_response(
    service: &crate::sse::AppService,
    identity: AiResponseIdentity,
    finish_operation_id: OperationId,
    running: &AiRunState,
    run_phase: AiRunPhase,
    content: AiMessageContent,
) -> Result<AiRunPhase, AppError> {
    if run_phase == AiRunPhase::Cancelled {
        service
            .cancel_ai_response(
                finish_operation_id,
                CancelAiResponseRequest {
                    assistant_message_id: identity.assistant_message_id,
                    session_id: running.session_id,
                    turn_id: running.turn_id,
                    run_id: running.run_id,
                    generation: running.generation,
                    content,
                },
            )
            .await?;
        return Ok(AiRunPhase::Cancelled);
    }
    let message_status = message_status_for_phase(run_phase).ok_or(AppError::Conflict)?;
    let result = service
        .finish_ai_response(
            finish_operation_id,
            FinishAiResponseRequest {
                assistant_message_id: identity.assistant_message_id,
                session_id: running.session_id,
                turn_id: running.turn_id,
                run_id: running.run_id,
                generation: running.generation,
                message_status,
                content: content.clone(),
                run_phase,
                dispatch_operation_id: None,
            },
        )
        .await;
    match result {
        Ok(_) => Ok(run_phase),
        Err(AppError::Validation(_))
            if run_phase != AiRunPhase::Failed || !content.text.is_empty() =>
        {
            service
                .finish_ai_response(
                    finish_operation_id,
                    FinishAiResponseRequest {
                        assistant_message_id: identity.assistant_message_id,
                        session_id: running.session_id,
                        turn_id: running.turn_id,
                        run_id: running.run_id,
                        generation: running.generation,
                        message_status: AiMessageStatus::Failed,
                        content: AiMessageContent::text("")?,
                        run_phase: AiRunPhase::Failed,
                        dispatch_operation_id: None,
                    },
                )
                .await?;
            Ok(AiRunPhase::Failed)
        }
        Err(error) => Err(error),
    }
}

fn message_status_for_phase(phase: AiRunPhase) -> Option<AiMessageStatus> {
    match phase {
        AiRunPhase::Completed => Some(AiMessageStatus::Completed),
        AiRunPhase::Cancelled => Some(AiMessageStatus::Cancelled),
        AiRunPhase::Failed => Some(AiMessageStatus::Failed),
        AiRunPhase::Running | AiRunPhase::AwaitingApproval | AiRunPhase::Dispatching => None,
    }
}

fn outcome_states(outcome: AiTerminalOutcome) -> (AiMessageStatus, AiRunPhase) {
    match outcome {
        AiTerminalOutcome::Completed => (AiMessageStatus::Completed, AiRunPhase::Completed),
        AiTerminalOutcome::Cancelled => (AiMessageStatus::Cancelled, AiRunPhase::Cancelled),
        AiTerminalOutcome::Failed => (AiMessageStatus::Failed, AiRunPhase::Failed),
    }
}

fn replay_tool_event_type(event_type: AiToolEventType) -> AiRunEventType {
    match event_type {
        AiToolEventType::ToolProposed => AiRunEventType::ToolProposed,
        AiToolEventType::ToolApproved => AiRunEventType::ToolApproved,
        AiToolEventType::ToolRejected => AiRunEventType::ToolRejected,
        AiToolEventType::ToolResult => AiRunEventType::ToolResult,
    }
}

fn terminal_event(
    phase: AiRunPhase,
    assistant_message_id: junban_domain::AiMessageId,
) -> (AiRunEventType, Value) {
    let payload = match phase {
        AiRunPhase::Failed => json!({
            "assistant_message_id": assistant_message_id.to_string(),
            "error": STATIC_FAILED_CODE,
        }),
        _ => json!({"assistant_message_id": assistant_message_id.to_string()}),
    };
    let event_type = match phase {
        AiRunPhase::Completed => AiRunEventType::RunCompleted,
        AiRunPhase::Cancelled => AiRunEventType::RunCancelled,
        AiRunPhase::Failed => AiRunEventType::RunFailed,
        AiRunPhase::Running | AiRunPhase::AwaitingApproval | AiRunPhase::Dispatching => {
            AiRunEventType::RunFailed
        }
    };
    (event_type, payload)
}

async fn send_static_failed(
    sender: &AiOutput,
    run_id: AiRunId,
    sequence: &mut u64,
    assistant_message_id: Option<junban_domain::AiMessageId>,
) {
    *sequence += 1;
    let mut payload = json!({"error": STATIC_FAILED_CODE});
    if let Some(message_id) = assistant_message_id {
        payload["assistant_message_id"] = Value::String(message_id.to_string());
    }
    let _ = send_envelope(
        sender,
        envelope(run_id, *sequence, AiRunEventType::RunFailed, payload),
    )
    .await;
}

struct StreamAccumulator<'a> {
    run_id: AiRunId,
    sequence: u64,
    assistant: String,
    reflection: SecretReflectionGuard<'a>,
    round_start: usize,
    proposed: Vec<ProposedTool>,
    completed: bool,
    allow_name_call_id_fallback: bool,
    gemini: bool,
}

impl<'a> StreamAccumulator<'a> {
    fn new(run_id: AiRunId, endpoint: &'a ProviderEndpoint) -> Self {
        Self {
            run_id,
            sequence: 1,
            assistant: String::new(),
            reflection: SecretReflectionGuard::new(
                endpoint.credential.as_ref().map(SecretString::expose),
            ),
            round_start: 0,
            proposed: Vec::new(),
            completed: false,
            allow_name_call_id_fallback: endpoint.descriptor.preset.as_str() == "ollama",
            gemini: endpoint.descriptor.kind == ProviderKind::GeminiGenerateContent,
        }
    }

    fn begin_round(&mut self) {
        self.round_start = self.assistant.len();
        self.completed = false;
    }

    fn take_round(&mut self) -> RoundSnapshot {
        let proposed = std::mem::take(&mut self.proposed);
        let text = if proposed.is_empty() {
            String::new()
        } else {
            self.assistant[self.round_start..].to_owned()
        };
        RoundSnapshot {
            completed: self.completed,
            text,
            proposed,
        }
    }

    fn publish_text(&mut self, text: String) -> Option<(AiRunEventType, Value)> {
        if text.is_empty() {
            return None;
        }
        self.assistant.push_str(&text);
        Some((AiRunEventType::TextDelta, json!({"text": text})))
    }

    fn accept(
        &mut self,
        event: NormalizedStreamEvent,
    ) -> Result<Option<AiRunSseEnvelope>, ProviderError> {
        let outbound = match event {
            NormalizedStreamEvent::RunStarted => None,
            NormalizedStreamEvent::TextDelta { text } => {
                if self.assistant.len() + self.reflection.matched + text.len()
                    > AI_ASSISTANT_TEXT_BYTES_MAX
                {
                    return Err(ProviderError::stream("provider output rejected"));
                }
                let text = self.reflection.accept_text(text)?;
                self.publish_text(text)
            }
            NormalizedStreamEvent::ReasoningStatus { label } => {
                if !self.reflection.accepts_field(&label) {
                    return Err(ProviderError::stream("provider output rejected"));
                }
                Some((AiRunEventType::ReasoningStatus, json!({"status": label})))
            }
            NormalizedStreamEvent::Usage {
                input_tokens,
                output_tokens,
            } => Some((
                AiRunEventType::Usage,
                json!({"input_tokens": input_tokens, "output_tokens": output_tokens}),
            )),
            NormalizedStreamEvent::Completed => {
                self.completed = true;
                if self.proposed.is_empty() {
                    let tail = self.reflection.take_text_tail();
                    self.publish_text(tail)
                } else {
                    None
                }
            }
            NormalizedStreamEvent::ToolProposed {
                mut call_id,
                provider_call_id,
                name,
                arguments,
            } => {
                let max_calls = if self.gemini {
                    MAX_GEMINI_CALLS_PER_ROUND
                } else {
                    1
                };
                if self.gemini {
                    // This correlation is local to a single request turn. Gemini receives
                    // only the optional wire ID, not an invented ID for an ID-less call.
                    call_id = format!("gemini_{}", self.proposed.len());
                } else if call_id.is_empty() && self.allow_name_call_id_fallback {
                    call_id.clone_from(&name);
                }
                if self.proposed.len() >= max_calls
                    || !valid_call_id(&call_id)
                    || !self.reflection.accepts_field(&call_id)
                    || provider_call_id.as_deref().is_some_and(|id| {
                        !valid_call_id(id)
                            || !self.reflection.accepts_field(id)
                            || self
                                .proposed
                                .iter()
                                .any(|call| call.provider_call_id.as_deref() == Some(id))
                    })
                    || !self.reflection.accepts_field(&name)
                    || !self.reflection.accepts_json(&arguments)
                {
                    return Err(ProviderError::stream("provider tool call rejected"));
                }
                self.proposed.push(ProposedTool {
                    call_id,
                    provider_call_id,
                    name,
                    arguments,
                });
                None
            }
            NormalizedStreamEvent::Cancelled => return Err(ProviderError::Cancelled),
            NormalizedStreamEvent::Failed { .. } | NormalizedStreamEvent::ToolResultMeta { .. } => {
                return Err(ProviderError::stream("provider stream rejected"));
            }
        };
        Ok(outbound.map(|(event_type, payload)| {
            self.sequence += 1;
            envelope(self.run_id, self.sequence, event_type, payload)
        }))
    }
}

fn valid_call_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= MAX_PROVIDER_CALL_ID_BYTES && !id.chars().any(char::is_control)
}

struct SecretReflectionGuard<'a> {
    secret: &'a str,
    prefix_lengths: Vec<usize>,
    matched: usize,
}

impl<'a> SecretReflectionGuard<'a> {
    fn new(secret: Option<&'a str>) -> Self {
        let secret = secret.unwrap_or_default();
        // A prefix table keeps run-wide text matching linear, even for a key
        // with a long repeated prefix and a provider sending tiny fragments.
        let mut prefix_lengths = vec![0; secret.len()];
        let pattern = secret.as_bytes();
        let mut matched = 0;
        for index in 1..pattern.len() {
            matched = next_prefix(pattern, &prefix_lengths, matched, pattern[index]);
            prefix_lengths[index] = matched;
        }
        Self {
            secret,
            prefix_lengths,
            matched: 0,
        }
    }

    fn accept_text(&mut self, mut text: String) -> Result<String, ProviderError> {
        if self.secret.is_empty() {
            return Ok(text);
        }
        let pattern = self.secret.as_bytes();
        let previous = self.matched;
        let mut matched = previous;
        for &byte in text.as_bytes() {
            matched = next_prefix(pattern, &self.prefix_lengths, matched, byte);
            if matched == pattern.len() {
                return Err(ProviderError::stream("provider output rejected"));
            }
        }
        self.matched = matched;
        let safe_bytes = previous + text.len() - matched;
        if previous == 0 {
            text.truncate(safe_bytes);
            Ok(text)
        } else {
            // Both the input and secret are valid UTF-8: a matched suffix
            // starts at a scalar boundary, so the retained split does too.
            let prefix_bytes = safe_bytes.min(previous);
            let mut safe = String::with_capacity(safe_bytes);
            safe.push_str(&self.secret[..prefix_bytes]);
            safe.push_str(&text[..safe_bytes - prefix_bytes]);
            Ok(safe)
        }
    }

    fn take_text_tail(&mut self) -> String {
        let matched = std::mem::take(&mut self.matched);
        self.secret[..matched].to_owned()
    }

    fn accepts_field(&self, candidate: &str) -> bool {
        self.secret.is_empty() || !candidate.contains(self.secret)
    }

    fn accepts_serialized_value(&self, serialized: &str, value: &Value) -> bool {
        self.secret.is_empty() || (self.accepts_field(serialized) && self.accepts_decoded(value))
    }

    fn accepts_json(&self, candidate: &str) -> bool {
        self.secret.is_empty()
            || (self.accepts_field(candidate)
                && serde_json::from_str::<Value>(candidate)
                    .is_ok_and(|value| self.accepts_decoded(&value)))
    }

    fn accepts_decoded(&self, value: &Value) -> bool {
        match value {
            Value::String(value) => self.accepts_field(value),
            Value::Array(values) => values.iter().all(|value| self.accepts_decoded(value)),
            Value::Object(fields) => fields
                .iter()
                .all(|(key, value)| self.accepts_field(key) && self.accepts_decoded(value)),
            _ => true,
        }
    }
}

fn next_prefix(pattern: &[u8], prefix_lengths: &[usize], mut matched: usize, byte: u8) -> usize {
    while matched > 0 && byte != pattern[matched] {
        matched = prefix_lengths[matched - 1];
    }
    matched + usize::from(byte == pattern[matched])
}

fn envelope(
    run_id: AiRunId,
    sequence: u64,
    event_type: AiRunEventType,
    payload: Value,
) -> AiRunSseEnvelope {
    AiRunSseEnvelope {
        version: 1,
        run_id: run_id.to_string(),
        generation: RUN_GENERATION,
        sequence,
        event_type,
        payload,
    }
}

fn encode_envelope(envelope: AiRunSseEnvelope) -> Option<SseEvent> {
    serde_json::to_string(&envelope)
        .ok()
        .map(|data| SseEvent::default().data(data))
}

async fn send_envelope(sender: &AiOutput, envelope: AiRunSseEnvelope) -> bool {
    let Some(event) = encode_envelope(envelope) else {
        return false;
    };
    matches!(
        sender
            .authority
            .until_cancelled(sender.queue.send(Ok(event)))
            .await,
        Some(Ok(()))
    )
}

fn chat_keep_alive() -> KeepAlive {
    KeepAlive::new()
        .interval(Duration::from_secs(15))
        .text("keepalive")
}

fn validate_user_message(message: &str, request_id: &RequestId) -> Result<(), ApiError> {
    if message.trim().is_empty() {
        return Err(validation_error(
            junban_domain::ValidationError::Empty { field: "message" },
            request_id,
        ));
    }
    if message.len() > junban_domain::AI_USER_INPUT_BYTES_MAX {
        return Err(validation_error(
            junban_domain::ValidationError::TooLong {
                field: "message",
                max: junban_domain::AI_USER_INPUT_BYTES_MAX,
            },
            request_id,
        ));
    }
    Ok(())
}

fn context_error(error: AiContextError, request_id: &RequestId) -> ApiError {
    match error {
        AiContextError::EmptyMessage => validation_error(
            junban_domain::ValidationError::Empty { field: "message" },
            request_id,
        ),
        AiContextError::MessageTooLarge => validation_error(
            junban_domain::ValidationError::TooLong {
                field: "message",
                max: junban_domain::AI_USER_INPUT_BYTES_MAX,
            },
            request_id,
        ),
        AiContextError::RequiredContextTooLarge => ApiError::new(
            axum::http::StatusCode::UNPROCESSABLE_ENTITY,
            "ai_context_too_large",
            "required AI context exceeds the prompt limit",
            false,
            request_id,
        ),
    }
}

fn config_error(message: &'static str, request_id: &RequestId) -> ApiError {
    ApiError::new(
        axum::http::StatusCode::CONFLICT,
        "ai_not_configured",
        message,
        false,
        request_id,
    )
}

fn active_duplicate(request_id: &RequestId) -> ApiError {
    ApiError::new(
        axum::http::StatusCode::CONFLICT,
        "ai_run_active",
        "AI response is already active",
        false,
        request_id,
    )
}

fn response_state_conflict(request_id: &RequestId) -> ApiError {
    ApiError::new(
        axum::http::StatusCode::CONFLICT,
        "ai_response_state_conflict",
        "durable AI response state does not match this operation",
        false,
        request_id,
    )
}

fn replay_unavailable(request_id: &RequestId) -> ApiError {
    ApiError::new(
        axum::http::StatusCode::SERVICE_UNAVAILABLE,
        "ai_replay_unavailable",
        "durable AI response replay is unavailable",
        false,
        request_id,
    )
}

// Use an in-process fixture to exercise the real orchestration against local Gemini
// framing without making production fixed-cloud endpoints overridable.
#[cfg(test)]
pub(crate) async fn run_provider_fixture(
    state: &ServerState,
    session_id: AiSessionId,
    operation: OperationId,
    endpoint: ProviderEndpoint,
    message: &str,
) -> AiSse {
    let identity = AiResponseIdentity::derive(operation);
    let prepared = preflight_prepared_response(
        state,
        &RequestId("fixture".into()),
        session_id,
        &[],
        PreparedPrompt::User {
            message,
            focused_task_id: None,
        },
    )
    .await
    .unwrap();
    persist_user(state, identity, session_id, message, None)
        .await
        .unwrap();
    persist_assistant_placeholder(state, identity, session_id)
        .await
        .unwrap();
    let running = persist_running(state, identity, session_id).await.unwrap();
    let guard = state
        .ai_runtime()
        .admit_run(identity.run_id, RUN_GENERATION)
        .unwrap();
    let permit = AiStreamPermit {
        connection: state.try_acquire_sse().unwrap(),
        authority: StreamAuthority::new(Default::default(), Default::default(), None),
    };
    let (sender, receiver) = permit.channel();
    tokio::spawn(orchestrate(
        DurableRun {
            service: state.service.clone(),
            identity,
            running,
        },
        guard,
        PreparedProviderResponse {
            endpoint,
            ..prepared
        },
        Arc::clone(state.ai_runtime()),
        sender,
    ));
    permit.response(
        receiver,
        Some((Arc::clone(state.ai_runtime()), identity.run_id)),
    )
}
#[cfg(test)]
mod tests {
    use axum::response::IntoResponse;
    use http_body_util::BodyExt;
    use junban_ai::{ProviderPreset, descriptor};

    use super::*;

    fn preview_blocks() -> Value {
        json!([
            {
                "task_id": "00112233-4455-6677-8899-aabbccddeeff",
                "title": "First task",
                "date": "2026-08-02",
                "start": "09:00:00",
                "end": "09:30:00",
                "time_zone": "UTC",
                "estimated_minutes": 30
            },
            {
                "task_id": "11112233-4455-6677-8899-aabbccddeeff",
                "title": "Second task",
                "date": "2026-08-02",
                "start": "09:30:00",
                "end": "10:00:00",
                "time_zone": "UTC",
                "estimated_minutes": 30
            }
        ])
    }

    fn preview_last_tool(blocks: Value) -> LastTool {
        let result = ToolResultEnvelope::success(
            AUTO_SCHEDULE_PREVIEW_TOOL,
            json!({
                "date": "2026-08-02",
                "preview_only": true,
                "apply_supported": true,
                "proposed_blocks": blocks,
            }),
        );
        LastTool {
            name: AUTO_SCHEDULE_PREVIEW_TOOL.to_owned(),
            canonical_arguments: r#"{"date":"2026-08-02"}"#.to_owned(),
            result_json: Some(serde_json::to_string(&result).unwrap()),
        }
    }

    fn canonical_apply(arguments: &Value) -> String {
        validate_tool_call(AUTO_SCHEDULE_APPLY_TOOL, &arguments.to_string())
            .unwrap()
            .1
    }

    #[test]
    fn apply_auto_schedule_requires_exact_immediate_successful_preview() {
        let blocks = preview_blocks();
        let preview = preview_last_tool(blocks.clone());
        let exact = json!({"date": "2026-08-02", "blocks": blocks});
        assert!(matches_immediate_auto_schedule_preview(
            Some(&preview),
            &canonical_apply(&exact),
        ));

        let mut changed = Vec::new();

        let mut reordered_blocks = exact.clone();
        reordered_blocks["blocks"].as_array_mut().unwrap().reverse();
        changed.push(reordered_blocks);

        let mut omitted_block = exact.clone();
        omitted_block["blocks"].as_array_mut().unwrap().pop();
        changed.push(omitted_block);

        let mut added_block = exact.clone();
        added_block["blocks"].as_array_mut().unwrap().push(json!({
            "task_id": "22112233-4455-6677-8899-aabbccddeeff",
            "title": "Added task",
            "date": "2026-08-02",
            "start": "10:00:00",
            "end": "10:30:00",
            "time_zone": "UTC",
            "estimated_minutes": 30
        }));
        changed.push(added_block);

        let mut task = exact.clone();
        task["blocks"][0]["task_id"] = json!("33112233-4455-6677-8899-aabbccddeeff");
        changed.push(task);

        let mut time = exact.clone();
        time["blocks"][0]["start"] = json!("09:05:00");
        changed.push(time);

        let mut title = exact.clone();
        title["blocks"][0]["title"] = json!("Changed title");
        changed.push(title);

        let mut date = exact.clone();
        date["date"] = json!("2026-08-03");
        for block in date["blocks"].as_array_mut().unwrap() {
            block["date"] = json!("2026-08-03");
        }
        changed.push(date);

        let mut zone = exact.clone();
        zone["blocks"][0]["time_zone"] = json!("Etc/UTC");
        changed.push(zone);

        let mut minutes = exact.clone();
        minutes["blocks"][0]["estimated_minutes"] = json!(45);
        changed.push(minutes);

        for arguments in changed {
            assert!(
                !matches_immediate_auto_schedule_preview(
                    Some(&preview),
                    &canonical_apply(&arguments),
                ),
                "changed apply arguments must not match: {arguments}",
            );
        }
    }

    #[test]
    fn apply_auto_schedule_rejects_missing_failed_and_non_preview_results() {
        let blocks = preview_blocks();
        let arguments = canonical_apply(&json!({
            "date": "2026-08-02",
            "blocks": blocks.clone(),
        }));
        assert!(!matches_immediate_auto_schedule_preview(None, &arguments));

        let mut missing_result = preview_last_tool(blocks.clone());
        missing_result.result_json = None;
        assert!(!matches_immediate_auto_schedule_preview(
            Some(&missing_result),
            &arguments,
        ));

        let mut failed = preview_last_tool(blocks.clone());
        let mut failed_result: Value =
            serde_json::from_str(failed.result_json.as_deref().unwrap()).unwrap();
        failed_result["outcome"] = json!("error");
        failed.result_json = Some(failed_result.to_string());
        assert!(!matches_immediate_auto_schedule_preview(
            Some(&failed),
            &arguments,
        ));

        for field in ["preview_only", "apply_supported"] {
            let mut non_preview = preview_last_tool(blocks.clone());
            let mut result: Value =
                serde_json::from_str(non_preview.result_json.as_deref().unwrap()).unwrap();
            result["data"][field] = json!(false);
            non_preview.result_json = Some(result.to_string());
            assert!(!matches_immediate_auto_schedule_preview(
                Some(&non_preview),
                &arguments,
            ));
        }

        let mut reschedule = preview_last_tool(blocks);
        reschedule.name = "reschedule_day".to_owned();
        assert!(!matches_immediate_auto_schedule_preview(
            Some(&reschedule),
            &arguments,
        ));
    }

    #[test]
    fn ai_sse_alias_is_owned_by_chat_without_a_route_dependency() {
        let chat = include_str!("ai_chat.rs");
        let actions = include_str!("ai_response_actions.rs");
        let routes = include_str!("routes_ai_turns.rs");
        let production_chat = chat.split_once("\n#[cfg(test)]").unwrap().0;
        assert!(
            production_chat.contains("pub type AiSse = Sse<KeepAliveStream<AiResponseStream>>;")
        );
        assert!(!production_chat.contains("routes_ai_turns"));
        assert!(actions.contains("Result<AiSse, ApiError>"));
        assert!(!actions.contains("crate::routes_ai_turns::AiSse"));
        assert!(!routes.contains("pub type AiSse"));
    }

    struct PendingStream;

    impl Stream for PendingStream {
        type Item = Result<SseEvent, Infallible>;

        fn poll_next(self: Pin<&mut Self>, _context: &mut Context<'_>) -> Poll<Option<Self::Item>> {
            Poll::Pending
        }
    }

    #[test]
    fn text_reflection_retains_prefix_across_status_and_rounds() {
        let endpoint = ProviderEndpoint::resolve(
            descriptor(ProviderPreset::Custom),
            Some("http://127.0.0.1:11434/v1"),
            Some(SecretString::new("sëcret-marker")),
        )
        .unwrap();
        let mut accumulator = StreamAccumulator::new(AiRunId::new(), &endpoint);
        let public = accumulator
            .accept(NormalizedStreamEvent::TextDelta {
                text: "prefix sëcret-".into(),
            })
            .unwrap()
            .unwrap();
        assert_eq!(public.payload, json!({"text": "prefix "}));
        accumulator
            .accept(NormalizedStreamEvent::ReasoningStatus {
                label: "reasoning".into(),
            })
            .unwrap();
        accumulator.begin_round();
        assert!(
            accumulator
                .accept(NormalizedStreamEvent::TextDelta {
                    text: "marker suffix".into()
                })
                .is_err()
        );
        assert_eq!(accumulator.assistant, "prefix ");
    }

    #[test]
    fn reflection_checks_decoded_json_names_and_strings_independently() {
        let guard = SecretReflectionGuard::new(Some("synthetic-canary"));
        assert!(guard.accepts_json(r#"{"synthetic":"canary"}"#));
        assert!(!guard.accepts_json(r#"{"\u0073ynthetic-canary":true}"#));
        assert!(!guard.accepts_json(r#"{"messages":[{"text":"\u0073ynthetic-canary"}]}"#));
    }

    #[test]
    fn multiple_tools_and_assistant_bound_fail_statically() {
        let endpoint = ProviderEndpoint::resolve(
            descriptor(ProviderPreset::Ollama),
            Some("http://127.0.0.1:11434/v1"),
            None,
        )
        .unwrap();
        let mut accumulator = StreamAccumulator::new(AiRunId::new(), &endpoint);
        assert!(
            accumulator
                .accept(NormalizedStreamEvent::ToolProposed {
                    call_id: "vendor".into(),
                    provider_call_id: None,
                    name: "unsafe".into(),
                    arguments: "{}".into(),
                })
                .unwrap()
                .is_none()
        );
        let error = accumulator
            .accept(NormalizedStreamEvent::ToolProposed {
                call_id: "vendor-2".into(),
                provider_call_id: None,
                name: "unsafe".into(),
                arguments: "{}".into(),
            })
            .unwrap_err();
        assert_eq!(
            error.to_string(),
            "provider stream error: provider tool call rejected"
        );
        assert!(!error.to_string().contains("vendor"));

        let mut accumulator = StreamAccumulator::new(AiRunId::new(), &endpoint);
        accumulator.assistant = "x".repeat(AI_ASSISTANT_TEXT_BYTES_MAX);
        assert!(
            accumulator
                .accept(NormalizedStreamEvent::TextDelta { text: "x".into() })
                .is_err()
        );
    }

    #[tokio::test(flavor = "current_thread", start_paused = true)]
    async fn chat_keepalive_is_comment_only_every_fifteen_seconds() {
        let response = Sse::new(PendingStream)
            .keep_alive(chat_keep_alive())
            .into_response();
        let body = response.into_body();
        let first = tokio::spawn(async move {
            let mut body = body;
            let frame = body.frame().await.unwrap().unwrap();
            (frame.into_data().unwrap(), body)
        });
        tokio::task::yield_now().await;
        tokio::time::advance(Duration::from_secs(14)).await;
        tokio::task::yield_now().await;
        assert!(!first.is_finished());
        tokio::time::advance(Duration::from_secs(1)).await;
        let (bytes, body) = first.await.unwrap();
        assert_eq!(bytes.as_ref(), b": keepalive\n\n");

        let second = tokio::spawn(async move {
            let mut body = body;
            body.frame().await.unwrap().unwrap().into_data().unwrap()
        });
        tokio::task::yield_now().await;
        tokio::time::advance(Duration::from_secs(15)).await;
        assert_eq!(second.await.unwrap().as_ref(), b": keepalive\n\n");
    }

    #[test]
    fn response_channel_is_bounded_to_frozen_capacity() {
        assert_eq!(AI_RESPONSE_CHANNEL_CAPACITY, 64);
        let (sender, _receiver) = mpsc::channel::<()>(AI_RESPONSE_CHANNEL_CAPACITY);
        for _ in 0..AI_RESPONSE_CHANNEL_CAPACITY {
            sender.try_send(()).unwrap();
        }
        assert!(matches!(
            sender.try_send(()),
            Err(mpsc::error::TrySendError::Full(()))
        ));
    }
}
