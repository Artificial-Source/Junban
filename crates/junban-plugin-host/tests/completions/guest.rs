//! Guest for the signed completion report integration test. Build with the Rust starter lock.
wit_bindgen::generate!({
    path: "wit",
    inline: "package example:probe; world daily-report { include junban:plugin/plugin@0.1.0; import junban:plugin/host-completions@0.1.0; }",
    world: "example:probe/daily-report",
    generate_all,
});

use exports::junban::plugin::guest::Guest;
use junban::plugin::{completion_types::CompletionWindow, host_completions, types::*};

struct Probe;

fn unsupported() -> PluginError {
    PluginError {
        code: ErrorCode::NotFound,
        field: None,
        message: "No such contribution".into(),
    }
}

impl Guest for Probe {
    fn activate(_: InvocationContext) -> Result<(), PluginError> {
        Ok(())
    }
    fn deactivate(_: InvocationContext) -> Result<(), PluginError> {
        Ok(())
    }
    fn invoke_command(_: InvocationContext, _: CommandCall) -> Result<PluginOutcome, PluginError> {
        Err(unsupported())
    }
    fn handle_event(_: InvocationContext, _: EventEnvelope) -> Result<PluginOutcome, PluginError> {
        Err(unsupported())
    }
    fn handle_surface_action(
        _: InvocationContext,
        _: SurfaceAction,
    ) -> Result<PluginOutcome, PluginError> {
        Err(unsupported())
    }
    fn call_service(_: InvocationContext, _: ServiceCall) -> Result<ServiceData, PluginError> {
        Err(unsupported())
    }
    fn validate_settings(
        _: InvocationContext,
        _: SettingValues,
    ) -> Result<Vec<ValidationIssue>, PluginError> {
        Ok(Vec::new())
    }

    fn render_surface(
        _: InvocationContext,
        request: SurfaceRequest,
    ) -> Result<Surface, PluginError> {
        let window = CompletionWindow {
            from: "2026-03-06".into(),
            before: "2026-03-11".into(),
        };
        let summary =
            host_completions::count_completed(Some(&window)).map_err(|error| PluginError {
                code: error.code,
                field: error.field,
                message: error.message,
            })?;
        let text = format!(
            "{}..{}: {} {:?}",
            summary.from, summary.before, summary.count, summary.daily
        );
        Ok(Surface {
            surface_id: request.surface_id,
            root_index: 0,
            nodes: vec![UiNode {
                id: "report".into(),
                parent_index: None,
                content: UiContent::Text(TextProps {
                    text,
                    tone: UiTone::Neutral,
                    size: UiSize::Medium,
                }),
            }],
        })
    }

    fn resync(_: InvocationContext, page: ResyncPage) -> Result<ResyncPageOutcome, PluginError> {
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
}

export!(Probe);
