//! Authenticated `/api/v1` route handlers.

use axum::{
    Json,
    extract::{Extension, Path as AxumPath, Query, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
};
use jiff::{Timestamp, civil::Date};
use junban_domain::{
    CommentId, MAX_QUERY_PAGE_LIMIT, OperationId, ProjectId, SavedFilterId, SectionId, TagId,
    TaskId, TaskQuery, TaskSort, TaskStatus, TemplateId, parse_filter, parse_quick_entry,
    parse_text_import, validate_page_limit,
};
use serde::Deserialize;
use utoipa::IntoParams;

use crate::cursor::decode_task_cursor;
use crate::dto::{
    AddRelationRequest, ApplyTemplateRequest, BulkTasksRequest, CatalogResponse, CommentDto,
    CommentListResponse, CreateCommentRequest, CreateProjectRequest, CreateSavedFilterRequest,
    CreateSectionRequest, CreateTagRequest, CreateTaskRequest, CreateTemplateRequest,
    HealthResponse, MoveTaskRequest, MutationResponse, ParseFilterRequest, ParseQuickEntryRequest,
    ParseTextImportRequest, ParsedFilterResponse, PatchCommentRequest, PatchProjectRequest,
    PatchSavedFilterRequest, PatchSectionRequest, PatchTagRequest, PatchTaskRequest,
    PatchTemplateRequest, ProfileResponse, QuickEntryDto, RelationDto, RelationListResponse,
    ReorderTasksRequest, TaskActivityDto, TaskActivityResponse, TaskDto, TaskListResponse,
    TaskSortDto, TextImportDraftDto, TextImportResponse,
};
use crate::error::{ApiError, extract_json, operation_id, parse_path_id, validation_error};
use crate::sse::{MAX_SSE_CONNECTIONS, open_sse_stream};
use crate::{RequestId, ServerState};

// Re-export constants used by list activity defaults.
use junban_app::{ACTIVITY_PAGE_DEFAULT, ACTIVITY_PAGE_MAX};

/// Server-authoritative civil date for due/overdue evaluation, captured once per request.
pub fn server_as_of_date() -> Date {
    // Timestamp::now is UTC; the civil YYYY-MM-DD prefix is the server clock date.
    // Host-local zones are not loaded in the default binary to keep idle memory small.
    let raw = Timestamp::now().to_string();
    raw.get(..10)
        .and_then(|value| value.parse().ok())
        .unwrap_or(Date::constant(1970, 1, 1))
}

// ── health / profile ───────────────────────────────────────────────────────

#[utoipa::path(
    get,
    path = "/api/v1/health",
    operation_id = "health",
    responses((status = 200, body = HealthResponse))
)]
pub async fn health() -> Json<HealthResponse> {
    Json(HealthResponse { status: "ok" })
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

// ── tasks ──────────────────────────────────────────────────────────────────

#[derive(Debug, Default, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct ListTasksQuery {
    /// Convenience view preset applied before structured filters.
    pub view: Option<String>,
    pub search: Option<String>,
    pub status: Option<String>,
    /// Omitted = any; `-` = null; UUID = exact match.
    pub project_id: Option<String>,
    pub section_id: Option<String>,
    pub parent_id: Option<String>,
    pub tag_id: Option<String>,
    pub priority: Option<u8>,
    pub due_on: Option<String>,
    pub due_before: Option<String>,
    pub due_after: Option<String>,
    pub someday: Option<bool>,
    pub overdue: Option<bool>,
    pub sort: Option<TaskSortDto>,
    pub cursor: Option<String>,
    pub limit: Option<u32>,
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
    as_of_date: Date,
    request_id: &RequestId,
) -> Result<(TaskQuery, TaskSort), ApiError> {
    let sort = params.sort.map(Into::into).unwrap_or_default();
    let mut query = TaskQuery {
        sort,
        ..TaskQuery::default()
    };

    if let Some(view) = params.view.as_deref() {
        apply_view_preset(&mut query, view, as_of_date, request_id)?;
    }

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
        query
            .filter
            .tag_ids
            .push(TagId::parse(tag_id).map_err(|e| validation_error(e, request_id))?);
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

fn apply_view_preset(
    query: &mut TaskQuery,
    view: &str,
    as_of_date: Date,
    request_id: &RequestId,
) -> Result<(), ApiError> {
    match view {
        "inbox" => {
            query.filter.project_id = Some(None);
            query.filter.someday = Some(false);
        }
        "today" => {
            query.filter.statuses = vec![TaskStatus::Pending];
            query.filter.due_on = Some(as_of_date);
            query.filter.someday = Some(false);
        }
        "upcoming" => {
            query.filter.statuses = vec![TaskStatus::Pending];
            query.filter.due_after = Some(as_of_date.tomorrow().map_err(|_| {
                validation_error(
                    junban_domain::ValidationError::Invalid {
                        field: "view",
                        reason: "as_of_date overflow",
                    },
                    request_id,
                )
            })?);
            query.filter.someday = Some(false);
        }
        "someday" => {
            query.filter.statuses = vec![TaskStatus::Pending];
            query.filter.someday = Some(true);
        }
        "completed" => {
            query.filter.statuses = vec![TaskStatus::Completed];
        }
        "cancelled" => {
            query.filter.statuses = vec![TaskStatus::Cancelled];
        }
        "project" => {
            // Structured project_id filter is required separately.
        }
        _ => {
            return Err(validation_error(
                junban_domain::ValidationError::InvalidFormat {
                    field: "view",
                    expected: "inbox|today|upcoming|someday|completed|cancelled|project",
                },
                request_id,
            ));
        }
    }
    Ok(())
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
    let as_of_date = server_as_of_date();
    let (query, sort) = build_task_query(&params, as_of_date, &request_id)?;
    let page = state
        .service
        .list_tasks(query, as_of_date)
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
    let (task_id, draft) = payload.into_parts(&request_id)?;
    let mutation = state
        .service
        .create_task(operation_id, task_id, draft)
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
            let (id, draft) = payload.into_parts(&request_id)?;
            let mutation = state
                .service
                .$method(operation_id, id, draft)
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
    let comment_id = CommentId::parse(&payload.id).map_err(|e| validation_error(e, &request_id))?;
    let mutation = state
        .service
        .create_comment(operation_id, comment_id, task_id, payload.content)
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
    since: Option<u64>,
}

#[utoipa::path(
    get,
    path = "/api/v1/events",
    operation_id = "events",
    params(
        ("since" = Option<u64>, Query),
        ("Last-Event-ID" = Option<u64>, Header)
    ),
    responses(
        (status = 200, description = "Revisioned committed-event stream", content_type = "text/event-stream"),
        (status = 400, body = crate::error::ErrorEnvelope),
        (status = 401, body = crate::error::ErrorEnvelope),
        (status = 503, body = crate::error::ErrorEnvelope)
    ),
    security(("bearer_auth" = []))
)]
pub async fn events(
    State(state): State<ServerState>,
    Extension(request_id): Extension<RequestId>,
    Query(query): Query<EventQuery>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, ApiError> {
    let since = if let Some(since) = query.since {
        since
    } else if let Some(value) = headers.get("last-event-id") {
        value
            .to_str()
            .ok()
            .and_then(|value| value.parse().ok())
            .ok_or_else(|| {
                ApiError::new(
                    StatusCode::BAD_REQUEST,
                    "invalid_event_cursor",
                    "Last-Event-ID must be an unsigned revision",
                    false,
                    &request_id,
                )
            })?
    } else {
        0
    };

    let permit = state.try_acquire_sse().ok_or_else(|| {
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "sse_connection_limit",
            "too many concurrent event streams",
            true,
            &request_id,
        )
    })?;

    // Subscribe first so commits racing with durable catch-up remain queued.
    let receiver = state.events.subscribe();
    let catch_up = state
        .service
        .list_events(since)
        .await
        .map_err(|error| ApiError::from_app(error, &request_id))?;

    Ok(open_sse_stream(
        state.service.clone(),
        receiver,
        catch_up,
        since,
        state.shutdown_token(),
        permit,
        std::sync::Arc::clone(&state.active_forwarders),
    ))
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

// Silence unused import warnings for types referenced only by utoipa macros in some builds.
const _: fn() = || {
    let _: Option<CommentDto> = None;
    let _: Option<RelationDto> = None;
    let _: Option<TaskActivityDto> = None;
    let _: Option<TextImportDraftDto> = None;
    let _: usize = MAX_SSE_CONNECTIONS;
};
