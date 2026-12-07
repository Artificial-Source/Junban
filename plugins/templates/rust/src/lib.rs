wit_bindgen::generate!({
    path: "wit",
    world: "starter-panel",
    generate_all,
    generate_unused_types: true,
});

mod resync;
mod tasks;

use exports::junban::plugin::guest::Guest;
use junban::plugin::types::*;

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
        let page = tasks::task_page(&TaskQuery {
            statuses: vec![TaskStatus::Pending],
            ..tasks::task_query(1)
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
        Ok(resync::leave_kv(page))
    }

    fn call_service(
        _context: InvocationContext,
        _call: ServiceCall,
    ) -> Result<ServiceData, PluginError> {
        Err(not_found("service-id", "This plugin declares no services."))
    }
}

export!(Plugin);
