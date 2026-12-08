//! Task list queries with typed filters and keyset pagination.

use std::fmt::Write;

use jiff::{Timestamp, ToSpan, civil::Date, tz::TimeZone};
use junban_app::{AnalysisTaskScope, RepositoryError, TaskListAsOf, TaskListPage};
use junban_domain::{
    MAX_ANALYSIS_TASK_READ, MAX_QUERY_PAGE_LIMIT, MAX_TASK_TITLE_CHARS, Priority, ProjectId, TagId,
    Task, TaskCursor, TaskQuery, TaskSort, TaskViewPreset, ValidationError,
};
use rusqlite::{Connection, OptionalExtension, params};

use crate::helpers::validation;
use crate::ops_types::status_name;
use crate::rows::{
    TASK_COLUMNS, invalid_sql, parse_sql, resolve_tag_names, storage_error, task_from_row,
};
use crate::tx::global_revision;

fn escape_like(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '\\' | '%' | '_' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out
}

fn resolve_query_names(
    tx: &rusqlite::Transaction<'_>,
    query: &mut TaskQuery,
) -> Result<(), RepositoryError> {
    if let Some(name) = query.filter.project_name.take() {
        let id: Option<String> = tx
            .query_row(
                "SELECT id FROM projects WHERE lower(name) = lower(?1) LIMIT 1",
                [name.as_str()],
                |row| row.get(0),
            )
            .optional()
            .map_err(storage_error)?;
        query.filter.project_id = Some(match id {
            Some(id) => Some(ProjectId::parse(&id).map_err(storage_error)?),
            None => Some(ProjectId::new()),
        });
    }
    if !query.filter.tag_names.is_empty() {
        let mut ids = resolve_tag_names(tx, &query.filter.tag_names)?;
        ids.extend(query.filter.tag_ids.iter().copied());
        ids.sort_by_key(|id| id.as_uuid());
        ids.dedup();
        query.filter.tag_ids = ids;
        query.filter.tag_names.clear();
    }
    Ok(())
}

fn analysis_task_sql(scope: &AnalysisTaskScope) -> String {
    let predicate = match scope {
        AnalysisTaskScope::History => "1",
        AnalysisTaskScope::DueThroughToday => "status = 'pending' AND due_date <= ?2",
        AnalysisTaskScope::EndOfDay { .. } => {
            // SQLite's conversion is only a conservative prefilter. Use typed local
            // dates below, including for timestamps outside SQLite's accepted formats.
            "(status = 'pending' AND due_date IN (?1, ?2))
             OR (status = 'completed' AND completed_at IS NOT NULL
                 AND coalesce(unixepoch(completed_at) BETWEEN ?3 AND ?4, 1))"
        }
        AnalysisTaskScope::Pending => "status = 'pending'",
        AnalysisTaskScope::Dreaded => "status = 'pending' AND dread > 0",
        AnalysisTaskScope::DreadedDueThroughToday => {
            "status = 'pending' AND dread > 0 AND due_date <= ?2"
        }
        AnalysisTaskScope::DopamineMenu => {
            "status = 'pending' AND (estimated_minutes <= 15 OR priority IN (3, 4))"
        }
    };
    let tail = match scope {
        // Stream the superset without buffering wide task rows in a SQLite sort.
        // The domain orders each group after exact local-date filtering and the cap.
        AnalysisTaskScope::EndOfDay { .. } => "",
        _ => "ORDER BY sort_order ASC, id ASC LIMIT ?1",
    };
    format!("SELECT {TASK_COLUMNS} FROM tasks t WHERE {predicate} {tail}")
}

