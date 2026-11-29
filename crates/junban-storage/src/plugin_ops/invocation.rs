//! Invocation authorization, atomic effects, and exact terminal receipts.

use super::resync::{
    advance_cursor_in_transaction, load_plugin_cursor, validate_resync_session,
    verify_retained_event_source,
};
use super::{
    apply_kv_patch, apply_kv_replacement, as_i64, dependent_closure, derived_operation_id,
    force_suspend_plugin, has_capability, list_plugin_grants, load_installed_plugin, load_plugins,
    next_activation_epoch, parse_timestamp, parse_u64, plugin_effect, validate_kv_patch_quota,
    validate_kv_replacement,
};
use crate::rows::storage_error;
use crate::tx::{
    after_mutation_commit, canonical_json, cleanup_expired_receipts, mutate_in_transaction,
    read_receipt_response, write_receipt_response_in_transaction,
};
use crate::{catalog_ops, task_ops};
use jiff::{Timestamp, ToSpan};
use junban_app::{
    ApplicationMutationUnitOfWork, AuthorizedPlannedPluginInvocationCommit,
    AuthorizedReservePluginInvocationRequest, AuthorizedTransitionPluginInvocationRequest,
    CommittedMutation, CommittedPluginInvocation, CompletePluginInvocationRequest, EventType,
    InstalledPlugin, PLUGIN_INVOCATION_MATERIAL_BYTES_MAX,
    PLUGIN_INVOCATION_MATERIAL_PER_PLUGIN_BYTES_MAX, PLUGIN_INVOCATION_RETENTION_DAYS,
    PLUGIN_INVOCATIONS_MAX, PLUGIN_INVOCATIONS_PER_PLUGIN_MAX, PlannedPluginInvocationCommit,
    PluginDeliveryMode, PluginGuestEffectRejection, PluginHookKind, PluginInvocation,
    PluginInvocationDelivery, PluginInvocationDeliveryCheck, PluginInvocationPublicOutcome,
    PluginInvocationState, PluginInvocationTerminalKind, PluginManifestEntry,
    PluginManifestEntrySelector, PluginOperatorRequestIdentity, PluginResyncKvCommit,
    PluginRuntimeState, RepositoryError, ReservePluginInvocationRequest, ReservedPluginInvocation,
    TransitionPluginInvocationRequest, plugin_invocation_request_hash,
    plugin_manifest_entry_authority, plugin_resync_request_hash,
};
use junban_domain::{OperationId, ProjectId, TagId, TaskId};
use junban_plugin_sdk::{Capability, EventKind, PermissionScope, PluginId, Sha256Digest};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};

fn invocation_state(value: &str) -> Result<PluginInvocationState, RepositoryError> {
    match value {
        "reserved" => Ok(PluginInvocationState::Reserved),
        "dispatching_http" => Ok(PluginInvocationState::DispatchingHttp),
        "effect_committing" => Ok(PluginInvocationState::EffectCommitting),
        "ambiguous_http" => Ok(PluginInvocationState::AmbiguousHttp),
        _ => Err(RepositoryError::Storage(
            "invalid plugin invocation state".to_owned(),
        )),
    }
}

const fn invocation_state_name(value: PluginInvocationState) -> &'static str {
    match value {
        PluginInvocationState::Reserved => "reserved",
        PluginInvocationState::DispatchingHttp => "dispatching_http",
        PluginInvocationState::EffectCommitting => "effect_committing",
        PluginInvocationState::AmbiguousHttp => "ambiguous_http",
    }
}

pub(super) fn hook_kind(value: &str) -> Result<PluginHookKind, RepositoryError> {
    match value {
        "invoke_command" => Ok(PluginHookKind::InvokeCommand),
        "handle_event" => Ok(PluginHookKind::HandleEvent),
        "handle_surface_action" => Ok(PluginHookKind::HandleSurfaceAction),
        "resync" => Ok(PluginHookKind::Resync),
        _ => Err(RepositoryError::Storage(
            "invalid plugin invocation hook".to_owned(),
        )),
    }
}

const fn hook_kind_name(value: PluginHookKind) -> &'static str {
    match value {
        PluginHookKind::InvokeCommand => "invoke_command",
        PluginHookKind::HandleEvent => "handle_event",
        PluginHookKind::HandleSurfaceAction => "handle_surface_action",
        PluginHookKind::Resync => "resync",
    }
}

pub(super) fn load_invocation(
    connection: &Connection,
    operation_id: OperationId,
) -> Result<PluginInvocation, RepositoryError> {
    connection
        .query_row(
            "SELECT plugin_id, package_generation, activation_epoch, hook_kind,
                    entry_id, request_hash, delivery_id, state, error_code,
                    created_at, updated_at, retain_until
             FROM plugin_invocations WHERE operation_id = ?1",
            [operation_id.to_string()],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, Option<String>>(8)?,
                    row.get::<_, String>(9)?,
                    row.get::<_, String>(10)?,
                    row.get::<_, String>(11)?,
                ))
            },
        )
        .optional()
        .map_err(storage_error)?
        .ok_or(RepositoryError::NotFound)
        .and_then(
            |(
                plugin_id,
                package_generation,
                activation_epoch,
                hook,
                entry_id,
                request_sha256,
                delivery_operation_id,
                state,
                error_code,
                created_at,
                updated_at,
                retain_until,
            )| {
                if error_code
                    .as_deref()
                    .is_some_and(|code| !crate::plugin_validation::valid_error_code(code))
                {
                    return Err(RepositoryError::Storage(
                        "invalid invocation failure code".to_owned(),
                    ));
                }
                let plugin_id = PluginId::parse(plugin_id).map_err(storage_error)?;
                let hook_kind = hook_kind(&hook)?;
                let persisted_entry = PluginId::parse(entry_id).map_err(storage_error)?;
                let plugin = load_installed_plugin(connection, &plugin_id)?;
                let entry = plugin_manifest_entry_authority(
                    &plugin.manifest,
                    hook_kind,
                    PluginManifestEntrySelector::Persisted(&persisted_entry),
                )
                .ok_or_else(|| {
                    RepositoryError::Storage("invalid plugin invocation entry".to_owned())
                })?
                .entry;
                Ok(PluginInvocation {
                    operation_id,
                    plugin_id,
                    package_generation: parse_u64(package_generation, "invocation generation")?,
                    activation_epoch: parse_u64(activation_epoch, "invocation epoch")?,
                    hook_kind,
                    entry,
                    request_sha256: Sha256Digest::parse(request_sha256).map_err(storage_error)?,
                    delivery_operation_id: OperationId::parse(&delivery_operation_id)
                        .map_err(storage_error)?,
                    state: invocation_state(&state)?,
                    error_code,
                    created_at: parse_timestamp(&created_at, "invocation created timestamp")?,
                    updated_at: parse_timestamp(&updated_at, "invocation updated timestamp")?,
                    retain_until: parse_timestamp(&retain_until, "invocation retention timestamp")?,
                })
            },
        )
}

fn resource_health_operation_id(operation_id: OperationId) -> OperationId {
    derived_operation_id(
        b"junban.plugin.resource-health.v1\0",
        operation_id.as_uuid().as_bytes(),
    )
}

#[derive(Serialize)]
struct ResourceHealthReceiptRequest<'a> {
    op: &'static str,
    invocation: &'a ReservePluginInvocationRequest,
}

fn resource_health_request_json(
    request: &ReservePluginInvocationRequest,
) -> Result<String, RepositoryError> {
    canonical_json(&ResourceHealthReceiptRequest {
        op: "suspend_plugin_resource_limit",
        invocation: request,
    })
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct InvocationReceiptExecution {
    pub(crate) plugin_id: PluginId,
    pub(crate) package_generation: u64,
    pub(crate) host_session_id: Option<OperationId>,
    pub(crate) activation_epoch: u64,
    pub(crate) hook_kind: PluginHookKind,
    pub(crate) entry: PluginManifestEntry,
    pub(crate) request_sha256: Sha256Digest,
    pub(crate) delivery_operation_id: OperationId,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct InvocationReceiptRequest {
    pub(crate) op: String,
    pub(crate) stable: PluginOperatorRequestIdentity,
    pub(crate) executed: InvocationReceiptExecution,
}

fn invocation_receipt_request_json(
    operation_id: OperationId,
    payload_sha256: Sha256Digest,
    executed: InvocationReceiptExecution,
) -> Result<String, RepositoryError> {
    let persisted_entry_id = junban_app::plugin_manifest_entry_persisted_id(&executed.entry)
        .ok_or(RepositoryError::Conflict)?;
    let stable = PluginOperatorRequestIdentity::new(
        operation_id,
        executed.plugin_id.clone(),
        executed.hook_kind,
        persisted_entry_id,
        payload_sha256,
    )?;
    canonical_json(&InvocationReceiptRequest {
        op: "plugin_invocation_terminal".to_owned(),
        stable,
        executed,
    })
}

fn reservation_receipt_request_json(
    request: &ReservePluginInvocationRequest,
    delivery: Option<&PluginInvocationDelivery>,
) -> Result<String, RepositoryError> {
    let payload_sha256 = delivery.map_or_else(
        || request.request_sha256.clone(),
        |delivery| delivery.authority.payload_sha256.clone(),
    );
    invocation_receipt_request_json(
        request.operation_id,
        payload_sha256,
        InvocationReceiptExecution {
            plugin_id: request.plugin_id.clone(),
            package_generation: request.package_generation,
            host_session_id: delivery.map(|delivery| delivery.authority.host_session_id),
            activation_epoch: request.activation_epoch,
            hook_kind: request.hook_kind,
            entry: request.entry.clone(),
            request_sha256: request.request_sha256.clone(),
            delivery_operation_id: request.delivery_operation_id,
        },
    )
}

fn stored_invocation_receipt_request_json(
    invocation: &PluginInvocation,
    delivery: Option<&PluginInvocationDelivery>,
) -> Result<String, RepositoryError> {
    let payload_sha256 = delivery.map_or_else(
        || invocation.request_sha256.clone(),
        |delivery| delivery.authority.payload_sha256.clone(),
    );
    invocation_receipt_request_json(
        invocation.operation_id,
        payload_sha256,
        InvocationReceiptExecution {
            plugin_id: invocation.plugin_id.clone(),
            package_generation: invocation.package_generation,
            host_session_id: delivery.map(|delivery| delivery.authority.host_session_id),
            activation_epoch: invocation.activation_epoch,
            hook_kind: invocation.hook_kind,
            entry: invocation.entry.clone(),
            request_sha256: invocation.request_sha256.clone(),
            delivery_operation_id: invocation.delivery_operation_id,
        },
    )
}

pub(crate) fn parse_invocation_receipt_request(
    operation_id: OperationId,
    request_json: &str,
) -> Result<InvocationReceiptRequest, RepositoryError> {
    let request: InvocationReceiptRequest =
        serde_json::from_str(request_json).map_err(storage_error)?;
    let persisted_entry_id = junban_app::plugin_manifest_entry_persisted_id(
        &request.executed.entry,
    )
    .ok_or_else(|| RepositoryError::Storage("invalid invocation receipt entry".to_owned()))?;
    let operator_entry = matches!(
        (request.executed.hook_kind, &request.executed.entry),
        (
            PluginHookKind::InvokeCommand,
            PluginManifestEntry::Command { .. }
        ) | (
            PluginHookKind::HandleSurfaceAction,
            PluginManifestEntry::SurfaceAction { .. }
        )
    );
    let executed_request_valid = match request.executed.host_session_id {
        Some(host_session_id) => {
            let authority = junban_app::PluginDeliveryAuthority {
                plugin_id: request.stable.plugin_id.clone(),
                package_generation: request.executed.package_generation,
                activation_epoch: request.executed.activation_epoch,
                host_session_id,
                invocation_id: operation_id,
                payload_sha256: request.stable.payload_sha256.clone(),
                mode: PluginDeliveryMode::Active,
            };
            plugin_invocation_request_hash(
                request.executed.hook_kind,
                &persisted_entry_id,
                &authority.digest()?,
            )? == request.executed.request_sha256
        }
        None => request.executed.request_sha256 == request.stable.payload_sha256,
    };
    if serde_json::to_string(&request).map_err(storage_error)? != request_json
        || request.op != "plugin_invocation_terminal"
        || request.executed.package_generation == 0
        || request.executed.activation_epoch == 0
        || !operator_entry
        || request.stable.operation_id != operation_id
        || request.stable.plugin_id != request.executed.plugin_id
        || request.stable.hook_kind != request.executed.hook_kind
        || request.stable.persisted_entry_id != persisted_entry_id
        || request.stable.validate().is_err()
        || !executed_request_valid
    {
        return Err(RepositoryError::Storage(
            "plugin invocation receipt request is not canonical".to_owned(),
        ));
    }
    Ok(request)
}

pub(crate) fn plugin_invocation_terminal_shape_is_valid(
    response: &CommittedPluginInvocation,
) -> bool {
    match (response.outcome, response.rejection) {
        (PluginInvocationPublicOutcome::Completed, None) => {
            (response.terminal_kind == PluginInvocationTerminalKind::DomainEffect)
                == response.mutation.is_some()
        }
        (PluginInvocationPublicOutcome::InvalidOutput, Some(_)) => {
            response.terminal_kind == PluginInvocationTerminalKind::DomainEffect
                && response.mutation.is_none()
                && response.cursor.is_none()
        }
        (PluginInvocationPublicOutcome::Completed, Some(_)) | (_, Some(_)) => false,
        (_, None) => {
            matches!(
                response.terminal_kind,
                PluginInvocationTerminalKind::ReadOnly | PluginInvocationTerminalKind::Http
            ) && response.mutation.is_none()
                && response.cursor.is_none()
        }
    }
}

pub(crate) fn validate_plugin_invocation_receipts(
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
        let parsed_response = serde_json::from_str::<CommittedPluginInvocation>(&response_json);
        let request_identifies_invocation =
            serde_json::from_str::<serde_json::Value>(&request_json)
                .ok()
                .and_then(|request| {
                    request
                        .get("op")
                        .and_then(serde_json::Value::as_str)
                        .map(str::to_owned)
                })
                .as_deref()
                == Some("plugin_invocation_terminal");
        if !request_identifies_invocation && parsed_response.is_err() {
            continue;
        }
        let response = parsed_response.map_err(|_| {
            RepositoryError::Storage(
                "plugin invocation terminal receipt response is invalid".to_owned(),
            )
        })?;
        let operation_id = OperationId::parse(&operation_id).map_err(storage_error)?;
        parse_invocation_receipt_request(operation_id, &request_json)?;
        let in_flight: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM plugin_invocations WHERE operation_id = ?1)",
                [operation_id.to_string()],
                |row| row.get(0),
            )
            .map_err(storage_error)?;
        if serde_json::to_string(&response).map_err(storage_error)? != response_json
            || in_flight
            || response.cursor.is_some()
            || !plugin_invocation_terminal_shape_is_valid(&response)
        {
            return Err(RepositoryError::Storage(
                "plugin invocation terminal receipt is inconsistent".to_owned(),
            ));
        }
    }
    Ok(())
}

pub(crate) fn replay_completed_plugin_operator(
    connection: &mut Connection,
    identity: PluginOperatorRequestIdentity,
    now: Timestamp,
) -> Result<Option<CommittedPluginInvocation>, RepositoryError> {
    identity.validate()?;
    let receipt = connection
        .query_row(
            "SELECT request_json, response_json, expires_at
             FROM operation_receipts WHERE operation_id = ?1",
            [identity.operation_id.to_string()],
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
    let Some((request_json, response_json, expires_at)) = receipt else {
        return Ok(None);
    };
    if expires_at
        .as_deref()
        .map(|expires_at| parse_timestamp(expires_at, "invocation receipt expiry"))
        .transpose()?
        .is_some_and(|expires_at| expires_at <= now)
    {
        return Ok(None);
    }
    let request = parse_invocation_receipt_request(identity.operation_id, &request_json)
        .map_err(|_| RepositoryError::IdempotencyMismatch)?;
    if request.stable != identity {
        return Err(RepositoryError::IdempotencyMismatch);
    }
    let in_flight: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM plugin_invocations WHERE operation_id = ?1)",
            [identity.operation_id.to_string()],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    if in_flight {
        return Ok(None);
    }
    let mut response: CommittedPluginInvocation =
        serde_json::from_str(&response_json).map_err(storage_error)?;
    if serde_json::to_string(&response).map_err(storage_error)? != response_json
        || response.cursor.is_some()
        || !plugin_invocation_terminal_shape_is_valid(&response)
    {
        return Err(RepositoryError::Storage(
            "plugin invocation terminal receipt is inconsistent".to_owned(),
        ));
    }
    response.replayed = true;
    Ok(Some(response))
}

const fn operator_origin(hook: PluginHookKind) -> bool {
    matches!(
        hook,
        PluginHookKind::InvokeCommand | PluginHookKind::HandleSurfaceAction
    )
}

fn invocation_identity_matches(
    invocation: &PluginInvocation,
    request: &ReservePluginInvocationRequest,
) -> bool {
    invocation.operation_id == request.operation_id
        && invocation.plugin_id == request.plugin_id
        && invocation.package_generation == request.package_generation
        && invocation.activation_epoch == request.activation_epoch
        && invocation.hook_kind == request.hook_kind
        && invocation.entry == request.entry
        && invocation.request_sha256 == request.request_sha256
        && invocation.delivery_operation_id == request.delivery_operation_id
}

