//! Serializable task query and view-filter value shapes.
//!
//! Text parsers are intentionally out of scope for this module.

use jiff::civil::Date;
use serde::{Deserialize, Serialize};

use crate::{
    Priority, ProjectId, SectionId, TaskId, TaskStatus, ValidationError,
    values::MAX_QUERY_PAGE_LIMIT,
};

/// Stable sort keys for task list pages.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskSort {
    #[default]
    SortOrderAsc,
    CreatedAsc,
    CreatedDesc,
    UpdatedDesc,
    DueAsc,
    DueDesc,
    PriorityAsc,
    TitleAsc,
}

/// Opaque pagination cursor that pairs a sort key with a task identity for stability.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskCursor {
    /// Serialized sort payload interpreted by storage for the active [`TaskSort`].
    pub sort_value: String,
    pub task_id: TaskId,
}

/// Field-level filter criteria for task views and saved filters.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskFilter {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub statuses: Vec<TaskStatus>,
    /// `None` means any project; `Some(None)` means unprojected (inbox-style).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<Option<ProjectId>>,
    /// `None` means any section; `Some(None)` means no section.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section_id: Option<Option<SectionId>>,
    /// `None` means any parent; `Some(None)` means root tasks only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<Option<TaskId>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tag_ids: Vec<crate::TagId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub priority: Option<Priority>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub due_before: Option<Date>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub due_after: Option<Date>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub due_on: Option<Date>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub someday: Option<bool>,
    /// Residual title/description search text. Parsing is not performed here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub search: Option<String>,
}

/// Complete list query including filter, order, and cursor pagination.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskQuery {
    #[serde(default)]
    pub filter: TaskFilter,
    #[serde(default)]
    pub sort: TaskSort,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<TaskCursor>,
    /// Page size. Must be in `1..=MAX_QUERY_PAGE_LIMIT` when present.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
}

/// Reject zero or oversized query page limits. Bulk mutation limits are separate.
pub fn validate_page_limit(limit: u32) -> Result<(), ValidationError> {
    if limit == 0 || limit > MAX_QUERY_PAGE_LIMIT {
        return Err(ValidationError::OutOfRange {
            field: "limit",
            min: 1,
            max: i64::from(MAX_QUERY_PAGE_LIMIT),
        });
    }
    Ok(())
}

impl TaskQuery {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    #[must_use]
    pub fn with_status(mut self, status: TaskStatus) -> Self {
        self.filter.statuses.push(status);
        self
    }

    #[must_use]
    pub fn with_search(mut self, search: impl Into<String>) -> Self {
        self.filter.search = Some(search.into());
        self
    }

    pub fn with_limit(mut self, limit: u32) -> Result<Self, ValidationError> {
        validate_page_limit(limit)?;
        self.limit = Some(limit);
        Ok(self)
    }

    /// Validate carried page limits after deserialization or manual construction.
    pub fn validate(&self) -> Result<(), ValidationError> {
        if let Some(limit) = self.limit {
            validate_page_limit(limit)?;
        }
        Ok(())
    }
}
