//! Bounded HTTP request plans for catalog and operator commands.

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use cap_std::fs::{Dir, OpenOptions, OpenOptionsExt};
use futures_util::StreamExt;
use junban_server::{MAX_BACKUP_BODY_BYTES, redact_secrets};
use reqwest::{Body, Method, StatusCode, header};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

use crate::catalog::{
    BodyMode, ExecutionMapping, ResponseMode, ToolKind, WrapperKind, empty_success_value,
    named_execution, wrappers,
};
use crate::error::CliError;
use crate::session::Session;

/// Planned HTTP exchange produced from a catalog tool + JSON input.
#[derive(Debug, Clone)]
pub struct RequestPlan {
    pub kind: ToolKind,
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
    Download {
        path: PathBuf,
        overwrite: bool,
    },
    ConfinedDownload {
        directory: Arc<ExportDirectory>,
        filename: PathBuf,
        overwrite: bool,
    },
}

#[derive(Debug, Clone)]
pub enum PostSuccessAction {
    /// Durably finalize `token` from the response at a resumable reserved path.
    WriteRotatedToken { path: PathBuf },
}

/// Result of executing a request plan.
#[derive(Debug, Clone)]
pub struct ExecutionResult {
    pub value: Value,
    pub status: u16,
    pub operation_id: Option<String>,
}

pub(crate) const ERROR_BODY_LIMIT: usize = 64 * 1024;
pub(crate) const SMALL_JSON_BODY_LIMIT: usize = 256 * 1024;
/// Catalog collections, planning reports, and import previews can be larger.
const CATALOG_JSON_BODY_LIMIT: usize = 8 * 1024 * 1024;

/// A dedicated host-selected directory, held open for the lifetime of the MCP session.
/// All model-selected names are resolved relative to this handle, never the host path.
#[derive(Debug)]
pub struct ExportDirectory {
    dir: Dir,
    #[cfg(unix)]
    sync_handle: fs::File,
}

impl ExportDirectory {
    /// Open an existing dedicated directory. Do not follow a terminal link or junction.
    pub fn open(path: &Path) -> Result<Self, CliError> {
        let invalid = |_| {
            CliError::usage(
                "export_directory_invalid",
                "--export-dir must name an existing, owner-private, dedicated directory (not a link)",
            )
        };
        #[cfg(unix)]
        {
            let file = crate::discovery::open_owned_directory(path, 0o077).map_err(invalid)?;
            let sync_handle = file.try_clone().map_err(invalid)?;
            Ok(Self {
                dir: Dir::from_std_file(file),
                sync_handle,
            })
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt as _;
            use windows_sys::Win32::{
                Foundation::GENERIC_READ,
                Storage::FileSystem::{
                    FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
                    FILE_SHARE_WRITE, WRITE_DAC,
                },
            };
            let path = path.components().collect::<PathBuf>();
            let mut options = fs::OpenOptions::new();
            options
                .access_mode(GENERIC_READ | WRITE_DAC)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT);
            let file = options.open(path).map_err(invalid)?;
            let metadata = file.metadata().map_err(invalid)?;
            crate::discovery::reject_windows_reparse_point(&metadata).map_err(invalid)?;
            if !metadata.is_dir() {
                return Err(invalid(io::ErrorKind::InvalidInput.into()));
            }
            junban_storage::protect_file_owner_only(&file).map_err(invalid)?;
            Ok(Self {
                dir: Dir::from_std_file(file),
            })
        }
    }

    fn check_destination(&self, filename: &Path, overwrite: bool) -> Result<(), CliError> {
        match self.dir.symlink_metadata(filename) {
            Ok(metadata) if !regular_output(&metadata) => Err(CliError::usage(
                "output_not_regular",
                "MCP output cannot replace a link, directory, or special file",
            )),
            Ok(_) if !overwrite => Err(CliError::usage(
                "output_exists",
                "refusing to overwrite an existing output file (pass overwrite=true)",
            )),
            Ok(_) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(CliError::runtime(
                "output_check_failed",
                "could not check output in the host export directory",
            )),
        }
    }

    async fn download(
        &self,
        response: reqwest::Response,
        filename: &Path,
        overwrite: bool,
    ) -> Result<u64, CliError> {
        self.check_destination(filename, overwrite)?;
        let temp = format!(".junban-{}.part", Uuid::now_v7());
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        options.mode(0o600);
        #[cfg(windows)]
        {
            use windows_sys::Win32::{
                Foundation::{GENERIC_READ, GENERIC_WRITE},
                Storage::FileSystem::{FILE_SHARE_DELETE, WRITE_DAC},
            };
            // Deny read/write sharing until the private DACL is installed.
            // Delete sharing permits cancellation cleanup during a blocking write.
            options
                .access_mode(GENERIC_READ | GENERIC_WRITE | WRITE_DAC)
                .share_mode(FILE_SHARE_DELETE);
        }
        let temp_error = |_| {
            CliError::runtime(
                "output_temp_failed",
                "could not create a private MCP download",
            )
        };
        let file = self
            .dir
            .open_with(&temp, &options)
            .map_err(temp_error)?
            .into_std();
        let cleanup = ConfinedTemp {
            dir: &self.dir,
            name: &temp,
        };
        if let Err(error) = junban_storage::protect_file_owner_only(&file) {
            drop(file);
            return Err(temp_error(error));
        }
        let bytes = write_download_body(response, file).await?;
        self.check_destination(filename, overwrite)?;
        // Rename replaces a directory entry, not what a subsequently swapped link
        // points to. No-clobber publication atomically refuses every existing entry.
        if overwrite {
            self.dir
                .rename(&temp, &self.dir, filename)
                .map_err(|error| map_download_publish_error(error, true))?;
        } else {
            self.dir
                .hard_link(&temp, &self.dir, filename)
                .map_err(|error| map_download_publish_error(error, false))?;
            self.dir
                .remove_file(&temp)
                .map_err(|_| confined_durability_uncertain())?;
        }
        std::mem::forget(cleanup);
        #[cfg(unix)]
        self.sync_handle
            .sync_all()
            .map_err(|_| confined_durability_uncertain())?;
        Ok(bytes)
    }
}

