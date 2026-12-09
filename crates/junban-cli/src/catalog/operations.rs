//! Checked OpenAPI operations shared by the build-time dispatch table and schema discovery.

use serde_json::{Map, Value, json};

/// Operations intentionally absent from the automation catalog.
pub(crate) const EXCLUDED_OPERATION_IDS: &[&str] = &[
    "health",
    "events",
    "reminder_events",
    // Task row action, not an automation tool.
    "duplicate_task",
    // Interactive quick entry uses the owner clock and resolves names; automation uses exact IDs.
    "capture_task",
    // Renderer-only backup, task extraction and recurrence previews.
    "validate_backup",
    "preview_task_recurrence",
    "preview_extracted_tasks",
    "preview_schedule",
    // Operator-only daily backup controls in Settings; automation must not turn them off.
    "get_automatic_backups",
    "set_automatic_backups",
    "delete_automatic_backups",
    "restore_automatic_backup",
    // Internal principal discovery for CLI/MCP capability filtering — not an operator tool.
    "get_principal",
    // Reminder delivery control plane (operator process ownership, not user automation).
    "acquire_reminder_lease",
    "renew_reminder_lease",
    "release_reminder_lease",
    "claim_due_reminders",
    "settle_reminder_delivered",
    "settle_reminder_failed",
    "mark_owner_lost_reminders",
    // Phase 6 operator-only AI and voice APIs remain outside the frozen 87-tool catalog.
    "list_ai_providers",
    "get_ai_config",
    "put_ai_config",
    "delete_ai_config",
    "put_ai_credential",
    "delete_ai_credential",
    "discover_ai_provider_models",
    "lm_studio_model_action",
    "list_ai_sessions",
    "create_ai_session",
    "get_ai_session",
    "patch_ai_session",
    "delete_ai_session",
    "list_ai_messages",
    "create_ai_response",
    "create_ai_daily_briefing",
    "edit_ai_response",
    "retry_ai_response",
    "regenerate_ai_response",
    "cancel_ai_run",
    "get_ai_approval",
    "approve_ai_approval",
    "reject_ai_approval",
    "clear_ai_session",
    "list_ai_memories",
    "create_ai_memory",
    "get_ai_memory",
    "patch_ai_memory",
    "delete_ai_memory",
    "create_voice_transcription",
    "create_voice_speech",
    // Phase 7 plugin administration and invocation are operator-only surfaces,
    // not generic CLI/MCP automation tools.
    "list_plugins",
    "list_plugin_registry",
    "get_plugin_registry_entry",
    "install_plugin_registry_entry",
    "get_plugin",
    "inspect_plugin_package",
    "install_plugin_package",
    "enable_plugin",
    "disable_plugin",
    "retry_plugin",
    "uninstall_plugin",
    "list_plugin_publishers",
    "trust_plugin_publisher",
    "revoke_plugin_publisher",
    "get_plugin_community_policy",
    "set_plugin_community_policy",
    "list_plugin_grants",
    "replace_plugin_grants",
    "revoke_plugin_grants",
    "list_plugin_settings",
    "set_plugin_setting",
    "delete_plugin_setting",
    "list_plugin_contributions",
    "plugin_contribution_events",
    "render_plugin_surface",
    "invoke_plugin_command",
    "invoke_plugin_surface_action",
    // Raw automation secrets are accepted only by the reviewed `auth create
    // --write-token` ambiguity protocol, never by generic tool input.
    "create_automation_credential",
];

/// Checked OpenAPI artifact embedded at compile time.
pub const OPENAPI_JSON: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../openapi/junban-v1.json"
));

#[derive(Debug, Clone)]
pub struct OpenApiOperation {
    pub operation_id: String,
    pub method: String,
    pub path: String,
    pub summary: Option<String>,
    pub parameters: Vec<Parameter>,
    pub body_schema: Option<Value>,
    pub body_is_octet_stream: bool,
    pub success_schema: Option<Value>,
    pub requires_idempotency: bool,
}

