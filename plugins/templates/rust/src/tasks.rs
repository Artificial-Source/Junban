use crate::junban::plugin::{
    host_tasks,
    types::{PluginError, TaskPage, TaskQuery},
};

/// Start with no filters and no cursor. Junban accepts limits from 1 through 100.
pub(crate) fn task_query(limit: u16) -> TaskQuery {
    TaskQuery {
        task_id: None,
        project_id: None,
        section_id: None,
        parent_id: None,
        tag_ids: Vec::new(),
        statuses: Vec::new(),
        priorities: Vec::new(),
        due_from: None,
        due_before: None,
        search: None,
        cursor: None,
        limit,
    }
}

/// Fetch one page. To continue, reuse the query with the returned cursor unchanged.
pub(crate) fn task_page(query: &TaskQuery) -> Result<TaskPage, PluginError> {
    host_tasks::query_tasks(query).map_err(|error| PluginError {
        code: error.code,
        field: error.field,
        message: error.message,
    })
}
