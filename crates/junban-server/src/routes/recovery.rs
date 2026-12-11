//! Backup validation, restore cutover and recovery-mode handlers.

use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::Arc,
};

use axum::{
    Json,
    body::Body,
    extract::{Extension, State},
    http::{HeaderMap, StatusCode, header},
    response::{Html, IntoResponse, Response},
};
use http_body_util::BodyExt;
use jiff::civil::Date;
use junban_app::{AppError, StagedFile};
use junban_domain::TaskId;
use junban_storage::{copy_automatic_backup_for_restore, ensure_private_dir};
use tokio::io::AsyncWriteExt;

use super::{
    health_response, maintenance_status_response, recovery_status_response, staged_artifact_permit,
};
use crate::dto::{
    HealthResponse, MaintenanceStatusResponse, RecoveryStatusResponse, RestoreResponse,
};
use crate::error::{ApiError, validation_error};
use crate::maintenance::RestorePermit;
use crate::{RecoveryState, RequestId, ServerState, StagedArtifactPermit};

pub(crate) async fn recovery_ui(
    State(state): State<RecoveryState>,
    headers: HeaderMap,
) -> Html<&'static str> {
    macro_rules! document {
        ($auth:literal, $controls:literal) => { concat!(r#"<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Junban recovery</title></head>
<body>
<main>
  <h1>Junban recovery</h1>
  <p>The database could not be opened. Restore a complete Junban backup, then restart the server.</p>
  <form id="restore-form">
"#, $auth, r#"
    <label>Complete backup <input id="backup" type="file" accept=".junban-backup,application/octet-stream" required></label>
    <label><input type="checkbox" required> I understand this replaces the current database.</label>
    <button type="submit">Restore backup</button>
  </form>
  <p id="result" role="status" aria-live="polite"></p>
"#, $controls, r#"
</main>
<script src="/recovery.js" defer></script>
</body>
</html>"#) };
    }
    Html(
        if state
            .desktop_session
            .as_ref()
            .is_some_and(|s| s.native_document(&headers))
        {
            document!(
                "",
                r#"<button id="restart" hidden>Restart Junban</button>
  <button id="quit">Quit Junban</button>"#
            )
        } else {
            document!(
                r#"<label>Access token <input id="token" type="password" autocomplete="off" required></label>"#,
                ""
            )
        },
    )
}

pub(crate) fn restart_ui() -> Html<&'static str> {
    Html(
        r#"<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Restart Junban</title></head>
<body><main>
  <h1>Restart Junban</h1>
  <p>Restart Junban to reopen this workspace after restore.</p>
  <button id="restart">Restart Junban</button>
  <button id="quit">Quit Junban</button>
  <p id="result" role="status" aria-live="polite"></p>
</main><script src="/recovery.js" defer></script></body></html>"#,
    )
}

