//! Conflict-safe undo with post-image validation and redo receipts.

use std::collections::{HashMap, HashSet};

use jiff::Timestamp;
use junban_app::{
    AffectedIds, CommittedMutation, EventType, RepositoryError, ResourceRef, ResourceSnapshot,
    ResyncScope,
};
use junban_domain::{
    CommentId, OperationId, Project, ProjectId, SortOrder, Tag, TagId, Task, TaskActivityAction,
    TaskId, TimeBlockId, TimeSlotId,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use crate::detail_ops::{blocks_relation_exists, insert_blocks_relation};
use crate::helpers::{diff_task_fields, validate_task_refs};
use crate::ops_types::{
    ClosureBlockLink, ClosureSlotMembership, Inverse, PostImage, TaskClosure,
    restore_tasks_inverse, restore_tasks_with_planning, undo_pair,
};
use crate::reminder_ops::{
    load_reminder_occurrence, load_reminder_snapshot, reminders_into_post,
    replace_reminders_for_tasks, restore_reminder_occurrence,
};
use crate::rows::{
    activity_action_str, delete_task_row, field_activity, insert_new_task, load_comment,
    load_project, load_tag, load_task, reserve_task_sort_order, revision_to_i64, storage_error,
    task_exists, task_scope_changed, update_task_row,
};
use crate::timeblock_ops::{
    detach_planning_links_for_tasks, load_time_block, load_time_slot, restore_planning_links,
};
use crate::tx::{MutationEffect, canonical_json, mutate};

#[derive(Serialize)]
#[serde(tag = "op", rename_all = "snake_case")]
struct UndoReq {
    source_operation_id: String,
}

fn missing_as_conflict(error: RepositoryError) -> RepositoryError {
    match error {
        RepositoryError::NotFound => RepositoryError::Conflict,
        other => other,
    }
}

fn validate_deleted_task_references(
    tx: &Connection,
    deleted_ids: &[TaskId],
    post: &PostImage,
) -> Result<(), RepositoryError> {
    if deleted_ids.is_empty() {
        return Ok(());
    }
    let mut expected: HashMap<_, [i64; 8]> = HashMap::with_capacity(deleted_ids.len());
    for id in deleted_ids {
        if !post.tasks.contains_key(&id.to_string()) {
            return Err(RepositoryError::Conflict);
        }
        expected.insert(*id, [0; 8]);
    }
    let mut count = |id: TaskId, column: usize| {
        if let Some(counts) = expected.get_mut(&id) {
            counts[column] += 1;
        }
    };
    for task in post.tasks.values() {
        if let Some(parent) = task.parent_id {
            count(parent, 0);
        }
        if let Some(source) = task.recurrence_source_id {
            count(source, 1);
        }
    }
    for comment in post.comments.values() {
        count(comment.task_id, 2);
    }
    for relation in &post.relations_present {
        count(relation.from_task_id, 3);
        count(relation.to_task_id, 4);
    }
    for block in post.time_blocks.values() {
        if let Some(task_id) = block.task_id {
            count(task_id, 5);
        }
    }
    for slot in post.time_slots.values() {
        for id in &slot.task_ids {
            count(*id, 6);
        }
    }
    for reminder in post.reminders.values() {
        count(reminder.task_id, 7);
    }

    // The post-image rows have already been checked by identity. Any extra reference
    // would be dropped or cleared by this inverse, and is not owned by its receipt.
    let mut statement = tx
        .prepare_cached(
            "SELECT
                (SELECT COUNT(*) FROM tasks WHERE parent_id = ?1),
                (SELECT COUNT(*) FROM tasks WHERE recurrence_source_id = ?1),
                (SELECT COUNT(*) FROM comments WHERE task_id = ?1),
                (SELECT COUNT(*) FROM task_relations WHERE from_task_id = ?1),
                (SELECT COUNT(*) FROM task_relations WHERE to_task_id = ?1),
                (SELECT COUNT(*) FROM time_blocks WHERE task_id = ?1),
                (SELECT COUNT(*) FROM time_slot_tasks WHERE task_id = ?1),
                (SELECT COUNT(*) FROM reminder_occurrences WHERE task_id = ?1)",
        )
        .map_err(storage_error)?;
    for (id, counts) in expected {
        let actual: [i64; 8] = statement
            .query_row([id.to_string()], |row| {
                Ok([
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                ])
            })
            .map_err(storage_error)?;
        if actual != counts {
            return Err(RepositoryError::Conflict);
        }
    }
    Ok(())
}

type CompensationVersions = HashMap<u64, HashMap<TaskId, u64>>;

fn task_version_origin(
    tx: &Connection,
    versions: &mut CompensationVersions,
    task_id: TaskId,
    mut revision: u64,
) -> Result<u64, RepositoryError> {
    // A compensating revision is proven by the durable undo link, and only by the
    // full task version that its source inverse actually restored. An ordinary
    // write of identical content is not a continuation of the earlier version.
    while revision > 0 {
        let restored = match versions.entry(revision) {
            std::collections::hash_map::Entry::Occupied(entry) => entry.into_mut(),
            std::collections::hash_map::Entry::Vacant(entry) => {
                let inverse_json: Option<String> = tx
                    .prepare_cached(
                        "SELECT source.inverse_json
                         FROM operation_undo AS compensation
                         JOIN operation_undo AS source
                           ON source.undone_by_operation_id = compensation.source_operation_id
                         WHERE compensation.source_revision = ?1
                           AND source.source_revision < compensation.source_revision",
                    )
                    .map_err(storage_error)?
                    .query_row([revision_to_i64(revision)?], |row| row.get(0))
                    .optional()
                    .map_err(storage_error)?;
                let tasks = match inverse_json {
                    Some(json) => match serde_json::from_str(&json).map_err(storage_error)? {
                        Inverse::RestoreClosure { closure } => closure.tasks,
                        Inverse::RestoreTasks { tasks, .. }
                        | Inverse::RestoreImport { tasks, .. } => tasks,
                        Inverse::ReverseCompletion { sources, .. } => sources,
                        _ => Vec::new(),
                    },
                    None => Vec::new(),
                };
                entry.insert(
                    tasks
                        .into_iter()
                        .map(|task| (task.id, task.revision))
                        .collect(),
                )
            }
        };
        match restored.get(&task_id).copied() {
            Some(previous) if previous < revision => revision = previous,
            _ => break,
        }
    }
    Ok(revision)
}

fn task_matches_post(
    tx: &Connection,
    versions: &mut CompensationVersions,
    mut actual: Task,
    expected: &Task,
) -> Result<bool, RepositoryError> {
    if actual.revision <= expected.revision {
        return Ok(&actual == expected);
    }
    let actual_revision = actual.revision;
    actual.revision = expected.revision;
    actual.updated_at = expected.updated_at;
    if &actual != expected {
        return Ok(false);
    }
    Ok(
        task_version_origin(tx, versions, actual.id, actual_revision)?
            == task_version_origin(tx, versions, expected.id, expected.revision)?,
    )
}

fn restore_relation(
    tx: &Connection,
    relation: &junban_domain::TaskRelation,
) -> Result<(), RepositoryError> {
    insert_blocks_relation(tx, relation.from_task_id, relation.to_task_id)
        .map(|_| ())
        .map_err(|error| match error {
            RepositoryError::NotFound | RepositoryError::Validation(_) => RepositoryError::Conflict,
            other => other,
        })
}

pub(crate) fn validate_inverse_post_image(
    tx: &rusqlite::Connection,
    inverse: &Inverse,
    post: &PostImage,
) -> Result<(), RepositoryError> {
    // Older uncompletions could omit sources from the post-image or
    // leave a redo inverse covering only one side of a recurring change.
    match inverse {
        Inverse::RestoreTasks { tasks, .. }
            if tasks.len() != post.tasks.len() + post.absent_task_ids.len()
                || tasks.iter().any(|task| {
                    !post.tasks.contains_key(&task.id.to_string())
                        && !post.absent_task_ids.contains(&task.id)
                }) =>
        {
            return Err(RepositoryError::Conflict);
        }
        Inverse::DeleteTasks { task_ids }
            if task_ids.len() != post.tasks.len() || !post.absent_task_ids.is_empty() =>
        {
            return Err(RepositoryError::Conflict);
        }
        _ => {}
    }
    for id in &post.absent_task_ids {
        if task_exists(tx, *id)? {
            return Err(RepositoryError::Conflict);
        }
    }
    let mut versions = CompensationVersions::new();
    for (id, expected) in &post.tasks {
        let task_id = TaskId::parse(id).map_err(storage_error)?;
        let actual = load_task(tx, task_id).map_err(missing_as_conflict)?;
        if !task_matches_post(tx, &mut versions, actual, expected)? {
            return Err(RepositoryError::Conflict);
        }
    }
    for id in &post.absent_project_ids {
        match load_project(tx, *id) {
            Ok(_) => return Err(RepositoryError::Conflict),
            Err(RepositoryError::NotFound) => {}
            Err(error) => return Err(error),
        }
    }
    for (id, expected) in &post.projects {
        let project_id = ProjectId::parse(id).map_err(storage_error)?;
        if load_project(tx, project_id).map_err(missing_as_conflict)? != *expected {
            return Err(RepositoryError::Conflict);
        }
    }
    for id in &post.absent_tag_ids {
        match load_tag(tx, *id) {
            Ok(_) => return Err(RepositoryError::Conflict),
            Err(RepositoryError::NotFound) => {}
            Err(error) => return Err(error),
        }
    }
    for (id, expected) in &post.tags {
        let tag_id = TagId::parse(id).map_err(storage_error)?;
        if load_tag(tx, tag_id).map_err(missing_as_conflict)? != *expected {
            return Err(RepositoryError::Conflict);
        }
    }
    if let Inverse::DeleteImport {
        task_ids,
        projects,
        tags,
    } = inverse
    {
        validate_import_catalog_ownership(tx, task_ids, projects, tags)?;
    }
    for id in &post.absent_comment_ids {
        match load_comment(tx, *id) {
            Ok(_) => return Err(RepositoryError::Conflict),
            Err(RepositoryError::NotFound) => {}
            Err(error) => return Err(error),
        }
    }
    for (id, expected) in &post.comments {
        let comment_id = CommentId::parse(id).map_err(storage_error)?;
        let actual = load_comment(tx, comment_id).map_err(missing_as_conflict)?;
        if &actual != expected {
            return Err(RepositoryError::Conflict);
        }
    }
    for relation in &post.relations_present {
        if !blocks_relation_exists(tx, relation)? {
            return Err(RepositoryError::Conflict);
        }
    }
    for relation in &post.relations_absent {
        if blocks_relation_exists(tx, relation)? {
            return Err(RepositoryError::Conflict);
        }
    }
    for (id, order) in &post.orders {
        let task_id = TaskId::parse(id).map_err(storage_error)?;
        let actual = load_task(tx, task_id).map_err(missing_as_conflict)?;
        if actual.sort_order.get() != *order {
            return Err(RepositoryError::Conflict);
        }
    }
    for expected in post.reminders.values() {
        let actual = load_reminder_occurrence(tx, expected.task_id, expected.remind_at)?
            .ok_or(RepositoryError::Conflict)?;
        if &actual != expected {
            return Err(RepositoryError::Conflict);
        }
    }
    for (id, expected) in &post.time_slots {
        let slot_id = TimeSlotId::parse(id).map_err(storage_error)?;
        let actual = load_time_slot(tx, slot_id).map_err(missing_as_conflict)?;
        if actual.revision != expected.revision
            || actual.task_ids.as_slice() != expected.task_ids.as_slice()
        {
            return Err(RepositoryError::Conflict);
        }
    }
    for (id, expected) in &post.time_blocks {
        let block_id = TimeBlockId::parse(id).map_err(storage_error)?;
        let actual = load_time_block(tx, block_id).map_err(missing_as_conflict)?;
        if actual.revision != expected.revision || actual.task_id != expected.task_id {
            return Err(RepositoryError::Conflict);
        }
    }
    let deleted_ids = match inverse {
        Inverse::DeleteTasks { task_ids } | Inverse::DeleteImport { task_ids, .. } => task_ids,
        Inverse::ReverseCompletion { generated_ids, .. } => generated_ids,
        _ => return Ok(()),
    };
    validate_deleted_task_references(tx, deleted_ids, post)
}

fn restore_closure(
    tx: &rusqlite::Connection,
    closure: &TaskClosure,
    now: Timestamp,
    revision: u64,
) -> Result<(Vec<TimeSlotId>, Vec<TimeBlockId>), RepositoryError> {
    let mut remaining: HashMap<_, _> = closure.tasks.iter().map(|task| (task.id, task)).collect();
    while !remaining.is_empty() {
        let ready: Vec<TaskId> = remaining
            .values()
            .filter(|task| {
                [task.parent_id, task.recurrence_source_id]
                    .into_iter()
                    .flatten()
                    .all(|dependency| !remaining.contains_key(&dependency))
            })
            .map(|task| task.id)
            .collect();
        if ready.is_empty() {
            return Err(RepositoryError::Conflict);
        }
        for id in ready {
            let mut task = remaining.remove(&id).expect("ready").clone();
            task.revision = revision;
            task.updated_at = now;
            if let Some(parent) = task.parent_id
                && !task_exists(tx, parent)?
            {
                return Err(RepositoryError::Conflict);
            }
            if let Err(error) = validate_task_refs(tx, &task) {
                return Err(match error {
                    RepositoryError::NotFound => RepositoryError::Conflict,
                    other => other,
                });
            }
            if task_exists(tx, task.id)? {
                return Err(RepositoryError::Conflict);
            }
            insert_new_task(tx, &mut task)?;
        }
    }
    for comment in &closure.comments {
        tx.execute(
            "INSERT INTO comments(id, task_id, content, created_at, updated_at) VALUES (?1,?2,?3,?4,?5)",
            params![
                comment.id.to_string(),
                comment.task_id.to_string(),
                comment.content.as_str(),
                comment.created_at.to_string(),
                comment.updated_at.to_string(),
            ],
        )
        .map_err(|_| RepositoryError::Conflict)?;
    }
    for relation in &closure.relations {
        restore_relation(tx, relation)?;
    }
    for activity in &closure.activity {
        tx.execute(
            "INSERT OR IGNORE INTO task_activity(
                revision, sequence, operation_id, task_id, action, field, old_value, new_value, created_at
             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![
                revision_to_i64(activity.revision)?,
                i64::from(activity.sequence),
                activity.operation_id.to_string(),
                activity.task_id.to_string(),
                activity_action_str(activity.action),
                activity.field,
                activity.old_value,
                activity.new_value,
                activity.created_at.to_string(),
            ],
        )
        .map_err(storage_error)?;
    }
    for reminder in &closure.reminders {
        restore_reminder_occurrence(tx, reminder, None, now)?;
    }
    restore_planning_links(
        tx,
        &closure.slot_memberships,
        &closure.block_links,
        now,
        revision,
    )
}

/// Planning links captured while applying a delete inverse, owned by the redo restore.
#[derive(Debug, Default, Clone)]
pub(crate) struct DetachedPlanning {
    slot_memberships: Vec<ClosureSlotMembership>,
    block_links: Vec<ClosureBlockLink>,
}

/// Result of applying a stored inverse inside a mutation transaction.
pub(crate) struct InverseApply {
    pub affected: AffectedIds,
    pub activity: Vec<junban_domain::TaskActivity>,
    pub snapshot: Option<ResourceSnapshot>,
    pub resync: ResyncScope,
    pub detached: DetachedPlanning,
}

fn validate_import_catalog_ownership(
    tx: &rusqlite::Connection,
    task_ids: &[TaskId],
    projects: &[Project],
    tags: &[Tag],
) -> Result<(), RepositoryError> {
    let owned_tasks = task_ids.iter().copied().collect::<HashSet<_>>();
    for project in projects {
        let mut statement = tx
            .prepare("SELECT id FROM tasks WHERE project_id = ?1")
            .map_err(storage_error)?;
        let rows = statement
            .query_map([project.id.to_string()], |row| row.get::<_, String>(0))
            .map_err(storage_error)?;
        for row in rows {
            let id = TaskId::parse(&row.map_err(storage_error)?).map_err(storage_error)?;
            if !owned_tasks.contains(&id) {
                return Err(RepositoryError::Conflict);
            }
        }
        let external_refs: i64 = tx
            .query_row(
                "SELECT
                    (SELECT COUNT(*) FROM sections WHERE project_id = ?1) +
                    (SELECT COUNT(*) FROM projects WHERE parent_id = ?1) +
                    (SELECT COUNT(*) FROM templates WHERE project_id = ?1) +
                    (SELECT COUNT(*) FROM time_slots WHERE project_id = ?1)",
                [project.id.to_string()],
                |row| row.get(0),
            )
            .map_err(storage_error)?;
        if external_refs != 0 {
            return Err(RepositoryError::Conflict);
        }
    }
    for tag in tags {
        let mut statement = tx
            .prepare("SELECT task_id FROM task_tags WHERE tag_id = ?1")
            .map_err(storage_error)?;
        let rows = statement
            .query_map([tag.id.to_string()], |row| row.get::<_, String>(0))
            .map_err(storage_error)?;
        for row in rows {
            let id = TaskId::parse(&row.map_err(storage_error)?).map_err(storage_error)?;
            if !owned_tasks.contains(&id) {
                return Err(RepositoryError::Conflict);
            }
        }
        let template_refs: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM template_tags WHERE tag_id = ?1",
                [tag.id.to_string()],
                |row| row.get(0),
            )
            .map_err(storage_error)?;
        if template_refs != 0 {
            return Err(RepositoryError::Conflict);
        }
    }
    Ok(())
}

