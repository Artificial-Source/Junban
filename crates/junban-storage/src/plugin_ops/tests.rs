//! Shared plugin fixtures and cross-operation storage tests.

use super::invocation::{
    commit_invocation_for_test, list_plugin_invocations, load_invocation,
    reserve_authorized_plugin_invocation, reserve_invocation_for_test,
    terminalize_invocation_for_test, transition_authorized_plugin_invocation,
    transition_invocation_for_test,
};
use super::lifecycle::{
    PluginGraphFenceReceiptRequest, complete_plugin_activation, fence_plugin_graph,
    reconcile_packages, record_plugin_attempt_failure, retry_due_plugin,
    valid_reconciliation_health_request, validate_plugin_graph_fence_receipt,
};
use super::resync::{
    advance_cursor_for_test, get_plugin_cursor, list_plugin_resync_page, load_exact_retained_event,
    open_plugin_resync_session,
};
use super::{
    as_i64, get_community_plugin_policy, get_installed_plugin, get_installed_plugin_profile,
    install_bundled_plugin_admission, install_plugin, list_plugin_grants, list_plugin_kv,
    list_plugin_settings, list_publisher_trust, manifest_permission_hash,
    open_plugin_component_sources, patch_plugin_kv_for_test, replace_plugin_grants,
    replay_plugin_mutation, revoke_plugin_grants, revoke_publisher, set_community_plugin_policy,
    set_plugin_desired_enabled, set_plugin_setting, trust_publisher, uninstall_plugin,
};
use crate::package_store::PluginPackageStore;
use crate::task_ops;
use crate::tx::{canonical_json, global_revision};
use ed25519_dalek::{Signer as _, SigningKey};
use jiff::{Timestamp, ToSpan};
use junban_app::{
    AdvancePluginCursorRequest, AuthorizedCommitPluginInvocationRequest,
    AuthorizedReservePluginInvocationRequest, AuthorizedTransitionPluginInvocationRequest,
    BeginPluginResyncRequest, CommitPluginInvocationRequest, CommittedEvent,
    CompletePluginActivationRequest, DuePluginRetryRequest, EventType, FinalizePluginResyncRequest,
    InstallPluginRequest, InstalledPlugin, MarkPluginInvalidatingEventRequest,
    MarkPluginRetentionLossRequest, MoveTarget, OrderAnchor, PLUGIN_INVOCATION_RETENTION_DAYS,
    PLUGINS_ENABLED_MAX, PlannedPluginInvocationCommit, PluginAttemptFailureCause,
    PluginComponentSelection, PluginCursorPosition, PluginCursorRetentionLossAuthority,
    PluginDeliveryAuthority, PluginDeliveryMode, PluginEventCursor, PluginGraphFenceCause,
    PluginGraphFenceDisposition, PluginGraphFenceEntry, PluginGraphFenceOutcome,
    PluginGraphFenceRequest, PluginGraphRejection, PluginHookKind, PluginInstallSource,
    PluginInvocationDelivery, PluginInvocationPublicOutcome, PluginInvocationState, PluginKvPatch,
    PluginManifestEntry, PluginManifestEntrySelector, PluginMutationOutcome,
    PluginMutationRequestIdentity, PluginPackageAdmission, PluginPackageAuthority,
    PluginRepository, PluginResyncKvCommit, PluginResyncPageRequest, PluginResyncSession,
    PluginResyncTranscript, PluginRetainedEventClassification, PluginRuntimeState,
    PluginSnapshotKind, RecordPluginAttemptFailureRequest, ReplacePluginGrantsRequest, Repository,
    RepositoryError, ReservePluginInvocationRequest, ResourceRef, RevokePluginGrantsRequest,
    SetPluginSettingRequest, StagedFile, TransitionPluginInvocationRequest, TrustPublisherRequest,
    VerifiedBundledPluginAdmission, VerifiedPluginCursorSkipRequest,
    plan_authorized_plugin_invocation_commit, plugin_committed_event_content_hash,
    plugin_manifest_entry_authority, plugin_resync_request_hash,
    plugin_retained_event_payload_hash,
};
use junban_domain::{HexColor, OperationId, TaskDraft, TaskId, TaskTitle};
use junban_plugin_sdk::private_body_types::{
    ByteList, EventEnvelope, EventSubject, FinalKvChoice, FinalizeResync, FinalizedResync,
    FlushAck, FlushStagedKv, FlushState, KvOperation, KvSegment, KvSet, ResourceKind,
    ResyncPage as PrivateResyncPage, ResyncPageOutcome, SnapshotAck, SnapshotPage, SnapshotRecords,
    WitResult,
};
use junban_plugin_sdk::{
    Capability, CommandDeclaration, Dependency, EventKind, EventScope, HttpMethod, HttpOrigin,
    HttpScope, InvocationOutcome, InvocationRequest, Permission, PermissionScope, PluginId,
    Publisher, RegistryEntry, RegistryIndex, RuntimeManifest, RuntimeProfile, SettingDeclaration,
    SettingSchema, SettingValue, Sha256Digest, SurfaceDeclaration, SurfaceKind, SurfaceLocation,
    UnscopedPermission, WitAuthority, pack_package, parse_and_verify_registry, signer_key_id,
};
use rusqlite::{Connection, params};
use std::collections::HashSet;
use std::fs;
use std::fs::File;
use std::io::{Read as _, Seek as _};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use uuid::Uuid;

#[derive(Default)]
pub(super) struct CommitRecorder(pub(super) Mutex<Vec<CommittedEvent>>);

impl junban_app::EventSink for CommitRecorder {
    fn publish(&self, event: CommittedEvent) {
        self.0.lock().unwrap().push(event);
    }
}

pub(super) fn record_outer_commits(connection: &mut Connection) -> Arc<CommitRecorder> {
    let recorder = Arc::new(CommitRecorder::default());
    let sink: Arc<dyn junban_app::EventSink> = recorder.clone();
    let subscribers = Arc::new(crate::tx::CommitSubscribers::default());
    subscribers.subscribe(Arc::downgrade(&sink));
    crate::tx::CommitSubscribers::attach(connection, subscribers).unwrap();
    recorder
}

pub(super) const KEY_BYTES: [u8; 32] = [23; 32];
static PACKAGE_MEMORY_TEST_ACTIVE: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

struct PackageMemoryTestGuard;

impl PackageMemoryTestGuard {
    fn acquire() -> Self {
        while PACKAGE_MEMORY_TEST_ACTIVE
            .compare_exchange(
                false,
                true,
                std::sync::atomic::Ordering::AcqRel,
                std::sync::atomic::Ordering::Acquire,
            )
            .is_err()
        {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        Self
    }
}

impl Drop for PackageMemoryTestGuard {
    fn drop(&mut self) {
        PACKAGE_MEMORY_TEST_ACTIVE.store(false, std::sync::atomic::Ordering::Release);
    }
}

pub(super) struct TestProfile {
    pub(super) path: PathBuf,
}

impl TestProfile {
    pub(super) fn new() -> Self {
        let path = std::env::temp_dir().join(format!("junban-plugin-{}", Uuid::now_v7()));
        fs::create_dir(&path).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
        }
        Self { path }
    }

    pub(super) fn connection(&self) -> Connection {
        crate::open_connection(&self.path.join("junban.sqlite3")).unwrap()
    }

    /// Park the first writer at COMMIT until SQLite sees the second contend for
    /// its lock. Resume that same statement once, after the writer has finished.
    pub(super) fn contend_at_commit<A: Send, B>(
        &self,
        first: impl FnOnce(&mut Connection) -> A + Send,
        second: impl FnOnce(&mut Connection) -> B,
    ) -> (A, B) {
        use std::sync::mpsc::channel;

        // Opening reconciles the profile; only race the operations themselves.
        let mut writer = self.connection();
        let contender = self.connection();
        let (at_commit, start) = channel();
        let (release, contended) = channel();
        let (finished, committed) = channel();
        let mut at_commit = Some(at_commit);
        writer
            .commit_hook(Some(move || {
                // Abort rather than commit if the contender never hit the lock.
                at_commit
                    .take()
                    .is_some_and(|start| start.send(()).is_err() || contended.recv().is_err())
            }))
            .unwrap();

        std::thread::scope(|scope| {
            let writer = scope.spawn(move || {
                let result = first(&mut writer);
                drop(writer);
                let _ = finished.send(());
                result
            });
            let second = {
                let mut contender = contender;
                contender
                    .busy_handler(Some(move |previous| {
                        previous == 0 && release.send(()).is_ok() && committed.recv().is_ok()
                    }))
                    .unwrap();
                start.recv().expect("first writer did not reach commit");
                second(&mut contender)
            };
            (writer.join().unwrap(), second)
        })
    }
}

impl Drop for TestProfile {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn encode_leb(mut value: usize, output: &mut Vec<u8>) {
    loop {
        let mut byte = (value & 0x7f) as u8;
        value >>= 7;
        if value != 0 {
            byte |= 0x80;
        }
        output.push(byte);
        if value == 0 {
            break;
        }
    }
}

const fn leb_len(mut value: usize) -> usize {
    let mut len = 1;
    while value >= 0x80 {
        value >>= 7;
        len += 1;
    }
    len
}

fn component_with_size(target: usize) -> Vec<u8> {
    let base = include_bytes!("../../../junban-plugin-sdk/consumers/rust/rust-consumer.wasm");
    let available_padding = target
        .checked_sub(base.len())
        .expect("synthetic component target must exceed the retained component");
    let search_start = available_padding
        .checked_sub(64)
        .expect("synthetic component target must leave room for encoded padding");
    let data_len = (search_start..available_padding)
        .find(|data_len| {
            let payload_len = 2 + leb_len(*data_len) + data_len;
            let module_len = 8 + 1 + leb_len(payload_len) + payload_len;
            base.len() + 1 + leb_len(module_len) + module_len == target
        })
        .expect("component padding has an exact bounded encoding");
    let mut module = b"\0asm\x01\0\0\0".to_vec();
    let mut payload = vec![1, 1]; // one passive data segment
    encode_leb(data_len, &mut payload);
    payload.resize(payload.len() + data_len, 0);
    module.push(11); // core data section
    encode_leb(payload.len(), &mut module);
    module.extend(payload);
    let mut component = Vec::with_capacity(target);
    component.extend_from_slice(base);
    component.push(1); // component core-module section
    encode_leb(module.len(), &mut component);
    component.extend(module);
    assert_eq!(component.len(), target);
    component
}

fn stage_bytes(bytes: &[u8]) -> StagedFile {
    let path = std::env::temp_dir().join(format!("junban-plugin-stage-{}", Uuid::now_v7()));
    fs::write(&path, bytes).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    }
    StagedFile::new(path, bytes.len() as u64)
}

fn stage_sparse_package(len: u64) -> StagedFile {
    let path = std::env::temp_dir().join(format!("junban-plugin-stage-{}", Uuid::now_v7()));
    let file = fs::File::create(&path).unwrap();
    file.set_len(len).unwrap();
    drop(file);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    }
    StagedFile::new(path, len)
}

#[cfg(target_os = "linux")]
fn resident_kib() -> u64 {
    fs::read_to_string("/proc/self/status")
        .unwrap()
        .lines()
        .find_map(|line| {
            line.strip_prefix("VmRSS:")?
                .split_whitespace()
                .next()?
                .parse()
                .ok()
        })
        .unwrap()
}

pub(super) fn publish_bytes(
    store: &PluginPackageStore,
    bytes: &[u8],
) -> Result<PluginPackageAuthority, crate::package_store::PackageStoreError> {
    store.publish(stage_bytes(bytes))
}

pub(super) fn plan_result(
    request: CommitPluginInvocationRequest,
) -> Result<PlannedPluginInvocationCommit, RepositoryError> {
    let authority = PluginDeliveryAuthority {
        plugin_id: request.plugin_id.clone(),
        package_generation: request.package_generation.max(1),
        activation_epoch: request.activation_epoch.max(1),
        host_session_id: OperationId::new(),
        invocation_id: request.invocation_operation_id,
        payload_sha256: Sha256Digest::of(b"storage planner test"),
        mode: PluginDeliveryMode::Active,
    };
    let delivery = PluginInvocationDelivery::new(
        authority,
        PluginHookKind::InvokeCommand,
        PluginId::parse("storage-plan-test").unwrap(),
    )
    .unwrap();
    plan_authorized_plugin_invocation_commit(AuthorizedCommitPluginInvocationRequest {
        request,
        delivery,
    })
    .map(|planned| planned.planned)
}

pub(super) fn plan(request: CommitPluginInvocationRequest) -> PlannedPluginInvocationCommit {
    plan_result(request).unwrap()
}

pub(super) fn record_failure(
    connection: &mut Connection,
    plugin: &InstalledPlugin,
    cause: PluginAttemptFailureCause,
    now: Timestamp,
) -> Result<InstalledPlugin, RepositoryError> {
    let plugin_id = plugin.plugin_id.clone();
    record_plugin_attempt_failure(
        connection,
        OperationId::new(),
        RecordPluginAttemptFailureRequest {
            plugin_id: plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            cause,
        },
        now,
    )?;
    get_installed_plugin(connection, plugin_id)
}

pub(super) fn retry_due(
    connection: &mut Connection,
    plugin: &InstalledPlugin,
    now: Timestamp,
) -> Result<InstalledPlugin, RepositoryError> {
    let plugin_id = plugin.plugin_id.clone();
    retry_due_plugin(
        connection,
        OperationId::new(),
        DuePluginRetryRequest {
            plugin_id: plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            expected_runtime_state: plugin.runtime_state,
            expected_next_retry_at: plugin.next_retry_at.ok_or(RepositoryError::Conflict)?,
        },
        now,
    )?;
    get_installed_plugin(connection, plugin_id)
}

pub(super) fn reserve_ambiguous(
    connection: &mut Connection,
    request: ReservePluginInvocationRequest,
    now: Timestamp,
) -> OperationId {
    let operation_id = request.operation_id;
    let plugin_id = request.plugin_id.clone();
    let package_generation = request.package_generation;
    let activation_epoch = request.activation_epoch;
    reserve_invocation_for_test(connection, request, now).unwrap();
    for (expected_state, next_state) in [
        (
            PluginInvocationState::Reserved,
            PluginInvocationState::DispatchingHttp,
        ),
        (
            PluginInvocationState::DispatchingHttp,
            PluginInvocationState::AmbiguousHttp,
        ),
    ] {
        transition_invocation_for_test(
            connection,
            TransitionPluginInvocationRequest {
                operation_id,
                plugin_id: plugin_id.clone(),
                package_generation,
                activation_epoch,
                expected_state,
                next_state,
            },
            now,
        )
        .unwrap();
    }
    operation_id
}

pub(super) fn package(id: &str, version: &str) -> (Vec<u8>, PluginPackageAuthority, [u8; 32]) {
    package_with_dependencies(id, version, Vec::new())
}

fn verified_registry_admission(
    bytes: &[u8],
    authority: &PluginPackageAuthority,
    root_key: &SigningKey,
) -> Result<VerifiedBundledPluginAdmission, junban_plugin_sdk::SdkError> {
    let index = RegistryIndex {
        schema_version: 1,
        junban_version: env!("CARGO_PKG_VERSION").to_owned(),
        generated_at: "2026-08-10T00:00:00Z".to_owned(),
        root_key_id: Sha256Digest::of(&root_key.verifying_key().to_bytes()).to_string(),
        entries: vec![RegistryEntry {
            plugin_id: authority.plugin_id().to_string(),
            version: authority.manifest().version.clone(),
            package_sha256: authority.package_sha256().to_string(),
            package_size: authority.package_size(),
            publisher_key_id: authority.publisher_key_id().to_string(),
            name: authority.manifest().name.clone(),
            description: authority.manifest().description.clone(),
            author: authority.manifest().publisher.name.clone(),
            license: authority.manifest().license.clone(),
            search_tags: Vec::new(),
            runtime_profile: authority.manifest().runtime_profile,
            requested_capabilities: authority
                .manifest()
                .permissions
                .iter()
                .map(|permission| permission.capability)
                .collect(),
            filename: junban_plugin_sdk::registry_package_path(authority.package_sha256().as_str())
                .unwrap(),
        }],
    };
    let index_bytes = serde_json::to_vec(&index).unwrap();
    let mut message = b"junban.plugin.registry.v1\0".to_vec();
    use sha2::{Digest as _, Sha256};
    message.extend_from_slice(&Sha256::digest(&index_bytes));
    let mut envelope = junban_plugin_sdk::JRI1_MAGIC.to_vec();
    envelope.extend_from_slice(&(index_bytes.len() as u32).to_be_bytes());
    envelope.extend_from_slice(&index_bytes);
    envelope.extend_from_slice(&root_key.sign(&message).to_bytes());
    let registry =
        parse_and_verify_registry(&envelope, &root_key.verifying_key().to_bytes()).unwrap();
    VerifiedBundledPluginAdmission::new(
        PluginPackageAdmission::inspect(stage_bytes(bytes)).unwrap(),
        &registry,
        authority.plugin_id(),
        &authority.manifest().version,
    )
}

fn shipped_pomodoro_admission() -> VerifiedBundledPluginAdmission {
    let registry = junban_app::bundled_plugin_registry().unwrap();
    let entry = registry
        .index()
        .entries
        .iter()
        .find(|entry| entry.plugin_id == "pomodoro")
        .unwrap();
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../plugins/registry")
        .join(&entry.filename);
    let bytes = fs::read(path).unwrap();
    VerifiedBundledPluginAdmission::new(
        PluginPackageAdmission::inspect(stage_bytes(&bytes)).unwrap(),
        registry,
        &PluginId::parse("pomodoro").unwrap(),
        &entry.version,
    )
    .unwrap()
}

fn package_with_dependencies(
    id: &str,
    version: &str,
    dependencies: Vec<Dependency>,
) -> (Vec<u8>, PluginPackageAuthority, [u8; 32]) {
    package_with_key(id, version, dependencies, &KEY_BYTES)
}

fn package_with_key(
    id: &str,
    version: &str,
    dependencies: Vec<Dependency>,
    key_bytes: &[u8; 32],
) -> (Vec<u8>, PluginPackageAuthority, [u8; 32]) {
    package_with_key_and_events(
        id,
        version,
        dependencies,
        key_bytes,
        vec![EventKind::TaskCreated],
    )
}

pub(super) fn package_with_key_and_events(
    id: &str,
    version: &str,
    dependencies: Vec<Dependency>,
    key_bytes: &[u8; 32],
    subscriptions: Vec<EventKind>,
) -> (Vec<u8>, PluginPackageAuthority, [u8; 32]) {
    package_with_surfaces(
        id,
        version,
        dependencies,
        key_bytes,
        subscriptions,
        Vec::new(),
    )
}