pub(crate) async fn recovery_script() -> Response {
    const SCRIPT: &str = r#"const form=document.getElementById('restore-form');
const result=document.getElementById('result');
const restart=document.getElementById('restart');
function showRestart(){
  result.textContent='Restore complete or restart required. Restart Junban before continuing.';
  form.hidden=true;
  if(restart) restart.hidden=false;
}
async function checkStatus(){
  try {
    const response=await fetch('/api/v1/recovery/status',{cache:'no-store'});
    if(response.ok && (await response.json()).restart_required) showRestart();
  } catch (_) { /* Keep the restore form available. */ }
}
if(restart) restart.addEventListener('click',async()=>{
  try { await window.__TAURI_INTERNALS__.invoke('desktop_restart'); }
  catch (_) { result.textContent='Could not restart Junban. Quit and open it again.'; }
});
document.getElementById('quit')?.addEventListener('click',async()=>{
  try { await window.__TAURI_INTERNALS__.invoke('desktop_window_action',{action:'quit'}); }
  catch (_) { result.textContent='Could not quit Junban.'; }
});
if(form) checkStatus();
form?.addEventListener('submit',async(event)=>{
  event.preventDefault();
  result.textContent='Validating and restoring backup…';
  const submit=form.querySelector('button');
  submit.disabled=true;
  const file=document.getElementById('backup').files[0];
  try {
    const token=restart ? await window.__TAURI_INTERNALS__.invoke('desktop_bootstrap') : document.getElementById('token').value;
    const response=await fetch('/api/v1/backup/restore',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/octet-stream'},body:file});
    const body=await response.json();
    if(response.ok && body.restart_required) showRestart();
    else result.textContent=body.error?.message??'Restore failed.';
  } catch (_) {
    result.textContent='Restore request failed. Check the backup and try again.';
    await checkStatus();
  } finally { submit.disabled=false; }
});"#;
    (
        [(
            header::CONTENT_TYPE,
            "application/javascript; charset=utf-8",
        )],
        SCRIPT,
    )
        .into_response()
}

pub(crate) async fn recovery_health(State(state): State<RecoveryState>) -> Json<HealthResponse> {
    Json(health_response(state.instance_id(), state.maintenance()))
}

pub(crate) async fn recovery_status(
    State(state): State<RecoveryState>,
) -> Json<RecoveryStatusResponse> {
    Json(recovery_status_response(state.maintenance()))
}

pub(crate) async fn recovery_maintenance_status(
    State(state): State<RecoveryState>,
) -> Json<MaintenanceStatusResponse> {
    Json(maintenance_status_response(state.maintenance()))
}

/// Catch-all for API routes while the process is in recovery mode.
pub(crate) async fn recovery_api_unavailable(
    Extension(request_id): Extension<RequestId>,
) -> ApiError {
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "recovery_mode",
        "server is in recovery mode; only health and recovery endpoints are available",
        false,
        &request_id,
    )
}

#[cfg(test)]
#[derive(Clone, Default)]
pub(crate) struct BackupValidationCheckpoint {
    pub(crate) reached: Arc<tokio::sync::Notify>,
    pub(crate) release: Arc<tokio::sync::Notify>,
}

#[utoipa::path(
    post,
    path = "/api/v1/backup/validate",
    operation_id = "validate_backup",
    request_body(content_type = "application/octet-stream"),
    responses(
        (status = 204, description = "Backup passed restore preparation without replacing live data"),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 403, body = crate::error::ErrorEnvelope),
        (status = 408, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 415, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub(crate) async fn validate_backup(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    #[cfg(test)] checkpoint: Option<Extension<BackupValidationCheckpoint>>,
    headers: HeaderMap,
    body: Body,
) -> Result<StatusCode, ApiError> {
    let mut content_types = headers.get_all(header::CONTENT_TYPE).iter();
    if !content_types.next().is_some_and(|value| {
        value
            .as_bytes()
            .eq_ignore_ascii_case(b"application/octet-stream")
    }) || content_types.next().is_some()
    {
        return Err(ApiError::new(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported_media_type",
            "backup checks require application/octet-stream",
            false,
            &request_id,
        ));
    }
    if headers
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .is_some_and(|length| length > crate::MAX_BACKUP_BODY_BYTES as u64)
    {
        return Err(backup_upload_too_large(&request_id));
    }

    let artifact_permit = staged_artifact_permit(&state, &request_id).await?;
    let (upload, artifact_permit) =
        stage_restore_upload(&state.profile_dir, body, artifact_permit, &request_id).await?;
    let worker_request_id = request_id.clone();
    // The SQLite actor can finish preparing a candidate after the HTTP waiter
    // is gone. Keep the artifact permit until that candidate is discarded.
    tokio::spawn(async move {
        let result = state.service.prepare_restore(upload).await;
        #[cfg(test)]
        if result.is_ok()
            && let Some(Extension(checkpoint)) = checkpoint
        {
            checkpoint.reached.notify_one();
            checkpoint.release.notified().await;
        }
        drop(result.map_err(|error| ApiError::from_app(error, &worker_request_id))?);
        drop(artifact_permit);
        Ok(StatusCode::NO_CONTENT)
    })
    .await
    .map_err(|_| {
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "backup_validation_unavailable",
            "backup check did not complete",
            true,
            &request_id,
        )
    })?
}

