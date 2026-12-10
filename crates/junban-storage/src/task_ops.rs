//! Task create/patch/status/delete/move/reorder/bulk operations.

use std::collections::{HashMap, HashSet, hash_map::Entry};

use jiff::Timestamp;
use junban_app::{
    AffectedIds, BulkAction, CaptureDefaults, CommittedMutation, EventType, MoveTarget,
    OrderAnchor, ReorderScope, RepositoryError, ResourceRef, ResourceSnapshot, ResyncScope,
    TaskPatch, TemporalContext,
};
use junban_domain::{
    MAX_BULK_IDS, NextOccurrenceRequest, OperationId, RecurrenceSource, SortOrder, TagId, Task,
    TaskActivityAction, TaskDraft, TaskId, TaskStatus, UncompleteOutcome, ValidationError,
    next_occurrence, resolve_recurrence_anchor, shift_occurrence_absolutes,
    validate_reorder_permutation, validate_task_tags, validate_unique_bulk_ids,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use crate::helpers::{
    apply_patch, diff_task_fields, map_transition, validate_task_refs, validation,
};
use crate::ops_types::{
    Inverse, PostImage, TaskClosure, post_from_tasks, restore_tasks_inverse, status_name, undo_pair,
};
use crate::reminder_ops::{
    load_reminder_snapshot, post_with_reminders, reminders_into_post, sync_task_reminder_intent,
};
use crate::rows::{
    collect_descendants, delete_task_row, ensure_tags_exist, field_activity, insert_new_task,
    load_comments_for_tasks, load_relations_touching, load_task, load_task_activity_for_tasks,
    parse_sql, reserve_task_sort_order, storage_error, task_exists, task_scope_changed,
    update_task_row,
};
use crate::timeblock_ops::{detach_planning_links_for_tasks, load_planning_links_for_tasks};
use crate::tx::{MutationEffect, canonical_json, mutate};
use crate::undo_ops::{apply_inverse, validate_inverse_post_image};

#[derive(Serialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub(super) enum Req<'a> {
    Capture {
        input: &'a str,
        today_default: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        project_id: Option<junban_domain::ProjectId>,
        #[serde(skip_serializing_if = "Option::is_none")]
        expected_as_of_date: Option<jiff::civil::Date>,
    },
    /// A tag that the named capture operation created for its task.
    CaptureTag {
        capture_operation_id: OperationId,
        tag_id: TagId,
    },
    CreateTask {
        draft: &'a TaskDraft,
    },
    DuplicateTask {
        source_id: TaskId,
        expected_revision: u64,
    },
    PatchTask {
        task_id: String,
        patch: &'a TaskPatch,
    },
    CompleteTask {
        task_id: String,
    },
    UncompleteTask {
        task_id: String,
    },
    CancelTask {
        task_id: String,
    },
    ReopenTask {
        task_id: String,
    },
    DeleteTask {
        task_id: String,
    },
    MoveTask {
        task_id: String,
        target: &'a MoveTarget,
    },
    ReorderTasks {
        scope: &'a ReorderScope,
        ordered_ids: &'a [TaskId],
        #[serde(skip_serializing_if = "Option::is_none")]
        expected_order: Option<&'a [TaskId]>,
    },
    BulkTasks {
        task_ids: &'a [TaskId],
        action: &'a BulkAction,
    },
}

fn single(
    event_type: &'static str,
    task: Task,
    activity: Vec<junban_domain::TaskActivity>,
    undo: crate::tx::UndoRecord,
) -> MutationEffect {
    let id = task.id;
    MutationEffect {
        event_type: EventType::new(event_type),
        primary: Some(ResourceRef::task(id)),
        snapshot: Some(ResourceSnapshot::task(task)),
        affected: AffectedIds {
            task_ids: vec![id],
            ..AffectedIds::default()
        },
        resync: ResyncScope::NONE,
        task_activity: activity,
        summary_subject: Some(("task".into(), id.to_string())),
        undo: Some(undo),
        mark_undone: None,
        uncomplete_outcome: None,
    }
}

pub(crate) fn create_task(
    connection: &mut Connection,
    operation_id: OperationId,
    task_id: TaskId,
    draft: TaskDraft,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    // Canonical request bytes preserve the caller's payload for exact retry replay.
    // Task-default fill happens only after receipt admission, inside the write txn.
    let request = canonical_json(&Req::CreateTask { draft: &draft })?;
    mutate(
        connection,
        operation_id,
        request,
        now,
        move |tx, revision| create_draft_effect(tx, operation_id, task_id, draft, now, revision),
    )
}

fn create_draft_effect(
    tx: &Connection,
    operation_id: OperationId,
    task_id: TaskId,
    mut draft: TaskDraft,
    now: Timestamp,
    revision: u64,
) -> Result<MutationEffect, RepositoryError> {
    let settings = crate::settings_ops::load_settings_tx(tx)?;
    if draft.priority.is_none() {
        draft.priority = settings.task_defaults.default_priority;
    }
    if draft.estimated_minutes.is_none() {
        draft.estimated_minutes = settings.task_defaults.default_estimated_minutes;
    }
    let task = Task::from_draft(task_id, draft, now, revision).map_err(validation)?;
    if let Some(due_time) = &task.due_time {
        due_time.time_zone.resolve().map_err(validation)?;
    }
    commit_new_task(tx, operation_id, task, now)
}

pub(super) fn capture_task(
    c: &mut Connection,
    op: OperationId,
    input: &str,
    defaults: CaptureDefaults,
    clock: &jiff::ZonedDateTime,
) -> Result<CommittedMutation, RepositoryError> {
    use crate::tx::{
        after_mutation_commit, cleanup_expired_receipts, mutate_in_transaction,
        read_receipt_response,
    };
    use junban_domain::{HexColor, parse_quick_entry};
    let now = clock.timestamp();
    let request = canonical_json(&Req::Capture {
        input,
        today_default: defaults.today_default,
        project_id: defaults.project_id,
        expected_as_of_date: defaults.expected_as_of_date,
    })?;
    cleanup_expired_receipts(c, now)?;
    let tx = c
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    // Never re-evaluate relative dates or catalog names after the receipt was committed.
    if let Some(receipt) = read_receipt_response(&tx, op, &request)? {
        return serde_json::from_str(&receipt).map_err(storage_error);
    }
    if defaults
        .expected_as_of_date
        .is_some_and(|reviewed| reviewed != clock.date())
    {
        return Err(validation(ValidationError::Invalid {
            field: "expected_as_of_date",
            reason: "the owner's day has changed since it was reviewed",
        }));
    }
    let entry = parse_quick_entry(input, clock).map_err(validation)?;
    let (due_time, deadline) = entry
        .resolved_times(clock.time_zone())
        .map_err(validation)?;
    let mut draft = TaskDraft::new(entry.title);
    draft.priority = entry.priority;
    draft.due_date = entry
        .due_date
        .or_else(|| defaults.today_default.then(|| clock.date()));
    draft.project_id = defaults.project_id;
    draft.due_time = due_time;
    draft.deadline = deadline;
    draft.someday = entry.someday;
    draft.dread = entry.dread;
    draft.estimated_minutes = entry.estimated_minutes;
    draft.recurrence_rule = entry.recurrence_rule;
    if let Some(name) = entry.project_name {
        let ids = crate::rows::project_ids_named(&tx, name.as_str())?;
        let name = name.as_str().trim().to_owned();
        draft.project_id = match ids.as_slice() {
            [id] => Some(*id),
            [] => {
                return Err(validation(ValidationError::UnknownName {
                    field: "project",
                    name,
                }));
            }
            _ => {
                return Err(validation(ValidationError::AmbiguousName {
                    field: "project",
                    name,
                }));
            }
        };
    }
    let mut tag_events = Vec::new();
    for name in entry.tag_names {
        let found: Option<String> = tx
            .query_row(
                "SELECT id FROM tags WHERE name_normalized = ?1",
                [crate::rows::normalize_tag_name(name.as_str())],
                |r| r.get(0),
            )
            .optional()
            .map_err(storage_error)?;
        let id = match found {
            Some(id) => TagId::parse(&id).map_err(validation)?,
            None => {
                let id = TagId::new();
                let draft = junban_app::TagDraft {
                    name,
                    color: HexColor::new("#8a2be2").map_err(validation)?,
                };
                let child = OperationId::new();
                tag_events.push(mutate_in_transaction(
                    &tx,
                    child,
                    canonical_json(&Req::CaptureTag {
                        capture_operation_id: op,
                        tag_id: id,
                    })?,
                    now,
                    |tx, _| crate::catalog_ops::insert_tag_effect(tx, id, draft, now),
                )?);
                id
            }
        };
        if !draft.tag_ids.contains(&id) {
            draft.tag_ids.push(id);
        }
    }
    let task = mutate_in_transaction(&tx, op, request, now, |tx, rev| {
        create_draft_effect(tx, op, TaskId::new(), draft, now, rev)
    })?;
    tx.commit().map_err(storage_error)?;
    for event in &tag_events {
        after_mutation_commit(c, event);
    }
    after_mutation_commit(c, &task);
    Ok(task)
}