fn insert_import_project(
    tx: &rusqlite::Connection,
    project: &Project,
) -> Result<(), RepositoryError> {
    tx.execute(
        "INSERT INTO projects(id,name,color,icon,parent_id,favorite,archived,view_style,sort_order,created_at,updated_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
        params![
            project.id.to_string(),
            project.name.as_str(),
            project.color.as_str(),
            project.icon.as_ref().map(ToString::to_string),
            project.parent_id.map(|id| id.to_string()),
            i64::from(project.favorite),
            i64::from(project.archived),
            match project.view {
                junban_domain::ProjectView::List => "list",
                junban_domain::ProjectView::Board => "board",
                junban_domain::ProjectView::Calendar => "calendar",
            },
            project.sort_order.get(),
            project.created_at.to_string(),
            project.updated_at.to_string(),
        ],
    )
    .map_err(|_| RepositoryError::Conflict)?;
    Ok(())
}

fn insert_import_tag(tx: &rusqlite::Connection, tag: &Tag) -> Result<(), RepositoryError> {
    tx.execute(
        "INSERT INTO tags(id,name,name_normalized,color,created_at,updated_at) VALUES (?1,?2,?3,?4,?5,?6)",
        params![
            tag.id.to_string(),
            tag.name.as_str(),
            crate::rows::normalize_tag_name(tag.name.as_str()),
            tag.color.as_str(),
            tag.created_at.to_string(),
            tag.updated_at.to_string(),
        ],
    )
    .map_err(|_| RepositoryError::Conflict)?;
    Ok(())
}

