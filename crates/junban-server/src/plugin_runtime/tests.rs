//! Deterministic, local-only supervisor fixtures and lifecycle regressions.

use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64},
    },
    time::Duration,
};

use junban_app::{
    AffectedIds, CommittedEvent, CommunityPluginPolicy, EventType, PluginDeliveryMode,
    PluginEventCursor, PluginInvocation, PluginInvocationState, PluginInvocationTerminalKind,
    PluginManifestEntry, ResourceRef, ResourceSnapshot, ResyncScope,
};
use junban_domain::{Task, TaskDraft, TaskId, TaskTitle};
use junban_plugin_sdk::{
    Capability, CommandDeclaration, DataKind, Dependency, EventKind, EventScope, HttpMethod,
    HttpOrigin, HttpScope, Permission, PermissionScope, Publisher, RuntimeManifest, RuntimeProfile,
    ServiceConsumeScope, ServiceDeclaration, ServiceField, ServiceReference, SurfaceDeclaration,
    SurfaceKind, SurfaceLocation, UnscopedPermission, WitAuthority, canonical_permission_hash,
    permission_set_hash,
    private_body_types::{self as wit, CommandCall, SurfaceAction},
    scope_hash,
};
use junban_storage::ProfileOwner;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use tokio::sync::Semaphore;

use crate::{BroadcastEventSink, reminder_wake::ReminderWakeHub};

struct DenyCallbacks;

