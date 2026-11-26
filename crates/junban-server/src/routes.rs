//! Authenticated `/api/v1` route handlers.

use std::{
    fs, io,
    path::{Path, PathBuf},
    pin::Pin,
    sync::Arc,
    task::{Context, Poll},
    time::UNIX_EPOCH,
};

use axum::{
    Json,
    body::{Body, Bytes},
    extract::{Extension, Path as AxumPath, Query, State, rejection::JsonRejection},
    http::{HeaderMap, HeaderValue, Method, StatusCode, Uri, header},
    response::{Html, IntoResponse, Response},
    routing::{MethodRouter, get},
};
use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::{ambient_authority, fs::Dir};
use futures_core::Stream;
use http_body_util::BodyExt;
use httpdate::HttpDate;
use jiff::{Timestamp, ZonedDateTime, civil::Date, tz::TimeZone};
use junban_app::{AppError, ExportFormat, StagedFile};
use junban_domain::{
    CommentId, DailyCapacityMinutes, MAX_QUERY_PAGE_LIMIT, MAX_TAGS_PER_TASK, OperationId,
    ProjectId, SavedFilterId, SectionId, TagId, TaskId, TaskQuery, TaskSort, TaskStatus,
    TemplateId, TimeBlockId, TimeSlotId, WeekStart, parse_filter, parse_quick_entry,
    parse_text_import, validate_page_limit,
};
use junban_storage::ensure_private_dir;
use percent_encoding::percent_decode_str;
use serde::Deserialize;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio_util::io::ReaderStream;
use utoipa::IntoParams;
use uuid::Uuid;

use crate::authz::{AutomationScope, Principal};
use crate::credentials::{
    CredentialStoreError, StoredAutomationCredential, validate_create_token,
    validate_credential_label, validate_scope_list,
};
use crate::cursor::decode_task_cursor;
use crate::dto::{
    AcquireReminderLeaseRequest, AddRelationRequest, AppSettingsResponse,
    AppendTimeSlotTaskRequest, ApplyTemplateRequest, AutomationCredentialDto,
    AutomationCredentialListResponse, BulkTasksRequest, CalendarTasksResponse, CatalogResponse,
    ClaimRemindersRequest, ClaimRemindersResponse, CommentDto, CommentListResponse,
    CreateAutomationCredentialRequest, CreateCommentRequest, CreateProjectRequest,
    CreateSavedFilterRequest, CreateSectionRequest, CreateTagRequest, CreateTaskRequest,
    CreateTemplateRequest, CreateTimeBlockRequest, CreateTimeSlotRequest, DailyPlanResponse,
    DiagnosticsResponse, DopamineMenuResponse, EatTheFrogResponse, EndOfDayResponse,
    ExportTasksQuery, HealthResponse, HostListRequest, HostListResponse, ImportApplyRequest,
    ImportPreviewRequest, MaintenanceStatusResponse, MarkOwnerLostRemindersRequest,
    MarkOwnerLostRemindersResponse, MoveTaskRequest, MoveTimeBlockRequest, MutationResponse,
    NudgesResponse, ParseFilterRequest, ParseQuickEntryRequest, ParseTextImportRequest,
    ParsedFilterResponse, PatchCommentRequest, PatchProjectRequest, PatchSavedFilterRequest,
    PatchSectionRequest, PatchSettingsRequest, PatchTagRequest, PatchTaskRequest,
    PatchTemplateRequest, PatchTimeBlockRequest, PatchTimeSlotRequest, PrincipalKindDto,
    PrincipalResponse, ProfileResponse, QuickEntryDto, RecoveryStatusResponse, RelationDto,
    RelationListResponse, ReleaseReminderLeaseRequest, ReminderDeliveryLeaseDto,
    ReminderListResponse, ReminderOccurrenceDto, RenewReminderLeaseRequest, ReorderTasksRequest,
    ReplaceTimeSlotTasksRequest, ReplanTimeBlocksPreviewResponse, ReplanTimeBlocksRequest,
    RescheduleReminderRequest, ResizeTimeBlockRequest, RestoreResponse,
    SettleReminderDeliveredRequest, SettleReminderFailedRequest, StatsResponse, SyncStateResponse,
    TaskActivityDto, TaskActivityResponse, TaskDto, TaskJarResponse, TaskListResponse, TaskSortDto,
    TaskViewPresetDto, TemporalSettingsResponse, TextImportDraftDto, TextImportResponse,
    TimeBlockListResponse, TimeSlotListResponse, TokenRotationResponse, TransferPreviewResponse,
    WeeklyReviewResponse,
};
use crate::error::{ApiError, extract_json, operation_id, parse_path_id, validation_error};
use crate::reminder_wake::open_reminder_sse_stream;
use crate::sse::{MAX_SSE_CONNECTIONS, open_sse_stream};
use crate::{RecoveryState, RequestId, ServerState, StagedArtifactPermit};

// Re-export constants used by list activity defaults.
use junban_app::{ACTIVITY_PAGE_DEFAULT, ACTIVITY_PAGE_MAX, TaskListAsOf};

/// Server-authoritative local civil date for due/overdue evaluation.
pub fn server_as_of_date() -> Date {
    ZonedDateTime::now().date()
}

/// One local clock sample for task list evaluation (civil due date + recent-completion UTC bounds).
pub fn server_list_as_of() -> Result<TaskListAsOf, junban_domain::ValidationError> {
    TaskListAsOf::from_zoned(&ZonedDateTime::now())
}

/// One system-zone sample for planning/analytics reads (civil date + zone).
pub fn server_planning_clock() -> (Date, TimeZone) {
    let now = ZonedDateTime::now();
    (now.date(), now.time_zone().clone())
}

pub(crate) fn static_assets(web_dir: &Path) -> MethodRouter {
    // Pin the configured immutable deployment root. All request-selected
    // directories and files are opened relative to this handle.
    let root = Dir::open_ambient_dir(web_dir, ambient_authority())
        .ok()
        .map(Arc::new);
    get(move |method: Method, uri: Uri, headers: HeaderMap| {
        let root = root.clone();
        async move {
            let Some(root) = root else {
                return StatusCode::NOT_FOUND.into_response();
            };
            match serve_static_asset(root, method, uri, headers).await {
                Ok(response) => response,
                Err(_) => StatusCode::NOT_FOUND.into_response(),
            }
        }
    })
}

const SPA_INDEX: &str = "index.html";
#[cfg(windows)]
const REPARSE_POINT_ATTRIBUTE: u32 = 0x400;

fn open_static_file(root: &Dir, path: &str) -> io::Result<(fs::File, fs::Metadata)> {
    let mut current = None;
    let file_name = if let Some((parents, file_name)) = path.rsplit_once('/') {
        for component in parents.split('/') {
            let next = current
                .as_ref()
                .unwrap_or(root)
                .open_dir_nofollow(component)?;
            #[cfg(windows)]
            {
                use cap_std::fs::MetadataExt;
                if next.dir_metadata()?.file_attributes() & REPARSE_POINT_ATTRIBUTE != 0 {
                    return Err(io::ErrorKind::PermissionDenied.into());
                }
            }
            current = Some(next);
        }
        file_name
    } else {
        path
    };
    let mut options = cap_std::fs::OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    #[cfg(unix)]
    {
        // Opening a special file such as a FIFO must not block before fstat.
        use cap_std::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK);
    }
    let file = current
        .as_ref()
        .unwrap_or(root)
        .open_with(file_name, &options)?
        .into_std();
    let metadata = file.metadata()?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & REPARSE_POINT_ATTRIBUTE != 0 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
    }
    if !metadata.is_file() {
        return Err(io::ErrorKind::NotFound.into());
    }
    Ok((file, metadata))
}

async fn serve_static_asset(
    root: Arc<Dir>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
) -> io::Result<Response> {
    let (file, metadata, content_type) = tokio::task::spawn_blocking(move || {
        let path = percent_decode_str(uri.path().trim_start_matches('/'))
            .decode_utf8()
            .map_err(|_| io::ErrorKind::InvalidInput)?;
        let path = path.trim_end_matches('/');
        if path.contains(['\\', ':', '\0'])
            || (!path.is_empty() && path.split('/').any(|part| matches!(part, "" | "." | "..")))
        {
            return Err(io::Error::from(io::ErrorKind::InvalidInput));
        }
        if !path.is_empty() {
            match open_static_file(&root, path) {
                Ok((file, metadata)) => {
                    let content_type = mime_guess::from_path(path)
                        .first_raw()
                        .unwrap_or("application/octet-stream");
                    return Ok((file, metadata, content_type));
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
        let (file, metadata) = open_static_file(&root, SPA_INDEX)?;
        Ok((file, metadata, "text/html"))
    })
    .await
    .map_err(io::Error::other)??;

    let modified = metadata.modified().ok().and_then(|mtime| {
        // HTTP-date can only represent years 1970 through 9999.
        let seconds = mtime.duration_since(UNIX_EPOCH).ok()?.as_secs();
        (seconds < 253_402_300_800).then(|| HttpDate::from(mtime))
    });
    let date_header = |name| headers.get(name)?.to_str().ok()?.parse::<HttpDate>().ok();
    let mut response = axum::http::Response::builder()
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_TYPE, content_type);
    if let Some(modified) = modified {
        response = response.header(header::LAST_MODIFIED, modified.to_string());
        if date_header(header::IF_UNMODIFIED_SINCE).is_some_and(|since| modified > since) {
            return Ok(StatusCode::PRECONDITION_FAILED.into_response());
        }
        if date_header(header::IF_MODIFIED_SINCE).is_some_and(|since| modified <= since) {
            return Ok(response
                .status(StatusCode::NOT_MODIFIED)
                .body(Body::empty())
                .unwrap());
        }
    }
    let len = metadata.len();
    let mut body_len = len;
    let mut offset = 0;
    if let Some(range) = headers.get(header::RANGE)
        && (!headers.contains_key(header::IF_RANGE)
            || modified.is_some_and(|mtime| date_header(header::IF_RANGE) == Some(mtime)))
    {
        let valid_range = range
            .to_str()
            .ok()
            .filter(|value| !value.contains(',') && len > 0)
            .and_then(|value| http_range_header::parse_range_header(value).ok())
            .and_then(|ranges| ranges.validate(len).ok())
            .and_then(|mut ranges| ranges.pop());
        let Some(range) = valid_range else {
            return Ok(axum::http::Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{len}"))
                .body(Body::empty())
                .unwrap());
        };
        offset = *range.start();
        body_len = *range.end() - offset + 1;
        response = response.status(StatusCode::PARTIAL_CONTENT).header(
            header::CONTENT_RANGE,
            format!("bytes {offset}-{}/{len}", range.end()),
        );
    }

    let body = if method == Method::HEAD || body_len == 0 {
        Body::empty()
    } else {
        let mut file = tokio::fs::File::from_std(file);
        if offset != 0 {
            file.seek(io::SeekFrom::Start(offset)).await?;
        }
        Body::from_stream(ReaderStream::new(file.take(body_len)))
    };
    Ok(response
        .header(header::CONTENT_LENGTH, body_len)
        .body(body)
        .unwrap())
}

// ── health / profile ───────────────────────────────────────────────────────

#[utoipa::path(
    get,
    path = "/api/v1/health",
    operation_id = "health",
    responses((status = 200, body = HealthResponse))
)]
pub async fn health(State(state): State<ServerState>) -> Json<HealthResponse> {
    Json(health_response(state.instance_id(), state.maintenance()))
}

#[utoipa::path(
    get,
    path = "/api/v1/maintenance/status",
    operation_id = "get_maintenance_status",
    responses(
        (status = 200, body = MaintenanceStatusResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_maintenance_status(
    State(state): State<ServerState>,
) -> Json<MaintenanceStatusResponse> {
    Json(maintenance_status_response(state.maintenance()))
}

#[utoipa::path(
    get,
    path = "/api/v1/recovery/status",
    operation_id = "get_recovery_status",
    responses((status = 200, body = RecoveryStatusResponse))
)]
pub async fn get_recovery_status(State(state): State<ServerState>) -> Json<RecoveryStatusResponse> {
    Json(recovery_status_response(state.maintenance()))
}