struct ConfinedTemp<'a> {
    dir: &'a Dir,
    name: &'a str,
}

impl Drop for ConfinedTemp<'_> {
    fn drop(&mut self) {
        let _ = self.dir.remove_file(self.name);
    }
}

fn confined_durability_uncertain() -> CliError {
    CliError::runtime(
        "output_durability_uncertain",
        "the export file was published, but cleanup or directory durability could not be confirmed; check the destination before retrying",
    )
}

fn regular_output(metadata: &cap_std::fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use cap_std::fs::MetadataExt as _;
        if metadata.nlink() != 1 {
            return false;
        }
    }
    #[cfg(windows)]
    {
        use cap_std::fs::MetadataExt as _;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return false;
        }
    }
    metadata.is_file()
}

impl RequestPlan {
    // A replacement PUT can overwrite an intervening edit even when the same
    // request is idempotent. Parse and preview POSTs are read-only, while
    // downloads classified as mutations only write on the local machine.
    fn can_reconcile(&self) -> bool {
        self.operation_id.is_some() || self.method.is_safe() || self.kind == ToolKind::Read
    }

    /// Replace ambient CLI output authority with a directory capability before dispatch.
    pub fn confine_download(
        &mut self,
        directory: Option<&Arc<ExportDirectory>>,
    ) -> Result<(), CliError> {
        let PlannedResponse::Download { path, overwrite } = &mut self.response else {
            return Ok(());
        };
        let directory = directory.ok_or_else(|| {
            CliError::usage(
                "output_disabled",
                "the MCP host has not configured an export directory",
            )
        })?;
        if !path.to_str().is_some_and(is_export_filename) {
            return Err(CliError::usage(
                "invalid_output_filename",
                "output_path must be one relative filename (letters, digits, dots, hyphens, underscores)",
            ));
        }
        directory.check_destination(path, *overwrite)?;
        self.response = PlannedResponse::ConfinedDownload {
            directory: Arc::clone(directory),
            filename: std::mem::take(path),
            overwrite: *overwrite,
        };
        Ok(())
    }
}

fn is_export_filename(name: &str) -> bool {
    let bytes = name.as_bytes();
    if bytes.len() > 128
        || !bytes.first().is_some_and(u8::is_ascii_alphanumeric)
        || !bytes
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(byte))
        || bytes.last() == Some(&b'.')
    {
        return false;
    }
    // Portable names also exclude Windows device aliases, even with an extension.
    #[cfg(windows)]
    {
        let stem = name.split('.').next().unwrap_or_default().as_bytes();
        if [b"CON", b"PRN", b"AUX", b"NUL"]
            .iter()
            .any(|device| stem.eq_ignore_ascii_case(*device))
            || (stem.len() == 4
                && stem[3].is_ascii_digit()
                && (stem[..3].eq_ignore_ascii_case(b"COM")
                    || stem[..3].eq_ignore_ascii_case(b"LPT")))
        {
            return false;
        }
    }
    true
}

const TOKEN_ROTATION_PENDING_VERSION: u8 = 1;
const TOKEN_ROTATION_PENDING_SUFFIX: &str = ".junban-token-rotation.pending.json";

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct PendingTokenRotation {
    version: u8,
    operation_id: String,
}

#[derive(Debug)]
enum RotationPreparation {
    Dispatch { resumed: bool },
    AlreadyFinalized(ExecutionResult),
}