impl PluginCallbackPort for DenyCallbacks {
    fn authority(
        &self,
        _plugin_id: PluginId,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<crate::plugin_callbacks::PluginLiveAuthority>
    {
        Box::pin(async { Err(PluginCallbackError::Unavailable) })
    }

    fn query_tasks(
        &self,
        _request: wit::TaskQuery,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<wit::TaskPage> {
        Box::pin(async { Err(PluginCallbackError::Unavailable) })
    }

    fn count_completed(
        &self,
        _window: Option<wit::CompletionWindow>,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<wit::CompletionSummary> {
        Box::pin(async { Err(PluginCallbackError::Unavailable) })
    }

    fn query_projects(
        &self,
        _request: wit::CatalogQuery,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<wit::ProjectPage> {
        Box::pin(async { Err(PluginCallbackError::Unavailable) })
    }

    fn query_tags(
        &self,
        _request: wit::CatalogQuery,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<wit::TagPage> {
        Box::pin(async { Err(PluginCallbackError::Unavailable) })
    }

    fn settings(
        &self,
        _plugin_id: PluginId,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<Vec<junban_app::PluginSetting>> {
        Box::pin(async { Err(PluginCallbackError::Unavailable) })
    }

    fn kv(
        &self,
        _plugin_id: PluginId,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<Vec<junban_app::PluginKvEntry>> {
        Box::pin(async { Err(PluginCallbackError::Unavailable) })
    }

    fn transition_invocation(
        &self,
        _request: AuthorizedTransitionPluginInvocationRequest,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<()> {
        Box::pin(async { Err(PluginCallbackError::Unavailable) })
    }
}

struct AmbiguousHttpTransport {
    calls: AtomicU64,
    entered: Arc<Semaphore>,
    release: Arc<Semaphore>,
    requests: Mutex<Vec<(HttpScope, wit::HttpRequest, String)>>,
}

impl AmbiguousHttpTransport {
    fn new(entered: Arc<Semaphore>, release: Arc<Semaphore>) -> Arc<Self> {
        Arc::new(Self {
            calls: AtomicU64::new(0),
            entered,
            release,
            requests: Mutex::new(Vec::new()),
        })
    }
}

impl crate::plugin_callbacks::PluginCallbackHttp for AmbiguousHttpTransport {
    fn send(
        &self,
        grant: HttpScope,
        request: wit::HttpRequest,
        delivery_id: String,
    ) -> std::pin::Pin<
        Box<
            dyn std::future::Future<Output = Result<wit::HttpResponse, wit::HttpError>>
                + Send
                + 'static,
        >,
    > {
        self.calls.fetch_add(1, Ordering::Relaxed);
        self.requests
            .lock()
            .unwrap()
            .push((grant, request, delivery_id));
        let entered = Arc::clone(&self.entered);
        let release = Arc::clone(&self.release);
        Box::pin(async move {
            entered.add_permits(1);
            release
                .acquire_owned()
                .await
                .map_err(|_| wit::HttpError {
                    code: wit::HttpErrorCode::ConnectFailed,
                    message: "fixture transport closed".to_owned(),
                    delivery: wit::DeliveryState::MayHaveBeenSent,
                    retryable: false,
                })?
                .forget();
            Err(wit::HttpError {
                code: wit::HttpErrorCode::Timeout,
                message: "fixture delivery remains unresolved".to_owned(),
                delivery: wit::DeliveryState::MayHaveBeenSent,
                retryable: false,
            })
        })
    }
}

struct BlockingSettingsCallbacks {
    service: Arc<MockService>,
    entered: Arc<Semaphore>,
    release: Arc<Semaphore>,
}

impl PluginCallbackPort for BlockingSettingsCallbacks {
    fn authority(
        &self,
        plugin_id: PluginId,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<crate::plugin_callbacks::PluginLiveAuthority>
    {
        let profile = self.service.lock().profile.clone();
        Box::pin(async move {
            let plugin = profile
                .plugins
                .iter()
                .find(|plugin| plugin.plugin_id == plugin_id)
                .cloned()
                .ok_or(PluginCallbackError::Unavailable)?;
            Ok(crate::plugin_callbacks::PluginLiveAuthority {
                grants: plugin.manifest.permissions.clone(),
                plugin,
                profile,
            })
        })
    }

    fn query_tasks(
        &self,
        _request: wit::TaskQuery,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<wit::TaskPage> {
        Box::pin(async { Err(PluginCallbackError::Unavailable) })
    }

    fn count_completed(
        &self,
        _window: Option<wit::CompletionWindow>,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<wit::CompletionSummary> {
        Box::pin(async { Err(PluginCallbackError::Unavailable) })
    }

    fn query_projects(
        &self,
        _request: wit::CatalogQuery,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<wit::ProjectPage> {
        Box::pin(async { Err(PluginCallbackError::Unavailable) })
    }

    fn query_tags(
        &self,
        _request: wit::CatalogQuery,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<wit::TagPage> {
        Box::pin(async { Err(PluginCallbackError::Unavailable) })
    }

    fn settings(
        &self,
        _plugin_id: PluginId,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<Vec<junban_app::PluginSetting>> {
        let entered = Arc::clone(&self.entered);
        let release = Arc::clone(&self.release);
        Box::pin(async move {
            entered.add_permits(1);
            release
                .acquire_owned()
                .await
                .map_err(|_| PluginCallbackError::Unavailable)?
                .forget();
            Ok(Vec::new())
        })
    }

    fn kv(
        &self,
        _plugin_id: PluginId,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<Vec<junban_app::PluginKvEntry>> {
        Box::pin(async { Err(PluginCallbackError::Unavailable) })
    }

    fn transition_invocation(
        &self,
        _request: AuthorizedTransitionPluginInvocationRequest,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<()> {
        Box::pin(async { Err(PluginCallbackError::Unavailable) })
    }
}

use super::*;
use crate::plugin_host_process::ProcessDeadlines;

#[cfg(unix)]
#[path = "route_contention_tests.rs"]
mod route_contention;

fn timestamp(raw: &str) -> Timestamp {
    raw.parse().expect("test timestamp")
}

const EVENT_EPOCH: &str = "70000000-0000-7000-8000-000000000001";

fn operation(index: u64) -> OperationId {
    OperationId::parse(&format!("00000000-0000-4000-8000-{index:012}")).expect("test operation")
}

fn session(index: u64) -> Uuid {
    Uuid::parse_str(&format!("00000000-0000-4000-9000-{index:012}")).expect("test session")
}

fn catch_up_event(revision: u64, event_type: &str) -> CommittedEvent {
    CommittedEvent {
        revision,
        operation_id: operation(500 + revision),
        event_type: EventType::new(event_type),
        occurred_at: timestamp("2026-01-01T00:00:00Z"),
        primary: None,
        snapshot: None,
        affected: AffectedIds::default(),
        resync: ResyncScope::NONE,
    }
}

fn represented_task_event(revision: u64) -> CommittedEvent {
    let task_id = TaskId::parse("70000000-0000-7000-8000-000000000010").expect("retained task id");
    let task = Task::new(
        task_id,
        TaskTitle::new("Retained task").expect("retained task title"),
        None,
        timestamp("2026-01-01T00:00:00Z"),
        revision,
    );
    let mut event = catch_up_event(revision, EventType::TASK_CREATED);
    event.primary = Some(ResourceRef::task(task_id));
    event.snapshot = Some(ResourceSnapshot::task(task));
    event.affected.task_ids = vec![task_id];
    event
}

fn active_cursor_only_event(revision: u64) -> CommittedEvent {
    let task_id = TaskId::parse("70000000-0000-7000-8000-000000000011").expect("moved task id");
    let mut event = catch_up_event(revision, EventType::TASK_MOVED);
    event.affected.task_ids = vec![task_id];
    event
}

fn manifest(id: &str, dependencies: Vec<Dependency>) -> RuntimeManifest {
    RuntimeManifest {
        schema_version: junban_plugin_sdk::MANIFEST_SCHEMA_VERSION,
        id: id.to_owned(),
        name: id.to_owned(),
        description: "fixture".to_owned(),
        version: "1.0.0".to_owned(),
        publisher: Publisher {
            id: "fixture-publisher".to_owned(),
            name: "Fixture Publisher".to_owned(),
            key_id: "1".repeat(64),
        },
        license: "MIT".to_owned(),
        junban_compatibility: "^0.1.0".to_owned(),
        wit: WitAuthority {
            package: "junban:plugin".to_owned(),
            world: "plugin".to_owned(),
            version: "0.1.0".to_owned(),
        },
        runtime_profile: RuntimeProfile::Typescript,
        component_sha256: String::new(),
        permissions: Vec::new(),
        dependencies,
        commands: vec![CommandDeclaration {
            id: "command".to_owned(),
            title: "Command".to_owned(),
            description: "fixture command".to_owned(),
            icon: None,
            inputs: Vec::new(),
        }],
        subscriptions: Vec::new(),
        surfaces: Vec::new(),
        settings: Vec::new(),
        services: Vec::new(),
    }
}

fn installed_plugin(
    id: &str,
    generation: u64,
    epoch: u64,
    state: PluginRuntimeState,
    dependencies: Vec<Dependency>,
) -> InstalledPlugin {
    let component = [u8::try_from(generation).unwrap_or(1)];
    let mut manifest = manifest(id, dependencies);
    manifest.component_sha256 = Sha256Digest::of(&component).to_string();
    manifest.permissions = vec![Permission {
        capability: Capability::Commands,
        scope: PermissionScope::Unscoped(UnscopedPermission {}),
    }];
    InstalledPlugin {
        plugin_id: PluginId::parse(id.to_owned()).expect("test plugin id"),
        manifest,
        version: "1.0.0".to_owned(),
        package_sha256: Sha256Digest::of(format!("package-{id}").as_bytes()),
        component_sha256: Sha256Digest::of(&component),
        publisher_key_id: Sha256Digest::parse("1".repeat(64)).expect("publisher digest"),
        package_generation: generation,
        activation_epoch: epoch,
        desired_enabled: true,
        runtime_state: state,
        granted_capabilities: vec![Capability::Commands],
        dependencies_satisfied: true,
        policy_eligible: true,
        failure_count: 0,
        last_error_code: None,
        next_retry_at: None,
        installed_at: timestamp("2026-01-01T00:00:00Z"),
        updated_at: timestamp("2026-01-01T00:00:00Z"),
    }
}

fn profile(plugins: Vec<InstalledPlugin>, activation_order: Vec<&str>) -> InstalledPluginProfile {
    InstalledPluginProfile {
        plugins,
        activation_order: activation_order
            .into_iter()
            .map(|id| PluginId::parse(id.to_owned()).expect("activation id"))
            .collect(),
        community_policy: CommunityPluginPolicy {
            community_registry_enabled: false,
            updated_at: timestamp("2026-01-01T00:00:00Z"),
        },
    }
}

fn chain_profile(count: usize, state: PluginRuntimeState) -> InstalledPluginProfile {
    let mut plugins = Vec::new();
    let mut order = Vec::new();
    for index in 0..count {
        let id = format!("plugin-{index:02}");
        let dependencies = (index > 0)
            .then(|| Dependency {
                id: format!("plugin-{:02}", index - 1),
                requirement: "^1.0.0".to_owned(),
                services: Vec::new(),
            })
            .into_iter()
            .collect();
        plugins.push(installed_plugin(
            &id,
            u64::try_from(index + 1).expect("generation"),
            10,
            state,
            dependencies,
        ));
        order.push(id);
    }
    InstalledPluginProfile {
        plugins,
        activation_order: order
            .into_iter()
            .map(|id| PluginId::parse(id).expect("activation id"))
            .collect(),
        community_policy: CommunityPluginPolicy {
            community_registry_enabled: false,
            updated_at: timestamp("2026-01-01T00:00:00Z"),
        },
    }
}

#[derive(Debug, Default)]
struct ServiceCounts {
    profile: usize,
    open_sources: usize,
    reconcile_packages: usize,
    due_retries: usize,
    activations: usize,
    reservations: usize,
    transitions: usize,
    completions: usize,
    failures: usize,
    retention_losses: usize,
    invalidating_events: usize,
    verified_skips: usize,
}

struct MockState {
    profile: InstalledPluginProfile,
    counts: ServiceCounts,
    opened_selections: Vec<Vec<PluginComponentSelection>>,
    activation_order: Vec<PluginId>,
    due_requests: Vec<DuePluginRetryRequest>,
    failure_requests: Vec<RecordPluginAttemptFailureRequest>,
    fence_requests: Vec<PluginGraphFenceRequest>,
    resync_required: BTreeSet<PluginId>,
    cursor_revision: u64,
    sync_revision: u64,
    catch_up_events: Vec<CommittedEvent>,
    retention_lost: bool,
    retention_modes: Vec<junban_app::PluginDeliveryMode>,
    invalidating_modes: Vec<junban_app::PluginDeliveryMode>,
    fail_activation: bool,
    fail_completion: bool,
    fail_fence: bool,
    source_counter: u64,
    reserve_gate: Option<Arc<Semaphore>>,
    source_gate: Option<(Arc<Semaphore>, Arc<Semaphore>)>,
    reap_pid_file: Option<PathBuf>,
    fence_saw_reaped: Vec<bool>,
}

struct MockService {
    root: PathBuf,
    state: Arc<Mutex<MockState>>,
    fence_events: Arc<Semaphore>,
    reservation_events: Arc<Semaphore>,
    completion_events: Arc<Semaphore>,
    failure_events: Arc<Semaphore>,
}

impl MockService {
    fn new(label: &str, profile: InstalledPluginProfile) -> Arc<Self> {
        let root = unique_root(&format!("service-{label}"));
        fs::create_dir_all(&root).expect("service root");
        Arc::new(Self {
            root,
            state: Arc::new(Mutex::new(MockState {
                profile,
                counts: ServiceCounts::default(),
                opened_selections: Vec::new(),
                activation_order: Vec::new(),
                due_requests: Vec::new(),
                failure_requests: Vec::new(),
                fence_requests: Vec::new(),
                resync_required: BTreeSet::new(),
                cursor_revision: 0,
                sync_revision: 0,
                catch_up_events: Vec::new(),
                retention_lost: false,
                retention_modes: Vec::new(),
                invalidating_modes: Vec::new(),
                fail_activation: false,
                fail_completion: false,
                fail_fence: false,
                source_counter: 0,
                reserve_gate: None,
                source_gate: None,
                reap_pid_file: None,
                fence_saw_reaped: Vec::new(),
            })),
            fence_events: Arc::new(Semaphore::new(0)),
            reservation_events: Arc::new(Semaphore::new(0)),
            completion_events: Arc::new(Semaphore::new(0)),
            failure_events: Arc::new(Semaphore::new(0)),
        })
    }

    fn update_profile(&self, profile: InstalledPluginProfile) {
        self.lock().profile = profile;
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, MockState> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn set_reserve_gate(&self, gate: Arc<Semaphore>) {
        self.lock().reserve_gate = Some(gate);
    }

    fn require_reap_before_fence(&self, pid_file: PathBuf) {
        self.lock().reap_pid_file = Some(pid_file);
    }

    async fn wait_fence(&self) {
        tokio::time::timeout(Duration::from_secs(3), self.fence_events.acquire())
            .await
            .expect("fence deadline")
            .expect("fence semaphore")
            .forget();
    }

    async fn wait_reservation(&self) {
        tokio::time::timeout(Duration::from_secs(3), self.reservation_events.acquire())
            .await
            .expect("reservation deadline")
            .expect("reservation semaphore")
            .forget();
    }

    async fn wait_completion(&self) {
        tokio::time::timeout(Duration::from_secs(3), self.completion_events.acquire())
            .await
            .expect("completion deadline")
            .expect("completion semaphore")
            .forget();
    }

    async fn wait_failure(&self) {
        tokio::time::timeout(Duration::from_secs(3), self.failure_events.acquire())
            .await
            .expect("failure deadline")
            .expect("failure semaphore")
            .forget();
    }

    fn open_fixture_sources(
        root: PathBuf,
        state: Arc<Mutex<MockState>>,
        selected: Vec<PluginComponentSelection>,
    ) -> Result<Vec<OpenedPluginComponentSource>, AppError> {
        let mut state = state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        state.counts.open_sources += 1;
        state.opened_selections.push(selected.clone());
        let plugins: BTreeMap<_, _> = state
            .profile
            .plugins
            .iter()
            .map(|plugin| (plugin.plugin_id.clone(), plugin.clone()))
            .collect();
        let mut opened = Vec::new();
        for selection in selected {
            let plugin = plugins
                .get(&selection.plugin_id)
                .ok_or(AppError::Conflict)?;
            if plugin.package_generation != selection.package_generation
                || plugin.activation_epoch != selection.activation_epoch
            {
                return Err(AppError::Conflict);
            }
            state.source_counter += 1;
            let path = root.join(format!("source-{}.bin", state.source_counter));
            let component = [u8::try_from(plugin.package_generation).unwrap_or(1)];
            fs::write(&path, [0_u8, component[0]]).map_err(|_| AppError::Storage)?;
            let file = File::open(path).map_err(|_| AppError::Storage)?;
            // This constructor models the already-verified AppService source port;
            // production supervisor code never calls it.
            let grants = plugin.manifest.permissions.clone();
            let permission_hash = canonical_permission_hash(&grants).expect("permission hash");
            let source = OpenedPluginComponentSource::from_verified_package_file(
                file,
                plugin.plugin_id.clone(),
                plugin.package_generation,
                plugin.activation_epoch,
                1,
                1,
                Sha256Digest::of(&component),
                plugin.manifest.runtime_profile,
                Sha256Digest::parse("2".repeat(64)).expect("fingerprint"),
                Sha256Digest::parse(permission_hash).expect("permission digest"),
                grants,
            )
            .map_err(|_| AppError::Storage)?;
            opened.push(source);
        }
        Ok(opened)
    }
}

impl Drop for MockService {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

impl RuntimeServicePort for MockService {
    fn profile(&self) -> ServiceFuture<InstalledPluginProfile> {
        let result = {
            let mut state = self.lock();
            state.counts.profile += 1;
            state.profile.clone()
        };
        Box::pin(async move { Ok(result) })
    }

    fn open_sources(
        &self,
        selected: Vec<PluginComponentSelection>,
    ) -> ServiceFuture<Vec<OpenedPluginComponentSource>> {
        let root = self.root.clone();
        let state = Arc::clone(&self.state);
        let gate = self.lock().source_gate.take();
        Box::pin(async move {
            if let Some((entered, release)) = gate {
                entered.add_permits(1);
                release.acquire().await.expect("source gate open").forget();
            }
            Self::open_fixture_sources(root, state, selected)
        })
    }

    fn reconcile_packages(&self, _now: Timestamp) -> ServiceFuture<PluginPackageReconciliation> {
        self.lock().counts.reconcile_packages += 1;
        Box::pin(async {
            Ok(PluginPackageReconciliation {
                checked: 0,
                disabled: Vec::new(),
                orphan_files_removed: 0,
                cleanup_truncated: false,
            })
        })
    }

    fn retry_due(
        &self,
        _operation_id: OperationId,
        request: DuePluginRetryRequest,
        _now: Timestamp,
    ) -> ServiceFuture<()> {
        let result = {
            let mut state = self.lock();
            state.counts.due_retries += 1;
            state.due_requests.push(request.clone());
            let plugin = state
                .profile
                .plugins
                .iter_mut()
                .find(|plugin| plugin.plugin_id == request.plugin_id);
            match plugin {
                Some(plugin)
                    if plugin.package_generation == request.package_generation
                        && plugin.activation_epoch == request.activation_epoch
                        && plugin.runtime_state == request.expected_runtime_state
                        && plugin.next_retry_at == Some(request.expected_next_retry_at) =>
                {
                    plugin.activation_epoch += 1;
                    plugin.runtime_state = PluginRuntimeState::Starting;
                    plugin.next_retry_at = None;
                    Ok(())
                }
                _ => Err(AppError::Conflict),
            }
        };
        Box::pin(async move { result })
    }

    fn complete_activation(
        &self,
        _operation_id: OperationId,
        request: CompletePluginActivationRequest,
        _now: Timestamp,
    ) -> ServiceFuture<()> {
        let result = {
            let mut state = self.lock();
            state.counts.activations += 1;
            if state.fail_activation {
                Err(AppError::Conflict)
            } else {
                let plugin = state.profile.plugins.iter_mut().find(|plugin| {
                    plugin.plugin_id == request.plugin_id
                        && plugin.package_generation == request.package_generation
                        && plugin.activation_epoch == request.activation_epoch
                        && plugin.runtime_state == PluginRuntimeState::Starting
                });
                match plugin {
                    Some(plugin) => {
                        plugin.runtime_state = PluginRuntimeState::Active;
                        state.activation_order.push(request.plugin_id);
                        Ok(())
                    }
                    None => Err(AppError::Conflict),
                }
            }
        };
        Box::pin(async move { result })
    }

    fn cursor(&self, plugin_id: PluginId) -> ServiceFuture<PluginEventCursor> {
        let (resync_required, revision) = {
            let state = self.lock();
            (
                state.resync_required.contains(&plugin_id),
                state.cursor_revision,
            )
        };
        Box::pin(async move {
            Ok(PluginEventCursor {
                plugin_id,
                event_epoch: EVENT_EPOCH.to_owned(),
                revision,
                resync_required,
                updated_at: timestamp("2026-01-01T00:00:00Z"),
            })
        })
    }

    fn events(&self, since: u64) -> ServiceFuture<junban_app::EventCatchUp> {
        let (retention_lost, events, latest_revision) = {
            let state = self.lock();
            (
                state.retention_lost,
                state
                    .catch_up_events
                    .iter()
                    .filter(|event| event.revision > since)
                    .cloned()
                    .collect(),
                state.sync_revision,
            )
        };
        Box::pin(async move {
            if retention_lost {
                Ok(junban_app::EventCatchUp::ResyncRequired { latest_revision })
            } else {
                Ok(junban_app::EventCatchUp::Page {
                    events,
                    has_more: false,
                    latest_revision,
                })
            }
        })
    }

    fn sync_state(&self) -> ServiceFuture<junban_app::SyncState> {
        let revision = self.lock().sync_revision;
        Box::pin(async move {
            Ok(junban_app::SyncState {
                event_epoch: EVENT_EPOCH.to_owned(),
                revision,
            })
        })
    }

    fn verified_skip(
        &self,
        request: junban_app::VerifiedPluginCursorSkipRequest,
        now: Timestamp,
    ) -> ServiceFuture<PluginEventCursor> {
        {
            let mut state = self.lock();
            state.cursor_revision = request.next_cursor.revision;
            state.counts.verified_skips += 1;
        }
        Box::pin(async move {
            Ok(PluginEventCursor {
                plugin_id: request.authority.plugin_id,
                event_epoch: request.next_cursor.event_epoch,
                revision: request.next_cursor.revision,
                resync_required: false,
                updated_at: now,
            })
        })
    }

    fn mark_retention_loss(
        &self,
        request: junban_app::MarkPluginRetentionLossRequest,
        now: Timestamp,
    ) -> ServiceFuture<PluginEventCursor> {
        let plugin_id = request.authority.plugin_id.clone();
        {
            let mut state = self.lock();
            state.counts.retention_losses += 1;
            state.retention_modes.push(request.authority.mode);
            state.retention_lost = false;
            state.resync_required.insert(plugin_id.clone());
            if let Some(plugin) = state
                .profile
                .plugins
                .iter_mut()
                .find(|plugin| plugin.plugin_id == plugin_id)
            {
                plugin.activation_epoch += 1;
                plugin.runtime_state = PluginRuntimeState::Starting;
            }
        }
        Box::pin(async move {
            Ok(PluginEventCursor {
                plugin_id,
                event_epoch: request.expected_cursor.event_epoch,
                revision: request.expected_cursor.revision,
                resync_required: true,
                updated_at: now,
            })
        })
    }

    fn mark_invalidating_event(
        &self,
        request: junban_app::MarkPluginInvalidatingEventRequest,
        now: Timestamp,
    ) -> ServiceFuture<PluginEventCursor> {
        let plugin_id = request.authority.plugin_id.clone();
        {
            let mut state = self.lock();
            state.counts.invalidating_events += 1;
            state.invalidating_modes.push(request.authority.mode);
            state.resync_required.insert(plugin_id.clone());
            if let Some(plugin) = state
                .profile
                .plugins
                .iter_mut()
                .find(|plugin| plugin.plugin_id == plugin_id)
            {
                plugin.activation_epoch += 1;
                plugin.runtime_state = PluginRuntimeState::Starting;
            }
        }
        Box::pin(async move {
            Ok(PluginEventCursor {
                plugin_id,
                event_epoch: request.expected_cursor.event_epoch,
                revision: request.expected_cursor.revision,
                resync_required: true,
                updated_at: now,
            })
        })
    }

    fn reserve_invocation(
        &self,
        request: AuthorizedReservePluginInvocationRequest,
        now: Timestamp,
    ) -> ServiceFuture<ReservedPluginInvocation> {
        let gate = {
            let mut state = self.lock();
            state.counts.reservations += 1;
            state.reserve_gate.clone()
        };
        self.reservation_events.add_permits(1);
        Box::pin(async move {
            if let Some(gate) = gate {
                gate.acquire()
                    .await
                    .map_err(|_| AppError::Storage)?
                    .forget();
            }
            let request = request.request;
            Ok(ReservedPluginInvocation::Reserved(PluginInvocation {
                operation_id: request.operation_id,
                plugin_id: request.plugin_id,
                package_generation: request.package_generation,
                activation_epoch: request.activation_epoch,
                hook_kind: request.hook_kind,
                entry: request.entry,
                request_sha256: request.request_sha256,
                delivery_operation_id: request.delivery_operation_id,
                state: PluginInvocationState::Reserved,
                error_code: None,
                created_at: now,
                updated_at: now,
                retain_until: now,
            }))
        })
    }

    fn complete_invocation(
        &self,
        request: junban_app::CompletePluginInvocationRequest,
        _now: Timestamp,
    ) -> ServiceFuture<CommittedPluginInvocation> {
        let outcome = request.outcome;
        let fail = {
            let mut state = self.lock();
            state.counts.completions += 1;
            state.fail_completion
        };
        let completion_events = Arc::clone(&self.completion_events);
        Box::pin(async move {
            let result = if fail {
                Err(AppError::Conflict)
            } else {
                Ok(CommittedPluginInvocation {
                    outcome,
                    terminal_kind: PluginInvocationTerminalKind::ReadOnly,
                    mutation: None,
                    cursor: None,
                    rejection: None,
                    replayed: false,
                })
            };
            completion_events.add_permits(1);
            result
        })
    }

    fn commit_invocation(
        &self,
        request: AuthorizedCommitPluginInvocationRequest,
        _now: Timestamp,
    ) -> ServiceFuture<CommittedPluginInvocation> {
        let outcome = request.request.outcome;
        let cursor = request.request.cursor.map(|cursor| PluginEventCursor {
            plugin_id: cursor.plugin_id,
            event_epoch: cursor.next.event_epoch,
            revision: cursor.next.revision,
            resync_required: cursor.next.resync_required,
            updated_at: timestamp("2026-01-01T00:00:00Z"),
        });
        let fail = {
            let mut state = self.lock();
            state.counts.completions += 1;
            if let Some(cursor) = &cursor {
                state.cursor_revision = cursor.revision;
            }
            state.fail_completion
        };
        let completion_events = Arc::clone(&self.completion_events);
        Box::pin(async move {
            let result = if fail {
                Err(AppError::Conflict)
            } else {
                Ok(CommittedPluginInvocation {
                    outcome,
                    terminal_kind: PluginInvocationTerminalKind::ReadOnly,
                    mutation: None,
                    cursor,
                    rejection: None,
                    replayed: false,
                })
            };
            completion_events.add_permits(1);
            result
        })
    }

    fn transition_invocation(
        &self,
        request: AuthorizedTransitionPluginInvocationRequest,
        now: Timestamp,
    ) -> ServiceFuture<PluginInvocation> {
        self.lock().counts.transitions += 1;
        let request = request.request;
        Box::pin(async move {
            Ok(PluginInvocation {
                operation_id: request.operation_id,
                plugin_id: request.plugin_id,
                package_generation: request.package_generation,
                activation_epoch: request.activation_epoch,
                hook_kind: PluginHookKind::InvokeCommand,
                entry: PluginManifestEntry::Command {
                    command_id: PluginId::parse("command").expect("command id"),
                },
                request_sha256: Sha256Digest::of(b"request"),
                delivery_operation_id: OperationId::new(),
                state: request.next_state,
                error_code: None,
                created_at: now,
                updated_at: now,
                retain_until: now,
            })
        })
    }

    fn record_failure(
        &self,
        _operation_id: OperationId,
        request: RecordPluginAttemptFailureRequest,
        _now: Timestamp,
    ) -> ServiceFuture<()> {
        let state = Arc::clone(&self.state);
        let failure_events = Arc::clone(&self.failure_events);
        Box::pin(async move {
            {
                let mut state = state
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                state.counts.failures += 1;
                state.failure_requests.push(request.clone());
                if let Some(plugin) = state
                    .profile
                    .plugins
                    .iter_mut()
                    .find(|plugin| plugin.plugin_id == request.plugin_id)
                {
                    plugin.runtime_state = PluginRuntimeState::Degraded;
                    plugin.failure_count += 1;
                }
            }
            failure_events.add_permits(1);
            Ok(())
        })
    }

    fn fence_graph(&self, request: PluginGraphFenceRequest, _now: Timestamp) -> ServiceFuture<()> {
        let reaped = self.lock().reap_pid_file.clone().map(|path| {
            read_pids(&path)
                .last()
                .is_some_and(|pid| process_is_absent(*pid))
        });
        let result = {
            let mut state = self.lock();
            if let Some(reaped) = reaped {
                state.fence_saw_reaped.push(reaped);
            }
            state.fence_requests.push(request.clone());
            if state.fail_fence {
                Err(AppError::Conflict)
            } else {
                for entry in &request.entries {
                    let Some(plugin) = state
                        .profile
                        .plugins
                        .iter_mut()
                        .find(|plugin| plugin.plugin_id == entry.plugin_id)
                    else {
                        return Box::pin(async { Err(AppError::Conflict) });
                    };
                    if plugin.package_generation != entry.package_generation
                        || plugin.activation_epoch != entry.activation_epoch
                        || !plugin.desired_enabled
                        || !matches!(
                            plugin.runtime_state,
                            PluginRuntimeState::Starting | PluginRuntimeState::Active
                        )
                    {
                        return Box::pin(async { Err(AppError::Conflict) });
                    }
                    plugin.activation_epoch += 1;
                    plugin.runtime_state = PluginRuntimeState::Degraded;
                    plugin.failure_count += 1;
                }
                Ok(())
            }
        };
        self.fence_events.add_permits(1);
        Box::pin(async move { result })
    }
}

impl PluginCallbackPort for MockService {
    fn authority(
        &self,
        plugin_id: PluginId,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<crate::plugin_callbacks::PluginLiveAuthority>
    {
        let result = {
            let state = self.lock();
            state
                .profile
                .plugins
                .iter()
                .find(|plugin| plugin.plugin_id == plugin_id)
                .cloned()
                .map(|plugin| crate::plugin_callbacks::PluginLiveAuthority {
                    grants: plugin.manifest.permissions.clone(),
                    plugin,
                    profile: state.profile.clone(),
                })
                .ok_or(PluginCallbackError::StaleAuthority)
        };
        Box::pin(async move { result })
    }

    fn query_tasks(
        &self,
        _request: wit::TaskQuery,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<wit::TaskPage> {
        Box::pin(async { Err(PluginCallbackError::Unavailable) })
    }

    fn count_completed(
        &self,
        _window: Option<wit::CompletionWindow>,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<wit::CompletionSummary> {
        Box::pin(async { Err(PluginCallbackError::Unavailable) })
    }

    fn query_projects(
        &self,
        _request: wit::CatalogQuery,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<wit::ProjectPage> {
        Box::pin(async { Err(PluginCallbackError::Unavailable) })
    }

    fn query_tags(
        &self,
        _request: wit::CatalogQuery,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<wit::TagPage> {
        Box::pin(async { Err(PluginCallbackError::Unavailable) })
    }

    fn settings(
        &self,
        _plugin_id: PluginId,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<Vec<junban_app::PluginSetting>> {
        Box::pin(async { Ok(Vec::new()) })
    }

    fn kv(
        &self,
        _plugin_id: PluginId,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<Vec<junban_app::PluginKvEntry>> {
        Box::pin(async { Ok(Vec::new()) })
    }

    fn transition_invocation(
        &self,
        _request: AuthorizedTransitionPluginInvocationRequest,
    ) -> crate::plugin_callbacks::PluginCallbackFuture<()> {
        Box::pin(async { Ok(()) })
    }
}

impl PluginResyncPort for MockService {
    fn begin(
        &self,
        plugin_id: PluginId,
        package_generation: u64,
        activation_epoch: u64,
        operation_id: OperationId,
    ) -> resync::PluginResyncFuture<junban_app::PluginResyncSession> {
        Box::pin(async move {
            Ok(junban_app::PluginResyncSession {
                operation_id,
                plugin_id,
                package_generation,
                activation_epoch,
                expected_cursor: junban_app::PluginCursorPosition {
                    event_epoch: EVENT_EPOCH.to_owned(),
                    revision: 0,
                    resync_required: true,
                },
                snapshot_event_epoch: EVENT_EPOCH.to_owned(),
                snapshot_revision: 1,
            })
        })
    }

    fn page(
        &self,
        request: junban_app::PluginResyncPageRequest,
    ) -> resync::PluginResyncFuture<junban_app::PluginResyncPage> {
        Box::pin(async move {
            Ok(junban_app::PluginResyncPage {
                operation_id: request.session.operation_id,
                kind: request.kind,
                items: Vec::new(),
                next_after_id: request.after_id,
                exhausted: true,
                material_bytes: 0,
            })
        })
    }

    fn finalize(
        &self,
        request: junban_app::FinalizePluginResyncRequest,
    ) -> resync::PluginResyncFuture<junban_app::FinalizePluginResyncOutcome> {
        let now = Timestamp::now();
        {
            let mut state = self.lock();
            state.resync_required.remove(&request.session.plugin_id);
            state.cursor_revision = request.session.snapshot_revision;
            state.sync_revision = request.session.snapshot_revision;
        }
        Box::pin(async move {
            Ok(junban_app::FinalizePluginResyncOutcome::Committed(
                PluginEventCursor {
                    plugin_id: request.session.plugin_id,
                    event_epoch: request.session.snapshot_event_epoch,
                    revision: request.session.snapshot_revision,
                    resync_required: false,
                    updated_at: now,
                },
            ))
        })
    }
}

type SqliteRuntimeHook = Box<dyn Fn() + Send + Sync>;

struct SqliteRuntimeService {
    service: AppService,
    source_root: PathBuf,
    source_counter: Arc<AtomicU64>,
    completion_gate: Arc<Semaphore>,
    completion_started: Arc<Semaphore>,
    completion_committed: Arc<Semaphore>,
    failure_started: Arc<Semaphore>,
    failure_committed: Arc<Semaphore>,
    fence_committed: Arc<Semaphore>,
    durable_order: Arc<Mutex<Vec<&'static str>>>,
    fence_requests: Arc<Mutex<Vec<PluginGraphFenceRequest>>>,
    before_invalidating: Mutex<Option<SqliteRuntimeHook>>,
    before_resync_finalize: Mutex<Option<SqliteRuntimeHook>>,
}

impl SqliteRuntimeService {
    fn new(service: AppService, source_root: PathBuf) -> Arc<Self> {
        fs::create_dir_all(&source_root).expect("SQLite source fixture root");
        Arc::new(Self {
            service,
            source_root,
            source_counter: Arc::new(AtomicU64::new(0)),
            completion_gate: Arc::new(Semaphore::new(0)),
            completion_started: Arc::new(Semaphore::new(0)),
            completion_committed: Arc::new(Semaphore::new(0)),
            failure_started: Arc::new(Semaphore::new(0)),
            failure_committed: Arc::new(Semaphore::new(0)),
            fence_committed: Arc::new(Semaphore::new(0)),
            durable_order: Arc::new(Mutex::new(Vec::new())),
            fence_requests: Arc::new(Mutex::new(Vec::new())),
            before_invalidating: Mutex::new(None),
            before_resync_finalize: Mutex::new(None),
        })
    }

    fn set_before_invalidating(&self, hook: SqliteRuntimeHook) {
        *self.before_invalidating.lock().unwrap() = Some(hook);
    }

    fn set_before_resync_finalize(&self, hook: SqliteRuntimeHook) {
        *self.before_resync_finalize.lock().unwrap() = Some(hook);
    }

    async fn wait(semaphore: &Semaphore, label: &str) {
        tokio::time::timeout(Duration::from_secs(3), semaphore.acquire())
            .await
            .unwrap_or_else(|_| panic!("{label} deadline"))
            .unwrap_or_else(|_| panic!("{label} semaphore"))
            .forget();
    }
}

impl RuntimeServicePort for SqliteRuntimeService {
    fn profile(&self) -> ServiceFuture<InstalledPluginProfile> {
        let service = self.service.clone();
        Box::pin(async move { service.get_installed_plugin_profile().await })
    }

    fn open_sources(
        &self,
        selected: Vec<PluginComponentSelection>,
    ) -> ServiceFuture<Vec<OpenedPluginComponentSource>> {
        let service = self.service.clone();
        let root = self.source_root.clone();
        let counter = Arc::clone(&self.source_counter);
        Box::pin(async move {
            let profile = service.get_installed_plugin_profile().await?;
            let mut opened = Vec::with_capacity(selected.len());
            for selection in selected {
                let plugin = profile
                    .plugins
                    .iter()
                    .find(|plugin| {
                        plugin.plugin_id == selection.plugin_id
                            && plugin.package_generation == selection.package_generation
                            && plugin.activation_epoch == selection.activation_epoch
                    })
                    .ok_or(AppError::Conflict)?;
                let index = counter.fetch_add(1, Ordering::Relaxed);
                let path = root.join(format!("source-{index}.bin"));
                let component = [u8::try_from(plugin.package_generation).unwrap_or(1)];
                fs::write(&path, [0_u8, component[0]]).map_err(|_| AppError::Storage)?;
                let file = File::open(path).map_err(|_| AppError::Storage)?;
                let grants = plugin.manifest.permissions.clone();
                let permission_hash =
                    canonical_permission_hash(&grants).ok_or(AppError::Storage)?;
                opened.push(
                    OpenedPluginComponentSource::from_verified_package_file(
                        file,
                        plugin.plugin_id.clone(),
                        plugin.package_generation,
                        plugin.activation_epoch,
                        1,
                        1,
                        Sha256Digest::of(&component),
                        plugin.manifest.runtime_profile,
                        Sha256Digest::parse("2".repeat(64)).map_err(|_| AppError::Storage)?,
                        Sha256Digest::parse(permission_hash).map_err(|_| AppError::Storage)?,
                        grants,
                    )
                    .map_err(|_| AppError::Storage)?,
                );
            }
            Ok(opened)
        })
    }

    fn reconcile_packages(&self, now: Timestamp) -> ServiceFuture<PluginPackageReconciliation> {
        let service = self.service.clone();
        Box::pin(async move { service.reconcile_plugin_packages(now).await })
    }

    fn retry_due(
        &self,
        operation_id: OperationId,
        request: DuePluginRetryRequest,
        now: Timestamp,
    ) -> ServiceFuture<()> {
        let service = self.service.clone();
        Box::pin(async move {
            service.retry_due_plugin(operation_id, request, now).await?;
            Ok(())
        })
    }

    fn complete_activation(
        &self,
        operation_id: OperationId,
        request: CompletePluginActivationRequest,
        now: Timestamp,
    ) -> ServiceFuture<()> {
        let service = self.service.clone();
        Box::pin(async move {
            service
                .complete_plugin_activation(operation_id, request, now)
                .await?;
            Ok(())
        })
    }

    fn cursor(&self, plugin_id: PluginId) -> ServiceFuture<PluginEventCursor> {
        let service = self.service.clone();
        Box::pin(async move { service.get_plugin_cursor(plugin_id).await })
    }

    fn events(&self, since: u64) -> ServiceFuture<junban_app::EventCatchUp> {
        let service = self.service.clone();
        Box::pin(async move { service.list_events(since).await })
    }

    fn sync_state(&self) -> ServiceFuture<junban_app::SyncState> {
        let service = self.service.clone();
        Box::pin(async move { service.get_sync_state().await })
    }

    fn verified_skip(
        &self,
        request: junban_app::VerifiedPluginCursorSkipRequest,
        now: Timestamp,
    ) -> ServiceFuture<PluginEventCursor> {
        let service = self.service.clone();
        Box::pin(async move { service.verified_skip_plugin_cursor(request, now).await })
    }

    fn mark_retention_loss(
        &self,
        request: junban_app::MarkPluginRetentionLossRequest,
        now: Timestamp,
    ) -> ServiceFuture<PluginEventCursor> {
        let service = self.service.clone();
        Box::pin(async move { service.mark_plugin_retention_loss(request, now).await })
    }

    fn mark_invalidating_event(
        &self,
        request: junban_app::MarkPluginInvalidatingEventRequest,
        now: Timestamp,
    ) -> ServiceFuture<PluginEventCursor> {
        if let Some(hook) = self.before_invalidating.lock().unwrap().take() {
            hook();
        }
        let service = self.service.clone();
        Box::pin(async move { service.mark_plugin_invalidating_event(request, now).await })
    }

    fn reserve_invocation(
        &self,
        request: AuthorizedReservePluginInvocationRequest,
        now: Timestamp,
    ) -> ServiceFuture<ReservedPluginInvocation> {
        let service = self.service.clone();
        Box::pin(async move {
            service
                .reserve_authorized_plugin_invocation(request, now)
                .await
        })
    }

    fn complete_invocation(
        &self,
        request: junban_app::CompletePluginInvocationRequest,
        now: Timestamp,
    ) -> ServiceFuture<CommittedPluginInvocation> {
        let service = self.service.clone();
        let gate = Arc::clone(&self.completion_gate);
        let started = Arc::clone(&self.completion_started);
        let committed = Arc::clone(&self.completion_committed);
        let order = Arc::clone(&self.durable_order);
        Box::pin(async move {
            started.add_permits(1);
            gate.acquire()
                .await
                .map_err(|_| AppError::Storage)?
                .forget();
            let result = service
                .complete_authorized_plugin_invocation(request, now)
                .await;
            if result.is_ok() {
                order.lock().unwrap().push("complete");
                committed.add_permits(1);
            }
            result
        })
    }

    fn commit_invocation(
        &self,
        request: AuthorizedCommitPluginInvocationRequest,
        now: Timestamp,
    ) -> ServiceFuture<CommittedPluginInvocation> {
        let service = self.service.clone();
        Box::pin(async move {
            service
                .commit_authorized_plugin_invocation(request, now)
                .await
        })
    }

    fn transition_invocation(
        &self,
        request: AuthorizedTransitionPluginInvocationRequest,
        now: Timestamp,
    ) -> ServiceFuture<PluginInvocation> {
        let service = self.service.clone();
        Box::pin(async move {
            service
                .transition_authorized_plugin_invocation(request, now)
                .await
        })
    }

    fn record_failure(
        &self,
        operation_id: OperationId,
        request: RecordPluginAttemptFailureRequest,
        now: Timestamp,
    ) -> ServiceFuture<()> {
        let service = self.service.clone();
        let started = Arc::clone(&self.failure_started);
        let committed = Arc::clone(&self.failure_committed);
        let order = Arc::clone(&self.durable_order);
        Box::pin(async move {
            started.add_permits(1);
            let result = service
                .record_plugin_attempt_failure(operation_id, request, now)
                .await;
            if result.is_ok() {
                order.lock().unwrap().push("failure");
                committed.add_permits(1);
            }
            result.map(|_| ())
        })
    }

    fn fence_graph(&self, request: PluginGraphFenceRequest, now: Timestamp) -> ServiceFuture<()> {
        let service = self.service.clone();
        let requests = Arc::clone(&self.fence_requests);
        let committed = Arc::clone(&self.fence_committed);
        Box::pin(async move {
            requests.lock().unwrap().push(request.clone());
            let result = service.fence_plugin_graph(request, now).await;
            if result.is_ok() {
                committed.add_permits(1);
            }
            result.map(|_| ())
        })
    }
}

impl PluginResyncPort for SqliteRuntimeService {
    fn begin(
        &self,
        plugin_id: PluginId,
        package_generation: u64,
        activation_epoch: u64,
        operation_id: OperationId,
    ) -> resync::PluginResyncFuture<junban_app::PluginResyncSession> {
        let service = self.service.clone();
        Box::pin(async move {
            service
                .open_plugin_resync_session(
                    plugin_id,
                    package_generation,
                    activation_epoch,
                    operation_id,
                    Timestamp::now(),
                )
                .await
                .map_err(resync::map_app_error)
        })
    }

    fn page(
        &self,
        request: junban_app::PluginResyncPageRequest,
    ) -> resync::PluginResyncFuture<junban_app::PluginResyncPage> {
        let service = self.service.clone();
        Box::pin(async move {
            service
                .list_plugin_resync_page(request, Timestamp::now())
                .await
                .map_err(resync::map_app_error)
        })
    }

    fn finalize(
        &self,
        request: junban_app::FinalizePluginResyncRequest,
    ) -> resync::PluginResyncFuture<junban_app::FinalizePluginResyncOutcome> {
        if let Some(hook) = self.before_resync_finalize.lock().unwrap().as_ref() {
            hook();
        }
        let service = self.service.clone();
        Box::pin(async move {
            service
                .finalize_plugin_resync(request, Timestamp::now())
                .await
                .map_err(resync::map_app_error)
        })
    }
}

fn seed_sqlite_active_plugins(profile_dir: &Path, count: usize) {
    seed_sqlite_active_plugins_with_permissions(profile_dir, count, Vec::new());
}

fn seed_sqlite_active_plugins_with_permissions(
    profile_dir: &Path,
    count: usize,
    extra_permissions: Vec<Permission>,
) {
    let mut connection = Connection::open(profile_dir.join("junban.sqlite3")).unwrap();
    let transaction = connection.transaction().unwrap();
    let now = "2020-01-01T00:00:00Z";
    let public_key = ed25519_dalek::SigningKey::from_bytes(&[41; 32])
        .verifying_key()
        .to_bytes();
    let key_id = junban_plugin_sdk::signer_key_id(&public_key).to_string();
    transaction
        .execute(
            "UPDATE plugin_profile_state
             SET next_package_generation = ?1, updated_at = ?2 WHERE singleton = 1",
            params![i64::try_from(count).unwrap() + 1, now],
        )
        .unwrap();
    let event_epoch: String = transaction
        .query_row(
            "SELECT event_epoch FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    transaction
        .execute(
            "INSERT INTO plugin_publisher_trust(
                key_id, public_key, status, trusted_at, revoked_at
             ) VALUES (?1, ?2, 'active', ?3, NULL)",
            params![key_id, public_key.as_slice(), now],
        )
        .unwrap();
    transaction
        .execute(
            "UPDATE plugin_policy SET community_enabled = 1, updated_at = ?1 WHERE singleton = 1",
            [now],
        )
        .unwrap();
    for index in 0..count {
        let id = format!("plugin-{index:02}");
        let generation = u64::try_from(index + 1).unwrap();
        let component = [u8::try_from(generation).unwrap_or(1)];
        let mut manifest = manifest(&id, Vec::new());
        manifest.publisher.key_id.clone_from(&key_id);
        let command_permission = Permission {
            capability: Capability::Commands,
            scope: PermissionScope::Unscoped(UnscopedPermission {}),
        };
        manifest.permissions = std::iter::once(command_permission)
            .chain(extra_permissions.iter().cloned())
            .collect();
        for permission in &extra_permissions {
            if let PermissionScope::Events(scope) = &permission.scope {
                manifest.subscriptions = scope.event_kinds.clone();
            }
            if permission.capability == Capability::UiView {
                manifest.surfaces.push(SurfaceDeclaration {
                    id: "main".to_owned(),
                    kind: SurfaceKind::View,
                    title: "Main".to_owned(),
                    icon: None,
                    location: SurfaceLocation::Workspace,
                    actions: Vec::new(),
                });
            }
        }
        manifest.component_sha256 = Sha256Digest::of(&component).to_string();
        let permission_hash = Sha256Digest::from_bytes(
            permission_set_hash(&manifest.permissions).expect("permission set hash"),
        );
        transaction
            .execute(
                "INSERT INTO plugins(
                    plugin_id, package_generation, activation_epoch, package_sha256,
                    component_sha256, publisher_key_id, version, manifest_json,
                    permission_hash, compatibility, desired_enabled, runtime_state,
                    failure_count, last_error_code, next_retry_at, installed_at, updated_at
                 ) VALUES (?1, ?2, 10, ?3, ?4, ?5, '1.0.0', ?6, ?7, '^0.1.0',
                           1, 'active', 0, NULL, NULL, ?8, ?8)",
                params![
                    id,
                    i64::try_from(generation).unwrap(),
                    Sha256Digest::of(format!("package-{index}").as_bytes()).to_string(),
                    manifest.component_sha256,
                    key_id,
                    String::from_utf8(manifest.canonical_bytes().unwrap()).unwrap(),
                    permission_hash.to_string(),
                    now,
                ],
            )
            .unwrap();
        for permission in &manifest.permissions {
            transaction
                .execute(
                    "INSERT INTO plugin_grants(
                        plugin_id, package_generation, capability, scope_json, scope_hash,
                        permission_hash, granted_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        id,
                        i64::try_from(generation).unwrap(),
                        permission.capability.as_str(),
                        serde_json::to_string(&permission.scope).unwrap(),
                        Sha256Digest::from_bytes(scope_hash(permission).unwrap()).to_string(),
                        permission_hash.to_string(),
                        now,
                    ],
                )
                .unwrap();
        }
        transaction
            .execute(
                "INSERT INTO plugin_event_cursors(
                    plugin_id, event_epoch, revision, resync_required, updated_at
                 ) VALUES (?1, ?2, 0, 0, ?3)",
                params![id, &event_epoch, now],
            )
            .unwrap();
    }
    transaction.commit().unwrap();
}

fn seed_sqlite_retention_gap(profile_dir: &Path) {
    let connection = Connection::open(profile_dir.join("junban.sqlite3")).unwrap();
    let event = CommittedEvent {
        revision: 3,
        operation_id: operation(903),
        event_type: EventType::new(EventType::SETTINGS_UPDATED),
        occurred_at: timestamp("2026-01-01T00:00:00Z"),
        primary: None,
        snapshot: None,
        affected: AffectedIds::default(),
        resync: ResyncScope::SETTINGS,
    };
    connection
        .execute_batch("BEGIN IMMEDIATE")
        .expect("begin retention-gap seed");
    connection
        .execute(
            "UPDATE plugins SET runtime_state = 'starting' WHERE plugin_id = 'plugin-00'",
            [],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO events(revision, event_type, operation_id, event_json, occurred_at)
             VALUES (3, ?1, ?2, ?3, ?4)",
            params![
                EventType::SETTINGS_UPDATED,
                event.operation_id.to_string(),
                serde_json::to_string(&event).unwrap(),
                event.occurred_at.to_string(),
            ],
        )
        .unwrap();
    connection
        .execute(
            "UPDATE app_state SET global_revision = 3 WHERE singleton = 1",
            [],
        )
        .unwrap();
    connection.execute_batch("COMMIT").unwrap();
}

fn seed_sqlite_invalidating_event(profile_dir: &Path) {
    let connection = Connection::open(profile_dir.join("junban.sqlite3")).unwrap();
    // A malformed retained event is invalidating independently of subscriptions.
    let event = CommittedEvent {
        revision: 1,
        operation_id: operation(991),
        event_type: EventType::new(EventType::TASK_CREATED),
        occurred_at: timestamp("2026-01-01T00:00:00Z"),
        primary: None,
        snapshot: None,
        affected: AffectedIds::default(),
        resync: ResyncScope::TASKS,
    };
    connection.execute_batch("BEGIN IMMEDIATE").unwrap();
    connection
        .execute(
            "INSERT INTO events(revision, event_type, operation_id, event_json, occurred_at)
             VALUES (1, ?1, ?2, ?3, ?4)",
            params![
                EventType::TASK_CREATED,
                event.operation_id.to_string(),
                serde_json::to_string(&event).unwrap(),
                event.occurred_at.to_string(),
            ],
        )
        .unwrap();
    connection
        .execute(
            "UPDATE app_state SET global_revision = 1 WHERE singleton = 1",
            [],
        )
        .unwrap();
    connection.execute_batch("COMMIT").unwrap();
}

fn assert_sqlite_one_effect_committing_resync(profile_dir: &Path) {
    let connection = Connection::open(profile_dir.join("junban.sqlite3")).unwrap();
    let rows: Vec<(String, String)> = connection
        .prepare("SELECT hook_kind, state FROM plugin_invocations")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert_eq!(
        rows,
        [("resync".to_owned(), "effect_committing".to_owned())]
    );
}

fn append_sqlite_invalidating_event(profile_dir: &Path) {
    let connection = Connection::open(profile_dir.join("junban.sqlite3")).unwrap();
    connection.execute_batch("BEGIN IMMEDIATE").unwrap();
    let revision = u64::try_from(
        connection
            .query_row::<i64, _, _>(
                "SELECT global_revision + 1 FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap(),
    )
    .unwrap();
    let task_id = TaskId::parse("70000000-0000-7000-8000-000000000098").unwrap();
    let event = CommittedEvent {
        revision,
        operation_id: OperationId::new(),
        event_type: EventType::new(EventType::TASK_CREATED),
        occurred_at: timestamp("2026-01-01T00:00:00Z"),
        primary: None,
        snapshot: None,
        affected: AffectedIds {
            task_ids: vec![task_id],
            ..AffectedIds::default()
        },
        resync: ResyncScope::TASKS,
    };
    connection
        .execute(
            "INSERT INTO events(revision, event_type, operation_id, event_json, occurred_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                i64::try_from(revision).unwrap(),
                EventType::TASK_MOVED,
                event.operation_id.to_string(),
                serde_json::to_string(&event).unwrap(),
                event.occurred_at.to_string(),
            ],
        )
        .unwrap();
    connection
        .execute(
            "UPDATE app_state SET global_revision = ?1 WHERE singleton = 1",
            [i64::try_from(revision).unwrap()],
        )
        .unwrap();
    connection.execute_batch("COMMIT").unwrap();
}

fn prune_sqlite_invalidating_event_into_gap(profile_dir: &Path) {
    let connection = Connection::open(profile_dir.join("junban.sqlite3")).unwrap();
    let event = CommittedEvent {
        revision: 3,
        operation_id: operation(993),
        event_type: EventType::new(EventType::SETTINGS_UPDATED),
        occurred_at: timestamp("2026-01-01T00:00:00Z"),
        primary: None,
        snapshot: None,
        affected: AffectedIds::default(),
        resync: ResyncScope::SETTINGS,
    };
    connection.execute_batch("BEGIN IMMEDIATE").unwrap();
    connection
        .execute("DELETE FROM events WHERE revision = 1", [])
        .unwrap();
    connection
        .execute(
            "INSERT INTO events(revision, event_type, operation_id, event_json, occurred_at)
             VALUES (3, ?1, ?2, ?3, ?4)",
            params![
                EventType::SETTINGS_UPDATED,
                event.operation_id.to_string(),
                serde_json::to_string(&event).unwrap(),
                event.occurred_at.to_string(),
            ],
        )
        .unwrap();
    connection
        .execute(
            "UPDATE app_state SET global_revision = 3 WHERE singleton = 1",
            [],
        )
        .unwrap();
    connection.execute_batch("COMMIT").unwrap();
}

fn sqlite_app_service(owner: &ProfileOwner) -> AppService {
    let sink = BroadcastEventSink::new(16, Arc::new(ReminderWakeHub::new()));
    AppService::new(Arc::new(owner.repository()), Arc::new(sink))
}

fn test_deadlines() -> ProcessDeadlines {
    ProcessDeadlines {
        control: Duration::from_millis(300),
        compile_load: Duration::from_millis(300),
    }
}

#[cfg(unix)]
struct HostFixture {
    root: PathBuf,
    executable: PathBuf,
    pid_file: PathBuf,
    capture_file: PathBuf,
    violation_file: PathBuf,
}

#[cfg(unix)]
impl HostFixture {
    fn new(label: &str, config: Value) -> Self {
        let root = unique_root(&format!("host-{label}"));
        fs::create_dir_all(&root).expect("host fixture root");
        let config_path = root.join("config.json");
        fs::write(
            &config_path,
            serde_json::to_vec(&config).expect("fixture config"),
        )
        .expect("write fixture config");
        let executable = root.join("fixture-host");
        let root_literal = serde_json::to_string(root.to_str().expect("utf8 root")).unwrap();
        let script = PYTHON_HOST.replace("__ROOT__", &root_literal);
        crate::test_executable::write_executable(&executable, script.as_bytes());
        Self {
            pid_file: root.join("pids"),
            capture_file: root.join("capture.jsonl"),
            violation_file: root.join("old-process-alive"),
            root,
            executable,
        }
    }

    fn policy(
        &self,
        sessions: Vec<Uuid>,
        launched_pids: Arc<Mutex<Vec<u32>>>,
    ) -> PluginHostLaunchPolicy {
        PluginHostLaunchPolicy::explicit(
            self.executable.clone(),
            test_deadlines(),
            sessions,
            launched_pids,
        )
    }

    fn captured_frames(&self) -> Vec<Value> {
        let Ok(bytes) = fs::read(&self.capture_file) else {
            return Vec::new();
        };
        bytes
            // The fixture may still be appending the last JSONL record.
            .split_inclusive(|byte| *byte == b'\n')
            .filter_map(|record| record.strip_suffix(b"\n"))
            .filter(|line| !line.is_empty())
            .map(|line| serde_json::from_slice::<Value>(line).expect("capture line"))
            .collect()
    }
}

#[cfg(unix)]
impl Drop for HostFixture {
    fn drop(&mut self) {
        for pid in read_pids(&self.pid_file) {
            if !process_is_absent(pid) {
                let _ = Command::new("/bin/kill")
                    .args(["-KILL", &pid.to_string()])
                    .status();
            }
        }
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[cfg(unix)]
const PYTHON_HOST: &str = r#"#!/usr/bin/python3
import copy
import hashlib
import json
import os
from pathlib import Path
import struct
import sys

ROOT = Path(__ROOT__)
CFG = json.loads((ROOT / "config.json").read_text())
COUNTER = ROOT / "launch-counter"
launch = int(COUNTER.read_text()) if COUNTER.exists() else 0
COUNTER.write_text(str(launch + 1))
PID_FILE = ROOT / "pids"
old_pids = [int(value) for value in PID_FILE.read_text().split()] if PID_FILE.exists() else []
if old_pids:
    try:
        os.kill(old_pids[-1], 0)
        (ROOT / "old-process-alive").write_text(str(old_pids[-1]))
    except ProcessLookupError:
        pass
with PID_FILE.open("a") as output:
    output.write(str(os.getpid()) + "\n")

stdin = sys.stdin.buffer
stdout = sys.stdout.buffer
capture = ROOT / "capture.jsonl"
invocations = {}

def exact(count):
    data = bytearray()
    while len(data) < count:
        part = stdin.read(count - len(data))
        if not part:
            raise EOFError()
        data.extend(part)
    return bytes(data)

def read_message():
    try:
        size = struct.unpack(">I", exact(4))[0]
    except EOFError:
        return None, b""
    frame = json.loads(exact(size))
    body_size = frame.get("component_size", frame.get("request_size", frame.get("response_size", 0)))
    body = exact(body_size) if body_size else b""
    if frame.get("kind") == "resync":
        frame["resync_request"] = json.loads(body)["val"]["argument"]
    with capture.open("a") as output:
        output.write(json.dumps({"launch": launch, "frame": frame}, separators=(",", ":")) + "\n")
    return frame, body

def send(frame, body=b""):
    header = json.dumps(frame, separators=(",", ":")).encode()
    stdout.write(struct.pack(">I", len(header)))
    stdout.write(header)
    stdout.write(body)
    stdout.flush()

def outcome_body(kind, request_body=None, mode="success"):
    tag = kind.replace("_", "-")
    if kind in ("invoke_command", "handle_event", "handle_surface_action"):
        effect = None
        if mode == "kv_effect":
            effect = {
                "tag": "kv-patch",
                "val": {
                    "operations": [
                        {"tag": "set", "val": {"key": "runtime", "value": "AQ"}}
                    ]
                },
            }
        elif mode == "domain_delete":
            effect = {
                "tag": "domain-mutation",
                "val": {
                    "tag": "delete-task",
                    "val": CFG["domain_delete_task_id"],
                },
            }
        value = {"tag": "ok", "val": {"effect": effect}}
    elif kind == "call_service":
        value = {"tag": "ok", "val": {"values": []}}
    elif kind == "activate" or kind == "deactivate":
        value = {"tag": "ok", "val": None}
    elif kind == "render_surface" and CFG.get("render_success", False):
        args = json.loads(request_body)["val"]["argument"]
        value = {"tag": "ok", "val": {
            "surface-id": args["surface-id"], "root-index": 0, "nodes": [{
                "id": "root", "parent-index": None,
                "content": {"tag": "text", "val": {"text": "Ready", "tone": "neutral", "size": "medium"}},
            }],
        }}
    elif kind == "resync":
        request = json.loads(request_body)
        page = request["val"]["argument"]
        fields = page["val"]
        if page["tag"] == "snapshot":
            result = {
                "tag": "snapshot-ack",
                "val": {
                    "session-id": fields["session-id"],
                    "page-index": fields["page-index"],
                    "kind": fields["kind"],
                    "segment": None,
                },
            }
        elif page["tag"] == "flush-staged-kv":
            result = {
                "tag": "flush-ack",
                "val": {
                    "session-id": fields["session-id"],
                    "request-index": fields["request-index"],
                    "segment": None,
                    "state": "complete",
                },
            }
        else:
            result = {
                "tag": "finalized",
                "val": {"session-id": fields["session-id"], "choice": "leave-kv"},
            }
        value = {"tag": "ok", "val": result}
    elif kind == "validate_settings" and CFG.get("accept_settings", False):
        value = {"tag": "ok", "val": []}
    else:
        value = {"tag": "err", "val": {"code": "unavailable", "field": None, "message": "fixture"}}
    return json.dumps({"tag": tag, "val": value}, separators=(",", ":")).encode()

def send_outcome(invoke, mode="success"):
    fence = copy.deepcopy(invoke["fence"])
    kind = invoke["kind"]
    body = outcome_body(kind, invoke.get("_request_body"), mode)
    if mode == "wrong_plugin":
        fence["plugin_id"] = "other-plugin"
    elif mode == "wrong_generation":
        fence["package_generation"] += 1
    elif mode == "wrong_epoch":
        fence["activation_epoch"] += 1
    elif mode == "wrong_session":
        fence["host_session_id"] = "00000000-0000-4000-9000-999999999999"
    elif mode == "wrong_invocation":
        fence["invocation_id"] = "00000000-0000-4000-8000-999999999999"
    if mode == "wrong_kind":
        kind = "handle_event"
    if mode == "malformed_body":
        body = b"{"
    frame = {
        "type": "outcome",
        "fence": fence,
        "kind": kind,
        "outcome_sha256": hashlib.sha256(body).hexdigest(),
        "outcome_size": len(body),
    }
    if mode == "partial_body":
        header = json.dumps(frame, separators=(",", ":")).encode()
        stdout.write(struct.pack(">I", len(header)))
        stdout.write(header)
        stdout.write(body[:-1])
        stdout.flush()
        stdin.read(1)
    else:
        send(frame, body)

def send_callback(invoke, mode):
    fence = invoke["fence"]
    callback = {
        "plugin_id": fence["plugin_id"],
        "package_generation": fence["package_generation"],
        "activation_epoch": fence["activation_epoch"],
        "host_session_id": fence["host_session_id"],
        "invocation_id": fence["invocation_id"],
        "callback_id": 1,
    }
    if mode == "callback_wrong_id":
        callback["callback_id"] = 2
    if mode == "service_callback":
        body = b'{"tag":"call-service","val":{"plugin-id":"service-target","service-id":"service","values":[]}}'
        kind = "call_service"
    elif mode == "settings_callback":
        body = b'{"tag":"get-settings","val":null}'
        kind = "get_settings"
    elif mode == "http_callback":
        body = b'{"tag":"http-request","val":{"method":"post","origin":"https://example.com","path-and-query":"/callback","headers":[],"body":""}}'
        kind = "http_request"
    else:
        body = b'{"tag":"monotonic-ms","val":null}'
        kind = "monotonic_ms"
    send({
        "type": "capability_request",
        "callback": callback,
        "kind": kind,
        "request_sha256": hashlib.sha256(body).hexdigest(),
        "request_size": len(body),
    }, body)

hello, _ = read_message()
hello_mode = CFG.get("hello", "valid")
if hello_mode == "stalled":
    stdin.read(1)
    sys.exit(0)
if hello_mode == "partial":
    stdout.write(struct.pack(">I", 100) + b'{')
    stdout.flush()
    stdin.read(1)
    sys.exit(0)
if hello_mode == "malformed":
    stdout.write(struct.pack(">I", 1) + b'{')
    stdout.flush()
    sys.exit(0)
if hello_mode == "wrong_product":
    hello["junban_version"] = "999.0.0"
send(hello)

loads_by_launch = CFG.get("loads_by_launch", [CFG.get("loads", 0)])
load_count = loads_by_launch[min(launch, len(loads_by_launch) - 1)]
for _ in range(load_count):
    frame, _ = read_message()
    if frame is None or frame.get("type") != "load":
        sys.exit(2)
    if CFG.get("load_stall") == frame["fence"]["plugin_id"]:
        stdin.read(1)
        sys.exit(0)
    if CFG.get("load_failure") == frame["fence"]["plugin_id"]:
        send({"type": "failed", "fence": frame["fence"], "code": "invalid_component"})
        # Keep EOF from racing the acknowledged failure frame. The parent
        # closes stdin while performing its bounded kill/reap.
        stdin.read(1)
        sys.exit(0)
    send({
        "type": "loaded",
        "fence": frame["fence"],
        "import_export_fingerprint": frame["import_export_fingerprint"],
    })
with (ROOT / "ready").open("a") as output:
    output.write(str(launch) + "\n")

runtime_fault = CFG.get("runtime_fault")
if runtime_fault == "idle_exit":
    sys.exit(0)
if runtime_fault == "malformed":
    stdout.write(struct.pack(">I", 1) + b'{')
    stdout.flush()
    sys.exit(0)
if runtime_fault == "partial":
    stdout.write(struct.pack(">I", 100) + b'{')
    stdout.flush()
    stdin.read(1)
    sys.exit(0)
if runtime_fault == "stalled":
    stdin.read(1)
    sys.exit(0)

while True:
    frame, body = read_message()
    if frame is None:
        break
    kind = frame.get("type")
    if kind == "invoke":
        invocation_id = frame["fence"]["invocation_id"]
        frame["_request_body"] = body.decode()
        invocations[invocation_id] = frame
        modes = CFG.get("invoke_modes", {})
        mode = modes.get(frame["fence"]["plugin_id"], CFG.get("invoke", "success"))
        if frame["kind"] == "activate":
            mode = CFG.get("activate_modes", {}).get(frame["fence"]["plugin_id"], CFG.get("activate", "success"))
        elif frame["kind"] == "deactivate":
            mode = "settings_callback" if CFG.get("deactivate_callback", False) else CFG.get("deactivate", "success")
        if mode == "guest_error":
            send({"type": "failed", "fence": frame["fence"], "code": "guest_error"})
        elif mode == "exit":
            sys.exit(0)
        elif mode in ("callback", "callback_wrong_id", "service_callback", "settings_callback", "http_callback"):
            send_callback(frame, mode)
        elif mode != "hold" and not (mode == "hold_call_service" and frame["kind"] == "call_service"):
            send_outcome(frame, mode)
    elif kind == "cancel":
        invoke = invocations.get(frame["fence"]["invocation_id"])
        if invoke is not None:
            if CFG.get("cancel", "cancelled") == "late_outcome":
                send_outcome(invoke)
            else:
                send({"type": "cancelled", "fence": invoke["fence"]})
    elif kind == "capability_reply":
        invoke = invocations.get(frame["callback"]["invocation_id"])
        if invoke is not None:
            send_outcome(invoke)
    elif kind == "shutdown":
        if CFG.get("shutdown", "graceful") == "forced":
            stdin.read(1)
        else:
            send({"type": "shutdown_complete", "host_session_id": frame["host_session_id"]})
        break
"#;

fn unique_root(label: &str) -> PathBuf {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let index = NEXT.fetch_add(1, Ordering::Relaxed);
    std::env::temp_dir().join(format!(
        "junban-plugin-runtime-{label}-{}-{index}",
        std::process::id()
    ))
}

fn read_pids(path: &Path) -> Vec<u32> {
    fs::read_to_string(path)
        .unwrap_or_default()
        .lines()
        .filter_map(|line| line.parse().ok())
        .collect()
}

async fn wait_pids_reaped(path: &Path) {
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            if read_pids(path).iter().all(|pid| process_is_absent(*pid)) {
                return;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("process reap deadline");
}

async fn wait_active_invocations(
    supervisor: &PluginRuntimeSupervisor,
    expected: usize,
) -> PluginRuntimeSnapshot {
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let snapshot = supervisor.snapshot().await.expect("runtime snapshot");
            if snapshot.active_invocations == expected {
                return snapshot;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("invocation release deadline")
}

#[cfg(unix)]
async fn wait_for_captured_frame(fixture: &HostFixture, frame_type: &str, kind: Option<&str>) {
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let captured = fs::read(&fixture.capture_file).unwrap_or_default();
            if captured.split(|byte| *byte == b'\n').any(|line| {
                serde_json::from_slice::<Value>(line)
                    .ok()
                    .is_some_and(|capture| {
                        let frame = &capture["frame"];
                        frame["type"] == frame_type && kind.is_none_or(|kind| frame["kind"] == kind)
                    })
            }) {
                return;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("fixture frame acknowledgement deadline");
}

#[cfg(unix)]
async fn wait_for_captured_invocations(fixture: &HostFixture, invocation_ids: &[u64]) {
    let expected = invocation_ids
        .iter()
        .map(|index| operation(*index).to_string())
        .collect::<BTreeSet<_>>();
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let captured = fixture
                .captured_frames()
                .into_iter()
                .filter(|capture| capture["frame"]["type"] == "invoke")
                .filter_map(|capture| {
                    capture["frame"]["fence"]["invocation_id"]
                        .as_str()
                        .map(str::to_owned)
                })
                .collect::<BTreeSet<_>>();
            if expected.is_subset(&captured) {
                return;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("fixture invocation acknowledgement deadline");
}

fn process_is_absent(pid: u32) -> bool {
    #[cfg(unix)]
    {
        !Command::new("/bin/kill")
            .args(["-0", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .expect("process probe")
            .success()
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        true
    }
}

fn dispatch(plugin: &InstalledPlugin, index: u64) -> PluginInvocationDispatch {
    let request = InvocationRequest::invoke_command(
        Some("command".to_owned()),
        CommandCall {
            command_id: "command".to_owned(),
            values: Vec::new(),
        },
    );
    let (_, body) = request
        .clone()
        .into_parent_message(
            AuthorityFence {
                plugin_id: plugin.plugin_id.to_string(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                host_session_id: session(999).to_string(),
                invocation_id: operation(index).to_string(),
            },
            canonical_permission_hash(&plugin.manifest.permissions).expect("permission hash"),
        )
        .expect("fixture invocation")
        .into_parts();
    PluginInvocationDispatch {
        operation_id: operation(index),
        plugin_id: plugin.plugin_id.clone(),
        package_generation: plugin.package_generation,
        activation_epoch: plugin.activation_epoch,
        hook_kind: PluginHookKind::InvokeCommand,
        entry: PluginManifestEntry::Command {
            command_id: PluginId::parse("command").expect("command id"),
        },
        payload_sha256: Sha256Digest::of(&body),
        delivery_operation_id: operation(index + 10_000),
        mode: junban_app::PluginDeliveryMode::Active,
        retained_event_source: None,
        expected_host_session_id: None,
        request,
    }
}

fn loaded_node(plugin: InstalledPlugin) -> LoadedNode {
    LoadedNode {
        load_frame: ParentFrame::Load {
            fence: AuthorityFence {
                plugin_id: plugin.plugin_id.to_string(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                host_session_id: session(1).to_string(),
                invocation_id: operation(1).to_string(),
            },
            package_sha256: plugin.package_sha256.to_string(),
            component_sha256: plugin.component_sha256.to_string(),
            import_export_fingerprint: "2".repeat(64),
            runtime_profile: RuntimeProfile::Typescript,
            component_size: 1,
            grants: plugin.manifest.permissions.clone(),
            permission_hash: canonical_permission_hash(&plugin.manifest.permissions)
                .expect("permission hash"),
            limits: RuntimeLimits::for_profile(RuntimeProfile::Typescript),
        },
        plugin,
        admitting: true,
        activated: true,
    }
}

#[tokio::test]
async fn construction_and_empty_reconciliation_are_truly_dormant() {
    let service = MockService::new("dormant", chain_profile(0, PluginRuntimeState::Active));
    let launched = Arc::new(Mutex::new(Vec::new()));
    let policy = PluginHostLaunchPolicy::explicit(
        PathBuf::from("/must/not/be/inspected"),
        test_deadlines(),
        Vec::new(),
        Arc::clone(&launched),
    );
    let supervisor =
        PluginRuntimeSupervisor::for_test(service.clone(), policy, Arc::new(DenyCallbacks));

    assert_eq!(
        supervisor.snapshot().await.unwrap(),
        PluginRuntimeSnapshot::dormant()
    );
    assert_eq!(
        supervisor.reconcile().await.unwrap(),
        PluginRuntimeSnapshot::dormant()
    );
    assert_eq!(
        supervisor.snapshot().await.unwrap(),
        PluginRuntimeSnapshot::dormant()
    );
    supervisor.restore_dormant().await.unwrap();
    let mut retrying = chain_profile(1, PluginRuntimeState::Degraded);
    retrying.plugins[0].failure_count = 1;
    retrying.plugins[0].next_retry_at = Some(timestamp("2099-01-01T00:00:00Z"));
    service.update_profile(retrying);
    assert_eq!(
        supervisor.reconcile().await.unwrap(),
        PluginRuntimeSnapshot::dormant()
    );
    assert!(launched.lock().unwrap().is_empty());
    let state = service.lock();
    assert_eq!(state.counts.profile, 3);
    assert_eq!(state.counts.open_sources, 0);
    assert_eq!(state.counts.due_retries, 0);
    assert!(state.fence_requests.is_empty());
}

#[tokio::test]
async fn seventeen_plugins_are_rejected_before_source_or_process_work() {
    let service = MockService::new("graph-bound", chain_profile(17, PluginRuntimeState::Active));
    let launched = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        PluginHostLaunchPolicy::explicit(
            PathBuf::from("/must/not/be/inspected"),
            test_deadlines(),
            vec![session(2)],
            Arc::clone(&launched),
        ),
        Arc::new(DenyCallbacks),
    );
    assert_eq!(
        supervisor.reconcile().await,
        Err(PluginRuntimeError::AuthorityRejected)
    );
    let state = service.lock();
    assert_eq!(state.counts.open_sources, 0);
    assert!(state.fence_requests.is_empty());
    assert!(launched.lock().unwrap().is_empty());
}

#[test]
fn dependency_order_bound_and_graph_fence_shapes_are_exact() {
    let base = installed_plugin("z-base", 1, 7, PluginRuntimeState::Starting, Vec::new());
    let dependent = installed_plugin(
        "a-dependent",
        2,
        8,
        PluginRuntimeState::Active,
        vec![Dependency {
            id: "z-base".to_owned(),
            requirement: "^1.0.0".to_owned(),
            services: Vec::new(),
        }],
    );
    let sibling = installed_plugin("m-sibling", 3, 9, PluginRuntimeState::Active, Vec::new());
    let graph_profile = profile(
        vec![dependent.clone(), sibling.clone(), base.clone()],
        vec!["z-base", "a-dependent", "m-sibling"],
    );
    let plan = RuntimePlan::from_profile(graph_profile).unwrap();
    assert_eq!(
        plan.selected
            .iter()
            .map(|plugin| plugin.plugin_id.as_str())
            .collect::<Vec<_>>(),
        ["z-base", "a-dependent", "m-sibling"]
    );
    assert!(RuntimePlan::from_profile(chain_profile(16, PluginRuntimeState::Active)).is_ok());
    assert!(matches!(
        RuntimePlan::from_profile(chain_profile(17, PluginRuntimeState::Active)),
        Err(PluginRuntimeError::AuthorityRejected)
    ));

    let graph = vec![base, dependent, sibling];
    let triggered = graph_fence_entries(
        &graph,
        Some((
            PluginId::parse("z-base").unwrap(),
            PluginGraphFenceCause::CompileLoad,
        )),
    );
    assert_eq!(triggered.len(), 3);
    assert!(
        triggered
            .windows(2)
            .all(|pair| pair[0].plugin_id < pair[1].plugin_id)
    );
    assert_eq!(
        triggered
            .iter()
            .filter(|entry| entry.disposition == PluginGraphFenceDisposition::Failing)
            .count(),
        1
    );
    assert!(triggered.iter().any(|entry| {
        entry.plugin_id.as_str() == "a-dependent"
            && entry.disposition == PluginGraphFenceDisposition::SkippedDependent
            && entry.cause == PluginGraphFenceCause::DependencyFailed
    }));
    assert!(triggered.iter().any(|entry| {
        entry.plugin_id.as_str() == "m-sibling"
            && entry.disposition == PluginGraphFenceDisposition::LoadedSibling
            && entry.cause == PluginGraphFenceCause::SessionLost
    }));

    let triggerless = graph_fence_entries(&graph, None);
    assert!(triggerless.iter().all(|entry| {
        entry.disposition == PluginGraphFenceDisposition::LoadedSibling
            && entry.cause == PluginGraphFenceCause::SessionLost
    }));
}

#[tokio::test]
async fn parent_admission_enforces_four_per_plugin_cycles_and_depth_eight() {
    let service = MockService::new("admission", chain_profile(0, PluginRuntimeState::Active));
    let (_commands, receiver) = mpsc::channel(1);
    let runtime_service: Arc<dyn RuntimeServicePort> = service.clone();
    let resync_port: Arc<dyn PluginResyncPort> = service;
    let callback_adapter = Arc::new(PluginCallbackAdapter::new(
        Arc::new(DenyCallbacks),
        Arc::new(PluginHttpTransport::new()),
    ));
    let mut actor = RuntimeActor::new(
        runtime_service,
        resync_port,
        PluginHostLaunchPolicy::default(),
        callback_adapter,
        Arc::new(AtomicBool::new(false)),
        Arc::new(ContributionChanges {
            sender: broadcast::Sender::new(1),
            sequence: AtomicU64::new(0),
        }),
        receiver,
    );
    actor.lifecycle = PluginRuntimeLifecycle::Running;
    actor.host_session_id = Some(session(1).to_string());
    for index in 0..5 {
        let plugin = installed_plugin(
            &format!("admit-{index}"),
            u64::try_from(index + 1).unwrap(),
            1,
            PluginRuntimeState::Active,
            Vec::new(),
        );
        actor
            .nodes
            .insert(plugin.plugin_id.clone(), loaded_node(plugin));
    }
    let target = PluginId::parse("admit-4").unwrap();
    assert_eq!(
        actor.check_invocation_admission(&target, false, false, &[], 8),
        Ok(())
    );
    assert_eq!(
        actor.check_invocation_admission(&target, false, false, &[], 9),
        Err(PluginRuntimeError::ServiceDepth)
    );
    assert_eq!(
        actor.check_invocation_admission(&target, false, false, std::slice::from_ref(&target), 1,),
        Err(PluginRuntimeError::ReentrantService)
    );
    assert_eq!(
        actor.check_invocation_admission(
            &target,
            false,
            false,
            &[target.clone(), PluginId::parse("admit-0").unwrap()],
            2,
        ),
        Err(PluginRuntimeError::ServiceCycle)
    );

    for index in 0..4 {
        let plugin_id = PluginId::parse(format!("admit-{index}")).unwrap();
        let plugin = actor.nodes.get(&plugin_id).unwrap().plugin.clone();
        let dispatch = dispatch(&plugin, u64::try_from(index + 1).unwrap());
        let request = dispatch.request;
        let permission_hash = canonical_permission_hash(&plugin.manifest.permissions).unwrap();
        let fence = AuthorityFence {
            plugin_id: plugin_id.to_string(),
            package_generation: plugin.package_generation,
            activation_epoch: plugin.activation_epoch,
            host_session_id: session(1).to_string(),
            invocation_id: operation(u64::try_from(index + 1).unwrap()).to_string(),
        };
        let (invoke_frame, body) = request
            .clone()
            .into_parent_message(fence.clone(), permission_hash)
            .unwrap()
            .into_parts();
        actor.invocations.insert(
            operation(u64::try_from(index + 1).unwrap()),
            InvocationRecord {
                operation_id: operation(u64::try_from(index + 1).unwrap()),
                plugin_id,
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                fence,
                kind: request.kind(),
                invoke_frame,
                body,
                authority_plugin: plugin.clone(),
                grants: plugin.manifest.permissions.clone(),
                delivery: None,
                cursor: None,
                callback_state: None,
                phase: InvocationPhase::Running,
                expected_callback: None,
                deadline: None,
                awaiting_child_terminal: false,
                cancel_requested: Arc::new(AtomicBool::new(false)),
                terminal: None,
                raw_terminal: None,
                nested_parent: None,
                durable: false,
            },
        );
    }
    assert_eq!(
        actor.check_invocation_admission(&target, false, false, &[], 0),
        Err(PluginRuntimeError::InvocationLimit)
    );
    let busy = PluginId::parse("admit-0").unwrap();
    actor.invocations.remove(&operation(4));
    assert_eq!(
        actor.check_invocation_admission(&busy, false, false, &[], 0),
        Err(PluginRuntimeError::PluginBusy)
    );
}

#[cfg(unix)]
#[tokio::test]
async fn dependency_first_one_pid_loads_every_graph_size_one_through_sixteen() {
    for count in 1..=16 {
        let fixture = HostFixture::new(
            &format!("load-{count}"),
            json!({"loads": count, "shutdown": "graceful"}),
        );
        let service = MockService::new(
            &format!("load-{count}"),
            chain_profile(count, PluginRuntimeState::Starting),
        );
        let pids = Arc::new(Mutex::new(Vec::new()));
        let supervisor = PluginRuntimeSupervisor::for_test(
            service.clone(),
            fixture.policy(
                vec![session(u64::try_from(count).unwrap())],
                Arc::clone(&pids),
            ),
            Arc::new(DenyCallbacks),
        );
        let snapshot = supervisor.reconcile().await.unwrap();
        assert_eq!(snapshot.lifecycle, PluginRuntimeLifecycle::Running);
        assert_eq!(snapshot.graph_size, count);
        assert_eq!(snapshot.admitting_plugins.len(), count);
        assert_eq!(pids.lock().unwrap().len(), 1);
        {
            let state = service.lock();
            assert_eq!(state.counts.activations, count);
            assert_eq!(state.activation_order, state.profile.activation_order);
            assert_eq!(state.opened_selections.len(), 1);
            assert!(
                state.opened_selections[0]
                    .windows(2)
                    .all(|pair| pair[0].plugin_id < pair[1].plugin_id)
            );
        }
        supervisor.shutdown().await.unwrap();
        let pid = pids.lock().unwrap()[0];
        assert!(process_is_absent(pid));
    }
}

#[cfg(unix)]
#[tokio::test]
async fn source_sorting_cannot_change_dependency_first_wire_order() {
    let base = installed_plugin("z-base", 1, 3, PluginRuntimeState::Starting, Vec::new());
    let dependent = installed_plugin(
        "a-dependent",
        2,
        3,
        PluginRuntimeState::Starting,
        vec![Dependency {
            id: "z-base".to_owned(),
            requirement: "^1.0.0".to_owned(),
            services: Vec::new(),
        }],
    );
    let service = MockService::new(
        "dependency-wire",
        profile(vec![dependent, base], vec!["z-base", "a-dependent"]),
    );
    let fixture = HostFixture::new("dependency-wire", json!({"loads": 2}));
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service,
        fixture.policy(vec![session(30)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    supervisor.reconcile().await.unwrap();
    supervisor.shutdown().await.unwrap();
    let load_ids: Vec<_> = fixture
        .captured_frames()
        .into_iter()
        .filter_map(|capture| {
            let frame = &capture["frame"];
            (frame["type"] == "load")
                .then(|| frame["fence"]["plugin_id"].as_str().unwrap().to_owned())
        })
        .collect();
    assert_eq!(load_ids, ["z-base", "a-dependent"]);
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[cfg(unix)]
#[tokio::test]
async fn reconfigure_reaps_the_old_graph_before_spawning_its_replacement() {
    let fixture = HostFixture::new(
        "reconfigure",
        json!({
            "loads_by_launch": [1, 1],
            "shutdown": "graceful",
            "deactivate_callback": true
        }),
    );
    let with_settings = || {
        let mut profile = chain_profile(1, PluginRuntimeState::Starting);
        profile.plugins[0]
            .granted_capabilities
            .push(Capability::Settings);
        profile.plugins[0].manifest.permissions.push(Permission {
            capability: Capability::Settings,
            scope: PermissionScope::Unscoped(UnscopedPermission {}),
        });
        profile
    };
    let service = MockService::new("reconfigure", with_settings());
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(40), session(41)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    supervisor.reconcile().await.unwrap();
    let mut replacement = with_settings();
    replacement.plugins[0].activation_epoch += 1;
    service.update_profile(replacement);
    supervisor.reconcile().await.unwrap();
    let pids = pids.lock().unwrap().clone();
    assert_eq!(pids.len(), 2);
    assert!(process_is_absent(pids[0]));
    assert!(fixture.captured_frames().iter().any(|capture| {
        capture["frame"]["type"] == "capability_reply" && capture["frame"]["kind"] == "get_settings"
    }));
    assert!(!fixture.violation_file.exists());
    supervisor.shutdown().await.unwrap();
    assert!(process_is_absent(pids[1]));
}

#[cfg(unix)]
#[tokio::test]
async fn queued_reconcile_after_cancelled_cold_activation_uses_current_authority() {
    let fixture = HostFixture::new(
        "cold-reconcile",
        json!({"loads_by_launch": [1, 1], "shutdown": "graceful"}),
    );
    let service = MockService::new(
        "cold-reconcile",
        chain_profile(1, PluginRuntimeState::Starting),
    );
    let plugin_id = service.lock().profile.plugins[0].plugin_id.clone();
    let entered = Arc::new(Semaphore::new(0));
    let release = Arc::new(Semaphore::new(0));
    service.lock().source_gate = Some((Arc::clone(&entered), Arc::clone(&release)));
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = Arc::new(PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(42), session(43)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    ));
    let caller = Arc::clone(&supervisor);
    let enabling = tokio::spawn(async move { caller.reconcile().await });
    tokio::time::timeout(Duration::from_secs(3), entered.acquire())
        .await
        .expect("actor is preparing the cold host")
        .unwrap()
        .forget();
    enabling.abort();
    assert!(enabling.await.unwrap_err().is_cancelled());

    let mut queued = std::pin::pin!(supervisor.reconcile());
    std::future::poll_fn(|cx| {
        assert!(queued.as_mut().poll(cx).is_pending());
        std::task::Poll::Ready(())
    })
    .await;
    release.add_permits(1);
    let live = queued
        .await
        .expect("queued read must not try to activate twice");
    assert_eq!(
        live.host_session_id.unwrap().to_string(),
        session(42).to_string()
    );
    assert_eq!(live.admitting_plugins, vec![plugin_id.clone()]);
    assert_eq!(service.lock().counts.activations, 1);

    let mut disabled = chain_profile(1, PluginRuntimeState::Disabled);
    disabled.plugins[0].activation_epoch += 1;
    disabled.plugins[0].desired_enabled = false;
    service.update_profile(disabled);
    assert_eq!(
        supervisor.reconcile().await.unwrap(),
        PluginRuntimeSnapshot::dormant()
    );
    assert!(process_is_absent(pids.lock().unwrap()[0]));

    let mut replacement = chain_profile(1, PluginRuntimeState::Starting);
    replacement.plugins[0].package_generation += 1;
    replacement.plugins[0].activation_epoch += 2;
    service.update_profile(replacement);
    let live = supervisor.reconcile().await.unwrap();
    assert_eq!(
        live.host_session_id.unwrap().to_string(),
        session(43).to_string()
    );
    assert_eq!(live.admitting_plugins, vec![plugin_id]);
    assert_eq!(service.lock().counts.activations, 2);
    assert!(!fixture.violation_file.exists());
    supervisor.shutdown().await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn stopping_actor_blocks_reconcile_until_the_child_is_reaped() {
    let fixture = HostFixture::new("stop-reconcile", json!({"loads": 1, "shutdown": "forced"}));
    let service = MockService::new(
        "stop-reconcile",
        chain_profile(1, PluginRuntimeState::Active),
    );
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = Arc::new(PluginRuntimeSupervisor::for_test(
        service,
        fixture.policy(vec![session(45)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    ));
    supervisor.reconcile().await.unwrap();

    let stopping = Arc::clone(&supervisor);
    let stop = tokio::spawn(async move { stopping.shutdown().await });
    wait_for_captured_frame(&fixture, "shutdown", None).await;
    assert_eq!(
        supervisor.reconcile().await,
        Err(PluginRuntimeError::Closed)
    );
    assert_eq!(pids.lock().unwrap().len(), 1);
    assert_eq!(stop.await.unwrap(), Err(PluginRuntimeError::Closed));
    assert!(process_is_absent(pids.lock().unwrap()[0]));
    assert!(!fixture.violation_file.exists());
}

#[cfg(unix)]
#[tokio::test]
async fn retained_invocation_handle_cannot_own_the_actor_or_child_lifetime() {
    let fixture = HostFixture::new(
        "retained-handle",
        json!({"loads": 1, "invoke": "hold", "cancel": "cancelled"}),
    );
    let service = MockService::new(
        "retained-handle",
        chain_profile(1, PluginRuntimeState::Active),
    );
    let plugin = service.lock().profile.plugins[0].clone();
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service,
        fixture.policy(vec![session(46)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    supervisor.reconcile().await.unwrap();
    let handle = supervisor.invoke(dispatch(&plugin, 46)).await.unwrap();

    drop(supervisor);
    wait_pids_reaped(&fixture.pid_file).await;
    assert!(matches!(
        handle.outcome().await.unwrap(),
        InvocationOutcome::Cancelled
    ));
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[cfg(unix)]
#[tokio::test]
async fn duplicate_operation_id_is_rejected_across_two_plugins() {
    let fixture = HostFixture::new(
        "duplicate-operation",
        json!({"loads": 2, "invoke": "hold", "cancel": "cancelled"}),
    );
    let service = MockService::new(
        "duplicate-operation",
        chain_profile(2, PluginRuntimeState::Active),
    );
    let gate = Arc::new(Semaphore::new(0));
    service.set_reserve_gate(Arc::clone(&gate));
    let plugins = service.lock().profile.plugins.clone();
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(47)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    supervisor.reconcile().await.unwrap();
    let first = supervisor.invoke(dispatch(&plugins[0], 47)).await.unwrap();
    service.wait_reservation().await;
    let mut live_collision = dispatch(&plugins[1], 48);
    live_collision.operation_id = operation(47);
    assert!(matches!(
        supervisor.invoke(live_collision).await,
        Err(PluginRuntimeError::AuthorityRejected)
    ));
    first.cancel();
    let mut cancelled_collision = dispatch(&plugins[1], 49);
    cancelled_collision.operation_id = operation(47);
    assert!(matches!(
        supervisor.invoke(cancelled_collision).await,
        Err(PluginRuntimeError::AuthorityRejected)
    ));
    assert_eq!(service.lock().counts.reservations, 1);
    gate.add_permits(1);
    service.wait_completion().await;
    assert!(matches!(
        first.outcome().await.unwrap(),
        InvocationOutcome::Cancelled
    ));
    wait_active_invocations(&supervisor, 0).await;
    supervisor.shutdown().await.unwrap();
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[cfg(unix)]
#[tokio::test]
async fn parent_four_total_and_per_plugin_limits_hold_without_child_trust() {
    let fixture = HostFixture::new(
        "parent-limits",
        json!({"loads": 4, "invoke": "hold", "cancel": "cancelled"}),
    );
    let service = MockService::new(
        "parent-limits",
        chain_profile(4, PluginRuntimeState::Active),
    );
    let plugins = service.lock().profile.plugins.clone();
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(50)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    supervisor.reconcile().await.unwrap();
    let first = supervisor.invoke(dispatch(&plugins[0], 100)).await.unwrap();
    assert!(matches!(
        supervisor.invoke(dispatch(&plugins[0], 101)).await,
        Err(PluginRuntimeError::PluginBusy)
    ));
    let second = supervisor.invoke(dispatch(&plugins[1], 102)).await.unwrap();
    let third = supervisor.invoke(dispatch(&plugins[2], 103)).await.unwrap();
    let fourth = supervisor.invoke(dispatch(&plugins[3], 104)).await.unwrap();
    assert!(matches!(
        supervisor.invoke(dispatch(&plugins[0], 105)).await,
        Err(PluginRuntimeError::InvocationLimit)
    ));
    assert_eq!(supervisor.snapshot().await.unwrap().active_invocations, 4);
    wait_for_captured_invocations(&fixture, &[100, 102, 103, 104]).await;
    for invocation in [first, second, third, fourth] {
        invocation.cancel();
        assert!(matches!(
            invocation.outcome().await.unwrap(),
            InvocationOutcome::Cancelled
        ));
    }
    supervisor.shutdown().await.unwrap();
    assert!(service.lock().fence_requests.is_empty());
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[cfg(unix)]
#[tokio::test]
async fn stale_invocation_completion_cas_fences_and_reaps_without_graph_mutation() {
    let fixture = HostFixture::new("stale-completion", json!({"loads": 1, "invoke": "success"}));
    let service = MockService::new(
        "stale-completion",
        chain_profile(1, PluginRuntimeState::Active),
    );
    service.lock().fail_completion = true;
    let plugin = service.lock().profile.plugins[0].clone();
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(59)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    supervisor.reconcile().await.unwrap();
    assert!(matches!(
        supervisor
            .invoke(dispatch(&plugin, 199))
            .await
            .unwrap()
            .outcome()
            .await
            .unwrap(),
        InvocationOutcome::Failed(InvocationFailure::AuthorityRejected)
    ));
    service.wait_completion().await;
    assert_eq!(
        supervisor.snapshot().await.unwrap().lifecycle,
        PluginRuntimeLifecycle::Fenced
    );
    wait_pids_reaped(&fixture.pid_file).await;
    assert!(service.lock().fence_requests.is_empty());
}

#[cfg(unix)]
#[tokio::test]
async fn starting_catch_up_delivers_represented_events_and_skips_only_irrelevant_events() {
    let fixture = HostFixture::new("catch-up", json!({"loads": 1}));
    let mut plugin = installed_plugin("catch-up", 1, 10, PluginRuntimeState::Starting, Vec::new());
    plugin.manifest.subscriptions = vec![EventKind::TaskCreated];
    plugin
        .granted_capabilities
        .push(Capability::EventsSubscribe);
    plugin.manifest.permissions.push(Permission {
        capability: Capability::EventsSubscribe,
        scope: PermissionScope::Events(EventScope {
            event_kinds: vec![EventKind::TaskCreated],
        }),
    });
    let service = MockService::new("catch-up", profile(vec![plugin.clone()], vec!["catch-up"]));
    {
        let mut state = service.lock();
        state.catch_up_events = vec![
            represented_task_event(1),
            catch_up_event(2, "fixture.changed"),
        ];
        state.sync_revision = 2;
    }
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(57)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );

    let result = supervisor.reconcile().await;
    assert!(
        result.is_ok(),
        "catch-up failed: {result:?}; counts: {:?}; frames: {:?}",
        service.lock().counts,
        fixture.captured_frames()
    );
    let snapshot = result.unwrap();
    assert_eq!(snapshot.admitting_plugins, vec![plugin.plugin_id]);
    {
        let state = service.lock();
        assert_eq!(state.cursor_revision, 2);
        assert_eq!(state.counts.reservations, 1);
        assert_eq!(state.counts.completions, 1);
        assert_eq!(state.counts.verified_skips, 1);
        assert_eq!(state.counts.activations, 1);
    }
    let kinds: Vec<_> = fixture
        .captured_frames()
        .into_iter()
        .filter(|capture| capture["frame"]["type"] == "invoke")
        .filter_map(|capture| capture["frame"]["kind"].as_str().map(str::to_owned))
        .collect();
    assert_eq!(kinds, ["handle_event", "activate"]);

    supervisor.shutdown().await.unwrap();
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[cfg(unix)]
#[tokio::test]
async fn starting_catch_up_guest_failure_uses_plugin_health_not_active_completion() {
    let fixture = HostFixture::new(
        "catch-up-guest-failure",
        json!({
            "loads": 1,
            "invoke_modes": {"catch-up-failure": "guest_error"}
        }),
    );
    let mut plugin = installed_plugin(
        "catch-up-failure",
        1,
        10,
        PluginRuntimeState::Starting,
        Vec::new(),
    );
    plugin.manifest.subscriptions = vec![EventKind::TaskCreated];
    plugin
        .granted_capabilities
        .push(Capability::EventsSubscribe);
    plugin.manifest.permissions.push(Permission {
        capability: Capability::EventsSubscribe,
        scope: PermissionScope::Events(EventScope {
            event_kinds: vec![EventKind::TaskCreated],
        }),
    });
    let service = MockService::new(
        "catch-up-guest-failure",
        profile(vec![plugin], vec!["catch-up-failure"]),
    );
    {
        let mut state = service.lock();
        state.catch_up_events = vec![represented_task_event(1)];
        state.sync_revision = 1;
    }
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(85)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );

    let snapshot = supervisor.reconcile().await.unwrap();
    assert!(snapshot.admitting_plugins.is_empty());
    {
        let state = service.lock();
        assert_eq!(state.counts.completions, 0);
        assert_eq!(state.counts.failures, 1);
        assert_eq!(
            state.failure_requests[0].cause,
            PluginAttemptFailureCause::GuestTrap
        );
        assert!(state.fence_requests.is_empty());
        assert_eq!(
            state.profile.plugins[0].runtime_state,
            PluginRuntimeState::Degraded
        );
    }

    supervisor.shutdown().await.unwrap();
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[cfg(unix)]
#[tokio::test]
async fn active_event_worker_delivers_subscribed_work_and_skips_cursor_only_work() {
    let fixture = HostFixture::new("active-events", json!({"loads": 1}));
    let mut plugin = installed_plugin(
        "active-events",
        1,
        10,
        PluginRuntimeState::Active,
        Vec::new(),
    );
    plugin.manifest.subscriptions = vec![EventKind::TaskCreated];
    plugin
        .granted_capabilities
        .push(Capability::EventsSubscribe);
    plugin.manifest.permissions.push(Permission {
        capability: Capability::EventsSubscribe,
        scope: PermissionScope::Events(EventScope {
            event_kinds: vec![EventKind::TaskCreated],
        }),
    });
    let service = MockService::new(
        "active-events",
        profile(vec![plugin.clone()], vec!["active-events"]),
    );
    {
        let mut state = service.lock();
        state.catch_up_events = vec![represented_task_event(1), active_cursor_only_event(2)];
        state.sync_revision = 2;
    }
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(57)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );

    let result = supervisor.reconcile().await;
    assert!(
        result.is_ok(),
        "active catch-up failed with {result:?}; service state: {:?}",
        service.lock().counts
    );
    let snapshot = result.unwrap();
    assert_eq!(snapshot.admitting_plugins, vec![plugin.plugin_id]);
    assert_eq!(supervisor.reconcile().await.unwrap(), snapshot);
    {
        let state = service.lock();
        assert_eq!(state.cursor_revision, 2);
        assert_eq!(state.counts.reservations, 1);
        assert_eq!(state.counts.completions, 1);
        assert_eq!(state.counts.verified_skips, 1);
        assert_eq!(state.counts.activations, 0);
    }
    let kinds: Vec<_> = fixture
        .captured_frames()
        .into_iter()
        .filter(|capture| capture["frame"]["type"] == "invoke")
        .filter_map(|capture| capture["frame"]["kind"].as_str().map(str::to_owned))
        .collect();
    assert_eq!(kinds, ["activate", "handle_event"]);

    supervisor.shutdown().await.unwrap();
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[cfg(unix)]
#[tokio::test]
async fn invalidating_starting_catch_up_restarts_with_resync_before_admission() {
    let fixture = HostFixture::new(
        "catch-up-invalidating",
        json!({"loads_by_launch": [1, 1], "shutdown": "graceful"}),
    );
    let plugin = installed_plugin(
        "catch-up-invalidating",
        1,
        10,
        PluginRuntimeState::Starting,
        Vec::new(),
    );
    let service = MockService::new(
        "catch-up-invalidating",
        profile(vec![plugin.clone()], vec!["catch-up-invalidating"]),
    );
    {
        let mut state = service.lock();
        state.catch_up_events = vec![catch_up_event(1, EventType::TASK_MOVED)];
        state.sync_revision = 1;
    }
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(58), session(158)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );

    let snapshot = supervisor.reconcile().await.unwrap();
    assert_eq!(snapshot.lifecycle, PluginRuntimeLifecycle::Running);
    assert_eq!(snapshot.admitting_plugins, vec![plugin.plugin_id.clone()]);
    {
        let state = service.lock();
        assert_eq!(state.cursor_revision, 1);
        // Only the fresh replacement session reserves the resync invocation. The
        // invalidating retained event itself is never dispatched to the guest.
        assert_eq!(state.counts.reservations, 1);
        assert_eq!(state.counts.completions, 0);
        assert_eq!(state.counts.verified_skips, 0);
        assert_eq!(state.counts.invalidating_events, 1);
        assert_eq!(
            state.invalidating_modes,
            [junban_app::PluginDeliveryMode::StartingCatchUp]
        );
        assert_eq!(state.counts.activations, 1);
        assert!(state.fence_requests.is_empty());
        assert_eq!(
            state.profile.plugins[0].activation_epoch,
            plugin.activation_epoch + 1
        );
        assert_eq!(
            state.profile.plugins[0].runtime_state,
            PluginRuntimeState::Active
        );
    }
    let invokes: Vec<_> = fixture
        .captured_frames()
        .into_iter()
        .filter(|capture| capture["frame"]["type"] == "invoke")
        .map(|capture| {
            (
                capture["launch"].as_u64().unwrap(),
                capture["frame"]["kind"].as_str().unwrap().to_owned(),
            )
        })
        .collect();
    assert!(!invokes.iter().any(|(_, kind)| kind == "handle_event"));
    assert!(invokes.iter().all(|(launch, _)| *launch == 1));
    assert_eq!(invokes.last(), Some(&(1, "activate".to_owned())));
    assert!(
        invokes[..invokes.len() - 1]
            .iter()
            .all(|(_, kind)| kind == "resync")
    );

    supervisor.shutdown().await.unwrap();
    let pids = pids.lock().unwrap();
    assert_eq!(pids.len(), 2);
    assert!(pids.iter().copied().all(process_is_absent));
}

#[cfg(unix)]
#[tokio::test]
async fn retention_loss_replaces_the_child_session_without_fencing_the_new_authority() {
    let fixture = HostFixture::new(
        "retention-loss",
        json!({"loads_by_launch": [1, 1], "shutdown": "graceful"}),
    );
    let service = MockService::new(
        "retention-loss",
        chain_profile(1, PluginRuntimeState::Starting),
    );
    let original = service.lock().profile.plugins[0].clone();
    {
        let mut state = service.lock();
        state.retention_lost = true;
        state.sync_revision = 1;
    }
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(59), session(60)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );

    let snapshot = supervisor.reconcile().await.unwrap();
    assert_eq!(snapshot.lifecycle, PluginRuntimeLifecycle::Running);
    assert_eq!(snapshot.admitting_plugins, vec![original.plugin_id.clone()]);
    {
        let state = service.lock();
        assert_eq!(state.counts.retention_losses, 1);
        assert_eq!(
            state.retention_modes,
            [junban_app::PluginDeliveryMode::StartingCatchUp]
        );
        assert!(state.fence_requests.is_empty());
        assert_eq!(state.counts.activations, 1);
        let current = &state.profile.plugins[0];
        assert_eq!(current.package_generation, original.package_generation);
        assert_eq!(current.activation_epoch, original.activation_epoch + 1);
        assert_eq!(current.runtime_state, PluginRuntimeState::Active);
    }
    supervisor.shutdown().await.unwrap();
    let pids = pids.lock().unwrap();
    assert_eq!(pids.len(), 2);
    assert!(pids.iter().copied().all(process_is_absent));
}

#[cfg(unix)]
#[tokio::test]
async fn active_retention_loss_uses_active_authority_then_restarts_from_resync() {
    let fixture = HostFixture::new(
        "active-retention-loss",
        json!({"loads_by_launch": [1, 1], "shutdown": "graceful"}),
    );
    let service = MockService::new(
        "active-retention-loss",
        chain_profile(1, PluginRuntimeState::Active),
    );
    let original = service.lock().profile.plugins[0].clone();
    {
        let mut state = service.lock();
        state.retention_lost = true;
        state.sync_revision = 1;
    }
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(84), session(85)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );

    let snapshot = supervisor.reconcile().await.unwrap();
    assert_eq!(snapshot.admitting_plugins, vec![original.plugin_id]);
    {
        let state = service.lock();
        assert_eq!(state.counts.retention_losses, 1);
        assert_eq!(
            state.retention_modes,
            [junban_app::PluginDeliveryMode::Active]
        );
        assert!(state.fence_requests.is_empty());
        assert_eq!(
            state.profile.plugins[0].activation_epoch,
            original.activation_epoch + 1
        );
        assert_eq!(
            state.profile.plugins[0].runtime_state,
            PluginRuntimeState::Active
        );
    }
    supervisor.shutdown().await.unwrap();
    assert_eq!(pids.lock().unwrap().len(), 2);
    wait_pids_reaped(&fixture.pid_file).await;
}

#[cfg(unix)]
#[tokio::test]
async fn resync_guest_failure_is_plugin_local_and_does_not_stall_the_graph() {
    let fixture = HostFixture::new(
        "resync-guest-failure",
        json!({
            "loads": 2,
            "invoke_modes": {
                "plugin-00": "guest_error",
                "plugin-01": "success"
            }
        }),
    );
    let first = installed_plugin("plugin-00", 1, 10, PluginRuntimeState::Starting, Vec::new());
    let second = installed_plugin("plugin-01", 1, 10, PluginRuntimeState::Starting, Vec::new());
    let service = MockService::new(
        "resync-guest-failure",
        profile(
            vec![first.clone(), second.clone()],
            vec!["plugin-00", "plugin-01"],
        ),
    );
    service
        .lock()
        .resync_required
        .insert(first.plugin_id.clone());
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(84)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );

    let snapshot = supervisor.reconcile().await.unwrap();
    assert_eq!(snapshot.admitting_plugins, [second.plugin_id]);
    {
        let state = service.lock();
        assert_eq!(state.counts.failures, 1);
        assert_eq!(
            state.failure_requests[0].cause,
            PluginAttemptFailureCause::GuestTrap
        );
        assert!(state.fence_requests.is_empty());
        assert_eq!(
            state.profile.plugins[0].runtime_state,
            PluginRuntimeState::Degraded
        );
        assert_eq!(
            state.profile.plugins[1].runtime_state,
            PluginRuntimeState::Active
        );
    }

    supervisor.shutdown().await.unwrap();
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[cfg(unix)]
#[tokio::test]
async fn retention_loss_teardown_failure_fences_the_refreshed_graph_once() {
    let fixture = HostFixture::new(
        "retention-loss-forced",
        json!({"loads": 1, "shutdown": "forced"}),
    );
    let service = MockService::new(
        "retention-loss-forced",
        chain_profile(1, PluginRuntimeState::Starting),
    );
    let original = service.lock().profile.plugins[0].clone();
    {
        let mut state = service.lock();
        state.retention_lost = true;
        state.sync_revision = 1;
    }
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(61)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );

    assert!(matches!(
        supervisor.reconcile().await,
        Err(PluginRuntimeError::SessionLost | PluginRuntimeError::Fenced)
    ));
    service.wait_fence().await;
    {
        let state = service.lock();
        assert_eq!(state.counts.retention_losses, 1);
        assert_eq!(
            state.retention_modes,
            [junban_app::PluginDeliveryMode::StartingCatchUp]
        );
        assert_eq!(state.fence_requests.len(), 1);
        assert_eq!(state.fence_requests[0].entries.len(), 1);
        assert_eq!(
            state.fence_requests[0].entries[0].activation_epoch,
            original.activation_epoch + 1
        );
        let current = &state.profile.plugins[0];
        assert_eq!(current.activation_epoch, original.activation_epoch + 2);
        assert_eq!(current.runtime_state, PluginRuntimeState::Degraded);
    }
    assert!(process_is_absent(pids.lock().unwrap()[0]));
    assert_eq!(
        supervisor.reconcile().await.unwrap(),
        PluginRuntimeSnapshot::dormant()
    );
    assert_eq!(service.lock().fence_requests.len(), 1);
}

#[cfg(unix)]
#[tokio::test]
async fn resync_and_stale_activation_cas_never_open_admission() {
    let fixture = HostFixture::new(
        "resync-cas",
        json!({"loads_by_launch": [1, 1], "shutdown": "graceful"}),
    );
    let service = MockService::new("resync-cas", chain_profile(1, PluginRuntimeState::Starting));
    let plugin_id = service.lock().profile.plugins[0].plugin_id.clone();
    service.lock().resync_required.insert(plugin_id.clone());
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(60), session(61)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    let snapshot = supervisor.reconcile().await.unwrap();
    assert_eq!(snapshot.admitting_plugins, vec![plugin_id.clone()]);
    assert_eq!(service.lock().counts.activations, 1);
    supervisor.shutdown().await.unwrap();

    service.lock().resync_required.clear();
    service.lock().fail_activation = true;
    service.update_profile(chain_profile(1, PluginRuntimeState::Starting));
    assert_eq!(
        supervisor.reconcile().await,
        Err(PluginRuntimeError::AuthorityRejected)
    );
    assert_eq!(
        supervisor.snapshot().await.unwrap().lifecycle,
        PluginRuntimeLifecycle::Fenced
    );
    wait_pids_reaped(&fixture.pid_file).await;
}

#[cfg(unix)]
#[tokio::test]
async fn plugin_local_failure_keeps_the_sibling_and_process_alive() {
    let fixture = HostFixture::new(
        "plugin-local",
        json!({
            "loads": 2,
            "invoke_modes": {"plugin-00": "guest_error", "plugin-01": "success"}
        }),
    );
    let service = MockService::new("plugin-local", chain_profile(2, PluginRuntimeState::Active));
    let plugins = service.lock().profile.plugins.clone();
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(70)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    supervisor.reconcile().await.unwrap();
    let pid = pids.lock().unwrap()[0];
    let outcome = supervisor
        .invoke(dispatch(&plugins[0], 300))
        .await
        .unwrap()
        .outcome()
        .await
        .unwrap();
    assert!(matches!(
        outcome,
        InvocationOutcome::Failed(InvocationFailure::GuestTrap)
    ));
    service.wait_failure().await;
    service.wait_completion().await;
    let snapshot = supervisor.snapshot().await.unwrap();
    assert_eq!(snapshot.graph_size, 2);
    assert_eq!(
        snapshot.admitting_plugins,
        vec![plugins[1].plugin_id.clone()]
    );
    assert!(!process_is_absent(pid));
    let sibling = supervisor
        .invoke(dispatch(&plugins[1], 301))
        .await
        .unwrap()
        .outcome()
        .await
        .unwrap();
    assert!(matches!(sibling, InvocationOutcome::Completed(_)));
    assert!(service.lock().fence_requests.is_empty());
    supervisor.shutdown().await.unwrap();
    assert!(process_is_absent(pid));
}

#[cfg(unix)]
#[tokio::test]
async fn starting_dependency_waits_without_graph_fencing_after_provider_failure() {
    let base = installed_plugin(
        "dependency-base",
        1,
        10,
        PluginRuntimeState::Starting,
        Vec::new(),
    );
    let dependent = installed_plugin(
        "dependency-client",
        2,
        10,
        PluginRuntimeState::Starting,
        vec![Dependency {
            id: "dependency-base".to_owned(),
            requirement: "^1.0.0".to_owned(),
            services: Vec::new(),
        }],
    );
    let service = MockService::new(
        "dependency-local-failure",
        profile(
            vec![dependent.clone(), base.clone()],
            vec!["dependency-base", "dependency-client"],
        ),
    );
    let fixture = HostFixture::new(
        "dependency-local-failure",
        json!({
            "loads": 2,
            "activate_modes": {"dependency-base": "guest_error"},
            "invoke_modes": {
                "dependency-base": "guest_error",
                "dependency-client": "success"
            }
        }),
    );
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(87)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );

    let snapshot = supervisor.reconcile().await.unwrap();
    assert!(snapshot.admitting_plugins.is_empty());
    {
        let state = service.lock();
        assert_eq!(state.counts.failures, 1);
        assert!(state.fence_requests.is_empty());
        assert_eq!(
            state
                .profile
                .plugins
                .iter()
                .find(|plugin| plugin.plugin_id == base.plugin_id)
                .unwrap()
                .runtime_state,
            PluginRuntimeState::Degraded
        );
        assert_eq!(
            state
                .profile
                .plugins
                .iter()
                .find(|plugin| plugin.plugin_id == dependent.plugin_id)
                .unwrap()
                .runtime_state,
            PluginRuntimeState::Starting
        );
    }
    let invoked_plugins: Vec<_> = fixture
        .captured_frames()
        .into_iter()
        .filter(|capture| capture["frame"]["type"] == "invoke")
        .filter_map(|capture| {
            capture["frame"]["fence"]["plugin_id"]
                .as_str()
                .map(str::to_owned)
        })
        .collect();
    assert_eq!(invoked_plugins, ["dependency-base".to_owned()]);

    supervisor.shutdown().await.unwrap();
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[cfg(unix)]
fn assert_replacement_activates_only_after_resync(frames: &[Value]) {
    let mut invokes = frames
        .iter()
        .rev()
        .filter(|capture| capture["frame"]["type"] == "invoke");
    let activation = invokes.next().expect("replacement must activate");
    assert_eq!(activation["launch"], 1);
    assert_eq!(activation["frame"]["kind"], "activate");
    let mut resyncs = 0;
    for capture in invokes {
        assert_eq!(capture["launch"], 1);
        assert_eq!(capture["frame"]["kind"], "resync");
        resyncs += 1;
    }
    assert!(resyncs > 0, "activation must follow resync");
}

#[cfg(unix)]
#[tokio::test]
async fn sqlite_retention_loss_rotates_then_resyncs_without_rerunning_guest_work() {
    let profile_dir = unique_root("sqlite-retention-loss");
    let owner = ProfileOwner::open(&profile_dir).unwrap();
    seed_sqlite_active_plugins(&profile_dir, 1);
    seed_sqlite_retention_gap(&profile_dir);
    let runtime = SqliteRuntimeService::new(
        sqlite_app_service(&owner),
        profile_dir.join("runtime-sources"),
    );
    let initial = runtime
        .service
        .get_installed_plugin_profile()
        .await
        .unwrap();
    let plugin = initial.plugins[0].clone();
    assert_eq!(plugin.runtime_state, PluginRuntimeState::Starting);
    let fixture = HostFixture::new(
        "sqlite-retention-loss",
        json!({"loads_by_launch": [1, 1], "shutdown": "graceful"}),
    );
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        runtime.clone(),
        fixture.policy(vec![session(82), session(83)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );

    let snapshot = supervisor.reconcile().await.unwrap();
    assert_eq!(snapshot.admitting_plugins, vec![plugin.plugin_id.clone()]);
    let current = runtime
        .service
        .get_installed_plugin_profile()
        .await
        .unwrap();
    let current = &current.plugins[0];
    assert_eq!(current.activation_epoch, plugin.activation_epoch + 1);
    assert_eq!(current.runtime_state, PluginRuntimeState::Active);
    let cursor = runtime
        .service
        .get_plugin_cursor(plugin.plugin_id.clone())
        .await
        .unwrap();
    assert_eq!(cursor.revision, 4);
    assert!(!cursor.resync_required);
    assert!(runtime.fence_requests.lock().unwrap().is_empty());

    assert_replacement_activates_only_after_resync(&fixture.captured_frames());

    let connection = Connection::open(profile_dir.join("junban.sqlite3")).unwrap();
    let (receipt_count, raw_session_count): (i64, i64) = connection
        .query_row(
            "SELECT COUNT(*), COALESCE(SUM(INSTR(request_json, ?1) > 0), 0)
             FROM operation_receipts
             WHERE request_json LIKE '%\"op\":\"mark_plugin_retention_loss\"%'",
            [session(82).to_string()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(receipt_count, 1);
    assert_eq!(raw_session_count, 0);

    supervisor.shutdown().await.unwrap();
    assert_eq!(pids.lock().unwrap().len(), 2);
    wait_pids_reaped(&fixture.pid_file).await;
    drop(supervisor);
    drop(runtime);
    drop(owner);
    fs::remove_dir_all(profile_dir).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn sqlite_resync_final_tail_invalidation_restarts_at_a_fresh_head_then_activates() {
    let profile_dir = unique_root("sqlite-resync-final-restart");
    let owner = ProfileOwner::open(&profile_dir).unwrap();
    seed_sqlite_active_plugins(&profile_dir, 1);
    seed_sqlite_retention_gap(&profile_dir);
    let runtime = SqliteRuntimeService::new(
        sqlite_app_service(&owner),
        profile_dir.join("runtime-sources"),
    );
    let injected = Arc::new(AtomicBool::new(false));
    let injected_for_hook = Arc::clone(&injected);
    let profile_for_hook = profile_dir.clone();
    runtime.set_before_resync_finalize(Box::new(move || {
        assert_sqlite_one_effect_committing_resync(&profile_for_hook);
        if !injected_for_hook.swap(true, Ordering::AcqRel) {
            append_sqlite_invalidating_event(&profile_for_hook);
        }
    }));
    let fixture = HostFixture::new(
        "sqlite-resync-final-restart",
        json!({"loads_by_launch": [1, 1]}),
    );
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        runtime.clone(),
        fixture.policy(vec![session(180), session(185)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );

    let result = supervisor.reconcile().await;
    assert!(
        result.is_ok(),
        "resync restart failed: {result:?}; frames: {:?}",
        fixture.captured_frames()
    );
    let snapshot = result.unwrap();
    assert_eq!(snapshot.lifecycle, PluginRuntimeLifecycle::Running);
    assert_eq!(snapshot.admitting_plugins.len(), 1);
    assert!(injected.load(Ordering::Acquire));
    let current = runtime
        .service
        .get_installed_plugin_profile()
        .await
        .unwrap();
    assert_eq!(current.plugins[0].runtime_state, PluginRuntimeState::Active);
    assert_eq!(current.plugins[0].failure_count, 0);
    assert!(runtime.fence_requests.lock().unwrap().is_empty());
    let frames = fixture.captured_frames();
    let resync_invocations = frames
        .iter()
        .filter(|capture| {
            capture["frame"]["type"] == "invoke" && capture["frame"]["kind"] == "resync"
        })
        .count();
    let mut resync_operations: Vec<_> = frames
        .iter()
        .filter(|capture| {
            capture["frame"]["type"] == "invoke" && capture["frame"]["kind"] == "resync"
        })
        .map(|capture| capture["frame"]["fence"]["invocation_id"].as_str().unwrap())
        .collect();
    resync_operations.sort_unstable();
    resync_operations.dedup();
    assert_eq!(
        resync_operations.len(),
        2,
        "expected two fresh resync operations from {resync_invocations} calls"
    );
    assert_eq!(resync_invocations, 10);
    assert_replacement_activates_only_after_resync(&frames);
    let connection = Connection::open(profile_dir.join("junban.sqlite3")).unwrap();
    assert_eq!(
        connection
            .query_row::<i64, _, _>("SELECT COUNT(*) FROM plugin_invocations", [], |row| {
                row.get(0)
            })
            .unwrap(),
        0
    );

    supervisor.shutdown().await.unwrap();
    wait_pids_reaped(&fixture.pid_file).await;
    drop(supervisor);
    drop(runtime);
    drop(owner);
    fs::remove_dir_all(profile_dir).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn sqlite_repeated_resync_final_invalidation_stops_at_the_fresh_head_bound() {
    let profile_dir = unique_root("sqlite-resync-final-bound");
    let owner = ProfileOwner::open(&profile_dir).unwrap();
    seed_sqlite_active_plugins(&profile_dir, 1);
    seed_sqlite_retention_gap(&profile_dir);
    let runtime = SqliteRuntimeService::new(
        sqlite_app_service(&owner),
        profile_dir.join("runtime-sources"),
    );
    let injections = Arc::new(AtomicU64::new(0));
    let injections_for_hook = Arc::clone(&injections);
    let profile_for_hook = profile_dir.clone();
    runtime.set_before_resync_finalize(Box::new(move || {
        assert_sqlite_one_effect_committing_resync(&profile_for_hook);
        append_sqlite_invalidating_event(&profile_for_hook);
        injections_for_hook.fetch_add(1, Ordering::AcqRel);
    }));
    let fixture = HostFixture::new(
        "sqlite-resync-final-bound",
        json!({"loads_by_launch": [1, 1]}),
    );
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        runtime.clone(),
        fixture.policy(vec![session(186), session(187)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );

    assert_eq!(
        supervisor.reconcile().await.unwrap_err(),
        PluginRuntimeError::SessionLost
    );
    let snapshot = supervisor.snapshot().await.unwrap();
    assert!(snapshot.admitting_plugins.is_empty());
    assert_eq!(snapshot.graph_size, 1);
    assert_eq!(injections.load(Ordering::Acquire), 3);
    let current = runtime
        .service
        .get_installed_plugin_profile()
        .await
        .unwrap();
    assert_eq!(
        current.plugins[0].runtime_state,
        PluginRuntimeState::Starting
    );
    assert_eq!(current.plugins[0].failure_count, 0);
    assert_eq!(current.plugins[0].last_error_code, None);
    assert!(runtime.fence_requests.lock().unwrap().is_empty());
    let frames = fixture.captured_frames();
    let mut resync_operations: Vec<_> = frames
        .iter()
        .filter(|capture| {
            capture["frame"]["type"] == "invoke" && capture["frame"]["kind"] == "resync"
        })
        .map(|capture| capture["frame"]["fence"]["invocation_id"].as_str().unwrap())
        .collect();
    assert_eq!(resync_operations.len(), 15);
    resync_operations.sort_unstable();
    resync_operations.dedup();
    assert_eq!(resync_operations.len(), 3);
    let connection = Connection::open(profile_dir.join("junban.sqlite3")).unwrap();
    assert_eq!(
        connection
            .query_row::<i64, _, _>("SELECT COUNT(*) FROM plugin_invocations", [], |row| {
                row.get(0)
            })
            .unwrap(),
        0
    );

    assert_eq!(
        supervisor.shutdown().await.unwrap_err(),
        PluginRuntimeError::Fenced
    );
    assert_eq!(
        supervisor.reconcile().await.unwrap_err(),
        PluginRuntimeError::Fenced
    );
    wait_pids_reaped(&fixture.pid_file).await;
    drop(supervisor);
    drop(runtime);
    drop(owner);
    fs::remove_dir_all(profile_dir).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn sqlite_invalidating_event_rotates_and_resyncs_back_to_active() {
    let profile_dir = unique_root("sqlite-invalidating-resync");
    let owner = ProfileOwner::open(&profile_dir).unwrap();
    seed_sqlite_active_plugins(&profile_dir, 1);
    seed_sqlite_invalidating_event(&profile_dir);
    let runtime = SqliteRuntimeService::new(
        sqlite_app_service(&owner),
        profile_dir.join("runtime-sources"),
    );
    let initial_epoch = runtime
        .service
        .get_installed_plugin_profile()
        .await
        .unwrap()
        .plugins[0]
        .activation_epoch;
    let fixture = HostFixture::new(
        "sqlite-invalidating-resync",
        json!({"loads_by_launch": [1, 1], "shutdown": "graceful"}),
    );
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        runtime.clone(),
        fixture.policy(vec![session(188), session(189)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );

    let snapshot = supervisor.reconcile().await.unwrap();
    assert_eq!(snapshot.lifecycle, PluginRuntimeLifecycle::Running);
    assert_eq!(snapshot.admitting_plugins.len(), 1);
    let current = runtime
        .service
        .get_installed_plugin_profile()
        .await
        .unwrap();
    assert_eq!(current.plugins[0].activation_epoch, initial_epoch + 1);
    assert_eq!(current.plugins[0].runtime_state, PluginRuntimeState::Active);
    assert_eq!(current.plugins[0].failure_count, 0);
    let cursor = runtime
        .service
        .get_plugin_cursor(current.plugins[0].plugin_id.clone())
        .await
        .unwrap();
    assert!(!cursor.resync_required);
    assert!(runtime.fence_requests.lock().unwrap().is_empty());
    let connection = Connection::open(profile_dir.join("junban.sqlite3")).unwrap();
    let (invalidating_receipts, retention_receipts): (i64, i64) = connection
        .query_row(
            "SELECT
                COALESCE(SUM(request_json LIKE '%\"op\":\"mark_plugin_invalidating_event\"%'), 0),
                COALESCE(SUM(request_json LIKE '%\"op\":\"mark_plugin_retention_loss\"%'), 0)
             FROM operation_receipts",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(invalidating_receipts, 1);
    assert_eq!(retention_receipts, 0);
    assert!(!fixture.captured_frames().iter().any(|capture| {
        capture["frame"]["type"] == "invoke" && capture["frame"]["kind"] == "handle_event"
    }));

    supervisor.shutdown().await.unwrap();
    assert_eq!(pids.lock().unwrap().len(), 2);
    wait_pids_reaped(&fixture.pid_file).await;
    drop(supervisor);
    drop(runtime);
    drop(owner);
    fs::remove_dir_all(profile_dir).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn sqlite_invalidating_event_pruned_before_transition_uses_retention_loss_recovery() {
    let profile_dir = unique_root("sqlite-invalidating-prune-race");
    let owner = ProfileOwner::open(&profile_dir).unwrap();
    seed_sqlite_active_plugins(&profile_dir, 1);
    seed_sqlite_invalidating_event(&profile_dir);
    let runtime = SqliteRuntimeService::new(
        sqlite_app_service(&owner),
        profile_dir.join("runtime-sources"),
    );
    let profile_for_hook = profile_dir.clone();
    runtime.set_before_invalidating(Box::new(move || {
        prune_sqlite_invalidating_event_into_gap(&profile_for_hook);
    }));
    let initial = runtime
        .service
        .get_installed_plugin_profile()
        .await
        .unwrap();
    let initial_epoch = initial.plugins[0].activation_epoch;
    let fixture = HostFixture::new(
        "sqlite-invalidating-prune-race",
        json!({"loads_by_launch": [1, 1], "shutdown": "graceful"}),
    );
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        runtime.clone(),
        fixture.policy(vec![session(181), session(182)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );

    let result = supervisor.reconcile().await;
    assert!(
        result.is_ok(),
        "invalidating prune recovery failed: {result:?}; frames: {:?}",
        fixture.captured_frames()
    );
    let snapshot = result.unwrap();
    assert_eq!(snapshot.lifecycle, PluginRuntimeLifecycle::Running);
    assert_eq!(snapshot.admitting_plugins.len(), 1);
    let current = runtime
        .service
        .get_installed_plugin_profile()
        .await
        .unwrap();
    assert_eq!(current.plugins[0].activation_epoch, initial_epoch + 1);
    assert_eq!(current.plugins[0].runtime_state, PluginRuntimeState::Active);
    assert_eq!(current.plugins[0].failure_count, 0);
    assert!(runtime.fence_requests.lock().unwrap().is_empty());
    let connection = Connection::open(profile_dir.join("junban.sqlite3")).unwrap();
    let (retention_receipts, invalidating_receipts): (i64, i64) = connection
        .query_row(
            "SELECT
                COALESCE(SUM(request_json LIKE '%\"op\":\"mark_plugin_retention_loss\"%'), 0),
                COALESCE(SUM(request_json LIKE '%\"op\":\"mark_plugin_invalidating_event\"%'), 0)
             FROM operation_receipts",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(retention_receipts, 1);
    assert_eq!(invalidating_receipts, 0);
    assert!(!fixture.captured_frames().iter().any(|capture| {
        capture["frame"]["type"] == "invoke" && capture["frame"]["kind"] == "handle_event"
    }));

    supervisor.shutdown().await.unwrap();
    assert_eq!(pids.lock().unwrap().len(), 2);
    wait_pids_reaped(&fixture.pid_file).await;
    drop(supervisor);
    drop(runtime);
    drop(owner);
    fs::remove_dir_all(profile_dir).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn sqlite_guest_effect_rejection_is_atomic_local_and_exactly_replayable() {
    let profile_dir = unique_root("sqlite-guest-effect-rejection");
    let owner = ProfileOwner::open(&profile_dir).unwrap();
    seed_sqlite_active_plugins_with_permissions(
        &profile_dir,
        2,
        vec![Permission {
            capability: Capability::TasksWrite,
            scope: PermissionScope::Unscoped(UnscopedPermission {}),
        }],
    );
    let runtime = SqliteRuntimeService::new(
        sqlite_app_service(&owner),
        profile_dir.join("runtime-sources"),
    );
    let profile = runtime
        .service
        .get_installed_plugin_profile()
        .await
        .unwrap();
    let failing = profile
        .plugins
        .iter()
        .find(|plugin| plugin.plugin_id.as_str() == "plugin-00")
        .unwrap()
        .clone();
    let sibling = profile
        .plugins
        .iter()
        .find(|plugin| plugin.plugin_id.as_str() == "plugin-01")
        .unwrap()
        .clone();
    let missing_task = TaskId::parse("70000000-0000-7000-8000-000000000077").unwrap();
    let fixture = HostFixture::new(
        "sqlite-guest-effect-rejection",
        json!({
            "loads": 2,
            "invoke_modes": {"plugin-00": "domain_delete", "plugin-01": "success"},
            "domain_delete_task_id": missing_task.to_string()
        }),
    );
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        runtime.clone(),
        fixture.policy(vec![session(183)], Arc::clone(&pids)),
        Arc::new(runtime.service.clone()),
    );
    supervisor.reconcile().await.unwrap();
    let failing_dispatch = dispatch(&failing, 440);
    let connection = Connection::open(profile_dir.join("junban.sqlite3")).unwrap();
    let revision_before: i64 = connection
        .query_row(
            "SELECT global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let task_count_before: i64 = connection
        .query_row("SELECT COUNT(*) FROM tasks", [], |row| row.get(0))
        .unwrap();
    drop(connection);

    let outcome = supervisor
        .invoke(failing_dispatch.clone())
        .await
        .unwrap()
        .outcome()
        .await
        .unwrap();
    assert!(matches!(
        outcome,
        InvocationOutcome::Failed(InvocationFailure::InvalidOutput)
    ));
    SqliteRuntimeService::wait(&runtime.failure_committed, "guest rejection health").await;
    let connection = Connection::open(profile_dir.join("junban.sqlite3")).unwrap();
    let revision_after: i64 = connection
        .query_row(
            "SELECT global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(revision_after, revision_before + 1);
    assert_eq!(
        connection
            .query_row::<i64, _, _>("SELECT COUNT(*) FROM tasks", [], |row| row.get(0))
            .unwrap(),
        task_count_before
    );
    assert_eq!(
        connection
            .query_row::<i64, _, _>(
                "SELECT COUNT(*) FROM plugin_invocations WHERE operation_id = ?1",
                [operation(440).to_string()],
                |row| row.get(0),
            )
            .unwrap(),
        0
    );
    let response_json: String = connection
        .query_row(
            "SELECT response_json FROM operation_receipts WHERE operation_id = ?1",
            [operation(440).to_string()],
            |row| row.get(0),
        )
        .unwrap();
    assert!(response_json.contains("\"rejection\":\"not_found\""));
    assert!(!response_json.contains(&missing_task.to_string()));
    assert!(!response_json.contains(&session(183).to_string()));
    assert_eq!(
        connection
            .query_row::<String, _, _>(
                "SELECT event_type FROM events WHERE revision = ?1",
                [revision_after],
                |row| row.get(0),
            )
            .unwrap(),
        EventType::PLUGIN_HEALTH_CHANGED
    );
    drop(connection);

    let current = runtime
        .service
        .get_installed_plugin_profile()
        .await
        .unwrap();
    assert_eq!(
        current
            .plugins
            .iter()
            .find(|plugin| plugin.plugin_id == failing.plugin_id)
            .unwrap()
            .runtime_state,
        PluginRuntimeState::Degraded
    );
    assert_eq!(
        current
            .plugins
            .iter()
            .find(|plugin| plugin.plugin_id == sibling.plugin_id)
            .unwrap()
            .runtime_state,
        PluginRuntimeState::Active
    );
    assert_eq!(
        supervisor.snapshot().await.unwrap().admitting_plugins,
        vec![sibling.plugin_id.clone()]
    );

    let delivery = junban_app::PluginInvocationDelivery::new(
        junban_app::PluginDeliveryAuthority {
            plugin_id: failing.plugin_id.clone(),
            package_generation: failing.package_generation,
            activation_epoch: failing.activation_epoch,
            host_session_id: OperationId::parse(&session(183).to_string()).unwrap(),
            invocation_id: operation(440),
            payload_sha256: failing_dispatch.payload_sha256.clone(),
            mode: PluginDeliveryMode::Active,
        },
        PluginHookKind::InvokeCommand,
        PluginId::parse("command").unwrap(),
    )
    .unwrap();
    let replay = runtime
        .service
        .reserve_authorized_plugin_invocation(
            AuthorizedReservePluginInvocationRequest {
                request: ReservePluginInvocationRequest {
                    operation_id: operation(440),
                    plugin_id: failing.plugin_id.clone(),
                    package_generation: failing.package_generation,
                    activation_epoch: failing.activation_epoch,
                    hook_kind: PluginHookKind::InvokeCommand,
                    entry: PluginManifestEntry::Command {
                        command_id: PluginId::parse("command").unwrap(),
                    },
                    request_sha256: delivery.request_sha256.clone(),
                    delivery_operation_id: operation(10_440),
                    resync_session: None,
                },
                delivery,
            },
            Timestamp::now(),
        )
        .await
        .unwrap();
    assert!(matches!(
        replay,
        ReservedPluginInvocation::TerminalReplay(committed)
            if committed.rejection
                == Some(junban_app::PluginGuestEffectRejection::NotFound)
    ));
    let failure_count = runtime
        .service
        .get_installed_plugin_profile()
        .await
        .unwrap()
        .plugins
        .into_iter()
        .find(|plugin| plugin.plugin_id == failing.plugin_id)
        .unwrap()
        .failure_count;
    assert_eq!(failure_count, 1);
    let offender_invokes = fixture
        .captured_frames()
        .iter()
        .filter(|capture| {
            capture["frame"]["type"] == "invoke"
                && capture["frame"]["kind"] == "invoke_command"
                && capture["frame"]["fence"]["plugin_id"] == failing.plugin_id.as_str()
        })
        .count();
    assert_eq!(offender_invokes, 1);

    runtime.completion_gate.add_permits(1);
    let sibling_outcome = supervisor
        .invoke(dispatch(&sibling, 441))
        .await
        .unwrap()
        .outcome()
        .await
        .unwrap();
    assert!(matches!(sibling_outcome, InvocationOutcome::Completed(_)));
    assert!(runtime.fence_requests.lock().unwrap().is_empty());

    supervisor.shutdown().await.unwrap();
    wait_pids_reaped(&fixture.pid_file).await;
    drop(supervisor);
    drop(runtime);
    drop(owner);
    fs::remove_dir_all(profile_dir).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn sqlite_unresolved_http_stays_ambiguous_and_is_plugin_local() {
    let profile_dir = unique_root("sqlite-unresolved-http");
    let owner = ProfileOwner::open(&profile_dir).unwrap();
    seed_sqlite_active_plugins_with_permissions(
        &profile_dir,
        2,
        vec![Permission {
            capability: Capability::Http,
            scope: PermissionScope::Http(HttpScope {
                origins: vec![HttpOrigin("https://example.com".to_owned())],
                methods: vec![HttpMethod::Post],
            }),
        }],
    );
    let runtime = SqliteRuntimeService::new(
        sqlite_app_service(&owner),
        profile_dir.join("runtime-sources"),
    );
    let profile = runtime
        .service
        .get_installed_plugin_profile()
        .await
        .unwrap();
    let offender = profile
        .plugins
        .iter()
        .find(|plugin| plugin.plugin_id.as_str() == "plugin-00")
        .unwrap()
        .clone();
    let sibling = profile
        .plugins
        .iter()
        .find(|plugin| plugin.plugin_id.as_str() == "plugin-01")
        .unwrap()
        .clone();
    let fixture = HostFixture::new(
        "sqlite-unresolved-http",
        json!({
            "loads": 2,
            "invoke_modes": {"plugin-00": "http_callback", "plugin-01": "success"}
        }),
    );
    let entered = Arc::new(Semaphore::new(0));
    let release = Arc::new(Semaphore::new(0));
    let transport = AmbiguousHttpTransport::new(Arc::clone(&entered), Arc::clone(&release));
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test_with_http(
        runtime.clone(),
        fixture.policy(vec![session(184)], Arc::clone(&pids)),
        Arc::new(runtime.service.clone()),
        transport.clone(),
    );
    supervisor.reconcile().await.unwrap();
    let offender_dispatch = dispatch(&offender, 450);
    let handle = supervisor.invoke(offender_dispatch.clone()).await.unwrap();
    SqliteRuntimeService::wait(&entered, "first HTTP attempt").await;
    release.add_permits(1);
    SqliteRuntimeService::wait(&entered, "same-memory HTTP resend").await;
    release.add_permits(1);
    assert!(matches!(
        handle.outcome().await.unwrap(),
        InvocationOutcome::Failed(InvocationFailure::InvalidOutput)
    ));
    SqliteRuntimeService::wait(&runtime.failure_committed, "HTTP ambiguity health").await;

    assert_eq!(transport.calls.load(Ordering::Relaxed), 2);
    {
        let requests = transport.requests.lock().unwrap();
        assert_eq!(requests.len(), 2);
        assert_eq!(requests[0], requests[1]);
    }
    let connection = Connection::open(profile_dir.join("junban.sqlite3")).unwrap();
    let (state, delivery_id, terminal_receipt): (String, String, i64) = connection
        .query_row(
            "SELECT state, delivery_id,
                    (SELECT COUNT(*) FROM operation_receipts WHERE operation_id = ?1)
             FROM plugin_invocations WHERE operation_id = ?1",
            [operation(450).to_string()],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(state, "ambiguous_http");
    assert_eq!(delivery_id, operation(10_450).to_string());
    assert_eq!(terminal_receipt, 0);
    drop(connection);

    let current = runtime
        .service
        .get_installed_plugin_profile()
        .await
        .unwrap();
    assert_eq!(
        current
            .plugins
            .iter()
            .find(|plugin| plugin.plugin_id == offender.plugin_id)
            .unwrap()
            .failure_count,
        1
    );
    assert_eq!(
        current
            .plugins
            .iter()
            .find(|plugin| plugin.plugin_id == sibling.plugin_id)
            .unwrap()
            .runtime_state,
        PluginRuntimeState::Active
    );
    assert_eq!(
        supervisor.snapshot().await.unwrap().admitting_plugins,
        vec![sibling.plugin_id.clone()]
    );
    let frames_before_retry = fixture.captured_frames().len();
    assert!(matches!(
        supervisor.invoke(offender_dispatch).await,
        Err(PluginRuntimeError::NotAdmitting)
    ));
    assert_eq!(transport.calls.load(Ordering::Relaxed), 2);
    assert_eq!(fixture.captured_frames().len(), frames_before_retry);
    assert_eq!(
        runtime
            .service
            .get_installed_plugin_profile()
            .await
            .unwrap()
            .plugins
            .into_iter()
            .find(|plugin| plugin.plugin_id == offender.plugin_id)
            .unwrap()
            .failure_count,
        1
    );

    runtime.completion_gate.add_permits(1);
    assert!(matches!(
        supervisor
            .invoke(dispatch(&sibling, 451))
            .await
            .unwrap()
            .outcome()
            .await
            .unwrap(),
        InvocationOutcome::Completed(_)
    ));
    assert!(runtime.fence_requests.lock().unwrap().is_empty());
    assert_eq!(
        fixture
            .captured_frames()
            .iter()
            .filter(|capture| {
                capture["frame"]["type"] == "invoke"
                    && capture["frame"]["kind"] == "invoke_command"
                    && capture["frame"]["fence"]["plugin_id"] == offender.plugin_id.as_str()
            })
            .count(),
        1
    );

    supervisor.shutdown().await.unwrap();
    wait_pids_reaped(&fixture.pid_file).await;
    drop(supervisor);
    drop(runtime);
    drop(owner);
    fs::remove_dir_all(profile_dir).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn durable_cancellation_waits_for_receipt_before_publishing_success() {
    let profile_dir = unique_root("sqlite-cancellation-receipt");
    let owner = ProfileOwner::open(&profile_dir).unwrap();
    seed_sqlite_active_plugins(&profile_dir, 1);
    let runtime = SqliteRuntimeService::new(
        sqlite_app_service(&owner),
        profile_dir.join("runtime-sources"),
    );
    let plugin = runtime
        .service
        .get_installed_plugin_profile()
        .await
        .unwrap()
        .plugins[0]
        .clone();
    let fixture = HostFixture::new(
        "sqlite-cancellation-receipt",
        json!({"loads": 1, "invoke": "hold", "cancel": "cancelled"}),
    );
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        runtime.clone(),
        fixture.policy(vec![session(75)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    supervisor.reconcile().await.unwrap();

    let handle = supervisor.invoke(dispatch(&plugin, 341)).await.unwrap();
    wait_for_captured_invocations(&fixture, &[341]).await;
    handle.cancel();
    SqliteRuntimeService::wait(&runtime.completion_started, "cancellation completion start").await;
    let outcome = handle.outcome();
    tokio::pin!(outcome);
    assert!(
        tokio::time::timeout(Duration::from_millis(100), &mut outcome)
            .await
            .is_err(),
        "durable cancellation published before its receipt committed"
    );
    runtime.completion_gate.add_permits(1);
    assert!(matches!(
        outcome.await.unwrap(),
        InvocationOutcome::Cancelled
    ));
    SqliteRuntimeService::wait(&runtime.completion_committed, "cancellation receipt commit").await;

    let response_json: String = Connection::open(profile_dir.join("junban.sqlite3"))
        .unwrap()
        .query_row(
            "SELECT response_json FROM operation_receipts WHERE operation_id = ?1",
            [operation(341).to_string()],
            |row| row.get(0),
        )
        .unwrap();
    let committed: CommittedPluginInvocation = serde_json::from_str(&response_json).unwrap();
    assert_eq!(committed.outcome, PluginInvocationPublicOutcome::Cancelled);
    assert_eq!(serde_json::to_string(&committed).unwrap(), response_json);

    supervisor.shutdown().await.unwrap();
    wait_pids_reaped(&fixture.pid_file).await;
    drop(supervisor);
    drop(runtime);
    drop(owner);
    fs::remove_dir_all(profile_dir).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn sqlite_local_failure_terminalizes_before_health_and_later_fences_only_active_graph() {
    let profile_dir = unique_root("sqlite-local-failure");
    let owner = ProfileOwner::open(&profile_dir).unwrap();
    seed_sqlite_active_plugins(&profile_dir, 2);
    let runtime = SqliteRuntimeService::new(
        sqlite_app_service(&owner),
        profile_dir.join("runtime-sources"),
    );
    let initial = runtime
        .service
        .get_installed_plugin_profile()
        .await
        .unwrap();
    let failing = initial
        .plugins
        .iter()
        .find(|plugin| plugin.plugin_id.as_str() == "plugin-00")
        .unwrap()
        .clone();
    let sibling = initial
        .plugins
        .iter()
        .find(|plugin| plugin.plugin_id.as_str() == "plugin-01")
        .unwrap()
        .clone();
    let fixture = HostFixture::new(
        "sqlite-local-failure",
        json!({
            "loads": 2,
            "invoke_modes": {"plugin-00": "guest_error", "plugin-01": "hold"}
        }),
    );
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        runtime.clone(),
        fixture.policy(vec![session(74)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    supervisor.reconcile().await.unwrap();

    let handle = supervisor.invoke(dispatch(&failing, 340)).await.unwrap();
    SqliteRuntimeService::wait(&runtime.completion_started, "completion start").await;
    assert!(
        tokio::time::timeout(
            Duration::from_millis(100),
            runtime.failure_started.acquire()
        )
        .await
        .is_err(),
        "health transition started before terminal durability completed"
    );
    runtime.completion_gate.add_permits(1);
    assert!(matches!(
        handle.outcome().await.unwrap(),
        InvocationOutcome::Failed(InvocationFailure::GuestTrap)
    ));
    SqliteRuntimeService::wait(&runtime.completion_committed, "completion commit").await;
    SqliteRuntimeService::wait(&runtime.failure_committed, "failure commit").await;
    assert_eq!(
        *runtime.durable_order.lock().unwrap(),
        ["complete", "failure"]
    );

    {
        let connection = Connection::open(profile_dir.join("junban.sqlite3")).unwrap();
        let receipt: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM operation_receipts WHERE operation_id = ?1",
                [operation(340).to_string()],
                |row| row.get(0),
            )
            .unwrap();
        let invocation: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM plugin_invocations WHERE operation_id = ?1",
                [operation(340).to_string()],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(receipt, 1);
        assert_eq!(invocation, 0);
    }
    let degraded = runtime
        .service
        .get_installed_plugin_profile()
        .await
        .unwrap();
    assert_eq!(
        degraded
            .plugins
            .iter()
            .find(|plugin| plugin.plugin_id == failing.plugin_id)
            .unwrap()
            .runtime_state,
        PluginRuntimeState::Degraded
    );
    assert_eq!(
        degraded
            .plugins
            .iter()
            .find(|plugin| plugin.plugin_id == sibling.plugin_id)
            .unwrap()
            .runtime_state,
        PluginRuntimeState::Active
    );

    let pid = pids.lock().unwrap()[0];
    assert!(
        Command::new("/bin/kill")
            .args(["-KILL", &pid.to_string()])
            .status()
            .unwrap()
            .success()
    );
    SqliteRuntimeService::wait(&runtime.fence_committed, "graph fence commit").await;
    assert!(process_is_absent(pid));
    {
        let requests = runtime.fence_requests.lock().unwrap();
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0].entries.len(), 1);
        assert_eq!(requests[0].entries[0].plugin_id, sibling.plugin_id);
        assert_eq!(
            requests[0].entries[0].disposition,
            PluginGraphFenceDisposition::LoadedSibling
        );
    }
    let fenced = runtime
        .service
        .get_installed_plugin_profile()
        .await
        .unwrap();
    let still_degraded = fenced
        .plugins
        .iter()
        .find(|plugin| plugin.plugin_id == failing.plugin_id)
        .unwrap();
    let fenced_sibling = fenced
        .plugins
        .iter()
        .find(|plugin| plugin.plugin_id == sibling.plugin_id)
        .unwrap();
    assert_eq!(still_degraded.activation_epoch, failing.activation_epoch);
    assert_eq!(still_degraded.runtime_state, PluginRuntimeState::Degraded);
    assert_eq!(
        fenced_sibling.activation_epoch,
        sibling.activation_epoch + 1
    );
    assert_eq!(fenced_sibling.runtime_state, PluginRuntimeState::Degraded);

    drop(supervisor);
    drop(runtime);
    drop(owner);
    fs::remove_dir_all(profile_dir).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn durable_effects_transition_before_the_authorized_terminal_commit() {
    let fixture = HostFixture::new("durable-effect", json!({"loads": 1, "invoke": "kv_effect"}));
    let mut plugin = installed_plugin(
        "durable-effect",
        1,
        8,
        PluginRuntimeState::Active,
        Vec::new(),
    );
    let storage = Permission {
        capability: Capability::Storage,
        scope: PermissionScope::Unscoped(UnscopedPermission {}),
    };
    plugin.granted_capabilities.push(Capability::Storage);
    plugin.manifest.permissions.push(storage);
    let service = MockService::new(
        "durable-effect",
        profile(vec![plugin.clone()], vec!["durable-effect"]),
    );
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(74)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    supervisor.reconcile().await.unwrap();
    let mut changes = supervisor.subscribe_contribution_changes();

    assert!(matches!(
        supervisor
            .invoke(dispatch(&plugin, 349))
            .await
            .unwrap()
            .outcome()
            .await
            .unwrap(),
        InvocationOutcome::Completed(_)
    ));
    service.wait_completion().await;
    assert_eq!(changes.try_recv().unwrap(), plugin.plugin_id);
    assert!(matches!(
        changes.try_recv(),
        Err(broadcast::error::TryRecvError::Empty)
    ));
    {
        let state = service.lock();
        assert_eq!(state.counts.reservations, 1);
        assert_eq!(state.counts.transitions, 1);
        assert_eq!(state.counts.completions, 1);
    }

    supervisor.shutdown().await.unwrap();
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[cfg(unix)]
#[tokio::test]
async fn durable_plugin_commands_require_the_exact_host_session() {
    let fixture = HostFixture::new("durable-command-session", json!({"loads": 1}));
    let plugin = installed_plugin(
        "durable-command-session",
        1,
        8,
        PluginRuntimeState::Active,
        Vec::new(),
    );
    let service = MockService::new(
        "durable-command-session",
        profile(vec![plugin.clone()], vec!["durable-command-session"]),
    );
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(78)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    supervisor.reconcile().await.unwrap();

    let mut stale_dispatch = dispatch(&plugin, 353);
    stale_dispatch.expected_host_session_id = Some(operation(77));
    assert!(matches!(
        supervisor.invoke(stale_dispatch).await,
        Err(PluginRuntimeError::AuthorityRejected)
    ));
    assert_eq!(service.lock().counts.reservations, 0);

    let mut current_dispatch = dispatch(&plugin, 354);
    current_dispatch.expected_host_session_id =
        Some(OperationId::parse(&session(78).to_string()).unwrap());
    assert!(matches!(
        supervisor
            .invoke(current_dispatch)
            .await
            .unwrap()
            .outcome()
            .await
            .unwrap(),
        InvocationOutcome::Completed(_)
    ));
    service.wait_completion().await;
    assert_eq!(service.lock().counts.reservations, 1);

    supervisor.shutdown().await.unwrap();
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[cfg(unix)]
#[tokio::test]
async fn durable_surface_actions_use_the_manifest_bound_action_authority() {
    let fixture = HostFixture::new("durable-action", json!({"loads": 1}));
    let mut plugin = installed_plugin(
        "durable-action",
        1,
        8,
        PluginRuntimeState::Active,
        Vec::new(),
    );
    plugin.granted_capabilities.push(Capability::UiView);
    plugin.manifest.permissions.push(Permission {
        capability: Capability::UiView,
        scope: PermissionScope::Unscoped(UnscopedPermission {}),
    });
    plugin.manifest.surfaces = vec![SurfaceDeclaration {
        id: "view".to_owned(),
        kind: SurfaceKind::View,
        title: "View".to_owned(),
        icon: None,
        location: SurfaceLocation::Workspace,
        actions: vec!["apply".to_owned()],
    }];
    let service = MockService::new(
        "durable-action",
        profile(vec![plugin.clone()], vec!["durable-action"]),
    );
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(78)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    supervisor.reconcile().await.unwrap();

    let request = InvocationRequest::handle_surface_action(
        Some("view".to_owned()),
        SurfaceAction {
            surface_id: "view".to_owned(),
            action_id: "apply".to_owned(),
            values: Vec::new(),
        },
    );
    let (_, body) = request
        .clone()
        .into_parent_message(
            AuthorityFence {
                plugin_id: plugin.plugin_id.to_string(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                host_session_id: session(999).to_string(),
                invocation_id: operation(353).to_string(),
            },
            canonical_permission_hash(&plugin.manifest.permissions).unwrap(),
        )
        .unwrap()
        .into_parts();
    let dispatch = PluginInvocationDispatch {
        operation_id: operation(353),
        plugin_id: plugin.plugin_id.clone(),
        package_generation: plugin.package_generation,
        activation_epoch: plugin.activation_epoch,
        hook_kind: PluginHookKind::HandleSurfaceAction,
        entry: PluginManifestEntry::SurfaceAction {
            surface_id: PluginId::parse("view").unwrap(),
            action_id: PluginId::parse("apply").unwrap(),
        },
        payload_sha256: Sha256Digest::of(&body),
        delivery_operation_id: operation(1_353),
        mode: junban_app::PluginDeliveryMode::Active,
        retained_event_source: None,
        expected_host_session_id: None,
        request,
    };
    let mut mismatched = dispatch.clone();
    mismatched.operation_id = operation(352);
    mismatched.delivery_operation_id = operation(1_352);
    mismatched.request = InvocationRequest::handle_surface_action(
        Some("view".to_owned()),
        SurfaceAction {
            surface_id: "view".to_owned(),
            action_id: "other".to_owned(),
            values: Vec::new(),
        },
    );
    let (_, mismatched_body) = mismatched
        .request
        .clone()
        .into_parent_message(
            AuthorityFence {
                plugin_id: plugin.plugin_id.to_string(),
                package_generation: plugin.package_generation,
                activation_epoch: plugin.activation_epoch,
                host_session_id: session(999).to_string(),
                invocation_id: mismatched.operation_id.to_string(),
            },
            canonical_permission_hash(&plugin.manifest.permissions).unwrap(),
        )
        .unwrap()
        .into_parts();
    mismatched.payload_sha256 = Sha256Digest::of(&mismatched_body);
    assert!(matches!(
        supervisor.invoke(mismatched).await,
        Err(PluginRuntimeError::AuthorityRejected)
    ));
    assert_eq!(service.lock().counts.reservations, 0);

    let mut stale_session = dispatch.clone();
    stale_session.expected_host_session_id = Some(operation(77));
    assert!(matches!(
        supervisor.invoke(stale_session).await,
        Err(PluginRuntimeError::AuthorityRejected)
    ));
    assert_eq!(service.lock().counts.reservations, 0);

    assert!(matches!(
        supervisor
            .invoke(dispatch)
            .await
            .unwrap()
            .outcome()
            .await
            .unwrap(),
        InvocationOutcome::Completed(_)
    ));
    service.wait_completion().await;
    {
        let state = service.lock();
        assert_eq!(state.counts.reservations, 1);
        assert_eq!(state.counts.completions, 1);
    }
    assert!(fixture.captured_frames().iter().any(|capture| {
        capture["frame"]["type"] == "invoke" && capture["frame"]["kind"] == "handle_surface_action"
    }));

    supervisor.shutdown().await.unwrap();
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[cfg(unix)]
#[tokio::test]
async fn transient_lifecycle_render_and_settings_calls_never_reserve_durable_work() {
    let fixture = HostFixture::new("transient-modes", json!({"loads": 1}));
    let mut plugin = installed_plugin(
        "transient-modes",
        1,
        12,
        PluginRuntimeState::Starting,
        Vec::new(),
    );
    for capability in [Capability::Settings, Capability::UiView] {
        plugin.granted_capabilities.push(capability);
        plugin.manifest.permissions.push(Permission {
            capability,
            scope: PermissionScope::Unscoped(UnscopedPermission {}),
        });
    }
    plugin.manifest.surfaces.push(SurfaceDeclaration {
        id: "main".to_owned(),
        kind: SurfaceKind::View,
        title: "Main".to_owned(),
        icon: None,
        location: SurfaceLocation::Workspace,
        actions: Vec::new(),
    });
    let service = MockService::new(
        "transient-modes",
        profile(vec![plugin.clone()], vec!["transient-modes"]),
    );
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(73)], Arc::clone(&pids)),
        service.clone(),
    );
    supervisor.reconcile().await.unwrap();
    let active = service.lock().profile.plugins[0].clone();

    let rendered = supervisor
        .invoke_transient(
            active.plugin_id.clone(),
            InvocationRequest::render_surface(
                Some("main".to_owned()),
                wit::SurfaceRequest {
                    surface_id: "main".to_owned(),
                },
            ),
        )
        .await
        .unwrap()
        .outcome()
        .await
        .unwrap();
    assert!(matches!(rendered, InvocationOutcome::Completed(_)));
    let validated = supervisor
        .invoke_transient(
            active.plugin_id.clone(),
            InvocationRequest::validate_settings(None, wit::SettingValues { values: Vec::new() }),
        )
        .await
        .unwrap()
        .outcome()
        .await
        .unwrap();
    assert!(matches!(validated, InvocationOutcome::Completed(_)));
    assert_eq!(service.lock().counts.reservations, 0);

    supervisor.shutdown().await.unwrap();
    {
        let state = service.lock();
        assert_eq!(state.counts.activations, 1);
        assert_eq!(state.counts.reservations, 0);
        assert_eq!(state.counts.completions, 0);
    }
    let transient_kinds: Vec<_> = fixture
        .captured_frames()
        .into_iter()
        .filter(|capture| capture["frame"]["type"] == "invoke")
        .filter_map(|capture| capture["frame"]["kind"].as_str().map(str::to_owned))
        .collect();
    assert_eq!(
        transient_kinds,
        [
            "activate",
            "render_surface",
            "validate_settings",
            "deactivate"
        ]
    );
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[cfg(unix)]
#[tokio::test]
async fn callbacks_bridge_exact_child_messages_through_the_typed_adapter() {
    let fixture = HostFixture::new("callback", json!({"loads": 1, "invoke": "callback"}));
    let service = MockService::new("callback", chain_profile(1, PluginRuntimeState::Active));
    let plugin = service.lock().profile.plugins[0].clone();
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(75)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    supervisor.reconcile().await.unwrap();
    assert!(matches!(
        supervisor
            .invoke(dispatch(&plugin, 350))
            .await
            .unwrap()
            .outcome()
            .await
            .unwrap(),
        InvocationOutcome::Completed(_)
    ));
    service.wait_completion().await;
    assert!(fixture.captured_frames().iter().any(|capture| {
        capture["frame"]["type"] == "capability_reply" && capture["frame"]["kind"] == "monotonic_ms"
    }));
    supervisor.shutdown().await.unwrap();
    assert!(process_is_absent(pids.lock().unwrap()[0]));

    let fixture = HostFixture::new(
        "callback-fence",
        json!({"loads": 1, "invoke": "callback_wrong_id"}),
    );
    let service = MockService::new(
        "callback-fence",
        chain_profile(1, PluginRuntimeState::Active),
    );
    service.require_reap_before_fence(fixture.pid_file.clone());
    let plugin = service.lock().profile.plugins[0].clone();
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(76)], Arc::new(Mutex::new(Vec::new()))),
        Arc::new(DenyCallbacks),
    );
    supervisor.reconcile().await.unwrap();
    assert!(matches!(
        supervisor
            .invoke(dispatch(&plugin, 351))
            .await
            .unwrap()
            .outcome()
            .await
            .unwrap(),
        InvocationOutcome::Failed(InvocationFailure::SessionLost)
    ));
    service.wait_fence().await;
    assert_eq!(service.lock().fence_saw_reaped, [true]);
}

#[cfg(unix)]
#[tokio::test]
async fn callback_authority_drift_after_await_cancels_without_transmitting_a_reply() {
    let fixture = HostFixture::new(
        "callback-drift",
        json!({"loads": 1, "invoke": "settings_callback"}),
    );
    let mut plugin = installed_plugin(
        "callback-drift",
        1,
        10,
        PluginRuntimeState::Active,
        Vec::new(),
    );
    plugin.granted_capabilities.push(Capability::Settings);
    plugin.manifest.permissions.push(Permission {
        capability: Capability::Settings,
        scope: PermissionScope::Unscoped(UnscopedPermission {}),
    });
    let service = MockService::new(
        "callback-drift",
        profile(vec![plugin.clone()], vec!["callback-drift"]),
    );
    let entered = Arc::new(Semaphore::new(0));
    let release = Arc::new(Semaphore::new(0));
    let callback_port = Arc::new(BlockingSettingsCallbacks {
        service: service.clone(),
        entered: Arc::clone(&entered),
        release: Arc::clone(&release),
    });
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(77)], Arc::clone(&pids)),
        callback_port,
    );
    supervisor.reconcile().await.unwrap();

    let handle = supervisor.invoke(dispatch(&plugin, 352)).await.unwrap();
    tokio::time::timeout(Duration::from_secs(3), entered.acquire())
        .await
        .expect("callback entry deadline")
        .expect("callback entry semaphore")
        .forget();
    service.lock().profile.plugins[0].activation_epoch += 1;
    release.add_permits(1);

    assert!(matches!(
        handle.outcome().await.unwrap(),
        InvocationOutcome::Cancelled
    ));
    assert!(
        !fixture
            .captured_frames()
            .iter()
            .any(|capture| capture["frame"]["type"] == "capability_reply")
    );
    assert_eq!(service.lock().counts.completions, 1);

    supervisor.shutdown().await.unwrap();
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

fn nested_service_plugins() -> (InstalledPlugin, InstalledPlugin) {
    let mut target = installed_plugin(
        "service-target",
        1,
        5,
        PluginRuntimeState::Active,
        Vec::new(),
    );
    target
        .granted_capabilities
        .push(Capability::ServicesProvide);
    target.manifest.permissions.push(Permission {
        capability: Capability::ServicesProvide,
        scope: PermissionScope::Unscoped(UnscopedPermission {}),
    });
    target.manifest.services = vec![ServiceDeclaration {
        id: "service".to_owned(),
        title: "Service".to_owned(),
        request: Vec::new(),
        response: Vec::new(),
    }];
    let mut caller = installed_plugin(
        "service-caller",
        2,
        5,
        PluginRuntimeState::Active,
        vec![Dependency {
            id: "service-target".to_owned(),
            requirement: "^1.0.0".to_owned(),
            services: vec!["service".to_owned()],
        }],
    );
    caller
        .granted_capabilities
        .push(Capability::ServicesConsume);
    caller.manifest.permissions.push(Permission {
        capability: Capability::ServicesConsume,
        scope: PermissionScope::Services(ServiceConsumeScope {
            services: vec![ServiceReference {
                plugin_id: "service-target".to_owned(),
                service_id: "service".to_owned(),
            }],
        }),
    });
    (caller, target)
}

#[cfg(unix)]
#[tokio::test]
async fn authorized_nested_service_uses_parent_authority_without_durable_reservation() {
    let (caller, target) = nested_service_plugins();
    let service = MockService::new(
        "nested-service",
        profile(
            vec![caller.clone(), target],
            vec!["service-target", "service-caller"],
        ),
    );
    let fixture = HostFixture::new(
        "nested-service",
        json!({
            "loads": 2,
            "invoke_modes": {
                "service-caller": "service_callback",
                "service-target": "success"
            }
        }),
    );
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(77)], Arc::clone(&pids)),
        service.clone(),
    );
    supervisor.reconcile().await.unwrap();
    assert!(matches!(
        supervisor
            .invoke(dispatch(&caller, 352))
            .await
            .unwrap()
            .outcome()
            .await
            .unwrap(),
        InvocationOutcome::Completed(_)
    ));
    service.wait_completion().await;
    {
        let state = service.lock();
        assert_eq!(state.counts.reservations, 1);
        assert_eq!(state.counts.completions, 1);
    }
    let nested_invokes: Vec<_> = fixture
        .captured_frames()
        .into_iter()
        .filter(|capture| capture["frame"]["type"] == "invoke")
        .filter(|capture| capture["frame"]["kind"] != "activate")
        .collect();
    assert_eq!(nested_invokes.len(), 2);
    assert_eq!(nested_invokes[1]["frame"]["kind"], "call_service");
    assert_eq!(
        nested_invokes[1]["frame"]["fence"]["plugin_id"],
        "service-target"
    );
    supervisor.shutdown().await.unwrap();
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[cfg(unix)]
#[tokio::test]
async fn invalid_nested_service_output_records_provider_health_before_unblocking_the_caller() {
    let (caller, mut target) = nested_service_plugins();
    target.manifest.services[0].response = vec![ServiceField {
        id: "found".to_owned(),
        kind: DataKind::Boolean,
        required: true,
    }];
    let service = MockService::new(
        "nested-invalid-output",
        profile(
            vec![caller.clone(), target.clone()],
            vec!["service-target", "service-caller"],
        ),
    );
    let fixture = HostFixture::new(
        "nested-invalid-output",
        json!({
            "loads": 2,
            "invoke_modes": {
                "service-caller": "service_callback",
                "service-target": "success"
            }
        }),
    );
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(86)], Arc::clone(&pids)),
        service.clone(),
    );
    supervisor.reconcile().await.unwrap();

    assert!(matches!(
        supervisor
            .invoke(dispatch(&caller, 354))
            .await
            .unwrap()
            .outcome()
            .await
            .unwrap(),
        InvocationOutcome::Completed(_)
    ));
    service.wait_completion().await;
    {
        let state = service.lock();
        assert_eq!(state.counts.reservations, 1);
        assert_eq!(state.counts.completions, 1);
        assert_eq!(state.counts.failures, 1);
        assert_eq!(
            state.failure_requests[0].cause,
            PluginAttemptFailureCause::InvalidOutput
        );
        assert_eq!(
            state
                .profile
                .plugins
                .iter()
                .find(|plugin| plugin.plugin_id == target.plugin_id)
                .unwrap()
                .runtime_state,
            PluginRuntimeState::Degraded
        );
    }

    supervisor.shutdown().await.unwrap();
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[cfg(unix)]
#[tokio::test]
async fn cancelling_a_service_root_cancels_the_nested_guest_and_suppresses_its_reply() {
    let (caller, target) = nested_service_plugins();
    let service = MockService::new(
        "nested-cancel",
        profile(
            vec![caller.clone(), target],
            vec!["service-target", "service-caller"],
        ),
    );
    let fixture = HostFixture::new(
        "nested-cancel",
        json!({
            "loads": 2,
            "invoke_modes": {
                "service-caller": "service_callback",
                "service-target": "hold_call_service"
            }
        }),
    );
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(78)], Arc::clone(&pids)),
        service.clone(),
    );
    supervisor.reconcile().await.unwrap();

    let handle = supervisor.invoke(dispatch(&caller, 353)).await.unwrap();
    wait_active_invocations(&supervisor, 2).await;
    handle.cancel();
    assert!(matches!(
        handle.outcome().await.unwrap(),
        InvocationOutcome::Cancelled
    ));
    service.wait_completion().await;
    wait_active_invocations(&supervisor, 0).await;
    let cancelled_plugins: BTreeSet<_> = fixture
        .captured_frames()
        .into_iter()
        .filter(|capture| capture["frame"]["type"] == "cancel")
        .filter_map(|capture| {
            capture["frame"]["fence"]["plugin_id"]
                .as_str()
                .map(str::to_owned)
        })
        .collect();
    assert_eq!(
        cancelled_plugins,
        BTreeSet::from(["service-caller".to_owned(), "service-target".to_owned()])
    );
    assert_eq!(service.lock().counts.reservations, 1);

    supervisor.shutdown().await.unwrap();
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[test]
fn handle_drop_sets_atomic_cancellation_when_actor_queue_is_full() {
    let (sender, _receiver) = mpsc::channel(1);
    let (snapshot, _snapshot_receiver) = oneshot::channel();
    sender
        .try_send(ActorCommand::Snapshot { reply: snapshot })
        .expect("fill actor queue");
    let cancel_requested = Arc::new(AtomicBool::new(false));
    let (_terminal, terminal) = oneshot::channel();
    let handle = PluginInvocationHandle {
        invocation_id: operation(398),
        terminal: Some(terminal),
        cancel_requested: Arc::clone(&cancel_requested),
        commands: sender.downgrade(),
        completed: false,
    };
    drop(handle);
    assert!(cancel_requested.load(Ordering::Acquire));
}

#[cfg(unix)]
#[tokio::test]
async fn cancelled_reservations_hold_all_permits_until_durable_cleanup() {
    let fixture = HostFixture::new(
        "cancel-saturation",
        json!({"loads": 5, "invoke": "hold", "cancel": "cancelled"}),
    );
    let service = MockService::new(
        "cancel-saturation",
        chain_profile(5, PluginRuntimeState::Active),
    );
    let gate = Arc::new(Semaphore::new(0));
    service.set_reserve_gate(Arc::clone(&gate));
    let plugins = service.lock().profile.plugins.clone();
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(78)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    supervisor.reconcile().await.unwrap();

    let mut cancelled = Vec::new();
    for (index, plugin) in plugins.iter().take(ACTIVE_INVOCATIONS_MAX).enumerate() {
        let handle = supervisor
            .invoke(dispatch(plugin, 380 + u64::try_from(index).unwrap()))
            .await
            .unwrap();
        service.wait_reservation().await;
        handle.cancel();
        cancelled.push(handle);
        if index == 0 {
            assert!(matches!(
                supervisor.invoke(dispatch(plugin, 390)).await,
                Err(PluginRuntimeError::PluginBusy)
            ));
        }
    }
    assert_eq!(
        wait_active_invocations(&supervisor, ACTIVE_INVOCATIONS_MAX)
            .await
            .active_invocations,
        ACTIVE_INVOCATIONS_MAX
    );
    assert!(matches!(
        supervisor.invoke(dispatch(&plugins[4], 395)).await,
        Err(PluginRuntimeError::InvocationLimit)
    ));
    assert_eq!(service.lock().counts.reservations, ACTIVE_INVOCATIONS_MAX);

    gate.add_permits(ACTIVE_INVOCATIONS_MAX);
    for _ in 0..ACTIVE_INVOCATIONS_MAX {
        service.wait_completion().await;
    }
    for handle in cancelled {
        assert!(matches!(
            handle.outcome().await.unwrap(),
            InvocationOutcome::Cancelled
        ));
    }
    wait_active_invocations(&supervisor, 0).await;

    let released = supervisor.invoke(dispatch(&plugins[4], 396)).await.unwrap();
    service.wait_reservation().await;
    released.cancel();
    gate.add_permits(1);
    service.wait_completion().await;
    assert!(matches!(
        released.outcome().await.unwrap(),
        InvocationOutcome::Cancelled
    ));
    wait_active_invocations(&supervisor, 0).await;
    assert_eq!(
        service.lock().counts.reservations,
        ACTIVE_INVOCATIONS_MAX + 1
    );
    supervisor.shutdown().await.unwrap();
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[cfg(unix)]
#[tokio::test]
async fn cancellation_before_reservation_never_reaches_the_child() {
    let fixture = HostFixture::new("cancel-reserving", json!({"loads": 1, "invoke": "hold"}));
    let service = MockService::new(
        "cancel-reserving",
        chain_profile(1, PluginRuntimeState::Active),
    );
    let gate = Arc::new(Semaphore::new(0));
    service.set_reserve_gate(Arc::clone(&gate));
    let plugin = service.lock().profile.plugins[0].clone();
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(79)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    supervisor.reconcile().await.unwrap();
    let handle = supervisor.invoke(dispatch(&plugin, 399)).await.unwrap();
    assert_eq!(supervisor.reconcile().await, Err(PluginRuntimeError::Busy));
    handle.cancel();
    let outcome = handle.outcome();
    tokio::pin!(outcome);
    assert!(
        tokio::time::timeout(Duration::from_millis(100), &mut outcome)
            .await
            .is_err(),
        "cancellation published before the pending reservation could durably terminalize"
    );
    gate.add_permits(1);
    service.wait_completion().await;
    assert!(matches!(
        outcome.await.unwrap(),
        InvocationOutcome::Cancelled
    ));
    assert!(
        fixture
            .captured_frames()
            .iter()
            .all(|capture| capture["frame"]["kind"] != "invoke_command")
    );
    supervisor.shutdown().await.unwrap();
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[cfg(unix)]
#[tokio::test]
async fn cancellation_drop_and_late_outcome_publish_once_and_hold_one_permit() {
    let fixture = HostFixture::new(
        "cancel-late",
        json!({"loads": 1, "invoke": "hold", "cancel": "late_outcome"}),
    );
    let service = MockService::new("cancel-late", chain_profile(1, PluginRuntimeState::Active));
    let plugin = service.lock().profile.plugins[0].clone();
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(80)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    supervisor.reconcile().await.unwrap();
    let handle = supervisor.invoke(dispatch(&plugin, 400)).await.unwrap();
    handle.cancel();
    let terminal = handle.outcome().await.unwrap();
    assert!(matches!(terminal, InvocationOutcome::Cancelled));
    service.wait_completion().await;
    assert_eq!(
        wait_active_invocations(&supervisor, 0)
            .await
            .active_invocations,
        0
    );
    assert_eq!(service.lock().counts.completions, 1);
    assert!(service.lock().fence_requests.is_empty());

    let dropped = supervisor.invoke(dispatch(&plugin, 401)).await.unwrap();
    drop(dropped);
    service.wait_completion().await;
    assert_eq!(
        wait_active_invocations(&supervisor, 0)
            .await
            .active_invocations,
        0
    );
    assert_eq!(service.lock().counts.completions, 2);
    supervisor.shutdown().await.unwrap();
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[cfg(unix)]
#[tokio::test]
async fn watchdog_timeout_has_one_terminal_one_receipt_and_no_orphan() {
    let fixture = HostFixture::new(
        "watchdog",
        json!({"loads": 1, "invoke": "hold", "cancel": "late_outcome"}),
    );
    let service = MockService::new("watchdog", chain_profile(1, PluginRuntimeState::Active));
    let plugin = service.lock().profile.plugins[0].clone();
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(90)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    supervisor.reconcile().await.unwrap();
    let terminal = tokio::time::timeout(
        Duration::from_secs(2),
        supervisor
            .invoke(dispatch(&plugin, 500))
            .await
            .unwrap()
            .outcome(),
    )
    .await
    .expect("watchdog terminal")
    .unwrap();
    assert!(matches!(
        terminal,
        InvocationOutcome::Failed(InvocationFailure::Timeout)
    ));
    service.wait_failure().await;
    service.wait_completion().await;
    assert_eq!(
        wait_active_invocations(&supervisor, 0)
            .await
            .active_invocations,
        0
    );
    assert_eq!(service.lock().counts.failures, 1);
    assert_eq!(service.lock().counts.completions, 1);
    assert!(service.lock().fence_requests.is_empty());
    supervisor.shutdown().await.unwrap();
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[cfg(unix)]
#[tokio::test]
async fn valid_staged_body_completes_and_fence_mismatches_reap() {
    let valid_fixture = HostFixture::new("valid-body", json!({"loads": 1, "invoke": "success"}));
    let valid_service =
        MockService::new("valid-body", chain_profile(1, PluginRuntimeState::Active));
    let plugin = valid_service.lock().profile.plugins[0].clone();
    let pids = Arc::new(Mutex::new(Vec::new()));
    let valid = PluginRuntimeSupervisor::for_test(
        valid_service.clone(),
        valid_fixture.policy(vec![session(100)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    valid.reconcile().await.unwrap();
    assert!(matches!(
        valid
            .invoke(dispatch(&plugin, 600))
            .await
            .unwrap()
            .outcome()
            .await
            .unwrap(),
        InvocationOutcome::Completed(_)
    ));
    valid_service.wait_completion().await;
    valid.shutdown().await.unwrap();

    for (index, mode) in [
        "wrong_plugin",
        "wrong_generation",
        "wrong_epoch",
        "wrong_session",
        "wrong_invocation",
        "wrong_kind",
        "malformed_body",
        "partial_body",
    ]
    .into_iter()
    .enumerate()
    {
        let fixture = HostFixture::new(
            &format!("fence-{mode}"),
            json!({"loads": 1, "invoke": mode}),
        );
        let service = MockService::new(
            &format!("fence-{mode}"),
            chain_profile(1, PluginRuntimeState::Active),
        );
        service.require_reap_before_fence(fixture.pid_file.clone());
        let plugin = service.lock().profile.plugins[0].clone();
        let pids = Arc::new(Mutex::new(Vec::new()));
        let supervisor = PluginRuntimeSupervisor::for_test(
            service.clone(),
            fixture.policy(
                vec![session(110 + u64::try_from(index).unwrap())],
                Arc::clone(&pids),
            ),
            Arc::new(DenyCallbacks),
        );
        supervisor.reconcile().await.unwrap();
        let terminal = supervisor
            .invoke(dispatch(&plugin, 700 + u64::try_from(index).unwrap()))
            .await
            .unwrap()
            .outcome()
            .await
            .unwrap();
        assert!(
            matches!(
                terminal,
                InvocationOutcome::Failed(InvocationFailure::SessionLost)
            ) || mode == "partial_body"
                && matches!(
                    terminal,
                    InvocationOutcome::Failed(InvocationFailure::Timeout)
                ),
            "{mode}: {terminal:?}"
        );
        if mode == "partial_body" {
            // Durable timeout processing and forced child closure are both
            // authorized; process reap is the phase barrier shared by them.
            wait_pids_reaped(&fixture.pid_file).await;
            let state = service.lock();
            assert!(state.fence_requests.len() <= 1);
            assert!(state.fence_saw_reaped.iter().all(|reaped| *reaped));
            drop(state);
        } else {
            service.wait_fence().await;
            let state = service.lock();
            assert_eq!(state.fence_requests.len(), 1, "{mode}");
            assert_eq!(state.fence_saw_reaped, [true], "{mode}");
            drop(state);
        }
        assert!(
            read_pids(&fixture.pid_file)
                .iter()
                .all(|pid| process_is_absent(*pid))
        );
    }
}

#[cfg(unix)]
#[tokio::test]
async fn attributed_load_failure_reaps_reconciles_and_fences_the_mixed_graph_once() {
    let base = installed_plugin("z-base", 1, 4, PluginRuntimeState::Starting, Vec::new());
    let dependent = installed_plugin(
        "a-dependent",
        2,
        4,
        PluginRuntimeState::Starting,
        vec![Dependency {
            id: "z-base".to_owned(),
            requirement: "^1.0.0".to_owned(),
            services: Vec::new(),
        }],
    );
    let sibling = installed_plugin("m-sibling", 3, 4, PluginRuntimeState::Starting, Vec::new());
    let service = MockService::new(
        "load-failure",
        profile(
            vec![dependent, sibling, base],
            vec!["z-base", "a-dependent", "m-sibling"],
        ),
    );
    let fixture = HostFixture::new(
        "load-failure",
        json!({"loads": 3, "load_failure": "z-base"}),
    );
    service.require_reap_before_fence(fixture.pid_file.clone());
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(129)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    assert_eq!(
        supervisor.reconcile().await,
        Err(PluginRuntimeError::SessionLost)
    );
    service.wait_fence().await;
    let state = service.lock();
    assert_eq!(state.counts.reconcile_packages, 1);
    assert_eq!(state.fence_requests.len(), 1);
    assert_eq!(state.fence_saw_reaped, [true]);
    let entries = &state.fence_requests[0].entries;
    assert_eq!(
        entries
            .iter()
            .map(|entry| entry.plugin_id.as_str())
            .collect::<Vec<_>>(),
        ["a-dependent", "m-sibling", "z-base"]
    );
    assert!(entries.iter().any(|entry| {
        entry.plugin_id.as_str() == "z-base"
            && entry.disposition == PluginGraphFenceDisposition::Failing
            && entry.cause == PluginGraphFenceCause::CompileLoad
    }));
    assert!(entries.iter().any(|entry| {
        entry.plugin_id.as_str() == "a-dependent"
            && entry.disposition == PluginGraphFenceDisposition::SkippedDependent
    }));
    assert!(entries.iter().any(|entry| {
        entry.plugin_id.as_str() == "m-sibling"
            && entry.disposition == PluginGraphFenceDisposition::LoadedSibling
    }));
    drop(state);
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[cfg(unix)]
#[tokio::test]
async fn launch_failure_fences_the_fresh_graph_without_a_stale_trigger() {
    let failing = installed_plugin("a-failing", 1, 10, PluginRuntimeState::Starting, Vec::new());
    let sibling = installed_plugin("z-sibling", 2, 10, PluginRuntimeState::Starting, Vec::new());
    let initial = profile(
        vec![failing.clone(), sibling.clone()],
        vec!["a-failing", "z-sibling"],
    );
    let fixture = HostFixture::new(
        "launch-fresh-graph",
        json!({"loads": 2, "load_stall": "a-failing"}),
    );
    let service = MockService::new("launch-fresh-graph", initial.clone());
    service.require_reap_before_fence(fixture.pid_file.clone());
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = Arc::new(PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(299)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    ));
    let reconciling = Arc::clone(&supervisor);
    let reconcile = tokio::spawn(async move { reconciling.reconcile().await });

    wait_for_captured_frame(&fixture, "load", None).await;
    let mut current = initial;
    current.plugins[0].runtime_state = PluginRuntimeState::Degraded;
    current.plugins[0].failure_count = 1;
    service.update_profile(current);

    assert_eq!(
        reconcile.await.unwrap(),
        Err(PluginRuntimeError::SessionLost)
    );
    service.wait_fence().await;
    let state = service.lock();
    assert_eq!(state.fence_requests.len(), 1);
    assert_eq!(state.fence_saw_reaped, [true]);
    assert_eq!(state.fence_requests[0].entries.len(), 1);
    assert_eq!(
        state.fence_requests[0].entries[0].plugin_id,
        sibling.plugin_id
    );
    assert_eq!(
        state.fence_requests[0].entries[0].disposition,
        PluginGraphFenceDisposition::LoadedSibling
    );
    assert_eq!(
        state.fence_requests[0].entries[0].cause,
        PluginGraphFenceCause::SessionLost
    );
    assert_eq!(
        state.profile.plugins[0].activation_epoch,
        failing.activation_epoch
    );
    assert_eq!(
        state.profile.plugins[1].activation_epoch,
        sibling.activation_epoch + 1
    );
    drop(state);
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}

#[cfg(unix)]
#[tokio::test]
async fn concurrent_graph_drift_during_load_failure_never_fences_a_stale_plan() {
    let mut changed = chain_profile(1, PluginRuntimeState::Starting);
    changed.plugins[0].activation_epoch += 1;
    for (index, (label, current)) in [
        (
            "graph-addition",
            chain_profile(2, PluginRuntimeState::Starting),
        ),
        ("epoch-change", changed),
    ]
    .into_iter()
    .enumerate()
    {
        let fixture = HostFixture::new(
            &format!("launch-drift-{label}"),
            json!({"loads": 1, "load_stall": "plugin-00"}),
        );
        let service = MockService::new(
            &format!("launch-drift-{label}"),
            chain_profile(1, PluginRuntimeState::Starting),
        );
        service.require_reap_before_fence(fixture.pid_file.clone());
        let pids = Arc::new(Mutex::new(Vec::new()));
        let supervisor = Arc::new(PluginRuntimeSupervisor::for_test(
            service.clone(),
            fixture.policy(
                vec![session(300 + u64::try_from(index).unwrap())],
                Arc::clone(&pids),
            ),
            Arc::new(DenyCallbacks),
        ));
        let reconciling = Arc::clone(&supervisor);
        let reconcile = tokio::spawn(async move { reconciling.reconcile().await });

        // Seeing the load frame is the exact launch-phase barrier. The child
        // remains blocked until the unchanged compile/load deadline closes it.
        wait_for_captured_frame(&fixture, "load", None).await;
        service.update_profile(current.clone());

        assert_eq!(
            reconcile.await.unwrap(),
            Err(PluginRuntimeError::Fenced),
            "{label}"
        );
        wait_pids_reaped(&fixture.pid_file).await;
        assert_eq!(
            supervisor.snapshot().await.unwrap().lifecycle,
            PluginRuntimeLifecycle::Fenced,
            "{label}"
        );
        assert_eq!(
            supervisor.reconcile().await,
            Err(PluginRuntimeError::Fenced),
            "{label}"
        );
        assert!(matches!(
            supervisor
                .invoke(dispatch(
                    &current.plugins[0],
                    900 + u64::try_from(index).unwrap()
                ))
                .await,
            Err(PluginRuntimeError::Fenced)
        ));
        let state = service.lock();
        assert!(state.fence_requests.is_empty(), "{label}");
        assert_eq!(pids.lock().unwrap().len(), 1, "{label}");
        assert!(!fixture.violation_file.exists(), "{label}");
    }
}

#[cfg(unix)]
#[tokio::test]
async fn triggerless_runtime_loss_fences_mixed_graph_once_and_cas_failure_stays_fenced() {
    let fixture = HostFixture::new(
        "triggerless",
        json!({"loads": 3, "runtime_fault": "idle_exit"}),
    );
    let mut graph = chain_profile(3, PluginRuntimeState::Active);
    graph.plugins[0].runtime_state = PluginRuntimeState::Starting;
    let service = MockService::new("triggerless", graph);
    service.require_reap_before_fence(fixture.pid_file.clone());
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(130)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    let _ = supervisor.reconcile().await;
    service.wait_fence().await;
    {
        let state = service.lock();
        assert_eq!(state.fence_requests.len(), 1);
        let request = &state.fence_requests[0];
        assert_eq!(request.host_session_id, session(130).to_string());
        assert_eq!(request.entries.len(), 3);
        assert!(request.entries.iter().all(|entry| {
            entry.disposition == PluginGraphFenceDisposition::LoadedSibling
                && entry.cause == PluginGraphFenceCause::SessionLost
        }));
        assert_eq!(state.fence_saw_reaped, [true]);
    }

    let fixture = HostFixture::new(
        "fence-cas",
        json!({"loads": 1, "runtime_fault": "idle_exit"}),
    );
    let service = MockService::new("fence-cas", chain_profile(1, PluginRuntimeState::Active));
    service.lock().fail_fence = true;
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(131)], Arc::new(Mutex::new(Vec::new()))),
        Arc::new(DenyCallbacks),
    );
    let _ = supervisor.reconcile().await;
    service.wait_fence().await;
    assert_eq!(
        supervisor.snapshot().await.unwrap().lifecycle,
        PluginRuntimeLifecycle::Fenced
    );
}

#[cfg(unix)]
#[tokio::test]
async fn connect_hello_and_runtime_faults_are_triggerless_and_leave_no_orphan() {
    for (index, config) in [
        json!({"loads": 1, "hello": "malformed"}),
        json!({"loads": 1, "hello": "partial"}),
        json!({"loads": 1, "hello": "stalled"}),
        json!({"loads": 1, "hello": "wrong_product"}),
        json!({"loads": 1, "runtime_fault": "malformed"}),
        json!({"loads": 1, "runtime_fault": "partial"}),
        json!({"loads": 1, "runtime_fault": "stalled"}),
    ]
    .into_iter()
    .enumerate()
    {
        let fixture = HostFixture::new(&format!("fault-{index}"), config);
        let service = MockService::new(
            &format!("fault-{index}"),
            chain_profile(1, PluginRuntimeState::Starting),
        );
        service.require_reap_before_fence(fixture.pid_file.clone());
        let supervisor = PluginRuntimeSupervisor::for_test(
            service.clone(),
            fixture.policy(
                vec![session(150 + u64::try_from(index).unwrap())],
                Arc::new(Mutex::new(Vec::new())),
            ),
            Arc::new(DenyCallbacks),
        );
        let result = supervisor.reconcile().await;
        if result.is_ok() {
            // This releases the deliberately stalled runtime fixture. Closure
            // may win before or during shutdown; both returns are secure.
            let _ = supervisor.shutdown().await;
        }
        // The durable fence, not the shutdown return, is the phase barrier.
        service.wait_fence().await;
        let state = service.lock();
        assert_eq!(state.fence_requests.len(), 1, "fault {index}");
        assert!(state.fence_requests[0].entries.iter().all(|entry| {
            entry.disposition == PluginGraphFenceDisposition::LoadedSibling
                && entry.cause == PluginGraphFenceCause::SessionLost
        }));
        assert_eq!(state.fence_saw_reaped, [true]);
        drop(state);
        assert!(
            read_pids(&fixture.pid_file)
                .iter()
                .all(|pid| process_is_absent(*pid))
        );
    }

    let missing = unique_root("missing-host").join("missing");
    let service = MockService::new(
        "missing-host",
        chain_profile(1, PluginRuntimeState::Starting),
    );
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        PluginHostLaunchPolicy::explicit(
            missing,
            test_deadlines(),
            vec![session(170)],
            Arc::new(Mutex::new(Vec::new())),
        ),
        Arc::new(DenyCallbacks),
    );
    assert_eq!(
        supervisor.reconcile().await,
        Err(PluginRuntimeError::SessionLost)
    );
    service.wait_fence().await;
    let state = service.lock();
    assert_eq!(
        state.fence_requests[0].host_session_id,
        session(170).to_string()
    );
    assert_eq!(state.fence_requests[0].entries.len(), 1);
}

#[cfg(unix)]
#[tokio::test]
async fn graceful_and_forced_shutdown_reap_without_detached_processes() {
    for (index, shutdown) in ["graceful", "forced"].into_iter().enumerate() {
        let fixture = HostFixture::new(
            &format!("shutdown-{shutdown}"),
            json!({"loads": 1, "shutdown": shutdown}),
        );
        let service = MockService::new(
            &format!("shutdown-{shutdown}"),
            chain_profile(1, PluginRuntimeState::Active),
        );
        if shutdown == "forced" {
            service.require_reap_before_fence(fixture.pid_file.clone());
        }
        let pids = Arc::new(Mutex::new(Vec::new()));
        let supervisor = PluginRuntimeSupervisor::for_test(
            service.clone(),
            fixture.policy(
                vec![session(180 + u64::try_from(index).unwrap())],
                Arc::clone(&pids),
            ),
            Arc::new(DenyCallbacks),
        );
        supervisor.reconcile().await.unwrap();
        let result = supervisor.shutdown().await;
        if shutdown == "graceful" {
            assert_eq!(result, Ok(()));
            assert!(service.lock().fence_requests.is_empty());
        } else {
            assert!(matches!(result, Err(PluginRuntimeError::Closed)));
            service.wait_fence().await;
            assert_eq!(service.lock().fence_saw_reaped, [true]);
        }
        assert!(process_is_absent(pids.lock().unwrap()[0]));
    }
}

#[cfg(unix)]
#[tokio::test]
async fn due_retry_startup_and_restore_paths_preserve_dormancy_rules() {
    let mut due = chain_profile(3, PluginRuntimeState::Degraded);
    let retry_at = timestamp("2026-01-02T00:00:00Z");
    due.plugins[0].failure_count = 2;
    due.plugins[0].next_retry_at = Some(retry_at);
    due.plugins[1].policy_eligible = false;
    due.plugins[1].next_retry_at = Some(timestamp("2026-01-01T00:00:00Z"));
    due.plugins[2].desired_enabled = false;
    due.plugins[2].next_retry_at = due.plugins[1].next_retry_at;
    let fixture = HostFixture::new("due-retry", json!({"loads": 1}));
    let service = MockService::new("due-retry", due);
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service.clone(),
        fixture.policy(vec![session(190)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    assert_eq!(
        supervisor.next_reconcile_retry_at(None).await.unwrap(),
        Some(retry_at)
    );
    let snapshot = supervisor.reconcile().await.unwrap();
    assert_eq!(snapshot.admitting_plugins.len(), 1);
    assert_eq!(
        supervisor.next_reconcile_retry_at(None).await.unwrap(),
        None
    );
    {
        let state = service.lock();
        assert_eq!(state.counts.due_retries, 1);
        assert_eq!(state.due_requests[0].activation_epoch, 10);
        assert_eq!(state.profile.plugins[0].activation_epoch, 11);
        assert_eq!(state.profile.plugins[0].failure_count, 2);
        assert_eq!(
            state.profile.plugins[0].runtime_state,
            PluginRuntimeState::Active
        );
    }
    supervisor.restore_dormant().await.unwrap();
    assert!(process_is_absent(pids.lock().unwrap()[0]));
    assert_eq!(
        supervisor.snapshot().await.unwrap(),
        PluginRuntimeSnapshot::dormant()
    );
    let state = service.lock();
    assert_eq!(state.counts.open_sources, 1);
    assert!(state.fence_requests.is_empty());
}

#[cfg(unix)]
#[tokio::test]
async fn cascaded_completion_rebuilds_the_subscribed_plugin_baseline_once() {
    let profile_dir = unique_root("sqlite-cascade-resync");
    let owner = ProfileOwner::open(&profile_dir).unwrap();
    seed_sqlite_active_plugins_with_permissions(
        &profile_dir,
        1,
        vec![
            Permission {
                capability: Capability::EventsSubscribe,
                scope: PermissionScope::Events(EventScope {
                    event_kinds: vec![EventKind::TaskCompleted],
                }),
            },
            Permission {
                capability: Capability::TasksRead,
                scope: PermissionScope::Unscoped(UnscopedPermission {}),
            },
        ],
    );
    let service = sqlite_app_service(&owner);
    let parent = service
        .create_task(
            OperationId::new(),
            TaskDraft::new(TaskTitle::new("Parent").unwrap()),
        )
        .await
        .unwrap()
        .task()
        .unwrap()
        .id;
    let mut child = TaskDraft::new(TaskTitle::new("Child".to_owned()).unwrap());
    child.parent_id = Some(parent);
    child.due_date = Some("2027-01-01".parse().unwrap());
    child.recurrence_rule = Some(junban_domain::RecurrenceRule::new("daily").unwrap());
    let child = service
        .create_task(OperationId::new(), child)
        .await
        .unwrap()
        .task()
        .unwrap()
        .id;
    let completion = service
        .complete_task(OperationId::new(), parent)
        .await
        .unwrap();
    assert_eq!(
        completion.event.event_type.as_str(),
        EventType::TASK_COMPLETED
    );
    assert!(completion.event.snapshot.is_none());
    assert_eq!(completion.event.affected.task_ids.len(), 3);
    let successor = completion
        .event
        .affected
        .task_ids
        .iter()
        .copied()
        .find(|id| *id != parent && *id != child)
        .unwrap()
        .to_string();

    let runtime = SqliteRuntimeService::new(service, profile_dir.join("runtime-sources"));
    let fixture = HostFixture::new("sqlite-cascade-resync", json!({"loads_by_launch": [1, 1]}));
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        runtime.clone(),
        fixture.policy(vec![session(191), session(192)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    let ready = supervisor.reconcile().await.unwrap();
    assert_eq!(ready.admitting_plugins.len(), 1);
    assert_eq!(supervisor.reconcile().await.unwrap(), ready);
    let cursor = runtime
        .service
        .get_plugin_cursor(ready.admitting_plugins[0].clone())
        .await
        .unwrap();
    assert!(cursor.revision >= completion.event.revision);
    assert!(!cursor.resync_required);

    let frames = fixture.captured_frames();
    let mut task_records = frames
        .iter()
        .map(|capture| &capture["frame"]["resync_request"])
        .filter(|page| page["tag"] == "snapshot" && page["val"]["kind"] == "task")
        .flat_map(|page| page["val"]["records"]["val"].as_array().unwrap());
    let completed: BTreeSet<_> = task_records
        .clone()
        .filter(|task| task["status"] == "completed")
        .map(|task| task["id"].as_str().unwrap().to_owned())
        .collect();
    assert!(
        task_records.any(|task| task["id"] == successor.as_str() && task["status"] == "pending")
    );
    assert_eq!(
        completed,
        BTreeSet::from([parent.to_string(), child.to_string()])
    );
    assert!(
        frames
            .iter()
            .all(|capture| capture["frame"]["kind"] != "handle_event")
    );
    assert_eq!(
        frames
            .iter()
            .filter(|capture| capture["frame"]["resync_request"]["tag"] == "finalize")
            .count(),
        1
    );
    assert_eq!(pids.lock().unwrap().len(), 2);
    supervisor.shutdown().await.unwrap();
    drop(supervisor);
    drop(runtime);
    drop(owner);
    fs::remove_dir_all(profile_dir).unwrap();
}

#[test]
fn runtime_outcomes_without_receipts_are_not_durable_operator_results() {
    for outcome in [
        InvocationOutcome::Completed(Box::new(GuestInvocationOutcome::Deactivate(WitResult::Ok(
            (),
        )))),
        InvocationOutcome::Cancelled,
        InvocationOutcome::Failed(InvocationFailure::GuestTrap),
    ] {
        assert!(matches!(
            InvocationTerminal::Local(outcome).receipt(),
            Err(PluginRuntimeError::SessionLost)
        ));
    }
}

#[cfg(unix)]
async fn install_reopenable_plugin(service: &AppService, profile_dir: &Path) {
    use std::os::unix::fs::PermissionsExt as _;

    use junban_app::{
        PluginInstallSource, PluginPackageAdmission, ReplacePluginGrantsRequest, StagedFile,
        TrustPublisherRequest,
    };

    let component = include_bytes!("../../../junban-plugin-sdk/consumers/rust/rust-consumer.wasm");
    let key = ed25519_dalek::SigningKey::from_bytes(&[41; 32]);
    let public_key = key.verifying_key().to_bytes();
    let plugin_id = PluginId::parse("plugin-00").unwrap();
    let mut manifest = manifest(plugin_id.as_str(), Vec::new());
    manifest.runtime_profile = RuntimeProfile::Rust;
    manifest.publisher.key_id = junban_plugin_sdk::signer_key_id(&public_key).to_string();
    manifest.component_sha256 = Sha256Digest::of(component).to_string();
    // These capabilities cover the standard Rust consumer fixture's imports.
    let unscoped = |capability| Permission {
        capability,
        scope: PermissionScope::Unscoped(UnscopedPermission {}),
    };
    manifest.permissions = vec![
        unscoped(Capability::Commands),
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
        unscoped(Capability::UiView),
    ];
    manifest.surfaces.push(SurfaceDeclaration {
        id: "main".to_owned(),
        kind: SurfaceKind::View,
        title: "Main".to_owned(),
        icon: None,
        location: SurfaceLocation::Workspace,
        actions: vec!["apply".to_owned()],
    });
    manifest
        .settings
        .push(junban_plugin_sdk::SettingDeclaration {
            id: "notify".to_owned(),
            label: "Notify".to_owned(),
            description: "Enable test notifications".to_owned(),
            schema: junban_plugin_sdk::SettingSchema::Boolean { default: false },
        });
    let bytes = junban_plugin_sdk::pack_package(&manifest, component, &key).unwrap();
    let staged_path = profile_dir.join("fixture.jbp");
    fs::write(&staged_path, &bytes).unwrap();
    fs::set_permissions(&staged_path, fs::Permissions::from_mode(0o600)).unwrap();
    let stage = StagedFile::new(staged_path, u64::try_from(bytes.len()).unwrap());
    let admission = PluginPackageAdmission::inspect(stage).unwrap();
    service
        .trust_publisher(
            OperationId::new(),
            TrustPublisherRequest::new(public_key),
            Timestamp::now(),
        )
        .await
        .unwrap();
    service
        .set_community_plugin_policy(OperationId::new(), true, Timestamp::now())
        .await
        .unwrap();
    service
        .install_plugin_admission(
            OperationId::new(),
            admission,
            PluginInstallSource::LocalPackage,
            false,
            false,
            Timestamp::now(),
        )
        .await
        .unwrap();
    let plugin = service
        .get_installed_plugin(plugin_id.clone())
        .await
        .unwrap();
    let grants = ReplacePluginGrantsRequest::new(
        plugin_id.clone(),
        plugin.package_generation,
        &manifest.permissions,
        manifest.permissions.clone(),
    )
    .unwrap();
    service
        .replace_plugin_grants(OperationId::new(), grants, Timestamp::now())
        .await
        .unwrap();
    service
        .set_plugin_desired_enabled(OperationId::new(), plugin_id, true, Timestamp::now())
        .await
        .unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn no_plugin_owner_skips_missing_packages_without_changing_enabled_intent() {
    let profile_dir = unique_root("unavailable-package-store");
    let owner = ProfileOwner::open(&profile_dir).unwrap();
    let service = sqlite_app_service(&owner);
    install_reopenable_plugin(&service, &profile_dir).await;
    let before = service.get_installed_plugin_profile().await.unwrap();
    let revision = service.get_sync_state().await.unwrap().revision;
    drop((service, owner));

    let packages = profile_dir.join("plugins");
    let saved = profile_dir.join("saved-packages");
    fs::rename(&packages, &saved).unwrap();
    let owner = ProfileOwner::open_for_owner(
        &profile_dir,
        true,
        junban_storage::PluginAccess::Unavailable,
    )
    .unwrap();
    let service = sqlite_app_service(&owner);
    assert!(
        !packages.exists(),
        "unavailable packages must not be recreated"
    );
    assert_eq!(service.get_sync_state().await.unwrap().revision, revision);
    drop(service.create_backup().await.unwrap());
    drop((service, owner));

    fs::rename(&saved, &packages).unwrap();
    let reopened = ProfileOwner::open(&profile_dir).unwrap();
    let profile = sqlite_app_service(&reopened)
        .get_installed_plugin_profile()
        .await
        .unwrap();
    assert!(profile.plugins[0].desired_enabled);
    assert_eq!(
        profile.plugins[0].package_sha256,
        before.plugins[0].package_sha256
    );
    assert_eq!(
        profile.plugins[0].granted_capabilities,
        before.plugins[0].granted_capabilities
    );
    drop(reopened);
    fs::remove_dir_all(profile_dir).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn rejected_installation_fences_only_runtime_and_preserves_plugin_intent() {
    let profile_dir = unique_root("installation-trust-loss");
    let owner = ProfileOwner::open(&profile_dir).unwrap();
    let service = sqlite_app_service(&owner);
    install_reopenable_plugin(&service, &profile_dir).await;

    let fixture = HostFixture::new("installation-trust-loss", json!({"loads":1}));
    let pids = Arc::new(Mutex::new(Vec::new()));
    let mut policy = fixture.policy(
        vec![session(193), session(194), session(195)],
        Arc::clone(&pids),
    );
    let LaunchMode::Explicit {
        trust_lost,
        sessions,
        ..
    } = &mut policy.mode
    else {
        unreachable!()
    };
    let lost = Arc::new(AtomicBool::new(false));
    *trust_lost = Some(Arc::clone(&lost));
    let sessions = Arc::clone(sessions);
    let supervisor = PluginRuntimeSupervisor::new(service.clone(), policy);
    assert_eq!(
        supervisor
            .reconcile()
            .await
            .unwrap()
            .admitting_plugins
            .len(),
        1
    );
    supervisor.stop_for_reconfigure().await.unwrap();
    let trusted_pid = pids.lock().unwrap()[0];
    assert!(process_is_absent(trusted_pid));
    let before = service.get_installed_plugin_profile().await.unwrap();
    assert!(before.plugins[0].desired_enabled);
    let revision = service.get_sync_state().await.unwrap().revision;

    lost.store(true, Ordering::Release);
    assert_eq!(
        supervisor.reconcile().await,
        Err(PluginRuntimeError::Fenced)
    );
    let snapshot = supervisor.snapshot().await.unwrap();
    assert_eq!(snapshot.lifecycle, PluginRuntimeLifecycle::Fenced);
    assert!(snapshot.host_session_id.is_none() && snapshot.admitting_plugins.is_empty());
    lost.store(false, Ordering::Release);
    assert_eq!(
        supervisor.restore_dormant().await,
        Err(PluginRuntimeError::Fenced)
    );
    assert_eq!(
        supervisor.reconcile().await,
        Err(PluginRuntimeError::Fenced)
    );
    assert_eq!(
        sessions.lock().unwrap().len(),
        1,
        "must not try another launch"
    );
    assert_eq!(*pids.lock().unwrap(), [trusted_pid]);
    assert_eq!(read_pids(&fixture.pid_file), [trusted_pid]);
    assert_eq!(
        service.get_installed_plugin_profile().await.unwrap(),
        before
    );
    assert_eq!(service.get_sync_state().await.unwrap().revision, revision);

    service
        .create_task(
            OperationId::new(),
            TaskDraft::new(TaskTitle::new("still available").unwrap()),
        )
        .await
        .unwrap();
    let export = service
        .export_tasks(junban_app::ExportFormat::Json)
        .await
        .unwrap();
    assert!(
        fs::read_to_string(export.path())
            .unwrap()
            .contains("still available")
    );
    drop(export);
    drop((supervisor, service, owner));
    let reopened = ProfileOwner::open(&profile_dir).unwrap();
    let profile = sqlite_app_service(&reopened)
        .get_installed_plugin_profile()
        .await
        .unwrap();
    assert!(profile.plugins[0].desired_enabled);
    assert_eq!(
        profile.plugins[0].package_sha256,
        before.plugins[0].package_sha256
    );
    assert_eq!(
        profile.plugins[0].granted_capabilities,
        before.plugins[0].granted_capabilities
    );
    drop(reopened);
    fs::remove_dir_all(profile_dir).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn deactivation_failure_does_not_veto_a_durable_disable_or_uninstall() {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;

    for (method, path) in [
        ("POST", "/api/v1/plugins/plugin-00/disable"),
        ("DELETE", "/api/v1/plugins/plugin-00"),
    ] {
        let profile_dir = unique_root("sqlite-plugin-removal");
        let owner = ProfileOwner::open(&profile_dir).unwrap();
        let token = crate::generate_access_token();
        let mut state = crate::ServerState::new(
            owner.repository(),
            token.clone(),
            ["localhost".to_owned()],
            &profile_dir,
        )
        .unwrap();
        install_reopenable_plugin(&state.service, &profile_dir).await;
        let fixture = HostFixture::new(
            "sqlite-plugin-removal",
            json!({"loads": 1, "deactivate": "exit"}),
        );
        let pids = Arc::new(Mutex::new(Vec::new()));
        state.plugin_runtime = Arc::new(PluginRuntimeSupervisor::new(
            state.service.clone(),
            fixture.policy(vec![session(193)], Arc::clone(&pids)),
        ));
        assert_eq!(
            state
                .plugin_runtime
                .reconcile()
                .await
                .unwrap()
                .admitting_plugins
                .len(),
            1
        );
        let before = state.service.get_sync_state().await.unwrap().revision;
        let response = crate::api_only_router(state.clone())
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(path)
                    .header("host", "localhost")
                    .header("authorization", format!("Bearer {token}"))
                    .header("idempotency-key", OperationId::new().to_string())
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert!(process_is_absent(pids.lock().unwrap()[0]));
        let junban_app::EventCatchUp::Page { events, .. } =
            state.service.list_events(before).await.unwrap()
        else {
            panic!("stop and removal events must be retained");
        };
        assert_eq!(
            events
                .iter()
                .filter(|event| event.event_type.as_str() == EventType::PLUGIN_HEALTH_CHANGED)
                .count(),
            1
        );
        state.shutdown_plugin_runtime().await.unwrap();
        drop(state);
        drop(owner);

        let reopened = ProfileOwner::open(&profile_dir).unwrap();
        let profile = sqlite_app_service(&reopened)
            .get_installed_plugin_profile()
            .await
            .unwrap();
        if method == "DELETE" {
            assert!(profile.plugins.is_empty());
        } else {
            assert!(!profile.plugins[0].desired_enabled);
            assert_eq!(
                profile.plugins[0].runtime_state,
                PluginRuntimeState::Disabled
            );
        }
        drop(reopened);
        fs::remove_dir_all(profile_dir).unwrap();
    }
}

#[cfg(unix)]
#[tokio::test]
async fn restore_stops_before_replacement_when_plugin_drain_cannot_fence() {
    use axum::{
        body::{Body, to_bytes},
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;

    let profile_dir = unique_root("busy-restore-plugin-drain");
    let owner = ProfileOwner::open(&profile_dir).unwrap();
    let token = crate::generate_access_token();
    let mut state = crate::ServerState::new(
        owner.repository(),
        token.clone(),
        ["localhost".to_owned()],
        &profile_dir,
    )
    .unwrap();
    install_reopenable_plugin(&state.service, &profile_dir).await;
    let backup = fs::read(state.service.create_backup().await.unwrap().path()).unwrap();
    state
        .service
        .create_task(
            OperationId::new(),
            TaskDraft::new(TaskTitle::new("Only in the live workspace").unwrap()),
        )
        .await
        .unwrap();
    let fixture = HostFixture::new(
        "busy-restore-plugin-drain",
        json!({"loads": 1, "deactivate": "exit"}),
    );
    let pids = Arc::new(Mutex::new(Vec::new()));
    state.plugin_runtime = Arc::new(PluginRuntimeSupervisor::new(
        state.service.clone(),
        fixture.policy(vec![session(195)], Arc::clone(&pids)),
    ));
    state.start_plugin_runtime().await.unwrap();
    assert!(state.plugin_event_worker_is_running());
    let speech = state
        .speech_runtime()
        .admit(crate::speech_runtime::SpeechActivityKind::Synthesis)
        .unwrap();
    let app = crate::api_only_router(state.clone());
    let request = Request::post("/api/v1/backup/restore")
        .header("host", "localhost")
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/octet-stream")
        .body(Body::from(backup))
        .unwrap();
    let restoring = tokio::spawn(app.oneshot(request));
    // Cancellation means the cutover has its slot and the owner is quiescing.
    tokio::time::timeout(
        Duration::from_secs(10),
        speech.cancellation_token().cancelled(),
    )
    .await
    .unwrap();
    let response = crate::tests::with_full_storage_queue(&owner.repository(), || {}, async {
        drop(speech);
        restoring.await.unwrap().unwrap()
    })
    .await;
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    let body: serde_json::Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
    assert_eq!(body["error"]["code"], "maintenance_plugin_unavailable");
    assert_eq!(body["error"]["retryable"], false);
    assert!(state.maintenance().restart_required());
    assert!(process_is_absent(pids.lock().unwrap()[0]));
    assert!(!state.plugin_event_worker_is_running());
    let export = state
        .service
        .export_tasks(junban_app::ExportFormat::Json)
        .await
        .unwrap();
    assert!(
        fs::read_to_string(export.path())
            .unwrap()
            .contains("Only in the live workspace")
    );
    assert!(
        !fs::read_dir(profile_dir.join("backups"))
            .unwrap()
            .any(|entry| entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with('.'))
    );
    drop((export, state, owner));
    fs::remove_dir_all(profile_dir).unwrap();
}

#[cfg(unix)]
async fn fenced_supervisor_without_a_host() -> PluginRuntimeSupervisor {
    let fixture = HostFixture::new(
        "failed-stop-fence",
        json!({"loads": 1, "deactivate": "exit"}),
    );
    let service = MockService::new(
        "failed-stop-fence",
        chain_profile(1, PluginRuntimeState::Active),
    );
    service.lock().fail_fence = true;
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service,
        fixture.policy(vec![session(194)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    supervisor.reconcile().await.unwrap();
    assert_eq!(
        supervisor.stop_for_reconfigure().await,
        Err(PluginRuntimeError::Fenced)
    );
    assert!(process_is_absent(pids.lock().unwrap()[0]));
    supervisor
}

#[cfg(unix)]
#[tokio::test]
async fn reconfigure_never_reports_isolation_when_durable_fencing_fails() {
    let supervisor = fenced_supervisor_without_a_host().await;
    assert_eq!(
        supervisor.stop_for_reconfigure().await,
        Err(PluginRuntimeError::Fenced)
    );
}

#[cfg(unix)]
#[tokio::test]
async fn restore_can_replace_the_profile_after_a_failed_fence_reaped_the_host() {
    assert_fenced_restore(
        fenced_supervisor_without_a_host().await,
        axum::http::StatusCode::OK,
    )
    .await;
}

#[cfg(unix)]
#[tokio::test]
async fn restore_refuses_after_an_earlier_stop_joined_a_panicked_plugin_actor() {
    let service = MockService::new(
        "panicked-plugin-actor",
        chain_profile(1, PluginRuntimeState::Active),
    );
    let supervisor = PluginRuntimeSupervisor::for_test(
        service,
        PluginHostLaunchPolicy::default(),
        Arc::new(DenyCallbacks),
    );
    let (commands, mut incoming) = mpsc::channel(1);
    let join = tokio::spawn(async move {
        let _stop = incoming.recv().await.unwrap();
        panic!("injected plugin actor panic during stop");
    });
    *supervisor.actor.lock().unwrap() =
        Some(ActorLifecycle::Running(ActorOwner { commands, join }));
    assert_eq!(
        supervisor.stop_for_reconfigure().await,
        Err(PluginRuntimeError::Fenced)
    );
    assert_fenced_restore(supervisor, axum::http::StatusCode::SERVICE_UNAVAILABLE).await;
}

#[cfg(unix)]
async fn assert_fenced_restore(
    supervisor: PluginRuntimeSupervisor,
    expected: axum::http::StatusCode,
) {
    const LIVE_TASK: &str = "Added after the fenced restore backup";
    use axum::{
        body::{Body, to_bytes},
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;

    let profile_dir = unique_root("restore-previously-fenced");
    let owner = ProfileOwner::open(&profile_dir).unwrap();
    let token = crate::generate_access_token();
    let mut state = crate::ServerState::new(
        owner.repository(),
        token.clone(),
        ["localhost".to_owned()],
        &profile_dir,
    )
    .unwrap();
    state.plugin_runtime = Arc::new(supervisor);
    let backup = fs::read(state.service.create_backup().await.unwrap().path()).unwrap();
    state
        .service
        .create_task(
            OperationId::new(),
            TaskDraft::new(TaskTitle::new(LIVE_TASK).unwrap()),
        )
        .await
        .unwrap();
    let before = state.service.get_sync_state().await.unwrap();
    let request = Request::post("/api/v1/backup/restore")
        .header("host", "localhost")
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/octet-stream")
        .body(Body::from(backup))
        .unwrap();
    let response = crate::api_only_router(state.clone())
        .oneshot(request)
        .await
        .unwrap();
    assert_eq!(response.status(), expected);
    let body: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
    let replaced = expected == StatusCode::OK;
    if replaced {
        assert_eq!(body, json!({"restart_required": true}));
    } else {
        assert_eq!(body["error"]["code"], "maintenance_plugin_unavailable");
        assert!(state.maintenance().restart_required());
    }
    let after = state.service.get_sync_state().await.unwrap();
    assert_eq!(after.event_epoch != before.event_epoch, replaced);
    let export = state
        .service
        .export_tasks(junban_app::ExportFormat::Json)
        .await
        .unwrap();
    assert_eq!(
        fs::read_to_string(export.path())
            .unwrap()
            .contains(LIVE_TASK),
        !replaced
    );
    drop(export);
    assert_eq!(
        state.plugin_runtime.reconcile().await,
        Err(PluginRuntimeError::Fenced)
    );
    drop((state, owner));
    fs::remove_dir_all(profile_dir).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn slow_fenced_render_does_not_block_an_independent_render() {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;

    let profile_dir = unique_root("independent-renders");
    let owner = ProfileOwner::open(&profile_dir).unwrap();
    seed_sqlite_active_plugins_with_permissions(
        &profile_dir,
        2,
        vec![Permission {
            capability: Capability::UiView,
            scope: PermissionScope::Unscoped(UnscopedPermission {}),
        }],
    );
    let token = crate::generate_access_token();
    let mut state = crate::ServerState::new(
        owner.repository(),
        token.clone(),
        ["localhost".to_owned()],
        &profile_dir,
    )
    .unwrap();
    let runtime = SqliteRuntimeService::new(state.service.clone(), profile_dir.join("sources"));
    let fixture = HostFixture::new(
        "independent-renders",
        json!({"loads": 2, "invoke_modes": {"plugin-00": "hold"}, "render_success": true}),
    );
    let pids = Arc::new(Mutex::new(Vec::new()));
    state.plugin_runtime = Arc::new(PluginRuntimeSupervisor::for_test(
        runtime,
        fixture.policy(vec![session(195)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    ));
    let ready = state.plugin_runtime.reconcile().await.unwrap();
    assert_eq!(ready.admitting_plugins.len(), 2);
    let app = crate::api_only_router(state.clone());
    let render = |plugin: &str, generation: u64| {
        Request::post(format!("/api/v1/plugins/{plugin}/surfaces/main/render"))
            .header("host", "localhost")
            .header("authorization", format!("Bearer {token}"))
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "package_generation": generation,
                    "activation_epoch": 10,
                    "host_session_id": ready.host_session_id.unwrap().to_string(),
                })
                .to_string(),
            ))
            .unwrap()
    };
    let first = tokio::spawn(app.clone().oneshot(render("plugin-00", 1)));
    wait_for_captured_frame(&fixture, "invoke", Some("render_surface")).await;
    let response = tokio::time::timeout(
        Duration::from_secs(1),
        app.clone().oneshot(render("plugin-01", 2)),
    )
    .await
    .expect("independent surface must not queue behind the held guest")
    .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert!(!first.is_finished());
    first.abort();
    let _ = first.await;
    state.shutdown_plugin_runtime().await.unwrap();
    assert!(process_is_absent(pids.lock().unwrap()[0]));
    drop(app);
    drop(state);
    drop(owner);
    fs::remove_dir_all(profile_dir).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn an_ineligible_dependency_does_not_load_or_restart_an_independent_plugin() {
    let mut blocked = installed_plugin(
        "restricted-base",
        1,
        10,
        PluginRuntimeState::Active,
        Vec::new(),
    );
    blocked.policy_eligible = false;
    let dependent = installed_plugin(
        "restricted-dependent",
        2,
        10,
        PluginRuntimeState::Active,
        vec![Dependency {
            id: "restricted-base".to_owned(),
            requirement: "^1.0.0".to_owned(),
            services: Vec::new(),
        }],
    );
    let independent = installed_plugin(
        "allowed-plugin",
        3,
        10,
        PluginRuntimeState::Active,
        Vec::new(),
    );
    let allowed = independent.plugin_id.clone();
    let service = MockService::new(
        "restricted-selection",
        profile(
            vec![blocked, dependent, independent],
            vec!["restricted-base", "restricted-dependent", "allowed-plugin"],
        ),
    );
    let fixture = HostFixture::new("restricted-selection", json!({"loads": 1}));
    let pids = Arc::new(Mutex::new(Vec::new()));
    let supervisor = PluginRuntimeSupervisor::for_test(
        service,
        fixture.policy(vec![session(196)], Arc::clone(&pids)),
        Arc::new(DenyCallbacks),
    );
    let ready = supervisor.reconcile().await.unwrap();
    assert_eq!(ready.admitting_plugins, [allowed]);
    assert_eq!(supervisor.reconcile().await.unwrap(), ready);
    let activation_count = fixture
        .captured_frames()
        .iter()
        .filter(|capture| capture["frame"]["kind"] == "activate")
        .count();
    assert_eq!(activation_count, 1);
    supervisor.shutdown().await.unwrap();
    assert!(process_is_absent(pids.lock().unwrap()[0]));
}
