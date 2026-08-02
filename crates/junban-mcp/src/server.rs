//! Persistent stdio MCP adapter over the shared CLI session and catalog.

use std::path::PathBuf;
use std::sync::Arc;

use junban_cli::{CliError, PrincipalCapabilities, Session, TargetOptions, catalog};
use rmcp::{
    ErrorData as McpError, RoleServer, ServerHandler, ServiceExt,
    model::{
        CallToolRequestParams, CallToolResponse, GetPromptRequestParams, GetPromptResponse,
        GetPromptResult, ListPromptsResult, ListResourceTemplatesResult, ListResourcesResult,
        ListToolsResult, PaginatedRequestParams, ProgressNotificationParam,
        ReadResourceRequestParams, ReadResourceResponse, ReadResourceResult, Resource,
        ResourceContents, ResourceTemplate, ServerCapabilities, ServerInfo,
    },
    service::RequestContext,
    transport::stdio,
};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;
use tracing::warn;

use crate::prompts::{self, PromptKind};
use crate::resources::{self, ResourceUriError};
use crate::tools::{
    CallOutcome, authorized_tools, call_authorized_tool, decode_arguments, is_staged_data_tool,
    to_mcp_tool, tool_is_authorized,
};

/// Testable MCP handler bound to one CLI session.
#[derive(Clone)]
pub struct JunbanMcpServer {
    session: Arc<Mutex<Option<Session>>>,
    /// Profile directory retained for diagnostics only; never logged with secrets.
    #[allow(dead_code)]
    profile_dir: PathBuf,
}

impl JunbanMcpServer {
    pub fn new(session: Session, profile_dir: PathBuf) -> Self {
        Self {
            session: Arc::new(Mutex::new(Some(session))),
            profile_dir,
        }
    }

