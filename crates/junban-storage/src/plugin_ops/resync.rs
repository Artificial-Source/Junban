//! Retained plugin event delivery, cursor transitions, and resync snapshots.

use super::invocation::{
    has_other_active_invocation, load_invocation, runtime_admits_ordinary, verify_delivery,
};
use super::{
    apply_kv_replacement, as_i64, has_capability, load_installed_plugin, next_activation_epoch,
    parse_timestamp, parse_u64, runtime_state_name, validate_kv_replacement,
};
use crate::rows::{load_project, load_tag, load_task, revision_to_i64, storage_error};
use crate::tx::{canonical_json, write_receipt_response_in_transaction};
use jiff::Timestamp;
use junban_app::{
    AdvancePluginCursorRequest, BeginPluginResyncRequest, CommittedEvent, EVENT_RETAIN_MAX_COUNT,
    FinalizePluginResyncOutcome, FinalizePluginResyncRequest, InstalledPlugin,
    MarkPluginInvalidatingEventRequest, MarkPluginRetentionLossRequest,
    PLUGIN_RESYNC_PAGE_BYTES_MAX, PLUGIN_RESYNC_PAGE_ITEMS_MAX, PluginActiveEvent,
    PluginCursorPosition, PluginDeliveryMode, PluginEventCursor, PluginHookKind,
    PluginInvocationDelivery, PluginInvocationState, PluginManifestEntrySelector,
    PluginResyncEvent, PluginResyncPage, PluginResyncPageRequest, PluginResyncSession,
    PluginRetainedEventClassification, PluginRuntimeState, PluginSnapshotItem, PluginSnapshotKind,
    RepositoryError, VerifiedPluginCursorSkipRequest, classify_plugin_resync_event,
    convert_active_plugin_event, plugin_committed_event_content_hash,
    plugin_invalidating_event_request_digest, plugin_manifest_entry_authority,
    plugin_retained_event_payload_hash, plugin_retention_loss_request_digest,
};
use junban_domain::{OperationId, ProjectId, TagId, TaskId};
use junban_plugin_sdk::{Capability, PluginId, Sha256Digest};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};

pub(super) fn load_plugin_cursor(
    connection: &Connection,
    plugin_id: &PluginId,
) -> Result<PluginEventCursor, RepositoryError> {
    connection
        .query_row(
            "SELECT event_epoch, revision, resync_required, updated_at
             FROM plugin_event_cursors WHERE plugin_id = ?1",
            [plugin_id.as_str()],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                ))
            },
        )
        .optional()
        .map_err(storage_error)?
        .ok_or(RepositoryError::NotFound)
        .and_then(|(event_epoch, revision, resync_required, updated_at)| {
            Ok(PluginEventCursor {
                plugin_id: plugin_id.clone(),
                event_epoch,
                revision: parse_u64(revision, "cursor revision")?,
                resync_required: resync_required == 1,
                updated_at: parse_timestamp(&updated_at, "cursor timestamp")?,
            })
        })
}

pub(crate) fn get_plugin_cursor(
    connection: &Connection,
    plugin_id: PluginId,
) -> Result<PluginEventCursor, RepositoryError> {
    load_installed_plugin(connection, &plugin_id)?;
    load_plugin_cursor(connection, &plugin_id)
}

pub(crate) fn open_plugin_resync_session(
    connection: &mut Connection,
    request: BeginPluginResyncRequest,
    now: Timestamp,
) -> Result<PluginResyncSession, RepositoryError> {
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Deferred)
        .map_err(storage_error)?;
    let plugin = load_installed_plugin(&transaction, &request.plugin_id)?;
    let cursor = load_plugin_cursor(&transaction, &request.plugin_id)?;
    let (event_epoch, head): (String, i64) = transaction
        .query_row(
            "SELECT event_epoch, global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(storage_error)?;
    if plugin.package_generation != request.package_generation
        || plugin.activation_epoch != request.activation_epoch
        || !plugin.desired_enabled
        || !plugin.policy_eligible
        || plugin.runtime_state != PluginRuntimeState::Starting
        || !cursor.resync_required
        || cursor.event_epoch != event_epoch
        || now < plugin.updated_at
    {
        return Err(RepositoryError::Conflict);
    }
    let session = PluginResyncSession {
        operation_id: request.operation_id,
        plugin_id: request.plugin_id,
        package_generation: request.package_generation,
        activation_epoch: request.activation_epoch,
        expected_cursor: PluginCursorPosition::from(&cursor),
        snapshot_event_epoch: event_epoch,
        snapshot_revision: parse_u64(head, "resync head revision")?,
    };
    transaction.commit().map_err(storage_error)?;
    Ok(session)
}

pub(super) fn validate_resync_session(
    connection: &Connection,
    session: &PluginResyncSession,
    now: Timestamp,
) -> Result<InstalledPlugin, RepositoryError> {
    let plugin = load_installed_plugin(connection, &session.plugin_id)?;
    let cursor = load_plugin_cursor(connection, &session.plugin_id)?;
    let (event_epoch, head, earliest): (String, i64, Option<i64>) = connection
        .query_row(
            "SELECT event_epoch, global_revision, (SELECT MIN(revision) FROM events)
             FROM app_state WHERE singleton = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(storage_error)?;
    let head = parse_u64(head, "resync current revision")?;
    if plugin.package_generation != session.package_generation
        || plugin.activation_epoch != session.activation_epoch
        || !plugin.desired_enabled
        || !plugin.policy_eligible
        || plugin.runtime_state != PluginRuntimeState::Starting
        || now < plugin.updated_at
        || !session.expected_cursor.resync_required
        || !cursor_matches(&cursor, &session.expected_cursor)
        || event_epoch != session.snapshot_event_epoch
        || session.snapshot_revision > head
    {
        return Err(RepositoryError::Conflict);
    }
    if session.snapshot_revision < head {
        let required = session
            .snapshot_revision
            .checked_add(1)
            .ok_or_else(|| RepositoryError::Storage("resync revision overflow".to_owned()))?;
        if earliest
            .and_then(|revision| u64::try_from(revision).ok())
            .is_none_or(|revision| revision > required)
        {
            return Err(RepositoryError::Conflict);
        }
    }
    Ok(plugin)
}

fn validate_resync_after_id(
    kind: PluginSnapshotKind,
    after_id: Option<&str>,
) -> Result<&str, RepositoryError> {
    let Some(after_id) = after_id else {
        return Ok("");
    };
    match kind {
        PluginSnapshotKind::Task => TaskId::parse(after_id).map(|_| ()),
        PluginSnapshotKind::Project => ProjectId::parse(after_id).map(|_| ()),
        PluginSnapshotKind::Tag => TagId::parse(after_id).map(|_| ()),
    }
    .map_err(storage_error)?;
    Ok(after_id)
}

fn load_resync_candidate_ids(
    connection: &Connection,
    kind: PluginSnapshotKind,
    after_id: &str,
    snapshot_revision: u64,
) -> Result<Vec<String>, RepositoryError> {
    let revision = as_i64(snapshot_revision, "resync snapshot revision")?;
    let limit = i64::try_from(PLUGIN_RESYNC_PAGE_ITEMS_MAX + 1).map_err(storage_error)?;
    let sql = match kind {
        PluginSnapshotKind::Task => {
            "SELECT id FROM tasks
             WHERE id > ?1 AND revision <= ?2
             ORDER BY id LIMIT ?3"
        }
        PluginSnapshotKind::Project => {
            "SELECT resource.id FROM projects AS resource
             WHERE resource.id > ?1 AND NOT EXISTS(
                 SELECT 1 FROM events AS event
                 WHERE event.revision > ?2 AND (
                     (json_extract(event.event_json, '$.primary.resource_type') = 'project'
                      AND json_extract(event.event_json, '$.primary.id') = resource.id)
                     OR EXISTS(
                         SELECT 1 FROM json_each(event.event_json, '$.affected.project_ids')
                         WHERE value = resource.id
                     )
                 )
             ) ORDER BY resource.id LIMIT ?3"
        }
        PluginSnapshotKind::Tag => {
            "SELECT resource.id FROM tags AS resource
             WHERE resource.id > ?1 AND NOT EXISTS(
                 SELECT 1 FROM events AS event
                 WHERE event.revision > ?2 AND (
                     (json_extract(event.event_json, '$.primary.resource_type') = 'tag'
                      AND json_extract(event.event_json, '$.primary.id') = resource.id)
                     OR EXISTS(
                         SELECT 1 FROM json_each(event.event_json, '$.affected.tag_ids')
                         WHERE value = resource.id
                     )
                 )
             ) ORDER BY resource.id LIMIT ?3"
        }
    };
    let mut statement = connection.prepare(sql).map_err(storage_error)?;
    let rows = statement
        .query_map(params![after_id, revision, limit], |row| {
            row.get::<_, String>(0)
        })
        .map_err(storage_error)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(storage_error)
}

fn load_resync_item(
    connection: &Connection,
    kind: PluginSnapshotKind,
    id: &str,
) -> Result<PluginSnapshotItem, RepositoryError> {
    match kind {
        PluginSnapshotKind::Task => TaskId::parse(id)
            .map_err(storage_error)
            .and_then(|id| load_task(connection, id))
            .map(Box::new)
            .map(PluginSnapshotItem::Task),
        PluginSnapshotKind::Project => ProjectId::parse(id)
            .map_err(storage_error)
            .and_then(|id| load_project(connection, id))
            .map(PluginSnapshotItem::Project),
        PluginSnapshotKind::Tag => TagId::parse(id)
            .map_err(storage_error)
            .and_then(|id| load_tag(connection, id))
            .map(PluginSnapshotItem::Tag),
    }
}

pub(crate) fn list_plugin_resync_page(
    connection: &mut Connection,
    request: PluginResyncPageRequest,
    now: Timestamp,
) -> Result<PluginResyncPage, RepositoryError> {
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Deferred)
        .map_err(storage_error)?;
    let plugin = validate_resync_session(&transaction, &request.session, now)?;
    let after_id = validate_resync_after_id(request.kind, request.after_id.as_deref())?;
    let required_capability = match request.kind {
        PluginSnapshotKind::Task => Capability::TasksRead,
        PluginSnapshotKind::Project => Capability::ProjectsRead,
        PluginSnapshotKind::Tag => Capability::TagsRead,
    };
    let candidate_ids = if has_capability(&transaction, &plugin, required_capability)? {
        load_resync_candidate_ids(
            &transaction,
            request.kind,
            after_id,
            request.session.snapshot_revision,
        )?
    } else {
        Vec::new()
    };
    let mut items = Vec::new();
    let mut item_material = 0_usize;
    let item_material_limit = PLUGIN_RESYNC_PAGE_BYTES_MAX
        .checked_sub(4 * 1024)
        .ok_or_else(|| RepositoryError::Storage("invalid resync page bound".to_owned()))?;
    for id in candidate_ids.iter().take(PLUGIN_RESYNC_PAGE_ITEMS_MAX) {
        let item = load_resync_item(&transaction, request.kind, id)?;
        let bytes = serde_json::to_vec(&item).map_err(storage_error)?.len();
        let projected = item_material.saturating_add(bytes).saturating_add(1);
        if projected > item_material_limit {
            if items.is_empty() {
                return Err(RepositoryError::OperationTooLarge);
            }
            break;
        }
        item_material = projected;
        items.push(item);
    }
    let consumed_all_candidates = items.len() == candidate_ids.len();
    let exhausted = consumed_all_candidates && candidate_ids.len() <= PLUGIN_RESYNC_PAGE_ITEMS_MAX;
    let next_after_id = items.last().map(PluginSnapshotItem::id);
    let mut page = PluginResyncPage {
        operation_id: request.session.operation_id,
        kind: request.kind,
        items,
        next_after_id,
        exhausted,
        material_bytes: 0,
    };
    for _ in 0..3 {
        page.material_bytes = serde_json::to_vec(&page).map_err(storage_error)?.len();
    }
    if page.material_bytes > PLUGIN_RESYNC_PAGE_BYTES_MAX {
        return Err(RepositoryError::OperationTooLarge);
    }
    transaction.commit().map_err(storage_error)?;
    Ok(page)
}

pub(crate) fn finalize_plugin_resync(
    connection: &mut Connection,
    request: FinalizePluginResyncRequest,
    now: Timestamp,
) -> Result<FinalizePluginResyncOutcome, RepositoryError> {
    finalize_plugin_resync_with(connection, request, now, || Ok(()), || Ok(()))
}