fn event_kind_matches_entry(kind: &EventKind, entry: &PluginId) -> bool {
    kind.as_str() == entry.as_str()
}

fn hook_capability_granted(
    connection: &Connection,
    plugin: &InstalledPlugin,
    entry: &PluginManifestEntry,
    required: Option<Capability>,
) -> Result<bool, RepositoryError> {
    let PluginManifestEntry::Event { event_id } = entry else {
        return required.map_or(Ok(true), |capability| {
            has_capability(connection, plugin, capability)
        });
    };
    if required != Some(Capability::EventsSubscribe) {
        return Ok(false);
    }
    Ok(list_plugin_grants(connection, plugin.plugin_id.clone())?
        .iter()
        .any(|grant| {
            grant.permission.capability == Capability::EventsSubscribe
                && matches!(
                    &grant.permission.scope,
                    PermissionScope::Events(scope)
                        if scope
                            .event_kinds
                            .iter()
                            .any(|kind| event_kind_matches_entry(kind, event_id))
                )
        }))
}

fn invocation_material_bytes(connection: &Connection) -> Result<i64, RepositoryError> {
    connection
        .query_row(
            "SELECT COALESCE(SUM(
                LENGTH(CAST(operation_id AS BLOB)) +
                LENGTH(CAST(plugin_id AS BLOB)) + 16 +
                LENGTH(CAST(hook_kind AS BLOB)) +
                LENGTH(CAST(entry_id AS BLOB)) +
                LENGTH(CAST(request_hash AS BLOB)) +
                LENGTH(CAST(delivery_id AS BLOB)) +
                LENGTH(CAST(state AS BLOB)) +
                COALESCE(LENGTH(CAST(error_code AS BLOB)), 0) +
                LENGTH(CAST(created_at AS BLOB)) +
                LENGTH(CAST(updated_at AS BLOB)) +
                LENGTH(CAST(retain_until AS BLOB))
             ), 0) FROM plugin_invocations",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)
}

pub(super) fn has_other_active_invocation(
    connection: &Connection,
    plugin_id: &PluginId,
    except: Option<OperationId>,
) -> Result<bool, RepositoryError> {
    connection
        .query_row(
            "SELECT EXISTS(
                SELECT 1 FROM plugin_invocations
                WHERE plugin_id = ?1
                  AND state IN ('reserved', 'dispatching_http', 'effect_committing')
                  AND (?2 IS NULL OR operation_id <> ?2)
             )",
            params![plugin_id.as_str(), except.map(|value| value.to_string())],
            |row| row.get(0),
        )
        .map_err(storage_error)
}

pub(super) fn runtime_admits_ordinary(plugin: &InstalledPlugin, now: Timestamp) -> bool {
    now >= plugin.updated_at && plugin.runtime_state == PluginRuntimeState::Active
}

fn delivery_runtime_admits(
    plugin: &InstalledPlugin,
    hook: PluginHookKind,
    delivery: Option<&PluginInvocationDelivery>,
    now: Timestamp,
) -> bool {
    if !plugin.policy_eligible {
        return false;
    }
    let Some(delivery) = delivery else {
        return match hook {
            PluginHookKind::Resync => plugin.runtime_state == PluginRuntimeState::Starting,
            _ => runtime_admits_ordinary(plugin, now),
        };
    };
    match delivery.authority.mode {
        PluginDeliveryMode::StartingResync => {
            hook == PluginHookKind::Resync && plugin.runtime_state == PluginRuntimeState::Starting
        }
        PluginDeliveryMode::StartingCatchUp => {
            hook == PluginHookKind::HandleEvent
                && plugin.runtime_state == PluginRuntimeState::Starting
        }
        PluginDeliveryMode::Active => runtime_admits_ordinary(plugin, now),
    }
}

pub(super) fn verify_delivery(
    connection: &Connection,
    delivery: &PluginInvocationDelivery,
    invocation: &PluginInvocation,
    persisted_entry_id: &PluginId,
) -> Result<(), RepositoryError> {
    delivery.verify(PluginInvocationDeliveryCheck {
        operation_id: invocation.operation_id,
        plugin_id: &invocation.plugin_id,
        package_generation: invocation.package_generation,
        activation_epoch: invocation.activation_epoch,
        hook: invocation.hook_kind,
        persisted_entry_id,
        stored_request_sha256: &invocation.request_sha256,
    })?;
    verify_retained_event_source(connection, delivery)
}

fn invocation_request_material(request: &ReservePluginInvocationRequest, now: Timestamp) -> usize {
    request.operation_id.to_string().len()
        + request.plugin_id.as_str().len()
        + 16
        + hook_kind_name(request.hook_kind).len()
        + 64
        + request.request_sha256.as_str().len()
        + request.delivery_operation_id.to_string().len()
        + invocation_state_name(PluginInvocationState::Reserved).len()
        + now.to_string().len() * 2
        + now
            .checked_add((PLUGIN_INVOCATION_RETENTION_DAYS * 24).hours())
            .map_or(0, |value| value.to_string().len())
}

pub(super) fn visit_expired_invocations(
    connection: &Connection,
    now: Timestamp,
    states: [PluginInvocationState; 2],
    mut visit: impl FnMut(&rusqlite::Row<'_>) -> Result<(), RepositoryError>,
) -> Result<(), RepositoryError> {
    let mut statement = connection
        .prepare_cached(
            "SELECT operation_id, plugin_id, retain_until FROM plugin_invocations
             WHERE state IN (?1, ?2) LIMIT ?3",
        )
        .map_err(storage_error)?;
    let mut rows = statement
        .query(params![
            invocation_state_name(states[0]),
            invocation_state_name(states[1]),
            PLUGIN_INVOCATIONS_MAX as i64 + 1,
        ])
        .map_err(storage_error)?;
    for _ in 0..PLUGIN_INVOCATIONS_MAX {
        let Some(row) = rows.next().map_err(storage_error)? else {
            return Ok(());
        };
        let retain_until = row.get_ref(2).map_err(storage_error)?;
        let retain_until = parse_timestamp(
            retain_until.as_str().map_err(storage_error)?,
            "invocation retention timestamp",
        )?;
        if retain_until <= now {
            visit(row)?;
        }
    }
    if rows.next().map_err(storage_error)?.is_some() {
        return Err(RepositoryError::Storage(
            "plugin invocation bound exceeded".to_owned(),
        ));
    }
    Ok(())
}

#[cfg(test)]
pub(super) fn reserve_invocation_for_test(
    connection: &mut Connection,
    request: ReservePluginInvocationRequest,
    now: Timestamp,
) -> Result<ReservedPluginInvocation, RepositoryError> {
    reserve_plugin_invocation_with_delivery(connection, request, None, now)
}

pub(crate) fn reserve_authorized_plugin_invocation(
    connection: &mut Connection,
    request: AuthorizedReservePluginInvocationRequest,
    now: Timestamp,
) -> Result<ReservedPluginInvocation, RepositoryError> {
    let AuthorizedReservePluginInvocationRequest { request, delivery } = request;
    reserve_plugin_invocation_with_delivery(connection, request, Some(&delivery), now)
}

fn reserve_plugin_invocation_with_delivery(
    connection: &mut Connection,
    request: ReservePluginInvocationRequest,
    delivery: Option<&PluginInvocationDelivery>,
    now: Timestamp,
) -> Result<ReservedPluginInvocation, RepositoryError> {
    if let Some(delivery) = delivery {
        delivery.verify(PluginInvocationDeliveryCheck {
            operation_id: request.operation_id,
            plugin_id: &request.plugin_id,
            package_generation: request.package_generation,
            activation_epoch: request.activation_epoch,
            hook: request.hook_kind,
            persisted_entry_id: &delivery.persisted_entry_id,
            stored_request_sha256: &request.request_sha256,
        })?;
    }
    cleanup_expired_receipts(connection, now)?;
    let resource_health_operation_id = resource_health_operation_id(request.operation_id);
    let resource_health_request = resource_health_request_json(&request)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    // Receipt authority is checked under the same immediate reservation lock.
    // A concurrent terminalization cannot commit between this read and insert.
    if read_receipt_response(
        &transaction,
        resource_health_operation_id,
        &resource_health_request,
    )?
    .is_some()
    {
        return Err(RepositoryError::OperationTooLarge);
    }
    if operator_origin(request.hook_kind) {
        let receipt_request = reservation_receipt_request_json(&request, delivery)?;
        if let Some(response) =
            read_receipt_response(&transaction, request.operation_id, &receipt_request)?
        {
            let mut committed: CommittedPluginInvocation =
                serde_json::from_str(&response).map_err(storage_error)?;
            if serde_json::to_string(&committed).map_err(storage_error)? != response
                || committed.cursor.is_some()
                || !plugin_invocation_terminal_shape_is_valid(&committed)
            {
                return Err(RepositoryError::Storage(
                    "plugin invocation terminal receipt is inconsistent".to_owned(),
                ));
            }
            committed.replayed = true;
            transaction.commit().map_err(storage_error)?;
            return Ok(ReservedPluginInvocation::TerminalReplay(Box::new(
                committed,
            )));
        }
    }
    let plugin = load_installed_plugin(&transaction, &request.plugin_id)?;
    let entry_authority = plugin_manifest_entry_authority(
        &plugin.manifest,
        request.hook_kind,
        PluginManifestEntrySelector::Requested(&request.entry),
    )
    .ok_or(RepositoryError::Conflict)?;
    if let Some(delivery) = delivery {
        delivery.verify(PluginInvocationDeliveryCheck {
            operation_id: request.operation_id,
            plugin_id: &request.plugin_id,
            package_generation: request.package_generation,
            activation_epoch: request.activation_epoch,
            hook: request.hook_kind,
            persisted_entry_id: &entry_authority.persisted_id,
            stored_request_sha256: &request.request_sha256,
        })?;
        verify_retained_event_source(&transaction, delivery)?;
    }
    let runtime_admits_hook = delivery_runtime_admits(&plugin, request.hook_kind, delivery, now);
    let cursor = load_plugin_cursor(&transaction, &request.plugin_id)?;
    let cursor_admits_hook = match request.hook_kind {
        PluginHookKind::Resync => cursor.resync_required,
        PluginHookKind::InvokeCommand
        | PluginHookKind::HandleEvent
        | PluginHookKind::HandleSurfaceAction => !cursor.resync_required,
    };
    if plugin.package_generation != request.package_generation
        || plugin.activation_epoch != request.activation_epoch
        || now < plugin.updated_at
        || !plugin.desired_enabled
        || !runtime_admits_hook
        || !cursor_admits_hook
    {
        return Err(RepositoryError::Conflict);
    }
    match (request.hook_kind, request.resync_session.as_ref()) {
        (PluginHookKind::Resync, Some(session))
            if session.operation_id == request.operation_id
                && session.plugin_id == request.plugin_id
                && session.package_generation == request.package_generation
                && session.activation_epoch == request.activation_epoch
                && if let Some(delivery) = delivery {
                    plugin_resync_request_hash(session) == delivery.authority.payload_sha256
                } else {
                    plugin_resync_request_hash(session) == request.request_sha256
                } =>
        {
            validate_resync_session(&transaction, session, now)?;
        }
        (PluginHookKind::Resync, _) | (_, Some(_)) => return Err(RepositoryError::Conflict),
        (_, None) => {}
    }
    if !hook_capability_granted(
        &transaction,
        &plugin,
        &entry_authority.entry,
        entry_authority.required_capability,
    )? {
        return Err(RepositoryError::Conflict);
    }
    match load_invocation(&transaction, request.operation_id) {
        Ok(existing) => {
            if !invocation_identity_matches(&existing, &request) {
                return Err(RepositoryError::IdempotencyMismatch);
            }
            if existing.retain_until <= now {
                return Err(RepositoryError::Conflict);
            }
            transaction.commit().map_err(storage_error)?;
            return Ok(ReservedPluginInvocation::InFlightReplay(existing));
        }
        Err(RepositoryError::NotFound) => {}
        Err(error) => return Err(error),
    }

    let mut expired = Vec::<String>::new();
    visit_expired_invocations(
        &transaction,
        now,
        [
            PluginInvocationState::Reserved,
            PluginInvocationState::EffectCommitting,
        ],
        |row| {
            expired.push(row.get(0).map_err(storage_error)?);
            Ok(())
        },
    )?;
    if !expired.is_empty() {
        let mut delete = transaction
            .prepare_cached("DELETE FROM plugin_invocations WHERE operation_id = ?1")
            .map_err(storage_error)?;
        for operation_id in &expired {
            delete.execute([operation_id]).map_err(storage_error)?;
        }
    }
    if has_other_active_invocation(&transaction, &request.plugin_id, None)? {
        return Err(RepositoryError::Conflict);
    }

    let retained_count: i64 = transaction
        .query_row("SELECT COUNT(*) FROM plugin_invocations", [], |row| {
            row.get(0)
        })
        .map_err(storage_error)?;
    let retained_material: i64 = transaction
        .query_row(
            "SELECT COALESCE(SUM(
                LENGTH(CAST(operation_id AS BLOB)) + LENGTH(CAST(plugin_id AS BLOB)) + 16 +
                LENGTH(CAST(hook_kind AS BLOB)) + LENGTH(CAST(entry_id AS BLOB)) +
                LENGTH(CAST(request_hash AS BLOB)) + LENGTH(CAST(delivery_id AS BLOB)) +
                LENGTH(CAST(state AS BLOB)) + COALESCE(LENGTH(CAST(error_code AS BLOB)), 0) +
                LENGTH(CAST(created_at AS BLOB)) + LENGTH(CAST(updated_at AS BLOB)) +
                LENGTH(CAST(retain_until AS BLOB))
             ), 0) FROM plugin_invocations",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    let (plugin_count, plugin_material): (i64, i64) = transaction
        .query_row(
            "SELECT COUNT(*), COALESCE(SUM(
                LENGTH(CAST(operation_id AS BLOB)) + LENGTH(CAST(plugin_id AS BLOB)) + 16 +
                LENGTH(CAST(hook_kind AS BLOB)) + LENGTH(CAST(entry_id AS BLOB)) +
                LENGTH(CAST(request_hash AS BLOB)) + LENGTH(CAST(delivery_id AS BLOB)) +
                LENGTH(CAST(state AS BLOB)) + COALESCE(LENGTH(CAST(error_code AS BLOB)), 0) +
                LENGTH(CAST(created_at AS BLOB)) + LENGTH(CAST(updated_at AS BLOB)) +
                LENGTH(CAST(retain_until AS BLOB))
             ), 0) FROM plugin_invocations
             WHERE plugin_id = ?1",
            [request.plugin_id.as_str()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(storage_error)?;
    let request_material = invocation_request_material(&request, now);
    let projected = usize::try_from(retained_material)
        .map_err(storage_error)?
        .saturating_add(request_material);
    let projected_plugin = usize::try_from(plugin_material)
        .map_err(storage_error)?
        .saturating_add(request_material);
    if retained_count >= PLUGIN_INVOCATIONS_MAX as i64
        || plugin_count >= PLUGIN_INVOCATIONS_PER_PLUGIN_MAX as i64
        || projected > PLUGIN_INVOCATION_MATERIAL_BYTES_MAX
        || projected_plugin > PLUGIN_INVOCATION_MATERIAL_PER_PLUGIN_BYTES_MAX
    {
        let plugins = load_plugins(&transaction)?;
        let enabled_dependents: Vec<_> = dependent_closure(&plugins, &request.plugin_id)
            .into_iter()
            .filter_map(|dependent| {
                plugins
                    .iter()
                    .find(|candidate| candidate.plugin_id == dependent && candidate.desired_enabled)
                    .cloned()
            })
            .collect();
        next_activation_epoch(plugin.activation_epoch)?;
        for dependent in &enabled_dependents {
            next_activation_epoch(dependent.activation_epoch)?;
        }
        let affected: Vec<_> = std::iter::once(plugin.plugin_id.clone())
            .chain(
                enabled_dependents
                    .iter()
                    .map(|dependent| dependent.plugin_id.clone()),
            )
            .collect();
        let plugin_id = plugin.plugin_id.clone();
        let committed = mutate_in_transaction(
            &transaction,
            resource_health_operation_id,
            resource_health_request,
            now,
            |tx, _| {
                force_suspend_plugin(tx, &plugin, "resource_limit", now)?;
                for dependent in &enabled_dependents {
                    force_suspend_plugin(tx, dependent, "dependency_failed", now)?;
                }
                let stored = load_installed_plugin(tx, &plugin_id)?;
                Ok(plugin_effect(
                    EventType::PLUGIN_HEALTH_CHANGED,
                    Some(&stored),
                    affected,
                    Some(&stored.plugin_id),
                ))
            },
        )?;
        transaction.commit().map_err(storage_error)?;
        after_mutation_commit(connection, &committed);
        return Err(RepositoryError::OperationTooLarge);
    }
    let retain_until = now
        .checked_add((PLUGIN_INVOCATION_RETENTION_DAYS * 24).hours())
        .map_err(storage_error)?;
    transaction
        .execute(
            "INSERT INTO plugin_invocations(
                operation_id, plugin_id, package_generation, activation_epoch,
                hook_kind, entry_id, request_hash, delivery_id,
                state, created_at, updated_at, retain_until
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'reserved', ?9, ?9, ?10)",
            params![
                request.operation_id.to_string(),
                request.plugin_id.as_str(),
                as_i64(request.package_generation, "invocation generation")?,
                as_i64(request.activation_epoch, "invocation epoch")?,
                hook_kind_name(request.hook_kind),
                entry_authority.persisted_id.as_str(),
                request.request_sha256.as_str(),
                request.delivery_operation_id.to_string(),
                now.to_string(),
                retain_until.to_string(),
            ],
        )
        .map_err(storage_error)?;
    let invocation = load_invocation(&transaction, request.operation_id)?;
    if invocation_material_bytes(&transaction)? > PLUGIN_INVOCATION_MATERIAL_BYTES_MAX as i64 {
        return Err(RepositoryError::OperationTooLarge);
    }
    transaction.commit().map_err(storage_error)?;
    Ok(ReservedPluginInvocation::Reserved(invocation))
}

