//! Authenticated reminder delivery and wake endpoints.
use crate::{
    RequestId, ServerState,
    authz::Principal,
    dto::{
        AcquireReminderLeaseRequest, ClaimRemindersRequest, ClaimRemindersResponse,
        MarkOwnerLostRemindersRequest, MarkOwnerLostRemindersResponse, MutationResponse,
        ReleaseReminderLeaseRequest, ReminderDeliveryLeaseDto, ReminderListResponse,
        ReminderOccurrenceDto, RenewReminderLeaseRequest, RescheduleReminderRequest,
        SettleReminderDeliveredRequest, SettleReminderFailedRequest,
    },
    error::{ApiError, extract_json, operation_id, parse_path_id, validation_error},
    native_reminders::NativeAvailability,
    reminder_wake::open_reminder_sse_stream,
    routes::stream_permit,
};
use axum::{
    Json,
    extract::{Extension, Path as AxumPath, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
};
use junban_app::AppError;
use junban_domain::{ReminderChannel, ReminderFenceTerm, TaskId, ValidationError};

/// Serialize the preference check and lease/claim write against native
/// takeover. Release and settlement must stay open for draining browser work.
async fn admit_browser_delivery<'a>(
    state: &'a ServerState,
    request_id: &RequestId,
) -> Result<tokio::sync::MutexGuard<'a, NativeAvailability>, ApiError> {
    let native = state.reminder_wakes.native.lock().await;
    let preferences = state
        .service
        .reminder_preferences()
        .await
        .map_err(|error| ApiError::from_app(error, request_id))?;
    let channels = preferences.channels.as_slice();
    if matches!(*native, NativeAvailability::Delivering(_))
        || (native.has_priority() && channels.contains(&ReminderChannel::Native))
    {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "conflict",
            "native reminder delivery has lease priority",
            true,
            request_id,
        ));
    }
    if !channels.iter().any(|channel| match channel {
        ReminderChannel::InApp | ReminderChannel::WebNotification => true,
        ReminderChannel::Sound => preferences.sound_enabled && preferences.reminder_sound,
        ReminderChannel::Native => false,
    }) {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "conflict",
            "no browser reminder channel is enabled",
            true,
            request_id,
        ));
    }
    Ok(native)
}

async fn reject_native_fence(
    state: &ServerState,
    term: &ReminderFenceTerm,
    request_id: &RequestId,
) -> Result<(), ApiError> {
    let native = state.reminder_wakes.native.lock().await;
    if matches!(&*native, NativeAvailability::Delivering(owner) if owner == term) {
        return Err(ApiError::from_app(AppError::Conflict, request_id));
    }
    Ok(())
}

// ── reminders ──────────────────────────────────────────────────────────────

fn parse_fence_term(
    raw: &str,
    request_id: &RequestId,
) -> Result<junban_domain::ReminderFenceTerm, ApiError> {
    junban_domain::ReminderFenceTerm::parse(raw).map_err(|e| validation_error(e, request_id))
}

