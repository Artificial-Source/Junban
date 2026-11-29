//! Read-only recurrence projection from a versioned domain task.

use axum::{
    Json,
    extract::{Extension, Path as AxumPath, State, rejection::JsonRejection},
};
use jiff::{Timestamp, civil::Date};
use junban_app::AppError;
use junban_domain::{LocalDueTime, RecurrenceRule, TaskId, TaskStatus, ValidationError};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::server_as_of_date;
use crate::{
    RequestId, ServerState,
    dto::LocalDueTimeDto,
    error::{ApiError, extract_json, parse_path_id, validation_error},
};

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct RecurrencePreviewRequest {
    pub base_revision: u64,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    #[schema(required = true, nullable = true)]
    pub recurrence_rule: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    #[schema(value_type = Option<String>, format = Date, required = true, nullable = true)]
    pub due_date: Option<Date>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    #[schema(required = true, nullable = true)]
    pub due_time: Option<LocalDueTimeDto>,
}

#[derive(Debug, Serialize, ToSchema)]
pub(crate) struct RecurrencePreviewOccurrence {
    #[schema(value_type = String, format = Date)]
    pub due_date: Date,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due_time: Option<LocalDueTimeDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(value_type = Option<String>, format = DateTime)]
    pub due_instant: Option<Timestamp>,
}

#[derive(Debug, Serialize, ToSchema)]
pub(crate) struct RecurrencePreviewResponse {
    pub base_revision: u64,
    #[schema(value_type = String, format = Date)]
    pub as_of_date: Date,
    #[schema(max_items = 3)]
    pub occurrences: Vec<RecurrencePreviewOccurrence>,
}

#[utoipa::path(
    post,
    path = "/api/v1/tasks/{task_id}/recurrence-preview",
    operation_id = "preview_task_recurrence",
    params(("task_id" = String, Path, format = Uuid)),
    request_body = RecurrencePreviewRequest,
    responses(
        (status = 200, body = RecurrencePreviewResponse),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 403, body = crate::error::ErrorEnvelope),
        (status = 404, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub(crate) async fn preview_task_recurrence(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(task_id): AxumPath<String>,
    payload: Result<Json<RecurrencePreviewRequest>, JsonRejection>,
) -> Result<Json<RecurrencePreviewResponse>, ApiError> {
    let task_id = parse_path_id(&task_id, TaskId::parse, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    let task = state
        .service
        .get_task(task_id)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    if task.revision != payload.base_revision || task.status != TaskStatus::Pending {
        return Err(ApiError::from_app(AppError::Conflict, &request_id));
    }
    let as_of_date = server_as_of_date();
    let due_time = payload
        .due_time
        .map(|value| LocalDueTime::parse(&value.time, &value.time_zone))
        .transpose()
        .map_err(|error| validation_error(error, &request_id))?;
    if due_time.is_some() && payload.due_date.is_none() {
        return Err(validation_error(
            ValidationError::Invalid {
                field: "due_time",
                reason: "due_time requires due_date",
            },
            &request_id,
        ));
    }
    let occurrences = if let Some(rule) = payload.recurrence_rule {
        let rule =
            RecurrenceRule::new(&rule).map_err(|error| validation_error(error, &request_id))?;
        task.preview_recurrence(rule, payload.due_date, due_time, as_of_date)
            .map_err(|error| validation_error(error, &request_id))?
            .into_iter()
            .map(|next| RecurrencePreviewOccurrence {
                due_date: next.due_date,
                due_time: next.due_time.as_ref().map(LocalDueTimeDto::from),
                due_instant: next.due_instant,
            })
            .collect()
    } else {
        Vec::new()
    };
    Ok(Json(RecurrencePreviewResponse {
        base_revision: task.revision,
        as_of_date,
        occurrences,
    }))
}

#[cfg(test)]
mod tests {
    use super::RecurrencePreviewRequest;

    #[test]
    fn recurrence_preview_schedule_requires_explicit_nulls() {
        let body = serde_json::json!({
            "base_revision": 17,
            "recurrence_rule": null,
            "due_date": null,
            "due_time": null,
        });
        let schedule: RecurrencePreviewRequest = serde_json::from_value(body.clone()).unwrap();
        assert_eq!(schedule.base_revision, 17);
        assert!(schedule.recurrence_rule.is_none());
        assert!(schedule.due_date.is_none());
        assert!(schedule.due_time.is_none());
        for field in ["recurrence_rule", "due_date", "due_time"] {
            let mut incomplete = body.clone();
            incomplete.as_object_mut().unwrap().remove(field);
            assert!(serde_json::from_value::<RecurrencePreviewRequest>(incomplete).is_err());
        }
    }
}