pub(crate) fn apply_inverse(
    tx: &rusqlite::Connection,
    inverse: &Inverse,
    now: Timestamp,
    revision: u64,
    operation_id: OperationId,
) -> Result<InverseApply, RepositoryError> {
    match inverse {
        Inverse::DeleteTasks { task_ids } => {
            let mut affected = Vec::new();
            let mut activity = Vec::new();
            for id in task_ids {
                if task_exists(tx, *id)? {
                    affected.push(*id);
                }
            }
            // Explicit planning detach on every delete inverse (create-undo and
            // delete-redo) so FK CASCADE/SET NULL cannot drop unrecovered links.
            // Capture exact live memberships/links for the redo RestoreTasks inverse.
            let planning = detach_planning_links_for_tasks(tx, &affected, now, revision)?;
            let detached = DetachedPlanning {
                slot_memberships: planning.slot_memberships,
                block_links: planning.block_links,
            };
            for (index, id) in affected.iter().enumerate() {
                delete_task_row(tx, *id)?;
                activity.push(field_activity(
                    revision,
                    u32::try_from(index).unwrap_or(u32::MAX),
                    operation_id,
                    *id,
                    TaskActivityAction::Deleted,
                    None,
                    None,
                    None,
                    now,
                ));
            }
            Ok(InverseApply {
                affected: AffectedIds {
                    task_ids: affected,
                    time_slot_ids: planning.time_slot_ids,
                    time_block_ids: planning.time_block_ids,
                    ..AffectedIds::default()
                },
                activity,
                snapshot: None,
                resync: ResyncScope::TASKS,
                detached,
            })
        }
        Inverse::DeleteImport {
            task_ids,
            projects,
            tags,
        } => {
            let mut affected = Vec::with_capacity(task_ids.len());
            for id in task_ids {
                if task_exists(tx, *id)? {
                    affected.push(*id);
                }
            }
            let planning = detach_planning_links_for_tasks(tx, &affected, now, revision)?;
            let detached = DetachedPlanning {
                slot_memberships: planning.slot_memberships,
                block_links: planning.block_links,
            };
            let mut activity = Vec::with_capacity(affected.len());
            for (index, id) in affected.iter().enumerate() {
                delete_task_row(tx, *id)?;
                activity.push(field_activity(
                    revision,
                    u32::try_from(index).unwrap_or(u32::MAX),
                    operation_id,
                    *id,
                    TaskActivityAction::Deleted,
                    None,
                    None,
                    None,
                    now,
                ));
            }
            for tag in tags {
                tx.execute("DELETE FROM tags WHERE id = ?1", [tag.id.to_string()])
                    .map_err(storage_error)?;
            }
            for project in projects {
                tx.execute(
                    "DELETE FROM projects WHERE id = ?1",
                    [project.id.to_string()],
                )
                .map_err(storage_error)?;
            }
            Ok(InverseApply {
                affected: AffectedIds {
                    task_ids: affected,
                    project_ids: projects.iter().map(|item| item.id).collect(),
                    tag_ids: tags.iter().map(|item| item.id).collect(),
                    time_slot_ids: planning.time_slot_ids,
                    time_block_ids: planning.time_block_ids,
                    ..AffectedIds::default()
                },
                activity,
                snapshot: None,
                resync: ResyncScope::BOTH,
                detached,
            })
        }
        Inverse::RestoreImport {
            tasks,
            projects,
            tags,
        } => {
            for project in projects {
                insert_import_project(tx, project)?;
            }
            for tag in tags {
                insert_import_tag(tx, tag)?;
            }
            let mut activity = Vec::with_capacity(tasks.len());
            for (index, task) in tasks.iter().enumerate() {
                let mut restored = task.clone();
                restored.revision = revision;
                restored.updated_at = now;
                validate_task_refs(tx, &restored).map_err(missing_as_conflict)?;
                insert_new_task(tx, &mut restored)?;
                activity.push(field_activity(
                    revision,
                    u32::try_from(index).unwrap_or(u32::MAX),
                    operation_id,
                    restored.id,
                    TaskActivityAction::Restored,
                    None,
                    None,
                    None,
                    now,
                ));
            }
            Ok(InverseApply {
                affected: AffectedIds {
                    task_ids: tasks.iter().map(|item| item.id).collect(),
                    project_ids: projects.iter().map(|item| item.id).collect(),
                    tag_ids: tags.iter().map(|item| item.id).collect(),
                    ..AffectedIds::default()
                },
                activity,
                snapshot: None,
                resync: ResyncScope::BOTH,
                detached: DetachedPlanning::default(),
            })
        }
        Inverse::RestoreClosure { closure } => {
            let (time_slot_ids, time_block_ids) = restore_closure(tx, closure, now, revision)?;
            let ids: Vec<_> = closure.tasks.iter().map(|t| t.id).collect();
            let activity = ids
                .iter()
                .enumerate()
                .map(|(index, id)| {
                    field_activity(
                        revision,
                        u32::try_from(index).unwrap_or(u32::MAX),
                        operation_id,
                        *id,
                        TaskActivityAction::Restored,
                        None,
                        None,
                        None,
                        now,
                    )
                })
                .collect();
            Ok(InverseApply {
                affected: AffectedIds {
                    task_ids: ids,
                    time_slot_ids,
                    time_block_ids,
                    ..AffectedIds::default()
                },
                activity,
                snapshot: None,
                resync: ResyncScope::TASKS,
                detached: DetachedPlanning::default(),
            })
        }
        Inverse::ReverseCompletion {
            sources,
            generated_ids,
            source_reminders,
        } => {
            // Drop receipt-owned generated children first, then restore sources.
            let mut affected = Vec::new();
            let mut activity = Vec::new();
            let mut seq = 0u32;
            for id in generated_ids {
                if task_exists(tx, *id)? {
                    delete_task_row(tx, *id)?;
                    affected.push(*id);
                    activity.push(field_activity(
                        revision,
                        seq,
                        operation_id,
                        *id,
                        TaskActivityAction::Deleted,
                        None,
                        None,
                        None,
                        now,
                    ));
                    seq = seq.saturating_add(1);
                }
            }
            let mut source_ids = Vec::with_capacity(sources.len());
            for task in sources {
                let before = load_task(tx, task.id).map_err(missing_as_conflict)?;
                let mut restored = task.clone();
                if let Err(error) = validate_task_refs(tx, &restored) {
                    return Err(missing_as_conflict(error));
                }
                restored.revision = revision;
                restored.updated_at = now;
                update_task_row(tx, &restored)?;
                let diffs = diff_task_fields(&before, &restored, revision, operation_id, now, seq);
                seq = seq.saturating_add(u32::try_from(diffs.len()).unwrap_or(0));
                activity.extend(diffs);
                affected.push(restored.id);
                source_ids.push(restored.id);
            }
            replace_reminders_for_tasks(tx, &source_ids, source_reminders, now)?;
            Ok(InverseApply {
                affected: AffectedIds {
                    task_ids: affected,
                    ..AffectedIds::default()
                },
                activity,
                snapshot: None,
                resync: ResyncScope::TASKS,
                detached: DetachedPlanning::default(),
            })
        }
        Inverse::RestoreTasks {
            tasks,
            reminders,
            slot_memberships,
            block_links,
        } => {
            let mut affected = Vec::new();
            let mut activity = Vec::new();
            let mut seq = 0u32;
            let mut snapshot = None;
            for task in tasks {
                let before = match load_task(tx, task.id) {
                    Ok(task) => Some(task),
                    Err(RepositoryError::NotFound) => None,
                    Err(error) => return Err(error),
                };
                let mut restored = task.clone();
                // Validate external references before any insert/update write.
                if let Err(error) = validate_task_refs(tx, &restored) {
                    return Err(missing_as_conflict(error));
                }
                restored.revision = revision;
                restored.updated_at = now;
                if let Some(before) = &before {
                    if task_scope_changed(before, &restored) {
                        reserve_task_sort_order(tx, &mut restored)?;
                    }
                    update_task_row(tx, &restored)?;
                } else {
                    insert_new_task(tx, &mut restored)?;
                }
                if let Some(before) = before {
                    let diffs =
                        diff_task_fields(&before, &restored, revision, operation_id, now, seq);
                    seq = seq.saturating_add(u32::try_from(diffs.len()).unwrap_or(0));
                    activity.extend(diffs);
                } else {
                    activity.push(field_activity(
                        revision,
                        seq,
                        operation_id,
                        restored.id,
                        TaskActivityAction::Restored,
                        None,
                        None,
                        None,
                        now,
                    ));
                    seq += 1;
                }
                affected.push(restored.id);
                if tasks.len() == 1 {
                    snapshot = Some(ResourceSnapshot::task(restored));
                }
            }
            let task_ids: Vec<_> = tasks.iter().map(|task| task.id).collect();
            replace_reminders_for_tasks(tx, &task_ids, reminders, now)?;
            // Reattach receipt-owned planning links after task rows exist again.
            let (time_slot_ids, time_block_ids) =
                restore_planning_links(tx, slot_memberships, block_links, now, revision)?;
            let resync =
                if tasks.len() > 1 || !time_slot_ids.is_empty() || !time_block_ids.is_empty() {
                    ResyncScope::TASKS
                } else {
                    ResyncScope::NONE
                };
            Ok(InverseApply {
                affected: AffectedIds {
                    task_ids: affected,
                    time_slot_ids,
                    time_block_ids,
                    ..AffectedIds::default()
                },
                activity,
                snapshot,
                resync,
                detached: DetachedPlanning::default(),
            })
        }
        Inverse::RestoreOrders { orders } => {
            let mut affected = Vec::new();
            let mut activity = Vec::new();
            for (index, (id, order)) in orders.iter().enumerate() {
                let mut task = load_task(tx, *id).map_err(missing_as_conflict)?;
                task.sort_order = *order;
                task.updated_at = now;
                task.revision = revision;
                update_task_row(tx, &task)?;
                affected.push(*id);
                activity.push(field_activity(
                    revision,
                    u32::try_from(index).unwrap_or(u32::MAX),
                    operation_id,
                    *id,
                    TaskActivityAction::Updated,
                    Some("sort_order"),
                    None,
                    Some(order.get().to_string()),
                    now,
                ));
            }
            Ok(InverseApply {
                affected: AffectedIds {
                    task_ids: affected,
                    ..AffectedIds::default()
                },
                activity,
                snapshot: None,
                resync: ResyncScope::TASKS,
                detached: DetachedPlanning::default(),
            })
        }
        Inverse::RestoreComment { before, after_id } => match before {
            None => {
                let current = load_comment(tx, *after_id).map_err(missing_as_conflict)?;
                tx.execute("DELETE FROM comments WHERE id=?1", [after_id.to_string()])
                    .map_err(storage_error)?;
                Ok(InverseApply {
                    affected: AffectedIds {
                        comment_ids: vec![*after_id],
                        task_ids: vec![current.task_id],
                        ..AffectedIds::default()
                    },
                    activity: vec![field_activity(
                        revision,
                        0,
                        operation_id,
                        current.task_id,
                        TaskActivityAction::Updated,
                        Some("comment"),
                        Some(after_id.to_string()),
                        None,
                        now,
                    )],
                    snapshot: None,
                    resync: ResyncScope::NONE,
                    detached: DetachedPlanning::default(),
                })
            }
            Some(comment) => {
                if !task_exists(tx, comment.task_id)? {
                    return Err(RepositoryError::Conflict);
                }
                if load_comment(tx, comment.id).is_ok() {
                    tx.execute(
                        "UPDATE comments SET content=?1, updated_at=?2 WHERE id=?3",
                        params![
                            comment.content.as_str(),
                            now.to_string(),
                            comment.id.to_string()
                        ],
                    )
                    .map_err(storage_error)?;
                } else {
                    tx.execute(
                        "INSERT INTO comments(id, task_id, content, created_at, updated_at) VALUES (?1,?2,?3,?4,?5)",
                        params![
                            comment.id.to_string(),
                            comment.task_id.to_string(),
                            comment.content.as_str(),
                            comment.created_at.to_string(),
                            now.to_string(),
                        ],
                    )
                    .map_err(|_| RepositoryError::Conflict)?;
                }
                let restored = load_comment(tx, comment.id).map_err(missing_as_conflict)?;
                Ok(InverseApply {
                    affected: AffectedIds {
                        comment_ids: vec![comment.id],
                        task_ids: vec![comment.task_id],
                        ..AffectedIds::default()
                    },
                    activity: vec![field_activity(
                        revision,
                        0,
                        operation_id,
                        comment.task_id,
                        TaskActivityAction::Updated,
                        Some("comment"),
                        None,
                        Some(comment.id.to_string()),
                        now,
                    )],
                    snapshot: Some(ResourceSnapshot::Comment { comment: restored }),
                    resync: ResyncScope::NONE,
                    detached: DetachedPlanning::default(),
                })
            }
        },
        Inverse::RestoreRelation { relation, present } => {
            if *present {
                restore_relation(tx, relation)?;
            } else {
                tx.execute(
                    "DELETE FROM task_relations WHERE from_task_id=?1 AND to_task_id=?2 AND kind='blocks'",
                    params![
                        relation.from_task_id.to_string(),
                        relation.to_task_id.to_string()
                    ],
                )
                .map_err(storage_error)?;
            }
            Ok(InverseApply {
                affected: AffectedIds {
                    task_ids: vec![relation.from_task_id, relation.to_task_id],
                    ..AffectedIds::default()
                },
                activity: vec![field_activity(
                    revision,
                    0,
                    operation_id,
                    relation.from_task_id,
                    TaskActivityAction::Updated,
                    Some("blocks"),
                    None,
                    Some(relation.to_task_id.to_string()),
                    now,
                )],
                snapshot: None,
                resync: ResyncScope::TASKS,
                detached: DetachedPlanning::default(),
            })
        }
    }
}

