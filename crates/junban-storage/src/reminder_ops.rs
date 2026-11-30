//! Reminder occurrence sync, fenced delivery lease, claim, and settlement.
//!
//! User schedule mutations reuse `Task.remind_at` and produce normal
//! revision/event/receipt commits. Lease/claim/settle are control-plane only:
//! short SQLite transactions with no global revision, activity, SSE event, or
//! undo receipt.
//!
//! Durable ack is idempotent for `(task_id, remind_at, claim_attempt, channel)`.
//! External browser/OS presentation remains at-least-once across the
//! accept-before-ack window. A claim request or explicit owner-lost sweep under
//! the current lease recovers expired claims with bounded backoff, but only
//! while the task still wants that exact reminder. Terminal audit rows are
//! compacted in-process under the frozen 90-day / 2_000-row / 2 MiB bounds.

use std::collections::HashMap;

use jiff::{Timestamp, ToSpan};
use junban_app::{
    AffectedIds, CommittedMutation, EventType, RepositoryError, ResourceRef, ResourceSnapshot,
    ResyncScope, TaskPatch,
};
use junban_domain::{
    ClaimedReminder, MAX_OWNER_LOST_MARK_LIMIT, OperationId, REMINDER_TERMINAL_MAX_BYTES,
    REMINDER_TERMINAL_MAX_ROWS, REMINDER_TERMINAL_RETENTION_DAYS, ReminderChannel,
    ReminderDeliveryLease, ReminderFailureCode, ReminderFenceTerm, ReminderOccurrence,
    ReminderOccurrenceState, Task, TaskActivityAction, TaskId, TaskStatus,
    format_reminder_timestamp, reminder_failure_backoff, validate_owner_lost_mark_limit,
    validate_reminder_claim_limit, validate_reminder_lease_secs,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Serialize;

use crate::helpers::{apply_patch, diff_task_fields, validation};
use crate::ops_types::{PostImage, post_from_tasks, restore_tasks_inverse, undo_pair};
use crate::rows::{
    field_activity, load_task, parse_sql, storage_error, task_exists, update_task_row,
};
use crate::tx::{MutationEffect, canonical_json, mutate};

/// Canonical fixed-width UTC text for reminder comparison columns.
#[inline]
fn ts_text(ts: Timestamp) -> String {
    format_reminder_timestamp(ts)
}

#[derive(Serialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum ReminderUserReq {
    RescheduleReminder { task_id: String, remind_at: String },
    DismissReminder { task_id: String },
}

// ---------------------------------------------------------------------------
// Occurrence row helpers (shared with task lifecycle mutations)
// ---------------------------------------------------------------------------

pub(crate) fn load_reminder_occurrence(
    tx: &Connection,
    task_id: TaskId,
    remind_at: Timestamp,
) -> Result<Option<ReminderOccurrence>, RepositoryError> {
    tx.query_row(
        "SELECT task_id, remind_at, state, claim_term, claim_expires_at, attempts,
                next_attempt_at, terminal_channel, terminal_error_code, created_at, updated_at
         FROM reminder_occurrences
         WHERE task_id = ?1 AND remind_at = ?2",
        params![task_id.to_string(), ts_text(remind_at)],
        map_occurrence_row,
    )
    .optional()
    .map_err(storage_error)
}

pub(crate) fn map_occurrence_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ReminderOccurrence> {
    let task_id = parse_sql(row.get::<_, String>(0)?, TaskId::parse)?;
    let remind_at = parse_sql(row.get::<_, String>(1)?, |value| {
        value
            .parse::<Timestamp>()
            .map_err(|_| junban_domain::ValidationError::InvalidFormat {
                field: "remind_at",
                expected: "RFC3339 timestamp",
            })
    })?;
    let state = parse_sql(row.get::<_, String>(2)?, ReminderOccurrenceState::parse)?;
    let claim_term = match row.get::<_, Option<String>>(3)? {
        Some(value) => Some(parse_sql(value, ReminderFenceTerm::parse)?),
        None => None,
    };
    let claim_expires_at = parse_optional_timestamp(row.get(4)?)?;
    let attempts = u32::try_from(row.get::<_, i64>(5)?).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(
            5,
            rusqlite::types::Type::Integer,
            Box::new(error),
        )
    })?;
    let next_attempt_at = parse_optional_timestamp(row.get(6)?)?;
    let terminal_channel = match row.get::<_, Option<String>>(7)? {
        Some(value) => Some(parse_sql(value, ReminderChannel::parse)?),
        None => None,
    };
    let terminal_error_code = match row.get::<_, Option<String>>(8)? {
        Some(value) => Some(parse_sql(value, ReminderFailureCode::parse)?),
        None => None,
    };
    let created_at = parse_sql(row.get::<_, String>(9)?, |value| {
        value
            .parse::<Timestamp>()
            .map_err(|_| junban_domain::ValidationError::InvalidFormat {
                field: "created_at",
                expected: "RFC3339 timestamp",
            })
    })?;
    let updated_at = parse_sql(row.get::<_, String>(10)?, |value| {
        value
            .parse::<Timestamp>()
            .map_err(|_| junban_domain::ValidationError::InvalidFormat {
                field: "updated_at",
                expected: "RFC3339 timestamp",
            })
    })?;
    Ok(ReminderOccurrence {
        task_id,
        remind_at,
        state,
        claim_term,
        claim_expires_at,
        attempts,
        next_attempt_at,
        terminal_channel,
        terminal_error_code,
        created_at,
        updated_at,
    })
}

fn parse_optional_timestamp(value: Option<String>) -> rusqlite::Result<Option<Timestamp>> {
    match value {
        Some(raw) => Ok(Some(parse_sql(raw, |value| {
            value
                .parse::<Timestamp>()
                .map_err(|_| junban_domain::ValidationError::InvalidFormat {
                    field: "timestamp",
                    expected: "RFC3339 timestamp",
                })
        })?)),
        None => Ok(None),
    }
}

/// Load occurrence rows for the given tasks after compacting terminal audit.
///
/// Call this before user-mutation reminder snapshots so receipt/undo material
/// cannot grow past the frozen global audit bounds plus current intents.
pub(crate) fn load_reminder_snapshot(
    tx: &Connection,
    task_ids: &[TaskId],
    now: Timestamp,
) -> Result<Vec<ReminderOccurrence>, RepositoryError> {
    compact_terminal_reminder_audit(tx, now)?;
    load_reminders_for_tasks(tx, task_ids)
}

pub(crate) fn load_reminders_for_tasks(
    tx: &Connection,
    task_ids: &[TaskId],
) -> Result<Vec<ReminderOccurrence>, RepositoryError> {
    if task_ids.is_empty() {
        return Ok(Vec::new());
    }
    // One batched query — never one prepare/query per task.
    let mut placeholders = String::new();
    for index in 0..task_ids.len() {
        if index > 0 {
            placeholders.push(',');
        }
        placeholders.push('?');
    }
    let sql = format!(
        "SELECT task_id, remind_at, state, claim_term, claim_expires_at, attempts,
                next_attempt_at, terminal_channel, terminal_error_code, created_at, updated_at
         FROM reminder_occurrences
         WHERE task_id IN ({placeholders})
         ORDER BY remind_at ASC, task_id ASC"
    );
    let mut statement = tx.prepare(&sql).map_err(storage_error)?;
    let params_owned: Vec<String> = task_ids.iter().map(ToString::to_string).collect();
    let params_refs: Vec<&dyn rusqlite::types::ToSql> = params_owned
        .iter()
        .map(|value| value as &dyn rusqlite::types::ToSql)
        .collect();
    let rows = statement
        .query_map(params_refs.as_slice(), map_occurrence_row)
        .map_err(storage_error)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(storage_error)?);
    }
    Ok(out)
}

