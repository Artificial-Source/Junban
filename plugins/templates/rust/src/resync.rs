use crate::junban::plugin::types::{
    FinalKvChoice, FinalizedResync, FlushAck, FlushState, ResyncPage, ResyncPageOutcome,
    SnapshotAck,
};

/// Acknowledge resync without replacing KV. Use only when no state is derived from snapshots.
pub(crate) fn leave_kv(page: ResyncPage) -> ResyncPageOutcome {
    match page {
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
    }
}