pub(super) fn package_with_surfaces(
    id: &str,
    version: &str,
    dependencies: Vec<Dependency>,
    key_bytes: &[u8; 32],
    subscriptions: Vec<EventKind>,
    surfaces: Vec<SurfaceDeclaration>,
) -> (Vec<u8>, PluginPackageAuthority, [u8; 32]) {
    let component = include_bytes!("../../../junban-plugin-sdk/consumers/rust/rust-consumer.wasm");
    let key = SigningKey::from_bytes(key_bytes);
    let public_key = key.verifying_key().to_bytes();
    let unscoped = |capability| Permission {
        capability,
        scope: PermissionScope::Unscoped(UnscopedPermission {}),
    };
    let mut permissions = vec![unscoped(Capability::Commands)];
    if !subscriptions.is_empty() {
        permissions.push(Permission {
            capability: Capability::EventsSubscribe,
            scope: PermissionScope::Events(EventScope {
                event_kinds: subscriptions.clone(),
            }),
        });
    }
    permissions.extend([
        Permission {
            capability: Capability::Http,
            scope: PermissionScope::Http(HttpScope {
                origins: vec![HttpOrigin("https://example.test".to_owned())],
                methods: vec![HttpMethod::Post],
            }),
        },
        unscoped(Capability::Logging),
        unscoped(Capability::ProjectsRead),
        unscoped(Capability::Settings),
        unscoped(Capability::Storage),
        unscoped(Capability::TagsRead),
        unscoped(Capability::TasksRead),
        unscoped(Capability::TasksWrite),
    ]);
    if surfaces
        .iter()
        .any(|surface| surface.kind == SurfaceKind::Panel)
    {
        permissions.push(unscoped(Capability::UiPanel));
    }
    if surfaces
        .iter()
        .any(|surface| surface.kind == SurfaceKind::View)
    {
        permissions.push(unscoped(Capability::UiView));
    }
    let manifest = RuntimeManifest {
        schema_version: 1,
        id: id.to_owned(),
        name: "Plugin test".to_owned(),
        description: "Storage authority fixture".to_owned(),
        version: version.to_owned(),
        publisher: Publisher {
            id: "test-publisher".to_owned(),
            name: "Test Publisher".to_owned(),
            key_id: signer_key_id(&public_key).to_string(),
        },
        license: "MIT".to_owned(),
        junban_compatibility: "^0.1".to_owned(),
        wit: WitAuthority {
            package: "junban:plugin".to_owned(),
            world: "plugin".to_owned(),
            version: "0.1.0".to_owned(),
        },
        runtime_profile: RuntimeProfile::Rust,
        component_sha256: Sha256Digest::of(component).to_string(),
        permissions,
        dependencies,
        commands: vec![CommandDeclaration {
            id: "run".to_owned(),
            title: "Run".to_owned(),
            description: "Run fixture".to_owned(),
            icon: None,
            inputs: Vec::new(),
        }],
        subscriptions,
        surfaces,
        settings: {
            let mut settings = vec![SettingDeclaration {
                id: "enabled".to_owned(),
                label: "Enabled".to_owned(),
                description: "Fixture setting".to_owned(),
                schema: SettingSchema::Boolean { default: false },
            }];
            settings.extend((0..8).map(|index| SettingDeclaration {
                id: format!("large-{index}"),
                label: format!("Large {index}"),
                description: "Aggregate-bound fixture setting".to_owned(),
                schema: SettingSchema::Text {
                    default: String::new(),
                    min_bytes: 0,
                    max_bytes: 8_192,
                    secret: false,
                },
            }));
            settings
        },
        services: Vec::new(),
    };
    let bytes = pack_package(&manifest, component, &key).unwrap();
    let authority = PluginPackageAuthority::inspect(&bytes).unwrap();
    (bytes, authority, public_key)
}

pub(super) fn activate_plugin(
    connection: &mut Connection,
    store: &PluginPackageStore,
    plugin: &InstalledPlugin,
    now: Timestamp,
) -> InstalledPlugin {
    if !plugin.desired_enabled {
        set_plugin_desired_enabled(
            connection,
            store,
            OperationId::new(),
            plugin.plugin_id.clone(),
            true,
            now,
        )
        .unwrap();
    }
    let starting = get_installed_plugin(connection, plugin.plugin_id.clone()).unwrap();
    connection
        .execute(
            "UPDATE plugin_event_cursors
                 SET revision = (SELECT global_revision FROM app_state WHERE singleton = 1),
                     resync_required = 0, updated_at = ?2
                 WHERE plugin_id = ?1",
            params![starting.plugin_id.as_str(), now.to_string()],
        )
        .unwrap();
    complete_plugin_activation(
        connection,
        OperationId::new(),
        CompletePluginActivationRequest {
            plugin_id: starting.plugin_id.clone(),
            package_generation: starting.package_generation,
            activation_epoch: starting.activation_epoch,
        },
        now,
    )
    .unwrap();
    get_installed_plugin(connection, starting.plugin_id).unwrap()
}

pub(super) fn grant_capabilities(
    connection: &mut Connection,
    plugin: &InstalledPlugin,
    capabilities: &[Capability],
    now: Timestamp,
) -> InstalledPlugin {
    let permissions = plugin
        .manifest
        .permissions
        .iter()
        .filter(|permission| capabilities.contains(&permission.capability))
        .cloned()
        .collect();
    replace_plugin_grants(
        connection,
        OperationId::new(),
        ReplacePluginGrantsRequest::new(
            plugin.plugin_id.clone(),
            plugin.package_generation,
            &plugin.manifest.permissions,
            permissions,
        )
        .unwrap(),
        now,
    )
    .unwrap();
    get_installed_plugin(connection, plugin.plugin_id.clone()).unwrap()
}

pub(super) fn authorized_reservation(
    plugin: &InstalledPlugin,
    operation_id: OperationId,
    hook_kind: PluginHookKind,
    entry: PluginManifestEntry,
    mode: PluginDeliveryMode,
    payload_sha256: Sha256Digest,
    resync_session: Option<PluginResyncSession>,
) -> AuthorizedReservePluginInvocationRequest {
    let entry_authority = plugin_manifest_entry_authority(
        &plugin.manifest,
        hook_kind,
        PluginManifestEntrySelector::Requested(&entry),
    )
    .unwrap();
    let delivery = PluginInvocationDelivery::new(
        junban_app::PluginDeliveryAuthority {
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            host_session_id: OperationId::new(),
            invocation_id: operation_id,
            payload_sha256,
            mode,
        },
        hook_kind,
        entry_authority.persisted_id,
    )
    .unwrap();
    AuthorizedReservePluginInvocationRequest {
        request: ReservePluginInvocationRequest {
            operation_id,
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            hook_kind,
            entry,
            request_sha256: delivery.request_sha256.clone(),
            delivery_operation_id: OperationId::new(),
            resync_session,
        },
        delivery,
    }
}

fn encode_resync_request(page: PrivateResyncPage) -> Vec<u8> {
    serde_json::to_vec(&InvocationRequest::resync(Some("resync".to_owned()), page)).unwrap()
}

fn encode_resync_outcome(page: ResyncPageOutcome) -> Vec<u8> {
    serde_json::to_vec(&InvocationOutcome::Resync(WitResult::Ok(page))).unwrap()
}

pub(super) fn prepare_finalize_request(
    connection: &mut Connection,
    store: &PluginPackageStore,
    now: Timestamp,
    staged: Vec<(String, Vec<u8>)>,
    choice: FinalKvChoice,
) -> (FinalizePluginResyncRequest, InstalledPlugin, u64) {
    let installed = install_fixture(connection, store, now);
    let granted = grant_capabilities(connection, &installed, &[Capability::Storage], now);
    set_plugin_desired_enabled(
        connection,
        store,
        OperationId::new(),
        granted.plugin_id.clone(),
        true,
        now,
    )
    .unwrap();
    let plugin = get_installed_plugin(connection, granted.plugin_id).unwrap();
    prepare_finalize_for_plugin(connection, plugin, now, staged, choice)
}

pub(super) fn prepare_finalize_for_plugin(
    connection: &mut Connection,
    plugin: InstalledPlugin,
    now: Timestamp,
    staged: Vec<(String, Vec<u8>)>,
    choice: FinalKvChoice,
) -> (FinalizePluginResyncRequest, InstalledPlugin, u64) {
    let operation_id = OperationId::new();
    let session = open_plugin_resync_session(
        connection,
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
        Some(session.clone()),
    );
    let mut transcript =
        PluginResyncTranscript::new(authorized.delivery.clone(), session.clone()).unwrap();
    for (index, kind) in [
        PluginSnapshotKind::Task,
        PluginSnapshotKind::Project,
        PluginSnapshotKind::Tag,
    ]
    .into_iter()
    .enumerate()
    {
        let request = PluginResyncPageRequest {
            session: session.clone(),
            kind,
            after_id: None,
        };
        let page = list_plugin_resync_page(connection, request.clone(), now).unwrap();
        assert!(page.items.is_empty());
        assert!(page.exhausted);
        let resource_kind = match kind {
            PluginSnapshotKind::Task => ResourceKind::Task,
            PluginSnapshotKind::Project => ResourceKind::Project,
            PluginSnapshotKind::Tag => ResourceKind::Tag,
        };
        let records = match kind {
            PluginSnapshotKind::Task => SnapshotRecords::Tasks(Vec::new()),
            PluginSnapshotKind::Project => SnapshotRecords::Projects(Vec::new()),
            PluginSnapshotKind::Tag => SnapshotRecords::Tags(Vec::new()),
        };
        let request_body = encode_resync_request(PrivateResyncPage::Snapshot(SnapshotPage {
            session_id: operation_id.to_string(),
            event_epoch: session.snapshot_event_epoch.clone(),
            head_revision: session.snapshot_revision,
            kind: resource_kind,
            page_index: u32::try_from(index).unwrap(),
            records,
            final_snapshot_page: kind == PluginSnapshotKind::Tag,
        }));
        let outcome_body = encode_resync_outcome(ResyncPageOutcome::SnapshotAck(SnapshotAck {
            session_id: operation_id.to_string(),
            page_index: u32::try_from(index).unwrap(),
            kind: resource_kind,
            segment: None,
        }));
        transcript
            .record_snapshot(&request, &page, &request_body, &outcome_body)
            .unwrap();
    }
    let segment = if staged.is_empty() {
        None
    } else {
        Some(KvSegment {
            operations: staged
                .iter()
                .map(|(key, value)| {
                    KvOperation::Set(KvSet {
                        key: key.clone(),
                        value: ByteList::new(value.clone()).unwrap(),
                    })
                })
                .collect(),
        })
    };
    let flush_request = encode_resync_request(PrivateResyncPage::FlushStagedKv(FlushStagedKv {
        session_id: operation_id.to_string(),
        request_index: 0,
    }));
    let flush_outcome = encode_resync_outcome(ResyncPageOutcome::FlushAck(FlushAck {
        session_id: operation_id.to_string(),
        request_index: 0,
        segment,
        state: FlushState::Complete,
    }));
    transcript
        .record_flush(&flush_request, &flush_outcome)
        .unwrap();
    let finalize_request = encode_resync_request(PrivateResyncPage::Finalize(FinalizeResync {
        session_id: operation_id.to_string(),
    }));
    let finalize_outcome = encode_resync_outcome(ResyncPageOutcome::Finalized(FinalizedResync {
        session_id: operation_id.to_string(),
        choice,
    }));
    transcript
        .record_finalize(&finalize_request, &finalize_outcome)
        .unwrap();
    let finalize = transcript.into_finalize_request().unwrap();
    reserve_authorized_plugin_invocation(connection, authorized.clone(), now).unwrap();
    transition_authorized_plugin_invocation(
        connection,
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
    let snapshot_revision = session.snapshot_revision;
    (finalize, plugin, snapshot_revision)
}

pub(super) fn authorized_retained_event_reservation(
    connection: &Connection,
    plugin: &InstalledPlugin,
    operation_id: OperationId,
    mode: PluginDeliveryMode,
) -> AuthorizedReservePluginInvocationRequest {
    let cursor = get_plugin_cursor(connection, plugin.plugin_id.clone()).unwrap();
    let source_revision = cursor.revision.checked_add(1).unwrap();
    let event = load_exact_retained_event(connection, source_revision).unwrap();
    let entry_id = PluginId::parse("task-created").unwrap();
    let body = serde_json::to_vec(&InvocationRequest::handle_event(
        Some(entry_id.to_string()),
        EventEnvelope {
            event_epoch: cursor.event_epoch.clone(),
            revision: source_revision,
            kind: junban_plugin_sdk::private_body_types::EventKind::TaskCreated,
            subject: EventSubject::DeletedTask(TaskId::new().to_string()),
        },
    ))
    .unwrap();
    let expected_cursor = PluginCursorPosition::from(&cursor);
    let next_cursor = PluginCursorPosition {
        event_epoch: cursor.event_epoch,
        revision: source_revision,
        resync_required: false,
    };
    let source =
        junban_app::PluginRetainedEventSource::new(&event, expected_cursor, next_cursor, body)
            .unwrap();
    let payload_sha256 = plugin_retained_event_payload_hash(
        &source.event_content_sha256,
        entry_id.as_str(),
        source.private_body(),
    )
    .unwrap();
    let delivery = PluginInvocationDelivery::for_retained_event(
        junban_app::PluginDeliveryAuthority {
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            host_session_id: OperationId::new(),
            invocation_id: operation_id,
            payload_sha256,
            mode,
        },
        entry_id.clone(),
        source,
    )
    .unwrap();
    AuthorizedReservePluginInvocationRequest {
        request: ReservePluginInvocationRequest {
            operation_id,
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            hook_kind: PluginHookKind::HandleEvent,
            entry: PluginManifestEntry::Event { event_id: entry_id },
            request_sha256: delivery.request_sha256.clone(),
            delivery_operation_id: OperationId::new(),
            resync_session: None,
        },
        delivery,
    }
}

pub(super) fn event_cursor_request(
    plugin: &InstalledPlugin,
    delivery: &PluginInvocationDelivery,
) -> AdvancePluginCursorRequest {
    let source = delivery.retained_event_source().unwrap();
    AdvancePluginCursorRequest {
        plugin_id: plugin.plugin_id.clone(),
        package_generation: plugin.package_generation,
        activation_epoch: plugin.activation_epoch,
        expected: source.expected_cursor.clone(),
        next: source.next_cursor.clone(),
    }
}

pub(super) fn mutated_event_deliveries(
    delivery: &PluginInvocationDelivery,
) -> Vec<PluginInvocationDelivery> {
    let mut source_revision = delivery.clone();
    source_revision
        .retained_event_source
        .as_mut()
        .unwrap()
        .source_revision += 1;
    let mut content_hash = delivery.clone();
    content_hash
        .retained_event_source
        .as_mut()
        .unwrap()
        .event_content_sha256 = Sha256Digest::of(b"changed retained event");
    let mut expected_cursor = delivery.clone();
    expected_cursor
        .retained_event_source
        .as_mut()
        .unwrap()
        .expected_cursor
        .revision += 1;
    let mut next_cursor = delivery.clone();
    next_cursor
        .retained_event_source
        .as_mut()
        .unwrap()
        .next_cursor
        .revision += 1;
    vec![source_revision, content_hash, expected_cursor, next_cursor]
}

pub(super) fn verified_skip_request(
    connection: &Connection,
    plugin: &InstalledPlugin,
    mode: PluginDeliveryMode,
    classification: PluginRetainedEventClassification,
) -> VerifiedPluginCursorSkipRequest {
    let cursor = get_plugin_cursor(connection, plugin.plugin_id.clone()).unwrap();
    let source_revision = cursor.revision + 1;
    let event = load_exact_retained_event(connection, source_revision).unwrap();
    VerifiedPluginCursorSkipRequest {
        authority: junban_app::PluginCursorSkipAuthority {
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            host_session_id: OperationId::new(),
            mode,
        },
        source_revision,
        event_content_sha256: plugin_committed_event_content_hash(&event).unwrap(),
        expected_cursor: PluginCursorPosition::from(&cursor),
        next_cursor: PluginCursorPosition {
            event_epoch: cursor.event_epoch,
            revision: source_revision,
            resync_required: false,
        },
        classification,
    }
}

pub(super) fn retention_test_invocation_request(
    plugin: &InstalledPlugin,
    operation_id: OperationId,
    delivery_operation_id: OperationId,
) -> ReservePluginInvocationRequest {
    ReservePluginInvocationRequest {
        operation_id,
        plugin_id: plugin.plugin_id.clone(),
        package_generation: plugin.package_generation,
        activation_epoch: plugin.activation_epoch,
        hook_kind: PluginHookKind::HandleEvent,
        entry: PluginManifestEntry::Event {
            event_id: PluginId::parse("task-created").unwrap(),
        },
        request_sha256: Sha256Digest::of(operation_id.as_uuid().as_bytes()),
        delivery_operation_id,
        resync_session: None,
    }
}

pub(super) fn retention_loss_request(
    plugin: &InstalledPlugin,
    cursor: &PluginEventCursor,
    operation_id: OperationId,
    host_session_id: OperationId,
    mode: PluginDeliveryMode,
) -> MarkPluginRetentionLossRequest {
    MarkPluginRetentionLossRequest {
        operation_id,
        authority: PluginCursorRetentionLossAuthority {
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            host_session_id,
            mode,
        },
        expected_cursor: PluginCursorPosition::from(cursor),
    }
}

pub(super) fn invalidating_event_request(
    connection: &Connection,
    plugin: &InstalledPlugin,
    cursor: &PluginEventCursor,
    operation_id: OperationId,
    host_session_id: OperationId,
    mode: PluginDeliveryMode,
) -> MarkPluginInvalidatingEventRequest {
    let source_revision = cursor.revision + 1;
    let event = load_exact_retained_event(connection, source_revision).unwrap();
    MarkPluginInvalidatingEventRequest {
        operation_id,
        authority: junban_app::PluginInvalidatingEventAuthority {
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            host_session_id,
            mode,
        },
        expected_cursor: PluginCursorPosition::from(cursor),
        source_revision,
        event_content_sha256: plugin_committed_event_content_hash(&event).unwrap(),
    }
}

pub(super) fn append_invalidating_task_move(
    connection: &mut Connection,
    task_id: TaskId,
    now: Timestamp,
) {
    task_ops::move_task(
        connection,
        OperationId::new(),
        task_id,
        MoveTarget {
            parent_id: None,
            project_id: None,
            section_id: None,
            order: OrderAnchor::Keep,
        },
        now,
    )
    .unwrap();
}

pub(super) fn make_latest_event_malformed_direct(connection: &Connection, revision: u64) {
    let mut event = load_exact_retained_event(connection, revision).unwrap();
    event.event_type = EventType::new(EventType::TASK_CREATED);
    event.primary = None;
    event.snapshot = None;
    connection
        .execute(
            "UPDATE events SET event_type = ?2, event_json = ?3 WHERE revision = ?1",
            params![
                as_i64(revision, "event revision").unwrap(),
                EventType::TASK_CREATED,
                serde_json::to_string(&event).unwrap(),
            ],
        )
        .unwrap();
}

pub(super) fn create_retention_gap(
    connection: &mut Connection,
    cursor: &PluginEventCursor,
    now: Timestamp,
) -> u64 {
    append_irrelevant_settings_event(connection, now, "#112233");
    append_irrelevant_settings_event(connection, now, "#223344");
    let head = global_revision(connection).unwrap();
    assert!(head > cursor.revision + 1);
    connection
        .execute(
            "DELETE FROM events WHERE revision < ?1",
            [as_i64(head, "global revision").unwrap()],
        )
        .unwrap();
    assert!(load_exact_retained_event(connection, cursor.revision + 1).is_err());
    head
}

pub(super) fn append_irrelevant_settings_event(
    connection: &mut Connection,
    now: Timestamp,
    accent: &str,
) {
    let mut appearance = crate::settings_ops::get_settings(connection)
        .unwrap()
        .appearance;
    appearance.accent = HexColor::new(accent).unwrap();
    crate::settings_ops::patch_settings(
        connection,
        OperationId::new(),
        junban_app::SettingsPatch {
            appearance: Some(appearance),
            ..junban_app::SettingsPatch::default()
        },
        now,
    )
    .unwrap();
}

pub(super) fn install_fixture(
    connection: &mut Connection,
    store: &PluginPackageStore,
    now: Timestamp,
) -> InstalledPlugin {
    install_named_fixture(connection, store, "test-plugin", Vec::new(), now)
}

pub(super) fn install_named_fixture(
    connection: &mut Connection,
    store: &PluginPackageStore,
    plugin_id: &str,
    dependencies: Vec<Dependency>,
    now: Timestamp,
) -> InstalledPlugin {
    install_named_fixture_with_events(
        connection,
        store,
        plugin_id,
        dependencies,
        vec![EventKind::TaskCreated],
        now,
    )
}

pub(super) fn install_named_fixture_with_events(
    connection: &mut Connection,
    store: &PluginPackageStore,
    plugin_id: &str,
    dependencies: Vec<Dependency>,
    subscriptions: Vec<EventKind>,
    now: Timestamp,
) -> InstalledPlugin {
    let (bytes, authority, public_key) =
        package_with_key_and_events(plugin_id, "1.0.0", dependencies, &KEY_BYTES, subscriptions);
    assert_eq!(publish_bytes(store, &bytes).unwrap(), authority);
    let trusted: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM plugin_publisher_trust WHERE status = 'active')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    if !trusted {
        trust_publisher(
            connection,
            OperationId::new(),
            TrustPublisherRequest::new(public_key),
            now,
        )
        .unwrap();
        set_community_plugin_policy(connection, OperationId::new(), true, now).unwrap();
    }
    let result = install_plugin(
        connection,
        store,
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
    match result {
        PluginMutationOutcome::Committed(_) => {}
        other => panic!("unexpected install outcome: {other:?}"),
    }
    get_installed_plugin(connection, PluginId::parse(plugin_id).unwrap()).unwrap()
}

fn component_selection(plugin: &InstalledPlugin) -> PluginComponentSelection {
    PluginComponentSelection {
        plugin_id: plugin.plugin_id.clone(),
        package_generation: plugin.package_generation,
        activation_epoch: plugin.activation_epoch,
    }
}

fn active_dependency_graph(
    connection: &mut Connection,
    store: &PluginPackageStore,
    now: Timestamp,
) -> (InstalledPlugin, InstalledPlugin) {
    let dependency = install_named_fixture(connection, store, "zzz-dependency", Vec::new(), now);
    let dependent = install_named_fixture(
        connection,
        store,
        "aaa-dependent",
        vec![Dependency {
            id: dependency.plugin_id.to_string(),
            requirement: "^1.0".to_owned(),
            services: Vec::new(),
        }],
        now,
    );
    let dependency = grant_capabilities(
        connection,
        &dependency,
        &[Capability::Logging, Capability::TasksRead],
        now,
    );
    let dependent = grant_capabilities(
        connection,
        &dependent,
        &[Capability::Commands, Capability::TasksWrite],
        now,
    );
    let dependency = activate_plugin(connection, store, &dependency, now);
    let dependent = activate_plugin(connection, store, &dependent, now);
    (dependent, dependency)
}

fn write_private_package(path: &std::path::Path, bytes: &[u8]) {
    fs::write(path, bytes).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap();
    }
}

