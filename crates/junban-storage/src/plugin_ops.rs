//! Normalized plugin persistence operations on the single SQLite owner.

use self::lifecycle::abandon_plugin_attempt;
use crate::package_store::PluginPackageStore;
use crate::rows::{revision_to_i64, storage_error};
use crate::tx::{MutationEffect, canonical_json, mutate};
use jiff::Timestamp;
use junban_app::{
    AffectedIds, CommittedMutation, CommunityPluginPolicy, DeletePluginSettingRequest, EventType,
    InstallPluginRequest, InstalledPlugin, InstalledPluginProfile, OpenedPluginComponentSource,
    PLUGIN_DEPENDENTS_MAX, PLUGIN_KV_BYTES_MAX, PLUGIN_KV_KEYS_MAX, PLUGIN_KV_VALUE_BYTES_MAX,
    PLUGIN_SETTINGS_BYTES_MAX, PLUGIN_SETTINGS_KEYS_MAX, PLUGINS_ENABLED_MAX,
    PLUGINS_INSTALLED_MAX, PluginComponentSelection, PluginGrant, PluginGraphRejection,
    PluginInstallSource, PluginKvEntry, PluginKvPatch, PluginMutationOutcome,
    PluginMutationRequestIdentity, PluginPackageAdmission, PluginRuntimeState, PluginSetting,
    PublisherTrust, PublisherTrustStatus, ReplacePluginGrantsRequest, RepositoryError, ResourceRef,
    ResourceSnapshot, ResyncScope, RevokePluginGrantsRequest, SetPluginSettingRequest,
    TrustPublisherRequest, VerifiedBundledPluginAdmission, bundled_plugin_entry,
};
use junban_domain::OperationId;
use junban_plugin_sdk::{
    Capability, DependencyLock, GraphError, InstalledPackage, Permission, PermissionScope,
    PluginId, RuntimeManifest, SettingValue, Sha256Digest, compare_versions, permission_set_hash,
    scope_hash, validate_dependency_graph, validate_dependency_locks, validate_permission_grants,
    version_matches,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fmt::Write as _;
use std::rc::Rc;

pub(super) mod invocation;
pub(super) mod lifecycle;
pub(super) mod resync;

#[cfg(test)]
mod tests;

#[derive(Serialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum OperatorRequest<'a> {
    Install {
        request: &'a InstallPluginRequest,
    },
    Uninstall {
        plugin_id: &'a PluginId,
    },
    SetDesiredEnabled {
        plugin_id: &'a PluginId,
        enabled: bool,
    },
    Retry {
        plugin_id: &'a PluginId,
    },
    TrustPublisher {
        request: &'a TrustPublisherRequest,
    },
    RevokePublisher {
        key_id: &'a Sha256Digest,
    },
    SetCommunityPolicy {
        enabled: bool,
    },
    ReplaceGrants {
        request: &'a ReplacePluginGrantsRequest,
    },
    RevokeGrants {
        request: &'a RevokePluginGrantsRequest,
    },
    SetSetting {
        request: &'a SetPluginSettingRequest,
    },
    DeleteSetting {
        request: &'a DeletePluginSettingRequest,
    },
}

fn parse_u64(value: i64, field: &'static str) -> Result<u64, RepositoryError> {
    u64::try_from(value).map_err(|_| RepositoryError::Storage(format!("invalid plugin {field}")))
}

fn parse_u32(value: i64, field: &'static str) -> Result<u32, RepositoryError> {
    u32::try_from(value).map_err(|_| RepositoryError::Storage(format!("invalid plugin {field}")))
}

fn as_i64(value: u64, field: &'static str) -> Result<i64, RepositoryError> {
    i64::try_from(value).map_err(|_| RepositoryError::Storage(format!("plugin {field} overflow")))
}

fn parse_timestamp(value: &str, field: &'static str) -> Result<Timestamp, RepositoryError> {
    value
        .parse()
        .map_err(|_| RepositoryError::Storage(format!("invalid plugin {field}")))
}

pub(crate) fn runtime_state(value: &str) -> Result<PluginRuntimeState, RepositoryError> {
    match value {
        "disabled" => Ok(PluginRuntimeState::Disabled),
        "starting" => Ok(PluginRuntimeState::Starting),
        "active" => Ok(PluginRuntimeState::Active),
        "degraded" => Ok(PluginRuntimeState::Degraded),
        "failed" => Ok(PluginRuntimeState::Failed),
        "suspended" => Ok(PluginRuntimeState::Suspended),
        "reverify_required" => Ok(PluginRuntimeState::ReverifyRequired),
        _ => Err(RepositoryError::Storage(
            "invalid plugin runtime state".to_owned(),
        )),
    }
}

fn canonical_manifest(raw: &str) -> Result<RuntimeManifest, RepositoryError> {
    RuntimeManifest::parse_canonical(raw.as_bytes()).map_err(storage_error)
}

fn load_installed_plugin(
    connection: &Connection,
    plugin_id: &PluginId,
) -> Result<InstalledPlugin, RepositoryError> {
    connection
        .query_row(
            "SELECT manifest_json, version, package_sha256, component_sha256,
                    publisher_key_id, package_generation, activation_epoch,
                    permission_hash, compatibility, desired_enabled, runtime_state,
                    failure_count, last_error_code, next_retry_at, installed_at, plugins.updated_at,
                    (SELECT community_enabled FROM plugin_policy WHERE singleton = 1),
                    COALESCE(trust.status = 'active', 0), COALESCE(trust.status = 'revoked', 0)
             FROM plugins LEFT JOIN plugin_publisher_trust AS trust ON trust.key_id = publisher_key_id
             WHERE plugin_id = ?1",
            [plugin_id.as_str()],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, i64>(5)?,
                    row.get::<_, i64>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, String>(8)?,
                    row.get::<_, i64>(9)?,
                    row.get::<_, String>(10)?,
                    row.get::<_, i64>(11)?,
                    row.get::<_, Option<String>>(12)?,
                    row.get::<_, Option<String>>(13)?,
                    row.get::<_, String>(14)?,
                    row.get::<_, String>(15)?,
                    row.get::<_, bool>(16)?,
                    row.get::<_, bool>(17)?,
                    row.get::<_, bool>(18)?,
                ))
            },
        )
        .optional()
        .map_err(storage_error)?
        .ok_or(RepositoryError::NotFound)
        .and_then(
            |(
                manifest_json,
                version,
                package_sha256,
                component_sha256,
                publisher_key_id,
                package_generation,
                activation_epoch,
                permission_hash,
                compatibility,
                desired_enabled,
                state,
                failure_count,
                last_error_code,
                next_retry_at,
                installed_at,
                updated_at,
                community_enabled,
                publisher_active,
                publisher_revoked,
            )| {
                let manifest = canonical_manifest(&manifest_json)?;
                if last_error_code
                    .as_deref()
                    .is_some_and(|code| !crate::plugin_validation::valid_error_code(code))
                {
                    return Err(RepositoryError::Storage(
                        "invalid plugin failure code".to_owned(),
                    ));
                }
                let requested_hash = permission_set_hash(&manifest.permissions)
                    .map(Sha256Digest::from_bytes)
                    .map_err(storage_error)?;
                if manifest.id != plugin_id.as_str()
                    || manifest.version != version
                    || manifest.component_sha256 != component_sha256
                    || manifest.publisher.key_id != publisher_key_id
                    || manifest.junban_compatibility != compatibility
                    || requested_hash.as_str() != permission_hash
                    || !matches!(desired_enabled, 0 | 1)
                {
                    return Err(RepositoryError::Storage(
                        "plugin manifest authority mismatch".to_owned(),
                    ));
                }
                let mut granted_capabilities = Vec::new();
                let mut statement = connection
                    .prepare(
                        "SELECT DISTINCT capability FROM plugin_grants
                         WHERE plugin_id = ?1 ORDER BY capability",
                    )
                    .map_err(storage_error)?;
                let capabilities = statement
                    .query_map([plugin_id.as_str()], |row| row.get::<_, String>(0))
                    .map_err(storage_error)?;
                for capability in capabilities {
                    granted_capabilities.push(
                        serde_json::from_str::<Capability>(&format!(
                            "\"{}\"",
                            capability.map_err(storage_error)?
                        ))
                        .map_err(storage_error)?,
                    );
                }
                granted_capabilities.sort_unstable();
                let active_dependency_count: i64 = connection
                    .query_row(
                        "SELECT COUNT(*)
                         FROM plugin_dependency_locks AS lock
                         JOIN plugins AS dependency ON dependency.plugin_id = lock.dependency_id
                         WHERE lock.plugin_id = ?1
                           AND dependency.desired_enabled = 1
                           AND dependency.runtime_state IN ('active', 'degraded')",
                        [plugin_id.as_str()],
                        |row| row.get(0),
                    )
                    .map_err(storage_error)?;
                let dependencies_satisfied = usize::try_from(active_dependency_count)
                    .is_ok_and(|count| count == manifest.dependencies.len());
                let policy_eligible = plugin_execution_allowed(
                    bundled_plugin_entry(plugin_id, &version, &package_sha256, &publisher_key_id)
                        .is_some(),
                    community_enabled,
                    publisher_active,
                    publisher_revoked,
                );
                Ok(InstalledPlugin {
                    plugin_id: plugin_id.clone(),
                    manifest,
                    version,
                    package_sha256: Sha256Digest::parse(package_sha256).map_err(storage_error)?,
                    component_sha256: Sha256Digest::parse(component_sha256)
                        .map_err(storage_error)?,
                    publisher_key_id: Sha256Digest::parse(publisher_key_id)
                        .map_err(storage_error)?,
                    policy_eligible,
                    package_generation: parse_u64(package_generation, "package generation")?,
                    activation_epoch: parse_u64(activation_epoch, "activation epoch")?,
                    desired_enabled: desired_enabled == 1,
                    runtime_state: runtime_state(&state)?,
                    granted_capabilities,
                    dependencies_satisfied,
                    failure_count: parse_u32(failure_count, "failure count")?,
                    last_error_code,
                    next_retry_at: next_retry_at
                        .as_deref()
                        .map(|value| parse_timestamp(value, "retry timestamp"))
                        .transpose()?,
                    installed_at: parse_timestamp(&installed_at, "installed timestamp")?,
                    updated_at: parse_timestamp(&updated_at, "updated timestamp")?,
                })
            },
        )
}

fn load_plugins(connection: &Connection) -> Result<Vec<InstalledPlugin>, RepositoryError> {
    let mut statement = connection
        .prepare("SELECT plugin_id FROM plugins ORDER BY plugin_id")
        .map_err(storage_error)?;
    let ids = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(storage_error)?;
    let mut plugins = Vec::new();
    for id in ids {
        if plugins.len() == PLUGINS_INSTALLED_MAX {
            return Err(RepositoryError::Storage(
                "installed plugin bound exceeded".to_owned(),
            ));
        }
        let id = PluginId::parse(id.map_err(storage_error)?).map_err(storage_error)?;
        plugins.push(load_installed_plugin(connection, &id)?);
    }
    Ok(plugins)
}

fn sdk_packages(plugins: &[InstalledPlugin]) -> Vec<InstalledPackage<'_>> {
    plugins
        .iter()
        .map(|plugin| InstalledPackage {
            manifest: &plugin.manifest,
            package_generation: plugin.package_generation,
            package_sha256: plugin.package_sha256.as_str(),
        })
        .collect()
}