pub(crate) fn duplicate_task(
    connection: &mut Connection,
    operation_id: OperationId,
    source_id: TaskId,
    expected_revision: u64,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    let request = canonical_json(&Req::DuplicateTask {
        source_id,
        expected_revision,
    })?;
    mutate(connection, operation_id, request, now, |tx, revision| {
        let source = load_task(tx, source_id)?;
        if source.revision != expected_revision {
            return Err(RepositoryError::Conflict);
        }
        let suffix = " (copy)";
        let title = if source.title.as_str().chars().count() + suffix.len()
            <= junban_domain::MAX_TASK_TITLE_CHARS
        {
            junban_domain::TaskTitle::new(format!("{}{suffix}", source.title))
                .map_err(validation)?
        } else {
            source.title
        };
        let copy = Task {
            id: TaskId::new(),
            title,
            status: TaskStatus::Pending,
            actual_minutes: None,
            completed_at: None,
            cancelled_at: None,
            completion_operation_id: None,
            recurrence_source_id: None,
            sort_order: SortOrder::default(),
            created_at: now,
            updated_at: now,
            revision,
            ..source
        };
        commit_new_task(tx, operation_id, copy, now)
    })
}

fn commit_new_task(
    tx: &Connection,
    operation_id: OperationId,
    mut task: Task,
    now: Timestamp,
) -> Result<MutationEffect, RepositoryError> {
    validate_task_refs(tx, &task)?;
    insert_new_task(tx, &mut task)?;
    sync_task_reminder_intent(tx, &task, now)?;
    let reminders = load_reminder_snapshot(tx, &[task.id], now)?;
    let activity = vec![field_activity(
        task.revision,
        0,
        operation_id,
        task.id,
        TaskActivityAction::Created,
        None,
        None,
        None,
        now,
    )];
    let undo = undo_pair(
        &Inverse::DeleteTasks {
            task_ids: vec![task.id],
        },
        &post_with_reminders([task.clone()], reminders),
    )?;
    Ok(single(EventType::TASK_CREATED, task, activity, undo))
}

pub(crate) fn get_task(connection: &Connection, task_id: TaskId) -> Result<Task, RepositoryError> {
    let tx = connection.unchecked_transaction().map_err(storage_error)?;
    load_task(&tx, task_id)
}

pub(crate) fn patch_task(
    connection: &mut Connection,
    operation_id: OperationId,
    task_id: TaskId,
    patch: TaskPatch,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    let request = canonical_json(&Req::PatchTask {
        task_id: task_id.to_string(),
        patch: &patch,
    })?;
    mutate(
        connection,
        operation_id,
        request,
        now,
        move |tx, revision| {
            let before = load_task(tx, task_id)?;
            if patch
                .expected_revision
                .is_some_and(|expected| expected != before.revision)
            {
                return Err(RepositoryError::Conflict);
            }
            let before_reminders = load_reminder_snapshot(tx, &[task_id], now)?;
            let mut after = before.clone();
            apply_patch(&mut after, &patch)?;
            if let Some(due_time) = &after.due_time
                && (patch.due_date.is_some()
                    || patch.due_time.is_some()
                    || matches!(patch.recurrence_rule, Some(Some(_))))
            {
                due_time.time_zone.resolve().map_err(validation)?;
            }
            after.updated_at = now;
            after.revision = revision;
            validate_task_refs(tx, &after)?;
            if after.sort_order != before.sort_order || task_scope_changed(&before, &after) {
                reserve_task_sort_order(tx, &mut after)?;
            }
            update_task_row(tx, &after)?;
            // Reconcile occurrence rows when schedule or terminal status changes.
            sync_task_reminder_intent(tx, &after, now)?;
            let after_reminders = load_reminder_snapshot(tx, &[task_id], now)?;
            let activity = diff_task_fields(&before, &after, revision, operation_id, now, 0);
            let undo = undo_pair(
                &restore_tasks_inverse(vec![before], before_reminders),
                &post_with_reminders([after.clone()], after_reminders),
            )?;
            Ok(single(EventType::TASK_UPDATED, after, activity, undo))
        },
    )
}

fn build_generated_child(
    source: &Task,
    now: Timestamp,
    revision: u64,
    temporal: &TemporalContext,
) -> Result<Task, RepositoryError> {
    let rule = source
        .recurrence_rule
        .clone()
        .ok_or_else(|| RepositoryError::Storage("recurring source missing rule".into()))?;
    let recurrence_source = RecurrenceSource {
        rule,
        due_date: source.due_date,
        due_time: source.due_time.clone(),
        monthly_anchor: source.recurrence_anchor_day,
    };
    let next = next_occurrence(&NextOccurrenceRequest {
        source: recurrence_source.clone(),
        sampled_completion_date: temporal.sampled_completion_date,
    })
    .map_err(validation)?;
    let offsets = shift_occurrence_absolutes(
        &recurrence_source,
        &next,
        source.remind_at,
        source.deadline,
        &temporal.server_time_zone,
    )
    .map_err(validation)?;
    Ok(Task {
        id: TaskId::new(),
        title: source.title.clone(),
        description: source.description.clone(),
        priority: source.priority,
        due_date: Some(next.due_date),
        due_time: next.due_time,
        deadline: offsets.deadline,
        someday: source.someday,
        estimated_minutes: source.estimated_minutes,
        actual_minutes: None,
        dread: source.dread,
        project_id: source.project_id,
        section_id: source.section_id,
        parent_id: None,
        tag_ids: source.tag_ids.clone(),
        sort_order: SortOrder::default(),
        recurrence_rule: source.recurrence_rule.clone(),
        remind_at: offsets.remind_at,
        recurrence_anchor_day: next.monthly_anchor,
        recurrence_source_id: Some(source.id),
        completion_operation_id: None,
        status: TaskStatus::Pending,
        completed_at: None,
        cancelled_at: None,
        created_at: now,
        updated_at: now,
        revision,
    })
}

struct CompletePendingResult {
    sources_before: Vec<Task>,
    generated_ids: Vec<TaskId>,
    post_tasks: Vec<Task>,
    activity: Vec<junban_domain::TaskActivity>,
    #[allow(dead_code)]
    seq: u32,
}

fn complete_pending_set(
    tx: &Connection,
    operation_id: OperationId,
    pending_ids: &[TaskId],
    now: Timestamp,
    revision: u64,
    temporal: &TemporalContext,
    mut seq: u32,
) -> Result<CompletePendingResult, RepositoryError> {
    let mut sources_before = Vec::with_capacity(pending_ids.len());
    let mut generated_ids = Vec::new();
    let mut post_tasks = Vec::new();
    let mut activity = Vec::new();

    for &task_id in pending_ids {
        let before = load_task(tx, task_id)?;
        if before.status != TaskStatus::Pending {
            return Err(RepositoryError::Conflict);
        }
        // A source-only uncomplete intentionally leaves its successor in place. That
        // child still owns the lineage even if its schedule, status or title changed.
        let generate = before.recurrence_rule.is_some()
            && !tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM tasks WHERE recurrence_source_id = ?1)",
                    [task_id.to_string()],
                    |row| row.get::<_, bool>(0),
                )
                .map_err(storage_error)?;
        if generate && pending_ids.len() + generated_ids.len() >= MAX_BULK_IDS {
            return Err(RepositoryError::OperationTooLarge);
        }
        let mut after = before.clone();
        after.try_complete(now).map_err(map_transition)?;
        after.completion_operation_id = Some(operation_id);
        after.revision = revision;
        after.updated_at = now;
        update_task_row(tx, &after)?;
        // Completing suppresses still-pending delivery without touching terminal rows.
        sync_task_reminder_intent(tx, &after, now)?;
        activity.push(field_activity(
            revision,
            seq,
            operation_id,
            after.id,
            TaskActivityAction::Completed,
            Some("status"),
            Some("pending".into()),
            Some("completed".into()),
            now,
        ));
        seq = seq.saturating_add(1);

        if generate {
            let mut child = build_generated_child(&before, now, revision, temporal)?;
            insert_new_task(tx, &mut child)?;
            // Generated child may carry a shifted remind_at — materialize its pending row.
            sync_task_reminder_intent(tx, &child, now)?;
            generated_ids.push(child.id);
            activity.push(field_activity(
                revision,
                seq,
                operation_id,
                child.id,
                TaskActivityAction::Created,
                Some("recurrence_source_id"),
                None,
                Some(before.id.to_string()),
                now,
            ));
            seq = seq.saturating_add(1);
            post_tasks.push(child);
        }
        post_tasks.push(after);
        sources_before.push(before);
    }

    Ok(CompletePendingResult {
        sources_before,
        generated_ids,
        post_tasks,
        activity,
        seq,
    })
}

