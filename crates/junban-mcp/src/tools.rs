//! Authorized MCP tool listing and call helpers over the shared catalog.

use std::sync::Arc;

use junban_cli::{CliError, PrincipalCapabilities, Session, ToolAccess, ToolDefinition, catalog};
use junban_server::AutomationScope;
use rmcp::model::{CallToolResult, ContentBlock, JsonObject, Tool, ToolAnnotations};
use serde_json::{Map, Value};
use tokio_util::sync::CancellationToken;

/// MCP argument ceiling (stricter than the generic CLI 8 MiB bound).
pub const MAX_MCP_ARGUMENT_BYTES: usize = 2 * 1024 * 1024;

/// Staged data tools that may emit start/completion progress notifications.
pub fn is_staged_data_tool(name: &str) -> bool {
    matches!(
        name,
        "export_tasks" | "create_backup" | "preview_import" | "apply_import"
    )
}

#[must_use]
pub fn tool_is_authorized(tool: &ToolDefinition, capabilities: &PrincipalCapabilities) -> bool {
    match tool.access {
        ToolAccess::OperatorOnly => false,
        ToolAccess::Read => capabilities.has_scope(AutomationScope::Read),
        ToolAccess::Write => capabilities.has_scope(AutomationScope::Write),
        ToolAccess::Data => capabilities.has_scope(AutomationScope::Data),
    }
}

#[must_use]
pub fn authorized_tools(capabilities: &PrincipalCapabilities) -> Vec<&'static ToolDefinition> {
    catalog()
        .tools
        .iter()
        .filter(|tool| tool_is_authorized(tool, capabilities))
        .collect()
}

pub fn to_mcp_tool(tool: &ToolDefinition) -> Result<Tool, String> {
    let input = schema_object(&tool.input_schema)
        .ok_or_else(|| format!("tool '{}' input schema is not an object", tool.name))?;
    let output = schema_object(&tool.output_schema)
        .ok_or_else(|| format!("tool '{}' output schema is not an object", tool.name))?;
    Ok(
        Tool::new(tool.name.clone(), tool.description.clone(), Arc::new(input))
            .with_raw_output_schema(Arc::new(output))
            .with_annotations(ToolAnnotations::from_raw(
                None,
                Some(tool.safety.read_only),
                Some(tool.safety.destructive),
                Some(tool.safety.idempotent),
                Some(false),
            )),
    )
}

fn schema_object(value: &Value) -> Option<JsonObject> {
    value.as_object().cloned()
}

/// Decode and bound MCP tool arguments after JSON-RPC parse.
pub fn decode_arguments(arguments: Option<&Map<String, Value>>) -> Result<Value, CliError> {
    let value = match arguments {
        None => Value::Object(Map::new()),
        Some(map) => Value::Object(map.clone()),
    };
    let encoded = serde_json::to_vec(&value)
        .map_err(|error| CliError::usage("invalid_arguments", error.to_string()))?;
    if encoded.len() > MAX_MCP_ARGUMENT_BYTES {
        return Err(CliError::usage(
            "arguments_too_large",
            format!(
                "tool arguments exceed {MAX_MCP_ARGUMENT_BYTES} bytes (got {})",
                encoded.len()
            ),
        ));
    }
    Ok(value)
}

pub fn cli_error_to_tool_result(error: &CliError) -> CallToolResult {
    let payload = serde_json::to_value(error.to_json()).unwrap_or_else(|_| {
        serde_json::json!({
            "error": {
                "code": "internal_error",
                "message": "failed to encode tool error"
            }
        })
    });
    CallToolResult::structured_error(payload)
}

pub fn success_result(value: Value) -> CallToolResult {
    CallToolResult::structured(value)
}

/// Run a catalog tool while honoring request cancellation.
pub async fn call_authorized_tool(
    session: &mut Session,
    name: &str,
    input: Value,
    cancel: &CancellationToken,
) -> Result<CallToolResult, CallOutcome> {
    tokio::select! {
        () = cancel.cancelled() => Err(CallOutcome::Cancelled),
        result = session.call_tool(name, input) => match result {
            Ok(execution) => Ok(success_result(execution.value)),
            Err(error) => Ok(cli_error_to_tool_result(&error)),
        }
    }
}

#[derive(Debug)]
pub enum CallOutcome {
    Cancelled,
}

/// Build a human-readable text block for hosts that ignore structuredContent.
#[allow(dead_code)]
pub fn text_block(text: impl Into<String>) -> ContentBlock {
    ContentBlock::text(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use junban_server::PrincipalKindDto;
    use serde_json::json;

    fn caps(scopes: &[AutomationScope]) -> PrincipalCapabilities {
        PrincipalCapabilities {
            kind: PrincipalKindDto::Automation,
            scopes: scopes.to_vec(),
        }
    }

    #[test]
    fn operator_tools_never_authorize() {
        let operator = catalog()
            .tools
            .iter()
            .find(|tool| tool.access == ToolAccess::OperatorOnly)
            .expect("operator tool");
        let full = PrincipalCapabilities {
            kind: PrincipalKindDto::Operator,
            scopes: vec![
                AutomationScope::Read,
                AutomationScope::Write,
                AutomationScope::Data,
            ],
        };
        assert!(!tool_is_authorized(operator, &full));
        assert!(!tool_is_authorized(
            operator,
            &caps(&[AutomationScope::Read])
        ));
    }

    #[test]
    fn scope_filtering_is_exact() {
        let read_tools = authorized_tools(&caps(&[AutomationScope::Read]));
        assert!(!read_tools.is_empty());
        assert!(
            read_tools
                .iter()
                .all(|tool| tool.access == ToolAccess::Read)
        );
        let write_tools = authorized_tools(&caps(&[AutomationScope::Write]));
        assert!(
            write_tools
                .iter()
                .all(|tool| tool.access == ToolAccess::Write)
        );
        assert!(!write_tools.iter().any(|tool| tool.name == "list_tasks"));
        assert!(write_tools.iter().any(|tool| tool.name == "create_task"));
    }

    #[test]
    fn mcp_tool_schema_parity_with_catalog() {
        let tool = catalog().get("create_task").expect("create_task");
        let mcp = to_mcp_tool(tool).expect("mcp tool");
        assert_eq!(mcp.name.as_ref(), "create_task");
        assert_eq!(
            mcp.input_schema.as_ref(),
            tool.input_schema.as_object().unwrap()
        );
        assert_eq!(
            mcp.output_schema.as_ref().unwrap().as_ref(),
            tool.output_schema.as_object().unwrap()
        );
        let annotations = mcp.annotations.as_ref().unwrap();
        assert_eq!(annotations.read_only_hint, Some(false));
        assert_eq!(annotations.destructive_hint, Some(false));
        assert_eq!(annotations.idempotent_hint, Some(false));
        assert_eq!(annotations.open_world_hint, Some(false));
    }

    #[test]
    fn argument_bound_rejects_oversized_payload() {
        let oversized = "x".repeat(MAX_MCP_ARGUMENT_BYTES + 1);
        let mut map = Map::new();
        map.insert("title".into(), json!(oversized));
        let error = decode_arguments(Some(&map)).unwrap_err();
        assert_eq!(error.code(), "arguments_too_large");
    }
}
