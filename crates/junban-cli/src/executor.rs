//! Bounded HTTP request plans for catalog and operator commands.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use futures_util::StreamExt;
use junban_server::MAX_BACKUP_BODY_BYTES;
use reqwest::{Body, Method, StatusCode, header};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

use crate::catalog::{
    BodyMode, ResponseMode, ToolDefinition, WrapperKind, empty_success_value, wrappers,
};
use crate::error::CliError;
use crate::session::Session;

/// Planned HTTP exchange produced from a catalog tool + JSON input.
#[derive(Debug, Clone)]
pub struct RequestPlan {
    pub method: Method,
    pub path: String,
    pub query: Vec<(String, String)>,
    pub body: RequestBody,
    pub timeout: Duration,
    pub operation_id: Option<String>,
    pub never_retry: bool,
    pub response: PlannedResponse,
    pub post_success: Option<PostSuccessAction>,
}

#[derive(Debug, Clone)]
pub enum RequestBody {
    None,
    Json(Vec<u8>),
    File {
        path: PathBuf,
        content_length: u64,
        content_type: &'static str,
    },
}

#[derive(Debug, Clone)]
pub enum PlannedResponse {
    Json,
    Empty,
    Download { path: PathBuf, overwrite: bool },
}

#[derive(Debug, Clone)]
pub enum PostSuccessAction {
    /// Write `token` field from JSON response to a private exclusive path.
    WriteRotatedToken { path: PathBuf },
}

/// Result of executing a request plan.
#[derive(Debug, Clone)]
pub struct ExecutionResult {
    pub value: Value,
    pub status: u16,
    pub operation_id: Option<String>,
}

/// Build a request plan from a catalog tool and JSON object input.
pub fn plan_tool_call(tool: &ToolDefinition, input: Value) -> Result<RequestPlan, CliError> {
    let Value::Object(mut input) = input else {
        return Err(CliError::usage(
            "invalid_input_json",
            "tool input must be a JSON object",
        ));
    };

    let confirm_value = tool_confirm_value(tool);
    let wrapper_fields =
        wrappers::validate_wrapper_input(tool.execution.wrapper, confirm_value, &mut input)?;

    let execution = &tool.execution;
    let mut path = execution.path_template.to_owned();
    for name in execution.path_params {
        let raw = take_string_field(&mut input, name)?.ok_or_else(|| {
            CliError::usage(
                "missing_input_field",
                format!("missing required path parameter {name}"),
            )
        })?;
        if name.ends_with("_id") || *name == "source_operation_id" || *name == "credential_id" {
            wrappers::validate_uuid_str(&raw, name)?;
        }
        let placeholder = format!("{{{name}}}");
        if !path.contains(&placeholder) {
            return Err(CliError::runtime(
                "catalog_path_mismatch",
                format!("path template missing {{{name}}}"),
            ));
        }
        if raw.contains('/') || raw.contains('?') || raw.contains('#') {
            return Err(CliError::usage(
                "invalid_id",
                format!("{name} contains invalid path characters"),
            ));
        }
        path = path.replace(&placeholder, &raw);
    }

    let mut query = Vec::new();
    for name in execution.query_params {
        match input.remove(*name) {
            None | Some(Value::Null) => {}
            Some(Value::String(value)) => {
                if matches!(
                    *name,
                    "from" | "to" | "date" | "due_on" | "due_before" | "due_after"
                ) && !value.is_empty()
                    && value != "-"
                {
                    wrappers::validate_civil_date(&value, name)?;
                }
                query.push(((*name).to_owned(), value));
            }
            Some(Value::Bool(value)) => query.push(((*name).to_owned(), value.to_string())),
            Some(Value::Number(value)) => query.push(((*name).to_owned(), value.to_string())),
            Some(Value::Array(values)) => {
                for entry in values {
                    match entry {
                        Value::String(value) => query.push(((*name).to_owned(), value)),
                        Value::Bool(value) => query.push(((*name).to_owned(), value.to_string())),
                        Value::Number(value) => query.push(((*name).to_owned(), value.to_string())),
                        _ => {
                            return Err(CliError::usage(
                                "invalid_input_field",
                                format!("query array {name} entries must be primitives"),
                            ));
                        }
                    }
                }
            }
            Some(_) => {
                return Err(CliError::usage(
                    "invalid_input_field",
                    format!("query parameter {name} has unsupported JSON type"),
                ));
            }
        }
    }

    let body = match execution.body_mode {
        BodyMode::None => {
            reject_extra_fields(&input)?;
            RequestBody::None
        }
        BodyMode::Json => {
            if input.is_empty() {
                RequestBody::None
            } else {
                let bytes = serde_json::to_vec(&Value::Object(input))
                    .map_err(|error| CliError::runtime("input_encode_failed", error.to_string()))?;
                RequestBody::Json(bytes)
            }
        }
        BodyMode::OctetStreamFile => {
            reject_extra_fields(&input)?;
            let path = wrapper_fields.input_path.ok_or_else(|| {
                CliError::usage("missing_input_field", "missing required field input_path")
            })?;
            let content_length =
                wrappers::validate_upload_file(&path, MAX_BACKUP_BODY_BYTES as u64)?;
            RequestBody::File {
                path,
                content_length,
                content_type: "application/octet-stream",
            }
        }
    };

    let response = match execution.response_mode {
        ResponseMode::Json => PlannedResponse::Json,
        ResponseMode::Empty => PlannedResponse::Empty,
        ResponseMode::Download => {
            let path = wrapper_fields.output_path.ok_or_else(|| {
                CliError::usage("missing_input_field", "missing required field output_path")
            })?;
            PlannedResponse::Download {
                path,
                overwrite: wrapper_fields.overwrite,
            }
        }
    };

    let post_success = match execution.wrapper {
        Some(WrapperKind::RotateToken) => Some(PostSuccessAction::WriteRotatedToken {
            path: wrapper_fields.write_token.ok_or_else(|| {
                CliError::usage("missing_input_field", "missing required field write_token")
            })?,
        }),
        _ => None,
    };

    let operation_id = if execution.header_idempotency {
        Some(Uuid::now_v7().to_string())
    } else {
        None
    };

    let method = Method::from_bytes(execution.method.as_bytes()).map_err(|_| {
        CliError::runtime(
            "catalog_method_invalid",
            format!("invalid HTTP method {}", execution.method),
        )
    })?;

    Ok(RequestPlan {
        method,
        path,
        query,
        body,
        timeout: tool.timeout_class.duration(),
        operation_id,
        never_retry: execution.never_retry,
        response,
        post_success,
    })
}