pub(super) async fn restore_backup(
    state: ServerState,
    request_id: RequestId,
    body: Body,
) -> Result<Json<RestoreResponse>, ApiError> {
    let artifact_permit = staged_artifact_permit(&state, &request_id).await?;
    let restore_permit = state
        .try_begin_restore()
        .ok_or_else(|| restore_conflict(&request_id))?;
    let (upload, permits) = stage_restore_upload(
        &state.profile_dir,
        body,
        (artifact_permit, restore_permit),
        &request_id,
    )
    .await?;
    run_restore(state, upload, permits, request_id).await
}

/// Restore the automatic backup kept for `date`, through the same checks and cutover
/// as an uploaded backup. The kept file stays; restore works on a private copy.
pub(super) async fn restore_automatic_backup(
    state: ServerState,
    request_id: RequestId,
    date: Date,
) -> Result<Json<RestoreResponse>, ApiError> {
    let artifact_permit = staged_artifact_permit(&state, &request_id).await?;
    let restore_permit = state
        .try_begin_restore()
        .ok_or_else(|| restore_conflict(&request_id))?;
    let profile_dir = state.profile_dir.clone();
    // As with an upload, the permits stay with the copy: if the request is cancelled,
    // the copy is removed before another transfer can start.
    let (copy, permits) = tokio::task::spawn_blocking(move || {
        let copy = copy_automatic_backup_for_restore(&profile_dir, date);
        (copy, (artifact_permit, restore_permit))
    })
    .await
    .map_err(|_| automatic_backup_unreadable(&request_id))?;
    let upload = match copy {
        Ok(Some(upload)) => upload,
        Ok(None) => {
            return Err(ApiError::new(
                StatusCode::NOT_FOUND,
                "not_found",
                "no automatic backup is kept for that day",
                false,
                &request_id,
            ));
        }
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::InvalidData | io::ErrorKind::UnexpectedEof
            ) =>
        {
            return Err(validation_error(
                junban_domain::ValidationError::Invalid {
                    field: "backup",
                    reason: "invalid or unsupported backup artifact",
                },
                &request_id,
            ));
        }
        Err(_) => return Err(automatic_backup_unreadable(&request_id)),
    };
    run_restore(state, upload, permits, request_id).await
}

fn automatic_backup_unreadable(request_id: &RequestId) -> ApiError {
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "storage_error",
        "could not read the automatic backup",
        true,
        request_id,
    )
}

async fn run_restore(
    state: ServerState,
    upload: StagedFile,
    (artifact_permit, mut restore_permit): (StagedArtifactPermit, RestorePermit),
    request_id: RequestId,
) -> Result<Json<RestoreResponse>, ApiError> {
    let worker_request_id = request_id.clone();
    // Upload cancellation is harmless. Once the owned worker starts, the response
    // future is only a waiter; it cannot release either permit or skip cutover.
    tokio::spawn(async move {
        let result = restore_owned_profile(&state, upload, &worker_request_id).await;
        if result.is_ok() {
            restore_permit.require_restart_on_finish();
        }
        drop(artifact_permit);
        drop(restore_permit);
        result
    })
    .await
    .map_err(|_| restore_worker_failed(&request_id))?
}