fn expected_locks(plugins: &[InstalledPlugin]) -> Result<Vec<DependencyLock>, RepositoryError> {
    let by_id: BTreeMap<&str, &InstalledPlugin> = plugins
        .iter()
        .map(|plugin| (plugin.plugin_id.as_str(), plugin))
        .collect();
    let mut locks = Vec::new();
    for plugin in plugins {
        for dependency in &plugin.manifest.dependencies {
            let resolved = by_id
                .get(dependency.id.as_str())
                .ok_or(RepositoryError::Conflict)?;
            locks.push(DependencyLock {
                plugin_id: plugin.plugin_id.to_string(),
                dependency_id: resolved.plugin_id.to_string(),
                version_requirement: dependency.requirement.clone(),
                resolved_version: resolved.version.clone(),
                dependency_package_generation: resolved.package_generation,
                dependency_package_sha256: resolved.package_sha256.to_string(),
            });
        }
    }
    locks.sort_by(|left, right| {
        (&left.plugin_id, &left.dependency_id).cmp(&(&right.plugin_id, &right.dependency_id))
    });
    validate_dependency_locks(&sdk_packages(plugins), &locks).map_err(storage_error)?;
    Ok(locks)
}

fn load_persisted_locks(connection: &Connection) -> Result<Vec<DependencyLock>, RepositoryError> {
    let mut statement = connection
        .prepare(
            "SELECT plugin_id, dependency_id, version_requirement, resolved_version,
                    dependency_package_generation, dependency_package_sha256
             FROM plugin_dependency_locks ORDER BY plugin_id, dependency_id",
        )
        .map_err(storage_error)?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, String>(5)?,
            ))
        })
        .map_err(storage_error)?;
    let mut locks = Vec::new();
    for row in rows {
        let (plugin_id, dependency_id, requirement, version, generation, digest) =
            row.map_err(storage_error)?;
        locks.push(DependencyLock {
            plugin_id,
            dependency_id,
            version_requirement: requirement,
            resolved_version: version,
            dependency_package_generation: parse_u64(generation, "dependency generation")?,
            dependency_package_sha256: digest,
        });
    }
    Ok(locks)
}

fn validate_current_graph(
    connection: &Connection,
    plugins: &[InstalledPlugin],
) -> Result<Vec<PluginId>, RepositoryError> {
    let graph = validate_dependency_graph(&sdk_packages(plugins)).map_err(storage_error)?;
    let locks = load_persisted_locks(connection)?;
    validate_dependency_locks(&sdk_packages(plugins), &locks).map_err(storage_error)?;
    if plugins
        .iter()
        .filter(|plugin| {
            plugin.desired_enabled && plugin.runtime_state == PluginRuntimeState::Active
        })
        .any(|plugin| {
            plugin.manifest.dependencies.iter().any(|dependency| {
                plugins
                    .iter()
                    .find(|candidate| candidate.plugin_id.as_str() == dependency.id)
                    .is_none_or(|dependency| !dependency.desired_enabled)
            })
        })
    {
        return Err(RepositoryError::Storage(
            "invalid plugin dependency lifecycle authority".to_owned(),
        ));
    }
    let revoked_enabled: bool = connection
        .query_row(
            "SELECT EXISTS(
                SELECT 1 FROM plugins AS p
                JOIN plugin_publisher_trust AS trust ON trust.key_id = p.publisher_key_id
                WHERE p.desired_enabled = 1 AND trust.status = 'revoked'
             )",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    if revoked_enabled {
        return Err(RepositoryError::Storage(
            "invalid plugin publisher activation authority".to_owned(),
        ));
    }
    graph
        .activation_order
        .into_iter()
        .map(|id| PluginId::parse(id).map_err(storage_error))
        .collect()
}

pub(crate) fn get_installed_plugin_profile(
    connection: &Connection,
) -> Result<InstalledPluginProfile, RepositoryError> {
    let plugins = load_plugins(connection)?;
    let activation_order = validate_current_graph(connection, &plugins)?;
    Ok(InstalledPluginProfile {
        plugins,
        activation_order,
        community_policy: get_community_plugin_policy(connection)?,
    })
}

pub(crate) fn get_installed_plugin(
    connection: &Connection,
    plugin_id: PluginId,
) -> Result<InstalledPlugin, RepositoryError> {
    load_installed_plugin(connection, &plugin_id)
}

fn persisted_plugin_permission_hash(
    connection: &Connection,
    plugin_id: &PluginId,
) -> Result<Sha256Digest, RepositoryError> {
    let value: String = connection
        .query_row(
            "SELECT permission_hash FROM plugins WHERE plugin_id = ?1",
            [plugin_id.as_str()],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    Sha256Digest::parse(value).map_err(storage_error)
}

fn active_publisher_key(
    connection: &Connection,
    key_id: &Sha256Digest,
) -> Result<[u8; 32], RepositoryError> {
    let public_key = connection
        .query_row(
            "SELECT public_key FROM plugin_publisher_trust
             WHERE key_id = ?1 AND status = 'active'",
            [key_id.as_str()],
            |row| row.get::<_, Vec<u8>>(0),
        )
        .optional()
        .map_err(storage_error)?
        .ok_or(RepositoryError::Conflict)?;
    public_key
        .try_into()
        .map_err(|_| RepositoryError::Storage("invalid publisher key authority".to_owned()))
}

/// Validate one exact selected graph and retain the same strict handles used to
/// inspect its immutable packages. This read performs no revision, event,
/// receipt, health or desired-state mutation.
pub(crate) fn open_plugin_component_sources(
    connection: &mut Connection,
    store: &PluginPackageStore,
    selected: Vec<PluginComponentSelection>,
) -> Result<Vec<OpenedPluginComponentSource>, RepositoryError> {
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Deferred)
        .map_err(storage_error)?;
    crate::plugin_validation::validate_plugin_authority(&transaction)?;
    let profile = get_installed_plugin_profile(&transaction)?;

    if selected.is_empty() {
        return Err(RepositoryError::Conflict);
    }
    if selected.len() > PLUGINS_ENABLED_MAX {
        return Err(RepositoryError::OperationTooLarge);
    }
    if selected
        .windows(2)
        .any(|pair| pair[0].plugin_id >= pair[1].plugin_id)
    {
        return Err(RepositoryError::Conflict);
    }

    let plugins_by_id: BTreeMap<&str, &InstalledPlugin> = profile
        .plugins
        .iter()
        .map(|plugin| (plugin.plugin_id.as_str(), plugin))
        .collect();
    let selected_by_id: BTreeMap<&str, &PluginComponentSelection> = selected
        .iter()
        .map(|entry| (entry.plugin_id.as_str(), entry))
        .collect();

    for entry in &selected {
        let plugin = plugins_by_id
            .get(entry.plugin_id.as_str())
            .ok_or(RepositoryError::Conflict)?;
        if plugin.package_generation != entry.package_generation
            || plugin.activation_epoch != entry.activation_epoch
            || !plugin.desired_enabled
            || !plugin.policy_eligible
            || !matches!(
                plugin.runtime_state,
                PluginRuntimeState::Starting | PluginRuntimeState::Active
            )
            || plugin
                .manifest
                .dependencies
                .iter()
                .any(|dependency| !selected_by_id.contains_key(dependency.id.as_str()))
        {
            return Err(RepositoryError::Conflict);
        }
    }

    let dependency_order: Vec<&InstalledPlugin> = profile
        .activation_order
        .iter()
        .filter_map(|plugin_id| {
            selected_by_id
                .contains_key(plugin_id.as_str())
                .then(|| plugins_by_id.get(plugin_id.as_str()).copied())
                .flatten()
        })
        .collect();
    if dependency_order.len() != selected.len() {
        return Err(RepositoryError::Conflict);
    }

    let mut opened = Vec::with_capacity(dependency_order.len());
    for plugin in dependency_order {
        let grants = list_plugin_grants(&transaction, plugin.plugin_id.clone())?;
        let permissions: Vec<_> = grants.into_iter().map(|grant| grant.permission).collect();
        let grant_authority =
            validate_permission_grants(&plugin.manifest.permissions, &permissions)
                .map_err(storage_error)?;
        let permission_hash = persisted_plugin_permission_hash(&transaction, &plugin.plugin_id)?;
        if permission_hash != Sha256Digest::from_bytes(grant_authority.requested_hash)
            || permission_hash != manifest_permission_hash(&plugin.manifest)?
        {
            return Err(RepositoryError::Conflict);
        }

        let package = store
            .open_component_package(&plugin.package_sha256)
            .map_err(|_| RepositoryError::Conflict)?;
        let authority = &package.authority;
        if authority.plugin_id() != &plugin.plugin_id
            || authority.manifest() != &plugin.manifest
            || authority.package_sha256() != &plugin.package_sha256
            || authority.component_sha256() != &plugin.component_sha256
            || authority.publisher_key_id() != &plugin.publisher_key_id
            || (!plugin.is_bundled()
                && authority.publisher_public_key()
                    != &active_publisher_key(&transaction, &plugin.publisher_key_id)?)
        {
            return Err(RepositoryError::Conflict);
        }
        let component_length = authority.component_size();
        let import_export_fingerprint =
            Sha256Digest::parse(package.component.import_export_fingerprint)
                .map_err(storage_error)?;
        opened.push(
            OpenedPluginComponentSource::from_verified_package_file(
                package.file,
                plugin.plugin_id.clone(),
                plugin.package_generation,
                plugin.activation_epoch,
                package.component_offset,
                component_length,
                plugin.component_sha256.clone(),
                plugin.manifest.runtime_profile,
                import_export_fingerprint,
                permission_hash,
                permissions,
            )
            .map_err(|_| RepositoryError::Conflict)?,
        );
    }
    transaction.commit().map_err(storage_error)?;
    Ok(opened)
}

fn dependent_closure(plugins: &[InstalledPlugin], target: &PluginId) -> Vec<PluginId> {
    let mut closure = BTreeSet::new();
    let mut queue = VecDeque::from([target.to_string()]);
    while let Some(dependency_id) = queue.pop_front() {
        for plugin in plugins {
            if !closure.contains(&plugin.plugin_id)
                && plugin
                    .manifest
                    .dependencies
                    .iter()
                    .any(|dependency| dependency.id == dependency_id)
            {
                closure.insert(plugin.plugin_id.clone());
                queue.push_back(plugin.plugin_id.to_string());
            }
        }
    }
    closure.into_iter().take(PLUGIN_DEPENDENTS_MAX).collect()
}

fn dependency_closure(plugins: &[InstalledPlugin], target: &PluginId) -> Vec<PluginId> {
    let by_id: BTreeMap<&str, &InstalledPlugin> = plugins
        .iter()
        .map(|plugin| (plugin.plugin_id.as_str(), plugin))
        .collect();
    let mut result = BTreeSet::new();
    let mut queue = VecDeque::from([target.to_string()]);
    while let Some(id) = queue.pop_front() {
        if let Some(plugin) = by_id.get(id.as_str()) {
            for dependency in &plugin.manifest.dependencies {
                let parsed = PluginId::parse(dependency.id.clone()).expect("validated manifest id");
                if result.insert(parsed) {
                    queue.push_back(dependency.id.clone());
                }
            }
        }
    }
    result.into_iter().collect()
}