/// Capture all rows touched by a reversal, including deleted successors.
pub(crate) fn capture_task_post(
    tx: &Connection,
    task_ids: &[TaskId],
    now: Timestamp,
) -> Result<PostImage, RepositoryError> {
    let mut post = PostImage::default();
    for id in task_ids {
        match load_task(tx, *id) {
            Ok(task) => {
                post.orders.insert(id.to_string(), task.sort_order.get());
                post.tasks.insert(id.to_string(), task);
            }
            Err(RepositoryError::NotFound) => post.absent_task_ids.push(*id),
            Err(error) => return Err(error),
        }
    }
    reminders_into_post(&mut post, load_reminder_snapshot(tx, task_ids, now)?);
    Ok(post)
}

fn capture_redo_post(
    tx: &rusqlite::Connection,
    affected: &AffectedIds,
    inverse: &Inverse,
    now: Timestamp,
) -> Result<PostImage, RepositoryError> {
    let mut redo_post = capture_task_post(tx, &affected.task_ids, now)?;
    for id in &affected.project_ids {
        if let Ok(project) = load_project(tx, *id) {
            redo_post.projects.insert(project.id.to_string(), project);
        } else {
            redo_post.absent_project_ids.push(*id);
        }
    }
    for id in &affected.tag_ids {
        if let Ok(tag) = load_tag(tx, *id) {
            redo_post.tags.insert(tag.id.to_string(), tag);
        } else {
            redo_post.absent_tag_ids.push(*id);
        }
    }
    for id in &affected.comment_ids {
        if let Ok(comment) = load_comment(tx, *id) {
            redo_post.comments.insert(comment.id.to_string(), comment);
        } else {
            redo_post.absent_comment_ids.push(*id);
        }
    }
    for id in &affected.time_slot_ids {
        if let Ok(slot) = load_time_slot(tx, *id) {
            redo_post.time_slots.insert(
                slot.id.to_string(),
                crate::ops_types::PostTimeSlotState {
                    revision: slot.revision,
                    task_ids: slot.task_ids.as_slice().to_vec(),
                },
            );
        }
    }
    for id in &affected.time_block_ids {
        if let Ok(block) = load_time_block(tx, *id) {
            redo_post.time_blocks.insert(
                block.id.to_string(),
                crate::ops_types::PostTimeBlockState {
                    revision: block.revision,
                    task_id: block.task_id,
                },
            );
        }
    }
    match inverse {
        Inverse::RestoreClosure { closure } => {
            // These are the exact rows just inserted, not arbitrary dependents found later.
            redo_post.comments.extend(
                closure
                    .comments
                    .iter()
                    .map(|comment| (comment.id.to_string(), comment.clone())),
            );
            redo_post.relations_present.clone_from(&closure.relations);
        }
        Inverse::RestoreRelation { relation, present } => {
            if *present {
                redo_post.relations_present.push(relation.clone());
            } else {
                redo_post.relations_absent.push(relation.clone());
            }
        }
        _ => {}
    }
    Ok(redo_post)
}