/// Prune terminal reminder audit under the frozen retention bounds.
///
/// Keeps every pending/claimed row and each task's current `remind_at` intent.
/// Other delivered/failed/cancelled rows older than 90 days are removed first,
/// then oldest remaining terminal audit rows until at most 2_000 rows and 2 MiB
/// of serialized terminal audit material remain. Control-plane only: no revision,
/// event, or receipt.
pub(crate) fn compact_terminal_reminder_audit(
    tx: &Connection,
    now: Timestamp,
) -> Result<(), RepositoryError> {
    // Timestamp arithmetic rejects calendar-day units; express retention in hours.
    let cutoff = now
        .checked_sub((REMINDER_TERMINAL_RETENTION_DAYS * 24).hours())
        .map_err(|error| RepositoryError::Storage(error.to_string()))?;
    let cutoff_text = ts_text(cutoff);

    // Age prune first: drop unprotected terminal rows past the retention window.
    tx.execute(
        "DELETE FROM reminder_occurrences
         WHERE state IN ('delivered', 'failed', 'cancelled')
           AND updated_at < ?1
           AND NOT EXISTS (
                SELECT 1 FROM tasks t
                WHERE t.id = reminder_occurrences.task_id
                  AND t.remind_at IS NOT NULL
                  AND t.remind_at = reminder_occurrences.remind_at
           )",
        params![cutoff_text.as_str()],
    )
    .map_err(storage_error)?;

    // Load remaining unprotected terminal audit rows, oldest first.
    let mut statement = tx
        .prepare(
            "SELECT task_id, remind_at, state, claim_term, claim_expires_at, attempts,
                    next_attempt_at, terminal_channel, terminal_error_code, created_at, updated_at
             FROM reminder_occurrences
             WHERE state IN ('delivered', 'failed', 'cancelled')
               AND NOT EXISTS (
                    SELECT 1 FROM tasks t
                    WHERE t.id = reminder_occurrences.task_id
                      AND t.remind_at IS NOT NULL
                      AND t.remind_at = reminder_occurrences.remind_at
               )
             ORDER BY updated_at ASC, remind_at ASC, task_id ASC",
        )
        .map_err(storage_error)?;
    let rows = statement
        .query_map([], map_occurrence_row)
        .map_err(storage_error)?;
    let mut audit = Vec::new();
    for row in rows {
        audit.push(row.map_err(storage_error)?);
    }
    drop(statement);

    if audit.is_empty() {
        return Ok(());
    }

    // Measure newest-retained suffix against count and serialized-byte ceilings.
    let mut keep_from = 0usize;
    let mut bytes = 0usize;
    for (index, occurrence) in audit.iter().enumerate().rev() {
        let encoded = serde_json::to_vec(occurrence)
            .map_err(|error| RepositoryError::Storage(error.to_string()))?;
        let next_bytes = bytes.saturating_add(encoded.len());
        let kept = audit.len() - index;
        if kept > REMINDER_TERMINAL_MAX_ROWS || next_bytes > REMINDER_TERMINAL_MAX_BYTES {
            keep_from = index + 1;
            break;
        }
        bytes = next_bytes;
        keep_from = index;
    }

    for occurrence in &audit[..keep_from] {
        tx.execute(
            "DELETE FROM reminder_occurrences WHERE task_id = ?1 AND remind_at = ?2",
            params![
                occurrence.task_id.to_string(),
                ts_text(occurrence.remind_at)
            ],
        )
        .map_err(storage_error)?;
    }
    Ok(())
}

fn upsert_reminder_occurrence(
    tx: &Connection,
    occurrence: &ReminderOccurrence,
) -> Result<(), RepositoryError> {
    tx.execute(
        "INSERT INTO reminder_occurrences(
            task_id, remind_at, state, claim_term, claim_expires_at, attempts,
            next_attempt_at, terminal_channel, terminal_error_code, created_at, updated_at
         ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)
         ON CONFLICT(task_id, remind_at) DO UPDATE SET
            state = excluded.state,
            claim_term = excluded.claim_term,
            claim_expires_at = excluded.claim_expires_at,
            attempts = excluded.attempts,
            next_attempt_at = excluded.next_attempt_at,
            terminal_channel = excluded.terminal_channel,
            terminal_error_code = excluded.terminal_error_code,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at",
        params![
            occurrence.task_id.to_string(),
            ts_text(occurrence.remind_at),
            occurrence.state.as_str(),
            occurrence
                .claim_term
                .as_ref()
                .map(ReminderFenceTerm::as_str),
            occurrence.claim_expires_at.map(ts_text),
            i64::from(occurrence.attempts),
            occurrence.next_attempt_at.map(ts_text),
            occurrence.terminal_channel.map(ReminderChannel::as_str),
            occurrence
                .terminal_error_code
                .map(ReminderFailureCode::as_str),
            ts_text(occurrence.created_at),
            ts_text(occurrence.updated_at),
        ],
    )
    .map_err(storage_error)?;
    Ok(())
}

pub(crate) fn delete_reminders_for_tasks(
    tx: &Connection,
    task_ids: &[TaskId],
) -> Result<(), RepositoryError> {
    for task_id in task_ids {
        tx.execute(
            "DELETE FROM reminder_occurrences WHERE task_id = ?1",
            params![task_id.to_string()],
        )
        .map_err(storage_error)?;
    }
    Ok(())
}

/// Restore occurrence rows without transferring a revoked delivery claim.
pub(crate) fn replace_reminders_for_tasks(
    tx: &Connection,
    task_ids: &[TaskId],
    reminders: &[ReminderOccurrence],
    now: Timestamp,
) -> Result<(), RepositoryError> {
    if reminders.is_empty() {
        return delete_reminders_for_tasks(tx, task_ids);
    }
    let current: HashMap<_, _> = load_reminders_for_tasks(tx, task_ids)?
        .into_iter()
        .map(|row| ((row.task_id, row.remind_at), row))
        .collect();
    delete_reminders_for_tasks(tx, task_ids)?;
    for occurrence in reminders {
        if !task_ids.contains(&occurrence.task_id) {
            return Err(RepositoryError::Storage(
                "reminder snapshot task_id outside restore set".into(),
            ));
        }
        let live = current.get(&(occurrence.task_id, occurrence.remind_at));
        restore_reminder_occurrence(tx, occurrence, live, now)?;
    }
    Ok(())
}

pub(crate) fn restore_reminder_occurrence(
    tx: &Connection,
    occurrence: &ReminderOccurrence,
    current: Option<&ReminderOccurrence>,
    now: Timestamp,
) -> Result<(), RepositoryError> {
    let attempts = current.map_or(occurrence.attempts, |row| {
        row.attempts.max(occurrence.attempts)
    });
    let revoked =
        occurrence.state == ReminderOccurrenceState::Claimed && current != Some(occurrence);
    if !revoked && attempts == occurrence.attempts {
        return upsert_reminder_occurrence(tx, occurrence);
    }

    let mut restored = occurrence.clone();
    restored.attempts = attempts;
    if revoked {
        // Only an unchanged live claim may survive undo. A fresh claim must
        // advance the attempt even if the same lease owner claims it again.
        restored.state = ReminderOccurrenceState::Pending;
        restored.claim_term = None;
        restored.claim_expires_at = None;
        restored.next_attempt_at = None;
        restored.updated_at = now;
    }
    upsert_reminder_occurrence(tx, &restored)
}

/// Revoke superseded delivery immediately, including callbacks already in flight.
fn cancel_open_occurrences(
    tx: &Connection,
    task_id: TaskId,
    keep: Option<Timestamp>,
    now: Timestamp,
) -> Result<(), RepositoryError> {
    tx.execute(
        "UPDATE reminder_occurrences
         SET state = 'cancelled',
             claim_term = NULL,
             claim_expires_at = NULL,
             next_attempt_at = NULL,
             updated_at = ?1
         WHERE task_id = ?2
           AND state IN ('pending', 'claimed')
           AND (?3 IS NULL OR remind_at != ?3)",
        params![ts_text(now), task_id.to_string(), keep.map(ts_text)],
    )
    .map_err(storage_error)?;
    Ok(())
}