/// Build a request plan from a catalog tool and JSON object input.
pub fn plan_tool_call(execution: &ExecutionMapping, input: Value) -> Result<RequestPlan, CliError> {
    let Value::Object(mut input) = input else {
        return Err(CliError::usage(
            "invalid_input_json",
            "tool input must be a JSON object",
        ));
    };

    let wrapper_fields =
        wrappers::validate_wrapper_input(execution.wrapper, execution.confirm_value, &mut input)?;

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
        kind: execution.kind,
        method,
        path,
        query,
        body,
        timeout: execution.timeout_class.duration(),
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
        let plan = plan_tool_call(&named_execution(name)?, input)?;
        self.execute_plan(plan).await
    }

    /// Execute a bounded request plan with at most one safe reconciliation retry.
    pub async fn execute_plan(
        &mut self,
        mut plan: RequestPlan,
    ) -> Result<ExecutionResult, CliError> {
        self.ensure_attached().await?;
        let rotation_resumed = if plan.post_success.is_some() {
            match prepare_token_rotation(&mut plan)? {
                RotationPreparation::Dispatch { resumed } => resumed,
                RotationPreparation::AlreadyFinalized(result) => return Ok(result),
            }
        } else {
            false
        };

        let mut first_ambiguous = None;
        let mut connect_reconnect_used = false;
        loop {
            match self.execute_plan_once(&plan).await {
                Ok(result) => return Ok(result),
                Err(PlanFailure::Rejected(error)) => {
                    if error.code() == "storage_busy" {
                        // Refusing this dispatch says nothing about a previous one.
                        if plan.post_success.is_some()
                            && (first_ambiguous.is_some() || rotation_resumed)
                        {
                            return Err(token_rotation_outcome_unknown());
                        }
                        if let Some(first) = first_ambiguous {
                            return Err(first);
                        }
                    }
                    if !rotation_resumed && first_ambiguous.is_none() {
                        cleanup_rejected_rotation(&plan);
                    }
                    return Err(error);
                }
                Err(PlanFailure::ConnectFailed(error)) => {
                    // Definitive pre-dispatch connect failure on a discovered local owner:
                    // one bounded rediscovery/ownership handoff, then the same RequestPlan.
                    if !connect_reconnect_used && self.can_reconnect_discovered_connect() {
                        connect_reconnect_used = true;
                        self.reconnect_local_after_discovered_connect_failure()
                            .await?;
                        continue;
                    }
                    return Err(error);
                }
                Err(PlanFailure::Local(error)) => return Err(error),
                Err(PlanFailure::Ambiguous(error)) => {
                    if plan.never_retry {
                        return Err(restore_outcome_unknown());
                    }
                    if !plan.can_reconcile() {
                        return Err(error);
                    }
                    if first_ambiguous.is_some() {
                        if plan.post_success.is_some() {
                            return Err(token_rotation_outcome_unknown());
                        }
                        return Err(error);
                    }
                    first_ambiguous = Some(error);
                }
            }
        }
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

        let response = builder
            .send()
            .await
            .map_err(|error| classify_send_failure(error, plan))?;

        if response.status().is_redirection() {
            return Err(PlanFailure::Ambiguous(CliError::runtime(
                "redirect_rejected",
                "refusing to follow HTTP redirect",
            )));
        }

        let status = response.status();
        if !status.is_success() {
            let bytes = read_bounded_body(response, ERROR_BODY_LIMIT).await;
            let error = match bytes {
                Ok(bytes) => map_error_envelope_for_bearer(
                    status,
                    &bytes,
                    plan.method.as_str(),
                    &plan.path,
                    self.bearer_str().map_err(PlanFailure::Local)?,
                ),
                Err(error) => error,
            };
            let busy = status == StatusCode::SERVICE_UNAVAILABLE && error.code() == "storage_busy";
            return Err(if status.is_server_error() && !busy {
                PlanFailure::Ambiguous(error)
            } else {
                PlanFailure::Rejected(error)
            });
        }

        let value = match &plan.response {
            PlannedResponse::Download { path, overwrite } => {
                let bytes = stream_download(response, path, *overwrite)
                    .await
                    .map_err(PlanFailure::Local)?;
                json!({"output_path": path.display().to_string(), "bytes_written": bytes})
            }
            PlannedResponse::ConfinedDownload {
                directory,
                filename,
                overwrite,
            } => {
                let bytes = directory
                    .download(response, filename, *overwrite)
                    .await
                    .map_err(PlanFailure::Local)?;
                json!({"output_path": filename, "bytes_written": bytes})
            }
            PlannedResponse::Json | PlannedResponse::Empty => {
                let empty = matches!(plan.response, PlannedResponse::Empty);
                let limit = if empty || plan.post_success.is_some() {
                    SMALL_JSON_BODY_LIMIT
                } else {
                    CATALOG_JSON_BODY_LIMIT
                };
                let bytes = read_bounded_body(response, limit).await.map_err(|error| {
                    if error.code() == "response_too_large"
                        && plan.post_success.is_none()
                        && !plan.never_retry
                    {
                        // An oversized response is not a transient transport failure.
                        PlanFailure::Local(error)
                    } else {
                        PlanFailure::Ambiguous(error)
                    }
                })?;
                if let Some(PostSuccessAction::WriteRotatedToken { path }) = &plan.post_success {
                    let value: Value = decode_response_json(&bytes)?;
                    let token = value
                        .get("token")
                        .and_then(Value::as_str)
                        .ok_or_else(|| PlanFailure::Ambiguous(token_rotation_outcome_unknown()))?;
                    finalize_token_rotation(path, token).map_err(PlanFailure::Local)?;
                    json!({"token_path": path.display().to_string()})
                } else if empty {
                    empty_success_value()
                } else {
                    decode_success(plan, &bytes)?
                }
            }
        };
        Ok(ExecutionResult {
            value,
            status: status.as_u16(),
            operation_id: plan.operation_id.clone(),
        })
    }
}

fn decode_success(plan: &RequestPlan, bytes: &[u8]) -> Result<Value, PlanFailure> {
    let value = decode_response_json(bytes)?;
    // Token rotation is finalized separately. Other keyed writes must
    // acknowledge this exact operation before a client can report success.
    if let Some(key) = plan.operation_id.as_deref()
        && !confirms_operation(&value["event"], key)
    {
        return Err(PlanFailure::Ambiguous(CliError::runtime(
            "http_decode_failed",
            "response did not confirm the requested operation",
        )));
    }
    if plan.never_retry && value["restart_required"] != true {
        return Err(PlanFailure::Ambiguous(restore_outcome_unknown()));
    }
    Ok(value)
}

