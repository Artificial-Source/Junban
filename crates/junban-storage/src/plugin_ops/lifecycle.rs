//! Activation, due retries, graph fencing, and package reconciliation.

use super::invocation::visit_expired_invocations;
use super::resync::load_plugin_cursor;
use super::{
    as_i64, dependent_closure, derived_operation_id, fence_policy_ineligible_plugins,
    force_suspend_plugin, load_installed_plugin, load_plugins, next_activation_epoch, parse_u64,
    plugin_effect, runtime_state_name, validate_current_graph,
};
use crate::package_store::PluginPackageStore;
use crate::rows::{revision_to_i64, storage_error};
use crate::tx::{
    RECEIPT_MATERIAL_MAX_BYTES, after_mutation_commit, canonical_json, cleanup_expired_receipts,
    mutate, mutate_in_transaction,
};
use jiff::{Timestamp, ToSpan};
use junban_app::{
    AffectedIds, CommittedMutation, CompletePluginActivationRequest, DuePluginRetryRequest,
    EventType, InstalledPlugin, PLUGIN_FAILURE_BACKOFF_MAX_SECONDS,
    PLUGIN_FAILURE_BACKOFF_START_SECONDS, PLUGIN_GRAPH_FENCE_ENTRIES_MAX, PLUGINS_INSTALLED_MAX,
    PluginGraphFenceCause, PluginGraphFenceDisposition, PluginGraphFenceOutcome,
    PluginGraphFenceRequest, PluginGraphFenceResult, PluginInvocationState,
    PluginPackageReconciliation, PluginRuntimeState, RecordPluginAttemptFailureRequest,
    RepositoryError, ResourceRef, ResourceSnapshot, ResyncScope,
};
use junban_domain::OperationId;
use junban_plugin_sdk::PluginId;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashSet, VecDeque};

fn activation_attempt_authority_is_valid(plugin: &InstalledPlugin) -> bool {
    match plugin.runtime_state {
        PluginRuntimeState::Starting => {
            plugin.next_retry_at.is_none()
                && ((plugin.failure_count == 0 && plugin.last_error_code.is_none())
                    || (matches!(plugin.failure_count, 1 | 2) && plugin.last_error_code.is_some()))
        }
        PluginRuntimeState::Active => {
            plugin.failure_count == 0
                && plugin.last_error_code.is_none()
                && plugin.next_retry_at.is_none()
        }
        _ => false,
    }
}

fn scheduled_retry_authority_is_valid(plugin: &InstalledPlugin) -> bool {
    ((plugin.runtime_state == PluginRuntimeState::Degraded && plugin.failure_count == 1)
        || (plugin.runtime_state == PluginRuntimeState::Failed && plugin.failure_count == 2))
        && plugin.last_error_code.is_some()
        && plugin.next_retry_at.is_some()
}

fn failure_progression(
    current_count: u32,
    now: Timestamp,
) -> Result<(u32, PluginRuntimeState, Option<Timestamp>), RepositoryError> {
    let next_count = current_count
        .checked_add(1)
        .filter(|count| *count <= 3)
        .ok_or(RepositoryError::Conflict)?;
    let target = match next_count {
        1 => PluginRuntimeState::Degraded,
        2 => PluginRuntimeState::Failed,
        3 => PluginRuntimeState::Suspended,
        _ => unreachable!("bounded failure progression"),
    };
    let retry_at = if next_count < 3 {
        let shift = next_count.saturating_sub(1);
        let seconds = PLUGIN_FAILURE_BACKOFF_START_SECONDS
            .saturating_mul(1_i64 << shift)
            .min(PLUGIN_FAILURE_BACKOFF_MAX_SECONDS);
        Some(now.checked_add(seconds.seconds()).map_err(storage_error)?)
    } else {
        None
    };
    Ok((next_count, target, retry_at))
}

pub(super) fn abandon_plugin_attempt(
    connection: &Connection,
    plugin_id: &PluginId,
) -> Result<(), RepositoryError> {
    connection
        .execute(
            "UPDATE plugin_invocations
             SET state = 'ambiguous_http', error_code = 'http_ambiguous'
             WHERE plugin_id = ?1 AND state = 'dispatching_http'",
            [plugin_id.as_str()],
        )
        .map_err(storage_error)?;
    connection
        .execute(
            "DELETE FROM plugin_invocations
             WHERE plugin_id = ?1 AND state IN ('reserved', 'effect_committing')",
            [plugin_id.as_str()],
        )
        .map_err(storage_error)?;
    Ok(())
}

#[derive(Serialize)]
struct DuePluginRetryReceiptRequest<'a> {
    op: &'static str,
    request: &'a DuePluginRetryRequest,
}

pub(crate) fn retry_due_plugin(
    connection: &mut Connection,
    operation_id: OperationId,
    request: DuePluginRetryRequest,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    let request_json = canonical_json(&DuePluginRetryReceiptRequest {
        op: "retry_due_plugin",
        request: &request,
    })?;
    mutate(connection, operation_id, request_json, now, move |tx, _| {
        tx.execute_batch("PRAGMA defer_foreign_keys = ON;")
            .map_err(storage_error)?;
        let plugins = load_plugins(tx)?;
        validate_current_graph(tx, &plugins)?;
        let plugin = plugins
            .iter()
            .find(|plugin| plugin.plugin_id == request.plugin_id)
            .cloned()
            .ok_or(RepositoryError::NotFound)?;
        if !matches!(
            request.expected_runtime_state,
            PluginRuntimeState::Degraded | PluginRuntimeState::Failed
        ) || plugin.package_generation != request.package_generation
            || plugin.activation_epoch != request.activation_epoch
            || plugin.runtime_state != request.expected_runtime_state
            || plugin.next_retry_at != Some(request.expected_next_retry_at)
            || request.expected_next_retry_at > now
            || !plugin.desired_enabled
            || !plugin.policy_eligible
            || !scheduled_retry_authority_is_valid(&plugin)
            || now < plugin.updated_at
        {
            return Err(RepositoryError::Conflict);
        }
        let (invocations, ambiguous): (i64, i64) = tx
            .query_row(
                "SELECT COUNT(*), COALESCE(SUM(state = 'ambiguous_http'), 0)
                 FROM plugin_invocations WHERE plugin_id = ?1",
                [plugin.plugin_id.as_str()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(storage_error)?;
        if invocations != ambiguous {
            return Err(RepositoryError::Conflict);
        }
        let epoch = next_activation_epoch(plugin.activation_epoch)?;
        let changed = tx
            .execute(
                "UPDATE plugins SET activation_epoch = ?4, runtime_state = 'starting',
                    next_retry_at = NULL, updated_at = ?5
                 WHERE plugin_id = ?1 AND package_generation = ?2
                   AND activation_epoch = ?3 AND runtime_state = ?6
                   AND next_retry_at = ?7 AND desired_enabled = 1",
                params![
                    plugin.plugin_id.as_str(),
                    as_i64(plugin.package_generation, "package generation")?,
                    as_i64(plugin.activation_epoch, "activation epoch")?,
                    as_i64(epoch, "activation epoch")?,
                    now.to_string(),
                    runtime_state_name(request.expected_runtime_state),
                    request.expected_next_retry_at.to_string(),
                ],
            )
            .map_err(storage_error)?;
        if changed != 1 {
            return Err(RepositoryError::Conflict);
        }
        tx.execute(
            "UPDATE plugin_invocations SET activation_epoch = ?2
             WHERE plugin_id = ?1 AND state = 'ambiguous_http'",
            params![
                plugin.plugin_id.as_str(),
                as_i64(epoch, "activation epoch")?
            ],
        )
        .map_err(storage_error)?;
        let stored = load_installed_plugin(tx, &plugin.plugin_id)?;
        Ok(plugin_effect(
            EventType::PLUGIN_RETRY_REQUESTED,
            Some(&stored),
            vec![stored.plugin_id.clone()],
            Some(&stored.plugin_id),
        ))
    })
}

#[derive(Serialize)]
struct CompletePluginActivationReceiptRequest<'a> {
    op: &'static str,
    request: &'a CompletePluginActivationRequest,
}

pub(crate) fn complete_plugin_activation(
    connection: &mut Connection,
    operation_id: OperationId,
    request: CompletePluginActivationRequest,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    let request_json = canonical_json(&CompletePluginActivationReceiptRequest {
        op: "complete_plugin_activation",
        request: &request,
    })?;
    mutate(
        connection,
        operation_id,
        request_json,
        now,
        move |tx, revision| {
            let plugins = load_plugins(tx)?;
            validate_current_graph(tx, &plugins)?;
            let plugin = plugins
                .iter()
                .find(|plugin| plugin.plugin_id == request.plugin_id)
                .cloned()
                .ok_or(RepositoryError::NotFound)?;
            let cursor = load_plugin_cursor(tx, &plugin.plugin_id)?;
            let (event_epoch, head): (String, i64) = tx
                .query_row(
                    "SELECT event_epoch, global_revision FROM app_state WHERE singleton = 1",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .map_err(storage_error)?;
            let dependencies_active = plugin.manifest.dependencies.iter().all(|dependency| {
                plugins
                    .iter()
                    .find(|candidate| candidate.plugin_id.as_str() == dependency.id)
                    .is_some_and(|dependency| {
                        dependency.desired_enabled
                            && dependency.runtime_state == PluginRuntimeState::Active
                    })
            });
            let blocking_invocation: bool = tx
                .query_row(
                    "SELECT EXISTS(
                        SELECT 1 FROM plugin_invocations
                        WHERE plugin_id = ?1
                          AND state IN ('reserved', 'effect_committing', 'dispatching_http')
                    )",
                    [plugin.plugin_id.as_str()],
                    |row| row.get(0),
                )
                .map_err(storage_error)?;
            let invalid_ambiguity: bool = tx
                .query_row(
                    "SELECT EXISTS(
                        SELECT 1 FROM plugin_invocations
                        WHERE plugin_id = ?1 AND state = 'ambiguous_http'
                          AND (error_code != 'http_ambiguous'
                               OR package_generation != ?2
                               OR activation_epoch != ?3
                               OR hook_kind = 'resync')
                    )",
                    params![
                        plugin.plugin_id.as_str(),
                        as_i64(plugin.package_generation, "package generation")?,
                        as_i64(plugin.activation_epoch, "activation epoch")?,
                    ],
                    |row| row.get(0),
                )
                .map_err(storage_error)?;
            if plugin.package_generation != request.package_generation
                || plugin.activation_epoch != request.activation_epoch
                || plugin.runtime_state != PluginRuntimeState::Starting
                || !plugin.desired_enabled
                || !plugin.policy_eligible
                || !activation_attempt_authority_is_valid(&plugin)
                || now < plugin.updated_at
                || now < cursor.updated_at
                || cursor.resync_required
                || cursor.event_epoch != event_epoch
                || as_i64(cursor.revision, "cursor revision")? != head
                || !dependencies_active
                || blocking_invocation
                || invalid_ambiguity
            {
                return Err(RepositoryError::Conflict);
            }
            let changed = tx
                .execute(
                    "UPDATE plugins SET runtime_state = 'active', failure_count = 0,
                        last_error_code = NULL, next_retry_at = NULL, updated_at = ?4
                     WHERE plugin_id = ?1 AND package_generation = ?2
                       AND activation_epoch = ?3 AND runtime_state = 'starting'
                       AND desired_enabled = 1",
                    params![
                        plugin.plugin_id.as_str(),
                        as_i64(plugin.package_generation, "package generation")?,
                        as_i64(plugin.activation_epoch, "activation epoch")?,
                        now.to_string(),
                    ],
                )
                .map_err(storage_error)?;
            if changed != 1 {
                return Err(RepositoryError::Conflict);
            }
            let cursor_changed = tx
                .execute(
                    "UPDATE plugin_event_cursors SET revision = ?2, updated_at = ?3
                     WHERE plugin_id = ?1 AND revision = ?4 AND resync_required = 0",
                    params![
                        plugin.plugin_id.as_str(),
                        revision_to_i64(revision)?,
                        now.to_string(),
                        head,
                    ],
                )
                .map_err(storage_error)?;
            if cursor_changed != 1 {
                return Err(RepositoryError::Conflict);
            }
            let stored = load_installed_plugin(tx, &plugin.plugin_id)?;
            Ok(plugin_effect(
                EventType::PLUGIN_HEALTH_CHANGED,
                Some(&stored),
                vec![stored.plugin_id.clone()],
                Some(&stored.plugin_id),
            ))
        },
    )
}

#[derive(Serialize)]
struct PluginAttemptFailureReceiptRequest<'a> {
    op: &'static str,
    request: &'a RecordPluginAttemptFailureRequest,
}

