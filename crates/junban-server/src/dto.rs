//! Explicit transport DTOs. Domain and repository types are never leaked by accident.

use jiff::{Timestamp, civil::Date, civil::Time};
use junban_app::{
    AffectedIds, BulkAction, BulkSchedule, BulkTagChange, CatalogSnapshot, CommittedEvent,
    CommittedMutation, MoveTarget, OrderAnchor, ProjectDraft, ProjectPatch, ReorderScope,
    ResourceRef, ResourceSnapshot, ResourceType, ResyncScope, SavedFilterDraft, SavedFilterPatch,
    SectionDraft, SectionPatch, SettingsPatch, TagDraft, TagPatch, TaskListPage, TaskPatch,
    TemplateApply, TemplateDraft, TemplatePatch, TimeBlockPatch, TimeBlockRangePatch,
    TimeSlotPatch,
};
use junban_domain::{
    ActualMinutes, AppSettings, AppearanceSettings, CalendarDefault, CivilTimeRange, Comment,
    CompletionTimeBucket, CompletionTimeBuckets, DailyStatBucket, DateFormat, DateTimeSettings,
    Density, DreadLevel, EntityName, EstimatedMinutes, FeatureSettings, FilterQuery, FontFamily,
    FontSize, HexColor, IconText, ImportDraft, KeyboardShortcut, LocalDueTime, MarkdownText,
    NeglectedProjectFact, NeglectedProjectReason, NotificationSettings, NudgeFacts, NudgeRuleFacts,
    NudgeRuleKind, NudgeRuleSettings, PlanningSettings, Priority, Project, ProjectId, ProjectView,
    QuickEntry, RecurrenceRule, RelationKind, ReminderChannelSet, SavedFilter, Section, SectionId,
    SortOrder, StatsSummary, Tag, TagId, TagName, Task, TaskActivity, TaskActivityAction,
    TaskDefaults, TaskDraft, TaskId, TaskQuery, TaskRelation, TaskSort, TaskStatus, TaskTitle,
    TaskViewPreset, Template, TemplateId, TextImportDraft, Theme, TimeBlock, TimeBlockDraft,
    TimeFormat, TimeSlot, TimeSlotDraft, TimeSlotId, TimeZoneName, TransferApply, TransferFormat,
    TransferPreview, TransferWarning, UncompleteOutcome, ValidationError, WeekStart,
    WeeklyDayStats, WeeklyReviewSummary, WeeklySuggestion, WorkHours,
};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};

use crate::RequestId;
use crate::cursor::encode_task_cursor;

const fn is_false(value: &bool) -> bool {
    !*value
}
use crate::error::{ApiError, validation_error};

// ── shared primitives ──────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatusDto {
    Pending,
    Completed,
    Cancelled,
}

impl From<TaskStatus> for TaskStatusDto {
    fn from(value: TaskStatus) -> Self {
        match value {
            TaskStatus::Pending => Self::Pending,
            TaskStatus::Completed => Self::Completed,
            TaskStatus::Cancelled => Self::Cancelled,
        }
    }
}

impl From<TaskStatusDto> for TaskStatus {
    fn from(value: TaskStatusDto) -> Self {
        match value {
            TaskStatusDto::Pending => Self::Pending,
            TaskStatusDto::Completed => Self::Completed,
            TaskStatusDto::Cancelled => Self::Cancelled,
        }
    }
}

/// How an ordinary uncomplete handled recurring work.
#[derive(Debug, Clone, Copy, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum UncompleteOutcomeDto {
    Exact,
    SourceOnly,
}