fn reject_extra_fields(input: &Map<String, Value>) -> Result<(), CliError> {
    if input.is_empty() {
        return Ok(());
    }
    let extras: Vec<_> = input.keys().cloned().collect();
    Err(CliError::usage(
        "unexpected_input_field",
        format!("unexpected fields: {}", extras.join(", ")),
    ))
}

fn tool_confirm_value(tool: &ToolDefinition) -> Option<&'static str> {
    match tool.execution.wrapper {
        Some(WrapperKind::RestoreUpload) => Some("restore"),
        Some(WrapperKind::RotateToken) => Some("rotate-token"),
        Some(WrapperKind::ConfirmOnly) => {
            if tool.name.starts_with("revoke_") {
                Some("revoke")
            } else if tool.name.starts_with("clear_") {
                Some("clear")
            } else {
                Some("delete")
            }
        }
        _ => None,
    }
}

fn take_string_field(
    input: &mut Map<String, Value>,
    name: &str,
) -> Result<Option<String>, CliError> {
    match input.remove(name) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value)),
        Some(_) => Err(CliError::usage(
            "invalid_input_field",
            format!("{name} must be a string"),
        )),
    }
}

impl Session {
    /// Execute a catalog tool by name with a JSON object input.
    pub async fn call_tool(
        &mut self,
        name: &str,
        input: Value,
    ) -> Result<ExecutionResult, CliError> {
        let tool = crate::catalog::catalog()
            .get(name)
            .ok_or_else(|| CliError::usage("unknown_tool", format!("unknown tool '{name}'")))?;
        let plan = plan_tool_call(tool, input)?;
        self.execute_plan(plan).await
    }

