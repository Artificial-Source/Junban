//! HTTP error envelope and application-error mapping.

use std::collections::BTreeMap;

use axum::{
    Json,
    extract::{
        Query,
        rejection::{JsonRejection, QueryRejection},
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use junban_app::AppError;
use junban_domain::{OperationId, ValidationError};

use crate::{MAX_BODY_BYTES, RequestId};

#[derive(Debug, serde::Serialize, utoipa::ToSchema)]
pub struct ErrorEnvelope {
    pub error: ErrorBody,
    pub request_id: String,
}

#[derive(Debug, serde::Serialize, utoipa::ToSchema)]
pub struct ErrorBody {
    pub code: &'static str,
    pub message: String,
    pub retryable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fields: Option<BTreeMap<String, String>>,
}

#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub envelope: ErrorEnvelope,
}

impl ApiError {
    pub fn new(
        status: StatusCode,
        code: &'static str,
        message: impl Into<String>,
        retryable: bool,
        request_id: &RequestId,
    ) -> Self {
        Self {
            status,
            envelope: ErrorEnvelope {
                error: ErrorBody {
                    code,
                    message: message.into(),
                    retryable,
                    fields: None,
                },
                request_id: request_id.0.clone(),
            },
        }
    }

    pub fn with_field(mut self, field: impl Into<String>, message: impl Into<String>) -> Self {
        self.envelope
            .error
            .fields
            .get_or_insert_with(BTreeMap::new)
            .insert(field.into(), message.into());
        self
    }

    pub fn from_app(error: AppError, request_id: &RequestId) -> Self {
        match error {
            AppError::Validation(error) => validation_error(error, request_id),
            AppError::NotFound => Self::new(
                StatusCode::NOT_FOUND,
                "not_found",
                "resource was not found",
                false,
                request_id,
            ),
            AppError::Conflict => Self::new(
                StatusCode::CONFLICT,
                "conflict",
                "operation conflicts with current state",
                false,
                request_id,
            ),
            AppError::UnsupportedPluginImport(import) => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "unsupported_plugin_import",
                import.to_string(),
                false,
                request_id,
            ),
            AppError::ImportFingerprintMismatch => Self::new(
                StatusCode::CONFLICT,
                "conflict",
                "The file changed. Preview it again.",
                false,
                request_id,
            )
            .with_field("fingerprint", "The file changed. Preview it again."),
            AppError::IdempotencyMismatch => Self::new(
                StatusCode::CONFLICT,
                "idempotency_mismatch",
                "Idempotency-Key was already used for a different request",
                false,
                request_id,
            ),
            AppError::OperationTooLarge => Self::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "operation_too_large",
                "operation exceeds size or row limits",
                false,
                request_id,
            ),
            AppError::ResultLimitExceeded => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "result_limit_exceeded",
                "query result exceeds the allowed limit",
                false,
                request_id,
            ),
            AppError::Busy => Self::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "storage_busy",
                "storage is busy; nothing was saved, try again",
                true,
                request_id,
            ),
            AppError::Storage => Self::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "storage_unavailable",
                "storage is temporarily unavailable",
                true,
                request_id,
            ),
            AppError::RestoreRolledBack => Self::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "restore_rolled_back",
                "Restore did not finish. Your original tasks and settings were restored. Restart Junban to continue.",
                false,
                request_id,
            ),
            AppError::CatastrophicRestore => Self::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "recovery_required",
                "restore failed and database recovery is required",
                false,
                request_id,
            ),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(self.envelope)).into_response()
    }
}

pub fn validation_error(error: ValidationError, request_id: &RequestId) -> ApiError {
    // Field details carry the stable machine-facing reason. The top-level message stays generic,
    // except for a name the person typed: there the sentence is the only useful explanation.
    let message = match &error {
        ValidationError::UnknownName { .. } | ValidationError::AmbiguousName { .. } => {
            error.to_string()
        }
        _ => "request validation failed".to_owned(),
    };
    let detail = match &error {
        ValidationError::InvalidId { .. } => "must be a UUID".to_owned(),
        ValidationError::EmptyTitle => "must not be empty".to_owned(),
        ValidationError::TitleTooLong { max } => format!("must contain at most {max} characters"),
        ValidationError::Empty { .. } => "must not be empty".to_owned(),
        ValidationError::TooLong { max, .. } => format!("must contain at most {max} characters"),
        ValidationError::TooSmall { min, .. } => format!("must be at least {min}"),
        ValidationError::OutOfRange { min, max, .. } => format!("must be between {min} and {max}"),
        ValidationError::InvalidFormat { expected, .. } => format!("must match {expected}"),
        ValidationError::Invalid { reason, .. } => (*reason).to_owned(),
        ValidationError::TooMany { count, max, .. } => {
            format!("contains {count} items; at most {max} are allowed")
        }
        ValidationError::Duplicate { .. } => "contains duplicate values".to_owned(),
        ValidationError::Cycle { .. } => "would create a cycle".to_owned(),
        ValidationError::IncompletePermutation { .. } => {
            "is not a complete permutation of the expected scope".to_owned()
        }
        ValidationError::UnknownName { .. } => "matches nothing".to_owned(),
        ValidationError::AmbiguousName { .. } => "matches more than one".to_owned(),
    };
    ApiError::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        "validation_error",
        message,
        false,
        request_id,
    )
    .with_field(error.field(), detail)
}