fn redo_inverse_for(
    inverse: &Inverse,
    post: &PostImage,
    affected: &AffectedIds,
    detached: DetachedPlanning,
) -> Inverse {
    match inverse {
        Inverse::DeleteTasks { .. }
            if post.tasks.len() > 1
                || !post.comments.is_empty()
                || !post.relations_present.is_empty() =>
        {
            Inverse::RestoreClosure {
                closure: TaskClosure {
                    tasks: post.tasks.values().cloned().collect(),
                    comments: post.comments.values().cloned().collect(),
                    relations: post.relations_present.clone(),
                    // Activity survives a task deletion; it has no cascading FK.
                    activity: Vec::new(),
                    reminders: post.reminders.values().cloned().collect(),
                    slot_memberships: detached.slot_memberships,
                    block_links: detached.block_links,
                },
            }
        }
        Inverse::DeleteTasks { .. } => restore_tasks_with_planning(
            post.tasks.values().cloned().collect(),
            post.reminders.values().cloned().collect(),
            detached.slot_memberships,
            detached.block_links,
        ),
        Inverse::DeleteImport { projects, tags, .. } => Inverse::RestoreImport {
            tasks: post.tasks.values().cloned().collect(),
            projects: projects.clone(),
            tags: tags.clone(),
        },
        Inverse::RestoreImport {
            tasks,
            projects,
            tags,
        } => Inverse::DeleteImport {
            task_ids: tasks.iter().map(|item| item.id).collect(),
            projects: projects.clone(),
            tags: tags.clone(),
        },
        Inverse::RestoreClosure { .. } => Inverse::DeleteTasks {
            task_ids: affected.task_ids.clone(),
        },
        Inverse::RestoreTasks { .. } if !post.absent_task_ids.is_empty() => {
            if post.tasks.is_empty() {
                // Redo a deletion.
                Inverse::DeleteTasks {
                    task_ids: post.absent_task_ids.clone(),
                }
            } else {
                // Redo an uncompletion: reopen the sources and remove only the
                // successors restored by Undo, with the usual reference checks.
                Inverse::ReverseCompletion {
                    sources: post.tasks.values().cloned().collect(),
                    generated_ids: post.absent_task_ids.clone(),
                    source_reminders: post.reminders.values().cloned().collect(),
                }
            }
        }
        Inverse::RestoreTasks { .. } | Inverse::ReverseCompletion { .. } => restore_tasks_inverse(
            post.tasks.values().cloned().collect(),
            post.reminders.values().cloned().collect(),
        ),
        Inverse::RestoreOrders { .. } => Inverse::RestoreOrders {
            orders: post
                .orders
                .iter()
                .filter_map(|(id, order)| {
                    TaskId::parse(id)
                        .ok()
                        .map(|id| (id, SortOrder::new(*order)))
                })
                .collect(),
        },
        Inverse::RestoreComment { before, after_id } => Inverse::RestoreComment {
            before: post
                .comments
                .get(&after_id.to_string())
                .cloned()
                .or_else(|| before.clone()),
            after_id: *after_id,
        },
        Inverse::RestoreRelation { relation, present } => Inverse::RestoreRelation {
            relation: relation.clone(),
            present: !*present,
        },
    }
}