fn next_package_generation(connection: &Connection) -> Result<u64, RepositoryError> {
    let value: i64 = connection
        .query_row(
            "SELECT next_package_generation FROM plugin_profile_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    let generation = parse_u64(value, "generation sequence")?;
    if generation == 0 || generation == i64::MAX as u64 {
        return Err(RepositoryError::Storage(
            "plugin package generation overflow".to_owned(),
        ));
    }
    Ok(generation)
}

fn allocate_generation(
    connection: &Connection,
    generation: u64,
    now: Timestamp,
) -> Result<(), RepositoryError> {
    let next = generation
        .checked_add(1)
        .ok_or_else(|| RepositoryError::Storage("plugin package generation overflow".to_owned()))?;
    let changed = connection
        .execute(
            "UPDATE plugin_profile_state
             SET next_package_generation = ?1, updated_at = ?3
             WHERE singleton = 1 AND next_package_generation = ?2",
            params![
                as_i64(next, "generation")?,
                as_i64(generation, "generation")?,
                now.to_string(),
            ],
        )
        .map_err(storage_error)?;
    if changed != 1 {
        return Err(RepositoryError::Conflict);
    }
    Ok(())
}

fn next_activation_epoch(current: u64) -> Result<u64, RepositoryError> {
    current
        .checked_add(1)
        .filter(|value| *value <= i64::MAX as u64)
        .ok_or_else(|| RepositoryError::Storage("plugin activation epoch overflow".to_owned()))
}

fn plugin_effect(
    event_type: &'static str,
    primary: Option<&InstalledPlugin>,
    mut affected: Vec<PluginId>,
    subject: Option<&PluginId>,
) -> MutationEffect {
    affected.sort();
    affected.dedup();
    MutationEffect {
        event_type: EventType::new(event_type),
        primary: primary.map(|plugin| ResourceRef::plugin(&plugin.plugin_id)),
        snapshot: primary.map(|plugin| ResourceSnapshot::plugin(plugin.summary())),
        affected: AffectedIds {
            plugin_ids: affected,
            ..AffectedIds::default()
        },
        resync: ResyncScope::PLUGINS,
        task_activity: Vec::new(),
        summary_subject: subject.map(|id| ("plugin".to_owned(), id.to_string())),
        undo: None,
        mark_undone: None,
        uncomplete_outcome: None,
    }
}

fn deleted_plugin_effect(plugin_id: &PluginId) -> MutationEffect {
    let mut effect = plugin_effect(
        EventType::PLUGIN_UNINSTALLED,
        None,
        vec![plugin_id.clone()],
        Some(plugin_id),
    );
    effect.primary = Some(ResourceRef::plugin(plugin_id));
    effect
}

fn rewrite_locks(
    connection: &Connection,
    locks: &[DependencyLock],
    now: Timestamp,
) -> Result<(), RepositoryError> {
    connection
        .execute("DELETE FROM plugin_dependency_locks", [])
        .map_err(storage_error)?;
    for lock in locks {
        connection
            .execute(
                "INSERT INTO plugin_dependency_locks(
                    plugin_id, dependency_id, version_requirement, resolved_version,
                    dependency_package_generation, dependency_package_sha256, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    lock.plugin_id,
                    lock.dependency_id,
                    lock.version_requirement,
                    lock.resolved_version,
                    as_i64(lock.dependency_package_generation, "dependency generation")?,
                    lock.dependency_package_sha256,
                    now.to_string(),
                ],
            )
            .map_err(storage_error)?;
    }
    Ok(())
}

fn validate_existing_settings(
    connection: &Connection,
    plugin_id: &PluginId,
    candidate: &RuntimeManifest,
) -> Result<(), RepositoryError> {
    let mut statement = connection
        .prepare(
            "SELECT setting_key, value_json FROM plugin_settings
             WHERE plugin_id = ?1 ORDER BY setting_key",
        )
        .map_err(storage_error)?;
    let rows = statement
        .query_map([plugin_id.as_str()], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(storage_error)?;
    for row in rows {
        let (key, raw) = row.map_err(storage_error)?;
        let value: SettingValue = serde_json::from_str(&raw).map_err(storage_error)?;
        candidate
            .validate_persisted_setting(&key, &value)
            .map_err(|_| RepositoryError::Conflict)?;
    }
    Ok(())
}

fn graph_rejection(error: GraphError) -> PluginGraphRejection {
    PluginGraphRejection::try_from(error).unwrap_or(PluginGraphRejection::InvalidPackageAuthority)
}

fn verify_installed_package(
    store: &PluginPackageStore,
    plugin: &InstalledPlugin,
) -> Result<(), RepositoryError> {
    let authority = store
        .read_authority(&plugin.package_sha256)
        .map_err(|_| RepositoryError::Conflict)?;
    if authority.plugin_id() != &plugin.plugin_id
        || authority.manifest() != &plugin.manifest
        || authority.package_sha256() != &plugin.package_sha256
        || authority.component_sha256() != &plugin.component_sha256
        || authority.publisher_key_id() != &plugin.publisher_key_id
    {
        return Err(RepositoryError::Conflict);
    }
    Ok(())
}

fn plugin_execution_allowed(
    bundled: bool,
    community_enabled: bool,
    publisher_active: bool,
    publisher_revoked: bool,
) -> bool {
    !publisher_revoked && (bundled || (community_enabled && publisher_active))
}

fn trust_allows_install(
    connection: &Connection,
    request: &InstallPluginRequest,
    verified_bundled: bool,
) -> Result<(), RepositoryError> {
    let bundled = request.source == PluginInstallSource::BundledRegistry;
    // A caller-selected source cannot stand in for a pinned registry admission.
    if bundled != verified_bundled {
        return Err(RepositoryError::Conflict);
    }
    let (community_enabled, publisher_active, publisher_revoked) = connection
        .query_row(
            "SELECT policy.community_enabled, COALESCE(trust.status = 'active', 0),
                    COALESCE(trust.status = 'revoked', 0)
             FROM plugin_policy AS policy
             LEFT JOIN plugin_publisher_trust AS trust ON trust.key_id = ?1
             WHERE policy.singleton = 1",
            [request.package.publisher_key_id().as_str()],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(storage_error)?;
    if !plugin_execution_allowed(
        bundled,
        community_enabled,
        publisher_active,
        publisher_revoked,
    ) {
        return Err(RepositoryError::Conflict);
    }
    Ok(())
}

pub(crate) fn install_plugin(
    connection: &mut Connection,
    store: &PluginPackageStore,
    operation_id: OperationId,
    request: InstallPluginRequest,
    now: Timestamp,
) -> Result<PluginMutationOutcome, RepositoryError> {
    install_plugin_with_authority(connection, store, operation_id, request, false, now)
}

fn install_plugin_with_authority(
    connection: &mut Connection,
    store: &PluginPackageStore,
    operation_id: OperationId,
    request: InstallPluginRequest,
    verified_bundled: bool,
    now: Timestamp,
) -> Result<PluginMutationOutcome, RepositoryError> {
    let request_json = canonical_json(&OperatorRequest::Install { request: &request })?;
    let outcome = Rc::new(RefCell::new(None));
    let captured = Rc::clone(&outcome);
    let replaced_digest = Rc::new(RefCell::new(None));
    let captured_digest = Rc::clone(&replaced_digest);
    let result = mutate(
        connection,
        operation_id,
        request_json,
        now,
        move |tx, revision| {
            let stored_package = store
                .read_authority(request.package.package_sha256())
                .map_err(|_| RepositoryError::Conflict)?;
            if stored_package != request.package {
                return Err(RepositoryError::Conflict);
            }
            let mut plugins = load_plugins(tx)?;
            validate_current_graph(tx, &plugins)?;
            let plugin_id = request.package.plugin_id().clone();
            let existing_index = plugins
                .iter()
                .position(|plugin| plugin.plugin_id == plugin_id);
            if existing_index.is_none() && plugins.len() == PLUGINS_INSTALLED_MAX {
                return Err(RepositoryError::OperationTooLarge);
            }
            trust_allows_install(tx, &request, verified_bundled)?;
            let existing = existing_index.map(|index| plugins[index].clone());
            if let Some(installed) = &existing {
                if !request.replace_existing
                    || request.package.publisher_key_id() != &installed.publisher_key_id
                    || now < installed.updated_at
                {
                    return Err(RepositoryError::Conflict);
                }
                if compare_versions(
                    request.package.manifest().version.as_str(),
                    &installed.version,
                )
                .map_err(storage_error)?
                .is_lt()
                    && !request.allow_downgrade
                {
                    return Err(RepositoryError::Conflict);
                }
                validate_existing_settings(tx, &plugin_id, request.package.manifest())?;
            }

            let generation = next_package_generation(tx)?;
            let activation_epoch = match &existing {
                Some(installed) => next_activation_epoch(installed.activation_epoch)?,
                None => 0,
            };
            let candidate = InstalledPlugin {
                plugin_id: plugin_id.clone(),
                manifest: request.package.manifest().clone(),
                version: request.package.manifest().version.clone(),
                package_sha256: request.package.package_sha256().clone(),
                component_sha256: request.package.component_sha256().clone(),
                publisher_key_id: request.package.publisher_key_id().clone(),
                package_generation: generation,
                policy_eligible: true,
                activation_epoch,
                // A package generation never inherits activation or grants. The
                // operator must review grants and explicitly enable the new authority.
                desired_enabled: false,
                runtime_state: PluginRuntimeState::Disabled,
                granted_capabilities: Vec::new(),
                dependencies_satisfied: true,
                failure_count: 0,
                last_error_code: None,
                next_retry_at: None,
                installed_at: existing.as_ref().map_or(now, |value| value.installed_at),
                updated_at: now,
            };
            match existing_index {
                Some(index) => plugins[index] = candidate.clone(),
                None => plugins.push(candidate.clone()),
            }
            plugins.sort_by(|left, right| left.plugin_id.cmp(&right.plugin_id));
            if existing.is_some() {
                let mut incompatible_dependent = false;
                for dependent in &plugins {
                    for dependency in &dependent.manifest.dependencies {
                        if dependency.id == plugin_id.as_str()
                            && (!version_matches(&dependency.requirement, &candidate.version)
                                .map_err(storage_error)?
                                || dependency.services.iter().any(|required| {
                                    !candidate
                                        .manifest
                                        .services
                                        .iter()
                                        .any(|service| service.id == *required)
                                }))
                        {
                            incompatible_dependent = true;
                        }
                    }
                }
                if incompatible_dependent {
                    *captured.borrow_mut() = Some(PluginMutationOutcome::BlockedByDependents(
                        dependent_closure(&plugins, &plugin_id),
                    ));
                    return Err(RepositoryError::Conflict);
                }
            }
            let graph = match validate_dependency_graph(&sdk_packages(&plugins)) {
                Ok(graph) => graph,
                Err(error) => {
                    *captured.borrow_mut() =
                        Some(PluginMutationOutcome::GraphRejected(graph_rejection(error)));
                    return Err(RepositoryError::Conflict);
                }
            };
            let locks = expected_locks(&plugins)?;
            if graph.activation_order.len() != plugins.len() {
                return Err(RepositoryError::Conflict);
            }
            let dependent_ids = if existing.is_some() {
                dependent_closure(&plugins, &plugin_id)
            } else {
                Vec::new()
            };
            let mut dependent_epochs = Vec::new();
            if existing.is_some() {
                ensure_no_plugin_invocations(tx, &plugin_id)?;
                for dependent in &dependent_ids {
                    ensure_no_plugin_invocations(tx, dependent)?;
                    let current = plugins
                        .iter()
                        .find(|plugin| plugin.plugin_id == *dependent)
                        .ok_or(RepositoryError::NotFound)?;
                    if current.desired_enabled {
                        if now < current.updated_at {
                            return Err(RepositoryError::Conflict);
                        }
                        dependent_epochs.push((
                            dependent.clone(),
                            next_activation_epoch(current.activation_epoch)?,
                        ));
                    }
                }
            }

            // Every bound and candidate invariant above precedes the generation allocation.
            allocate_generation(tx, generation, now)?;
            tx.execute("DELETE FROM plugin_dependency_locks", [])
                .map_err(storage_error)?;
            if existing.is_some() {
                tx.execute(
                    "DELETE FROM plugin_grants WHERE plugin_id = ?1",
                    [plugin_id.as_str()],
                )
                .map_err(storage_error)?;
                tx.execute(
                    "DELETE FROM plugin_invocations WHERE plugin_id = ?1",
                    [plugin_id.as_str()],
                )
                .map_err(storage_error)?;
                tx.execute(
                    "UPDATE plugins SET
                    manifest_json = ?2, version = ?3, package_sha256 = ?4,
                    component_sha256 = ?5, publisher_key_id = ?6,
                    permission_hash = ?7, compatibility = ?8,
                    package_generation = ?9, activation_epoch = ?10,
                    desired_enabled = 0, runtime_state = 'disabled',
                    failure_count = 0, last_error_code = NULL, next_retry_at = NULL,
                    updated_at = ?11
                 WHERE plugin_id = ?1",
                    params![
                        plugin_id.as_str(),
                        serde_json::to_string(request.package.manifest()).map_err(storage_error)?,
                        candidate.version,
                        candidate.package_sha256.as_str(),
                        candidate.component_sha256.as_str(),
                        candidate.publisher_key_id.as_str(),
                        Sha256Digest::from_bytes(
                            permission_set_hash(&candidate.manifest.permissions)
                                .map_err(storage_error)?,
                        )
                        .as_str(),
                        candidate.manifest.junban_compatibility.as_str(),
                        as_i64(generation, "generation")?,
                        as_i64(activation_epoch, "activation epoch")?,
                        now.to_string(),
                    ],
                )
                .map_err(storage_error)?;
            } else {
                tx.execute(
                    "INSERT INTO plugins(
                    plugin_id, package_generation, activation_epoch, package_sha256,
                    component_sha256, publisher_key_id, version, manifest_json,
                    permission_hash, compatibility, desired_enabled, runtime_state,
                    failure_count, last_error_code, next_retry_at, installed_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0,
                           'disabled', 0, NULL, NULL, ?11, ?11)",
                    params![
                        plugin_id.as_str(),
                        as_i64(generation, "generation")?,
                        as_i64(activation_epoch, "activation epoch")?,
                        candidate.package_sha256.as_str(),
                        candidate.component_sha256.as_str(),
                        candidate.publisher_key_id.as_str(),
                        candidate.version,
                        serde_json::to_string(request.package.manifest()).map_err(storage_error)?,
                        Sha256Digest::from_bytes(
                            permission_set_hash(&candidate.manifest.permissions)
                                .map_err(storage_error)?,
                        )
                        .as_str(),
                        candidate.manifest.junban_compatibility.as_str(),
                        now.to_string(),
                    ],
                )
                .map_err(storage_error)?;
                let event_epoch: String = tx
                    .query_row(
                        "SELECT event_epoch FROM app_state WHERE singleton = 1",
                        [],
                        |row| row.get(0),
                    )
                    .map_err(storage_error)?;
                tx.execute(
                    "INSERT INTO plugin_event_cursors(
                    plugin_id, event_epoch, revision, resync_required, updated_at
                 ) VALUES (?1, ?2, ?3, 1, ?4)",
                    params![
                        plugin_id.as_str(),
                        event_epoch,
                        revision_to_i64(revision)?,
                        now.to_string()
                    ],
                )
                .map_err(storage_error)?;
            }

            let mut affected = vec![plugin_id.clone()];
            if existing.is_some() {
                for (dependent, epoch) in &dependent_epochs {
                    tx.execute(
                        "UPDATE plugins SET activation_epoch = ?2,
                        runtime_state = 'starting', failure_count = 0,
                        last_error_code = NULL, next_retry_at = NULL, updated_at = ?3
                     WHERE plugin_id = ?1",
                        params![
                            dependent.as_str(),
                            as_i64(*epoch, "activation epoch")?,
                            now.to_string()
                        ],
                    )
                    .map_err(storage_error)?;
                    tx.execute(
                        "DELETE FROM plugin_invocations WHERE plugin_id = ?1",
                        [dependent.as_str()],
                    )
                    .map_err(storage_error)?;
                    tx.execute(
                        "UPDATE plugin_event_cursors SET resync_required = 1, updated_at = ?2
                     WHERE plugin_id = ?1",
                        params![dependent.as_str(), now.to_string()],
                    )
                    .map_err(storage_error)?;
                }
                affected.extend(dependent_ids);
            }
            affected.sort();
            affected.dedup();
            rewrite_locks(tx, &locks, now)?;
            tx.execute(
                "UPDATE plugin_event_cursors SET resync_required = 1, updated_at = ?2
             WHERE plugin_id = ?1",
                params![plugin_id.as_str(), now.to_string()],
            )
            .map_err(storage_error)?;
            let stored = load_installed_plugin(tx, &plugin_id)?;
            let event_type = if existing.is_some() {
                EventType::PLUGIN_REPLACED
            } else {
                EventType::PLUGIN_INSTALLED
            };
            if let Some(installed) = existing {
                *captured_digest.borrow_mut() = Some(installed.package_sha256);
            }
            Ok(plugin_effect(
                event_type,
                Some(&stored),
                affected,
                Some(&plugin_id),
            ))
        },
    );
    match result {
        Ok(mutation) => {
            if mutation.newly_committed
                && let Some(digest) = replaced_digest.borrow_mut().take()
            {
                let _ = store.remove_if_unreferenced(connection, &digest);
            }
            Ok(PluginMutationOutcome::Committed(Box::new(mutation)))
        }
        Err(RepositoryError::Conflict) => {
            outcome.borrow_mut().take().ok_or(RepositoryError::Conflict)
        }
        Err(error) => Err(error),
    }
}