fn legal_invocation_transition(from: PluginInvocationState, to: PluginInvocationState) -> bool {
    matches!(
        (from, to),
        (
            PluginInvocationState::Reserved,
            PluginInvocationState::DispatchingHttp | PluginInvocationState::EffectCommitting
        ) | (
            PluginInvocationState::DispatchingHttp,
            PluginInvocationState::AmbiguousHttp
        ) | (
            PluginInvocationState::AmbiguousHttp,
            PluginInvocationState::DispatchingHttp
        )
    )
}

#[cfg(test)]
pub(super) fn transition_invocation_for_test(
    connection: &mut Connection,
    request: TransitionPluginInvocationRequest,
    now: Timestamp,
) -> Result<PluginInvocation, RepositoryError> {
    transition_plugin_invocation_with_delivery(connection, request, None, now)
}

pub(crate) fn transition_authorized_plugin_invocation(
    connection: &mut Connection,
    request: AuthorizedTransitionPluginInvocationRequest,
    now: Timestamp,
) -> Result<PluginInvocation, RepositoryError> {
    let AuthorizedTransitionPluginInvocationRequest { request, delivery } = request;
    transition_plugin_invocation_with_delivery(connection, request, Some(&delivery), now)
}

fn transition_plugin_invocation_with_delivery(
    connection: &mut Connection,
    request: TransitionPluginInvocationRequest,
    delivery: Option<&PluginInvocationDelivery>,
    now: Timestamp,
) -> Result<PluginInvocation, RepositoryError> {
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    let plugin = load_installed_plugin(&transaction, &request.plugin_id)?;
    let invocation = load_invocation(&transaction, request.operation_id)?;
    if plugin.package_generation != request.package_generation
        || plugin.activation_epoch != request.activation_epoch
        || invocation.plugin_id != request.plugin_id
        || invocation.package_generation != request.package_generation
        || invocation.activation_epoch != request.activation_epoch
        || now < invocation.updated_at
        || invocation.retain_until <= now
    {
        return Err(RepositoryError::Conflict);
    }
    let entry_authority = plugin_manifest_entry_authority(
        &plugin.manifest,
        invocation.hook_kind,
        PluginManifestEntrySelector::Requested(&invocation.entry),
    )
    .ok_or(RepositoryError::Conflict)?;
    if let Some(delivery) = delivery {
        verify_delivery(
            &transaction,
            delivery,
            &invocation,
            &entry_authority.persisted_id,
        )?;
    }
    let required_capability_granted = hook_capability_granted(
        &transaction,
        &plugin,
        &entry_authority.entry,
        entry_authority.required_capability,
    )?;
    if !legal_invocation_transition(request.expected_state, request.next_state)
        || (request.next_state == PluginInvocationState::DispatchingHttp
            && (invocation.hook_kind == PluginHookKind::Resync
                || delivery
                    .is_some_and(|delivery| delivery.authority.mode != PluginDeliveryMode::Active)
                || !has_capability(&transaction, &plugin, Capability::Http)?
                || !required_capability_granted))
    {
        return Err(RepositoryError::Conflict);
    }
    let records_http_ambiguity = request.expected_state == PluginInvocationState::DispatchingHttp
        && request.next_state == PluginInvocationState::AmbiguousHttp;
    let runtime_admits_transition = records_http_ambiguity
        || (plugin.desired_enabled
            && delivery_runtime_admits(&plugin, invocation.hook_kind, delivery, now));
    if !runtime_admits_transition {
        return Err(RepositoryError::Conflict);
    }
    if invocation.state == request.next_state {
        transaction.commit().map_err(storage_error)?;
        return Ok(invocation);
    }
    if invocation.state != request.expected_state
        || (request.expected_state == PluginInvocationState::AmbiguousHttp
            && request.next_state == PluginInvocationState::DispatchingHttp
            && has_other_active_invocation(
                &transaction,
                &request.plugin_id,
                Some(request.operation_id),
            )?)
    {
        return Err(RepositoryError::Conflict);
    }
    let changed = transaction
        .execute(
            "UPDATE plugin_invocations SET state = ?2, error_code = ?3, updated_at = ?4
             WHERE operation_id = ?1 AND state = ?5",
            params![
                request.operation_id.to_string(),
                invocation_state_name(request.next_state),
                if request.next_state == PluginInvocationState::AmbiguousHttp {
                    Some("http_ambiguous")
                } else {
                    None
                },
                now.to_string(),
                invocation_state_name(request.expected_state),
            ],
        )
        .map_err(storage_error)?;
    if changed != 1 {
        return Err(RepositoryError::Conflict);
    }
    let updated = load_invocation(&transaction, request.operation_id)?;
    transaction.commit().map_err(storage_error)?;
    Ok(updated)
}

pub(crate) fn list_plugin_invocations(
    connection: &Connection,
) -> Result<Vec<PluginInvocation>, RepositoryError> {
    let mut statement = connection
        .prepare("SELECT operation_id FROM plugin_invocations ORDER BY created_at, operation_id")
        .map_err(storage_error)?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(storage_error)?;
    let mut out = Vec::new();
    for row in rows {
        if out.len() == PLUGIN_INVOCATIONS_MAX {
            return Err(RepositoryError::Storage(
                "plugin invocation bound exceeded".to_owned(),
            ));
        }
        let operation_id =
            OperationId::parse(&row.map_err(storage_error)?).map_err(storage_error)?;
        out.push(load_invocation(connection, operation_id)?);
    }
    if invocation_material_bytes(connection)? > PLUGIN_INVOCATION_MATERIAL_BYTES_MAX as i64 {
        return Err(RepositoryError::Storage(
            "plugin invocation material exceeded".to_owned(),
        ));
    }
    Ok(out)
}

fn verify_invocation_fence(
    connection: &Connection,
    operation_id: OperationId,
    plugin_id: &PluginId,
    package_generation: u64,
    activation_epoch: u64,
) -> Result<(InstalledPlugin, PluginInvocation), RepositoryError> {
    let plugin = load_installed_plugin(connection, plugin_id)?;
    let invocation = load_invocation(connection, operation_id)?;
    if plugin.package_generation != package_generation
        || plugin.activation_epoch != activation_epoch
        || invocation.plugin_id != *plugin_id
        || invocation.package_generation != package_generation
        || invocation.activation_epoch != activation_epoch
    {
        return Err(RepositoryError::Conflict);
    }
    Ok((plugin, invocation))
}

struct PluginInvocationCompletionFence {
    operation_id: OperationId,
    plugin_id: PluginId,
    package_generation: u64,
    activation_epoch: u64,
    outcome: PluginInvocationPublicOutcome,
}

#[cfg(test)]
pub(super) fn terminalize_invocation_for_test(
    connection: &mut Connection,
    operation_id: OperationId,
    plugin_id: PluginId,
    package_generation: u64,
    activation_epoch: u64,
    now: Timestamp,
) -> Result<CommittedPluginInvocation, RepositoryError> {
    terminalize_invocation_outcome_for_test(
        connection,
        operation_id,
        plugin_id,
        package_generation,
        activation_epoch,
        PluginInvocationPublicOutcome::Completed,
        now,
    )
}

#[cfg(test)]
fn terminalize_invocation_outcome_for_test(
    connection: &mut Connection,
    operation_id: OperationId,
    plugin_id: PluginId,
    package_generation: u64,
    activation_epoch: u64,
    outcome: PluginInvocationPublicOutcome,
    now: Timestamp,
) -> Result<CommittedPluginInvocation, RepositoryError> {
    terminalize_plugin_invocation_with_delivery(
        connection,
        PluginInvocationCompletionFence {
            operation_id,
            plugin_id,
            package_generation,
            activation_epoch,
            outcome,
        },
        None,
        now,
        || Ok(()),
    )
}

pub(crate) fn complete_authorized_plugin_invocation(
    connection: &mut Connection,
    request: CompletePluginInvocationRequest,
    now: Timestamp,
) -> Result<CommittedPluginInvocation, RepositoryError> {
    terminalize_plugin_invocation_with_delivery(
        connection,
        PluginInvocationCompletionFence {
            operation_id: request.operation_id,
            plugin_id: request.plugin_id,
            package_generation: request.package_generation,
            activation_epoch: request.activation_epoch,
            outcome: request.outcome,
        },
        Some(&request.delivery),
        now,
        || Ok(()),
    )
}

#[cfg(test)]
fn terminalize_plugin_invocation_with(
    connection: &mut Connection,
    operation_id: OperationId,
    plugin_id: PluginId,
    package_generation: u64,
    activation_epoch: u64,
    now: Timestamp,
    before_commit: impl FnOnce() -> Result<(), RepositoryError>,
) -> Result<CommittedPluginInvocation, RepositoryError> {
    terminalize_plugin_invocation_with_delivery(
        connection,
        PluginInvocationCompletionFence {
            operation_id,
            plugin_id,
            package_generation,
            activation_epoch,
            outcome: PluginInvocationPublicOutcome::Completed,
        },
        None,
        now,
        before_commit,
    )
}

fn terminalize_plugin_invocation_with_delivery(
    connection: &mut Connection,
    fence: PluginInvocationCompletionFence,
    delivery: Option<&PluginInvocationDelivery>,
    now: Timestamp,
    before_commit: impl FnOnce() -> Result<(), RepositoryError>,
) -> Result<CommittedPluginInvocation, RepositoryError> {
    cleanup_expired_receipts(connection, now)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    let (plugin, invocation) = verify_invocation_fence(
        &transaction,
        fence.operation_id,
        &fence.plugin_id,
        fence.package_generation,
        fence.activation_epoch,
    )?;
    let entry_authority = plugin_manifest_entry_authority(
        &plugin.manifest,
        invocation.hook_kind,
        PluginManifestEntrySelector::Requested(&invocation.entry),
    )
    .ok_or(RepositoryError::Conflict)?;
    if let Some(delivery) = delivery {
        verify_delivery(
            &transaction,
            delivery,
            &invocation,
            &entry_authority.persisted_id,
        )?;
        if delivery.authority.mode != PluginDeliveryMode::Active {
            return Err(RepositoryError::Conflict);
        }
    }
    let runtime_admits_terminal =
        delivery_runtime_admits(&plugin, invocation.hook_kind, delivery, now);
    if !plugin.desired_enabled
        || now < plugin.updated_at
        || !runtime_admits_terminal
        || !operator_origin(invocation.hook_kind)
        || !matches!(
            invocation.state,
            PluginInvocationState::Reserved | PluginInvocationState::DispatchingHttp
        )
    {
        return Err(RepositoryError::Conflict);
    }
    let terminal_kind = if invocation.state == PluginInvocationState::DispatchingHttp {
        PluginInvocationTerminalKind::Http
    } else {
        PluginInvocationTerminalKind::ReadOnly
    };
    let deleted = transaction
        .execute(
            "DELETE FROM plugin_invocations WHERE operation_id = ?1 AND state = ?2",
            params![
                fence.operation_id.to_string(),
                invocation_state_name(invocation.state)
            ],
        )
        .map_err(storage_error)?;
    if deleted != 1 {
        return Err(RepositoryError::Conflict);
    }
    let committed = CommittedPluginInvocation {
        outcome: fence.outcome,
        terminal_kind,
        mutation: None,
        cursor: None,
        rejection: None,
        replayed: false,
    };
    if !plugin_invocation_terminal_shape_is_valid(&committed) {
        return Err(RepositoryError::Conflict);
    }
    let receipt_request = stored_invocation_receipt_request_json(&invocation, delivery)?;
    let response = serde_json::to_string(&committed).map_err(storage_error)?;
    write_receipt_response_in_transaction(
        &transaction,
        invocation.operation_id,
        &receipt_request,
        &response,
        now,
    )?;
    before_commit()?;
    transaction.commit().map_err(storage_error)?;
    Ok(committed)
}

struct StorageMutationUnitOfWork<'a> {
    connection: &'a mut Connection,
    now: Timestamp,
}

impl ApplicationMutationUnitOfWork for StorageMutationUnitOfWork<'_> {
    fn create_task(
        &mut self,
        operation_id: OperationId,
        task_id: TaskId,
        draft: junban_domain::TaskDraft,
    ) -> Result<CommittedMutation, RepositoryError> {
        task_ops::create_task(self.connection, operation_id, task_id, draft, self.now)
    }

    fn patch_task(
        &mut self,
        operation_id: OperationId,
        task_id: TaskId,
        patch: junban_app::TaskPatch,
    ) -> Result<CommittedMutation, RepositoryError> {
        task_ops::patch_task(self.connection, operation_id, task_id, patch, self.now)
    }

    fn complete_task(
        &mut self,
        operation_id: OperationId,
        task_id: TaskId,
        temporal: junban_app::TemporalContext,
    ) -> Result<CommittedMutation, RepositoryError> {
        task_ops::complete_task(self.connection, operation_id, task_id, self.now, temporal)
    }

    fn uncomplete_task(
        &mut self,
        operation_id: OperationId,
        task_id: TaskId,
        temporal: junban_app::TemporalContext,
    ) -> Result<CommittedMutation, RepositoryError> {
        task_ops::uncomplete_task(self.connection, operation_id, task_id, self.now, temporal)
    }

    fn cancel_task(
        &mut self,
        operation_id: OperationId,
        task_id: TaskId,
    ) -> Result<CommittedMutation, RepositoryError> {
        task_ops::cancel_task(self.connection, operation_id, task_id, self.now)
    }

    fn reopen_task(
        &mut self,
        operation_id: OperationId,
        task_id: TaskId,
    ) -> Result<CommittedMutation, RepositoryError> {
        task_ops::reopen_task(self.connection, operation_id, task_id, self.now)
    }

    fn delete_task(
        &mut self,
        operation_id: OperationId,
        task_id: TaskId,
    ) -> Result<CommittedMutation, RepositoryError> {
        task_ops::delete_task(self.connection, operation_id, task_id, self.now)
    }

    fn bulk_tasks(
        &mut self,
        operation_id: OperationId,
        task_ids: Vec<TaskId>,
        action: junban_app::BulkAction,
        temporal: junban_app::TemporalContext,
    ) -> Result<CommittedMutation, RepositoryError> {
        task_ops::bulk_tasks(
            self.connection,
            operation_id,
            task_ids,
            action,
            self.now,
            temporal,
        )
    }

    fn create_project(
        &mut self,
        operation_id: OperationId,
        project_id: ProjectId,
        draft: junban_app::ProjectDraft,
    ) -> Result<CommittedMutation, RepositoryError> {
        catalog_ops::create_project(self.connection, operation_id, project_id, draft, self.now)
    }

    fn patch_project(
        &mut self,
        operation_id: OperationId,
        project_id: ProjectId,
        patch: junban_app::ProjectPatch,
    ) -> Result<CommittedMutation, RepositoryError> {
        catalog_ops::patch_project(self.connection, operation_id, project_id, patch, self.now)
    }

    fn delete_project(
        &mut self,
        operation_id: OperationId,
        project_id: ProjectId,
    ) -> Result<CommittedMutation, RepositoryError> {
        catalog_ops::delete_project(self.connection, operation_id, project_id, self.now)
    }

    fn create_tag(
        &mut self,
        operation_id: OperationId,
        tag_id: TagId,
        draft: junban_app::TagDraft,
    ) -> Result<CommittedMutation, RepositoryError> {
        catalog_ops::create_tag(self.connection, operation_id, tag_id, draft, self.now)
    }

    fn patch_tag(
        &mut self,
        operation_id: OperationId,
        tag_id: TagId,
        patch: junban_app::TagPatch,
    ) -> Result<CommittedMutation, RepositoryError> {
        catalog_ops::patch_tag(self.connection, operation_id, tag_id, patch, self.now)
    }

    fn delete_tag(
        &mut self,
        operation_id: OperationId,
        tag_id: TagId,
    ) -> Result<CommittedMutation, RepositoryError> {
        catalog_ops::delete_tag(self.connection, operation_id, tag_id, self.now)
    }
}

#[cfg(test)]
pub(super) fn commit_invocation_for_test(
    connection: &mut Connection,
    request: PlannedPluginInvocationCommit,
    now: Timestamp,
) -> Result<CommittedPluginInvocation, RepositoryError> {
    commit_plugin_invocation_with(connection, request, now, || Ok(()))
}

pub(crate) fn commit_authorized_plugin_invocation(
    connection: &mut Connection,
    request: AuthorizedPlannedPluginInvocationCommit,
    now: Timestamp,
) -> Result<CommittedPluginInvocation, RepositoryError> {
    commit_plugin_invocation_with_delivery(
        connection,
        request.planned,
        Some(&request.delivery),
        now,
        || Ok(()),
    )
}