async fn restore_owned_profile(
    state: &ServerState,
    upload: StagedFile,
    request_id: &RequestId,
) -> Result<Json<RestoreResponse>, ApiError> {
    // Validate everything before closing the normal admission and provider gates.
    let candidate = state
        .service
        .prepare_restore(upload)
        .await
        .map_err(|error| ApiError::from_app(error, request_id))?;
    #[cfg(test)]
    {
        let checkpoint = state.test_hooks.restore_validated.lock().unwrap().take();
        if let Some(checkpoint) = checkpoint {
            checkpoint.reached.notify_one();
            checkpoint.release.notified().await;
        }
    }
    // Reserve capacity, not the worker itself: already-admitted work can finish during
    // the drain, and the replacement is not sent unless all cutover preconditions pass.
    let cutover = state
        .service
        .reserve_restore(candidate)
        .await
        .map_err(|error| ApiError::from_app(error, request_id))?;

    let gate = state.maintenance();
    if gate.recovery_mode() {
        // The normal owner and SQLite worker remain lock-retaining after a catastrophic
        // rollback. Reuse only their validated restore primitive; every other application
        // route remains closed by maintenance_guard until this process restarts.
        return match cutover.await {
            Ok(()) => Ok(Json(RestoreResponse {
                restart_required: true,
            })),
            Err(error) => Err(restore_failure_after_quiescence(
                gate,
                error.into(),
                request_id,
            )),
        };
    }
    if !gate.enter_maintenance() {
        return Err(restore_conflict(request_id));
    }

    // Once quiescence starts this runtime is intentionally non-resumable. Even a
    // validated rollback requires restart so stale scheduler/service state never reopens.
    gate.mark_restart_required();
    // Wait for any detached reconfiguration worker and retain the permit through cutover.
    // Its storage commit therefore finishes before permanent AI authority is established.
    let _ai_reconfigure = Arc::clone(&state.ai_reconfigure).lock_owned().await;
    let deadline = tokio::time::Instant::now() + crate::RESTORE_DRAIN_DEADLINE;
    // Cancel and drain AI and cloud speech before SSE/request/reminder quiescence so
    // provider work cannot outlive cutover. Timeout keeps restart-required/maintenance.
    if !state
        .drain_ai_runtime(deadline.saturating_duration_since(tokio::time::Instant::now()))
        .await
    {
        return Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "maintenance_ai_timeout",
            "could not drain AI or speech work before restore",
            false,
            request_id,
        ));
    }

    #[cfg(feature = "plugin-sdk")]
    state.shutdown_plugin_runtime().await.map_err(|_| ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "maintenance_plugin_unavailable",
        "restore stopped before replacing the workspace because plugins could not shut down cleanly; restart Junban before trying again",
        false,
        request_id,
    ))?;

    if !state
        .quiesce_streams(deadline.saturating_duration_since(tokio::time::Instant::now()))
        .await
    {
        return Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "maintenance_forwarder_timeout",
            "could not close active streams before restore",
            false,
            request_id,
        ));
    }

    if !gate
        .drain(deadline.saturating_duration_since(tokio::time::Instant::now()))
        .await
    {
        return Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "maintenance_drain_timeout",
            "could not drain admitted requests before restore",
            false,
            request_id,
        ));
    }

    state.stop_reminder_coordinator().await;
    match cutover.await {
        Ok(()) => Ok(Json(RestoreResponse {
            restart_required: true,
        })),
        Err(error) => Err(restore_failure_after_quiescence(
            gate,
            error.into(),
            request_id,
        )),
    }
}

pub(crate) fn restore_failure_after_quiescence(
    gate: &crate::maintenance::MaintenanceGate,
    error: AppError,
    request_id: &RequestId,
) -> ApiError {
    if matches!(error, AppError::CatastrophicRestore) {
        gate.enter_recovery();
    }
    ApiError::from_app(error, request_id)
}

pub(crate) async fn recovery_restore_backup(
    State(state): State<RecoveryState>,
    Extension(request_id): Extension<RequestId>,
    body: Body,
) -> Result<Json<RestoreResponse>, ApiError> {
    let permit = state
        .try_begin_restore()
        .ok_or_else(|| restore_conflict(&request_id))?;
    let owner = state.owner();
    let (upload, mut permit) =
        stage_restore_upload(owner.profile_dir(), body, permit, &request_id).await?;
    let worker_request_id = request_id.clone();
    // One blocking worker owns preflight, cutover, and the terminal state.
    tokio::task::spawn_blocking(move || {
        let result = (|| {
            let candidate = owner
                .prepare_restore(upload)
                .map_err(|error| ApiError::from_app(error.into(), &worker_request_id))?;
            #[cfg(test)]
            state.pause_restore(crate::RecoveryRestoreStage::BeforeCutover);
            // A cutover error may leave a durable marker for startup to reconcile.
            // Do not accept another recovery upload before that restart.
            permit.require_restart_on_finish();
            owner
                .complete_restore(candidate)
                .map_err(|_| restore_worker_failed(&worker_request_id))?;
            #[cfg(test)]
            state.pause_restore(crate::RecoveryRestoreStage::AfterCutover);
            Ok(Json(RestoreResponse {
                restart_required: true,
            }))
        })();
        drop(owner);
        #[cfg(test)]
        drop(state);
        drop(permit);
        result
    })
    .await
    .map_err(|_| restore_worker_failed(&request_id))?
}

