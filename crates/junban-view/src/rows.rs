//! Today rows and the keyed changes that turn one row list into the next.

use std::collections::{HashMap, HashSet};

use jiff::civil::Date;
use junban_server::{CatalogResponse, TaskDto};

/// A tag as the Today list shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Chip {
    pub name: String,
    /// `0xRRGGBB`.
    pub color: u32,
}

/// One task as the Today list shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
    pub id: String,
    /// The task revision this row shows; an edit begun from it must still match on save.
    pub revision: u64,
    pub title: String,
    pub due: String,
    pub project: String,
    /// `0xRRGGBB`; 0 without a project.
    pub project_color: u32,
    /// The tag names, comma separated.
    pub tags: String,
    pub chips: Vec<Chip>,
    /// 1 (highest) to 4; 0 when unset.
    pub priority: u8,
    pub overdue: bool,
    /// A change to this task is being saved.
    pub pending: bool,
}

/// One step from the shown rows towards the next rows. Apply changes in order; indexes
/// refer to the list as it stands after the previous change. Rows that keep their id keep
/// their place, so a list widget keeps their focus and scroll position.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RowChange {
    Insert(usize, Row),
    Remove(usize),
    Set(usize, Row),
}

/// A project or tag name and colour.
type Named = (String, u32);

/// Project and tag names by id.
#[derive(Default)]
pub(crate) struct Names {
    projects: HashMap<String, Named>,
    tags: HashMap<String, Named>,
    pub(crate) revision: u64,
}

impl Names {
    pub(crate) fn new(catalog: CatalogResponse) -> Self {
        Self {
            projects: catalog
                .projects
                .into_iter()
                .map(|project| (project.id, (project.name, rgb(&project.color))))
                .collect(),
            tags: catalog
                .tags
                .into_iter()
                .map(|tag| (tag.id, (tag.name, rgb(&tag.color))))
                .collect(),
            revision: catalog.revision,
        }
    }

    /// Whether a task names a project or tag this catalog has never seen.
    pub(crate) fn misses(&self, task: &TaskDto) -> bool {
        task.project_id
            .as_ref()
            .is_some_and(|id| !self.projects.contains_key(id))
            || task.tag_ids.iter().any(|id| !self.tags.contains_key(id))
    }
}

/// The owner stores every project and tag colour as `#RRGGBB`.
fn rgb(hex: &str) -> u32 {
    u32::from_str_radix(hex.trim_start_matches('#'), 16).unwrap_or_default()
}

pub(crate) fn heading(as_of: Date) -> String {
    as_of.strftime("%b %-d · Today · %A").to_string()
}

/// Overdue tasks first, each group in the owner's order.
pub(crate) fn build(
    tasks: &[TaskDto],
    as_of: Date,
    names: &Names,
    pending: &HashSet<&str>,
) -> Vec<Row> {
    let mut rows: Vec<Row> = tasks
        .iter()
        .map(|task| {
            let project = task
                .project_id
                .as_ref()
                .and_then(|id| names.projects.get(id));
            let chips: Vec<Chip> = task
                .tag_ids
                .iter()
                .filter_map(|id| names.tags.get(id))
                .map(|(name, color)| Chip {
                    name: name.clone(),
                    color: *color,
                })
                .collect();
            Row {
                id: task.id.clone(),
                revision: task.revision,
                title: task.title.clone(),
                due: task
                    .due_date
                    .map(|date| date.strftime("%-m/%-d/%Y").to_string())
                    .unwrap_or_default(),
                project: project.map(|p| p.0.clone()).unwrap_or_default(),
                project_color: project.map_or(0, |p| p.1),
                tags: chips
                    .iter()
                    .map(|chip| chip.name.as_str())
                    .collect::<Vec<_>>()
                    .join(", "),
                chips,
                priority: task.priority.unwrap_or(0),
                overdue: task.due_date.is_some_and(|date| date < as_of),
                pending: pending.contains(task.id.as_str()),
            }
        })
        .collect();
    rows.sort_by_key(|row| !row.overdue);
    rows
}

/// Changes that turn `old` into `new`, keyed by task id. A row that moved is removed and
/// inserted again; every other surviving row is updated in place or left alone.
pub(crate) fn diff(old: &[Row], new: &[Row]) -> Vec<RowChange> {
    let keep: HashSet<&str> = new.iter().map(|row| row.id.as_str()).collect();
    let mut changes = Vec::new();
    let mut current: Vec<&Row> = Vec::with_capacity(old.len());
    for (index, row) in old.iter().enumerate().rev() {
        if keep.contains(row.id.as_str()) {
            current.push(row);
        } else {
            changes.push(RowChange::Remove(index));
        }
    }
    current.reverse();
    for (index, row) in new.iter().enumerate() {
        match current.get(index) {
            Some(shown) if shown.id == row.id => {
                if *shown != row {
                    changes.push(RowChange::Set(index, row.clone()));
                }
                continue;
            }
            _ => {}
        }
        if let Some(from) = current[index..].iter().position(|shown| shown.id == row.id) {
            current.remove(index + from);
            changes.push(RowChange::Remove(index + from));
        }
        current.insert(index, row);
        changes.push(RowChange::Insert(index, row.clone()));
    }
    changes
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: &str, title: &str) -> Row {
        Row {
            id: id.to_owned(),
            revision: 1,
            title: title.to_owned(),
            due: String::new(),
            project: String::new(),
            project_color: 0,
            tags: String::new(),
            chips: Vec::new(),
            priority: 0,
            overdue: false,
            pending: false,
        }
    }

    fn apply(mut rows: Vec<Row>, changes: &[RowChange]) -> Vec<Row> {
        for change in changes {
            match change.clone() {
                RowChange::Insert(index, row) => rows.insert(index, row),
                RowChange::Remove(index) => {
                    rows.remove(index);
                }
                RowChange::Set(index, row) => rows[index] = row,
            }
        }
        rows
    }

    #[test]
    fn unchanged_rows_produce_no_changes() {
        let rows = vec![row("a", "A"), row("b", "B")];
        assert!(diff(&rows, &rows).is_empty());
    }

    #[test]
    fn an_edit_updates_only_that_row_in_place() {
        let old = vec![row("a", "A"), row("b", "B"), row("c", "C")];
        let new = vec![row("a", "A"), row("b", "Renamed"), row("c", "C")];
        assert_eq!(diff(&old, &new), [RowChange::Set(1, row("b", "Renamed"))]);
    }

    #[test]
    fn inserts_and_removals_leave_other_rows_alone() {
        let old = vec![row("a", "A"), row("b", "B"), row("c", "C")];
        let new = vec![row("new", "N"), row("a", "A"), row("c", "C")];
        assert_eq!(
            diff(&old, &new),
            [RowChange::Remove(1), RowChange::Insert(0, row("new", "N"))]
        );
    }

    #[test]
    fn any_reordering_converges() {
        let ids = ["a", "b", "c", "d", "e"];
        let old: Vec<Row> = ids.iter().map(|id| row(id, id)).collect();
        let orders: [&[&str]; 5] = [
            &["e", "d", "c", "b", "a"],
            &["b", "a", "x", "d"],
            &[],
            &["c"],
            &["y", "a", "b", "c", "d", "e", "z"],
        ];
        for order in orders {
            let new: Vec<Row> = order.iter().map(|id| row(id, &id.repeat(2))).collect();
            assert_eq!(apply(old.clone(), &diff(&old, &new)), new, "{order:?}");
        }
    }
}