pub(crate) fn list_analysis_tasks(
    connection: &Connection,
    as_of: TaskListAsOf,
    scope: AnalysisTaskScope,
) -> Result<TaskListPage, RepositoryError> {
    let tx = connection.unchecked_transaction().map_err(storage_error)?;
    let revision = global_revision(&tx)?;
    let mut statement = tx
        .prepare_cached(&analysis_task_sql(&scope))
        .map_err(storage_error)?;
    let limit = (MAX_ANALYSIS_TASK_READ + 1) as i64;
    let mut rows = match &scope {
        AnalysisTaskScope::DueThroughToday | AnalysisTaskScope::DreadedDueThroughToday => {
            statement.query(params![limit, as_of.as_of_date.to_string()])
        }
        AnalysisTaskScope::EndOfDay { .. } => {
            // Jiff accepts civil offsets smaller than 26 hours; a one-second
            // cushion also covers rounding of fractional seconds in SQLite.
            const MARGIN_SECONDS: i64 = 26 * 3_600 + 1;
            let utc_midnight = as_of
                .as_of_date
                .to_zoned_datetime(TimeZone::UTC)
                .map_err(storage_error)?
                .timestamp()
                .as_second();
            let tomorrow = as_of
                .as_of_date
                .checked_add(1.day())
                .ok()
                .map(|day| day.to_string());
            // The SQL predicate is a superset. Only limit the exact typed matches below.
            statement.query(params![
                as_of.as_of_date.to_string(),
                tomorrow,
                utc_midnight - MARGIN_SECONDS,
                utc_midnight + 86_400 + MARGIN_SECONDS,
            ])
        }
        _ => statement.query([limit]),
    }
    .map_err(storage_error)?;

    let mut tasks = Vec::new();
    while let Some(row) = rows.next().map_err(storage_error)? {
        if let AnalysisTaskScope::EndOfDay { zone } = &scope {
            let status = analysis_text_column(row, 7)?;
            if status == "completed" {
                let instant: Timestamp = analysis_text_column(row, 18)?
                    .parse()
                    .map_err(storage_error)?;
                if junban_domain::civil_date_in_zone(instant, zone) != as_of.as_of_date {
                    continue;
                }
            }
        }
        if tasks.len() == MAX_ANALYSIS_TASK_READ {
            return Err(RepositoryError::OperationTooLarge);
        }
        tasks.push(task_from_row(row).map_err(storage_error)?);
    }

    load_page_tags(&tx, &mut tasks)?;

    Ok(TaskListPage {
        tasks,
        revision,
        as_of_date: as_of.as_of_date,
        completed_today: None,
        next_cursor: None,
    })
}

fn load_page_tags(tx: &Connection, tasks: &mut [Task]) -> Result<(), RepositoryError> {
    if !tasks.is_empty() {
        // Join against the exact selected task IDs, not the workspace's tag history.
        // The JSON array gives SQLite the snapshot's order without one bind per task.
        let ids = serde_json::to_string(&SelectedTaskIds(tasks)).map_err(storage_error)?;
        let mut statement = tx
            .prepare_cached(
                "SELECT selected.key, tt.tag_id
                 FROM json_each(?1) AS selected
                 CROSS JOIN task_tags tt ON tt.task_id = selected.value
                 ORDER BY selected.key, tt.rowid",
            )
            .map_err(storage_error)?;
        let mut rows = statement.query([ids]).map_err(storage_error)?;
        while let Some(row) = rows.next().map_err(storage_error)? {
            let index = row.get::<_, u32>(0).map_err(storage_error)? as usize;
            let tag = row
                .get(1)
                .and_then(|raw| parse_sql(raw, TagId::parse))
                .map_err(storage_error)?;
            tasks[index].tag_ids.push(tag);
        }
    }
    Ok(())
}

struct SelectedTaskIds<'a>(&'a [Task]);

impl serde::Serialize for SelectedTaskIds<'_> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_seq(self.0.iter().map(|task| task.id))
    }
}

fn analysis_text_column<'a>(
    row: &'a rusqlite::Row<'_>,
    column: usize,
) -> Result<&'a str, RepositoryError> {
    row.get_ref(column)
        .and_then(|value| value.as_str().map_err(invalid_sql))
        .map_err(storage_error)
}