pub(crate) fn install_plugin_admission(
    connection: &mut Connection,
    store: &PluginPackageStore,
    operation_id: OperationId,
    admission: PluginPackageAdmission,
    request: InstallPluginRequest,
    now: Timestamp,
) -> Result<PluginMutationOutcome, RepositoryError> {
    install_plugin_admission_with_authority(
        connection,
        store,
        operation_id,
        admission,
        request,
        false,
        now,
    )
}

pub(crate) fn install_bundled_plugin_admission(
    connection: &mut Connection,
    store: &PluginPackageStore,
    operation_id: OperationId,
    admission: VerifiedBundledPluginAdmission,
    replace_existing: bool,
    allow_downgrade: bool,
    now: Timestamp,
) -> Result<PluginMutationOutcome, RepositoryError> {
    let admission = admission.into_admission();
    let package = admission.package().clone();
    install_plugin_admission_with_authority(
        connection,
        store,
        operation_id,
        admission,
        InstallPluginRequest {
            package,
            source: PluginInstallSource::BundledRegistry,
            replace_existing,
            allow_downgrade,
        },
        true,
        now,
    )
}

fn install_plugin_admission_with_authority(
    connection: &mut Connection,
    store: &PluginPackageStore,
    operation_id: OperationId,
    admission: PluginPackageAdmission,
    request: InstallPluginRequest,
    verified_bundled: bool,
    now: Timestamp,
) -> Result<PluginMutationOutcome, RepositoryError> {
    let (staged, inspected) = admission.into_parts();
    if request.package != inspected {
        return Err(RepositoryError::Conflict);
    }
    let published = store
        .publish_expected(staged, &inspected)
        .map_err(|_| RepositoryError::Conflict)?;
    if published != inspected {
        let _ = store.remove_if_unreferenced(connection, published.package_sha256());
        return Err(RepositoryError::Conflict);
    }
    let digest = published.package_sha256().clone();
    let result = install_plugin_with_authority(
        connection,
        store,
        operation_id,
        InstallPluginRequest {
            package: published,
            source: request.source,
            replace_existing: request.replace_existing,
            allow_downgrade: request.allow_downgrade,
        },
        verified_bundled,
        now,
    );
    let should_cleanup = match &result {
        Ok(PluginMutationOutcome::Committed(mutation)) => !mutation.newly_committed,
        Ok(
            PluginMutationOutcome::BlockedByDependents(_) | PluginMutationOutcome::GraphRejected(_),
        )
        | Err(_) => true,
    };
    if should_cleanup {
        let _ = store.remove_if_unreferenced(connection, &digest);
    }
    result
}

pub(crate) fn uninstall_plugin(
    connection: &mut Connection,
    store: &PluginPackageStore,
    operation_id: OperationId,
    plugin_id: PluginId,
    now: Timestamp,
) -> Result<PluginMutationOutcome, RepositoryError> {
    let request_json = canonical_json(&OperatorRequest::Uninstall {
        plugin_id: &plugin_id,
    })?;
    let outcome = Rc::new(RefCell::new(None));
    let captured = Rc::clone(&outcome);
    let removed_digest = Rc::new(RefCell::new(None));
    let captured_digest = Rc::clone(&removed_digest);
    let result = mutate(connection, operation_id, request_json, now, move |tx, _| {
        let plugins = load_plugins(tx)?;
        validate_current_graph(tx, &plugins)?;
        let installed = plugins
            .iter()
            .find(|plugin| plugin.plugin_id == plugin_id)
            .cloned()
            .ok_or(RepositoryError::NotFound)?;
        let dependents = dependent_closure(&plugins, &plugin_id);
        if !dependents.is_empty() {
            *captured.borrow_mut() = Some(PluginMutationOutcome::BlockedByDependents(dependents));
            return Err(RepositoryError::Conflict);
        }
        ensure_no_plugin_invocations(tx, &plugin_id)?;
        let remaining: Vec<_> = plugins
            .into_iter()
            .filter(|plugin| plugin.plugin_id != plugin_id)
            .collect();
        let locks = expected_locks(&remaining)?;
        validate_dependency_graph(&sdk_packages(&remaining)).map_err(storage_error)?;
        // Metadata disappears before content cleanup is attempted.
        tx.execute(
            "DELETE FROM plugins WHERE plugin_id = ?1",
            [plugin_id.as_str()],
        )
        .map_err(storage_error)?;
        rewrite_locks(tx, &locks, now)?;
        *captured_digest.borrow_mut() = Some(installed.package_sha256);
        Ok(deleted_plugin_effect(&plugin_id))
    });
    match result {
        Ok(mutation) => {
            if mutation.newly_committed
                && let Some(digest) = removed_digest.borrow_mut().take()
            {
                let _ = store.remove_if_unreferenced(connection, &digest);
            }
            Ok(PluginMutationOutcome::Committed(Box::new(mutation)))
        }
        Err(RepositoryError::Conflict) => {
            outcome.borrow_mut().take().ok_or(RepositoryError::Conflict)
        }
        Err(error) => Err(error),
    }
}

