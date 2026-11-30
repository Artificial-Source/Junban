wit_bindgen::generate!({
    path: "wit",
    world: "starter-panel",
    generate_all,
    generate_unused_types: true,
});

use exports::junban::plugin::guest::Guest;
use junban::plugin::{host_tasks, types::*};

const SURFACE: &str = "pending-preview";
struct Plugin;

fn not_found(field: &str, message: &str) -> PluginError {
    PluginError {
        code: ErrorCode::NotFound,
        field: Some(field.into()),
        message: message.into(),
    }
}

impl Guest for Plugin {
    fn activate(_context: InvocationContext) -> Result<(), PluginError> {
        Ok(())
    }

    fn deactivate(_context: InvocationContext) -> Result<(), PluginError> {
        Ok(())
    }

    fn invoke_command(
        _context: InvocationContext,
        _call: CommandCall,
    ) -> Result<PluginOutcome, PluginError> {
        Err(not_found("command-id", "This plugin declares no commands."))
    }

    fn handle_event(
        _context: InvocationContext,
        _event: EventEnvelope,
    ) -> Result<PluginOutcome, PluginError> {
        Ok(PluginOutcome { effect: None })
    }

    fn render_surface(
        _context: InvocationContext,
        request: SurfaceRequest,
    ) -> Result<Surface, PluginError> {
        if request.surface_id != SURFACE {
            return Err(not_found("surface-id", "Unknown surface."));
        }
        let page = host_tasks::query_tasks(&TaskQuery {
            task_id: None,
            project_id: None,
            section_id: None,
            parent_id: None,
            tag_ids: Vec::new(),
            statuses: vec![TaskStatus::Pending],
            priorities: Vec::new(),
            due_from: None,
            due_before: None,
            search: None,
            cursor: None,
            limit: 1,
        })
        .map_err(|error| PluginError {
            code: error.code,
            field: error.field,
            message: error.message,
        })?;
        let text = page
            .items
            .into_iter()
            .next()
            .map_or_else(|| "No pending tasks.".into(), |task| task.title);
        Ok(Surface {
            surface_id: request.surface_id,
            root_index: 0,
            nodes: vec![
                UiNode {
                    id: "root".into(),
                    parent_index: None,
                    content: UiContent::Stack(LayoutProps {
                        gap: 2,
                        align: UiAlign::Stretch,
                    }),
                },
                UiNode {
                    id: "preview".into(),
                    parent_index: Some(0),
                    content: UiContent::Text(TextProps {
                        text,
                        tone: UiTone::Neutral,
                        size: UiSize::Medium,
                    }),
                },
            ],
        })
    }

    fn handle_surface_action(
        _context: InvocationContext,
        _action: SurfaceAction,
    ) -> Result<PluginOutcome, PluginError> {
        Err(not_found("action-id", "This plugin declares no actions."))
    }

    fn validate_settings(
        _context: InvocationContext,
        _values: SettingValues,
    ) -> Result<Vec<ValidationIssue>, PluginError> {
        Ok(Vec::new())
    }

    fn resync(
        _context: InvocationContext,
        page: ResyncPage,
    ) -> Result<ResyncPageOutcome, PluginError> {
        // No snapshot-derived state: acknowledge without replacing isolated KV.
        Ok(match page {
            ResyncPage::Snapshot(page) => ResyncPageOutcome::SnapshotAck(SnapshotAck {
                session_id: page.session_id,
                page_index: page.page_index,
                kind: page.kind,
                segment: None,
            }),
            ResyncPage::FlushStagedKv(page) => ResyncPageOutcome::FlushAck(FlushAck {
                session_id: page.session_id,
                request_index: page.request_index,
                segment: None,
                state: FlushState::Complete,
            }),
            ResyncPage::Finalize(page) => ResyncPageOutcome::Finalized(FinalizedResync {
                session_id: page.session_id,
                choice: FinalKvChoice::LeaveKv,
            }),
        })
    }

    fn call_service(
        _context: InvocationContext,
        _call: ServiceCall,
    ) -> Result<ServiceData, PluginError> {
        Err(not_found("service-id", "This plugin declares no services."))
    }
}

export!(Plugin);