fn validate_cursor(sort: TaskSort, cursor: &TaskCursor) -> Result<(), ValidationError> {
    match sort {
        TaskSort::SortOrderAsc => {
            if cursor.sort_value.parse::<i64>().is_err() {
                return Err(ValidationError::InvalidFormat {
                    field: "cursor",
                    expected: "integer sort_order",
                });
            }
        }
        TaskSort::CreatedAsc | TaskSort::CreatedDesc | TaskSort::UpdatedDesc => {
            if cursor.sort_value.parse::<Timestamp>().is_err() {
                return Err(ValidationError::InvalidFormat {
                    field: "cursor",
                    expected: "RFC3339 timestamp",
                });
            }
        }
        TaskSort::DueAsc => {
            // Null due dates use the documented high sentinel.
            if cursor.sort_value != "9999-99-99" && cursor.sort_value.parse::<Date>().is_err() {
                return Err(ValidationError::InvalidFormat {
                    field: "cursor",
                    expected: "YYYY-MM-DD or 9999-99-99",
                });
            }
        }
        TaskSort::DueDesc => {
            // Null due dates use the empty-string sentinel.
            if !cursor.sort_value.is_empty() && cursor.sort_value.parse::<Date>().is_err() {
                return Err(ValidationError::InvalidFormat {
                    field: "cursor",
                    expected: "YYYY-MM-DD or empty null sentinel",
                });
            }
        }
        TaskSort::PriorityAsc => {
            if cursor.sort_value == "99" {
                // Documented null-priority sentinel.
            } else {
                let value = cursor.sort_value.parse::<u8>().map_err(|_| {
                    ValidationError::InvalidFormat {
                        field: "cursor",
                        expected: "priority 1-4 or 99",
                    }
                })?;
                Priority::new(value).map_err(|_| ValidationError::InvalidFormat {
                    field: "cursor",
                    expected: "priority 1-4 or 99",
                })?;
            }
        }
        TaskSort::TitleAsc => {
            if cursor.sort_value.is_empty()
                || cursor.sort_value.chars().count() > MAX_TASK_TITLE_CHARS
            {
                return Err(ValidationError::InvalidFormat {
                    field: "cursor",
                    expected: "non-empty title within task title limits",
                });
            }
        }
    }
    Ok(())
}

