//! Preview a schedule for the requested day using workspace data; a preview
//! is not a committed replan.

use axum::{
    Extension, Json,
    extract::{Query, State, rejection::QueryRejection},
    http::StatusCode,
};
use jiff::{ZonedDateTime, civil::Date};
use junban_app::{AppError, TaskListAsOf};
use junban_domain::{TaskQuery, TaskStatus, WorkHours};
use serde::Deserialize;
use utoipa::IntoParams;

use crate::{
    RequestId, ServerState,
    error::ApiError,
    schedule_preview::{DaySchedule, ScheduleError, SchedulePreviewResponse},
};

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct ScheduleDateQuery {
    #[param(value_type = String, format = Date)]
    date: Date,
}

#[utoipa::path(get, path = "/api/v1/time-blocks/schedule-preview", operation_id = "preview_schedule",
    params(ScheduleDateQuery), responses((status = 200, body = SchedulePreviewResponse),
    (status = 400, body = crate::error::ErrorEnvelope), (status = 401, body = crate::error::ErrorEnvelope),
    (status = 403, body = crate::error::ErrorEnvelope), (status = 409, body = crate::error::ErrorEnvelope),
    (status = 413, body = crate::error::ErrorEnvelope), (status = 422, body = crate::error::ErrorEnvelope),
    (status = 503, body = crate::error::ErrorEnvelope)),
    security(("bearer_auth" = [])))]
pub async fn preview_schedule(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    query: Result<Query<ScheduleDateQuery>, QueryRejection>,
) -> Result<Json<SchedulePreviewResponse>, ApiError> {
    let Query(query) = query.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "validation_error",
            "request validation failed",
            false,
            &request_id,
        )
        .with_field("date", "use a real YYYY-MM-DD date")
    })?;
    let service = &state.service;
    let err = |error| ApiError::from_app(error, &request_id);
    let now = ZonedDateTime::now();
    let as_of =
        TaskListAsOf::for_local_date(query.date, now.time_zone()).map_err(|e| err(e.into()))?;
    let snapshot = service.get_sync_state().await.map_err(err)?;
    let settings = service.get_settings().await.map_err(err)?;
    let mut candidates = TaskQuery::new().with_status(TaskStatus::Pending);
    candidates.limit = Some(100);
    let hours = settings.planning.work_hours.unwrap_or(WorkHours::DEFAULT);
    let schedule = DaySchedule::load(service, query.date, hours, now.time_zone())
        .await
        .map_err(|error| match error {
            ScheduleError::Read(error) => err(error),
            ScheduleError::InvalidReservation { field, id, message } => ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "invalid_schedule_reservation",
                message,
                false,
                &request_id,
            )
            .with_field(field, id),
        })?;
    if snapshot.revision != schedule.revision {
        return Err(err(AppError::Conflict));
    }
    let mut review = schedule.review(u32::from(settings.timeblocking.grid_interval_minutes));
    loop {
        let tasks = service
            .list_tasks(candidates.clone(), as_of)
            .await
            .map_err(err)?;
        if snapshot.revision != tasks.revision {
            return Err(err(AppError::Conflict));
        }
        review.consider(
            tasks.tasks,
            now.date(),
            u32::from(settings.timeblocking.default_duration_minutes),
        );
        let Some(cursor) = tasks.next_cursor else {
            break;
        };
        candidates.cursor = Some(cursor);
    }
    Ok(Json(review.finish(snapshot)))
}
