//! One committed mutation publishes exactly one revisioned event envelope.

use std::collections::HashSet;

use jiff::Timestamp;
use junban_domain::{
    AiApprovalId, AiMemoryId, AiSessionId, Comment, CommentId, MAX_BULK_IDS, MAX_TAGS_PER_TASK,
    OperationId, Project, ProjectId, SavedFilter, SavedFilterId, Section, SectionId, Tag, TagId,
    Task, TaskId, Template, TemplateId, TimeBlock, TimeBlockId, TimeSlot, TimeSlotId,
    UncompleteOutcome,
};
use junban_plugin_sdk::PluginId;
use serde::{Deserialize, Serialize};

use crate::PluginSummary;

const fn is_false(value: &bool) -> bool {
    !*value
}

/// Stable event type strings used in storage, SSE, and receipts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct EventType(String);

macro_rules! event_types {
    ($($name:ident = $value:literal,)+) => {
        impl EventType {
            $(pub const $name: &'static str = $value;)+

            /// Every event type the core emits. The OpenAPI contract publishes this list.
            pub const ALL: &'static [&'static str] = &[$(Self::$name),+];
        }
    };
}

event_types! {
    TASK_CREATED = "task.created",
    TASK_UPDATED = "task.updated",
    TASK_COMPLETED = "task.completed",
    TASK_UNCOMPLETED = "task.uncompleted",
    TASK_CANCELLED = "task.cancelled",
    TASK_REOPENED = "task.reopened",
    TASK_DELETED = "task.deleted",
    TASK_MOVED = "task.moved",
    TASK_REORDERED = "task.reordered",
    TASK_BULK = "task.bulk",
    TASK_RESTORED = "task.restored",
    PROJECT_CREATED = "project.created",
    PROJECT_UPDATED = "project.updated",
    PROJECT_DELETED = "project.deleted",
    SECTION_CREATED = "section.created",
    SECTION_UPDATED = "section.updated",
    SECTION_DELETED = "section.deleted",
    TAG_CREATED = "tag.created",
    TAG_UPDATED = "tag.updated",
    TAG_DELETED = "tag.deleted",
    TEMPLATE_CREATED = "template.created",
    TEMPLATE_UPDATED = "template.updated",
    TEMPLATE_DELETED = "template.deleted",
    TEMPLATE_APPLIED = "template.applied",
    SAVED_FILTER_CREATED = "saved_filter.created",
    SAVED_FILTER_UPDATED = "saved_filter.updated",
    SAVED_FILTER_DELETED = "saved_filter.deleted",
    COMMENT_CREATED = "comment.created",
    COMMENT_UPDATED = "comment.updated",
    COMMENT_DELETED = "comment.deleted",
    RELATION_ADDED = "relation.added",
    RELATION_REMOVED = "relation.removed",
    OPERATION_UNDONE = "operation.undone",
    TIME_BLOCK_CREATED = "time_block.created",
    TIME_BLOCK_UPDATED = "time_block.updated",
    TIME_BLOCK_DELETED = "time_block.deleted",
    TIME_BLOCK_REPLANNED = "time_block.replanned",
    TIME_SLOT_CREATED = "time_slot.created",
    TIME_SLOT_UPDATED = "time_slot.updated",
    TIME_SLOT_DELETED = "time_slot.deleted",
    TIME_SLOT_MEMBERSHIP_UPDATED = "time_slot.membership_updated",
    SETTINGS_UPDATED = "settings.updated",
    IMPORT_APPLIED = "import.applied",
    AI_SESSION_CHANGED = "ai.session.changed",
    AI_SESSION_DELETED = "ai.session.deleted",
    AI_MEMORY_CHANGED = "ai.memory.changed",
    AI_MEMORY_DELETED = "ai.memory.deleted",
    AI_APPROVAL_CHANGED = "ai.approval.changed",
    PLUGIN_INSTALLED = "plugin.installed",
    PLUGIN_REPLACED = "plugin.replaced",
    PLUGIN_UNINSTALLED = "plugin.uninstalled",
    PLUGIN_ENABLED = "plugin.enabled",
    PLUGIN_DISABLED = "plugin.disabled",
    PLUGIN_RETRY_REQUESTED = "plugin.retry_requested",
    PLUGIN_PUBLISHER_TRUSTED = "plugin.publisher_trusted",
    PLUGIN_PUBLISHER_REVOKED = "plugin.publisher_revoked",
    PLUGIN_COMMUNITY_POLICY_UPDATED = "plugin.community_policy_updated",
    PLUGIN_GRANTS_REPLACED = "plugin.grants_replaced",
    PLUGIN_GRANTS_REVOKED = "plugin.grants_revoked",
    PLUGIN_SETTING_UPDATED = "plugin.setting_updated",
    PLUGIN_SETTING_DELETED = "plugin.setting_deleted",
    PLUGIN_HEALTH_CHANGED = "plugin.health_changed",
    // Stream-only marker: the client must refetch everything its views show.
    SYNC_RESYNC_REQUIRED = "sync.resync_required",
}