    /// Execute a bounded request plan with at most one safe reconciliation retry.
    pub async fn execute_plan(&mut self, plan: RequestPlan) -> Result<ExecutionResult, CliError> {
        let attempts = if plan.never_retry { 1 } else { 2 };
        let mut last_ambiguous = None;
        for attempt in 0..attempts {
            match self.execute_plan_once(&plan).await {
                Ok(result) => return Ok(result),
                Err(PlanFailure::Rejected(error) | PlanFailure::Local(error)) => return Err(error),
                Err(PlanFailure::Ambiguous(error)) => {
                    if attempt + 1 >= attempts {
                        return Err(error);
                    }
                    last_ambiguous = Some(error);
                }
            }
        }
        Err(last_ambiguous
            .unwrap_or_else(|| CliError::runtime("http_ambiguous", "request outcome is unknown")))
    }

    async fn execute_plan_once(
        &mut self,
        plan: &RequestPlan,
    ) -> Result<ExecutionResult, PlanFailure> {
        let bearer = self.bearer_str().map_err(PlanFailure::Local)?;
        let url =
            build_url(self.base_url(), &plan.path, &plan.query).map_err(PlanFailure::Local)?;
        let host = host_header_for(self.base_url()).map_err(PlanFailure::Local)?;

        let mut builder = self
            .client()
            .request(plan.method.clone(), url)
            .header("Host", host)
            .header("Authorization", format!("Bearer {bearer}"))
            .timeout(plan.timeout);

        if let Some(operation_id) = &plan.operation_id {
            builder = builder.header("Idempotency-Key", operation_id);
        }

        builder = match &plan.body {
            RequestBody::None => builder,
            RequestBody::Json(bytes) => builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(bytes.clone()),
            RequestBody::File {
                path,
                content_length,
                content_type,
            } => {
                let file = tokio::fs::File::open(path).await.map_err(|error| {
                    PlanFailure::Local(CliError::usage(
                        "upload_file_unreadable",
                        format!("could not open {}: {error}", path.display()),
                    ))
                })?;
                builder
                    .header(header::CONTENT_TYPE, *content_type)
                    .header(header::CONTENT_LENGTH, *content_length)
                    .body(Body::from(file))
            }
        };

        #[cfg(test)]
        {
            self.mark_authorization_attempted();
        }

        let response = builder.send().await.map_err(|error| {
            let mapped = map_transport_error(error);
            if plan.never_retry || plan.operation_id.is_none() {
                PlanFailure::Local(mapped)
            } else {
                PlanFailure::Ambiguous(mapped)
            }
        })?;

        if response.status().is_redirection() {
            return Err(PlanFailure::Ambiguous(CliError::runtime(
                "redirect_rejected",
                format!("refusing to follow HTTP redirect from {}", response.url()),
            )));
        }

        let status = response.status();
        match &plan.response {
            PlannedResponse::Download { path, overwrite } => {
                if !status.is_success() {
                    let bytes = response.bytes().await.map_err(|_| {
                        PlanFailure::Ambiguous(CliError::runtime(
                            "http_body_failed",
                            "failed to read error body",
                        ))
                    })?;
                    return Err(classify_error_status(
                        status,
                        &bytes,
                        plan.method.as_str(),
                        &plan.path,
                        plan.never_retry,
                    ));
                }
                stream_download(response, path, *overwrite)
                    .await
                    .map_err(PlanFailure::Local)?;
                let bytes_written = tokio::fs::metadata(path)
                    .await
                    .map(|meta| meta.len())
                    .unwrap_or(0);
                Ok(ExecutionResult {
                    value: json!({
                        "output_path": path.display().to_string(),
                        "bytes_written": bytes_written,
                    }),
                    status: status.as_u16(),
                    operation_id: plan.operation_id.clone(),
                })
            }
            PlannedResponse::Json | PlannedResponse::Empty => {
                let bytes = response.bytes().await.map_err(|_| {
                    PlanFailure::Ambiguous(CliError::runtime(
                        "http_body_failed",
                        "failed to read response body",
                    ))
                })?;
                if status.is_server_error() {
                    return Err(PlanFailure::Ambiguous(map_error_envelope(
                        status,
                        &bytes,
                        plan.method.as_str(),
                        &plan.path,
                    )));
                }
                if !status.is_success() {
                    return Err(PlanFailure::Rejected(map_error_envelope(
                        status,
                        &bytes,
                        plan.method.as_str(),
                        &plan.path,
                    )));
                }
                if matches!(plan.response, PlannedResponse::Empty)
                    || status == StatusCode::NO_CONTENT
                    || bytes.is_empty()
                {
                    return Ok(ExecutionResult {
                        value: empty_success_value(),
                        status: status.as_u16(),
                        operation_id: plan.operation_id.clone(),
                    });
                }
                let value: Value = serde_json::from_slice(&bytes).map_err(|_| {
                    PlanFailure::Ambiguous(CliError::runtime(
                        "http_decode_failed",
                        "response JSON decode failed",
                    ))
                })?;
                if let Some(PostSuccessAction::WriteRotatedToken { path }) = &plan.post_success {
                    let token = value.get("token").and_then(Value::as_str).ok_or_else(|| {
                        PlanFailure::Ambiguous(CliError::runtime(
                            "token_rotation_response_invalid",
                            "rotation response did not include a token field",
                        ))
                    })?;
                    crate::auth::write_token_file_exclusive_pub(path, token).map_err(|error| {
                        PlanFailure::Local(CliError::runtime(
                            "token_rotation_write_failed",
                            format!(
                                "token rotated but could not write {}: {}",
                                path.display(),
                                error
                            ),
                        ))
                    })?;
                    let mut safe = value.clone();
                    if let Some(obj) = safe.as_object_mut() {
                        obj.remove("token");
                        obj.insert(
                            "token_path".to_owned(),
                            Value::String(path.display().to_string()),
                        );
                    }
                    return Ok(ExecutionResult {
                        value: safe,
                        status: status.as_u16(),
                        operation_id: plan.operation_id.clone(),
                    });
                }
                Ok(ExecutionResult {
                    value,
                    status: status.as_u16(),
                    operation_id: plan.operation_id.clone(),
                })
            }
        }
    }
}