fn ensure_no_plugin_invocations(
    connection: &Connection,
    plugin_id: &PluginId,
) -> Result<(), RepositoryError> {
    let present: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM plugin_invocations WHERE plugin_id = ?1)",
            [plugin_id.as_str()],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    if present {
        Err(RepositoryError::Conflict)
    } else {
        Ok(())
    }
}

fn bump_plugin_authority_with_ambiguity(
    connection: &Connection,
    plugin: &InstalledPlugin,
    desired_enabled: bool,
    preserve_http_ambiguity: bool,
    now: Timestamp,
) -> Result<InstalledPlugin, RepositoryError> {
    if now < plugin.updated_at {
        return Err(RepositoryError::Conflict);
    }
    let (invocations, ambiguous): (i64, i64) = connection
        .query_row(
            "SELECT COUNT(*), COALESCE(SUM(state = 'ambiguous_http'), 0)
             FROM plugin_invocations WHERE plugin_id = ?1",
            [plugin.plugin_id.as_str()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(storage_error)?;
    if invocations != ambiguous || (invocations > 0 && !preserve_http_ambiguity) {
        return Err(RepositoryError::Conflict);
    }
    if invocations > 0 {
        connection
            .execute_batch("PRAGMA defer_foreign_keys = ON;")
            .map_err(storage_error)?;
    }
    let epoch = next_activation_epoch(plugin.activation_epoch)?;
    connection
        .execute(
            "UPDATE plugins SET activation_epoch = ?2, desired_enabled = ?3,
                runtime_state = ?4, failure_count = 0, last_error_code = NULL,
                next_retry_at = NULL, updated_at = ?5 WHERE plugin_id = ?1",
            params![
                plugin.plugin_id.as_str(),
                as_i64(epoch, "activation epoch")?,
                i64::from(desired_enabled),
                if desired_enabled {
                    "starting"
                } else {
                    "disabled"
                },
                now.to_string(),
            ],
        )
        .map_err(storage_error)?;
    if preserve_http_ambiguity {
        connection
            .execute(
                "UPDATE plugin_invocations SET activation_epoch = ?2
                 WHERE plugin_id = ?1 AND state = 'ambiguous_http'",
                params![
                    plugin.plugin_id.as_str(),
                    as_i64(epoch, "activation epoch")?,
                ],
            )
            .map_err(storage_error)?;
    }
    connection
        .execute(
            "UPDATE plugin_event_cursors SET resync_required = 1, updated_at = ?2
             WHERE plugin_id = ?1",
            params![plugin.plugin_id.as_str(), now.to_string()],
        )
        .map_err(storage_error)?;
    load_installed_plugin(connection, &plugin.plugin_id)
}

fn force_suspend_plugin(
    connection: &Connection,
    plugin: &InstalledPlugin,
    error_code: &'static str,
    now: Timestamp,
) -> Result<InstalledPlugin, RepositoryError> {
    connection
        .execute(
            "UPDATE plugin_invocations
             SET state = 'ambiguous_http', error_code = 'http_ambiguous'
             WHERE plugin_id = ?1 AND state = 'dispatching_http'",
            [plugin.plugin_id.as_str()],
        )
        .map_err(storage_error)?;
    connection
        .execute(
            "DELETE FROM plugin_invocations
             WHERE plugin_id = ?1 AND state IN ('reserved', 'effect_committing')",
            [plugin.plugin_id.as_str()],
        )
        .map_err(storage_error)?;
    let fenced = fence_disabled_plugin_authority(connection, plugin, now)?;
    connection
        .execute(
            "UPDATE plugins SET runtime_state = 'suspended', failure_count = 3,
                last_error_code = ?2, next_retry_at = NULL, updated_at = ?3
             WHERE plugin_id = ?1",
            params![plugin.plugin_id.as_str(), error_code, now.to_string()],
        )
        .map_err(storage_error)?;
    load_installed_plugin(connection, &fenced.plugin_id)
}

fn fence_disabled_plugin_authority(
    connection: &Connection,
    plugin: &InstalledPlugin,
    now: Timestamp,
) -> Result<InstalledPlugin, RepositoryError> {
    if now < plugin.updated_at {
        return Err(RepositoryError::Conflict);
    }
    if plugin.desired_enabled {
        return bump_plugin_authority_with_ambiguity(connection, plugin, false, true, now);
    }
    let (invocations, ambiguous): (i64, i64) = connection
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
    if invocations > 0 {
        connection
            .execute_batch("PRAGMA defer_foreign_keys = ON;")
            .map_err(storage_error)?;
    }
    let epoch = next_activation_epoch(plugin.activation_epoch)?;
    connection
        .execute(
            "UPDATE plugins SET activation_epoch = ?2, updated_at = ?3 WHERE plugin_id = ?1",
            params![
                plugin.plugin_id.as_str(),
                as_i64(epoch, "activation epoch")?,
                now.to_string(),
            ],
        )
        .map_err(storage_error)?;
    connection
        .execute(
            "UPDATE plugin_invocations SET activation_epoch = ?2
             WHERE plugin_id = ?1 AND state = 'ambiguous_http'",
            params![
                plugin.plugin_id.as_str(),
                as_i64(epoch, "activation epoch")?,
            ],
        )
        .map_err(storage_error)?;
    connection
        .execute(
            "UPDATE plugin_event_cursors SET resync_required = 1, updated_at = ?2
             WHERE plugin_id = ?1",
            params![plugin.plugin_id.as_str(), now.to_string()],
        )
        .map_err(storage_error)?;
    load_installed_plugin(connection, &plugin.plugin_id)
}

pub(crate) fn set_plugin_desired_enabled(
    connection: &mut Connection,
    store: &PluginPackageStore,
    operation_id: OperationId,
    plugin_id: PluginId,
    enabled: bool,
    now: Timestamp,
) -> Result<PluginMutationOutcome, RepositoryError> {
    let request_json = canonical_json(&OperatorRequest::SetDesiredEnabled {
        plugin_id: &plugin_id,
        enabled,
    })?;
    let outcome = Rc::new(RefCell::new(None));
    let captured = Rc::clone(&outcome);
    let result = mutate(connection, operation_id, request_json, now, move |tx, _| {
        let plugins = load_plugins(tx)?;
        validate_current_graph(tx, &plugins)?;
        let plugin = plugins
            .iter()
            .find(|value| value.plugin_id == plugin_id)
            .cloned()
            .ok_or(RepositoryError::NotFound)?;
        if (enabled
            && (plugin.desired_enabled || plugin.runtime_state != PluginRuntimeState::Disabled))
            || (!enabled && !plugin.desired_enabled)
        {
            return Err(RepositoryError::Conflict);
        }
        if enabled
            && plugins.iter().filter(|value| value.desired_enabled).count() >= PLUGINS_ENABLED_MAX
        {
            return Err(RepositoryError::OperationTooLarge);
        }
        if enabled {
            verify_installed_package(store, &plugin)?;
            if !plugin.policy_eligible {
                return Err(RepositoryError::Conflict);
            }
            let dependencies = dependency_closure(&plugins, &plugin_id);
            if dependencies.iter().any(|dependency| {
                plugins
                    .iter()
                    .find(|item| item.plugin_id == *dependency)
                    .is_none_or(|item| !item.desired_enabled || !item.policy_eligible)
            }) {
                return Err(RepositoryError::Conflict);
            }
        } else {
            let blocked: Vec<_> = dependent_closure(&plugins, &plugin_id)
                .into_iter()
                .filter(|dependent| {
                    plugins
                        .iter()
                        .find(|item| item.plugin_id == *dependent)
                        .is_some_and(|item| item.desired_enabled)
                })
                .collect();
            if !blocked.is_empty() {
                *captured.borrow_mut() = Some(PluginMutationOutcome::BlockedByDependents(blocked));
                return Err(RepositoryError::Conflict);
            }
        }
        let stored = bump_plugin_authority_with_ambiguity(tx, &plugin, enabled, !enabled, now)?;
        Ok(plugin_effect(
            if enabled {
                EventType::PLUGIN_ENABLED
            } else {
                EventType::PLUGIN_DISABLED
            },
            Some(&stored),
            vec![plugin_id.clone()],
            Some(&plugin_id),
        ))
    });
    match result {
        Ok(mutation) => Ok(PluginMutationOutcome::Committed(Box::new(mutation))),
        Err(RepositoryError::Conflict) => {
            outcome.borrow_mut().take().ok_or(RepositoryError::Conflict)
        }
        Err(error) => Err(error),
    }
}

pub(crate) fn retry_plugin(
    connection: &mut Connection,
    store: &PluginPackageStore,
    operation_id: OperationId,
    plugin_id: PluginId,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    let request_json = canonical_json(&OperatorRequest::Retry {
        plugin_id: &plugin_id,
    })?;
    mutate(connection, operation_id, request_json, now, move |tx, _| {
        let plugins = load_plugins(tx)?;
        validate_current_graph(tx, &plugins)?;
        let plugin = plugins
            .iter()
            .find(|plugin| plugin.plugin_id == plugin_id)
            .cloned()
            .ok_or(RepositoryError::NotFound)?;
        if !matches!(
            plugin.runtime_state,
            PluginRuntimeState::Degraded
                | PluginRuntimeState::Failed
                | PluginRuntimeState::Suspended
                | PluginRuntimeState::ReverifyRequired
        ) {
            return Err(RepositoryError::Conflict);
        }
        if !plugin.desired_enabled
            && plugins
                .iter()
                .filter(|candidate| candidate.desired_enabled)
                .count()
                >= PLUGINS_ENABLED_MAX
        {
            return Err(RepositoryError::OperationTooLarge);
        }
        verify_installed_package(store, &plugin)?;
        if !plugin.policy_eligible {
            return Err(RepositoryError::Conflict);
        }
        if dependency_closure(&plugins, &plugin_id)
            .iter()
            .any(|dependency| {
                plugins
                    .iter()
                    .find(|candidate| candidate.plugin_id == *dependency)
                    .is_none_or(|candidate| {
                        !candidate.desired_enabled || !candidate.policy_eligible
                    })
            })
        {
            return Err(RepositoryError::Conflict);
        }
        let stored = bump_plugin_authority_with_ambiguity(tx, &plugin, true, true, now)?;
        Ok(plugin_effect(
            EventType::PLUGIN_RETRY_REQUESTED,
            Some(&stored),
            vec![plugin_id.clone()],
            Some(&plugin_id),
        ))
    })
}

pub(crate) fn list_publisher_trust(
    connection: &Connection,
) -> Result<Vec<PublisherTrust>, RepositoryError> {
    let mut statement = connection
        .prepare(
            "SELECT key_id, public_key, status, trusted_at, revoked_at
             FROM plugin_publisher_trust ORDER BY key_id",
        )
        .map_err(storage_error)?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Vec<u8>>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
            ))
        })
        .map_err(storage_error)?;
    let mut out = Vec::new();
    for row in rows {
        let (key_id, public_key, status, trusted_at, revoked_at) = row.map_err(storage_error)?;
        let public_key: [u8; 32] = public_key
            .try_into()
            .map_err(|_| RepositoryError::Storage("invalid publisher key".to_owned()))?;
        let key_id = Sha256Digest::parse(key_id).map_err(storage_error)?;
        if junban_plugin_sdk::validate_signer_public_key(&public_key).map_err(storage_error)?
            != key_id
        {
            return Err(RepositoryError::Storage(
                "publisher key identity mismatch".to_owned(),
            ));
        }
        out.push(PublisherTrust {
            key_id,
            public_key,
            status: match status.as_str() {
                "active" => PublisherTrustStatus::Active,
                "revoked" => PublisherTrustStatus::Revoked,
                _ => {
                    return Err(RepositoryError::Storage(
                        "invalid publisher trust status".to_owned(),
                    ));
                }
            },
            trusted_at: parse_timestamp(&trusted_at, "trust timestamp")?,
            revoked_at: revoked_at
                .as_deref()
                .map(|value| parse_timestamp(value, "revocation timestamp"))
                .transpose()?,
        });
    }
    Ok(out)
}