#[test]
fn opened_component_sources_bind_dependency_order_grants_and_exact_component() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_260, 0);
    let (dependent, dependency) = active_dependency_graph(&mut connection, &store, now);
    connection
        .execute(
            "UPDATE plugins SET runtime_state = 'starting'
                 WHERE plugin_id = ?1",
            [dependent.plugin_id.as_str()],
        )
        .unwrap();
    let revision_before: i64 = connection
        .query_row(
            "SELECT global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();

    let mut sources = open_plugin_component_sources(
        &mut connection,
        &store,
        vec![
            component_selection(&dependent),
            component_selection(&dependency),
        ],
    )
    .unwrap();
    assert_eq!(
        sources
            .iter()
            .map(|source| source.plugin_id().as_str())
            .collect::<Vec<_>>(),
        ["zzz-dependency", "aaa-dependent"]
    );
    let component = include_bytes!("../../../junban-plugin-sdk/consumers/rust/rust-consumer.wasm");
    for source in &mut sources {
        let installed = if source.plugin_id() == &dependency.plugin_id {
            &dependency
        } else {
            &dependent
        };
        let expected_grants: Vec<_> = installed
            .manifest
            .permissions
            .iter()
            .filter(|permission| {
                if installed.plugin_id == dependency.plugin_id {
                    matches!(
                        permission.capability,
                        Capability::Logging | Capability::TasksRead
                    )
                } else {
                    matches!(
                        permission.capability,
                        Capability::Commands | Capability::TasksWrite
                    )
                }
            })
            .cloned()
            .collect();
        let inspection =
            junban_plugin_sdk::inspect_component(component, &installed.manifest).unwrap();
        assert_eq!(source.package_generation(), installed.package_generation);
        assert_eq!(source.activation_epoch(), installed.activation_epoch);
        assert_eq!(source.component_length(), component.len() as u64);
        assert!(source.component_offset() > 0);
        assert_eq!(source.component_sha256(), &Sha256Digest::of(component));
        assert_eq!(source.runtime_profile(), installed.manifest.runtime_profile);
        assert_eq!(
            source.import_export_fingerprint().as_str(),
            inspection.import_export_fingerprint
        );
        assert_eq!(
            source.permission_hash(),
            &manifest_permission_hash(&installed.manifest).unwrap()
        );
        assert_eq!(source.grants(), expected_grants);
        assert_eq!(source.stream_position().unwrap(), 0);
        let mut read = Vec::new();
        source.read_to_end(&mut read).unwrap();
        assert_eq!(read, component);
        assert_eq!(&Sha256Digest::of(&read), source.component_sha256());
    }
    let revision_after: i64 = connection
        .query_row(
            "SELECT global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(revision_after, revision_before);
}

#[tokio::test]
async fn repository_opens_component_sources_in_one_worker_command() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_266, 0);
    let (dependent, dependency) = active_dependency_graph(&mut connection, &store, now);
    drop(connection);
    drop(store);

    let owner = crate::ProfileOwner::open(&profile.path).unwrap();
    let repository = owner.repository();
    let current = repository.get_installed_plugin_profile().await.unwrap();
    let mut selected: Vec<_> = current.plugins.iter().map(component_selection).collect();
    selected.sort_by(|left, right| left.plugin_id.cmp(&right.plugin_id));
    let mut sources = repository
        .open_plugin_component_sources(selected)
        .await
        .unwrap();
    assert_eq!(sources.len(), 2);
    assert_eq!(sources.remove(0).plugin_id(), &dependency.plugin_id);
    assert_eq!(sources.remove(0).plugin_id(), &dependent.plugin_id);
}

#[test]
fn component_source_selection_rejects_shape_staleness_and_incomplete_authority() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_261, 0);
    let (dependent, dependency) = active_dependency_graph(&mut connection, &store, now);
    let selected = vec![
        component_selection(&dependent),
        component_selection(&dependency),
    ];

    assert!(open_plugin_component_sources(&mut connection, &store, Vec::new()).is_err());
    let mut seventeen = Vec::new();
    for index in 0..=PLUGINS_ENABLED_MAX {
        seventeen.push(PluginComponentSelection {
            plugin_id: PluginId::parse(format!("entry-{index:02}")).unwrap(),
            package_generation: 1,
            activation_epoch: 1,
        });
    }
    assert!(matches!(
        open_plugin_component_sources(&mut connection, &store, seventeen),
        Err(RepositoryError::OperationTooLarge)
    ));
    assert!(
        open_plugin_component_sources(
            &mut connection,
            &store,
            vec![selected[1].clone(), selected[0].clone()],
        )
        .is_err()
    );
    assert!(
        open_plugin_component_sources(
            &mut connection,
            &store,
            vec![selected[0].clone(), selected[0].clone()],
        )
        .is_err()
    );
    assert!(
        open_plugin_component_sources(
            &mut connection,
            &store,
            vec![PluginComponentSelection {
                plugin_id: PluginId::parse("missing-plugin").unwrap(),
                package_generation: 1,
                activation_epoch: 1,
            }],
        )
        .is_err()
    );
    assert!(
        open_plugin_component_sources(&mut connection, &store, vec![selected[0].clone()],).is_err()
    );

    let mut stale = selected.clone();
    stale[0].package_generation += 1;
    assert!(open_plugin_component_sources(&mut connection, &store, stale).is_err());
    let mut stale = selected.clone();
    stale[0].activation_epoch += 1;
    assert!(open_plugin_component_sources(&mut connection, &store, stale).is_err());

    connection
        .execute(
            "UPDATE plugins SET desired_enabled = 0, runtime_state = 'disabled',
                    failure_count = 0, last_error_code = NULL, next_retry_at = NULL
                 WHERE plugin_id = ?1",
            [dependent.plugin_id.as_str()],
        )
        .unwrap();
    assert!(open_plugin_component_sources(&mut connection, &store, selected.clone()).is_err());
    connection
        .execute(
            "UPDATE plugins SET desired_enabled = 1, runtime_state = 'active'
                 WHERE plugin_id = ?1",
            [dependent.plugin_id.as_str()],
        )
        .unwrap();

    connection
        .execute(
            "UPDATE plugins SET runtime_state = 'degraded', failure_count = 1,
                    last_error_code = 'timeout', next_retry_at = ?2
                 WHERE plugin_id = ?1",
            params![dependent.plugin_id.as_str(), now.to_string()],
        )
        .unwrap();
    assert!(open_plugin_component_sources(&mut connection, &store, selected.clone()).is_err());
    connection
        .execute(
            "UPDATE plugins SET runtime_state = 'active', failure_count = 0,
                    last_error_code = NULL, next_retry_at = NULL
                 WHERE plugin_id = ?1",
            [dependent.plugin_id.as_str()],
        )
        .unwrap();

    connection
        .execute(
            "UPDATE plugins SET runtime_state = 'degraded', failure_count = 1,
                    last_error_code = 'timeout', next_retry_at = ?2
                 WHERE plugin_id = ?1",
            params![dependency.plugin_id.as_str(), now.to_string()],
        )
        .unwrap();
    assert!(open_plugin_component_sources(&mut connection, &store, selected.clone()).is_err());
    connection
        .execute(
            "UPDATE plugins SET runtime_state = 'active', failure_count = 0,
                    last_error_code = NULL, next_retry_at = NULL
                 WHERE plugin_id = ?1",
            [dependency.plugin_id.as_str()],
        )
        .unwrap();

    connection
        .pragma_update(None, "foreign_keys", false)
        .unwrap();
    connection
        .execute(
            "UPDATE plugin_dependency_locks
                 SET dependency_package_generation = dependency_package_generation + 1
                 WHERE plugin_id = ?1",
            [dependent.plugin_id.as_str()],
        )
        .unwrap();
    connection
        .pragma_update(None, "foreign_keys", true)
        .unwrap();
    assert!(open_plugin_component_sources(&mut connection, &store, selected).is_err());
}

#[test]
fn component_source_rejects_grant_and_permission_hash_mismatch_without_repair() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_262, 0);
    let (_, dependency) = active_dependency_graph(&mut connection, &store, now);
    let selected = vec![component_selection(&dependency)];
    let permission_hash = manifest_permission_hash(&dependency.manifest).unwrap();

    connection
        .pragma_update(None, "foreign_keys", false)
        .unwrap();
    connection
        .execute(
            "UPDATE plugin_grants SET permission_hash = ?2 WHERE plugin_id = ?1",
            params![dependency.plugin_id.as_str(), "00".repeat(32)],
        )
        .unwrap();
    connection
        .pragma_update(None, "foreign_keys", true)
        .unwrap();
    assert!(open_plugin_component_sources(&mut connection, &store, selected.clone()).is_err());
    let retained: String = connection
        .query_row(
            "SELECT permission_hash FROM plugin_grants WHERE plugin_id = ?1 LIMIT 1",
            [dependency.plugin_id.as_str()],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(retained, "00".repeat(32));
    connection
        .pragma_update(None, "foreign_keys", false)
        .unwrap();
    connection
        .execute(
            "UPDATE plugin_grants SET permission_hash = ?2 WHERE plugin_id = ?1",
            params![dependency.plugin_id.as_str(), permission_hash.as_str()],
        )
        .unwrap();
    connection
        .execute(
            "UPDATE plugins SET permission_hash = ?2 WHERE plugin_id = ?1",
            params![dependency.plugin_id.as_str(), "11".repeat(32)],
        )
        .unwrap();
    connection
        .pragma_update(None, "foreign_keys", true)
        .unwrap();
    assert!(open_plugin_component_sources(&mut connection, &store, selected.clone()).is_err());
    connection
        .pragma_update(None, "foreign_keys", false)
        .unwrap();
    connection
        .execute(
            "UPDATE plugins SET permission_hash = ?2 WHERE plugin_id = ?1",
            params![dependency.plugin_id.as_str(), permission_hash.as_str()],
        )
        .unwrap();
    connection
        .pragma_update(None, "foreign_keys", true)
        .unwrap();
    assert_eq!(
        open_plugin_component_sources(&mut connection, &store, selected)
            .unwrap()
            .len(),
        1
    );
    crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
    crate::backup_ops::create_backup(&connection, &profile.path).unwrap();
}

#[test]
fn component_source_rejects_package_identity_publisher_and_component_corruption() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_263, 0);
    let (_, dependency) = active_dependency_graph(&mut connection, &store, now);
    let selected = vec![component_selection(&dependency)];
    let (bytes, authority, public_key) = package("zzz-dependency", "1.0.0");
    assert_eq!(authority.package_sha256(), &dependency.package_sha256);
    let path = store.package_path(&dependency.package_sha256);

    write_private_package(&path, b"corrupt");
    let error = match open_plugin_component_sources(&mut connection, &store, selected.clone()) {
        Err(error) => error,
        Ok(_) => panic!("corrupt package source was accepted"),
    };
    assert!(!error.to_string().contains(profile.path.to_str().unwrap()));
    write_private_package(&path, &bytes);

    let mut component_mismatch = bytes.clone();
    *component_mismatch.last_mut().unwrap() ^= 1;
    write_private_package(&path, &component_mismatch);
    assert!(open_plugin_component_sources(&mut connection, &store, selected.clone()).is_err());
    write_private_package(&path, &bytes);

    let manifest_len =
        usize::try_from(u32::from_be_bytes(bytes[8..12].try_into().unwrap())).unwrap();
    let mut publisher_mismatch = bytes.clone();
    publisher_mismatch[12 + manifest_len] ^= 1;
    write_private_package(&path, &publisher_mismatch);
    assert!(open_plugin_component_sources(&mut connection, &store, selected.clone()).is_err());
    write_private_package(&path, &bytes);

    let (other, _, _) = package("other-plugin", "1.0.0");
    write_private_package(&path, &other);
    assert!(open_plugin_component_sources(&mut connection, &store, selected.clone()).is_err());
    write_private_package(&path, &bytes);

    connection
        .execute(
            "UPDATE plugin_publisher_trust SET public_key = ?2 WHERE key_id = ?1",
            params![dependency.publisher_key_id.as_str(), vec![99_u8; 32]],
        )
        .unwrap();
    assert!(open_plugin_component_sources(&mut connection, &store, selected.clone()).is_err());
    connection
        .execute(
            "UPDATE plugin_publisher_trust SET public_key = ?2 WHERE key_id = ?1",
            params![dependency.publisher_key_id.as_str(), public_key.to_vec()],
        )
        .unwrap();
    assert_eq!(
        open_plugin_component_sources(&mut connection, &store, selected)
            .unwrap()
            .len(),
        1
    );
}

#[cfg(unix)]
#[test]
fn component_source_rejects_unsafe_file_objects_and_permissions() {
    use std::os::unix::fs::{PermissionsExt, symlink};

    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_264, 0);
    let (_, dependency) = active_dependency_graph(&mut connection, &store, now);
    let selected = vec![component_selection(&dependency)];
    let (bytes, _, _) = package("zzz-dependency", "1.0.0");
    let path = store.package_path(&dependency.package_sha256);

    fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
    assert!(open_plugin_component_sources(&mut connection, &store, selected.clone()).is_err());
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();

    fs::remove_file(&path).unwrap();
    fs::create_dir(&path).unwrap();
    assert!(open_plugin_component_sources(&mut connection, &store, selected.clone()).is_err());
    fs::remove_dir(&path).unwrap();

    let oversized = File::create(&path).unwrap();
    oversized
        .set_len(junban_plugin_sdk::PACKAGE_BYTES_MAX as u64 + 1)
        .unwrap();
    drop(oversized);
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    assert!(open_plugin_component_sources(&mut connection, &store, selected.clone()).is_err());
    fs::remove_file(&path).unwrap();

    let target = profile.path.join("private-package-target");
    write_private_package(&target, &bytes);
    symlink(&target, &path).unwrap();
    assert!(open_plugin_component_sources(&mut connection, &store, selected.clone()).is_err());
    fs::remove_file(&path).unwrap();

    fs::hard_link(&target, &path).unwrap();
    assert!(open_plugin_component_sources(&mut connection, &store, selected).is_err());
}

#[test]
fn opened_component_handle_survives_package_rename_replacement_and_unlink() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_265, 0);
    let (_, dependency) = active_dependency_graph(&mut connection, &store, now);
    let path = store.package_path(&dependency.package_sha256);
    let mut source = open_plugin_component_sources(
        &mut connection,
        &store,
        vec![component_selection(&dependency)],
    )
    .unwrap()
    .pop()
    .unwrap();
    let detached = path.with_extension("opened");
    fs::rename(&path, &detached).unwrap();
    let (replacement, _, _) = package("replacement-plugin", "1.0.0");
    write_private_package(&path, &replacement);
    fs::remove_file(detached).unwrap();

    let expected = include_bytes!("../../../junban-plugin-sdk/consumers/rust/rust-consumer.wasm");
    let mut component = Vec::new();
    source.read_to_end(&mut component).unwrap();
    assert_eq!(component, expected);
    assert_eq!(component.len() as u64, source.component_length());
    assert_eq!(&Sha256Digest::of(&component), source.component_sha256());
}