impl From<UncompleteOutcome> for UncompleteOutcomeDto {
    fn from(value: UncompleteOutcome) -> Self {
        match value {
            UncompleteOutcome::Exact => Self::Exact,
            UncompleteOutcome::SourceOnly => Self::SourceOnly,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum TaskSortDto {
    SortOrderAsc,
    CreatedAsc,
    CreatedDesc,
    UpdatedDesc,
    DueAsc,
    DueDesc,
    PriorityAsc,
    TitleAsc,
}

impl From<TaskSortDto> for TaskSort {
    fn from(value: TaskSortDto) -> Self {
        match value {
            TaskSortDto::SortOrderAsc => Self::SortOrderAsc,
            TaskSortDto::CreatedAsc => Self::CreatedAsc,
            TaskSortDto::CreatedDesc => Self::CreatedDesc,
            TaskSortDto::UpdatedDesc => Self::UpdatedDesc,
            TaskSortDto::DueAsc => Self::DueAsc,
            TaskSortDto::DueDesc => Self::DueDesc,
            TaskSortDto::PriorityAsc => Self::PriorityAsc,
            TaskSortDto::TitleAsc => Self::TitleAsc,
        }
    }
}

impl From<TaskSort> for TaskSortDto {
    fn from(value: TaskSort) -> Self {
        match value {
            TaskSort::SortOrderAsc => Self::SortOrderAsc,
            TaskSort::CreatedAsc => Self::CreatedAsc,
            TaskSort::CreatedDesc => Self::CreatedDesc,
            TaskSort::UpdatedDesc => Self::UpdatedDesc,
            TaskSort::DueAsc => Self::DueAsc,
            TaskSort::DueDesc => Self::DueDesc,
            TaskSort::PriorityAsc => Self::PriorityAsc,
            TaskSort::TitleAsc => Self::TitleAsc,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum TaskViewPresetDto {
    Inbox,
    Today,
    Upcoming,
    Someday,
    Completed,
    Cancelled,
    Project,
}

impl From<TaskViewPresetDto> for TaskViewPreset {
    fn from(value: TaskViewPresetDto) -> Self {
        match value {
            TaskViewPresetDto::Inbox => Self::Inbox,
            TaskViewPresetDto::Today => Self::Today,
            TaskViewPresetDto::Upcoming => Self::Upcoming,
            TaskViewPresetDto::Someday => Self::Someday,
            TaskViewPresetDto::Completed => Self::Completed,
            TaskViewPresetDto::Cancelled => Self::Cancelled,
            TaskViewPresetDto::Project => Self::Project,
        }
    }
}

impl From<TaskViewPreset> for TaskViewPresetDto {
    fn from(value: TaskViewPreset) -> Self {
        match value {
            TaskViewPreset::Inbox => Self::Inbox,
            TaskViewPreset::Today => Self::Today,
            TaskViewPreset::Upcoming => Self::Upcoming,
            TaskViewPreset::Someday => Self::Someday,
            TaskViewPreset::Completed => Self::Completed,
            TaskViewPreset::Cancelled => Self::Cancelled,
            TaskViewPreset::Project => Self::Project,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectViewDto {
    List,
    Board,
    Calendar,
}

impl From<ProjectView> for ProjectViewDto {
    fn from(value: ProjectView) -> Self {
        match value {
            ProjectView::List => Self::List,
            ProjectView::Board => Self::Board,
            ProjectView::Calendar => Self::Calendar,
        }
    }
}

impl From<ProjectViewDto> for ProjectView {
    fn from(value: ProjectViewDto) -> Self {
        match value {
            ProjectViewDto::List => Self::List,
            ProjectViewDto::Board => Self::Board,
            ProjectViewDto::Calendar => Self::Calendar,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct LocalDueTimeDto {
    /// Civil wall-clock time `HH:MM[:SS]`.
    pub time: String,
    pub time_zone: String,
}

impl LocalDueTimeDto {
    fn try_into_domain(self) -> Result<LocalDueTime, ValidationError> {
        LocalDueTime::parse(&self.time, &self.time_zone)
    }
}

impl From<&LocalDueTime> for LocalDueTimeDto {
    fn from(value: &LocalDueTime) -> Self {
        Self {
            time: value.time.to_string(),
            time_zone: value.time_zone.as_str().to_owned(),
        }
    }
}

// ── task resources ─────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct TaskDto {
    #[schema(value_type = String, format = Uuid)]
    pub id: String,
    pub title: String,
    pub description: String,
    #[schema(minimum = 1, maximum = 4)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub priority: Option<u8>,
    #[schema(value_type = Option<String>, format = Date, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due_date: Option<Date>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due_time: Option<LocalDueTimeDto>,
    #[schema(value_type = Option<String>, format = DateTime, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deadline: Option<Timestamp>,
    #[schema(value_type = Option<String>, format = DateTime, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remind_at: Option<Timestamp>,
    pub someday: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub estimated_minutes: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actual_minutes: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dread: Option<u8>,
    #[schema(value_type = Option<String>, format = Uuid, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[schema(value_type = Option<String>, format = Uuid, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub section_id: Option<String>,
    #[schema(value_type = Option<String>, format = Uuid, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    #[schema(value_type = Vec<String>, format = Uuid)]
    pub tag_ids: Vec<String>,
    pub sort_order: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recurrence_rule: Option<String>,
    pub status: TaskStatusDto,
    #[schema(value_type = Option<String>, format = DateTime, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<Timestamp>,
    #[schema(value_type = String, format = DateTime)]
    pub created_at: Timestamp,
    #[schema(value_type = String, format = DateTime)]
    pub updated_at: Timestamp,
    pub revision: u64,
}

impl From<Task> for TaskDto {
    fn from(task: Task) -> Self {
        Self {
            id: task.id.to_string(),
            title: task.title.to_string(),
            description: task.description.to_string(),
            priority: task.priority.map(Priority::get),
            due_date: task.due_date,
            due_time: task.due_time.as_ref().map(Into::into),
            deadline: task.deadline,
            remind_at: task.remind_at,
            someday: task.someday,
            estimated_minutes: task.estimated_minutes.map(EstimatedMinutes::get),
            actual_minutes: task.actual_minutes.map(ActualMinutes::get),
            dread: task.dread.map(DreadLevel::get),
            project_id: task.project_id.map(|id| id.to_string()),
            section_id: task.section_id.map(|id| id.to_string()),
            parent_id: task.parent_id.map(|id| id.to_string()),
            tag_ids: task.tag_ids.iter().map(ToString::to_string).collect(),
            sort_order: task.sort_order.get(),
            recurrence_rule: task.recurrence_rule.map(|rule| rule.to_string()),
            status: task.status.into(),
            completed_at: task.completed_at,
            created_at: task.created_at,
            updated_at: task.updated_at,
            revision: task.revision,
        }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct DuplicateTaskRequest {
    /// Revision of the source task shown to the user.
    pub expected_revision: u64,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateTaskRequest {
    pub title: String,
    #[serde(default)]
    pub description: Option<String>,
    #[schema(minimum = 1, maximum = 4)]
    #[serde(default)]
    pub priority: Option<u8>,
    /// First due date for a recurring task; use an owner civil date (YYYY-MM-DD).
    #[schema(value_type = Option<String>, format = Date, nullable = true)]
    #[serde(default)]
    pub due_date: Option<Date>,
    #[serde(default)]
    pub due_time: Option<LocalDueTimeDto>,
    #[schema(value_type = Option<String>, format = DateTime, nullable = true)]
    #[serde(default)]
    pub deadline: Option<Timestamp>,
    #[serde(default)]
    pub someday: bool,
    #[serde(default)]
    pub estimated_minutes: Option<u32>,
    #[serde(default)]
    pub actual_minutes: Option<u32>,
    #[serde(default)]
    pub dread: Option<u8>,
    #[schema(value_type = Option<String>, format = Uuid, nullable = true)]
    #[serde(default)]
    pub project_id: Option<String>,
    #[schema(value_type = Option<String>, format = Uuid, nullable = true)]
    #[serde(default)]
    pub section_id: Option<String>,
    #[schema(value_type = Option<String>, format = Uuid, nullable = true)]
    #[serde(default)]
    pub parent_id: Option<String>,
    #[serde(default)]
    pub tag_ids: Vec<String>,
    #[serde(default)]
    pub sort_order: Option<i64>,
    /// Use Junban recurrence syntax, such as `weekly`, `weekdays`, or `every 2 weeks`.
    #[serde(default)]
    pub recurrence_rule: Option<String>,
}

impl CreateTaskRequest {
    pub fn into_draft(self, request_id: &RequestId) -> Result<TaskDraft, ApiError> {
        build_task_draft(
            self.title,
            self.description,
            self.priority,
            self.due_date,
            self.due_time,
            self.deadline,
            self.someday,
            self.estimated_minutes,
            self.actual_minutes,
            self.dread,
            self.project_id,
            self.section_id,
            self.parent_id,
            self.tag_ids,
            self.sort_order,
            self.recurrence_rule,
        )
        .map_err(|e| validation_error(e, request_id))
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PatchTaskRequest {
    /// If present, reject a new edit unless the stored task still has this revision.
    #[serde(default)]
    pub expected_revision: Option<u64>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    /// `null` clears priority; omit leaves unchanged.
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(minimum = 1, maximum = 4, nullable = true)]
    pub priority: Option<Option<u8>>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(value_type = Option<Option<String>>, format = Date, nullable = true)]
    pub due_date: Option<Option<Date>>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(nullable = true)]
    pub due_time: Option<Option<LocalDueTimeDto>>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(value_type = Option<Option<String>>, format = DateTime, nullable = true)]
    pub deadline: Option<Option<Timestamp>>,
    #[serde(default)]
    pub someday: Option<bool>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(nullable = true)]
    pub estimated_minutes: Option<Option<u32>>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(nullable = true)]
    pub actual_minutes: Option<Option<u32>>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(nullable = true)]
    pub dread: Option<Option<u8>>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(value_type = Option<Option<String>>, format = Uuid, nullable = true)]
    pub project_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(value_type = Option<Option<String>>, format = Uuid, nullable = true)]
    pub section_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(value_type = Option<Option<String>>, format = Uuid, nullable = true)]
    pub parent_id: Option<Option<String>>,
    /// Replace the entire tag list with these exact IDs. Omit to keep existing tags.
    #[serde(default)]
    pub tag_ids: Option<Vec<String>>,
    #[serde(default)]
    pub sort_order: Option<i64>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(nullable = true)]
    pub recurrence_rule: Option<Option<String>>,
}

impl PatchTaskRequest {
    pub fn into_patch(self, request_id: &RequestId) -> Result<TaskPatch, ApiError> {
        Ok(TaskPatch {
            expected_revision: self.expected_revision,
            title: map_opt(self.title, TaskTitle::new, request_id)?,
            description: map_opt(self.description, MarkdownText::new, request_id)?,
            priority: map_opt_null(self.priority, Priority::new, request_id)?,
            due_date: self.due_date,
            due_time: map_opt_null(self.due_time, LocalDueTimeDto::try_into_domain, request_id)?,
            deadline: self.deadline,
            someday: self.someday,
            estimated_minutes: map_opt_null(
                self.estimated_minutes,
                EstimatedMinutes::new,
                request_id,
            )?,
            actual_minutes: map_opt_null(self.actual_minutes, ActualMinutes::new, request_id)?,
            dread: map_opt_null(self.dread, DreadLevel::new, request_id)?,
            project_id: map_opt_null(self.project_id, |s| ProjectId::parse(&s), request_id)?,
            section_id: map_opt_null(self.section_id, |s| SectionId::parse(&s), request_id)?,
            parent_id: map_opt_null(self.parent_id, |s| TaskId::parse(&s), request_id)?,
            tag_ids: match self.tag_ids {
                None => None,
                Some(ids) => Some(
                    ids.into_iter()
                        .map(|id| TagId::parse(&id))
                        .collect::<Result<Vec<_>, _>>()
                        .map_err(|e| validation_error(e, request_id))?,
                ),
            },
            sort_order: self.sort_order.map(SortOrder::new),
            recurrence_rule: map_opt_null(self.recurrence_rule, RecurrenceRule::new, request_id)?,
            // Reminder changes use the dedicated reminder operations.
            ..TaskPatch::default()
        })
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TaskListResponse {
    pub tasks: Vec<TaskDto>,
    pub revision: u64,
    /// Current civil date sampled by the owner for this list.
    #[schema(value_type = String, format = Date)]
    pub as_of_date: Date,
    /// Tasks completed on `as_of_date` in the owner's time zone, whatever their due
    /// date. Present only for `view=today`; other filters and paging do not narrow it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub completed_today: Option<u64>,
    /// Continue with the same filters and sort. Absent when no pages remain.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}

impl TaskListResponse {
    pub fn from_page(page: TaskListPage, sort: TaskSort) -> Result<Self, ValidationError> {
        let next_cursor = match page.next_cursor {
            Some(cursor) => Some(encode_task_cursor(sort, &cursor)?),
            None => None,
        };
        Ok(Self {
            tasks: page.tasks.into_iter().map(Into::into).collect(),
            revision: page.revision,
            as_of_date: page.as_of_date,
            completed_today: page.completed_today,
            next_cursor,
        })
    }
}

// ── move / reorder / bulk ──────────────────────────────────────────────────

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields, rename_all = "snake_case")]
pub enum OrderAnchorDto {
    Keep,
    First,
    Last,
    Before {
        #[schema(value_type = String, format = Uuid)]
        task_id: String,
    },
    After {
        #[schema(value_type = String, format = Uuid)]
        task_id: String,
    },
}

impl OrderAnchorDto {
    fn into_domain(self, request_id: &RequestId) -> Result<OrderAnchor, ApiError> {
        Ok(match self {
            Self::Keep => OrderAnchor::Keep,
            Self::First => OrderAnchor::First,
            Self::Last => OrderAnchor::Last,
            Self::Before { task_id } => OrderAnchor::Before {
                task_id: TaskId::parse(&task_id).map_err(|e| validation_error(e, request_id))?,
            },
            Self::After { task_id } => OrderAnchor::After {
                task_id: TaskId::parse(&task_id).map_err(|e| validation_error(e, request_id))?,
            },
        })
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct MoveTaskRequest {
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(value_type = Option<Option<String>>, format = Uuid, nullable = true)]
    pub parent_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(value_type = Option<Option<String>>, format = Uuid, nullable = true)]
    pub project_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(value_type = Option<Option<String>>, format = Uuid, nullable = true)]
    pub section_id: Option<Option<String>>,
    #[serde(default)]
    pub order: Option<OrderAnchorDto>,
}

impl MoveTaskRequest {
    pub fn into_target(self, request_id: &RequestId) -> Result<MoveTarget, ApiError> {
        Ok(MoveTarget {
            parent_id: map_opt_null(self.parent_id, |s| TaskId::parse(&s), request_id)?,
            project_id: map_opt_null(self.project_id, |s| ProjectId::parse(&s), request_id)?,
            section_id: map_opt_null(self.section_id, |s| SectionId::parse(&s), request_id)?,
            order: match self.order {
                Some(order) => order.into_domain(request_id)?,
                None => OrderAnchor::Keep,
            },
        })
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ReorderTasksRequest {
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(value_type = Option<Option<String>>, format = Uuid, nullable = true)]
    pub project_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(value_type = Option<Option<String>>, format = Uuid, nullable = true)]
    pub section_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(value_type = Option<Option<String>>, format = Uuid, nullable = true)]
    pub parent_id: Option<Option<String>>,
    #[schema(value_type = Vec<String>, format = Uuid)]
    pub ordered_ids: Vec<String>,
    /// Current relative order of the pending siblings to reorder. If present, ordered_ids
    /// must permute these IDs only; unlisted siblings keep their slots.
    #[schema(value_type = Option<Vec<String>>, format = Uuid)]
    pub expected_order: Option<Vec<String>>,
}

pub(crate) struct TaskReorder {
    pub scope: ReorderScope,
    pub ordered_ids: Vec<TaskId>,
    pub expected_order: Option<Vec<TaskId>>,
}

impl ReorderTasksRequest {
    pub(crate) fn into_reorder(self, request_id: &RequestId) -> Result<TaskReorder, ApiError> {
        let scope = ReorderScope {
            project_id: map_opt_null(self.project_id, |s| ProjectId::parse(&s), request_id)?,
            section_id: map_opt_null(self.section_id, |s| SectionId::parse(&s), request_id)?,
            parent_id: map_opt_null(self.parent_id, |s| TaskId::parse(&s), request_id)?,
        };
        let parse_ids = |ids: Vec<String>| {
            ids.into_iter()
                .map(|id| TaskId::parse(&id))
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| validation_error(e, request_id))
        };
        Ok(TaskReorder {
            scope,
            ordered_ids: parse_ids(self.ordered_ids)?,
            expected_order: self.expected_order.map(parse_ids).transpose()?,
        })
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct BulkScheduleDto {
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(value_type = Option<Option<String>>, format = Date, nullable = true)]
    pub due_date: Option<Option<Date>>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(nullable = true)]
    pub due_time: Option<Option<LocalDueTimeDto>>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(value_type = Option<Option<String>>, format = DateTime, nullable = true)]
    pub deadline: Option<Option<Timestamp>>,
    #[serde(default)]
    pub someday: Option<bool>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct BulkTagChangeDto {
    #[serde(default)]
    pub add: Vec<String>,
    #[serde(default)]
    pub remove: Vec<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum BulkActionDto {
    Complete {},
    Uncomplete {},
    Cancel {},
    Reopen {},
    Delete {},
    Move {
        target: MoveTaskRequest,
    },
    Tag {
        change: BulkTagChangeDto,
    },
    Schedule {
        schedule: BulkScheduleDto,
    },
    Priority {
        #[serde(default)]
        #[schema(minimum = 1, maximum = 4)]
        priority: Option<u8>,
    },
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct BulkTasksRequest {
    /// Supply each selected task UUID exactly once; at most 500 tasks per request.
    #[schema(value_type = Vec<String>, format = Uuid, max_items = 500)]
    pub task_ids: Vec<String>,
    pub action: BulkActionDto,
}

impl BulkTasksRequest {
    pub fn into_parts(self, request_id: &RequestId) -> Result<(Vec<TaskId>, BulkAction), ApiError> {
        let task_ids = self
            .task_ids
            .into_iter()
            .map(|id| TaskId::parse(&id))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| validation_error(e, request_id))?;
        let action = match self.action {
            BulkActionDto::Complete {} => BulkAction::Complete,
            BulkActionDto::Uncomplete {} => BulkAction::Uncomplete,
            BulkActionDto::Cancel {} => BulkAction::Cancel,
            BulkActionDto::Reopen {} => BulkAction::Reopen,
            BulkActionDto::Delete {} => BulkAction::Delete,
            BulkActionDto::Move { target } => BulkAction::Move {
                target: target.into_target(request_id)?,
            },
            BulkActionDto::Tag { change } => BulkAction::Tag {
                change: BulkTagChange {
                    add: change
                        .add
                        .into_iter()
                        .map(|id| TagId::parse(&id))
                        .collect::<Result<Vec<_>, _>>()
                        .map_err(|e| validation_error(e, request_id))?,
                    remove: change
                        .remove
                        .into_iter()
                        .map(|id| TagId::parse(&id))
                        .collect::<Result<Vec<_>, _>>()
                        .map_err(|e| validation_error(e, request_id))?,
                },
            },
            BulkActionDto::Schedule { schedule } => BulkAction::Schedule {
                schedule: BulkSchedule {
                    due_date: schedule.due_date,
                    due_time: map_opt_null(
                        schedule.due_time,
                        LocalDueTimeDto::try_into_domain,
                        request_id,
                    )?,
                    deadline: schedule.deadline,
                    someday: schedule.someday,
                },
            },
            BulkActionDto::Priority { priority } => BulkAction::Priority {
                priority: match priority {
                    None => None,
                    Some(value) => {
                        Some(Priority::new(value).map_err(|e| validation_error(e, request_id))?)
                    }
                },
            },
        };
        Ok((task_ids, action))
    }
}

// ── catalog ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct ProjectDto {
    #[schema(value_type = String, format = Uuid)]
    pub id: String,
    pub name: String,
    pub color: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[schema(value_type = Option<String>, format = Uuid, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    pub favorite: bool,
    pub archived: bool,
    pub view: ProjectViewDto,
    pub sort_order: i64,
    #[schema(value_type = String, format = DateTime)]
    pub created_at: Timestamp,
    #[schema(value_type = String, format = DateTime)]
    pub updated_at: Timestamp,
}

impl From<Project> for ProjectDto {
    fn from(project: Project) -> Self {
        Self {
            id: project.id.to_string(),
            name: project.name.to_string(),
            color: project.color.to_string(),
            icon: project.icon.map(|icon| icon.to_string()),
            parent_id: project.parent_id.map(|id| id.to_string()),
            favorite: project.favorite,
            archived: project.archived,
            view: project.view.into(),
            sort_order: project.sort_order.get(),
            created_at: project.created_at,
            updated_at: project.updated_at,
        }
    }
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct SectionDto {
    #[schema(value_type = String, format = Uuid)]
    pub id: String,
    #[schema(value_type = String, format = Uuid)]
    pub project_id: String,
    pub name: String,
    pub collapsed: bool,
    pub sort_order: i64,
    #[schema(value_type = String, format = DateTime)]
    pub created_at: Timestamp,
    #[schema(value_type = String, format = DateTime)]
    pub updated_at: Timestamp,
}

impl From<Section> for SectionDto {
    fn from(section: Section) -> Self {
        Self {
            id: section.id.to_string(),
            project_id: section.project_id.to_string(),
            name: section.name.to_string(),
            collapsed: section.collapsed,
            sort_order: section.sort_order.get(),
            created_at: section.created_at,
            updated_at: section.updated_at,
        }
    }
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct TagDto {
    #[schema(value_type = String, format = Uuid)]
    pub id: String,
    pub name: String,
    pub color: String,
    #[schema(value_type = String, format = DateTime)]
    pub created_at: Timestamp,
    #[schema(value_type = String, format = DateTime)]
    pub updated_at: Timestamp,
}

impl From<Tag> for TagDto {
    fn from(tag: Tag) -> Self {
        Self {
            id: tag.id.to_string(),
            name: tag.name.to_string(),
            color: tag.color.to_string(),
            created_at: tag.created_at,
            updated_at: tag.updated_at,
        }
    }
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct TemplateDto {
    #[schema(value_type = String, format = Uuid)]
    pub id: String,
    pub name: String,
    pub title: String,
    pub description: String,
    #[schema(minimum = 1, maximum = 4)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub priority: Option<u8>,
    pub tag_names: Vec<String>,
    #[schema(value_type = Option<String>, format = Uuid, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recurrence_rule: Option<String>,
    pub sort_order: i64,
    #[schema(value_type = String, format = DateTime)]
    pub created_at: Timestamp,
    #[schema(value_type = String, format = DateTime)]
    pub updated_at: Timestamp,
}

impl From<Template> for TemplateDto {
    fn from(template: Template) -> Self {
        Self {
            id: template.id.to_string(),
            name: template.name.to_string(),
            title: template.title.to_string(),
            description: template.description.to_string(),
            priority: template.priority.map(Priority::get),
            tag_names: template.tag_names.iter().map(ToString::to_string).collect(),
            project_id: template.project_id.map(|id| id.to_string()),
            recurrence_rule: template.recurrence_rule.map(|rule| rule.to_string()),
            sort_order: template.sort_order.get(),
            created_at: template.created_at,
            updated_at: template.updated_at,
        }
    }
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct SavedFilterDto {
    #[schema(value_type = String, format = Uuid)]
    pub id: String,
    pub name: String,
    pub query: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    pub sort_order: i64,
    #[schema(value_type = String, format = DateTime)]
    pub created_at: Timestamp,
    #[schema(value_type = String, format = DateTime)]
    pub updated_at: Timestamp,
}

impl From<SavedFilter> for SavedFilterDto {
    fn from(filter: SavedFilter) -> Self {
        Self {
            id: filter.id.to_string(),
            name: filter.name.to_string(),
            query: filter.query.to_string(),
            color: filter.color.map(|color| color.to_string()),
            sort_order: filter.sort_order.get(),
            created_at: filter.created_at,
            updated_at: filter.updated_at,
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ProjectProgressDto {
    #[schema(format = Uuid)]
    pub project_id: String,
    pub completed: u64,
    pub total: u64,
}
#[derive(Debug, Serialize, ToSchema)]
pub struct CatalogResponse {
    pub projects: Vec<ProjectDto>,
    /// Direct project totals (pending plus completed); absent projects have zero tasks.
    pub project_progress: Vec<ProjectProgressDto>,
    pub sections: Vec<SectionDto>,
    pub tags: Vec<TagDto>,
    pub templates: Vec<TemplateDto>,
    pub saved_filters: Vec<SavedFilterDto>,
    pub revision: u64,
}

impl From<CatalogSnapshot> for CatalogResponse {
    fn from(snapshot: CatalogSnapshot) -> Self {
        Self {
            projects: snapshot.projects.into_iter().map(Into::into).collect(),
            project_progress: snapshot
                .project_progress
                .into_iter()
                .map(|progress| ProjectProgressDto {
                    project_id: progress.project_id.to_string(),
                    completed: progress.completed,
                    total: progress.total,
                })
                .collect(),
            sections: snapshot.sections.into_iter().map(Into::into).collect(),
            tags: snapshot.tags.into_iter().map(Into::into).collect(),
            templates: snapshot.templates.into_iter().map(Into::into).collect(),
            saved_filters: snapshot.saved_filters.into_iter().map(Into::into).collect(),
            revision: snapshot.revision,
        }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateProjectRequest {
    pub name: String,
    /// Six-digit RGB color, for example `#2D6A4F`.
    #[schema(pattern = r"^#[0-9A-Fa-f]{6}$")]
    pub color: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[schema(value_type = Option<String>, format = Uuid, nullable = true)]
    #[serde(default)]
    pub parent_id: Option<String>,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub view: Option<ProjectViewDto>,
    #[serde(default)]
    pub sort_order: Option<i64>,
}

impl CreateProjectRequest {
    pub fn into_draft(self, request_id: &RequestId) -> Result<ProjectDraft, ApiError> {
        Ok(ProjectDraft {
            name: EntityName::new(self.name).map_err(|e| validation_error(e, request_id))?,
            color: HexColor::new(self.color).map_err(|e| validation_error(e, request_id))?,
            icon: map_opt(self.icon, IconText::new, request_id)?,
            parent_id: map_opt(self.parent_id, |s| ProjectId::parse(&s), request_id)?,
            favorite: self.favorite,
            archived: self.archived,
            view: self.view.map(Into::into).unwrap_or_default(),
            sort_order: SortOrder::new(self.sort_order.unwrap_or(0)),
        })
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PatchProjectRequest {
    #[serde(default)]
    pub name: Option<String>,
    /// Six-digit RGB color, for example `#2D6A4F`.
    #[schema(pattern = r"^#[0-9A-Fa-f]{6}$")]
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(nullable = true)]
    pub icon: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(value_type = Option<Option<String>>, format = Uuid, nullable = true)]
    pub parent_id: Option<Option<String>>,
    #[serde(default)]
    pub favorite: Option<bool>,
    #[serde(default)]
    pub archived: Option<bool>,
    #[serde(default)]
    pub view: Option<ProjectViewDto>,
    #[serde(default)]
    pub sort_order: Option<i64>,
}

impl PatchProjectRequest {
    pub fn into_patch(self, request_id: &RequestId) -> Result<ProjectPatch, ApiError> {
        Ok(ProjectPatch {
            name: map_opt(self.name, EntityName::new, request_id)?,
            color: map_opt(self.color, HexColor::new, request_id)?,
            icon: map_opt_null(self.icon, IconText::new, request_id)?,
            parent_id: map_opt_null(self.parent_id, |s| ProjectId::parse(&s), request_id)?,
            favorite: self.favorite,
            archived: self.archived,
            view: self.view.map(Into::into),
            sort_order: self.sort_order.map(SortOrder::new),
        })
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateSectionRequest {
    #[schema(value_type = String, format = Uuid)]
    pub project_id: String,
    pub name: String,
    #[serde(default)]
    pub collapsed: bool,
    #[serde(default)]
    pub sort_order: Option<i64>,
}

impl CreateSectionRequest {
    pub fn into_draft(self, request_id: &RequestId) -> Result<SectionDraft, ApiError> {
        Ok(SectionDraft {
            project_id: ProjectId::parse(&self.project_id)
                .map_err(|e| validation_error(e, request_id))?,
            name: EntityName::new(self.name).map_err(|e| validation_error(e, request_id))?,
            collapsed: self.collapsed,
            sort_order: SortOrder::new(self.sort_order.unwrap_or(0)),
        })
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PatchSectionRequest {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub collapsed: Option<bool>,
    #[serde(default)]
    pub sort_order: Option<i64>,
}

impl PatchSectionRequest {
    pub fn into_patch(self, request_id: &RequestId) -> Result<SectionPatch, ApiError> {
        Ok(SectionPatch {
            name: map_opt(self.name, EntityName::new, request_id)?,
            collapsed: self.collapsed,
            sort_order: self.sort_order.map(SortOrder::new),
        })
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateTagRequest {
    pub name: String,
    /// Six-digit RGB color, for example `#2D6A4F`.
    #[schema(pattern = r"^#[0-9A-Fa-f]{6}$")]
    pub color: String,
}

impl CreateTagRequest {
    pub fn into_draft(self, request_id: &RequestId) -> Result<TagDraft, ApiError> {
        Ok(TagDraft {
            name: TagName::new(self.name).map_err(|e| validation_error(e, request_id))?,
            color: HexColor::new(self.color).map_err(|e| validation_error(e, request_id))?,
        })
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PatchTagRequest {
    #[serde(default)]
    pub name: Option<String>,
    /// Six-digit RGB color, for example `#2D6A4F`.
    #[schema(pattern = r"^#[0-9A-Fa-f]{6}$")]
    #[serde(default)]
    pub color: Option<String>,
}

impl PatchTagRequest {
    pub fn into_patch(self, request_id: &RequestId) -> Result<TagPatch, ApiError> {
        Ok(TagPatch {
            name: map_opt(self.name, TagName::new, request_id)?,
            color: map_opt(self.color, HexColor::new, request_id)?,
        })
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateTemplateRequest {
    pub name: String,
    pub title: String,
    #[serde(default)]
    pub description: Option<String>,
    #[schema(minimum = 1, maximum = 4)]
    #[serde(default)]
    pub priority: Option<u8>,
    #[serde(default)]
    pub tag_names: Vec<String>,
    #[schema(value_type = Option<String>, format = Uuid, nullable = true)]
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub recurrence_rule: Option<String>,
    #[serde(default)]
    pub sort_order: Option<i64>,
}

impl CreateTemplateRequest {
    pub fn into_draft(self, request_id: &RequestId) -> Result<TemplateDraft, ApiError> {
        Ok(TemplateDraft {
            name: EntityName::new(self.name).map_err(|e| validation_error(e, request_id))?,
            title: TaskTitle::new(self.title).map_err(|e| validation_error(e, request_id))?,
            description: match self.description {
                Some(value) => {
                    MarkdownText::new(value).map_err(|e| validation_error(e, request_id))?
                }
                None => MarkdownText::empty(),
            },
            priority: map_opt(self.priority, Priority::new, request_id)?,
            tag_names: self
                .tag_names
                .into_iter()
                .map(TagName::new)
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| validation_error(e, request_id))?,
            project_id: map_opt(self.project_id, |s| ProjectId::parse(&s), request_id)?,
            recurrence_rule: map_opt(self.recurrence_rule, RecurrenceRule::new, request_id)?,
            sort_order: SortOrder::new(self.sort_order.unwrap_or(0)),
        })
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PatchTemplateRequest {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(minimum = 1, maximum = 4, nullable = true)]
    pub priority: Option<Option<u8>>,
    #[serde(default)]
    pub tag_names: Option<Vec<String>>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(value_type = Option<Option<String>>, format = Uuid, nullable = true)]
    pub project_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(nullable = true)]
    pub recurrence_rule: Option<Option<String>>,
    #[serde(default)]
    pub sort_order: Option<i64>,
}

impl PatchTemplateRequest {
    pub fn into_patch(self, request_id: &RequestId) -> Result<TemplatePatch, ApiError> {
        Ok(TemplatePatch {
            name: map_opt(self.name, EntityName::new, request_id)?,
            title: map_opt(self.title, TaskTitle::new, request_id)?,
            description: map_opt(self.description, MarkdownText::new, request_id)?,
            priority: map_opt_null(self.priority, Priority::new, request_id)?,
            tag_names: match self.tag_names {
                None => None,
                Some(names) => Some(
                    names
                        .into_iter()
                        .map(TagName::new)
                        .collect::<Result<Vec<_>, _>>()
                        .map_err(|e| validation_error(e, request_id))?,
                ),
            },
            project_id: map_opt_null(self.project_id, |s| ProjectId::parse(&s), request_id)?,
            recurrence_rule: map_opt_null(self.recurrence_rule, RecurrenceRule::new, request_id)?,
            sort_order: self.sort_order.map(SortOrder::new),
        })
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ApplyTemplateRequest {
    #[schema(value_type = String, format = Uuid)]
    pub template_id: String,
    /// Placeholder values keyed by name without braces. Bounded by request body size.
    #[serde(default)]
    pub variables: Vec<TemplateVariableDto>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TemplateVariableDto {
    pub name: String,
    pub value: String,
}

impl ApplyTemplateRequest {
    pub fn into_apply(self, request_id: &RequestId) -> Result<TemplateApply, ApiError> {
        Ok(TemplateApply {
            template_id: TemplateId::parse(&self.template_id)
                .map_err(|e| validation_error(e, request_id))?,
            variables: self
                .variables
                .into_iter()
                .map(|item| (item.name, item.value))
                .collect(),
        })
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateSavedFilterRequest {
    pub name: String,
    pub query: String,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub sort_order: Option<i64>,
}

impl CreateSavedFilterRequest {
    pub fn into_draft(self, request_id: &RequestId) -> Result<SavedFilterDraft, ApiError> {
        Ok(SavedFilterDraft {
            name: EntityName::new(self.name).map_err(|e| validation_error(e, request_id))?,
            query: FilterQuery::new(self.query).map_err(|e| validation_error(e, request_id))?,
            color: map_opt(self.color, HexColor::new, request_id)?,
            sort_order: SortOrder::new(self.sort_order.unwrap_or(0)),
        })
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PatchSavedFilterRequest {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub query: Option<String>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(nullable = true)]
    pub color: Option<Option<String>>,
    #[serde(default)]
    pub sort_order: Option<i64>,
}

impl PatchSavedFilterRequest {
    pub fn into_patch(self, request_id: &RequestId) -> Result<SavedFilterPatch, ApiError> {
        Ok(SavedFilterPatch {
            name: map_opt(self.name, EntityName::new, request_id)?,
            query: map_opt(self.query, FilterQuery::new, request_id)?,
            color: map_opt_null(self.color, HexColor::new, request_id)?,
            sort_order: self.sort_order.map(SortOrder::new),
        })
    }
}

// ── comments / relations / activity ────────────────────────────────────────

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct CommentDto {
    #[schema(value_type = String, format = Uuid)]
    pub id: String,
    #[schema(value_type = String, format = Uuid)]
    pub task_id: String,
    pub content: String,
    #[schema(value_type = String, format = DateTime)]
    pub created_at: Timestamp,
    #[schema(value_type = String, format = DateTime)]
    pub updated_at: Timestamp,
}

impl From<Comment> for CommentDto {
    fn from(comment: Comment) -> Self {
        Self {
            id: comment.id.to_string(),
            task_id: comment.task_id.to_string(),
            content: comment.content.to_string(),
            created_at: comment.created_at,
            updated_at: comment.updated_at,
        }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateCommentRequest {
    pub content: String,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PatchCommentRequest {
    pub content: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct CommentListResponse {
    pub comments: Vec<CommentDto>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RelationDto {
    #[schema(value_type = String, format = Uuid)]
    pub from_task_id: String,
    #[schema(value_type = String, format = Uuid)]
    pub to_task_id: String,
    pub kind: String,
}

impl From<TaskRelation> for RelationDto {
    fn from(relation: TaskRelation) -> Self {
        Self {
            from_task_id: relation.from_task_id.to_string(),
            to_task_id: relation.to_task_id.to_string(),
            kind: match relation.kind {
                RelationKind::Blocks => "blocks".to_owned(),
            },
        }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AddRelationRequest {
    #[schema(value_type = String, format = Uuid)]
    pub to_task_id: String,
    /// The supported relation kind is `blocks`.
    pub kind: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RelationListResponse {
    pub relations: Vec<RelationDto>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TaskActivityDto {
    pub revision: u64,
    pub sequence: u32,
    #[schema(value_type = String, format = Uuid)]
    pub operation_id: String,
    #[schema(value_type = String, format = Uuid)]
    pub task_id: String,
    pub action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub old_value: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub new_value: Option<String>,
    #[schema(value_type = String, format = DateTime)]
    pub created_at: Timestamp,
}

impl From<TaskActivity> for TaskActivityDto {
    fn from(activity: TaskActivity) -> Self {
        Self {
            revision: activity.revision,
            sequence: activity.sequence,
            operation_id: activity.operation_id.to_string(),
            task_id: activity.task_id.to_string(),
            action: match activity.action {
                TaskActivityAction::Created => "created",
                TaskActivityAction::Updated => "updated",
                TaskActivityAction::Completed => "completed",
                TaskActivityAction::Uncompleted => "uncompleted",
                TaskActivityAction::Cancelled => "cancelled",
                TaskActivityAction::Reopened => "reopened",
                TaskActivityAction::Deleted => "deleted",
                TaskActivityAction::Restored => "restored",
            }
            .to_owned(),
            field: activity.field,
            old_value: activity.old_value,
            new_value: activity.new_value,
            created_at: activity.created_at,
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TaskActivityResponse {
    pub activity: Vec<TaskActivityDto>,
}

// ── events / mutations ─────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ResourceTypeDto {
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

impl From<ResourceType> for ResourceTypeDto {
    fn from(value: ResourceType) -> Self {
        match value {
            ResourceType::Task => Self::Task,
            ResourceType::Project => Self::Project,
            ResourceType::Section => Self::Section,
            ResourceType::Tag => Self::Tag,
            ResourceType::Template => Self::Template,
            ResourceType::SavedFilter => Self::SavedFilter,
            ResourceType::Comment => Self::Comment,
            ResourceType::Relation => Self::Relation,
            ResourceType::Operation => Self::Operation,
            ResourceType::TimeBlock => Self::TimeBlock,
            ResourceType::TimeSlot => Self::TimeSlot,
            ResourceType::Settings => Self::Settings,
            ResourceType::AiSession => Self::AiSession,
            ResourceType::AiMemory => Self::AiMemory,
            ResourceType::AiApproval => Self::AiApproval,
            ResourceType::Plugin => Self::Plugin,
        }
    }
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct ResourceRefDto {
    pub resource_type: ResourceTypeDto,
    pub id: String,
}

impl From<ResourceRef> for ResourceRefDto {
    fn from(value: ResourceRef) -> Self {
        Self {
            resource_type: value.resource_type.into(),
            id: value.id,
        }
    }
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(tag = "resource_type", rename_all = "snake_case")]
pub enum ResourceSnapshotDto {
    Task { task: TaskDto },
    Project { project: ProjectDto },
    Section { section: SectionDto },
    Tag { tag: TagDto },
    Template { template: TemplateDto },
    SavedFilter { saved_filter: SavedFilterDto },
    Comment { comment: CommentDto },
    TimeBlock { time_block: TimeBlockDto },
    TimeSlot { time_slot: TimeSlotDto },
    Plugin { plugin: PluginSummaryDto },
}

impl From<ResourceSnapshot> for ResourceSnapshotDto {
    fn from(value: ResourceSnapshot) -> Self {
        match value {
            ResourceSnapshot::Task { task } => Self::Task { task: task.into() },
            ResourceSnapshot::Project { project } => Self::Project {
                project: project.into(),
            },
            ResourceSnapshot::Section { section } => Self::Section {
                section: section.into(),
            },
            ResourceSnapshot::Tag { tag } => Self::Tag { tag: tag.into() },
            ResourceSnapshot::Template { template } => Self::Template {
                template: template.into(),
            },
            ResourceSnapshot::SavedFilter { saved_filter } => Self::SavedFilter {
                saved_filter: saved_filter.into(),
            },
            ResourceSnapshot::Comment { comment } => Self::Comment {
                comment: comment.into(),
            },
            ResourceSnapshot::TimeBlock { time_block } => Self::TimeBlock {
                time_block: time_block.into(),
            },
            ResourceSnapshot::TimeSlot { time_slot } => Self::TimeSlot {
                time_slot: time_slot.into(),
            },
            ResourceSnapshot::Plugin { plugin } => Self::Plugin {
                plugin: plugin.into(),
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PluginSummaryDto {
    pub plugin_id: String,
    pub name: String,
    pub version: String,
    pub package_generation: u64,
    pub activation_epoch: u64,
    pub desired_enabled: bool,
    pub runtime_state: String,
    pub requested_capabilities: Vec<String>,
    pub granted_capabilities: Vec<String>,
    pub dependencies: Vec<String>,
    pub dependencies_satisfied: bool,
    pub last_error_code: Option<String>,
}

impl From<junban_app::PluginSummary> for PluginSummaryDto {
    fn from(value: junban_app::PluginSummary) -> Self {
        Self {
            plugin_id: value.plugin_id.to_string(),
            name: value.name,
            version: value.version,
            package_generation: value.package_generation,
            activation_epoch: value.activation_epoch,
            desired_enabled: value.desired_enabled,
            runtime_state: match value.runtime_state {
                junban_app::PluginRuntimeState::Disabled => "disabled",
                junban_app::PluginRuntimeState::Starting => "starting",
                junban_app::PluginRuntimeState::Active => "active",
                junban_app::PluginRuntimeState::Degraded => "degraded",
                junban_app::PluginRuntimeState::Failed => "failed",
                junban_app::PluginRuntimeState::Suspended => "suspended",
                junban_app::PluginRuntimeState::ReverifyRequired => "reverify_required",
            }
            .to_owned(),
            requested_capabilities: value
                .requested_capabilities
                .into_iter()
                .map(|capability| capability.as_str().to_owned())
                .collect(),
            granted_capabilities: value
                .granted_capabilities
                .into_iter()
                .map(|capability| capability.as_str().to_owned())
                .collect(),
            dependencies: value
                .dependencies
                .into_iter()
                .map(|dependency| dependency.to_string())
                .collect(),
            dependencies_satisfied: value.dependencies_satisfied,
            last_error_code: value.last_error_code,
        }
    }
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct TimeBlockDto {
    #[schema(value_type = String, format = Uuid)]
    pub id: String,
    /// Stable response-only UI key: `{id}:{civil_date}` (owner id for virtual rows).
    pub occurrence_key: String,
    pub title: String,
    #[schema(value_type = String, format = Date)]
    pub date: Date,
    pub start: String,
    pub end: String,
    pub time_zone: String,
    /// Resolved occurrence bounds for countdowns. Civil fields remain editable
    /// when a historical zone is unavailable or the DST-adjusted range collapses.
    #[schema(value_type = Option<String>, format = DateTime)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_at: Option<Timestamp>,
    #[schema(value_type = Option<String>, format = DateTime)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_at: Option<Timestamp>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    pub locked: bool,
    #[schema(value_type = Option<String>, format = Uuid, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    #[schema(value_type = Option<String>, format = Uuid, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slot_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recurrence_rule: Option<String>,
    #[schema(value_type = Option<String>, format = Uuid, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recurrence_parent_id: Option<String>,
    #[schema(value_type = String, format = DateTime)]
    pub created_at: Timestamp,
    #[schema(value_type = String, format = DateTime)]
    pub updated_at: Timestamp,
    pub revision: u64,
}

impl From<TimeBlock> for TimeBlockDto {
    fn from(block: TimeBlock) -> Self {
        let id = block.id.to_string();
        let occurrence_key = format!("{id}:{}", block.range.date);
        let (start_at, end_at) = block.range.instants().unzip();
        Self {
            id,
            occurrence_key,
            title: block.title.to_string(),
            date: block.range.date,
            start: block.range.start.to_string(),
            end: block.range.end.to_string(),
            time_zone: block.range.time_zone.to_string(),
            start_at,
            end_at,
            color: block.color.map(|color| color.to_string()),
            locked: block.locked,
            task_id: block.task_id.map(|id| id.to_string()),
            slot_id: block.slot_id.map(|id| id.to_string()),
            recurrence_rule: block.recurrence_rule.map(|rule| rule.to_string()),
            recurrence_parent_id: block.recurrence_parent_id.map(|id| id.to_string()),
            created_at: block.created_at,
            updated_at: block.updated_at,
            revision: block.revision,
        }
    }
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct TimeSlotDto {
    #[schema(value_type = String, format = Uuid)]
    pub id: String,
    /// Stable response-only UI key: `{id}:{civil_date}` (owner id for virtual rows).
    pub occurrence_key: String,
    pub title: String,
    #[schema(value_type = String, format = Date)]
    pub date: Date,
    pub start: String,
    pub end: String,
    pub time_zone: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[schema(value_type = Option<String>, format = Uuid, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recurrence_rule: Option<String>,
    #[schema(value_type = Option<String>, format = Uuid, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recurrence_parent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub task_ids: Vec<String>,
    #[schema(value_type = String, format = DateTime)]
    pub created_at: Timestamp,
    #[schema(value_type = String, format = DateTime)]
    pub updated_at: Timestamp,
    pub revision: u64,
}

impl From<TimeSlot> for TimeSlotDto {
    fn from(slot: TimeSlot) -> Self {
        let id = slot.id.to_string();
        let occurrence_key = format!("{id}:{}", slot.range.date);
        Self {
            id,
            occurrence_key,
            title: slot.title.to_string(),
            date: slot.range.date,
            start: slot.range.start.to_string(),
            end: slot.range.end.to_string(),
            time_zone: slot.range.time_zone.to_string(),
            color: slot.color.map(|color| color.to_string()),
            project_id: slot.project_id.map(|id| id.to_string()),
            recurrence_rule: slot.recurrence_rule.map(|rule| rule.to_string()),
            recurrence_parent_id: slot.recurrence_parent_id.map(|id| id.to_string()),
            task_ids: slot
                .task_ids
                .as_slice()
                .iter()
                .map(ToString::to_string)
                .collect(),
            created_at: slot.created_at,
            updated_at: slot.updated_at,
            revision: slot.revision,
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TimeBlockListResponse {
    pub time_blocks: Vec<TimeBlockDto>,
    pub revision: u64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ReplanTimeBlocksPreviewResponse {
    #[schema(value_type = String, format = Date)]
    pub as_of_date: Date,
    #[schema(value_type = Vec<String>, format = Uuid)]
    pub candidate_ids: Vec<String>,
    pub time_blocks: Vec<TimeBlockDto>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TimeSlotListResponse {
    pub time_slots: Vec<TimeSlotDto>,
    pub revision: u64,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateTimeBlockRequest {
    pub title: String,
    #[schema(value_type = String, format = Date)]
    pub date: Date,
    /// Civil wall-clock time `HH:MM[:SS]`.
    pub start: String,
    /// Civil wall-clock time `HH:MM[:SS]`.
    pub end: String,
    #[serde(default)]
    pub time_zone: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub locked: bool,
    #[schema(value_type = Option<String>, format = Uuid, nullable = true)]
    #[serde(default)]
    pub task_id: Option<String>,
    #[schema(value_type = Option<String>, format = Uuid, nullable = true)]
    #[serde(default)]
    pub slot_id: Option<String>,
    #[serde(default)]
    pub recurrence_rule: Option<String>,
    /// Reject creation if the schedule changed since the reviewed preview.
    pub expected_schedule_revision: Option<u64>,
}

impl CreateTimeBlockRequest {
    pub fn into_draft(self, request_id: &RequestId) -> Result<TimeBlockDraft, ApiError> {
        let range = parse_civil_range(
            self.date,
            &self.start,
            &self.end,
            self.time_zone.as_deref(),
            request_id,
        )?;
        Ok(TimeBlockDraft {
            title: EntityName::new(self.title).map_err(|e| validation_error(e, request_id))?,
            range,
            color: map_opt(self.color, HexColor::new, request_id)?,
            locked: self.locked,
            task_id: map_opt(self.task_id, |s| TaskId::parse(&s), request_id)?,
            slot_id: map_opt(self.slot_id, |s| TimeSlotId::parse(&s), request_id)?,
            recurrence_rule: map_opt(self.recurrence_rule, RecurrenceRule::new, request_id)?,
            expected_schedule_revision: self.expected_schedule_revision,
        })
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PatchTimeBlockRequest {
    #[serde(default)]
    pub title: Option<String>,
    #[schema(value_type = Option<String>, format = Date)]
    #[serde(default)]
    pub date: Option<Date>,
    #[serde(default)]
    pub start: Option<String>,
    #[serde(default)]
    pub end: Option<String>,
    #[serde(default)]
    pub time_zone: Option<String>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(nullable = true)]
    pub color: Option<Option<String>>,
    #[serde(default)]
    pub locked: Option<bool>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(value_type = Option<Option<String>>, format = Uuid, nullable = true)]
    pub task_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(value_type = Option<Option<String>>, format = Uuid, nullable = true)]
    pub slot_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(nullable = true)]
    pub recurrence_rule: Option<Option<String>>,
}

impl PatchTimeBlockRequest {
    pub fn into_patch(self, request_id: &RequestId) -> Result<TimeBlockPatch, ApiError> {
        Ok(TimeBlockPatch {
            title: map_opt(self.title, EntityName::new, request_id)?,
            range: parse_time_block_range_patch(
                self.date,
                self.start.as_deref(),
                self.end.as_deref(),
                self.time_zone.as_deref(),
                request_id,
            )?,
            color: map_opt_null(self.color, HexColor::new, request_id)?,
            locked: self.locked,
            task_id: map_opt_null(self.task_id, |s| TaskId::parse(&s), request_id)?,
            slot_id: map_opt_null(self.slot_id, |s| TimeSlotId::parse(&s), request_id)?,
            recurrence_rule: map_opt_null(self.recurrence_rule, RecurrenceRule::new, request_id)?,
        })
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct MoveTimeBlockRequest {
    #[schema(value_type = Option<String>, format = Date)]
    #[serde(default)]
    pub date: Option<Date>,
    pub start: String,
    pub end: String,
    #[serde(default)]
    pub time_zone: Option<String>,
}

impl MoveTimeBlockRequest {
    pub fn into_range(self, request_id: &RequestId) -> Result<TimeBlockRangePatch, ApiError> {
        parse_time_block_range_patch(
            self.date,
            Some(&self.start),
            Some(&self.end),
            self.time_zone.as_deref(),
            request_id,
        )?
        .ok_or_else(|| invalid_time_block_range(request_id))
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ResizeTimeBlockRequest {
    #[schema(value_type = Option<String>, format = Date)]
    #[serde(default)]
    pub date: Option<Date>,
    pub start: String,
    pub end: String,
    #[serde(default)]
    pub time_zone: Option<String>,
}

impl ResizeTimeBlockRequest {
    pub fn into_range(self, request_id: &RequestId) -> Result<TimeBlockRangePatch, ApiError> {
        parse_time_block_range_patch(
            self.date,
            Some(&self.start),
            Some(&self.end),
            self.time_zone.as_deref(),
            request_id,
        )?
        .ok_or_else(|| invalid_time_block_range(request_id))
    }
}

/// Automatic replan for unlocked blocks in the prior seven complete civil days.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ReplanTimeBlocksRequest {
    pub action: ReplanTimeBlocksActionDto,
    #[schema(value_type = String, format = Date)]
    pub expected_as_of_date: Date,
    #[schema(value_type = Vec<String>, format = Uuid)]
    pub expected_candidate_ids: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ReplanTimeBlocksActionDto {
    MoveToToday,
    MoveToTomorrow,
    Delete,
}

impl From<ReplanTimeBlocksActionDto> for junban_app::ReplanPastBlocksAction {
    fn from(action: ReplanTimeBlocksActionDto) -> Self {
        match action {
            ReplanTimeBlocksActionDto::MoveToToday => Self::MoveToToday,
            ReplanTimeBlocksActionDto::MoveToTomorrow => Self::MoveToTomorrow,
            ReplanTimeBlocksActionDto::Delete => Self::Delete,
        }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateTimeSlotRequest {
    pub title: String,
    #[schema(value_type = String, format = Date)]
    pub date: Date,
    pub start: String,
    pub end: String,
    #[serde(default)]
    pub time_zone: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[schema(value_type = Option<String>, format = Uuid, nullable = true)]
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub recurrence_rule: Option<String>,
}

impl CreateTimeSlotRequest {
    pub fn into_draft(self, request_id: &RequestId) -> Result<TimeSlotDraft, ApiError> {
        let range = parse_civil_range(
            self.date,
            &self.start,
            &self.end,
            self.time_zone.as_deref(),
            request_id,
        )?;
        Ok(TimeSlotDraft {
            title: EntityName::new(self.title).map_err(|e| validation_error(e, request_id))?,
            range,
            color: map_opt(self.color, HexColor::new, request_id)?,
            project_id: map_opt(self.project_id, |s| ProjectId::parse(&s), request_id)?,
            recurrence_rule: map_opt(self.recurrence_rule, RecurrenceRule::new, request_id)?,
        })
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PatchTimeSlotRequest {
    #[serde(default)]
    pub title: Option<String>,
    #[schema(value_type = Option<String>, format = Date)]
    #[serde(default)]
    pub date: Option<Date>,
    #[serde(default)]
    pub start: Option<String>,
    #[serde(default)]
    pub end: Option<String>,
    #[serde(default)]
    pub time_zone: Option<String>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(nullable = true)]
    pub color: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(value_type = Option<Option<String>>, format = Uuid, nullable = true)]
    pub project_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option::deserialize")]
    #[schema(nullable = true)]
    pub recurrence_rule: Option<Option<String>>,
}

impl PatchTimeSlotRequest {
    pub fn into_patch(self, request_id: &RequestId) -> Result<TimeSlotPatch, ApiError> {
        Ok(TimeSlotPatch {
            title: map_opt(self.title, EntityName::new, request_id)?,
            range: parse_optional_civil_range(
                self.date,
                self.start.as_deref(),
                self.end.as_deref(),
                self.time_zone.as_deref(),
                request_id,
            )?,
            color: map_opt_null(self.color, HexColor::new, request_id)?,
            project_id: map_opt_null(self.project_id, |s| ProjectId::parse(&s), request_id)?,
            recurrence_rule: map_opt_null(self.recurrence_rule, RecurrenceRule::new, request_id)?,
        })
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AppendTimeSlotTaskRequest {
    #[schema(value_type = String, format = Uuid)]
    pub task_id: String,
}

impl AppendTimeSlotTaskRequest {
    pub fn into_task_id(self, request_id: &RequestId) -> Result<TaskId, ApiError> {
        TaskId::parse(&self.task_id).map_err(|e| validation_error(e, request_id))
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ReplaceTimeSlotTasksRequest {
    /// All current slot member IDs, exactly once, in their new order. Use append/remove to change membership.
    #[schema(value_type = Vec<String>, format = Uuid)]
    pub task_ids: Vec<String>,
}

impl ReplaceTimeSlotTasksRequest {
    pub fn into_task_ids(self, request_id: &RequestId) -> Result<Vec<TaskId>, ApiError> {
        self.task_ids
            .into_iter()
            .map(|id| TaskId::parse(&id))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| validation_error(e, request_id))
    }
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct AffectedIdsDto {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub task_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub project_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub section_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tag_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub template_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub saved_filter_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub comment_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub time_block_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub time_slot_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[schema(ignore)]
    pub plugin_ids: Vec<String>,
}

impl From<AffectedIds> for AffectedIdsDto {
    fn from(value: AffectedIds) -> Self {
        Self {
            task_ids: value.task_ids.iter().map(ToString::to_string).collect(),
            project_ids: value.project_ids.iter().map(ToString::to_string).collect(),
            section_ids: value.section_ids.iter().map(ToString::to_string).collect(),
            tag_ids: value.tag_ids.iter().map(ToString::to_string).collect(),
            template_ids: value.template_ids.iter().map(ToString::to_string).collect(),
            saved_filter_ids: value
                .saved_filter_ids
                .iter()
                .map(ToString::to_string)
                .collect(),
            comment_ids: value.comment_ids.iter().map(ToString::to_string).collect(),
            time_block_ids: value
                .time_block_ids
                .iter()
                .map(ToString::to_string)
                .collect(),
            time_slot_ids: value
                .time_slot_ids
                .iter()
                .map(ToString::to_string)
                .collect(),
            plugin_ids: value.plugin_ids.iter().map(ToString::to_string).collect(),
        }
    }
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct ResyncScopeDto {
    pub tasks: bool,
    pub catalog: bool,
    pub settings: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    #[schema(ignore)]
    pub plugins: bool,
}

impl From<ResyncScope> for ResyncScopeDto {
    fn from(value: ResyncScope) -> Self {
        Self {
            tasks: value.tasks,
            catalog: value.catalog,
            settings: value.settings,
            plugins: value.plugins,
        }
    }
}

/// Every event type this server emits in `CommittedEventDto.event_type`.
pub struct CommittedEventTypeDto;

impl utoipa::PartialSchema for CommittedEventTypeDto {
    fn schema() -> utoipa::openapi::RefOr<utoipa::openapi::schema::Schema> {
        utoipa::openapi::ObjectBuilder::new()
            .schema_type(utoipa::openapi::schema::Type::String)
            .enum_values(Some(junban_app::EventType::ALL.iter().copied()))
            .description(Some(
                "Every event type this server emits in `CommittedEventDto.event_type`.",
            ))
            .into()
    }
}

impl ToSchema for CommittedEventTypeDto {}

/// Full committed event envelope used by mutations and SSE.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct CommittedEventDto {
    pub revision: u64,
    #[schema(value_type = String, format = Uuid)]
    pub operation_id: String,
    /// Open string; `CommittedEventTypeDto` lists the types this server emits. A client
    /// that meets a type it does not know resyncs instead of failing.
    pub event_type: String,
    #[schema(value_type = String, format = DateTime)]
    pub occurred_at: Timestamp,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub primary: Option<ResourceRefDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snapshot: Option<ResourceSnapshotDto>,
    pub affected: AffectedIdsDto,
    pub resync: ResyncScopeDto,
}

impl From<CommittedEvent> for CommittedEventDto {
    fn from(event: CommittedEvent) -> Self {
        Self {
            revision: event.revision,
            operation_id: event.operation_id.to_string(),
            event_type: event.event_type.into_string(),
            occurred_at: event.occurred_at,
            primary: event.primary.map(Into::into),
            snapshot: event.snapshot.map(Into::into),
            affected: event.affected.into(),
            resync: event.resync.into(),
        }
    }
}

/// Mutation responses carry exactly one committed event. `newly_committed` is never exposed.
#[derive(Debug, Serialize, ToSchema)]
pub struct MutationResponse {
    pub event: CommittedEventDto,
    /// Present only for ordinary uncomplete so clients can distinguish an exact reversal.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uncomplete_outcome: Option<UncompleteOutcomeDto>,
}

impl From<CommittedMutation> for MutationResponse {
    fn from(mutation: CommittedMutation) -> Self {
        Self {
            event: mutation.event.into(),
            uncomplete_outcome: mutation.uncomplete_outcome.map(Into::into),
        }
    }
}

// ── parsers / misc ─────────────────────────────────────────────────────────

#[derive(Debug, Serialize, ToSchema)]
pub struct HealthResponse {
    pub status: &'static str,
    /// Random per-process id mirrored from private runtime metadata.
    pub instance_id: String,
    pub maintenance_active: bool,
    pub restart_required: bool,
}

/// Process-wide maintenance barrier snapshot.
#[derive(Debug, Serialize, ToSchema)]
pub struct MaintenanceStatusResponse {
    pub maintenance_active: bool,
    pub restart_required: bool,
    pub recovery_mode: bool,
    pub admitted_requests: usize,
}

/// Narrow recovery-mode status (no auth).
#[derive(Debug, Serialize, ToSchema)]
pub struct RecoveryStatusResponse {
    pub mode: &'static str,
    pub restart_required: bool,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ProfileResponse {
    pub revision: u64,
}

/// Atomic event-stream identity and head revision snapshot.
#[derive(Debug, Serialize, ToSchema)]
pub struct SyncStateResponse {
    pub event_epoch: String,
    pub revision: u64,
}

/// One-time response after a successful access-token rotation.
#[derive(Debug, Serialize, ToSchema)]
pub struct TokenRotationResponse {
    /// Fresh bearer token. Never logged or cached by intermediaries.
    pub token: String,
}

/// Issuable automation scope values.
pub use crate::authz::AutomationScope as AutomationScopeDto;

/// Authenticated principal kind (never includes ids, tokens, or secrets).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
#[schema(rename_all = "snake_case")]
pub enum PrincipalKindDto {
    Operator,
    Desktop,
    Automation,
}

/// Capability snapshot for the active bearer.
///
/// Operator always reports the full routine scope set (`read`, `write`, `data`).
/// Automation reports only the exact issued scopes. Identifiers and secrets are
/// intentionally omitted so CLI/MCP clients can filter tools without learning
/// credential identity material.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PrincipalResponse {
    pub kind: PrincipalKindDto,
    pub scopes: Vec<AutomationScopeDto>,
}

/// Public automation credential metadata (never includes secrets or hashes).
#[derive(Debug, Serialize, ToSchema)]
pub struct AutomationCredentialDto {
    pub id: String,
    pub label: String,
    #[schema(value_type = String, format = DateTime)]
    pub created_at: jiff::Timestamp,
    #[schema(value_type = Option<String>, format = DateTime, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<jiff::Timestamp>,
    pub scopes: Vec<AutomationScopeDto>,
}

impl From<crate::credentials::AutomationCredentialMetadata> for AutomationCredentialDto {
    fn from(value: crate::credentials::AutomationCredentialMetadata) -> Self {
        Self {
            id: value.id,
            label: value.label,
            created_at: value.created_at,
            expires_at: value.expires_at,
            scopes: value.scopes,
        }
    }
}

/// Operator-only list of automation credentials.
#[derive(Debug, Serialize, ToSchema)]
pub struct AutomationCredentialListResponse {
    pub credentials: Vec<AutomationCredentialDto>,
}

/// Operator-only create body. The client generates the id and one-time token.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateAutomationCredentialRequest {
    /// Client-generated credential UUID.
    pub id: String,
    /// Human label for operator listing.
    pub label: String,
    /// Exact scopes requested (duplicates rejected).
    pub scopes: Vec<AutomationScopeDto>,
    /// Optional expiry instant; must be strictly after creation time.
    #[schema(value_type = Option<String>, format = DateTime, nullable = true)]
    #[serde(default)]
    pub expires_at: Option<jiff::Timestamp>,
    /// Full high-entropy automation bearer. Persisted only as a one-way hash.
    pub token: String,
}

/// Effective Host allowlist (CLI hosts plus persisted extras).
#[derive(Debug, Serialize, ToSchema)]
pub struct HostListResponse {
    pub enabled: bool,
    pub hosts: Vec<String>,
    /// Listener/configuration authorities that cannot be removed via this endpoint.
    pub cli_hosts: Vec<String>,
    /// Persisted hostnames which can be replaced by a PUT.
    pub custom_hosts: Vec<String>,
}

/// Replace the persisted Host allowlist (CLI hosts are always retained).
#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct HostListRequest {
    /// Omit to replace only the retained hostnames without changing hosting's current state.
    #[serde(default)]
    pub enabled: Option<bool>,
    pub hosts: Vec<String>,
}

/// Bounded diagnostic ring snapshot.
#[derive(Debug, Serialize, ToSchema)]
pub struct DiagnosticsResponse {
    pub entries: Vec<crate::diagnostics::DiagnosticEntry>,
    /// Omitted if the store is unavailable; diagnostic entries remain readable.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(inline)]
    pub counts: Option<SupportCountsDto>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct SupportCountsDto {
    pub tasks: u64,
    pub plugins: u64,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ParseQuickEntryRequest {
    pub input: String,
    /// Include exact source spans for interactive editing. Omit for plain parsing.
    #[serde(default)]
    pub include_tokens: bool,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum QuickEntryFieldDto {
    DueDate,
    Priority,
    ProjectName,
    TagNames,
    EstimatedMinutes,
    Dread,
    Someday,
    Deadline,
    RecurrenceRule,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct QuickEntryTokenDto {
    pub field: QuickEntryFieldDto,
    /// Inclusive UTF-16 offset into the original input.
    pub start: u16,
    /// Exclusive UTF-16 offset into the original input.
    pub end: u16,
}

impl From<junban_domain::QuickEntryToken> for QuickEntryTokenDto {
    fn from(token: junban_domain::QuickEntryToken) -> Self {
        use junban_domain::QuickEntryField as Field;
        let field = match token.field {
            Field::DueDate => QuickEntryFieldDto::DueDate,
            Field::Priority => QuickEntryFieldDto::Priority,
            Field::ProjectName => QuickEntryFieldDto::ProjectName,
            Field::TagNames => QuickEntryFieldDto::TagNames,
            Field::EstimatedMinutes => QuickEntryFieldDto::EstimatedMinutes,
            Field::Dread => QuickEntryFieldDto::Dread,
            Field::Someday => QuickEntryFieldDto::Someday,
            Field::Deadline => QuickEntryFieldDto::Deadline,
            Field::RecurrenceRule => QuickEntryFieldDto::RecurrenceRule,
        };
        Self {
            field,
            start: token.start,
            end: token.end,
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct QuickEntryDto {
    pub title: String,
    #[schema(value_type = Option<String>, format = Date, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due_date: Option<Date>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due_time: Option<LocalDueTimeDto>,
    #[schema(minimum = 1, maximum = 4)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub priority: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_name: Option<String>,
    pub tag_names: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub estimated_minutes: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dread: Option<u8>,
    pub someday: bool,
    #[schema(value_type = Option<String>, format = DateTime, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deadline: Option<Timestamp>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recurrence_rule: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tokens: Option<Vec<QuickEntryTokenDto>>,
    /// Owner civil date used for this preview's relative dates.
    #[schema(value_type = Option<String>, format = Date)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub as_of_date: Option<Date>,
}

impl QuickEntryDto {
    pub fn from_entry(
        entry: QuickEntry,
        zone: &jiff::tz::TimeZone,
    ) -> Result<Self, ValidationError> {
        let (due_time, deadline) = entry.resolved_times(zone)?;
        Ok(Self {
            title: entry.title.to_string(),
            due_date: entry.due_date,
            due_time: due_time.as_ref().map(Into::into),
            priority: entry.priority.map(Priority::get),
            project_name: entry.project_name.map(|name| name.to_string()),
            tag_names: entry.tag_names.iter().map(ToString::to_string).collect(),
            estimated_minutes: entry.estimated_minutes.map(EstimatedMinutes::get),
            dread: entry.dread.map(DreadLevel::get),
            someday: entry.someday,
            deadline,
            recurrence_rule: entry.recurrence_rule.map(|rule| rule.to_string()),
            tokens: None,
            as_of_date: None,
        })
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ParseFilterRequest {
    pub input: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ParsedFilterResponse {
    pub filter: TaskFilterDto,
    pub sort: TaskSortDto,
    #[schema(value_type = String, format = Date)]
    pub as_of_date: Date,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TaskFilterDto {
    pub statuses: Vec<TaskStatusDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_name: Option<String>,
    #[schema(minimum = 1, maximum = 4)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub priority: Option<u8>,
    #[schema(value_type = Option<String>, format = Date, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due_before: Option<Date>,
    #[schema(value_type = Option<String>, format = Date, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due_after: Option<Date>,
    #[schema(value_type = Option<String>, format = Date, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due_on: Option<Date>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub someday: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub overdue: Option<bool>,
    pub tag_names: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub search: Option<String>,
}

impl From<TaskQuery> for ParsedFilterResponse {
    fn from(query: TaskQuery) -> Self {
        // as_of_date is filled by the route using the request-local server date.
        Self {
            filter: TaskFilterDto {
                statuses: query.filter.statuses.into_iter().map(Into::into).collect(),
                project_name: query.filter.project_name.map(|name| name.to_string()),
                priority: query.filter.priority.map(Priority::get),
                due_before: query.filter.due_before,
                due_after: query.filter.due_after,
                due_on: query.filter.due_on,
                someday: query.filter.someday,
                overdue: query.filter.overdue,
                tag_names: query
                    .filter
                    .tag_names
                    .iter()
                    .map(ToString::to_string)
                    .collect(),
                search: query.filter.search,
            },
            sort: query.sort.into(),
            as_of_date: Date::constant(1970, 1, 1),
        }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ParseTextImportRequest {
    pub input: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TextImportDraftDto {
    pub title: String,
    pub completed: bool,
    pub description: String,
}

impl From<TextImportDraft> for TextImportDraftDto {
    fn from(draft: TextImportDraft) -> Self {
        Self {
            title: draft.title.to_string(),
            completed: draft.completed,
            description: draft.description.to_string(),
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TextImportResponse {
    pub drafts: Vec<TextImportDraftDto>,
}

// ── reminders ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ReminderChannelDto {
    InApp,
    WebNotification,
    Sound,
    Native,
}

impl From<junban_domain::ReminderChannel> for ReminderChannelDto {
    fn from(value: junban_domain::ReminderChannel) -> Self {
        match value {
            junban_domain::ReminderChannel::InApp => Self::InApp,
            junban_domain::ReminderChannel::WebNotification => Self::WebNotification,
            junban_domain::ReminderChannel::Sound => Self::Sound,
            junban_domain::ReminderChannel::Native => Self::Native,
        }
    }
}

impl From<ReminderChannelDto> for junban_domain::ReminderChannel {
    fn from(value: ReminderChannelDto) -> Self {
        match value {
            ReminderChannelDto::InApp => Self::InApp,
            ReminderChannelDto::WebNotification => Self::WebNotification,
            ReminderChannelDto::Sound => Self::Sound,
            ReminderChannelDto::Native => Self::Native,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ReminderOccurrenceStateDto {
    Pending,
    Claimed,
    Delivered,
    Failed,
    Cancelled,
}

impl From<junban_domain::ReminderOccurrenceState> for ReminderOccurrenceStateDto {
    fn from(value: junban_domain::ReminderOccurrenceState) -> Self {
        match value {
            junban_domain::ReminderOccurrenceState::Pending => Self::Pending,
            junban_domain::ReminderOccurrenceState::Claimed => Self::Claimed,
            junban_domain::ReminderOccurrenceState::Delivered => Self::Delivered,
            junban_domain::ReminderOccurrenceState::Failed => Self::Failed,
            junban_domain::ReminderOccurrenceState::Cancelled => Self::Cancelled,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ReminderFailureCodeDto {
    PermissionDenied,
    TemporarilyUnavailable,
    ChannelFailed,
    OwnerLost,
}

impl From<ReminderFailureCodeDto> for junban_domain::ReminderFailureCode {
    fn from(value: ReminderFailureCodeDto) -> Self {
        match value {
            ReminderFailureCodeDto::PermissionDenied => Self::PermissionDenied,
            ReminderFailureCodeDto::TemporarilyUnavailable => Self::TemporarilyUnavailable,
            ReminderFailureCodeDto::ChannelFailed => Self::ChannelFailed,
            ReminderFailureCodeDto::OwnerLost => Self::OwnerLost,
        }
    }
}

impl From<junban_domain::ReminderFailureCode> for ReminderFailureCodeDto {
    fn from(value: junban_domain::ReminderFailureCode) -> Self {
        match value {
            junban_domain::ReminderFailureCode::PermissionDenied => Self::PermissionDenied,
            junban_domain::ReminderFailureCode::TemporarilyUnavailable => {
                Self::TemporarilyUnavailable
            }
            junban_domain::ReminderFailureCode::ChannelFailed => Self::ChannelFailed,
            junban_domain::ReminderFailureCode::OwnerLost => Self::OwnerLost,
        }
    }
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct ReminderOccurrenceDto {
    #[schema(value_type = String, format = Uuid)]
    pub task_id: String,
    #[schema(value_type = String, format = DateTime)]
    pub remind_at: Timestamp,
    pub state: ReminderOccurrenceStateDto,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub claim_term: Option<String>,
    #[schema(value_type = Option<String>, format = DateTime, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub claim_expires_at: Option<Timestamp>,
    pub attempts: u32,
    #[schema(value_type = Option<String>, format = DateTime, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_attempt_at: Option<Timestamp>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub terminal_channel: Option<ReminderChannelDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub terminal_error_code: Option<ReminderFailureCodeDto>,
    #[schema(value_type = String, format = DateTime)]
    pub created_at: Timestamp,
    #[schema(value_type = String, format = DateTime)]
    pub updated_at: Timestamp,
}

impl From<junban_domain::ReminderOccurrence> for ReminderOccurrenceDto {
    fn from(value: junban_domain::ReminderOccurrence) -> Self {
        Self {
            task_id: value.task_id.to_string(),
            remind_at: value.remind_at,
            state: value.state.into(),
            claim_term: value.claim_term.map(|term| term.as_str().to_owned()),
            claim_expires_at: value.claim_expires_at,
            attempts: value.attempts,
            next_attempt_at: value.next_attempt_at,
            terminal_channel: value.terminal_channel.map(Into::into),
            terminal_error_code: value.terminal_error_code.map(Into::into),
            created_at: value.created_at,
            updated_at: value.updated_at,
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ReminderListResponse {
    pub reminders: Vec<ReminderOccurrenceDto>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RescheduleReminderRequest {
    /// Set or replace the reminder at this RFC 3339 instant with offset or Z. Does not change the due date.
    #[schema(value_type = String, format = DateTime)]
    pub remind_at: Timestamp,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AcquireReminderLeaseRequest {
    /// Positive bounded TTL in seconds. Omitted uses the service default (90).
    #[serde(default)]
    pub lease_secs: Option<u64>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RenewReminderLeaseRequest {
    pub fence_term: String,
    #[serde(default)]
    pub lease_secs: Option<u64>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ReleaseReminderLeaseRequest {
    pub fence_term: String,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ClaimRemindersRequest {
    pub fence_term: String,
    /// Claim batch size in `1..=100`. Defaults to 20 when omitted.
    #[schema(minimum = 1, maximum = 100)]
    #[serde(default)]
    pub limit: Option<u32>,
    #[serde(default)]
    pub claim_secs: Option<u64>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SettleReminderDeliveredRequest {
    pub fence_term: String,
    #[schema(value_type = String, format = Uuid)]
    pub task_id: String,
    #[schema(value_type = String, format = DateTime)]
    pub remind_at: Timestamp,
    /// Exact `claim_attempt` from the claim response for this occurrence.
    pub claim_attempt: u32,
    pub channel: ReminderChannelDto,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SettleReminderFailedRequest {
    pub fence_term: String,
    #[schema(value_type = String, format = Uuid)]
    pub task_id: String,
    #[schema(value_type = String, format = DateTime)]
    pub remind_at: Timestamp,
    /// Exact `claim_attempt` from the claim response for this occurrence.
    pub claim_attempt: u32,
    pub error: ReminderFailureCodeDto,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct MarkOwnerLostRemindersRequest {
    pub fence_term: String,
    /// Batch size in `1..=100`. Defaults to 20 when omitted.
    #[schema(minimum = 1, maximum = 100)]
    #[serde(default)]
    pub limit: Option<u32>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct ReminderDeliveryLeaseDto {
    pub fence_term: String,
    #[schema(value_type = String, format = DateTime)]
    pub expires_at: Timestamp,
    #[schema(value_type = String, format = DateTime)]
    pub updated_at: Timestamp,
}

impl From<junban_domain::ReminderDeliveryLease> for ReminderDeliveryLeaseDto {
    fn from(value: junban_domain::ReminderDeliveryLease) -> Self {
        Self {
            fence_term: value.fence_term.as_str().to_owned(),
            expires_at: value.expires_at,
            updated_at: value.updated_at,
        }
    }
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct ClaimedReminderDto {
    #[schema(value_type = String, format = Uuid)]
    pub task_id: String,
    #[schema(value_type = String, format = DateTime)]
    pub remind_at: Timestamp,
    pub claim_term: String,
    #[schema(value_type = String, format = DateTime)]
    pub claim_expires_at: Timestamp,
    /// Durable attempt generation that settle must echo exactly.
    pub claim_attempt: u32,
}

impl From<junban_domain::ClaimedReminder> for ClaimedReminderDto {
    fn from(value: junban_domain::ClaimedReminder) -> Self {
        Self {
            task_id: value.task_id.to_string(),
            remind_at: value.remind_at,
            claim_term: value.claim_term.as_str().to_owned(),
            claim_expires_at: value.claim_expires_at,
            claim_attempt: value.claim_attempt,
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ClaimRemindersResponse {
    pub reminders: Vec<ClaimedReminderDto>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct MarkOwnerLostRemindersResponse {
    pub marked: u32,
}

// ── planning / analytics reads ─────────────────────────────────────────────

#[derive(Debug, Serialize, ToSchema)]
pub struct CalendarTasksResponse {
    pub tasks: Vec<TaskDto>,
    pub revision: u64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct DailyPlanResponse {
    /// Server-local civil date used to derive this plan.
    #[schema(value_type = String, format = Date)]
    pub as_of_date: Date,
    #[schema(value_type = Vec<String>, format = Uuid)]
    pub overdue_task_ids: Vec<String>,
    pub overdue_tasks: Vec<TaskDto>,
    #[schema(value_type = Vec<String>, format = Uuid)]
    pub focus_task_ids: Vec<String>,
    pub focus_tasks: Vec<TaskDto>,
    pub estimated_total_minutes: u32,
    pub capacity_minutes: u32,
    pub revision: u64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct EndOfDayResponse {
    /// Server-local civil date used to derive this review.
    #[schema(value_type = String, format = Date)]
    pub as_of_date: Date,
    #[schema(value_type = Vec<String>, format = Uuid)]
    pub win_task_ids: Vec<String>,
    pub win_tasks: Vec<TaskDto>,
    #[schema(value_type = Vec<String>, format = Uuid)]
    pub carry_over_task_ids: Vec<String>,
    pub carry_over_tasks: Vec<TaskDto>,
    #[schema(value_type = Vec<String>, format = Uuid)]
    pub tomorrow_task_ids: Vec<String>,
    pub tomorrow_tasks: Vec<TaskDto>,
    pub tomorrow_estimated_minutes: u32,
    pub completion_rate_percent: u32,
    pub capacity_minutes: u32,
    pub revision: u64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum WeekStartDto {
    Sunday,
    Monday,
    Saturday,
}

impl From<WeekStart> for WeekStartDto {
    fn from(value: WeekStart) -> Self {
        match value {
            WeekStart::Sunday => Self::Sunday,
            WeekStart::Monday => Self::Monday,
            WeekStart::Saturday => Self::Saturday,
        }
    }
}

impl From<WeekStartDto> for WeekStart {
    fn from(value: WeekStartDto) -> Self {
        match value {
            WeekStartDto::Sunday => Self::Sunday,
            WeekStartDto::Monday => Self::Monday,
            WeekStartDto::Saturday => Self::Saturday,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CompletionTimeBucketDto {
    Morning,
    Afternoon,
    Evening,
    Night,
}

impl From<CompletionTimeBucket> for CompletionTimeBucketDto {
    fn from(value: CompletionTimeBucket) -> Self {
        match value {
            CompletionTimeBucket::Morning => Self::Morning,
            CompletionTimeBucket::Afternoon => Self::Afternoon,
            CompletionTimeBucket::Evening => Self::Evening,
            CompletionTimeBucket::Night => Self::Night,
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct CompletionTimeBucketsDto {
    pub morning: u32,
    pub afternoon: u32,
    pub evening: u32,
    pub night: u32,
}

impl From<CompletionTimeBuckets> for CompletionTimeBucketsDto {
    fn from(value: CompletionTimeBuckets) -> Self {
        Self {
            morning: value.morning,
            afternoon: value.afternoon,
            evening: value.evening,
            night: value.night,
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct WeeklyDayStatsDto {
    #[schema(value_type = String, format = Date)]
    pub date: Date,
    pub completed: u32,
    pub created: u32,
}

impl From<WeeklyDayStats> for WeeklyDayStatsDto {
    fn from(value: WeeklyDayStats) -> Self {
        Self {
            date: value.date,
            completed: value.completed,
            created: value.created,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum NeglectedProjectReasonDto {
    OverdueTasks,
    NoActivity,
}

impl From<NeglectedProjectReason> for NeglectedProjectReasonDto {
    fn from(value: NeglectedProjectReason) -> Self {
        match value {
            NeglectedProjectReason::OverdueTasks => Self::OverdueTasks,
            NeglectedProjectReason::NoActivity => Self::NoActivity,
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct NeglectedProjectFactDto {
    #[schema(value_type = String, format = Uuid)]
    pub project_id: String,
    pub overdue_count: u32,
    pub reason: NeglectedProjectReasonDto,
}

impl From<NeglectedProjectFact> for NeglectedProjectFactDto {
    fn from(value: NeglectedProjectFact) -> Self {
        Self {
            project_id: value.project_id.to_string(),
            overdue_count: value.overdue_count,
            reason: value.reason.into(),
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum WeeklySuggestionDto {
    TackleOverdue {
        count: u32,
    },
    CheckNeglected {
        #[schema(value_type = Vec<String>, format = Uuid)]
        project_ids: Vec<String>,
    },
    CreatedMoreThanCompleted,
    KeepStreak {
        days: u32,
    },
}

impl From<WeeklySuggestion> for WeeklySuggestionDto {
    fn from(value: WeeklySuggestion) -> Self {
        match value {
            WeeklySuggestion::TackleOverdue { count } => Self::TackleOverdue { count },
            WeeklySuggestion::CheckNeglected { project_ids } => Self::CheckNeglected {
                project_ids: project_ids.into_iter().map(|id| id.to_string()).collect(),
            },
            WeeklySuggestion::CreatedMoreThanCompleted => Self::CreatedMoreThanCompleted,
            WeeklySuggestion::KeepStreak { days } => Self::KeepStreak { days },
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct WeeklyReviewResponse {
    /// Server-local civil date used to derive this review.
    #[schema(value_type = String, format = Date)]
    pub as_of_date: Date,
    #[schema(value_type = String, format = Date)]
    pub week_start: Date,
    #[schema(value_type = String, format = Date)]
    pub week_end: Date,
    pub daily: Vec<WeeklyDayStatsDto>,
    pub created_count: u32,
    pub completed_count: u32,
    pub cancelled_count: u32,
    pub completion_rate_percent: u32,
    #[schema(value_type = Option<String>, format = Date, nullable = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub busiest_day: Option<Date>,
    pub completion_time_buckets: CompletionTimeBucketsDto,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dominant_completion_bucket: Option<CompletionTimeBucketDto>,
    #[schema(value_type = Vec<String>, format = Uuid)]
    pub top_accomplishment_ids: Vec<String>,
    pub top_accomplishment_tasks: Vec<TaskDto>,
    #[schema(value_type = Vec<String>, format = Uuid)]
    pub overdue_task_ids: Vec<String>,
    pub overdue_tasks: Vec<TaskDto>,
    pub neglected_projects: Vec<NeglectedProjectFactDto>,
    pub streak_days: u32,
    pub suggestions: Vec<WeeklySuggestionDto>,
    pub revision: u64,
}

impl WeeklyReviewResponse {
    pub fn from_page(page: junban_app::WeeklyReviewPage, as_of_date: Date) -> Self {
        let WeeklyReviewSummary {
            week_start,
            week_end,
            daily,
            created_count,
            completed_count,
            cancelled_count,
            completion_rate_percent,
            busiest_day,
            completion_time_buckets,
            dominant_completion_bucket,
            top_accomplishment_ids,
            overdue_task_ids,
            neglected_projects,
            streak_days,
            suggestions,
        } = page.summary;
        Self {
            as_of_date,
            week_start,
            week_end,
            daily: daily.into_iter().map(Into::into).collect(),
            created_count,
            completed_count,
            cancelled_count,
            completion_rate_percent,
            busiest_day,
            completion_time_buckets: completion_time_buckets.into(),
            dominant_completion_bucket: dominant_completion_bucket.map(Into::into),
            top_accomplishment_ids: top_accomplishment_ids
                .into_iter()
                .map(|id| id.to_string())
                .collect(),
            top_accomplishment_tasks: page
                .top_accomplishment_tasks
                .into_iter()
                .map(Into::into)
                .collect(),
            overdue_task_ids: overdue_task_ids
                .into_iter()
                .map(|id| id.to_string())
                .collect(),
            overdue_tasks: page.overdue_tasks.into_iter().map(Into::into).collect(),
            neglected_projects: neglected_projects.into_iter().map(Into::into).collect(),
            streak_days,
            suggestions: suggestions.into_iter().map(Into::into).collect(),
            revision: page.revision,
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct DailyStatBucketDto {
    #[schema(value_type = String, format = Date)]
    pub date: Date,
    pub completions: u32,
    pub creations: u32,
    pub completion_minutes: u32,
}

impl From<DailyStatBucket> for DailyStatBucketDto {
    fn from(value: DailyStatBucket) -> Self {
        Self {
            date: value.date,
            completions: value.completions,
            creations: value.creations,
            completion_minutes: value.completion_minutes,
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct StatsResponse {
    #[schema(value_type = String, format = Date)]
    pub from: Date,
    #[schema(value_type = String, format = Date)]
    pub to: Date,
    pub days: Vec<DailyStatBucketDto>,
    pub total_completions: u32,
    pub total_creations: u32,
    pub total_completion_minutes: u32,
    pub current_streak_days: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub estimate_accuracy_percent: Option<u32>,
    pub estimate_accuracy_samples: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub average_estimated_minutes: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub average_actual_minutes: Option<u32>,
    pub revision: u64,
}

impl StatsResponse {
    pub fn from_page(page: junban_app::StatsPage) -> Self {
        let StatsSummary {
            from,
            to,
            days,
            total_completions,
            total_creations,
            total_completion_minutes,
            current_streak_days,
            estimate_accuracy_percent,
            estimate_accuracy_samples,
            average_estimated_minutes,
            average_actual_minutes,
        } = page.summary;
        Self {
            from,
            to,
            days: days.into_iter().map(Into::into).collect(),
            total_completions,
            total_creations,
            total_completion_minutes,
            current_streak_days,
            estimate_accuracy_percent,
            estimate_accuracy_samples,
            average_estimated_minutes,
            average_actual_minutes,
            revision: page.revision,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum NudgeRuleKindDto {
    Overdue,
    ApproachingDeadline,
    StaleTask,
    EmptyToday,
    OverloadedDay,
}

impl From<NudgeRuleKind> for NudgeRuleKindDto {
    fn from(value: NudgeRuleKind) -> Self {
        match value {
            NudgeRuleKind::Overdue => Self::Overdue,
            NudgeRuleKind::ApproachingDeadline => Self::ApproachingDeadline,
            NudgeRuleKind::StaleTask => Self::StaleTask,
            NudgeRuleKind::EmptyToday => Self::EmptyToday,
            NudgeRuleKind::OverloadedDay => Self::OverloadedDay,
        }
    }
}

impl From<NudgeRuleKindDto> for NudgeRuleKind {
    fn from(value: NudgeRuleKindDto) -> Self {
        match value {
            NudgeRuleKindDto::Overdue => Self::Overdue,
            NudgeRuleKindDto::ApproachingDeadline => Self::ApproachingDeadline,
            NudgeRuleKindDto::StaleTask => Self::StaleTask,
            NudgeRuleKindDto::EmptyToday => Self::EmptyToday,
            NudgeRuleKindDto::OverloadedDay => Self::OverloadedDay,
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct NudgeRuleFactsDto {
    pub kind: NudgeRuleKindDto,
    #[schema(value_type = Vec<String>, format = Uuid)]
    pub task_ids: Vec<String>,
    pub has_more: bool,
}

impl From<NudgeRuleFacts> for NudgeRuleFactsDto {
    fn from(value: NudgeRuleFacts) -> Self {
        Self {
            kind: value.kind.into(),
            task_ids: value
                .task_ids
                .into_iter()
                .map(|id| id.to_string())
                .collect(),
            has_more: value.has_more,
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct NudgesResponse {
    pub rules: Vec<NudgeRuleFactsDto>,
    pub has_more: bool,
    pub tasks: Vec<TaskDto>,
    pub revision: u64,
}

impl NudgesResponse {
    pub fn from_page(page: junban_app::NudgesPage) -> Self {
        let NudgeFacts { rules, has_more } = page.facts;
        Self {
            rules: rules.into_iter().map(Into::into).collect(),
            has_more,
            tasks: page.tasks.into_iter().map(Into::into).collect(),
            revision: page.revision,
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TemporalSettingsResponse {
    pub time_zone: String,
    pub capacity_minutes: u32,
    pub week_start: WeekStartDto,
    pub nudges_enabled: bool,
    pub eat_the_frog_enabled: bool,
    pub task_jar_enabled: bool,
}

impl From<junban_app::TemporalSettings> for TemporalSettingsResponse {
    fn from(value: junban_app::TemporalSettings) -> Self {
        Self {
            time_zone: value.time_zone,
            capacity_minutes: value.capacity_minutes,
            week_start: value.week_start.into(),
            nudges_enabled: value.nudges_enabled,
            eat_the_frog_enabled: value.eat_the_frog_enabled,
            task_jar_enabled: value.task_jar_enabled,
        }
    }
}

// ── settings ───────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ThemeDto {
    System,
    Light,
    Dark,
    Nord,
}

impl From<Theme> for ThemeDto {
    fn from(value: Theme) -> Self {
        match value {
            Theme::System => Self::System,
            Theme::Light => Self::Light,
            Theme::Dark => Self::Dark,
            Theme::Nord => Self::Nord,
        }
    }
}

impl From<ThemeDto> for Theme {
    fn from(value: ThemeDto) -> Self {
        match value {
            ThemeDto::System => Self::System,
            ThemeDto::Light => Self::Light,
            ThemeDto::Dark => Self::Dark,
            ThemeDto::Nord => Self::Nord,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum DensityDto {
    Compact,
    Default,
    Comfortable,
}

impl From<Density> for DensityDto {
    fn from(value: Density) -> Self {
        match value {
            Density::Compact => Self::Compact,
            Density::Default => Self::Default,
            Density::Comfortable => Self::Comfortable,
        }
    }
}

impl From<DensityDto> for Density {
    fn from(value: DensityDto) -> Self {
        match value {
            DensityDto::Compact => Self::Compact,
            DensityDto::Default => Self::Default,
            DensityDto::Comfortable => Self::Comfortable,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum FontSizeDto {
    Small,
    Medium,
    Large,
}

impl From<FontSize> for FontSizeDto {
    fn from(value: FontSize) -> Self {
        match value {
            FontSize::Small => Self::Small,
            FontSize::Medium => Self::Medium,
            FontSize::Large => Self::Large,
        }
    }
}

impl From<FontSizeDto> for FontSize {
    fn from(value: FontSizeDto) -> Self {
        match value {
            FontSizeDto::Small => Self::Small,
            FontSizeDto::Medium => Self::Medium,
            FontSizeDto::Large => Self::Large,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum FontFamilyDto {
    Outfit,
    Inter,
    System,
}

impl From<FontFamily> for FontFamilyDto {
    fn from(value: FontFamily) -> Self {
        match value {
            FontFamily::Outfit => Self::Outfit,
            FontFamily::Inter => Self::Inter,
            FontFamily::System => Self::System,
        }
    }
}

impl From<FontFamilyDto> for FontFamily {
    fn from(value: FontFamilyDto) -> Self {
        match value {
            FontFamilyDto::Outfit => Self::Outfit,
            FontFamilyDto::Inter => Self::Inter,
            FontFamilyDto::System => Self::System,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CalendarDefaultDto {
    Day,
    Week,
    Month,
}

impl From<CalendarDefault> for CalendarDefaultDto {
    fn from(value: CalendarDefault) -> Self {
        match value {
            CalendarDefault::Day => Self::Day,
            CalendarDefault::Week => Self::Week,
            CalendarDefault::Month => Self::Month,
        }
    }
}

impl From<CalendarDefaultDto> for CalendarDefault {
    fn from(value: CalendarDefaultDto) -> Self {
        match value {
            CalendarDefaultDto::Day => Self::Day,
            CalendarDefaultDto::Week => Self::Week,
            CalendarDefaultDto::Month => Self::Month,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum DateFormatDto {
    Relative,
    Short,
    Long,
    Iso,
}

impl From<DateFormat> for DateFormatDto {
    fn from(value: DateFormat) -> Self {
        match value {
            DateFormat::Relative => Self::Relative,
            DateFormat::Short => Self::Short,
            DateFormat::Long => Self::Long,
            DateFormat::Iso => Self::Iso,
        }
    }
}

impl From<DateFormatDto> for DateFormat {
    fn from(value: DateFormatDto) -> Self {
        match value {
            DateFormatDto::Relative => Self::Relative,
            DateFormatDto::Short => Self::Short,
            DateFormatDto::Long => Self::Long,
            DateFormatDto::Iso => Self::Iso,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum TimeFormatDto {
    H24,
    H12,
}

impl From<TimeFormat> for TimeFormatDto {
    fn from(value: TimeFormat) -> Self {
        match value {
            TimeFormat::H24 => Self::H24,
            TimeFormat::H12 => Self::H12,
        }
    }
}

impl From<TimeFormatDto> for TimeFormat {
    fn from(value: TimeFormatDto) -> Self {
        match value {
            TimeFormatDto::H24 => Self::H24,
            TimeFormatDto::H12 => Self::H12,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkHoursDto {
    pub start_minute: u16,
    pub end_minute: u16,
}

impl From<WorkHours> for WorkHoursDto {
    fn from(value: WorkHours) -> Self {
        Self {
            start_minute: value.start_minute,
            end_minute: value.end_minute,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NudgeRuleSettingsDto {
    pub kind: NudgeRuleKindDto,
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub threshold: Option<u32>,
}

impl From<NudgeRuleSettings> for NudgeRuleSettingsDto {
    fn from(value: NudgeRuleSettings) -> Self {
        Self {
            kind: value.kind.into(),
            enabled: value.enabled,
            threshold: value.threshold,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct KeyboardShortcutDto {
    pub action: String,
    pub chord: String,
}

impl From<KeyboardShortcut> for KeyboardShortcutDto {
    fn from(value: KeyboardShortcut) -> Self {
        Self {
            action: value.action,
            chord: value.chord,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AppearanceSettingsDto {
    pub theme: ThemeDto,
    #[schema(pattern = r"^#[0-9A-Fa-f]{6}$")]
    pub accent: String,
    pub density: DensityDto,
    pub font_size: FontSizeDto,
    pub font_family: FontFamilyDto,
    pub reduced_motion: bool,
}

impl From<AppearanceSettings> for AppearanceSettingsDto {
    fn from(value: AppearanceSettings) -> Self {
        Self {
            theme: value.theme.into(),
            accent: value.accent.to_string(),
            density: value.density.into(),
            font_size: value.font_size.into(),
            font_family: value.font_family.into(),
            reduced_motion: value.reduced_motion,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct DateTimeSettingsDto {
    pub week_start: WeekStartDto,
    pub calendar_default: CalendarDefaultDto,
    pub date_format: DateFormatDto,
    pub time_format: TimeFormatDto,
}

impl From<DateTimeSettings> for DateTimeSettingsDto {
    fn from(value: DateTimeSettings) -> Self {
        Self {
            week_start: value.week_start.into(),
            calendar_default: value.calendar_default.into(),
            date_format: value.date_format.into(),
            time_format: value.time_format.into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TaskDefaultsDto {
    #[schema(minimum = 1, maximum = 4)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_priority: Option<u8>,
    pub default_view: TaskViewPresetDto,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_estimated_minutes: Option<u32>,
    pub confirm_before_delete: bool,
}

impl From<TaskDefaults> for TaskDefaultsDto {
    fn from(value: TaskDefaults) -> Self {
        Self {
            default_priority: value.default_priority.map(Priority::get),
            default_view: value.default_view.into(),
            default_estimated_minutes: value.default_estimated_minutes.map(EstimatedMinutes::get),
            confirm_before_delete: value.confirm_before_delete,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NotificationSettingsDto {
    pub channels: Vec<ReminderChannelDto>,
    pub sound_enabled: bool,
    pub volume_percent: u8,
    pub task_completed_sound: bool,
    pub task_created_sound: bool,
    pub task_deleted_sound: bool,
    pub reminder_sound: bool,
}

impl From<NotificationSettings> for NotificationSettingsDto {
    fn from(value: NotificationSettings) -> Self {
        Self {
            channels: value
                .channels
                .as_slice()
                .iter()
                .copied()
                .map(Into::into)
                .collect(),
            sound_enabled: value.sound_enabled,
            volume_percent: value.volume_percent.get(),
            task_completed_sound: value.task_completed_sound,
            task_created_sound: value.task_created_sound,
            task_deleted_sound: value.task_deleted_sound,
            reminder_sound: value.reminder_sound,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct FeatureSettingsDto {
    pub nudges_enabled: bool,
    pub eat_the_frog_enabled: bool,
    pub task_jar_enabled: bool,
    pub focus_mode_enabled: bool,
    pub daily_planning_enabled: bool,
    pub weekly_review_enabled: bool,
}

impl From<FeatureSettings> for FeatureSettingsDto {
    fn from(value: FeatureSettings) -> Self {
        Self {
            nudges_enabled: value.nudges_enabled,
            eat_the_frog_enabled: value.eat_the_frog_enabled,
            task_jar_enabled: value.task_jar_enabled,
            focus_mode_enabled: value.focus_mode_enabled,
            daily_planning_enabled: value.daily_planning_enabled,
            weekly_review_enabled: value.weekly_review_enabled,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PlanningSettingsDto {
    pub capacity_minutes: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub work_hours: Option<WorkHoursDto>,
    pub nudge_rules: Vec<NudgeRuleSettingsDto>,
}

impl From<PlanningSettings> for PlanningSettingsDto {
    fn from(value: PlanningSettings) -> Self {
        Self {
            capacity_minutes: value.capacity_minutes,
            work_hours: value.work_hours.map(Into::into),
            nudge_rules: value.nudge_rules.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CaptureShortcutDto {
    pub enabled: bool,
    pub accelerator: String,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct WorkflowSettingsDto {
    pub sections_enabled: bool,
    pub board_enabled: bool,
    pub deadlines_enabled: bool,
    pub duration_enabled: bool,
    pub comments_enabled: bool,
    pub chords_enabled: bool,
    pub filters_enabled: bool,
}

impl From<junban_domain::WorkflowSettings> for WorkflowSettingsDto {
    fn from(value: junban_domain::WorkflowSettings) -> Self {
        Self {
            sections_enabled: value.sections_enabled,
            board_enabled: value.board_enabled,
            deadlines_enabled: value.deadlines_enabled,
            duration_enabled: value.duration_enabled,
            comments_enabled: value.comments_enabled,
            chords_enabled: value.chords_enabled,
            filters_enabled: value.filters_enabled,
        }
    }
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkflowPatchDto {
    pub sections_enabled: Option<bool>,
    pub board_enabled: Option<bool>,
    pub deadlines_enabled: Option<bool>,
    pub duration_enabled: Option<bool>,
    pub comments_enabled: Option<bool>,
    pub chords_enabled: Option<bool>,
    pub filters_enabled: Option<bool>,
}

impl From<WorkflowPatchDto> for junban_domain::WorkflowPatch {
    fn from(value: WorkflowPatchDto) -> Self {
        Self {
            sections_enabled: value.sections_enabled,
            board_enabled: value.board_enabled,
            deadlines_enabled: value.deadlines_enabled,
            duration_enabled: value.duration_enabled,
            comments_enabled: value.comments_enabled,
            chords_enabled: value.chords_enabled,
            filters_enabled: value.filters_enabled,
        }
    }
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct TimeblockingSettingsDto {
    #[schema(minimum = 1, maximum = 7)]
    pub columns: u8,
    /// Grid spacing in minutes: 15, 30 or 60.
    pub grid_interval_minutes: u8,
    /// Length of an unsized block in minutes: 15, 30, 45, 60, 90 or 120.
    pub default_duration_minutes: u8,
}

impl From<junban_domain::TimeblockingSettings> for TimeblockingSettingsDto {
    fn from(value: junban_domain::TimeblockingSettings) -> Self {
        Self {
            columns: value.columns,
            grid_interval_minutes: value.grid_interval_minutes,
            default_duration_minutes: value.default_duration_minutes,
        }
    }
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TimeblockingPatchDto {
    #[schema(minimum = 1, maximum = 7)]
    pub columns: Option<u8>,
    /// Grid spacing in minutes: 15, 30 or 60.
    pub grid_interval_minutes: Option<u8>,
    /// Length of an unsized block in minutes: 15, 30, 45, 60, 90 or 120.
    pub default_duration_minutes: Option<u8>,
}

impl From<TimeblockingPatchDto> for junban_domain::TimeblockingPatch {
    fn from(value: TimeblockingPatchDto) -> Self {
        Self {
            columns: value.columns,
            grid_interval_minutes: value.grid_interval_minutes,
            default_duration_minutes: value.default_duration_minutes,
        }
    }
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct FavoriteViewPatchDto {
    pub view: String,
    pub favorite: bool,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct AppSettingsResponse {
    pub capture_shortcut: CaptureShortcutDto,
    pub appearance: AppearanceSettingsDto,
    pub date_time: DateTimeSettingsDto,
    pub task_defaults: TaskDefaultsDto,
    pub notifications: NotificationSettingsDto,
    pub features: FeatureSettingsDto,
    pub workflow: WorkflowSettingsDto,
    pub timeblocking: TimeblockingSettingsDto,
    pub favorite_views: Vec<String>,
    pub visible_views: Vec<String>,
    pub frog_morning_only: bool,
    pub planning: PlanningSettingsDto,
    pub keyboard_shortcuts: Vec<KeyboardShortcutDto>,
}

impl From<AppSettings> for AppSettingsResponse {
    fn from(value: AppSettings) -> Self {
        Self {
            capture_shortcut: CaptureShortcutDto {
                enabled: value.capture_shortcut.enabled,
                accelerator: value.capture_shortcut.accelerator,
            },
            appearance: value.appearance.into(),
            date_time: value.date_time.into(),
            task_defaults: value.task_defaults.into(),
            notifications: value.notifications.into(),
            features: value.features.into(),
            workflow: value.workflow.into(),
            timeblocking: value.timeblocking.into(),
            favorite_views: value.favorite_views,
            visible_views: value.visible_views,
            frog_morning_only: value.frog_morning_only,
            planning: value.planning.into(),
            keyboard_shortcuts: value
                .keyboard_shortcuts
                .into_iter()
                .map(Into::into)
                .collect(),
        }
    }
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SettingsFieldsDto {
    pub theme: Option<ThemeDto>,
    #[schema(value_type = Option<String>)]
    pub accent: Option<HexColor>,
    pub work_start_minute: Option<u16>,
    pub work_end_minute: Option<u16>,
    pub nudges_enabled: Option<bool>,
    pub eat_the_frog_enabled: Option<bool>,
    /// Replace which rules are enabled, preserving their thresholds.
    pub enabled_nudges: Option<Vec<NudgeRuleKindDto>>,
}

impl From<SettingsFieldsDto> for junban_domain::SettingsFields {
    fn from(fields: SettingsFieldsDto) -> Self {
        Self {
            theme: fields.theme.map(Into::into),
            accent: fields.accent,
            work_start_minute: fields.work_start_minute,
            work_end_minute: fields.work_end_minute,
            nudges_enabled: fields.nudges_enabled,
            eat_the_frog_enabled: fields.eat_the_frog_enabled,
            enabled_nudges: fields
                .enabled_nudges
                .map(|kinds| kinds.into_iter().map(Into::into).collect()),
        }
    }
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PatchSettingsRequest {
    /// Change only the supplied controls, after applying any full sections.
    pub fields: Option<SettingsFieldsDto>,
    #[serde(default)]
    pub appearance: Option<AppearanceSettingsDto>,
    #[serde(default)]
    pub date_time: Option<DateTimeSettingsDto>,
    #[serde(default)]
    pub task_defaults: Option<TaskDefaultsDto>,
    #[serde(default)]
    pub notifications: Option<NotificationSettingsDto>,
    #[serde(default)]
    pub features: Option<FeatureSettingsDto>,
    /// Change only the supplied visibility switches.
    pub workflow: Option<WorkflowPatchDto>,
    pub timeblocking: Option<TimeblockingPatchDto>,
    /// Add or remove one sidebar favorite without replacing other pins.
    pub favorite_view: Option<FavoriteViewPatchDto>,
    /// Optional sidebar routes: calendar, completed, stats, someday, cancelled, matrix, dopamine-menu.
    pub visible_views: Option<Vec<String>>,
    pub frog_morning_only: Option<bool>,
    #[serde(default)]
    pub planning: Option<PlanningSettingsDto>,
    #[serde(default)]
    pub keyboard_shortcuts: Option<Vec<KeyboardShortcutDto>>,
}

impl PatchSettingsRequest {
    pub fn into_patch(self, request_id: &RequestId) -> Result<SettingsPatch, ApiError> {
        let appearance = self
            .appearance
            .map(|value| {
                Ok(AppearanceSettings {
                    theme: value.theme.into(),
                    accent: HexColor::new(value.accent).map_err(|_| {
                        validation_error(
                            ValidationError::InvalidFormat {
                                field: "accent",
                                expected: "#RRGGBB",
                            },
                            request_id,
                        )
                    })?,
                    density: value.density.into(),
                    font_size: value.font_size.into(),
                    font_family: value.font_family.into(),
                    reduced_motion: value.reduced_motion,
                })
            })
            .transpose()?;
        let date_time = self.date_time.map(|value| DateTimeSettings {
            week_start: value.week_start.into(),
            calendar_default: value.calendar_default.into(),
            date_format: value.date_format.into(),
            time_format: value.time_format.into(),
        });
        let task_defaults = self
            .task_defaults
            .map(|value| {
                Ok(TaskDefaults {
                    default_priority: value
                        .default_priority
                        .map(Priority::new)
                        .transpose()
                        .map_err(|error| validation_error(error, request_id))?,
                    default_view: value.default_view.into(),
                    default_estimated_minutes: value
                        .default_estimated_minutes
                        .map(EstimatedMinutes::new)
                        .transpose()
                        .map_err(|error| validation_error(error, request_id))?,
                    confirm_before_delete: value.confirm_before_delete,
                })
            })
            .transpose()?;
        let notifications = self
            .notifications
            .map(|value| {
                let channels =
                    ReminderChannelSet::new(value.channels.into_iter().map(Into::into).collect())
                        .map_err(|error| validation_error(error, request_id))?;
                let volume_percent = junban_domain::VolumePercent::new(value.volume_percent)
                    .map_err(|error| validation_error(error, request_id))?;
                Ok(NotificationSettings {
                    channels,
                    sound_enabled: value.sound_enabled,
                    volume_percent,
                    task_completed_sound: value.task_completed_sound,
                    task_created_sound: value.task_created_sound,
                    task_deleted_sound: value.task_deleted_sound,
                    reminder_sound: value.reminder_sound,
                })
            })
            .transpose()?;
        let features = self.features.map(|value| FeatureSettings {
            nudges_enabled: value.nudges_enabled,
            eat_the_frog_enabled: value.eat_the_frog_enabled,
            task_jar_enabled: value.task_jar_enabled,
            focus_mode_enabled: value.focus_mode_enabled,
            daily_planning_enabled: value.daily_planning_enabled,
            weekly_review_enabled: value.weekly_review_enabled,
        });
        let planning = self
            .planning
            .map(|value| {
                let work_hours = value
                    .work_hours
                    .map(|hours| WorkHours::new(hours.start_minute, hours.end_minute))
                    .transpose()
                    .map_err(|error| validation_error(error, request_id))?;
                Ok(PlanningSettings {
                    capacity_minutes: value.capacity_minutes,
                    work_hours,
                    nudge_rules: value
                        .nudge_rules
                        .into_iter()
                        .map(|rule| NudgeRuleSettings {
                            kind: rule.kind.into(),
                            enabled: rule.enabled,
                            threshold: rule.threshold,
                        })
                        .collect(),
                })
            })
            .transpose()?;
        let keyboard_shortcuts = self
            .keyboard_shortcuts
            .map(|values| {
                values
                    .into_iter()
                    .map(|value| {
                        KeyboardShortcut::new(value.action, value.chord)
                            .map_err(|error| validation_error(error, request_id))
                    })
                    .collect::<Result<Vec<_>, _>>()
            })
            .transpose()?;
        let patch = SettingsPatch {
            fields: self.fields.map(Into::into),
            capture_shortcut: None,
            // Only the operator's backup control may change automatic backups.
            automatic_backups: None,
            appearance,
            date_time,
            task_defaults,
            notifications,
            features,
            workflow: self.workflow.map(Into::into),
            timeblocking: self.timeblocking.map(Into::into),
            favorite_view: self
                .favorite_view
                .map(|edit| junban_domain::FavoriteViewPatch {
                    view: edit.view,
                    favorite: edit.favorite,
                }),
            visible_views: self.visible_views,
            frog_morning_only: self.frog_morning_only,
            planning,
            keyboard_shortcuts,
            // AI and voice configuration use their dedicated endpoints.
            ai: None,
            voice: None,
        };
        patch
            .validate()
            .map_err(|error| validation_error(error, request_id))?;
        Ok(patch)
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct EatTheFrogResponse {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task: Option<TaskDto>,
    pub revision: u64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TaskJarResponse {
    #[schema(value_type = Vec<String>, format = Uuid)]
    pub task_ids: Vec<String>,
    pub tasks: Vec<TaskDto>,
    pub revision: u64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct DopamineMenuResponse {
    #[schema(value_type = Vec<String>, format = Uuid)]
    pub task_ids: Vec<String>,
    pub tasks: Vec<TaskDto>,
    pub revision: u64,
}

// ── import / export transfer ───────────────────────────────────────────────

#[derive(Debug, Clone, Copy, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum TransferFormatDto {
    Json,
    Csv,
    Markdown,
    TodoistJson,
}

impl From<TransferFormat> for TransferFormatDto {
    fn from(value: TransferFormat) -> Self {
        match value {
            TransferFormat::Json => Self::Json,
            TransferFormat::Csv => Self::Csv,
            TransferFormat::Markdown => Self::Markdown,
            TransferFormat::TodoistJson => Self::TodoistJson,
        }
    }
}

impl TransferFormatDto {
    pub fn into_domain(self) -> TransferFormat {
        match self {
            Self::Json => TransferFormat::Json,
            Self::Csv => TransferFormat::Csv,
            Self::Markdown => TransferFormat::Markdown,
            Self::TodoistJson => TransferFormat::TodoistJson,
        }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ImportPreviewRequest {
    pub format: TransferFormatDto,
    pub content: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ImportDraftDto {
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[schema(minimum = 1, maximum = 4)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub priority: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due_date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_name: Option<String>,
    pub tag_names: Vec<String>,
    pub line: usize,
}

impl From<ImportDraft> for ImportDraftDto {
    fn from(draft: ImportDraft) -> Self {
        Self {
            title: draft.title,
            description: draft.description,
            priority: draft.priority.map(Priority::get),
            due_date: draft.due_date,
            project_name: draft.project_name,
            tag_names: draft.tag_names,
            line: draft.line,
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TransferWarningDto {
    pub line: usize,
    pub message: String,
}

impl From<TransferWarning> for TransferWarningDto {
    fn from(warning: TransferWarning) -> Self {
        Self {
            line: warning.line,
            message: warning.message,
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TransferPreviewResponse {
    pub format: TransferFormatDto,
    pub drafts: Vec<ImportDraftDto>,
    pub project_names: Vec<String>,
    pub tag_names: Vec<String>,
    pub warnings: Vec<TransferWarningDto>,
    /// Pass this value as `fingerprint` with the same content and format when applying.
    pub content_fingerprint: String,
}

impl From<TransferPreview> for TransferPreviewResponse {
    fn from(preview: TransferPreview) -> Self {
        Self {
            format: preview.format.into(),
            drafts: preview.drafts.into_iter().map(Into::into).collect(),
            project_names: preview.project_names,
            tag_names: preview.tag_names,
            warnings: preview.warnings.into_iter().map(Into::into).collect(),
            content_fingerprint: preview.content_fingerprint,
        }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NameMappingDto {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ImportApplyRequest {
    pub format: TransferFormatDto,
    pub content: String,
    /// The preview's `content_fingerprint`; send the same bytes and format.
    pub fingerprint: String,
    #[serde(default)]
    pub project_name_mapping: Vec<NameMappingDto>,
    #[serde(default)]
    pub tag_name_mapping: Vec<NameMappingDto>,
}

impl ImportApplyRequest {
    pub fn into_apply(self) -> TransferApply {
        TransferApply {
            format: self.format.into_domain(),
            content: self.content,
            fingerprint: self.fingerprint,
            project_name_mapping: self
                .project_name_mapping
                .into_iter()
                .map(|entry| (entry.from, entry.to))
                .collect(),
            tag_name_mapping: self
                .tag_name_mapping
                .into_iter()
                .map(|entry| (entry.from, entry.to))
                .collect(),
        }
    }
}

#[derive(Debug, Deserialize, IntoParams, ToSchema)]
pub struct ExportTasksQuery {
    /// One of `json`, `csv`, or `markdown`.
    pub format: String,
}

// ── optional/nullable helpers ──────────────────────────────────────────────

/// Serde helper: missing → None, null → Some(None), value → Some(Some(value)).
mod double_option {
    use serde::{Deserialize, Deserializer};

    pub fn deserialize<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
    where
        D: Deserializer<'de>,
        T: Deserialize<'de>,
    {
        Ok(Some(Option::<T>::deserialize(deserializer)?))
    }
}

fn map_opt<T, U, F>(value: Option<T>, map: F, request_id: &RequestId) -> Result<Option<U>, ApiError>
where
    F: FnOnce(T) -> Result<U, ValidationError>,
{
    match value {
        None => Ok(None),
        Some(value) => Ok(Some(
            map(value).map_err(|e| validation_error(e, request_id))?,
        )),
    }
}

fn default_time_zone_name(request_id: &RequestId) -> Result<TimeZoneName, ApiError> {
    let now = jiff::ZonedDateTime::now();
    let name = now.time_zone().iana_name().unwrap_or("UTC");
    TimeZoneName::new(name.to_owned()).map_err(|e| validation_error(e, request_id))
}

fn parse_civil_time(
    raw: &str,
    field: &'static str,
    request_id: &RequestId,
) -> Result<Time, ApiError> {
    raw.parse::<Time>().map_err(|_| {
        validation_error(
            ValidationError::InvalidFormat {
                field,
                expected: "civil time HH:MM[:SS]",
            },
            request_id,
        )
    })
}

fn parse_civil_range(
    date: Date,
    start: &str,
    end: &str,
    time_zone: Option<&str>,
    request_id: &RequestId,
) -> Result<CivilTimeRange, ApiError> {
    let start = parse_civil_time(start, "start", request_id)?;
    let end = parse_civil_time(end, "end", request_id)?;
    let time_zone = match time_zone {
        Some(value) => {
            TimeZoneName::new(value.to_owned()).map_err(|e| validation_error(e, request_id))?
        }
        None => default_time_zone_name(request_id)?,
    };
    CivilTimeRange::new(date, start, end, time_zone).map_err(|e| validation_error(e, request_id))
}

fn invalid_time_block_range(request_id: &RequestId) -> ApiError {
    validation_error(
        ValidationError::Invalid {
            field: "range",
            reason: "at least one range field must be provided",
        },
        request_id,
    )
}

fn parse_time_block_range_patch(
    date: Option<Date>,
    start: Option<&str>,
    end: Option<&str>,
    time_zone: Option<&str>,
    request_id: &RequestId,
) -> Result<Option<TimeBlockRangePatch>, ApiError> {
    if date.is_none() && start.is_none() && end.is_none() && time_zone.is_none() {
        return Ok(None);
    }
    Ok(Some(TimeBlockRangePatch {
        date,
        start: start
            .map(|value| parse_civil_time(value, "start", request_id))
            .transpose()?,
        end: end
            .map(|value| parse_civil_time(value, "end", request_id))
            .transpose()?,
        time_zone: time_zone
            .map(|value| {
                TimeZoneName::new(value.to_owned())
                    .map_err(|error| validation_error(error, request_id))
            })
            .transpose()?,
    }))
}

fn parse_optional_civil_range(
    date: Option<Date>,
    start: Option<&str>,
    end: Option<&str>,
    time_zone: Option<&str>,
    request_id: &RequestId,
) -> Result<Option<CivilTimeRange>, ApiError> {
    match (date, start, end, time_zone) {
        (None, None, None, None) => Ok(None),
        (Some(date), Some(start), Some(end), time_zone) => Ok(Some(parse_civil_range(
            date, start, end, time_zone, request_id,
        )?)),
        _ => Err(validation_error(
            ValidationError::Invalid {
                field: "range",
                reason: "date, start, and end must be provided together",
            },
            request_id,
        )),
    }
}

fn map_opt_null<T, U, F>(
    value: Option<Option<T>>,
    map: F,
    request_id: &RequestId,
) -> Result<Option<Option<U>>, ApiError>
where
    F: FnOnce(T) -> Result<U, ValidationError>,
{
    match value {
        None => Ok(None),
        Some(None) => Ok(Some(None)),
        Some(Some(value)) => Ok(Some(Some(
            map(value).map_err(|e| validation_error(e, request_id))?,
        ))),
    }
}

#[allow(clippy::too_many_arguments)]
fn build_task_draft(
    title: String,
    description: Option<String>,
    priority: Option<u8>,
    due_date: Option<Date>,
    due_time: Option<LocalDueTimeDto>,
    deadline: Option<Timestamp>,
    someday: bool,
    estimated_minutes: Option<u32>,
    actual_minutes: Option<u32>,
    dread: Option<u8>,
    project_id: Option<String>,
    section_id: Option<String>,
    parent_id: Option<String>,
    tag_ids: Vec<String>,
    sort_order: Option<i64>,
    recurrence_rule: Option<String>,
) -> Result<TaskDraft, ValidationError> {
    let mut draft = TaskDraft::new(TaskTitle::new(title)?);
    if let Some(description) = description {
        draft.description = MarkdownText::new(description)?;
    }
    draft.priority = priority.map(Priority::new).transpose()?;
    draft.due_date = due_date;
    draft.due_time = due_time.map(LocalDueTimeDto::try_into_domain).transpose()?;
    draft.deadline = deadline;
    draft.someday = someday;
    draft.estimated_minutes = estimated_minutes.map(EstimatedMinutes::new).transpose()?;
    draft.actual_minutes = actual_minutes.map(ActualMinutes::new).transpose()?;
    draft.dread = dread.map(DreadLevel::new).transpose()?;
    draft.project_id = project_id.as_deref().map(ProjectId::parse).transpose()?;
    draft.section_id = section_id.as_deref().map(SectionId::parse).transpose()?;
    draft.parent_id = parent_id.as_deref().map(TaskId::parse).transpose()?;
    draft.tag_ids = tag_ids
        .iter()
        .map(|id| TagId::parse(id))
        .collect::<Result<Vec<_>, _>>()?;
    if let Some(sort_order) = sort_order {
        draft.sort_order = SortOrder::new(sort_order);
    }
    draft.recurrence_rule = recurrence_rule.map(RecurrenceRule::new).transpose()?;
    Ok(draft)
}

// ── complete backup / restore ──────────────────────────────────────────────

/// Inventory snapshot embedded in a backup artifact (wire projection).
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct BackupManifestDto {
    pub artifact_version: u16,
    pub schema_version: i64,
    pub created_at: String,
    pub payload_sha256: String,
    pub task_count: u64,
    pub project_count: u64,
    pub tag_count: u64,
    pub event_count: u64,
    pub revision: u64,
}

impl From<junban_domain::BackupManifest> for BackupManifestDto {
    fn from(value: junban_domain::BackupManifest) -> Self {
        Self {
            artifact_version: value.artifact_version,
            schema_version: value.schema_version,
            created_at: value.created_at,
            payload_sha256: value.payload_sha256,
            task_count: value.task_count,
            project_count: value.project_count,
            tag_count: value.tag_count,
            event_count: value.event_count,
            revision: value.revision,
        }
    }
}

/// Successful restore response; process must restart before normal traffic resumes.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct RestoreResponse {
    pub restart_required: bool,
}

/// Daily backups Junban keeps by itself in the profile folder.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct AutomaticBackupsResponse {
    /// Whether a backup is made each day.
    pub enabled: bool,
    /// Kept backups, newest day first.
    pub backups: Vec<AutomaticBackupDto>,
    /// When the latest attempt failed, while no backup has succeeded since.
    #[schema(value_type = Option<String>, format = DateTime, nullable = true)]
    pub last_failure_at: Option<Timestamp>,
}

/// One kept automatic backup.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct AutomaticBackupDto {
    /// Local calendar day the backup belongs to; also how it is chosen for restore.
    #[schema(value_type = String, format = Date)]
    pub date: Date,
    #[schema(value_type = String, format = DateTime)]
    pub created_at: Timestamp,
    pub size_bytes: u64,
    /// False when a restore would refuse the file, as after a database upgrade.
    pub restorable: bool,
}

impl From<junban_storage::AutomaticBackup> for AutomaticBackupDto {
    fn from(value: junban_storage::AutomaticBackup) -> Self {
        Self {
            date: value.date,
            created_at: value.created_at,
            size_bytes: value.size_bytes,
            restorable: value.restorable,
        }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetAutomaticBackupsRequest {
    pub enabled: bool,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RestoreAutomaticBackupRequest {
    /// The `date` of a kept automatic backup.
    #[schema(value_type = String, format = Date)]
    pub date: Date,
}