pub(crate) fn list_tasks(
    connection: &Connection,
    mut query: TaskQuery,
    as_of: TaskListAsOf,
) -> Result<TaskListPage, RepositoryError> {
    query.validate().map_err(validation)?;
    if let Some(cursor) = &query.cursor {
        validate_cursor(query.sort, cursor).map_err(validation)?;
    }
    let limit = query
        .limit
        .unwrap_or(MAX_QUERY_PAGE_LIMIT)
        .min(MAX_QUERY_PAGE_LIMIT);
    let revision = global_revision(connection)?;
    let tx = connection.unchecked_transaction().map_err(storage_error)?;
    resolve_query_names(&tx, &mut query)?;

    let (sort_key, direction) = match query.sort {
        TaskSort::SortOrderAsc => ("t.sort_order", "ASC"),
        TaskSort::CreatedAsc => ("t.created_at", "ASC"),
        TaskSort::CreatedDesc => ("t.created_at", "DESC"),
        TaskSort::UpdatedDesc => ("t.updated_at", "DESC"),
        TaskSort::DueAsc => ("ifnull(t.due_date, '9999-99-99')", "ASC"),
        TaskSort::DueDesc => ("ifnull(t.due_date, '')", "DESC"),
        TaskSort::PriorityAsc => ("ifnull(t.priority, 99)", "ASC"),
        TaskSort::TitleAsc => ("t.title", "ASC"),
    };
    // Sort only keys; a global view must not copy descriptions into the top-N sorter.
    let mut sql = format!(
        "SELECT {TASK_COLUMNS} FROM (SELECT t.rowid AS rid, {sort_key} AS rank, t.id FROM tasks t"
    );
    let mut binds: Vec<rusqlite::types::Value> = Vec::new();
    let mut tags = query.filter.tag_ids.iter();
    if let Some(first) = tags.next() {
        // Let the planner start with the tag index rather than probing once per workspace task.
        sql.push_str(" JOIN task_tags matched ON matched.task_id = t.id AND matched.tag_id = ?");
        binds.push(first.to_string().into());
    }
    sql.push_str(" WHERE 1=1");

    macro_rules! bind_text {
        ($v:expr) => {{
            binds.push(rusqlite::types::Value::Text($v));
            sql.push('?');
        }};
    }
    macro_rules! bind_i64 {
        ($v:expr) => {{
            binds.push(rusqlite::types::Value::Integer($v));
            sql.push('?');
        }};
    }

    match query.view {
        Some(TaskViewPreset::Inbox) => {
            // Compare UTC instants via unixepoch so mixed fractional-second text forms stay ordered.
            sql.push_str(" AND t.project_id IS NULL AND t.someday = 0 AND (t.status = 'pending' OR (t.status = 'completed' AND t.completed_at IS NOT NULL AND unixepoch(t.completed_at) >= ");
            bind_i64!(as_of.recent_completed_from.as_second());
            sql.push_str(" AND unixepoch(t.completed_at) < ");
            bind_i64!(as_of.recent_completed_until.as_second());
            sql.push_str("))");
        }
        Some(TaskViewPreset::Today) => {
            sql.push_str(" AND t.status = 'pending' AND t.due_date IS NOT NULL AND t.due_date <= ");
            bind_text!(as_of.as_of_date.to_string());
        }
        Some(TaskViewPreset::Upcoming) => {
            sql.push_str(" AND t.status = 'pending' AND t.due_date IS NOT NULL AND t.due_date <> ");
            bind_text!(as_of.as_of_date.to_string());
        }
        Some(TaskViewPreset::Someday) => {
            sql.push_str(" AND t.status = 'pending' AND t.someday = 1");
        }
        // Completed matches the approved history presentation: completed + cancelled.
        // Cancelled remains the cancelled-only preset.
        Some(TaskViewPreset::Completed) => {
            sql.push_str(" AND (t.status = 'completed' OR t.status = 'cancelled')");
        }
        Some(TaskViewPreset::Cancelled) => sql.push_str(" AND t.status = 'cancelled'"),
        Some(TaskViewPreset::Project) | None => {}
    }

    if !query.filter.statuses.is_empty() {
        sql.push_str(" AND t.status IN (");
        for (i, status) in query.filter.statuses.iter().enumerate() {
            if i > 0 {
                sql.push(',');
            }
            bind_text!(status_name(*status).to_owned());
        }
        sql.push(')');
    }
    if let Some(project) = query.filter.project_id {
        match project {
            Some(id) => {
                sql.push_str(" AND t.project_id = ");
                bind_text!(id.to_string());
            }
            None => sql.push_str(" AND t.project_id IS NULL"),
        }
    }
    if let Some(section) = query.filter.section_id {
        match section {
            Some(id) => {
                sql.push_str(" AND t.section_id = ");
                bind_text!(id.to_string());
            }
            None => sql.push_str(" AND t.section_id IS NULL"),
        }
    }
    if let Some(parent) = query.filter.parent_id {
        match parent {
            Some(id) => {
                sql.push_str(" AND t.parent_id = ");
                bind_text!(id.to_string());
            }
            None => sql.push_str(" AND t.parent_id IS NULL"),
        }
    }
    if let Some(priority) = query.filter.priority {
        sql.push_str(" AND t.priority = ");
        bind_i64!(i64::from(priority.get()));
    }
    if let Some(due_on) = query.filter.due_on {
        sql.push_str(" AND t.due_date = ");
        bind_text!(due_on.to_string());
    }
    if let Some(due_before) = query.filter.due_before {
        sql.push_str(" AND t.due_date IS NOT NULL AND t.due_date <= ");
        bind_text!(due_before.to_string());
    }
    if let Some(due_after) = query.filter.due_after {
        sql.push_str(" AND t.due_date IS NOT NULL AND t.due_date >= ");
        bind_text!(due_after.to_string());
    }
    if let Some(someday) = query.filter.someday {
        sql.push_str(" AND t.someday = ");
        bind_i64!(i64::from(someday));
    }
    if query.filter.overdue == Some(true) {
        sql.push_str(" AND t.status = 'pending' AND t.due_date IS NOT NULL AND t.due_date < ");
        bind_text!(as_of.as_of_date.to_string());
    }
    for tag_id in tags {
        sql.push_str(
            " AND EXISTS (SELECT 1 FROM task_tags tt WHERE tt.task_id = t.id AND tt.tag_id = ",
        );
        bind_text!(tag_id.to_string());
        sql.push(')');
    }
    if let Some(search) = &query.filter.search {
        let pattern = format!("%{}%", escape_like(search));
        sql.push_str(" AND (t.title LIKE ");
        bind_text!(pattern.clone());
        sql.push_str(" ESCAPE '\\' OR t.description LIKE ");
        bind_text!(pattern);
        sql.push_str(" ESCAPE '\\')");
    }

    if let Some(cursor) = &query.cursor {
        match query.sort {
            TaskSort::SortOrderAsc => {
                let order: i64 = cursor
                    .sort_value
                    .parse()
                    .expect("cursor validated as integer sort_order");
                sql.push_str(" AND (t.sort_order > ");
                bind_i64!(order);
                sql.push_str(" OR (t.sort_order = ");
                bind_i64!(order);
                sql.push_str(" AND t.id > ");
                bind_text!(cursor.task_id.to_string());
                sql.push_str("))");
            }
            TaskSort::CreatedAsc => {
                sql.push_str(" AND (t.created_at > ");
                bind_text!(cursor.sort_value.clone());
                sql.push_str(" OR (t.created_at = ");
                bind_text!(cursor.sort_value.clone());
                sql.push_str(" AND t.id > ");
                bind_text!(cursor.task_id.to_string());
                sql.push_str("))");
            }
            TaskSort::CreatedDesc => {
                sql.push_str(" AND (t.created_at < ");
                bind_text!(cursor.sort_value.clone());
                sql.push_str(" OR (t.created_at = ");
                bind_text!(cursor.sort_value.clone());
                sql.push_str(" AND t.id > ");
                bind_text!(cursor.task_id.to_string());
                sql.push_str("))");
            }
            TaskSort::UpdatedDesc => {
                sql.push_str(" AND (t.updated_at < ");
                bind_text!(cursor.sort_value.clone());
                sql.push_str(" OR (t.updated_at = ");
                bind_text!(cursor.sort_value.clone());
                sql.push_str(" AND t.id > ");
                bind_text!(cursor.task_id.to_string());
                sql.push_str("))");
            }
            TaskSort::DueAsc => {
                sql.push_str(" AND (ifnull(t.due_date, '9999-99-99') > ");
                bind_text!(cursor.sort_value.clone());
                sql.push_str(" OR (ifnull(t.due_date, '9999-99-99') = ");
                bind_text!(cursor.sort_value.clone());
                sql.push_str(" AND t.id > ");
                bind_text!(cursor.task_id.to_string());
                sql.push_str("))");
            }
            TaskSort::DueDesc => {
                sql.push_str(" AND (ifnull(t.due_date, '') < ");
                bind_text!(cursor.sort_value.clone());
                sql.push_str(" OR (ifnull(t.due_date, '') = ");
                bind_text!(cursor.sort_value.clone());
                sql.push_str(" AND t.id > ");
                bind_text!(cursor.task_id.to_string());
                sql.push_str("))");
            }
            TaskSort::PriorityAsc => {
                let p: i64 = cursor
                    .sort_value
                    .parse()
                    .expect("cursor validated as priority integer");
                sql.push_str(" AND (ifnull(t.priority, 99) > ");
                bind_i64!(p);
                sql.push_str(" OR (ifnull(t.priority, 99) = ");
                bind_i64!(p);
                sql.push_str(" AND t.id > ");
                bind_text!(cursor.task_id.to_string());
                sql.push_str("))");
            }
            TaskSort::TitleAsc => {
                sql.push_str(" AND (t.title > ");
                bind_text!(cursor.sort_value.clone());
                sql.push_str(" OR (t.title = ");
                bind_text!(cursor.sort_value.clone());
                sql.push_str(" AND t.id > ");
                bind_text!(cursor.task_id.to_string());
                sql.push_str("))");
            }
        }
    }

    write!(
        sql,
        " ORDER BY rank {direction}, t.id LIMIT ?) page
          CROSS JOIN tasks t ON t.rowid = page.rid ORDER BY page.rank {direction}, page.id"
    )
    .expect("writing to a String cannot fail");
    binds.push((i64::from(limit) + 1).into());

    let mut statement = tx.prepare_cached(&sql).map_err(storage_error)?;
    let mut rows = statement
        .query(rusqlite::params_from_iter(&binds))
        .map_err(storage_error)?;
    let mut tasks = Vec::new();
    let mut has_more = false;
    while let Some(row) = rows.next().map_err(storage_error)? {
        if tasks.len() == limit as usize {
            has_more = true;
            break;
        }
        tasks.push(task_from_row(row).map_err(storage_error)?);
    }
    load_page_tags(&tx, &mut tasks)?;
    let next_cursor = if has_more {
        tasks.last().map(|task| {
            let sort_value = match query.sort {
                TaskSort::SortOrderAsc => task.sort_order.get().to_string(),
                TaskSort::CreatedAsc | TaskSort::CreatedDesc => task.created_at.to_string(),
                TaskSort::UpdatedDesc => task.updated_at.to_string(),
                TaskSort::DueAsc => task
                    .due_date
                    .map(|d| d.to_string())
                    .unwrap_or_else(|| "9999-99-99".into()),
                TaskSort::DueDesc => task.due_date.map(|d| d.to_string()).unwrap_or_default(),
                TaskSort::PriorityAsc => task
                    .priority
                    .map(|p| i64::from(p.get()).to_string())
                    .unwrap_or_else(|| "99".into()),
                TaskSort::TitleAsc => task.title.as_str().to_owned(),
            };
            TaskCursor {
                sort_value,
                task_id: task.id,
            }
        })
    } else {
        None
    };
    let completed_today = match query.view {
        Some(TaskViewPreset::Today) => Some(count_completed_on_day(&tx, as_of)?),
        _ => None,
    };
    Ok(TaskListPage {
        tasks,
        revision,
        as_of_date: as_of.as_of_date,
        completed_today,
        next_cursor,
    })
}