#[test]
fn surface_pair_authority_survives_persistence_and_reopen() {
    let surfaces = vec![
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
    let (bytes, authority, public_key) = package_with_surfaces(
        "surface-plugin",
        "1.0.0",
        Vec::new(),
        &KEY_BYTES,
        vec![EventKind::TaskCreated],
        surfaces,
    );
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_001, 0);
    publish_bytes(&store, &bytes).unwrap();
    trust_publisher(
        &mut connection,
        OperationId::new(),
        TrustPublisherRequest::new(public_key),
        now,
    )
    .unwrap();
    set_community_plugin_policy(&mut connection, OperationId::new(), true, now).unwrap();
    assert!(matches!(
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
        .unwrap(),
        PluginMutationOutcome::Committed(_)
    ));
    let installed =
        get_installed_plugin(&connection, PluginId::parse("surface-plugin").unwrap()).unwrap();
    let granted = grant_capabilities(
        &mut connection,
        &installed,
        &[Capability::UiPanel, Capability::UiView],
        now,
    );
    let plugin = activate_plugin(&mut connection, &store, &granted, now);
    let dashboard_entry = PluginManifestEntry::SurfaceAction {
        surface_id: PluginId::parse("dashboard").unwrap(),
        action_id: PluginId::parse("refresh").unwrap(),
    };
    let dashboard_operation = OperationId::new();
    let request = ReservePluginInvocationRequest {
        operation_id: dashboard_operation,
        plugin_id: plugin.plugin_id.clone(),
        package_generation: plugin.package_generation,
        activation_epoch: plugin.activation_epoch,
        hook_kind: PluginHookKind::HandleSurfaceAction,
        entry: dashboard_entry.clone(),
        request_sha256: Sha256Digest::of(b"dashboard-refresh"),
        delivery_operation_id: OperationId::new(),
        resync_session: None,
    };
    reserve_invocation_for_test(&mut connection, request, now).unwrap();
    let dashboard_persisted: String = connection
        .query_row(
            "SELECT entry_id FROM plugin_invocations WHERE operation_id = ?1",
            [dashboard_operation.to_string()],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        dashboard_persisted,
        "219e3b484ebb41ff219f1747e05fab560d81655e92e10bfa985171883c4421a4"
    );
    let backup = crate::backup_ops::create_backup(&connection, &profile.path).unwrap();
    assert!(backup.path().is_file());
    drop(backup);
    drop(connection);

    let mut connection = profile.connection();
    crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
    assert_eq!(
        load_invocation(&connection, dashboard_operation)
            .unwrap()
            .entry,
        dashboard_entry
    );
    terminalize_invocation_for_test(
        &mut connection,
        dashboard_operation,
        plugin.plugin_id.clone(),
        plugin.package_generation,
        plugin.activation_epoch,
        now,
    )
    .unwrap();
    let sidebar_operation = OperationId::new();
    reserve_invocation_for_test(
        &mut connection,
        ReservePluginInvocationRequest {
            operation_id: sidebar_operation,
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            hook_kind: PluginHookKind::HandleSurfaceAction,
            entry: PluginManifestEntry::SurfaceAction {
                surface_id: PluginId::parse("sidebar").unwrap(),
                action_id: PluginId::parse("refresh").unwrap(),
            },
            request_sha256: Sha256Digest::of(b"sidebar-refresh"),
            delivery_operation_id: OperationId::new(),
            resync_session: None,
        },
        now,
    )
    .unwrap();
    let sidebar_persisted: String = connection
        .query_row(
            "SELECT entry_id FROM plugin_invocations WHERE operation_id = ?1",
            [sidebar_operation.to_string()],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        sidebar_persisted,
        "cf9341a91359732fb9146d2cd6426495c7eecb3e344be53fbfa3301e82457e33"
    );
    assert_ne!(dashboard_persisted, sidebar_persisted);
    terminalize_invocation_for_test(
        &mut connection,
        sidebar_operation,
        plugin.plugin_id.clone(),
        plugin.package_generation,
        plugin.activation_epoch,
        now,
    )
    .unwrap();
    assert_eq!(
        reserve_invocation_for_test(
            &mut connection,
            ReservePluginInvocationRequest {
                operation_id: OperationId::new(),
                plugin_id: plugin.plugin_id,
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                hook_kind: PluginHookKind::HandleSurfaceAction,
                entry: PluginManifestEntry::SurfaceAction {
                    surface_id: PluginId::parse("dashboard").unwrap(),
                    action_id: PluginId::parse("missing").unwrap(),
                },
                request_sha256: Sha256Digest::of(b"forged-pair"),
                delivery_operation_id: OperationId::new(),
                resync_session: None,
            },
            now,
        )
        .unwrap_err(),
        RepositoryError::Conflict
    );
}

#[test]
fn install_grants_settings_and_kv_use_normalized_authority() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_000, 0);
    let plugin = install_fixture(&mut connection, &store, now);
    assert_eq!(plugin.package_generation, 1);
    assert_eq!(plugin.activation_epoch, 0);
    assert_eq!(plugin.runtime_state, PluginRuntimeState::Disabled);

    let grants = vec![
        plugin
            .manifest
            .permissions
            .iter()
            .find(|permission| permission.capability == Capability::Storage)
            .unwrap()
            .clone(),
    ];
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
    assert_eq!(
        list_plugin_grants(&connection, plugin.plugin_id.clone())
            .unwrap()
            .len(),
        1
    );

    let stale_setting = SetPluginSettingRequest {
        plugin_id: plugin.plugin_id.clone(),
        package_generation: plugin.package_generation + 1,
        key: PluginId::parse("enabled").unwrap(),
        value: SettingValue::Boolean(true),
    };
    assert_eq!(
        set_plugin_setting(&mut connection, OperationId::new(), stale_setting, now,).unwrap_err(),
        RepositoryError::Conflict
    );
    set_plugin_setting(
        &mut connection,
        OperationId::new(),
        SetPluginSettingRequest {
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            key: PluginId::parse("enabled").unwrap(),
            value: SettingValue::Boolean(true),
        },
        now,
    )
    .unwrap();
    assert_eq!(
        list_plugin_settings(&connection, plugin.plugin_id.clone())
            .unwrap()
            .len(),
        1
    );

    let current = get_installed_plugin(&connection, plugin.plugin_id.clone()).unwrap();
    let active = activate_plugin(&mut connection, &store, &current, now);
    assert_eq!(
        reserve_invocation_for_test(
            &mut connection,
            ReservePluginInvocationRequest {
                operation_id: OperationId::new(),
                plugin_id: active.plugin_id.clone(),
                package_generation: active.package_generation,
                activation_epoch: active.activation_epoch,
                hook_kind: PluginHookKind::InvokeCommand,
                entry: PluginManifestEntry::Command {
                    command_id: PluginId::parse("run").unwrap()
                },
                request_sha256: Sha256Digest::of(b"missing-command-grant"),
                delivery_operation_id: OperationId::new(),
                resync_session: None,
            },
            now,
        )
        .unwrap_err(),
        RepositoryError::Conflict
    );
    let entries = patch_plugin_kv_for_test(
        &mut connection,
        plugin.plugin_id.clone(),
        active.package_generation,
        active.activation_epoch,
        PluginKvPatch {
            set: vec![("namespaced/key".to_owned(), b"value".to_vec())],
            delete: Vec::new(),
        },
        now,
    )
    .unwrap();
    assert_eq!(entries[0].key, "namespaced/key");
    assert_eq!(entries[0].value, b"value");

    let public_key = SigningKey::from_bytes(&KEY_BYTES)
        .verifying_key()
        .to_bytes();
    trust_publisher(
        &mut connection,
        OperationId::new(),
        TrustPublisherRequest::new(public_key),
        now,
    )
    .unwrap();
    let after_retrust = get_installed_plugin(&connection, active.plugin_id.clone()).unwrap();
    assert_eq!(after_retrust.activation_epoch, active.activation_epoch);
    assert_eq!(after_retrust.runtime_state, PluginRuntimeState::Active);
    assert!(after_retrust.desired_enabled);

    crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
    let revision: i64 = connection
        .query_row(
            "SELECT global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(revision, 8);
}

#[test]
fn grant_and_setting_receipt_probes_replay_before_current_plugin_authority() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_020, 0);
    let plugin = install_fixture(&mut connection, &store, now);

    let permission = plugin.manifest.permissions[0].clone();
    let grant_operation = OperationId::new();
    let grant_request = ReplacePluginGrantsRequest::new(
        plugin.plugin_id.clone(),
        plugin.package_generation,
        &plugin.manifest.permissions,
        vec![permission.clone()],
    )
    .unwrap();
    let grant_mutation =
        replace_plugin_grants(&mut connection, grant_operation, grant_request, now).unwrap();

    let setting_operation = OperationId::new();
    let setting_request = SetPluginSettingRequest {
        plugin_id: plugin.plugin_id.clone(),
        package_generation: plugin.package_generation,
        key: PluginId::parse("enabled").unwrap(),
        value: SettingValue::Boolean(true),
    };
    let setting_mutation = set_plugin_setting(
        &mut connection,
        setting_operation,
        setting_request.clone(),
        now,
    )
    .unwrap();
    uninstall_plugin(
        &mut connection,
        &store,
        OperationId::new(),
        plugin.plugin_id.clone(),
        now,
    )
    .unwrap();

    let replayed_grant = replay_plugin_mutation(
        &mut connection,
        PluginMutationRequestIdentity::ReplaceGrants {
            operation_id: grant_operation,
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            permissions: vec![permission.clone()],
        },
        now,
    )
    .unwrap()
    .unwrap();
    assert_eq!(
        serde_json::to_vec(&replayed_grant).unwrap(),
        serde_json::to_vec(&grant_mutation).unwrap()
    );

    let replayed_setting = replay_plugin_mutation(
        &mut connection,
        PluginMutationRequestIdentity::SetSetting {
            operation_id: setting_operation,
            request: setting_request.clone(),
        },
        now,
    )
    .unwrap()
    .unwrap();
    assert_eq!(
        serde_json::to_vec(&replayed_setting).unwrap(),
        serde_json::to_vec(&setting_mutation).unwrap()
    );

    let mut changed_setting = setting_request;
    changed_setting.value = SettingValue::Boolean(false);
    assert_eq!(
        replay_plugin_mutation(
            &mut connection,
            PluginMutationRequestIdentity::SetSetting {
                operation_id: setting_operation,
                request: changed_setting,
            },
            now,
        )
        .unwrap_err(),
        RepositoryError::IdempotencyMismatch
    );
    assert_eq!(
        replay_plugin_mutation(
            &mut connection,
            PluginMutationRequestIdentity::ReplaceGrants {
                operation_id: grant_operation,
                plugin_id: plugin.plugin_id,
                package_generation: plugin.package_generation,
                permissions: Vec::new(),
            },
            now,
        )
        .unwrap_err(),
        RepositoryError::IdempotencyMismatch
    );
}

#[test]
fn local_package_requires_explicit_trust_and_community_policy() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_025, 0);
    let (local_bytes, local, public_key) = package("local-plugin", "1.0.0");
    assert_eq!(local.publisher_public_key(), &public_key);
    publish_bytes(&store, &local_bytes).unwrap();
    let local_request = InstallPluginRequest {
        package: local,
        source: PluginInstallSource::LocalPackage,
        replace_existing: false,
        allow_downgrade: false,
    };
    assert_eq!(
        install_plugin(
            &mut connection,
            &store,
            OperationId::new(),
            local_request.clone(),
            now,
        )
        .unwrap_err(),
        RepositoryError::Conflict
    );
    trust_publisher(
        &mut connection,
        OperationId::new(),
        TrustPublisherRequest::new(public_key),
        now,
    )
    .unwrap();
    assert_eq!(
        install_plugin(
            &mut connection,
            &store,
            OperationId::new(),
            local_request.clone(),
            now,
        )
        .unwrap_err(),
        RepositoryError::Conflict
    );
    set_community_plugin_policy(&mut connection, OperationId::new(), true, now).unwrap();
    assert!(
        install_plugin(
            &mut connection,
            &store,
            OperationId::new(),
            local_request,
            now,
        )
        .unwrap()
        .committed()
        .is_some()
    );

    let (community_bytes, community, _) = package("community-plugin", "1.0.0");
    publish_bytes(&store, &community_bytes).unwrap();
    assert!(
        install_plugin(
            &mut connection,
            &store,
            OperationId::new(),
            InstallPluginRequest {
                package: community,
                source: PluginInstallSource::CommunityRegistry,
                replace_existing: false,
                allow_downgrade: false,
            },
            now,
        )
        .unwrap()
        .committed()
        .is_some()
    );
    crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
}

#[test]
fn bundled_install_requires_nonserializable_verified_registry_authority() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_040, 0);
    let (bytes, package, _) = package("pomodoro", "0.1.0");
    publish_bytes(&store, &bytes).unwrap();

    assert_eq!(
        install_plugin(
            &mut connection,
            &store,
            OperationId::new(),
            InstallPluginRequest {
                package: package.clone(),
                source: PluginInstallSource::BundledRegistry,
                replace_existing: false,
                allow_downgrade: false,
            },
            now,
        )
        .unwrap_err(),
        RepositoryError::Conflict
    );

    let root_key = SigningKey::from_bytes(&[91; 32]);
    assert!(verified_registry_admission(&bytes, &package, &root_key).is_err());
    assert!(
        VerifiedBundledPluginAdmission::new(
            PluginPackageAdmission::inspect(stage_bytes(&bytes)).unwrap(),
            junban_app::bundled_plugin_registry().unwrap(),
            package.plugin_id(),
            &package.manifest().version,
        )
        .is_err()
    );

    let admission = shipped_pomodoro_admission();
    let plugin_id = admission.package().plugin_id().clone();
    let public_key = *admission.package().publisher_public_key();
    install_bundled_plugin_admission(
        &mut connection,
        &store,
        OperationId::new(),
        admission,
        false,
        false,
        now,
    )
    .unwrap();
    assert!(list_publisher_trust(&connection).unwrap().is_empty());
    assert!(
        !get_community_plugin_policy(&connection)
            .unwrap()
            .community_registry_enabled
    );
    let installed = get_installed_plugin(&connection, plugin_id.clone()).unwrap();
    assert!(installed.is_bundled());
    assert!(installed.policy_eligible);
    let mut capabilities: Vec<_> = installed
        .manifest
        .permissions
        .iter()
        .map(|permission| permission.capability)
        .collect();
    capabilities.sort_unstable();
    let granted = grant_capabilities(&mut connection, &installed, &capabilities, now);
    let active = activate_plugin(&mut connection, &store, &granted, now);
    assert_eq!(active.runtime_state, PluginRuntimeState::Active);
    assert_eq!(
        open_plugin_component_sources(&mut connection, &store, vec![component_selection(&active)])
            .unwrap()
            .len(),
        1
    );

    drop(connection);
    let mut connection = profile.connection();
    reconcile_packages(&mut connection, &store, now).unwrap();
    let reopened = get_installed_plugin(&connection, plugin_id.clone()).unwrap();
    assert!(reopened.is_bundled() && reopened.policy_eligible && reopened.desired_enabled);
    assert_eq!(reopened.granted_capabilities, capabilities);
    assert_eq!(
        open_plugin_component_sources(
            &mut connection,
            &store,
            vec![component_selection(&reopened)],
        )
        .unwrap()
        .len(),
        1
    );

    let trust = TrustPublisherRequest::new(public_key);
    let key_id = trust.key_id.clone();
    trust_publisher(&mut connection, OperationId::new(), trust, now).unwrap();
    revoke_publisher(&mut connection, OperationId::new(), key_id, now).unwrap();
    let revoked = get_installed_plugin(&connection, plugin_id.clone()).unwrap();
    assert!(revoked.is_bundled());
    assert!(!revoked.policy_eligible && !revoked.desired_enabled);
    assert_eq!(
        set_plugin_desired_enabled(
            &mut connection,
            &store,
            OperationId::new(),
            plugin_id,
            true,
            now,
        )
        .unwrap_err(),
        RepositoryError::Conflict
    );
    assert_eq!(
        install_bundled_plugin_admission(
            &mut connection,
            &store,
            OperationId::new(),
            shipped_pomodoro_admission(),
            true,
            false,
            now,
        )
        .unwrap_err(),
        RepositoryError::Conflict
    );
}

#[tokio::test]
async fn restricted_policy_fences_community_work_and_normal_open_repairs_legacy_state() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::now();
    let root = install_named_fixture(&mut connection, &store, "community-root", Vec::new(), now);
    let dependent = install_named_fixture(
        &mut connection,
        &store,
        "community-dependent",
        vec![Dependency {
            id: root.plugin_id.to_string(),
            requirement: "^1.0".to_owned(),
            services: Vec::new(),
        }],
        now,
    );
    let admission = shipped_pomodoro_admission();
    let bundled_id = admission.package().plugin_id().clone();
    install_bundled_plugin_admission(
        &mut connection,
        &store,
        OperationId::new(),
        admission,
        false,
        false,
        now,
    )
    .unwrap();
    let bundled = get_installed_plugin(&connection, bundled_id.clone()).unwrap();
    let bundled = activate_plugin(&mut connection, &store, &bundled, now);
    let root = grant_capabilities(
        &mut connection,
        &root,
        &[Capability::Commands, Capability::Http],
        now,
    );
    let root = activate_plugin(&mut connection, &store, &root, now);
    let dependent = activate_plugin(&mut connection, &store, &dependent, now);
    let request = ReservePluginInvocationRequest {
        operation_id: OperationId::new(),
        plugin_id: root.plugin_id.clone(),
        package_generation: root.package_generation,
        activation_epoch: root.activation_epoch,
        hook_kind: PluginHookKind::InvokeCommand,
        entry: PluginManifestEntry::Command {
            command_id: PluginId::parse("run").unwrap(),
        },
        request_sha256: Sha256Digest::of(b"policy transition test"),
        delivery_operation_id: OperationId::new(),
        resync_session: None,
    };
    let ambiguous = reserve_ambiguous(&mut connection, request.clone(), now);
    let mutation =
        set_community_plugin_policy(&mut connection, OperationId::new(), false, now).unwrap();
    assert_eq!(
        mutation.event.affected.plugin_ids,
        [dependent.plugin_id.clone(), root.plugin_id.clone()]
    );
    for prior in [&root, &dependent] {
        let fenced = get_installed_plugin(&connection, prior.plugin_id.clone()).unwrap();
        assert!(!fenced.policy_eligible && !fenced.desired_enabled);
        assert_eq!(fenced.activation_epoch, prior.activation_epoch + 1);
        assert_eq!(fenced.granted_capabilities, prior.granted_capabilities);
    }
    assert_eq!(
        get_installed_plugin(&connection, bundled_id.clone()).unwrap(),
        bundled
    );
    let pending = load_invocation(&connection, ambiguous).unwrap();
    assert_eq!(pending.activation_epoch, root.activation_epoch + 1);
    assert_eq!(pending.delivery_operation_id, request.delivery_operation_id);
    assert_eq!(pending.state, PluginInvocationState::AmbiguousHttp);
    let mut stale = request;
    stale.operation_id = OperationId::new();
    assert_eq!(
        reserve_invocation_for_test(&mut connection, stale, now).unwrap_err(),
        RepositoryError::Conflict
    );

    // Model the durable state accepted by the previous Restricted Mode
    // route: both community rows remain enabled under the restrictive bit.
    set_community_plugin_policy(&mut connection, OperationId::new(), true, now).unwrap();
    let root = get_installed_plugin(&connection, root.plugin_id).unwrap();
    let dependent = get_installed_plugin(&connection, dependent.plugin_id).unwrap();
    // Resolve the synthetic dispatch before ordinary enable; enabling does
    // not authorize any previously ambiguous external send.
    connection
        .execute("DELETE FROM plugin_invocations", [])
        .unwrap();
    let root = activate_plugin(&mut connection, &store, &root, now);
    let dependent = activate_plugin(&mut connection, &store, &dependent, now);
    connection
        .execute("UPDATE plugin_policy SET community_enabled = 0", [])
        .unwrap();
    drop(connection);

    let owner = crate::ProfileOwner::open(&profile.path).unwrap();
    let repository = owner.repository();
    for prior in [root, dependent] {
        let fenced = repository
            .get_installed_plugin(prior.plugin_id)
            .await
            .unwrap();
        assert!(!fenced.policy_eligible && !fenced.desired_enabled);
        assert_eq!(fenced.activation_epoch, prior.activation_epoch + 1);
    }
    let bundled = repository.get_installed_plugin(bundled_id).await.unwrap();
    assert!(bundled.is_bundled() && bundled.policy_eligible && bundled.desired_enabled);
}