enum PlanFailure {
    Local(CliError),
    Rejected(CliError),
    Ambiguous(CliError),
}

fn classify_error_status(
    status: StatusCode,
    bytes: &[u8],
    method: &str,
    path: &str,
    never_retry: bool,
) -> PlanFailure {
    let error = map_error_envelope(status, bytes, method, path);
    if status.is_server_error() && !never_retry {
        PlanFailure::Ambiguous(error)
    } else {
        PlanFailure::Rejected(error)
    }
}

async fn stream_download(
    response: reqwest::Response,
    path: &Path,
    overwrite: bool,
) -> Result<(), CliError> {
    if path.exists() && !overwrite {
        return Err(CliError::usage(
            "output_exists",
            format!(
                "refusing to overwrite existing path {} (pass overwrite=true)",
                path.display()
            ),
        ));
    }
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        tokio::fs::create_dir_all(parent).await.map_err(|error| {
            CliError::runtime(
                "output_parent_failed",
                format!("could not create parent for {}: {error}", path.display()),
            )
        })?;
    }

    let temp_path = owner_private_temp_path(path);
    let cleanup = TempPath(temp_path.clone());
    let mut file = tokio::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&temp_path)
        .await
        .map_err(|error| {
            CliError::runtime(
                "output_temp_failed",
                format!(
                    "could not create temporary download {}: {error}",
                    temp_path.display()
                ),
            )
        })?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tokio::fs::set_permissions(&temp_path, std::fs::Permissions::from_mode(0o600))
            .await
            .map_err(|error| {
                CliError::runtime(
                    "output_temp_chmod_failed",
                    format!("could not protect temporary download: {error}"),
                )
            })?;
    }

    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| {
            CliError::runtime(
                "download_stream_failed",
                format!("download failed: {error}"),
            )
        })?;
        file.write_all(&chunk).await.map_err(|error| {
            CliError::runtime(
                "download_write_failed",
                format!("could not write download: {error}"),
            )
        })?;
    }
    file.flush().await.map_err(|error| {
        CliError::runtime(
            "download_flush_failed",
            format!("could not flush download: {error}"),
        )
    })?;
    file.sync_all().await.map_err(|error| {
        CliError::runtime(
            "download_sync_failed",
            format!("could not sync download: {error}"),
        )
    })?;
    drop(file);

    if overwrite && path.exists() {
        tokio::fs::remove_file(path).await.map_err(|error| {
            CliError::runtime(
                "output_replace_failed",
                format!("could not replace {}: {error}", path.display()),
            )
        })?;
    }
    tokio::fs::rename(&temp_path, path).await.map_err(|error| {
        CliError::runtime(
            "output_finalize_failed",
            format!("could not finalize {}: {error}", path.display()),
        )
    })?;
    cleanup.defuse();
    Ok(())
}