pub(crate) fn undo(
    connection: &mut Connection,
    source_operation_id: OperationId,
    new_operation_id: OperationId,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    let request = canonical_json(&UndoReq {
        source_operation_id: source_operation_id.to_string(),
    })?;
    mutate(
        connection,
        new_operation_id,
        request,
        now,
        move |tx, revision| {
            let row = tx
                .query_row(
                    "SELECT inverse_json, post_image_json, undone_by_operation_id
                     FROM operation_undo WHERE source_operation_id = ?1",
                    [source_operation_id.to_string()],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, Option<String>>(2)?,
                        ))
                    },
                )
                .optional()
                .map_err(storage_error)?;
            let Some((inverse_json, post_image_json, undone_by)) = row else {
                return Err(RepositoryError::NotFound);
            };
            if undone_by.is_some() {
                return Err(RepositoryError::Conflict);
            }
            let inverse: Inverse = serde_json::from_str(&inverse_json).map_err(storage_error)?;
            let post: PostImage = serde_json::from_str(&post_image_json).map_err(storage_error)?;
            validate_inverse_post_image(tx, &inverse, &post)?;
            let applied = apply_inverse(tx, &inverse, now, revision, new_operation_id)?;
            let redo_post = capture_redo_post(tx, &applied.affected, &inverse, now)?;
            let redo_inverse =
                redo_inverse_for(&inverse, &post, &applied.affected, applied.detached);
            let undo = undo_pair(&redo_inverse, &redo_post)?;

            let mut affected = applied.affected;
            if matches!(
                inverse,
                Inverse::DeleteImport { .. } | Inverse::RestoreImport { .. }
            ) {
                // Redo retains every owned catalog ID; only the bounded event can omit tags.
                affected.tag_ids =
                    crate::transfer_ops::import_event_tag_ids(affected.tag_ids.into_iter());
            }

            Ok(MutationEffect {
                event_type: EventType::new(EventType::OPERATION_UNDONE),
                primary: Some(ResourceRef::operation(source_operation_id)),
                snapshot: applied.snapshot,
                affected,
                resync: applied.resync,
                task_activity: applied.activity,
                summary_subject: Some(("operation".into(), source_operation_id.to_string())),
                undo: Some(undo),
                mark_undone: Some(source_operation_id),
                uncomplete_outcome: None,
            })
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::detail_ops::tests::{TestProfile, create, operation};
    use crate::{ProfileOwner, SqliteRepository};
    use junban_app::{Repository, TaskPatch};
    use junban_domain::{CommentBody, RelationKind, TaskRelation, TaskTitle};

    async fn rename(
        repo: &SqliteRepository,
        id: TaskId,
        title: &str,
        now: Timestamp,
    ) -> OperationId {
        let op = operation();
        repo.patch_task(
            op,
            id,
            TaskPatch {
                title: Some(TaskTitle::new(title).unwrap()),
                ..TaskPatch::default()
            },
            now,
        )
        .await
        .unwrap();
        op
    }

    #[tokio::test]
    async fn undo_and_redo_two_task_edits_follow_compensating_versions() {
        let profile = TestProfile::new();
        let owner = ProfileOwner::open(&profile.0).unwrap();
        let repo = owner.repository();
        let now = Timestamp::now();
        let task = create(&repo, operation(), "Original", None, now).await;
        let first = rename(&repo, task, "First", now).await;
        let second = rename(&repo, task, "Second", now).await;
        let undo_second = operation();
        let undo_first = operation();
        for (source, compensating, title) in [
            (second, undo_second, "First"),
            (first, undo_first, "Original"),
            (undo_first, operation(), "First"),
            (undo_second, operation(), "Second"),
        ] {
            let committed = repo.undo(source, compensating, now).await.unwrap();
            let actual = repo.get_task(task).await.unwrap();
            assert_eq!(actual.title.as_str(), title);
            assert_eq!(actual.revision, committed.event.revision);
        }
    }

    #[tokio::test]
    async fn undo_conflicts_with_independent_task_versions_even_if_title_returns() {
        let profile = TestProfile::new();
        let owner = ProfileOwner::open(&profile.0).unwrap();
        let repo = owner.repository();
        let now = Timestamp::now();
        let task = create(&repo, operation(), "Original", None, now).await;
        let edit = rename(&repo, task, "First edit", now).await;
        rename(&repo, task, "Other writer", now).await;
        let newer = repo.get_task(task).await.unwrap();
        assert_eq!(
            repo.undo(edit, operation(), now).await.unwrap_err(),
            RepositoryError::Conflict
        );
        assert_eq!(repo.get_task(task).await.unwrap(), newer);

        rename(&repo, task, "First edit", now).await;
        let independently_restored = repo.get_task(task).await.unwrap();
        // Even an undo of a later edit cannot confer authority over that independent write.
        let later = rename(&repo, task, "Later edit", now).await;
        repo.undo(later, operation(), now).await.unwrap();
        let newer = repo.get_task(task).await.unwrap();
        assert_eq!(newer.title, independently_restored.title);
        assert_eq!(
            repo.undo(edit, operation(), now).await.unwrap_err(),
            RepositoryError::Conflict
        );
        assert_eq!(repo.get_task(task).await.unwrap(), newer);
        assert_eq!(
            repo.diagnostics().await.unwrap().revision,
            i64::try_from(newer.revision).unwrap()
        );
    }

    #[tokio::test]
    async fn undo_create_preserves_each_uncaptured_comment_child_and_relation() {
        let profile = TestProfile::new();
        let owner = ProfileOwner::open(&profile.0).unwrap();
        let repo = owner.repository();
        let writer = owner.repository();
        let now = Timestamp::now();
        let comment_create = operation();
        let child_create = operation();
        let relation_create = operation();
        let commented = create(&repo, comment_create, "Commented", None, now).await;
        let parent = create(&repo, child_create, "Parent", None, now).await;
        let related = create(&repo, relation_create, "Related", None, now).await;
        let other = create(&writer, operation(), "Other", None, now).await;
        let comment = CommentId::new();
        writer
            .create_comment(
                operation(),
                comment,
                commented,
                CommentBody::new("Keep my comment").unwrap(),
                now,
            )
            .await
            .unwrap();
        let child = create(&writer, operation(), "Keep my child", Some(parent), now).await;
        writer
            .add_relation(operation(), other, related, RelationKind::Blocks, now)
            .await
            .unwrap();
        let revision = repo.diagnostics().await.unwrap().revision;

        for source in [comment_create, child_create, relation_create] {
            assert_eq!(
                repo.undo(source, operation(), now).await.unwrap_err(),
                RepositoryError::Conflict
            );
        }
        assert_eq!(repo.diagnostics().await.unwrap().revision, revision);
        assert_eq!(repo.list_comments(commented).await.unwrap()[0].id, comment);
        assert_eq!(repo.get_task(child).await.unwrap().parent_id, Some(parent));
        assert_eq!(
            repo.list_relations(related).await.unwrap(),
            [TaskRelation::blocks(other, related).unwrap()]
        );
    }

    #[tokio::test]
    async fn delete_undo_redo_preserves_captured_closure_without_owning_later_edits() {
        let profile = TestProfile::new();
        let owner = ProfileOwner::open(&profile.0).unwrap();
        let repo = owner.repository();
        let now = Timestamp::now();
        let parent = create(&repo, operation(), "Parent", None, now).await;
        let child = create(&repo, operation(), "Child", Some(parent), now).await;
        let other = create(&repo, operation(), "Other", None, now).await;
        let comment = CommentId::new();
        repo.create_comment(
            operation(),
            comment,
            child,
            CommentBody::new("Captured").unwrap(),
            now,
        )
        .await
        .unwrap();
        repo.add_relation(operation(), other, child, RelationKind::Blocks, now)
            .await
            .unwrap();

        let delete = operation();
        let undo = operation();
        let redo = operation();
        let restored = operation();
        repo.delete_task(delete, parent, now).await.unwrap();
        repo.undo(delete, undo, now).await.unwrap();
        repo.undo(undo, redo, now).await.unwrap();
        assert_eq!(
            repo.get_task(child).await.unwrap_err(),
            RepositoryError::NotFound
        );
        repo.undo(redo, restored, now).await.unwrap();
        assert_eq!(repo.get_task(child).await.unwrap().parent_id, Some(parent));
        assert_eq!(repo.list_comments(child).await.unwrap()[0].id, comment);
        assert_eq!(
            repo.list_relations(child).await.unwrap(),
            [TaskRelation::blocks(other, child).unwrap()]
        );

        let new_comment = CommentId::new();
        let independent = repo
            .create_comment(
                operation(),
                new_comment,
                child,
                CommentBody::new("Keep this too").unwrap(),
                now,
            )
            .await
            .unwrap();
        assert_eq!(
            repo.undo(restored, operation(), now).await.unwrap_err(),
            RepositoryError::Conflict
        );
        assert_eq!(
            repo.diagnostics().await.unwrap().revision,
            i64::try_from(independent.event.revision).unwrap()
        );
        assert_eq!(repo.get_task(child).await.unwrap().parent_id, Some(parent));
        assert!(
            repo.list_comments(child)
                .await
                .unwrap()
                .iter()
                .any(|item| item.id == new_comment)
        );
    }

    #[tokio::test]
    async fn comment_edit_and_delete_undo_restore_the_exact_comment() {
        let profile = TestProfile::new();
        let owner = ProfileOwner::open(&profile.0).unwrap();
        let repo = owner.repository();
        let created_at = Timestamp::now();
        let later = created_at
            .checked_add(jiff::SignedDuration::from_mins(5))
            .unwrap();
        let task = create(&repo, operation(), "Commented", None, created_at).await;
        let comment = CommentId::new();
        repo.create_comment(
            operation(),
            comment,
            task,
            CommentBody::new("Original").unwrap(),
            created_at,
        )
        .await
        .unwrap();
        let assert_only_comment = |comments: Vec<junban_domain::Comment>, content: &str| {
            assert_eq!(comments.len(), 1);
            assert_eq!(comments[0].id, comment);
            assert_eq!(comments[0].task_id, task);
            assert_eq!(comments[0].content.as_str(), content);
            assert_eq!(comments[0].created_at, created_at);
        };

        let edit = operation();
        repo.patch_comment(
            edit,
            comment,
            junban_app::CommentPatch {
                content: Some(CommentBody::new("Edited").unwrap()),
            },
            later,
        )
        .await
        .unwrap();
        let undo_edit = operation();
        repo.undo(edit, undo_edit, later).await.unwrap();
        assert_only_comment(repo.list_comments(task).await.unwrap(), "Original");
        repo.undo(undo_edit, operation(), later).await.unwrap();
        assert_only_comment(repo.list_comments(task).await.unwrap(), "Edited");

        let delete = operation();
        repo.delete_comment(delete, comment, later).await.unwrap();
        assert!(repo.list_comments(task).await.unwrap().is_empty());
        repo.undo(delete, operation(), later).await.unwrap();
        assert_only_comment(repo.list_comments(task).await.unwrap(), "Edited");
    }
}