pub(crate) fn trust_publisher(
    connection: &mut Connection,
    operation_id: OperationId,
    request: TrustPublisherRequest,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    let request_json = canonical_json(&OperatorRequest::TrustPublisher { request: &request })?;
    mutate(connection, operation_id, request_json, now, move |tx, _| {
        if junban_plugin_sdk::validate_signer_public_key(&request.public_key)
            .ok()
            .is_none_or(|key_id| key_id != request.key_id)
        {
            return Err(RepositoryError::Conflict);
        }
        let existing: Option<Vec<u8>> = tx
            .query_row(
                "SELECT public_key FROM plugin_publisher_trust WHERE key_id = ?1",
                [request.key_id.as_str()],
                |row| row.get(0),
            )
            .optional()
            .map_err(storage_error)?;
        if existing
            .as_deref()
            .is_some_and(|value| value != request.public_key)
        {
            return Err(RepositoryError::Conflict);
        }
        if existing.is_none() {
            let count: i64 = tx
                .query_row("SELECT COUNT(*) FROM plugin_publisher_trust", [], |row| {
                    row.get(0)
                })
                .map_err(storage_error)?;
            if count >= junban_plugin_sdk::SIGNER_TRUST_RECORDS_MAX as i64 {
                return Err(RepositoryError::OperationTooLarge);
            }
        }
        let all_plugins = load_plugins(tx)?;
        validate_current_graph(tx, &all_plugins)?;
        let affected: Vec<_> = all_plugins
            .into_iter()
            .filter(|plugin| plugin.publisher_key_id == request.key_id)
            .map(|plugin| plugin.plugin_id)
            .collect();
        tx.execute(
            "INSERT INTO plugin_publisher_trust(
                key_id, public_key, status, trusted_at, revoked_at
             ) VALUES (?1, ?2, 'active', ?3, NULL)
             ON CONFLICT(key_id) DO UPDATE SET
                status = 'active', trusted_at = excluded.trusted_at, revoked_at = NULL",
            params![
                request.key_id.as_str(),
                request.public_key.as_slice(),
                now.to_string(),
            ],
        )
        .map_err(storage_error)?;
        Ok(plugin_effect(
            EventType::PLUGIN_PUBLISHER_TRUSTED,
            None,
            affected,
            None,
        ))
    })
}

pub(crate) fn revoke_publisher(
    connection: &mut Connection,
    operation_id: OperationId,
    key_id: Sha256Digest,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    let request_json = canonical_json(&OperatorRequest::RevokePublisher { key_id: &key_id })?;
    mutate(connection, operation_id, request_json, now, move |tx, _| {
        let trusted_at: String = tx
            .query_row(
                "SELECT trusted_at FROM plugin_publisher_trust WHERE key_id = ?1",
                [key_id.as_str()],
                |row| row.get(0),
            )
            .optional()
            .map_err(storage_error)?
            .ok_or(RepositoryError::NotFound)?;
        if now < parse_timestamp(&trusted_at, "trust timestamp")? {
            return Err(RepositoryError::Conflict);
        }
        let all_plugins = load_plugins(tx)?;
        validate_current_graph(tx, &all_plugins)?;
        let roots: BTreeSet<_> = all_plugins
            .iter()
            .filter(|plugin| plugin.publisher_key_id == key_id)
            .map(|plugin| plugin.plugin_id.clone())
            .collect();
        let mut affected = roots.clone();
        for root in &roots {
            affected.extend(dependent_closure(&all_plugins, root));
        }
        let transitioned: Vec<_> = affected
            .iter()
            .filter(|plugin_id| {
                roots.contains(*plugin_id)
                    || all_plugins
                        .iter()
                        .find(|plugin| plugin.plugin_id == **plugin_id)
                        .is_some_and(|plugin| plugin.desired_enabled)
            })
            .cloned()
            .collect();
        for plugin_id in &transitioned {
            let plugin = all_plugins
                .iter()
                .find(|plugin| plugin.plugin_id == *plugin_id)
                .ok_or(RepositoryError::NotFound)?;
            next_activation_epoch(plugin.activation_epoch)?;
        }
        let changed = tx
            .execute(
                "UPDATE plugin_publisher_trust SET status = 'revoked', revoked_at = ?2
                 WHERE key_id = ?1",
                params![key_id.as_str(), now.to_string()],
            )
            .map_err(storage_error)?;
        if changed != 1 {
            return Err(RepositoryError::NotFound);
        }
        for plugin_id in &transitioned {
            let plugin = all_plugins
                .iter()
                .find(|plugin| plugin.plugin_id == *plugin_id)
                .ok_or(RepositoryError::NotFound)?;
            fence_disabled_plugin_authority(tx, plugin, now)?;
        }
        Ok(plugin_effect(
            EventType::PLUGIN_PUBLISHER_REVOKED,
            None,
            affected.into_iter().collect(),
            None,
        ))
    })
}

pub(crate) fn get_community_plugin_policy(
    connection: &Connection,
) -> Result<CommunityPluginPolicy, RepositoryError> {
    connection
        .query_row(
            "SELECT community_enabled, updated_at
             FROM plugin_policy WHERE singleton = 1",
            [],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
        )
        .map_err(storage_error)
        .and_then(|(enabled, updated_at)| {
            Ok(CommunityPluginPolicy {
                community_registry_enabled: enabled == 1,
                updated_at: parse_timestamp(&updated_at, "policy timestamp")?,
            })
        })
}

pub(crate) fn set_community_plugin_policy(
    connection: &mut Connection,
    operation_id: OperationId,
    enabled: bool,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    let request_json = canonical_json(&OperatorRequest::SetCommunityPolicy { enabled })?;
    mutate(connection, operation_id, request_json, now, move |tx, _| {
        tx.execute(
            "UPDATE plugin_policy SET community_enabled = ?1, updated_at = ?2
             WHERE singleton = 1",
            params![i64::from(enabled), now.to_string()],
        )
        .map_err(storage_error)?;
        let affected = if enabled {
            Vec::new()
        } else {
            fence_policy_ineligible_plugins(tx, &load_plugins(tx)?, now)?
        };
        Ok(plugin_effect(
            EventType::PLUGIN_COMMUNITY_POLICY_UPDATED,
            None,
            affected,
            None,
        ))
    })
}

fn fence_policy_ineligible_plugins(
    connection: &Connection,
    plugins: &[InstalledPlugin],
    now: Timestamp,
) -> Result<Vec<PluginId>, RepositoryError> {
    let mut affected = BTreeSet::new();
    for plugin in plugins.iter().filter(|plugin| !plugin.policy_eligible) {
        affected.insert(plugin.plugin_id.clone());
        affected.extend(dependent_closure(plugins, &plugin.plugin_id));
    }
    let mut disabled = Vec::new();
    for plugin in plugins {
        if plugin.desired_enabled && affected.contains(&plugin.plugin_id) {
            // Abandon internal work, but retain honest ambiguity for external sends.
            abandon_plugin_attempt(connection, &plugin.plugin_id)?;
            fence_disabled_plugin_authority(connection, plugin, now.max(plugin.updated_at))?;
            disabled.push(plugin.plugin_id.clone());
        }
    }
    Ok(disabled)
}

fn manifest_permission_hash(manifest: &RuntimeManifest) -> Result<Sha256Digest, RepositoryError> {
    permission_set_hash(&manifest.permissions)
        .map(Sha256Digest::from_bytes)
        .map_err(storage_error)
}

pub(crate) fn list_plugin_grants(
    connection: &Connection,
    plugin_id: PluginId,
) -> Result<Vec<PluginGrant>, RepositoryError> {
    let plugin = load_installed_plugin(connection, &plugin_id)?;
    let expected_hash = manifest_permission_hash(&plugin.manifest)?;
    let mut statement = connection
        .prepare(
            "SELECT package_generation, permission_hash, capability,
                    scope_hash, scope_json, granted_at
             FROM plugin_grants WHERE plugin_id = ?1 ORDER BY capability, scope_hash",
        )
        .map_err(storage_error)?;
    let rows = statement
        .query_map([plugin_id.as_str()], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
            ))
        })
        .map_err(storage_error)?;
    let mut out = Vec::new();
    let mut permissions = Vec::new();
    for row in rows {
        let (generation, package_hash, capability, stored_scope_hash, raw, granted_at) =
            row.map_err(storage_error)?;
        let parsed_capability: Capability =
            serde_json::from_str(&format!("\"{capability}\"")).map_err(storage_error)?;
        let permission = Permission {
            capability: parsed_capability,
            scope: serde_json::from_str::<PermissionScope>(&raw).map_err(storage_error)?,
        };
        let canonical = serde_json::to_string(&permission.scope).map_err(storage_error)?;
        if canonical != raw
            || permission.capability.as_str() != capability
            || Sha256Digest::from_bytes(scope_hash(&permission).map_err(storage_error)?)
                != Sha256Digest::parse(stored_scope_hash).map_err(storage_error)?
            || parse_u64(generation, "grant generation")? != plugin.package_generation
            || Sha256Digest::parse(package_hash).map_err(storage_error)? != expected_hash
        {
            return Err(RepositoryError::Storage(
                "plugin grant authority mismatch".to_owned(),
            ));
        }
        permissions.push(permission.clone());
        out.push(PluginGrant {
            plugin_id: plugin_id.clone(),
            package_generation: plugin.package_generation,
            permission_hash: expected_hash.clone(),
            permission,
            granted_at: parse_timestamp(&granted_at, "grant timestamp")?,
        });
    }
    validate_permission_grants(&plugin.manifest.permissions, &permissions)
        .map_err(storage_error)?;
    Ok(out)
}

fn replace_grants_rows(
    connection: &Connection,
    plugin: &InstalledPlugin,
    permissions: &[Permission],
    expected_hash: &Sha256Digest,
    now: Timestamp,
) -> Result<(), RepositoryError> {
    validate_permission_grants(&plugin.manifest.permissions, permissions).map_err(storage_error)?;
    if manifest_permission_hash(&plugin.manifest)? != *expected_hash {
        return Err(RepositoryError::Conflict);
    }
    connection
        .execute(
            "DELETE FROM plugin_grants WHERE plugin_id = ?1",
            [plugin.plugin_id.as_str()],
        )
        .map_err(storage_error)?;
    for permission in permissions {
        let scope = Sha256Digest::from_bytes(scope_hash(permission).map_err(storage_error)?);
        let raw = serde_json::to_string(&permission.scope).map_err(storage_error)?;
        connection
            .execute(
                "INSERT INTO plugin_grants(
                    plugin_id, package_generation, capability, scope_json,
                    scope_hash, permission_hash, granted_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    plugin.plugin_id.as_str(),
                    as_i64(plugin.package_generation, "package generation")?,
                    permission.capability.as_str(),
                    raw,
                    scope.as_str(),
                    expected_hash.as_str(),
                    now.to_string(),
                ],
            )
            .map_err(storage_error)?;
    }
    Ok(())
}