fn finalize_plugin_resync_with(
    connection: &mut Connection,
    request: FinalizePluginResyncRequest,
    now: Timestamp,
    before_commit: impl FnOnce() -> Result<(), RepositoryError>,
    after_commit: impl FnOnce() -> Result<(), RepositoryError>,
) -> Result<FinalizePluginResyncOutcome, RepositoryError> {
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    request
        .transcript
        .validate(&request.delivery, &request.session)?;
    let plugin = load_installed_plugin(&transaction, &request.session.plugin_id)?;
    let invocation = load_invocation(&transaction, request.session.operation_id)?;
    let cursor = load_plugin_cursor(&transaction, &request.session.plugin_id)?;
    let entry_authority = plugin_manifest_entry_authority(
        &plugin.manifest,
        invocation.hook_kind,
        PluginManifestEntrySelector::Requested(&invocation.entry),
    )
    .ok_or(RepositoryError::Conflict)?;
    verify_delivery(
        &transaction,
        &request.delivery,
        &invocation,
        &entry_authority.persisted_id,
    )?;
    let (event_epoch, current_head, earliest): (String, i64, Option<i64>) = transaction
        .query_row(
            "SELECT event_epoch, global_revision, (SELECT MIN(revision) FROM events)
             FROM app_state WHERE singleton = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(storage_error)?;
    let current_head = parse_u64(current_head, "resync final head")?;
    if invocation.hook_kind != PluginHookKind::Resync
        || invocation.state != PluginInvocationState::EffectCommitting
        || request.delivery.authority.mode != PluginDeliveryMode::StartingResync
        || request.delivery.retained_event_source().is_some()
        || plugin.package_generation != request.session.package_generation
        || plugin.activation_epoch != request.session.activation_epoch
        || !plugin.desired_enabled
        || !plugin.policy_eligible
        || plugin.runtime_state != PluginRuntimeState::Starting
        || now < plugin.updated_at
        || now < invocation.updated_at
        || invocation.retain_until <= now
        || request.session.snapshot_revision > current_head
        || !cursor_matches(&cursor, &request.session.expected_cursor)
        || !cursor.resync_required
        || has_other_active_invocation(
            &transaction,
            &request.session.plugin_id,
            Some(request.session.operation_id),
        )?
    {
        return Err(RepositoryError::Conflict);
    }
    match (
        request.transcript.choice(),
        request.transcript.replacement(),
    ) {
        (junban_plugin_sdk::private_body_types::FinalKvChoice::LeaveKv, None) => {}
        (
            junban_plugin_sdk::private_body_types::FinalKvChoice::ReplaceKvWithStagedSegments,
            Some(replacement),
        ) => {
            validate_kv_replacement(replacement)?;
            if !has_capability(&transaction, &plugin, Capability::Storage)? {
                return Err(RepositoryError::Conflict);
            }
        }
        _ => return Err(RepositoryError::Conflict),
    }

    let tail_length = current_head
        .checked_sub(request.session.snapshot_revision)
        .ok_or(RepositoryError::Conflict)?;
    let retained_tail_max =
        u64::try_from(EVENT_RETAIN_MAX_COUNT).map_err(|_| RepositoryError::OperationTooLarge)?;
    let mut restart_required = request.session.expected_cursor.event_epoch != event_epoch
        || request.session.snapshot_event_epoch != event_epoch
        || tail_length > retained_tail_max;
    if !restart_required && request.session.snapshot_revision < current_head {
        let required = request
            .session
            .snapshot_revision
            .checked_add(1)
            .ok_or_else(|| RepositoryError::Storage("resync revision overflow".to_owned()))?;
        if earliest
            .and_then(|revision| u64::try_from(revision).ok())
            .is_none_or(|revision| revision > required)
        {
            restart_required = true;
        } else {
            let mut revision = required;
            while revision <= current_head {
                let classification =
                    load_exact_retained_event(&transaction, revision).and_then(|event| {
                        classify_plugin_resync_event(
                            &event_epoch,
                            &event,
                            &plugin.manifest.subscriptions,
                        )
                        .map_err(|_| RepositoryError::Conflict)
                    });
                match classification {
                    Ok(PluginResyncEvent::Represented(_) | PluginResyncEvent::Irrelevant) => {}
                    Ok(PluginResyncEvent::Invalidating) | Err(_) => {
                        restart_required = true;
                        break;
                    }
                }
                revision = revision.checked_add(1).ok_or_else(|| {
                    RepositoryError::Storage("resync revision overflow".to_owned())
                })?;
            }
        }
    }

    if restart_required {
        let deleted = transaction
            .execute(
                "DELETE FROM plugin_invocations WHERE operation_id = ?1
                   AND plugin_id = ?2 AND package_generation = ?3
                   AND activation_epoch = ?4 AND hook_kind = 'resync'
                   AND request_hash = ?5 AND state = 'effect_committing'",
                params![
                    request.session.operation_id.to_string(),
                    request.session.plugin_id.as_str(),
                    as_i64(request.session.package_generation, "invocation generation")?,
                    as_i64(request.session.activation_epoch, "invocation epoch")?,
                    request.delivery.request_sha256.as_str(),
                ],
            )
            .map_err(storage_error)?;
        if deleted != 1 {
            return Err(RepositoryError::Conflict);
        }
        before_commit()?;
        transaction.commit().map_err(storage_error)?;
        after_commit()?;
        return Ok(FinalizePluginResyncOutcome::RestartRequired);
    }

    if let Some(replacement) = request.transcript.replacement() {
        apply_kv_replacement(&transaction, &plugin, replacement, now)?;
    }
    let changed = transaction
        .execute(
            "UPDATE plugin_event_cursors
             SET event_epoch = ?2, revision = ?3, resync_required = 0, updated_at = ?4
             WHERE plugin_id = ?1 AND event_epoch = ?5 AND revision = ?6
               AND resync_required = 1",
            params![
                request.session.plugin_id.as_str(),
                request.session.snapshot_event_epoch,
                as_i64(
                    request.session.snapshot_revision,
                    "resync snapshot revision"
                )?,
                now.to_string(),
                request.session.expected_cursor.event_epoch,
                as_i64(request.session.expected_cursor.revision, "cursor revision")?,
            ],
        )
        .map_err(storage_error)?;
    if changed != 1 {
        return Err(RepositoryError::Conflict);
    }
    let deleted = transaction
        .execute(
            "DELETE FROM plugin_invocations WHERE operation_id = ?1
               AND plugin_id = ?2 AND package_generation = ?3
               AND activation_epoch = ?4 AND hook_kind = 'resync'
               AND request_hash = ?5 AND state = 'effect_committing'",
            params![
                request.session.operation_id.to_string(),
                request.session.plugin_id.as_str(),
                as_i64(request.session.package_generation, "invocation generation")?,
                as_i64(request.session.activation_epoch, "invocation epoch")?,
                request.delivery.request_sha256.as_str(),
            ],
        )
        .map_err(storage_error)?;
    if deleted != 1 {
        return Err(RepositoryError::Conflict);
    }
    let committed_cursor = load_plugin_cursor(&transaction, &request.session.plugin_id)?;
    before_commit()?;
    transaction.commit().map_err(storage_error)?;
    after_commit()?;
    Ok(FinalizePluginResyncOutcome::Committed(committed_cursor))
}

fn cursor_matches(cursor: &PluginEventCursor, position: &PluginCursorPosition) -> bool {
    cursor.event_epoch == position.event_epoch
        && cursor.revision == position.revision
        && cursor.resync_required == position.resync_required
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum CursorAdvanceValidation {
    Replay,
    Advance,
    RetentionLost,
    ResyncRequired,
}

fn validate_cursor_advance(
    connection: &Connection,
    request: &AdvancePluginCursorRequest,
    allow_resync_finalize: bool,
) -> Result<CursorAdvanceValidation, RepositoryError> {
    let current = load_plugin_cursor(connection, &request.plugin_id)?;
    if cursor_matches(&current, &request.next) {
        return Ok(CursorAdvanceValidation::Replay);
    }
    if current.event_epoch == request.expected.event_epoch
        && current.revision == request.expected.revision
        && current.resync_required
        && !request.expected.resync_required
    {
        return Ok(CursorAdvanceValidation::ResyncRequired);
    }
    if !cursor_matches(&current, &request.expected) {
        return Err(RepositoryError::Conflict);
    }
    let (event_epoch, head): (String, i64) = connection
        .query_row(
            "SELECT event_epoch, global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(storage_error)?;
    let head = parse_u64(head, "global revision")?;
    if request.next.event_epoch != event_epoch
        || request.next.revision < current.revision
        || request.next.revision > head
        || (!current.resync_required
            && request.next.resync_required
            && request.next.revision != current.revision)
        || (current.resync_required && !request.next.resync_required && !allow_resync_finalize)
    {
        return Err(RepositoryError::Conflict);
    }
    if !request.next.resync_required {
        let retained_anchor = if current.resync_required {
            request.next.revision
        } else {
            current.revision
        };
        if retained_anchor < head {
            let earliest_retained: Option<i64> = connection
                .query_row("SELECT MIN(revision) FROM events", [], |row| row.get(0))
                .map_err(storage_error)?;
            let required = retained_anchor
                .checked_add(1)
                .ok_or_else(|| RepositoryError::Storage("cursor revision overflow".to_owned()))?;
            if earliest_retained
                .and_then(|revision| u64::try_from(revision).ok())
                .is_none_or(|revision| revision > required)
            {
                return Ok(CursorAdvanceValidation::RetentionLost);
            }
        }
    }
    Ok(CursorAdvanceValidation::Advance)
}

pub(super) fn advance_cursor_in_transaction(
    connection: &Connection,
    request: &AdvancePluginCursorRequest,
    now: Timestamp,
    allow_resync_finalize: bool,
    mark_retention_loss: bool,
) -> Result<PluginEventCursor, RepositoryError> {
    match validate_cursor_advance(connection, request, allow_resync_finalize)? {
        CursorAdvanceValidation::Replay => {
            return load_plugin_cursor(connection, &request.plugin_id);
        }
        CursorAdvanceValidation::ResyncRequired if mark_retention_loss => {
            return load_plugin_cursor(connection, &request.plugin_id);
        }
        CursorAdvanceValidation::ResyncRequired => return Err(RepositoryError::Conflict),
        CursorAdvanceValidation::RetentionLost if mark_retention_loss => {
            let changed = connection
                .execute(
                    "UPDATE plugin_event_cursors SET resync_required = 1, updated_at = ?2
                     WHERE plugin_id = ?1 AND event_epoch = ?3 AND revision = ?4
                       AND resync_required = 0",
                    params![
                        request.plugin_id.as_str(),
                        now.to_string(),
                        request.expected.event_epoch,
                        as_i64(request.expected.revision, "cursor revision")?,
                    ],
                )
                .map_err(storage_error)?;
            if changed != 1 {
                return Err(RepositoryError::Conflict);
            }
            return load_plugin_cursor(connection, &request.plugin_id);
        }
        CursorAdvanceValidation::RetentionLost => return Err(RepositoryError::Conflict),
        CursorAdvanceValidation::Advance => {}
    }
    let changed = connection
        .execute(
            "UPDATE plugin_event_cursors
             SET event_epoch = ?2, revision = ?3, resync_required = ?4, updated_at = ?5
             WHERE plugin_id = ?1 AND event_epoch = ?6 AND revision = ?7
               AND resync_required = ?8",
            params![
                request.plugin_id.as_str(),
                request.next.event_epoch,
                as_i64(request.next.revision, "cursor revision")?,
                i64::from(request.next.resync_required),
                now.to_string(),
                request.expected.event_epoch,
                as_i64(request.expected.revision, "cursor revision")?,
                i64::from(request.expected.resync_required),
            ],
        )
        .map_err(storage_error)?;
    if changed != 1 {
        return Err(RepositoryError::Conflict);
    }
    load_plugin_cursor(connection, &request.plugin_id)
}

#[cfg(test)]
pub(super) fn advance_cursor_for_test(
    connection: &mut Connection,
    request: AdvancePluginCursorRequest,
    now: Timestamp,
) -> Result<PluginEventCursor, RepositoryError> {
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    let plugin = load_installed_plugin(&transaction, &request.plugin_id)?;
    let current_cursor = load_plugin_cursor(&transaction, &request.plugin_id)?;
    let resync_replay = plugin.runtime_state == PluginRuntimeState::Starting
        && current_cursor.event_epoch == request.expected.event_epoch
        && current_cursor.revision == request.expected.revision
        && current_cursor.resync_required
        && !request.expected.resync_required;
    let replay_epoch = request.activation_epoch.checked_add(1);
    if (!cursor_matches(&current_cursor, &request.next)
        && has_other_active_invocation(&transaction, &request.plugin_id, None)?)
        || plugin.package_generation != request.package_generation
        || (plugin.activation_epoch != request.activation_epoch
            && !(resync_replay && replay_epoch == Some(plugin.activation_epoch)))
        || now < plugin.updated_at
        || !plugin.desired_enabled
        || (plugin.runtime_state != PluginRuntimeState::Active && !resync_replay)
    {
        return Err(RepositoryError::Conflict);
    }
    let cursor = advance_cursor_in_transaction(&transaction, &request, now, false, true)?;
    if cursor.resync_required && !current_cursor.resync_required {
        // Entering resync closes persisted admission before the host samples any
        // snapshot pages. Advance the epoch so delayed callbacks from the stale
        // activation cannot regain authority after resync finishes. External HTTP
        // delivery remains honestly ambiguous under the new fence.
        transaction
            .execute_batch("PRAGMA defer_foreign_keys = ON;")
            .map_err(storage_error)?;
        let activation_epoch = next_activation_epoch(plugin.activation_epoch)?;
        transaction
            .execute(
                "UPDATE plugin_invocations SET state = 'ambiguous_http',
                    error_code = 'http_ambiguous', activation_epoch = ?2
                 WHERE plugin_id = ?1 AND state = 'dispatching_http'",
                params![
                    request.plugin_id.as_str(),
                    as_i64(activation_epoch, "activation epoch")?,
                ],
            )
            .map_err(storage_error)?;
        transaction
            .execute(
                "DELETE FROM plugin_invocations
                 WHERE plugin_id = ?1 AND state IN ('reserved', 'effect_committing')",
                [request.plugin_id.as_str()],
            )
            .map_err(storage_error)?;
        transaction
            .execute(
                "UPDATE plugin_invocations SET activation_epoch = ?2
                 WHERE plugin_id = ?1 AND state = 'ambiguous_http'",
                params![
                    request.plugin_id.as_str(),
                    as_i64(activation_epoch, "activation epoch")?,
                ],
            )
            .map_err(storage_error)?;
        transaction
            .execute(
                "UPDATE plugins SET activation_epoch = ?2, runtime_state = 'starting',
                    failure_count = 0, last_error_code = NULL, next_retry_at = NULL,
                    updated_at = ?3 WHERE plugin_id = ?1",
                params![
                    request.plugin_id.as_str(),
                    as_i64(activation_epoch, "activation epoch")?,
                    now.to_string()
                ],
            )
            .map_err(storage_error)?;
    }
    transaction.commit().map_err(storage_error)?;
    Ok(cursor)
}

const RETENTION_LOSS_RECEIPT_OP: &str = "mark_plugin_retention_loss";

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum PluginRetentionLossReceiptMode {
    StartingCatchUp,
    Active,
}

impl PluginRetentionLossReceiptMode {
    const fn from_delivery(mode: PluginDeliveryMode) -> Option<Self> {
        match mode {
            PluginDeliveryMode::StartingCatchUp => Some(Self::StartingCatchUp),
            PluginDeliveryMode::Active => Some(Self::Active),
            PluginDeliveryMode::StartingResync => None,
        }
    }

    const fn delivery(self) -> PluginDeliveryMode {
        match self {
            Self::StartingCatchUp => PluginDeliveryMode::StartingCatchUp,
            Self::Active => PluginDeliveryMode::Active,
        }
    }

    const fn runtime_state(self) -> PluginRuntimeState {
        match self {
            Self::StartingCatchUp => PluginRuntimeState::Starting,
            Self::Active => PluginRuntimeState::Active,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct PluginRetentionLossReceiptRequest {
    op: String,
    operation_id: OperationId,
    plugin_id: PluginId,
    package_generation: u64,
    activation_epoch: u64,
    host_session_sha256: Sha256Digest,
    mode: PluginRetentionLossReceiptMode,
    expected_cursor: PluginCursorPosition,
    request_sha256: Sha256Digest,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct PluginCursorRestartPostTransition {
    plugin_id: PluginId,
    package_generation: u64,
    activation_epoch: u64,
    desired_enabled: bool,
    runtime_state: PluginRuntimeState,
    failure_count: u32,
    last_error_code: Option<String>,
    next_retry_at: Option<Timestamp>,
    updated_at: Timestamp,
}

impl PluginCursorRestartPostTransition {
    fn from_plugin(plugin: &InstalledPlugin) -> Self {
        Self {
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            desired_enabled: plugin.desired_enabled,
            runtime_state: plugin.runtime_state,
            failure_count: plugin.failure_count,
            last_error_code: plugin.last_error_code.clone(),
            next_retry_at: plugin.next_retry_at,
            updated_at: plugin.updated_at,
        }
    }

    fn matches(&self, plugin: &InstalledPlugin) -> bool {
        self == &Self::from_plugin(plugin)
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PluginCursorRestartReceiptResponse {
    op: String,
    cursor: PluginEventCursor,
    post_transition: PluginCursorRestartPostTransition,
}

fn retention_loss_receipt_error() -> RepositoryError {
    RepositoryError::Storage("plugin retention-loss receipt authority mismatch".to_owned())
}

fn retention_loss_receipt_request(
    request: &MarkPluginRetentionLossRequest,
) -> Result<PluginRetentionLossReceiptRequest, RepositoryError> {
    request.validate()?;
    let mode = PluginRetentionLossReceiptMode::from_delivery(request.authority.mode)
        .ok_or(RepositoryError::Conflict)?;
    Ok(PluginRetentionLossReceiptRequest {
        op: RETENTION_LOSS_RECEIPT_OP.to_owned(),
        operation_id: request.operation_id,
        plugin_id: request.authority.plugin_id.clone(),
        package_generation: request.authority.package_generation,
        activation_epoch: request.authority.activation_epoch,
        host_session_sha256: request.authority.host_session_sha256(),
        mode,
        expected_cursor: request.expected_cursor.clone(),
        request_sha256: request.digest()?,
    })
}

fn parse_plugin_retention_loss_receipt_request(
    operation_id: OperationId,
    request_json: &str,
) -> Result<PluginRetentionLossReceiptRequest, RepositoryError> {
    let request: PluginRetentionLossReceiptRequest =
        serde_json::from_str(request_json).map_err(|_| retention_loss_receipt_error())?;
    let canonical_epoch = OperationId::parse(&request.expected_cursor.event_epoch)
        .map_err(|_| retention_loss_receipt_error())?;
    let digest = plugin_retention_loss_request_digest(
        request.operation_id,
        &request.plugin_id,
        request.package_generation,
        request.activation_epoch,
        &request.host_session_sha256,
        request.mode.delivery(),
        &request.expected_cursor,
    )
    .map_err(|_| retention_loss_receipt_error())?;
    if canonical_json(&request)? != request_json
        || request.op != RETENTION_LOSS_RECEIPT_OP
        || request.operation_id != operation_id
        || canonical_epoch.to_string() != request.expected_cursor.event_epoch
        || request.request_sha256 != digest
    {
        return Err(retention_loss_receipt_error());
    }
    Ok(request)
}

pub(crate) fn validate_plugin_retention_loss_receipt(
    operation_id: OperationId,
    request_json: &str,
    response_json: &str,
) -> Result<PluginCursorRestartReceiptResponse, RepositoryError> {
    let request = parse_plugin_retention_loss_receipt_request(operation_id, request_json)?;
    let response: PluginCursorRestartReceiptResponse =
        serde_json::from_str(response_json).map_err(|_| retention_loss_receipt_error())?;
    let expected_epoch = request
        .activation_epoch
        .checked_add(1)
        .filter(|epoch| *epoch <= i64::MAX as u64)
        .ok_or_else(retention_loss_receipt_error)?;
    let post = &response.post_transition;
    if canonical_json(&response)? != response_json
        || response.op != RETENTION_LOSS_RECEIPT_OP
        || response.cursor.plugin_id != request.plugin_id
        || response.cursor.event_epoch != request.expected_cursor.event_epoch
        || response.cursor.revision != request.expected_cursor.revision
        || !response.cursor.resync_required
        || post.plugin_id != request.plugin_id
        || post.package_generation != request.package_generation
        || post.activation_epoch != expected_epoch
        || !post.desired_enabled
        || post.runtime_state != PluginRuntimeState::Starting
        || post.failure_count != 0
        || post.last_error_code.is_some()
        || post.next_retry_at.is_some()
        || post.updated_at != response.cursor.updated_at
    {
        return Err(retention_loss_receipt_error());
    }
    Ok(response)
}

pub(crate) fn validate_plugin_retention_loss_receipts(
    connection: &Connection,
) -> Result<(), RepositoryError> {
    let mut statement = connection
        .prepare(
            "SELECT operation_id, request_json, response_json
             FROM operation_receipts ORDER BY operation_id",
        )
        .map_err(storage_error)?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(storage_error)?;
    for row in rows {
        let (operation_id, request_json, response_json) = row.map_err(storage_error)?;
        let request_claims_shape = serde_json::from_str::<serde_json::Value>(&request_json)
            .ok()
            .and_then(|value| {
                value
                    .get("op")
                    .and_then(serde_json::Value::as_str)
                    .map(str::to_owned)
            })
            .as_deref()
            == Some(RETENTION_LOSS_RECEIPT_OP)
            || serde_json::from_str::<PluginRetentionLossReceiptRequest>(&request_json).is_ok();
        let response_has_shape =
            serde_json::from_str::<PluginCursorRestartReceiptResponse>(&response_json)
                .is_ok_and(|response| response.op == RETENTION_LOSS_RECEIPT_OP);
        if request_claims_shape || response_has_shape {
            validate_plugin_retention_loss_receipt(
                OperationId::parse(&operation_id).map_err(storage_error)?,
                &request_json,
                &response_json,
            )?;
        }
    }
    Ok(())
}

fn read_retention_loss_replay(
    connection: &Connection,
    request: &MarkPluginRetentionLossRequest,
    request_json: &str,
) -> Result<Option<PluginEventCursor>, RepositoryError> {
    let receipt = connection
        .query_row(
            "SELECT request_json, response_json FROM operation_receipts WHERE operation_id = ?1",
            [request.operation_id.to_string()],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(storage_error)?;
    let Some((stored_request, stored_response)) = receipt else {
        return Ok(None);
    };
    if stored_request != request_json {
        return Err(RepositoryError::IdempotencyMismatch);
    }
    let response = validate_plugin_retention_loss_receipt(
        request.operation_id,
        &stored_request,
        &stored_response,
    )?;
    let plugin = load_installed_plugin(connection, &request.authority.plugin_id).map_err(
        |error| match error {
            RepositoryError::NotFound => RepositoryError::Conflict,
            error => error,
        },
    )?;
    let cursor =
        load_plugin_cursor(connection, &request.authority.plugin_id).map_err(
            |error| match error {
                RepositoryError::NotFound => RepositoryError::Conflict,
                error => error,
            },
        )?;
    if !response.post_transition.matches(&plugin) || cursor != response.cursor {
        return Err(RepositoryError::Conflict);
    }
    Ok(Some(response.cursor))
}

pub(crate) fn mark_plugin_retention_loss(
    connection: &mut Connection,
    request: MarkPluginRetentionLossRequest,
    now: Timestamp,
) -> Result<PluginEventCursor, RepositoryError> {
    request.validate()?;
    let receipt_request = retention_loss_receipt_request(&request)?;
    let request_json = canonical_json(&receipt_request)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    transaction
        .execute_batch("PRAGMA defer_foreign_keys = ON")
        .map_err(storage_error)?;
    if let Some(cursor) = read_retention_loss_replay(&transaction, &request, &request_json)? {
        transaction.commit().map_err(storage_error)?;
        return Ok(cursor);
    }

    let plugin = load_installed_plugin(&transaction, &request.authority.plugin_id)?;
    let cursor = load_plugin_cursor(&transaction, &request.authority.plugin_id)?;
    let mode = PluginRetentionLossReceiptMode::from_delivery(request.authority.mode)
        .ok_or(RepositoryError::Conflict)?;
    if plugin.package_generation != request.authority.package_generation
        || plugin.activation_epoch != request.authority.activation_epoch
        || !plugin.desired_enabled
        || !plugin.policy_eligible
        || plugin.runtime_state != mode.runtime_state()
        || now < plugin.updated_at
        || now < cursor.updated_at
        || !cursor_matches(&cursor, &request.expected_cursor)
        || cursor.resync_required
    {
        return Err(RepositoryError::Conflict);
    }

    let (event_epoch, head, earliest_retained): (String, i64, Option<i64>) = transaction
        .query_row(
            "SELECT event_epoch, global_revision, (SELECT MIN(revision) FROM events)
             FROM app_state WHERE singleton = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(storage_error)?;
    let head = parse_u64(head, "global revision")?;
    let required_revision = cursor
        .revision
        .checked_add(1)
        .filter(|revision| *revision <= i64::MAX as u64)
        .ok_or(RepositoryError::Conflict)?;
    let required_is_retained: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM events WHERE revision = ?1)",
            [as_i64(required_revision, "required retained revision")?],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    let earliest_retained = earliest_retained
        .map(|revision| parse_u64(revision, "earliest retained revision"))
        .transpose()?;
    if event_epoch != request.expected_cursor.event_epoch
        || cursor.revision >= head
        || required_is_retained
        || earliest_retained.is_some_and(|earliest| earliest <= required_revision)
    {
        return Err(RepositoryError::Conflict);
    }
    let (committed_cursor, committed_plugin) = restart_plugin_cursor_for_resync(
        &transaction,
        &plugin,
        &request.expected_cursor,
        mode.runtime_state(),
        now,
    )?;
    let response = PluginCursorRestartReceiptResponse {
        op: RETENTION_LOSS_RECEIPT_OP.to_owned(),
        cursor: committed_cursor.clone(),
        post_transition: PluginCursorRestartPostTransition::from_plugin(&committed_plugin),
    };
    let response_json = canonical_json(&response)?;
    validate_plugin_retention_loss_receipt(request.operation_id, &request_json, &response_json)?;
    write_receipt_response_in_transaction(
        &transaction,
        request.operation_id,
        &request_json,
        &response_json,
        now,
    )?;
    transaction.commit().map_err(storage_error)?;
    Ok(committed_cursor)
}

const INVALIDATING_EVENT_RECEIPT_OP: &str = "mark_plugin_invalidating_event";

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct PluginInvalidatingEventReceiptRequest {
    op: String,
    operation_id: OperationId,
    plugin_id: PluginId,
    package_generation: u64,
    activation_epoch: u64,
    host_session_sha256: Sha256Digest,
    mode: PluginRetentionLossReceiptMode,
    expected_cursor: PluginCursorPosition,
    source_revision: u64,
    event_content_sha256: Sha256Digest,
    request_sha256: Sha256Digest,
}

fn invalidating_event_receipt_error() -> RepositoryError {
    RepositoryError::Storage("plugin invalidating-event receipt authority mismatch".to_owned())
}

fn invalidating_event_receipt_request(
    request: &MarkPluginInvalidatingEventRequest,
) -> Result<PluginInvalidatingEventReceiptRequest, RepositoryError> {
    request.validate()?;
    let mode = PluginRetentionLossReceiptMode::from_delivery(request.authority.mode)
        .ok_or(RepositoryError::Conflict)?;
    Ok(PluginInvalidatingEventReceiptRequest {
        op: INVALIDATING_EVENT_RECEIPT_OP.to_owned(),
        operation_id: request.operation_id,
        plugin_id: request.authority.plugin_id.clone(),
        package_generation: request.authority.package_generation,
        activation_epoch: request.authority.activation_epoch,
        host_session_sha256: request.authority.host_session_sha256(),
        mode,
        expected_cursor: request.expected_cursor.clone(),
        source_revision: request.source_revision,
        event_content_sha256: request.event_content_sha256.clone(),
        request_sha256: request.digest()?,
    })
}

fn parse_plugin_invalidating_event_receipt_request(
    operation_id: OperationId,
    request_json: &str,
) -> Result<PluginInvalidatingEventReceiptRequest, RepositoryError> {
    let request: PluginInvalidatingEventReceiptRequest =
        serde_json::from_str(request_json).map_err(|_| invalidating_event_receipt_error())?;
    let canonical_epoch = OperationId::parse(&request.expected_cursor.event_epoch)
        .map_err(|_| invalidating_event_receipt_error())?;
    let digest = plugin_invalidating_event_request_digest(
        request.operation_id,
        &request.plugin_id,
        request.package_generation,
        request.activation_epoch,
        &request.host_session_sha256,
        request.mode.delivery(),
        &request.expected_cursor,
        request.source_revision,
        &request.event_content_sha256,
    )
    .map_err(|_| invalidating_event_receipt_error())?;
    if canonical_json(&request)? != request_json
        || request.op != INVALIDATING_EVENT_RECEIPT_OP
        || request.operation_id != operation_id
        || canonical_epoch.to_string() != request.expected_cursor.event_epoch
        || request.request_sha256 != digest
    {
        return Err(invalidating_event_receipt_error());
    }
    Ok(request)
}

pub(crate) fn validate_plugin_invalidating_event_receipt(
    operation_id: OperationId,
    request_json: &str,
    response_json: &str,
) -> Result<PluginCursorRestartReceiptResponse, RepositoryError> {
    let request = parse_plugin_invalidating_event_receipt_request(operation_id, request_json)?;
    let response: PluginCursorRestartReceiptResponse =
        serde_json::from_str(response_json).map_err(|_| invalidating_event_receipt_error())?;
    let expected_epoch = request
        .activation_epoch
        .checked_add(1)
        .filter(|epoch| *epoch <= i64::MAX as u64)
        .ok_or_else(invalidating_event_receipt_error)?;
    let post = &response.post_transition;
    if canonical_json(&response)? != response_json
        || response.op != INVALIDATING_EVENT_RECEIPT_OP
        || response.cursor.plugin_id != request.plugin_id
        || response.cursor.event_epoch != request.expected_cursor.event_epoch
        || response.cursor.revision != request.expected_cursor.revision
        || !response.cursor.resync_required
        || post.plugin_id != request.plugin_id
        || post.package_generation != request.package_generation
        || post.activation_epoch != expected_epoch
        || !post.desired_enabled
        || post.runtime_state != PluginRuntimeState::Starting
        || post.failure_count != 0
        || post.last_error_code.is_some()
        || post.next_retry_at.is_some()
        || post.updated_at != response.cursor.updated_at
    {
        return Err(invalidating_event_receipt_error());
    }
    Ok(response)
}

pub(crate) fn validate_plugin_invalidating_event_receipts(
    connection: &Connection,
) -> Result<(), RepositoryError> {
    let mut statement = connection
        .prepare(
            "SELECT operation_id, request_json, response_json
             FROM operation_receipts ORDER BY operation_id",
        )
        .map_err(storage_error)?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(storage_error)?;
    for row in rows {
        let (operation_id, request_json, response_json) = row.map_err(storage_error)?;
        let request_claims_shape = serde_json::from_str::<serde_json::Value>(&request_json)
            .ok()
            .and_then(|value| {
                value
                    .get("op")
                    .and_then(serde_json::Value::as_str)
                    .map(str::to_owned)
            })
            .as_deref()
            == Some(INVALIDATING_EVENT_RECEIPT_OP)
            || serde_json::from_str::<PluginInvalidatingEventReceiptRequest>(&request_json).is_ok();
        let response_has_shape =
            serde_json::from_str::<PluginCursorRestartReceiptResponse>(&response_json)
                .is_ok_and(|response| response.op == INVALIDATING_EVENT_RECEIPT_OP);
        if request_claims_shape || response_has_shape {
            validate_plugin_invalidating_event_receipt(
                OperationId::parse(&operation_id).map_err(storage_error)?,
                &request_json,
                &response_json,
            )?;
        }
    }
    Ok(())
}

fn read_invalidating_event_replay(
    connection: &Connection,
    request: &MarkPluginInvalidatingEventRequest,
    request_json: &str,
) -> Result<Option<PluginEventCursor>, RepositoryError> {
    let receipt = connection
        .query_row(
            "SELECT request_json, response_json FROM operation_receipts WHERE operation_id = ?1",
            [request.operation_id.to_string()],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(storage_error)?;
    let Some((stored_request, stored_response)) = receipt else {
        return Ok(None);
    };
    if stored_request != request_json {
        return Err(RepositoryError::IdempotencyMismatch);
    }
    let response = validate_plugin_invalidating_event_receipt(
        request.operation_id,
        &stored_request,
        &stored_response,
    )?;
    let plugin = load_installed_plugin(connection, &request.authority.plugin_id).map_err(
        |error| match error {
            RepositoryError::NotFound => RepositoryError::Conflict,
            error => error,
        },
    )?;
    let cursor =
        load_plugin_cursor(connection, &request.authority.plugin_id).map_err(
            |error| match error {
                RepositoryError::NotFound => RepositoryError::Conflict,
                error => error,
            },
        )?;
    if !response.post_transition.matches(&plugin) || cursor != response.cursor {
        return Err(RepositoryError::Conflict);
    }
    Ok(Some(response.cursor))
}

pub(crate) fn mark_plugin_invalidating_event(
    connection: &mut Connection,
    request: MarkPluginInvalidatingEventRequest,
    now: Timestamp,
) -> Result<PluginEventCursor, RepositoryError> {
    request.validate()?;
    let receipt_request = invalidating_event_receipt_request(&request)?;
    let request_json = canonical_json(&receipt_request)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    transaction
        .execute_batch("PRAGMA defer_foreign_keys = ON")
        .map_err(storage_error)?;
    if let Some(cursor) = read_invalidating_event_replay(&transaction, &request, &request_json)? {
        transaction.commit().map_err(storage_error)?;
        return Ok(cursor);
    }

    let plugin = load_installed_plugin(&transaction, &request.authority.plugin_id)?;
    let cursor = load_plugin_cursor(&transaction, &request.authority.plugin_id)?;
    let mode = PluginRetentionLossReceiptMode::from_delivery(request.authority.mode)
        .ok_or(RepositoryError::Conflict)?;
    if plugin.package_generation != request.authority.package_generation
        || plugin.activation_epoch != request.authority.activation_epoch
        || !plugin.desired_enabled
        || !plugin.policy_eligible
        || plugin.runtime_state != mode.runtime_state()
        || now < plugin.updated_at
        || now < cursor.updated_at
        || !cursor_matches(&cursor, &request.expected_cursor)
        || cursor.resync_required
    {
        return Err(RepositoryError::Conflict);
    }
    let event_epoch: String = transaction
        .query_row(
            "SELECT event_epoch FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    let retained_event_exists: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM events WHERE revision = ?1)",
            [revision_to_i64(request.source_revision)?],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    if !retained_event_exists {
        return Err(RepositoryError::NotFound);
    }
    let event = load_exact_retained_event(&transaction, request.source_revision)?;
    let content_hash = plugin_committed_event_content_hash(&event)?;
    let invalidating = match request.authority.mode {
        PluginDeliveryMode::StartingCatchUp => matches!(
            classify_plugin_resync_event(
                &request.expected_cursor.event_epoch,
                &event,
                &plugin.manifest.subscriptions,
            ),
            Ok(PluginResyncEvent::Invalidating) | Err(_)
        ),
        PluginDeliveryMode::Active => matches!(
            convert_active_plugin_event(
                &request.expected_cursor.event_epoch,
                &event,
                &plugin.manifest.subscriptions,
            ),
            Ok(PluginActiveEvent::ResyncRequired) | Err(_)
        ),
        PluginDeliveryMode::StartingResync => false,
    };
    if event_epoch != request.expected_cursor.event_epoch
        || event.revision != request.source_revision
        || content_hash != request.event_content_sha256
        || !invalidating
    {
        return Err(RepositoryError::Conflict);
    }

    let (committed_cursor, committed_plugin) = restart_plugin_cursor_for_resync(
        &transaction,
        &plugin,
        &request.expected_cursor,
        mode.runtime_state(),
        now,
    )?;
    let response = PluginCursorRestartReceiptResponse {
        op: INVALIDATING_EVENT_RECEIPT_OP.to_owned(),
        cursor: committed_cursor.clone(),
        post_transition: PluginCursorRestartPostTransition::from_plugin(&committed_plugin),
    };
    let response_json = canonical_json(&response)?;
    validate_plugin_invalidating_event_receipt(
        request.operation_id,
        &request_json,
        &response_json,
    )?;
    write_receipt_response_in_transaction(
        &transaction,
        request.operation_id,
        &request_json,
        &response_json,
        now,
    )?;
    transaction.commit().map_err(storage_error)?;
    Ok(committed_cursor)
}

fn restart_plugin_cursor_for_resync(
    connection: &Connection,
    plugin: &InstalledPlugin,
    expected_cursor: &PluginCursorPosition,
    expected_runtime_state: PluginRuntimeState,
    now: Timestamp,
) -> Result<(PluginEventCursor, InstalledPlugin), RepositoryError> {
    let new_activation_epoch = plugin
        .activation_epoch
        .checked_add(1)
        .filter(|epoch| *epoch <= i64::MAX as u64)
        .ok_or(RepositoryError::Conflict)?;
    let generation = as_i64(plugin.package_generation, "package generation")?;
    let old_epoch = as_i64(plugin.activation_epoch, "activation epoch")?;
    let new_epoch = as_i64(new_activation_epoch, "activation epoch")?;
    let changed = connection
        .execute(
            "UPDATE plugin_event_cursors
             SET resync_required = 1, updated_at = ?5
             WHERE plugin_id = ?1 AND event_epoch = ?2 AND revision = ?3
               AND resync_required = ?4",
            params![
                plugin.plugin_id.as_str(),
                expected_cursor.event_epoch,
                as_i64(expected_cursor.revision, "cursor revision")?,
                i64::from(expected_cursor.resync_required),
                now.to_string(),
            ],
        )
        .map_err(storage_error)?;
    if changed != 1 {
        return Err(RepositoryError::Conflict);
    }
    connection
        .execute(
            "UPDATE plugin_invocations
             SET state = 'ambiguous_http', error_code = 'http_ambiguous'
             WHERE plugin_id = ?1 AND package_generation = ?2
               AND activation_epoch = ?3 AND state = 'dispatching_http'",
            params![plugin.plugin_id.as_str(), generation, old_epoch],
        )
        .map_err(storage_error)?;
    connection
        .execute(
            "UPDATE plugin_invocations SET activation_epoch = ?4
             WHERE plugin_id = ?1 AND package_generation = ?2
               AND activation_epoch = ?3 AND state = 'ambiguous_http'",
            params![plugin.plugin_id.as_str(), generation, old_epoch, new_epoch],
        )
        .map_err(storage_error)?;
    connection
        .execute(
            "DELETE FROM plugin_invocations
             WHERE plugin_id = ?1 AND package_generation = ?2
               AND activation_epoch = ?3 AND state IN ('reserved', 'effect_committing')",
            params![plugin.plugin_id.as_str(), generation, old_epoch],
        )
        .map_err(storage_error)?;
    let changed = connection
        .execute(
            "UPDATE plugins
             SET activation_epoch = ?4, runtime_state = 'starting', failure_count = 0,
                 last_error_code = NULL, next_retry_at = NULL, updated_at = ?5
             WHERE plugin_id = ?1 AND package_generation = ?2
               AND activation_epoch = ?3 AND desired_enabled = 1
               AND runtime_state = ?6",
            params![
                plugin.plugin_id.as_str(),
                generation,
                old_epoch,
                new_epoch,
                now.to_string(),
                runtime_state_name(expected_runtime_state),
            ],
        )
        .map_err(storage_error)?;
    if changed != 1 {
        return Err(RepositoryError::Conflict);
    }
    Ok((
        load_plugin_cursor(connection, &plugin.plugin_id)?,
        load_installed_plugin(connection, &plugin.plugin_id)?,
    ))
}

pub(crate) fn verified_skip_plugin_cursor(
    connection: &mut Connection,
    request: VerifiedPluginCursorSkipRequest,
    now: Timestamp,
) -> Result<PluginEventCursor, RepositoryError> {
    request.validate()?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    let plugin = load_installed_plugin(&transaction, &request.authority.plugin_id)?;
    let runtime_admits = match request.authority.mode {
        PluginDeliveryMode::StartingCatchUp => plugin.runtime_state == PluginRuntimeState::Starting,
        PluginDeliveryMode::Active => runtime_admits_ordinary(&plugin, now),
        PluginDeliveryMode::StartingResync => false,
    };
    if plugin.package_generation != request.authority.package_generation
        || plugin.activation_epoch != request.authority.activation_epoch
        || !plugin.desired_enabled
        || !plugin.policy_eligible
        || now < plugin.updated_at
        || !runtime_admits
        || has_other_active_invocation(&transaction, &plugin.plugin_id, None)?
    {
        return Err(RepositoryError::Conflict);
    }
    let current = PluginCursorPosition::from(&load_plugin_cursor(&transaction, &plugin.plugin_id)?);
    if current != request.expected_cursor {
        return Err(RepositoryError::Conflict);
    }
    let event = load_exact_retained_event(&transaction, request.source_revision)?;
    let content_hash = plugin_committed_event_content_hash(&event)?;
    if content_hash != request.event_content_sha256
        || request.classification != PluginRetainedEventClassification::Irrelevant
    {
        return Err(RepositoryError::Conflict);
    }
    let authoritative_irrelevant = match request.authority.mode {
        PluginDeliveryMode::Active => matches!(
            convert_active_plugin_event(
                &current.event_epoch,
                &event,
                &plugin.manifest.subscriptions,
            ),
            Ok(PluginActiveEvent::Irrelevant)
        ),
        PluginDeliveryMode::StartingCatchUp => matches!(
            classify_plugin_resync_event(
                &current.event_epoch,
                &event,
                &plugin.manifest.subscriptions,
            ),
            Ok(PluginResyncEvent::Irrelevant)
        ),
        PluginDeliveryMode::StartingResync => false,
    };
    if !authoritative_irrelevant {
        return Err(RepositoryError::Conflict);
    }
    let cursor = advance_cursor_in_transaction(
        &transaction,
        &AdvancePluginCursorRequest {
            plugin_id: plugin.plugin_id,
            package_generation: request.authority.package_generation,
            activation_epoch: request.authority.activation_epoch,
            expected: request.expected_cursor,
            next: request.next_cursor,
        },
        now,
        false,
        false,
    )?;
    transaction.commit().map_err(storage_error)?;
    Ok(cursor)
}

pub(super) fn load_exact_retained_event(
    connection: &Connection,
    revision: u64,
) -> Result<CommittedEvent, RepositoryError> {
    let revision_i64 = revision_to_i64(revision)?;
    let row = connection
        .query_row(
            "SELECT revision, event_type, operation_id, event_json, occurred_at
             FROM events WHERE revision = ?1",
            [revision_i64],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                ))
            },
        )
        .optional()
        .map_err(storage_error)?
        .ok_or(RepositoryError::Conflict)?;
    let event: CommittedEvent = serde_json::from_str(&row.3).map_err(storage_error)?;
    crate::event_validation::validate_committed_event(&event)?;
    crate::transfer_ops::validate_legacy_import_tag_history(connection, &event)?;
    if row.0 != revision_i64
        || event.revision != revision
        || event.event_type.as_str() != row.1
        || event.operation_id.to_string() != row.2
        || event.occurred_at.to_string() != row.4
    {
        return Err(RepositoryError::Conflict);
    }
    Ok(event)
}

pub(super) fn verify_retained_event_source(
    connection: &Connection,
    delivery: &PluginInvocationDelivery,
) -> Result<(), RepositoryError> {
    let Some(source) = delivery.retained_event_source() else {
        return Ok(());
    };
    let event = load_exact_retained_event(connection, source.source_revision)?;
    let content_hash = plugin_committed_event_content_hash(&event)?;
    let payload_hash = plugin_retained_event_payload_hash(
        &content_hash,
        delivery.persisted_entry_id.as_str(),
        source.private_body(),
    )?;
    let current = PluginCursorPosition::from(&load_plugin_cursor(
        connection,
        &delivery.authority.plugin_id,
    )?);
    let event_epoch: String = connection
        .query_row(
            "SELECT event_epoch FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    if source.event_content_sha256 != content_hash
        || source.source_revision != event.revision
        || delivery.authority.payload_sha256 != payload_hash
        || current != source.expected_cursor
        || source.next_cursor.event_epoch != event_epoch
    {
        return Err(RepositoryError::Conflict);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::invocation::{
        commit_invocation_for_test, list_plugin_invocations, load_invocation,
        reserve_invocation_for_test, terminalize_invocation_for_test, transition_invocation_for_test,
    };
    use super::super::tests::{
        TestProfile, activate_plugin, append_invalidating_task_move,
        append_irrelevant_settings_event, create_retention_gap, grant_capabilities,
        install_fixture, install_named_fixture, install_named_fixture_with_events,
        invalidating_event_request, make_latest_event_malformed_direct, plan,
        prepare_finalize_for_plugin, prepare_finalize_request, reserve_ambiguous,
        retention_loss_request, retention_test_invocation_request, verified_skip_request,
    };
    use super::super::{
        as_i64, get_installed_plugin, list_plugin_kv, set_community_plugin_policy,
        set_plugin_desired_enabled,
    };
    use super::{
        PluginCursorRestartReceiptResponse, PluginInvalidatingEventReceiptRequest,
        PluginRetentionLossReceiptRequest, advance_cursor_for_test, finalize_plugin_resync,
        finalize_plugin_resync_with, get_plugin_cursor, list_plugin_resync_page,
        load_exact_retained_event, mark_plugin_invalidating_event, mark_plugin_retention_loss,
        open_plugin_resync_session, validate_plugin_invalidating_event_receipt,
        validate_plugin_invalidating_event_receipts, validate_plugin_retention_loss_receipt,
        validate_plugin_retention_loss_receipts, verified_skip_plugin_cursor,
    };
    use crate::package_store::PluginPackageStore;
    use crate::tx::{canonical_json, global_revision};
    use crate::{catalog_ops, task_ops};
    use jiff::Timestamp;
    use junban_app::{
        AdvancePluginCursorRequest, BeginPluginResyncRequest, CommitPluginInvocationRequest,
        EVENT_RETAIN_MAX_COUNT, FinalizePluginResyncOutcome, MarkPluginRetentionLossRequest,
        PLUGIN_RESYNC_PAGE_BYTES_MAX, PluginActiveEvent, PluginCursorPosition, PluginDeliveryMode,
        PluginEventCursor, PluginHookKind, PluginInvocationPublicOutcome, PluginInvocationState,
        PluginManifestEntry, PluginResyncEvent, PluginResyncKvCommit, PluginResyncPageRequest,
        PluginRetainedEventClassification, PluginRuntimeState, PluginSnapshotKind, ProjectDraft,
        ProjectPatch, RepositoryError, ReservePluginInvocationRequest,
        TransitionPluginInvocationRequest, classify_plugin_resync_event,
        convert_active_plugin_event, plugin_committed_event_content_hash,
        plugin_resync_request_hash,
    };
    use junban_domain::{
        EntityName, HexColor, OperationId, ProjectId, SortOrder, TagId, TagName, TaskDraft, TaskId,
        TaskTitle,
    };
    use junban_plugin_sdk::private_body_types::FinalKvChoice;
    use junban_plugin_sdk::{Capability, EventKind, PluginId, Sha256Digest};
    use rusqlite::{Connection, params};

    #[test]
    fn ordinary_cursor_cas_and_replay_are_revision_neutral() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_180, 0);
        let installed = install_fixture(&mut connection, &store, now);
        let granted = grant_capabilities(
            &mut connection,
            &installed,
            &[Capability::EventsSubscribe],
            now,
        );
        let plugin = activate_plugin(&mut connection, &store, &granted, now);
        let cursor = get_plugin_cursor(&connection, plugin.plugin_id.clone()).unwrap();
        set_community_plugin_policy(&mut connection, OperationId::new(), false, now).unwrap();
        let revision_before: i64 = connection
            .query_row(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let request = AdvancePluginCursorRequest {
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            expected: PluginCursorPosition::from(&cursor),
            next: PluginCursorPosition {
                event_epoch: cursor.event_epoch.clone(),
                revision: revision_before as u64,
                resync_required: false,
            },
        };
        let advanced = advance_cursor_for_test(&mut connection, request.clone(), now).unwrap();
        assert!(!advanced.resync_required);
        assert_eq!(
            advance_cursor_for_test(&mut connection, request.clone(), now).unwrap(),
            advanced
        );
        let mut stale_fence = request;
        stale_fence.package_generation += 1;
        assert_eq!(
            advance_cursor_for_test(&mut connection, stale_fence, now).unwrap_err(),
            RepositoryError::Conflict
        );
        assert_eq!(
            advance_cursor_for_test(
                &mut connection,
                AdvancePluginCursorRequest {
                    plugin_id: plugin.plugin_id.clone(),
                    package_generation: plugin.package_generation,
                    activation_epoch: plugin.activation_epoch,
                    expected: PluginCursorPosition {
                        event_epoch: cursor.event_epoch,
                        revision: 0,
                        resync_required: true,
                    },
                    next: PluginCursorPosition {
                        event_epoch: advanced.event_epoch.clone(),
                        revision: advanced.revision,
                        resync_required: true,
                    },
                },
                now,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );
        let revision_after: i64 = connection
            .query_row(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(revision_after, revision_before);
    }

    #[test]
    fn resync_snapshot_pages_bind_head_filter_tail_mutations_and_enforce_retention() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_181, 0);
        let installed = install_fixture(&mut connection, &store, now);
        let granted = grant_capabilities(
            &mut connection,
            &installed,
            &[
                Capability::EventsSubscribe,
                Capability::ProjectsRead,
                Capability::Storage,
                Capability::TagsRead,
                Capability::TasksRead,
            ],
            now,
        );
        set_plugin_desired_enabled(
            &mut connection,
            &store,
            OperationId::new(),
            granted.plugin_id.clone(),
            true,
            now,
        )
        .unwrap();
        let plugin = get_installed_plugin(&connection, granted.plugin_id).unwrap();

        let project_draft = |name: &str| ProjectDraft {
            name: EntityName::new(name).unwrap(),
            color: HexColor::new("#123456").unwrap(),
            icon: None,
            parent_id: None,
            favorite: false,
            archived: false,
            view: Default::default(),
            sort_order: SortOrder::default(),
        };
        let tag_draft = |name: &str| junban_app::TagDraft {
            name: TagName::new(name).unwrap(),
            color: HexColor::new("#654321").unwrap(),
        };
        let unchanged_project = ProjectId::new();
        let changed_project = ProjectId::new();
        let unchanged_tag = TagId::new();
        let changed_tag = TagId::new();
        let unchanged_task = TaskId::new();
        let changed_task = TaskId::new();
        catalog_ops::create_project(
            &mut connection,
            OperationId::new(),
            unchanged_project,
            project_draft("Unchanged project"),
            now,
        )
        .unwrap();
        catalog_ops::create_project(
            &mut connection,
            OperationId::new(),
            changed_project,
            project_draft("Changed project"),
            now,
        )
        .unwrap();
        catalog_ops::create_tag(
            &mut connection,
            OperationId::new(),
            unchanged_tag,
            tag_draft("Unchanged tag"),
            now,
        )
        .unwrap();
        catalog_ops::create_tag(
            &mut connection,
            OperationId::new(),
            changed_tag,
            tag_draft("Changed tag"),
            now,
        )
        .unwrap();
        task_ops::create_task(
            &mut connection,
            OperationId::new(),
            unchanged_task,
            TaskDraft::new(TaskTitle::new("Unchanged task").unwrap()),
            now,
        )
        .unwrap();
        task_ops::create_task(
            &mut connection,
            OperationId::new(),
            changed_task,
            TaskDraft::new(TaskTitle::new("Changed task").unwrap()),
            now,
        )
        .unwrap();

        let session = open_plugin_resync_session(
            &mut connection,
            BeginPluginResyncRequest {
                operation_id: OperationId::new(),
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
            },
            now,
        )
        .unwrap();
        catalog_ops::patch_project(
            &mut connection,
            OperationId::new(),
            changed_project,
            ProjectPatch {
                name: Some(EntityName::new("Updated project").unwrap()),
                ..ProjectPatch::default()
            },
            now,
        )
        .unwrap();
        catalog_ops::patch_tag(
            &mut connection,
            OperationId::new(),
            changed_tag,
            junban_app::TagPatch {
                name: Some(TagName::new("Updated tag").unwrap()),
                ..junban_app::TagPatch::default()
            },
            now,
        )
        .unwrap();
        task_ops::patch_task(
            &mut connection,
            OperationId::new(),
            changed_task,
            junban_app::TaskPatch {
                title: Some(TaskTitle::new("Updated task").unwrap()),
                ..junban_app::TaskPatch::default()
            },
            now,
        )
        .unwrap();

        for (kind, unchanged_id) in [
            (PluginSnapshotKind::Task, unchanged_task.to_string()),
            (PluginSnapshotKind::Project, unchanged_project.to_string()),
            (PluginSnapshotKind::Tag, unchanged_tag.to_string()),
        ] {
            let page = list_plugin_resync_page(
                &mut connection,
                PluginResyncPageRequest {
                    session: session.clone(),
                    kind,
                    after_id: None,
                },
                now,
            )
            .unwrap();
            assert!(page.exhausted);
            assert_eq!(page.items.len(), 1);
            assert_eq!(page.items[0].id(), unchanged_id);
            assert_eq!(page.next_after_id.as_deref(), Some(unchanged_id.as_str()));
            assert!(page.material_bytes <= PLUGIN_RESYNC_PAGE_BYTES_MAX);
            assert_eq!(
                page.material_bytes,
                serde_json::to_vec(&page).unwrap().len()
            );
        }

        connection
            .execute(
                "DELETE FROM events WHERE revision <= ?1",
                [as_i64(session.snapshot_revision + 1, "test revision").unwrap()],
            )
            .unwrap();
        assert_eq!(
            list_plugin_resync_page(
                &mut connection,
                PluginResyncPageRequest {
                    session,
                    kind: PluginSnapshotKind::Task,
                    after_id: None,
                },
                now,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );
    }

    #[test]
    fn invalidating_event_transitions_active_and_starting_catch_up_with_exact_replay() {
        for mode in [
            PluginDeliveryMode::Active,
            PluginDeliveryMode::StartingCatchUp,
        ] {
            let profile = TestProfile::new();
            let mut connection = profile.connection();
            let store = PluginPackageStore::open(&profile.path).unwrap();
            let now = Timestamp::constant(1_749_000_180, 0);
            let transition_now = Timestamp::constant(1_749_000_181, 0);
            let task_id = TaskId::new();
            task_ops::create_task(
                &mut connection,
                OperationId::new(),
                task_id,
                TaskDraft::new(TaskTitle::new("Invalidating baseline").unwrap()),
                now,
            )
            .unwrap();
            let installed = install_fixture(&mut connection, &store, now);
            let granted = grant_capabilities(
                &mut connection,
                &installed,
                &[Capability::EventsSubscribe],
                now,
            );
            let mut plugin = activate_plugin(&mut connection, &store, &granted, now);
            if mode == PluginDeliveryMode::StartingCatchUp {
                connection
                    .execute(
                        "UPDATE plugins SET runtime_state = 'starting' WHERE plugin_id = ?1",
                        [plugin.plugin_id.as_str()],
                    )
                    .unwrap();
                plugin = get_installed_plugin(&connection, plugin.plugin_id).unwrap();
            }
            let cursor = get_plugin_cursor(&connection, plugin.plugin_id.clone()).unwrap();
            append_invalidating_task_move(&mut connection, task_id, now);
            if mode == PluginDeliveryMode::Active {
                make_latest_event_malformed_direct(&connection, cursor.revision + 1);
            }
            let head_before = global_revision(&connection).unwrap();
            let event_count_before: i64 = connection
                .query_row("SELECT COUNT(*) FROM events", [], |row| row.get(0))
                .unwrap();
            let receipt_count_before: i64 = connection
                .query_row("SELECT COUNT(*) FROM operation_receipts", [], |row| {
                    row.get(0)
                })
                .unwrap();
            let operation_id = OperationId::new();
            let host_session_id = OperationId::new();
            let request = invalidating_event_request(
                &connection,
                &plugin,
                &cursor,
                operation_id,
                host_session_id,
                mode,
            );

            let collision_id: String = connection
                .query_row(
                    "SELECT operation_id FROM operation_receipts
                     WHERE operation_id <> ?1 ORDER BY operation_id LIMIT 1",
                    [operation_id.to_string()],
                    |row| row.get(0),
                )
                .unwrap();
            let mut collision = request.clone();
            collision.operation_id = OperationId::parse(&collision_id).unwrap();
            assert_eq!(
                mark_plugin_invalidating_event(&mut connection, collision, transition_now)
                    .unwrap_err(),
                RepositoryError::IdempotencyMismatch
            );

            let committed =
                mark_plugin_invalidating_event(&mut connection, request.clone(), transition_now)
                    .unwrap();
            assert_eq!(committed.event_epoch, cursor.event_epoch);
            assert_eq!(committed.revision, cursor.revision);
            assert!(committed.resync_required);
            assert_eq!(global_revision(&connection).unwrap(), head_before);
            assert_eq!(
                connection
                    .query_row::<i64, _, _>("SELECT COUNT(*) FROM events", [], |row| row.get(0))
                    .unwrap(),
                event_count_before
            );
            assert_eq!(
                connection
                    .query_row::<i64, _, _>("SELECT COUNT(*) FROM operation_receipts", [], |row| {
                        row.get(0)
                    },)
                    .unwrap(),
                receipt_count_before + 1
            );
            let transitioned =
                get_installed_plugin(&connection, committed.plugin_id.clone()).unwrap();
            assert_eq!(transitioned.runtime_state, PluginRuntimeState::Starting);
            assert_eq!(transitioned.activation_epoch, plugin.activation_epoch + 1);
            assert_eq!(transitioned.failure_count, 0);
            assert_eq!(transitioned.last_error_code, None);
            assert_eq!(transitioned.next_retry_at, None);
            assert_eq!(
                mark_plugin_invalidating_event(&mut connection, request.clone(), transition_now,)
                    .unwrap(),
                committed
            );

            let (receipt_request, receipt_response): (String, String) = connection
                .query_row(
                    "SELECT request_json, response_json FROM operation_receipts
                     WHERE operation_id = ?1",
                    [operation_id.to_string()],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .unwrap();
            assert!(!receipt_request.contains(&host_session_id.to_string()));
            assert!(!receipt_response.contains(&host_session_id.to_string()));
            validate_plugin_invalidating_event_receipt(
                operation_id,
                &receipt_request,
                &receipt_response,
            )
            .unwrap();

            let mut changed_hash = request.clone();
            changed_hash.event_content_sha256 = Sha256Digest::of(b"changed event");
            let mut changed_revision = request.clone();
            changed_revision.source_revision += 1;
            let mut changed_cursor = request.clone();
            changed_cursor.expected_cursor.revision -= 1;
            let mut changed_mode = request.clone();
            changed_mode.authority.mode = match mode {
                PluginDeliveryMode::Active => PluginDeliveryMode::StartingCatchUp,
                PluginDeliveryMode::StartingCatchUp => PluginDeliveryMode::Active,
                PluginDeliveryMode::StartingResync => unreachable!(),
            };
            let mut changed_session = request.clone();
            changed_session.authority.host_session_id = OperationId::new();
            let mut changed_generation = request.clone();
            changed_generation.authority.package_generation += 1;
            let mut changed_epoch = request;
            changed_epoch.authority.activation_epoch += 1;
            for changed in [changed_revision, changed_cursor] {
                assert_eq!(
                    mark_plugin_invalidating_event(&mut connection, changed, transition_now)
                        .unwrap_err(),
                    RepositoryError::Conflict
                );
            }
            for changed in [
                changed_hash,
                changed_mode,
                changed_session,
                changed_generation,
                changed_epoch,
            ] {
                assert_eq!(
                    mark_plugin_invalidating_event(&mut connection, changed, transition_now)
                        .unwrap_err(),
                    RepositoryError::IdempotencyMismatch
                );
            }
            validate_plugin_invalidating_event_receipts(&connection).unwrap();
        }
    }

    #[test]
    fn invalidating_event_carries_http_ambiguity_and_deletes_only_matching_non_http_rows() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_749_000_182, 0);
        let task_id = TaskId::new();
        task_ops::create_task(
            &mut connection,
            OperationId::new(),
            task_id,
            TaskDraft::new(TaskTitle::new("Invalidating rows").unwrap()),
            now,
        )
        .unwrap();
        let target =
            install_named_fixture(&mut connection, &store, "invalidating-target", vec![], now);
        let sibling =
            install_named_fixture(&mut connection, &store, "invalidating-sibling", vec![], now);
        let target = grant_capabilities(
            &mut connection,
            &target,
            &[Capability::EventsSubscribe, Capability::Http],
            now,
        );
        let sibling = grant_capabilities(
            &mut connection,
            &sibling,
            &[Capability::EventsSubscribe],
            now,
        );
        let sibling = activate_plugin(&mut connection, &store, &sibling, now);
        let mut target = activate_plugin(&mut connection, &store, &target, now);

        let ambiguous_operation = OperationId::new();
        let ambiguous_delivery = OperationId::new();
        reserve_ambiguous(
            &mut connection,
            retention_test_invocation_request(&target, ambiguous_operation, ambiguous_delivery),
            now,
        );
        let mut target_rows = vec![(
            ambiguous_operation,
            ambiguous_delivery,
            PluginInvocationState::AmbiguousHttp,
        )];
        for (state, state_name, error_code) in [
            (PluginInvocationState::Reserved, "reserved", None::<&str>),
            (
                PluginInvocationState::EffectCommitting,
                "effect_committing",
                None,
            ),
            (
                PluginInvocationState::DispatchingHttp,
                "dispatching_http",
                None,
            ),
        ] {
            let operation_id = OperationId::new();
            let delivery_id = OperationId::new();
            connection
                .execute(
                    "INSERT INTO plugin_invocations(
                        operation_id, plugin_id, package_generation, activation_epoch,
                        hook_kind, entry_id, request_hash, delivery_id, state, error_code,
                        created_at, updated_at, retain_until
                     )
                     SELECT ?1, plugin_id, package_generation, activation_epoch,
                            hook_kind, entry_id, request_hash, ?2, ?3, ?4,
                            created_at, updated_at, retain_until
                     FROM plugin_invocations WHERE operation_id = ?5",
                    params![
                        operation_id.to_string(),
                        delivery_id.to_string(),
                        state_name,
                        error_code,
                        ambiguous_operation.to_string(),
                    ],
                )
                .unwrap();
            target_rows.push((operation_id, delivery_id, state));
        }
        let sibling_operation = OperationId::new();
        let sibling_delivery = OperationId::new();
        reserve_invocation_for_test(
            &mut connection,
            retention_test_invocation_request(&sibling, sibling_operation, sibling_delivery),
            now,
        )
        .unwrap();
        connection
            .execute(
                "UPDATE plugins SET runtime_state = 'starting' WHERE plugin_id = ?1",
                [target.plugin_id.as_str()],
            )
            .unwrap();
        target = get_installed_plugin(&connection, target.plugin_id).unwrap();

        let cursor = get_plugin_cursor(&connection, target.plugin_id.clone()).unwrap();
        append_invalidating_task_move(&mut connection, task_id, now);
        let head_before = global_revision(&connection).unwrap();
        let event_count_before: i64 = connection
            .query_row("SELECT COUNT(*) FROM events", [], |row| row.get(0))
            .unwrap();
        let request = invalidating_event_request(
            &connection,
            &target,
            &cursor,
            OperationId::new(),
            OperationId::new(),
            PluginDeliveryMode::StartingCatchUp,
        );
        mark_plugin_invalidating_event(&mut connection, request, now).unwrap();
        let transitioned = get_installed_plugin(&connection, target.plugin_id.clone()).unwrap();
        for (operation_id, delivery_id, old_state) in target_rows {
            match old_state {
                PluginInvocationState::Reserved | PluginInvocationState::EffectCommitting => {
                    assert_eq!(
                        load_invocation(&connection, operation_id).unwrap_err(),
                        RepositoryError::NotFound
                    );
                }
                PluginInvocationState::DispatchingHttp | PluginInvocationState::AmbiguousHttp => {
                    let row = load_invocation(&connection, operation_id).unwrap();
                    assert_eq!(row.state, PluginInvocationState::AmbiguousHttp);
                    assert_eq!(row.error_code.as_deref(), Some("http_ambiguous"));
                    assert_eq!(row.delivery_operation_id, delivery_id);
                    assert_eq!(row.activation_epoch, transitioned.activation_epoch);
                }
            }
        }
        let sibling_row = load_invocation(&connection, sibling_operation).unwrap();
        assert_eq!(sibling_row.plugin_id, sibling.plugin_id);
        assert_eq!(sibling_row.activation_epoch, sibling.activation_epoch);
        assert_eq!(sibling_row.delivery_operation_id, sibling_delivery);
        assert_eq!(global_revision(&connection).unwrap(), head_before);
        assert_eq!(
            connection
                .query_row::<i64, _, _>("SELECT COUNT(*) FROM events", [], |row| row.get(0))
                .unwrap(),
            event_count_before
        );
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
    }

    #[test]
    fn invalidating_event_receipt_corruption_fails_open_backup_and_restore_preflight() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_749_000_183, 0);
        let task_id = TaskId::new();
        task_ops::create_task(
            &mut connection,
            OperationId::new(),
            task_id,
            TaskDraft::new(TaskTitle::new("Invalidating receipt").unwrap()),
            now,
        )
        .unwrap();
        let installed = install_fixture(&mut connection, &store, now);
        let granted = grant_capabilities(
            &mut connection,
            &installed,
            &[Capability::EventsSubscribe],
            now,
        );
        let active = activate_plugin(&mut connection, &store, &granted, now);
        connection
            .execute(
                "UPDATE plugins SET runtime_state = 'starting' WHERE plugin_id = ?1",
                [active.plugin_id.as_str()],
            )
            .unwrap();
        let plugin = get_installed_plugin(&connection, active.plugin_id).unwrap();
        let cursor = get_plugin_cursor(&connection, plugin.plugin_id.clone()).unwrap();
        append_invalidating_task_move(&mut connection, task_id, now);
        let operation_id = OperationId::new();
        let request = invalidating_event_request(
            &connection,
            &plugin,
            &cursor,
            operation_id,
            OperationId::new(),
            PluginDeliveryMode::StartingCatchUp,
        );
        mark_plugin_invalidating_event(&mut connection, request, now).unwrap();
        let (canonical_request, canonical_response): (String, String) = connection
            .query_row(
                "SELECT request_json, response_json FROM operation_receipts
                 WHERE operation_id = ?1",
                [operation_id.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        let replace_receipt = |connection: &Connection, request_json: &str, response_json: &str| {
            connection
                .execute(
                    "UPDATE operation_receipts
                     SET request_json = ?2, response_json = ?3 WHERE operation_id = ?1",
                    params![operation_id.to_string(), request_json, response_json],
                )
                .unwrap();
        };

        let mut request_corruption: PluginInvalidatingEventReceiptRequest =
            serde_json::from_str(&canonical_request).unwrap();
        request_corruption.host_session_sha256 = Sha256Digest::of(b"wrong session digest");
        let request_corruption = canonical_json(&request_corruption).unwrap();
        replace_receipt(&connection, &request_corruption, &canonical_response);
        assert!(validate_plugin_invalidating_event_receipts(&connection).is_err());
        assert!(crate::backup_ops::create_backup(&connection, &profile.path).is_err());
        drop(connection);
        drop(store);
        assert!(crate::ProfileOwner::open(&profile.path).is_err());

        let repair = Connection::open(profile.path.join(crate::DATABASE_FILE)).unwrap();
        replace_receipt(&repair, &canonical_request, &canonical_response);
        drop(repair);
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let mut response_corruption: PluginCursorRestartReceiptResponse =
            serde_json::from_str(&canonical_response).unwrap();
        response_corruption.post_transition.activation_epoch += 1;
        let response_corruption = canonical_json(&response_corruption).unwrap();
        replace_receipt(&connection, &canonical_request, &response_corruption);
        assert!(validate_plugin_invalidating_event_receipts(&connection).is_err());
        replace_receipt(&connection, &canonical_request, &canonical_response);

        let backup = crate::backup_ops::create_backup(&connection, &profile.path).unwrap();
        let corrupt_candidate = crate::backup_ops::prepare_restore(&profile.path, backup).unwrap();
        {
            let candidate = Connection::open(corrupt_candidate.path()).unwrap();
            replace_receipt(&candidate, &request_corruption, &canonical_response);
        }
        assert!(
            crate::backup_ops::restore_backup(&mut connection, &profile.path, corrupt_candidate)
                .is_err()
        );
        validate_plugin_invalidating_event_receipts(&connection).unwrap();

        let backup = crate::backup_ops::create_backup(&connection, &profile.path).unwrap();
        let candidate = crate::backup_ops::prepare_restore(&profile.path, backup).unwrap();
        crate::backup_ops::restore_backup(&mut connection, &profile.path, candidate).unwrap();
        validate_plugin_invalidating_event_receipts(&connection).unwrap();
        drop(connection);
        drop(store);
        let owner = crate::ProfileOwner::open(&profile.path).unwrap();
        drop(owner);
    }

    #[test]
    fn invalidating_event_rejects_represented_irrelevant_and_stale_authority() {
        enum EventCase {
            Represented,
            Irrelevant,
        }
        for event_case in [EventCase::Represented, EventCase::Irrelevant] {
            let profile = TestProfile::new();
            let mut connection = profile.connection();
            let store = PluginPackageStore::open(&profile.path).unwrap();
            let now = Timestamp::constant(1_749_000_182, 0);
            let installed = install_fixture(&mut connection, &store, now);
            let granted = grant_capabilities(
                &mut connection,
                &installed,
                &[Capability::EventsSubscribe],
                now,
            );
            let active = activate_plugin(&mut connection, &store, &granted, now);
            connection
                .execute(
                    "UPDATE plugins SET runtime_state = 'starting' WHERE plugin_id = ?1",
                    [active.plugin_id.as_str()],
                )
                .unwrap();
            let plugin = get_installed_plugin(&connection, active.plugin_id).unwrap();
            let cursor = get_plugin_cursor(&connection, plugin.plugin_id.clone()).unwrap();
            match event_case {
                EventCase::Represented => {
                    task_ops::create_task(
                        &mut connection,
                        OperationId::new(),
                        TaskId::new(),
                        TaskDraft::new(TaskTitle::new("Represented event").unwrap()),
                        now,
                    )
                    .unwrap();
                }
                EventCase::Irrelevant => {
                    append_irrelevant_settings_event(&mut connection, now, "#112233");
                }
            }
            let base = invalidating_event_request(
                &connection,
                &plugin,
                &cursor,
                OperationId::new(),
                OperationId::new(),
                PluginDeliveryMode::StartingCatchUp,
            );
            assert_eq!(
                mark_plugin_invalidating_event(&mut connection, base.clone(), now).unwrap_err(),
                RepositoryError::Conflict
            );
            let mut stale_hash = base.clone();
            stale_hash.operation_id = OperationId::new();
            stale_hash.event_content_sha256 = Sha256Digest::of(b"stale");
            let mut stale_generation = base.clone();
            stale_generation.operation_id = OperationId::new();
            stale_generation.authority.package_generation += 1;
            let mut stale_epoch = base.clone();
            stale_epoch.operation_id = OperationId::new();
            stale_epoch.authority.activation_epoch += 1;
            let mut stale_cursor = base.clone();
            stale_cursor.operation_id = OperationId::new();
            stale_cursor.expected_cursor.event_epoch = OperationId::new().to_string();
            let mut stale_mode = base;
            stale_mode.operation_id = OperationId::new();
            stale_mode.authority.mode = PluginDeliveryMode::Active;
            for stale in [
                stale_hash,
                stale_generation,
                stale_epoch,
                stale_cursor,
                stale_mode,
            ] {
                assert_eq!(
                    mark_plugin_invalidating_event(&mut connection, stale, now).unwrap_err(),
                    RepositoryError::Conflict
                );
            }
        }
    }

    #[test]
    fn retention_loss_authority_transitions_active_and_starting_catch_up_with_exact_replay() {
        for mode in [
            PluginDeliveryMode::Active,
            PluginDeliveryMode::StartingCatchUp,
        ] {
            let profile = TestProfile::new();
            let mut connection = profile.connection();
            let store = PluginPackageStore::open(&profile.path).unwrap();
            let now = Timestamp::constant(1_750_000_180, 0);
            let transition_now = Timestamp::constant(1_750_000_181, 0);
            let installed = install_fixture(&mut connection, &store, now);
            let granted = grant_capabilities(
                &mut connection,
                &installed,
                &[Capability::EventsSubscribe],
                now,
            );
            let mut plugin = activate_plugin(&mut connection, &store, &granted, now);
            if mode == PluginDeliveryMode::StartingCatchUp {
                connection
                    .execute(
                        "UPDATE plugins
                         SET runtime_state = 'starting', failure_count = 2,
                             last_error_code = 'timeout'
                         WHERE plugin_id = ?1",
                        [plugin.plugin_id.as_str()],
                    )
                    .unwrap();
                plugin = get_installed_plugin(&connection, plugin.plugin_id).unwrap();
            }
            let cursor = get_plugin_cursor(&connection, plugin.plugin_id.clone()).unwrap();
            create_retention_gap(&mut connection, &cursor, now);
            let head_before = global_revision(&connection).unwrap();
            let receipt_count_before: i64 = connection
                .query_row("SELECT COUNT(*) FROM operation_receipts", [], |row| {
                    row.get(0)
                })
                .unwrap();
            let operation_id = OperationId::new();
            let host_session_id = OperationId::new();
            let request =
                retention_loss_request(&plugin, &cursor, operation_id, host_session_id, mode);

            let collision_id = connection
                .query_row::<String, _, _>(
                    "SELECT operation_id FROM operation_receipts
                     WHERE operation_id <> ?1 ORDER BY operation_id LIMIT 1",
                    [operation_id.to_string()],
                    |row| row.get(0),
                )
                .unwrap();
            let mut collision = request.clone();
            collision.operation_id = OperationId::parse(&collision_id).unwrap();
            assert_eq!(
                mark_plugin_retention_loss(&mut connection, collision, transition_now).unwrap_err(),
                RepositoryError::IdempotencyMismatch
            );

            let committed =
                mark_plugin_retention_loss(&mut connection, request.clone(), transition_now)
                    .unwrap();
            assert_eq!(committed.plugin_id, plugin.plugin_id);
            assert_eq!(committed.event_epoch, cursor.event_epoch);
            assert_eq!(committed.revision, cursor.revision);
            assert!(committed.resync_required);
            assert_eq!(global_revision(&connection).unwrap(), head_before);
            assert_eq!(
                connection
                    .query_row::<i64, _, _>("SELECT COUNT(*) FROM operation_receipts", [], |row| {
                        row.get(0)
                    },)
                    .unwrap(),
                receipt_count_before + 1
            );
            let transitioned =
                get_installed_plugin(&connection, committed.plugin_id.clone()).unwrap();
            assert!(transitioned.desired_enabled);
            assert_eq!(transitioned.runtime_state, PluginRuntimeState::Starting);
            assert_eq!(transitioned.package_generation, plugin.package_generation);
            assert_eq!(transitioned.activation_epoch, plugin.activation_epoch + 1);
            assert_eq!(transitioned.failure_count, 0);
            assert_eq!(transitioned.last_error_code, None);
            assert_eq!(transitioned.next_retry_at, None);
            assert_eq!(
                mark_plugin_retention_loss(&mut connection, request.clone(), transition_now,)
                    .unwrap(),
                committed
            );

            let (receipt_request, receipt_response): (String, String) = connection
                .query_row(
                    "SELECT request_json, response_json FROM operation_receipts
                     WHERE operation_id = ?1",
                    [operation_id.to_string()],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .unwrap();
            assert!(!receipt_request.contains(&host_session_id.to_string()));
            assert!(!receipt_response.contains(&host_session_id.to_string()));
            validate_plugin_retention_loss_receipt(
                operation_id,
                &receipt_request,
                &receipt_response,
            )
            .unwrap();

            let mut changed_session = request.clone();
            changed_session.authority.host_session_id = OperationId::new();
            let mut changed_mode = request.clone();
            changed_mode.authority.mode = match mode {
                PluginDeliveryMode::Active => PluginDeliveryMode::StartingCatchUp,
                PluginDeliveryMode::StartingCatchUp => PluginDeliveryMode::Active,
                PluginDeliveryMode::StartingResync => unreachable!(),
            };
            let mut changed_cursor = request.clone();
            changed_cursor.expected_cursor.revision -= 1;
            let mut changed_authority = request.clone();
            changed_authority.authority.package_generation += 1;
            for changed in [
                changed_session,
                changed_mode,
                changed_cursor,
                changed_authority,
            ] {
                assert_eq!(
                    mark_plugin_retention_loss(&mut connection, changed, transition_now)
                        .unwrap_err(),
                    RepositoryError::IdempotencyMismatch
                );
            }
            crate::plugin_validation::validate_plugin_authority(&connection).unwrap();

            drop(connection);
            drop(store);
            let owner = crate::ProfileOwner::open(&profile.path).unwrap();
            drop(owner);
        }
    }

    #[test]
    fn retention_loss_authority_rejects_no_gap_and_every_stale_sqlite_identity() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_182, 0);
        let transition_now = Timestamp::constant(1_800_000_183, 0);
        let installed = install_fixture(&mut connection, &store, now);
        let granted = grant_capabilities(
            &mut connection,
            &installed,
            &[Capability::EventsSubscribe],
            now,
        );
        let plugin = activate_plugin(&mut connection, &store, &granted, now);
        let cursor = get_plugin_cursor(&connection, plugin.plugin_id.clone()).unwrap();
        let request = retention_loss_request(
            &plugin,
            &cursor,
            OperationId::new(),
            OperationId::new(),
            PluginDeliveryMode::Active,
        );
        assert_eq!(
            mark_plugin_retention_loss(&mut connection, request, transition_now).unwrap_err(),
            RepositoryError::Conflict
        );

        create_retention_gap(&mut connection, &cursor, now);
        let base = retention_loss_request(
            &plugin,
            &cursor,
            OperationId::new(),
            OperationId::new(),
            PluginDeliveryMode::Active,
        );
        let mut wrong_generation = base.clone();
        wrong_generation.operation_id = OperationId::new();
        wrong_generation.authority.package_generation += 1;
        let mut wrong_epoch = base.clone();
        wrong_epoch.operation_id = OperationId::new();
        wrong_epoch.authority.activation_epoch += 1;
        let mut wrong_revision = base.clone();
        wrong_revision.operation_id = OperationId::new();
        wrong_revision.expected_cursor.revision -= 1;
        let mut wrong_event_epoch = base.clone();
        wrong_event_epoch.operation_id = OperationId::new();
        wrong_event_epoch.expected_cursor.event_epoch = OperationId::new().to_string();
        let mut wrong_mode = base.clone();
        wrong_mode.operation_id = OperationId::new();
        wrong_mode.authority.mode = PluginDeliveryMode::StartingCatchUp;
        let mut already_resyncing = base.clone();
        already_resyncing.operation_id = OperationId::new();
        already_resyncing.expected_cursor.resync_required = true;
        for stale in [
            wrong_generation,
            wrong_epoch,
            wrong_revision,
            wrong_event_epoch,
            wrong_mode,
            already_resyncing,
        ] {
            assert_eq!(
                mark_plugin_retention_loss(&mut connection, stale, transition_now).unwrap_err(),
                RepositoryError::Conflict
            );
        }

        connection
            .execute(
                "UPDATE plugins SET activation_epoch = ?2 WHERE plugin_id = ?1",
                params![plugin.plugin_id.as_str(), i64::MAX],
            )
            .unwrap();
        let overflow_plugin = get_installed_plugin(&connection, plugin.plugin_id.clone()).unwrap();
        let overflow = retention_loss_request(
            &overflow_plugin,
            &cursor,
            OperationId::new(),
            OperationId::new(),
            PluginDeliveryMode::Active,
        );
        assert_eq!(
            mark_plugin_retention_loss(&mut connection, overflow, transition_now).unwrap_err(),
            RepositoryError::Conflict
        );
        connection
            .execute(
                "UPDATE plugins SET activation_epoch = ?2 WHERE plugin_id = ?1",
                params![
                    plugin.plugin_id.as_str(),
                    as_i64(plugin.activation_epoch, "activation epoch").unwrap()
                ],
            )
            .unwrap();

        let committed =
            mark_plugin_retention_loss(&mut connection, base.clone(), transition_now).unwrap();
        let mut stale_after_transition = base.clone();
        stale_after_transition.operation_id = OperationId::new();
        assert_eq!(
            mark_plugin_retention_loss(&mut connection, stale_after_transition, transition_now,)
                .unwrap_err(),
            RepositoryError::Conflict
        );
        let transitioned = get_installed_plugin(&connection, committed.plugin_id.clone()).unwrap();
        set_plugin_desired_enabled(
            &mut connection,
            &store,
            OperationId::new(),
            transitioned.plugin_id,
            false,
            Timestamp::constant(1_800_000_184, 0),
        )
        .unwrap();
        assert_eq!(
            mark_plugin_retention_loss(&mut connection, base, transition_now).unwrap_err(),
            RepositoryError::Conflict
        );
        validate_plugin_retention_loss_receipts(&connection).unwrap();
    }

    #[test]
    fn retention_loss_carries_only_matching_http_ambiguity_identity_into_the_new_epoch() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_185, 0);
        let transition_now = Timestamp::constant(1_800_000_186, 0);
        let target =
            install_named_fixture(&mut connection, &store, "retention-target", vec![], now);
        let sibling =
            install_named_fixture(&mut connection, &store, "retention-sibling", vec![], now);
        let target = grant_capabilities(
            &mut connection,
            &target,
            &[Capability::EventsSubscribe, Capability::Http],
            now,
        );
        let sibling = grant_capabilities(
            &mut connection,
            &sibling,
            &[Capability::EventsSubscribe, Capability::Http],
            now,
        );
        let target = activate_plugin(&mut connection, &store, &target, now);
        let sibling = activate_plugin(&mut connection, &store, &sibling, now);

        let already_ambiguous_operation = OperationId::new();
        let already_ambiguous_delivery = OperationId::new();
        reserve_ambiguous(
            &mut connection,
            retention_test_invocation_request(
                &target,
                already_ambiguous_operation,
                already_ambiguous_delivery,
            ),
            now,
        );
        let dispatching_operation = OperationId::new();
        let dispatching_delivery = OperationId::new();
        reserve_invocation_for_test(
            &mut connection,
            retention_test_invocation_request(&target, dispatching_operation, dispatching_delivery),
            now,
        )
        .unwrap();
        transition_invocation_for_test(
            &mut connection,
            TransitionPluginInvocationRequest {
                operation_id: dispatching_operation,
                plugin_id: target.plugin_id.clone(),
                package_generation: target.package_generation,
                activation_epoch: target.activation_epoch,
                expected_state: PluginInvocationState::Reserved,
                next_state: PluginInvocationState::DispatchingHttp,
            },
            now,
        )
        .unwrap();
        let sibling_operation = OperationId::new();
        let sibling_delivery = OperationId::new();
        reserve_ambiguous(
            &mut connection,
            retention_test_invocation_request(&sibling, sibling_operation, sibling_delivery),
            now,
        );

        let other_generation_operation = OperationId::new();
        let other_generation_delivery = OperationId::new();
        connection
            .execute_batch("PRAGMA foreign_keys = OFF")
            .unwrap();
        connection
            .execute(
                "INSERT INTO plugin_invocations(
                    operation_id, plugin_id, package_generation, activation_epoch,
                    hook_kind, entry_id, request_hash, delivery_id, state, error_code,
                    created_at, updated_at, retain_until
                 )
                 SELECT ?1, plugin_id, package_generation + 1, activation_epoch,
                        hook_kind, entry_id, request_hash, ?2, state, error_code,
                        created_at, updated_at, retain_until
                 FROM plugin_invocations WHERE operation_id = ?3",
                params![
                    other_generation_operation.to_string(),
                    other_generation_delivery.to_string(),
                    already_ambiguous_operation.to_string(),
                ],
            )
            .unwrap();
        connection
            .execute_batch("PRAGMA foreign_keys = ON")
            .unwrap();

        let cursor = get_plugin_cursor(&connection, target.plugin_id.clone()).unwrap();
        create_retention_gap(&mut connection, &cursor, now);
        let request = retention_loss_request(
            &target,
            &cursor,
            OperationId::new(),
            OperationId::new(),
            PluginDeliveryMode::Active,
        );
        mark_plugin_retention_loss(&mut connection, request, transition_now).unwrap();
        let transitioned = get_installed_plugin(&connection, target.plugin_id.clone()).unwrap();
        for (operation_id, delivery_id) in [
            (already_ambiguous_operation, already_ambiguous_delivery),
            (dispatching_operation, dispatching_delivery),
        ] {
            let invocation = load_invocation(&connection, operation_id).unwrap();
            assert_eq!(invocation.state, PluginInvocationState::AmbiguousHttp);
            assert_eq!(invocation.error_code.as_deref(), Some("http_ambiguous"));
            assert_eq!(invocation.activation_epoch, transitioned.activation_epoch);
            assert_eq!(invocation.delivery_operation_id, delivery_id);
        }
        let untouched_sibling = load_invocation(&connection, sibling_operation).unwrap();
        assert_eq!(untouched_sibling.plugin_id, sibling.plugin_id);
        assert_eq!(untouched_sibling.activation_epoch, sibling.activation_epoch);
        assert_eq!(untouched_sibling.delivery_operation_id, sibling_delivery);
        let untouched_generation =
            load_invocation(&connection, other_generation_operation).unwrap();
        assert_eq!(
            untouched_generation.package_generation,
            target.package_generation + 1
        );
        assert_eq!(
            untouched_generation.activation_epoch,
            target.activation_epoch
        );
        assert_eq!(
            untouched_generation.delivery_operation_id,
            other_generation_delivery
        );

        connection
            .execute(
                "DELETE FROM plugin_invocations WHERE operation_id = ?1",
                [other_generation_operation.to_string()],
            )
            .unwrap();
        connection
            .execute_batch("PRAGMA foreign_keys = ON")
            .unwrap();
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
    }

    #[test]
    fn retention_loss_deletes_only_matching_reserved_or_effect_committing_rows() {
        for target_state in [
            PluginInvocationState::Reserved,
            PluginInvocationState::EffectCommitting,
        ] {
            let profile = TestProfile::new();
            let mut connection = profile.connection();
            let store = PluginPackageStore::open(&profile.path).unwrap();
            let now = Timestamp::constant(1_800_000_187, 0);
            let transition_now = Timestamp::constant(1_800_000_188, 0);
            let target =
                install_named_fixture(&mut connection, &store, "deletion-target", vec![], now);
            let sibling =
                install_named_fixture(&mut connection, &store, "deletion-sibling", vec![], now);
            let target = grant_capabilities(
                &mut connection,
                &target,
                &[Capability::EventsSubscribe],
                now,
            );
            let sibling = grant_capabilities(
                &mut connection,
                &sibling,
                &[Capability::EventsSubscribe],
                now,
            );
            let target = activate_plugin(&mut connection, &store, &target, now);
            let sibling = activate_plugin(&mut connection, &store, &sibling, now);
            let target_operation = OperationId::new();
            let target_delivery = OperationId::new();
            reserve_invocation_for_test(
                &mut connection,
                retention_test_invocation_request(&target, target_operation, target_delivery),
                now,
            )
            .unwrap();
            if target_state == PluginInvocationState::EffectCommitting {
                transition_invocation_for_test(
                    &mut connection,
                    TransitionPluginInvocationRequest {
                        operation_id: target_operation,
                        plugin_id: target.plugin_id.clone(),
                        package_generation: target.package_generation,
                        activation_epoch: target.activation_epoch,
                        expected_state: PluginInvocationState::Reserved,
                        next_state: PluginInvocationState::EffectCommitting,
                    },
                    now,
                )
                .unwrap();
            }
            let sibling_operation = OperationId::new();
            let sibling_delivery = OperationId::new();
            reserve_invocation_for_test(
                &mut connection,
                retention_test_invocation_request(&sibling, sibling_operation, sibling_delivery),
                now,
            )
            .unwrap();
            if target_state == PluginInvocationState::Reserved {
                transition_invocation_for_test(
                    &mut connection,
                    TransitionPluginInvocationRequest {
                        operation_id: sibling_operation,
                        plugin_id: sibling.plugin_id.clone(),
                        package_generation: sibling.package_generation,
                        activation_epoch: sibling.activation_epoch,
                        expected_state: PluginInvocationState::Reserved,
                        next_state: PluginInvocationState::EffectCommitting,
                    },
                    now,
                )
                .unwrap();
            }

            let cursor = get_plugin_cursor(&connection, target.plugin_id.clone()).unwrap();
            create_retention_gap(&mut connection, &cursor, now);
            let request = retention_loss_request(
                &target,
                &cursor,
                OperationId::new(),
                OperationId::new(),
                PluginDeliveryMode::Active,
            );
            let committed =
                mark_plugin_retention_loss(&mut connection, request.clone(), transition_now)
                    .unwrap();
            assert_eq!(
                load_invocation(&connection, target_operation).unwrap_err(),
                RepositoryError::NotFound
            );
            let untouched = load_invocation(&connection, sibling_operation).unwrap();
            assert_eq!(untouched.plugin_id, sibling.plugin_id);
            assert_eq!(untouched.activation_epoch, sibling.activation_epoch);
            assert_eq!(untouched.delivery_operation_id, sibling_delivery);
            assert_eq!(
                mark_plugin_retention_loss(&mut connection, request, transition_now).unwrap(),
                committed
            );
            crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
        }
    }

    #[test]
    fn retention_loss_receipts_reject_corruption_and_survive_reopen_backup_and_restore() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_750_000_189, 0);
        let transition_now = Timestamp::constant(1_750_000_190, 0);
        let installed = install_fixture(&mut connection, &store, now);
        let granted = grant_capabilities(
            &mut connection,
            &installed,
            &[Capability::EventsSubscribe],
            now,
        );
        let plugin = activate_plugin(&mut connection, &store, &granted, now);
        let cursor = get_plugin_cursor(&connection, plugin.plugin_id.clone()).unwrap();
        create_retention_gap(&mut connection, &cursor, now);
        let operation_id = OperationId::new();
        let request = retention_loss_request(
            &plugin,
            &cursor,
            operation_id,
            OperationId::new(),
            PluginDeliveryMode::Active,
        );
        mark_plugin_retention_loss(&mut connection, request, transition_now).unwrap();
        let (canonical_request, canonical_response): (String, String) = connection
            .query_row(
                "SELECT request_json, response_json FROM operation_receipts
                 WHERE operation_id = ?1",
                [operation_id.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        let replace_receipt = |connection: &Connection, request_json: &str, response_json: &str| {
            connection
                .execute(
                    "UPDATE operation_receipts
                         SET request_json = ?2, response_json = ?3
                         WHERE operation_id = ?1",
                    params![operation_id.to_string(), request_json, response_json],
                )
                .unwrap();
        };

        for (request_json, response_json) in [
            ("{".to_owned(), canonical_response.clone()),
            (format!(" {canonical_request}"), canonical_response.clone()),
            (canonical_request.clone(), "{".to_owned()),
            (canonical_request.clone(), format!(" {canonical_response}")),
        ] {
            replace_receipt(&connection, &request_json, &response_json);
            assert!(validate_plugin_retention_loss_receipts(&connection).is_err());
            replace_receipt(&connection, &canonical_request, &canonical_response);
        }

        let mut digest_corruption: PluginRetentionLossReceiptRequest =
            serde_json::from_str(&canonical_request).unwrap();
        digest_corruption.request_sha256 = Sha256Digest::of(b"corrupted request digest");
        let digest_corruption = canonical_json(&digest_corruption).unwrap();
        replace_receipt(&connection, &digest_corruption, &canonical_response);
        assert!(validate_plugin_retention_loss_receipts(&connection).is_err());
        assert!(crate::backup_ops::create_backup(&connection, &profile.path).is_err());
        drop(connection);
        drop(store);
        assert!(crate::ProfileOwner::open(&profile.path).is_err());
        let repair = Connection::open(profile.path.join(crate::DATABASE_FILE)).unwrap();
        replace_receipt(&repair, &canonical_request, &canonical_response);
        drop(repair);
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();

        let mut response_corruption: PluginCursorRestartReceiptResponse =
            serde_json::from_str(&canonical_response).unwrap();
        response_corruption.post_transition.activation_epoch += 1;
        let response_corruption = canonical_json(&response_corruption).unwrap();
        replace_receipt(&connection, &canonical_request, &response_corruption);
        assert!(validate_plugin_retention_loss_receipts(&connection).is_err());
        replace_receipt(&connection, &canonical_request, &canonical_response);
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();

        let backup = crate::backup_ops::create_backup(&connection, &profile.path).unwrap();
        let corrupt_candidate = crate::backup_ops::prepare_restore(&profile.path, backup).unwrap();
        {
            let candidate_connection = Connection::open(corrupt_candidate.path()).unwrap();
            candidate_connection
                .execute(
                    "UPDATE operation_receipts SET request_json = ?2
                     WHERE operation_id = ?1",
                    params![operation_id.to_string(), digest_corruption],
                )
                .unwrap();
        }
        assert!(
            crate::backup_ops::restore_backup(&mut connection, &profile.path, corrupt_candidate,)
                .is_err()
        );
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();

        let backup = crate::backup_ops::create_backup(&connection, &profile.path).unwrap();
        let candidate = crate::backup_ops::prepare_restore(&profile.path, backup).unwrap();
        crate::backup_ops::restore_backup(&mut connection, &profile.path, candidate).unwrap();
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
        crate::backup_ops::create_backup(&connection, &profile.path).unwrap();

        drop(connection);
        drop(store);
        let owner = crate::ProfileOwner::open(&profile.path).unwrap();
        drop(owner);
    }

    #[test]
    fn retention_loss_same_operation_race_commits_one_epoch_and_replays_one_response() {
        let profile = TestProfile::new();
        let mut setup = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_191, 0);
        let transition_now = Timestamp::constant(1_800_000_192, 0);
        let installed = install_fixture(&mut setup, &store, now);
        let granted =
            grant_capabilities(&mut setup, &installed, &[Capability::EventsSubscribe], now);
        let plugin = activate_plugin(&mut setup, &store, &granted, now);
        let cursor = get_plugin_cursor(&setup, plugin.plugin_id.clone()).unwrap();
        create_retention_gap(&mut setup, &cursor, now);
        let head = global_revision(&setup).unwrap();
        let operation_id = OperationId::new();
        let request = retention_loss_request(
            &plugin,
            &cursor,
            operation_id,
            OperationId::new(),
            PluginDeliveryMode::Active,
        );
        drop(setup);
        drop(store);

        let first_connection = profile.connection();
        let second_connection = profile.connection();
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(3));
        let run = |mut connection: Connection,
                   request: MarkPluginRetentionLossRequest,
                   barrier: std::sync::Arc<std::sync::Barrier>| {
            std::thread::spawn(move || {
                barrier.wait();
                mark_plugin_retention_loss(&mut connection, request, transition_now)
            })
        };
        let first = run(first_connection, request.clone(), barrier.clone());
        let second = run(second_connection, request, barrier.clone());
        barrier.wait();
        let first = first.join().unwrap().unwrap();
        let second = second.join().unwrap().unwrap();
        assert_eq!(first, second);

        let connection = profile.connection();
        let transitioned = get_installed_plugin(&connection, plugin.plugin_id).unwrap();
        assert_eq!(transitioned.activation_epoch, plugin.activation_epoch + 1);
        assert_eq!(global_revision(&connection).unwrap(), head);
        assert_eq!(
            connection
                .query_row::<i64, _, _>(
                    "SELECT COUNT(*) FROM operation_receipts WHERE operation_id = ?1",
                    [operation_id.to_string()],
                    |row| row.get(0),
                )
                .unwrap(),
            1
        );
    }

    #[test]
    fn ordinary_cursor_loss_requires_resync_without_disabling_the_plugin() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_182, 0);
        let installed = install_fixture(&mut connection, &store, now);
        let granted = grant_capabilities(
            &mut connection,
            &installed,
            &[Capability::EventsSubscribe, Capability::Http],
            now,
        );
        let plugin = activate_plugin(&mut connection, &store, &granted, now);
        let cursor = get_plugin_cursor(&connection, plugin.plugin_id.clone()).unwrap();
        let http_operation = OperationId::new();
        let delivery_operation = OperationId::new();
        reserve_invocation_for_test(
            &mut connection,
            ReservePluginInvocationRequest {
                operation_id: http_operation,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                hook_kind: PluginHookKind::HandleEvent,
                entry: PluginManifestEntry::Event {
                    event_id: PluginId::parse("task-created").unwrap(),
                },
                request_sha256: Sha256Digest::of(b"retention-loss-http"),
                delivery_operation_id: delivery_operation,
                resync_session: None,
            },
            now,
        )
        .unwrap();
        transition_invocation_for_test(
            &mut connection,
            TransitionPluginInvocationRequest {
                operation_id: http_operation,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                expected_state: PluginInvocationState::Reserved,
                next_state: PluginInvocationState::DispatchingHttp,
            },
            now,
        )
        .unwrap();
        transition_invocation_for_test(
            &mut connection,
            TransitionPluginInvocationRequest {
                operation_id: http_operation,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                expected_state: PluginInvocationState::DispatchingHttp,
                next_state: PluginInvocationState::AmbiguousHttp,
            },
            now,
        )
        .unwrap();
        set_community_plugin_policy(&mut connection, OperationId::new(), false, now).unwrap();
        set_community_plugin_policy(&mut connection, OperationId::new(), true, now).unwrap();
        let head: u64 = connection
            .query_row::<i64, _, _>(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap() as u64;
        connection
            .execute(
                "DELETE FROM events WHERE revision < ?1",
                [as_i64(head, "test head").unwrap()],
            )
            .unwrap();
        let request = AdvancePluginCursorRequest {
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            expected: PluginCursorPosition::from(&cursor),
            next: PluginCursorPosition {
                event_epoch: cursor.event_epoch.clone(),
                revision: head,
                resync_required: false,
            },
        };
        let resync = advance_cursor_for_test(&mut connection, request.clone(), now).unwrap();
        assert_eq!(
            advance_cursor_for_test(&mut connection, request, now).unwrap(),
            resync
        );
        assert!(resync.resync_required);
        assert_eq!(resync.revision, cursor.revision);
        let resyncing = get_installed_plugin(&connection, plugin.plugin_id).unwrap();
        assert_eq!(resyncing.runtime_state, PluginRuntimeState::Starting);
        assert!(resyncing.desired_enabled);
        assert_eq!(resyncing.activation_epoch, plugin.activation_epoch + 1);
        let ambiguous = load_invocation(&connection, http_operation).unwrap();
        assert_eq!(ambiguous.state, PluginInvocationState::AmbiguousHttp);
        assert_eq!(ambiguous.activation_epoch, resyncing.activation_epoch);
        assert_eq!(ambiguous.delivery_operation_id, delivery_operation);
        let ordinary = ReservePluginInvocationRequest {
            operation_id: OperationId::new(),
            plugin_id: resyncing.plugin_id.clone(),
            package_generation: resyncing.package_generation,
            activation_epoch: resyncing.activation_epoch,
            hook_kind: PluginHookKind::HandleEvent,
            entry: PluginManifestEntry::Event {
                event_id: PluginId::parse("task-created").unwrap(),
            },
            request_sha256: Sha256Digest::of(b"retained-event"),
            delivery_operation_id: OperationId::new(),
            resync_session: None,
        };
        assert_eq!(
            reserve_invocation_for_test(&mut connection, ordinary, now).unwrap_err(),
            RepositoryError::Conflict
        );
        let resync_operation_id = OperationId::new();
        let session = open_plugin_resync_session(
            &mut connection,
            BeginPluginResyncRequest {
                operation_id: resync_operation_id,
                plugin_id: resyncing.plugin_id.clone(),
                package_generation: resyncing.package_generation,
                activation_epoch: resyncing.activation_epoch,
            },
            now,
        )
        .unwrap();
        let resync_invocation = reserve_invocation_for_test(
            &mut connection,
            ReservePluginInvocationRequest {
                operation_id: resync_operation_id,
                plugin_id: resyncing.plugin_id,
                package_generation: resyncing.package_generation,
                activation_epoch: resyncing.activation_epoch,
                hook_kind: PluginHookKind::Resync,
                entry: PluginManifestEntry::Resync,
                request_sha256: plugin_resync_request_hash(&session),
                delivery_operation_id: OperationId::new(),
                resync_session: Some(session.clone()),
            },
            now,
        )
        .unwrap();
        let invocation = resync_invocation.invocation().unwrap().clone();
        transition_invocation_for_test(
            &mut connection,
            TransitionPluginInvocationRequest {
                operation_id: invocation.operation_id,
                plugin_id: invocation.plugin_id.clone(),
                package_generation: invocation.package_generation,
                activation_epoch: invocation.activation_epoch,
                expected_state: PluginInvocationState::Reserved,
                next_state: PluginInvocationState::EffectCommitting,
            },
            now,
        )
        .unwrap();
        commit_invocation_for_test(
            &mut connection,
            plan(CommitPluginInvocationRequest {
                invocation_operation_id: invocation.operation_id,
                plugin_id: invocation.plugin_id.clone(),
                package_generation: invocation.package_generation,
                activation_epoch: invocation.activation_epoch,
                outcome: PluginInvocationPublicOutcome::Completed,
                child_operation_id: None,
                domain_effect: None,
                kv_patch: None,
                resync_kv: Some(PluginResyncKvCommit::Leave),
                cursor: Some(AdvancePluginCursorRequest {
                    plugin_id: invocation.plugin_id,
                    package_generation: invocation.package_generation,
                    activation_epoch: invocation.activation_epoch,
                    expected: session.expected_cursor.clone(),
                    next: PluginCursorPosition {
                        event_epoch: session.snapshot_event_epoch.clone(),
                        revision: session.snapshot_revision,
                        resync_required: false,
                    },
                }),
                resync_session: Some(session),
            }),
            now,
        )
        .unwrap();
        assert_eq!(
            connection
                .query_row::<i64, _, _>(
                    "SELECT global_revision FROM app_state WHERE singleton = 1",
                    [],
                    |row| row.get(0),
                )
                .unwrap() as u64,
            head
        );
    }

    #[test]
    fn finalize_resync_applies_leave_replace_and_zero_replace_without_event() {
        for (choice, staged, expected) in [
            (
                FinalKvChoice::LeaveKv,
                vec![("ignored".to_owned(), vec![9])],
                vec![("old".to_owned(), vec![1])],
            ),
            (
                FinalKvChoice::ReplaceKvWithStagedSegments,
                vec![("new".to_owned(), vec![2, 3])],
                vec![("new".to_owned(), vec![2, 3])],
            ),
            (
                FinalKvChoice::ReplaceKvWithStagedSegments,
                Vec::new(),
                Vec::new(),
            ),
        ] {
            let profile = TestProfile::new();
            let mut connection = profile.connection();
            let store = PluginPackageStore::open(&profile.path).unwrap();
            let now = Timestamp::constant(1_800_000_185, 20);
            let (request, plugin, snapshot_revision) =
                prepare_finalize_request(&mut connection, &store, now, staged, choice);
            connection
                .execute(
                    "INSERT INTO plugin_kv(plugin_id, key, value, updated_at)
                     VALUES (?1, 'old', X'01', ?2)",
                    params![plugin.plugin_id.as_str(), now.to_string()],
                )
                .unwrap();
            let head_before: i64 = connection
                .query_row(
                    "SELECT global_revision FROM app_state WHERE singleton = 1",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            let outcome = finalize_plugin_resync(&mut connection, request, now).unwrap();
            assert_eq!(
                outcome,
                FinalizePluginResyncOutcome::Committed(PluginEventCursor {
                    plugin_id: plugin.plugin_id.clone(),
                    event_epoch: get_plugin_cursor(&connection, plugin.plugin_id.clone())
                        .unwrap()
                        .event_epoch,
                    revision: snapshot_revision,
                    resync_required: false,
                    updated_at: now,
                })
            );
            let actual: Vec<_> = list_plugin_kv(&connection, plugin.plugin_id.clone())
                .unwrap()
                .into_iter()
                .map(|entry| (entry.key, entry.value))
                .collect();
            assert_eq!(actual, expected);
            assert!(list_plugin_invocations(&connection).unwrap().is_empty());
            assert_eq!(
                connection
                    .query_row::<i64, _, _>(
                        "SELECT global_revision FROM app_state WHERE singleton = 1",
                        [],
                        |row| row.get(0),
                    )
                    .unwrap(),
                head_before
            );
        }
    }

    #[test]
    fn finalize_resync_transaction_failure_injection_rolls_back_before_commit_only() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_185, 21);
        let (request, plugin, _) = prepare_finalize_request(
            &mut connection,
            &store,
            now,
            vec![("new".to_owned(), vec![2])],
            FinalKvChoice::ReplaceKvWithStagedSegments,
        );
        connection
            .execute(
                "INSERT INTO plugin_kv(plugin_id, key, value, updated_at)
                 VALUES (?1, 'old', X'01', ?2)",
                params![plugin.plugin_id.as_str(), now.to_string()],
            )
            .unwrap();
        let injected = || RepositoryError::Storage("injected finalize failure".to_owned());
        assert_eq!(
            finalize_plugin_resync_with(
                &mut connection,
                request.clone(),
                now,
                || Err(injected()),
                || Ok(()),
            ),
            Err(injected())
        );
        assert!(
            get_plugin_cursor(&connection, plugin.plugin_id.clone())
                .unwrap()
                .resync_required
        );
        assert_eq!(list_plugin_invocations(&connection).unwrap().len(), 1);
        assert_eq!(
            list_plugin_kv(&connection, plugin.plugin_id.clone()).unwrap()[0].key,
            "old"
        );
        assert_eq!(
            finalize_plugin_resync_with(
                &mut connection,
                request.clone(),
                now,
                || Ok(()),
                || Err(injected()),
            ),
            Err(injected())
        );
        assert!(
            !get_plugin_cursor(&connection, plugin.plugin_id.clone())
                .unwrap()
                .resync_required
        );
        assert!(list_plugin_invocations(&connection).unwrap().is_empty());
        assert_eq!(
            list_plugin_kv(&connection, plugin.plugin_id).unwrap()[0].key,
            "new"
        );
        assert_eq!(
            finalize_plugin_resync(&mut connection, request, now),
            Err(RepositoryError::NotFound)
        );
    }

    #[test]
    fn finalize_resync_rechecks_every_authority_field_under_the_lock() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_185, 22);
        let (request, _, _) = prepare_finalize_request(
            &mut connection,
            &store,
            now,
            Vec::new(),
            FinalKvChoice::LeaveKv,
        );
        let mut attacks = Vec::new();
        let mut changed = request.clone();
        changed.delivery.authority.plugin_id = PluginId::parse("changed").unwrap();
        attacks.push(changed);
        let mut changed = request.clone();
        changed.delivery.authority.package_generation += 1;
        attacks.push(changed);
        let mut changed = request.clone();
        changed.delivery.authority.activation_epoch += 1;
        attacks.push(changed);
        let mut changed = request.clone();
        changed.delivery.authority.host_session_id = OperationId::new();
        attacks.push(changed);
        let mut changed = request.clone();
        changed.delivery.authority.invocation_id = OperationId::new();
        attacks.push(changed);
        let mut changed = request.clone();
        changed.delivery.authority.payload_sha256 = Sha256Digest::of(b"changed payload");
        attacks.push(changed);
        let mut changed = request.clone();
        changed.delivery.authority.mode = PluginDeliveryMode::Active;
        attacks.push(changed);
        let mut changed = request.clone();
        changed.delivery.persisted_entry_id = PluginId::parse("changed").unwrap();
        attacks.push(changed);
        let mut changed = request.clone();
        changed.delivery.request_sha256 = Sha256Digest::of(b"changed final request");
        attacks.push(changed);
        let mut changed = request.clone();
        changed.session.operation_id = OperationId::new();
        attacks.push(changed);
        let mut changed = request.clone();
        changed.session.plugin_id = PluginId::parse("changed").unwrap();
        attacks.push(changed);
        let mut changed = request.clone();
        changed.session.package_generation += 1;
        attacks.push(changed);
        let mut changed = request.clone();
        changed.session.activation_epoch += 1;
        attacks.push(changed);
        let mut changed = request.clone();
        changed.session.expected_cursor.revision += 1;
        attacks.push(changed);
        let mut changed = request.clone();
        changed.session.snapshot_revision -= 1;
        attacks.push(changed);
        let mut changed = request.clone();
        changed.session.snapshot_event_epoch = OperationId::new().to_string();
        attacks.push(changed);
        for attack in attacks {
            assert_eq!(
                finalize_plugin_resync(&mut connection, attack, now),
                Err(RepositoryError::Conflict)
            );
            assert_eq!(list_plugin_invocations(&connection).unwrap().len(), 1);
        }
        connection
            .execute(
                "UPDATE plugin_invocations SET request_hash = ?2 WHERE operation_id = ?1",
                params![
                    request.session.operation_id.to_string(),
                    Sha256Digest::of(b"changed durable request").as_str()
                ],
            )
            .unwrap();
        assert_eq!(
            finalize_plugin_resync(&mut connection, request.clone(), now),
            Err(RepositoryError::Conflict)
        );
        connection
            .execute(
                "UPDATE plugin_invocations SET request_hash = ?2 WHERE operation_id = ?1",
                params![
                    request.session.operation_id.to_string(),
                    request.delivery.request_sha256.as_str()
                ],
            )
            .unwrap();
        connection
            .execute(
                "UPDATE plugin_invocations SET state = 'reserved' WHERE operation_id = ?1",
                [request.session.operation_id.to_string()],
            )
            .unwrap();
        assert_eq!(
            finalize_plugin_resync(&mut connection, request.clone(), now),
            Err(RepositoryError::Conflict)
        );
        connection
            .execute(
                "UPDATE plugin_invocations SET state = 'effect_committing' WHERE operation_id = ?1",
                [request.session.operation_id.to_string()],
            )
            .unwrap();
        connection
            .execute(
                "UPDATE plugin_event_cursors SET revision = revision + 1 WHERE plugin_id = ?1",
                [request.session.plugin_id.as_str()],
            )
            .unwrap();
        assert_eq!(
            finalize_plugin_resync(&mut connection, request.clone(), now),
            Err(RepositoryError::Conflict)
        );
        connection
            .execute(
                "UPDATE plugin_event_cursors SET revision = ?2 WHERE plugin_id = ?1",
                params![
                    request.session.plugin_id.as_str(),
                    as_i64(request.session.expected_cursor.revision, "test cursor").unwrap()
                ],
            )
            .unwrap();
        assert!(matches!(
            finalize_plugin_resync(&mut connection, request, now).unwrap(),
            FinalizePluginResyncOutcome::Committed(_)
        ));
    }

    #[test]
    fn finalize_resync_accepts_complete_retained_represented_and_irrelevant_tail() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_185, 23);
        let (request, plugin, snapshot_revision) = prepare_finalize_request(
            &mut connection,
            &store,
            now,
            Vec::new(),
            FinalKvChoice::LeaveKv,
        );
        set_community_plugin_policy(&mut connection, OperationId::new(), false, now).unwrap();
        task_ops::create_task(
            &mut connection,
            OperationId::new(),
            TaskId::new(),
            TaskDraft::new(TaskTitle::new("Retained tail").unwrap()),
            now,
        )
        .unwrap();
        let head: i64 = connection
            .query_row(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(u64::try_from(head).unwrap() > snapshot_revision);
        let classifications: Vec<_> = ((snapshot_revision + 1)..=u64::try_from(head).unwrap())
            .map(|revision| {
                classify_plugin_resync_event(
                    &request.session.snapshot_event_epoch,
                    &load_exact_retained_event(&connection, revision).unwrap(),
                    &plugin.manifest.subscriptions,
                )
                .unwrap()
            })
            .collect();
        assert!(classifications.contains(&PluginResyncEvent::Irrelevant));
        assert!(
            classifications
                .iter()
                .any(|classification| matches!(classification, PluginResyncEvent::Represented(_)))
        );
        let FinalizePluginResyncOutcome::Committed(cursor) =
            finalize_plugin_resync(&mut connection, request, now).unwrap()
        else {
            panic!("complete retained tail unexpectedly restarted resync")
        };
        assert_eq!(cursor.revision, snapshot_revision);
        assert!(!cursor.resync_required);
        assert_eq!(cursor.plugin_id, plugin.plugin_id);
    }

    #[test]
    fn finalize_resync_restarts_on_epoch_retention_invalidating_malformed_and_capacity_tail() {
        #[derive(Clone, Copy)]
        enum Attack {
            Epoch,
            Missing,
            Invalidating,
            Malformed,
            Capacity,
        }
        for attack in [
            Attack::Epoch,
            Attack::Missing,
            Attack::Invalidating,
            Attack::Malformed,
            Attack::Capacity,
        ] {
            let profile = TestProfile::new();
            let mut connection = profile.connection();
            let store = PluginPackageStore::open(&profile.path).unwrap();
            let now = Timestamp::constant(1_800_000_185, 24);
            let (request, plugin, snapshot_revision) = prepare_finalize_request(
                &mut connection,
                &store,
                now,
                vec![("new".to_owned(), vec![2])],
                FinalKvChoice::ReplaceKvWithStagedSegments,
            );
            connection
                .execute(
                    "INSERT INTO plugin_kv(plugin_id, key, value, updated_at)
                     VALUES (?1, 'old', X'01', ?2)",
                    params![plugin.plugin_id.as_str(), now.to_string()],
                )
                .unwrap();
            match attack {
                Attack::Epoch => {
                    connection
                        .execute(
                            "UPDATE app_state SET event_epoch = ?1 WHERE singleton = 1",
                            [OperationId::new().to_string()],
                        )
                        .unwrap();
                }
                Attack::Missing | Attack::Malformed => {
                    task_ops::create_task(
                        &mut connection,
                        OperationId::new(),
                        TaskId::new(),
                        TaskDraft::new(TaskTitle::new("Concurrent event").unwrap()),
                        now,
                    )
                    .unwrap();
                    if matches!(attack, Attack::Missing) {
                        connection
                            .execute(
                                "DELETE FROM events WHERE revision = ?1",
                                [i64::try_from(snapshot_revision + 1).unwrap()],
                            )
                            .unwrap();
                    } else {
                        connection
                            .execute(
                                "UPDATE events SET event_json = '{}' WHERE revision = ?1",
                                [i64::try_from(snapshot_revision + 1).unwrap()],
                            )
                            .unwrap();
                    }
                }
                Attack::Invalidating => {
                    let source = OperationId::new();
                    task_ops::create_task(
                        &mut connection,
                        source,
                        TaskId::new(),
                        TaskDraft::new(TaskTitle::new("Concurrent undo").unwrap()),
                        now,
                    )
                    .unwrap();
                    crate::undo_ops::undo(&mut connection, source, OperationId::new(), now)
                        .unwrap();
                }
                Attack::Capacity => {
                    connection
                        .execute(
                            "UPDATE app_state SET global_revision = ?1 WHERE singleton = 1",
                            [i64::try_from(
                                snapshot_revision
                                    + u64::try_from(EVENT_RETAIN_MAX_COUNT).unwrap()
                                    + 1,
                            )
                            .unwrap()],
                        )
                        .unwrap();
                }
            }
            let expected_revision = request.session.expected_cursor.revision;
            assert_eq!(
                finalize_plugin_resync(&mut connection, request, now).unwrap(),
                FinalizePluginResyncOutcome::RestartRequired
            );
            let cursor = get_plugin_cursor(&connection, plugin.plugin_id.clone()).unwrap();
            assert!(cursor.resync_required);
            assert_eq!(cursor.revision, expected_revision);
            assert!(list_plugin_invocations(&connection).unwrap().is_empty());
            let kv = list_plugin_kv(&connection, plugin.plugin_id.clone()).unwrap();
            assert_eq!(kv.len(), 1);
            assert_eq!(kv[0].key, "old");
            if matches!(attack, Attack::Invalidating) {
                let fresh_plugin =
                    get_installed_plugin(&connection, plugin.plugin_id.clone()).unwrap();
                let (fresh, _, fresh_revision) = prepare_finalize_for_plugin(
                    &mut connection,
                    fresh_plugin,
                    now,
                    Vec::new(),
                    FinalKvChoice::LeaveKv,
                );
                let FinalizePluginResyncOutcome::Committed(cursor) =
                    finalize_plugin_resync(&mut connection, fresh, now).unwrap()
                else {
                    panic!("fresh resync did not commit after invalidating restart")
                };
                assert_eq!(cursor.revision, fresh_revision);
                assert!(!cursor.resync_required);
            }
        }
    }

    #[test]
    fn verified_cursor_skip_uses_authoritative_mode_classification_for_completion_cascades() {
        for mode in [
            PluginDeliveryMode::Active,
            PluginDeliveryMode::StartingCatchUp,
        ] {
            let profile = TestProfile::new();
            let mut connection = profile.connection();
            let store = PluginPackageStore::open(&profile.path).unwrap();
            let now = Timestamp::constant(1_800_000_189, mode as i32 + 20);
            let installed = install_named_fixture_with_events(
                &mut connection,
                &store,
                "completion-cascade",
                Vec::new(),
                vec![EventKind::TaskCompleted],
                now,
            );
            let granted = grant_capabilities(
                &mut connection,
                &installed,
                &[Capability::EventsSubscribe],
                now,
            );
            let parent_id = TaskId::new();
            task_ops::create_task(
                &mut connection,
                OperationId::new(),
                parent_id,
                TaskDraft::new(TaskTitle::new("Cascade parent").unwrap()),
                now,
            )
            .unwrap();
            let mut child = TaskDraft::new(TaskTitle::new("Cascade child").unwrap());
            child.parent_id = Some(parent_id);
            task_ops::create_task(
                &mut connection,
                OperationId::new(),
                TaskId::new(),
                child,
                now,
            )
            .unwrap();
            let active = activate_plugin(&mut connection, &store, &granted, now);
            if mode == PluginDeliveryMode::StartingCatchUp {
                connection
                    .execute(
                        "UPDATE plugins SET runtime_state = 'starting' WHERE plugin_id = ?1",
                        [active.plugin_id.as_str()],
                    )
                    .unwrap();
            }
            let plugin = get_installed_plugin(&connection, active.plugin_id).unwrap();
            let cursor_before = get_plugin_cursor(&connection, plugin.plugin_id.clone()).unwrap();
            let mutation = task_ops::complete_task(
                &mut connection,
                OperationId::new(),
                parent_id,
                now,
                junban_app::TemporalContext::new(
                    "2026-08-05".parse().unwrap(),
                    jiff::tz::TimeZone::UTC,
                ),
            )
            .unwrap();
            assert_eq!(mutation.event.revision, cursor_before.revision + 1);
            assert_eq!(mutation.event.affected.task_ids.len(), 2);
            assert_eq!(mutation.event.snapshot, None);
            assert_eq!(
                convert_active_plugin_event(
                    &cursor_before.event_epoch,
                    &mutation.event,
                    &plugin.manifest.subscriptions,
                )
                .unwrap(),
                PluginActiveEvent::ResyncRequired
            );
            assert_eq!(
                classify_plugin_resync_event(
                    &cursor_before.event_epoch,
                    &mutation.event,
                    &plugin.manifest.subscriptions,
                )
                .unwrap(),
                PluginResyncEvent::Invalidating
            );

            let request = verified_skip_request(
                &connection,
                &plugin,
                mode,
                PluginRetainedEventClassification::Irrelevant,
            );
            // Neither mode can skip a subscribed completion whose subjects need a fresh snapshot.
            assert_eq!(
                verified_skip_plugin_cursor(&mut connection, request, now).unwrap_err(),
                RepositoryError::Conflict
            );
            assert_eq!(
                get_plugin_cursor(&connection, plugin.plugin_id).unwrap(),
                cursor_before
            );
        }
    }

    #[test]
    fn verified_cursor_skip_rejects_unsubscribed_malformed_direct_event_without_mutation() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_189, 30);
        let installed = install_named_fixture_with_events(
            &mut connection,
            &store,
            "malformed-direct",
            Vec::new(),
            vec![EventKind::TaskCompleted],
            now,
        );
        let granted = grant_capabilities(
            &mut connection,
            &installed,
            &[Capability::EventsSubscribe],
            now,
        );
        let plugin = activate_plugin(&mut connection, &store, &granted, now);
        let cursor_before = get_plugin_cursor(&connection, plugin.plugin_id.clone()).unwrap();
        task_ops::create_task(
            &mut connection,
            OperationId::new(),
            TaskId::new(),
            TaskDraft::new(TaskTitle::new("Malformed direct event").unwrap()),
            now,
        )
        .unwrap();
        let source_revision = cursor_before.revision + 1;
        make_latest_event_malformed_direct(&connection, source_revision);
        let event = load_exact_retained_event(&connection, source_revision).unwrap();
        assert!(
            !plugin
                .manifest
                .subscriptions
                .contains(&EventKind::TaskCreated)
        );
        assert!(matches!(
            convert_active_plugin_event(
                &cursor_before.event_epoch,
                &event,
                &plugin.manifest.subscriptions,
            ),
            Err(junban_app::PluginEventError::Malformed)
        ));
        let revision_before = global_revision(&connection).unwrap();
        let receipt_count_before: i64 = connection
            .query_row("SELECT COUNT(*) FROM operation_receipts", [], |row| {
                row.get(0)
            })
            .unwrap();
        let request = verified_skip_request(
            &connection,
            &plugin,
            PluginDeliveryMode::Active,
            PluginRetainedEventClassification::Irrelevant,
        );

        assert_eq!(
            verified_skip_plugin_cursor(&mut connection, request, now).unwrap_err(),
            RepositoryError::Conflict
        );
        assert_eq!(
            get_plugin_cursor(&connection, plugin.plugin_id).unwrap(),
            cursor_before
        );
        assert_eq!(global_revision(&connection).unwrap(), revision_before);
        assert_eq!(
            connection
                .query_row::<i64, _, _>("SELECT COUNT(*) FROM operation_receipts", [], |row| {
                    row.get(0)
                })
                .unwrap(),
            receipt_count_before
        );
    }

    #[test]
    fn verified_cursor_skip_accepts_only_one_exact_irrelevant_event_without_live_work() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_189, 10);
        let installed = install_fixture(&mut connection, &store, now);
        let granted = grant_capabilities(
            &mut connection,
            &installed,
            &[Capability::Commands, Capability::EventsSubscribe],
            now,
        );
        let plugin = activate_plugin(&mut connection, &store, &granted, now);
        append_irrelevant_settings_event(&mut connection, now, "#123456");
        let skip = verified_skip_request(
            &connection,
            &plugin,
            PluginDeliveryMode::Active,
            PluginRetainedEventClassification::Irrelevant,
        );
        for classification in [
            PluginRetainedEventClassification::Represented,
            PluginRetainedEventClassification::Invalidating,
        ] {
            let mut changed = skip.clone();
            changed.classification = classification;
            assert_eq!(
                verified_skip_plugin_cursor(&mut connection, changed, now).unwrap_err(),
                RepositoryError::Conflict
            );
        }
        let skipped = verified_skip_plugin_cursor(&mut connection, skip.clone(), now).unwrap();
        assert_eq!(skipped.revision, skip.next_cursor.revision);
        assert_eq!(
            verified_skip_plugin_cursor(&mut connection, skip, now).unwrap_err(),
            RepositoryError::Conflict
        );

        task_ops::create_task(
            &mut connection,
            OperationId::new(),
            TaskId::new(),
            TaskDraft::new(TaskTitle::new("Subscribed skip rejection").unwrap()),
            now,
        )
        .unwrap();
        let subscribed = verified_skip_request(
            &connection,
            &plugin,
            PluginDeliveryMode::Active,
            PluginRetainedEventClassification::Irrelevant,
        );
        assert_eq!(
            verified_skip_plugin_cursor(&mut connection, subscribed, now).unwrap_err(),
            RepositoryError::Conflict
        );

        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let installed = install_named_fixture_with_events(
            &mut connection,
            &store,
            "test-plugin",
            Vec::new(),
            Vec::new(),
            now,
        );
        let granted = grant_capabilities(&mut connection, &installed, &[Capability::Commands], now);
        let plugin = activate_plugin(&mut connection, &store, &granted, now);
        append_irrelevant_settings_event(&mut connection, now, "#234567");
        let blocked_skip = verified_skip_request(
            &connection,
            &plugin,
            PluginDeliveryMode::Active,
            PluginRetainedEventClassification::Irrelevant,
        );
        let operator = ReservePluginInvocationRequest {
            operation_id: OperationId::new(),
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            hook_kind: PluginHookKind::InvokeCommand,
            entry: PluginManifestEntry::Command {
                command_id: PluginId::parse("run").unwrap(),
            },
            request_sha256: Sha256Digest::of(b"live skip blocker"),
            delivery_operation_id: OperationId::new(),
            resync_session: None,
        };
        reserve_invocation_for_test(&mut connection, operator.clone(), now).unwrap();
        assert_eq!(
            verified_skip_plugin_cursor(&mut connection, blocked_skip.clone(), now).unwrap_err(),
            RepositoryError::Conflict
        );
        terminalize_invocation_for_test(
            &mut connection,
            operator.operation_id,
            plugin.plugin_id.clone(),
            plugin.package_generation,
            plugin.activation_epoch,
            now,
        )
        .unwrap();
        verified_skip_plugin_cursor(&mut connection, blocked_skip, now).unwrap();

        // Active delivery intentionally treats a valid unsubscribed direct domain
        // event as cursor-only work. Starting catch-up keeps the stricter baseline
        // invalidation rule enforced above.
        task_ops::create_task(
            &mut connection,
            OperationId::new(),
            TaskId::new(),
            TaskDraft::new(TaskTitle::new("Unsubscribed active skip").unwrap()),
            now,
        )
        .unwrap();
        let unsubscribed = verified_skip_request(
            &connection,
            &plugin,
            PluginDeliveryMode::Active,
            PluginRetainedEventClassification::Irrelevant,
        );
        verified_skip_plugin_cursor(&mut connection, unsubscribed, now).unwrap();

        connection
            .execute(
                "UPDATE plugins SET runtime_state = 'starting' WHERE plugin_id = ?1",
                [plugin.plugin_id.as_str()],
            )
            .unwrap();
        let starting = get_installed_plugin(&connection, plugin.plugin_id).unwrap();
        append_irrelevant_settings_event(&mut connection, now, "#345678");
        append_irrelevant_settings_event(&mut connection, now, "#456789");
        let first = verified_skip_request(
            &connection,
            &starting,
            PluginDeliveryMode::StartingCatchUp,
            PluginRetainedEventClassification::Irrelevant,
        );
        let second_revision = first.source_revision + 1;
        let second_event = load_exact_retained_event(&connection, second_revision).unwrap();
        let mut jump = first.clone();
        jump.source_revision = second_revision;
        jump.event_content_sha256 = plugin_committed_event_content_hash(&second_event).unwrap();
        jump.next_cursor.revision = second_revision;
        assert_eq!(
            verified_skip_plugin_cursor(&mut connection, jump, now).unwrap_err(),
            RepositoryError::Conflict
        );
        verified_skip_plugin_cursor(&mut connection, first, now).unwrap();
        let second = verified_skip_request(
            &connection,
            &starting,
            PluginDeliveryMode::StartingCatchUp,
            PluginRetainedEventClassification::Irrelevant,
        );
        assert_eq!(second.source_revision, second_revision);
        verified_skip_plugin_cursor(&mut connection, second, now).unwrap();
    }
}