pub fn operation_id(headers: &HeaderMap, request_id: &RequestId) -> Result<OperationId, ApiError> {
    let raw = headers
        .get("idempotency-key")
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| {
            ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "validation_error",
                "request validation failed",
                false,
                request_id,
            )
            .with_field(
                "idempotency_key",
                "a UUID Idempotency-Key header is required",
            )
        })?;
    OperationId::parse(raw).map_err(|error| validation_error(error, request_id))
}

pub fn extract_json<T>(
    payload: Result<Json<T>, JsonRejection>,
    request_id: &RequestId,
) -> Result<T, ApiError> {
    extract_json_with_limit(payload, request_id, MAX_BODY_BYTES)
}

/// Report only a known field, never the failed value or the extractor's raw diagnostic.
pub fn extract_task_json<T>(
    payload: Result<Json<T>, JsonRejection>,
    request_id: &RequestId,
) -> Result<T, ApiError> {
    use serde_path_to_error::Segment;
    use std::error::Error;

    if let Err(JsonRejection::JsonDataError(rejection)) = &payload {
        let mut source = rejection.source();
        while let Some(error) = source {
            if let Some(error) =
                error.downcast_ref::<serde_path_to_error::Error<serde_json::Error>>()
            {
                let mut path = error.path().iter();
                if matches!(path.next(), Some(Segment::Map { key }) if key == "due_date")
                    && path.next().is_none()
                {
                    return Err(ApiError::new(
                        StatusCode::BAD_REQUEST,
                        "invalid_json",
                        "request body contains an invalid due date",
                        false,
                        request_id,
                    )
                    .with_field("due_date", "use a real YYYY-MM-DD date"));
                }
                break;
            }
            source = error.source();
        }
    }
    extract_json(payload, request_id)
}

/// Decode a JSON body rejection using the effective transport ceiling for this route.
pub fn extract_json_with_limit<T>(
    payload: Result<Json<T>, JsonRejection>,
    request_id: &RequestId,
    max_bytes: usize,
) -> Result<T, ApiError> {
    payload.map(|Json(value)| value).map_err(|rejection| {
        if rejection.status() == StatusCode::PAYLOAD_TOO_LARGE {
            ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "body_too_large",
                format!("request body must not exceed {max_bytes} bytes"),
                false,
                request_id,
            )
        } else {
            ApiError::new(
                StatusCode::BAD_REQUEST,
                "invalid_json",
                "request body must be valid JSON",
                false,
                request_id,
            )
        }
    })
}

/// Map query extractor failures to the documented stable 422 envelope.
pub fn extract_query<T>(
    query: Result<Query<T>, QueryRejection>,
    request_id: &RequestId,
) -> Result<T, ApiError> {
    query.map(|Query(value)| value).map_err(|_| {
        ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "validation_error",
            "request validation failed",
            false,
            request_id,
        )
        .with_field("query", "must be a valid query string for this route")
    })
}

pub fn parse_path_id<T, F>(raw: &str, parse: F, request_id: &RequestId) -> Result<T, ApiError>
where
    F: FnOnce(&str) -> Result<T, ValidationError>,
{
    parse(raw).map_err(|error| validation_error(error, request_id))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mapped(error: AppError) -> (StatusCode, &'static str, bool) {
        let api = ApiError::from_app(error, &RequestId("request".to_owned()));
        (
            api.status,
            api.envelope.error.code,
            api.envelope.error.retryable,
        )
    }

    #[test]
    fn a_refused_admission_is_busy_and_a_failed_command_is_unavailable() {
        // Busy: refused before it was accepted, so nothing ran. Unavailable: it may have run.
        assert_eq!(
            mapped(AppError::Busy),
            (StatusCode::SERVICE_UNAVAILABLE, "storage_busy", true)
        );
        assert_eq!(
            mapped(AppError::Storage),
            (StatusCode::SERVICE_UNAVAILABLE, "storage_unavailable", true)
        );
    }

    #[test]
    fn repository_busy_stays_distinct_from_storage_failure() {
        assert_eq!(
            mapped(junban_app::RepositoryError::Busy.into()).1,
            "storage_busy"
        );
        assert_eq!(
            mapped(junban_app::RepositoryError::Storage("worker did not reply".into()).into()).1,
            "storage_unavailable"
        );
    }
}