impl EventType {
    #[must_use]
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }

    #[must_use]
    pub fn into_string(self) -> String {
        self.0
    }
}

impl From<&'static str> for EventType {
    fn from(value: &'static str) -> Self {
        Self::new(value)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResourceType {
    Task,
    Project,
    Section,
    Tag,
    Template,
    SavedFilter,
    Comment,
    Relation,
    Operation,
    TimeBlock,
    TimeSlot,
    Settings,
    AiSession,
    AiMemory,
    AiApproval,
    Plugin,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResourceRef {
    pub resource_type: ResourceType,
    pub id: String,
}

impl ResourceRef {
    #[must_use]
    pub fn task(id: TaskId) -> Self {
        Self {
            resource_type: ResourceType::Task,
            id: id.to_string(),
        }
    }

    #[must_use]
    pub fn project(id: ProjectId) -> Self {
        Self {
            resource_type: ResourceType::Project,
            id: id.to_string(),
        }
    }

    #[must_use]
    pub fn section(id: SectionId) -> Self {
        Self {
            resource_type: ResourceType::Section,
            id: id.to_string(),
        }
    }

    #[must_use]
    pub fn tag(id: TagId) -> Self {
        Self {
            resource_type: ResourceType::Tag,
            id: id.to_string(),
        }
    }

    #[must_use]
    pub fn template(id: TemplateId) -> Self {
        Self {
            resource_type: ResourceType::Template,
            id: id.to_string(),
        }
    }

    #[must_use]
    pub fn saved_filter(id: SavedFilterId) -> Self {
        Self {
            resource_type: ResourceType::SavedFilter,
            id: id.to_string(),
        }
    }

    #[must_use]
    pub fn comment(id: CommentId) -> Self {
        Self {
            resource_type: ResourceType::Comment,
            id: id.to_string(),
        }
    }

    #[must_use]
    pub fn operation(id: OperationId) -> Self {
        Self {
            resource_type: ResourceType::Operation,
            id: id.to_string(),
        }
    }

    #[must_use]
    pub fn time_block(id: TimeBlockId) -> Self {
        Self {
            resource_type: ResourceType::TimeBlock,
            id: id.to_string(),
        }
    }

    #[must_use]
    pub fn time_slot(id: TimeSlotId) -> Self {
        Self {
            resource_type: ResourceType::TimeSlot,
            id: id.to_string(),
        }
    }

    #[must_use]
    pub fn settings() -> Self {
        Self {
            resource_type: ResourceType::Settings,
            id: "settings".to_owned(),
        }
    }

    #[must_use]
    pub fn ai_session(id: AiSessionId) -> Self {
        Self {
            resource_type: ResourceType::AiSession,
            id: id.to_string(),
        }
    }

    #[must_use]
    pub fn ai_memory(id: AiMemoryId) -> Self {
        Self {
            resource_type: ResourceType::AiMemory,
            id: id.to_string(),
        }
    }

    #[must_use]
    pub fn ai_approval(id: AiApprovalId) -> Self {
        Self {
            resource_type: ResourceType::AiApproval,
            id: id.to_string(),
        }
    }

    #[must_use]
    pub fn plugin(id: &PluginId) -> Self {
        Self {
            resource_type: ResourceType::Plugin,
            id: id.to_string(),
        }
    }
}

/// At most one tagged resource snapshot is attached to a single-resource event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "resource_type", rename_all = "snake_case")]
pub enum ResourceSnapshot {
    Task { task: Task },
    Project { project: Project },
    Section { section: Section },
    Tag { tag: Tag },
    Template { template: Template },
    SavedFilter { saved_filter: SavedFilter },
    Comment { comment: Comment },
    TimeBlock { time_block: TimeBlock },
    TimeSlot { time_slot: TimeSlot },
    Plugin { plugin: PluginSummary },
}

impl ResourceSnapshot {
    #[must_use]
    pub fn task(task: Task) -> Self {
        Self::Task { task }
    }

    #[must_use]
    pub fn as_task(&self) -> Option<&Task> {
        match self {
            Self::Task { task } => Some(task),
            _ => None,
        }
    }

    #[must_use]
    pub fn time_block(time_block: TimeBlock) -> Self {
        Self::TimeBlock { time_block }
    }

    #[must_use]
    pub fn time_slot(time_slot: TimeSlot) -> Self {
        Self::TimeSlot { time_slot }
    }

    #[must_use]
    pub fn as_time_block(&self) -> Option<&TimeBlock> {
        match self {
            Self::TimeBlock { time_block } => Some(time_block),
            _ => None,
        }
    }

    #[must_use]
    pub fn as_time_slot(&self) -> Option<&TimeSlot> {
        match self {
            Self::TimeSlot { time_slot } => Some(time_slot),
            _ => None,
        }
    }

    #[must_use]
    pub fn plugin(plugin: PluginSummary) -> Self {
        Self::Plugin { plugin }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AffectedIds {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub task_ids: Vec<TaskId>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub project_ids: Vec<ProjectId>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub section_ids: Vec<SectionId>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tag_ids: Vec<TagId>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub template_ids: Vec<TemplateId>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub saved_filter_ids: Vec<SavedFilterId>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub comment_ids: Vec<CommentId>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub time_block_ids: Vec<TimeBlockId>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub time_slot_ids: Vec<TimeSlotId>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub plugin_ids: Vec<PluginId>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResyncScope {
    /// Clients should re-query task lists rather than apply task arrays.
    pub tasks: bool,
    /// Clients should reload the organization catalog snapshot.
    pub catalog: bool,
    /// Clients should reload the settings aggregate.
    #[serde(default)]
    pub settings: bool,
    /// Clients should reload the installed plugin profile.
    #[serde(default, skip_serializing_if = "is_false")]
    pub plugins: bool,
}

impl ResyncScope {
    pub const NONE: Self = Self {
        tasks: false,
        catalog: false,
        settings: false,
        plugins: false,
    };
    pub const TASKS: Self = Self {
        tasks: true,
        catalog: false,
        settings: false,
        plugins: false,
    };
    pub const CATALOG: Self = Self {
        tasks: false,
        catalog: true,
        settings: false,
        plugins: false,
    };
    pub const SETTINGS: Self = Self {
        tasks: false,
        catalog: false,
        settings: true,
        plugins: false,
    };
    pub const PLUGINS: Self = Self {
        tasks: false,
        catalog: false,
        settings: false,
        plugins: true,
    };
    pub const BOTH: Self = Self {
        tasks: true,
        catalog: true,
        settings: false,
        plugins: false,
    };
}

/// One global revision = one durable event = one post-commit publication.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CommittedEvent {
    pub revision: u64,
    pub operation_id: OperationId,
    pub event_type: EventType,
    pub occurred_at: Timestamp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub primary: Option<ResourceRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snapshot: Option<ResourceSnapshot>,
    #[serde(default)]
    pub affected: AffectedIds,
    pub resync: ResyncScope,
}

impl CommittedEvent {
    /// Identify the old import form for compatibility. Persisted rows must also be
    /// corroborated by durable activity; this predicate does not establish provenance.
    #[must_use]
    pub fn has_legacy_import_tag_history_shape(&self) -> bool {
        let ids = &self.affected;
        // Old name mappings could create an orphaned tag, so the number of
        // created tags cannot be inferred from the final memberships of each task.
        if !(MAX_BULK_IDS + 1..=MAX_BULK_IDS * MAX_TAGS_PER_TASK).contains(&ids.tag_ids.len())
            || !(1..=MAX_BULK_IDS).contains(&ids.task_ids.len())
            || self.resync != ResyncScope::BOTH
            || self.snapshot.is_some()
            || !ids.section_ids.is_empty()
            || !ids.template_ids.is_empty()
            || !ids.saved_filter_ids.is_empty()
            || !ids.comment_ids.is_empty()
            || !ids.plugin_ids.is_empty()
        {
            return false;
        }
        let matches_kind = match (self.event_type.as_str(), self.primary.as_ref()) {
            (EventType::IMPORT_APPLIED, None) => {
                ids.time_block_ids.is_empty() && ids.time_slot_ids.is_empty()
            }
            (EventType::OPERATION_UNDONE, Some(primary)) => {
                primary.resource_type == ResourceType::Operation
                    && OperationId::parse(&primary.id)
                        .is_ok_and(|id| id.to_string() == primary.id && id != self.operation_id)
            }
            _ => false,
        };
        matches_kind
            && ids.tag_ids.iter().copied().collect::<HashSet<_>>().len() == ids.tag_ids.len()
    }
}

/// Mutation response carries the single committed event envelope.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommittedMutation {
    pub event: CommittedEvent,
    /// Present for ordinary uncomplete; retained in receipt material for exact retry.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uncomplete_outcome: Option<UncompleteOutcome>,
    /// True only for a freshly committed mutation. Receipt replays stay false and
    /// are never serialized, so HTTP bodies remain byte-identical across retries.
    #[serde(skip, default)]
    pub newly_committed: bool,
}

impl PartialEq for CommittedMutation {
    fn eq(&self, other: &Self) -> bool {
        // Publication bookkeeping is not part of the durable mutation identity.
        self.event == other.event && self.uncomplete_outcome == other.uncomplete_outcome
    }
}

impl Eq for CommittedMutation {}

impl CommittedMutation {
    #[must_use]
    pub fn task(&self) -> Option<&Task> {
        self.event
            .snapshot
            .as_ref()
            .and_then(ResourceSnapshot::as_task)
    }

    #[must_use]
    pub fn time_block(&self) -> Option<&TimeBlock> {
        self.event
            .snapshot
            .as_ref()
            .and_then(ResourceSnapshot::as_time_block)
    }

    #[must_use]
    pub fn time_slot(&self) -> Option<&TimeSlot> {
        self.event
            .snapshot
            .as_ref()
            .and_then(ResourceSnapshot::as_time_slot)
    }
}

/// Maximum events returned by one catch-up page.
pub const EVENT_CATCHUP_MAX_COUNT: usize = 100;
/// Maximum serialized event JSON bytes returned by one catch-up page.
pub const EVENT_CATCHUP_MAX_BYTES: usize = 2 * 1024 * 1024;
/// Maximum durable events retained after post-commit pruning.
pub const EVENT_RETAIN_MAX_COUNT: usize = 2048;
/// Maximum total durable event JSON retained after post-commit pruning.
pub const EVENT_RETAIN_MAX_BYTES: usize = 64 * 1024 * 1024;

/// Bounded durable event catch-up. Never scans or returns unbounded history.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EventCatchUp {
    /// Page of events after the requested revision.
    Page {
        events: Vec<CommittedEvent>,
        has_more: bool,
        latest_revision: u64,
    },
    /// Client cursor predates retained history; full resync is required.
    ResyncRequired { latest_revision: u64 },
}