struct TempPath(PathBuf);

impl TempPath {
    fn defuse(self) {
        std::mem::forget(self);
    }
}

impl Drop for TempPath {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn owner_private_temp_path(final_path: &Path) -> PathBuf {
    let parent = final_path.parent().unwrap_or_else(|| Path::new("."));
    let file_name = final_path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("download");
    parent.join(format!(
        ".junban-{}-{}-{}.part",
        std::process::id(),
        Uuid::now_v7(),
        file_name
    ))
}

fn build_url(base: &str, path: &str, query: &[(String, String)]) -> Result<String, CliError> {
    let mut url = url::Url::parse(&format!(
        "{}/{}",
        base.trim_end_matches('/'),
        path.trim_start_matches('/')
    ))
    .map_err(|error| CliError::runtime("invalid_request_url", error.to_string()))?;
    if !query.is_empty() {
        let mut pairs = url.query_pairs_mut();
        for (key, value) in query {
            pairs.append_pair(key, value);
        }
    }
    Ok(url.to_string())
}

fn host_header_for(base_url: &str) -> Result<String, CliError> {
    let url = url::Url::parse(base_url)
        .map_err(|error| CliError::runtime("invalid_base_url", error.to_string()))?;
    let host = url
        .host_str()
        .ok_or_else(|| CliError::runtime("invalid_base_url", "base URL missing host"))?;
    Ok(match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_owned(),
    })
}

fn map_transport_error(error: reqwest::Error) -> CliError {
    if error.is_timeout() {
        CliError::runtime("http_timeout", "HTTP request timed out")
    } else if error.is_connect() {
        CliError::runtime("http_connect_failed", "HTTP connect failed")
    } else {
        CliError::runtime("http_transport_failed", "HTTP transport failed")
    }
}

#[derive(Debug, Deserialize)]
struct ServerErrorEnvelope {
    error: ServerErrorBody,
    #[serde(default)]
    request_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ServerErrorBody {
    code: String,
    message: String,
    #[serde(default)]
    retryable: Option<bool>,
    #[serde(default)]
    fields: Option<BTreeMap<String, String>>,
}

pub(crate) fn map_error_envelope(
    status: StatusCode,
    bytes: &[u8],
    method: &str,
    path: &str,
) -> CliError {
    if let Ok(envelope) = serde_json::from_slice::<ServerErrorEnvelope>(bytes) {
        let code = leak_stable_code(&envelope.error.code);
        let message = envelope.error.message;
        let details = envelope.error.fields.map(|fields| {
            let mut map = serde_json::Map::new();
            for (key, value) in fields {
                map.insert(key, Value::String(value));
            }
            Value::Object(map)
        });
        let base = match status {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => CliError::auth(code, message),
            StatusCode::CONFLICT => CliError::runtime(code, message),
            StatusCode::UNPROCESSABLE_ENTITY | StatusCode::BAD_REQUEST => {
                CliError::usage(code, message)
            }
            StatusCode::NOT_FOUND => CliError::runtime(code, message),
            _ => CliError::runtime(code, message),
        };
        return base.with_server_fields(envelope.request_id, envelope.error.retryable, details);
    }
    match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => CliError::auth(
            "authentication_failed",
            format!("{method} {path} was rejected with status {status}"),
        ),
        _ => CliError::runtime(
            "http_status",
            format!("{method} {path} failed with status {status}"),
        ),
    }
}