#[cfg(test)]
fn commit_plugin_invocation_with(
    connection: &mut Connection,
    request: PlannedPluginInvocationCommit,
    now: Timestamp,
    after_domain_effect: impl FnOnce() -> Result<(), RepositoryError>,
) -> Result<CommittedPluginInvocation, RepositoryError> {
    commit_plugin_invocation_with_delivery(connection, request, None, now, after_domain_effect)
}

fn commit_plugin_invocation_with_delivery(
    connection: &mut Connection,
    request: PlannedPluginInvocationCommit,
    delivery: Option<&PluginInvocationDelivery>,
    now: Timestamp,
    after_domain_effect: impl FnOnce() -> Result<(), RepositoryError>,
) -> Result<CommittedPluginInvocation, RepositoryError> {
    if (request.domain_mutation.is_some() && request.kv_patch.is_some())
        || (request.outcome != PluginInvocationPublicOutcome::Completed
            && (request.domain_mutation.is_some()
                || request.kv_patch.is_some()
                || request.resync_kv.is_some()
                || request.cursor.is_some()
                || request.resync_session.is_some()))
    {
        return Err(RepositoryError::Conflict);
    }
    if request.cursor.as_ref().is_some_and(|cursor| {
        cursor.plugin_id != request.plugin_id
            || cursor.package_generation != request.package_generation
            || cursor.activation_epoch != request.activation_epoch
    }) {
        return Err(RepositoryError::Conflict);
    }
    cleanup_expired_receipts(connection, now)?;
    connection
        .execute_batch("BEGIN IMMEDIATE")
        .map_err(storage_error)?;
    let result = (|| {
        let (plugin, invocation) = verify_invocation_fence(
            connection,
            request.invocation_operation_id,
            &request.plugin_id,
            request.package_generation,
            request.activation_epoch,
        )?;
        if invocation.retain_until <= now {
            return Err(RepositoryError::Conflict);
        }
        let runtime_admits_terminal =
            delivery_runtime_admits(&plugin, invocation.hook_kind, delivery, now);
        if !plugin.desired_enabled || now < plugin.updated_at || !runtime_admits_terminal {
            return Err(RepositoryError::Conflict);
        }
        let entry_authority = plugin_manifest_entry_authority(
            &plugin.manifest,
            invocation.hook_kind,
            PluginManifestEntrySelector::Requested(&invocation.entry),
        )
        .ok_or(RepositoryError::Conflict)?;
        if let Some(delivery) = delivery {
            verify_delivery(
                connection,
                delivery,
                &invocation,
                &entry_authority.persisted_id,
            )?;
            if let Some(source) = delivery.retained_event_source() {
                let cursor = request.cursor.as_ref().ok_or(RepositoryError::Conflict)?;
                if cursor.expected != source.expected_cursor || cursor.next != source.next_cursor {
                    return Err(RepositoryError::Conflict);
                }
            }
        }
        if !hook_capability_granted(
            connection,
            &plugin,
            &entry_authority.entry,
            entry_authority.required_capability,
        )? {
            return Err(RepositoryError::Conflict);
        }
        let effect_committing = invocation.state == PluginInvocationState::EffectCommitting;
        let dispatching_http = invocation.state == PluginInvocationState::DispatchingHttp;
        let invalid_cursor_mode = match invocation.hook_kind {
            PluginHookKind::HandleEvent => request.cursor.as_ref().is_none_or(|cursor| {
                cursor.expected.resync_required || cursor.next.resync_required
            }),
            PluginHookKind::Resync => request.cursor.as_ref().is_none_or(|cursor| {
                !cursor.expected.resync_required || cursor.next.resync_required
            }),
            PluginHookKind::InvokeCommand | PluginHookKind::HandleSurfaceAction => {
                request.cursor.is_some()
            }
        };
        let resync = invocation.hook_kind == PluginHookKind::Resync;
        let resync_identity_valid = match (resync, request.resync_session.as_ref()) {
            (true, Some(session)) => {
                validate_resync_session(connection, session, now)?;
                session.operation_id == invocation.operation_id
                    && session.plugin_id == invocation.plugin_id
                    && session.package_generation == invocation.package_generation
                    && session.activation_epoch == invocation.activation_epoch
                    && if let Some(delivery) = delivery {
                        plugin_resync_request_hash(session) == delivery.authority.payload_sha256
                    } else {
                        plugin_resync_request_hash(session) == invocation.request_sha256
                    }
                    && request.cursor.as_ref().is_some_and(|cursor| {
                        cursor.expected == session.expected_cursor
                            && cursor.next.event_epoch == session.snapshot_event_epoch
                            && cursor.next.revision == session.snapshot_revision
                            && !cursor.next.resync_required
                    })
            }
            (false, None) => true,
            _ => false,
        };
        let starting_catch_up = delivery
            .is_some_and(|delivery| delivery.authority.mode == PluginDeliveryMode::StartingCatchUp);
        if (!effect_committing && !dispatching_http)
            || (dispatching_http
                && (request.domain_mutation.is_some() || request.kv_patch.is_some()))
            || (starting_catch_up
                && (dispatching_http
                    || request.domain_mutation.is_some()
                    || request.kv_patch.is_some()
                    || request.resync_kv.is_some()
                    || request.cursor.is_none()))
            || invalid_cursor_mode
            || !resync_identity_valid
            || (resync
                && (request.domain_mutation.is_some()
                    || request.kv_patch.is_some()
                    || request.resync_kv.is_none()))
            || (!resync && request.resync_kv.is_some())
        {
            return Err(RepositoryError::Conflict);
        }
        if let Some(mutation) = &request.domain_mutation
            && !has_capability(connection, &plugin, mutation.required_capability())?
        {
            return Err(RepositoryError::Conflict);
        }
        if (request.kv_patch.is_some()
            || matches!(
                request.resync_kv.as_ref(),
                Some(PluginResyncKvCommit::Replace(_))
            ))
            && !has_capability(connection, &plugin, Capability::Storage)?
        {
            return Err(RepositoryError::Conflict);
        }
        if let Some(PluginResyncKvCommit::Replace(entries)) = &request.resync_kv {
            validate_kv_replacement(entries)?;
        }
        if let Some(patch) = &request.kv_patch {
            // Validate the projected quota before performing any invocation effects.
            validate_kv_patch_quota(connection, &plugin.plugin_id, patch)?;
        }

        let terminal_kind = if dispatching_http {
            PluginInvocationTerminalKind::Http
        } else if request.domain_mutation.is_some() {
            PluginInvocationTerminalKind::DomainEffect
        } else if request.kv_patch.is_some() || request.resync_kv.is_some() {
            PluginInvocationTerminalKind::Kv
        } else {
            PluginInvocationTerminalKind::ReadOnly
        };
        let mut rejection = None;
        let mutation = match request.domain_mutation {
            Some(mutation) => {
                connection
                    .execute_batch("SAVEPOINT plugin_guest_effect")
                    .map_err(storage_error)?;
                let result = {
                    let mut unit_of_work = StorageMutationUnitOfWork { connection, now };
                    mutation.execute(&mut unit_of_work)
                };
                match result {
                    Ok(mutation) => {
                        connection
                            .execute_batch("RELEASE SAVEPOINT plugin_guest_effect")
                            .map_err(storage_error)?;
                        Some(mutation)
                    }
                    Err(error) => {
                        let Some(classification) =
                            PluginGuestEffectRejection::from_repository_error(&error)
                        else {
                            return Err(error);
                        };
                        connection
                            .execute_batch(
                                "ROLLBACK TO SAVEPOINT plugin_guest_effect;\
                                 RELEASE SAVEPOINT plugin_guest_effect",
                            )
                            .map_err(storage_error)?;
                        rejection = Some(classification);
                        None
                    }
                }
            }
            None => None,
        };
        after_domain_effect()?;
        if rejection.is_none() {
            if let Some(patch) = &request.kv_patch {
                apply_kv_patch(connection, &plugin, patch, now)?;
            }
            if let Some(PluginResyncKvCommit::Replace(entries)) = &request.resync_kv {
                apply_kv_replacement(connection, &plugin, entries, now)?;
            }
        }
        let cursor = if rejection.is_none() {
            request
                .cursor
                .as_ref()
                .map(|cursor| {
                    advance_cursor_in_transaction(
                        connection,
                        cursor,
                        now,
                        invocation.hook_kind == PluginHookKind::Resync,
                        false,
                    )
                })
                .transpose()?
        } else {
            None
        };
        let deleted = connection
            .execute(
                "DELETE FROM plugin_invocations
                 WHERE operation_id = ?1 AND state = ?2",
                params![
                    request.invocation_operation_id.to_string(),
                    invocation_state_name(invocation.state),
                ],
            )
            .map_err(storage_error)?;
        if deleted != 1 {
            return Err(RepositoryError::Conflict);
        }
        let committed = CommittedPluginInvocation {
            outcome: if rejection.is_some() {
                PluginInvocationPublicOutcome::InvalidOutput
            } else {
                request.outcome
            },
            terminal_kind,
            mutation,
            cursor,
            rejection,
            replayed: false,
        };
        if !plugin_invocation_terminal_shape_is_valid(&committed) {
            return Err(RepositoryError::Conflict);
        }
        if operator_origin(invocation.hook_kind) {
            let receipt_request = stored_invocation_receipt_request_json(&invocation, delivery)?;
            let response = serde_json::to_string(&committed).map_err(storage_error)?;
            write_receipt_response_in_transaction(
                connection,
                invocation.operation_id,
                &receipt_request,
                &response,
                now,
            )?;
        }
        Ok(committed)
    })();
    match result {
        Ok(committed) => {
            if let Err(error) = connection.execute_batch("COMMIT") {
                let _ = connection.execute_batch("ROLLBACK");
                return Err(storage_error(error));
            }
            if let Some(mutation) = &committed.mutation {
                after_mutation_commit(connection, mutation);
            }
            Ok(committed)
        }
        Err(error) => {
            let _ = connection.execute_batch("ROLLBACK");
            Err(error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::lifecycle::complete_plugin_activation;
    use super::super::resync::{get_plugin_cursor, load_plugin_cursor, open_plugin_resync_session};
    use super::super::tests::{
        KEY_BYTES, TestProfile, activate_plugin, authorized_reservation,
        authorized_retained_event_reservation, event_cursor_request, grant_capabilities,
        install_fixture, mutated_event_deliveries, package, package_with_key_and_events,
        package_with_surfaces, plan, plan_result, publish_bytes, record_outer_commits,
        reserve_ambiguous, retention_test_invocation_request,
    };
    use super::super::{
        get_installed_plugin, install_plugin, list_plugin_kv, replace_plugin_grants,
        set_community_plugin_policy, set_plugin_desired_enabled, trust_publisher, uninstall_plugin,
    };
    use super::{
        commit_authorized_plugin_invocation, commit_invocation_for_test,
        commit_plugin_invocation_with, complete_authorized_plugin_invocation,
        list_plugin_invocations, load_invocation, plugin_invocation_terminal_shape_is_valid,
        replay_completed_plugin_operator, reserve_authorized_plugin_invocation,
        reserve_invocation_for_test, terminalize_invocation_for_test,
        terminalize_invocation_outcome_for_test, terminalize_plugin_invocation_with,
        transition_authorized_plugin_invocation, transition_invocation_for_test,
    };
    use crate::package_store::PluginPackageStore;
    use crate::task_ops;
    use jiff::{Timestamp, ToSpan};
    use junban_app::{
        AdvancePluginCursorRequest, AffectedIds, AuthorizedTransitionPluginInvocationRequest,
        BeginPluginResyncRequest, CommitPluginInvocationRequest, CommittedEvent, CommittedMutation,
        CommittedPluginInvocation, CompletePluginActivationRequest,
        CompletePluginInvocationRequest, EventType, InstallPluginRequest, InstalledPlugin,
        PLUGIN_INVOCATION_RETENTION_DAYS, PLUGIN_INVOCATIONS_PER_PLUGIN_MAX, PluginCursorPosition,
        PluginDeliveryMode, PluginDomainEffect, PluginEventCursor, PluginGuestEffectRejection,
        PluginHookKind, PluginInstallSource, PluginInvocationDelivery,
        PluginInvocationPublicOutcome, PluginInvocationState, PluginInvocationTerminalKind,
        PluginKvPatch, PluginManifestEntry, PluginManifestEntrySelector, PluginMutationOutcome,
        PluginRuntimeState, ReplacePluginGrantsRequest, RepositoryError,
        ReservePluginInvocationRequest, ReservedPluginInvocation, ResourceRef, ResyncScope,
        TransitionPluginInvocationRequest, TrustPublisherRequest, plugin_manifest_entry_authority,
        plugin_resync_request_hash,
    };
    use junban_domain::{OperationId, TaskDraft, TaskId, TaskTitle};
    use junban_plugin_sdk::private_body_types::{CommandCall, SurfaceAction};
    use junban_plugin_sdk::{
        Capability, EventKind, InvocationRequest, PluginId, Sha256Digest, SurfaceDeclaration,
        SurfaceKind, SurfaceLocation,
    };
    use rusqlite::{Connection, params};

    #[test]
    fn surface_invocation_entry_binds_the_surface_not_a_nonunique_action() {
        let (_, authority, _) = package("surface-plugin", "1.0.0");
        let mut manifest = authority.manifest().clone();
        manifest.surfaces = vec![
            SurfaceDeclaration {
                id: "dashboard".to_owned(),
                kind: SurfaceKind::View,
                title: "Dashboard".to_owned(),
                icon: None,
                location: SurfaceLocation::Navigation,
                actions: vec!["refresh".to_owned()],
            },
            SurfaceDeclaration {
                id: "sidebar".to_owned(),
                kind: SurfaceKind::Panel,
                title: "Sidebar".to_owned(),
                icon: None,
                location: SurfaceLocation::Sidebar,
                actions: vec!["refresh".to_owned()],
            },
        ];

        let dashboard = PluginManifestEntry::SurfaceAction {
            surface_id: PluginId::parse("dashboard").unwrap(),
            action_id: PluginId::parse("refresh").unwrap(),
        };
        let sidebar = PluginManifestEntry::SurfaceAction {
            surface_id: PluginId::parse("sidebar").unwrap(),
            action_id: PluginId::parse("refresh").unwrap(),
        };
        let dashboard = plugin_manifest_entry_authority(
            &manifest,
            PluginHookKind::HandleSurfaceAction,
            PluginManifestEntrySelector::Requested(&dashboard),
        )
        .unwrap();
        let sidebar = plugin_manifest_entry_authority(
            &manifest,
            PluginHookKind::HandleSurfaceAction,
            PluginManifestEntrySelector::Requested(&sidebar),
        )
        .unwrap();
        assert_eq!(dashboard.required_capability, Some(Capability::UiView));
        assert_eq!(sidebar.required_capability, Some(Capability::UiPanel));
        assert_ne!(dashboard.persisted_id, sidebar.persisted_id);
    }

    #[test]
    fn event_invocations_require_the_exact_granted_subscription_scope() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_000, 0);
        let (bytes, authority, public_key) = package_with_key_and_events(
            "event-plugin",
            "1.0.0",
            Vec::new(),
            &KEY_BYTES,
            vec![EventKind::TaskCreated, EventKind::TaskDeleted],
        );
        publish_bytes(&store, &bytes).unwrap();
        trust_publisher(
            &mut connection,
            OperationId::new(),
            TrustPublisherRequest::new(public_key),
            now,
        )
        .unwrap();
        set_community_plugin_policy(&mut connection, OperationId::new(), true, now).unwrap();
        let PluginMutationOutcome::Committed(_) = install_plugin(
            &mut connection,
            &store,
            OperationId::new(),
            InstallPluginRequest {
                package: authority,
                source: PluginInstallSource::CommunityRegistry,
                replace_existing: false,
                allow_downgrade: false,
            },
            now,
        )
        .unwrap() else {
            panic!("event fixture installation was unexpectedly blocked");
        };
        let installed =
            get_installed_plugin(&connection, PluginId::parse("event-plugin").unwrap()).unwrap();
        let active_without_grant = activate_plugin(&mut connection, &store, &installed, now);
        let reservation = |plugin: &InstalledPlugin, entry: &str| ReservePluginInvocationRequest {
            operation_id: OperationId::new(),
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            hook_kind: PluginHookKind::HandleEvent,
            entry: PluginManifestEntry::Event {
                event_id: PluginId::parse(entry).unwrap(),
            },
            request_sha256: Sha256Digest::of(entry.as_bytes()),
            delivery_operation_id: OperationId::new(),
            resync_session: None,
        };
        assert_eq!(
            reserve_invocation_for_test(
                &mut connection,
                reservation(&active_without_grant, "task-deleted"),
                now,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );

        let event_grant = installed
            .manifest
            .permissions
            .iter()
            .find(|permission| permission.capability == Capability::EventsSubscribe)
            .unwrap()
            .clone();
        replace_plugin_grants(
            &mut connection,
            OperationId::new(),
            ReplacePluginGrantsRequest::new(
                installed.plugin_id.clone(),
                installed.package_generation,
                &installed.manifest.permissions,
                vec![event_grant],
            )
            .unwrap(),
            now,
        )
        .unwrap();
        let granted = get_installed_plugin(&connection, installed.plugin_id.clone()).unwrap();
        let active = activate_plugin(&mut connection, &store, &granted, now);
        let granted_reservation = |entry: &str| ReservePluginInvocationRequest {
            operation_id: OperationId::new(),
            plugin_id: active.plugin_id.clone(),
            package_generation: active.package_generation,
            activation_epoch: active.activation_epoch,
            hook_kind: PluginHookKind::HandleEvent,
            entry: PluginManifestEntry::Event {
                event_id: PluginId::parse(entry).unwrap(),
            },
            request_sha256: Sha256Digest::of(entry.as_bytes()),
            delivery_operation_id: OperationId::new(),
            resync_session: None,
        };

        let reserved =
            reserve_invocation_for_test(&mut connection, granted_reservation("task-deleted"), now)
                .unwrap();
        let invocation = reserved.invocation().unwrap().clone();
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
        let cursor = get_plugin_cursor(&connection, invocation.plugin_id.clone()).unwrap();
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
                resync_kv: None,
                cursor: Some(AdvancePluginCursorRequest {
                    plugin_id: invocation.plugin_id,
                    package_generation: invocation.package_generation,
                    activation_epoch: invocation.activation_epoch,
                    expected: PluginCursorPosition::from(&cursor),
                    next: PluginCursorPosition::from(&cursor),
                }),
                resync_session: None,
            }),
            now,
        )
        .unwrap();
    }

    #[test]
    fn invocation_kv_exact_quota_and_one_byte_over_are_atomic() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_051, 0);
        let plugin = install_fixture(&mut connection, &store, now);
        let plugin = grant_capabilities(
            &mut connection,
            &plugin,
            &[
                Capability::Commands,
                Capability::EventsSubscribe,
                Capability::Storage,
            ],
            now,
        );
        let plugin = activate_plugin(&mut connection, &store, &plugin, now);
        let begin_effect = |connection: &mut Connection,
                            request: ReservePluginInvocationRequest| {
            let operation_id = request.operation_id;
            reserve_invocation_for_test(connection, request, now).unwrap();
            transition_invocation_for_test(
                connection,
                TransitionPluginInvocationRequest {
                    operation_id,
                    plugin_id: plugin.plugin_id.clone(),
                    package_generation: plugin.package_generation,
                    activation_epoch: plugin.activation_epoch,
                    expected_state: PluginInvocationState::Reserved,
                    next_state: PluginInvocationState::EffectCommitting,
                },
                now,
            )
            .unwrap();
        };
        let commit = |invocation_operation_id, patch, cursor| {
            plan(CommitPluginInvocationRequest {
                invocation_operation_id,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                outcome: PluginInvocationPublicOutcome::Completed,
                child_operation_id: None,
                domain_effect: None,
                kv_patch: Some(patch),
                resync_kv: None,
                cursor,
                resync_session: None,
            })
        };

        task_ops::create_task(
            &mut connection,
            OperationId::new(),
            TaskId::new(),
            TaskDraft::new(TaskTitle::new("KV event").unwrap()),
            now,
        )
        .unwrap();
        let cursor = get_plugin_cursor(&connection, plugin.plugin_id.clone()).unwrap();
        let event_id = OperationId::new();
        begin_effect(
            &mut connection,
            retention_test_invocation_request(&plugin, event_id, OperationId::new()),
        );
        let advance = AdvancePluginCursorRequest {
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            expected: PluginCursorPosition::from(&cursor),
            next: PluginCursorPosition {
                event_epoch: cursor.event_epoch.clone(),
                revision: cursor.revision + 1,
                resync_required: false,
            },
        };
        let full = |extra_byte| {
            let mut set = (0..32)
                .map(|index| (format!("key/{index:02}"), vec![index as u8; 65_536]))
                .collect::<Vec<_>>();
            if extra_byte {
                set.push(("new".to_owned(), vec![1]));
            }
            PluginKvPatch {
                set,
                delete: Vec::new(),
            }
        };
        assert_eq!(
            commit_invocation_for_test(
                &mut connection,
                commit(event_id, full(true), Some(advance.clone())),
                now,
            )
            .unwrap_err(),
            RepositoryError::OperationTooLarge
        );
        assert!(
            list_plugin_kv(&connection, plugin.plugin_id.clone())
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            get_plugin_cursor(&connection, plugin.plugin_id.clone()).unwrap(),
            cursor
        );
        let committed = commit_invocation_for_test(
            &mut connection,
            commit(event_id, full(false), Some(advance)),
            now,
        )
        .unwrap();
        assert_eq!(committed.cursor.unwrap().revision, cursor.revision + 1);
        let at_limit = list_plugin_kv(&connection, plugin.plugin_id.clone()).unwrap();
        assert_eq!(
            at_limit
                .iter()
                .map(|entry| entry.value.len())
                .sum::<usize>(),
            2_097_152
        );

        let command = ReservePluginInvocationRequest {
            operation_id: OperationId::new(),
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            hook_kind: PluginHookKind::InvokeCommand,
            entry: PluginManifestEntry::Command {
                command_id: PluginId::parse("run").unwrap(),
            },
            request_sha256: Sha256Digest::of(b"kv quota"),
            delivery_operation_id: OperationId::new(),
            resync_session: None,
        };
        begin_effect(&mut connection, command.clone());
        let replace = |length| PluginKvPatch {
            set: vec![
                ("key/00".to_owned(), vec![42; 65_535]),
                ("moved".to_owned(), vec![7; 65_536]),
                ("new".to_owned(), vec![1; length]),
            ],
            delete: vec!["key/31".to_owned(), "missing".to_owned()],
        };
        assert_eq!(
            commit_invocation_for_test(
                &mut connection,
                commit(command.operation_id, replace(2), None),
                now,
            )
            .unwrap_err(),
            RepositoryError::OperationTooLarge
        );
        assert_eq!(
            list_plugin_kv(&connection, plugin.plugin_id.clone()).unwrap(),
            at_limit
        );
        assert!(matches!(
            reserve_invocation_for_test(&mut connection, command.clone(), now).unwrap(),
            ReservedPluginInvocation::InFlightReplay(_),
        ));
        commit_invocation_for_test(
            &mut connection,
            commit(command.operation_id, replace(1), None),
            now,
        )
        .unwrap();
        assert!(matches!(
            reserve_invocation_for_test(&mut connection, command, now).unwrap(),
            ReservedPluginInvocation::TerminalReplay(_),
        ));
    }

    #[test]
    fn invocation_effect_receipt_cursor_and_cleanup_are_one_transaction() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_175, 0);
        let plugin = install_fixture(&mut connection, &store, now);
        let grants: Vec<_> = plugin
            .manifest
            .permissions
            .iter()
            .filter(|permission| {
                matches!(
                    permission.capability,
                    Capability::EventsSubscribe | Capability::Storage | Capability::TasksWrite
                )
            })
            .cloned()
            .collect();
        replace_plugin_grants(
            &mut connection,
            OperationId::new(),
            ReplacePluginGrantsRequest::new(
                plugin.plugin_id.clone(),
                plugin.package_generation,
                &plugin.manifest.permissions,
                grants,
            )
            .unwrap(),
            now,
        )
        .unwrap();
        let granted = get_installed_plugin(&connection, plugin.plugin_id).unwrap();
        let plugin = activate_plugin(&mut connection, &store, &granted, now);
        let cursor = get_plugin_cursor(&connection, plugin.plugin_id.clone()).unwrap();
        let invocation_operation_id = OperationId::new();
        let reservation = ReservePluginInvocationRequest {
            operation_id: invocation_operation_id,
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            hook_kind: PluginHookKind::HandleEvent,
            entry: PluginManifestEntry::Event {
                event_id: PluginId::parse("task-created").unwrap(),
            },
            request_sha256: Sha256Digest::of(b"request"),
            delivery_operation_id: OperationId::new(),
            resync_session: None,
        };
        assert!(
            !reserve_invocation_for_test(&mut connection, reservation.clone(), now)
                .unwrap()
                .replayed()
        );
        assert!(
            reserve_invocation_for_test(&mut connection, reservation.clone(), now)
                .unwrap()
                .replayed()
        );
        let mut changed_reservation = reservation;
        changed_reservation.request_sha256 = Sha256Digest::of(b"changed");
        assert_eq!(
            reserve_invocation_for_test(&mut connection, changed_reservation, now).unwrap_err(),
            RepositoryError::IdempotencyMismatch
        );
        transition_invocation_for_test(
            &mut connection,
            TransitionPluginInvocationRequest {
                operation_id: invocation_operation_id,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                expected_state: PluginInvocationState::Reserved,
                next_state: PluginInvocationState::EffectCommitting,
            },
            now,
        )
        .unwrap();

        let task_id = TaskId::new();
        let child_operation_id = OperationId::new();
        let request = CommitPluginInvocationRequest {
            invocation_operation_id,
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            outcome: PluginInvocationPublicOutcome::Completed,
            child_operation_id: Some(child_operation_id),
            domain_effect: Some(PluginDomainEffect::CreateTask {
                task_id,
                draft: TaskDraft::new(TaskTitle::new("Plugin task").unwrap()),
            }),
            kv_patch: None,
            resync_kv: None,
            cursor: Some(AdvancePluginCursorRequest {
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                expected: PluginCursorPosition::from(&cursor),
                next: PluginCursorPosition {
                    event_epoch: cursor.event_epoch.clone(),
                    revision: cursor.revision + 1,
                    resync_required: false,
                },
            }),
            resync_session: None,
        };
        let revision_before: i64 = connection
            .query_row(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let mut combined_effect = request.clone();
        combined_effect.kv_patch = Some(PluginKvPatch {
            set: vec![("result/id".to_owned(), task_id.to_string().into_bytes())],
            delete: Vec::new(),
        });
        assert!(matches!(
            plan_result(combined_effect),
            Err(RepositoryError::Conflict)
        ));
        let recorder = record_outer_commits(&mut connection);
        assert!(
            commit_plugin_invocation_with(&mut connection, plan(request.clone()), now, || Err(
                RepositoryError::Storage("injected terminal failure".to_owned())
            ),)
            .is_err()
        );
        assert!(recorder.0.lock().unwrap().is_empty());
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
            task_ops::get_task(&connection, task_id).unwrap_err(),
            RepositoryError::NotFound
        );
        assert_eq!(
            load_invocation(&connection, invocation_operation_id)
                .unwrap()
                .state,
            PluginInvocationState::EffectCommitting
        );

        let committed = commit_invocation_for_test(&mut connection, plan(request), now).unwrap();
        let event = committed.mutation.unwrap().event;
        assert_eq!(event.revision, revision_before as u64 + 1);
        assert_eq!(recorder.0.lock().unwrap().as_slice(), &[event]);
        assert_eq!(committed.cursor.unwrap().revision, cursor.revision + 1);
        assert_eq!(
            task_ops::get_task(&connection, task_id)
                .unwrap()
                .title
                .as_str(),
            "Plugin task"
        );
        assert_eq!(
            load_invocation(&connection, invocation_operation_id).unwrap_err(),
            RepositoryError::NotFound
        );
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
    }

    #[test]
    fn operator_terminal_receipts_survive_reopen_match_hash_expire_and_roll_back() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_183, 0);
        let installed = install_fixture(&mut connection, &store, now);
        let granted = grant_capabilities(
            &mut connection,
            &installed,
            &[Capability::Commands, Capability::Http],
            now,
        );
        let plugin = activate_plugin(&mut connection, &store, &granted, now);
        let operation_id = OperationId::new();
        let request = ReservePluginInvocationRequest {
            operation_id,
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            hook_kind: PluginHookKind::InvokeCommand,
            entry: PluginManifestEntry::Command {
                command_id: PluginId::parse("run").unwrap(),
            },
            request_sha256: Sha256Digest::of(b"terminal-read-only"),
            delivery_operation_id: OperationId::new(),
            resync_session: None,
        };
        reserve_invocation_for_test(&mut connection, request.clone(), now).unwrap();
        assert!(
            terminalize_plugin_invocation_with(
                &mut connection,
                operation_id,
                plugin.plugin_id.clone(),
                plugin.package_generation,
                plugin.activation_epoch,
                now,
                || Err(RepositoryError::Storage(
                    "injected receipt rollback".to_owned()
                )),
            )
            .is_err()
        );
        assert_eq!(
            load_invocation(&connection, operation_id).unwrap().state,
            PluginInvocationState::Reserved
        );
        let receipt_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM operation_receipts WHERE operation_id = ?1",
                [operation_id.to_string()],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(receipt_count, 0);
        let committed = terminalize_invocation_for_test(
            &mut connection,
            operation_id,
            plugin.plugin_id.clone(),
            plugin.package_generation,
            plugin.activation_epoch,
            now,
        )
        .unwrap();
        assert_eq!(
            committed.terminal_kind,
            PluginInvocationTerminalKind::ReadOnly
        );
        let committed_json = serde_json::to_string(&committed).unwrap();
        let backup = crate::backup_ops::create_backup(&connection, &profile.path).unwrap();
        drop(backup);
        drop(connection);

        let mut connection = profile.connection();
        let replay = reserve_invocation_for_test(&mut connection, request.clone(), now).unwrap();
        let terminal = replay.terminal().unwrap();
        assert!(terminal.replayed);
        assert_eq!(serde_json::to_string(terminal).unwrap(), committed_json);
        let mut changed = request.clone();
        changed.request_sha256 = Sha256Digest::of(b"changed-terminal-request");
        assert_eq!(
            reserve_invocation_for_test(&mut connection, changed, now).unwrap_err(),
            RepositoryError::IdempotencyMismatch
        );

        let expired = now
            .checked_add((PLUGIN_INVOCATION_RETENTION_DAYS * 24).hours())
            .unwrap();
        let fresh = reserve_invocation_for_test(&mut connection, request, expired).unwrap();
        assert!(matches!(fresh, ReservedPluginInvocation::Reserved(_)));
    }

    #[test]
    fn operator_public_terminal_classifications_replay_exact_receipt_bytes() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_183, 1);
        let installed = install_fixture(&mut connection, &store, now);
        let granted = grant_capabilities(&mut connection, &installed, &[Capability::Commands], now);
        let plugin = activate_plugin(&mut connection, &store, &granted, now);

        for outcome in [
            PluginInvocationPublicOutcome::Completed,
            PluginInvocationPublicOutcome::Cancelled,
            PluginInvocationPublicOutcome::GuestTrap,
            PluginInvocationPublicOutcome::Timeout,
            PluginInvocationPublicOutcome::ResourceLimit,
            PluginInvocationPublicOutcome::InvalidOutput,
        ] {
            let operation_id = OperationId::new();
            let reservation = ReservePluginInvocationRequest {
                operation_id,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                hook_kind: PluginHookKind::InvokeCommand,
                entry: PluginManifestEntry::Command {
                    command_id: PluginId::parse("run").unwrap(),
                },
                request_sha256: Sha256Digest::of(format!("{outcome:?}").as_bytes()),
                delivery_operation_id: OperationId::new(),
                resync_session: None,
            };
            reserve_invocation_for_test(&mut connection, reservation.clone(), now).unwrap();
            let initial = terminalize_invocation_outcome_for_test(
                &mut connection,
                operation_id,
                plugin.plugin_id.clone(),
                plugin.package_generation,
                plugin.activation_epoch,
                outcome,
                now,
            )
            .unwrap();
            assert_eq!(initial.outcome, outcome);
            let initial_bytes = serde_json::to_vec(&initial).unwrap();
            let replay = reserve_invocation_for_test(&mut connection, reservation.clone(), now)
                .unwrap()
                .terminal()
                .unwrap()
                .clone();
            assert!(replay.replayed);
            assert_eq!(serde_json::to_vec(&replay).unwrap(), initial_bytes);

            let mut changed = reservation;
            changed.request_sha256 = Sha256Digest::of(b"changed terminal request");
            assert_eq!(
                reserve_invocation_for_test(&mut connection, changed, now).unwrap_err(),
                RepositoryError::IdempotencyMismatch
            );
        }
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
    }

    #[test]
    fn operator_domain_and_kv_terminal_receipts_replay_typed_results() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_184, 0);
        let installed = install_fixture(&mut connection, &store, now);
        let granted = grant_capabilities(
            &mut connection,
            &installed,
            &[
                Capability::Commands,
                Capability::Http,
                Capability::TasksWrite,
                Capability::Storage,
            ],
            now,
        );
        let plugin = activate_plugin(&mut connection, &store, &granted, now);
        let reservation = |operation_id, hash: &'static [u8]| ReservePluginInvocationRequest {
            operation_id,
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            hook_kind: PluginHookKind::InvokeCommand,
            entry: PluginManifestEntry::Command {
                command_id: PluginId::parse("run").unwrap(),
            },
            request_sha256: Sha256Digest::of(hash),
            delivery_operation_id: OperationId::new(),
            resync_session: None,
        };

        let domain_operation = OperationId::new();
        let domain_reservation = reservation(domain_operation, b"domain-terminal");
        reserve_invocation_for_test(&mut connection, domain_reservation.clone(), now).unwrap();
        transition_invocation_for_test(
            &mut connection,
            TransitionPluginInvocationRequest {
                operation_id: domain_operation,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                expected_state: PluginInvocationState::Reserved,
                next_state: PluginInvocationState::EffectCommitting,
            },
            now,
        )
        .unwrap();
        let task_id = TaskId::new();
        let child_operation_id = OperationId::new();
        let domain = commit_invocation_for_test(
            &mut connection,
            plan(CommitPluginInvocationRequest {
                invocation_operation_id: domain_operation,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                outcome: PluginInvocationPublicOutcome::Completed,
                child_operation_id: Some(child_operation_id),
                domain_effect: Some(PluginDomainEffect::CreateTask {
                    task_id,
                    draft: TaskDraft::new(TaskTitle::new("Typed terminal").unwrap()),
                }),
                kv_patch: None,
                resync_kv: None,
                cursor: None,
                resync_session: None,
            }),
            now,
        )
        .unwrap();
        assert_eq!(
            domain.terminal_kind,
            PluginInvocationTerminalKind::DomainEffect
        );
        assert!(domain.mutation.as_ref().unwrap().newly_committed);
        let replay =
            reserve_invocation_for_test(&mut connection, domain_reservation.clone(), now).unwrap();
        let replay = replay.terminal().unwrap();
        assert_eq!(
            replay.terminal_kind,
            PluginInvocationTerminalKind::DomainEffect
        );
        assert!(!replay.mutation.as_ref().unwrap().newly_committed);
        assert_eq!(replay.mutation, domain.mutation);
        assert_eq!(
            serde_json::to_vec(replay).unwrap(),
            serde_json::to_vec(&domain).unwrap()
        );
        let mut changed_domain = domain_reservation;
        changed_domain.request_sha256 = Sha256Digest::of(b"changed-domain-terminal");
        assert_eq!(
            reserve_invocation_for_test(&mut connection, changed_domain, now).unwrap_err(),
            RepositoryError::IdempotencyMismatch
        );

        let rejected_operation = OperationId::new();
        let rejected_reservation = reservation(rejected_operation, b"rejected-domain-terminal");
        reserve_invocation_for_test(&mut connection, rejected_reservation.clone(), now).unwrap();
        transition_invocation_for_test(
            &mut connection,
            TransitionPluginInvocationRequest {
                operation_id: rejected_operation,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                expected_state: PluginInvocationState::Reserved,
                next_state: PluginInvocationState::EffectCommitting,
            },
            now,
        )
        .unwrap();
        let rejected = commit_invocation_for_test(
            &mut connection,
            plan(CommitPluginInvocationRequest {
                invocation_operation_id: rejected_operation,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                outcome: PluginInvocationPublicOutcome::Completed,
                child_operation_id: Some(child_operation_id),
                domain_effect: Some(PluginDomainEffect::CreateTask {
                    task_id,
                    draft: TaskDraft::new(TaskTitle::new("Changed typed terminal").unwrap()),
                }),
                kv_patch: None,
                resync_kv: None,
                cursor: None,
                resync_session: None,
            }),
            now,
        )
        .unwrap();
        assert_eq!(
            rejected.outcome,
            PluginInvocationPublicOutcome::InvalidOutput
        );
        assert_eq!(
            rejected.rejection,
            Some(PluginGuestEffectRejection::IdempotencyMismatch)
        );
        let rejected_bytes = serde_json::to_vec(&rejected).unwrap();
        let rejected_replay =
            reserve_invocation_for_test(&mut connection, rejected_reservation.clone(), now)
                .unwrap()
                .terminal()
                .unwrap()
                .clone();
        assert_eq!(
            serde_json::to_vec(&rejected_replay).unwrap(),
            rejected_bytes
        );
        let mut changed_rejection = rejected_reservation;
        changed_rejection.request_sha256 = Sha256Digest::of(b"changed-rejected-terminal");
        assert_eq!(
            reserve_invocation_for_test(&mut connection, changed_rejection, now).unwrap_err(),
            RepositoryError::IdempotencyMismatch
        );

        let kv_operation = OperationId::new();
        let kv_reservation = reservation(kv_operation, b"kv-terminal");
        reserve_invocation_for_test(&mut connection, kv_reservation.clone(), now).unwrap();
        transition_invocation_for_test(
            &mut connection,
            TransitionPluginInvocationRequest {
                operation_id: kv_operation,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                expected_state: PluginInvocationState::Reserved,
                next_state: PluginInvocationState::EffectCommitting,
            },
            now,
        )
        .unwrap();
        let kv = commit_invocation_for_test(
            &mut connection,
            plan(CommitPluginInvocationRequest {
                invocation_operation_id: kv_operation,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                outcome: PluginInvocationPublicOutcome::Completed,
                child_operation_id: None,
                domain_effect: None,
                kv_patch: Some(PluginKvPatch {
                    set: vec![("result/value".to_owned(), vec![1, 2, 3])],
                    delete: Vec::new(),
                }),
                resync_kv: None,
                cursor: None,
                resync_session: None,
            }),
            now,
        )
        .unwrap();
        assert_eq!(kv.terminal_kind, PluginInvocationTerminalKind::Kv);
        assert!(kv.mutation.is_none());
        let mut expected_kv_replay = kv.clone();
        expected_kv_replay.replayed = true;
        assert_eq!(
            reserve_invocation_for_test(&mut connection, kv_reservation.clone(), now)
                .unwrap()
                .terminal()
                .unwrap(),
            &expected_kv_replay
        );
        let mut changed_kv = kv_reservation.clone();
        changed_kv.request_sha256 = Sha256Digest::of(b"changed-kv-terminal");
        assert_eq!(
            reserve_invocation_for_test(&mut connection, changed_kv, now).unwrap_err(),
            RepositoryError::IdempotencyMismatch
        );

        let http_operation = OperationId::new();
        let http_reservation = reservation(http_operation, b"http-terminal");
        reserve_invocation_for_test(&mut connection, http_reservation.clone(), now).unwrap();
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
        let http = commit_invocation_for_test(
            &mut connection,
            plan(CommitPluginInvocationRequest {
                invocation_operation_id: http_operation,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                outcome: PluginInvocationPublicOutcome::Completed,
                child_operation_id: None,
                domain_effect: None,
                kv_patch: None,
                resync_kv: None,
                cursor: None,
                resync_session: None,
            }),
            now,
        )
        .unwrap();
        assert_eq!(http.terminal_kind, PluginInvocationTerminalKind::Http);
        let mut expected_http_replay = http.clone();
        expected_http_replay.replayed = true;
        assert_eq!(
            reserve_invocation_for_test(&mut connection, http_reservation.clone(), now)
                .unwrap()
                .terminal()
                .unwrap(),
            &expected_http_replay
        );
        let mut changed_http = http_reservation.clone();
        changed_http.request_sha256 = Sha256Digest::of(b"changed-http-terminal");
        assert_eq!(
            reserve_invocation_for_test(&mut connection, changed_http, now).unwrap_err(),
            RepositoryError::IdempotencyMismatch
        );
        let backup = crate::backup_ops::create_backup(&connection, &profile.path).unwrap();
        drop(backup);

        let expired = now
            .checked_add((PLUGIN_INVOCATION_RETENTION_DAYS * 24).hours())
            .unwrap();
        assert!(
            reserve_invocation_for_test(&mut connection, http_reservation.clone(), expired)
                .unwrap()
                .invocation()
                .is_some()
        );
        terminalize_invocation_for_test(
            &mut connection,
            http_operation,
            plugin.plugin_id.clone(),
            plugin.package_generation,
            plugin.activation_epoch,
            expired,
        )
        .unwrap();
        assert!(
            reserve_invocation_for_test(&mut connection, kv_reservation, expired)
                .unwrap()
                .invocation()
                .is_some()
        );
    }

    #[test]
    fn guest_effect_rejection_receipts_accept_only_closed_domain_effect_shapes() {
        let valid_rejection = CommittedPluginInvocation {
            outcome: PluginInvocationPublicOutcome::InvalidOutput,
            terminal_kind: PluginInvocationTerminalKind::DomainEffect,
            mutation: None,
            cursor: None,
            rejection: Some(PluginGuestEffectRejection::NotFound),
            replayed: false,
        };
        assert!(plugin_invocation_terminal_shape_is_valid(&valid_rejection));

        let valid_completed_read_only = CommittedPluginInvocation {
            outcome: PluginInvocationPublicOutcome::Completed,
            terminal_kind: PluginInvocationTerminalKind::ReadOnly,
            mutation: None,
            cursor: None,
            rejection: None,
            replayed: false,
        };
        assert!(plugin_invocation_terminal_shape_is_valid(
            &valid_completed_read_only
        ));

        let mut invalid = valid_rejection.clone();
        invalid.outcome = PluginInvocationPublicOutcome::Completed;
        assert!(!plugin_invocation_terminal_shape_is_valid(&invalid));
        let mut invalid = valid_rejection.clone();
        invalid.terminal_kind = PluginInvocationTerminalKind::Kv;
        assert!(!plugin_invocation_terminal_shape_is_valid(&invalid));
        let mut invalid = valid_rejection.clone();
        invalid.mutation = Some(CommittedMutation {
            event: CommittedEvent {
                revision: 1,
                operation_id: OperationId::new(),
                event_type: EventType::new(EventType::TASK_DELETED),
                occurred_at: Timestamp::constant(1_800_000_000, 0),
                primary: Some(ResourceRef::task(TaskId::new())),
                snapshot: None,
                affected: AffectedIds::default(),
                resync: ResyncScope::TASKS,
            },
            uncomplete_outcome: None,
            newly_committed: true,
        });
        assert!(!plugin_invocation_terminal_shape_is_valid(&invalid));
        let mut invalid = valid_rejection;
        invalid.cursor = Some(PluginEventCursor {
            plugin_id: PluginId::parse("receipt-shape").unwrap(),
            event_epoch: OperationId::new().to_string(),
            revision: 1,
            resync_required: false,
            updated_at: Timestamp::constant(1_800_000_000, 0),
        });
        assert!(!plugin_invocation_terminal_shape_is_valid(&invalid));
    }

    #[test]
    fn exact_child_receipt_mismatch_terminalizes_without_advancing_the_cursor() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_184, 0);
        let installed = install_fixture(&mut connection, &store, now);
        let granted = grant_capabilities(
            &mut connection,
            &installed,
            &[Capability::EventsSubscribe, Capability::TasksWrite],
            now,
        );
        let plugin = activate_plugin(&mut connection, &store, &granted, now);
        let cursor = get_plugin_cursor(&connection, plugin.plugin_id.clone()).unwrap();
        let invocation_operation_id = OperationId::new();
        reserve_invocation_for_test(
            &mut connection,
            ReservePluginInvocationRequest {
                operation_id: invocation_operation_id,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                hook_kind: PluginHookKind::HandleEvent,
                entry: PluginManifestEntry::Event {
                    event_id: PluginId::parse("task-created").unwrap(),
                },
                request_sha256: Sha256Digest::of(b"receipt-replay-event"),
                delivery_operation_id: OperationId::new(),
                resync_session: None,
            },
            now,
        )
        .unwrap();
        transition_invocation_for_test(
            &mut connection,
            TransitionPluginInvocationRequest {
                operation_id: invocation_operation_id,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                expected_state: PluginInvocationState::Reserved,
                next_state: PluginInvocationState::EffectCommitting,
            },
            now,
        )
        .unwrap();

        let task_id = TaskId::new();
        let child_operation_id = OperationId::new();
        let draft = TaskDraft::new(TaskTitle::new("Receipt-backed task").unwrap());
        let first = task_ops::create_task(
            &mut connection,
            child_operation_id,
            task_id,
            draft.clone(),
            now,
        )
        .unwrap();
        let revision_after_effect = first.event.revision;
        let request = CommitPluginInvocationRequest {
            invocation_operation_id,
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            outcome: PluginInvocationPublicOutcome::Completed,
            child_operation_id: Some(child_operation_id),
            domain_effect: Some(PluginDomainEffect::CreateTask { task_id, draft }),
            kv_patch: None,
            resync_kv: None,
            cursor: Some(AdvancePluginCursorRequest {
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                expected: PluginCursorPosition::from(&cursor),
                next: PluginCursorPosition {
                    event_epoch: cursor.event_epoch.clone(),
                    revision: revision_after_effect,
                    resync_required: false,
                },
            }),
            resync_session: None,
        };
        let mut changed = request.clone();
        changed.domain_effect = Some(PluginDomainEffect::CreateTask {
            task_id,
            draft: TaskDraft::new(TaskTitle::new("Changed task").unwrap()),
        });
        let rejected = commit_invocation_for_test(&mut connection, plan(changed), now).unwrap();
        assert_eq!(
            rejected.rejection,
            Some(PluginGuestEffectRejection::IdempotencyMismatch)
        );
        assert!(rejected.mutation.is_none());
        assert!(rejected.cursor.is_none());
        assert!(!rejected.replayed);
        assert_eq!(
            get_plugin_cursor(&connection, plugin.plugin_id.clone()).unwrap(),
            cursor
        );
        assert_eq!(
            load_invocation(&connection, invocation_operation_id).unwrap_err(),
            RepositoryError::NotFound
        );
        assert_eq!(
            connection
                .query_row::<i64, _, _>(
                    "SELECT global_revision FROM app_state WHERE singleton = 1",
                    [],
                    |row| row.get(0),
                )
                .unwrap() as u64,
            revision_after_effect
        );
    }

    #[test]
    fn http_only_terminal_cursor_and_invocation_cleanup_are_atomic() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_185, 0);
        let installed = install_fixture(&mut connection, &store, now);
        let granted = grant_capabilities(
            &mut connection,
            &installed,
            &[Capability::EventsSubscribe, Capability::Http],
            now,
        );
        let plugin = activate_plugin(&mut connection, &store, &granted, now);
        let cursor = get_plugin_cursor(&connection, plugin.plugin_id.clone()).unwrap();
        let head: u64 = connection
            .query_row::<i64, _, _>(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap() as u64;
        let operation_id = OperationId::new();
        reserve_invocation_for_test(
            &mut connection,
            ReservePluginInvocationRequest {
                operation_id,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                hook_kind: PluginHookKind::HandleEvent,
                entry: PluginManifestEntry::Event {
                    event_id: PluginId::parse("task-created").unwrap(),
                },
                request_sha256: Sha256Digest::of(b"event"),
                delivery_operation_id: OperationId::new(),
                resync_session: None,
            },
            now,
        )
        .unwrap();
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
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
        connection
            .execute(
                "UPDATE plugin_invocations SET error_code = 'timeout' WHERE operation_id = ?1",
                [operation_id.to_string()],
            )
            .unwrap();
        assert!(crate::plugin_validation::validate_plugin_authority(&connection).is_err());
        connection
            .execute(
                "UPDATE plugin_invocations SET error_code = NULL WHERE operation_id = ?1",
                [operation_id.to_string()],
            )
            .unwrap();
        let request = CommitPluginInvocationRequest {
            invocation_operation_id: operation_id,
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            outcome: PluginInvocationPublicOutcome::Completed,
            child_operation_id: None,
            domain_effect: None,
            kv_patch: None,
            resync_kv: None,
            cursor: Some(AdvancePluginCursorRequest {
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                expected: PluginCursorPosition::from(&cursor),
                next: PluginCursorPosition {
                    event_epoch: cursor.event_epoch.clone(),
                    revision: head,
                    resync_required: false,
                },
            }),
            resync_session: None,
        };
        assert!(
            commit_plugin_invocation_with(&mut connection, plan(request.clone()), now, || Err(
                RepositoryError::Storage("injected HTTP terminal failure".to_owned())
            ),)
            .is_err()
        );
        assert_eq!(
            get_plugin_cursor(&connection, plugin.plugin_id.clone()).unwrap(),
            cursor
        );
        assert_eq!(
            load_invocation(&connection, operation_id).unwrap().state,
            PluginInvocationState::DispatchingHttp
        );

        let committed = commit_invocation_for_test(&mut connection, plan(request), now).unwrap();
        assert_eq!(committed.cursor.unwrap().revision, head);
        assert!(committed.mutation.is_none());
        assert_eq!(
            load_invocation(&connection, operation_id).unwrap_err(),
            RepositoryError::NotFound
        );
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
    fn authorized_delivery_is_recomputed_at_reserve_transition_complete_commit_and_replay() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_188, 0);
        let installed = install_fixture(&mut connection, &store, now);
        let granted = grant_capabilities(&mut connection, &installed, &[Capability::Commands], now);
        let plugin = activate_plugin(&mut connection, &store, &granted, now);
        let entry = PluginManifestEntry::Command {
            command_id: PluginId::parse("run").unwrap(),
        };

        let operation_id = OperationId::new();
        let authorized = authorized_reservation(
            &plugin,
            operation_id,
            PluginHookKind::InvokeCommand,
            entry.clone(),
            PluginDeliveryMode::Active,
            Sha256Digest::of(b"command-body"),
            None,
        );
        let mut changed_reserve = authorized.clone();
        changed_reserve.delivery.authority.host_session_id = OperationId::new();
        assert_eq!(
            reserve_authorized_plugin_invocation(&mut connection, changed_reserve, now)
                .unwrap_err(),
            RepositoryError::Conflict
        );
        reserve_authorized_plugin_invocation(&mut connection, authorized.clone(), now).unwrap();

        let transition = TransitionPluginInvocationRequest {
            operation_id,
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            expected_state: PluginInvocationState::Reserved,
            next_state: PluginInvocationState::EffectCommitting,
        };
        let mut changed_delivery = authorized.delivery.clone();
        changed_delivery.authority.payload_sha256 = Sha256Digest::of(b"changed");
        assert_eq!(
            transition_authorized_plugin_invocation(
                &mut connection,
                AuthorizedTransitionPluginInvocationRequest {
                    request: transition.clone(),
                    delivery: changed_delivery.clone(),
                },
                now,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );
        transition_authorized_plugin_invocation(
            &mut connection,
            AuthorizedTransitionPluginInvocationRequest {
                request: transition,
                delivery: authorized.delivery.clone(),
            },
            now,
        )
        .unwrap();

        let planned = |delivery| {
            junban_app::plan_authorized_plugin_invocation_commit(
                junban_app::AuthorizedCommitPluginInvocationRequest {
                    request: junban_app::CommitPluginInvocationRequest {
                        invocation_operation_id: operation_id,
                        plugin_id: plugin.plugin_id.clone(),
                        package_generation: plugin.package_generation,
                        activation_epoch: plugin.activation_epoch,
                        outcome: PluginInvocationPublicOutcome::Completed,
                        child_operation_id: None,
                        domain_effect: None,
                        kv_patch: None,
                        resync_kv: None,
                        cursor: None,
                        resync_session: None,
                    },
                    delivery,
                },
            )
            .unwrap()
        };
        assert_eq!(
            commit_authorized_plugin_invocation(&mut connection, planned(changed_delivery), now,)
                .unwrap_err(),
            RepositoryError::Conflict
        );
        let committed = commit_authorized_plugin_invocation(
            &mut connection,
            planned(authorized.delivery.clone()),
            now,
        )
        .unwrap();
        assert_eq!(
            committed.terminal_kind,
            PluginInvocationTerminalKind::ReadOnly
        );

        let completion_operation = OperationId::new();
        let completion = authorized_reservation(
            &plugin,
            completion_operation,
            PluginHookKind::InvokeCommand,
            entry,
            PluginDeliveryMode::Active,
            Sha256Digest::of(b"completion-body"),
            None,
        );
        reserve_authorized_plugin_invocation(&mut connection, completion.clone(), now).unwrap();
        let mut changed_completion = completion.delivery.clone();
        changed_completion.request_sha256 = Sha256Digest::of(b"changed");
        assert_eq!(
            complete_authorized_plugin_invocation(
                &mut connection,
                CompletePluginInvocationRequest {
                    operation_id: completion_operation,
                    plugin_id: plugin.plugin_id.clone(),
                    package_generation: plugin.package_generation,
                    activation_epoch: plugin.activation_epoch,
                    outcome: PluginInvocationPublicOutcome::Completed,
                    delivery: changed_completion,
                },
                now,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );
        complete_authorized_plugin_invocation(
            &mut connection,
            CompletePluginInvocationRequest {
                operation_id: completion_operation,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                outcome: PluginInvocationPublicOutcome::Completed,
                delivery: completion.delivery.clone(),
            },
            now,
        )
        .unwrap();
        assert!(matches!(
            reserve_authorized_plugin_invocation(&mut connection, completion.clone(), now).unwrap(),
            ReservedPluginInvocation::TerminalReplay(_)
        ));
        let mut changed_replay = completion;
        changed_replay.delivery.authority.host_session_id = OperationId::new();
        assert_eq!(
            reserve_authorized_plugin_invocation(&mut connection, changed_replay, now).unwrap_err(),
            RepositoryError::Conflict
        );
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
    }

    #[test]
    fn completed_operator_replays_by_stable_identity_across_host_rotation() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_188, 20);
        let installed = install_fixture(&mut connection, &store, now);
        let granted = grant_capabilities(&mut connection, &installed, &[Capability::Commands], now);
        let plugin = activate_plugin(&mut connection, &store, &granted, now);
        let operation_id = OperationId::new();
        let entry_id = PluginId::parse("run").unwrap();
        let private_body = serde_json::to_vec(&InvocationRequest::invoke_command(
            Some(entry_id.to_string()),
            CommandCall {
                command_id: entry_id.to_string(),
                values: Vec::new(),
            },
        ))
        .unwrap();
        let identity = junban_app::PluginOperatorRequestIdentity::from_canonical_private_body(
            operation_id,
            plugin.plugin_id.clone(),
            PluginHookKind::InvokeCommand,
            entry_id.clone(),
            entry_id.as_str(),
            &private_body,
        )
        .unwrap();
        let authorized = authorized_reservation(
            &plugin,
            operation_id,
            PluginHookKind::InvokeCommand,
            PluginManifestEntry::Command {
                command_id: entry_id.clone(),
            },
            PluginDeliveryMode::Active,
            identity.payload_sha256.clone(),
            None,
        );
        let first_host_session = authorized.delivery.authority.host_session_id;
        reserve_authorized_plugin_invocation(&mut connection, authorized.clone(), now).unwrap();
        let committed = complete_authorized_plugin_invocation(
            &mut connection,
            CompletePluginInvocationRequest {
                operation_id,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                outcome: PluginInvocationPublicOutcome::Completed,
                delivery: authorized.delivery.clone(),
            },
            now,
        )
        .unwrap();

        let replay = replay_completed_plugin_operator(&mut connection, identity.clone(), now)
            .unwrap()
            .unwrap();
        assert!(replay.replayed);
        assert_eq!(
            serde_json::to_string(&replay).unwrap(),
            serde_json::to_string(&committed).unwrap()
        );

        let rotated_delivery = PluginInvocationDelivery::new(
            junban_app::PluginDeliveryAuthority {
                host_session_id: OperationId::new(),
                ..authorized.delivery.authority.clone()
            },
            PluginHookKind::InvokeCommand,
            entry_id.clone(),
        )
        .unwrap();
        assert_ne!(
            rotated_delivery.authority.host_session_id,
            first_host_session
        );
        let mut rotated = authorized.clone();
        rotated.request.request_sha256 = rotated_delivery.request_sha256.clone();
        rotated.delivery = rotated_delivery;
        assert_eq!(
            reserve_authorized_plugin_invocation(&mut connection, rotated, now).unwrap_err(),
            RepositoryError::IdempotencyMismatch
        );
        assert!(
            replay_completed_plugin_operator(&mut connection, identity.clone(), now)
                .unwrap()
                .is_some()
        );

        let mut changed_body = identity.clone();
        changed_body.payload_sha256 = Sha256Digest::of(b"changed body");
        let mut changed_entry = identity.clone();
        changed_entry.persisted_entry_id = PluginId::parse("other-command").unwrap();
        let mut changed_hook = identity.clone();
        changed_hook.hook_kind = PluginHookKind::HandleSurfaceAction;
        let mut changed_plugin = identity.clone();
        changed_plugin.plugin_id = PluginId::parse("other-plugin").unwrap();
        for changed in [changed_body, changed_entry, changed_hook, changed_plugin] {
            assert_eq!(
                replay_completed_plugin_operator(&mut connection, changed, now).unwrap_err(),
                RepositoryError::IdempotencyMismatch
            );
        }
        let absent = junban_app::PluginOperatorRequestIdentity::new(
            OperationId::new(),
            plugin.plugin_id.clone(),
            PluginHookKind::InvokeCommand,
            entry_id.clone(),
            identity.payload_sha256.clone(),
        )
        .unwrap();
        assert!(
            replay_completed_plugin_operator(&mut connection, absent, now)
                .unwrap()
                .is_none()
        );

        let in_flight_operation = OperationId::new();
        let in_flight = authorized_reservation(
            &plugin,
            in_flight_operation,
            PluginHookKind::InvokeCommand,
            PluginManifestEntry::Command {
                command_id: entry_id.clone(),
            },
            PluginDeliveryMode::Active,
            identity.payload_sha256.clone(),
            None,
        );
        reserve_authorized_plugin_invocation(&mut connection, in_flight, now).unwrap();
        let in_flight_identity = junban_app::PluginOperatorRequestIdentity::new(
            in_flight_operation,
            plugin.plugin_id.clone(),
            PluginHookKind::InvokeCommand,
            entry_id.clone(),
            identity.payload_sha256.clone(),
        )
        .unwrap();
        assert!(
            replay_completed_plugin_operator(&mut connection, in_flight_identity.clone(), now)
                .unwrap()
                .is_none()
        );
        connection
            .execute(
                "DELETE FROM plugin_invocations WHERE operation_id = ?1",
                [in_flight_operation.to_string()],
            )
            .unwrap();
        assert!(
            replay_completed_plugin_operator(&mut connection, in_flight_identity, now)
                .unwrap()
                .is_none()
        );
        assert!(
            junban_app::PluginOperatorRequestIdentity::new(
                OperationId::new(),
                plugin.plugin_id.clone(),
                PluginHookKind::HandleEvent,
                PluginId::parse("task-created").unwrap(),
                identity.payload_sha256.clone(),
            )
            .is_err()
        );

        set_plugin_desired_enabled(
            &mut connection,
            &store,
            OperationId::new(),
            plugin.plugin_id.clone(),
            false,
            now,
        )
        .unwrap();
        assert!(
            replay_completed_plugin_operator(&mut connection, identity.clone(), now)
                .unwrap()
                .is_some()
        );
        uninstall_plugin(
            &mut connection,
            &store,
            OperationId::new(),
            plugin.plugin_id,
            now,
        )
        .unwrap();
        let replay_after_uninstall =
            replay_completed_plugin_operator(&mut connection, identity, now)
                .unwrap()
                .unwrap();
        assert_eq!(
            serde_json::to_string(&replay_after_uninstall).unwrap(),
            serde_json::to_string(&committed).unwrap()
        );
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
        let backup = crate::backup_ops::create_backup(&connection, &profile.path).unwrap();
        drop(backup);
    }

    #[test]
    fn completed_surface_action_replays_with_stale_host_session_and_changed_body_conflicts() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_188, 21);
        let (bytes, authority, public_key) = package_with_surfaces(
            "action-plugin",
            "1.0.0",
            Vec::new(),
            &KEY_BYTES,
            Vec::new(),
            vec![SurfaceDeclaration {
                id: "dashboard".to_owned(),
                kind: SurfaceKind::View,
                title: "Dashboard".to_owned(),
                icon: None,
                location: SurfaceLocation::Workspace,
                actions: vec!["refresh".to_owned()],
            }],
        );
        assert_eq!(publish_bytes(&store, &bytes).unwrap(), authority);
        trust_publisher(
            &mut connection,
            OperationId::new(),
            TrustPublisherRequest::new(public_key),
            now,
        )
        .unwrap();
        set_community_plugin_policy(&mut connection, OperationId::new(), true, now).unwrap();
        install_plugin(
            &mut connection,
            &store,
            OperationId::new(),
            InstallPluginRequest {
                package: authority,
                source: PluginInstallSource::CommunityRegistry,
                replace_existing: false,
                allow_downgrade: false,
            },
            now,
        )
        .unwrap();
        let installed =
            get_installed_plugin(&connection, PluginId::parse("action-plugin").unwrap()).unwrap();
        let ui_grant = installed
            .manifest
            .permissions
            .iter()
            .find(|permission| permission.capability == Capability::UiView)
            .unwrap()
            .clone();
        let granted = replace_plugin_grants(
            &mut connection,
            OperationId::new(),
            ReplacePluginGrantsRequest::new(
                installed.plugin_id.clone(),
                installed.package_generation,
                &installed.manifest.permissions,
                vec![ui_grant],
            )
            .unwrap(),
            now,
        )
        .unwrap();
        assert!(granted.event.snapshot.is_some());
        let granted = get_installed_plugin(&connection, installed.plugin_id).unwrap();
        let plugin = activate_plugin(&mut connection, &store, &granted, now);

        let surface_id = PluginId::parse("dashboard").unwrap();
        let action_id = PluginId::parse("refresh").unwrap();
        let entry = PluginManifestEntry::SurfaceAction {
            surface_id: surface_id.clone(),
            action_id: action_id.clone(),
        };
        let persisted_entry_id = junban_app::plugin_manifest_entry_persisted_id(&entry).unwrap();
        let private_body = serde_json::to_vec(&InvocationRequest::handle_surface_action(
            Some(surface_id.to_string()),
            SurfaceAction {
                surface_id: surface_id.to_string(),
                action_id: action_id.to_string(),
                values: Vec::new(),
            },
        ))
        .unwrap();
        let operation_id = OperationId::new();
        let identity = junban_app::PluginOperatorRequestIdentity::from_canonical_private_body(
            operation_id,
            plugin.plugin_id.clone(),
            PluginHookKind::HandleSurfaceAction,
            persisted_entry_id,
            surface_id.as_str(),
            &private_body,
        )
        .unwrap();
        let authorized = authorized_reservation(
            &plugin,
            operation_id,
            PluginHookKind::HandleSurfaceAction,
            entry,
            PluginDeliveryMode::Active,
            identity.payload_sha256.clone(),
            None,
        );
        reserve_authorized_plugin_invocation(&mut connection, authorized.clone(), now).unwrap();
        let committed = complete_authorized_plugin_invocation(
            &mut connection,
            CompletePluginInvocationRequest {
                operation_id,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                outcome: PluginInvocationPublicOutcome::Completed,
                delivery: authorized.delivery,
            },
            now,
        )
        .unwrap();

        let replay = replay_completed_plugin_operator(&mut connection, identity.clone(), now)
            .unwrap()
            .unwrap();
        assert_eq!(
            serde_json::to_string(&replay).unwrap(),
            serde_json::to_string(&committed).unwrap()
        );
        let mut changed = identity;
        changed.payload_sha256 = Sha256Digest::of(b"changed action body");
        assert_eq!(
            replay_completed_plugin_operator(&mut connection, changed, now).unwrap_err(),
            RepositoryError::IdempotencyMismatch
        );
    }

    #[test]
    fn operator_receipt_stable_and_executed_authority_corruption_fails_all_validators() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_700_000_188, 21);
        let installed = install_fixture(&mut connection, &store, now);
        let granted = grant_capabilities(&mut connection, &installed, &[Capability::Commands], now);
        let plugin = activate_plugin(&mut connection, &store, &granted, now);
        let operation_id = OperationId::new();
        let authorized = authorized_reservation(
            &plugin,
            operation_id,
            PluginHookKind::InvokeCommand,
            PluginManifestEntry::Command {
                command_id: PluginId::parse("run").unwrap(),
            },
            PluginDeliveryMode::Active,
            Sha256Digest::of(b"receipt authority body"),
            None,
        );
        reserve_authorized_plugin_invocation(&mut connection, authorized.clone(), now).unwrap();
        complete_authorized_plugin_invocation(
            &mut connection,
            CompletePluginInvocationRequest {
                operation_id,
                plugin_id: plugin.plugin_id,
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                outcome: PluginInvocationPublicOutcome::Completed,
                delivery: authorized.delivery,
            },
            now,
        )
        .unwrap();
        let (canonical_request, canonical_response): (String, String) = connection
            .query_row(
                "SELECT request_json, response_json FROM operation_receipts WHERE operation_id = ?1",
                [operation_id.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        let backup = crate::backup_ops::create_backup(&connection, &profile.path).unwrap();
        let candidate = crate::backup_ops::prepare_restore(&profile.path, backup).unwrap();
        let mut attacks = Vec::new();
        let mut changed_stable: serde_json::Value =
            serde_json::from_str(&canonical_request).unwrap();
        changed_stable["stable"]["payload_sha256"] = serde_json::Value::String("11".repeat(32));
        attacks.push(serde_json::to_string(&changed_stable).unwrap());
        let mut changed_final: serde_json::Value =
            serde_json::from_str(&canonical_request).unwrap();
        changed_final["executed"]["request_sha256"] = serde_json::Value::String("22".repeat(32));
        attacks.push(serde_json::to_string(&changed_final).unwrap());
        for attack in attacks {
            connection
                .execute(
                    "UPDATE operation_receipts SET request_json = ?2 WHERE operation_id = ?1",
                    params![operation_id.to_string(), attack],
                )
                .unwrap();
            assert!(crate::plugin_validation::validate_plugin_authority(&connection).is_err());
            assert!(crate::backup_ops::create_backup(&connection, &profile.path).is_err());
            connection
                .execute(
                    "UPDATE operation_receipts SET request_json = ?2 WHERE operation_id = ?1",
                    params![operation_id.to_string(), canonical_request],
                )
                .unwrap();
            crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
        }

        let candidate_connection = Connection::open(candidate.path()).unwrap();
        candidate_connection
            .execute(
                "UPDATE operation_receipts SET request_json = ?2 WHERE operation_id = ?1",
                params![operation_id.to_string(), changed_final.to_string()],
            )
            .unwrap();
        drop(candidate_connection);
        assert!(
            crate::backup_ops::restore_backup(&mut connection, &profile.path, candidate).is_err()
        );
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();

        let mut missing_outcome: serde_json::Value =
            serde_json::from_str(&canonical_response).unwrap();
        missing_outcome.as_object_mut().unwrap().remove("outcome");
        let mut unknown_outcome: serde_json::Value =
            serde_json::from_str(&canonical_response).unwrap();
        unknown_outcome["outcome"] = serde_json::Value::String("unknown".to_owned());
        for malformed_response in [missing_outcome.to_string(), unknown_outcome.to_string()] {
            connection
                .execute(
                    "UPDATE operation_receipts SET response_json = ?2 WHERE operation_id = ?1",
                    params![operation_id.to_string(), malformed_response],
                )
                .unwrap();
            drop(connection);
            assert!(crate::ProfileOwner::open(&profile.path).is_err());
            connection = Connection::open(profile.path.join("junban.sqlite3")).unwrap();
            let retained: i64 = connection
                .query_row(
                    "SELECT COUNT(*) FROM operation_receipts WHERE operation_id = ?1",
                    [operation_id.to_string()],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(retained, 1);
            connection
                .execute(
                    "UPDATE operation_receipts SET response_json = ?2 WHERE operation_id = ?1",
                    params![operation_id.to_string(), canonical_response],
                )
                .unwrap();
            drop(connection);
            let owner = crate::ProfileOwner::open(&profile.path).unwrap();
            drop(owner);
            connection = Connection::open(profile.path.join("junban.sqlite3")).unwrap();
        }
        crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
    }

    #[test]
    fn starting_resync_binds_session_payload_inside_final_request_hash() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_187, 0);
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
        let plugin = get_installed_plugin(&connection, installed.plugin_id).unwrap();
        let operation_id = OperationId::new();
        let session = open_plugin_resync_session(
            &mut connection,
            BeginPluginResyncRequest {
                operation_id,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
            },
            now,
        )
        .unwrap();
        let authorized = authorized_reservation(
            &plugin,
            operation_id,
            PluginHookKind::Resync,
            PluginManifestEntry::Resync,
            PluginDeliveryMode::StartingResync,
            plugin_resync_request_hash(&session),
            Some(session),
        );
        assert_ne!(
            authorized.request.request_sha256,
            authorized.delivery.authority.payload_sha256
        );
        let reserved =
            reserve_authorized_plugin_invocation(&mut connection, authorized, now).unwrap();
        assert!(matches!(reserved, ReservedPluginInvocation::Reserved(_)));
    }

    #[test]
    fn starting_catch_up_delivery_rejects_active_and_http_authority() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_189, 0);
        let installed = install_fixture(&mut connection, &store, now);
        let granted = grant_capabilities(
            &mut connection,
            &installed,
            &[Capability::EventsSubscribe, Capability::Http],
            now,
        );
        let plugin = activate_plugin(&mut connection, &store, &granted, now);
        let expected_cursor = load_plugin_cursor(&connection, &plugin.plugin_id).unwrap();
        task_ops::create_task(
            &mut connection,
            OperationId::new(),
            TaskId::new(),
            TaskDraft::new(TaskTitle::new("Catch-up event").unwrap()),
            now,
        )
        .unwrap();
        let head_revision = u64::try_from(
            connection
                .query_row(
                    "SELECT global_revision FROM app_state WHERE singleton = 1",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
        )
        .unwrap();
        assert_eq!(head_revision, expected_cursor.revision + 1);
        connection
            .execute(
                "UPDATE plugins SET runtime_state = 'starting' WHERE plugin_id = ?1",
                [plugin.plugin_id.as_str()],
            )
            .unwrap();
        let plugin = get_installed_plugin(&connection, plugin.plugin_id).unwrap();
        let active = authorized_retained_event_reservation(
            &connection,
            &plugin,
            OperationId::new(),
            PluginDeliveryMode::Active,
        );
        assert_eq!(
            reserve_authorized_plugin_invocation(&mut connection, active, now).unwrap_err(),
            RepositoryError::Conflict
        );

        let operation_id = OperationId::new();
        let catch_up = authorized_retained_event_reservation(
            &connection,
            &plugin,
            operation_id,
            PluginDeliveryMode::StartingCatchUp,
        );
        let source = catch_up.delivery.retained_event_source().unwrap();
        let catch_up_cursor = AdvancePluginCursorRequest {
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            expected: source.expected_cursor.clone(),
            next: source.next_cursor.clone(),
        };
        reserve_authorized_plugin_invocation(&mut connection, catch_up.clone(), now).unwrap();
        assert_eq!(
            transition_authorized_plugin_invocation(
                &mut connection,
                AuthorizedTransitionPluginInvocationRequest {
                    request: TransitionPluginInvocationRequest {
                        operation_id,
                        plugin_id: plugin.plugin_id.clone(),
                        package_generation: plugin.package_generation,
                        activation_epoch: plugin.activation_epoch,
                        expected_state: PluginInvocationState::Reserved,
                        next_state: PluginInvocationState::DispatchingHttp,
                    },
                    delivery: catch_up.delivery.clone(),
                },
                now,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );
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
                delivery: catch_up.delivery.clone(),
            },
            now,
        )
        .unwrap();
        assert_eq!(
            complete_authorized_plugin_invocation(
                &mut connection,
                CompletePluginInvocationRequest {
                    operation_id,
                    plugin_id: plugin.plugin_id.clone(),
                    package_generation: plugin.package_generation,
                    activation_epoch: plugin.activation_epoch,
                    outcome: PluginInvocationPublicOutcome::Completed,
                    delivery: catch_up.delivery.clone(),
                },
                now,
            )
            .unwrap_err(),
            RepositoryError::Conflict
        );
        let planned = junban_app::plan_authorized_plugin_invocation_commit(
            junban_app::AuthorizedCommitPluginInvocationRequest {
                request: junban_app::CommitPluginInvocationRequest {
                    invocation_operation_id: operation_id,
                    plugin_id: plugin.plugin_id.clone(),
                    package_generation: plugin.package_generation,
                    activation_epoch: plugin.activation_epoch,
                    outcome: PluginInvocationPublicOutcome::Completed,
                    child_operation_id: None,
                    domain_effect: None,
                    kv_patch: None,
                    resync_kv: None,
                    cursor: None,
                    resync_session: None,
                },
                delivery: catch_up.delivery.clone(),
            },
        )
        .unwrap();
        assert_eq!(
            commit_authorized_plugin_invocation(&mut connection, planned, now).unwrap_err(),
            RepositoryError::Conflict
        );
        let planned = junban_app::plan_authorized_plugin_invocation_commit(
            junban_app::AuthorizedCommitPluginInvocationRequest {
                request: junban_app::CommitPluginInvocationRequest {
                    invocation_operation_id: operation_id,
                    plugin_id: plugin.plugin_id.clone(),
                    package_generation: plugin.package_generation,
                    activation_epoch: plugin.activation_epoch,
                    outcome: PluginInvocationPublicOutcome::Completed,
                    child_operation_id: None,
                    domain_effect: None,
                    kv_patch: None,
                    resync_kv: None,
                    cursor: Some(catch_up_cursor),
                    resync_session: None,
                },
                delivery: catch_up.delivery,
            },
        )
        .unwrap();
        commit_authorized_plugin_invocation(&mut connection, planned, now).unwrap();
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
        .unwrap();
        let active_plugin = get_installed_plugin(&connection, plugin.plugin_id).unwrap();
        assert_eq!(active_plugin.runtime_state, PluginRuntimeState::Active);
        task_ops::create_task(
            &mut connection,
            OperationId::new(),
            TaskId::new(),
            TaskDraft::new(TaskTitle::new("Live event").unwrap()),
            now,
        )
        .unwrap();
        let live_event = authorized_retained_event_reservation(
            &connection,
            &active_plugin,
            OperationId::new(),
            PluginDeliveryMode::Active,
        );
        assert!(matches!(
            reserve_authorized_plugin_invocation(&mut connection, live_event, now).unwrap(),
            ReservedPluginInvocation::Reserved(_)
        ));
    }

    #[test]
    fn retained_event_source_is_revalidated_at_every_stage_and_cannot_jump_to_head() {
        for mode in [
            PluginDeliveryMode::StartingCatchUp,
            PluginDeliveryMode::Active,
        ] {
            let profile = TestProfile::new();
            let mut connection = profile.connection();
            let store = PluginPackageStore::open(&profile.path).unwrap();
            let now = Timestamp::constant(1_800_000_189, mode as i32);
            let installed = install_fixture(&mut connection, &store, now);
            let granted = grant_capabilities(
                &mut connection,
                &installed,
                &[Capability::EventsSubscribe],
                now,
            );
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
            task_ops::create_task(
                &mut connection,
                OperationId::new(),
                TaskId::new(),
                TaskDraft::new(TaskTitle::new("Exact source").unwrap()),
                now,
            )
            .unwrap();
            let operation_id = OperationId::new();
            let authorized =
                authorized_retained_event_reservation(&connection, &plugin, operation_id, mode);

            for changed in mutated_event_deliveries(&authorized.delivery) {
                let mut request = authorized.clone();
                request.delivery = changed;
                assert_eq!(
                    reserve_authorized_plugin_invocation(&mut connection, request, now)
                        .unwrap_err(),
                    RepositoryError::Conflict
                );
            }
            reserve_authorized_plugin_invocation(&mut connection, authorized.clone(), now).unwrap();

            let transition = TransitionPluginInvocationRequest {
                operation_id,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                expected_state: PluginInvocationState::Reserved,
                next_state: PluginInvocationState::EffectCommitting,
            };
            for changed in mutated_event_deliveries(&authorized.delivery) {
                assert_eq!(
                    transition_authorized_plugin_invocation(
                        &mut connection,
                        AuthorizedTransitionPluginInvocationRequest {
                            request: transition.clone(),
                            delivery: changed,
                        },
                        now,
                    )
                    .unwrap_err(),
                    RepositoryError::Conflict
                );
            }
            transition_authorized_plugin_invocation(
                &mut connection,
                AuthorizedTransitionPluginInvocationRequest {
                    request: transition,
                    delivery: authorized.delivery.clone(),
                },
                now,
            )
            .unwrap();

            task_ops::create_task(
                &mut connection,
                OperationId::new(),
                TaskId::new(),
                TaskDraft::new(TaskTitle::new("Later head").unwrap()),
                now,
            )
            .unwrap();
            let head = connection
                .query_row::<i64, _, _>(
                    "SELECT global_revision FROM app_state WHERE singleton = 1",
                    [],
                    |row| row.get(0),
                )
                .unwrap() as u64;
            let exact_cursor = event_cursor_request(&plugin, &authorized.delivery);
            assert!(head > exact_cursor.next.revision);
            let planned = |delivery, cursor| {
                junban_app::plan_authorized_plugin_invocation_commit(
                    junban_app::AuthorizedCommitPluginInvocationRequest {
                        request: CommitPluginInvocationRequest {
                            invocation_operation_id: operation_id,
                            plugin_id: plugin.plugin_id.clone(),
                            package_generation: plugin.package_generation,
                            activation_epoch: plugin.activation_epoch,
                            outcome: PluginInvocationPublicOutcome::Completed,
                            child_operation_id: None,
                            domain_effect: None,
                            kv_patch: None,
                            resync_kv: None,
                            cursor: Some(cursor),
                            resync_session: None,
                        },
                        delivery,
                    },
                )
                .unwrap()
            };
            for changed in mutated_event_deliveries(&authorized.delivery) {
                assert_eq!(
                    commit_authorized_plugin_invocation(
                        &mut connection,
                        planned(changed, exact_cursor.clone()),
                        now,
                    )
                    .unwrap_err(),
                    RepositoryError::Conflict
                );
            }

            let mut jump_to_head = exact_cursor.clone();
            jump_to_head.next.revision = head;
            assert_eq!(
                commit_authorized_plugin_invocation(
                    &mut connection,
                    planned(authorized.delivery.clone(), jump_to_head),
                    now,
                )
                .unwrap_err(),
                RepositoryError::Conflict
            );
            let committed = commit_authorized_plugin_invocation(
                &mut connection,
                planned(authorized.delivery, exact_cursor.clone()),
                now,
            )
            .unwrap();
            assert_eq!(
                committed.cursor.unwrap().revision,
                exact_cursor.next.revision
            );
        }
    }

    #[test]
    fn terminalization_and_exact_retry_race_cannot_reinsert_an_invocation() {
        use std::sync::{Arc, Barrier};

        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_193, 0);
        let installed = install_fixture(&mut connection, &store, now);
        let granted = grant_capabilities(&mut connection, &installed, &[Capability::Commands], now);
        let plugin = activate_plugin(&mut connection, &store, &granted, now);
        let database = profile.path.join("junban.sqlite3");

        for iteration in 0..24 {
            let operation_id = OperationId::new();
            let request = ReservePluginInvocationRequest {
                operation_id,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                hook_kind: PluginHookKind::InvokeCommand,
                entry: PluginManifestEntry::Command {
                    command_id: PluginId::parse("run").unwrap(),
                },
                request_sha256: Sha256Digest::of(format!("terminal-race-{iteration}").as_bytes()),
                delivery_operation_id: OperationId::new(),
                resync_session: None,
            };
            reserve_invocation_for_test(&mut connection, request.clone(), now).unwrap();

            let complete_connection = crate::open_connection(&database).unwrap();
            let retry_connection = crate::open_connection(&database).unwrap();
            let barrier = Arc::new(Barrier::new(3));
            let complete_barrier = Arc::clone(&barrier);
            let complete_plugin = plugin.clone();
            let complete = std::thread::spawn(move || {
                let mut connection = complete_connection;
                complete_barrier.wait();
                terminalize_invocation_for_test(
                    &mut connection,
                    operation_id,
                    complete_plugin.plugin_id,
                    complete_plugin.package_generation,
                    complete_plugin.activation_epoch,
                    now,
                )
            });
            let retry_barrier = Arc::clone(&barrier);
            let retry_request = request.clone();
            let retry = std::thread::spawn(move || {
                let mut connection = retry_connection;
                retry_barrier.wait();
                reserve_invocation_for_test(&mut connection, retry_request, now)
            });
            barrier.wait();
            complete.join().unwrap().unwrap();
            assert!(matches!(
                retry.join().unwrap().unwrap(),
                ReservedPluginInvocation::InFlightReplay(_)
                    | ReservedPluginInvocation::TerminalReplay(_)
            ));

            let terminal = reserve_invocation_for_test(&mut connection, request, now).unwrap();
            assert!(matches!(
                terminal,
                ReservedPluginInvocation::TerminalReplay(_)
            ));
            assert_eq!(
                connection
                    .query_row::<i64, _, _>(
                        "SELECT COUNT(*) FROM plugin_invocations WHERE operation_id = ?1",
                        [operation_id.to_string()],
                        |row| row.get(0),
                    )
                    .unwrap(),
                0
            );
        }
    }

    #[test]
    fn invocation_reservation_prunes_safe_expiry_and_suspends_at_the_ceiling() {
        let profile = TestProfile::new();
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let now = Timestamp::constant(1_800_000_195, 0);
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
        let future = OperationId::new();
        let fractional = Timestamp::constant(1_800_000_195, 1);
        let retention = (PLUGIN_INVOCATION_RETENTION_DAYS * 24).hours();
        reserve_invocation_for_test(&mut connection, reserve(future), fractional).unwrap();
        let blocked = reserve(OperationId::new());
        let cutoff = now.checked_add(retention).unwrap();
        assert_eq!(
            reserve_invocation_for_test(&mut connection, blocked.clone(), cutoff).unwrap_err(),
            RepositoryError::Conflict
        );
        assert_eq!(
            list_plugin_invocations(&connection).unwrap()[0].operation_id,
            future
        );

        let at_expiry = fractional.checked_add(retention).unwrap();
        reserve_invocation_for_test(&mut connection, blocked.clone(), at_expiry).unwrap();
        assert_eq!(
            load_invocation(&connection, future).unwrap_err(),
            RepositoryError::NotFound
        );
        transition_invocation_for_test(
            &mut connection,
            TransitionPluginInvocationRequest {
                operation_id: blocked.operation_id,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                expected_state: PluginInvocationState::Reserved,
                next_state: PluginInvocationState::EffectCommitting,
            },
            at_expiry,
        )
        .unwrap();
        let later = at_expiry
            .checked_add(retention)
            .unwrap()
            .checked_add(1.nanoseconds())
            .unwrap();
        let current = OperationId::new();
        reserve_invocation_for_test(&mut connection, reserve(current), later).unwrap();
        let retained = list_plugin_invocations(&connection).unwrap();
        assert_eq!(retained.len(), 1);
        assert_eq!(retained[0].operation_id, current);
        terminalize_invocation_for_test(
            &mut connection,
            current,
            plugin.plugin_id.clone(),
            plugin.package_generation,
            plugin.activation_epoch,
            later,
        )
        .unwrap();
        reserve_ambiguous(&mut connection, reserve(OperationId::new()), later);
        assert_eq!(list_plugin_invocations(&connection).unwrap().len(), 1);
        for _ in 1..PLUGIN_INVOCATIONS_PER_PLUGIN_MAX {
            reserve_ambiguous(&mut connection, reserve(OperationId::new()), later);
        }
        let limit_operation = OperationId::new();
        let limit_request = reserve(limit_operation);
        assert_eq!(
            reserve_invocation_for_test(&mut connection, limit_request.clone(), later).unwrap_err(),
            RepositoryError::OperationTooLarge
        );
        assert_eq!(
            reserve_invocation_for_test(&mut connection, limit_request.clone(), later).unwrap_err(),
            RepositoryError::OperationTooLarge
        );
        let mut changed_limit = limit_request;
        changed_limit.request_sha256 = Sha256Digest::of(b"changed-resource-limit");
        assert_eq!(
            reserve_invocation_for_test(&mut connection, changed_limit, later).unwrap_err(),
            RepositoryError::IdempotencyMismatch
        );
        let suspended = get_installed_plugin(&connection, plugin.plugin_id).unwrap();
        let retained = list_plugin_invocations(&connection).unwrap();
        assert_eq!(retained.len(), PLUGIN_INVOCATIONS_PER_PLUGIN_MAX);
        assert!(retained.iter().all(|invocation| {
            invocation.state == PluginInvocationState::AmbiguousHttp
                && invocation.activation_epoch == suspended.activation_epoch
        }));
        assert!(!suspended.desired_enabled);
        assert_eq!(suspended.runtime_state, PluginRuntimeState::Suspended);
        assert_eq!(suspended.failure_count, 3);
        assert_eq!(suspended.last_error_code.as_deref(), Some("resource_limit"));
        assert_eq!(suspended.activation_epoch, plugin.activation_epoch + 1);
        let revision: i64 = connection
            .query_row(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(revision, revision_before + 1);
    }
}