// Check the committed envelope without constraining event types or
// deserializing every optional snapshot. CLI and MCP share this path.
fn confirms_operation(event: &Value, key: &str) -> bool {
    let resync = &event["resync"];
    event["operation_id"].as_str() == Some(key)
        && event["revision"].is_u64()
        && event["event_type"].is_string()
        && event["occurred_at"].is_string()
        && event["affected"].is_object()
        && resync["tasks"].is_boolean()
        && resync["catalog"].is_boolean()
        && resync["settings"].is_boolean()
}

fn decode_response_json(bytes: &[u8]) -> Result<Value, PlanFailure> {
    serde_json::from_slice(bytes).map_err(|_| {
        PlanFailure::Ambiguous(CliError::runtime(
            "http_decode_failed",
            "response JSON decode failed",
        ))
    })
}

/// Enforce the ceiling before appending each chunk, including for chunked HTTP bodies.
pub(crate) async fn read_bounded_body(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<Vec<u8>, CliError> {
    let too_large = || {
        CliError::runtime(
            "response_too_large",
            format!("HTTP response body exceeds {limit} bytes"),
        )
    };
    if response
        .content_length()
        .is_some_and(|len| len > limit as u64)
    {
        return Err(too_large());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| CliError::runtime("http_body_failed", "failed to read HTTP response body"))?
    {
        if chunk.len() > limit - bytes.len() {
            return Err(too_large());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn token_rotation_pending_path(path: &Path) -> Result<PathBuf, CliError> {
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let mut name = path
        .file_name()
        .ok_or_else(|| {
            CliError::usage(
                "invalid_input_field",
                "write_token must name a destination file",
            )
        })?
        .to_os_string();
    name.push(TOKEN_ROTATION_PENDING_SUFFIX);
    Ok(parent.join(name))
}

fn prepare_token_rotation(plan: &mut RequestPlan) -> Result<RotationPreparation, CliError> {
    prepare_token_rotation_with(plan, |path, bytes| {
        junban_storage::atomic_publish_private_bytes(path, bytes, false)
    })
}

fn prepare_token_rotation_with(
    plan: &mut RequestPlan,
    publish_pending: impl FnOnce(&Path, &[u8]) -> std::io::Result<()>,
) -> Result<RotationPreparation, CliError> {
    let Some(PostSuccessAction::WriteRotatedToken { path }) = &plan.post_success else {
        return Ok(RotationPreparation::Dispatch { resumed: false });
    };
    crate::auth::prepare_private_output_parent(path)?;
    let pending_path = token_rotation_pending_path(path)?;

    match fs::read(&pending_path) {
        Ok(bytes) => {
            let pending: PendingTokenRotation = serde_json::from_slice(&bytes).map_err(|_| {
                CliError::runtime(
                    "token_rotation_state_invalid",
                    "token rotation pending state is invalid; inspect the destination and pending file before retrying",
                )
            })?;
            if pending.version != TOKEN_ROTATION_PENDING_VERSION
                || Uuid::parse_str(&pending.operation_id).is_err()
            {
                return Err(CliError::runtime(
                    "token_rotation_state_invalid",
                    "token rotation pending state has an unsupported version or operation id",
                ));
            }
            let metadata = fs::symlink_metadata(path).map_err(|_| {
                CliError::runtime(
                    "token_rotation_state_invalid",
                    "token rotation destination is missing while pending state exists",
                )
            })?;
            if !metadata.file_type().is_file() {
                return Err(CliError::runtime(
                    "token_rotation_state_invalid",
                    "token rotation destination is not a regular reserved file",
                ));
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if metadata.permissions().mode() & 0o077 != 0 {
                    return Err(CliError::runtime(
                        "token_rotation_state_invalid",
                        "token rotation destination is not owner-private",
                    ));
                }
            }
            // The pending file or the issued token may be visible after a failed
            // directory sync. Make both entries durable before dispatch or cleanup.
            junban_storage::sync_private_file_parent(path)
                .map_err(|_| token_rotation_durability_uncertain())?;
            if metadata.len() > 0 {
                remove_finalized_rotation_state(&pending_path)?;
                return Ok(RotationPreparation::AlreadyFinalized(ExecutionResult {
                    value: json!({ "token_path": path.display().to_string() }),
                    status: StatusCode::OK.as_u16(),
                    operation_id: Some(pending.operation_id),
                }));
            }
            plan.operation_id = Some(pending.operation_id);
            Ok(RotationPreparation::Dispatch { resumed: true })
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            if fs::symlink_metadata(path).is_ok() {
                return Err(CliError::usage(
                    "token_path_exists",
                    "refusing to rotate into an existing destination without matching pending state",
                ));
            }
            let operation_id = plan.operation_id.as_ref().ok_or_else(|| {
                CliError::runtime(
                    "catalog_operation_id_missing",
                    "token rotation requires an operation id",
                )
            })?;
            let pending = PendingTokenRotation {
                version: TOKEN_ROTATION_PENDING_VERSION,
                operation_id: operation_id.clone(),
            };
            let mut bytes = serde_json::to_vec(&pending).map_err(|_| {
                CliError::runtime(
                    "token_rotation_state_failed",
                    "could not encode token rotation pending state",
                )
            })?;
            bytes.push(b'\n');
            let reserved = junban_storage::create_owner_private_file(path).map_err(|error| {
                if error.kind() == std::io::ErrorKind::AlreadyExists {
                    CliError::usage(
                        "token_path_exists",
                        "refusing to rotate into an existing destination",
                    )
                } else {
                    CliError::runtime(
                        "token_rotation_reserve_failed",
                        "could not reserve an owner-private token destination",
                    )
                }
            })?;
            if reserved.sync_all().is_err() {
                drop(reserved);
                let _ = junban_storage::remove_private_file_durable(path);
                return Err(CliError::runtime(
                    "token_rotation_reserve_failed",
                    "could not sync the reserved token destination",
                ));
            }
            drop(reserved);
            // Both names share a parent: publishing and syncing the pending state
            // also makes the empty reservation durable before any POST is dispatched.
            if let Err(error) = publish_pending(&pending_path, &bytes) {
                if junban_storage::durability_uncertain(&error) {
                    return Err(token_rotation_durability_uncertain());
                }
                let _ = junban_storage::remove_private_file_durable(path);
                return Err(CliError::runtime(
                    "token_rotation_state_failed",
                    "could not durably persist token rotation pending state",
                ));
            }
            Ok(RotationPreparation::Dispatch { resumed: false })
        }
        Err(_) => Err(CliError::runtime(
            "token_rotation_state_invalid",
            "could not read token rotation pending state",
        )),
    }
}

fn finalize_token_rotation(path: &Path, token: &str) -> Result<(), CliError> {
    finalize_token_rotation_with(path, token, |destination, contents| {
        junban_storage::atomic_publish_private_bytes(destination, contents, true)
    })
}

fn finalize_token_rotation_with(
    path: &Path,
    token: &str,
    publish: impl FnOnce(&Path, &[u8]) -> std::io::Result<()>,
) -> Result<(), CliError> {
    let pending_path = token_rotation_pending_path(path)?;
    let mut contents = Vec::with_capacity(token.len() + 1);
    contents.extend_from_slice(token.as_bytes());
    contents.push(b'\n');
    publish(path, &contents).map_err(|error| {
        if junban_storage::durability_uncertain(&error) {
            token_rotation_durability_uncertain()
        } else {
            token_rotation_outcome_unknown()
        }
    })?;
    remove_finalized_rotation_state(&pending_path)
}

fn remove_finalized_rotation_state(pending_path: &Path) -> Result<(), CliError> {
    junban_storage::remove_private_file_durable(pending_path)
        .or_else(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                junban_storage::sync_private_file_parent(pending_path)
            } else {
                Err(error)
            }
        })
        .map_err(|error| {
            if junban_storage::durability_uncertain(&error) {
                CliError::runtime(
                    "token_rotation_cleanup_durability_uncertain",
                    "the rotated token was saved, but pending-state removal could not be synced; use the saved token, do not rotate again",
                )
            } else {
                CliError::runtime(
                    "token_rotation_cleanup_failed",
                    "the rotated token was saved, but pending state could not be removed; rerun the same command with the same destination to finish cleanup",
                )
            }
        })
}

fn cleanup_rejected_rotation(plan: &RequestPlan) {
    let Some(PostSuccessAction::WriteRotatedToken { path }) = &plan.post_success else {
        return;
    };
    if fs::symlink_metadata(path)
        .is_ok_and(|metadata| metadata.file_type().is_file() && metadata.len() == 0)
        && let Ok(pending) = token_rotation_pending_path(path)
        && junban_storage::remove_private_file_durable(&pending).is_ok()
    {
        let _ = junban_storage::remove_private_file_durable(path);
    }
}

fn token_rotation_durability_uncertain() -> CliError {
    CliError::runtime(
        "token_rotation_durability_uncertain",
        "the rotation files were retained, but their directory update could not be synced. Rerun the same command with the same destination to resume",
    )
}

fn token_rotation_outcome_unknown() -> CliError {
    CliError::runtime(
        "token_rotation_outcome_unknown",
        "token rotation outcome is unknown; the reserved destination and pending state were retained. Rerun the same command with the same destination to resume",
    )
}

fn restore_outcome_unknown() -> CliError {
    CliError::runtime(
        "restore_outcome_unknown",
        "restore outcome is unknown; do not retry automatically. Restart Junban, then check maintenance/recovery status before deciding whether to restore again",
    )
}

enum PlanFailure {
    Local(CliError),
    /// Definitive failure to establish a TCP connection before any request bytes were sent.
    ConnectFailed(CliError),
    Rejected(CliError),
    Ambiguous(CliError),
}

fn classify_send_failure(error: reqwest::Error, plan: &RequestPlan) -> PlanFailure {
    let connect_failed = is_definitive_connect_failure(error.is_connect(), error.is_timeout());
    let mapped = map_transport_error(error);
    if connect_failed && !plan.never_retry {
        // Safe to hand off: no connection means the request was not accepted.
        // Restore (`never_retry`) stays non-retried even on connect failure.
        PlanFailure::ConnectFailed(mapped)
    } else if plan.never_retry || plan.operation_id.is_some() {
        // Once `send` begins, a streamed restore may have been consumed and applied
        // even when no response arrives. Idempotent writes with an operation id are
        // ambiguous on non-connect transport failures and must not auto-replay here.
        PlanFailure::Ambiguous(mapped)
    } else {
        PlanFailure::Local(mapped)
    }
}

fn is_definitive_connect_failure(is_connect: bool, is_timeout: bool) -> bool {
    is_connect && !is_timeout
}

async fn stream_download(
    response: reqwest::Response,
    path: &Path,
    overwrite: bool,
) -> Result<u64, CliError> {
    if path.exists() && !overwrite {
        return Err(CliError::usage(
            "output_exists",
            "output file already exists; choose another path or explicitly use --overwrite (overwrite=true in JSON input)",
        ));
    }
    junban_storage::ensure_private_file_parent(path).map_err(|_| {
        CliError::runtime(
            "output_parent_failed",
            "could not prepare the private output parent directory",
        )
    })?;

    let (file, temp_path) = junban_storage::create_private_artifact_temp(path).map_err(|_| {
        CliError::runtime(
            "output_temp_failed",
            "could not create an owner-private temporary download",
        )
    })?;
    let mut cleanup = TempPath(Some(temp_path));
    let bytes_written = write_download_body(response, file).await?;
    junban_storage::publish_private_artifact(cleanup.path(), path, overwrite)
        .map_err(|error| map_download_publish_error(error, overwrite))?;
    cleanup.0 = None;
    Ok(bytes_written)
}

async fn write_download_body(response: reqwest::Response, file: fs::File) -> Result<u64, CliError> {
    let mut file = tokio::fs::File::from_std(file);

    let mut bytes_written = 0;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk
            .map_err(|_| CliError::runtime("download_stream_failed", "download stream failed"))?;
        file.write_all(&chunk)
            .await
            .map_err(|_| CliError::runtime("download_write_failed", "could not write download"))?;
        bytes_written += chunk.len() as u64;
    }
    file.flush()
        .await
        .map_err(|_| CliError::runtime("download_flush_failed", "could not flush download"))?;
    file.sync_all()
        .await
        .map_err(|_| CliError::runtime("download_sync_failed", "could not sync download"))?;
    Ok(bytes_written)
}

fn map_download_publish_error(error: std::io::Error, overwrite: bool) -> CliError {
    if junban_storage::durability_uncertain(&error) {
        CliError::runtime(
            "output_durability_uncertain",
            "the download was published, but its directory update could not be synced; check the destination before retrying",
        )
    } else if error.kind() == std::io::ErrorKind::AlreadyExists && !overwrite {
        CliError::usage(
            "output_exists",
            "output path appeared before publication; existing bytes were preserved. Choose another destination or explicitly allow overwrite.",
        )
    } else {
        CliError::runtime(
            "output_finalize_failed",
            "could not atomically finalize the download; existing bytes were preserved",
        )
    }
}

struct TempPath(Option<PathBuf>);

impl TempPath {
    fn path(&self) -> &Path {
        self.0.as_deref().expect("temporary path is active")
    }
}

impl Drop for TempPath {
    fn drop(&mut self) {
        if let Some(path) = &self.0 {
            let _ = fs::remove_file(path);
        }
    }
}

fn build_url(base: &str, path: &str, query: &[(String, String)]) -> Result<url::Url, CliError> {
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
    Ok(url)
}

/// `Host` header value (including any non-default port) for a base URL.
pub(crate) fn host_header_for(base_url: &str) -> Result<String, CliError> {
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

/// Safe, fixed-message transport failure. Never formats the request, its
/// `Authorization` header, or the bearer into the message.
pub(crate) fn map_transport_error(error: reqwest::Error) -> CliError {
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

pub(crate) fn map_error_envelope_for_bearer(
    status: StatusCode,
    bytes: &[u8],
    method: &str,
    path: &str,
    bearer: &str,
) -> CliError {
    if let Ok(envelope) = serde_json::from_slice::<ServerErrorEnvelope>(bytes) {
        let ServerErrorEnvelope { error, request_id } = envelope;
        let code = if safe_server_identifier(&error.code, bearer)
            && error
                .code
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_lowercase)
        {
            Cow::Owned(error.code)
        } else {
            Cow::Borrowed("http_status")
        };
        let message = redact_secrets(&error.message, bearer);
        let details = error.fields.map(|fields| {
            Value::Object(
                fields
                    .into_iter()
                    .filter_map(|(key, value)| {
                        safe_server_identifier(&key, bearer)
                            .then(|| (key, Value::String(redact_secrets(&value, bearer))))
                    })
                    .collect(),
            )
        });
        let base = match status {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => CliError::auth(code, message),
            StatusCode::UNPROCESSABLE_ENTITY | StatusCode::BAD_REQUEST => {
                CliError::usage(code, message)
            }
            _ => CliError::runtime(code, message),
        };
        let request_id = request_id.filter(|id| safe_server_identifier(id, bearer));
        return base.with_server_fields(request_id, error.retryable, details);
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

fn safe_server_identifier(value: &str, bearer: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && !value.starts_with("jba_")
        && (bearer.is_empty() || !value.contains(bearer))
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_-.".contains(&byte))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::{catalog, parse_input_arg};
    use serde_json::json;

    #[test]
    fn host_header_keeps_only_explicit_ports_and_rejects_bad_base_urls() {
        assert_eq!(
            host_header_for("http://127.0.0.1:8080").unwrap(),
            "127.0.0.1:8080"
        );
        assert_eq!(
            host_header_for("https://example.test/").unwrap(),
            "example.test"
        );
        assert_eq!(host_header_for("http://[::1]:3000").unwrap(), "[::1]:3000");
        for bad in ["not a url", "file:///tmp/profile"] {
            assert_eq!(host_header_for(bad).unwrap_err().code(), "invalid_base_url");
        }
    }

    #[test]
    fn request_url_joins_path_and_escapes_query_pairs() {
        let url = build_url(
            "http://127.0.0.1:8080/",
            "/api/v1/tasks",
            &[("q".to_owned(), "a b&c".to_owned())],
        )
        .unwrap();
        assert_eq!(url.as_str(), "http://127.0.0.1:8080/api/v1/tasks?q=a+b%26c");
    }

    #[test]
    fn connect_timeout_is_not_a_definitive_pre_dispatch_failure() {
        assert!(is_definitive_connect_failure(true, false));
        assert!(!is_definitive_connect_failure(true, true));
        assert!(!is_definitive_connect_failure(false, false));
        assert!(!is_definitive_connect_failure(false, true));
    }

    #[test]
    fn routine_server_error_codes_are_owned_and_credential_echo_is_redacted() {
        let body = br#"{"request_id":"request-7","error":{"code":"routine_fixture_error","message":"sent fixture-bearer","retryable":true,"fields":{"title":"sent fixture-bearer","fixture-bearer":"not a safe key"}}}"#;
        for _ in 0..8 {
            let error = map_error_envelope_for_bearer(
                StatusCode::CONFLICT,
                body,
                "GET",
                "/api/v1/profile",
                "fixture-bearer",
            );
            assert_eq!(error.request_id(), Some("request-7"));
            assert_eq!(error.retryable(), Some(true));
            assert!(!error.to_string().contains("fixture-bearer"));
            assert_eq!(error.details(), Some(&json!({"title": "sent [REDACTED]"})));
            assert!(matches!(
                error,
                CliError::Runtime { code: Cow::Owned(code), .. } if code == "routine_fixture_error"
            ));
        }
    }

    #[test]
    fn plans_list_tasks_query_and_get_method() {
        let tool = &catalog().get("list_tasks").unwrap().execution;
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
    fn unkeyed_post_reads_can_reconcile_but_policy_writes_cannot() {
        for (name, expected) in [("parse_quick_entry", true), ("put_allowed_hosts", false)] {
            let plan = plan_tool_call(&named_execution(name).unwrap(), json!({})).unwrap();
            assert!(plan.operation_id.is_none());
            assert!(!plan.method.is_safe());
            assert_eq!(plan.can_reconcile(), expected, "{name}");
        }
    }

    #[test]
    fn plans_create_task_json_body_with_operation_id() {
        let tool = &catalog().get("create_task").unwrap().execution;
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
        let tool = &catalog().get("restore_backup").unwrap().execution;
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
        assert!(tool.never_retry);
    }

    #[test]
    fn download_requires_output_path() {
        let tool = &catalog().get("create_backup").unwrap().execution;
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
        let tool = &catalog().get("get_task").unwrap().execution;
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
        let tool = &catalog().get("delete_task").unwrap().execution;
        let id = uuid::Uuid::now_v7().to_string();
        let err = plan_tool_call(tool, json!({ "task_id": id })).unwrap_err();
        assert_eq!(err.code(), "confirmation_required");
    }

    #[test]
    fn bulk_delete_conditionally_requires_and_strips_confirmation() {
        let tool = &catalog().get("bulk_tasks").unwrap().execution;
        let id = Uuid::now_v7().to_string();
        let missing = plan_tool_call(
            tool,
            json!({ "task_ids": [&id], "action": { "type": "delete" } }),
        )
        .unwrap_err();
        assert_eq!(missing.code(), "confirmation_required");
        let wrong = plan_tool_call(
            tool,
            json!({
                "task_ids": [&id],
                "action": { "type": "delete" },
                "confirm": "yes"
            }),
        )
        .unwrap_err();
        assert_eq!(wrong.code(), "confirmation_required");

        let plan = plan_tool_call(
            tool,
            json!({
                "task_ids": [&id],
                "action": { "type": "delete" },
                "confirm": "delete"
            }),
        )
        .unwrap();
        let RequestBody::Json(bytes) = plan.body else {
            panic!("bulk requires JSON body")
        };
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(body.get("confirm").is_none());

        let irrelevant = plan_tool_call(
            tool,
            json!({
                "task_ids": [&id],
                "action": { "type": "complete" },
                "confirm": "delete"
            }),
        )
        .unwrap_err();
        assert_eq!(irrelevant.code(), "unexpected_input_field");
        plan_tool_call(
            tool,
            json!({ "task_ids": [&id], "action": { "type": "complete" } }),
        )
        .unwrap();
    }

    fn rotation_path(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "junban-rotation-unit-{label}-{}-{}",
            std::process::id(),
            Uuid::now_v7()
        ))
    }

    fn rotation_plan(path: &Path) -> RequestPlan {
        plan_tool_call(
            &catalog().get("rotate_token").unwrap().execution,
            json!({
                "write_token": path.display().to_string(),
                "confirm": "rotate-token"
            }),
        )
        .unwrap()
    }

    #[test]
    fn token_rotation_reservation_resumes_exact_operation_and_rejects_unrelated_target() {
        let path = rotation_path("resume");
        let mut first = rotation_plan(&path);
        assert!(matches!(
            prepare_token_rotation(&mut first).unwrap(),
            RotationPreparation::Dispatch { resumed: false }
        ));
        let operation_id = first.operation_id.clone().unwrap();
        assert_eq!(fs::metadata(&path).unwrap().len(), 0);

        let mut resumed = rotation_plan(&path);
        assert!(matches!(
            prepare_token_rotation(&mut resumed).unwrap(),
            RotationPreparation::Dispatch { resumed: true }
        ));
        assert_eq!(resumed.operation_id.as_deref(), Some(operation_id.as_str()));

        fs::remove_file(token_rotation_pending_path(&path).unwrap()).unwrap();
        let error = prepare_token_rotation(&mut rotation_plan(&path)).unwrap_err();
        assert_eq!(error.code(), "token_path_exists");
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn token_rotation_write_failure_retains_strict_resumable_state() {
        let path = rotation_path("write-failure");
        let mut plan = rotation_plan(&path);
        prepare_token_rotation(&mut plan).unwrap();
        let operation_id = plan.operation_id.clone();
        let error = finalize_token_rotation_with(&path, "not-logged-token", |_, _| {
            Err(std::io::Error::other("injected token write failure"))
        })
        .unwrap_err();
        assert_eq!(error.code(), "token_rotation_outcome_unknown");
        assert_eq!(fs::metadata(&path).unwrap().len(), 0);
        assert!(token_rotation_pending_path(&path).unwrap().is_file());

        let mut resumed = rotation_plan(&path);
        prepare_token_rotation(&mut resumed).unwrap();
        assert_eq!(resumed.operation_id, operation_id);
        cleanup_rejected_rotation(&resumed);
        assert!(!path.exists());
    }

    #[cfg(unix)]
    #[test]
    fn token_rotation_keeps_both_files_when_pending_publication_is_uncertain() {
        let path = rotation_path("pending-sync");
        let mut plan = rotation_plan(&path);
        let operation_id = plan.operation_id.clone();
        let error = prepare_token_rotation_with(&mut plan, |pending, bytes| {
            junban_storage::atomic_publish_private_bytes(pending, bytes, false)?;
            // Report the typed outcome of a failed directory sync after publication.
            junban_storage::sync_private_file_parent(&path.join("missing-dir/output"))
        })
        .unwrap_err();
        assert_eq!(error.code(), "token_rotation_durability_uncertain");
        assert_eq!(fs::metadata(&path).unwrap().len(), 0);
        let pending = token_rotation_pending_path(&path).unwrap();
        assert!(pending.is_file());

        let mut resumed = rotation_plan(&path);
        assert!(matches!(
            prepare_token_rotation(&mut resumed).unwrap(),
            RotationPreparation::Dispatch { resumed: true }
        ));
        assert_eq!(resumed.operation_id, operation_id);
        finalize_token_rotation(&path, "receipt-fixture").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"receipt-fixture\n");
        assert!(!pending.exists());
        fs::remove_file(path).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn token_rotation_resumes_locally_when_issued_token_publication_is_uncertain() {
        let path = rotation_path("token-sync");
        let mut plan = rotation_plan(&path);
        prepare_token_rotation(&mut plan).unwrap();
        let error = finalize_token_rotation_with(&path, "receipt-fixture", |destination, bytes| {
            junban_storage::atomic_publish_private_bytes(destination, bytes, true)?;
            junban_storage::sync_private_file_parent(&destination.join("missing-dir/output"))
        })
        .unwrap_err();
        assert_eq!(error.code(), "token_rotation_durability_uncertain");
        let pending = token_rotation_pending_path(&path).unwrap();
        assert!(pending.is_file());
        assert_eq!(fs::read(&path).unwrap(), b"receipt-fixture\n");

        let mut resumed = rotation_plan(&path);
        let RotationPreparation::AlreadyFinalized(result) =
            prepare_token_rotation(&mut resumed).unwrap()
        else {
            panic!("already-published token must not trigger another POST");
        };
        assert_eq!(result.operation_id, plan.operation_id);
        assert_eq!(fs::read(&path).unwrap(), b"receipt-fixture\n");
        assert!(!pending.exists());
        fs::remove_file(path).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn download_uncertainty_does_not_claim_existing_bytes_were_preserved() {
        let path = rotation_path("download-sync");
        fs::write(&path, b"old backup").unwrap();
        junban_storage::atomic_publish_private_bytes(&path, b"new backup", true).unwrap();
        let sync_error =
            junban_storage::sync_private_file_parent(&path.join("missing-dir/output")).unwrap_err();
        let error = map_download_publish_error(sync_error, true);
        assert_eq!(error.code(), "output_durability_uncertain");
        assert!(!error.to_string().contains("preserved"));
        assert_eq!(fs::read(&path).unwrap(), b"new backup");
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn token_rotation_corrupt_or_unknown_state_fails_closed() {
        let path = rotation_path("corrupt");
        let mut plan = rotation_plan(&path);
        prepare_token_rotation(&mut plan).unwrap();
        let pending = token_rotation_pending_path(&path).unwrap();
        fs::write(
            &pending,
            br#"{"version":2,"operation_id":"bad","extra":true}"#,
        )
        .unwrap();
        let error = prepare_token_rotation(&mut rotation_plan(&path)).unwrap_err();
        assert_eq!(error.code(), "token_rotation_state_invalid");
        assert_eq!(fs::metadata(&path).unwrap().len(), 0);
        fs::remove_file(pending).unwrap();
        fs::remove_file(path).unwrap();
    }
}