fn leak_stable_code(code: &str) -> &'static str {
    match code {
        "authentication_required" => "authentication_required",
        "auth_rate_limited" => "auth_rate_limited",
        "operator_required" => "operator_required",
        "insufficient_scope" => "insufficient_scope",
        "credential_conflict" => "credential_conflict",
        "credential_bound_exceeded" => "credential_bound_exceeded",
        "credential_persist_failed" => "credential_persist_failed",
        "validation_error" => "validation_error",
        "invalid_json" => "invalid_json",
        "body_too_large" => "body_too_large",
        "not_found" => "not_found",
        "conflict" => "conflict",
        "restart_required" => "restart_required",
        "maintenance_active" => "maintenance_active",
        "staged_artifact_conflict" => "staged_artifact_conflict",
        "profile_busy" => "profile_busy",
        other => Box::leak(other.to_owned().into_boxed_str()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::{catalog, parse_input_arg};
    use serde_json::json;

    #[test]
    fn plans_list_tasks_query_and_get_method() {
        let tool = catalog().get("list_tasks").unwrap();
        let plan = plan_tool_call(
            tool,
            json!({
                "view": "today",
                "limit": 10
            }),
        )
        .unwrap();
        assert_eq!(plan.method, Method::GET);
        assert_eq!(plan.path, "/api/v1/tasks");
        assert!(plan.query.iter().any(|(k, v)| k == "view" && v == "today"));
        assert!(plan.query.iter().any(|(k, v)| k == "limit" && v == "10"));
        assert!(matches!(plan.body, RequestBody::None));
        assert!(plan.operation_id.is_none());
    }

    #[test]
    fn plans_create_task_json_body_with_operation_id() {
        let tool = catalog().get("create_task").unwrap();
        let plan = plan_tool_call(tool, json!({ "title": "Ship wave 2" })).unwrap();
        assert_eq!(plan.method, Method::POST);
        assert_eq!(plan.path, "/api/v1/tasks");
        match plan.body {
            RequestBody::Json(bytes) => {
                let value: Value = serde_json::from_slice(&bytes).unwrap();
                assert_eq!(value["title"], "Ship wave 2");
            }
            other => panic!("expected json body, got {other:?}"),
        }
        assert!(plan.operation_id.is_some());
        assert!(!plan.never_retry);
    }

    #[test]
    fn restore_never_retries_and_requires_confirm() {
        let tool = catalog().get("restore_backup").unwrap();
        let err =
            plan_tool_call(tool, json!({ "input_path": "/tmp/nope.junban-backup" })).unwrap_err();
        assert_eq!(err.code(), "confirmation_required");

        let err = plan_tool_call(
            tool,
            json!({
                "input_path": "/tmp/definitely-missing-junban-backup-file",
                "confirm": "restore"
            }),
        )
        .unwrap_err();
        assert_eq!(err.code(), "upload_file_unreadable");
        assert!(tool.execution.never_retry);
    }

    #[test]
    fn download_requires_output_path() {
        let tool = catalog().get("create_backup").unwrap();
        let err = plan_tool_call(tool, json!({})).unwrap_err();
        assert_eq!(err.code(), "missing_input_field");
        let plan = plan_tool_call(
            tool,
            json!({ "output_path": "/tmp/junban-wave2-test.junban-backup" }),
        )
        .unwrap();
        assert!(matches!(plan.response, PlannedResponse::Download { .. }));
    }

    #[test]
    fn rejects_non_uuid_path_ids() {
        let tool = catalog().get("get_task").unwrap();
        let err = plan_tool_call(tool, json!({ "task_id": "not-a-uuid" })).unwrap_err();
        assert_eq!(err.code(), "invalid_id");
    }

    #[test]
    fn parse_input_inline_and_rejects_non_object() {
        let value = parse_input_arg(r#"{"title":"x"}"#).unwrap();
        assert_eq!(value["title"], "x");
        assert_eq!(
            parse_input_arg("[1]").unwrap_err().code(),
            "invalid_input_json"
        );
    }

    #[test]
    fn delete_task_requires_confirm_value() {
        let tool = catalog().get("delete_task").unwrap();
        let id = uuid::Uuid::now_v7().to_string();
        let err = plan_tool_call(tool, json!({ "task_id": id })).unwrap_err();
        assert_eq!(err.code(), "confirmation_required");
    }
}