#[derive(Debug, Clone)]
pub struct Parameter {
    pub name: String,
    pub location: ParamLocation,
    pub required: bool,
    pub schema: Value,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParamLocation {
    Path,
    Query,
    Header,
}

pub fn parse_openapi() -> Result<Value, String> {
    serde_json::from_str(OPENAPI_JSON)
        .map_err(|error| format!("OpenAPI JSON parse failed: {error}"))
}

pub fn iter_operations(
    doc: &Value,
    excluded_operation_ids: &[&str],
) -> Result<Vec<OpenApiOperation>, String> {
    let paths = doc
        .get("paths")
        .and_then(Value::as_object)
        .ok_or_else(|| "OpenAPI document missing paths".to_owned())?;
    let mut operations = Vec::new();
    for (path, item) in paths {
        let item = item
            .as_object()
            .ok_or_else(|| format!("OpenAPI path item for '{path}' is not an object"))?;
        for method in ["get", "post", "put", "patch", "delete"] {
            let Some(op) = item.get(method) else {
                continue;
            };
            let op_obj = op
                .as_object()
                .ok_or_else(|| format!("OpenAPI operation {method} {path} is not an object"))?;
            let operation_id = op_obj
                .get("operationId")
                .and_then(Value::as_str)
                .ok_or_else(|| format!("OpenAPI operation {method} {path} missing operationId"))?
                .to_owned();
            if excluded_operation_ids.contains(&operation_id.as_str()) {
                continue;
            }
            let summary = op_obj
                .get("summary")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let mut parameters = Vec::new();
            let mut requires_idempotency = false;
            if let Some(params) = op_obj.get("parameters").and_then(Value::as_array) {
                for param in params {
                    let param_obj = param
                        .as_object()
                        .ok_or_else(|| format!("{operation_id}: parameter is not an object"))?;
                    let name = param_obj
                        .get("name")
                        .and_then(Value::as_str)
                        .ok_or_else(|| format!("{operation_id}: parameter missing name"))?
                        .to_owned();
                    let location_raw = param_obj
                        .get("in")
                        .and_then(Value::as_str)
                        .ok_or_else(|| format!("{operation_id}: parameter '{name}' missing in"))?;
                    if name == "Idempotency-Key" {
                        requires_idempotency = true;
                        continue;
                    }
                    let mut location = match location_raw {
                        "path" => ParamLocation::Path,
                        "query" => ParamLocation::Query,
                        "header" => ParamLocation::Header,
                        other => {
                            return Err(format!(
                                "{operation_id}: unsupported parameter location '{other}'"
                            ));
                        }
                    };
                    // utoipa occasionally marks query structs as path; correct using the template.
                    if location == ParamLocation::Path && !path_template_has_param(path, &name) {
                        location = ParamLocation::Query;
                    }
                    if location == ParamLocation::Header {
                        continue;
                    }
                    let required = param_obj
                        .get("required")
                        .and_then(Value::as_bool)
                        .unwrap_or(location == ParamLocation::Path);
                    let schema = param_obj
                        .get("schema")
                        .cloned()
                        .unwrap_or_else(|| json!({ "type": "string" }));
                    let description = param_obj
                        .get("description")
                        .and_then(Value::as_str)
                        .map(str::to_owned);
                    parameters.push(Parameter {
                        name,
                        location,
                        required,
                        schema,
                        description,
                    });
                }
            }

            let mut body_schema = None;
            let mut body_is_octet_stream = false;
            if let Some(request_body) = op_obj.get("requestBody") {
                let content = request_body
                    .get("content")
                    .and_then(Value::as_object)
                    .ok_or_else(|| format!("{operation_id}: requestBody missing content"))?;
                if content.contains_key("application/octet-stream") {
                    body_is_octet_stream = true;
                } else if let Some(json_body) = content.get("application/json") {
                    body_schema = json_body.get("schema").cloned();
                } else {
                    return Err(format!(
                        "{operation_id}: unsupported requestBody content types"
                    ));
                }
            }

            let success_schema = success_response_schema(op_obj);

            operations.push(OpenApiOperation {
                operation_id,
                method: method.to_ascii_uppercase(),
                path: path.clone(),
                summary,
                parameters,
                body_schema,
                body_is_octet_stream,
                success_schema,
                requires_idempotency,
            });
        }
    }
    operations.sort_by(|left, right| left.operation_id.cmp(&right.operation_id));
    if let Some(pair) = operations
        .windows(2)
        .find(|pair| pair[0].operation_id == pair[1].operation_id)
    {
        return Err(format!(
            "duplicate OpenAPI operationId '{}'",
            pair[0].operation_id
        ));
    }
    Ok(operations)
}

fn path_template_has_param(path: &str, name: &str) -> bool {
    path.split('/')
        .any(|segment| segment == format!("{{{name}}}") || segment == format!("{{ {name} }}"))
}

fn success_response_schema(op_obj: &Map<String, Value>) -> Option<Value> {
    let responses = op_obj.get("responses")?.as_object()?;
    for code in ["200", "201", "204"] {
        let Some(response) = responses.get(code) else {
            continue;
        };
        if code == "204" {
            return None;
        }
        // Media types are object keys, not JSON Pointer path segments (`/` in
        // `application/json` would otherwise be interpreted as a separator).
        return response
            .get("content")
            .and_then(Value::as_object)
            .and_then(|content| content.get("application/json"))
            .and_then(|media| media.get("schema"))
            .cloned();
    }
    None
}

pub fn path_param_names(operation: &OpenApiOperation) -> Vec<String> {
    let names: Vec<String> = operation
        .parameters
        .iter()
        .filter(|param| param.location == ParamLocation::Path)
        .map(|param| param.name.clone())
        .collect();
    // Prefer template order.
    let mut ordered = Vec::new();
    for segment in operation.path.split('/') {
        if let Some(name) = segment
            .strip_prefix('{')
            .and_then(|value| value.strip_suffix('}'))
            && names.iter().any(|existing| existing == name)
        {
            ordered.push(name.to_owned());
        }
    }
    for name in names {
        if !ordered.contains(&name) {
            ordered.push(name);
        }
    }
    ordered
}

pub fn query_param_names(operation: &OpenApiOperation) -> Vec<String> {
    operation
        .parameters
        .iter()
        .filter(|param| param.location == ParamLocation::Query)
        .map(|param| param.name.clone())
        .collect()
}
