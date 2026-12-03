use axum::{
    Extension, Json,
    extract::{Query, State},
};
use jiff::{ZonedDateTime, civil::Date};
use junban_app::{AppError, TaskListAsOf};
use junban_domain::{TaskQuery, TaskSort, TaskStatus, WorkHours};
use serde::Deserialize;
use utoipa::IntoParams;

use crate::{
    RequestId, ServerState,
    error::ApiError,
    schedule_preview::{DaySchedule, SchedulePreviewResponse},
};

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct ScheduleDateQuery {
    #[param(value_type = String, format = Date)]
    date: Date,
}

#[utoipa::path(get, path = "/api/v1/time-blocks/schedule-preview", operation_id = "preview_schedule",
    params(ScheduleDateQuery), responses((status = 200, body = SchedulePreviewResponse),
    (status = 401, body = crate::error::ErrorEnvelope), (status = 409, body = crate::error::ErrorEnvelope)),
    security(("bearer_auth" = [])))]
pub async fn preview_schedule(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    Query(query): Query<ScheduleDateQuery>,
) -> Result<Json<SchedulePreviewResponse>, ApiError> {
    let service = &state.service;
    let err = |error| ApiError::from_app(error, &request_id);
    let now = ZonedDateTime::now();
    let as_of =
        TaskListAsOf::for_local_date(query.date, now.time_zone()).map_err(|e| err(e.into()))?;
    let snapshot = service.get_sync_state().await.map_err(err)?;
    let settings = service.get_settings().await.map_err(err)?;
    let mut candidates = TaskQuery::new().with_status(TaskStatus::Pending);
    candidates.sort = TaskSort::PriorityAsc;
    candidates.limit = Some(100);
    let schedule = service
        .list_timeblocking_range(query.date, query.date)
        .await
        .map_err(err)?;
    if snapshot.revision != schedule.revision {
        return Err(err(AppError::Conflict));
    }
    let hours = settings.planning.work_hours.unwrap_or(WorkHours {
        start_minute: 540,
        end_minute: 1020,
    });
    let mut plan = DaySchedule::new(query.date, hours, &schedule);
    loop {
        let tasks = service
            .list_tasks(candidates.clone(), as_of)
            .await
            .map_err(err)?;
        if snapshot.revision != tasks.revision {
            return Err(err(AppError::Conflict));
        }
        if !plan.fill(
            tasks.tasks.iter(),
            now.time_zone().iana_name().unwrap_or("UTC"),
            u32::from(settings.timeblocking.default_duration_minutes),
            16,
        ) {
            break;
        }
        let Some(cursor) = tasks.next_cursor else {
            break;
        };
        candidates.cursor = Some(cursor);
    }
    Ok(Json(SchedulePreviewResponse {
        proposed_blocks: plan.blocks,
        revision: snapshot.revision,
        event_epoch: snapshot.event_epoch,
    }))
}