#[test]
fn settings_and_kv_aggregate_failures_roll_back_without_partial_rows() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_050, 0);
    let plugin = install_fixture(&mut connection, &store, now);
    for index in 0..7 {
        set_plugin_setting(
            &mut connection,
            OperationId::new(),
            SetPluginSettingRequest {
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                key: PluginId::parse(format!("large-{index}")).unwrap(),
                value: SettingValue::Text("x".repeat(8_192)),
            },
            now,
        )
        .unwrap();
    }
    let revision_before_failure: i64 = connection
        .query_row(
            "SELECT global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        set_plugin_setting(
            &mut connection,
            OperationId::new(),
            SetPluginSettingRequest {
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                key: PluginId::parse("large-7").unwrap(),
                value: SettingValue::Text("x".repeat(8_192)),
            },
            now,
        )
        .unwrap_err(),
        RepositoryError::OperationTooLarge
    );
    assert_eq!(
        list_plugin_settings(&connection, plugin.plugin_id.clone())
            .unwrap()
            .len(),
        7
    );
    assert_eq!(
        connection
            .query_row::<i64, _, _>(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap(),
        revision_before_failure
    );

    let current = get_installed_plugin(&connection, plugin.plugin_id.clone()).unwrap();
    let storage_grant = current
        .manifest
        .permissions
        .iter()
        .find(|permission| permission.capability == Capability::Storage)
        .unwrap()
        .clone();
    replace_plugin_grants(
        &mut connection,
        OperationId::new(),
        ReplacePluginGrantsRequest::new(
            current.plugin_id.clone(),
            current.package_generation,
            &current.manifest.permissions,
            vec![storage_grant],
        )
        .unwrap(),
        now,
    )
    .unwrap();
    let current = get_installed_plugin(&connection, current.plugin_id).unwrap();
    let current = activate_plugin(&mut connection, &store, &current, now);
    let patch = PluginKvPatch {
        set: (0..33)
            .map(|index| (format!("key/{index:02}"), vec![index as u8; 65_536]))
            .collect(),
        delete: Vec::new(),
    };
    assert_eq!(
        patch_plugin_kv_for_test(
            &mut connection,
            current.plugin_id.clone(),
            current.package_generation,
            current.activation_epoch,
            patch,
            now,
        )
        .unwrap_err(),
        RepositoryError::OperationTooLarge
    );
    assert!(
        list_plugin_kv(&connection, current.plugin_id)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn operator_receipts_replay_exactly_and_reject_changed_requests() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_100, 0);
    let (bytes, authority, public_key) = package("receipt-plugin", "1.0.0");
    publish_bytes(&store, &bytes).unwrap();
    let trust_operation_id = OperationId::new();
    let trust_request = TrustPublisherRequest::new(public_key);
    trust_publisher(
        &mut connection,
        trust_operation_id,
        trust_request.clone(),
        now,
    )
    .unwrap();
    assert!(
        !trust_publisher(
            &mut connection,
            trust_operation_id,
            trust_request.clone(),
            now,
        )
        .unwrap()
        .newly_committed
    );
    assert_eq!(
        trust_publisher(
            &mut connection,
            trust_operation_id,
            TrustPublisherRequest {
                key_id: trust_request.key_id,
                public_key: [31; 32],
            },
            now,
        )
        .unwrap_err(),
        RepositoryError::IdempotencyMismatch
    );
    set_community_plugin_policy(&mut connection, OperationId::new(), true, now).unwrap();

    let operation_id = OperationId::new();
    let request = InstallPluginRequest {
        package: authority,
        source: PluginInstallSource::CommunityRegistry,
        replace_existing: false,
        allow_downgrade: false,
    };
    let first =
        install_plugin(&mut connection, &store, operation_id, request.clone(), now).unwrap();
    // Receipt matching precedes mutable package-store revalidation, so an exact
    // response-lost retry remains exact even if startup must later quarantine bytes.
    fs::write(
        store.package_path(request.package.package_sha256()),
        b"corrupt",
    )
    .unwrap();
    let replay =
        install_plugin(&mut connection, &store, operation_id, request.clone(), now).unwrap();
    let first = first.committed().unwrap();
    let replay = replay.committed().unwrap();
    assert!(first.newly_committed);
    assert!(!replay.newly_committed);
    assert_eq!(first, replay);

    let changed = InstallPluginRequest {
        allow_downgrade: true,
        ..request
    };
    assert_eq!(
        install_plugin(&mut connection, &store, operation_id, changed, now).unwrap_err(),
        RepositoryError::IdempotencyMismatch
    );
    let (revision, next_generation): (i64, i64) = connection
        .query_row(
            "SELECT app.global_revision, plugins.next_package_generation
                 FROM app_state app CROSS JOIN plugin_profile_state plugins
                 WHERE app.singleton = 1 AND plugins.singleton = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!((revision, next_generation), (3, 2));
}

#[test]
fn uninstall_reinstall_keeps_global_generation_monotonic_after_receipt_pruning() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_120, 0);
    let plugin = install_fixture(&mut connection, &store, now);
    let old_generation = plugin.package_generation;
    let old_grant = RevokePluginGrantsRequest {
        plugin_id: plugin.plugin_id.clone(),
        package_generation: old_generation,
        permission_hash: manifest_permission_hash(&plugin.manifest).unwrap(),
    };
    let uninstalled = uninstall_plugin(
        &mut connection,
        &store,
        OperationId::new(),
        plugin.plugin_id.clone(),
        now,
    )
    .unwrap();
    let uninstalled = uninstalled.committed().unwrap();
    assert_eq!(
        uninstalled.event.primary.as_ref(),
        Some(&ResourceRef::plugin(&plugin.plugin_id))
    );
    assert!(uninstalled.event.snapshot.is_none());

    let (bytes, authority, _) = package("test-plugin", "1.0.0");
    publish_bytes(&store, &bytes).unwrap();
    let reinstalled = install_plugin(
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
    assert!(reinstalled.committed().is_some());
    assert_eq!(
        connection
            .query_row::<i64, _, _>("SELECT COUNT(*) FROM plugins", [], |row| row.get(0))
            .unwrap(),
        1
    );
    let current = get_installed_plugin(&connection, plugin.plugin_id).unwrap();
    assert!(current.package_generation > old_generation);

    let later = now.checked_add((31 * 24).hours()).unwrap();
    set_community_plugin_policy(&mut connection, OperationId::new(), true, later).unwrap();
    let revision_before: i64 = connection
        .query_row(
            "SELECT global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        revoke_plugin_grants(&mut connection, OperationId::new(), old_grant, later,).unwrap_err(),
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
}

#[test]
fn replacement_rejects_incompatible_persisted_settings_without_allocation() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_121, 0);
    let plugin = install_fixture(&mut connection, &store, now);
    set_plugin_setting(
        &mut connection,
        OperationId::new(),
        SetPluginSettingRequest {
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            key: PluginId::parse("enabled").unwrap(),
            value: SettingValue::Boolean(true),
        },
        now,
    )
    .unwrap();

    let (candidate_bytes, _, _) = package("test-plugin", "1.1.0");
    let verified = junban_plugin_sdk::verify_package(&candidate_bytes).unwrap();
    let mut manifest = verified.manifest.clone();
    manifest.settings.clear();
    let key = SigningKey::from_bytes(&KEY_BYTES);
    let candidate_bytes = pack_package(&manifest, verified.component_bytes, &key).unwrap();
    let candidate = PluginPackageAuthority::inspect(&candidate_bytes).unwrap();
    publish_bytes(&store, &candidate_bytes).unwrap();
    let revision_before: i64 = connection
        .query_row(
            "SELECT global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        install_plugin(
            &mut connection,
            &store,
            OperationId::new(),
            InstallPluginRequest {
                package: candidate,
                source: PluginInstallSource::CommunityRegistry,
                replace_existing: true,
                allow_downgrade: false,
            },
            now,
        )
        .unwrap_err(),
        RepositoryError::Conflict
    );
    assert_eq!(
        get_installed_plugin(&connection, plugin.plugin_id.clone())
            .unwrap()
            .package_generation,
        plugin.package_generation
    );
    assert_eq!(
        list_plugin_settings(&connection, plugin.plugin_id)
            .unwrap()
            .len(),
        1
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
                "SELECT next_package_generation FROM plugin_profile_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap(),
        2
    );
}

#[test]
fn concurrent_installs_allocate_distinct_global_generations() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_122, 0);
    let (left_bytes, left, public_key) = package("concurrent-left", "1.0.0");
    let (right_bytes, right, _) = package("concurrent-right", "1.0.0");
    publish_bytes(&store, &left_bytes).unwrap();
    publish_bytes(&store, &right_bytes).unwrap();
    trust_publisher(
        &mut connection,
        OperationId::new(),
        TrustPublisherRequest::new(public_key),
        now,
    )
    .unwrap();
    set_community_plugin_policy(&mut connection, OperationId::new(), true, now).unwrap();
    drop(connection);
    let install = |connection: &mut Connection, package: PluginPackageAuthority| {
        let plugin_id = package.plugin_id().clone();
        install_plugin(
            connection,
            &store,
            OperationId::new(),
            InstallPluginRequest {
                package,
                source: PluginInstallSource::CommunityRegistry,
                replace_existing: false,
                allow_downgrade: false,
            },
            now,
        )
        .unwrap();
        get_installed_plugin(connection, plugin_id)
            .unwrap()
            .package_generation
    };
    let generations = profile.contend_at_commit(
        |writer| install(writer, left),
        |contender| install(contender, right),
    );
    assert_eq!(generations, (1, 2));
    let connection = profile.connection();
    assert_eq!(
        connection
            .query_row::<i64, _, _>(
                "SELECT next_package_generation FROM plugin_profile_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap(),
        3
    );
    crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
}

