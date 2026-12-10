//! Settings → Data controls for daily automatic backups.
//!
//! Operator-only. The on/off choice is kept out of the general settings PATCH so an
//! automation credential with settings access cannot quietly turn the safety net off.

use axum::{
    Json,
    extract::{Extension, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
};
use junban_domain::SettingsPatch;
use junban_storage::{AutomaticBackupRemoval, list_automatic_backups};

use super::{recovery, staged_artifact_permit};
use crate::dto::{
    AutomaticBackupsResponse, RestoreAutomaticBackupRequest, RestoreResponse,
    SetAutomaticBackupsRequest,
};
use crate::error::{ApiError, extract_json, operation_id};
use crate::{RequestId, ServerState};

#[utoipa::path(
    get,
    path = "/api/v1/backup/automatic",
    operation_id = "get_automatic_backups",
    responses(
        (status = 200, body = AutomaticBackupsResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 403, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_automatic_backups(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
) -> Result<Json<AutomaticBackupsResponse>, ApiError> {
    status(&state, &request_id).await.map(Json)
}

#[utoipa::path(
    put,
    path = "/api/v1/backup/automatic",
    operation_id = "set_automatic_backups",
    request_body = SetAutomaticBackupsRequest,
    responses(
        (status = 200, body = AutomaticBackupsResponse),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 403, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    params(("Idempotency-Key" = String, Header, format = Uuid, description = "UUID operation id")),
    security(("bearer_auth" = []))
)]
pub async fn set_automatic_backups(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    headers: HeaderMap,
    payload: Result<Json<SetAutomaticBackupsRequest>, JsonRejection>,
) -> Result<Json<AutomaticBackupsResponse>, ApiError> {
    let operation_id = operation_id(&headers, &request_id)?;
    let request = extract_json(payload, &request_id)?;
    let patch = SettingsPatch {
        automatic_backups: Some(request.enabled),
        ..SettingsPatch::default()
    };
    state
        .service
        .patch_settings(operation_id, patch)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    status(&state, &request_id).await.map(Json)
}

#[utoipa::path(
    delete,
    path = "/api/v1/backup/automatic",
    operation_id = "delete_automatic_backups",
    responses(
        (status = 200, body = AutomaticBackupsResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 403, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn delete_automatic_backups(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
) -> Result<Json<AutomaticBackupsResponse>, ApiError> {
    const UNCERTAIN: &str =
        "could not confirm deletion of all automatic backups; some may already have been removed";
    let staging = staged_artifact_permit(&state, &request_id).await?;
    let owner = state.clone();
    // Disconnecting cannot separate recording the intent from carrying it out.
    let deleted = tokio::spawn(async move {
        let day = owner.automatic_backups.now().date();
        owner
            .automatic_backups
            .repository
            .skip_automatic_backup_on(day)
            .await
            .map_err(|_| {
                "could not record the deletion decision; no backups were removed".to_owned()
            })?;
        tokio::task::spawn_blocking(move || {
            // The lease and the profile lock outlive even a cancelled HTTP waiter.
            let _staging = staging;
            let _profile_lock = owner.service;
            let files = AutomaticBackupRemoval::collect(&owner.profile_dir).map_err(|_| {
                "could not list the automatic backups for deletion; none were removed".to_owned()
            })?;
            let Some(files) = files else { return Ok(0) };
            #[cfg(test)]
            if let Some(pause) = owner.test_hooks.backups_enumerated.lock().unwrap().take() {
                pause();
            }
            // The cleanup report contains a count and error classes, never file paths.
            files.remove_all().map_err(|error| error.to_string())
        })
        .await
        .map_err(|_| UNCERTAIN.to_owned())?
    })
    .await
    .map_err(|_| storage_error(&request_id, UNCERTAIN))?;
    deleted.map_err(|message| storage_error(&request_id, &message))?;
    status(&state, &request_id).await.map(Json)
}

#[utoipa::path(
    post,
    path = "/api/v1/backup/automatic/restore",
    operation_id = "restore_automatic_backup",
    request_body = RestoreAutomaticBackupRequest,
    responses(
        (status = 200, body = RestoreResponse),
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
pub async fn restore_automatic_backup(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    payload: Result<Json<RestoreAutomaticBackupRequest>, JsonRejection>,
) -> Result<Json<RestoreResponse>, ApiError> {
    // The server builds the file name from a parsed date, so no path is ever supplied.
    let date = extract_json(payload, &request_id)?.date;
    recovery::restore_automatic_backup(state, request_id, date).await
}

async fn status(
    state: &ServerState,
    request_id: &RequestId,
) -> Result<AutomaticBackupsResponse, ApiError> {
    let settings = state
        .service
        .get_settings()
        .await
        .map_err(|error| ApiError::from_app(error, request_id))?;
    let profile_dir = state.profile_dir.clone();
    let backups = tokio::task::spawn_blocking(move || list_automatic_backups(&profile_dir))
        .await
        .map_err(std::io::Error::other)
        .and_then(|listed| listed)
        .map_err(|_| storage_error(request_id, "could not list automatic backups"))?;
    Ok(AutomaticBackupsResponse {
        enabled: settings.automatic_backups,
        backups: backups.into_iter().map(Into::into).collect(),
        last_failure_at: state.automatic_backups.last_failure(),
    })
}

fn storage_error(request_id: &RequestId, message: &str) -> ApiError {
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "storage_error",
        message,
        true,
        request_id,
    )
}
