//! Application use cases and persistence/event ports for Junban.
//!
//! Transport and SQLite details stay outside this crate. Storage implements
//! [`Repository`] and publishes durable commits independently of request completion.

mod ai;
mod artifact;
mod error;
mod event;
mod plugin;
mod plugin_delivery;
mod plugin_event;
mod plugin_query;
mod plugin_resync;
mod ports;
mod requests;
mod service;

pub use ai::{
    AiApprovalSnapshot, AiApprovalWrite, AiChatSetup, AiChatTurnMode, AiConfigSnapshot,
    AiCredentialBindResult, AiCredentialBindingTarget, AiMemoryCursor, AiMemoryListPage,
    AiMessageListPage, AiResourceMutation, AiResponseSnapshot, AiSecretBytes, AiSessionCursor,
    AiSessionListPage, BindAiCredentialRequest, CancelAiResponseRequest, ClearAiCredentialRequest,
    ClearAiSessionRequest, CreateAiMemoryRequest, CreateAiSessionRequest, DeleteAiMemoryRequest,
    DeleteAiSessionRequest, FinishAiResponseRequest, LinkAiSessionMemoryRequest,
    ListAiMemoriesRequest, ListAiMessagesRequest, ListAiSessionsRequest, PreparedAiResponse,
    ProposeAiApprovalRequest, RenameAiSessionRequest, ReserveDailyAiResponseRequest,
    RewriteAiResponseRequest, SelectAiMemoriesRequest, SetAiApprovalStatusRequest,
    UpdateAiMemoryRequest, UpsertAiMessageRequest, UpsertAiRunStateRequest,
};
pub use artifact::StagedFile;
pub use error::{AppError, RepositoryError};
pub use event::{
    AffectedIds, CommittedEvent, CommittedMutation, EVENT_CATCHUP_MAX_BYTES,
    EVENT_CATCHUP_MAX_COUNT, EVENT_RETAIN_MAX_BYTES, EVENT_RETAIN_MAX_COUNT, EventCatchUp,
    EventType, ResourceRef, ResourceSnapshot, ResourceType, ResyncScope,
};
pub use plugin::*;
pub use plugin_delivery::*;
pub use plugin_event::*;
pub use plugin_query::*;
pub use plugin_resync::*;
pub use ports::{Repository, RepositoryFuture, ReservedRestore, SupportCounts, SyncState};
pub use requests::{
    ACTIVITY_PAGE_DEFAULT, ACTIVITY_PAGE_MAX, AnalysisTaskScope, AppSettings, BulkAction,
    BulkSchedule, BulkTagChange, CalendarTasksPage, CaptureDefaults, CatalogSnapshot,
    ClaimRemindersRequest, CollectedTasks, CommentPatch, DailyPlanPage, DismissReminder,
    DopamineMenuPage, EatTheFrogPage, EndOfDayPage, ExportFormat, ImportApplyRequest,
    ImportPreviewRequest, MarkOwnerLostReminders, MoveTarget, NudgesPage, OrderAnchor,
    ProjectDraft, ProjectListPage, ProjectPatch, ProjectProgress, ReminderLeaseRequest,
    ReorderScope, ReplanPastBlocksAction, ReplanPastBlocksPreview, RescheduleReminder,
    SavedFilterDraft, SavedFilterPatch, SectionDraft, SectionPatch, SettingsPatch,
    SettleReminderDelivered, SettleReminderFailed, StatsPage, TagDraft, TagListPage, TagPatch,
    TaskJarPage, TaskListAsOf, TaskListPage, TaskPatch, TemplateApply, TemplateDraft,
    TemplatePatch, TemporalContext, TemporalSettings, TimeBlockPatch, TimeBlockRangePatch,
    TimeSlotPatch, TimeblockingOwnerCursor, TimeblockingRangePage, TimeblockingRangeQuery,
    TransferApply, TransferFormat, TransferPreview, WeeklyReviewPage,
};
pub use service::{EventSink, JunbanService};