fn backup_upload_too_large(request_id: &RequestId) -> ApiError {
    ApiError::new(
        StatusCode::PAYLOAD_TOO_LARGE,
        "payload_too_large",
        "backup upload exceeds the allowed size",
        false,
        request_id,
    )
}

fn restore_conflict(request_id: &RequestId) -> ApiError {
    ApiError::new(
        StatusCode::CONFLICT,
        "maintenance_conflict",
        "another restore is active or has completed",
        false,
        request_id,
    )
}

fn restore_worker_failed(request_id: &RequestId) -> ApiError {
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "restore_outcome_unknown",
        "restore did not confirm completion; restart Junban and inspect recovery status before retrying",
        false,
        request_id,
    )
}

struct StagedPathGuard(Option<PathBuf>);

impl StagedPathGuard {
    fn into_staged(mut self, len: u64) -> StagedFile {
        StagedFile::new(self.0.take().expect("staged path present"), len)
    }
}

impl Drop for StagedPathGuard {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = fs::remove_file(path);
        }
    }
}

async fn stage_restore_upload<P: Send + 'static>(
    profile_dir: &Path,
    mut body: Body,
    permit: P,
    request_id: &RequestId,
) -> Result<(StagedFile, P), ApiError> {
    // Keep admission in the blocking job too: on cancellation it must drop
    // the open handle and clean up the path before releasing the permit.
    let backups_dir = profile_dir.join("backups");
    let opened = tokio::task::spawn_blocking(move || {
        ensure_private_dir(&backups_dir)?;
        let path = backups_dir.join(format!(
            ".restore-upload-{}.junban-backup",
            TaskId::new().as_uuid()
        ));
        let mut options = fs::OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let file = options.open(&path)?;
        Ok::<_, io::Error>((file, StagedPathGuard(Some(path)), permit))
    })
    .await
    .map_err(io::Error::other)
    .and_then(|result| result)
    .map_err(|_| {
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "storage_error",
            "could not create private backup staging file",
            true,
            request_id,
        )
    })?;
    // Locals drop in reverse declaration order if the upload is cancelled.
    let permit = opened.2;
    let staged_guard = opened.1;
    let mut file = tokio::fs::File::from_std(opened.0);

    let mut len = 0usize;
    while let Some(frame) = body.frame().await {
        let frame = match frame {
            Ok(frame) => frame,
            Err(_) => {
                return Err(ApiError::new(
                    StatusCode::BAD_REQUEST,
                    "invalid_body",
                    "could not read backup upload",
                    false,
                    request_id,
                ));
            }
        };
        let Ok(data) = frame.into_data() else {
            continue;
        };
        len = len.saturating_add(data.len());
        if len > crate::MAX_BACKUP_BODY_BYTES {
            return Err(backup_upload_too_large(request_id));
        }
        if file.write_all(&data).await.is_err() {
            return Err(ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "storage_error",
                "could not stage backup upload",
                true,
                request_id,
            ));
        }
    }
    if len == 0 {
        return Err(validation_error(
            junban_domain::ValidationError::Empty { field: "backup" },
            request_id,
        ));
    }
    if file.sync_all().await.is_err() {
        return Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "storage_error",
            "could not durably stage backup upload",
            true,
            request_id,
        ));
    }
    Ok((staged_guard.into_staged(len as u64), permit))
}