fn finish_authority_mutation(
    connection: &Connection,
    plugin: &InstalledPlugin,
    now: Timestamp,
) -> Result<InstalledPlugin, RepositoryError> {
    bump_plugin_authority_with_ambiguity(connection, plugin, plugin.desired_enabled, true, now)
}

pub(crate) fn replace_plugin_grants(
    connection: &mut Connection,
    operation_id: OperationId,
    request: ReplacePluginGrantsRequest,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    let request_json = canonical_json(&OperatorRequest::ReplaceGrants { request: &request })?;
    mutate(connection, operation_id, request_json, now, move |tx, _| {
        let plugins = load_plugins(tx)?;
        validate_current_graph(tx, &plugins)?;
        let plugin = plugins
            .into_iter()
            .find(|plugin| plugin.plugin_id == request.plugin_id)
            .ok_or(RepositoryError::NotFound)?;
        if plugin.package_generation != request.package_generation {
            return Err(RepositoryError::Conflict);
        }
        replace_grants_rows(
            tx,
            &plugin,
            &request.permissions,
            &request.permission_hash,
            now,
        )?;
        let stored = finish_authority_mutation(tx, &plugin, now)?;
        Ok(plugin_effect(
            EventType::PLUGIN_GRANTS_REPLACED,
            Some(&stored),
            vec![request.plugin_id.clone()],
            Some(&request.plugin_id),
        ))
    })
}

pub(crate) fn revoke_plugin_grants(
    connection: &mut Connection,
    operation_id: OperationId,
    request: RevokePluginGrantsRequest,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    let request_json = canonical_json(&OperatorRequest::RevokeGrants { request: &request })?;
    mutate(connection, operation_id, request_json, now, move |tx, _| {
        let plugins = load_plugins(tx)?;
        validate_current_graph(tx, &plugins)?;
        let plugin = plugins
            .iter()
            .find(|plugin| plugin.plugin_id == request.plugin_id)
            .cloned()
            .ok_or(RepositoryError::NotFound)?;
        if plugin.package_generation != request.package_generation
            || manifest_permission_hash(&plugin.manifest)? != request.permission_hash
        {
            return Err(RepositoryError::Conflict);
        }
        let dependents = dependent_closure(&plugins, &request.plugin_id);
        let enabled_dependents: Vec<_> = dependents
            .iter()
            .filter(|dependent| {
                plugins
                    .iter()
                    .find(|plugin| plugin.plugin_id == **dependent)
                    .is_some_and(|plugin| plugin.desired_enabled)
            })
            .cloned()
            .collect();
        next_activation_epoch(plugin.activation_epoch)?;
        for dependent in &enabled_dependents {
            let dependent = plugins
                .iter()
                .find(|plugin| plugin.plugin_id == *dependent)
                .ok_or(RepositoryError::NotFound)?;
            next_activation_epoch(dependent.activation_epoch)?;
        }
        tx.execute(
            "DELETE FROM plugin_grants WHERE plugin_id = ?1",
            [request.plugin_id.as_str()],
        )
        .map_err(storage_error)?;
        let stored = fence_disabled_plugin_authority(tx, &plugin, now)?;
        for dependent in &enabled_dependents {
            let dependent = plugins
                .iter()
                .find(|plugin| plugin.plugin_id == *dependent)
                .ok_or(RepositoryError::NotFound)?;
            bump_plugin_authority_with_ambiguity(tx, dependent, false, true, now)?;
        }
        let mut affected = vec![request.plugin_id.clone()];
        affected.extend(dependents);
        Ok(plugin_effect(
            EventType::PLUGIN_GRANTS_REVOKED,
            Some(&stored),
            affected,
            Some(&request.plugin_id),
        ))
    })
}