/// Insert or revive a pending occurrence for the current schedule intent.
///
/// Claimed/delivered/failed rows for the same instant are left alone so terminal
/// ownership cannot be overwritten by an ordinary schedule write.
pub(crate) fn ensure_pending_occurrence(
    tx: &Connection,
    task_id: TaskId,
    remind_at: Timestamp,
    now: Timestamp,
) -> Result<(), RepositoryError> {
    match load_reminder_occurrence(tx, task_id, remind_at)? {
        Some(existing) => match existing.state {
            ReminderOccurrenceState::Pending => Ok(()),
            ReminderOccurrenceState::Cancelled => {
                let mut revived = existing;
                revived.state = ReminderOccurrenceState::Pending;
                revived.claim_term = None;
                revived.claim_expires_at = None;
                revived.next_attempt_at = None;
                revived.terminal_channel = None;
                revived.terminal_error_code = None;
                revived.updated_at = now;
                upsert_reminder_occurrence(tx, &revived)
            }
            ReminderOccurrenceState::Claimed
            | ReminderOccurrenceState::Delivered
            | ReminderOccurrenceState::Failed => Ok(()),
        },
        None => upsert_reminder_occurrence(
            tx,
            &ReminderOccurrence {
                task_id,
                remind_at,
                state: ReminderOccurrenceState::Pending,
                claim_term: None,
                claim_expires_at: None,
                attempts: 0,
                next_attempt_at: None,
                terminal_channel: None,
                terminal_error_code: None,
                created_at: now,
                updated_at: now,
            },
        ),
    }
}

/// Reconcile occurrence rows with the task's current user-facing schedule.
///
/// Only a pending task's exact current instant stays open. Ordinary writes
/// that leave that intent unchanged preserve its existing delivery ownership.
pub(crate) fn sync_task_reminder_intent(
    tx: &Connection,
    task: &Task,
    now: Timestamp,
) -> Result<(), RepositoryError> {
    let active = match task.status {
        TaskStatus::Completed | TaskStatus::Cancelled => None,
        TaskStatus::Pending => task.remind_at,
    };
    cancel_open_occurrences(tx, task.id, active, now)?;
    if let Some(remind_at) = active {
        ensure_pending_occurrence(tx, task.id, remind_at, now)?;
    }
    Ok(())
}

pub(crate) fn reminders_into_post(
    post: &mut PostImage,
    reminders: impl IntoIterator<Item = ReminderOccurrence>,
) {
    for occurrence in reminders {
        post.reminders.insert(occurrence.map_key(), occurrence);
    }
}

pub(crate) fn post_with_reminders(
    tasks: impl IntoIterator<Item = Task>,
    reminders: impl IntoIterator<Item = ReminderOccurrence>,
) -> PostImage {
    let mut post = post_from_tasks(tasks);
    reminders_into_post(&mut post, reminders);
    post
}

// ---------------------------------------------------------------------------
// User-facing schedule mutations
// ---------------------------------------------------------------------------