    async fn current_capabilities(&self) -> Result<PrincipalCapabilities, CliError> {
        let mut guard = self.session.lock().await;
        let session = guard.as_mut().ok_or_else(|| {
            CliError::runtime("mcp_session_closed", "MCP session has already shut down")
        })?;
        session.principal_capabilities().await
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
                .enable_prompts()
                .build(),
        )
        .with_instructions(
            "Junban MCP server. Tools, resources, and prompts are filtered by the live principal scopes from the server. Prefer resources for reads, exact UUIDs for mutations, and never request or echo bearer tokens.",
        )
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, McpError> {
        let capabilities = self
            .current_capabilities()
            .await
            .map_err(cli_error_to_mcp_error)?;
        let mut tools = Vec::new();
        for tool in authorized_tools(&capabilities) {
            tools.push(
                to_mcp_tool(tool).map_err(|message| McpError::internal_error(message, None))?,
            );
        }
        Ok(ListToolsResult::with_all_items(tools))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, McpError> {
        let name = request.name.as_ref();
        let tool = catalog()
            .get(name)
            .ok_or_else(|| McpError::invalid_params(format!("unknown tool '{name}'"), None))?;

        let capabilities = self
            .current_capabilities()
            .await
            .map_err(cli_error_to_mcp_error)?;
        if !tool_is_authorized(tool, &capabilities) {
            // Do not distinguish operator-only / out-of-scope / unknown names.
            return Err(McpError::invalid_params(
                format!("unknown tool '{name}'"),
                None,
            ));
        }

        let input = decode_arguments(request.arguments.as_ref())
            .map_err(|error| McpError::invalid_params(error.to_string(), None))?;

        let progress_token = context.meta.get_progress_token();
        if is_staged_data_tool(name)
            && let Some(token) = progress_token.clone()
        {
            let _ = context
                .peer
                .notify_progress(
                    ProgressNotificationParam::new(token, 0.0)
                        .with_total(1.0)
                        .with_message(format!("starting {name}")),
                )
                .await;
        }

        let cancel = context.ct.clone();
        let result = {
            let mut guard = self.session.lock().await;
            let session = guard.as_mut().ok_or_else(|| {
                McpError::internal_error("MCP session has already shut down", None)
            })?;
            match call_authorized_tool(session, name, input, &cancel).await {
                Ok(result) => result,
                Err(CallOutcome::Cancelled) => {
                    return Err(McpError::internal_error("request cancelled", None));
                }
            }
        };

        if is_staged_data_tool(name)
            && result.is_error != Some(true)
            && let Some(token) = progress_token
        {
            let _ = context
                .peer
                .notify_progress(
                    ProgressNotificationParam::new(token, 1.0)
                        .with_total(1.0)
                        .with_message(format!("completed {name}")),
                )
                .await;
        }

        Ok(result.into())
    }

    async fn list_resources(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListResourcesResult, McpError> {
        let capabilities = self
            .current_capabilities()
            .await
            .map_err(cli_error_to_mcp_error)?;
        if !capabilities.has_read() {
            return Ok(ListResourcesResult::with_all_items(vec![]));
        }
        let resources = resources::STATIC_RESOURCES
            .iter()
            .map(|(uri, description)| {
                Resource::new(*uri, *description)
                    .with_description(*description)
                    .with_mime_type("application/json")
            })
            .collect();
        Ok(ListResourcesResult::with_all_items(resources))
    }

    async fn list_resource_templates(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListResourceTemplatesResult, McpError> {
        let capabilities = self
            .current_capabilities()
            .await
            .map_err(cli_error_to_mcp_error)?;
        if !capabilities.has_read() {
            return Ok(ListResourceTemplatesResult::with_all_items(vec![]));
        }
        let templates = resources::RESOURCE_TEMPLATES
            .iter()
            .map(|(uri, name, description)| {
                ResourceTemplate::new(*uri, *name)
                    .with_description(*description)
                    .with_mime_type("application/json")
            })
            .collect();
        Ok(ListResourceTemplatesResult::with_all_items(templates))
    }

    async fn read_resource(
        &self,
        request: ReadResourceRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<ReadResourceResponse, McpError> {
        let capabilities = self
            .current_capabilities()
            .await
            .map_err(cli_error_to_mcp_error)?;
        if !capabilities.has_read() {
            return Err(McpError::invalid_params(
                "read scope is required for resources",
                None,
            ));
        }

        let target = match resources::parse_resource_uri(&request.uri) {
            Ok(target) => target,
            Err(ResourceUriError::Invalid) => {
                return Err(McpError::invalid_params(
                    format!("invalid resource URI '{}'", request.uri),
                    None,
                ));
            }
        };

        let uri = request.uri.clone();
        let cancel = context.ct.clone();
        let body = {
            let mut guard = self.session.lock().await;
            let session = guard.as_mut().ok_or_else(|| {
                McpError::internal_error("MCP session has already shut down", None)
            })?;
            tokio::select! {
                () = cancel.cancelled() => {
                    return Err(McpError::internal_error("request cancelled", None));
                }
                result = resources::read_resource(session, target) => {
                    match result {
                        Ok(value) => resources::encode_resource_bytes(&value)
                            .map_err(cli_error_to_mcp_error)?,
                        Err(error) if error.code() == "not_found" => {
                            return Err(McpError::resource_not_found(
                                error.to_string(),
                                None,
                            ));
                        }
                        Err(error) => {
                            // Tool/HTTP failures become resource errors without leaking secrets.
                            return Err(cli_error_to_mcp_error(error));
                        }
                    }
                }
            }
        };

        Ok(ReadResourceResult::new(vec![
            ResourceContents::text(body, uri).with_mime_type("application/json"),
        ])
        .into())
    }

    async fn list_prompts(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListPromptsResult, McpError> {
        let capabilities = self
            .current_capabilities()
            .await
            .map_err(cli_error_to_mcp_error)?;
        Ok(ListPromptsResult::with_all_items(
            prompts::list_prompt_defs(&capabilities),
        ))
    }

    async fn get_prompt(
        &self,
        request: GetPromptRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<GetPromptResponse, McpError> {
        let kind = PromptKind::from_name(&request.name).ok_or_else(|| {
            McpError::invalid_params(format!("unknown prompt '{}'", request.name), None)
        })?;
        let capabilities = self
            .current_capabilities()
            .await
            .map_err(cli_error_to_mcp_error)?;
        if !kind.is_authorized(&capabilities) {
            return Err(McpError::invalid_params(
                format!("unknown prompt '{}'", request.name),
                None,
            ));
        }

        let args = prompts::parse_prompt_arguments(kind, request.arguments.as_ref())
            .map_err(|error| McpError::invalid_params(error.to_string(), None))?;

        let cancel = context.ct.clone();
        let messages = {
            let mut guard = self.session.lock().await;
            let session = guard.as_mut().ok_or_else(|| {
                McpError::internal_error("MCP session has already shut down", None)
            })?;
            tokio::select! {
                () = cancel.cancelled() => {
                    return Err(McpError::internal_error("request cancelled", None));
                }
                result = prompts::build_prompt(session, kind, args) => {
                    result.map_err(cli_error_to_mcp_error)?
                }
            }
        };

        Ok(GetPromptResult::new(messages)
            .with_description(kind.description())
            .into())
    }
}

fn cli_error_to_mcp_error(error: CliError) -> McpError {
    // Never put raw tokens into protocol errors; CliError messages are already secret-safe.
    match error {
        CliError::Auth { .. } => McpError::invalid_request(error.to_string(), None),
        CliError::Usage { .. } => McpError::invalid_params(error.to_string(), None),
        CliError::Busy { .. } | CliError::Runtime { .. } => {
            McpError::internal_error(error.to_string(), None)
        }
    }
}

/// Connect a session and serve MCP on stdio until EOF or signal cancellation.
pub async fn serve_stdio(options: TargetOptions) -> Result<(), Box<dyn std::error::Error>> {
    let profile_dir = options.profile_dir.clone();
    let session = Session::connect(options).await?;
    let server = JunbanMcpServer::new(session, profile_dir);
    let ct = CancellationToken::new();
    spawn_signal_handler(ct.clone());
    let running = server.clone().serve_with_ct(stdio(), ct).await?;
    let _ = running.waiting().await;
    server.shutdown().await;
    Ok(())
}

fn spawn_signal_handler(ct: CancellationToken) {
    tokio::spawn(async move {
        #[cfg(unix)]
        {
            use tokio::signal::unix::{SignalKind, signal};
            let mut sigterm = match signal(SignalKind::terminate()) {
                Ok(signal) => signal,
                Err(error) => {
                    warn!("failed to install SIGTERM handler: {error}");
                    return;
                }
            };
            let mut sigint = match signal(SignalKind::interrupt()) {
                Ok(signal) => signal,
                Err(error) => {
                    warn!("failed to install SIGINT handler: {error}");
                    return;
                }
            };
            tokio::select! {
                _ = sigterm.recv() => {}
                _ = sigint.recv() => {}
            }
        }
        #[cfg(not(unix))]
        {
            if tokio::signal::ctrl_c().await.is_err() {
                return;
            }
        }
        ct.cancel();
    });
}

// Keep a direct reference so tool-result helpers stay available for unit tests.
#[cfg(test)]
mod tests {
    use super::*;
    use crate::tools::cli_error_to_tool_result;
    use junban_cli::ToolAccess;
    use serde_json::json;

    #[test]
    fn structured_tool_errors_use_cli_json() {
        let error = CliError::auth(
            "authentication_required",
            "a valid bearer token is required",
        );
        let result = cli_error_to_tool_result(&error);
        assert_eq!(result.is_error, Some(true));
        let structured = result.structured_content.unwrap();
        assert_eq!(structured["error"]["code"], "authentication_required");
        assert!(!structured.to_string().contains("Bearer"));
    }

    #[test]
    fn catalog_has_no_operator_tools_in_routine_filter_path() {
        let operator_count = catalog()
            .tools
            .iter()
            .filter(|tool| tool.access == ToolAccess::OperatorOnly)
            .count();
        assert!(operator_count > 0);
        // Smoke: staged data classification stays narrow.
        assert!(is_staged_data_tool("create_backup"));
        assert!(is_staged_data_tool("export_tasks"));
        assert!(!is_staged_data_tool("preview_import"));
        assert!(!is_staged_data_tool("apply_import"));
        assert!(!is_staged_data_tool("create_task"));
        let _ = json!({});
    }
}