fn expand_complete_targets(
    tx: &Connection,
    roots: &[TaskId],
) -> Result<Vec<TaskId>, RepositoryError> {
    let mut expanded = Vec::new();
    let mut seen = HashSet::new();
    for task_id in roots {
        let selected = load_task(tx, *task_id)?;
        if selected.status != TaskStatus::Pending {
            return Err(RepositoryError::Conflict);
        }
        if seen.insert(selected.id) {
            expanded.push(selected.id);
        }
        for descendant_id in collect_descendants(tx, selected.id)?.into_iter().skip(1) {
            let descendant = load_task(tx, descendant_id)?;
            if descendant.status != TaskStatus::Pending {
                continue;
            }
            if seen.insert(descendant.id) {
                expanded.push(descendant.id);
            }
            if expanded.len() > MAX_BULK_IDS {
                return Err(RepositoryError::OperationTooLarge);
            }
        }
        if expanded.len() > MAX_BULK_IDS {
            return Err(RepositoryError::OperationTooLarge);
        }
    }
    Ok(expanded)
}

fn load_completion_material(
    tx: &Connection,
    completion_operation_id: OperationId,
) -> Result<Option<(Inverse, PostImage)>, RepositoryError> {
    let row = tx
        .query_row(
            "SELECT u.inverse_json, u.post_image_json
             FROM operation_undo u
             JOIN operation_receipts r ON r.operation_id = u.source_operation_id
             WHERE u.source_operation_id = ?1",
            [completion_operation_id.to_string()],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(storage_error)?;
    let Some((inverse_json, post_json)) = row else {
        return Ok(None);
    };
    let inverse: Inverse = serde_json::from_str(&inverse_json).map_err(storage_error)?;
    let post: PostImage = serde_json::from_str(&post_json).map_err(storage_error)?;
    Ok(Some((inverse, post)))
}

#[allow(clippy::too_many_arguments)]
fn change_status(
    connection: &mut Connection,
    operation_id: OperationId,
    task_id: TaskId,
    now: Timestamp,
    request: Req<'_>,
    event_type: &'static str,
    action: TaskActivityAction,
    transition: fn(&mut Task, Timestamp) -> Result<(), ValidationError>,
) -> Result<CommittedMutation, RepositoryError> {
    let request = canonical_json(&request)?;
    mutate(
        connection,
        operation_id,
        request,
        now,
        move |tx, revision| {
            let before = load_task(tx, task_id)?;
            let before_reminders = load_reminder_snapshot(tx, &[task_id], now)?;
            let mut after = before.clone();
            transition(&mut after, now).map_err(map_transition)?;
            after.revision = revision;
            after.updated_at = now;
            // Status changes other than completion do not touch recurrence generation.
            if !matches!(action, TaskActivityAction::Completed) {
                after.completion_operation_id = None;
            }
            update_task_row(tx, &after)?;
            // Cancel suppresses pending delivery; reopen restores pending intent when safe.
            sync_task_reminder_intent(tx, &after, now)?;
            let after_reminders = load_reminder_snapshot(tx, &[task_id], now)?;
            let activity = vec![field_activity(
                revision,
                0,
                operation_id,
                after.id,
                action,
                Some("status"),
                Some(status_name(before.status).to_owned()),
                Some(status_name(after.status).to_owned()),
                now,
            )];
            let undo = undo_pair(
                &restore_tasks_inverse(vec![before], before_reminders),
                &post_with_reminders([after.clone()], after_reminders),
            )?;
            Ok(MutationEffect {
                event_type: EventType::new(event_type),
                primary: Some(ResourceRef::task(task_id)),
                snapshot: Some(ResourceSnapshot::task(after)),
                affected: AffectedIds {
                    task_ids: vec![task_id],
                    ..AffectedIds::default()
                },
                resync: ResyncScope::NONE,
                task_activity: activity,
                summary_subject: Some(("task".into(), task_id.to_string())),
                undo: Some(undo),
                mark_undone: None,
                uncomplete_outcome: None,
            })
        },
    )
}

pub(crate) fn complete_task(
    c: &mut Connection,
    op: OperationId,
    id: TaskId,
    now: Timestamp,
    temporal: TemporalContext,
) -> Result<CommittedMutation, RepositoryError> {
    let request = canonical_json(&Req::CompleteTask {
        task_id: id.to_string(),
    })?;
    mutate(c, op, request, now, move |tx, revision| {
        let pending_ids = expand_complete_targets(tx, &[id])?;
        let source_reminders = load_reminder_snapshot(tx, &pending_ids, now)?;
        let completed = complete_pending_set(tx, op, &pending_ids, now, revision, &temporal, 0)?;
        let multi = completed.post_tasks.len() > 1;
        let primary = load_task(tx, id)?;
        let mut affected = pending_ids;
        affected.extend(completed.generated_ids.iter().copied());
        let after_reminders = load_reminder_snapshot(tx, &affected, now)?;
        let undo = undo_pair(
            &Inverse::ReverseCompletion {
                sources: completed.sources_before,
                generated_ids: completed.generated_ids.clone(),
                source_reminders,
            },
            &post_with_reminders(completed.post_tasks, after_reminders),
        )?;
        let activity = completed.activity;
        Ok(MutationEffect {
            event_type: EventType::new(EventType::TASK_COMPLETED),
            primary: Some(ResourceRef::task(id)),
            snapshot: if multi {
                None
            } else {
                Some(ResourceSnapshot::task(primary))
            },
            affected: AffectedIds {
                task_ids: affected,
                ..AffectedIds::default()
            },
            resync: if multi {
                ResyncScope::TASKS
            } else {
                ResyncScope::NONE
            },
            task_activity: activity,
            summary_subject: Some(("task".into(), id.to_string())),
            undo: Some(undo),
            mark_undone: None,
            uncomplete_outcome: None,
        })
    })
}

pub(crate) fn uncomplete_task(
    c: &mut Connection,
    op: OperationId,
    id: TaskId,
    now: Timestamp,
    _temporal: TemporalContext,
) -> Result<CommittedMutation, RepositoryError> {
    let request = canonical_json(&Req::UncompleteTask {
        task_id: id.to_string(),
    })?;
    mutate(c, op, request, now, move |tx, revision| {
        let source = load_task(tx, id)?;
        if source.status != TaskStatus::Completed {
            return Err(RepositoryError::Conflict);
        }

        // Prefer exact receipt-backed reversal of the owning completion operation.
        if let Some(completion_op) = source.completion_operation_id
            && let Some((inverse, post)) = load_completion_material(tx, completion_op)?
        {
            match validate_inverse_post_image(tx, &inverse, &post) {
                Ok(()) => {
                    let applied = apply_inverse(tx, &inverse, now, revision, op)?;
                    // Capture redo material: completed post-image must be restorable.
                    let redo_tasks: Vec<Task> = post.tasks.values().cloned().collect();
                    let redo_reminders: Vec<_> = post.reminders.values().cloned().collect();
                    let mut uncomplete_post = PostImage {
                        absent_task_ids: match &inverse {
                            Inverse::ReverseCompletion { generated_ids, .. } => {
                                generated_ids.clone()
                            }
                            _ => Vec::new(),
                        },
                        ..PostImage::default()
                    };
                    for task_id in &applied.affected.task_ids {
                        if let Ok(task) = load_task(tx, *task_id) {
                            uncomplete_post
                                .orders
                                .insert(task.id.to_string(), task.sort_order.get());
                            uncomplete_post.tasks.insert(task.id.to_string(), task);
                        }
                    }
                    let current_reminders =
                        load_reminder_snapshot(tx, &applied.affected.task_ids, now)?;
                    reminders_into_post(&mut uncomplete_post, current_reminders);
                    let undo = undo_pair(
                        &restore_tasks_inverse(redo_tasks, redo_reminders),
                        &uncomplete_post,
                    )?;
                    // Keep single-task uncomplete snapshots for the existing HTTP surface.
                    let multi = applied.affected.task_ids.len() > 1
                        || !uncomplete_post.absent_task_ids.is_empty();
                    let primary_task = load_task(tx, id)?;
                    return Ok(MutationEffect {
                        event_type: EventType::new(EventType::TASK_UNCOMPLETED),
                        primary: Some(ResourceRef::task(id)),
                        snapshot: if multi {
                            None
                        } else {
                            Some(ResourceSnapshot::task(primary_task))
                        },
                        affected: applied.affected,
                        resync: if multi {
                            ResyncScope::TASKS
                        } else {
                            ResyncScope::NONE
                        },
                        task_activity: applied.activity,
                        summary_subject: Some(("task".into(), id.to_string())),
                        undo: Some(undo),
                        mark_undone: None,
                        uncomplete_outcome: Some(UncompleteOutcome::Exact),
                    });
                }
                Err(RepositoryError::Conflict) => return Err(RepositoryError::Conflict),
                Err(error) => return Err(error),
            }
        }

        // Source-only fallback: reopen just this task; leave generated children alone.
        // Do not resurrect cancelled/consumed reminder rows without exact receipt authority.
        let before = source;
        let before_reminders = load_reminder_snapshot(tx, &[id], now)?;
        let mut after = before.clone();
        after.try_uncomplete(now).map_err(map_transition)?;
        after.completion_operation_id = None;
        after.revision = revision;
        after.updated_at = now;
        update_task_row(tx, &after)?;
        let after_reminders = load_reminder_snapshot(tx, &[id], now)?;
        let activity = vec![field_activity(
            revision,
            0,
            op,
            after.id,
            TaskActivityAction::Uncompleted,
            Some("status"),
            Some("completed".into()),
            Some("pending".into()),
            now,
        )];
        let undo = undo_pair(
            &restore_tasks_inverse(vec![before], before_reminders),
            &post_with_reminders([after.clone()], after_reminders),
        )?;
        Ok(MutationEffect {
            event_type: EventType::new(EventType::TASK_UNCOMPLETED),
            primary: Some(ResourceRef::task(id)),
            snapshot: Some(ResourceSnapshot::task(after)),
            affected: AffectedIds {
                task_ids: vec![id],
                ..AffectedIds::default()
            },
            resync: ResyncScope::NONE,
            task_activity: activity,
            summary_subject: Some(("task".into(), id.to_string())),
            undo: Some(undo),
            mark_undone: None,
            uncomplete_outcome: Some(UncompleteOutcome::SourceOnly),
        })
    })
}

pub(crate) fn cancel_task(
    c: &mut Connection,
    op: OperationId,
    id: TaskId,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    change_status(
        c,
        op,
        id,
        now,
        Req::CancelTask {
            task_id: id.to_string(),
        },
        EventType::TASK_CANCELLED,
        TaskActivityAction::Cancelled,
        Task::try_cancel,
    )
}
pub(crate) fn reopen_task(
    c: &mut Connection,
    op: OperationId,
    id: TaskId,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    change_status(
        c,
        op,
        id,
        now,
        Req::ReopenTask {
            task_id: id.to_string(),
        },
        EventType::TASK_REOPENED,
        TaskActivityAction::Reopened,
        Task::try_reopen,
    )
}

pub(crate) fn capture_closure(
    tx: &Connection,
    root: TaskId,
    now: Timestamp,
) -> Result<(Vec<TaskId>, TaskClosure), RepositoryError> {
    let ids = collect_descendants(tx, root)?;
    let mut tasks = Vec::with_capacity(ids.len());
    for id in &ids {
        tasks.push(load_task(tx, *id)?);
    }
    let (slot_memberships, block_links) = load_planning_links_for_tasks(tx, &ids)?;
    Ok((
        ids.clone(),
        TaskClosure {
            tasks,
            comments: load_comments_for_tasks(tx, &ids)?,
            relations: load_relations_touching(tx, &ids)?,
            activity: load_task_activity_for_tasks(tx, &ids)?,
            reminders: load_reminder_snapshot(tx, &ids, now)?,
            slot_memberships,
            block_links,
        },
    ))
}

pub(crate) fn delete_task(
    c: &mut Connection,
    op: OperationId,
    task_id: TaskId,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    let request = canonical_json(&Req::DeleteTask {
        task_id: task_id.to_string(),
    })?;
    mutate(c, op, request, now, move |tx, revision| {
        if !task_exists(tx, task_id)? {
            return Err(RepositoryError::NotFound);
        }
        let (ids, closure) = capture_closure(tx, task_id, now)?;
        // Explicit detach before task rows so membership/order and block links are
        // receipt-owned rather than lost to FK CASCADE / SET NULL.
        let planning = detach_planning_links_for_tasks(tx, &ids, now, revision)?;
        for id in ids.iter().rev() {
            delete_task_row(tx, *id)?;
        }
        let activity = ids
            .iter()
            .enumerate()
            .map(|(i, id)| {
                field_activity(
                    revision,
                    u32::try_from(i).unwrap_or(u32::MAX),
                    op,
                    *id,
                    TaskActivityAction::Deleted,
                    None,
                    None,
                    None,
                    now,
                )
            })
            .collect();
        let post = PostImage {
            absent_task_ids: ids.clone(),
            time_slots: planning.post_slots,
            time_blocks: planning.post_blocks,
            ..PostImage::default()
        };
        let undo = undo_pair(&Inverse::RestoreClosure { closure }, &post)?;
        Ok(MutationEffect {
            event_type: EventType::new(EventType::TASK_DELETED),
            primary: Some(ResourceRef::task(task_id)),
            snapshot: None,
            affected: AffectedIds {
                task_ids: ids,
                time_slot_ids: planning.time_slot_ids,
                time_block_ids: planning.time_block_ids,
                ..AffectedIds::default()
            },
            resync: ResyncScope::TASKS,
            task_activity: activity,
            summary_subject: Some(("task".into(), task_id.to_string())),
            undo: Some(undo),
            mark_undone: None,
            uncomplete_outcome: None,
        })
    })
}

pub(crate) fn scope_siblings(
    tx: &Connection,
    parent_id: Option<TaskId>,
    project_id: Option<junban_domain::ProjectId>,
    section_id: Option<junban_domain::SectionId>,
) -> Result<Vec<TaskId>, RepositoryError> {
    let mut statement = tx.prepare(
        "SELECT id FROM tasks WHERE parent_id IS ?1 AND project_id IS ?2 AND section_id IS ?3 ORDER BY sort_order, id"
    ).map_err(storage_error)?;
    let rows = statement
        .query_map(
            params![
                parent_id.map(|id| id.to_string()),
                project_id.map(|id| id.to_string()),
                section_id.map(|id| id.to_string()),
            ],
            |row| {
                let id: String = row.get(0)?;
                parse_sql(id, TaskId::parse)
            },
        )
        .map_err(storage_error)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(storage_error)
}

/// Rewrite target-sibling order. Returns pre-images of every sibling whose order changes.
#[allow(clippy::too_many_arguments)]
fn apply_order_anchor(
    tx: &Connection,
    task_id: TaskId,
    parent_id: Option<TaskId>,
    project_id: Option<junban_domain::ProjectId>,
    section_id: Option<junban_domain::SectionId>,
    order: &OrderAnchor,
    now: Timestamp,
    revision: u64,
) -> Result<Vec<Task>, RepositoryError> {
    if matches!(order, OrderAnchor::Keep) {
        return Ok(Vec::new());
    }
    let siblings = scope_siblings(tx, parent_id, project_id, section_id)?;
    // Include the moved task once it is already in the target scope.
    let mut affected_before = Vec::with_capacity(siblings.len().saturating_add(1));
    let mut seen = HashSet::new();
    for id in siblings.iter().copied().chain(std::iter::once(task_id)) {
        if seen.insert(id) {
            affected_before.push(load_task(tx, id)?);
        }
    }
    if affected_before.len() > MAX_BULK_IDS {
        return Err(RepositoryError::OperationTooLarge);
    }
    let mut ordered: Vec<TaskId> = siblings.into_iter().filter(|id| *id != task_id).collect();
    match order {
        OrderAnchor::Keep => {}
        OrderAnchor::First => ordered.insert(0, task_id),
        OrderAnchor::Last => ordered.push(task_id),
        OrderAnchor::Before { task_id: anchor } => {
            let Some(index) = ordered.iter().position(|id| id == anchor) else {
                return Err(RepositoryError::Conflict);
            };
            ordered.insert(index, task_id);
        }
        OrderAnchor::After { task_id: anchor } => {
            let Some(index) = ordered.iter().position(|id| id == anchor) else {
                return Err(RepositoryError::Conflict);
            };
            ordered.insert(index + 1, task_id);
        }
    }
    for (index, id) in ordered.iter().enumerate() {
        let mut task = load_task(tx, *id)?;
        task.sort_order = SortOrder::new(index as i64);
        task.updated_at = now;
        task.revision = revision;
        update_task_row(tx, &task)?;
    }
    Ok(affected_before)
}

pub(crate) fn move_task(
    c: &mut Connection,
    op: OperationId,
    task_id: TaskId,
    target: MoveTarget,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    let request = canonical_json(&Req::MoveTask {
        task_id: task_id.to_string(),
        target: &target,
    })?;
    mutate(c, op, request, now, move |tx, revision| {
        let before = load_task(tx, task_id)?;
        let mut after = before.clone();
        if let Some(parent_id) = target.parent_id {
            after.parent_id = parent_id;
        }
        if let Some(project_id) = target.project_id {
            after.project_id = project_id;
            if after.project_id.is_none() {
                after.section_id = None;
            }
        }
        if let Some(section_id) = target.section_id {
            after.section_id = section_id;
        }
        after.updated_at = now;
        after.revision = revision;
        validate_task_refs(tx, &after)?;
        if matches!(target.order, OrderAnchor::Keep) && task_scope_changed(&before, &after) {
            reserve_task_sort_order(tx, &mut after)?;
        }
        update_task_row(tx, &after)?;
        let mut restored = vec![before.clone()];
        let sibling_before = apply_order_anchor(
            tx,
            task_id,
            after.parent_id,
            after.project_id,
            after.section_id,
            &target.order,
            now,
            revision,
        )?;
        for sibling in sibling_before {
            if sibling.id != before.id {
                restored.push(sibling);
            }
        }
        if restored.len() > MAX_BULK_IDS {
            return Err(RepositoryError::OperationTooLarge);
        }

        let after = load_task(tx, task_id)?;
        let mut activity = diff_task_fields(&before, &after, revision, op, now, 0);
        let mut seq = u32::try_from(activity.len()).unwrap_or(u32::MAX);
        let mut post_tasks = Vec::with_capacity(restored.len());
        let mut affected_ids = Vec::with_capacity(restored.len());
        // Only anchored moves rewrite siblings. `Keep` touches the moved task alone.
        for prior in &restored {
            let current = load_task(tx, prior.id)?;
            if prior.id != task_id {
                let diffs = diff_task_fields(prior, &current, revision, op, now, seq);
                seq = seq.saturating_add(u32::try_from(diffs.len()).unwrap_or(0));
                activity.extend(diffs);
            }
            affected_ids.push(prior.id);
            post_tasks.push(current);
        }
        let before_ids: Vec<_> = restored.iter().map(|task| task.id).collect();
        let before_reminders = load_reminder_snapshot(tx, &before_ids, now)?;
        let after_reminders = load_reminder_snapshot(tx, &affected_ids, now)?;
        let undo = undo_pair(
            &restore_tasks_inverse(restored, before_reminders),
            &post_with_reminders(post_tasks, after_reminders),
        )?;
        Ok(MutationEffect {
            event_type: EventType::new(EventType::TASK_MOVED),
            primary: Some(ResourceRef::task(task_id)),
            snapshot: None,
            affected: AffectedIds {
                task_ids: affected_ids,
                ..AffectedIds::default()
            },
            resync: ResyncScope::TASKS,
            task_activity: activity,
            summary_subject: Some(("task".into(), task_id.to_string())),
            undo: Some(undo),
            mark_undone: None,
            uncomplete_outcome: None,
        })
    })
}

struct ReorderSlot {
    id: TaskId,
    rank: i128,
    uuid_descents: i128,
    fixed: bool,
    tied: bool,
}

fn plan_subset_reorder(
    siblings: &[TaskId],
    requested: Vec<TaskId>,
    visible: &HashSet<TaskId>,
    current: &HashMap<TaskId, (SortOrder, bool)>,
) -> impl Iterator<Item = (TaskId, SortOrder)> + use<> {
    let mut requested = requested.into_iter();
    let mut slots = Vec::with_capacity(siblings.len());
    let mut uuid_descents = 0;
    for (index, &sibling) in siblings.iter().enumerate() {
        let fixed = !visible.contains(&sibling);
        let id = if fixed {
            sibling
        } else {
            requested.next().expect("validated permutation")
        };
        let rank = current[&sibling].0;
        let tied = index > 0 && current[&siblings[index - 1]].0 == rank
            || siblings
                .get(index + 1)
                .is_some_and(|next| current[next].0 == rank);
        if slots
            .last()
            .is_some_and(|previous: &ReorderSlot| previous.id > id)
        {
            uuid_descents += 1;
        }
        // Removing the required step at each descending UUID turns rank
        // assignment into a nondecreasing sequence with fixed anchors.
        slots.push(ReorderSlot {
            id,
            rank: i128::from(rank.get()) - uuid_descents,
            uuid_descents,
            fixed,
            tied,
        });
    }

    let mut lower = i128::from(i64::MIN);
    let mut upper = i128::from(i64::MAX) - uuid_descents;
    let mut previous = lower;
    if !slots.iter().filter(|slot| slot.fixed).all(|slot| {
        let fits = (previous..=upper).contains(&slot.rank);
        previous = slot.rank;
        fits
    }) {
        retain_compatible_anchors(&mut slots, lower, upper);
    }
    for slot in slots.iter_mut().rev() {
        if slot.fixed {
            upper = slot.rank;
        } else {
            slot.rank = slot.rank.min(upper);
        }
    }
    slots.into_iter().map(move |slot| {
        lower = lower.max(slot.rank);
        (slot.id, SortOrder::new((lower + slot.uuid_descents) as i64))
    })
}

fn retain_compatible_anchors(slots: &mut [ReorderSlot], lower: i128, upper: i128) {
    // Legacy ties can leave no room between hidden siblings. Keep as many
    // anchors as possible, protecting untied rows first; relabeling the
    // remaining rows is atomic, but may invalidate their earlier Undo.
    let mut best = None;
    let mut score = vec![(0, 0); slots.len()];
    let mut predecessor = vec![None; slots.len()];
    for index in 0..slots.len() {
        let slot = &mut slots[index];
        if !slot.fixed || !(lower..=upper).contains(&slot.rank) {
            slot.fixed = false;
            continue;
        }
        let rank = slot.rank;
        let untied = usize::from(!slot.tied);
        slot.fixed = false;
        let previous = (0..index)
            .filter(|&i| score[i].1 != 0 && slots[i].rank <= rank)
            .max_by_key(|&i| score[i]);
        let (unique, total) = previous.map_or((0, 0), |i| score[i]);
        score[index] = (unique + untied, total + 1);
        predecessor[index] = previous;
        if best.is_none_or(|i| score[index] > score[i]) {
            best = Some(index);
        }
    }
    while let Some(index) = best {
        slots[index].fixed = true;
        best = predecessor[index];
    }
}

pub(crate) fn reorder_tasks(
    c: &mut Connection,
    op: OperationId,
    scope: ReorderScope,
    ordered_ids: Vec<TaskId>,
    expected_order: Option<Vec<TaskId>>,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    let request = canonical_json(&Req::ReorderTasks {
        scope: &scope,
        ordered_ids: &ordered_ids,
        expected_order: expected_order.as_deref(),
    })?;
    mutate(c, op, request, now, move |tx, revision| {
        let parent_id = scope.parent_id.unwrap_or(None);
        let project_id = scope.project_id.unwrap_or(None);
        let section_id = scope.section_id.unwrap_or(None);
        // One extra row distinguishes an oversized or incomplete permutation without
        // reading the rest of the scope.
        let scan_limit = expected_order
            .as_ref()
            .map_or(ordered_ids.len(), |_| MAX_BULK_IDS)
            .saturating_add(1);
        let mut statement = tx
            .prepare(
                "SELECT id, sort_order, status = 'pending' FROM tasks
                 WHERE parent_id IS ?1 AND project_id IS ?2 AND section_id IS ?3
                 ORDER BY sort_order, id LIMIT ?4",
            )
            .map_err(storage_error)?;
        let rows = statement
            .query_map(
                params![
                    parent_id.map(|id| id.to_string()),
                    project_id.map(|id| id.to_string()),
                    section_id.map(|id| id.to_string()),
                    i64::try_from(scan_limit).unwrap_or(i64::MAX),
                ],
                |row| {
                    let id = parse_sql(row.get(0)?, TaskId::parse)?;
                    Ok((id, SortOrder::new(row.get(1)?), row.get::<_, bool>(2)?))
                },
            )
            .map_err(storage_error)?;
        let mut scope_ids = Vec::new();
        let mut current = HashMap::new();
        for row in rows {
            let (id, sort_order, pending) = row.map_err(storage_error)?;
            scope_ids.push(id);
            current.insert(id, (sort_order, pending));
        }
        let expected_ids = expected_order.as_deref().unwrap_or(&scope_ids);
        validate_reorder_permutation(expected_ids, &ordered_ids).map_err(|error| {
            if matches!(
                error,
                ValidationError::IncompletePermutation { .. } | ValidationError::Duplicate { .. }
            ) {
                RepositoryError::Conflict
            } else {
                validation(error)
            }
        })?;
        let (subset_ranks, full_order) = if let Some(expected) = expected_order {
            if expected.is_empty() {
                return Err(RepositoryError::Conflict);
            }
            if scope_ids.len() > MAX_BULK_IDS {
                return Err(RepositoryError::OperationTooLarge);
            }
            let visible: HashSet<_> = expected.iter().copied().collect();
            if !scope_ids
                .iter()
                .filter(|id| visible.contains(*id))
                .eq(&expected)
            {
                return Err(RepositoryError::Conflict);
            }
            if expected.iter().any(|id| !current[id].1) {
                return Err(RepositoryError::Conflict);
            }
            // Substitute into the current slots, not the order the client last saw.
            (
                Some(plan_subset_reorder(
                    &scope_ids,
                    ordered_ids,
                    &visible,
                    &current,
                )),
                Vec::new(),
            )
        } else {
            (None, ordered_ids)
        };
        let ranks = subset_ranks.into_iter().flatten().chain(
            full_order
                .into_iter()
                .enumerate()
                .map(|(index, id)| (id, SortOrder::new(index as i64))),
        );
        let mut before_tasks = Vec::new();
        let mut after_tasks = Vec::new();
        let mut affected_ids = Vec::new();
        let mut activity = Vec::new();
        for (id, sort_order) in ranks {
            if current[&id].0 == sort_order {
                continue;
            }
            let before = load_task(tx, id)?;
            let mut after = before.clone();
            after.sort_order = sort_order;
            after.updated_at = now;
            after.revision = revision;
            update_task_row(tx, &after)?;
            before_tasks.push(before);
            after_tasks.push(after);
            affected_ids.push(id);
            activity.push(field_activity(
                revision,
                u32::try_from(activity.len()).unwrap_or(u32::MAX),
                op,
                id,
                TaskActivityAction::Updated,
                Some("sort_order"),
                None,
                Some(sort_order.get().to_string()),
                now,
            ));
        }
        let undo = if affected_ids.is_empty() {
            None
        } else {
            // Reordering changes no reminder state; both images capture the same set.
            let reminders = load_reminder_snapshot(tx, &affected_ids, now)?;
            Some(undo_pair(
                &restore_tasks_inverse(before_tasks, reminders.clone()),
                &post_with_reminders(after_tasks, reminders),
            )?)
        };
        Ok(MutationEffect {
            event_type: EventType::new(EventType::TASK_REORDERED),
            primary: None,
            snapshot: None,
            affected: AffectedIds {
                task_ids: affected_ids,
                ..AffectedIds::default()
            },
            resync: ResyncScope::TASKS,
            task_activity: activity,
            summary_subject: None,
            undo,
            mark_undone: None,
            uncomplete_outcome: None,
        })
    })
}

pub(crate) fn bulk_tasks(
    c: &mut Connection,
    op: OperationId,
    task_ids: Vec<TaskId>,
    action: BulkAction,
    now: Timestamp,
    temporal: TemporalContext,
) -> Result<CommittedMutation, RepositoryError> {
    validate_unique_bulk_ids(&task_ids).map_err(validation)?;
    if let BulkAction::Move { target } = &action
        && !matches!(target.order, OrderAnchor::Keep)
    {
        return Err(validation(ValidationError::Invalid {
            field: "order",
            reason: "bulk move supports order keep only",
        }));
    }
    let request = canonical_json(&Req::BulkTasks {
        task_ids: &task_ids,
        action: &action,
    })?;
    mutate(c, op, request, now, move |tx, revision| {
        if matches!(action, BulkAction::Delete) {
            let mut all_ids = Vec::new();
            let mut seen = HashSet::new();
            let mut merged = TaskClosure {
                tasks: vec![],
                comments: vec![],
                relations: vec![],
                activity: vec![],
                reminders: vec![],
                slot_memberships: vec![],
                block_links: vec![],
            };
            let mut task_seen = HashSet::new();
            let mut comment_seen = HashSet::new();
            let mut relation_seen = HashSet::new();
            let mut activity_seen = HashSet::new();
            let mut membership_seen = HashSet::new();
            let mut block_link_seen = HashSet::new();
            for task_id in &task_ids {
                if !task_exists(tx, *task_id)? {
                    return Err(RepositoryError::NotFound);
                }
                let (ids, closure) = capture_closure(tx, *task_id, now)?;
                for id in ids {
                    if seen.insert(id) {
                        all_ids.push(id);
                    }
                }
                if all_ids.len() > MAX_BULK_IDS {
                    return Err(RepositoryError::OperationTooLarge);
                }
                for task in closure.tasks {
                    if task_seen.insert(task.id) {
                        merged.tasks.push(task);
                    }
                }
                for comment in closure.comments {
                    if comment_seen.insert(comment.id) {
                        merged.comments.push(comment);
                    }
                }
                for relation in closure.relations {
                    let key = (
                        relation.from_task_id,
                        relation.to_task_id,
                        format!("{:?}", relation.kind),
                    );
                    if relation_seen.insert(key) {
                        merged.relations.push(relation);
                    }
                }
                for entry in closure.activity {
                    let key = (entry.revision, entry.sequence, entry.task_id);
                    if activity_seen.insert(key) {
                        merged.activity.push(entry);
                    }
                }
                for reminder in closure.reminders {
                    if !merged.reminders.iter().any(|item| {
                        item.task_id == reminder.task_id && item.remind_at == reminder.remind_at
                    }) {
                        merged.reminders.push(reminder);
                    }
                }
                for membership in closure.slot_memberships {
                    let key = (membership.slot_id, membership.task_id);
                    if membership_seen.insert(key) {
                        merged.slot_memberships.push(membership);
                    }
                }
                for link in closure.block_links {
                    if block_link_seen.insert(link.block_id) {
                        merged.block_links.push(link);
                    }
                }
            }
            let planning = detach_planning_links_for_tasks(tx, &all_ids, now, revision)?;
            for id in all_ids.iter().rev() {
                if task_exists(tx, *id)? {
                    delete_task_row(tx, *id)?;
                }
            }
            let activity = all_ids
                .iter()
                .enumerate()
                .map(|(i, id)| {
                    field_activity(
                        revision,
                        u32::try_from(i).unwrap_or(u32::MAX),
                        op,
                        *id,
                        TaskActivityAction::Deleted,
                        None,
                        None,
                        None,
                        now,
                    )
                })
                .collect();
            let post = PostImage {
                absent_task_ids: all_ids.clone(),
                time_slots: planning.post_slots,
                time_blocks: planning.post_blocks,
                ..PostImage::default()
            };
            let undo = undo_pair(&Inverse::RestoreClosure { closure: merged }, &post)?;
            return Ok(MutationEffect {
                event_type: EventType::new(EventType::TASK_BULK),
                primary: None,
                snapshot: None,
                affected: AffectedIds {
                    task_ids: all_ids,
                    time_slot_ids: planning.time_slot_ids,
                    time_block_ids: planning.time_block_ids,
                    ..AffectedIds::default()
                },
                resync: ResyncScope::TASKS,
                task_activity: activity,
                summary_subject: None,
                undo: Some(undo),
                mark_undone: None,
                uncomplete_outcome: None,
            });
        }

        if matches!(action, BulkAction::Complete) {
            let pending_ids = expand_complete_targets(tx, &task_ids)?;
            let source_reminders = load_reminder_snapshot(tx, &pending_ids, now)?;
            let completed =
                complete_pending_set(tx, op, &pending_ids, now, revision, &temporal, 0)?;
            let mut affected = pending_ids;
            affected.extend(completed.generated_ids.iter().copied());
            let after_reminders = load_reminder_snapshot(tx, &affected, now)?;
            let undo = undo_pair(
                &Inverse::ReverseCompletion {
                    sources: completed.sources_before,
                    generated_ids: completed.generated_ids,
                    source_reminders,
                },
                &post_with_reminders(completed.post_tasks, after_reminders),
            )?;
            return Ok(MutationEffect {
                event_type: EventType::new(EventType::TASK_BULK),
                primary: None,
                snapshot: None,
                affected: AffectedIds {
                    task_ids: affected,
                    ..AffectedIds::default()
                },
                resync: ResyncScope::TASKS,
                task_activity: completed.activity,
                summary_subject: None,
                undo: Some(undo),
                mark_undone: None,
                uncomplete_outcome: None,
            });
        }

        if matches!(action, BulkAction::Uncomplete) {
            // Exact reversals are grouped by completion operation; expired operations
            // no longer own a group reversal, so reopen every selected source separately.
            let mut seen_ops: HashMap<OperationId, bool> = HashMap::new();
            let mut source_only_ids = Vec::new();
            let mut materials = Vec::new();
            for task_id in &task_ids {
                let task = load_task(tx, *task_id)?;
                if task.status != TaskStatus::Completed {
                    return Err(RepositoryError::Conflict);
                }
                let Some(completion_op) = task.completion_operation_id else {
                    source_only_ids.push(*task_id);
                    continue;
                };
                match seen_ops.entry(completion_op) {
                    Entry::Occupied(entry) => {
                        if !*entry.get() {
                            source_only_ids.push(*task_id);
                        }
                    }
                    Entry::Vacant(entry) => {
                        let material = load_completion_material(tx, completion_op)?;
                        entry.insert(material.is_some());
                        if let Some((inverse, post)) = material {
                            validate_inverse_post_image(tx, &inverse, &post)?;
                            materials.push((inverse, post));
                        } else {
                            source_only_ids.push(*task_id);
                        }
                    }
                }
            }

            let mut before_tasks = Vec::new();
            let mut after_tasks = Vec::new();
            let mut activity = Vec::new();
            let mut affected = Vec::new();
            let mut seq = 0u32;
            let mut redo_tasks = Vec::new();
            let mut redo_reminders = Vec::new();
            let mut absent_generated = Vec::new();

            for (inverse, post) in materials {
                redo_tasks.extend(post.tasks.values().cloned());
                redo_reminders.extend(post.reminders.values().cloned());
                if let Inverse::ReverseCompletion { generated_ids, .. } = &inverse {
                    absent_generated.extend(generated_ids.iter().copied());
                }
                let applied = apply_inverse(tx, &inverse, now, revision, op)?;
                // Re-sequence activity entries into this bulk operation.
                for mut entry in applied.activity {
                    entry.sequence = seq;
                    entry.operation_id = op;
                    entry.revision = revision;
                    seq = seq.saturating_add(1);
                    activity.push(entry);
                }
                affected.extend(applied.affected.task_ids);
            }

            for task_id in source_only_ids {
                let before = load_task(tx, task_id)?;
                let mut after = before.clone();
                after.try_uncomplete(now).map_err(map_transition)?;
                after.completion_operation_id = None;
                after.updated_at = now;
                after.revision = revision;
                update_task_row(tx, &after)?;
                let diffs = diff_task_fields(&before, &after, revision, op, now, seq);
                seq = seq.saturating_add(u32::try_from(diffs.len()).unwrap_or(0));
                activity.extend(diffs);
                before_tasks.push(before);
                after_tasks.push(after);
                affected.push(task_id);
            }

            // Undo restores exact completed post-images plus source-only befores.
            redo_tasks.extend(before_tasks.iter().cloned());
            for task in &before_tasks {
                redo_reminders.extend(load_reminder_snapshot(tx, &[task.id], now)?);
            }
            let mut post = post_from_tasks(after_tasks);
            post.absent_task_ids = absent_generated;
            let current_reminders = load_reminder_snapshot(tx, &affected, now)?;
            reminders_into_post(&mut post, current_reminders);
            let undo = undo_pair(&restore_tasks_inverse(redo_tasks, redo_reminders), &post)?;
            affected.sort_by_key(|id| id.as_uuid());
            affected.dedup();
            return Ok(MutationEffect {
                event_type: EventType::new(EventType::TASK_BULK),
                primary: None,
                snapshot: None,
                affected: AffectedIds {
                    task_ids: affected,
                    ..AffectedIds::default()
                },
                resync: ResyncScope::TASKS,
                task_activity: activity,
                summary_subject: None,
                undo: Some(undo),
                mark_undone: None,
                uncomplete_outcome: None,
            });
        }

        if let BulkAction::Schedule { schedule } = &action
            && let Some(Some(due_time)) = &schedule.due_time
        {
            due_time.time_zone.resolve().map_err(validation)?;
        }

        let mut before_tasks = Vec::new();
        let mut after_tasks = Vec::new();
        let mut before_reminders = Vec::new();
        let mut activity = Vec::new();
        let mut seq = 0u32;
        for task_id in &task_ids {
            let before = load_task(tx, *task_id)?;
            before_reminders.extend(load_reminder_snapshot(tx, &[*task_id], now)?);
            let mut after = before.clone();
            match &action {
                BulkAction::Complete | BulkAction::Uncomplete | BulkAction::Delete => {
                    unreachable!()
                }
                BulkAction::Cancel => after.try_cancel(now).map_err(map_transition)?,
                BulkAction::Reopen => {
                    after.try_reopen(now).map_err(map_transition)?;
                    after.completion_operation_id = None;
                }
                BulkAction::Move { target } => {
                    if !matches!(target.order, OrderAnchor::Keep) {
                        return Err(validation(ValidationError::Invalid {
                            field: "order",
                            reason: "bulk move supports order keep only",
                        }));
                    }
                    if let Some(parent_id) = target.parent_id {
                        after.parent_id = parent_id;
                    }
                    if let Some(project_id) = target.project_id {
                        after.project_id = project_id;
                        if after.project_id.is_none() {
                            after.section_id = None;
                        }
                    }
                    if let Some(section_id) = target.section_id {
                        after.section_id = section_id;
                    }
                    validate_task_refs(tx, &after)?;
                    if task_scope_changed(&before, &after) {
                        reserve_task_sort_order(tx, &mut after)?;
                    }
                }
                BulkAction::Tag { change } => {
                    let mut tags: HashSet<_> = after.tag_ids.iter().copied().collect();
                    for id in &change.remove {
                        tags.remove(id);
                    }
                    for id in &change.add {
                        tags.insert(*id);
                    }
                    let mut tag_ids: Vec<_> = tags.into_iter().collect();
                    tag_ids.sort_by_key(|id| id.as_uuid());
                    validate_task_tags(&tag_ids).map_err(validation)?;
                    ensure_tags_exist(tx, &tag_ids)?;
                    after.tag_ids = tag_ids;
                }
                BulkAction::Schedule { schedule } => {
                    if let Some(due_date) = &schedule.due_date {
                        after.due_date = *due_date;
                    }
                    if let Some(due_time) = &schedule.due_time {
                        after.due_time = due_time.clone();
                    }
                    if let Some(deadline) = &schedule.deadline {
                        after.deadline = *deadline;
                    }
                    if let Some(someday) = schedule.someday {
                        after.someday = someday;
                    }
                    if after.due_time.is_some() && after.due_date.is_none() {
                        return Err(validation(ValidationError::Invalid {
                            field: "due_time",
                            reason: "due_time requires due_date",
                        }));
                    }
                    if schedule.due_date.is_some()
                        && schedule.due_time.is_none()
                        && let Some(due_time) = &after.due_time
                    {
                        due_time.time_zone.resolve().map_err(validation)?;
                    }
                    if after.due_date != before.due_date || after.due_time != before.due_time {
                        after.recurrence_anchor_day = resolve_recurrence_anchor(
                            after.recurrence_rule.as_ref(),
                            after.due_date,
                            None,
                        );
                    }
                }
                BulkAction::Priority { priority } => after.priority = *priority,
            }
            after.updated_at = now;
            after.revision = revision;
            update_task_row(tx, &after)?;
            sync_task_reminder_intent(tx, &after, now)?;
            let diffs = diff_task_fields(&before, &after, revision, op, now, seq);
            seq = seq.saturating_add(u32::try_from(diffs.len()).unwrap_or(0));
            activity.extend(diffs);
            before_tasks.push(before);
            after_tasks.push(after);
        }
        let after_reminders = load_reminder_snapshot(tx, &task_ids, now)?;
        let undo = undo_pair(
            &restore_tasks_inverse(before_tasks, before_reminders),
            &post_with_reminders(after_tasks, after_reminders),
        )?;
        Ok(MutationEffect {
            event_type: EventType::new(EventType::TASK_BULK),
            primary: None,
            snapshot: None,
            affected: AffectedIds {
                task_ids: task_ids.clone(),
                ..AffectedIds::default()
            },
            resync: ResyncScope::TASKS,
            task_activity: activity,
            summary_subject: None,
            undo: Some(undo),
            mark_undone: None,
            uncomplete_outcome: None,
        })
    })
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use jiff::{civil::date, tz::TimeZone};
    use junban_app::{BulkSchedule, TaskListAsOf};
    use junban_domain::{LocalDueTime, MonthlyAnchorDay, RecurrenceRule, TaskQuery, TaskTitle};

    use super::*;

    fn database() -> Connection {
        let mut connection = Connection::open_in_memory().unwrap();
        connection
            .pragma_update(None, "foreign_keys", true)
            .unwrap();
        crate::migration::migrate(&mut connection, Path::new("")).unwrap();
        connection
    }

    #[test]
    fn duplicate_keeps_estimate_but_not_recorded_work() {
        use junban_domain::{ActualMinutes, EstimatedMinutes};

        let mut db = database();
        let now = "2027-01-02T12:00:00Z".parse().unwrap();
        let source = TaskId::new();
        let estimate = Some(EstimatedMinutes::new(30).unwrap());
        let actual = Some(ActualMinutes::new(90).unwrap());
        let mut draft = TaskDraft::new(TaskTitle::new("Refinish the desk").unwrap());
        draft.estimated_minutes = estimate;
        draft.actual_minutes = actual;
        create_task(&mut db, OperationId::new(), source, draft, now).unwrap();
        let finish = |db: &mut Connection, id| {
            let temporal = TemporalContext::new(date(2027, 1, 2), TimeZone::UTC);
            complete_task(db, OperationId::new(), id, now, temporal).unwrap()
        };
        let completed = finish(&mut db, source);
        let copy = duplicate_task(
            &mut db,
            OperationId::new(),
            source,
            completed.event.revision,
            now,
        )
        .unwrap();
        let copy_id = copy.event.affected.task_ids[0];
        finish(&mut db, copy_id);
        let finished_copy = get_task(&db, copy_id).unwrap();
        assert_eq!(finished_copy.estimated_minutes, estimate);
        assert_eq!(finished_copy.actual_minutes, None);
        assert_eq!(get_task(&db, source).unwrap().actual_minutes, actual);
    }

    #[test]
    fn duplicate_replays_after_source_changes_but_rejects_a_new_stale_copy() {
        let mut db = database();
        let now = "2027-01-02T12:00:00Z".parse().unwrap();
        let source = TaskId::new();
        let original = create_task(
            &mut db,
            OperationId::new(),
            source,
            TaskDraft::new(TaskTitle::new("Book the room").unwrap()),
            now,
        )
        .unwrap();
        let revision = original.event.revision;
        let operation = OperationId::new();
        let copy = duplicate_task(&mut db, operation, source, revision, now).unwrap();
        patch_task(
            &mut db,
            OperationId::new(),
            source,
            TaskPatch {
                title: Some(TaskTitle::new("Room booked").unwrap()),
                ..Default::default()
            },
            now,
        )
        .unwrap();
        let replay = duplicate_task(&mut db, operation, source, revision, now).unwrap();
        assert!(!replay.newly_committed);
        assert_eq!(replay.event, copy.event);
        assert_eq!(
            duplicate_task(&mut db, OperationId::new(), source, revision, now).unwrap_err(),
            RepositoryError::Conflict
        );
    }

    #[test]
    fn task_patch_revision_rejects_stale_writer_but_replays_the_committed_write() {
        let now = "2026-01-31T12:00:00Z".parse().unwrap();
        let mut db = database();
        let id = TaskId::new();
        let created = create_task(
            &mut db,
            OperationId::new(),
            id,
            TaskDraft::new(TaskTitle::new("original").unwrap()),
            now,
        )
        .unwrap();
        let patch = |title: &str| TaskPatch {
            expected_revision: Some(created.event.revision),
            title: Some(TaskTitle::new(title).unwrap()),
            ..TaskPatch::default()
        };
        let operation = OperationId::new();
        let winner = patch_task(&mut db, operation, id, patch("first"), now).unwrap();
        assert_eq!(
            patch_task(&mut db, OperationId::new(), id, patch("second"), now).unwrap_err(),
            RepositoryError::Conflict
        );
        let replay = patch_task(&mut db, operation, id, patch("first"), now).unwrap();
        assert!(!replay.newly_committed);
        assert_eq!(replay.event, winner.event);
        let task = get_task(&db, id).unwrap();
        assert_eq!(task.title.as_str(), "first");
        assert_eq!(task.revision, winner.event.revision);
    }

    #[test]
    fn recurrence_recompletion_preserves_edited_successors_after_receipt_expiry() {
        let now = "2026-01-31T12:00:00Z".parse().unwrap();
        let later = "2026-03-03T12:00:00Z".parse().unwrap();
        let temporal = || TemporalContext::new(date(2026, 1, 31), TimeZone::UTC);
        let as_of = || TaskListAsOf::for_local_date(date(2026, 1, 31), &TimeZone::UTC).unwrap();

        for count in [1, 2] {
            let mut db = database();
            let sources: Vec<_> = (0..count)
                .map(|_| {
                    let id = TaskId::new();
                    let mut draft = TaskDraft::new(TaskTitle::new("Monthly").unwrap());
                    draft.due_date = Some(date(2026, 1, 31));
                    draft.recurrence_rule = Some(RecurrenceRule::new("monthly").unwrap());
                    create_task(&mut db, OperationId::new(), id, draft, now).unwrap();
                    id
                })
                .collect();

            let complete = |db: &mut Connection, at| {
                if count == 1 {
                    complete_task(db, OperationId::new(), sources[0], at, temporal())
                } else {
                    bulk_tasks(
                        db,
                        OperationId::new(),
                        sources.clone(),
                        BulkAction::Complete,
                        at,
                        temporal(),
                    )
                }
            };
            assert_eq!(
                complete(&mut db, now)
                    .unwrap()
                    .event
                    .affected
                    .task_ids
                    .len(),
                count * 2
            );
            let mut edited = Vec::new();
            for child in crate::query_ops::list_tasks(&db, TaskQuery::new(), as_of())
                .unwrap()
                .tasks
                .into_iter()
                .filter(|task| task.recurrence_source_id.is_some())
            {
                assert_eq!(child.due_date, Some(date(2026, 2, 28)));
                assert_eq!(
                    child.recurrence_anchor_day,
                    Some(MonthlyAnchorDay::new(31).unwrap())
                );
                patch_task(
                    &mut db,
                    OperationId::new(),
                    child.id,
                    TaskPatch {
                        title: Some(TaskTitle::new("Independent successor edit").unwrap()),
                        ..TaskPatch::default()
                    },
                    now,
                )
                .unwrap();
                edited.push(get_task(&db, child.id).unwrap());
            }
            assert_eq!(edited.len(), count);

            if count == 1 {
                let reopened =
                    uncomplete_task(&mut db, OperationId::new(), sources[0], later, temporal())
                        .unwrap();
                assert_eq!(
                    reopened.uncomplete_outcome,
                    Some(UncompleteOutcome::SourceOnly)
                );
            } else {
                let reopened = bulk_tasks(
                    &mut db,
                    OperationId::new(),
                    sources.clone(),
                    BulkAction::Uncomplete,
                    later,
                    temporal(),
                )
                .unwrap();
                assert_eq!(reopened.event.affected.task_ids, sources);
            }
            for &source in &sources {
                assert_eq!(get_task(&db, source).unwrap().status, TaskStatus::Pending);
            }
            let recompleted = complete(&mut db, later).unwrap();
            assert_eq!(recompleted.event.affected.task_ids, sources);
            let tasks = crate::query_ops::list_tasks(&db, TaskQuery::new(), as_of())
                .unwrap()
                .tasks;
            for &source in &sources {
                assert_eq!(get_task(&db, source).unwrap().status, TaskStatus::Completed);
                assert_eq!(
                    tasks
                        .iter()
                        .filter(|task| task.recurrence_source_id == Some(source))
                        .count(),
                    1
                );
            }
            for child in edited {
                assert_eq!(get_task(&db, child.id).unwrap(), child);
            }
        }
    }

    #[test]
    fn task_schedule_writes_reject_unresolvable_timezone() {
        let mut db = database();
        let now = "2026-03-07T12:00:00Z".parse().unwrap();
        let date = date(2026, 3, 7);
        let task_id = TaskId::new();
        let mut draft = TaskDraft::new(TaskTitle::new("Timed recurrence").unwrap());
        draft.due_date = Some(date);
        draft.recurrence_rule = Some(RecurrenceRule::new("daily").unwrap());
        let unknown = LocalDueTime::parse("02:30", "America/NewYork").unwrap();
        let rejected = Err(RepositoryError::Validation(ValidationError::Invalid {
            field: "time_zone",
            reason: "unknown IANA timezone",
        }));
        draft.due_time = Some(unknown.clone());
        assert_eq!(
            create_task(&mut db, OperationId::new(), task_id, draft.clone(), now),
            rejected
        );
        draft.due_time = Some(LocalDueTime::parse("02:30", "America/New_York").unwrap());
        create_task(&mut db, OperationId::new(), task_id, draft, now).unwrap();
        let before = get_task(&db, task_id).unwrap();
        assert_eq!(
            patch_task(
                &mut db,
                OperationId::new(),
                task_id,
                TaskPatch {
                    due_time: Some(Some(unknown.clone())),
                    ..TaskPatch::default()
                },
                now,
            ),
            rejected
        );
        assert_eq!(
            bulk_tasks(
                &mut db,
                OperationId::new(),
                vec![task_id],
                BulkAction::Schedule {
                    schedule: BulkSchedule {
                        due_date: None,
                        due_time: Some(Some(unknown)),
                        deadline: None,
                        someday: None,
                    },
                },
                now,
                TemporalContext::new(date, TimeZone::UTC),
            ),
            rejected
        );
        assert_eq!(get_task(&db, task_id).unwrap(), before);
    }
}