#[utoipa::path(
    get,
    path = "/api/v1/tasks/{task_id}/reminders",
    operation_id = "list_task_reminders",
    params(("task_id" = String, Path, format = Uuid)),
    responses(
        (status = 200, body = ReminderListResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 404, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_task_reminders(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(task_id): AxumPath<String>,
) -> Result<Json<ReminderListResponse>, ApiError> {
    let task_id = parse_path_id(&task_id, TaskId::parse, &request_id)?;
    let reminders = state
        .service
        .list_task_reminders(task_id)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(ReminderListResponse {
        reminders: reminders
            .into_iter()
            .map(ReminderOccurrenceDto::from)
            .collect(),
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/tasks/{task_id}/reminders/reschedule",
    operation_id = "reschedule_reminder",
    request_body = RescheduleReminderRequest,
    params(
        ("task_id" = String, Path, format = Uuid),
        ("Idempotency-Key" = String, Header, format = Uuid)
    ),
    responses(
        (status = 200, body = MutationResponse),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 404, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn reschedule_reminder(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(task_id): AxumPath<String>,
    headers: HeaderMap,
    payload: Result<Json<RescheduleReminderRequest>, JsonRejection>,
) -> Result<Json<MutationResponse>, ApiError> {
    let task_id = parse_path_id(&task_id, TaskId::parse, &request_id)?;
    let operation_id = operation_id(&headers, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    let mutation = state
        .service
        .reschedule_reminder(operation_id, task_id, payload.remind_at)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

#[utoipa::path(
    post,
    path = "/api/v1/tasks/{task_id}/reminders/dismiss",
    operation_id = "dismiss_reminder",
    params(
        ("task_id" = String, Path, format = Uuid),
        ("Idempotency-Key" = String, Header, format = Uuid)
    ),
    responses(
        (status = 200, body = MutationResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 404, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn dismiss_reminder(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(task_id): AxumPath<String>,
    headers: HeaderMap,
) -> Result<Json<MutationResponse>, ApiError> {
    let task_id = parse_path_id(&task_id, TaskId::parse, &request_id)?;
    let operation_id = operation_id(&headers, &request_id)?;
    let mutation = state
        .service
        .dismiss_reminder(operation_id, task_id)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

#[utoipa::path(
    post,
    path = "/api/v1/reminders/lease",
    operation_id = "acquire_reminder_lease",
    request_body = AcquireReminderLeaseRequest,
    responses(
        (status = 200, body = ReminderDeliveryLeaseDto),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn acquire_reminder_lease(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    payload: Result<Json<AcquireReminderLeaseRequest>, JsonRejection>,
) -> Result<Json<ReminderDeliveryLeaseDto>, ApiError> {
    let payload = extract_json(payload, &request_id)?;
    let _admission = admit_browser_delivery(&state, &request_id).await?;
    let lease = state
        .service
        .acquire_reminder_lease(payload.lease_secs)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    state.notify_reminder_wake();
    Ok(Json(lease.into()))
}

#[utoipa::path(
    post,
    path = "/api/v1/reminders/lease/renew",
    operation_id = "renew_reminder_lease",
    request_body = RenewReminderLeaseRequest,
    responses(
        (status = 200, body = ReminderDeliveryLeaseDto),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn renew_reminder_lease(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    payload: Result<Json<RenewReminderLeaseRequest>, JsonRejection>,
) -> Result<Json<ReminderDeliveryLeaseDto>, ApiError> {
    let payload = extract_json(payload, &request_id)?;
    let fence_term = parse_fence_term(&payload.fence_term, &request_id)?;
    let _admission = admit_browser_delivery(&state, &request_id).await?;
    let lease = state
        .service
        .renew_reminder_lease(fence_term, payload.lease_secs)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    state.notify_reminder_wake();
    Ok(Json(lease.into()))
}

#[utoipa::path(
    post,
    path = "/api/v1/reminders/lease/release",
    operation_id = "release_reminder_lease",
    request_body = ReleaseReminderLeaseRequest,
    responses(
        (status = 204),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn release_reminder_lease(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    Extension(principal): Extension<Principal>,
    payload: Result<Json<ReleaseReminderLeaseRequest>, JsonRejection>,
) -> Result<StatusCode, ApiError> {
    let payload = extract_json(payload, &request_id)?;
    let fence_term = parse_fence_term(&payload.fence_term, &request_id)?;
    reject_native_fence(&state, &fence_term, &request_id).await?;
    if principal == Principal::Desktop {
        state
            .service
            .release_desktop_reminder_lease(fence_term)
            .await
    } else {
        state.service.release_reminder_lease(fence_term).await
    }
    .map_err(|error| ApiError::from_app(error, &request_id))?;
    state.notify_reminder_wake();
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    post,
    path = "/api/v1/reminders/claim",
    operation_id = "claim_due_reminders",
    request_body = ClaimRemindersRequest,
    responses(
        (status = 200, body = ClaimRemindersResponse),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn claim_due_reminders(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    payload: Result<Json<ClaimRemindersRequest>, JsonRejection>,
) -> Result<Json<ClaimRemindersResponse>, ApiError> {
    let payload = extract_json(payload, &request_id)?;
    let fence_term = parse_fence_term(&payload.fence_term, &request_id)?;
    let _admission = admit_browser_delivery(&state, &request_id).await?;
    let reminders = state
        .service
        .claim_due_reminders(fence_term, payload.limit, payload.claim_secs)
        .await
        .map_err(|error| match error {
            AppError::Conflict => ApiError::new(
                StatusCode::CONFLICT,
                "conflict",
                "reminder lease is no longer current",
                true,
                &request_id,
            ),
            other => ApiError::from_app(other, &request_id),
        })?;
    state.notify_reminder_wake();
    Ok(Json(ClaimRemindersResponse {
        reminders: reminders.into_iter().map(Into::into).collect(),
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/reminders/settle/delivered",
    operation_id = "settle_reminder_delivered",
    request_body = SettleReminderDeliveredRequest,
    responses(
        (status = 204),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 404, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn settle_reminder_delivered(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    payload: Result<Json<SettleReminderDeliveredRequest>, JsonRejection>,
) -> Result<StatusCode, ApiError> {
    let payload = extract_json(payload, &request_id)?;
    let fence_term = parse_fence_term(&payload.fence_term, &request_id)?;
    let task_id = TaskId::parse(&payload.task_id).map_err(|e| validation_error(e, &request_id))?;
    reject_native_fence(&state, &fence_term, &request_id).await?;
    let channel = ReminderChannel::from(payload.channel);
    if channel == ReminderChannel::Native {
        return Err(validation_error(
            ValidationError::Invalid {
                field: "channel",
                reason: "native delivery is settled by the desktop owner",
            },
            &request_id,
        ));
    }
    state
        .service
        .settle_reminder_delivered(
            fence_term,
            task_id,
            payload.remind_at,
            payload.claim_attempt,
            channel,
        )
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    state.notify_reminder_wake();
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    post,
    path = "/api/v1/reminders/settle/failed",
    operation_id = "settle_reminder_failed",
    request_body = SettleReminderFailedRequest,
    responses(
        (status = 204),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 404, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn settle_reminder_failed(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    payload: Result<Json<SettleReminderFailedRequest>, JsonRejection>,
) -> Result<StatusCode, ApiError> {
    let payload = extract_json(payload, &request_id)?;
    let fence_term = parse_fence_term(&payload.fence_term, &request_id)?;
    let task_id = TaskId::parse(&payload.task_id).map_err(|e| validation_error(e, &request_id))?;
    reject_native_fence(&state, &fence_term, &request_id).await?;
    state
        .service
        .settle_reminder_failed(
            fence_term,
            task_id,
            payload.remind_at,
            payload.claim_attempt,
            payload.error.into(),
        )
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    state.notify_reminder_wake();
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    post,
    path = "/api/v1/reminders/owner-lost",
    operation_id = "mark_owner_lost_reminders",
    request_body = MarkOwnerLostRemindersRequest,
    responses(
        (status = 200, body = MarkOwnerLostRemindersResponse),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn mark_owner_lost_reminders(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    payload: Result<Json<MarkOwnerLostRemindersRequest>, JsonRejection>,
) -> Result<Json<MarkOwnerLostRemindersResponse>, ApiError> {
    let payload = extract_json(payload, &request_id)?;
    let fence_term = parse_fence_term(&payload.fence_term, &request_id)?;
    reject_native_fence(&state, &fence_term, &request_id).await?;
    let marked = state
        .service
        .mark_owner_lost_reminders(fence_term, payload.limit)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    state.notify_reminder_wake();
    Ok(Json(MarkOwnerLostRemindersResponse { marked }))
}

#[utoipa::path(
    get,
    path = "/api/v1/reminders/events",
    operation_id = "reminder_events",
    responses(
        (
            status = 200,
            description = "Ephemeral reminder wake stream (not revisioned task events)",
            content_type = "text/event-stream",
            body = crate::reminder_wake::ReminderWakeEventDto
        ),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn reminder_events(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    Extension(authority): Extension<crate::sse::StreamAuthority>,
) -> Result<impl IntoResponse, ApiError> {
    let permit = stream_permit(&state, &request_id)?;

    // Subscribe before the immediate snapshot so live wakes stay queued.
    let receiver = state.reminder_wakes.subscribe();
    Ok(open_reminder_sse_stream(
        std::sync::Arc::clone(&state.reminder_wakes),
        receiver,
        authority,
        permit,
        std::sync::Arc::clone(&state.active_forwarders),
    ))
}