pub async fn recovery_ui() -> Html<&'static str> {
    Html(
        r#"<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Junban recovery</title></head>
<body>
<main>
  <h1>Junban recovery</h1>
  <p>The database could not be opened. Restore a complete Junban backup, then restart the server.</p>
  <form id="restore-form">
    <label>Access token <input id="token" type="password" autocomplete="off" required></label>
    <label>Complete backup <input id="backup" type="file" accept=".junban-backup,application/octet-stream" required></label>
    <button type="submit">Restore backup</button>
  </form>
  <p id="result" role="status" aria-live="polite"></p>
</main>
<script src="/recovery.js" defer></script>
</body>
</html>"#,
    )
}

pub async fn recovery_script() -> Response {
    const SCRIPT: &str = r#"const form=document.getElementById('restore-form');
const result=document.getElementById('result');
form.addEventListener('submit',async(event)=>{
  event.preventDefault();
  result.textContent='Validating and restoring backup…';
  const token=document.getElementById('token').value;
  const file=document.getElementById('backup').files[0];
  try {
    const response=await fetch('/api/v1/backup/restore',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/octet-stream'},body:file});
    const body=await response.json();
    result.textContent=response.ok?'Restore complete. Restart Junban before continuing.':(body.error?.message??'Restore failed.');
  } catch (_) { result.textContent='Restore request failed.'; }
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

pub async fn recovery_health(State(state): State<RecoveryState>) -> Json<HealthResponse> {
    Json(health_response(state.instance_id(), state.maintenance()))
}

pub async fn recovery_status(State(state): State<RecoveryState>) -> Json<RecoveryStatusResponse> {
    Json(recovery_status_response(state.maintenance()))
}

pub async fn recovery_maintenance_status(
    State(state): State<RecoveryState>,
) -> Json<MaintenanceStatusResponse> {
    Json(maintenance_status_response(state.maintenance()))
}

fn health_response(instance_id: &str, gate: &crate::MaintenanceGate) -> HealthResponse {
    let lifecycle = gate.lifecycle_status();
    HealthResponse {
        status: if lifecycle.recovery_mode {
            "recovery"
        } else {
            "ok"
        },
        instance_id: instance_id.to_owned(),
        maintenance_active: lifecycle.maintenance_active,
        restart_required: lifecycle.restart_required,
    }
}

fn recovery_status_response(gate: &crate::MaintenanceGate) -> RecoveryStatusResponse {
    let lifecycle = gate.lifecycle_status();
    RecoveryStatusResponse {
        mode: if lifecycle.recovery_mode {
            "recovery"
        } else {
            "normal"
        },
        restart_required: lifecycle.restart_required,
    }
}

fn maintenance_status_response(gate: &crate::MaintenanceGate) -> MaintenanceStatusResponse {
    let lifecycle = gate.lifecycle_status();
    MaintenanceStatusResponse {
        maintenance_active: lifecycle.maintenance_active,
        restart_required: lifecycle.restart_required,
        recovery_mode: lifecycle.recovery_mode,
        admitted_requests: gate.admitted_requests(),
    }
}

/// Catch-all for API routes while the process is in recovery mode.
pub async fn recovery_api_unavailable(Extension(request_id): Extension<RequestId>) -> ApiError {
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "recovery_mode",
        "server is in recovery mode; only health and recovery endpoints are available",
        false,
        &request_id,
    )
}

#[utoipa::path(
    get,
    path = "/api/v1/auth/principal",
    operation_id = "get_principal",
    responses(
        (status = 200, body = PrincipalResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_principal(Extension(principal): Extension<Principal>) -> Json<PrincipalResponse> {
    match principal {
        Principal::Operator => Json(PrincipalResponse {
            kind: PrincipalKindDto::Operator,
            // Operator is treated as holding every routine automation scope.
            scopes: vec![
                AutomationScope::Read,
                AutomationScope::Write,
                AutomationScope::Data,
            ],
        }),
        Principal::Automation { scopes, .. } => Json(PrincipalResponse {
            kind: PrincipalKindDto::Automation,
            scopes: scopes.into_iter().collect(),
        }),
    }
}

#[utoipa::path(
    get,
    path = "/api/v1/profile",
    operation_id = "get_profile",
    responses(
        (status = 200, body = ProfileResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_profile(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
) -> Result<Json<ProfileResponse>, ApiError> {
    let catalog = state
        .service
        .list_catalog()
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(ProfileResponse {
        revision: catalog.revision,
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/sync-state",
    operation_id = "get_sync_state",
    responses(
        (status = 200, body = SyncStateResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_sync_state(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
) -> Result<Json<SyncStateResponse>, ApiError> {
    let sync = state
        .service
        .get_sync_state()
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(SyncStateResponse {
        event_epoch: sync.event_epoch,
        revision: sync.revision,
    }))
}

// ── tasks ──────────────────────────────────────────────────────────────────

#[derive(Debug, Default, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct ListTasksQuery {
    /// Exact built-in view preset. Structured filters are applied in addition.
    pub view: Option<TaskViewPresetDto>,
    pub search: Option<String>,
    pub status: Option<String>,
    /// Omitted = any; `-` = null; UUID = exact match.
    pub project_id: Option<String>,
    pub section_id: Option<String>,
    pub parent_id: Option<String>,
    /// Single tag ID filter (AND-combined with `tag_ids` when both are set).
    pub tag_id: Option<String>,
    /// Comma-separated tag IDs. Tasks must include every listed tag (AND).
    pub tag_ids: Option<String>,
    /// Task priority P1 (highest) through P4 (lowest).
    #[param(minimum = 1, maximum = 4)]
    pub priority: Option<u8>,
    /// Civil due date filter (`YYYY-MM-DD`).
    #[param(value_type = Option<String>, format = Date)]
    pub due_on: Option<String>,
    /// Inclusive upper bound on due date (`YYYY-MM-DD`).
    #[param(value_type = Option<String>, format = Date)]
    pub due_before: Option<String>,
    /// Inclusive lower bound on due date (`YYYY-MM-DD`).
    #[param(value_type = Option<String>, format = Date)]
    pub due_after: Option<String>,
    pub someday: Option<bool>,
    pub overdue: Option<bool>,
    pub sort: Option<TaskSortDto>,
    pub cursor: Option<String>,
    /// Page size in `1..=100`. Defaults to 100 when omitted.
    #[param(minimum = 1, maximum = 100)]
    pub limit: Option<u32>,
}

fn push_unique_tag_id(tag_ids: &mut Vec<TagId>, tag_id: TagId) {
    if !tag_ids.contains(&tag_id) {
        tag_ids.push(tag_id);
    }
}

fn parse_nullable_id_filter<T, F>(
    raw: Option<&str>,
    parse: F,
    request_id: &RequestId,
) -> Result<Option<Option<T>>, ApiError>
where
    F: FnOnce(&str) -> Result<T, junban_domain::ValidationError>,
{
    match raw {
        None => Ok(None),
        Some("-") => Ok(Some(None)),
        Some(value) => Ok(Some(Some(
            parse(value).map_err(|e| validation_error(e, request_id))?,
        ))),
    }
}

fn parse_date_param(
    raw: Option<&str>,
    field: &'static str,
    request_id: &RequestId,
) -> Result<Option<Date>, ApiError> {
    match raw {
        None => Ok(None),
        Some(value) => value.parse::<Date>().map(Some).map_err(|_| {
            validation_error(
                junban_domain::ValidationError::InvalidFormat {
                    field,
                    expected: "YYYY-MM-DD",
                },
                request_id,
            )
        }),
    }
}

fn build_task_query(
    params: &ListTasksQuery,
    request_id: &RequestId,
) -> Result<(TaskQuery, TaskSort), ApiError> {
    let sort = params.sort.map(Into::into).unwrap_or_default();
    let mut query = TaskQuery {
        sort,
        ..TaskQuery::default()
    };

    query.view = params.view.map(Into::into);

    if let Some(search) = &params.search {
        query.filter.search = Some(search.clone());
    }
    if let Some(status) = &params.status {
        for part in status.split(',') {
            let status = match part.trim() {
                "pending" => TaskStatus::Pending,
                "completed" => TaskStatus::Completed,
                "cancelled" => TaskStatus::Cancelled,
                _ => {
                    return Err(validation_error(
                        junban_domain::ValidationError::InvalidFormat {
                            field: "status",
                            expected: "pending|completed|cancelled",
                        },
                        request_id,
                    ));
                }
            };
            if !query.filter.statuses.contains(&status) {
                query.filter.statuses.push(status);
            }
        }
    }
    if let Some(project) =
        parse_nullable_id_filter(params.project_id.as_deref(), ProjectId::parse, request_id)?
    {
        query.filter.project_id = Some(project);
    }
    if let Some(section) =
        parse_nullable_id_filter(params.section_id.as_deref(), SectionId::parse, request_id)?
    {
        query.filter.section_id = Some(section);
    }
    if let Some(parent) =
        parse_nullable_id_filter(params.parent_id.as_deref(), TaskId::parse, request_id)?
    {
        query.filter.parent_id = Some(parent);
    }
    if let Some(tag_id) = &params.tag_id {
        push_unique_tag_id(
            &mut query.filter.tag_ids,
            TagId::parse(tag_id).map_err(|e| validation_error(e, request_id))?,
        );
    }
    if let Some(tag_ids) = &params.tag_ids {
        for part in tag_ids.split(',') {
            let part = part.trim();
            if part.is_empty() {
                continue;
            }
            push_unique_tag_id(
                &mut query.filter.tag_ids,
                TagId::parse(part).map_err(|e| validation_error(e, request_id))?,
            );
        }
    }
    if query.filter.tag_ids.len() > MAX_TAGS_PER_TASK {
        return Err(validation_error(
            junban_domain::ValidationError::TooMany {
                field: "tag_ids",
                count: query.filter.tag_ids.len(),
                max: MAX_TAGS_PER_TASK,
            },
            request_id,
        ));
    }
    if let Some(priority) = params.priority {
        query.filter.priority = Some(
            junban_domain::Priority::new(priority).map_err(|e| validation_error(e, request_id))?,
        );
    }
    if let Some(due_on) = parse_date_param(params.due_on.as_deref(), "due_on", request_id)? {
        query.filter.due_on = Some(due_on);
    }
    if let Some(due_before) =
        parse_date_param(params.due_before.as_deref(), "due_before", request_id)?
    {
        query.filter.due_before = Some(due_before);
    }
    if let Some(due_after) = parse_date_param(params.due_after.as_deref(), "due_after", request_id)?
    {
        query.filter.due_after = Some(due_after);
    }
    if let Some(someday) = params.someday {
        query.filter.someday = Some(someday);
    }
    if let Some(overdue) = params.overdue {
        query.filter.overdue = Some(overdue);
    }
    if let Some(cursor) = &params.cursor {
        query.cursor = Some(decode_task_cursor(cursor, sort, request_id)?);
    }
    let limit = params.limit.unwrap_or(MAX_QUERY_PAGE_LIMIT);
    validate_page_limit(limit).map_err(|e| validation_error(e, request_id))?;
    query.limit = Some(limit);
    query
        .validate()
        .map_err(|e| validation_error(e, request_id))?;
    Ok((query, sort))
}

#[utoipa::path(
    get,
    path = "/api/v1/tasks",
    operation_id = "list_tasks",
    params(ListTasksQuery),
    responses(
        (status = 200, body = TaskListResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_tasks(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    Query(params): Query<ListTasksQuery>,
) -> Result<Json<TaskListResponse>, ApiError> {
    let as_of = server_list_as_of().map_err(|e| validation_error(e, &request_id))?;
    let (query, sort) = build_task_query(&params, &request_id)?;
    let page = state
        .service
        .list_tasks(query, as_of)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    let response =
        TaskListResponse::from_page(page, sort).map_err(|e| validation_error(e, &request_id))?;
    Ok(Json(response))
}

#[utoipa::path(
    post,
    path = "/api/v1/tasks",
    operation_id = "create_task",
    request_body = CreateTaskRequest,
    params(("Idempotency-Key" = String, Header, format = Uuid)),
    responses(
        (status = 201, body = MutationResponse),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn create_task(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    headers: HeaderMap,
    payload: Result<Json<CreateTaskRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<MutationResponse>), ApiError> {
    let operation_id = operation_id(&headers, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    let draft = payload.into_draft(&request_id)?;
    let mutation = state
        .service
        .create_task(operation_id, draft)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok((StatusCode::CREATED, Json(mutation.into())))
}

#[utoipa::path(
    get,
    path = "/api/v1/tasks/{task_id}",
    operation_id = "get_task",
    params(("task_id" = String, Path, format = Uuid)),
    responses(
        (status = 200, body = TaskDto),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 404, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_task(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(task_id): AxumPath<String>,
) -> Result<Json<TaskDto>, ApiError> {
    let task_id = parse_path_id(&task_id, TaskId::parse, &request_id)?;
    let task = state
        .service
        .get_task(task_id)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(task.into()))
}

#[utoipa::path(
    patch,
    path = "/api/v1/tasks/{task_id}",
    operation_id = "patch_task",
    request_body = PatchTaskRequest,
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
pub async fn patch_task(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(task_id): AxumPath<String>,
    headers: HeaderMap,
    payload: Result<Json<PatchTaskRequest>, JsonRejection>,
) -> Result<Json<MutationResponse>, ApiError> {
    let task_id = parse_path_id(&task_id, TaskId::parse, &request_id)?;
    let operation_id = operation_id(&headers, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    let patch = payload.into_patch(&request_id)?;
    let mutation = state
        .service
        .patch_task(operation_id, task_id, patch)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

macro_rules! task_status_route {
    ($handler:ident, $method:ident, $path:literal, $op:literal) => {
        #[utoipa::path(
                                            post,
                                            path = $path,
                                            operation_id = $op,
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
        pub async fn $handler(
            State(state): State<ServerState>,
            Extension(request_id): Extension<RequestId>,
            AxumPath(task_id): AxumPath<String>,
            headers: HeaderMap,
        ) -> Result<Json<MutationResponse>, ApiError> {
            let task_id = parse_path_id(&task_id, TaskId::parse, &request_id)?;
            let operation_id = operation_id(&headers, &request_id)?;
            let mutation = state
                .service
                .$method(operation_id, task_id)
                .await
                .map_err(|error| ApiError::from_app(error, &request_id))?;
            Ok(Json(mutation.into()))
        }
    };
}

task_status_route!(
    complete_task,
    complete_task,
    "/api/v1/tasks/{task_id}/complete",
    "complete_task"
);
task_status_route!(
    uncomplete_task,
    uncomplete_task,
    "/api/v1/tasks/{task_id}/uncomplete",
    "uncomplete_task"
);
task_status_route!(
    cancel_task,
    cancel_task,
    "/api/v1/tasks/{task_id}/cancel",
    "cancel_task"
);
task_status_route!(
    reopen_task,
    reopen_task,
    "/api/v1/tasks/{task_id}/reopen",
    "reopen_task"
);

#[utoipa::path(
    delete,
    path = "/api/v1/tasks/{task_id}",
    operation_id = "delete_task",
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
pub async fn delete_task(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(task_id): AxumPath<String>,
    headers: HeaderMap,
) -> Result<Json<MutationResponse>, ApiError> {
    let task_id = parse_path_id(&task_id, TaskId::parse, &request_id)?;
    let operation_id = operation_id(&headers, &request_id)?;
    let mutation = state
        .service
        .delete_task(operation_id, task_id)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

#[utoipa::path(
    post,
    path = "/api/v1/tasks/{task_id}/move",
    operation_id = "move_task",
    request_body = MoveTaskRequest,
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
pub async fn move_task(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(task_id): AxumPath<String>,
    headers: HeaderMap,
    payload: Result<Json<MoveTaskRequest>, JsonRejection>,
) -> Result<Json<MutationResponse>, ApiError> {
    let task_id = parse_path_id(&task_id, TaskId::parse, &request_id)?;
    let operation_id = operation_id(&headers, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    let target = payload.into_target(&request_id)?;
    let mutation = state
        .service
        .move_task(operation_id, task_id, target)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

#[utoipa::path(
    post,
    path = "/api/v1/tasks/reorder",
    operation_id = "reorder_tasks",
    request_body = ReorderTasksRequest,
    params(("Idempotency-Key" = String, Header, format = Uuid)),
    responses(
        (status = 200, body = MutationResponse),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn reorder_tasks(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    headers: HeaderMap,
    payload: Result<Json<ReorderTasksRequest>, JsonRejection>,
) -> Result<Json<MutationResponse>, ApiError> {
    let operation_id = operation_id(&headers, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    let (scope, ordered_ids) = payload.into_parts(&request_id)?;
    let mutation = state
        .service
        .reorder_tasks(operation_id, scope, ordered_ids)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

#[utoipa::path(
    post,
    path = "/api/v1/tasks/actions",
    operation_id = "bulk_tasks",
    request_body = BulkTasksRequest,
    params(("Idempotency-Key" = String, Header, format = Uuid)),
    responses(
        (status = 200, body = MutationResponse),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn bulk_tasks(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    headers: HeaderMap,
    payload: Result<Json<BulkTasksRequest>, JsonRejection>,
) -> Result<Json<MutationResponse>, ApiError> {
    let operation_id = operation_id(&headers, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    let (task_ids, action) = payload.into_parts(&request_id)?;
    let mutation = state
        .service
        .bulk_tasks(operation_id, task_ids, action)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

// ── catalog ────────────────────────────────────────────────────────────────

#[utoipa::path(
    get,
    path = "/api/v1/catalog",
    operation_id = "get_catalog",
    responses(
        (status = 200, body = CatalogResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_catalog(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
) -> Result<Json<CatalogResponse>, ApiError> {
    let catalog = state
        .service
        .list_catalog()
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(catalog.into()))
}

macro_rules! catalog_create {
    ($handler:ident, $method:ident, $req:ty, $path:literal, $op:literal) => {
        #[utoipa::path(
                                    post,
                                    path = $path,
                                    operation_id = $op,
                                    request_body = $req,
                                    params(("Idempotency-Key" = String, Header, format = Uuid)),
                                    responses(
                                        (status = 201, body = MutationResponse),
                                        (status = 400, body = crate::error::ErrorEnvelope),
                                        (status = 401, body = crate::error::ErrorEnvelope),
                                        (status = 409, body = crate::error::ErrorEnvelope),
                                        (status = 413, body = crate::error::ErrorEnvelope),
                                        (status = 422, body = crate::error::ErrorEnvelope),
                                        (status = 503, body = crate::error::ErrorEnvelope)
                                    ),
                                    security(("bearer_auth" = []))
                                )]
        pub async fn $handler(
            State(state): State<ServerState>,
            Extension(request_id): Extension<RequestId>,
            headers: HeaderMap,
            payload: Result<Json<$req>, JsonRejection>,
        ) -> Result<(StatusCode, Json<MutationResponse>), ApiError> {
            let operation_id = operation_id(&headers, &request_id)?;
            let payload = extract_json(payload, &request_id)?;
            let draft = payload.into_draft(&request_id)?;
            let mutation = state
                .service
                .$method(operation_id, draft)
                .await
                .map_err(|error| ApiError::from_app(error, &request_id))?;
            Ok((StatusCode::CREATED, Json(mutation.into())))
        }
    };
}

catalog_create!(
    create_project,
    create_project,
    CreateProjectRequest,
    "/api/v1/projects",
    "create_project"
);
catalog_create!(
    create_section,
    create_section,
    CreateSectionRequest,
    "/api/v1/sections",
    "create_section"
);
catalog_create!(
    create_tag,
    create_tag,
    CreateTagRequest,
    "/api/v1/tags",
    "create_tag"
);
catalog_create!(
    create_template,
    create_template,
    CreateTemplateRequest,
    "/api/v1/templates",
    "create_template"
);
catalog_create!(
    create_saved_filter,
    create_saved_filter,
    CreateSavedFilterRequest,
    "/api/v1/saved_filters",
    "create_saved_filter"
);

macro_rules! catalog_patch {
    ($handler:ident, $method:ident, $id_ty:ty, $parse:path, $req:ty, $path:literal, $param:literal, $op:literal) => {
        #[utoipa::path(
                                            patch,
                                            path = $path,
                                            operation_id = $op,
                                            request_body = $req,
                                            params(
                                                ($param = String, Path, format = Uuid),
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
        pub async fn $handler(
            State(state): State<ServerState>,
            Extension(request_id): Extension<RequestId>,
            AxumPath(id): AxumPath<String>,
            headers: HeaderMap,
            payload: Result<Json<$req>, JsonRejection>,
        ) -> Result<Json<MutationResponse>, ApiError> {
            let id = parse_path_id(&id, $parse, &request_id)?;
            let operation_id = operation_id(&headers, &request_id)?;
            let payload = extract_json(payload, &request_id)?;
            let patch = payload.into_patch(&request_id)?;
            let mutation = state
                .service
                .$method(operation_id, id, patch)
                .await
                .map_err(|error| ApiError::from_app(error, &request_id))?;
            Ok(Json(mutation.into()))
        }
    };
}

catalog_patch!(
    patch_project,
    patch_project,
    ProjectId,
    ProjectId::parse,
    PatchProjectRequest,
    "/api/v1/projects/{project_id}",
    "project_id",
    "patch_project"
);
catalog_patch!(
    patch_section,
    patch_section,
    SectionId,
    SectionId::parse,
    PatchSectionRequest,
    "/api/v1/sections/{section_id}",
    "section_id",
    "patch_section"
);
catalog_patch!(
    patch_tag,
    patch_tag,
    TagId,
    TagId::parse,
    PatchTagRequest,
    "/api/v1/tags/{tag_id}",
    "tag_id",
    "patch_tag"
);
catalog_patch!(
    patch_template,
    patch_template,
    TemplateId,
    TemplateId::parse,
    PatchTemplateRequest,
    "/api/v1/templates/{template_id}",
    "template_id",
    "patch_template"
);
catalog_patch!(
    patch_saved_filter,
    patch_saved_filter,
    SavedFilterId,
    SavedFilterId::parse,
    PatchSavedFilterRequest,
    "/api/v1/saved_filters/{filter_id}",
    "filter_id",
    "patch_saved_filter"
);

macro_rules! catalog_delete {
    ($handler:ident, $method:ident, $parse:path, $path:literal, $param:literal, $op:literal) => {
        #[utoipa::path(
                                            delete,
                                            path = $path,
                                            operation_id = $op,
                                            params(
                                                ($param = String, Path, format = Uuid),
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
        pub async fn $handler(
            State(state): State<ServerState>,
            Extension(request_id): Extension<RequestId>,
            AxumPath(id): AxumPath<String>,
            headers: HeaderMap,
        ) -> Result<Json<MutationResponse>, ApiError> {
            let id = parse_path_id(&id, $parse, &request_id)?;
            let operation_id = operation_id(&headers, &request_id)?;
            let mutation = state
                .service
                .$method(operation_id, id)
                .await
                .map_err(|error| ApiError::from_app(error, &request_id))?;
            Ok(Json(mutation.into()))
        }
    };
}

catalog_delete!(
    delete_project,
    delete_project,
    ProjectId::parse,
    "/api/v1/projects/{project_id}",
    "project_id",
    "delete_project"
);
catalog_delete!(
    delete_section,
    delete_section,
    SectionId::parse,
    "/api/v1/sections/{section_id}",
    "section_id",
    "delete_section"
);
catalog_delete!(
    delete_tag,
    delete_tag,
    TagId::parse,
    "/api/v1/tags/{tag_id}",
    "tag_id",
    "delete_tag"
);
catalog_delete!(
    delete_template,
    delete_template,
    TemplateId::parse,
    "/api/v1/templates/{template_id}",
    "template_id",
    "delete_template"
);
catalog_delete!(
    delete_saved_filter,
    delete_saved_filter,
    SavedFilterId::parse,
    "/api/v1/saved_filters/{filter_id}",
    "filter_id",
    "delete_saved_filter"
);

#[utoipa::path(
    post,
    path = "/api/v1/templates/apply",
    operation_id = "apply_template",
    request_body = ApplyTemplateRequest,
    params(("Idempotency-Key" = String, Header, format = Uuid)),
    responses(
        (status = 201, body = MutationResponse),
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
pub async fn apply_template(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    headers: HeaderMap,
    payload: Result<Json<ApplyTemplateRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<MutationResponse>), ApiError> {
    let operation_id = operation_id(&headers, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    let apply = payload.into_apply(&request_id)?;
    let mutation = state
        .service
        .apply_template(operation_id, apply)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok((StatusCode::CREATED, Json(mutation.into())))
}

// ── comments / relations / activity ────────────────────────────────────────

#[utoipa::path(
    get,
    path = "/api/v1/tasks/{task_id}/comments",
    operation_id = "list_comments",
    params(("task_id" = String, Path, format = Uuid)),
    responses(
        (status = 200, body = CommentListResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 404, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_comments(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(task_id): AxumPath<String>,
) -> Result<Json<CommentListResponse>, ApiError> {
    let task_id = parse_path_id(&task_id, TaskId::parse, &request_id)?;
    let comments = state
        .service
        .list_comments(task_id)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(CommentListResponse {
        comments: comments.into_iter().map(Into::into).collect(),
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/tasks/{task_id}/comments",
    operation_id = "create_comment",
    request_body = CreateCommentRequest,
    params(
        ("task_id" = String, Path, format = Uuid),
        ("Idempotency-Key" = String, Header, format = Uuid)
    ),
    responses(
        (status = 201, body = MutationResponse),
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
pub async fn create_comment(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(task_id): AxumPath<String>,
    headers: HeaderMap,
    payload: Result<Json<CreateCommentRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<MutationResponse>), ApiError> {
    let task_id = parse_path_id(&task_id, TaskId::parse, &request_id)?;
    let operation_id = operation_id(&headers, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    let mutation = state
        .service
        .create_comment(operation_id, task_id, payload.content)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok((StatusCode::CREATED, Json(mutation.into())))
}

#[utoipa::path(
    patch,
    path = "/api/v1/comments/{comment_id}",
    operation_id = "patch_comment",
    request_body = PatchCommentRequest,
    params(
        ("comment_id" = String, Path, format = Uuid),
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
pub async fn patch_comment(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(comment_id): AxumPath<String>,
    headers: HeaderMap,
    payload: Result<Json<PatchCommentRequest>, JsonRejection>,
) -> Result<Json<MutationResponse>, ApiError> {
    let comment_id = parse_path_id(&comment_id, CommentId::parse, &request_id)?;
    let operation_id = operation_id(&headers, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    let mutation = state
        .service
        .patch_comment(operation_id, comment_id, payload.content)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

#[utoipa::path(
    delete,
    path = "/api/v1/comments/{comment_id}",
    operation_id = "delete_comment",
    params(
        ("comment_id" = String, Path, format = Uuid),
        ("Idempotency-Key" = String, Header, format = Uuid)
    ),
    responses(
        (status = 200, body = MutationResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 404, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn delete_comment(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(comment_id): AxumPath<String>,
    headers: HeaderMap,
) -> Result<Json<MutationResponse>, ApiError> {
    let comment_id = parse_path_id(&comment_id, CommentId::parse, &request_id)?;
    let operation_id = operation_id(&headers, &request_id)?;
    let mutation = state
        .service
        .delete_comment(operation_id, comment_id)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

#[utoipa::path(
    get,
    path = "/api/v1/tasks/{task_id}/relations",
    operation_id = "list_relations",
    params(("task_id" = String, Path, format = Uuid)),
    responses(
        (status = 200, body = RelationListResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 404, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_relations(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(task_id): AxumPath<String>,
) -> Result<Json<RelationListResponse>, ApiError> {
    let task_id = parse_path_id(&task_id, TaskId::parse, &request_id)?;
    let relations = state
        .service
        .list_relations(task_id)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(RelationListResponse {
        relations: relations.into_iter().map(Into::into).collect(),
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/tasks/{task_id}/relations",
    operation_id = "add_relation",
    request_body = AddRelationRequest,
    params(
        ("task_id" = String, Path, format = Uuid),
        ("Idempotency-Key" = String, Header, format = Uuid)
    ),
    responses(
        (status = 201, body = MutationResponse),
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
pub async fn add_relation(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(task_id): AxumPath<String>,
    headers: HeaderMap,
    payload: Result<Json<AddRelationRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<MutationResponse>), ApiError> {
    let from_task_id = parse_path_id(&task_id, TaskId::parse, &request_id)?;
    let operation_id = operation_id(&headers, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    if payload.kind != "blocks" {
        return Err(validation_error(
            junban_domain::ValidationError::InvalidFormat {
                field: "kind",
                expected: "blocks",
            },
            &request_id,
        ));
    }
    let to_task_id =
        TaskId::parse(&payload.to_task_id).map_err(|e| validation_error(e, &request_id))?;
    let mutation = state
        .service
        .add_blocks_relation(operation_id, from_task_id, to_task_id)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok((StatusCode::CREATED, Json(mutation.into())))
}

#[utoipa::path(
    delete,
    path = "/api/v1/tasks/{task_id}/relations/{to_task_id}",
    operation_id = "remove_relation",
    params(
        ("task_id" = String, Path, format = Uuid),
        ("to_task_id" = String, Path, format = Uuid),
        ("Idempotency-Key" = String, Header, format = Uuid),
        ("kind" = Option<String>, Query)
    ),
    responses(
        (status = 200, body = MutationResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 404, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn remove_relation(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath((task_id, to_task_id)): AxumPath<(String, String)>,
    Query(query): Query<RelationKindQuery>,
    headers: HeaderMap,
) -> Result<Json<MutationResponse>, ApiError> {
    let from_task_id = parse_path_id(&task_id, TaskId::parse, &request_id)?;
    let to_task_id = parse_path_id(&to_task_id, TaskId::parse, &request_id)?;
    let operation_id = operation_id(&headers, &request_id)?;
    let kind = query.kind.as_deref().unwrap_or("blocks");
    if kind != "blocks" {
        return Err(validation_error(
            junban_domain::ValidationError::InvalidFormat {
                field: "kind",
                expected: "blocks",
            },
            &request_id,
        ));
    }
    let mutation = state
        .service
        .remove_blocks_relation(operation_id, from_task_id, to_task_id)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

#[derive(Debug, Default, Deserialize)]
pub struct RelationKindQuery {
    kind: Option<String>,
}

#[derive(Debug, Default, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct ActivityQuery {
    pub after_revision: Option<u64>,
    pub after_sequence: Option<u32>,
    /// Page size in `1..=100`. Defaults to 50 when omitted.
    #[param(minimum = 1, maximum = 100)]
    pub limit: Option<u32>,
}

#[utoipa::path(
    get,
    path = "/api/v1/tasks/{task_id}/activity",
    operation_id = "list_task_activity",
    params(
        ("task_id" = String, Path, format = Uuid),
        ActivityQuery
    ),
    responses(
        (status = 200, body = TaskActivityResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 404, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_task_activity(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(task_id): AxumPath<String>,
    Query(query): Query<ActivityQuery>,
) -> Result<Json<TaskActivityResponse>, ApiError> {
    let task_id = parse_path_id(&task_id, TaskId::parse, &request_id)?;
    let limit = query.limit.unwrap_or(ACTIVITY_PAGE_DEFAULT);
    if limit == 0 || limit > ACTIVITY_PAGE_MAX {
        return Err(validation_error(
            junban_domain::ValidationError::OutOfRange {
                field: "limit",
                min: 1,
                max: i64::from(ACTIVITY_PAGE_MAX),
            },
            &request_id,
        ));
    }
    let activity = state
        .service
        .list_task_activity(task_id, query.after_revision, query.after_sequence, limit)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(TaskActivityResponse {
        activity: activity.into_iter().map(Into::into).collect(),
    }))
}

// ── undo / parsers / events ────────────────────────────────────────────────

#[utoipa::path(
    post,
    path = "/api/v1/operations/{source_operation_id}/undo",
    operation_id = "undo_operation",
    params(
        ("source_operation_id" = String, Path, format = Uuid),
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
pub async fn undo_operation(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(source_operation_id): AxumPath<String>,
    headers: HeaderMap,
) -> Result<Json<MutationResponse>, ApiError> {
    let source_operation_id = parse_path_id(&source_operation_id, OperationId::parse, &request_id)?;
    // The new Idempotency-Key is the undo operation ID.
    let new_operation_id = operation_id(&headers, &request_id)?;
    let mutation = state
        .service
        .undo(source_operation_id, new_operation_id)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

#[utoipa::path(
    post,
    path = "/api/v1/parse/quick-entry",
    operation_id = "parse_quick_entry",
    request_body = ParseQuickEntryRequest,
    responses(
        (status = 200, body = QuickEntryDto),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn parse_quick_entry_route(
    Extension(request_id): Extension<RequestId>,
    payload: Result<Json<ParseQuickEntryRequest>, JsonRejection>,
) -> Result<Json<QuickEntryDto>, ApiError> {
    let payload = extract_json(payload, &request_id)?;
    let as_of_date = server_as_of_date();
    let entry = parse_quick_entry(&payload.input, as_of_date)
        .map_err(|e| validation_error(e, &request_id))?;
    Ok(Json(entry.into()))
}

#[utoipa::path(
    post,
    path = "/api/v1/parse/filter",
    operation_id = "parse_filter",
    request_body = ParseFilterRequest,
    responses(
        (status = 200, body = ParsedFilterResponse),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn parse_filter_route(
    Extension(request_id): Extension<RequestId>,
    payload: Result<Json<ParseFilterRequest>, JsonRejection>,
) -> Result<Json<ParsedFilterResponse>, ApiError> {
    let payload = extract_json(payload, &request_id)?;
    let as_of_date = server_as_of_date();
    let query =
        parse_filter(&payload.input, as_of_date).map_err(|e| validation_error(e, &request_id))?;
    let mut response = ParsedFilterResponse::from(query);
    response.as_of_date = as_of_date;
    Ok(Json(response))
}

#[utoipa::path(
    post,
    path = "/api/v1/parse/text-import",
    operation_id = "parse_text_import",
    request_body = ParseTextImportRequest,
    responses(
        (status = 200, body = TextImportResponse),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn parse_text_import_route(
    Extension(request_id): Extension<RequestId>,
    payload: Result<Json<ParseTextImportRequest>, JsonRejection>,
) -> Result<Json<TextImportResponse>, ApiError> {
    let payload = extract_json(payload, &request_id)?;
    let drafts = parse_text_import(&payload.input).map_err(|e| validation_error(e, &request_id))?;
    Ok(Json(TextImportResponse {
        drafts: drafts.into_iter().map(Into::into).collect(),
    }))
}

#[derive(Debug, Default, Deserialize)]
pub struct EventQuery {
    since: Option<String>,
    /// Client-held event epoch. Mismatch returns `409 event_reset_required`.
    event_epoch: Option<String>,
}

#[utoipa::path(
    get,
    path = "/api/v1/events",
    operation_id = "events",
    params(
        ("since" = Option<u64>, Query),
        ("event_epoch" = String, Query),
        ("Last-Event-ID" = Option<u64>, Header)
    ),
    responses(
        (status = 200, description = "Revisioned committed-event stream", content_type = "text/event-stream"),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn events(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    Extension(authority): Extension<crate::sse::StreamAuthority>,
    Query(query): Query<EventQuery>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let client_epoch = query
        .event_epoch
        .as_deref()
        .ok_or_else(|| event_reset_required(&request_id))?;
    if Uuid::parse_str(client_epoch).is_err() {
        return Err(event_reset_required(&request_id));
    }

    let since = if let Some(since) = query.since {
        since
            .parse::<u64>()
            .map_err(|_| event_reset_required(&request_id))?
    } else if let Some(value) = headers.get("last-event-id") {
        value
            .to_str()
            .ok()
            .and_then(|value| value.parse().ok())
            .ok_or_else(|| event_reset_required(&request_id))?
    } else {
        return Err(event_reset_required(&request_id));
    };

    let sync = authority
        .until_cancelled(state.service.get_sync_state())
        .await
        .ok_or_else(|| stream_ended(&request_id))?
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    if client_epoch != sync.event_epoch || since > sync.revision {
        return Err(event_reset_required(&request_id));
    }

    let permit = stream_permit(&state, &request_id)?;

    // Subscribe first so commits racing with durable catch-up remain queued.
    let receiver = state.events.subscribe();
    let catch_up = authority
        .until_cancelled(state.service.list_events(since))
        .await
        .ok_or_else(|| stream_ended(&request_id))?
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    if matches!(catch_up, junban_app::EventCatchUp::ResyncRequired { .. }) {
        return Err(event_reset_required(&request_id));
    }

    let mut response = open_sse_stream(
        state.service.clone(),
        receiver,
        catch_up,
        since,
        authority,
        permit,
        std::sync::Arc::clone(&state.active_forwarders),
    )
    .into_response();
    if let Ok(epoch) = HeaderValue::from_str(&sync.event_epoch) {
        response.headers_mut().insert("x-junban-event-epoch", epoch);
    }
    Ok(response)
}

fn event_reset_required(request_id: &RequestId) -> ApiError {
    ApiError::new(
        StatusCode::CONFLICT,
        "event_reset_required",
        "event history was reset; full resync is required",
        false,
        request_id,
    )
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
    payload: Result<Json<ReleaseReminderLeaseRequest>, JsonRejection>,
) -> Result<StatusCode, ApiError> {
    let payload = extract_json(payload, &request_id)?;
    let fence_term = parse_fence_term(&payload.fence_term, &request_id)?;
    state
        .service
        .release_reminder_lease(fence_term)
        .await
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
    let reminders = state
        .service
        .claim_due_reminders(fence_term, payload.limit, payload.claim_secs)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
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
    state
        .service
        .settle_reminder_delivered(
            fence_term,
            task_id,
            payload.remind_at,
            payload.claim_attempt,
            payload.channel.into(),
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

fn stream_permit(
    state: &ServerState,
    request_id: &RequestId,
) -> Result<crate::sse::SseConnectionPermit, ApiError> {
    state.try_acquire_sse().ok_or_else(|| {
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "sse_connection_limit",
            "too many concurrent event streams",
            true,
            request_id,
        )
    })
}

fn stream_ended(request_id: &RequestId) -> ApiError {
    ApiError::new(
        StatusCode::UNAUTHORIZED,
        "authentication_required",
        "stream authorization ended",
        false,
        request_id,
    )
}

/// A null ID requests a full refresh after connect or lag; otherwise only the named plugin changed.
#[cfg(feature = "plugin-sdk")]
#[derive(serde::Serialize, utoipa::ToSchema)]
pub struct PluginContributionEventDto {
    #[schema(required = true)]
    pub plugin_id: Option<String>,
}

#[cfg(feature = "plugin-sdk")]
#[utoipa::path(
    get, path = "/api/v1/plugins/contributions/events", operation_id = "plugin_contribution_events",
    responses(
        (status = 200, description = "Ephemeral contribution invalidations", content_type = "text/event-stream", body = PluginContributionEventDto),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 403, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ), security(("bearer_auth" = []))
)]
pub async fn plugin_contribution_events(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    Extension(authority): Extension<crate::sse::StreamAuthority>,
) -> Result<impl IntoResponse, ApiError> {
    let permit = stream_permit(&state, &request_id)?;
    let changes = state.plugin_runtime.subscribe_contribution_changes();
    Ok(crate::sse::authorized_sse(
        16,
        authority,
        permit,
        state.active_forwarders,
        move |sender| forward_contribution_changes(changes, sender),
    ))
}

#[cfg(feature = "plugin-sdk")]
pub(crate) async fn forward_contribution_changes(
    mut changes: tokio::sync::broadcast::Receiver<junban_plugin_sdk::PluginId>,
    sender: tokio::sync::mpsc::Sender<Result<axum::response::sse::Event, std::convert::Infallible>>,
) {
    use axum::response::sse::Event;
    use tokio::sync::broadcast::error::RecvError;
    let mut plugin_id = None;
    loop {
        let Ok(event) = Event::default().json_data(PluginContributionEventDto { plugin_id }) else {
            return;
        };
        if sender.send(Ok(event)).await.is_err() {
            return;
        }
        plugin_id = match changes.recv().await {
            Ok(id) => Some(id.into_string()),
            Err(RecvError::Lagged(_)) => None,
            Err(RecvError::Closed) => return,
        };
    }
}

// ── time blocks / time slots ───────────────────────────────────────────────

#[derive(Debug, Default, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct ListTimeBlocksQuery {
    /// Inclusive civil start date (`YYYY-MM-DD`). Defaults to server-local today.
    #[param(value_type = Option<String>, format = Date)]
    pub from: Option<String>,
    /// Inclusive civil end date (`YYYY-MM-DD`). Defaults to `from`.
    #[param(value_type = Option<String>, format = Date)]
    pub to: Option<String>,
}

#[derive(Debug, Default, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct ListTimeSlotsQuery {
    /// Civil date filter (`YYYY-MM-DD`). Defaults to server-local today.
    #[param(value_type = Option<String>, format = Date)]
    pub date: Option<String>,
    /// Optional project filter. Use `-` for unscoped slots.
    pub project_id: Option<String>,
}

#[utoipa::path(
    get,
    path = "/api/v1/time-blocks",
    operation_id = "list_time_blocks",
    params(ListTimeBlocksQuery),
    responses(
        (status = 200, body = TimeBlockListResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_time_blocks(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    Query(query): Query<ListTimeBlocksQuery>,
) -> Result<Json<TimeBlockListResponse>, ApiError> {
    let today = server_as_of_date();
    let from = parse_date_param(query.from.as_deref(), "from", &request_id)?.unwrap_or(today);
    let to = parse_date_param(query.to.as_deref(), "to", &request_id)?.unwrap_or(from);
    let page = state
        .service
        .list_timeblocking_range(from, to)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(TimeBlockListResponse {
        time_blocks: page.blocks.into_iter().map(Into::into).collect(),
        revision: page.revision,
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/time-blocks",
    operation_id = "create_time_block",
    request_body = CreateTimeBlockRequest,
    params(("Idempotency-Key" = String, Header, format = Uuid)),
    responses(
        (status = 201, body = MutationResponse),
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
pub async fn create_time_block(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    headers: HeaderMap,
    payload: Result<Json<CreateTimeBlockRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<MutationResponse>), ApiError> {
    let operation_id = operation_id(&headers, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    let draft = payload.into_draft(&request_id)?;
    let mutation = state
        .service
        .create_time_block(operation_id, draft)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok((StatusCode::CREATED, Json(mutation.into())))
}

#[utoipa::path(
    patch,
    path = "/api/v1/time-blocks/{time_block_id}",
    operation_id = "patch_time_block",
    request_body = PatchTimeBlockRequest,
    params(
        ("time_block_id" = String, Path, format = Uuid),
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
pub async fn patch_time_block(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(time_block_id): AxumPath<String>,
    headers: HeaderMap,
    payload: Result<Json<PatchTimeBlockRequest>, JsonRejection>,
) -> Result<Json<MutationResponse>, ApiError> {
    let time_block_id = parse_path_id(&time_block_id, TimeBlockId::parse, &request_id)?;
    let operation_id = operation_id(&headers, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    let patch = payload.into_patch(&request_id)?;
    let mutation = state
        .service
        .patch_time_block(operation_id, time_block_id, patch)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

#[utoipa::path(
    delete,
    path = "/api/v1/time-blocks/{time_block_id}",
    operation_id = "delete_time_block",
    params(
        ("time_block_id" = String, Path, format = Uuid),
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
pub async fn delete_time_block(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(time_block_id): AxumPath<String>,
    headers: HeaderMap,
) -> Result<Json<MutationResponse>, ApiError> {
    let time_block_id = parse_path_id(&time_block_id, TimeBlockId::parse, &request_id)?;
    let operation_id = operation_id(&headers, &request_id)?;
    let mutation = state
        .service
        .delete_time_block(operation_id, time_block_id)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

#[utoipa::path(
    post,
    path = "/api/v1/time-blocks/{time_block_id}/move",
    operation_id = "move_time_block",
    request_body = MoveTimeBlockRequest,
    params(
        ("time_block_id" = String, Path, format = Uuid),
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
pub async fn move_time_block(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(time_block_id): AxumPath<String>,
    headers: HeaderMap,
    payload: Result<Json<MoveTimeBlockRequest>, JsonRejection>,
) -> Result<Json<MutationResponse>, ApiError> {
    let time_block_id = parse_path_id(&time_block_id, TimeBlockId::parse, &request_id)?;
    let operation_id = operation_id(&headers, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    let range = payload.into_range(&request_id)?;
    let mutation = state
        .service
        .move_time_block(operation_id, time_block_id, range)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

#[utoipa::path(
    post,
    path = "/api/v1/time-blocks/{time_block_id}/resize",
    operation_id = "resize_time_block",
    request_body = ResizeTimeBlockRequest,
    params(
        ("time_block_id" = String, Path, format = Uuid),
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
pub async fn resize_time_block(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(time_block_id): AxumPath<String>,
    headers: HeaderMap,
    payload: Result<Json<ResizeTimeBlockRequest>, JsonRejection>,
) -> Result<Json<MutationResponse>, ApiError> {
    let time_block_id = parse_path_id(&time_block_id, TimeBlockId::parse, &request_id)?;
    let operation_id = operation_id(&headers, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    let range = payload.into_range(&request_id)?;
    let mutation = state
        .service
        .resize_time_block(operation_id, time_block_id, range)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

#[utoipa::path(
    get,
    path = "/api/v1/time-blocks/replan/preview",
    operation_id = "preview_replan_time_blocks",
    responses(
        (status = 200, body = ReplanTimeBlocksPreviewResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn preview_replan_time_blocks(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
) -> Result<Json<ReplanTimeBlocksPreviewResponse>, ApiError> {
    let preview = state
        .service
        .preview_replan_past_blocks()
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(ReplanTimeBlocksPreviewResponse {
        as_of_date: preview.as_of_date,
        candidate_ids: preview
            .candidate_ids
            .into_iter()
            .map(|id| id.to_string())
            .collect(),
        time_blocks: preview.blocks.into_iter().map(Into::into).collect(),
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/time-blocks/replan",
    operation_id = "replan_time_blocks",
    request_body = ReplanTimeBlocksRequest,
    params(("Idempotency-Key" = String, Header, format = Uuid)),
    responses(
        (status = 200, body = MutationResponse),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn replan_time_blocks(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    headers: HeaderMap,
    payload: Result<Json<ReplanTimeBlocksRequest>, JsonRejection>,
) -> Result<Json<MutationResponse>, ApiError> {
    let operation_id = operation_id(&headers, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    let expected_candidate_ids = payload
        .expected_candidate_ids
        .iter()
        .map(|id| parse_path_id(id, TimeBlockId::parse, &request_id))
        .collect::<Result<Vec<_>, _>>()?;
    let mutation = state
        .service
        .replan_past_blocks(
            operation_id,
            payload.action.into(),
            payload.expected_as_of_date,
            expected_candidate_ids,
        )
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

#[utoipa::path(
    get,
    path = "/api/v1/time-slots",
    operation_id = "list_time_slots",
    params(ListTimeSlotsQuery),
    responses(
        (status = 200, body = TimeSlotListResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_time_slots(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    Query(query): Query<ListTimeSlotsQuery>,
) -> Result<Json<TimeSlotListResponse>, ApiError> {
    let date = parse_date_param(query.date.as_deref(), "date", &request_id)?
        .unwrap_or_else(server_as_of_date);
    let project_filter =
        parse_nullable_id_filter(query.project_id.as_deref(), ProjectId::parse, &request_id)?;
    let page = state
        .service
        .list_timeblocking_range(date, date)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    let time_slots = page
        .slots
        .into_iter()
        .filter(|slot| match project_filter {
            None => true,
            Some(None) => slot.project_id.is_none(),
            Some(Some(project_id)) => slot.project_id == Some(project_id),
        })
        .map(Into::into)
        .collect();
    Ok(Json(TimeSlotListResponse {
        time_slots,
        revision: page.revision,
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/time-slots",
    operation_id = "create_time_slot",
    request_body = CreateTimeSlotRequest,
    params(("Idempotency-Key" = String, Header, format = Uuid)),
    responses(
        (status = 201, body = MutationResponse),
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
pub async fn create_time_slot(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    headers: HeaderMap,
    payload: Result<Json<CreateTimeSlotRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<MutationResponse>), ApiError> {
    let operation_id = operation_id(&headers, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    let draft = payload.into_draft(&request_id)?;
    let mutation = state
        .service
        .create_time_slot(operation_id, draft)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok((StatusCode::CREATED, Json(mutation.into())))
}

#[utoipa::path(
    patch,
    path = "/api/v1/time-slots/{time_slot_id}",
    operation_id = "patch_time_slot",
    request_body = PatchTimeSlotRequest,
    params(
        ("time_slot_id" = String, Path, format = Uuid),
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
pub async fn patch_time_slot(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(time_slot_id): AxumPath<String>,
    headers: HeaderMap,
    payload: Result<Json<PatchTimeSlotRequest>, JsonRejection>,
) -> Result<Json<MutationResponse>, ApiError> {
    let time_slot_id = parse_path_id(&time_slot_id, TimeSlotId::parse, &request_id)?;
    let operation_id = operation_id(&headers, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    let patch = payload.into_patch(&request_id)?;
    let mutation = state
        .service
        .patch_time_slot(operation_id, time_slot_id, patch)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

#[utoipa::path(
    delete,
    path = "/api/v1/time-slots/{time_slot_id}",
    operation_id = "delete_time_slot",
    params(
        ("time_slot_id" = String, Path, format = Uuid),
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
pub async fn delete_time_slot(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(time_slot_id): AxumPath<String>,
    headers: HeaderMap,
) -> Result<Json<MutationResponse>, ApiError> {
    let time_slot_id = parse_path_id(&time_slot_id, TimeSlotId::parse, &request_id)?;
    let operation_id = operation_id(&headers, &request_id)?;
    let mutation = state
        .service
        .delete_time_slot(operation_id, time_slot_id)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

#[utoipa::path(
    post,
    path = "/api/v1/time-slots/{time_slot_id}/tasks",
    operation_id = "append_time_slot_task",
    request_body = AppendTimeSlotTaskRequest,
    params(
        ("time_slot_id" = String, Path, format = Uuid),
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
pub async fn append_time_slot_task(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(time_slot_id): AxumPath<String>,
    headers: HeaderMap,
    payload: Result<Json<AppendTimeSlotTaskRequest>, JsonRejection>,
) -> Result<Json<MutationResponse>, ApiError> {
    let time_slot_id = parse_path_id(&time_slot_id, TimeSlotId::parse, &request_id)?;
    let operation_id = operation_id(&headers, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    let task_id = payload.into_task_id(&request_id)?;
    let mutation = state
        .service
        .append_slot_task(operation_id, time_slot_id, task_id)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

#[utoipa::path(
    put,
    path = "/api/v1/time-slots/{time_slot_id}/tasks",
    operation_id = "replace_time_slot_tasks",
    request_body = ReplaceTimeSlotTasksRequest,
    params(
        ("time_slot_id" = String, Path, format = Uuid),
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
pub async fn replace_time_slot_tasks(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(time_slot_id): AxumPath<String>,
    headers: HeaderMap,
    payload: Result<Json<ReplaceTimeSlotTasksRequest>, JsonRejection>,
) -> Result<Json<MutationResponse>, ApiError> {
    let time_slot_id = parse_path_id(&time_slot_id, TimeSlotId::parse, &request_id)?;
    let operation_id = operation_id(&headers, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    let ordered_ids = payload.into_task_ids(&request_id)?;
    let mutation = state
        .service
        .reorder_slot_tasks(operation_id, time_slot_id, ordered_ids)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

#[utoipa::path(
    delete,
    path = "/api/v1/time-slots/{time_slot_id}/tasks/{task_id}",
    operation_id = "remove_time_slot_task",
    params(
        ("time_slot_id" = String, Path, format = Uuid),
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
pub async fn remove_time_slot_task(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath((time_slot_id, task_id)): AxumPath<(String, String)>,
    headers: HeaderMap,
) -> Result<Json<MutationResponse>, ApiError> {
    let time_slot_id = parse_path_id(&time_slot_id, TimeSlotId::parse, &request_id)?;
    let task_id = parse_path_id(&task_id, TaskId::parse, &request_id)?;
    let operation_id = operation_id(&headers, &request_id)?;
    let mutation = state
        .service
        .remove_slot_task(operation_id, time_slot_id, task_id)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

// ── planning / analytics reads ─────────────────────────────────────────────

#[derive(Debug, Default, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct CalendarTasksQuery {
    /// Inclusive civil start date (`YYYY-MM-DD`). Required.
    #[param(required = true, value_type = String, format = Date)]
    pub from: Option<String>,
    /// Inclusive civil end date (`YYYY-MM-DD`). Required.
    #[param(required = true, value_type = String, format = Date)]
    pub to: Option<String>,
    /// Optional exact project filter.
    pub project_id: Option<String>,
}

#[derive(Debug, Default, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct PlanningDateQuery {
    /// Civil date (`YYYY-MM-DD`). Defaults to server-local today.
    #[param(value_type = Option<String>, format = Date)]
    pub date: Option<String>,
    /// Daily capacity in whole minutes (`60..=1440`). Defaults to 480.
    #[param(minimum = 60, maximum = 1440)]
    pub capacity_minutes: Option<u32>,
}

#[derive(Debug, Default, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct WeeklyReviewQuery {
    /// Civil date inside the current week (`YYYY-MM-DD`). Defaults to server-local today.
    #[param(value_type = Option<String>, format = Date)]
    pub date: Option<String>,
    /// Week start: `sunday` (default) or `monday`.
    pub week_start: Option<String>,
}

#[derive(Debug, Default, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct StatsQuery {
    /// Inclusive civil start date (`YYYY-MM-DD`). Required.
    #[param(required = true, value_type = String, format = Date)]
    pub from: Option<String>,
    /// Inclusive civil end date (`YYYY-MM-DD`). Required.
    #[param(required = true, value_type = String, format = Date)]
    pub to: Option<String>,
}

#[derive(Debug, Default, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct MotivationDateQuery {
    /// Civil date (`YYYY-MM-DD`). Defaults to server-local today.
    #[param(value_type = Option<String>, format = Date)]
    pub date: Option<String>,
}

fn require_date_param(
    raw: Option<&str>,
    field: &'static str,
    request_id: &RequestId,
) -> Result<Date, ApiError> {
    parse_date_param(raw, field, request_id)?.ok_or_else(|| {
        validation_error(junban_domain::ValidationError::Empty { field }, request_id)
    })
}

fn parse_capacity_param(
    raw: Option<u32>,
    request_id: &RequestId,
) -> Result<Option<DailyCapacityMinutes>, ApiError> {
    match raw {
        None => Ok(None),
        Some(value) => DailyCapacityMinutes::new(value)
            .map(Some)
            .map_err(|error| validation_error(error, request_id)),
    }
}

fn parse_week_start_param(
    raw: Option<&str>,
    request_id: &RequestId,
) -> Result<Option<WeekStart>, ApiError> {
    match raw {
        None => Ok(None),
        Some(value) => WeekStart::parse(value)
            .map(Some)
            .map_err(|error| validation_error(error, request_id)),
    }
}

fn id_strings(ids: impl IntoIterator<Item = junban_domain::TaskId>) -> Vec<String> {
    ids.into_iter().map(|id| id.to_string()).collect()
}

#[utoipa::path(
    get,
    path = "/api/v1/calendar/tasks",
    operation_id = "calendar_tasks",
    params(CalendarTasksQuery),
    responses(
        (status = 200, body = CalendarTasksResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn calendar_tasks(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    Query(query): Query<CalendarTasksQuery>,
) -> Result<Json<CalendarTasksResponse>, ApiError> {
    let from = require_date_param(query.from.as_deref(), "from", &request_id)?;
    let to = require_date_param(query.to.as_deref(), "to", &request_id)?;
    let project_id = match query.project_id.as_deref() {
        None => None,
        Some(raw) => Some(ProjectId::parse(raw).map_err(|e| validation_error(e, &request_id))?),
    };
    let as_of = server_list_as_of().map_err(|error| validation_error(error, &request_id))?;
    let page = state
        .service
        .calendar_tasks(from, to, project_id, as_of)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(CalendarTasksResponse {
        tasks: page.tasks.into_iter().map(Into::into).collect(),
        revision: page.revision,
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/planning/daily",
    operation_id = "planning_daily",
    params(PlanningDateQuery),
    responses(
        (status = 200, body = DailyPlanResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn planning_daily(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    Query(query): Query<PlanningDateQuery>,
) -> Result<Json<DailyPlanResponse>, ApiError> {
    let (today, zone) = server_planning_clock();
    let date = parse_date_param(query.date.as_deref(), "date", &request_id)?.unwrap_or(today);
    let capacity = parse_capacity_param(query.capacity_minutes, &request_id)?;
    let page = state
        .service
        .daily_plan(date, capacity, &zone)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(DailyPlanResponse {
        as_of_date: date,
        overdue_task_ids: id_strings(page.overdue_task_ids),
        overdue_tasks: page.overdue_tasks.into_iter().map(Into::into).collect(),
        focus_task_ids: id_strings(page.focus_task_ids),
        focus_tasks: page.focus_tasks.into_iter().map(Into::into).collect(),
        estimated_total_minutes: page.estimated_total_minutes,
        capacity_minutes: page.capacity_minutes,
        revision: page.revision,
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/planning/end-of-day",
    operation_id = "planning_end_of_day",
    params(PlanningDateQuery),
    responses(
        (status = 200, body = EndOfDayResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn planning_end_of_day(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    Query(query): Query<PlanningDateQuery>,
) -> Result<Json<EndOfDayResponse>, ApiError> {
    let (today, zone) = server_planning_clock();
    let date = parse_date_param(query.date.as_deref(), "date", &request_id)?.unwrap_or(today);
    let capacity = parse_capacity_param(query.capacity_minutes, &request_id)?;
    let page = state
        .service
        .end_of_day(date, capacity, &zone)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(EndOfDayResponse {
        as_of_date: date,
        win_task_ids: id_strings(page.win_task_ids),
        win_tasks: page.win_tasks.into_iter().map(Into::into).collect(),
        carry_over_task_ids: id_strings(page.carry_over_task_ids),
        carry_over_tasks: page.carry_over_tasks.into_iter().map(Into::into).collect(),
        tomorrow_task_ids: id_strings(page.tomorrow_task_ids),
        tomorrow_tasks: page.tomorrow_tasks.into_iter().map(Into::into).collect(),
        tomorrow_estimated_minutes: page.tomorrow_estimated_minutes,
        completion_rate_percent: page.completion_rate_percent,
        capacity_minutes: page.capacity_minutes,
        revision: page.revision,
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/planning/weekly",
    operation_id = "planning_weekly",
    params(WeeklyReviewQuery),
    responses(
        (status = 200, body = WeeklyReviewResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn planning_weekly(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    Query(query): Query<WeeklyReviewQuery>,
) -> Result<Json<WeeklyReviewResponse>, ApiError> {
    let (today, zone) = server_planning_clock();
    let date = parse_date_param(query.date.as_deref(), "date", &request_id)?.unwrap_or(today);
    let week_start = parse_week_start_param(query.week_start.as_deref(), &request_id)?;
    let page = state
        .service
        .weekly_review(date, week_start, &zone)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(WeeklyReviewResponse::from_page(page, date)))
}

#[utoipa::path(
    get,
    path = "/api/v1/settings",
    operation_id = "get_settings",
    responses(
        (status = 200, body = AppSettingsResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_settings(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
) -> Result<Json<AppSettingsResponse>, ApiError> {
    let settings = state
        .service
        .get_settings()
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(settings.into()))
}

#[utoipa::path(
    patch,
    path = "/api/v1/settings",
    operation_id = "patch_settings",
    request_body = PatchSettingsRequest,
    params(
        ("Idempotency-Key" = String, Header, format = Uuid)
    ),
    responses(
        (status = 200, body = MutationResponse),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn patch_settings(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    headers: HeaderMap,
    payload: Result<Json<PatchSettingsRequest>, JsonRejection>,
) -> Result<Json<MutationResponse>, ApiError> {
    let operation_id = operation_id(&headers, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    let patch = payload.into_patch(&request_id)?;
    let mutation = state
        .service
        .patch_settings(operation_id, patch)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

#[utoipa::path(
    post,
    path = "/api/v1/imports/preview",
    operation_id = "preview_import",
    request_body = ImportPreviewRequest,
    responses(
        (status = 200, body = TransferPreviewResponse),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn preview_import(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    payload: Result<Json<ImportPreviewRequest>, JsonRejection>,
) -> Result<Json<TransferPreviewResponse>, ApiError> {
    let payload = extract_json(payload, &request_id)?;
    let preview = state
        .service
        .preview_import(payload.format.into_domain(), payload.content)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(preview.into()))
}

#[utoipa::path(
    post,
    path = "/api/v1/imports/apply",
    operation_id = "apply_import",
    request_body = ImportApplyRequest,
    params(
        ("Idempotency-Key" = String, Header, format = Uuid)
    ),
    responses(
        (status = 200, body = MutationResponse),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn apply_import(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    headers: HeaderMap,
    payload: Result<Json<ImportApplyRequest>, JsonRejection>,
) -> Result<Json<MutationResponse>, ApiError> {
    let operation_id = operation_id(&headers, &request_id)?;
    let payload = extract_json(payload, &request_id)?;
    let mutation = state
        .service
        .apply_import(operation_id, payload.into_apply())
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(mutation.into()))
}

struct StagedFileStream {
    inner: ReaderStream<tokio::fs::File>,
    _staged: StagedFile,
    _permit: StagedArtifactPermit,
}

impl Stream for StagedFileStream {
    type Item = Result<Bytes, io::Error>;

    fn poll_next(self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let this = self.get_mut();
        Pin::new(&mut this.inner).poll_next(context)
    }
}

async fn streamed_staged_body(
    staged: StagedFile,
    permit: StagedArtifactPermit,
) -> io::Result<Body> {
    let file = tokio::fs::File::open(staged.path()).await?;
    Ok(Body::from_stream(StagedFileStream {
        inner: ReaderStream::new(file),
        _staged: staged,
        _permit: permit,
    }))
}

fn staged_artifact_permit(
    state: &ServerState,
    request_id: &RequestId,
) -> Result<StagedArtifactPermit, ApiError> {
    state.try_acquire_staged_artifact().ok_or_else(|| {
        ApiError::new(
            StatusCode::CONFLICT,
            "staged_artifact_conflict",
            "another backup, restore, or export operation is already active",
            false,
            request_id,
        )
    })
}

#[utoipa::path(
    get,
    path = "/api/v1/exports/tasks",
    operation_id = "export_tasks",
    params(ExportTasksQuery),
    responses(
        (status = 200, description = "Transfer document body"),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn export_tasks(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    Query(query): Query<ExportTasksQuery>,
) -> Result<Response, ApiError> {
    let format = ExportFormat::parse(&query.format).map_err(|_| {
        validation_error(
            junban_domain::ValidationError::Invalid {
                field: "format",
                reason: "unsupported export format",
            },
            &request_id,
        )
    })?;
    let permit = staged_artifact_permit(&state, &request_id)?;
    let staged = state
        .service
        .export_tasks(format)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    let content_length = staged.len();
    let body = streamed_staged_body(staged, permit).await.map_err(|_| {
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "storage_error",
            "could not open staged export",
            true,
            &request_id,
        )
    })?;
    let mut response = Response::new(body);
    *response.status_mut() = StatusCode::OK;
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(format.content_type()),
    );
    response.headers_mut().insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_str(&format!("attachment; filename=\"{}\"", format.file_name()))
            .unwrap_or_else(|_| HeaderValue::from_static("attachment")),
    );
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if let Ok(value) = HeaderValue::from_str(&content_length.to_string()) {
        response.headers_mut().insert(header::CONTENT_LENGTH, value);
    }
    Ok(response)
}

#[utoipa::path(
    get,
    path = "/api/v1/stats",
    operation_id = "stats",
    params(StatsQuery),
    responses(
        (status = 200, body = StatsResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn stats(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    Query(query): Query<StatsQuery>,
) -> Result<Json<StatsResponse>, ApiError> {
    let from = require_date_param(query.from.as_deref(), "from", &request_id)?;
    let to = require_date_param(query.to.as_deref(), "to", &request_id)?;
    let (today, zone) = server_planning_clock();
    let page = state
        .service
        .stats(from, to, today, &zone)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(StatsResponse::from_page(page)))
}

#[utoipa::path(
    get,
    path = "/api/v1/nudges",
    operation_id = "nudges",
    params(PlanningDateQuery),
    responses(
        (status = 200, body = NudgesResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn nudges(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    Query(query): Query<PlanningDateQuery>,
) -> Result<Json<NudgesResponse>, ApiError> {
    let (today, zone) = server_planning_clock();
    let date = parse_date_param(query.date.as_deref(), "date", &request_id)?.unwrap_or(today);
    let capacity = parse_capacity_param(query.capacity_minutes, &request_id)?;
    let page = state
        .service
        .nudges(date, capacity, &zone)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(NudgesResponse::from_page(page)))
}

#[utoipa::path(
    get,
    path = "/api/v1/settings/temporal",
    operation_id = "get_temporal_settings",
    responses(
        (status = 200, body = TemporalSettingsResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_temporal_settings(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
) -> Result<Json<TemporalSettingsResponse>, ApiError> {
    let settings = state
        .service
        .temporal_settings_from_store()
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(settings.into()))
}

#[utoipa::path(
    get,
    path = "/api/v1/motivation/eat-the-frog",
    operation_id = "motivation_eat_the_frog",
    params(MotivationDateQuery),
    responses(
        (status = 200, body = EatTheFrogResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn motivation_eat_the_frog(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    Query(query): Query<MotivationDateQuery>,
) -> Result<Json<EatTheFrogResponse>, ApiError> {
    let (today, zone) = server_planning_clock();
    let date = parse_date_param(query.date.as_deref(), "date", &request_id)?.unwrap_or(today);
    let page = state
        .service
        .eat_the_frog(date, &zone)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(EatTheFrogResponse {
        task: page.task.map(Into::into),
        revision: page.revision,
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/motivation/task-jar",
    operation_id = "motivation_task_jar",
    params(MotivationDateQuery),
    responses(
        (status = 200, body = TaskJarResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn motivation_task_jar(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    Query(query): Query<MotivationDateQuery>,
) -> Result<Json<TaskJarResponse>, ApiError> {
    let (today, zone) = server_planning_clock();
    let date = parse_date_param(query.date.as_deref(), "date", &request_id)?.unwrap_or(today);
    let page = state
        .service
        .task_jar(date, &zone)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(TaskJarResponse {
        task_ids: id_strings(page.task_ids),
        tasks: page.tasks.into_iter().map(Into::into).collect(),
        revision: page.revision,
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/motivation/dopamine-menu",
    operation_id = "motivation_dopamine_menu",
    params(MotivationDateQuery),
    responses(
        (status = 200, body = DopamineMenuResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn motivation_dopamine_menu(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    Query(query): Query<MotivationDateQuery>,
) -> Result<Json<DopamineMenuResponse>, ApiError> {
    let (today, zone) = server_planning_clock();
    let date = parse_date_param(query.date.as_deref(), "date", &request_id)?.unwrap_or(today);
    let page = state
        .service
        .dopamine_menu(date, &zone)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    Ok(Json(DopamineMenuResponse {
        task_ids: id_strings(page.task_ids),
        tasks: page.tasks.into_iter().map(Into::into).collect(),
        revision: page.revision,
    }))
}

pub async fn api_not_found(Extension(request_id): Extension<RequestId>) -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        "api_not_found",
        "API route was not found",
        false,
        &request_id,
    )
}

// ── hosted operations: token, hosts, diagnostics ───────────────────────────

#[utoipa::path(
    post,
    path = "/api/v1/auth/rotate",
    operation_id = "rotate_token",
    params(("Idempotency-Key" = String, Header, format = Uuid)),
    responses(
        (status = 200, body = TokenRotationResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn rotate_token(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    Extension(authority): Extension<crate::RotationAuthority>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let operation_id = operation_id(&headers, &request_id)?;
    let token = state
        .rotate_token(authority, operation_id)
        .await
        .map_err(|error| {
            if matches!(error, crate::RotationError::Superseded) {
                return ApiError::new(
                    StatusCode::UNAUTHORIZED,
                    "authentication_required",
                    "rotation authority was superseded",
                    false,
                    &request_id,
                );
            }
            state.log_diagnostic(
                crate::diagnostics::DiagnosticSeverity::Error,
                "token_rotation_failed",
                Some(&request_id.0),
                &format!("token rotation failed: {error}"),
            );
            ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "token_rotation_failed",
                "could not rotate access token",
                true,
                &request_id,
            )
        })?;

    let mut response = Response::new(Body::from(
        serde_json::to_vec(&TokenRotationResponse { token }).map_err(|_| {
            ApiError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "the server could not complete the request",
                true,
                &request_id,
            )
        })?,
    ));
    *response.status_mut() = StatusCode::OK;
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

#[utoipa::path(
    get,
    path = "/api/v1/auth/credentials",
    operation_id = "list_automation_credentials",
    responses(
        (status = 200, body = AutomationCredentialListResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 403, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_automation_credentials(
    State(state): State<ServerState>,
) -> Json<AutomationCredentialListResponse> {
    let credentials = state
        .automation_credentials
        .list_metadata()
        .into_iter()
        .map(AutomationCredentialDto::from)
        .collect();
    Json(AutomationCredentialListResponse { credentials })
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/credentials",
    operation_id = "create_automation_credential",
    request_body = CreateAutomationCredentialRequest,
    responses(
        (status = 200, body = AutomationCredentialDto),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 403, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn create_automation_credential(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    payload: Result<Json<CreateAutomationCredentialRequest>, JsonRejection>,
) -> Result<Json<AutomationCredentialDto>, ApiError> {
    let body = extract_json(payload, &request_id)?;
    let id = Uuid::parse_str(body.id.trim()).map_err(|_| {
        ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "validation_error",
            "request validation failed",
            false,
            &request_id,
        )
        .with_field("id", "must be a UUID")
    })?;
    let label = validate_credential_label(&body.label).map_err(|message| {
        ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "validation_error",
            "request validation failed",
            false,
            &request_id,
        )
        .with_field("label", message)
    })?;
    let scopes = validate_scope_list(&body.scopes).map_err(|message| {
        ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "validation_error",
            "request validation failed",
            false,
            &request_id,
        )
        .with_field("scopes", message)
    })?;
    let token_sha256 = validate_create_token(&body.token, &id.to_string()).map_err(|message| {
        ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "validation_error",
            "request validation failed",
            false,
            &request_id,
        )
        .with_field("token", message)
    })?;
    let created_at = Timestamp::now();
    if let Some(expires_at) = body.expires_at
        && expires_at <= created_at
    {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "validation_error",
            "request validation failed",
            false,
            &request_id,
        )
        .with_field("expires_at", "must be strictly after creation time"));
    }
    let record = StoredAutomationCredential {
        id: id.to_string(),
        label,
        created_at,
        expires_at: body.expires_at,
        scopes,
        token_sha256,
    };
    match state
        .admin_write(move |state| state.automation_credentials.create(record))
        .await
    {
        Ok(metadata) => Ok(Json(AutomationCredentialDto::from(metadata))),
        Err(CredentialStoreError::Conflict) => Err(ApiError::new(
            StatusCode::CONFLICT,
            "credential_conflict",
            CredentialStoreError::Conflict.to_string(),
            false,
            &request_id,
        )),
        Err(CredentialStoreError::BoundExceeded) => Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "credential_bound_exceeded",
            CredentialStoreError::BoundExceeded.to_string(),
            false,
            &request_id,
        )),
        Err(CredentialStoreError::Invalid(message)) => Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "validation_error",
            "request validation failed",
            false,
            &request_id,
        )
        .with_field("credential", message)),
        Err(CredentialStoreError::Io(error)) => {
            state.log_diagnostic(
                crate::diagnostics::DiagnosticSeverity::Error,
                "credential_persist_failed",
                Some(&request_id.0),
                &format!("could not persist automation credential: {error}"),
            );
            Err(ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "credential_persist_failed",
                "could not persist automation credential",
                true,
                &request_id,
            ))
        }
    }
}

#[utoipa::path(
    delete,
    path = "/api/v1/auth/credentials/{credential_id}",
    operation_id = "revoke_automation_credential",
    params(("credential_id" = String, Path, description = "Credential UUID")),
    responses(
        (status = 204, description = "Credential revoked or already absent"),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 403, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn revoke_automation_credential(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    AxumPath(credential_id): AxumPath<String>,
) -> Result<StatusCode, ApiError> {
    let id = Uuid::parse_str(credential_id.trim()).map_err(|_| {
        ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "validation_error",
            "request validation failed",
            false,
            &request_id,
        )
        .with_field("credential_id", "must be a UUID")
    })?;
    match state
        .admin_write(move |state| state.automation_credentials.revoke(&id.to_string()))
        .await
    {
        Ok(()) => Ok(StatusCode::NO_CONTENT),
        Err(CredentialStoreError::Io(error)) => {
            state.log_diagnostic(
                crate::diagnostics::DiagnosticSeverity::Error,
                "credential_revoke_failed",
                Some(&request_id.0),
                &format!("could not revoke automation credential: {error}"),
            );
            Err(ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "credential_revoke_failed",
                "could not revoke automation credential",
                true,
                &request_id,
            ))
        }
        Err(other) => Err(ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal_error",
            other.to_string(),
            true,
            &request_id,
        )),
    }
}

#[utoipa::path(
    get,
    path = "/api/v1/hosts",
    operation_id = "get_allowed_hosts",
    responses(
        (status = 200, body = HostListResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_allowed_hosts(State(state): State<ServerState>) -> Json<HostListResponse> {
    Json(state.host_list_response())
}

#[utoipa::path(
    put,
    path = "/api/v1/hosts",
    operation_id = "put_allowed_hosts",
    request_body = HostListRequest,
    responses(
        (status = 200, body = HostListResponse),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn put_allowed_hosts(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    payload: Result<Json<HostListRequest>, JsonRejection>,
) -> Result<Json<HostListResponse>, ApiError> {
    let body = extract_json(payload, &request_id)?;
    let mut seen = std::collections::HashSet::with_capacity(body.hosts.len());
    let mut persisted = Vec::with_capacity(body.hosts.len());
    for (index, host) in body.hosts.into_iter().enumerate() {
        validate_persisted_host(&host, index, &request_id)?;
        if seen.insert(host.clone()) {
            persisted.push(host);
        }
    }
    let effective = state
        .set_persisted_hosts(persisted)
        .await
        .map_err(|error| {
            state.log_diagnostic(
                crate::diagnostics::DiagnosticSeverity::Error,
                "hosts_update_failed",
                Some(&request_id.0),
                &format!("could not persist hosts: {error}"),
            );
            ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "hosts_update_failed",
                "could not persist allowed hosts",
                true,
                &request_id,
            )
        })?;
    Ok(Json(effective))
}

fn validate_persisted_host(
    host: &str,
    index: usize,
    request_id: &RequestId,
) -> Result<(), ApiError> {
    let field = format!("hosts[{index}]");
    if host.is_empty() {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "validation_error",
            "request validation failed",
            false,
            request_id,
        )
        .with_field(field, "must not be empty"));
    }
    if !host.is_ascii() {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "validation_error",
            "request validation failed",
            false,
            request_id,
        )
        .with_field(field, "must be ASCII-only"));
    }
    if host.contains('*') {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "validation_error",
            "request validation failed",
            false,
            request_id,
        )
        .with_field(field, "wildcards are not allowed"));
    }
    if host.contains(':') {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "validation_error",
            "request validation failed",
            false,
            request_id,
        )
        .with_field(field, "ports are not allowed in persisted hosts"));
    }
    if host.contains('/') || host.contains(' ') || host.contains('@') {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "validation_error",
            "request validation failed",
            false,
            request_id,
        )
        .with_field(field, "must be a plain hostname"));
    }
    // Hostname labels: alphanumerics, hyphen, dot only.
    if !host
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
    {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "validation_error",
            "request validation failed",
            false,
            request_id,
        )
        .with_field(field, "contains invalid hostname characters"));
    }
    Ok(())
}

#[utoipa::path(
    get,
    path = "/api/v1/diagnostics",
    operation_id = "get_diagnostics",
    responses(
        (status = 200, body = DiagnosticsResponse),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_diagnostics(State(state): State<ServerState>) -> Json<DiagnosticsResponse> {
    Json(DiagnosticsResponse {
        entries: state.diagnostics.snapshot(),
    })
}

#[utoipa::path(
    delete,
    path = "/api/v1/diagnostics",
    operation_id = "clear_diagnostics",
    responses(
        (status = 204, description = "diagnostic ring cleared"),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn clear_diagnostics(State(state): State<ServerState>) -> StatusCode {
    state.diagnostics.clear();
    state.log_diagnostic(
        crate::diagnostics::DiagnosticSeverity::Info,
        "diagnostics_cleared",
        None,
        "diagnostic ring cleared",
    );
    StatusCode::NO_CONTENT
}

// Silence unused import warnings for types referenced only by utoipa macros in some builds.
const _: fn() = || {
    let _: Option<CommentDto> = None;
    let _: Option<RelationDto> = None;
    let _: Option<TaskActivityDto> = None;
    let _: Option<TextImportDraftDto> = None;
    let _: Option<ReminderOccurrenceDto> = None;
    let _: usize = MAX_SSE_CONNECTIONS;
    let _: Option<RestoreResponse> = None;
};

// ── complete backup / restore ──────────────────────────────────────────────

#[utoipa::path(
    get,
    path = "/api/v1/backup",
    operation_id = "create_backup",
    responses(
        (status = 200, description = "Framed .junban-backup artifact"),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn create_backup(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
) -> Result<Response, ApiError> {
    if state.maintenance().maintenance_active() || !state.maintenance().is_normal() {
        return Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "maintenance_mode",
            "server is temporarily unavailable for maintenance",
            true,
            &request_id,
        ));
    }
    let permit = staged_artifact_permit(&state, &request_id)?;
    let staged = state
        .service
        .create_backup()
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;
    let content_length = staged.len();
    let body = streamed_staged_body(staged, permit).await.map_err(|_| {
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "storage_error",
            "could not open staged backup",
            true,
            &request_id,
        )
    })?;
    let stamp = Timestamp::now().to_string().replace(':', "-");
    let filename = format!("junban-{stamp}.junban-backup");
    let mut response = Response::new(body);
    *response.status_mut() = StatusCode::OK;
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    response.headers_mut().insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_str(&format!("attachment; filename=\"{filename}\""))
            .unwrap_or_else(|_| HeaderValue::from_static("attachment")),
    );
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if let Ok(value) = HeaderValue::from_str(&content_length.to_string()) {
        response.headers_mut().insert(header::CONTENT_LENGTH, value);
    }
    Ok(response)
}

#[utoipa::path(
    post,
    path = "/api/v1/backup/restore",
    operation_id = "restore_backup",
    request_body(content_type = "application/octet-stream"),
    responses(
        (status = 200, body = RestoreResponse),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 409, body = crate::error::ErrorEnvelope),
        (status = 413, body = crate::error::ErrorEnvelope),
        (status = 422, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn restore_backup(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    body: Body,
) -> Result<Json<RestoreResponse>, ApiError> {
    let artifact_permit = staged_artifact_permit(&state, &request_id)?;
    let mut restore_permit = state
        .try_begin_restore()
        .ok_or_else(|| restore_conflict(&request_id))?;
    let upload = stage_restore_upload(&state.profile_dir, body, &request_id).await?;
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

    let gate = state.maintenance();
    if gate.recovery_mode() {
        // The normal owner and SQLite worker remain lock-retaining after a catastrophic
        // rollback. Reuse only their validated restore primitive; every other application
        // route remains closed by maintenance_guard until this process restarts.
        return match state.service.restore_backup(candidate).await {
            Ok(()) => Ok(Json(RestoreResponse {
                restart_required: true,
            })),
            Err(error) => Err(restore_failure_after_quiescence(gate, error, request_id)),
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
    state.shutdown_plugin_runtime().await;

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
    match state.service.restore_backup(candidate).await {
        Ok(()) => Ok(Json(RestoreResponse {
            restart_required: true,
        })),
        Err(error) => Err(restore_failure_after_quiescence(gate, error, request_id)),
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

pub async fn recovery_restore_backup(
    State(state): State<RecoveryState>,
    Extension(request_id): Extension<RequestId>,
    body: Body,
) -> Result<Json<RestoreResponse>, ApiError> {
    let mut permit = state
        .try_begin_restore()
        .ok_or_else(|| restore_conflict(&request_id))?;
    let owner = state.owner();
    let upload = stage_restore_upload(owner.profile_dir(), body, &request_id).await?;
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

async fn stage_restore_upload(
    profile_dir: &Path,
    mut body: Body,
    request_id: &RequestId,
) -> Result<StagedFile, ApiError> {
    // The blocking worker owns the guard as soon as the file exists. Cancelling
    // the awaiting request cannot leave behind a file created by that worker.
    let backups_dir = profile_dir.join("backups");
    let (file, staged_guard) = tokio::task::spawn_blocking(move || {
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
        Ok::<_, io::Error>((file, StagedPathGuard(Some(path))))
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
    let mut file = tokio::fs::File::from_std(file);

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
            return Err(ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "payload_too_large",
                "backup upload exceeds the allowed size",
                false,
                request_id,
            ));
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
    Ok(staged_guard.into_staged(len as u64))
}