#[test]
fn enabled_plugin_ceiling_rejects_without_epoch_or_revision_change() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_124, 0);
    let (_, _, public_key) = package("signer-fixture", "1.0.0");
    trust_publisher(
        &mut connection,
        OperationId::new(),
        TrustPublisherRequest::new(public_key),
        now,
    )
    .unwrap();
    set_community_plugin_policy(&mut connection, OperationId::new(), true, now).unwrap();
    let mut plugin_ids = Vec::new();
    for index in 0..=PLUGINS_ENABLED_MAX {
        let plugin_id = format!("enabled-{index:02}");
        let (bytes, package, _) = package(&plugin_id, "1.0.0");
        publish_bytes(&store, &bytes).unwrap();
        install_plugin(
            &mut connection,
            &store,
            OperationId::new(),
            InstallPluginRequest {
                package,
                source: PluginInstallSource::CommunityRegistry,
                replace_existing: false,
                allow_downgrade: false,
            },
            now,
        )
        .unwrap();
        plugin_ids.push(PluginId::parse(plugin_id).unwrap());
    }
    for plugin_id in plugin_ids.iter().take(PLUGINS_ENABLED_MAX) {
        set_plugin_desired_enabled(
            &mut connection,
            &store,
            OperationId::new(),
            plugin_id.clone(),
            true,
            now,
        )
        .unwrap();
    }
    let revision_before: i64 = connection
        .query_row(
            "SELECT global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let blocked = plugin_ids.last().unwrap().clone();
    let epoch_before = get_installed_plugin(&connection, blocked.clone())
        .unwrap()
        .activation_epoch;
    assert_eq!(
        set_plugin_desired_enabled(
            &mut connection,
            &store,
            OperationId::new(),
            blocked.clone(),
            true,
            now,
        )
        .unwrap_err(),
        RepositoryError::OperationTooLarge
    );
    assert_eq!(
        get_installed_plugin(&connection, blocked)
            .unwrap()
            .activation_epoch,
        epoch_before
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
    crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
}

#[test]
fn replacement_requires_confirmation_and_rejects_signer_rotation() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_125, 0);
    let installed = install_fixture(&mut connection, &store, now);
    let rotated_key = [29_u8; 32];
    let (bytes, replacement, public_key) =
        package_with_key("test-plugin", "1.1.0", Vec::new(), &rotated_key);
    publish_bytes(&store, &bytes).unwrap();
    trust_publisher(
        &mut connection,
        OperationId::new(),
        TrustPublisherRequest::new(public_key),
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
    let request = InstallPluginRequest {
        package: replacement.clone(),
        source: PluginInstallSource::CommunityRegistry,
        replace_existing: false,
        allow_downgrade: false,
    };
    assert_eq!(
        install_plugin(
            &mut connection,
            &store,
            OperationId::new(),
            request.clone(),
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
        install_plugin(
            &mut connection,
            &store,
            OperationId::new(),
            InstallPluginRequest {
                replace_existing: true,
                ..request
            },
            now,
        )
        .unwrap_err(),
        RepositoryError::Conflict
    );
    let unchanged = get_installed_plugin(&connection, installed.plugin_id.clone()).unwrap();
    assert_eq!(unchanged.package_generation, installed.package_generation);
    assert_eq!(unchanged.publisher_key_id, installed.publisher_key_id);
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

    uninstall_plugin(
        &mut connection,
        &store,
        OperationId::new(),
        installed.plugin_id.clone(),
        now,
    )
    .unwrap();
    assert!(
        install_plugin(
            &mut connection,
            &store,
            OperationId::new(),
            InstallPluginRequest {
                package: replacement,
                source: PluginInstallSource::CommunityRegistry,
                replace_existing: false,
                allow_downgrade: false,
            },
            now,
        )
        .unwrap()
        .committed()
        .is_some()
    );
    let reinstalled = get_installed_plugin(&connection, installed.plugin_id).unwrap();
    assert_eq!(reinstalled.package_generation, 2);
    assert_eq!(reinstalled.publisher_key_id, signer_key_id(&public_key));
}

#[test]
fn dependency_replacement_rewrites_locks_and_blocks_incompatible_dependents() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_150, 0);
    let (base_bytes, base, public_key) = package("base-plugin", "1.0.0");
    let original_base_path = store.package_path(base.package_sha256());
    publish_bytes(&store, &base_bytes).unwrap();
    trust_publisher(
        &mut connection,
        OperationId::new(),
        TrustPublisherRequest::new(public_key),
        now,
    )
    .unwrap();
    set_community_plugin_policy(&mut connection, OperationId::new(), true, now).unwrap();
    let install =
        |connection: &mut Connection, authority: PluginPackageAuthority, replace_existing: bool| {
            install_plugin(
                connection,
                &store,
                OperationId::new(),
                InstallPluginRequest {
                    package: authority,
                    source: PluginInstallSource::CommunityRegistry,
                    replace_existing,
                    allow_downgrade: false,
                },
                now,
            )
            .unwrap()
        };
    assert!(install(&mut connection, base, false).committed().is_some());

    let (child_bytes, child, _) = package_with_dependencies(
        "child-plugin",
        "1.0.0",
        vec![Dependency {
            id: "base-plugin".to_owned(),
            requirement: "^1.0".to_owned(),
            services: Vec::new(),
        }],
    );
    publish_bytes(&store, &child_bytes).unwrap();
    assert!(install(&mut connection, child, false).committed().is_some());
    for plugin_id in ["base-plugin", "child-plugin"] {
        assert!(
            set_plugin_desired_enabled(
                &mut connection,
                &store,
                OperationId::new(),
                PluginId::parse(plugin_id).unwrap(),
                true,
                now,
            )
            .unwrap()
            .committed()
            .is_some()
        );
    }
    match set_plugin_desired_enabled(
        &mut connection,
        &store,
        OperationId::new(),
        PluginId::parse("base-plugin").unwrap(),
        false,
        now,
    )
    .unwrap()
    {
        PluginMutationOutcome::BlockedByDependents(ids) => {
            assert_eq!(ids, vec![PluginId::parse("child-plugin").unwrap()]);
        }
        other => panic!("unexpected disable outcome: {other:?}"),
    }
    let base_before_grant_revoke =
        get_installed_plugin(&connection, PluginId::parse("base-plugin").unwrap()).unwrap();
    let storage_grant = base_before_grant_revoke
        .manifest
        .permissions
        .iter()
        .find(|permission| permission.capability == Capability::Storage)
        .unwrap()
        .clone();
    replace_plugin_grants(
        &mut connection,
        OperationId::new(),
        ReplacePluginGrantsRequest::new(
            base_before_grant_revoke.plugin_id.clone(),
            base_before_grant_revoke.package_generation,
            &base_before_grant_revoke.manifest.permissions,
            vec![storage_grant],
        )
        .unwrap(),
        now,
    )
    .unwrap();
    let base_before_revoke =
        get_installed_plugin(&connection, PluginId::parse("base-plugin").unwrap()).unwrap();
    revoke_plugin_grants(
        &mut connection,
        OperationId::new(),
        RevokePluginGrantsRequest {
            plugin_id: base_before_revoke.plugin_id.clone(),
            package_generation: base_before_revoke.package_generation,
            permission_hash: manifest_permission_hash(&base_before_revoke.manifest).unwrap(),
        },
        now,
    )
    .unwrap();
    assert!(
        !get_installed_plugin(&connection, PluginId::parse("base-plugin").unwrap())
            .unwrap()
            .desired_enabled
    );
    assert!(
        !get_installed_plugin(&connection, PluginId::parse("child-plugin").unwrap())
            .unwrap()
            .desired_enabled
    );
    for plugin_id in ["base-plugin", "child-plugin"] {
        set_plugin_desired_enabled(
            &mut connection,
            &store,
            OperationId::new(),
            PluginId::parse(plugin_id).unwrap(),
            true,
            now,
        )
        .unwrap();
    }
    let base_before_replacement =
        get_installed_plugin(&connection, PluginId::parse("base-plugin").unwrap()).unwrap();
    let storage_grant = base_before_replacement
        .manifest
        .permissions
        .iter()
        .find(|permission| permission.capability == Capability::Storage)
        .unwrap()
        .clone();
    replace_plugin_grants(
        &mut connection,
        OperationId::new(),
        ReplacePluginGrantsRequest::new(
            base_before_replacement.plugin_id.clone(),
            base_before_replacement.package_generation,
            &base_before_replacement.manifest.permissions,
            vec![storage_grant],
        )
        .unwrap(),
        now,
    )
    .unwrap();
    let child_before =
        get_installed_plugin(&connection, PluginId::parse("child-plugin").unwrap()).unwrap();

    let (compatible_bytes, compatible, _) = package("base-plugin", "1.1.0");
    publish_bytes(&store, &compatible_bytes).unwrap();
    assert!(
        install(&mut connection, compatible, true)
            .committed()
            .is_some()
    );
    let base_after =
        get_installed_plugin(&connection, PluginId::parse("base-plugin").unwrap()).unwrap();
    let child_after =
        get_installed_plugin(&connection, PluginId::parse("child-plugin").unwrap()).unwrap();
    assert_eq!(base_after.package_generation, 3);
    assert!(!original_base_path.exists());
    assert_eq!(
        child_after.activation_epoch,
        child_before.activation_epoch + 1
    );
    assert!(child_after.desired_enabled);
    assert_eq!(child_after.runtime_state, PluginRuntimeState::Starting);
    assert!(!child_after.dependencies_satisfied);
    assert!(!base_after.desired_enabled);
    assert_eq!(base_after.runtime_state, PluginRuntimeState::Disabled);
    assert!(
        list_plugin_grants(&connection, base_after.plugin_id.clone())
            .unwrap()
            .is_empty()
    );
    let lock_generation: i64 = connection
        .query_row(
            "SELECT dependency_package_generation FROM plugin_dependency_locks
                 WHERE plugin_id = 'child-plugin' AND dependency_id = 'base-plugin'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(lock_generation, 3);
    assert!(
        set_plugin_desired_enabled(
            &mut connection,
            &store,
            OperationId::new(),
            PluginId::parse("base-plugin").unwrap(),
            true,
            now,
        )
        .unwrap()
        .committed()
        .is_some()
    );

    let (missing_bytes, missing, _) = package_with_dependencies(
        "base-plugin",
        "1.2.0",
        vec![Dependency {
            id: "missing-plugin".to_owned(),
            requirement: "^1.0".to_owned(),
            services: Vec::new(),
        }],
    );
    publish_bytes(&store, &missing_bytes).unwrap();
    assert!(matches!(
        install(&mut connection, missing, true),
        PluginMutationOutcome::GraphRejected(PluginGraphRejection::UnresolvedDependencies { .. })
    ));

    let revision_before: i64 = connection
        .query_row(
            "SELECT global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let (incompatible_bytes, incompatible, _) = package("base-plugin", "2.0.0");
    publish_bytes(&store, &incompatible_bytes).unwrap();
    match install(&mut connection, incompatible, true) {
        PluginMutationOutcome::BlockedByDependents(ids) => {
            assert_eq!(ids, vec![PluginId::parse("child-plugin").unwrap()])
        }
        other => panic!("unexpected replacement outcome: {other:?}"),
    }
    match uninstall_plugin(
        &mut connection,
        &store,
        OperationId::new(),
        PluginId::parse("base-plugin").unwrap(),
        now,
    )
    .unwrap()
    {
        PluginMutationOutcome::BlockedByDependents(ids) => {
            assert_eq!(ids, vec![PluginId::parse("child-plugin").unwrap()])
        }
        other => panic!("unexpected uninstall outcome: {other:?}"),
    }
    let revision_after: i64 = connection
        .query_row(
            "SELECT global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(revision_after, revision_before);

    let mut failed =
        get_installed_plugin(&connection, PluginId::parse("base-plugin").unwrap()).unwrap();
    failed = record_failure(
        &mut connection,
        &failed,
        PluginAttemptFailureCause::GuestTrap,
        now,
    )
    .unwrap();
    for _ in 0..2 {
        let failure_now = failed.next_retry_at.unwrap();
        failed = retry_due(&mut connection, &failed, failure_now).unwrap();
        failed = record_failure(
            &mut connection,
            &failed,
            PluginAttemptFailureCause::GuestTrap,
            failure_now,
        )
        .unwrap();
    }
    let suspended_dependent =
        get_installed_plugin(&connection, PluginId::parse("child-plugin").unwrap()).unwrap();
    assert!(!suspended_dependent.desired_enabled);
    assert_eq!(
        suspended_dependent.runtime_state,
        PluginRuntimeState::Suspended
    );
    assert_eq!(
        suspended_dependent.last_error_code.as_deref(),
        Some("dependency_failed")
    );
    crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
    assert_eq!(
        connection
            .query_row::<i64, _, _>(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap(),
        revision_after + 5
    );

    connection
        .execute(
            "UPDATE plugins SET desired_enabled = 1, runtime_state = 'active',
                    failure_count = 0, last_error_code = NULL
                 WHERE plugin_id = 'child-plugin'",
            [],
        )
        .unwrap();
    assert!(crate::plugin_validation::validate_plugin_authority(&connection).is_err());
    assert!(get_installed_plugin_profile(&connection).is_err());
    connection
        .execute(
            "UPDATE plugins SET desired_enabled = 0, runtime_state = 'suspended',
                    failure_count = 3, last_error_code = 'dependency_failed'
                 WHERE plugin_id = 'child-plugin'",
            [],
        )
        .unwrap();
    crate::plugin_validation::validate_plugin_authority(&connection).unwrap();

    let hostile_digest = "ff".repeat(32);
    connection
        .execute_batch("PRAGMA foreign_keys = OFF")
        .unwrap();
    connection
        .execute(
            "UPDATE plugin_dependency_locks SET dependency_package_sha256 = ?1
                 WHERE plugin_id = 'child-plugin' AND dependency_id = 'base-plugin'",
            [hostile_digest.as_str()],
        )
        .unwrap();
    connection
        .execute_batch("PRAGMA foreign_keys = ON")
        .unwrap();
    assert!(
        uninstall_plugin(
            &mut connection,
            &store,
            OperationId::new(),
            PluginId::parse("child-plugin").unwrap(),
            now,
        )
        .is_err()
    );
    assert_eq!(
        connection
            .query_row::<String, _, _>(
                "SELECT dependency_package_sha256 FROM plugin_dependency_locks
                     WHERE plugin_id = 'child-plugin' AND dependency_id = 'base-plugin'",
                [],
                |row| row.get(0),
            )
            .unwrap(),
        hostile_digest
    );
    connection
        .execute(
            "UPDATE plugin_dependency_locks SET dependency_package_sha256 = ?1
                 WHERE plugin_id = 'child-plugin' AND dependency_id = 'base-plugin'",
            [base_after.package_sha256.as_str()],
        )
        .unwrap();

    fs::write(store.package_path(&base_after.package_sha256), b"corrupt").unwrap();
    let reconciliation = reconcile_packages(&mut connection, &store, now).unwrap();
    assert_eq!(
        reconciliation.disabled,
        vec![
            PluginId::parse("base-plugin").unwrap(),
            PluginId::parse("child-plugin").unwrap(),
        ]
    );
    let invalid_base =
        get_installed_plugin(&connection, PluginId::parse("base-plugin").unwrap()).unwrap();
    let suspended_child =
        get_installed_plugin(&connection, PluginId::parse("child-plugin").unwrap()).unwrap();
    assert_eq!(
        invalid_base.runtime_state,
        PluginRuntimeState::ReverifyRequired
    );
    assert_eq!(
        invalid_base.last_error_code.as_deref(),
        Some("package_invalid")
    );
    assert_eq!(suspended_child.runtime_state, PluginRuntimeState::Suspended);
    assert_eq!(
        suspended_child.last_error_code.as_deref(),
        Some("dependency_failed")
    );
    assert!(!suspended_child.desired_enabled);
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
    crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
}

#[test]
fn resync_invocation_binds_identity_and_atomically_finalizes_kv_and_cursor() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_185, 0);
    let installed = install_fixture(&mut connection, &store, now);
    let granted = grant_capabilities(&mut connection, &installed, &[Capability::Storage], now);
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
    assert_eq!(plugin.runtime_state, PluginRuntimeState::Starting);
    let cursor = get_plugin_cursor(&connection, plugin.plugin_id.clone()).unwrap();
    connection
        .execute(
            "INSERT INTO plugin_kv(plugin_id, key, value, updated_at)
                 VALUES (?1, 'old-key', X'09', ?2)",
            params![plugin.plugin_id.as_str(), now.to_string()],
        )
        .unwrap();
    let head: i64 = connection
        .query_row(
            "SELECT global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        advance_cursor_for_test(
            &mut connection,
            AdvancePluginCursorRequest {
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                expected: PluginCursorPosition::from(&cursor),
                next: PluginCursorPosition {
                    event_epoch: cursor.event_epoch.clone(),
                    revision: head as u64,
                    resync_required: false,
                },
            },
            now,
        )
        .unwrap_err(),
        RepositoryError::Conflict
    );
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
    assert_eq!(session.snapshot_revision, head as u64);
    let reservation = ReservePluginInvocationRequest {
        operation_id,
        plugin_id: plugin.plugin_id.clone(),
        package_generation: plugin.package_generation,
        activation_epoch: plugin.activation_epoch,
        hook_kind: PluginHookKind::Resync,
        entry: PluginManifestEntry::Resync,
        request_sha256: plugin_resync_request_hash(&session),
        delivery_operation_id: OperationId::new(),
        resync_session: Some(session.clone()),
    };
    reserve_invocation_for_test(&mut connection, reservation.clone(), now).unwrap();
    let mut changed = reservation;
    changed.delivery_operation_id = OperationId::new();
    assert_eq!(
        reserve_invocation_for_test(&mut connection, changed, now).unwrap_err(),
        RepositoryError::IdempotencyMismatch
    );
    // A fixed-head resync may finalize after newer retained events arrive; catch-up
    // consumes that retained tail before live admission reopens.
    append_irrelevant_settings_event(&mut connection, now, "#112233");
    transition_invocation_for_test(
        &mut connection,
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
    let committed = commit_invocation_for_test(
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
            resync_kv: Some(PluginResyncKvCommit::Replace(vec![(
                "preserved".to_owned(),
                vec![1, 2, 3],
            )])),
            cursor: Some(AdvancePluginCursorRequest {
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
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
    assert!(committed.mutation.is_none());
    assert_eq!(committed.cursor.unwrap().revision, head as u64);
    assert!(
        connection
            .query_row::<i64, _, _>(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap()
            > head
    );
    let replaced_kv = list_plugin_kv(&connection, plugin.plugin_id).unwrap();
    assert_eq!(replaced_kv.len(), 1);
    assert_eq!(replaced_kv[0].key, "preserved");
    assert_eq!(list_plugin_invocations(&connection).unwrap().len(), 0);
    assert_eq!(
        connection
            .query_row::<i64, _, _>(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap(),
        head + 1
    );
}

#[tokio::test]
async fn normal_open_abandons_every_non_http_mode_and_preserves_only_http_ambiguity() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_190, 0);

    let installed =
        install_named_fixture(&mut connection, &store, "active-reserved", Vec::new(), now);
    let granted = grant_capabilities(&mut connection, &installed, &[Capability::Commands], now);
    let active_reserved = activate_plugin(&mut connection, &store, &granted, now);
    let active_reserved_operation = OperationId::new();
    reserve_authorized_plugin_invocation(
        &mut connection,
        authorized_reservation(
            &active_reserved,
            active_reserved_operation,
            PluginHookKind::InvokeCommand,
            PluginManifestEntry::Command {
                command_id: PluginId::parse("run").unwrap(),
            },
            PluginDeliveryMode::Active,
            Sha256Digest::of(b"active-reserved"),
            None,
        ),
        now,
    )
    .unwrap();

    let installed = install_named_fixture(&mut connection, &store, "active-http", Vec::new(), now);
    let granted = grant_capabilities(
        &mut connection,
        &installed,
        &[Capability::Commands, Capability::Http],
        now,
    );
    let active_http = activate_plugin(&mut connection, &store, &granted, now);
    let active_http_operation = OperationId::new();
    let active_http_reservation = authorized_reservation(
        &active_http,
        active_http_operation,
        PluginHookKind::InvokeCommand,
        PluginManifestEntry::Command {
            command_id: PluginId::parse("run").unwrap(),
        },
        PluginDeliveryMode::Active,
        Sha256Digest::of(b"active-http"),
        None,
    );
    reserve_authorized_plugin_invocation(&mut connection, active_http_reservation.clone(), now)
        .unwrap();
    transition_authorized_plugin_invocation(
        &mut connection,
        AuthorizedTransitionPluginInvocationRequest {
            request: TransitionPluginInvocationRequest {
                operation_id: active_http_operation,
                plugin_id: active_http.plugin_id.clone(),
                package_generation: active_http.package_generation,
                activation_epoch: active_http.activation_epoch,
                expected_state: PluginInvocationState::Reserved,
                next_state: PluginInvocationState::DispatchingHttp,
            },
            delivery: active_http_reservation.delivery,
        },
        now,
    )
    .unwrap();

    let installed = install_named_fixture(
        &mut connection,
        &store,
        "starting-catch-up",
        Vec::new(),
        now,
    );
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
    let starting_catch_up = get_installed_plugin(&connection, active.plugin_id).unwrap();
    task_ops::create_task(
        &mut connection,
        OperationId::new(),
        TaskId::new(),
        TaskDraft::new(TaskTitle::new("Restart catch-up").unwrap()),
        now,
    )
    .unwrap();
    let catch_up_operation = OperationId::new();
    let catch_up_reservation = authorized_retained_event_reservation(
        &connection,
        &starting_catch_up,
        catch_up_operation,
        PluginDeliveryMode::StartingCatchUp,
    );
    reserve_authorized_plugin_invocation(&mut connection, catch_up_reservation.clone(), now)
        .unwrap();
    transition_authorized_plugin_invocation(
        &mut connection,
        AuthorizedTransitionPluginInvocationRequest {
            request: TransitionPluginInvocationRequest {
                operation_id: catch_up_operation,
                plugin_id: starting_catch_up.plugin_id.clone(),
                package_generation: starting_catch_up.package_generation,
                activation_epoch: starting_catch_up.activation_epoch,
                expected_state: PluginInvocationState::Reserved,
                next_state: PluginInvocationState::EffectCommitting,
            },
            delivery: catch_up_reservation.delivery,
        },
        now,
    )
    .unwrap();

    let installed =
        install_named_fixture(&mut connection, &store, "starting-resync", Vec::new(), now);
    set_plugin_desired_enabled(
        &mut connection,
        &store,
        OperationId::new(),
        installed.plugin_id.clone(),
        true,
        now,
    )
    .unwrap();
    let starting_resync = get_installed_plugin(&connection, installed.plugin_id).unwrap();
    let resync_operation = OperationId::new();
    let session = open_plugin_resync_session(
        &mut connection,
        BeginPluginResyncRequest {
            operation_id: resync_operation,
            plugin_id: starting_resync.plugin_id.clone(),
            package_generation: starting_resync.package_generation,
            activation_epoch: starting_resync.activation_epoch,
        },
        now,
    )
    .unwrap();
    reserve_authorized_plugin_invocation(
        &mut connection,
        authorized_reservation(
            &starting_resync,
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
    assert_eq!(list_plugin_invocations(&connection).unwrap().len(), 4);
    drop(connection);
    drop(store);

    let owner = crate::ProfileOwner::open(profile.path.clone()).unwrap();
    let invocations = owner.repository().list_plugin_invocations().await.unwrap();
    assert_eq!(invocations.len(), 1);
    assert_eq!(invocations[0].operation_id, active_http_operation);
    assert_eq!(invocations[0].state, PluginInvocationState::AmbiguousHttp);
    assert_eq!(invocations[0].error_code.as_deref(), Some("http_ambiguous"));
}

#[test]
fn grant_revocation_fences_but_preserves_unresolved_http_ambiguity() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_193, 0);
    let installed = install_fixture(&mut connection, &store, now);
    let granted = grant_capabilities(
        &mut connection,
        &installed,
        &[Capability::Commands, Capability::Http],
        now,
    );
    let plugin = activate_plugin(&mut connection, &store, &granted, now);
    let operation_id = OperationId::new();
    reserve_invocation_for_test(
        &mut connection,
        ReservePluginInvocationRequest {
            operation_id,
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            hook_kind: PluginHookKind::InvokeCommand,
            entry: PluginManifestEntry::Command {
                command_id: PluginId::parse("run").unwrap(),
            },
            request_sha256: Sha256Digest::of(b"revoked-http"),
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
    let degraded = record_failure(
        &mut connection,
        &plugin,
        PluginAttemptFailureCause::InternalError,
        now,
    )
    .unwrap();
    let retry_at = degraded.next_retry_at.unwrap();
    revoke_plugin_grants(
        &mut connection,
        OperationId::new(),
        RevokePluginGrantsRequest {
            plugin_id: degraded.plugin_id.clone(),
            package_generation: degraded.package_generation,
            permission_hash: manifest_permission_hash(&degraded.manifest).unwrap(),
        },
        now,
    )
    .unwrap();
    let first_disabled = get_installed_plugin(&connection, degraded.plugin_id).unwrap();
    assert_eq!(first_disabled.runtime_state, PluginRuntimeState::Disabled);
    assert!(!first_disabled.desired_enabled);
    assert!(
        list_plugin_grants(&connection, first_disabled.plugin_id.clone())
            .unwrap()
            .is_empty()
    );
    revoke_plugin_grants(
        &mut connection,
        OperationId::new(),
        RevokePluginGrantsRequest {
            plugin_id: first_disabled.plugin_id.clone(),
            package_generation: first_disabled.package_generation,
            permission_hash: manifest_permission_hash(&first_disabled.manifest).unwrap(),
        },
        now,
    )
    .unwrap();
    let disabled = get_installed_plugin(&connection, first_disabled.plugin_id.clone()).unwrap();
    assert_eq!(
        disabled.activation_epoch,
        first_disabled.activation_epoch + 1
    );
    let ambiguous = load_invocation(&connection, operation_id).unwrap();
    assert_eq!(ambiguous.state, PluginInvocationState::AmbiguousHttp);
    assert_eq!(ambiguous.activation_epoch, disabled.activation_epoch);
    assert_eq!(
        transition_invocation_for_test(
            &mut connection,
            TransitionPluginInvocationRequest {
                operation_id,
                plugin_id: disabled.plugin_id.clone(),
                package_generation: disabled.package_generation,
                activation_epoch: disabled.activation_epoch,
                expected_state: PluginInvocationState::AmbiguousHttp,
                next_state: PluginInvocationState::DispatchingHttp,
            },
            retry_at,
        )
        .unwrap_err(),
        RepositoryError::Conflict
    );
    crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
    assert_eq!(
        load_invocation(&connection, operation_id).unwrap().state,
        PluginInvocationState::AmbiguousHttp
    );
}

#[test]
fn expired_http_ambiguity_suspends_instead_of_being_silently_pruned() {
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
    let reserve = |operation_id| ReservePluginInvocationRequest {
        operation_id,
        plugin_id: plugin.plugin_id.clone(),
        package_generation: plugin.package_generation,
        activation_epoch: plugin.activation_epoch,
        hook_kind: PluginHookKind::InvokeCommand,
        entry: PluginManifestEntry::Command {
            command_id: PluginId::parse("run").unwrap(),
        },
        request_sha256: Sha256Digest::of(b"http"),
        delivery_operation_id: OperationId::new(),
        resync_session: None,
    };
    let before = reserve_ambiguous(
        &mut connection,
        reserve(OperationId::new()),
        Timestamp::constant(1_800_000_192, 999_999_999),
    );
    let after_request = reserve(OperationId::new());
    let after_delivery = after_request.delivery_operation_id;
    let after = reserve_ambiguous(
        &mut connection,
        after_request,
        Timestamp::constant(1_800_000_193, 1),
    );
    let operation_id = OperationId::new();
    let at = Timestamp::constant(1_800_000_193, 0);
    reserve_invocation_for_test(&mut connection, reserve(operation_id), at).unwrap();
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
        at,
    )
    .unwrap();
    let revision_before: i64 = connection
        .query_row(
            "SELECT global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let later = at
        .checked_add((PLUGIN_INVOCATION_RETENTION_DAYS * 24).hours())
        .unwrap();
    let recorder = record_outer_commits(&mut connection);
    let result = reconcile_packages(&mut connection, &store, later).unwrap();
    assert_eq!(result.disabled, vec![plugin.plugin_id.clone()]);
    let suspended = get_installed_plugin(&connection, plugin.plugin_id).unwrap();
    assert_eq!(suspended.runtime_state, PluginRuntimeState::Suspended);
    assert!(!suspended.desired_enabled);
    assert_eq!(suspended.last_error_code.as_deref(), Some("http_ambiguous"));
    for expired in [before, operation_id] {
        assert_eq!(
            load_invocation(&connection, expired).unwrap_err(),
            RepositoryError::NotFound
        );
    }
    let retained = list_plugin_invocations(&connection).unwrap();
    assert_eq!(retained.len(), 1);
    assert_eq!(retained[0].operation_id, after);
    assert_eq!(retained[0].delivery_operation_id, after_delivery);
    assert_eq!(retained[0].state, PluginInvocationState::AmbiguousHttp);
    assert_eq!(retained[0].activation_epoch, suspended.activation_epoch);
    let revision_after: i64 = connection
        .query_row(
            "SELECT global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(revision_after, revision_before + 1);
    let event = load_exact_retained_event(&connection, revision_after as u64).unwrap();
    assert_eq!(event.event_type.as_str(), EventType::PLUGIN_HEALTH_CHANGED);
    let (subject, request): (String, String) = connection
        .query_row(
            "SELECT activity.subject_id, receipt.request_json
                 FROM activity
                 JOIN operation_receipts AS receipt ON receipt.operation_id = activity.operation_id
                 WHERE activity.operation_id = ?1",
            [event.operation_id.to_string()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(subject, suspended.plugin_id.as_str());
    assert!(valid_reconciliation_health_request(
        event.operation_id,
        &request,
        &event.affected.plugin_ids,
    ));
    assert!(
        reconcile_packages(&mut connection, &store, later)
            .unwrap()
            .disabled
            .is_empty()
    );
    assert_eq!(list_plugin_invocations(&connection).unwrap(), retained);
    assert_eq!(
        connection
            .query_row::<i64, _, _>(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap(),
        revision_after
    );
    assert_eq!(recorder.0.lock().unwrap().as_slice(), &[event]);
}

#[tokio::test]
async fn plugin_outer_reconciliation_notifies_after_a_dropped_worker_reply() {
    use std::{
        sync::mpsc,
        task::{Context, Waker},
        time::Duration,
    };

    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::now();
    let installed = install_fixture(&mut connection, &store, now);
    let granted = grant_capabilities(
        &mut connection,
        &installed,
        &[Capability::Commands, Capability::Http],
        now,
    );
    let active = activate_plugin(&mut connection, &store, &granted, now);
    reserve_ambiguous(
        &mut connection,
        ReservePluginInvocationRequest {
            operation_id: OperationId::new(),
            plugin_id: active.plugin_id.clone(),
            package_generation: active.package_generation,
            activation_epoch: active.activation_epoch,
            hook_kind: PluginHookKind::InvokeCommand,
            entry: PluginManifestEntry::Command {
                command_id: PluginId::parse("run").unwrap(),
            },
            request_sha256: Sha256Digest::of(b"outer reconciliation test"),
            delivery_operation_id: OperationId::new(),
            resync_session: None,
        },
        now,
    );
    let expected_revision = global_revision(&connection).unwrap() + 1;
    drop(connection);

    let owner = crate::ProfileOwner::open(&profile.path).unwrap();
    let repository = owner.repository();
    let recorder = Arc::new(CommitRecorder::default());
    let sink: Arc<dyn junban_app::EventSink> = recorder.clone();
    repository.subscribe_to_commits(Arc::downgrade(&sink));
    let (entered, blocked) = mpsc::channel();
    let (release, released) = mpsc::channel();
    let mut barrier = repository.block_worker(entered, released);
    let mut context = Context::from_waker(Waker::noop());
    assert!(barrier.as_mut().poll(&mut context).is_pending());
    blocked.recv_timeout(Duration::from_secs(5)).unwrap();

    let later = now
        .checked_add((PLUGIN_INVOCATION_RETENTION_DAYS * 24).hours())
        .unwrap();
    let mut abandoned = repository.reconcile_plugin_packages(later);
    assert!(abandoned.as_mut().poll(&mut context).is_pending());
    drop(abandoned);
    release.send(()).unwrap();
    barrier.await.unwrap();

    let event = repository
        .plugin_request(move |connection, _| {
            load_exact_retained_event(connection, expected_revision)
        })
        .await
        .unwrap();
    assert_eq!(event.event_type.as_str(), EventType::PLUGIN_HEALTH_CHANGED);
    assert_eq!(event.affected.plugin_ids.as_slice(), &[active.plugin_id]);
    assert!(
        repository
            .reconcile_plugin_packages(later)
            .await
            .unwrap()
            .disabled
            .is_empty()
    );
    assert_eq!(recorder.0.lock().unwrap().as_slice(), &[event]);
}

#[test]
fn concurrent_reservation_and_ambiguous_retry_share_one_active_gate() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_194, 0);
    let installed = install_fixture(&mut connection, &store, now);
    let granted = grant_capabilities(
        &mut connection,
        &installed,
        &[Capability::Commands, Capability::Http],
        now,
    );
    let plugin = activate_plugin(&mut connection, &store, &granted, now);
    drop(connection);

    let request = |operation_id| ReservePluginInvocationRequest {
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
    let winner = request(OperationId::new());
    let second = request(OperationId::new());
    let (reserved, rejected) = profile.contend_at_commit(
        |writer| reserve_invocation_for_test(writer, winner.clone(), now),
        |contender| reserve_invocation_for_test(contender, second, now),
    );
    assert!(matches!(
        reserved.unwrap(),
        junban_app::ReservedPluginInvocation::Reserved(_)
    ));
    assert_eq!(rejected.unwrap_err(), RepositoryError::Conflict);
    let mut connection = profile.connection();
    transition_invocation_for_test(
        &mut connection,
        TransitionPluginInvocationRequest {
            operation_id: winner.operation_id,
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
            operation_id: winner.operation_id,
            plugin_id: plugin.plugin_id.clone(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            expected_state: PluginInvocationState::DispatchingHttp,
            next_state: PluginInvocationState::AmbiguousHttp,
        },
        now,
    )
    .unwrap();
    let newcomer = request(OperationId::new());
    reserve_invocation_for_test(&mut connection, newcomer.clone(), now).unwrap();
    assert_eq!(
        transition_invocation_for_test(
            &mut connection,
            TransitionPluginInvocationRequest {
                operation_id: winner.operation_id,
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                expected_state: PluginInvocationState::AmbiguousHttp,
                next_state: PluginInvocationState::DispatchingHttp,
            },
            now,
        )
        .unwrap_err(),
        RepositoryError::Conflict
    );
    terminalize_invocation_for_test(
        &mut connection,
        newcomer.operation_id,
        plugin.plugin_id.clone(),
        plugin.package_generation,
        plugin.activation_epoch,
        now,
    )
    .unwrap();
    assert_eq!(
        transition_invocation_for_test(
            &mut connection,
            TransitionPluginInvocationRequest {
                operation_id: winner.operation_id,
                plugin_id: plugin.plugin_id,
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                expected_state: PluginInvocationState::AmbiguousHttp,
                next_state: PluginInvocationState::DispatchingHttp,
            },
            now,
        )
        .unwrap()
        .state,
        PluginInvocationState::DispatchingHttp
    );
}

#[tokio::test]
async fn triggerless_graph_fence_survives_replay_backup_restore_and_normal_open() {
    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_700_000_100, 0);
    let starting = install_named_fixture(&mut connection, &store, "aaa-starting", Vec::new(), now);
    let active = install_named_fixture(&mut connection, &store, "bbb-active", Vec::new(), now);
    set_plugin_desired_enabled(
        &mut connection,
        &store,
        OperationId::new(),
        starting.plugin_id.clone(),
        true,
        now,
    )
    .unwrap();
    let active = activate_plugin(&mut connection, &store, &active, now);
    connection
        .execute(
            "UPDATE plugins SET failure_count = 1, last_error_code = 'timeout'
                 WHERE plugin_id = ?1 AND runtime_state = 'starting'",
            [starting.plugin_id.as_str()],
        )
        .unwrap();
    let starting = get_installed_plugin(&connection, starting.plugin_id).unwrap();
    crate::plugin_validation::validate_plugin_authority(&connection).unwrap();

    let operation_id = OperationId::new();
    let host_session_id = OperationId::new().to_string();
    let request = PluginGraphFenceRequest {
        operation_id,
        host_session_id: host_session_id.clone(),
        entries: [&starting, &active]
            .into_iter()
            .map(|plugin| PluginGraphFenceEntry {
                plugin_id: plugin.plugin_id.clone(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                cause: PluginGraphFenceCause::SessionLost,
                disposition: PluginGraphFenceDisposition::LoadedSibling,
            })
            .collect(),
    };
    let revision_before: i64 = connection
        .query_row(
            "SELECT global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();

    let outcome = fence_plugin_graph(&mut connection, request.clone(), now).unwrap();
    assert!(outcome.mutation.newly_committed);
    assert_eq!(outcome.host_session_id, host_session_id);
    assert_eq!(outcome.results.len(), 2);
    assert_eq!(outcome.mutation.event.operation_id, operation_id);
    assert_eq!(
        outcome.mutation.event.event_type.as_str(),
        EventType::PLUGIN_HEALTH_CHANGED
    );
    assert_eq!(
        outcome.mutation.event.revision,
        (revision_before + 1) as u64
    );
    assert_eq!(
        outcome.mutation.event.affected.plugin_ids,
        outcome
            .results
            .iter()
            .map(|result| result.plugin_id.clone())
            .collect::<Vec<_>>()
    );
    assert!(outcome.results.iter().all(|result| {
        result.cause == PluginGraphFenceCause::SessionLost
            && result.disposition == PluginGraphFenceDisposition::LoadedSibling
            && result.new_activation_epoch == result.expected_activation_epoch + 1
    }));
    let starting_result = &outcome.results[0];
    assert_eq!(starting_result.plugin_id, starting.plugin_id);
    assert_eq!(
        starting_result.prior_runtime_state,
        PluginRuntimeState::Starting
    );
    assert_eq!(
        starting_result.target_runtime_state,
        PluginRuntimeState::Failed
    );
    assert_eq!(starting_result.failure_count, 2);
    assert!(starting_result.desired_enabled);
    let active_result = &outcome.results[1];
    assert_eq!(active_result.plugin_id, active.plugin_id);
    assert_eq!(
        active_result.prior_runtime_state,
        PluginRuntimeState::Active
    );
    assert_eq!(
        active_result.target_runtime_state,
        PluginRuntimeState::Degraded
    );
    assert_eq!(active_result.failure_count, 1);
    assert!(active_result.desired_enabled);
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
    assert_eq!(
        connection
            .query_row::<i64, _, _>(
                "SELECT COUNT(*) FROM events WHERE operation_id = ?1",
                [operation_id.to_string()],
                |row| row.get(0),
            )
            .unwrap(),
        1
    );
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
    for result in &outcome.results {
        let stored = get_installed_plugin(&connection, result.plugin_id.clone()).unwrap();
        assert_eq!(stored.activation_epoch, result.new_activation_epoch);
        assert_eq!(stored.runtime_state, result.target_runtime_state);
        assert_eq!(stored.failure_count, result.failure_count);
        assert_eq!(stored.desired_enabled, result.desired_enabled);
        assert_eq!(
            stored.last_error_code.as_deref(),
            Some(PluginGraphFenceCause::SessionLost.error_code())
        );
    }
    crate::plugin_validation::validate_plugin_authority(&connection).unwrap();

    let (canonical_request, canonical_response): (String, String) = connection
        .query_row(
            "SELECT request_json, response_json FROM operation_receipts
                 WHERE operation_id = ?1",
            [operation_id.to_string()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    let stored_request: PluginGraphFenceReceiptRequest =
        serde_json::from_str(&canonical_request).unwrap();
    let stored_response: PluginGraphFenceOutcome =
        serde_json::from_str(&canonical_response).unwrap();
    assert_eq!(canonical_json(&stored_request).unwrap(), canonical_request);
    assert_eq!(
        canonical_json(&stored_response).unwrap(),
        canonical_response
    );
    assert_eq!(stored_request.results, outcome.results);
    assert_eq!(stored_response.results, outcome.results);
    validate_plugin_graph_fence_receipt(operation_id, &canonical_request, &canonical_response)
        .unwrap();

    let replay = fence_plugin_graph(&mut connection, request.clone(), now).unwrap();
    assert_eq!(replay, outcome);
    assert!(!replay.mutation.newly_committed);
    let mut changed_request = request.clone();
    changed_request.host_session_id = OperationId::new().to_string();
    assert_eq!(
        fence_plugin_graph(&mut connection, changed_request, now).unwrap_err(),
        RepositoryError::IdempotencyMismatch
    );

    let mut skipped_request: PluginGraphFenceReceiptRequest =
        serde_json::from_str(&canonical_request).unwrap();
    let mut skipped_response: PluginGraphFenceOutcome =
        serde_json::from_str(&canonical_response).unwrap();
    skipped_request.results[1].cause = PluginGraphFenceCause::DependencyFailed;
    skipped_request.results[1].disposition = PluginGraphFenceDisposition::SkippedDependent;
    skipped_response.results[1].cause = PluginGraphFenceCause::DependencyFailed;
    skipped_response.results[1].disposition = PluginGraphFenceDisposition::SkippedDependent;
    let skipped_request = canonical_json(&skipped_request).unwrap();
    let skipped_response = canonical_json(&skipped_response).unwrap();
    assert!(
        validate_plugin_graph_fence_receipt(operation_id, &skipped_request, &skipped_response,)
            .is_err()
    );
    connection
        .execute(
            "UPDATE operation_receipts SET request_json = ?2, response_json = ?3
                 WHERE operation_id = ?1",
            params![operation_id.to_string(), skipped_request, skipped_response],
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

    let backup = crate::backup_ops::create_backup(&connection, &profile.path).unwrap();
    let candidate = crate::backup_ops::prepare_restore(&profile.path, backup).unwrap();
    let candidate_connection = Connection::open(candidate.path()).unwrap();
    crate::plugin_validation::validate_plugin_authority(&candidate_connection).unwrap();
    let candidate_receipt: (String, String) = candidate_connection
        .query_row(
            "SELECT request_json, response_json FROM operation_receipts
                 WHERE operation_id = ?1",
            [operation_id.to_string()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        candidate_receipt,
        (canonical_request.clone(), canonical_response.clone())
    );
    let candidate_backup =
        crate::backup_ops::create_backup(&candidate_connection, &profile.path).unwrap();
    drop(candidate_backup);
    drop(candidate_connection);
    crate::backup_ops::restore_backup(&mut connection, &profile.path, candidate).unwrap();
    crate::plugin_validation::validate_plugin_authority(&connection).unwrap();
    let restored_receipt: (String, String) = connection
        .query_row(
            "SELECT request_json, response_json FROM operation_receipts
                 WHERE operation_id = ?1",
            [operation_id.to_string()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        restored_receipt,
        (canonical_request.clone(), canonical_response.clone())
    );
    let restored_backup = crate::backup_ops::create_backup(&connection, &profile.path).unwrap();
    drop(restored_backup);
    let restored_replay = fence_plugin_graph(&mut connection, request.clone(), now).unwrap();
    assert_eq!(restored_replay, outcome);
    assert!(!restored_replay.mutation.newly_committed);

    drop(connection);
    drop(store);
    let owner = crate::ProfileOwner::open(profile.path.clone()).unwrap();
    let repository = owner.repository();
    let reopened_replay = repository.fence_plugin_graph(request, now).await.unwrap();
    assert_eq!(reopened_replay, outcome);
    assert!(!reopened_replay.mutation.newly_committed);
}

#[cfg(unix)]
#[tokio::test]
async fn startup_reverification_rotates_enabled_activation_without_constructing_runtime() {
    let profile = TestProfile::new();
    let now = Timestamp::constant(1_800_000_240, 0);
    let (bytes, authority, public_key) = package("restart-plugin", "1.0.0");
    let (epoch, revision) = {
        let owner = crate::ProfileOwner::open(profile.path.clone()).unwrap();
        let repo = owner.repository();
        repo.trust_publisher(
            OperationId::new(),
            TrustPublisherRequest::new(public_key),
            now,
        )
        .await
        .unwrap();
        repo.set_community_plugin_policy(OperationId::new(), true, now)
            .await
            .unwrap();
        repo.publish_plugin_package(stage_bytes(&bytes))
            .await
            .unwrap();
        repo.install_plugin(
            OperationId::new(),
            InstallPluginRequest {
                package: authority.clone(),
                source: PluginInstallSource::CommunityRegistry,
                replace_existing: false,
                allow_downgrade: false,
            },
            now,
        )
        .await
        .unwrap();
        repo.set_plugin_desired_enabled(
            OperationId::new(),
            authority.plugin_id().clone(),
            true,
            now,
        )
        .await
        .unwrap();
        let plugin = repo
            .get_installed_plugin(authority.plugin_id().clone())
            .await
            .unwrap();
        let revision = repo.get_sync_state().await.unwrap().revision;
        drop(repo);
        drop(owner);
        (plugin.activation_epoch, revision)
    };

    let owner = crate::ProfileOwner::open(profile.path.clone()).unwrap();
    let repo = owner.repository();
    let restarted = repo
        .get_installed_plugin(authority.plugin_id().clone())
        .await
        .unwrap();
    assert_eq!(restarted.activation_epoch, epoch + 1);
    assert!(restarted.desired_enabled);
    assert_eq!(restarted.runtime_state, PluginRuntimeState::Starting);
    assert_eq!(repo.get_sync_state().await.unwrap().revision, revision);
}

#[tokio::test]
async fn startup_missing_package_hierarchy_disables_without_recreating_it() {
    let profile = TestProfile::new();
    let now = Timestamp::constant(1_800_000_249, 0);
    let (plugin_id, revision) = {
        let mut connection = profile.connection();
        let store = PluginPackageStore::open(&profile.path).unwrap();
        let installed = install_fixture(&mut connection, &store, now);
        let revision = connection
            .query_row(
                "SELECT global_revision FROM app_state WHERE singleton = 1",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap();
        (installed.plugin_id, revision)
    };
    fs::remove_dir_all(profile.path.join("plugins")).unwrap();

    let owner = crate::ProfileOwner::open(profile.path.clone()).unwrap();
    let repo = owner.repository();
    let plugin = repo.get_installed_plugin(plugin_id).await.unwrap();
    assert!(!plugin.desired_enabled);
    assert_eq!(plugin.runtime_state, PluginRuntimeState::ReverifyRequired);
    assert_eq!(plugin.last_error_code.as_deref(), Some("package_invalid"));
    assert!(!profile.path.join("plugins").exists());
    assert_eq!(
        repo.get_sync_state().await.unwrap().revision,
        u64::try_from(revision).unwrap()
    );
}

#[tokio::test]
async fn worker_requires_private_package_publication_before_metadata() {
    let profile = TestProfile::new();
    let owner = crate::ProfileOwner::open(profile.path.clone()).unwrap();
    let repo = owner.repository();
    assert!(
        !profile.path.join("plugins").exists(),
        "an empty profile must not initialize plugin storage"
    );
    let now = Timestamp::constant(1_800_000_250, 0);
    let (bytes, authority, public_key) = package("worker-plugin", "1.0.0");
    repo.trust_publisher(
        OperationId::new(),
        TrustPublisherRequest::new(public_key),
        now,
    )
    .await
    .unwrap();
    repo.set_community_plugin_policy(OperationId::new(), true, now)
        .await
        .unwrap();
    let request = InstallPluginRequest {
        package: authority.clone(),
        source: PluginInstallSource::CommunityRegistry,
        replace_existing: false,
        allow_downgrade: false,
    };
    assert!(
        repo.install_plugin(OperationId::new(), request.clone(), now)
            .await
            .is_err()
    );
    assert_eq!(
        repo.get_installed_plugin_profile()
            .await
            .unwrap()
            .plugins
            .len(),
        0
    );
    assert_eq!(
        repo.publish_plugin_package(stage_bytes(&bytes))
            .await
            .unwrap(),
        authority
    );
    assert!(profile.path.join("plugins/packages/sha256").is_dir());
    assert!(
        repo.install_plugin(OperationId::new(), request, now)
            .await
            .unwrap()
            .committed()
            .is_some()
    );
    repo.create_backup().await.unwrap();
}

#[tokio::test]
async fn staged_package_admission_cleans_failure_success_and_oversize_paths() {
    let profile = TestProfile::new();
    let owner = crate::ProfileOwner::open(profile.path.clone()).unwrap();
    let repo = owner.repository();
    let now = Timestamp::constant(1_800_000_251, 0);
    let (bytes, authority, public_key) = package("admission-plugin", "1.0.0");
    let request = || InstallPluginRequest {
        package: authority.clone(),
        source: PluginInstallSource::CommunityRegistry,
        replace_existing: false,
        allow_downgrade: false,
    };

    let (entered_sender, entered_receiver) = std::sync::mpsc::channel();
    let (release_sender, release_receiver) = std::sync::mpsc::channel();
    let mut blocker = repo.block_worker(entered_sender, release_receiver);
    let waker = std::task::Waker::noop();
    let mut context = std::task::Context::from_waker(waker);
    assert!(matches!(
        blocker.as_mut().poll(&mut context),
        std::task::Poll::Pending
    ));
    entered_receiver.recv().unwrap();
    let cancelled_stage = stage_bytes(&bytes);
    let cancelled_path = cancelled_stage.path().to_path_buf();
    let admission = PluginPackageAdmission::inspect(cancelled_stage).unwrap();
    let mut cancelled =
        repo.install_plugin_admission(OperationId::new(), admission, request(), now);
    assert!(matches!(
        cancelled.as_mut().poll(&mut context),
        std::task::Poll::Pending
    ));
    drop(cancelled);
    release_sender.send(()).unwrap();
    blocker.await.unwrap();
    // This command is ordered after the cancelled admission and flushes it.
    repo.get_installed_plugin_profile().await.unwrap();
    assert!(!cancelled_path.exists());
    assert!(
        !profile
            .path
            .join("plugins/packages/sha256")
            .join(format!("{}.jbp", authority.package_sha256().as_str()))
            .exists()
    );

    let changed_stage = stage_bytes(&bytes);
    let changed_path = changed_stage.path().to_path_buf();
    let admission = PluginPackageAdmission::inspect(changed_stage).unwrap();
    let mut changed_bytes = bytes.clone();
    *changed_bytes.last_mut().unwrap() ^= 1;
    fs::write(&changed_path, changed_bytes).unwrap();
    assert!(
        repo.install_plugin_admission(OperationId::new(), admission, request(), now)
            .await
            .is_err()
    );
    assert!(!changed_path.exists());

    let rejected_stage = stage_bytes(&bytes);
    let rejected_path = rejected_stage.path().to_path_buf();
    let admission = PluginPackageAdmission::inspect(rejected_stage).unwrap();
    assert!(
        repo.install_plugin_admission(OperationId::new(), admission, request(), now)
            .await
            .is_err()
    );
    assert!(!rejected_path.exists());
    assert!(
        !profile
            .path
            .join("plugins/packages/sha256")
            .join(format!("{}.jbp", authority.package_sha256().as_str()))
            .exists()
    );

    repo.trust_publisher(
        OperationId::new(),
        TrustPublisherRequest::new(public_key),
        now,
    )
    .await
    .unwrap();
    repo.set_community_plugin_policy(OperationId::new(), true, now)
        .await
        .unwrap();
    let accepted_stage = stage_bytes(&bytes);
    let accepted_path = accepted_stage.path().to_path_buf();
    let admission = PluginPackageAdmission::inspect(accepted_stage).unwrap();
    let install_operation = OperationId::new();
    assert!(
        repo.install_plugin_admission(install_operation, admission, request(), now)
            .await
            .unwrap()
            .committed()
            .is_some()
    );
    assert!(!accepted_path.exists());
    let package_path = profile
        .path
        .join("plugins/packages/sha256")
        .join(format!("{}.jbp", authority.package_sha256().as_str()));
    assert!(package_path.exists());

    repo.uninstall_plugin(OperationId::new(), authority.plugin_id().clone(), now)
        .await
        .unwrap();
    assert!(!package_path.exists());
    let replay_stage = stage_bytes(&bytes);
    let replay_path = replay_stage.path().to_path_buf();
    let admission = PluginPackageAdmission::inspect(replay_stage).unwrap();
    let replay = repo
        .install_plugin_admission(install_operation, admission, request(), now)
        .await
        .unwrap();
    assert!(!replay.committed().unwrap().newly_committed);
    assert!(!replay_path.exists());
    assert!(!package_path.exists());
    assert!(
        repo.get_installed_plugin_profile()
            .await
            .unwrap()
            .plugins
            .is_empty()
    );

    let malformed = stage_bytes(b"not-a-package");
    let malformed_path = malformed.path().to_path_buf();
    assert!(PluginPackageAdmission::inspect(malformed).is_err());
    assert!(!malformed_path.exists());

    let oversize_path =
        std::env::temp_dir().join(format!("junban-plugin-oversize-{}", Uuid::now_v7()));
    let oversize = fs::File::create(&oversize_path).unwrap();
    oversize
        .set_len(junban_plugin_sdk::PACKAGE_BYTES_MAX as u64 + 1)
        .unwrap();
    drop(oversize);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&oversize_path, fs::Permissions::from_mode(0o600)).unwrap();
    }
    let oversize = StagedFile::new(
        oversize_path.clone(),
        junban_plugin_sdk::PACKAGE_BYTES_MAX as u64 + 1,
    );
    assert!(PluginPackageAdmission::inspect(oversize).is_err());
    assert!(!oversize_path.exists());
}

#[tokio::test]
async fn bounded_worker_queue_retains_only_metadata_for_concurrent_maximum_packages() {
    use std::task::Poll;

    let _memory_guard = PackageMemoryTestGuard::acquire();
    let profile = TestProfile::new();
    let owner = crate::ProfileOwner::open(profile.path.clone()).unwrap();
    let repo = owner.repository();
    let package_len = junban_plugin_sdk::PACKAGE_BYTES_MAX as u64;
    let (entered_sender, entered_receiver) = std::sync::mpsc::channel();
    let (release_sender, release_receiver) = std::sync::mpsc::channel();
    let mut blocker = repo.block_worker(entered_sender, release_receiver);
    let waker = std::task::Waker::noop();
    let mut context = std::task::Context::from_waker(waker);
    assert!(matches!(blocker.as_mut().poll(&mut context), Poll::Pending));
    entered_receiver.recv().unwrap();
    #[cfg(target_os = "linux")]
    let resident_before = resident_kib();

    let mut stage_paths = Vec::new();
    let mut queued = Vec::new();
    for _ in 0..crate::WORKER_QUEUE_CAPACITY {
        let stage = stage_sparse_package(package_len);
        stage_paths.push(stage.path().to_path_buf());
        let mut future = repo.publish_plugin_package(stage);
        assert!(matches!(future.as_mut().poll(&mut context), Poll::Pending));
        queued.push(future);
    }
    #[cfg(target_os = "linux")]
    assert!(resident_kib().saturating_sub(resident_before) < 64 * 1_024);

    let rejected = stage_sparse_package(package_len);
    let rejected_path = rejected.path().to_path_buf();
    let mut rejected_future = repo.publish_plugin_package(rejected);
    assert!(matches!(
        rejected_future.as_mut().poll(&mut context),
        Poll::Ready(Err(RepositoryError::Storage(message)))
            if message == "database worker queue is full"
    ));
    drop(rejected_future);
    assert!(!rejected_path.exists());

    queued.drain(..crate::WORKER_QUEUE_CAPACITY / 2);
    release_sender.send(()).unwrap();
    blocker.await.unwrap();
    for future in queued {
        assert!(matches!(future.await, Err(RepositoryError::Storage(_))));
    }
    assert!(stage_paths.iter().all(|path| !path.exists()));
}

#[test]
fn package_store_cleanup_removes_only_old_unreferenced_digest_objects() {
    use std::time::{Duration, SystemTime};

    let age_file = |path: &std::path::Path| {
        fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(7_200))
            .unwrap();
    };
    let profile = TestProfile::new();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let (bytes, authority, _) = package("orphan-plugin", "1.0.0");
    publish_bytes(&store, &bytes).unwrap();
    let path = store.package_path(authority.package_sha256());
    age_file(&path);
    let referenced = HashSet::from([authority.package_sha256().to_string()]);
    assert_eq!(store.cleanup_orphans(&referenced).unwrap().removed, 0);
    assert!(path.exists());
    assert_eq!(store.cleanup_orphans(&HashSet::new()).unwrap().removed, 1);
    assert!(!path.exists());

    let non_digest = path.parent().unwrap().join("not-a-package.jbp");
    fs::write(&non_digest, b"junk").unwrap();
    age_file(&non_digest);
    assert_eq!(store.cleanup_orphans(&HashSet::new()).unwrap().removed, 0);
    assert!(non_digest.exists());
}

#[tokio::test]
async fn concurrent_streamed_publication_is_bounded() {
    let _memory_guard = PackageMemoryTestGuard::acquire();
    let profile = TestProfile::new();
    let owner = crate::ProfileOwner::open(profile.path.clone()).unwrap();
    let repo = owner.repository();
    // Keep ordinary parallel workspace runs responsive. Optimized RSS evidence
    // opts in to two exact component-cap packages through the same path.
    let maximum_evidence = std::env::var_os("JUNBAN_ASSERT_PLUGIN_PACKAGE_RSS").is_some();
    let component_size = if maximum_evidence {
        junban_plugin_sdk::COMPONENT_BYTES_MAX
    } else {
        // The retained fixture may grow; this ordinary target must still leave
        // room for its encoded padding.
        256 * 1024
    };
    let component = component_with_size(component_size);
    let (_, base, _) = package("maximum-plugin", "1.0.0");
    let mut manifest = base.manifest().clone();
    manifest.component_sha256 = Sha256Digest::of(&component).to_string();
    let key = SigningKey::from_bytes(&KEY_BYTES);
    let bytes = pack_package(&manifest, &component, &key).unwrap();
    drop(component);
    let package_len = bytes.len() as u64;
    let first_stage = stage_bytes(&bytes);
    let second_stage = stage_bytes(&bytes);
    drop(bytes);
    #[cfg(target_os = "linux")]
    let (resident_before, resident_peak, monitoring, monitor) = {
        use std::sync::{
            Arc,
            atomic::{AtomicBool, AtomicU64, Ordering},
        };

        let resident_before = resident_kib();
        let resident_peak = Arc::new(AtomicU64::new(resident_before));
        let monitoring = Arc::new(AtomicBool::new(true));
        let monitor_peak = Arc::clone(&resident_peak);
        let monitor_running = Arc::clone(&monitoring);
        let monitor = std::thread::spawn(move || {
            while monitor_running.load(Ordering::Acquire) {
                monitor_peak.fetch_max(resident_kib(), Ordering::AcqRel);
                std::thread::yield_now();
            }
            monitor_peak.fetch_max(resident_kib(), Ordering::AcqRel);
        });
        (resident_before, resident_peak, monitoring, monitor)
    };
    let (first, second) = tokio::join!(
        repo.publish_plugin_package(first_stage),
        repo.publish_plugin_package(second_stage),
    );
    let authority = first.unwrap();
    assert_eq!(second.unwrap(), authority);
    #[cfg(target_os = "linux")]
    {
        use std::sync::atomic::Ordering;

        monitoring.store(false, Ordering::Release);
        monitor.join().unwrap();
        let resident_peak = resident_peak.load(Ordering::Acquire);
        let resident_delta = resident_peak.saturating_sub(resident_before);
        eprintln!(
            "concurrent package RSS: baseline={resident_before} KiB, peak={resident_peak} KiB, delta={resident_delta} KiB"
        );
        // Other storage tests share this process and can change global RSS.
        // The optimized exact-test evidence opts into the isolated bound.
        if maximum_evidence {
            assert!(
                resident_delta < 96 * 1_024,
                "concurrent streamed publication retained {resident_delta} KiB"
            );
        }
    }
    assert_eq!(authority.component_size(), component_size as u64);
    let path = PluginPackageStore::open(&profile.path)
        .unwrap()
        .package_path(authority.package_sha256());
    assert_eq!(fs::metadata(&path).unwrap().len(), package_len);
}

#[cfg(unix)]
#[test]
fn package_store_rejects_links_executables_and_corrupt_overwrites() {
    use std::os::unix::fs::{PermissionsExt, symlink};

    let profile = TestProfile::new();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let (bytes, authority, _) = package("file-plugin", "1.0.0");
    let destination = store.package_path(authority.package_sha256());
    let source = profile.path.join("source.jbp");
    fs::write(&source, &bytes).unwrap();
    fs::set_permissions(&source, fs::Permissions::from_mode(0o600)).unwrap();

    let source_link = profile.path.join("source-link.jbp");
    symlink(&source, &source_link).unwrap();
    assert!(matches!(
        store.publish(StagedFile::new(source_link.clone(), bytes.len() as u64)),
        Err(crate::PackageStoreError::UnsafePath)
    ));
    assert!(fs::symlink_metadata(&source_link).is_err());

    let source_hard_link = profile.path.join("source-hard-link.jbp");
    fs::hard_link(&source, &source_hard_link).unwrap();
    assert!(matches!(
        store.publish(StagedFile::new(
            source_hard_link.clone(),
            bytes.len() as u64
        )),
        Err(crate::PackageStoreError::UnsafePath)
    ));
    assert!(!source_hard_link.exists());

    let executable_source = profile.path.join("source-executable.jbp");
    fs::write(&executable_source, &bytes).unwrap();
    fs::set_permissions(&executable_source, fs::Permissions::from_mode(0o700)).unwrap();
    assert!(matches!(
        store.publish(StagedFile::new(
            executable_source.clone(),
            bytes.len() as u64
        )),
        Err(crate::PackageStoreError::UnsafePath)
    ));
    assert!(!executable_source.exists());

    symlink(&source, &destination).unwrap();
    assert!(matches!(
        publish_bytes(&store, &bytes),
        Err(crate::PackageStoreError::UnsafePath)
    ));
    fs::remove_file(&destination).unwrap();

    fs::hard_link(&source, &destination).unwrap();
    assert!(matches!(
        publish_bytes(&store, &bytes),
        Err(crate::PackageStoreError::UnsafePath)
    ));
    fs::remove_file(&destination).unwrap();

    fs::write(&destination, &bytes).unwrap();
    fs::set_permissions(&destination, fs::Permissions::from_mode(0o700)).unwrap();
    assert!(matches!(
        publish_bytes(&store, &bytes),
        Err(crate::PackageStoreError::UnsafePath)
    ));
    fs::remove_file(&destination).unwrap();

    fs::write(&destination, b"different bytes").unwrap();
    fs::set_permissions(&destination, fs::Permissions::from_mode(0o600)).unwrap();
    assert!(matches!(
        publish_bytes(&store, &bytes),
        Err(crate::PackageStoreError::AuthorityMismatch)
    ));
    assert_eq!(fs::read(&destination).unwrap(), b"different bytes");
}

#[test]
fn plugin_kv_keys_follow_the_shared_rule_in_patches_replacements_and_stored_rows() {
    let long = "k".repeat(129);
    let wide = "é".repeat(65);
    for key in [
        "",
        long.as_str(),
        wide.as_str(),
        "control\nkey",
        "bidi\u{2067}key",
    ] {
        let entry = || vec![(key.to_owned(), Vec::new())];
        let patch =
            |set: Vec<(String, Vec<u8>)>, delete: Vec<String>| PluginKvPatch { set, delete };
        assert_eq!(
            super::validate_kv_patch(&patch(entry(), Vec::new())),
            Err(RepositoryError::OperationTooLarge),
            "{key:?}"
        );
        assert_eq!(
            super::validate_kv_patch(&patch(Vec::new(), vec![key.to_owned()])),
            Err(RepositoryError::Conflict),
            "{key:?}"
        );
        assert_eq!(
            super::validate_kv_replacement(&entry()),
            Err(RepositoryError::OperationTooLarge),
            "{key:?}"
        );
    }
    let longest = "k".repeat(128);
    let widest = "é".repeat(64);
    assert!(super::validate_kv_replacement(&[(longest, Vec::new())]).is_ok());
    assert!(super::validate_kv_replacement(&[(widest, Vec::new())]).is_ok());

    let profile = TestProfile::new();
    let mut connection = profile.connection();
    let store = PluginPackageStore::open(&profile.path).unwrap();
    let now = Timestamp::constant(1_800_000_050, 0);
    let plugin = install_fixture(&mut connection, &store, now);
    connection
        .execute(
            "INSERT INTO plugin_kv(plugin_id, key, value, updated_at)
             VALUES (?1, 'control' || char(10) || 'key', X'', ?2)",
            params![plugin.plugin_id.as_str(), now.to_string()],
        )
        .unwrap();
    assert_eq!(
        list_plugin_kv(&connection, plugin.plugin_id),
        Err(RepositoryError::Storage("invalid plugin KV key".to_owned()))
    );
}