pub(crate) fn record_plugin_attempt_failure(
    connection: &mut Connection,
    operation_id: OperationId,
    request: RecordPluginAttemptFailureRequest,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    let request_json = canonical_json(&PluginAttemptFailureReceiptRequest {
        op: "record_plugin_attempt_failure",
        request: &request,
    })?;
    mutate(connection, operation_id, request_json, now, move |tx, _| {
        tx.execute_batch("PRAGMA defer_foreign_keys = ON;")
            .map_err(storage_error)?;
        let plugins = load_plugins(tx)?;
        validate_current_graph(tx, &plugins)?;
        let plugin = plugins
            .iter()
            .find(|plugin| plugin.plugin_id == request.plugin_id)
            .cloned()
            .ok_or(RepositoryError::NotFound)?;
        if plugin.package_generation != request.package_generation
            || plugin.activation_epoch != request.activation_epoch
            || !plugin.desired_enabled
            || !matches!(
                plugin.runtime_state,
                PluginRuntimeState::Starting | PluginRuntimeState::Active
            )
            || !activation_attempt_authority_is_valid(&plugin)
            || now < plugin.updated_at
        {
            return Err(RepositoryError::Conflict);
        }
        let (failure_count, target_state, retry_at) =
            failure_progression(plugin.failure_count, now)?;
        let suspended = target_state == PluginRuntimeState::Suspended;
        let enabled_dependents: Vec<_> = if suspended {
            dependent_closure(&plugins, &plugin.plugin_id)
                .into_iter()
                .filter_map(|dependent| {
                    plugins
                        .iter()
                        .find(|candidate| {
                            candidate.plugin_id == dependent && candidate.desired_enabled
                        })
                        .cloned()
                })
                .collect()
        } else {
            Vec::new()
        };
        for dependent in &enabled_dependents {
            next_activation_epoch(dependent.activation_epoch)?;
        }
        abandon_plugin_attempt(tx, &plugin.plugin_id)?;
        let changed = tx
            .execute(
                "UPDATE plugins SET desired_enabled = ?4, runtime_state = ?5,
                    failure_count = ?6, last_error_code = ?7, next_retry_at = ?8,
                    updated_at = ?9
                 WHERE plugin_id = ?1 AND package_generation = ?2
                   AND activation_epoch = ?3 AND desired_enabled = 1
                   AND runtime_state = ?10 AND failure_count = ?11",
                params![
                    plugin.plugin_id.as_str(),
                    as_i64(plugin.package_generation, "package generation")?,
                    as_i64(plugin.activation_epoch, "activation epoch")?,
                    i64::from(!suspended),
                    runtime_state_name(target_state),
                    i64::from(failure_count),
                    request.cause.error_code(),
                    retry_at.map(|value| value.to_string()),
                    now.to_string(),
                    runtime_state_name(plugin.runtime_state),
                    i64::from(plugin.failure_count),
                ],
            )
            .map_err(storage_error)?;
        if changed != 1 {
            return Err(RepositoryError::Conflict);
        }
        if suspended {
            tx.execute(
                "UPDATE plugin_event_cursors SET resync_required = 1, updated_at = ?2
                 WHERE plugin_id = ?1",
                params![plugin.plugin_id.as_str(), now.to_string()],
            )
            .map_err(storage_error)?;
            for dependent in &enabled_dependents {
                force_suspend_plugin(tx, dependent, "dependency_failed", now)?;
            }
        }
        let stored = load_installed_plugin(tx, &plugin.plugin_id)?;
        let mut affected = vec![stored.plugin_id.clone()];
        affected.extend(
            enabled_dependents
                .into_iter()
                .map(|dependent| dependent.plugin_id),
        );
        Ok(plugin_effect(
            EventType::PLUGIN_HEALTH_CHANGED,
            Some(&stored),
            affected,
            Some(&stored.plugin_id),
        ))
    })
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct PluginGraphFenceReceiptRequest {
    op: String,
    host_session_id: String,
    pub(super) results: Vec<PluginGraphFenceResult>,
}

fn graph_fence_entry_role_is_valid(
    cause: PluginGraphFenceCause,
    disposition: PluginGraphFenceDisposition,
) -> bool {
    matches!(
        (cause, disposition),
        (
            PluginGraphFenceCause::CompileLoad | PluginGraphFenceCause::ChildFatal,
            PluginGraphFenceDisposition::Failing
        ) | (
            PluginGraphFenceCause::SessionLost,
            PluginGraphFenceDisposition::LoadedSibling
        ) | (
            PluginGraphFenceCause::DependencyFailed,
            PluginGraphFenceDisposition::SkippedDependent
        )
    )
}

fn graph_fence_role_set_is_valid(
    roles: impl IntoIterator<Item = (PluginGraphFenceCause, PluginGraphFenceDisposition)>,
) -> bool {
    let mut failing_count = 0;
    let mut has_skipped_dependent = false;
    for (cause, disposition) in roles {
        if !graph_fence_entry_role_is_valid(cause, disposition) {
            return false;
        }
        match disposition {
            PluginGraphFenceDisposition::Failing => failing_count += 1,
            PluginGraphFenceDisposition::SkippedDependent => has_skipped_dependent = true,
            PluginGraphFenceDisposition::LoadedSibling => {}
        }
    }
    failing_count == 1 || (failing_count == 0 && !has_skipped_dependent)
}

fn graph_fence_receipt_error() -> RepositoryError {
    RepositoryError::Storage("plugin graph fence receipt authority mismatch".to_owned())
}

fn graph_fence_result_shape_is_valid(result: &PluginGraphFenceResult) -> bool {
    let target_matches_count = matches!(
        (result.failure_count, result.target_runtime_state),
        (1, PluginRuntimeState::Degraded)
            | (2, PluginRuntimeState::Failed)
            | (3, PluginRuntimeState::Suspended)
    );
    result.package_generation > 0
        && result
            .expected_activation_epoch
            .checked_add(1)
            .is_some_and(|epoch| epoch == result.new_activation_epoch && epoch <= i64::MAX as u64)
        && matches!(
            result.prior_runtime_state,
            PluginRuntimeState::Starting | PluginRuntimeState::Active
        )
        && target_matches_count
        && result.desired_enabled == (result.target_runtime_state != PluginRuntimeState::Suspended)
        && graph_fence_entry_role_is_valid(result.cause, result.disposition)
}

pub(crate) fn validate_plugin_graph_fence_receipt(
    operation_id: OperationId,
    request_json: &str,
    response_json: &str,
) -> Result<PluginGraphFenceOutcome, RepositoryError> {
    let request: PluginGraphFenceReceiptRequest =
        serde_json::from_str(request_json).map_err(|_| graph_fence_receipt_error())?;
    let session =
        OperationId::parse(&request.host_session_id).map_err(|_| graph_fence_receipt_error())?;
    if canonical_json(&request)? != request_json
        || request.op != "fence_plugin_graph"
        || session.to_string() != request.host_session_id
        || request.results.is_empty()
        || request.results.len() > PLUGIN_GRAPH_FENCE_ENTRIES_MAX
        || !request
            .results
            .windows(2)
            .all(|pair| pair[0].plugin_id < pair[1].plugin_id)
        || !graph_fence_role_set_is_valid(
            request
                .results
                .iter()
                .map(|result| (result.cause, result.disposition)),
        )
        || request
            .results
            .iter()
            .any(|result| !graph_fence_result_shape_is_valid(result))
    {
        return Err(graph_fence_receipt_error());
    }

    let outcome: PluginGraphFenceOutcome =
        serde_json::from_str(response_json).map_err(|_| graph_fence_receipt_error())?;
    let affected = AffectedIds {
        plugin_ids: request
            .results
            .iter()
            .map(|result| result.plugin_id.clone())
            .collect(),
        ..AffectedIds::default()
    };
    let first = request
        .results
        .first()
        .ok_or_else(graph_fence_receipt_error)?;
    let snapshot_matches = matches!(
        outcome.mutation.event.snapshot.as_ref(),
        Some(ResourceSnapshot::Plugin { plugin })
            if plugin.plugin_id == first.plugin_id
                && plugin.package_generation == first.package_generation
                && plugin.activation_epoch == first.new_activation_epoch
                && plugin.desired_enabled == first.desired_enabled
                && plugin.runtime_state == first.target_runtime_state
                && plugin.last_error_code.as_deref() == Some(first.cause.error_code())
    );
    if canonical_json(&outcome)? != response_json
        || outcome.host_session_id != request.host_session_id
        || outcome.results != request.results
        || outcome.mutation.event.operation_id != operation_id
        || outcome.mutation.event.event_type.as_str() != EventType::PLUGIN_HEALTH_CHANGED
        || outcome.mutation.event.primary != Some(ResourceRef::plugin(&first.plugin_id))
        || !snapshot_matches
        || outcome.mutation.event.affected != affected
        || outcome.mutation.event.resync != ResyncScope::PLUGINS
        || outcome.mutation.uncomplete_outcome.is_some()
    {
        return Err(graph_fence_receipt_error());
    }
    Ok(outcome)
}

fn validate_graph_fence_request_shape(
    request: &PluginGraphFenceRequest,
) -> Result<(), RepositoryError> {
    let session =
        OperationId::parse(&request.host_session_id).map_err(|_| RepositoryError::Conflict)?;
    if request.entries.len() > PLUGIN_GRAPH_FENCE_ENTRIES_MAX {
        return Err(RepositoryError::OperationTooLarge);
    }
    if session.to_string() != request.host_session_id
        || request.entries.is_empty()
        || !request
            .entries
            .windows(2)
            .all(|pair| pair[0].plugin_id < pair[1].plugin_id)
        || !graph_fence_role_set_is_valid(
            request
                .entries
                .iter()
                .map(|entry| (entry.cause, entry.disposition)),
        )
    {
        return Err(RepositoryError::Conflict);
    }
    Ok(())
}

fn plugin_depends_on_any(
    plugins: &[InstalledPlugin],
    plugin: &InstalledPlugin,
    roots: &BTreeSet<PluginId>,
) -> bool {
    let by_id: BTreeMap<&str, &InstalledPlugin> = plugins
        .iter()
        .map(|candidate| (candidate.plugin_id.as_str(), candidate))
        .collect();
    let mut pending: VecDeque<_> = plugin
        .manifest
        .dependencies
        .iter()
        .map(|dependency| dependency.id.as_str())
        .collect();
    let mut visited = BTreeSet::new();
    while let Some(id) = pending.pop_front() {
        if !visited.insert(id) {
            continue;
        }
        if roots.iter().any(|root| root.as_str() == id) {
            return true;
        }
        if let Some(dependency) = by_id.get(id) {
            pending.extend(
                dependency
                    .manifest
                    .dependencies
                    .iter()
                    .map(|nested| nested.id.as_str()),
            );
        }
    }
    false
}

fn graph_fence_request_matches_results(
    request: &PluginGraphFenceRequest,
    stored: &PluginGraphFenceReceiptRequest,
) -> bool {
    stored.op == "fence_plugin_graph"
        && stored.host_session_id == request.host_session_id
        && stored.results.len() == request.entries.len()
        && request
            .entries
            .iter()
            .zip(&stored.results)
            .all(|(entry, result)| {
                entry.plugin_id == result.plugin_id
                    && entry.package_generation == result.package_generation
                    && entry.activation_epoch == result.expected_activation_epoch
                    && entry.cause == result.cause
                    && entry.disposition == result.disposition
                    && entry
                        .activation_epoch
                        .checked_add(1)
                        .is_some_and(|epoch| epoch == result.new_activation_epoch)
            })
}

fn read_graph_fence_replay(
    connection: &Connection,
    request: &PluginGraphFenceRequest,
) -> Result<Option<PluginGraphFenceOutcome>, RepositoryError> {
    let receipt = connection
        .query_row(
            "SELECT request_json, response_json FROM operation_receipts WHERE operation_id = ?1",
            [request.operation_id.to_string()],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(storage_error)?;
    let Some((request_json, response_json)) = receipt else {
        return Ok(None);
    };
    let stored: PluginGraphFenceReceiptRequest =
        serde_json::from_str(&request_json).map_err(|_| RepositoryError::IdempotencyMismatch)?;
    if canonical_json(&stored)? != request_json
        || !graph_fence_request_matches_results(request, &stored)
    {
        return Err(RepositoryError::IdempotencyMismatch);
    }
    let mut outcome =
        validate_plugin_graph_fence_receipt(request.operation_id, &request_json, &response_json)?;
    outcome.mutation.newly_committed = false;
    Ok(Some(outcome))
}

pub(crate) fn fence_plugin_graph(
    connection: &mut Connection,
    request: PluginGraphFenceRequest,
    now: Timestamp,
) -> Result<PluginGraphFenceOutcome, RepositoryError> {
    validate_graph_fence_request_shape(&request)?;
    cleanup_expired_receipts(connection, now)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    if let Some(outcome) = read_graph_fence_replay(&transaction, &request)? {
        transaction.commit().map_err(storage_error)?;
        return Ok(outcome);
    }
    transaction
        .execute_batch("PRAGMA defer_foreign_keys = ON;")
        .map_err(storage_error)?;
    let plugins = load_plugins(&transaction)?;
    validate_current_graph(&transaction, &plugins)?;
    let failing: BTreeSet<_> = request
        .entries
        .iter()
        .filter(|entry| entry.disposition == PluginGraphFenceDisposition::Failing)
        .map(|entry| entry.plugin_id.clone())
        .collect();
    let mut results = Vec::with_capacity(request.entries.len());
    for entry in &request.entries {
        let plugin = plugins
            .iter()
            .find(|plugin| plugin.plugin_id == entry.plugin_id)
            .ok_or(RepositoryError::NotFound)?;
        if plugin.package_generation != entry.package_generation
            || plugin.activation_epoch != entry.activation_epoch
            || !plugin.desired_enabled
            || !matches!(
                plugin.runtime_state,
                PluginRuntimeState::Starting | PluginRuntimeState::Active
            )
            || !activation_attempt_authority_is_valid(plugin)
            || now < plugin.updated_at
            || (entry.disposition == PluginGraphFenceDisposition::SkippedDependent
                && (plugin.runtime_state != PluginRuntimeState::Starting
                    || !plugin_depends_on_any(&plugins, plugin, &failing)))
        {
            return Err(RepositoryError::Conflict);
        }
        let new_epoch = next_activation_epoch(plugin.activation_epoch)?;
        let (failure_count, target_runtime_state, _) =
            failure_progression(plugin.failure_count, now)?;
        results.push(PluginGraphFenceResult {
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            expected_activation_epoch: plugin.activation_epoch,
            new_activation_epoch: new_epoch,
            prior_runtime_state: plugin.runtime_state,
            target_runtime_state,
            failure_count,
            cause: entry.cause,
            desired_enabled: target_runtime_state != PluginRuntimeState::Suspended,
            disposition: entry.disposition,
        });
    }
    let receipt_request = PluginGraphFenceReceiptRequest {
        op: "fence_plugin_graph".to_owned(),
        host_session_id: request.host_session_id.clone(),
        results: results.clone(),
    };
    let request_json = canonical_json(&receipt_request)?;
    let affected: Vec<_> = results
        .iter()
        .map(|result| result.plugin_id.clone())
        .collect();
    let primary_id = affected.first().cloned();
    let applied_results = results.clone();
    let mutation = mutate_in_transaction(
        &transaction,
        request.operation_id,
        request_json.clone(),
        now,
        move |tx, _| {
            for result in &applied_results {
                abandon_plugin_attempt(tx, &result.plugin_id)?;
                let (_, _, retry_at) =
                    failure_progression(result.failure_count.saturating_sub(1), now)?;
                let changed = tx
                    .execute(
                        "UPDATE plugins SET activation_epoch = ?4, desired_enabled = ?5,
                            runtime_state = ?6, failure_count = ?7, last_error_code = ?8,
                            next_retry_at = ?9, updated_at = ?10
                         WHERE plugin_id = ?1 AND package_generation = ?2
                           AND activation_epoch = ?3 AND desired_enabled = 1
                           AND runtime_state = ?11",
                        params![
                            result.plugin_id.as_str(),
                            as_i64(result.package_generation, "package generation")?,
                            as_i64(result.expected_activation_epoch, "activation epoch")?,
                            as_i64(result.new_activation_epoch, "activation epoch")?,
                            i64::from(result.desired_enabled),
                            runtime_state_name(result.target_runtime_state),
                            i64::from(result.failure_count),
                            result.cause.error_code(),
                            retry_at.map(|value| value.to_string()),
                            now.to_string(),
                            runtime_state_name(result.prior_runtime_state),
                        ],
                    )
                    .map_err(storage_error)?;
                if changed != 1 {
                    return Err(RepositoryError::Conflict);
                }
                tx.execute(
                    "UPDATE plugin_invocations SET activation_epoch = ?2
                     WHERE plugin_id = ?1 AND state = 'ambiguous_http'",
                    params![
                        result.plugin_id.as_str(),
                        as_i64(result.new_activation_epoch, "activation epoch")?,
                    ],
                )
                .map_err(storage_error)?;
                if !result.desired_enabled {
                    tx.execute(
                        "UPDATE plugin_event_cursors SET resync_required = 1, updated_at = ?2
                         WHERE plugin_id = ?1",
                        params![result.plugin_id.as_str(), now.to_string()],
                    )
                    .map_err(storage_error)?;
                }
            }
            let primary = primary_id
                .as_ref()
                .map(|plugin_id| load_installed_plugin(tx, plugin_id))
                .transpose()?;
            Ok(plugin_effect(
                EventType::PLUGIN_HEALTH_CHANGED,
                primary.as_ref(),
                affected,
                primary_id.as_ref(),
            ))
        },
    )?;
    let outcome = PluginGraphFenceOutcome {
        host_session_id: request.host_session_id,
        results,
        mutation,
    };
    let response_json = serde_json::to_string(&outcome).map_err(storage_error)?;
    if request_json.len().saturating_add(response_json.len()) > RECEIPT_MATERIAL_MAX_BYTES {
        return Err(RepositoryError::OperationTooLarge);
    }
    let changed = transaction
        .execute(
            "UPDATE operation_receipts SET response_json = ?3
             WHERE operation_id = ?1 AND request_json = ?2",
            params![
                request.operation_id.to_string(),
                request_json,
                response_json
            ],
        )
        .map_err(storage_error)?;
    if changed != 1 {
        return Err(RepositoryError::Conflict);
    }
    transaction.commit().map_err(storage_error)?;
    after_mutation_commit(connection, &outcome.mutation);
    Ok(outcome)
}

fn reconciliation_epoch_already_fenced(
    plugin: &InstalledPlugin,
    expired_http: bool,
    dependency_unavailable: bool,
) -> bool {
    !plugin.desired_enabled
        && (plugin.runtime_state == PluginRuntimeState::ReverifyRequired
            || (expired_http
                && plugin.runtime_state == PluginRuntimeState::Suspended
                && plugin.last_error_code.as_deref() == Some("http_ambiguous"))
            || (dependency_unavailable
                && plugin.runtime_state == PluginRuntimeState::Suspended
                && plugin.last_error_code.as_deref() == Some("dependency_failed")))
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum ReconciliationHealthReason {
    HttpAmbiguous,
    DependencyFailed,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ReconciliationHealthTransition {
    plugin_id: PluginId,
    package_generation: u64,
    activation_epoch: u64,
    reason: ReconciliationHealthReason,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum ReconciliationHealthRequest {
    ReconcilePluginHealth {
        transitions: Vec<ReconciliationHealthTransition>,
    },
}

const RECONCILIATION_HEALTH_DOMAIN: &[u8] = b"junban.plugin.reconcile-health.v1\0";

pub(crate) fn valid_reconciliation_health_request(
    operation_id: OperationId,
    request_json: &str,
    affected: &[PluginId],
) -> bool {
    let Ok(request) = serde_json::from_str::<ReconciliationHealthRequest>(request_json) else {
        return false;
    };
    let ReconciliationHealthRequest::ReconcilePluginHealth { transitions } = &request;
    !transitions.is_empty()
        && transitions.len() <= PLUGINS_INSTALLED_MAX
        && transitions.len() == affected.len()
        && affected.windows(2).all(|pair| pair[0] < pair[1])
        && transitions.iter().zip(affected).all(|(transition, id)| {
            transition.plugin_id == *id
                && (1..=i64::MAX as u64).contains(&transition.package_generation)
                && transition.activation_epoch < i64::MAX as u64
        })
        && canonical_json(&request).is_ok_and(|canonical| canonical == request_json)
        && derived_operation_id(RECONCILIATION_HEALTH_DOMAIN, request_json.as_bytes())
            == operation_id
}

pub(crate) fn reconcile_packages(
    connection: &mut Connection,
    store: &PluginPackageStore,
    now: Timestamp,
) -> Result<PluginPackageReconciliation, RepositoryError> {
    let plugins = load_plugins(connection)?;
    if plugins.is_empty() {
        let cleanup = store
            .cleanup_orphans(&HashSet::new())
            .map_err(|error| RepositoryError::Storage(error.to_string()))?;
        return Ok(PluginPackageReconciliation {
            checked: 0,
            disabled: Vec::new(),
            orphan_files_removed: cleanup.removed,
            cleanup_truncated: cleanup.truncated,
        });
    }
    let mut invalid = HashSet::new();
    let mut referenced = HashSet::new();
    for plugin in &plugins {
        referenced.insert(plugin.package_sha256.to_string());
        let valid = store
            .read_authority(&plugin.package_sha256)
            .is_ok_and(|authority| {
                authority.plugin_id() == &plugin.plugin_id
                    && authority.manifest() == &plugin.manifest
                    && authority.package_sha256() == &plugin.package_sha256
                    && authority.component_sha256() == &plugin.component_sha256
                    && authority.publisher_key_id() == &plugin.publisher_key_id
            });
        if !valid {
            invalid.insert(plugin.plugin_id.clone());
        }
    }
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    transaction
        .execute_batch("PRAGMA defer_foreign_keys = ON;")
        .map_err(storage_error)?;
    let policy_disabled = fence_policy_ineligible_plugins(&transaction, &plugins, now)?;
    let plugins = if policy_disabled.is_empty() {
        plugins
    } else {
        load_plugins(&transaction)?
    };
    validate_current_graph(&transaction, &plugins)?;
    let mut expired_ambiguity = BTreeMap::<PluginId, Vec<String>>::new();
    visit_expired_invocations(
        &transaction,
        now,
        [
            PluginInvocationState::DispatchingHttp,
            PluginInvocationState::AmbiguousHttp,
        ],
        |row| {
            let plugin_id = PluginId::parse(row.get::<_, String>(1).map_err(storage_error)?)
                .map_err(storage_error)?;
            expired_ambiguity
                .entry(plugin_id)
                .or_default()
                .push(row.get(0).map_err(storage_error)?);
            Ok(())
        },
    )?;
    let (head, earliest_retained): (i64, Option<i64>) = transaction
        .query_row(
            "SELECT global_revision, (SELECT MIN(revision) FROM events)
             FROM app_state WHERE singleton = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(storage_error)?;
    let head = parse_u64(head, "global revision")?;
    let earliest_retained = earliest_retained
        .map(|revision| parse_u64(revision, "retained event revision"))
        .transpose()?;
    let mut retention_lost = HashSet::new();
    for plugin in &plugins {
        let cursor = load_plugin_cursor(&transaction, &plugin.plugin_id)?;
        if !cursor.resync_required
            && cursor.revision < head
            && earliest_retained.is_none_or(|earliest| {
                cursor
                    .revision
                    .checked_add(1)
                    .is_none_or(|required| earliest > required)
            })
        {
            retention_lost.insert(plugin.plugin_id.clone());
        }
    }
    let mut dependency_impacted = HashSet::new();
    for root in invalid.iter().chain(expired_ambiguity.keys()) {
        for dependent in dependent_closure(&plugins, root) {
            if plugins.iter().any(|plugin| {
                plugin.plugin_id == dependent
                    && (plugin.desired_enabled
                        || plugin.runtime_state != PluginRuntimeState::Disabled)
            }) {
                dependency_impacted.insert(dependent);
            }
        }
    }
    for plugin in &plugins {
        let invalid_package = invalid.contains(&plugin.plugin_id);
        let expired_http = expired_ambiguity.contains_key(&plugin.plugin_id);
        let dependency_unavailable = dependency_impacted.contains(&plugin.plugin_id);
        let requires_new_epoch = invalid_package
            || expired_http
            || dependency_unavailable
            || plugin.desired_enabled
            || plugin.runtime_state == PluginRuntimeState::ReverifyRequired;
        if requires_new_epoch
            && !reconciliation_epoch_already_fenced(plugin, expired_http, dependency_unavailable)
        {
            next_activation_epoch(plugin.activation_epoch)?;
        }
    }

    // A crash after durable pre-send transition is honestly ambiguous. Other
    // in-flight states have no external uncertainty and are abandoned.
    transaction
        .execute(
            "UPDATE plugin_invocations SET state = 'ambiguous_http',
                error_code = 'http_ambiguous'
             WHERE state = 'dispatching_http'",
            [],
        )
        .map_err(storage_error)?;
    transaction
        .execute(
            "DELETE FROM plugin_invocations
             WHERE state IN ('reserved', 'effect_committing')",
            [],
        )
        .map_err(storage_error)?;

    let disabled: BTreeSet<_> = plugins
        .iter()
        .filter(|plugin| {
            invalid.contains(&plugin.plugin_id)
                || expired_ambiguity.contains_key(&plugin.plugin_id)
                || dependency_impacted.contains(&plugin.plugin_id)
        })
        .map(|plugin| plugin.plugin_id.clone())
        .chain(policy_disabled)
        .collect();
    let material_transitions: Vec<_> = plugins
        .iter()
        .filter_map(|plugin| {
            let reason = if expired_ambiguity.contains_key(&plugin.plugin_id) {
                Some(ReconciliationHealthReason::HttpAmbiguous)
            } else if dependency_impacted.contains(&plugin.plugin_id) {
                Some(ReconciliationHealthReason::DependencyFailed)
            } else {
                None
            }?;
            if reconciliation_epoch_already_fenced(
                plugin,
                reason == ReconciliationHealthReason::HttpAmbiguous,
                reason == ReconciliationHealthReason::DependencyFailed,
            ) {
                return None;
            }
            Some(ReconciliationHealthTransition {
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                reason,
            })
        })
        .collect();
    let apply_updates = |tx: &Connection| -> Result<(), RepositoryError> {
        for plugin in &plugins {
            let invalid_package = invalid.contains(&plugin.plugin_id);
            let expired_operations = expired_ambiguity.get(&plugin.plugin_id);
            let expired_http = expired_operations.is_some();
            let lost_events = retention_lost.contains(&plugin.plugin_id);
            let dependency_unavailable = dependency_impacted.contains(&plugin.plugin_id);
            let restart_activation = plugin.desired_enabled
                || plugin.runtime_state == PluginRuntimeState::ReverifyRequired;
            if !invalid_package
                && !expired_http
                && !lost_events
                && !dependency_unavailable
                && !restart_activation
            {
                continue;
            }
            let requires_new_epoch = invalid_package
                || expired_http
                || dependency_unavailable
                || plugin.desired_enabled
                || plugin.runtime_state == PluginRuntimeState::ReverifyRequired;
            let epoch = if !requires_new_epoch
                || reconciliation_epoch_already_fenced(plugin, expired_http, dependency_unavailable)
            {
                plugin.activation_epoch
            } else {
                next_activation_epoch(plugin.activation_epoch)?
            };
            let (desired_enabled, runtime_state, failure_count, error_code, next_retry_at) =
                if invalid_package {
                    (false, "reverify_required", 3, Some("package_invalid"), None)
                } else if expired_http {
                    (false, "suspended", 3, Some("http_ambiguous"), None)
                } else if dependency_unavailable {
                    (false, "suspended", 3, Some("dependency_failed"), None)
                } else if plugin.desired_enabled
                    && matches!(
                        plugin.runtime_state,
                        PluginRuntimeState::Degraded | PluginRuntimeState::Failed
                    )
                {
                    (
                        true,
                        if plugin.runtime_state == PluginRuntimeState::Degraded {
                            "degraded"
                        } else {
                            "failed"
                        },
                        i64::from(plugin.failure_count),
                        plugin.last_error_code.as_deref(),
                        plugin.next_retry_at.map(|retry_at| retry_at.to_string()),
                    )
                } else if plugin.desired_enabled
                    && plugin.runtime_state == PluginRuntimeState::Starting
                    && plugin.failure_count > 0
                {
                    (
                        true,
                        "starting",
                        i64::from(plugin.failure_count),
                        plugin.last_error_code.as_deref(),
                        None,
                    )
                } else {
                    (
                        plugin.desired_enabled,
                        if plugin.desired_enabled {
                            "starting"
                        } else {
                            "disabled"
                        },
                        0,
                        None,
                        None,
                    )
                };
            let authority_timestamp = if now < plugin.updated_at {
                plugin.updated_at
            } else {
                now
            };
            tx.execute(
                "UPDATE plugins SET activation_epoch = ?2, desired_enabled = ?3,
                        runtime_state = ?4, failure_count = ?5, last_error_code = ?6,
                        next_retry_at = ?7, updated_at = ?8 WHERE plugin_id = ?1",
                params![
                    plugin.plugin_id.as_str(),
                    as_i64(epoch, "activation epoch")?,
                    i64::from(desired_enabled),
                    runtime_state,
                    failure_count,
                    error_code,
                    next_retry_at,
                    authority_timestamp.to_string(),
                ],
            )
            .map_err(storage_error)?;
            if let Some(operation_ids) = expired_operations {
                let mut delete = tx
                    .prepare_cached("DELETE FROM plugin_invocations WHERE operation_id = ?1")
                    .map_err(storage_error)?;
                for operation_id in operation_ids {
                    delete.execute([operation_id]).map_err(storage_error)?;
                }
            }
            // Even when code, a dependency, or one older delivery becomes unavailable,
            // every still-retained HTTP ambiguity keeps its stable delivery identity.
            tx.execute(
                "UPDATE plugin_invocations SET activation_epoch = ?2
                     WHERE plugin_id = ?1 AND state = 'ambiguous_http'",
                params![
                    plugin.plugin_id.as_str(),
                    as_i64(epoch, "activation epoch")?,
                ],
            )
            .map_err(storage_error)?;
            if invalid_package || expired_http || lost_events || dependency_unavailable {
                tx.execute(
                    "UPDATE plugin_event_cursors SET resync_required = 1, updated_at = ?2
                         WHERE plugin_id = ?1",
                    params![plugin.plugin_id.as_str(), now.to_string()],
                )
                .map_err(storage_error)?;
            }
        }
        Ok(())
    };
    let mut material_commit = None;
    if material_transitions.is_empty() {
        apply_updates(&transaction)?;
    } else {
        let typed = ReconciliationHealthRequest::ReconcilePluginHealth {
            transitions: material_transitions,
        };
        let request = canonical_json(&typed)?;
        let operation_id = derived_operation_id(RECONCILIATION_HEALTH_DOMAIN, request.as_bytes());
        let ReconciliationHealthRequest::ReconcilePluginHealth { transitions } = typed;
        let affected: Vec<_> = transitions
            .into_iter()
            .map(|transition| transition.plugin_id)
            .collect();
        material_commit = Some(mutate_in_transaction(
            &transaction,
            operation_id,
            request,
            now,
            |tx, _| {
                apply_updates(tx)?;
                let primary = load_installed_plugin(tx, &affected[0])?;
                Ok(plugin_effect(
                    EventType::PLUGIN_HEALTH_CHANGED,
                    Some(&primary),
                    affected,
                    Some(&primary.plugin_id),
                ))
            },
        )?);
    }
    transaction.commit().map_err(storage_error)?;
    if let Some(committed) = &material_commit {
        after_mutation_commit(connection, committed);
    }
    let cleanup = store
        .cleanup_orphans(&referenced)
        .map_err(|error| RepositoryError::Storage(error.to_string()))?;
    Ok(PluginPackageReconciliation {
        checked: plugins.len(),
        disabled: disabled.into_iter().collect(),
        orphan_files_removed: cleanup.removed,
        cleanup_truncated: cleanup.truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::super::invocation::{
        commit_invocation_for_test, list_plugin_invocations, load_invocation,
        reserve_authorized_plugin_invocation, reserve_invocation_for_test,
        terminalize_invocation_for_test, transition_authorized_plugin_invocation,
        transition_invocation_for_test,
    };
    use super::super::resync::{
        get_plugin_cursor, load_exact_retained_event, open_plugin_resync_session,
    };
    use super::super::tests::{
        TestProfile, activate_plugin, authorized_reservation,
        authorized_retained_event_reservation, event_cursor_request, grant_capabilities,
        install_fixture, install_named_fixture, plan, record_failure, retry_due,
    };
    use super::super::{as_i64, get_installed_plugin, retry_plugin, set_plugin_desired_enabled};
    use super::{
        PluginGraphFenceReceiptRequest, complete_plugin_activation, fence_plugin_graph,
        reconcile_packages, record_plugin_attempt_failure, retry_due_plugin,
        validate_plugin_graph_fence_receipt,
    };
    use crate::package_store::PluginPackageStore;
    use crate::task_ops;
    use crate::tx::{canonical_json, global_revision};
    use jiff::{Timestamp, ToSpan};
    use junban_app::{
        AuthorizedTransitionPluginInvocationRequest, BeginPluginResyncRequest,
        CommitPluginInvocationRequest, CompletePluginActivationRequest, DuePluginRetryRequest,
        EventType, PLUGIN_FAILURE_BACKOFF_START_SECONDS, PLUGIN_GRAPH_FENCE_ENTRIES_MAX,
        PluginAttemptFailureCause, PluginDeliveryMode, PluginGraphFenceCause,
        PluginGraphFenceDisposition, PluginGraphFenceEntry, PluginGraphFenceOutcome,
        PluginGraphFenceRequest, PluginHookKind, PluginInvocationPublicOutcome,
        PluginInvocationState, PluginInvocationTerminalKind, PluginManifestEntry,
        PluginRuntimeState, RecordPluginAttemptFailureRequest, RepositoryError,
        ReservePluginInvocationRequest, ResourceSnapshot, TransitionPluginInvocationRequest,
        plugin_resync_request_hash,
    };
    use junban_domain::{OperationId, TaskDraft, TaskId, TaskTitle};
    use junban_plugin_sdk::{Capability, Dependency, PluginId, Sha256Digest};
    use rusqlite::{Connection, params};
    use std::fs;

    #[test]
    fn lifecycle_failure_paths_abandon_starting_mode_non_http_deliveries() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_186, 0);

        let installed =
            install_named_fixture(&mut connection, &store, "attempt-resync", Vec::new(), now);
        set_plugin_desired_enabled(
            &mut connection,
            &store,
            OperationId::new(),
            installed.plugin_id.clone(),
            true,
            now,
        )
        .unwrap();
        let resync_plugin = get_installed_plugin(&connection, installed.plugin_id).unwrap();
        let resync_operation = OperationId::new();
        let session = open_plugin_resync_session(
            &mut connection,
            BeginPluginResyncRequest {
                operation_id: resync_operation,
                plugin_id: resync_plugin.plugin_id.clone(),
                package_generation: resync_plugin.package_generation,
                activation_epoch: resync_plugin.activation_epoch,
            },
            now,
        )
        .unwrap();
        reserve_authorized_plugin_invocation(
            &mut connection,
            authorized_reservation(
                &resync_plugin,
                resync_operation,
                PluginHookKind::Resync,
                PluginManifestEntry::Resync,
                PluginDeliveryMode::StartingResync,
                plugin_resync_request_hash(&session),
                Some(session),
            ),
            now,
        )
        .unwrap();
        record_plugin_attempt_failure(
            &mut connection,
            OperationId::new(),
            RecordPluginAttemptFailureRequest {
                plugin_id: resync_plugin.plugin_id,
                package_generation: resync_plugin.package_generation,
                activation_epoch: resync_plugin.activation_epoch,
                cause: junban_app::PluginAttemptFailureCause::GuestTrap,
            },
            now,
        )
        .unwrap();
        assert!(matches!(
            load_invocation(&connection, resync_operation),
            Err(RepositoryError::NotFound)
        ));

        let installed =
            install_named_fixture(&mut connection, &store, "fence-catch-up", Vec::new(), now);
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
        let catch_up_plugin = get_installed_plugin(&connection, active.plugin_id).unwrap();
        task_ops::create_task(
            &mut connection,
            OperationId::new(),
            TaskId::new(),
            TaskDraft::new(TaskTitle::new("Failure catch-up").unwrap()),
            now,
        )
        .unwrap();
        let catch_up_operation = OperationId::new();
        let reservation = authorized_retained_event_reservation(
            &connection,
            &catch_up_plugin,
            catch_up_operation,
            PluginDeliveryMode::StartingCatchUp,
        );
        reserve_authorized_plugin_invocation(&mut connection, reservation.clone(), now).unwrap();
        transition_authorized_plugin_invocation(
            &mut connection,
            AuthorizedTransitionPluginInvocationRequest {
                request: TransitionPluginInvocationRequest {
                    operation_id: catch_up_operation,
                    plugin_id: catch_up_plugin.plugin_id.clone(),
                    package_generation: catch_up_plugin.package_generation,
                    activation_epoch: catch_up_plugin.activation_epoch,
                    expected_state: PluginInvocationState::Reserved,
                    next_state: PluginInvocationState::EffectCommitting,
                },
                delivery: reservation.delivery,
            },
            now,
        )
        .unwrap();
        fence_plugin_graph(
            &mut connection,
            PluginGraphFenceRequest {
                operation_id: OperationId::new(),
                host_session_id: OperationId::new().to_string(),
                entries: vec![junban_app::PluginGraphFenceEntry {
                    plugin_id: catch_up_plugin.plugin_id,
                    package_generation: catch_up_plugin.package_generation,
                    activation_epoch: catch_up_plugin.activation_epoch,
                    cause: PluginGraphFenceCause::ChildFatal,
                    disposition: PluginGraphFenceDisposition::Failing,
                }],
            },
            now,
        )
        .unwrap();
        assert!(matches!(
            load_invocation(&connection, catch_up_operation),
            Err(RepositoryError::NotFound)
        ));
    }

    #[test]
    fn restart_reconciliation_keeps_only_http_ambiguity() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_190, 0);
        let installed = install_fixture(&mut connection, &store, now);
        let granted = grant_capabilities(
            &mut connection,
            &installed,
            &[Capability::Commands, Capability::Http],
            now,
        );
        let plugin = activate_plugin(&mut connection, &store, &granted, now);
        let reserve = |operation_id| ReservePluginInvocationRequest {
            operation_id,
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            hook_kind: PluginHookKind::InvokeCommand,
            entry: PluginManifestEntry::Command {
                command_id: PluginId::parse("run").unwrap(),
            },
            request_sha256: Sha256Digest::of(operation_id.to_string().as_bytes()),
            delivery_operation_id: OperationId::new(),
            resync_session: None,
        };
        let http_operation = OperationId::new();
        reserve_invocation_for_test(&mut connection, reserve(http_operation), now).unwrap();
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
        let revision_before: i64 = connection
            .query_row(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();

        reconcile_packages(&mut connection, &store, now).unwrap();
        let ambiguous = load_invocation(&connection, http_operation).unwrap();
        assert_eq!(ambiguous.state, PluginInvocationState::AmbiguousHttp);
        assert_eq!(ambiguous.error_code.as_deref(), Some("http_ambiguous"));
        let starting = get_installed_plugin(&connection, plugin.plugin_id).unwrap();
        complete_plugin_activation(
            &mut connection,
            OperationId::new(),
            CompletePluginActivationRequest {
                plugin_id: starting.plugin_id.clone(),
                package_generation: starting.package_generation,
                activation_epoch: starting.activation_epoch,
            },
            now,
        )
        .unwrap();
        let active = get_installed_plugin(&connection, starting.plugin_id).unwrap();
        let retry = transition_invocation_for_test(
            &mut connection,
            TransitionPluginInvocationRequest {
                operation_id: http_operation,
                plugin_id: active.plugin_id,
                package_generation: active.package_generation,
                activation_epoch: active.activation_epoch,
                expected_state: PluginInvocationState::AmbiguousHttp,
                next_state: PluginInvocationState::DispatchingHttp,
            },
            now,
        )
        .unwrap();
        assert_eq!(retry.state, PluginInvocationState::DispatchingHttp);
        assert_eq!(retry.error_code, None);
        terminalize_invocation_for_test(
            &mut connection,
            http_operation,
            retry.plugin_id,
            retry.package_generation,
            retry.activation_epoch,
            now,
        )
        .unwrap();
        assert!(list_plugin_invocations(&connection).unwrap().is_empty());
        assert_eq!(
            connection
                .query_row::<i64, _, _>(
                    "SELECT global_revision FROM app_state WHERE singleton = 1",
                    [],
                    |row| row.get(0),
                )
                .unwrap(),
            revision_before + 1
        );
    }

    #[test]
    fn due_retry_requires_active_epoch_before_ambiguous_http_redispatch() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_192, 0);
        let installed = install_fixture(&mut connection, &store, now);
        let granted = grant_capabilities(
            &mut connection,
            &installed,
            &[Capability::Commands, Capability::Http],
            now,
        );
        let plugin = activate_plugin(&mut connection, &store, &granted, now);
        let revision_before: i64 = connection
            .query_row(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let operation_id = OperationId::new();
        let delivery_operation_id = OperationId::new();
        let reservation = ReservePluginInvocationRequest {
            operation_id,
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            hook_kind: PluginHookKind::InvokeCommand,
            entry: PluginManifestEntry::Command {
                command_id: PluginId::parse("run").unwrap(),
            },
            request_sha256: Sha256Digest::of(b"host-failure-http"),
            delivery_operation_id,
            resync_session: None,
        };
        reserve_invocation_for_test(&mut connection, reservation.clone(), now).unwrap();
        transition_invocation_for_test(
            &mut connection,
            TransitionPluginInvocationRequest {
                operation_id,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                expected_state: PluginInvocationState::Reserved,
                next_state: PluginInvocationState::DispatchingHttp,
            },
            now,
        )
        .unwrap();
        let outcome = fence_plugin_graph(
            &mut connection,
            PluginGraphFenceRequest {
                operation_id: OperationId::new(),
                host_session_id: OperationId::new().to_string(),
                entries: vec![PluginGraphFenceEntry {
                    plugin_id: plugin.plugin_id.clone(),
                    package_generation: plugin.package_generation,
                    activation_epoch: plugin.activation_epoch,
                    cause: PluginGraphFenceCause::CompileLoad,
                    disposition: PluginGraphFenceDisposition::Failing,
                }],
            },
            now,
        )
        .unwrap();
        assert_eq!(outcome.results.len(), 1);
        let degraded = get_installed_plugin(&connection, plugin.plugin_id.clone()).unwrap();
        let retry_at = degraded.next_retry_at.unwrap();
        assert_eq!(degraded.activation_epoch, plugin.activation_epoch + 1);
        assert_eq!(degraded.runtime_state, PluginRuntimeState::Degraded);
        assert_eq!(degraded.last_error_code.as_deref(), Some("compile_load"));
        let ambiguous = load_invocation(&connection, operation_id).unwrap();
        assert_eq!(ambiguous.state, PluginInvocationState::AmbiguousHttp);
        assert_eq!(ambiguous.activation_epoch, degraded.activation_epoch);
        assert_eq!(ambiguous.delivery_operation_id, delivery_operation_id);
        assert_eq!(ambiguous.error_code.as_deref(), Some("http_ambiguous"));
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();

        let mut due_reservation = reservation.clone();
        due_reservation.operation_id = OperationId::new();
        due_reservation.activation_epoch = degraded.activation_epoch;
        assert_eq!(
            reserve_invocation_for_test(&mut connection, due_reservation, retry_at).unwrap_err(),
            RepositoryError::Conflict
        );
        assert_eq!(
            transition_invocation_for_test(
                &mut connection,
                TransitionPluginInvocationRequest {
                    operation_id,
                    plugin_id: degraded.plugin_id.clone(),
                    package_generation: degraded.package_generation,
                    activation_epoch: degraded.activation_epoch,
                    expected_state: PluginInvocationState::AmbiguousHttp,
                    next_state: PluginInvocationState::DispatchingHttp,
                },
                retry_at,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );

        connection
            .execute(
                "UPDATE plugin_invocations
                 SET state = 'reserved', error_code = NULL, updated_at = ?2
                 WHERE operation_id = ?1",
                params![operation_id.to_string(), retry_at.to_string()],
            )
            .unwrap();
        for next_state in [
            PluginInvocationState::DispatchingHttp,
            PluginInvocationState::EffectCommitting,
        ] {
            assert_eq!(
                transition_invocation_for_test(
                    &mut connection,
                    TransitionPluginInvocationRequest {
                        operation_id,
                        plugin_id: degraded.plugin_id.clone(),
                        package_generation: degraded.package_generation,
                        activation_epoch: degraded.activation_epoch,
                        expected_state: PluginInvocationState::Reserved,
                        next_state,
                    },
                    retry_at,
                )
                .unwrap_err(),
                RepositoryError::Conflict
            );
        }
        assert_eq!(
            terminalize_invocation_for_test(
                &mut connection,
                operation_id,
                degraded.plugin_id.clone(),
                degraded.package_generation,
                degraded.activation_epoch,
                retry_at,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );
        assert!(crate::plugin_validation::validate_plugin_authority(&connection).is_err());
        connection
            .execute(
                "UPDATE plugin_invocations
                 SET state = 'ambiguous_http', error_code = 'http_ambiguous'
                 WHERE operation_id = ?1",
                [operation_id.to_string()],
            )
            .unwrap();

        let starting = retry_due(&mut connection, &degraded, retry_at).unwrap();
        assert_eq!(starting.runtime_state, PluginRuntimeState::Starting);
        assert_eq!(starting.activation_epoch, degraded.activation_epoch + 1);
        assert_eq!(starting.failure_count, degraded.failure_count);
        let advanced = load_invocation(&connection, operation_id).unwrap();
        assert_eq!(advanced.state, PluginInvocationState::AmbiguousHttp);
        assert_eq!(advanced.activation_epoch, starting.activation_epoch);
        assert_eq!(advanced.delivery_operation_id, delivery_operation_id);
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();

        for activation_epoch in [degraded.activation_epoch, starting.activation_epoch] {
            assert_eq!(
                transition_invocation_for_test(
                    &mut connection,
                    TransitionPluginInvocationRequest {
                        operation_id,
                        plugin_id: starting.plugin_id.clone(),
                        package_generation: starting.package_generation,
                        activation_epoch,
                        expected_state: PluginInvocationState::AmbiguousHttp,
                        next_state: PluginInvocationState::DispatchingHttp,
                    },
                    retry_at,
                )
                .unwrap_err(),
                RepositoryError::Conflict
            );
        }
        connection
            .execute(
                "UPDATE plugin_invocations
                 SET state = 'dispatching_http', error_code = NULL
                 WHERE operation_id = ?1",
                [operation_id.to_string()],
            )
            .unwrap();
        assert_eq!(
            terminalize_invocation_for_test(
                &mut connection,
                operation_id,
                starting.plugin_id.clone(),
                starting.package_generation,
                starting.activation_epoch,
                retry_at,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );
        assert_eq!(
            commit_invocation_for_test(
                &mut connection,
                plan(CommitPluginInvocationRequest {
                    invocation_operation_id: operation_id,
                    plugin_id: starting.plugin_id.clone(),
                    package_generation: starting.package_generation,
                    activation_epoch: starting.activation_epoch,
                    outcome: PluginInvocationPublicOutcome::Completed,
                    child_operation_id: None,
                    domain_effect: None,
                    kv_patch: None,
                    resync_kv: None,
                    cursor: None,
                    resync_session: None,
                }),
                retry_at,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );
        assert!(crate::plugin_validation::validate_plugin_authority(&connection).is_err());
        connection
            .execute(
                "UPDATE plugin_invocations
                 SET state = 'ambiguous_http', error_code = 'http_ambiguous'
                 WHERE operation_id = ?1",
                [operation_id.to_string()],
            )
            .unwrap();

        connection
            .execute(
                "UPDATE plugin_event_cursors
                 SET event_epoch = (SELECT event_epoch FROM app_state WHERE singleton = 1),
                     revision = (SELECT global_revision FROM app_state WHERE singleton = 1),
                     resync_required = 0, updated_at = ?2 WHERE plugin_id = ?1",
                params![starting.plugin_id.as_str(), retry_at.to_string()],
            )
            .unwrap();
        complete_plugin_activation(
            &mut connection,
            OperationId::new(),
            CompletePluginActivationRequest {
                plugin_id: starting.plugin_id.clone(),
                package_generation: starting.package_generation,
                activation_epoch: starting.activation_epoch,
            },
            retry_at,
        )
        .unwrap();
        let active = get_installed_plugin(&connection, starting.plugin_id.clone()).unwrap();
        assert_eq!(active.runtime_state, PluginRuntimeState::Active);
        assert_eq!(active.activation_epoch, starting.activation_epoch);
        assert_eq!(
            transition_invocation_for_test(
                &mut connection,
                TransitionPluginInvocationRequest {
                    operation_id,
                    plugin_id: active.plugin_id.clone(),
                    package_generation: active.package_generation,
                    activation_epoch: degraded.activation_epoch,
                    expected_state: PluginInvocationState::AmbiguousHttp,
                    next_state: PluginInvocationState::DispatchingHttp,
                },
                retry_at,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );
        let dispatch = transition_invocation_for_test(
            &mut connection,
            TransitionPluginInvocationRequest {
                operation_id,
                plugin_id: active.plugin_id.clone(),
                package_generation: active.package_generation,
                activation_epoch: active.activation_epoch,
                expected_state: PluginInvocationState::AmbiguousHttp,
                next_state: PluginInvocationState::DispatchingHttp,
            },
            retry_at,
        )
        .unwrap();
        assert_eq!(dispatch.delivery_operation_id, delivery_operation_id);
        let terminal = terminalize_invocation_for_test(
            &mut connection,
            operation_id,
            active.plugin_id.clone(),
            active.package_generation,
            active.activation_epoch,
            retry_at,
        )
        .unwrap();
        assert_eq!(terminal.terminal_kind, PluginInvocationTerminalKind::Http);

        let mut replay_request = reservation.clone();
        replay_request.activation_epoch = active.activation_epoch;
        let replay = reserve_invocation_for_test(&mut connection, replay_request, retry_at)
            .unwrap()
            .terminal()
            .unwrap()
            .clone();
        assert!(replay.replayed);
        assert_eq!(replay.terminal_kind, PluginInvocationTerminalKind::Http);
        assert_eq!(
            reserve_invocation_for_test(&mut connection, reservation, retry_at).unwrap_err(),
            RepositoryError::IdempotencyMismatch
        );
        assert_eq!(
            connection
                .query_row::<i64, _, _>(
                    "SELECT global_revision FROM app_state WHERE singleton = 1",
                    [],
                    |row| row.get(0),
                )
                .unwrap(),
            revision_before + 3
        );
    }

    #[test]
    fn typed_failures_and_due_retries_derive_the_bounded_series() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_198, 0);
        let installed = install_fixture(&mut connection, &store, now);
        set_plugin_desired_enabled(
            &mut connection,
            &store,
            OperationId::new(),
            installed.plugin_id.clone(),
            true,
            now,
        )
        .unwrap();
        let starting = get_installed_plugin(&connection, installed.plugin_id).unwrap();
        let revision_before: i64 = connection
            .query_row(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();

        let failure_operation = OperationId::new();
        let first_request = RecordPluginAttemptFailureRequest {
            plugin_id: starting.plugin_id.clone(),
            package_generation: starting.package_generation,
            activation_epoch: starting.activation_epoch,
            cause: PluginAttemptFailureCause::Timeout,
        };
        let first = record_plugin_attempt_failure(
            &mut connection,
            failure_operation,
            first_request.clone(),
            now,
        )
        .unwrap();
        assert!(first.newly_committed);
        assert!(
            !record_plugin_attempt_failure(
                &mut connection,
                failure_operation,
                first_request.clone(),
                now,
            )
            .unwrap()
            .newly_committed
        );
        let mut changed_request = first_request;
        changed_request.cause = PluginAttemptFailureCause::GuestTrap;
        assert_eq!(
            record_plugin_attempt_failure(
                &mut connection,
                failure_operation,
                changed_request,
                now,
            )
            .unwrap_err(),
            RepositoryError::IdempotencyMismatch
        );

        let mut failed = get_installed_plugin(&connection, starting.plugin_id.clone()).unwrap();
        assert_eq!(failed.runtime_state, PluginRuntimeState::Degraded);
        assert_eq!(failed.failure_count, 1);
        assert_eq!(failed.activation_epoch, starting.activation_epoch);
        assert_eq!(failed.last_error_code.as_deref(), Some("timeout"));
        let first_retry_at = now
            .checked_add(PLUGIN_FAILURE_BACKOFF_START_SECONDS.seconds())
            .unwrap();
        assert_eq!(failed.next_retry_at, Some(first_retry_at));

        let retry_request = DuePluginRetryRequest {
            plugin_id: failed.plugin_id.clone(),
            package_generation: failed.package_generation,
            activation_epoch: failed.activation_epoch,
            expected_runtime_state: failed.runtime_state,
            expected_next_retry_at: first_retry_at,
        };
        for stale_request in [
            DuePluginRetryRequest {
                package_generation: retry_request.package_generation + 1,
                ..retry_request.clone()
            },
            DuePluginRetryRequest {
                activation_epoch: retry_request.activation_epoch + 1,
                ..retry_request.clone()
            },
            DuePluginRetryRequest {
                expected_runtime_state: PluginRuntimeState::Failed,
                ..retry_request.clone()
            },
            DuePluginRetryRequest {
                expected_next_retry_at: first_retry_at.checked_add(1.seconds()).unwrap(),
                ..retry_request.clone()
            },
        ] {
            assert_eq!(
                retry_due_plugin(
                    &mut connection,
                    OperationId::new(),
                    stale_request,
                    first_retry_at,
                )
                .unwrap_err(),
                RepositoryError::Conflict
            );
        }
        assert_eq!(
            connection
                .query_row::<i64, _, _>(
                    "SELECT global_revision FROM app_state WHERE singleton = 1",
                    [],
                    |row| row.get(0),
                )
                .unwrap(),
            revision_before + 1
        );

        let retry_operation = OperationId::new();
        let retry_request = DuePluginRetryRequest {
            plugin_id: failed.plugin_id.clone(),
            package_generation: failed.package_generation,
            activation_epoch: failed.activation_epoch,
            expected_runtime_state: failed.runtime_state,
            expected_next_retry_at: first_retry_at,
        };
        assert_eq!(
            retry_due_plugin(&mut connection, retry_operation, retry_request.clone(), now,)
                .unwrap_err(),
            RepositoryError::Conflict
        );
        let retry = retry_due_plugin(
            &mut connection,
            retry_operation,
            retry_request.clone(),
            first_retry_at,
        )
        .unwrap();
        assert!(retry.newly_committed);
        assert!(
            !retry_due_plugin(
                &mut connection,
                retry_operation,
                retry_request,
                first_retry_at,
            )
            .unwrap()
            .newly_committed
        );
        failed = get_installed_plugin(&connection, failed.plugin_id).unwrap();
        assert_eq!(failed.runtime_state, PluginRuntimeState::Starting);
        assert_eq!(failed.failure_count, 1);
        assert_eq!(failed.last_error_code.as_deref(), Some("timeout"));
        assert_eq!(failed.next_retry_at, None);
        assert_eq!(failed.activation_epoch, starting.activation_epoch + 1);
        assert_eq!(
            retry_due_plugin(
                &mut connection,
                OperationId::new(),
                DuePluginRetryRequest {
                    plugin_id: failed.plugin_id.clone(),
                    package_generation: failed.package_generation,
                    activation_epoch: starting.activation_epoch,
                    expected_runtime_state: PluginRuntimeState::Degraded,
                    expected_next_retry_at: first_retry_at,
                },
                first_retry_at,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );

        failed = record_failure(
            &mut connection,
            &failed,
            PluginAttemptFailureCause::Timeout,
            first_retry_at,
        )
        .unwrap();
        assert_eq!(failed.runtime_state, PluginRuntimeState::Failed);
        assert_eq!(failed.failure_count, 2);
        assert_eq!(failed.activation_epoch, starting.activation_epoch + 1);
        let second_retry_at = first_retry_at
            .checked_add((PLUGIN_FAILURE_BACKOFF_START_SECONDS * 2).seconds())
            .unwrap();
        assert_eq!(failed.next_retry_at, Some(second_retry_at));

        failed = retry_due(&mut connection, &failed, second_retry_at).unwrap();
        let retry_epoch = failed.activation_epoch;
        assert_eq!(failed.failure_count, 2);
        failed = record_failure(
            &mut connection,
            &failed,
            PluginAttemptFailureCause::Timeout,
            second_retry_at,
        )
        .unwrap();
        assert_eq!(failed.runtime_state, PluginRuntimeState::Suspended);
        assert_eq!(failed.failure_count, 3);
        assert_eq!(failed.activation_epoch, retry_epoch);
        assert!(!failed.desired_enabled);
        assert_eq!(failed.next_retry_at, None);
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();

        assert_eq!(
            connection
                .query_row::<i64, _, _>(
                    "SELECT global_revision FROM app_state WHERE singleton = 1",
                    [],
                    |row| row.get(0),
                )
                .unwrap(),
            revision_before + 5
        );
        let manual = retry_plugin(
            &mut connection,
            &store,
            OperationId::new(),
            failed.plugin_id.clone(),
            second_retry_at,
        )
        .unwrap();
        assert_eq!(manual.event.revision, (revision_before + 6) as u64);
        let rearmed = get_installed_plugin(&connection, failed.plugin_id).unwrap();
        assert_eq!(rearmed.runtime_state, PluginRuntimeState::Starting);
        assert_eq!(rearmed.activation_epoch, failed.activation_epoch + 1);
        assert_eq!(rearmed.failure_count, 0);
        assert_eq!(rearmed.last_error_code, None);
        assert_eq!(rearmed.next_retry_at, None);
    }

    #[test]
    fn activation_cannot_overtake_starting_catch_up_reserved_or_effect_work() {
        for effect_committing in [false, true] {
            let profile = TestProfile::new();
            let mut connection = profile.connection();
            let store = PluginPackageStore::open(&profile.path).unwrap();
            let now = Timestamp::constant(1_800_000_198, i32::from(effect_committing));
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
            task_ops::create_task(
                &mut connection,
                OperationId::new(),
                TaskId::new(),
                TaskDraft::new(TaskTitle::new("Activation blocker").unwrap()),
                now,
            )
            .unwrap();
            let operation_id = OperationId::new();
            let authorized = authorized_retained_event_reservation(
                &connection,
                &plugin,
                operation_id,
                PluginDeliveryMode::StartingCatchUp,
            );
            reserve_authorized_plugin_invocation(&mut connection, authorized.clone(), now).unwrap();
            if effect_committing {
                transition_authorized_plugin_invocation(
                    &mut connection,
                    AuthorizedTransitionPluginInvocationRequest {
                        request: TransitionPluginInvocationRequest {
                            operation_id,
                            plugin_id: plugin.plugin_id.clone(),
                            package_generation: plugin.package_generation,
                            activation_epoch: plugin.activation_epoch,
                            expected_state: PluginInvocationState::Reserved,
                            next_state: PluginInvocationState::EffectCommitting,
                        },
                        delivery: authorized.delivery.clone(),
                    },
                    now,
                )
                .unwrap();
            }
            connection
                .execute(
                    "UPDATE plugin_event_cursors
                     SET revision = (SELECT global_revision FROM app_state WHERE singleton = 1),
                         resync_required = 0, updated_at = ?2
                     WHERE plugin_id = ?1",
                    params![plugin.plugin_id.as_str(), now.to_string()],
                )
                .unwrap();
            assert_eq!(
                complete_plugin_activation(
                    &mut connection,
                    OperationId::new(),
                    CompletePluginActivationRequest {
                        plugin_id: plugin.plugin_id.clone(),
                        package_generation: plugin.package_generation,
                        activation_epoch: plugin.activation_epoch,
                    },
                    now,
                )
                .unwrap_err(),
                RepositoryError::Conflict
            );
            assert_eq!(
                get_installed_plugin(&connection, plugin.plugin_id.clone())
                    .unwrap()
                    .runtime_state,
                PluginRuntimeState::Starting
            );
            if effect_committing {
                assert_eq!(
                    commit_invocation_for_test(
                        &mut connection,
                        plan(CommitPluginInvocationRequest {
                            invocation_operation_id: operation_id,
                            plugin_id: plugin.plugin_id.clone(),
                            package_generation: plugin.package_generation,
                            activation_epoch: plugin.activation_epoch,
                            outcome: PluginInvocationPublicOutcome::Completed,
                            child_operation_id: None,
                            domain_effect: None,
                            kv_patch: None,
                            resync_kv: None,
                            cursor: Some(event_cursor_request(&plugin, &authorized.delivery)),
                            resync_session: None,
                        }),
                        now,
                    )
                    .unwrap_err(),
                    RepositoryError::Conflict
                );
            } else {
                assert_eq!(
                    transition_invocation_for_test(
                        &mut connection,
                        TransitionPluginInvocationRequest {
                            operation_id,
                            plugin_id: plugin.plugin_id,
                            package_generation: plugin.package_generation,
                            activation_epoch: plugin.activation_epoch,
                            expected_state: PluginInvocationState::Reserved,
                            next_state: PluginInvocationState::EffectCommitting,
                        },
                        now,
                    )
                    .unwrap_err(),
                    RepositoryError::Conflict
                );
            }
        }
    }

    #[test]
    fn activation_requires_exact_starting_epoch_and_ready_cursor() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_199, 0);
        let installed = install_fixture(&mut connection, &store, now);
        set_plugin_desired_enabled(
            &mut connection,
            &store,
            OperationId::new(),
            installed.plugin_id.clone(),
            true,
            now,
        )
        .unwrap();
        connection
            .execute(
                "UPDATE plugins SET failure_count = 1, last_error_code = 'timeout'
                 WHERE plugin_id = ?1 AND runtime_state = 'starting'",
                [installed.plugin_id.as_str()],
            )
            .unwrap();
        let starting = get_installed_plugin(&connection, installed.plugin_id).unwrap();
        let operation_id = OperationId::new();
        let request = CompletePluginActivationRequest {
            plugin_id: starting.plugin_id.clone(),
            package_generation: starting.package_generation,
            activation_epoch: starting.activation_epoch,
        };
        assert_eq!(
            complete_plugin_activation(&mut connection, operation_id, request.clone(), now)
                .unwrap_err(),
            RepositoryError::Conflict
        );
        connection
            .execute(
                "UPDATE plugin_event_cursors
                 SET resync_required = 0, updated_at = ?2 WHERE plugin_id = ?1",
                params![starting.plugin_id.as_str(), now.to_string()],
            )
            .unwrap();
        assert_eq!(
            complete_plugin_activation(&mut connection, operation_id, request.clone(), now)
                .unwrap_err(),
            RepositoryError::Conflict
        );
        connection
            .execute(
                "UPDATE plugin_event_cursors
                 SET revision = (SELECT global_revision FROM app_state WHERE singleton = 1),
                     updated_at = ?2 WHERE plugin_id = ?1",
                params![starting.plugin_id.as_str(), now.to_string()],
            )
            .unwrap();
        let completed =
            complete_plugin_activation(&mut connection, operation_id, request.clone(), now)
                .unwrap();
        assert!(completed.newly_committed);
        assert!(
            !complete_plugin_activation(&mut connection, operation_id, request.clone(), now)
                .unwrap()
                .newly_committed
        );
        let mut changed_request = request;
        changed_request.activation_epoch += 1;
        assert_eq!(
            complete_plugin_activation(&mut connection, operation_id, changed_request, now)
                .unwrap_err(),
            RepositoryError::IdempotencyMismatch
        );
        let active = get_installed_plugin(&connection, starting.plugin_id.clone()).unwrap();
        assert_eq!(active.runtime_state, PluginRuntimeState::Active);
        assert_eq!(active.activation_epoch, starting.activation_epoch);
        assert_eq!(active.failure_count, 0);
        assert_eq!(active.last_error_code, None);
        assert_eq!(active.next_retry_at, None);
        let cursor = get_plugin_cursor(&connection, starting.plugin_id).unwrap();
        assert_eq!(cursor.revision, completed.event.revision);
        assert!(!cursor.resync_required);
    }

    #[test]
    fn startup_reconciliation_preserves_due_failure_series_before_retry() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_200, 0);
        let installed = install_fixture(&mut connection, &store, now);
        set_plugin_desired_enabled(
            &mut connection,
            &store,
            OperationId::new(),
            installed.plugin_id.clone(),
            true,
            now,
        )
        .unwrap();
        let starting = get_installed_plugin(&connection, installed.plugin_id).unwrap();
        let degraded = record_failure(
            &mut connection,
            &starting,
            PluginAttemptFailureCause::Timeout,
            now,
        )
        .unwrap();
        let retry_at = degraded.next_retry_at.unwrap();
        let revision_before: i64 = connection
            .query_row(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let restart_at = retry_at.checked_add(1.seconds()).unwrap();
        reconcile_packages(&mut connection, &store, restart_at).unwrap();
        let recovered = get_installed_plugin(&connection, degraded.plugin_id.clone()).unwrap();
        assert_eq!(recovered.runtime_state, PluginRuntimeState::Degraded);
        assert_eq!(recovered.failure_count, 1);
        assert_eq!(recovered.last_error_code.as_deref(), Some("timeout"));
        assert_eq!(recovered.next_retry_at, Some(retry_at));
        assert_eq!(recovered.activation_epoch, degraded.activation_epoch + 1);
        assert_eq!(
            connection
                .query_row::<i64, _, _>(
                    "SELECT global_revision FROM app_state WHERE singleton = 1",
                    [],
                    |row| row.get(0),
                )
                .unwrap(),
            revision_before
        );

        drop(connection);
        let mut connection = profile.connection();
        let reopened = get_installed_plugin(&connection, recovered.plugin_id.clone()).unwrap();
        assert_eq!(reopened, recovered);

        let retried = retry_due(&mut connection, &reopened, restart_at).unwrap();
        assert_eq!(retried.runtime_state, PluginRuntimeState::Starting);
        assert_eq!(retried.failure_count, 1);
        assert_eq!(retried.activation_epoch, recovered.activation_epoch + 1);
        assert_eq!(retried.last_error_code.as_deref(), Some("timeout"));
        assert_eq!(retried.next_retry_at, None);
        let event =
            load_exact_retained_event(&connection, global_revision(&connection).unwrap()).unwrap();
        assert_eq!(event.event_type.as_str(), EventType::PLUGIN_RETRY_REQUESTED);
        assert_eq!(
            event.snapshot,
            Some(ResourceSnapshot::plugin(retried.summary()))
        );
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
    }

    #[test]
    fn graph_fence_is_atomic_sorted_replayable_and_preserves_http_ambiguity() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_700_000_000, 0);
        let root = install_named_fixture(&mut connection, &store, "aaa-root", Vec::new(), now);
        let sibling =
            install_named_fixture(&mut connection, &store, "bbb-sibling", Vec::new(), now);
        let sibling = grant_capabilities(
            &mut connection,
            &sibling,
            &[Capability::Commands, Capability::Http],
            now,
        );
        let dependent = install_named_fixture(
            &mut connection,
            &store,
            "ccc-dependent",
            vec![Dependency {
                id: "aaa-root".to_owned(),
                requirement: "^1.0".to_owned(),
                services: Vec::new(),
            }],
            now,
        );
        let root = activate_plugin(&mut connection, &store, &root, now);
        let sibling = activate_plugin(&mut connection, &store, &sibling, now);
        set_plugin_desired_enabled(
            &mut connection,
            &store,
            OperationId::new(),
            dependent.plugin_id.clone(),
            true,
            now,
        )
        .unwrap();
        let dependent = get_installed_plugin(&connection, dependent.plugin_id).unwrap();
        connection
            .execute(
                "UPDATE plugins SET runtime_state = 'starting', failure_count = 2,
                     last_error_code = 'timeout', next_retry_at = NULL
                 WHERE plugin_id = ?1",
                [root.plugin_id.as_str()],
            )
            .unwrap();
        let root = get_installed_plugin(&connection, root.plugin_id).unwrap();
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();

        let http_operation = OperationId::new();
        let delivery_operation_id = OperationId::new();
        reserve_invocation_for_test(
            &mut connection,
            ReservePluginInvocationRequest {
                operation_id: http_operation,
                plugin_id: sibling.plugin_id.clone(),
                package_generation: sibling.package_generation,
                activation_epoch: sibling.activation_epoch,
                hook_kind: PluginHookKind::InvokeCommand,
                entry: PluginManifestEntry::Command {
                    command_id: PluginId::parse("run").unwrap(),
                },
                request_sha256: Sha256Digest::of(b"graph-fence-http"),
                delivery_operation_id,
                resync_session: None,
            },
            now,
        )
        .unwrap();
        transition_invocation_for_test(
            &mut connection,
            TransitionPluginInvocationRequest {
                operation_id: http_operation,
                plugin_id: sibling.plugin_id.clone(),
                package_generation: sibling.package_generation,
                activation_epoch: sibling.activation_epoch,
                expected_state: PluginInvocationState::Reserved,
                next_state: PluginInvocationState::DispatchingHttp,
            },
            now,
        )
        .unwrap();

        let entries = vec![
            PluginGraphFenceEntry {
                plugin_id: root.plugin_id.clone(),
                package_generation: root.package_generation,
                activation_epoch: root.activation_epoch,
                cause: PluginGraphFenceCause::ChildFatal,
                disposition: PluginGraphFenceDisposition::Failing,
            },
            PluginGraphFenceEntry {
                plugin_id: sibling.plugin_id.clone(),
                package_generation: sibling.package_generation,
                activation_epoch: sibling.activation_epoch,
                cause: PluginGraphFenceCause::SessionLost,
                disposition: PluginGraphFenceDisposition::LoadedSibling,
            },
            PluginGraphFenceEntry {
                plugin_id: dependent.plugin_id.clone(),
                package_generation: dependent.package_generation,
                activation_epoch: dependent.activation_epoch,
                cause: PluginGraphFenceCause::DependencyFailed,
                disposition: PluginGraphFenceDisposition::SkippedDependent,
            },
        ];
        let revision_before: i64 = connection
            .query_row(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();

        assert_eq!(
            fence_plugin_graph(
                &mut connection,
                PluginGraphFenceRequest {
                    operation_id: OperationId::new(),
                    host_session_id: "not-a-session".to_owned(),
                    entries: entries.clone(),
                },
                now,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );
        let mut invalid_role_entries = entries.clone();
        invalid_role_entries[1].disposition = PluginGraphFenceDisposition::Failing;
        assert_eq!(
            fence_plugin_graph(
                &mut connection,
                PluginGraphFenceRequest {
                    operation_id: OperationId::new(),
                    host_session_id: OperationId::new().to_string(),
                    entries: invalid_role_entries,
                },
                now,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );
        let mut multiple_failing_entries = entries.clone();
        multiple_failing_entries[1].cause = PluginGraphFenceCause::ChildFatal;
        multiple_failing_entries[1].disposition = PluginGraphFenceDisposition::Failing;
        assert_eq!(
            fence_plugin_graph(
                &mut connection,
                PluginGraphFenceRequest {
                    operation_id: OperationId::new(),
                    host_session_id: OperationId::new().to_string(),
                    entries: multiple_failing_entries,
                },
                now,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );
        let mut triggerless_with_skipped_entries = entries.clone();
        triggerless_with_skipped_entries[0].cause = PluginGraphFenceCause::SessionLost;
        triggerless_with_skipped_entries[0].disposition =
            PluginGraphFenceDisposition::LoadedSibling;
        assert_eq!(
            fence_plugin_graph(
                &mut connection,
                PluginGraphFenceRequest {
                    operation_id: OperationId::new(),
                    host_session_id: OperationId::new().to_string(),
                    entries: triggerless_with_skipped_entries,
                },
                now,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );
        let mut duplicate_entries = entries.clone();
        duplicate_entries[1] = duplicate_entries[0].clone();
        assert_eq!(
            fence_plugin_graph(
                &mut connection,
                PluginGraphFenceRequest {
                    operation_id: OperationId::new(),
                    host_session_id: OperationId::new().to_string(),
                    entries: duplicate_entries,
                },
                now,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );

        let mut stale_entries = entries.clone();
        stale_entries[1].package_generation += 1;
        assert_eq!(
            fence_plugin_graph(
                &mut connection,
                PluginGraphFenceRequest {
                    operation_id: OperationId::new(),
                    host_session_id: OperationId::new().to_string(),
                    entries: stale_entries,
                },
                now,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );
        let mut stale_entries = entries.clone();
        stale_entries[1].activation_epoch += 1;
        let stale_operation = OperationId::new();
        assert_eq!(
            fence_plugin_graph(
                &mut connection,
                PluginGraphFenceRequest {
                    operation_id: stale_operation,
                    host_session_id: OperationId::new().to_string(),
                    entries: stale_entries,
                },
                now,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );
        assert_eq!(
            connection
                .query_row::<i64, _, _>(
                    "SELECT global_revision FROM app_state WHERE singleton = 1",
                    [],
                    |row| row.get(0),
                )
                .unwrap(),
            revision_before
        );
        assert_eq!(
            connection
                .query_row::<i64, _, _>(
                    "SELECT COUNT(*) FROM operation_receipts WHERE operation_id = ?1",
                    [stale_operation.to_string()],
                    |row| row.get(0),
                )
                .unwrap(),
            0
        );
        for expected in [&root, &sibling, &dependent] {
            let stored = get_installed_plugin(&connection, expected.plugin_id.clone()).unwrap();
            assert_eq!(stored.activation_epoch, expected.activation_epoch);
            assert_eq!(stored.runtime_state, expected.runtime_state);
            assert_eq!(stored.failure_count, expected.failure_count);
        }

        connection
            .execute(
                "UPDATE plugins SET activation_epoch = ?2 WHERE plugin_id = ?1",
                params![dependent.plugin_id.as_str(), i64::MAX],
            )
            .unwrap();
        let mut epoch_overflow_entries = entries.clone();
        epoch_overflow_entries[2].activation_epoch = i64::MAX as u64;
        assert!(matches!(
            fence_plugin_graph(
                &mut connection,
                PluginGraphFenceRequest {
                    operation_id: OperationId::new(),
                    host_session_id: OperationId::new().to_string(),
                    entries: epoch_overflow_entries,
                },
                now,
            ),
            Err(RepositoryError::Storage(_))
        ));
        connection
            .execute(
                "UPDATE plugins SET activation_epoch = ?2 WHERE plugin_id = ?1",
                params![
                    dependent.plugin_id.as_str(),
                    as_i64(dependent.activation_epoch, "activation epoch").unwrap()
                ],
            )
            .unwrap();
        assert_eq!(
            connection
                .query_row::<i64, _, _>(
                    "SELECT global_revision FROM app_state WHERE singleton = 1",
                    [],
                    |row| row.get(0),
                )
                .unwrap(),
            revision_before
        );

        let mut invalid_dependency_entries = entries.clone();
        invalid_dependency_entries[1].cause = PluginGraphFenceCause::DependencyFailed;
        invalid_dependency_entries[1].disposition = PluginGraphFenceDisposition::SkippedDependent;
        assert_eq!(
            fence_plugin_graph(
                &mut connection,
                PluginGraphFenceRequest {
                    operation_id: OperationId::new(),
                    host_session_id: OperationId::new().to_string(),
                    entries: invalid_dependency_entries,
                },
                now,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );
        let mut overflow_entries = entries.clone();
        while overflow_entries.len() <= PLUGIN_GRAPH_FENCE_ENTRIES_MAX {
            let index = overflow_entries.len();
            overflow_entries.push(PluginGraphFenceEntry {
                plugin_id: PluginId::parse(format!("overflow-{index:02}")).unwrap(),
                package_generation: 1,
                activation_epoch: 1,
                cause: PluginGraphFenceCause::SessionLost,
                disposition: PluginGraphFenceDisposition::LoadedSibling,
            });
        }
        assert_eq!(
            fence_plugin_graph(
                &mut connection,
                PluginGraphFenceRequest {
                    operation_id: OperationId::new(),
                    host_session_id: OperationId::new().to_string(),
                    entries: overflow_entries,
                },
                now,
            )
            .unwrap_err(),
            RepositoryError::OperationTooLarge
        );

        let operation_id = OperationId::new();
        let host_session_id = OperationId::new().to_string();
        let request = PluginGraphFenceRequest {
            operation_id,
            host_session_id: host_session_id.clone(),
            entries,
        };
        let outcome = fence_plugin_graph(&mut connection, request.clone(), now).unwrap();
        assert!(outcome.mutation.newly_committed);
        assert_eq!(outcome.host_session_id, host_session_id);
        assert_eq!(outcome.results.len(), 3);
        assert!(
            outcome
                .results
                .windows(2)
                .all(|pair| pair[0].plugin_id < pair[1].plugin_id)
        );
        assert_eq!(
            outcome.mutation.event.affected.plugin_ids,
            outcome
                .results
                .iter()
                .map(|result| result.plugin_id.clone())
                .collect::<Vec<_>>()
        );
        assert_eq!(
            outcome.mutation.event.revision,
            (revision_before + 1) as u64
        );
        for entry in &outcome.results {
            assert_eq!(
                entry.new_activation_epoch,
                entry.expected_activation_epoch + 1
            );
            if entry.plugin_id.as_str() == "aaa-root" {
                assert_eq!(entry.prior_runtime_state, PluginRuntimeState::Starting);
                assert_eq!(entry.target_runtime_state, PluginRuntimeState::Suspended);
                assert_eq!(entry.failure_count, 3);
                assert!(!entry.desired_enabled);
            } else {
                assert_eq!(entry.target_runtime_state, PluginRuntimeState::Degraded);
                assert_eq!(entry.failure_count, 1);
                assert!(entry.desired_enabled);
            }
        }
        let ambiguous = load_invocation(&connection, http_operation).unwrap();
        assert_eq!(ambiguous.state, PluginInvocationState::AmbiguousHttp);
        assert_eq!(ambiguous.activation_epoch, sibling.activation_epoch + 1);
        assert_eq!(ambiguous.delivery_operation_id, delivery_operation_id);
        assert_eq!(ambiguous.error_code.as_deref(), Some("http_ambiguous"));

        let (stored_request, stored_response): (String, String) = connection
            .query_row(
                "SELECT request_json, response_json FROM operation_receipts
                 WHERE operation_id = ?1",
                [operation_id.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        let stored_request: PluginGraphFenceReceiptRequest =
            serde_json::from_str(&stored_request).unwrap();
        let stored_response: PluginGraphFenceOutcome =
            serde_json::from_str(&stored_response).unwrap();
        assert_eq!(stored_request.results, stored_response.results);
        assert_eq!(stored_request.results, outcome.results);

        let replay = fence_plugin_graph(&mut connection, request.clone(), now).unwrap();
        assert_eq!(replay, outcome);
        assert!(!replay.mutation.newly_committed);
        let mut changed_request = request.clone();
        changed_request.host_session_id = OperationId::new().to_string();
        assert_eq!(
            fence_plugin_graph(&mut connection, changed_request, now).unwrap_err(),
            RepositoryError::IdempotencyMismatch
        );
        assert_eq!(
            connection
                .query_row::<i64, _, _>(
                    "SELECT global_revision FROM app_state WHERE singleton = 1",
                    [],
                    |row| row.get(0),
                )
                .unwrap(),
            revision_before + 1
        );
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();

        let (canonical_request, canonical_response): (String, String) = connection
            .query_row(
                "SELECT request_json, response_json FROM operation_receipts
                 WHERE operation_id = ?1",
                [operation_id.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();

        let mut multiple_failing_request: PluginGraphFenceReceiptRequest =
            serde_json::from_str(&canonical_request).unwrap();
        let mut multiple_failing_response: PluginGraphFenceOutcome =
            serde_json::from_str(&canonical_response).unwrap();
        multiple_failing_request.results[1].cause = PluginGraphFenceCause::ChildFatal;
        multiple_failing_request.results[1].disposition = PluginGraphFenceDisposition::Failing;
        multiple_failing_response.results[1].cause = PluginGraphFenceCause::ChildFatal;
        multiple_failing_response.results[1].disposition = PluginGraphFenceDisposition::Failing;
        let multiple_failing_request = canonical_json(&multiple_failing_request).unwrap();
        let multiple_failing_response = canonical_json(&multiple_failing_response).unwrap();
        assert!(
            validate_plugin_graph_fence_receipt(
                operation_id,
                &multiple_failing_request,
                &multiple_failing_response,
            )
            .is_err()
        );
        connection
            .execute(
                "UPDATE operation_receipts SET request_json = ?2, response_json = ?3
                 WHERE operation_id = ?1",
                params![
                    operation_id.to_string(),
                    multiple_failing_request,
                    multiple_failing_response
                ],
            )
            .unwrap();
        assert!(crate::backup_ops::create_backup(&connection, &profile.path).is_err());
        connection
            .execute(
                "UPDATE operation_receipts SET request_json = ?2, response_json = ?3
                 WHERE operation_id = ?1",
                params![
                    operation_id.to_string(),
                    &canonical_request,
                    &canonical_response
                ],
            )
            .unwrap();

        let mut corrupt_request: PluginGraphFenceReceiptRequest =
            serde_json::from_str(&canonical_request).unwrap();
        corrupt_request.host_session_id = OperationId::new().to_string();
        connection
            .execute(
                "UPDATE operation_receipts SET request_json = ?2 WHERE operation_id = ?1",
                params![
                    operation_id.to_string(),
                    canonical_json(&corrupt_request).unwrap()
                ],
            )
            .unwrap();
        assert!(crate::backup_ops::create_backup(&connection, &profile.path).is_err());
        connection
            .execute(
                "UPDATE operation_receipts SET request_json = ?2 WHERE operation_id = ?1",
                params![operation_id.to_string(), canonical_request],
            )
            .unwrap();

        let mut corrupt_response: PluginGraphFenceOutcome =
            serde_json::from_str(&canonical_response).unwrap();
        corrupt_response.results[0].new_activation_epoch += 1;
        connection
            .execute(
                "UPDATE operation_receipts SET response_json = ?2 WHERE operation_id = ?1",
                params![
                    operation_id.to_string(),
                    canonical_json(&corrupt_response).unwrap()
                ],
            )
            .unwrap();
        assert!(crate::backup_ops::create_backup(&connection, &profile.path).is_err());
        connection
            .execute(
                "UPDATE operation_receipts SET response_json = ?2 WHERE operation_id = ?1",
                params![operation_id.to_string(), &canonical_response],
            )
            .unwrap();

        let mut corrupt_response_event: PluginGraphFenceOutcome =
            serde_json::from_str(&canonical_response).unwrap();
        corrupt_response_event.mutation.event.operation_id = OperationId::new();
        connection
            .execute(
                "UPDATE operation_receipts SET response_json = ?2 WHERE operation_id = ?1",
                params![
                    operation_id.to_string(),
                    canonical_json(&corrupt_response_event).unwrap()
                ],
            )
            .unwrap();
        assert!(crate::backup_ops::create_backup(&connection, &profile.path).is_err());
        connection
            .execute(
                "UPDATE operation_receipts SET response_json = ?2 WHERE operation_id = ?1",
                params![operation_id.to_string(), canonical_response],
            )
            .unwrap();
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
        let (validated_request, validated_response): (String, String) = connection
            .query_row(
                "SELECT request_json, response_json FROM operation_receipts
                 WHERE operation_id = ?1",
                [operation_id.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        validate_plugin_graph_fence_receipt(operation_id, &validated_request, &validated_response)
            .unwrap();
        let backup = crate::backup_ops::create_backup(&connection, &profile.path).unwrap();
        let candidate = crate::backup_ops::prepare_restore(&profile.path, backup).unwrap();
        let candidate_connection = Connection::open(candidate.path()).unwrap();
        crate::backup_ops::create_backup(&candidate_connection, &profile.path).unwrap();
        drop(candidate_connection);
        drop(candidate);

        drop(connection);
        let mut connection = profile.connection();
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
        let reopened_replay = fence_plugin_graph(&mut connection, request, now).unwrap();
        assert_eq!(reopened_replay, outcome);
        assert!(!reopened_replay.mutation.newly_committed);

        let dependent =
            get_installed_plugin(&connection, PluginId::parse("ccc-dependent").unwrap()).unwrap();
        let due = dependent.next_retry_at.unwrap();
        let dependent = retry_due(&mut connection, &dependent, due).unwrap();
        connection
            .execute(
                "UPDATE plugin_event_cursors
                 SET event_epoch = (SELECT event_epoch FROM app_state WHERE singleton = 1),
                     revision = (SELECT global_revision FROM app_state WHERE singleton = 1),
                     resync_required = 0, updated_at = ?2 WHERE plugin_id = ?1",
                params![dependent.plugin_id.as_str(), due.to_string()],
            )
            .unwrap();
        assert_eq!(
            complete_plugin_activation(
                &mut connection,
                OperationId::new(),
                CompletePluginActivationRequest {
                    plugin_id: dependent.plugin_id,
                    package_generation: dependent.package_generation,
                    activation_epoch: dependent.activation_epoch,
                },
                due,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );
    }

    #[test]
    fn reconciliation_disables_corrupt_authority_without_global_event() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_200, 0);
        let plugin = install_fixture(&mut connection, &store, now);
        let revision: i64 = connection
            .query_row(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        fs::write(store.package_path(&plugin.package_sha256), b"corrupt").unwrap();

        let report = reconcile_packages(&mut connection, &store, now).unwrap();
        assert_eq!(report.disabled, vec![plugin.plugin_id.clone()]);
        let quarantined = get_installed_plugin(&connection, plugin.plugin_id.clone()).unwrap();
        assert_eq!(quarantined.activation_epoch, plugin.activation_epoch + 1);
        assert!(!quarantined.desired_enabled);
        assert_eq!(
            quarantined.runtime_state,
            PluginRuntimeState::ReverifyRequired
        );
        assert_eq!(quarantined.failure_count, 3);
        reconcile_packages(&mut connection, &store, now).unwrap();
        assert_eq!(
            get_installed_plugin(&connection, plugin.plugin_id)
                .unwrap()
                .activation_epoch,
            quarantined.activation_epoch
        );
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
        let after_revision: i64 = connection
            .query_row(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(after_revision, revision);
    }
}
