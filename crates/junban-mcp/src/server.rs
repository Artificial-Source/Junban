//! Persistent stdio MCP adapter over the shared CLI session.
//!
//! Wave 0 exposes a temporary read-only `junban_status` tool/resource to prove
//! transport and session wiring. Wave 3 replaces this with the authorized catalog.

use std::path::PathBuf;
use std::sync::Arc;

use junban_cli::{Session, StatusReport, TargetOptions, collect_status};
use rmcp::{
    ErrorData as McpError, RoleServer, ServerHandler, ServiceExt,
    model::{
        CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, JsonObject,
        ListResourcesResult, ListToolsResult, PaginatedRequestParams, ReadResourceRequestParams,
        ReadResourceResponse, ReadResourceResult, Resource, ResourceContents, ServerCapabilities,
        ServerInfo, Tool,
    },
    service::RequestContext,
    transport::stdio,
};
use serde_json::json;
use tokio::sync::Mutex;

/// Temporary Wave 0 status resource URI (replaced by the Wave 3 catalog resources).
pub const STATUS_RESOURCE_URI: &str = "junban://status";
/// Temporary Wave 0 tool name (replaced by the Wave 3 authorized catalog).
pub const STATUS_TOOL_NAME: &str = "junban_status";

/// Testable MCP handler bound to one CLI session.
#[derive(Clone)]
pub struct JunbanMcpServer {
    session: Arc<Mutex<Option<Session>>>,
    profile_dir: PathBuf,
}

impl JunbanMcpServer {
    pub fn new(session: Session, profile_dir: PathBuf) -> Self {
        Self {
            session: Arc::new(Mutex::new(Some(session))),
            profile_dir,
        }
    }

    async fn status_report(&self) -> Result<StatusReport, McpError> {
        let guard = self.session.lock().await;
        let session = guard
            .as_ref()
            .ok_or_else(|| McpError::internal_error("MCP session has already shut down", None))?;
        collect_status(session, &self.profile_dir)
            .await
            .map_err(|error| McpError::internal_error(error.to_string(), None))
    }

    /// Gracefully release a temporary owner when the stdio session ends.
    pub async fn shutdown(self) {
        if let Some(session) = self.session.lock().await.take() {
            session.shutdown().await;
        }
    }
}

impl ServerHandler for JunbanMcpServer {
    fn get_info(&self) -> ServerInfo {
        ServerInfo::new(
            ServerCapabilities::builder()
                .enable_tools()
                .enable_resources()
                .build(),
        )
        .with_instructions(
            "Junban MCP server (Wave 0). Temporary junban_status tool/resource only; Wave 3 replaces this with the authorized catalog.",
        )
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, McpError> {
        Ok(ListToolsResult::with_all_items(vec![Tool::new(
            STATUS_TOOL_NAME,
            "Temporary Wave 0 read-only status probe over the shared Junban session. Replaced by the Wave 3 catalog.",
            schema_for_empty_object(),
        )]))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, McpError> {
        if request.name != STATUS_TOOL_NAME {
            return Err(McpError::invalid_params(
                format!("unknown tool '{}'", request.name),
                None,
            ));
        }
        let report = self.status_report().await?;
        let body = serde_json::to_string(&report)
            .map_err(|error| McpError::internal_error(error.to_string(), None))?;
        Ok(CallToolResult::success(vec![ContentBlock::text(body)]).into())
    }

    async fn list_resources(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListResourcesResult, McpError> {
        Ok(ListResourcesResult::with_all_items(vec![
            Resource::new(STATUS_RESOURCE_URI, "Junban status")
                .with_description(
                    "Temporary Wave 0 read-only status snapshot. Replaced by Wave 3 catalog resources.",
                )
                .with_mime_type("application/json"),
        ]))
    }

    async fn read_resource(
        &self,
        request: ReadResourceRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<ReadResourceResponse, McpError> {
        if request.uri != STATUS_RESOURCE_URI {
            return Err(McpError::resource_not_found(
                format!("unknown resource '{}'", request.uri),
                None,
            ));
        }
        let report = self.status_report().await?;
        let body = serde_json::to_string(&report)
            .map_err(|error| McpError::internal_error(error.to_string(), None))?;
        Ok(ReadResourceResult::new(vec![ResourceContents::text(body, STATUS_RESOURCE_URI)]).into())
    }
}

fn schema_for_empty_object() -> JsonObject {
    let schema = json!({
        "type": "object",
        "properties": {},
        "additionalProperties": false
    });
    schema
        .as_object()
        .expect("static schema is an object")
        .clone()
}

/// Connect a session and serve MCP on stdio until EOF.
pub async fn serve_stdio(options: TargetOptions) -> Result<(), Box<dyn std::error::Error>> {
    let profile_dir = options.profile_dir.clone();
    let session = Session::connect(options).await?;
    let server = JunbanMcpServer::new(session, profile_dir);
    let running = server.clone().serve(stdio()).await?;
    running.waiting().await?;
    server.shutdown().await;
    Ok(())
}