/// Today's progress counts every task finished on the local day, including tasks
/// that were due on another day or had no due date.
fn count_completed_on_day(tx: &Connection, as_of: TaskListAsOf) -> Result<u64, RepositoryError> {
    tx.prepare_cached(
        "SELECT count(*) FROM tasks
         WHERE status = 'completed'
           AND unixepoch(completed_at) >= ?1 AND unixepoch(completed_at) < ?2",
    )
    .and_then(|mut statement| {
        statement.query_row(
            params![
                as_of.day_start.as_second(),
                as_of.recent_completed_until.as_second()
            ],
            // SQLite counts are signed 64-bit and never negative.
            |row| row.get::<_, i64>(0).map(i64::unsigned_abs),
        )
    })
    .map_err(storage_error)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn end_of_day_prefilter_does_not_sort_candidates_in_sqlite() {
        let mut connection = Connection::open_in_memory().unwrap();
        crate::migration::migrate(&mut connection, std::path::Path::new(".")).unwrap();
        let sql = analysis_task_sql(&AnalysisTaskScope::EndOfDay {
            zone: TimeZone::UTC,
        });
        let mut statement = connection
            .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
            .unwrap();
        let plan = statement
            .query_map(params!["2026-03-08", "2026-03-09", 0, 0], |row| {
                row.get::<_, String>(3)
            })
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert!(
            !plan.iter().any(|step| step.contains("ORDER BY")),
            "{plan:?}"
        );
    }
}