pub(crate) fn reschedule_reminder(
    connection: &mut Connection,
    operation_id: OperationId,
    task_id: TaskId,
    remind_at: Timestamp,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    let request = canonical_json(&ReminderUserReq::RescheduleReminder {
        task_id: task_id.to_string(),
        remind_at: ts_text(remind_at),
    })?;
    mutate(
        connection,
        operation_id,
        request,
        now,
        move |tx, revision| {
            let before = load_task(tx, task_id)?;
            if before.status != TaskStatus::Pending {
                return Err(RepositoryError::Conflict);
            }
            let before_reminders = load_reminder_snapshot(tx, &[task_id], now)?;
            let patch = TaskPatch {
                remind_at: Some(Some(remind_at)),
                ..TaskPatch::default()
            };
            let mut after = before.clone();
            apply_patch(&mut after, &patch)?;
            after.updated_at = now;
            after.revision = revision;
            update_task_row(tx, &after)?;
            sync_task_reminder_intent(tx, &after, now)?;
            let after_reminders = load_reminder_snapshot(tx, &[task_id], now)?;
            let activity = diff_task_fields(&before, &after, revision, operation_id, now, 0);
            let undo = undo_pair(
                &restore_tasks_inverse(vec![before], before_reminders),
                &post_with_reminders([after.clone()], after_reminders),
            )?;
            Ok(MutationEffect {
                event_type: EventType::new(EventType::TASK_UPDATED),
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

pub(crate) fn dismiss_reminder(
    connection: &mut Connection,
    operation_id: OperationId,
    task_id: TaskId,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    let request = canonical_json(&ReminderUserReq::DismissReminder {
        task_id: task_id.to_string(),
    })?;
    mutate(
        connection,
        operation_id,
        request,
        now,
        move |tx, revision| {
            let before = load_task(tx, task_id)?;
            if before.status != TaskStatus::Pending {
                return Err(RepositoryError::Conflict);
            }
            let before_reminders = load_reminder_snapshot(tx, &[task_id], now)?;
            let patch = TaskPatch {
                remind_at: Some(None),
                ..TaskPatch::default()
            };
            let mut after = before.clone();
            apply_patch(&mut after, &patch)?;
            after.updated_at = now;
            after.revision = revision;
            update_task_row(tx, &after)?;
            sync_task_reminder_intent(tx, &after, now)?;
            let after_reminders = load_reminder_snapshot(tx, &[task_id], now)?;
            let activity = if before.remind_at.is_none() && after.remind_at.is_none() {
                // Exact no-op still records a stable activity row for receipt identity.
                vec![field_activity(
                    revision,
                    0,
                    operation_id,
                    task_id,
                    TaskActivityAction::Updated,
                    Some("remind_at"),
                    None,
                    None,
                    now,
                )]
            } else {
                diff_task_fields(&before, &after, revision, operation_id, now, 0)
            };
            let undo = undo_pair(
                &restore_tasks_inverse(vec![before], before_reminders),
                &post_with_reminders([after.clone()], after_reminders),
            )?;
            Ok(MutationEffect {
                event_type: EventType::new(EventType::TASK_UPDATED),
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

pub(crate) fn list_task_reminders(
    connection: &mut Connection,
    task_id: TaskId,
    now: Timestamp,
) -> Result<Vec<ReminderOccurrence>, RepositoryError> {
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    if !task_exists(&tx, task_id)? {
        return Err(RepositoryError::NotFound);
    }
    let rows = load_reminder_snapshot(&tx, &[task_id], now)?;
    tx.commit().map_err(storage_error)?;
    Ok(rows)
}

/// Earliest coordinator wake among pending eligibility, claimed expiry, and lease expiry.
///
/// Pending eligibility is `max(remind_at, next_attempt_at)` using canonical fixed-width
/// timestamp text so fractional-second ordering matches instant order. Control-plane only.
pub(crate) fn next_reminder_wake_at(
    connection: &Connection,
) -> Result<Option<Timestamp>, RepositoryError> {
    let tx = connection.unchecked_transaction().map_err(storage_error)?;
    let wake: Option<String> = tx
        .query_row(
            // Lease expiry is only meaningful while claims exist. An idle or
            // expired lease with no claimed rows must not pin the wake loop
            // forever; pending rows already supply their own eligibility.
            "SELECT MIN(wake_at) FROM (
                SELECT CASE
                    WHEN r.next_attempt_at IS NOT NULL AND r.next_attempt_at > r.remind_at
                        THEN r.next_attempt_at
                    ELSE r.remind_at
                END AS wake_at
                FROM reminder_occurrences r JOIN tasks t ON t.id = r.task_id
                WHERE r.state = 'pending'
                  AND t.status = 'pending'
                  AND t.remind_at = r.remind_at
                UNION ALL
                SELECT claim_expires_at AS wake_at
                FROM reminder_occurrences
                WHERE state = 'claimed'
                  AND claim_expires_at IS NOT NULL
                UNION ALL
                SELECT expires_at AS wake_at
                FROM reminder_delivery_lease
                WHERE singleton = 1
                  AND EXISTS (
                      SELECT 1 FROM reminder_occurrences WHERE state = 'claimed'
                  )
            )",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    // Read-only snapshot; no durable writes to commit.
    drop(tx);
    match wake {
        None => Ok(None),
        Some(text) => Ok(Some(
            parse_sql(text, |value| {
                value.parse::<Timestamp>().map_err(|_| {
                    junban_domain::ValidationError::InvalidFormat {
                        field: "next_reminder_wake_at",
                        expected: "RFC3339 timestamp",
                    }
                })
            })
            .map_err(storage_error)?,
        )),
    }
}

// ---------------------------------------------------------------------------
// Control-plane lease / claim / settle (no user revision)
// ---------------------------------------------------------------------------

fn add_secs(now: Timestamp, secs: u64) -> Result<Timestamp, RepositoryError> {
    let secs = i64::try_from(secs)
        .map_err(|_| RepositoryError::Storage("lease duration overflow".into()))?;
    now.checked_add(secs.seconds())
        .map_err(|error| RepositoryError::Storage(error.to_string()))
}

fn new_fence_term() -> Result<ReminderFenceTerm, RepositoryError> {
    // Reuse domain UUID-v7 generation without taking a direct uuid dependency here.
    ReminderFenceTerm::parse(&TaskId::new().to_string()).map_err(validation)
}

pub(crate) fn read_lease(
    tx: &Connection,
) -> Result<Option<ReminderDeliveryLease>, RepositoryError> {
    tx.query_row(
        "SELECT fence_term, expires_at, updated_at
         FROM reminder_delivery_lease
         WHERE singleton = 1",
        [],
        |row| {
            let fence_term = parse_sql(row.get::<_, String>(0)?, ReminderFenceTerm::parse)?;
            let expires_at = parse_sql(row.get::<_, String>(1)?, |value| {
                value.parse::<Timestamp>().map_err(|_| {
                    junban_domain::ValidationError::InvalidFormat {
                        field: "expires_at",
                        expected: "RFC3339 timestamp",
                    }
                })
            })?;
            let updated_at = parse_sql(row.get::<_, String>(2)?, |value| {
                value.parse::<Timestamp>().map_err(|_| {
                    junban_domain::ValidationError::InvalidFormat {
                        field: "updated_at",
                        expected: "RFC3339 timestamp",
                    }
                })
            })?;
            Ok(ReminderDeliveryLease {
                fence_term,
                expires_at,
                updated_at,
            })
        },
    )
    .optional()
    .map_err(storage_error)
}

fn write_lease(tx: &Connection, lease: &ReminderDeliveryLease) -> Result<(), RepositoryError> {
    tx.execute(
        "INSERT INTO reminder_delivery_lease(singleton, fence_term, expires_at, updated_at)
         VALUES (1, ?1, ?2, ?3)
         ON CONFLICT(singleton) DO UPDATE SET
            fence_term = excluded.fence_term,
            expires_at = excluded.expires_at,
            updated_at = excluded.updated_at",
        params![
            lease.fence_term.as_str(),
            ts_text(lease.expires_at),
            ts_text(lease.updated_at),
        ],
    )
    .map_err(storage_error)?;
    Ok(())
}

/// Require the caller's term to still be the durable lease owner (term only).
fn require_current_term(
    tx: &Connection,
    fence_term: &ReminderFenceTerm,
) -> Result<ReminderDeliveryLease, RepositoryError> {
    let Some(lease) = read_lease(tx)? else {
        return Err(RepositoryError::Conflict);
    };
    if lease.fence_term.as_str() != fence_term.as_str() {
        return Err(RepositoryError::Conflict);
    }
    Ok(lease)
}

fn require_unexpired_owner(
    tx: &Connection,
    fence_term: &ReminderFenceTerm,
    now: Timestamp,
) -> Result<ReminderDeliveryLease, RepositoryError> {
    let lease = require_current_term(tx, fence_term)?;
    if lease.expires_at <= now {
        return Err(RepositoryError::Conflict);
    }
    Ok(lease)
}

pub(crate) fn acquire_reminder_lease(
    connection: &mut Connection,
    now: Timestamp,
    lease_secs: u64,
) -> Result<ReminderDeliveryLease, RepositoryError> {
    acquire_lease(connection, now, lease_secs, false)
}

pub(crate) fn acquire_native_reminder_lease(
    connection: &mut Connection,
    now: Timestamp,
    lease_secs: u64,
) -> Result<ReminderDeliveryLease, RepositoryError> {
    acquire_lease(connection, now, lease_secs, true)
}

fn acquire_lease(
    connection: &mut Connection,
    now: Timestamp,
    lease_secs: u64,
    native: bool,
) -> Result<ReminderDeliveryLease, RepositoryError> {
    let lease_secs = validate_reminder_lease_secs(lease_secs).map_err(validation)?;
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    // Native closes browser claim admission before entering here. It may
    // replace an idle lease, but never an unexpired claim, even one that
    // outlived its lease. Settles and the fence transfer serialize in SQLite.
    let busy = if native {
        tx.query_row(
            "SELECT EXISTS (SELECT 1 FROM reminder_occurrences
                            WHERE state = 'claimed' AND claim_expires_at > ?1)",
            [ts_text(now)],
            |row| row.get::<_, bool>(0),
        )
        .map_err(storage_error)?
    } else {
        read_lease(&tx)?.is_some_and(|lease| lease.expires_at > now)
    };
    if busy {
        return Err(RepositoryError::Conflict);
    }
    let lease = ReminderDeliveryLease {
        fence_term: new_fence_term()?,
        expires_at: add_secs(now, lease_secs)?,
        updated_at: now,
    };
    write_lease(&tx, &lease)?;
    tx.commit().map_err(storage_error)?;
    Ok(lease)
}

pub(crate) fn renew_reminder_lease(
    connection: &mut Connection,
    fence_term: ReminderFenceTerm,
    now: Timestamp,
    lease_secs: u64,
) -> Result<ReminderDeliveryLease, RepositoryError> {
    let lease_secs = validate_reminder_lease_secs(lease_secs).map_err(validation)?;
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    // Renew requires the exact unexpired owner term so a stale owner cannot extend.
    let _ = require_unexpired_owner(&tx, &fence_term, now)?;
    let lease = ReminderDeliveryLease {
        fence_term,
        expires_at: add_secs(now, lease_secs)?,
        updated_at: now,
    };
    write_lease(&tx, &lease)?;
    tx.commit().map_err(storage_error)?;
    Ok(lease)
}

pub(crate) fn release_reminder_lease(
    connection: &mut Connection,
    fence_term: ReminderFenceTerm,
    now: Timestamp,
    return_claims: bool,
) -> Result<(), RepositoryError> {
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    let current = require_current_term(&tx, &fence_term)?;
    if return_claims && current.expires_at > now {
        // The desktop renderer has stopped starting presentations and settled
        // any accepted one. Unsent claims need no owner-loss timeout/backoff.
        // Older/expired claims still follow the regular recovery protocol.
        tx.execute(
            "UPDATE reminder_occurrences AS r
             SET state = 'pending', claim_term = NULL, claim_expires_at = NULL, updated_at = ?1
             WHERE r.state = 'claimed' AND r.claim_term = ?2 AND r.claim_expires_at > ?1
               AND EXISTS (
                   SELECT 1 FROM tasks t
                   WHERE t.id = r.task_id AND t.status = 'pending' AND t.remind_at = r.remind_at
               )",
            params![ts_text(now), fence_term.as_str()],
        )
        .map_err(storage_error)?;
    }
    // Expiring the lease fences out all subsequent claim/settle requests.
    let lease = ReminderDeliveryLease {
        fence_term,
        expires_at: now,
        updated_at: now,
    };
    write_lease(&tx, &lease)?;
    tx.commit().map_err(storage_error)?;
    Ok(())
}

fn read_claimed_row(
    tx: &Connection,
    task_id: TaskId,
    remind_at: Timestamp,
    fence_term: &ReminderFenceTerm,
) -> Result<ClaimedReminder, RepositoryError> {
    let occurrence =
        load_reminder_occurrence(tx, task_id, remind_at)?.ok_or(RepositoryError::NotFound)?;
    let claim_expires_at = occurrence
        .claim_expires_at
        .ok_or(RepositoryError::Conflict)?;
    Ok(ClaimedReminder {
        task_id,
        remind_at,
        claim_term: fence_term.clone(),
        claim_expires_at,
        claim_attempt: occurrence.attempts,
    })
}

pub(crate) fn claim_due_reminders(
    connection: &mut Connection,
    fence_term: ReminderFenceTerm,
    now: Timestamp,
    limit: u32,
    claim_secs: u64,
) -> Result<Vec<ClaimedReminder>, RepositoryError> {
    let limit = validate_reminder_claim_limit(limit).map_err(validation)?;
    let claim_secs = validate_reminder_lease_secs(claim_secs).map_err(validation)?;
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    let _ = require_unexpired_owner(&tx, &fence_term, now)?;
    let claim_expires_at = add_secs(now, claim_secs)?;
    let now_s = ts_text(now);
    // A startup sweep can occur before inherited claims expire. Recover both
    // current and prior terms here so a healthy lease never strands due work.
    recover_expired_claims(&tx, now, &now_s, MAX_OWNER_LOST_MARK_LIMIT)?;
    let claim_expires_s = ts_text(claim_expires_at);

    // Same current owner recovers its still-unexpired claimed batch first so a
    // coordinator restart can finish in-flight work before taking new pending rows.
    let mut statement = tx
        .prepare(
            "SELECT r.task_id, r.remind_at
             FROM reminder_occurrences r JOIN tasks t ON t.id = r.task_id
             WHERE r.state = 'claimed'
               AND r.claim_term = ?1
               AND r.claim_expires_at > ?2
               AND t.status = 'pending'
               AND t.remind_at = r.remind_at
             ORDER BY r.remind_at ASC, r.task_id ASC
             LIMIT ?3",
        )
        .map_err(storage_error)?;
    let recovered = statement
        .query_map(
            params![fence_term.as_str(), now_s.as_str(), i64::from(limit)],
            |row| {
                let task_id = parse_sql(row.get::<_, String>(0)?, TaskId::parse)?;
                let remind_at = parse_sql(row.get::<_, String>(1)?, |value| {
                    value.parse::<Timestamp>().map_err(|_| {
                        junban_domain::ValidationError::InvalidFormat {
                            field: "remind_at",
                            expected: "RFC3339 timestamp",
                        }
                    })
                })?;
                Ok((task_id, remind_at))
            },
        )
        .map_err(storage_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(storage_error)?;
    drop(statement);

    let mut claimed = Vec::with_capacity(limit as usize);
    for (task_id, remind_at) in recovered {
        claimed.push(read_claimed_row(&tx, task_id, remind_at, &fence_term)?);
    }

    let remaining = limit.saturating_sub(u32::try_from(claimed.len()).unwrap_or(u32::MAX));
    if remaining == 0 {
        tx.commit().map_err(storage_error)?;
        return Ok(claimed);
    }

    let mut statement = tx
        .prepare(
            "SELECT r.task_id, r.remind_at
             FROM reminder_occurrences r JOIN tasks t ON t.id = r.task_id
             WHERE r.state = 'pending'
               AND r.remind_at <= ?1
               AND (r.next_attempt_at IS NULL OR r.next_attempt_at <= ?1)
               AND t.status = 'pending'
               AND t.remind_at = r.remind_at
             ORDER BY r.remind_at ASC, r.task_id ASC
             LIMIT ?2",
        )
        .map_err(storage_error)?;
    let candidates = statement
        .query_map(params![now_s.as_str(), i64::from(remaining)], |row| {
            let task_id = parse_sql(row.get::<_, String>(0)?, TaskId::parse)?;
            let remind_at = parse_sql(row.get::<_, String>(1)?, |value| {
                value.parse::<Timestamp>().map_err(|_| {
                    junban_domain::ValidationError::InvalidFormat {
                        field: "remind_at",
                        expected: "RFC3339 timestamp",
                    }
                })
            })?;
            Ok((task_id, remind_at))
        })
        .map_err(storage_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(storage_error)?;
    drop(statement);

    for (task_id, remind_at) in candidates {
        // Durable predicate keeps a row claimable by only one successful UPDATE.
        let updated = tx
            .execute(
                "UPDATE reminder_occurrences
                 SET state = 'claimed',
                     claim_term = ?1,
                     claim_expires_at = ?2,
                     attempts = attempts + 1,
                     next_attempt_at = NULL,
                     terminal_channel = NULL,
                     terminal_error_code = NULL,
                     updated_at = ?3
                 WHERE task_id = ?4
                   AND remind_at = ?5
                   AND state = 'pending'
                   AND remind_at <= ?3
                   AND (next_attempt_at IS NULL OR next_attempt_at <= ?3)",
                params![
                    fence_term.as_str(),
                    claim_expires_s.as_str(),
                    now_s.as_str(),
                    task_id.to_string(),
                    ts_text(remind_at),
                ],
            )
            .map_err(storage_error)?;
        if updated != 1 {
            continue;
        }
        claimed.push(read_claimed_row(&tx, task_id, remind_at, &fence_term)?);
    }

    // Deterministic order for the combined recovered + newly claimed batch.
    claimed.sort_by(|left, right| {
        left.remind_at
            .cmp(&right.remind_at)
            .then_with(|| left.task_id.as_uuid().cmp(&right.task_id.as_uuid()))
    });

    tx.commit().map_err(storage_error)?;
    Ok(claimed)
}

enum ClaimOutcome {
    Delivered(ReminderChannel),
    Failed(ReminderFailureCode),
    Deferred { retry_immediately: bool },
}

fn settle_claimed(
    connection: &mut Connection,
    fence_term: &ReminderFenceTerm,
    task_id: TaskId,
    remind_at: Timestamp,
    claim_attempt: u32,
    now: Timestamp,
    outcome: ClaimOutcome,
) -> Result<(), RepositoryError> {
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    let Some(existing) = load_reminder_occurrence(&tx, task_id, remind_at)? else {
        return Err(RepositoryError::NotFound);
    };
    let (state, channel, error, next_attempt_at) = match outcome {
        ClaimOutcome::Delivered(channel) => (
            ReminderOccurrenceState::Delivered,
            Some(channel),
            None,
            None,
        ),
        ClaimOutcome::Failed(error) => (ReminderOccurrenceState::Failed, None, Some(error), None),
        ClaimOutcome::Deferred { retry_immediately } => {
            let retry = if retry_immediately {
                None
            } else {
                Some(ts_text(add_secs(
                    now,
                    reminder_failure_backoff(claim_attempt).as_secs(),
                )?))
            };
            (
                ReminderOccurrenceState::Pending,
                None,
                Some(ReminderFailureCode::TemporarilyUnavailable),
                retry,
            )
        }
    };
    match existing.state {
        ReminderOccurrenceState::Delivered => {
            // Exact duplicate from the same claim attempt stays idempotent even
            // after lease release/expiry. Conflicting terminal results fail closed.
            if state == ReminderOccurrenceState::Delivered
                && existing.terminal_channel == channel
                && error.is_none()
                && existing.attempts == claim_attempt
                && existing.claim_term.as_ref().map(ReminderFenceTerm::as_str)
                    == Some(fence_term.as_str())
            {
                tx.commit().map_err(storage_error)?;
                return Ok(());
            }
            return Err(RepositoryError::Conflict);
        }
        ReminderOccurrenceState::Failed => {
            if state == ReminderOccurrenceState::Failed
                && existing.terminal_error_code == error
                && channel.is_none()
                && existing.attempts == claim_attempt
                && existing.claim_term.as_ref().map(ReminderFenceTerm::as_str)
                    == Some(fence_term.as_str())
            {
                tx.commit().map_err(storage_error)?;
                return Ok(());
            }
            return Err(RepositoryError::Conflict);
        }
        ReminderOccurrenceState::Claimed => {}
        ReminderOccurrenceState::Pending | ReminderOccurrenceState::Cancelled => {
            return Err(RepositoryError::Conflict);
        }
    }

    // Live settlement requires the exact unexpired attempt/lease and a task
    // that still wants this reminder. Terminal replay above is non-mutating.
    let _ = require_unexpired_owner(&tx, fence_term, now)?;
    let Some(claim_term) = existing.claim_term.as_ref() else {
        return Err(RepositoryError::Conflict);
    };
    if claim_term.as_str() != fence_term.as_str() {
        return Err(RepositoryError::Conflict);
    }
    if existing.attempts != claim_attempt {
        return Err(RepositoryError::Conflict);
    }
    let Some(claim_expires_at) = existing.claim_expires_at else {
        return Err(RepositoryError::Conflict);
    };
    if claim_expires_at <= now {
        return Err(RepositoryError::Conflict);
    }

    let now_s = ts_text(now);
    let updated = tx
        .execute(
            "UPDATE reminder_occurrences
             SET state = ?1,
                 terminal_channel = ?2,
                 terminal_error_code = ?3,
                 claim_term = CASE WHEN ?1 = 'pending' THEN NULL ELSE claim_term END,
                 claim_expires_at = NULL,
                 next_attempt_at = ?9,
                 updated_at = ?4
             WHERE task_id = ?5
               AND remind_at = ?6
               AND state = 'claimed'
               AND claim_term = ?7
               AND attempts = ?8
               AND claim_expires_at IS NOT NULL
               AND claim_expires_at > ?4
               AND EXISTS (
                   SELECT 1 FROM tasks
                   WHERE id = ?5 AND status = 'pending' AND remind_at = ?6
               )",
            params![
                state.as_str(),
                channel.map(ReminderChannel::as_str),
                error.map(ReminderFailureCode::as_str),
                now_s.as_str(),
                task_id.to_string(),
                ts_text(remind_at),
                fence_term.as_str(),
                i64::from(claim_attempt),
                next_attempt_at,
            ],
        )
        .map_err(storage_error)?;
    if updated != 1 {
        return Err(RepositoryError::Conflict);
    }
    // Bound terminal audit after control-plane settlement; same transaction.
    if state != ReminderOccurrenceState::Pending {
        compact_terminal_reminder_audit(&tx, now)?;
    }
    tx.commit().map_err(storage_error)?;
    Ok(())
}

pub(crate) fn settle_reminder_delivered(
    connection: &mut Connection,
    fence_term: ReminderFenceTerm,
    task_id: TaskId,
    remind_at: Timestamp,
    claim_attempt: u32,
    channel: ReminderChannel,
    now: Timestamp,
) -> Result<(), RepositoryError> {
    settle_claimed(
        connection,
        &fence_term,
        task_id,
        remind_at,
        claim_attempt,
        now,
        ClaimOutcome::Delivered(channel),
    )
}

pub(crate) fn settle_reminder_failed(
    connection: &mut Connection,
    fence_term: ReminderFenceTerm,
    task_id: TaskId,
    remind_at: Timestamp,
    claim_attempt: u32,
    error: ReminderFailureCode,
    now: Timestamp,
) -> Result<(), RepositoryError> {
    // Owner-lost is reserved for the explicit sweep; ordinary fail path rejects it.
    if matches!(error, ReminderFailureCode::OwnerLost) {
        return Err(validation(junban_domain::ValidationError::Invalid {
            field: "reminder_failure_code",
            reason: "owner_lost requires mark_owner_lost_reminders",
        }));
    }
    settle_claimed(
        connection,
        &fence_term,
        task_id,
        remind_at,
        claim_attempt,
        now,
        ClaimOutcome::Failed(error),
    )
}

pub(crate) fn defer_reminder(
    connection: &mut Connection,
    claim: ClaimedReminder,
    now: Timestamp,
    retry_immediately: bool,
) -> Result<(), RepositoryError> {
    settle_claimed(
        connection,
        &claim.claim_term,
        claim.task_id,
        claim.remind_at,
        claim.claim_attempt,
        now,
        ClaimOutcome::Deferred { retry_immediately },
    )
}

pub(crate) fn mark_owner_lost_reminders(
    connection: &mut Connection,
    fence_term: ReminderFenceTerm,
    now: Timestamp,
    limit: u32,
) -> Result<u32, RepositoryError> {
    let limit = validate_owner_lost_mark_limit(limit).map_err(validation)?;
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    let _ = require_unexpired_owner(&tx, &fence_term, now)?;
    let marked = recover_expired_claims(&tx, now, &ts_text(now), limit)?;
    tx.commit().map_err(storage_error)?;
    Ok(marked)
}

/// The caller holds the current unexpired lease inside a write transaction.
fn recover_expired_claims(
    tx: &Connection,
    now: Timestamp,
    now_s: &str,
    limit: u32,
) -> Result<u32, RepositoryError> {
    let mut statement = tx
        .prepare(
            "SELECT r.task_id, r.remind_at, r.attempts, EXISTS (
                 SELECT 1 FROM tasks t
                 WHERE t.id = r.task_id AND t.status = 'pending' AND t.remind_at = r.remind_at
             )
             FROM reminder_occurrences r
             WHERE r.state = 'claimed' AND r.claim_expires_at <= ?1
             ORDER BY r.claim_expires_at ASC, r.remind_at ASC, r.task_id ASC
             LIMIT ?2",
        )
        .map_err(storage_error)?;
    let rows = statement
        .query_map(params![now_s, i64::from(limit)], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, u32>(2)?,
                row.get::<_, bool>(3)?,
            ))
        })
        .map_err(storage_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(storage_error)?;
    drop(statement);
    if rows.is_empty() {
        return Ok(0);
    }

    let mut marked = 0;
    let mut cancelled = false;
    let mut update = tx
        .prepare(
            "UPDATE reminder_occurrences
             SET state = ?1,
                 claim_term = NULL,
                 claim_expires_at = NULL,
                 next_attempt_at = ?2,
                 terminal_channel = NULL,
                 terminal_error_code = ?3,
                 updated_at = ?4
             WHERE task_id = ?5 AND remind_at = ?6",
        )
        .map_err(storage_error)?;
    for (task_id, remind_at, attempts, live) in rows {
        let (state, next_attempt_at, error) = if live {
            let backoff = reminder_failure_backoff(attempts);
            let retry_at = add_secs(now, backoff.as_secs())?;
            ("pending", Some(ts_text(retry_at)), Some("owner_lost"))
        } else {
            ("cancelled", None, None)
        };
        let updated = update
            .execute(params![
                state,
                next_attempt_at,
                error,
                now_s,
                task_id,
                remind_at
            ])
            .map_err(storage_error)?;
        if updated == 1 {
            marked += 1;
            cancelled |= !live;
        }
    }
    if cancelled {
        compact_terminal_reminder_audit(tx, now)?;
    }
    Ok(marked)
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use jiff::tz::TimeZone;
    use junban_app::TemporalContext;
    use junban_domain::{TaskDraft, TaskTitle};

    use super::*;
    use crate::{migration, task_ops, tx::global_revision};

    fn fixture() -> Connection {
        let mut connection = Connection::open_in_memory().unwrap();
        connection
            .pragma_update(None, "foreign_keys", true)
            .unwrap();
        migration::migrate(&mut connection, Path::new(":memory:")).unwrap();
        connection
    }

    fn task_at(connection: &mut Connection, remind_at: Timestamp, now: Timestamp) -> TaskId {
        let task_id = TaskId::new();
        let mut draft = TaskDraft::new(TaskTitle::new("scheduled reminder").unwrap());
        draft.remind_at = Some(remind_at);
        task_ops::create_task(connection, OperationId::new(), task_id, draft, now).unwrap();
        task_id
    }

    fn ack(
        connection: &mut Connection,
        claim: &ClaimedReminder,
        now: Timestamp,
    ) -> Result<(), RepositoryError> {
        settle_reminder_delivered(
            connection,
            claim.claim_term.clone(),
            claim.task_id,
            claim.remind_at,
            claim.claim_attempt,
            ReminderChannel::InApp,
            now,
        )
    }

    #[test]
    fn reminder_claim_recovers_same_term_at_expiry_with_backoff() {
        let mut connection = fixture();
        let due: Timestamp = "2026-07-28T12:00:00.000000001Z".parse().unwrap();
        let before_due = due.checked_sub(1.nanoseconds()).unwrap();
        let task_id = task_at(&mut connection, due, before_due);
        let revision = global_revision(&connection).unwrap();
        let term = acquire_reminder_lease(&mut connection, before_due, 90)
            .unwrap()
            .fence_term;
        let mut claim =
            |now| claim_due_reminders(&mut connection, term.clone(), now, 1, 1).unwrap();
        assert!(claim(before_due).is_empty());
        let first = claim(due).pop().unwrap();
        assert_eq!(first.claim_attempt, 1);
        let expiry: Timestamp = "2026-07-28T12:00:01.000000001Z".parse().unwrap();
        assert_eq!(first.claim_expires_at, expiry);
        assert_eq!(
            claim(expiry.checked_sub(1.nanoseconds()).unwrap()),
            std::slice::from_ref(&first)
        );
        assert_eq!(
            ack(&mut connection, &first, expiry),
            Err(RepositoryError::Conflict)
        );
        assert!(
            claim_due_reminders(&mut connection, term.clone(), expiry, 1, 1)
                .unwrap()
                .is_empty()
        );

        let retry: Timestamp = "2026-07-28T12:00:31.000000001Z".parse().unwrap();
        let row = list_task_reminders(&mut connection, task_id, expiry)
            .unwrap()
            .pop()
            .unwrap();
        assert_eq!(row.state, ReminderOccurrenceState::Pending);
        assert_eq!(row.next_attempt_at, Some(retry));
        assert_eq!(
            row.terminal_error_code,
            Some(ReminderFailureCode::OwnerLost)
        );
        assert_eq!(next_reminder_wake_at(&connection).unwrap(), Some(retry));
        let before_retry = retry.checked_sub(1.nanoseconds()).unwrap();
        assert!(
            claim_due_reminders(&mut connection, term.clone(), before_retry, 1, 1)
                .unwrap()
                .is_empty()
        );
        let second = claim_due_reminders(&mut connection, term.clone(), retry, 1, 1)
            .unwrap()
            .pop()
            .unwrap();
        assert_eq!(
            (second.task_id, second.remind_at, second.claim_attempt),
            (task_id, due, 2)
        );
        assert_eq!(
            ack(&mut connection, &first, retry),
            Err(RepositoryError::Conflict)
        );
        ack(&mut connection, &second, retry).unwrap();
        ack(&mut connection, &second, retry).unwrap();
        assert!(
            claim_due_reminders(&mut connection, term, retry, 1, 1)
                .unwrap()
                .is_empty()
        );
        assert_eq!(next_reminder_wake_at(&connection).unwrap(), None);
        assert_eq!(global_revision(&connection).unwrap(), revision);
    }

    #[test]
    fn reminder_claim_recovers_inherited_expiry_after_replacement() {
        let mut connection = fixture();
        let now: Timestamp = "2026-07-28T12:00:00Z".parse().unwrap();
        let task_id = task_at(&mut connection, now, now);
        let old = acquire_reminder_lease(&mut connection, now, 1).unwrap();
        let first = claim_due_reminders(&mut connection, old.fence_term.clone(), now, 1, 2)
            .unwrap()
            .pop()
            .unwrap();

        let replacement = acquire_reminder_lease(&mut connection, old.expires_at, 90).unwrap();
        let term = replacement.fence_term;
        assert_ne!(term, old.fence_term);
        assert_eq!(
            mark_owner_lost_reminders(&mut connection, term.clone(), old.expires_at, 1).unwrap(),
            0
        );
        assert_eq!(
            ack(&mut connection, &first, old.expires_at),
            Err(RepositoryError::Conflict)
        );
        assert_eq!(
            mark_owner_lost_reminders(&mut connection, old.fence_term, old.expires_at, 1),
            Err(RepositoryError::Conflict)
        );
        let expiry = first.claim_expires_at;
        for instant in [expiry.checked_sub(1.nanoseconds()).unwrap(), expiry] {
            assert!(
                claim_due_reminders(&mut connection, term.clone(), instant, 1, 1)
                    .unwrap()
                    .is_empty()
            );
        }
        let retry: Timestamp = "2026-07-28T12:00:32Z".parse().unwrap();
        assert_eq!(next_reminder_wake_at(&connection).unwrap(), Some(retry));
        let second = claim_due_reminders(&mut connection, term.clone(), retry, 1, 1)
            .unwrap()
            .pop()
            .unwrap();
        assert_eq!((second.task_id, second.claim_attempt), (task_id, 2));
        ack(&mut connection, &second, retry).unwrap();
        assert!(
            claim_due_reminders(&mut connection, term, retry, 1, 1)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn native_handoff_waits_for_claim_expiry_even_after_browser_lease_expires() {
        let mut connection = fixture();
        let now: Timestamp = "2026-07-28T12:00:00Z".parse().unwrap();
        task_at(&mut connection, now, now);
        let browser = acquire_reminder_lease(&mut connection, now, 1).unwrap();
        let claim = claim_due_reminders(&mut connection, browser.fence_term.clone(), now, 1, 90)
            .unwrap()
            .pop()
            .unwrap();
        assert_eq!(
            acquire_native_reminder_lease(&mut connection, browser.expires_at, 90),
            Err(RepositoryError::Conflict)
        );
        let native =
            acquire_native_reminder_lease(&mut connection, claim.claim_expires_at, 90).unwrap();
        assert_ne!(native.fence_term, browser.fence_term);
        assert_eq!(
            ack(&mut connection, &claim, claim.claim_expires_at),
            Err(RepositoryError::Conflict)
        );
    }

    #[test]
    fn native_accept_before_ack_crash_retries_on_resume_with_a_new_fence() {
        let profile =
            std::env::temp_dir().join(format!("junban-reminder-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&profile).unwrap();
        let database = profile.join("test.sqlite3");
        let mut connection = Connection::open(&database).unwrap();
        migration::migrate(&mut connection, &profile).unwrap();
        let now: Timestamp = "2026-07-28T12:00:00Z".parse().unwrap();
        let task = task_at(&mut connection, now, now);
        let revision = global_revision(&connection).unwrap();
        let native = acquire_native_reminder_lease(&mut connection, now, 90).unwrap();
        let accepted = claim_due_reminders(&mut connection, native.fence_term.clone(), now, 1, 90)
            .unwrap()
            .pop()
            .unwrap();
        // Model acceptance followed by a crash without an acknowledgement.
        // Reopen the database and move civil time past both TTLs on resume.
        drop(connection);
        let mut connection = Connection::open(&database).unwrap();
        let resumed = now.checked_add(100.seconds()).unwrap();
        let browser = acquire_reminder_lease(&mut connection, resumed, 90).unwrap();
        let mut claim = |at| {
            claim_due_reminders(&mut connection, browser.fence_term.clone(), at, 1, 90).unwrap()
        };
        assert!(claim(resumed).is_empty());
        assert!(claim(resumed.checked_add(29.seconds()).unwrap()).is_empty());
        let retry = resumed.checked_add(30.seconds()).unwrap();
        let redelivery = claim(retry).pop().unwrap();
        assert_eq!((redelivery.task_id, redelivery.claim_attempt), (task, 2));
        assert_ne!(redelivery.claim_term, accepted.claim_term);
        assert_eq!(
            settle_reminder_delivered(
                &mut connection,
                accepted.claim_term,
                task,
                now,
                1,
                ReminderChannel::Native,
                retry,
            ),
            Err(RepositoryError::Conflict)
        );
        ack(&mut connection, &redelivery, retry).unwrap();
        assert_eq!(global_revision(&connection).unwrap(), revision);
        drop(connection);
        std::fs::remove_dir_all(profile).unwrap();
    }

    #[test]
    fn saturated_native_deferral_uses_bounded_backoff_and_fences_out_old_attempts() {
        let mut connection = fixture();
        let now: Timestamp = "2026-07-28T12:00:00Z".parse().unwrap();
        let task = task_at(&mut connection, now, now);
        let mut current = now;
        let mut old = None;
        for (index, wait) in [30, 60, 120, 240, 480, 960, 1_920, 3_600, 3_600]
            .into_iter()
            .enumerate()
        {
            let native = acquire_native_reminder_lease(&mut connection, current, 90).unwrap();
            let claim = claim_due_reminders(&mut connection, native.fence_term, current, 1, 90)
                .unwrap()
                .pop()
                .unwrap();
            assert_eq!(usize::try_from(claim.claim_attempt).unwrap(), index + 1);
            if let Some(old) = old {
                assert_eq!(
                    defer_reminder(&mut connection, old, current, true),
                    Err(RepositoryError::Conflict)
                );
            }
            defer_reminder(&mut connection, claim.clone(), current, false).unwrap();
            let retry = current.checked_add(wait.seconds()).unwrap();
            let row = list_task_reminders(&mut connection, task, current)
                .unwrap()
                .pop()
                .unwrap();
            assert_eq!(row.state, ReminderOccurrenceState::Pending);
            assert_eq!(row.terminal_channel, None);
            assert_eq!(next_reminder_wake_at(&connection).unwrap(), Some(retry));
            assert_eq!(
                ack(&mut connection, &claim, current),
                Err(RepositoryError::Conflict)
            );
            old = Some(claim);
            current = retry;
        }
    }

    #[test]
    fn reminder_changes_revoke_unexpired_claims() {
        let mut connection = fixture();
        let now: Timestamp = "2026-07-28T12:00:00Z".parse().unwrap();
        let [dismissed, rescheduled, completed, cancelled, deleted] =
            std::array::from_fn(|_| task_at(&mut connection, now, now));
        let term = acquire_reminder_lease(&mut connection, now, 90)
            .unwrap()
            .fence_term;
        let first = claim_due_reminders(&mut connection, term.clone(), now, 5, 60).unwrap();
        assert_eq!(first.len(), 5);
        let changed_at = now.checked_add(1.seconds()).unwrap();
        let new_due = now.checked_add(2.seconds()).unwrap();
        dismiss_reminder(&mut connection, OperationId::new(), dismissed, changed_at).unwrap();
        reschedule_reminder(
            &mut connection,
            OperationId::new(),
            rescheduled,
            new_due,
            changed_at,
        )
        .unwrap();
        task_ops::complete_task(
            &mut connection,
            OperationId::new(),
            completed,
            changed_at,
            TemporalContext::new("2026-07-28".parse().unwrap(), TimeZone::UTC),
        )
        .unwrap();
        task_ops::cancel_task(&mut connection, OperationId::new(), cancelled, changed_at).unwrap();
        task_ops::delete_task(&mut connection, OperationId::new(), deleted, changed_at).unwrap();
        assert!(
            claim_due_reminders(&mut connection, term.clone(), changed_at, 5, 60)
                .unwrap()
                .is_empty()
        );
        assert_eq!(next_reminder_wake_at(&connection).unwrap(), Some(new_due));
        for claim in &first {
            let expected = if claim.task_id == deleted {
                RepositoryError::NotFound
            } else {
                let row = list_task_reminders(&mut connection, claim.task_id, changed_at)
                    .unwrap()
                    .into_iter()
                    .find(|row| row.remind_at == now)
                    .unwrap();
                assert_eq!(row.state, ReminderOccurrenceState::Cancelled);
                RepositoryError::Conflict
            };
            assert_eq!(
                ack(&mut connection, claim, changed_at),
                Err(expected.clone())
            );
            assert_eq!(
                settle_reminder_failed(
                    &mut connection,
                    claim.claim_term.clone(),
                    claim.task_id,
                    claim.remind_at,
                    claim.claim_attempt,
                    ReminderFailureCode::ChannelFailed,
                    changed_at,
                ),
                Err(expected)
            );
        }
        let new_claims =
            claim_due_reminders(&mut connection, term.clone(), new_due, 5, 60).unwrap();
        assert_eq!(new_claims.len(), 1);
        assert_eq!(
            (new_claims[0].task_id, new_claims[0].remind_at),
            (rescheduled, new_due)
        );
        ack(&mut connection, &new_claims[0], new_due).unwrap();

        // Returning to the original instant is intentional, but must not
        // re-authorize a callback from the revoked attempt.
        reschedule_reminder(
            &mut connection,
            OperationId::new(),
            rescheduled,
            now,
            new_due,
        )
        .unwrap();
        let restored = claim_due_reminders(&mut connection, term.clone(), new_due, 5, 60).unwrap();
        assert_eq!(restored.len(), 1);
        assert_eq!(
            (
                restored[0].task_id,
                restored[0].remind_at,
                restored[0].claim_attempt,
            ),
            (rescheduled, now, 2)
        );
        let revoked = first
            .iter()
            .find(|claim| claim.task_id == rescheduled)
            .unwrap();
        assert_eq!(
            ack(&mut connection, revoked, new_due),
            Err(RepositoryError::Conflict)
        );
        ack(&mut connection, &restored[0], new_due).unwrap();
        let after_expiry = now.checked_add(61.seconds()).unwrap();
        assert_eq!(
            mark_owner_lost_reminders(&mut connection, term.clone(), after_expiry, 5).unwrap(),
            0
        );
        assert!(
            claim_due_reminders(&mut connection, term, after_expiry, 5, 60)
                .unwrap()
                .is_empty()
        );
        assert_eq!(next_reminder_wake_at(&connection).unwrap(), None);
    }

    #[test]
    fn reminder_recovery_ignores_legacy_stale_occurrences() {
        let mut connection = fixture();
        let now: Timestamp = "2026-07-28T12:00:00Z".parse().unwrap();
        let older = now.checked_sub(1.seconds()).unwrap();
        let dismissed = task_at(&mut connection, older, now);
        let rescheduled = task_at(&mut connection, now, now);
        let live = task_at(&mut connection, now, now);
        let old = acquire_reminder_lease(&mut connection, now, 1).unwrap();
        let claims = claim_due_reminders(&mut connection, old.fence_term, now, 3, 1).unwrap();
        assert_eq!(claims.len(), 3);
        // Older versions could leave claimed or requeued rows after intent changed.
        let terminal = task_at(&mut connection, older, now);
        connection
            .execute(
                "UPDATE tasks SET remind_at = NULL WHERE id = ?1",
                [dismissed.to_string()],
            )
            .unwrap();
        connection
            .execute(
                "UPDATE tasks SET remind_at = ?1 WHERE id = ?2",
                params![
                    ts_text(now.checked_add(1.hours()).unwrap()),
                    rescheduled.to_string()
                ],
            )
            .unwrap();
        connection
            .execute(
                "UPDATE tasks SET status = 'cancelled', cancelled_at = ?1 WHERE id = ?2",
                params![ts_text(now), terminal.to_string()],
            )
            .unwrap();
        let recovered =
            claim_due_reminders(&mut connection, claims[0].claim_term.clone(), now, 3, 1).unwrap();
        assert_eq!(recovered.len(), 1);
        assert_eq!(recovered[0].task_id, live);
        for claim in claims.iter().filter(|claim| claim.task_id != live) {
            assert_eq!(
                ack(&mut connection, claim, now),
                Err(RepositoryError::Conflict)
            );
        }
        let expiry = old.expires_at;
        let term = acquire_reminder_lease(&mut connection, expiry, 90)
            .unwrap()
            .fence_term;
        assert_eq!(
            mark_owner_lost_reminders(&mut connection, term.clone(), expiry, 1).unwrap(),
            1
        );
        assert!(
            claim_due_reminders(&mut connection, term.clone(), expiry, 1, 1)
                .unwrap()
                .is_empty()
        );
        for task_id in [dismissed, rescheduled] {
            let row = list_task_reminders(&mut connection, task_id, expiry)
                .unwrap()
                .pop()
                .unwrap();
            assert_eq!(row.state, ReminderOccurrenceState::Cancelled);
            assert_eq!(row.next_attempt_at, None);
        }
        let retry = expiry.checked_add(30.seconds()).unwrap();
        assert_eq!(next_reminder_wake_at(&connection).unwrap(), Some(retry));
        let retried = claim_due_reminders(&mut connection, term.clone(), retry, 3, 1).unwrap();
        assert_eq!(retried.len(), 1);
        assert_eq!((retried[0].task_id, retried[0].claim_attempt), (live, 2));
        ack(&mut connection, &retried[0], retry).unwrap();
        assert!(
            claim_due_reminders(&mut connection, term, retry, 3, 1)
                .unwrap()
                .is_empty()
        );
        assert_eq!(next_reminder_wake_at(&connection).unwrap(), None);
    }
}