pub(crate) fn list_plugin_settings(
    connection: &Connection,
    plugin_id: PluginId,
) -> Result<Vec<PluginSetting>, RepositoryError> {
    let plugin = load_installed_plugin(connection, &plugin_id)?;
    let mut statement = connection
        .prepare(
            "SELECT setting_key, value_json, updated_at FROM plugin_settings
             WHERE plugin_id = ?1 ORDER BY setting_key",
        )
        .map_err(storage_error)?;
    let rows = statement
        .query_map([plugin_id.as_str()], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(storage_error)?;
    let mut settings = Vec::new();
    let mut bytes = 0_usize;
    for row in rows {
        let (key, raw, updated_at) = row.map_err(storage_error)?;
        if settings.len() == PLUGIN_SETTINGS_KEYS_MAX {
            return Err(RepositoryError::Storage(
                "plugin settings bound exceeded".to_owned(),
            ));
        }
        bytes = bytes.saturating_add(raw.len());
        if bytes > PLUGIN_SETTINGS_BYTES_MAX {
            return Err(RepositoryError::Storage(
                "plugin settings aggregate exceeded".to_owned(),
            ));
        }
        let value: SettingValue = serde_json::from_str(&raw).map_err(storage_error)?;
        if serde_json::to_string(&value).map_err(storage_error)? != raw {
            return Err(RepositoryError::Storage(
                "plugin setting is not canonical".to_owned(),
            ));
        }
        plugin
            .manifest
            .validate_persisted_setting(&key, &value)
            .map_err(storage_error)?;
        settings.push(PluginSetting {
            key: PluginId::parse(key).map_err(storage_error)?,
            value,
            updated_at: parse_timestamp(&updated_at, "setting timestamp")?,
        });
    }
    Ok(settings)
}

fn setting_projection(
    connection: &Connection,
    plugin_id: &PluginId,
    key: &PluginId,
    value_json: Option<&str>,
) -> Result<(usize, usize), RepositoryError> {
    let (count, bytes): (i64, i64) = connection
        .query_row(
            "SELECT COUNT(*), COALESCE(SUM(LENGTH(CAST(value_json AS BLOB))), 0)
             FROM plugin_settings WHERE plugin_id = ?1",
            [plugin_id.as_str()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(storage_error)?;
    let old: Option<i64> = connection
        .query_row(
            "SELECT LENGTH(CAST(value_json AS BLOB))
             FROM plugin_settings WHERE plugin_id = ?1 AND setting_key = ?2",
            params![plugin_id.as_str(), key.as_str()],
            |row| row.get(0),
        )
        .optional()
        .map_err(storage_error)?;
    let mut projected_count = usize::try_from(count).map_err(storage_error)?;
    let mut projected_bytes = usize::try_from(bytes).map_err(storage_error)?;
    if let Some(old) = old {
        projected_bytes =
            projected_bytes.saturating_sub(usize::try_from(old).map_err(storage_error)?);
    } else if value_json.is_some() {
        projected_count = projected_count.saturating_add(1);
    }
    if let Some(value) = value_json {
        projected_bytes = projected_bytes.saturating_add(value.len());
    } else if old.is_some() {
        projected_count = projected_count.saturating_sub(1);
    }
    Ok((projected_count, projected_bytes))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StoredGrantMutationRequest<T> {
    op: String,
    request: T,
}

pub(crate) fn replay_plugin_mutation(
    connection: &mut Connection,
    identity: PluginMutationRequestIdentity,
    now: Timestamp,
) -> Result<Option<CommittedMutation>, RepositoryError> {
    let operation_id = identity.operation_id();
    let receipt = connection
        .query_row(
            "SELECT request_json, response_json, expires_at
             FROM operation_receipts WHERE operation_id = ?1",
            [operation_id.to_string()],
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
    let Some((stored_request, stored_response, expires_at)) = receipt else {
        return Ok(None);
    };
    if expires_at
        .as_deref()
        .map(|value| parse_timestamp(value, "plugin mutation receipt expiry"))
        .transpose()?
        .is_some_and(|value| value <= now)
    {
        return Ok(None);
    }

    let matches = match identity {
        PluginMutationRequestIdentity::ReplaceGrants {
            plugin_id,
            package_generation,
            permissions,
            ..
        } => {
            let parsed: StoredGrantMutationRequest<ReplacePluginGrantsRequest> =
                serde_json::from_str(&stored_request)
                    .map_err(|_| RepositoryError::IdempotencyMismatch)?;
            parsed.op == "replace_grants"
                && canonical_json(&OperatorRequest::ReplaceGrants {
                    request: &parsed.request,
                })? == stored_request
                && parsed.request.plugin_id == plugin_id
                && parsed.request.package_generation == package_generation
                && parsed.request.permissions == permissions
        }
        PluginMutationRequestIdentity::RevokeGrants {
            plugin_id,
            package_generation,
            ..
        } => {
            let parsed: StoredGrantMutationRequest<RevokePluginGrantsRequest> =
                serde_json::from_str(&stored_request)
                    .map_err(|_| RepositoryError::IdempotencyMismatch)?;
            parsed.op == "revoke_grants"
                && canonical_json(&OperatorRequest::RevokeGrants {
                    request: &parsed.request,
                })? == stored_request
                && parsed.request.plugin_id == plugin_id
                && parsed.request.package_generation == package_generation
        }
        PluginMutationRequestIdentity::SetSetting { request, .. } => {
            canonical_json(&OperatorRequest::SetSetting { request: &request })? == stored_request
        }
        PluginMutationRequestIdentity::DeleteSetting { request, .. } => {
            canonical_json(&OperatorRequest::DeleteSetting { request: &request })? == stored_request
        }
    };
    if !matches {
        return Err(RepositoryError::IdempotencyMismatch);
    }
    let mutation: CommittedMutation =
        serde_json::from_str(&stored_response).map_err(storage_error)?;
    if mutation.event.operation_id != operation_id
        || serde_json::to_string(&mutation).map_err(storage_error)? != stored_response
    {
        return Err(RepositoryError::Storage(
            "plugin mutation receipt is inconsistent".to_owned(),
        ));
    }
    Ok(Some(mutation))
}

pub(crate) fn set_plugin_setting(
    connection: &mut Connection,
    operation_id: OperationId,
    request: SetPluginSettingRequest,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    let request_json = canonical_json(&OperatorRequest::SetSetting { request: &request })?;
    mutate(connection, operation_id, request_json, now, move |tx, _| {
        let plugins = load_plugins(tx)?;
        validate_current_graph(tx, &plugins)?;
        let plugin = plugins
            .into_iter()
            .find(|plugin| plugin.plugin_id == request.plugin_id)
            .ok_or(RepositoryError::NotFound)?;
        if plugin.package_generation != request.package_generation {
            return Err(RepositoryError::Conflict);
        }
        plugin
            .manifest
            .validate_persisted_setting(request.key.as_str(), &request.value)
            .map_err(|_| RepositoryError::Conflict)?;
        let raw = serde_json::to_string(&request.value).map_err(storage_error)?;
        let (count, bytes) = setting_projection(tx, &request.plugin_id, &request.key, Some(&raw))?;
        if count > PLUGIN_SETTINGS_KEYS_MAX || bytes > PLUGIN_SETTINGS_BYTES_MAX {
            return Err(RepositoryError::OperationTooLarge);
        }
        next_activation_epoch(plugin.activation_epoch)?;
        tx.execute(
            "INSERT INTO plugin_settings(plugin_id, setting_key, value_json, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(plugin_id, setting_key) DO UPDATE SET
                value_json = excluded.value_json, updated_at = excluded.updated_at",
            params![
                request.plugin_id.as_str(),
                request.key.as_str(),
                raw,
                now.to_string(),
            ],
        )
        .map_err(storage_error)?;
        let stored = finish_authority_mutation(tx, &plugin, now)?;
        Ok(plugin_effect(
            EventType::PLUGIN_SETTING_UPDATED,
            Some(&stored),
            vec![request.plugin_id.clone()],
            Some(&request.plugin_id),
        ))
    })
}

pub(crate) fn delete_plugin_setting(
    connection: &mut Connection,
    operation_id: OperationId,
    request: DeletePluginSettingRequest,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    let request_json = canonical_json(&OperatorRequest::DeleteSetting { request: &request })?;
    mutate(connection, operation_id, request_json, now, move |tx, _| {
        let plugins = load_plugins(tx)?;
        validate_current_graph(tx, &plugins)?;
        let plugin = plugins
            .into_iter()
            .find(|plugin| plugin.plugin_id == request.plugin_id)
            .ok_or(RepositoryError::NotFound)?;
        if plugin.package_generation != request.package_generation {
            return Err(RepositoryError::Conflict);
        }
        setting_projection(tx, &request.plugin_id, &request.key, None)?;
        next_activation_epoch(plugin.activation_epoch)?;
        let changed = tx
            .execute(
                "DELETE FROM plugin_settings WHERE plugin_id = ?1 AND setting_key = ?2",
                params![request.plugin_id.as_str(), request.key.as_str()],
            )
            .map_err(storage_error)?;
        if changed != 1 {
            return Err(RepositoryError::NotFound);
        }
        let stored = finish_authority_mutation(tx, &plugin, now)?;
        Ok(plugin_effect(
            EventType::PLUGIN_SETTING_DELETED,
            Some(&stored),
            vec![request.plugin_id.clone()],
            Some(&request.plugin_id),
        ))
    })
}

pub(crate) fn list_plugin_kv(
    connection: &Connection,
    plugin_id: PluginId,
) -> Result<Vec<PluginKvEntry>, RepositoryError> {
    load_installed_plugin(connection, &plugin_id)?;
    let mut statement = connection
        .prepare(
            "SELECT key, value, updated_at FROM plugin_kv
             WHERE plugin_id = ?1 ORDER BY key",
        )
        .map_err(storage_error)?;
    let rows = statement
        .query_map([plugin_id.as_str()], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Vec<u8>>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(storage_error)?;
    let mut entries = Vec::new();
    let mut bytes = 0_usize;
    for row in rows {
        let (key, value, updated_at) = row.map_err(storage_error)?;
        if entries.len() == PLUGIN_KV_KEYS_MAX || value.len() > PLUGIN_KV_VALUE_BYTES_MAX {
            return Err(RepositoryError::Storage(
                "plugin KV bound exceeded".to_owned(),
            ));
        }
        bytes = bytes.saturating_add(value.len());
        if bytes > PLUGIN_KV_BYTES_MAX {
            return Err(RepositoryError::Storage(
                "plugin KV aggregate exceeded".to_owned(),
            ));
        }
        if !valid_kv_key(&key) {
            return Err(RepositoryError::Storage("invalid plugin KV key".to_owned()));
        }
        entries.push(PluginKvEntry {
            key,
            value,
            updated_at: parse_timestamp(&updated_at, "KV timestamp")?,
        });
    }
    Ok(entries)
}

fn valid_kv_key(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && !value.chars().any(|character| {
            character.is_control()
                || matches!(character, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
}

fn validate_kv_patch(patch: &PluginKvPatch) -> Result<(), RepositoryError> {
    if patch.set.len().saturating_add(patch.delete.len()) > PLUGIN_KV_KEYS_MAX {
        return Err(RepositoryError::OperationTooLarge);
    }
    let mut previous = None;
    for (key, value) in &patch.set {
        if previous.is_some_and(|old: &String| old >= key)
            || !valid_kv_key(key)
            || value.len() > PLUGIN_KV_VALUE_BYTES_MAX
        {
            return Err(RepositoryError::OperationTooLarge);
        }
        previous = Some(key);
    }
    previous = None;
    for key in &patch.delete {
        if previous.is_some_and(|old: &String| old >= key)
            || !valid_kv_key(key)
            || patch
                .set
                .binary_search_by(|(set_key, _)| set_key.cmp(key))
                .is_ok()
        {
            return Err(RepositoryError::Conflict);
        }
        previous = Some(key);
    }
    Ok(())
}

fn has_capability(
    connection: &Connection,
    plugin: &InstalledPlugin,
    capability: Capability,
) -> Result<bool, RepositoryError> {
    Ok(list_plugin_grants(connection, plugin.plugin_id.clone())?
        .iter()
        .any(|grant| grant.permission.capability == capability))
}

fn validate_kv_replacement(entries: &[(String, Vec<u8>)]) -> Result<(), RepositoryError> {
    if entries.len() > PLUGIN_KV_KEYS_MAX {
        return Err(RepositoryError::OperationTooLarge);
    }
    let mut previous = None;
    let mut bytes = 0_usize;
    for (key, value) in entries {
        bytes = bytes.saturating_add(value.len());
        if previous.is_some_and(|old: &String| old >= key)
            || !valid_kv_key(key)
            || value.len() > PLUGIN_KV_VALUE_BYTES_MAX
            || bytes > PLUGIN_KV_BYTES_MAX
        {
            return Err(RepositoryError::OperationTooLarge);
        }
        previous = Some(key);
    }
    Ok(())
}

fn validate_kv_patch_quota(
    connection: &Connection,
    plugin_id: &PluginId,
    patch: &PluginKvPatch,
) -> Result<(), RepositoryError> {
    validate_kv_patch(patch)?;
    let (mut count, mut bytes): (i64, i64) = connection
        .query_row(
            "SELECT COUNT(*), COALESCE(SUM(LENGTH(value)), 0)
             FROM plugin_kv WHERE plugin_id = ?1",
            [plugin_id.as_str()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(storage_error)?;
    if count > PLUGIN_KV_KEYS_MAX as i64 || bytes > PLUGIN_KV_BYTES_MAX as i64 {
        return Err(RepositoryError::Storage(
            "plugin KV bound exceeded".to_owned(),
        ));
    }
    let mut old_length = connection
        .prepare_cached("SELECT LENGTH(value) FROM plugin_kv WHERE plugin_id = ?1 AND key = ?2")
        .map_err(storage_error)?;
    let mut length_at = |key: &str| {
        old_length
            .query_row(params![plugin_id.as_str(), key], |row| row.get::<_, i64>(0))
            .optional()
            .map_err(storage_error)
    };
    for key in &patch.delete {
        if let Some(old) = length_at(key)? {
            count -= 1;
            bytes -= old;
        }
    }
    for (key, value) in &patch.set {
        if let Some(old) = length_at(key)? {
            bytes -= old;
        } else {
            count += 1;
        }
        bytes += value.len() as i64;
    }
    if count > PLUGIN_KV_KEYS_MAX as i64 || bytes > PLUGIN_KV_BYTES_MAX as i64 {
        return Err(RepositoryError::OperationTooLarge);
    }
    Ok(())
}

fn apply_kv_patch(
    connection: &Connection,
    plugin: &InstalledPlugin,
    patch: &PluginKvPatch,
    now: Timestamp,
) -> Result<(), RepositoryError> {
    for key in &patch.delete {
        connection
            .execute(
                "DELETE FROM plugin_kv WHERE plugin_id = ?1 AND key = ?2",
                params![plugin.plugin_id.as_str(), key.as_str()],
            )
            .map_err(storage_error)?;
    }
    if patch.set.is_empty() {
        return Ok(());
    }
    let updated_at = now.to_string();
    for (key, value) in &patch.set {
        connection
            .execute(
                "INSERT INTO plugin_kv(plugin_id, key, value, updated_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(plugin_id, key) DO UPDATE SET
                    value = excluded.value, updated_at = excluded.updated_at",
                params![plugin.plugin_id.as_str(), key, value, updated_at],
            )
            .map_err(storage_error)?;
    }
    Ok(())
}

fn apply_kv_replacement(
    connection: &Connection,
    plugin: &InstalledPlugin,
    entries: &[(String, Vec<u8>)],
    now: Timestamp,
) -> Result<(), RepositoryError> {
    connection
        .execute(
            "DELETE FROM plugin_kv WHERE plugin_id = ?1",
            [plugin.plugin_id.as_str()],
        )
        .map_err(storage_error)?;
    if entries.is_empty() {
        return Ok(());
    }
    let updated_at = now.to_string();
    for (key, value) in entries {
        connection
            .execute(
                "INSERT INTO plugin_kv(plugin_id, key, value, updated_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![plugin.plugin_id.as_str(), key, value, updated_at],
            )
            .map_err(storage_error)?;
    }
    Ok(())
}

#[cfg(test)]
fn patch_plugin_kv_for_test(
    connection: &mut Connection,
    plugin_id: PluginId,
    package_generation: u64,
    activation_epoch: u64,
    patch: PluginKvPatch,
    now: Timestamp,
) -> Result<Vec<PluginKvEntry>, RepositoryError> {
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    let plugin = load_installed_plugin(&transaction, &plugin_id)?;
    if plugin.package_generation != package_generation
        || plugin.activation_epoch != activation_epoch
        || !plugin.desired_enabled
        || plugin.runtime_state != PluginRuntimeState::Active
        || !has_capability(&transaction, &plugin, Capability::Storage)?
    {
        return Err(RepositoryError::Conflict);
    }
    validate_kv_patch_quota(&transaction, &plugin_id, &patch)?;
    apply_kv_patch(&transaction, &plugin, &patch, now)?;
    transaction.commit().map_err(storage_error)?;
    list_plugin_kv(connection, plugin_id)
}

const fn runtime_state_name(value: PluginRuntimeState) -> &'static str {
    match value {
        PluginRuntimeState::Disabled => "disabled",
        PluginRuntimeState::Starting => "starting",
        PluginRuntimeState::Active => "active",
        PluginRuntimeState::Degraded => "degraded",
        PluginRuntimeState::Failed => "failed",
        PluginRuntimeState::Suspended => "suspended",
        PluginRuntimeState::ReverifyRequired => "reverify_required",
    }
}

fn derived_operation_id(domain: &[u8], material: &[u8]) -> OperationId {
    let mut hasher = Sha256::new();
    hasher.update(domain);
    hasher.update(material);
    let digest = hasher.finalize();
    let mut bytes = [0_u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    bytes[6] = (bytes[6] & 0x0f) | 0x80;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let mut encoded = String::with_capacity(36);
    for (index, byte) in bytes.iter().enumerate() {
        if matches!(index, 4 | 6 | 8 | 10) {
            encoded.push('-');
        }
        write!(&mut encoded, "{byte:02x}").expect("writing to String cannot fail");
    }
    OperationId::parse(&encoded).expect("derived UUID is a valid operation id")
}
