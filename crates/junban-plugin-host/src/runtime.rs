//! Run component instances in limited stores and correlate callbacks with the
//! active invocation; guest code does not receive direct workspace access.

use std::{
    collections::BTreeMap,
    sync::{Arc, Condvar, Mutex, mpsc},
    time::{Duration, Instant},
};

use junban_plugin_sdk::{
    AuthorityFence, CallbackFence, ChildFrame, HOST_CONCURRENT_INVOCATIONS_MAX, HostCallKind,
    HostCallReply, HostCallRequest, HostFailureCode, InvocationMode, InvocationOutcome,
    InvocationRequest, Permission, RuntimeLimits, RuntimeProfile, SdkError, TypedChildMessage,
    inspect_component_for_runtime, private_body_types as neutral, validate_callback_correlation,
    validate_host_call_authority,
};
use wasmtime::{
    Engine, ResourceLimiter, Store, StoreLimits, StoreLimitsBuilder, Trap, component::Component,
};
use wasmtime::{component::HasData, component::HasSelf, component::Linker};
use wasmtime_wasi::{WasiCtx, WasiCtxBuilder, WasiCtxView, WasiView};

use crate::{HostError, bindings, transfer_bounds::HOSTCALL_TRANSFER_FUEL};

pub(crate) struct OutboundMessage {
    pub frame: ChildFrame,
    pub body: Vec<u8>,
}

impl OutboundMessage {
    pub fn frame(frame: ChildFrame) -> Self {
        Self {
            frame,
            body: Vec::new(),
        }
    }

    fn typed(message: TypedChildMessage) -> Self {
        let (frame, body) = message.into_parts();
        Self { frame, body }
    }
}

struct PendingCallback {
    callback: CallbackFence,
    kind: HostCallKind,
    reply: mpsc::SyncSender<HostCallReply>,
}

// Wasmtime can rearm a relative deadline after its callback returns. Reassert
// a stop only while the invocation is draining, never on an idle Engine.
const STOP_EPOCH_INTERVAL: Duration = Duration::from_millis(5);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum StopReason {
    Timeout,
    Cancelled,
    Aborted,
}

struct ActiveInvocation {
    fence: AuthorityFence,
    deadline: Instant,
    stop: Option<StopReason>,
    epoch_advanced: bool,
    completing: bool,
}

#[derive(Default)]
struct RuntimeStatus {
    loaded: bool,
    worker_stopped: bool,
    active: Option<ActiveInvocation>,
    completed_terminal: Option<AuthorityFence>,
    pending: Option<PendingCallback>,
    watchdog_shutdown: bool,
}

#[derive(Default)]
struct InvocationAdmission {
    active: BTreeMap<String, AuthorityFence>,
}

#[derive(Default)]
pub(crate) struct SharedInvocationAdmission {
    inner: Mutex<InvocationAdmission>,
}

impl SharedInvocationAdmission {
    fn lock(&self) -> std::sync::MutexGuard<'_, InvocationAdmission> {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn try_reserve(&self, fence: &AuthorityFence) -> bool {
        let mut admission = self.lock();
        if admission.active.len() >= HOST_CONCURRENT_INVOCATIONS_MAX
            || admission.active.contains_key(&fence.plugin_id)
        {
            return false;
        }
        admission
            .active
            .insert(fence.plugin_id.clone(), fence.clone());
        true
    }

    fn release(&self, fence: &AuthorityFence) {
        let mut admission = self.lock();
        if admission
            .active
            .get(&fence.plugin_id)
            .is_some_and(|active| active.exact_matches(fence))
        {
            admission.active.remove(&fence.plugin_id);
        }
    }

    #[cfg(test)]
    fn active_count(&self) -> usize {
        self.lock().active.len()
    }
}

pub(crate) struct SharedRuntimeStatus {
    plugin_id: String,
    admission: Arc<SharedInvocationAdmission>,
    inner: Mutex<RuntimeStatus>,
    changed: Condvar,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum StartError {
    NotLoaded,
    Busy,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum CallbackRouteError {
    Stale,
    Wrong,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum CancelResult {
    Won,
    Lost,
    Stale,
    WorkerStopped,
}

impl SharedRuntimeStatus {
    pub fn new(plugin_id: String, admission: Arc<SharedInvocationAdmission>) -> Self {
        Self {
            plugin_id,
            admission,
            inner: Mutex::new(RuntimeStatus::default()),
            changed: Condvar::new(),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, RuntimeStatus> {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn mark_loaded(&self) {
        self.lock().loaded = true;
    }

    pub fn mark_unloaded(&self) {
        let (active, pending) = {
            let mut status = self.lock();
            status.loaded = false;
            let active = status.active.take();
            let pending = status.pending.take();
            self.changed.notify_all();
            (active, pending)
        };
        if let Some(active) = active {
            self.admission.release(&active.fence);
        }
        cancel_pending(pending);
    }

    pub fn is_loaded(&self) -> bool {
        self.lock().loaded
    }

    pub fn worker_stopped_unexpectedly(&self) -> bool {
        self.lock().worker_stopped
    }

    pub fn start(&self, fence: AuthorityFence, timeout: Duration) -> Result<(), StartError> {
        let mut status = self.lock();
        if !status.loaded || fence.plugin_id != self.plugin_id {
            return Err(StartError::NotLoaded);
        }
        if status.active.is_some() || !self.admission.try_reserve(&fence) {
            return Err(StartError::Busy);
        }
        let Some(deadline) = Instant::now().checked_add(timeout) else {
            self.admission.release(&fence);
            return Err(StartError::Busy);
        };
        // A newly admitted invocation advances terminal authority. From this
        // point, a cancel for the previous invocation must be stale rather
        // than accepted by its retained completion fence.
        status.completed_terminal = None;
        status.active = Some(ActiveInvocation {
            fence,
            deadline,
            stop: None,
            epoch_advanced: false,
            completing: false,
        });
        self.changed.notify_all();
        Ok(())
    }

    /// Linearize an exact cancel against natural completion. The winning
    /// cancel waits until the runtime owner has dropped the active Store; a
    /// timeout that won first remains authoritative.
    pub fn cancel_and_wait(&self, fence: &AuthorityFence) -> CancelResult {
        self.cancel_and_wait_after_linearization(fence, |_| {})
    }

    fn cancel_and_wait_after_linearization(
        &self,
        fence: &AuthorityFence,
        after_linearization: impl FnOnce(bool),
    ) -> CancelResult {
        let mut status = self.lock();
        let Some(active) = status.active.as_mut() else {
            return if status
                .completed_terminal
                .as_ref()
                .is_some_and(|completed| completed.exact_matches(fence))
            {
                CancelResult::Lost
            } else {
                CancelResult::Stale
            };
        };
        if !active.fence.exact_matches(fence) {
            return CancelResult::Stale;
        }
        let won = if active.stop.is_none() && !active.completing {
            active.stop = Some(StopReason::Cancelled);
            self.changed.notify_all();
            true
        } else {
            false
        };
        after_linearization(won);
        while status
            .active
            .as_ref()
            .is_some_and(|active| active.fence.exact_matches(fence))
        {
            status = self
                .changed
                .wait(status)
                .unwrap_or_else(std::sync::PoisonError::into_inner);
        }
        if status.worker_stopped {
            CancelResult::WorkerStopped
        } else if won {
            CancelResult::Won
        } else {
            CancelResult::Lost
        }
    }

    /// Stop whichever invocation belongs to the loaded activation and wait for
    /// Store destruction. Used by unload and shutdown before their own ack.
    pub fn cancel_active_and_wait(&self) {
        let mut status = self.lock();
        let Some(fence) = status.active.as_ref().map(|active| active.fence.clone()) else {
            return;
        };
        if let Some(active) = status.active.as_mut()
            && active.stop.is_none()
            && !active.completing
        {
            active.stop = Some(StopReason::Cancelled);
            self.changed.notify_all();
        }
        while status
            .active
            .as_ref()
            .is_some_and(|active| active.fence.exact_matches(&fence))
        {
            status = self
                .changed
                .wait(status)
                .unwrap_or_else(std::sync::PoisonError::into_inner);
        }
    }

    /// Fatal input/EOF has no peer to consume a terminal frame. Interrupt and
    /// drain silently so all scoped child threads can join without emitting a
    /// fabricated result after the protocol stream ended.
    pub fn abort_active_and_wait(&self) {
        let mut status = self.lock();
        let Some(fence) = status.active.as_ref().map(|active| active.fence.clone()) else {
            return;
        };
        if let Some(active) = status.active.as_mut() {
            active.stop = Some(StopReason::Aborted);
            self.changed.notify_all();
        }
        while status
            .active
            .as_ref()
            .is_some_and(|active| active.fence.exact_matches(&fence))
        {
            status = self
                .changed
                .wait(status)
                .unwrap_or_else(std::sync::PoisonError::into_inner);
        }
    }

    /// Linearize natural completion against controls. Successful Stores are
    /// retained and their terminal is enqueued under the control lock. A
    /// failed/stopped Store can take nontrivial time to drop, so completion is
    /// frozen first, destruction happens without the lock, and only then is
    /// the terminal enqueued and `active` cleared.
    fn complete(
        &self,
        fence: &AuthorityFence,
        result: Result<TypedChildMessage, HostFailureCode>,
        outbound: &mpsc::SyncSender<OutboundMessage>,
        discard_failed_store: impl FnOnce(),
    ) {
        let mut status = self.lock();
        let Some(active) = status.active.as_ref() else {
            return;
        };
        if !active.fence.exact_matches(fence) {
            return;
        }
        if active.stop.is_none() && Instant::now() >= active.deadline {
            status
                .active
                .as_mut()
                .expect("active invocation disappeared")
                .stop = Some(StopReason::Timeout);
        }

        let result = match (
            status
                .active
                .as_ref()
                .expect("active invocation disappeared")
                .stop,
            result,
        ) {
            (None, Ok(message)) => {
                if outbound.try_send(OutboundMessage::typed(message)).is_ok() {
                    self.admission.release(fence);
                    status.completed_terminal = Some(fence.clone());
                    status.active = None;
                    let pending = status.pending.take();
                    self.changed.notify_all();
                    drop(status);
                    cancel_pending(pending);
                    return;
                }

                // A terminal that cannot reserve bounded writer capacity is a
                // transport failure, not a successful retained invocation.
                // Destroy the Store and fail this activation closed without
                // blocking watchdog/control ownership on the writer.
                status
                    .active
                    .as_mut()
                    .expect("active invocation disappeared")
                    .completing = true;
                status.loaded = false;
                self.changed.notify_all();
                drop(status);
                discard_failed_store();
                let pending = {
                    let mut status = self.lock();
                    if status
                        .active
                        .as_ref()
                        .is_some_and(|active| active.fence.exact_matches(fence))
                    {
                        self.admission.release(fence);
                        status.active = None;
                    }
                    let pending = status.pending.take();
                    self.changed.notify_all();
                    pending
                };
                cancel_pending(pending);
                return;
            }
            (_, result) => result,
        };

        status
            .active
            .as_mut()
            .expect("active invocation disappeared")
            .completing = true;
        self.changed.notify_all();
        drop(status);

        discard_failed_store();

        let pending = {
            let mut status = self.lock();
            let Some(active) = status.active.as_ref() else {
                return;
            };
            if !active.fence.exact_matches(fence) {
                return;
            }
            let message = match (active.stop, result) {
                (Some(StopReason::Timeout), _) => {
                    Some(OutboundMessage::frame(ChildFrame::Failed {
                        fence: fence.clone(),
                        code: HostFailureCode::Timeout,
                    }))
                }
                (Some(StopReason::Cancelled), _) => {
                    Some(OutboundMessage::frame(ChildFrame::Cancelled {
                        fence: fence.clone(),
                    }))
                }
                (Some(StopReason::Aborted), _) => None,
                (None, Err(code)) => Some(OutboundMessage::frame(ChildFrame::Failed {
                    fence: fence.clone(),
                    code,
                })),
                (None, Ok(_)) => unreachable!("successful Store was selected for destruction"),
            };
            let terminal_enqueued = if let Some(message) = message {
                if outbound.try_send(message).is_ok() {
                    true
                } else {
                    status.loaded = false;
                    false
                }
            } else {
                false
            };
            self.admission.release(fence);
            if terminal_enqueued {
                status.completed_terminal = Some(fence.clone());
            }
            status.active = None;
            let pending = status.pending.take();
            self.changed.notify_all();
            pending
        };
        cancel_pending(pending);
    }

    fn register_callback(
        &self,
        pending: PendingCallback,
        message: OutboundMessage,
        outbound: &mpsc::SyncSender<OutboundMessage>,
    ) -> Result<(), HostError> {
        let mut status = self.lock();
        let authority = pending.callback.authority();
        if status.pending.is_some()
            || !status.active.as_ref().is_some_and(|active| {
                active.fence.exact_matches(&authority)
                    && active.stop.is_none()
                    && !active.completing
            })
        {
            return Err(HostError::Runtime);
        }
        status.pending = Some(pending);
        match outbound.try_send(message) {
            Ok(()) => {
                self.changed.notify_all();
                Ok(())
            }
            Err(_) => {
                status.pending = None;
                self.changed.notify_all();
                Err(HostError::Runtime)
            }
        }
    }

    /// Hand an admitted reply to the callback this invocation is waiting on. The
    /// reply was fully validated and decoded when its message was read.
    pub fn route_callback(
        &self,
        callback: &CallbackFence,
        kind: HostCallKind,
        reply: HostCallReply,
    ) -> Result<(), CallbackRouteError> {
        let mut status = self.lock();
        let Some(pending) = status.pending.as_ref() else {
            return Err(CallbackRouteError::Stale);
        };
        let Some(active) = status.active.as_ref() else {
            return Err(CallbackRouteError::Stale);
        };
        if active.stop.is_some()
            || validate_callback_correlation(&active.fence, pending.callback.callback_id, callback)
                .is_err()
        {
            return Err(CallbackRouteError::Stale);
        }
        if pending.callback != *callback || pending.kind != kind {
            return Err(CallbackRouteError::Wrong);
        }
        let pending = status.pending.take().expect("pending callback disappeared");
        self.changed.notify_all();
        drop(status);
        pending
            .reply
            .send(reply)
            .map_err(|_| CallbackRouteError::Stale)
    }

    /// This entry's isolated deadline/cancel owner. An epoch increment is
    /// Engine-wide, but every Store's deadline callback consults only its own
    /// status and immediately extends an unrelated entry's deadline.
    pub fn run_watchdog(&self, engine: &Engine) {
        self.run_watchdog_with(|| engine.increment_epoch());
    }

    fn run_watchdog_with(&self, mut interrupt: impl FnMut()) {
        loop {
            let pending = {
                let mut status = self.lock();
                loop {
                    if status.watchdog_shutdown {
                        return;
                    }
                    let Some(active) = status.active.as_mut() else {
                        status = self
                            .changed
                            .wait(status)
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        continue;
                    };
                    if active.completing {
                        status = self
                            .changed
                            .wait(status)
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        continue;
                    }
                    if active.stop.is_none() {
                        let now = Instant::now();
                        if now >= active.deadline {
                            active.stop = Some(StopReason::Timeout);
                            continue;
                        }
                        let duration = active.deadline.saturating_duration_since(now);
                        let (next, _) = self
                            .changed
                            .wait_timeout(status, duration)
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        status = next;
                        continue;
                    }
                    if active.epoch_advanced {
                        let (next, wait) = self
                            .changed
                            .wait_timeout(status, STOP_EPOCH_INTERVAL)
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        status = next;
                        if wait.timed_out()
                            && !status.watchdog_shutdown
                            && status.active.as_ref().is_some_and(|active| {
                                active.epoch_advanced && active.stop.is_some() && !active.completing
                            })
                        {
                            interrupt();
                        }
                        continue;
                    }
                    active.epoch_advanced = true;
                    let pending = status.pending.take();
                    // Advance before releasing the authority lock so an old
                    // stop can never interrupt a newly admitted invocation.
                    interrupt();
                    break pending;
                }
            };
            cancel_pending(pending);
        }
    }

    fn should_interrupt_store(&self) -> bool {
        self.lock()
            .active
            .as_ref()
            .is_some_and(|active| active.stop.is_some())
    }

    fn require_running(&self, fence: &AuthorityFence) -> Result<(), HostFailureCode> {
        let mut status = self.lock();
        let active = status
            .active
            .as_mut()
            .filter(|active| active.fence.exact_matches(fence) && !active.completing)
            .ok_or(HostFailureCode::StaleAuthority)?;
        if active.stop.is_none() && Instant::now() >= active.deadline {
            active.stop = Some(StopReason::Timeout);
            self.changed.notify_all();
        }
        match active.stop {
            None => Ok(()),
            Some(StopReason::Timeout) => Err(HostFailureCode::Timeout),
            Some(StopReason::Cancelled | StopReason::Aborted) => {
                Err(HostFailureCode::StaleAuthority)
            }
        }
    }

    pub fn shutdown_watchdog(&self) {
        let mut status = self.lock();
        status.watchdog_shutdown = true;
        self.changed.notify_all();
    }

    pub fn worker_stopped(&self) {
        let (active, pending) = {
            let mut status = self.lock();
            status.loaded = false;
            status.worker_stopped = true;
            let active = status.active.take();
            let pending = status.pending.take();
            self.changed.notify_all();
            (active, pending)
        };
        if let Some(active) = active {
            self.admission.release(&active.fence);
        }
        cancel_pending(pending);
    }
}

fn cancel_pending(pending: Option<PendingCallback>) {
    if let Some(pending) = pending {
        let _ = pending.reply.send(HostCallReply::Cancelled(pending.kind));
    }
}

pub(crate) struct LoadRequest {
    pub component: Vec<u8>,
    pub import_export_fingerprint: String,
    pub runtime_profile: RuntimeProfile,
    pub grants: Vec<Permission>,
    pub limits: RuntimeLimits,
}

pub(crate) struct InvokeRequest {
    pub fence: AuthorityFence,
    pub mode: InvocationMode,
    pub request: InvocationRequest,
}

pub(crate) enum RuntimeCommand {
    Load {
        request: LoadRequest,
        reply: mpsc::SyncSender<Result<(), HostFailureCode>>,
    },
    Invoke(InvokeRequest),
    Shutdown {
        reply: mpsc::SyncSender<()>,
    },
}

pub(crate) fn run_runtime(
    engine: Engine,
    commands: mpsc::Receiver<RuntimeCommand>,
    outbound: mpsc::SyncSender<OutboundMessage>,
    status: Arc<SharedRuntimeStatus>,
) {
    struct WorkerGuard(Arc<SharedRuntimeStatus>);
    impl Drop for WorkerGuard {
        fn drop(&mut self) {
            self.0.worker_stopped();
        }
    }

    let _guard = WorkerGuard(status.clone());
    let mut loaded = None;
    while let Ok(command) = commands.recv() {
        match command {
            RuntimeCommand::Load { request, reply } => {
                let result =
                    LoadedRuntime::load(&engine, request, outbound.clone(), status.clone());
                if result.is_ok() {
                    status.mark_loaded();
                }
                let result = result.map(|runtime| {
                    loaded = Some(runtime);
                });
                let _ = reply.send(result);
            }
            RuntimeCommand::Invoke(request) => {
                let fence = request.fence.clone();
                let result = loaded
                    .as_mut()
                    .ok_or(HostFailureCode::StaleAuthority)
                    .and_then(|runtime| runtime.invoke(request));
                status.complete(&fence, result, &outbound, || {
                    if let Some(runtime) = loaded.as_mut() {
                        runtime.discard_instance();
                    }
                });
            }
            RuntimeCommand::Shutdown { reply } => {
                drop(loaded.take());
                status.mark_unloaded();
                let _ = reply.send(());
                break;
            }
        }
    }
}

struct InvocationState {
    fence: AuthorityFence,
    mode: InvocationMode,
    next_callback_id: u32,
    log_bytes: usize,
    host_failure: Option<HostFailureCode>,
}

struct RuntimeLimiter {
    inner: StoreLimits,
    resource_failure: bool,
}

impl RuntimeLimiter {
    fn reset(&mut self) {
        self.resource_failure = false;
    }

    fn record(&mut self, result: &wasmtime::Result<bool>) {
        if !matches!(result, Ok(true)) {
            self.resource_failure = true;
        }
    }
}

impl ResourceLimiter for RuntimeLimiter {
    fn memory_growing(
        &mut self,
        current: usize,
        desired: usize,
        maximum: Option<usize>,
    ) -> wasmtime::Result<bool> {
        let result = self.inner.memory_growing(current, desired, maximum);
        self.record(&result);
        result
    }

    fn memory_grow_failed(&mut self, error: wasmtime::Error) -> wasmtime::Result<()> {
        self.resource_failure = true;
        self.inner.memory_grow_failed(error)
    }

    fn table_growing(
        &mut self,
        current: usize,
        desired: usize,
        maximum: Option<usize>,
    ) -> wasmtime::Result<bool> {
        let result = self.inner.table_growing(current, desired, maximum);
        self.record(&result);
        result
    }

    fn table_grow_failed(&mut self, error: wasmtime::Error) -> wasmtime::Result<()> {
        self.resource_failure = true;
        self.inner.table_grow_failed(error)
    }

    fn instances(&self) -> usize {
        self.inner.instances()
    }

    fn tables(&self) -> usize {
        self.inner.tables()
    }

    fn memories(&self) -> usize {
        self.inner.memories()
    }
}

struct StoreState {
    limiter: RuntimeLimiter,
    table: wasmtime::component::ResourceTable,
    wasi: WasiCtx,
    stderr: wasmtime_wasi::p2::pipe::MemoryOutputPipe,
    bridge: CallbackBridge,
    grants: Vec<Permission>,
    runtime_limits: RuntimeLimits,
    invocation: Option<InvocationState>,
}

impl WasiView for StoreState {
    fn ctx(&mut self) -> WasiCtxView<'_> {
        WasiCtxView {
            ctx: &mut self.wasi,
            table: &mut self.table,
        }
    }
}

struct HasWasi;
impl HasData for HasWasi {
    type Data<'a> = WasiCtxView<'a>;
}

struct HasIo;
impl HasData for HasIo {
    type Data<'a> = &'a mut wasmtime::component::ResourceTable;
}

#[derive(Clone)]
struct CallbackBridge {
    outbound: mpsc::SyncSender<OutboundMessage>,
    status: Arc<SharedRuntimeStatus>,
}

impl CallbackBridge {
    fn call(
        &self,
        invocation: &mut InvocationState,
        grants: &[Permission],
        request: HostCallRequest,
        log_bytes_max: usize,
    ) -> Result<HostCallReply, HostFailureCode> {
        let kind = request.kind();
        validate_host_call_authority(kind, invocation.mode, grants)
            .map_err(|_| HostFailureCode::PermissionDenied)?;
        let callback_id = invocation.next_callback_id;
        invocation.next_callback_id = callback_id
            .checked_add(1)
            .ok_or(HostFailureCode::ResourceLimit)?;
        let callback = CallbackFence {
            plugin_id: invocation.fence.plugin_id.clone(),
            package_generation: invocation.fence.package_generation,
            activation_epoch: invocation.fence.activation_epoch,
            host_session_id: invocation.fence.host_session_id.clone(),
            invocation_id: invocation.fence.invocation_id.clone(),
            callback_id,
        };
        let message = request
            .into_child_message(callback.clone())
            .map_err(|_| HostFailureCode::ResourceLimit)?;
        let message = OutboundMessage::typed(message);
        if kind == HostCallKind::Log {
            invocation.log_bytes = invocation
                .log_bytes
                .checked_add(message.body.len())
                .ok_or(HostFailureCode::ResourceLimit)?;
            if invocation.log_bytes > log_bytes_max {
                return Err(HostFailureCode::ResourceLimit);
            }
        }
        let (reply_sender, reply_receiver) = mpsc::sync_channel(1);
        self.status
            .register_callback(
                PendingCallback {
                    callback,
                    kind,
                    reply: reply_sender,
                },
                message,
                &self.outbound,
            )
            .map_err(|_| HostFailureCode::Unavailable)?;
        reply_receiver
            .recv()
            .map_err(|_| HostFailureCode::Unavailable)
    }
}

impl StoreState {
    fn failure(&mut self, code: HostFailureCode) -> wasmtime::Error {
        if let Some(invocation) = self.invocation.as_mut() {
            invocation.host_failure = Some(code);
        }
        wasmtime::Error::msg("guest host call rejected")
    }

    fn callback(&mut self, request: HostCallRequest) -> wasmtime::Result<HostCallReply> {
        let log_bytes_max = usize::try_from(self.runtime_limits.guest_log_invocation_bytes)
            .map_err(|_| self.failure(HostFailureCode::Internal))?;
        let invocation = self
            .invocation
            .as_mut()
            .ok_or_else(|| wasmtime::Error::msg("capability call outside invocation"))?;
        match self
            .bridge
            .call(invocation, &self.grants, request, log_bytes_max)
        {
            Ok(reply) => Ok(reply),
            Err(code) => Err(self.failure(code)),
        }
    }
}

fn cancelled_host_error() -> bindings::junban::plugin::types::HostError {
    neutral::HostError {
        code: neutral::ErrorCode::Cancelled,
        field: None,
        message: "capability call cancelled".into(),
    }
    .into()
}

impl bindings::junban::plugin::types::Host for StoreState {}

impl bindings::junban::plugin::completion_types::Host for StoreState {}

impl bindings::junban::plugin::host_tasks::Host for StoreState {
    fn query_tasks(
        &mut self,
        query: bindings::junban::plugin::types::TaskQuery,
    ) -> wasmtime::Result<
        Result<
            bindings::junban::plugin::types::TaskPage,
            bindings::junban::plugin::types::HostError,
        >,
    > {
        let query = query
            .try_into()
            .map_err(|_| self.failure(HostFailureCode::ResourceLimit))?;
        match self.callback(HostCallRequest::QueryTasks(query))? {
            HostCallReply::QueryTasks(neutral::WitResult::Ok(page)) => Ok(Ok(page.into())),
            HostCallReply::QueryTasks(neutral::WitResult::Err(error)) => Ok(Err(error.into())),
            HostCallReply::Cancelled(HostCallKind::QueryTasks) => Ok(Err(cancelled_host_error())),
            _ => Err(wasmtime::Error::msg("capability reply kind mismatch")),
        }
    }
}

impl bindings::junban::plugin::host_completions::Host for StoreState {
    fn count_completed(
        &mut self,
        window: Option<bindings::junban::plugin::completion_types::CompletionWindow>,
    ) -> wasmtime::Result<
        Result<
            bindings::junban::plugin::completion_types::CompletionSummary,
            bindings::junban::plugin::types::HostError,
        >,
    > {
        let window = window
            .map(TryInto::try_into)
            .transpose()
            .map_err(|_| self.failure(HostFailureCode::ResourceLimit))?;
        match self.callback(HostCallRequest::CountCompleted(window))? {
            HostCallReply::CountCompleted(neutral::WitResult::Ok(summary)) => {
                Ok(Ok(summary.into()))
            }
            HostCallReply::CountCompleted(neutral::WitResult::Err(error)) => Ok(Err(error.into())),
            HostCallReply::Cancelled(HostCallKind::CountCompleted) => {
                Ok(Err(cancelled_host_error()))
            }
            _ => Err(wasmtime::Error::msg("capability reply kind mismatch")),
        }
    }
}

impl bindings::junban::plugin::host_projects::Host for StoreState {
    fn query_projects(
        &mut self,
        query: bindings::junban::plugin::types::CatalogQuery,
    ) -> wasmtime::Result<
        Result<
            bindings::junban::plugin::types::ProjectPage,
            bindings::junban::plugin::types::HostError,
        >,
    > {
        let query = query
            .try_into()
            .map_err(|_| self.failure(HostFailureCode::ResourceLimit))?;
        match self.callback(HostCallRequest::QueryProjects(query))? {
            HostCallReply::QueryProjects(neutral::WitResult::Ok(page)) => Ok(Ok(page.into())),
            HostCallReply::QueryProjects(neutral::WitResult::Err(error)) => Ok(Err(error.into())),
            HostCallReply::Cancelled(HostCallKind::QueryProjects) => {
                Ok(Err(cancelled_host_error()))
            }
            _ => Err(wasmtime::Error::msg("capability reply kind mismatch")),
        }
    }
}

impl bindings::junban::plugin::host_tags::Host for StoreState {
    fn query_tags(
        &mut self,
        query: bindings::junban::plugin::types::CatalogQuery,
    ) -> wasmtime::Result<
        Result<
            bindings::junban::plugin::types::TagPage,
            bindings::junban::plugin::types::HostError,
        >,
    > {
        let query = query
            .try_into()
            .map_err(|_| self.failure(HostFailureCode::ResourceLimit))?;
        match self.callback(HostCallRequest::QueryTags(query))? {
            HostCallReply::QueryTags(neutral::WitResult::Ok(page)) => Ok(Ok(page.into())),
            HostCallReply::QueryTags(neutral::WitResult::Err(error)) => Ok(Err(error.into())),
            HostCallReply::Cancelled(HostCallKind::QueryTags) => Ok(Err(cancelled_host_error())),
            _ => Err(wasmtime::Error::msg("capability reply kind mismatch")),
        }
    }
}

impl bindings::junban::plugin::host_settings::Host for StoreState {
    fn get_settings(
        &mut self,
    ) -> wasmtime::Result<
        Result<
            Vec<bindings::junban::plugin::types::NamedSetting>,
            bindings::junban::plugin::types::HostError,
        >,
    > {
        match self.callback(HostCallRequest::GetSettings(()))? {
            HostCallReply::GetSettings(neutral::WitResult::Ok(settings)) => {
                Ok(Ok(settings.into_iter().map(Into::into).collect()))
            }
            HostCallReply::GetSettings(neutral::WitResult::Err(error)) => Ok(Err(error.into())),
            HostCallReply::Cancelled(HostCallKind::GetSettings) => Ok(Err(cancelled_host_error())),
            _ => Err(wasmtime::Error::msg("capability reply kind mismatch")),
        }
    }
}

impl bindings::junban::plugin::host_storage::Host for StoreState {
    fn get_kv(
        &mut self,
        keys: Vec<String>,
    ) -> wasmtime::Result<
        Result<
            Vec<bindings::junban::plugin::types::KvEntry>,
            bindings::junban::plugin::types::HostError,
        >,
    > {
        match self.callback(HostCallRequest::GetKv(keys))? {
            HostCallReply::GetKv(neutral::WitResult::Ok(entries)) => {
                Ok(Ok(entries.into_iter().map(Into::into).collect()))
            }
            HostCallReply::GetKv(neutral::WitResult::Err(error)) => Ok(Err(error.into())),
            HostCallReply::Cancelled(HostCallKind::GetKv) => Ok(Err(cancelled_host_error())),
            _ => Err(wasmtime::Error::msg("capability reply kind mismatch")),
        }
    }

    fn list_kv(
        &mut self,
        cursor: Option<String>,
        limit: u8,
    ) -> wasmtime::Result<
        Result<bindings::junban::plugin::types::KvPage, bindings::junban::plugin::types::HostError>,
    > {
        match self.callback(HostCallRequest::ListKv(
            neutral::HostStorageListKvArguments { cursor, limit },
        ))? {
            HostCallReply::ListKv(neutral::WitResult::Ok(page)) => Ok(Ok(page.into())),
            HostCallReply::ListKv(neutral::WitResult::Err(error)) => Ok(Err(error.into())),
            HostCallReply::Cancelled(HostCallKind::ListKv) => Ok(Err(cancelled_host_error())),
            _ => Err(wasmtime::Error::msg("capability reply kind mismatch")),
        }
    }
}

impl bindings::junban::plugin::host_clock::Host for StoreState {
    fn wall_now(&mut self) -> wasmtime::Result<String> {
        match self.callback(HostCallRequest::WallNow(()))? {
            HostCallReply::WallNow(timestamp) => Ok(timestamp),
            HostCallReply::Cancelled(HostCallKind::WallNow) => {
                Err(wasmtime::Error::msg("capability call cancelled"))
            }
            _ => Err(wasmtime::Error::msg("capability reply kind mismatch")),
        }
    }

    fn monotonic_ms(&mut self) -> wasmtime::Result<u64> {
        match self.callback(HostCallRequest::MonotonicMs(()))? {
            HostCallReply::MonotonicMs(milliseconds) => Ok(milliseconds),
            HostCallReply::Cancelled(HostCallKind::MonotonicMs) => {
                Err(wasmtime::Error::msg("capability call cancelled"))
            }
            _ => Err(wasmtime::Error::msg("capability reply kind mismatch")),
        }
    }
}

impl bindings::junban::plugin::host_http::Host for StoreState {
    fn request(
        &mut self,
        request: bindings::junban::plugin::types::HttpRequest,
    ) -> wasmtime::Result<
        Result<
            bindings::junban::plugin::types::HttpResponse,
            bindings::junban::plugin::types::HttpError,
        >,
    > {
        let request = request
            .try_into()
            .map_err(|_| self.failure(HostFailureCode::ResourceLimit))?;
        match self.callback(HostCallRequest::HttpRequest(request))? {
            HostCallReply::HttpRequest(neutral::WitResult::Ok(response)) => Ok(Ok(response.into())),
            HostCallReply::HttpRequest(neutral::WitResult::Err(error)) => Ok(Err(error.into())),
            HostCallReply::Cancelled(HostCallKind::HttpRequest) => Ok(Err(neutral::HttpError {
                code: neutral::HttpErrorCode::Unavailable,
                delivery: neutral::DeliveryState::NotSent,
                retryable: false,
                message: "capability call cancelled".into(),
            }
            .into())),
            _ => Err(wasmtime::Error::msg("capability reply kind mismatch")),
        }
    }
}

impl bindings::junban::plugin::host_log::Host for StoreState {
    fn log(
        &mut self,
        level: bindings::junban::plugin::types::LogLevel,
        message: String,
        fields: Vec<bindings::junban::plugin::types::LogField>,
    ) -> wasmtime::Result<()> {
        if message.len() > usize::from(self.runtime_limits.guest_log_message_bytes)
            || fields.len() > usize::from(self.runtime_limits.guest_log_fields)
        {
            return Err(self.failure(HostFailureCode::ResourceLimit));
        }
        let level = level
            .try_into()
            .map_err(|_| self.failure(HostFailureCode::ResourceLimit))?;
        let fields = fields
            .into_iter()
            .map(TryInto::try_into)
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| self.failure(HostFailureCode::ResourceLimit))?;
        match self.callback(HostCallRequest::Log(neutral::HostLogLogArguments {
            level,
            message,
            fields,
        }))? {
            HostCallReply::Log(()) => Ok(()),
            HostCallReply::Cancelled(HostCallKind::Log) => {
                Err(wasmtime::Error::msg("capability call cancelled"))
            }
            _ => Err(wasmtime::Error::msg("capability reply kind mismatch")),
        }
    }
}

impl bindings::junban::plugin::host_services::Host for StoreState {
    fn call_service(
        &mut self,
        call: bindings::junban::plugin::types::ServiceCall,
    ) -> wasmtime::Result<
        Result<
            bindings::junban::plugin::types::ServiceData,
            bindings::junban::plugin::types::HostError,
        >,
    > {
        let call = call
            .try_into()
            .map_err(|_| self.failure(HostFailureCode::ResourceLimit))?;
        match self.callback(HostCallRequest::CallService(call))? {
            HostCallReply::CallService(neutral::WitResult::Ok(data)) => Ok(Ok(data.into())),
            HostCallReply::CallService(neutral::WitResult::Err(error)) => Ok(Err(error.into())),
            HostCallReply::Cancelled(HostCallKind::CallService) => Ok(Err(cancelled_host_error())),
            _ => Err(wasmtime::Error::msg("capability reply kind mismatch")),
        }
    }
}

struct RuntimeInstance {
    store: Store<StoreState>,
    bindings: bindings::Runtime,
}

struct LoadedRuntime {
    engine: Engine,
    component: Component,
    linker: Linker<StoreState>,
    limits: RuntimeLimits,
    grants: Vec<Permission>,
    bridge: CallbackBridge,
    instance: Option<RuntimeInstance>,
}

impl LoadedRuntime {
    fn load(
        engine: &Engine,
        request: LoadRequest,
        outbound: mpsc::SyncSender<OutboundMessage>,
        status: Arc<SharedRuntimeStatus>,
    ) -> Result<Self, HostFailureCode> {
        let inspection = inspect_component_for_runtime(
            &request.component,
            request.runtime_profile,
            &request.grants,
        )
        .map_err(|error| match error {
            SdkError::Permission => HostFailureCode::PermissionDenied,
            _ => HostFailureCode::InvalidComponent,
        })?;
        if inspection.import_export_fingerprint != request.import_export_fingerprint {
            return Err(HostFailureCode::InvalidComponent);
        }

        let component = Component::new(engine, &request.component)
            .map_err(|_| HostFailureCode::InvalidComponent)?;
        let mut linker = Linker::new(engine);
        add_actual_imports(&mut linker, &inspection.imports)
            .map_err(|_| HostFailureCode::InvalidComponent)?;

        let mut runtime = Self {
            engine: engine.clone(),
            component,
            linker,
            limits: request.limits,
            grants: request.grants,
            bridge: CallbackBridge { outbound, status },
            instance: None,
        };
        runtime.instance = Some(runtime.instantiate(None)?);
        Ok(runtime)
    }

    fn instantiate(
        &self,
        fence: Option<&AuthorityFence>,
    ) -> Result<RuntimeInstance, HostFailureCode> {
        let stderr_capacity = usize::try_from(self.limits.wasi_stderr_bytes)
            .map_err(|_| HostFailureCode::ResourceLimit)?;
        let stderr = wasmtime_wasi::p2::pipe::MemoryOutputPipe::new(stderr_capacity);
        let mut wasi = WasiCtxBuilder::new();
        wasi.stderr(stderr.clone());
        let store_limits = StoreLimitsBuilder::new()
            .memory_size(
                usize::try_from(self.limits.linear_memory_bytes)
                    .map_err(|_| HostFailureCode::ResourceLimit)?,
            )
            .table_elements(
                usize::try_from(self.limits.table_elements)
                    .map_err(|_| HostFailureCode::ResourceLimit)?,
            )
            .memories(usize::from(self.limits.memories))
            .tables(usize::from(self.limits.tables))
            .instances(usize::from(self.limits.instances))
            .trap_on_grow_failure(true)
            .build();
        let mut table = wasmtime::component::ResourceTable::new();
        table.set_max_capacity(usize::from(self.limits.host_resources));
        let mut store = Store::new(
            &self.engine,
            StoreState {
                limiter: RuntimeLimiter {
                    inner: store_limits,
                    resource_failure: false,
                },
                table,
                wasi: wasi.build(),
                stderr,
                bridge: self.bridge.clone(),
                grants: self.grants.clone(),
                runtime_limits: self.limits.clone(),
                invocation: None,
            },
        );
        store.limiter(|state| &mut state.limiter);
        store.epoch_deadline_callback(|context| {
            if context.data().bridge.status.should_interrupt_store() {
                Err(wasmtime::Error::msg("invocation interrupted"))
            } else {
                Ok(wasmtime::UpdateDeadline::Continue(1))
            }
        });
        store.set_hostcall_fuel(HOSTCALL_TRANSFER_FUEL);
        assert_eq!(store.hostcall_fuel(), HOSTCALL_TRANSFER_FUEL);
        store
            .set_fuel(self.limits.fuel)
            .map_err(|_| HostFailureCode::Internal)?;
        store.set_epoch_deadline(1);
        if let Some(fence) = fence {
            self.bridge.status.require_running(fence)?;
        }
        let bindings = bindings::Runtime::instantiate(&mut store, &self.component, &self.linker)
            .map_err(|_| HostFailureCode::ResourceLimit)?;
        Ok(RuntimeInstance { store, bindings })
    }

    fn invoke(&mut self, request: InvokeRequest) -> Result<TypedChildMessage, HostFailureCode> {
        if self.instance.is_none() {
            self.instance = Some(self.instantiate(Some(&request.fence))?);
        }
        self.instance
            .as_mut()
            .expect("runtime instance disappeared")
            .invoke(request, &self.limits)
    }

    fn discard_instance(&mut self) {
        self.instance = None;
    }
}

impl RuntimeInstance {
    fn invoke(
        &mut self,
        request: InvokeRequest,
        limits: &RuntimeLimits,
    ) -> Result<TypedChildMessage, HostFailureCode> {
        let invocation = request.request;
        let context = invocation
            .context(&request.fence)
            .map_err(|_| HostFailureCode::InvalidFrame)?;
        self.store
            .set_fuel(limits.fuel)
            .map_err(|_| HostFailureCode::Internal)?;
        self.store.set_epoch_deadline(1);
        self.store
            .data()
            .bridge
            .status
            .require_running(&request.fence)?;
        self.store.data_mut().limiter.reset();
        self.store.data_mut().invocation = Some(InvocationState {
            fence: request.fence.clone(),
            mode: request.mode,
            next_callback_id: 1,
            log_bytes: 0,
            host_failure: None,
        });
        let result = self.invoke_inner(invocation, context);
        self.store.data_mut().invocation = None;
        result?
            .into_child_message(request.fence)
            .map_err(|_| HostFailureCode::ResourceLimit)
    }

    fn invoke_inner(
        &mut self,
        request: InvocationRequest,
        context: neutral::InvocationContext,
    ) -> Result<InvocationOutcome, HostFailureCode> {
        let context = context.into();
        let guest = self.bindings.junban_plugin_guest();
        match request {
            InvocationRequest::Activate(payload) => {
                let (_, ()) = payload.into_parts();
                let result = guest
                    .call_activate(&mut self.store, &context)
                    .map_err(|error| classify_wasmtime_failure(&self.store, &error))?;
                Ok(InvocationOutcome::Activate(binding_unit_result(result)?))
            }
            InvocationRequest::Deactivate(payload) => {
                let (_, ()) = payload.into_parts();
                let result = guest
                    .call_deactivate(&mut self.store, &context)
                    .map_err(|error| classify_wasmtime_failure(&self.store, &error))?;
                Ok(InvocationOutcome::Deactivate(binding_unit_result(result)?))
            }
            InvocationRequest::InvokeCommand(payload) => {
                let (_, argument) = payload.into_parts();
                let result = guest
                    .call_invoke_command(&mut self.store, &context, &argument.into())
                    .map_err(|error| classify_wasmtime_failure(&self.store, &error))?;
                Ok(InvocationOutcome::InvokeCommand(binding_result(result)?))
            }
            InvocationRequest::HandleEvent(payload) => {
                let (_, argument) = payload.into_parts();
                let result = guest
                    .call_handle_event(&mut self.store, &context, &argument.into())
                    .map_err(|error| classify_wasmtime_failure(&self.store, &error))?;
                Ok(InvocationOutcome::HandleEvent(binding_result(result)?))
            }
            InvocationRequest::RenderSurface(payload) => {
                let (_, argument) = payload.into_parts();
                let result = guest
                    .call_render_surface(&mut self.store, &context, &argument.into())
                    .map_err(|error| classify_wasmtime_failure(&self.store, &error))?;
                Ok(InvocationOutcome::RenderSurface(binding_result(result)?))
            }
            InvocationRequest::HandleSurfaceAction(payload) => {
                let (_, argument) = payload.into_parts();
                let result = guest
                    .call_handle_surface_action(&mut self.store, &context, &argument.into())
                    .map_err(|error| classify_wasmtime_failure(&self.store, &error))?;
                Ok(InvocationOutcome::HandleSurfaceAction(binding_result(
                    result,
                )?))
            }
            InvocationRequest::ValidateSettings(payload) => {
                let (_, argument) = payload.into_parts();
                let result = guest
                    .call_validate_settings(&mut self.store, &context, &argument.into())
                    .map_err(|error| classify_wasmtime_failure(&self.store, &error))?;
                Ok(InvocationOutcome::ValidateSettings(binding_result_vec(
                    result,
                )?))
            }
            InvocationRequest::Resync(payload) => {
                let (_, argument) = payload.into_parts();
                let result = guest
                    .call_resync(&mut self.store, &context, &argument.into())
                    .map_err(|error| classify_wasmtime_failure(&self.store, &error))?;
                Ok(InvocationOutcome::Resync(binding_result(result)?))
            }
            InvocationRequest::CallService(payload) => {
                let (_, argument) = payload.into_parts();
                let result = guest
                    .call_call_service(&mut self.store, &context, &argument.into())
                    .map_err(|error| classify_wasmtime_failure(&self.store, &error))?;
                Ok(InvocationOutcome::CallService(binding_result(result)?))
            }
        }
    }
}

const HOSTCALL_FUEL_EXHAUSTED: &str = "too much data is being copied between the host and the guest: fuel allocated for hostcalls has been exhausted";

fn classify_wasmtime_failure(
    store: &Store<StoreState>,
    error: &wasmtime::Error,
) -> HostFailureCode {
    let state = store.data();
    if let Some(code) = state
        .invocation
        .as_ref()
        .and_then(|invocation| invocation.host_failure)
    {
        return code;
    }
    if state.limiter.resource_failure
        || error
            .chain()
            .any(|cause| cause.to_string() == HOSTCALL_FUEL_EXHAUSTED)
        || error
            .downcast_ref::<wasmtime::component::ResourceTableError>()
            .is_some_and(|error| {
                matches!(
                    error,
                    wasmtime::component::ResourceTableError::Full
                        | wasmtime::component::ResourceTableError::HasChildren
                )
            })
        || state.stderr.contents().len()
            >= usize::try_from(state.runtime_limits.wasi_stderr_bytes).unwrap_or(usize::MAX)
    {
        return HostFailureCode::ResourceLimit;
    }
    match error.downcast_ref::<Trap>() {
        Some(
            Trap::StackOverflow
            | Trap::MemoryOutOfBounds
            | Trap::TableOutOfBounds
            | Trap::AllocationTooLarge
            | Trap::OutOfFuel,
        ) => HostFailureCode::ResourceLimit,
        Some(Trap::Interrupt) => HostFailureCode::Cancelled,
        _ => HostFailureCode::GuestError,
    }
}

fn binding_unit_result(
    result: Result<(), bindings::junban::plugin::types::PluginError>,
) -> Result<neutral::WitResult<(), neutral::PluginError>, HostFailureCode> {
    match result {
        Ok(()) => Ok(neutral::WitResult::Ok(())),
        Err(error) => Ok(neutral::WitResult::Err(
            error
                .try_into()
                .map_err(|_| HostFailureCode::ResourceLimit)?,
        )),
    }
}

fn binding_result<T, N>(
    result: Result<T, bindings::junban::plugin::types::PluginError>,
) -> Result<neutral::WitResult<N, neutral::PluginError>, HostFailureCode>
where
    T: TryInto<N>,
{
    match result {
        Ok(value) => Ok(neutral::WitResult::Ok(
            value
                .try_into()
                .map_err(|_| HostFailureCode::ResourceLimit)?,
        )),
        Err(error) => Ok(neutral::WitResult::Err(
            error
                .try_into()
                .map_err(|_| HostFailureCode::ResourceLimit)?,
        )),
    }
}

fn binding_result_vec<T, N>(
    result: Result<Vec<T>, bindings::junban::plugin::types::PluginError>,
) -> Result<neutral::WitResult<Vec<N>, neutral::PluginError>, HostFailureCode>
where
    T: TryInto<N>,
{
    match result {
        Ok(values) => Ok(neutral::WitResult::Ok(
            values
                .into_iter()
                .map(TryInto::try_into)
                .collect::<Result<Vec<_>, _>>()
                .map_err(|_| HostFailureCode::ResourceLimit)?,
        )),
        Err(error) => Ok(neutral::WitResult::Err(
            error
                .try_into()
                .map_err(|_| HostFailureCode::ResourceLimit)?,
        )),
    }
}

fn add_actual_imports(linker: &mut Linker<StoreState>, imports: &[String]) -> wasmtime::Result<()> {
    use crate::bindings::junban::plugin;
    use wasmtime_wasi::p2::bindings as wasi_bindings;

    for import in imports {
        match import.as_str() {
            "junban:plugin/types@0.1.0" => {
                plugin::types::add_to_linker::<StoreState, HasSelf<StoreState>>(linker, |state| {
                    state
                })?;
            }
            "junban:plugin/completion-types@0.1.0" => {
                plugin::completion_types::add_to_linker::<StoreState, HasSelf<StoreState>>(
                    linker,
                    |state| state,
                )?;
            }
            "junban:plugin/host-tasks@0.1.0" => {
                plugin::host_tasks::add_to_linker::<StoreState, HasSelf<StoreState>>(
                    linker,
                    |state| state,
                )?;
            }
            "junban:plugin/host-completions@0.1.0" => {
                plugin::host_completions::add_to_linker::<StoreState, HasSelf<StoreState>>(
                    linker,
                    |state| state,
                )?;
            }
            "junban:plugin/host-projects@0.1.0" => {
                plugin::host_projects::add_to_linker::<StoreState, HasSelf<StoreState>>(
                    linker,
                    |state| state,
                )?;
            }
            "junban:plugin/host-tags@0.1.0" => {
                plugin::host_tags::add_to_linker::<StoreState, HasSelf<StoreState>>(
                    linker,
                    |state| state,
                )?;
            }
            "junban:plugin/host-settings@0.1.0" => {
                plugin::host_settings::add_to_linker::<StoreState, HasSelf<StoreState>>(
                    linker,
                    |state| state,
                )?;
            }
            "junban:plugin/host-storage@0.1.0" => {
                plugin::host_storage::add_to_linker::<StoreState, HasSelf<StoreState>>(
                    linker,
                    |state| state,
                )?;
            }
            "junban:plugin/host-clock@0.1.0" => {
                plugin::host_clock::add_to_linker::<StoreState, HasSelf<StoreState>>(
                    linker,
                    |state| state,
                )?;
            }
            "junban:plugin/host-http@0.1.0" => {
                plugin::host_http::add_to_linker::<StoreState, HasSelf<StoreState>>(
                    linker,
                    |state| state,
                )?;
            }
            "junban:plugin/host-log@0.1.0" => {
                plugin::host_log::add_to_linker::<StoreState, HasSelf<StoreState>>(
                    linker,
                    |state| state,
                )?;
            }
            "junban:plugin/host-services@0.1.0" => {
                plugin::host_services::add_to_linker::<StoreState, HasSelf<StoreState>>(
                    linker,
                    |state| state,
                )?;
            }
            "wasi:cli/environment@0.2.6" => {
                wasi_bindings::cli::environment::add_to_linker::<StoreState, HasWasi>(
                    linker,
                    StoreState::ctx,
                )?;
            }
            "wasi:cli/exit@0.2.6" => {
                let options = wasi_bindings::cli::exit::LinkOptions::default();
                wasi_bindings::cli::exit::add_to_linker::<StoreState, HasWasi>(
                    linker,
                    &options,
                    StoreState::ctx,
                )?;
            }
            "wasi:cli/stderr@0.2.6" => {
                wasi_bindings::cli::stderr::add_to_linker::<StoreState, HasWasi>(
                    linker,
                    StoreState::ctx,
                )?;
            }
            "wasi:io/error@0.2.6" => {
                wasi_bindings::io::error::add_to_linker::<StoreState, HasIo>(linker, |state| {
                    &mut state.table
                })?;
            }
            "wasi:io/streams@0.2.6" => {
                wasi_bindings::sync::io::streams::add_to_linker::<StoreState, HasIo>(
                    linker,
                    |state| &mut state.table,
                )?;
            }
            _ => return Err(wasmtime::Error::msg("component import rejected")),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::{
        cell::Cell,
        sync::{Arc, mpsc},
        time::Duration,
    };

    use junban_plugin_sdk::{
        AuthorityFence, CallbackFence, Capability, ChildFrame, HOST_CALL_KINDS, HostCallKind,
        HostCallReply, HostCallRequest, HostFailureCode, InvocationMode, InvocationOutcome,
        InvocationRequest, ParentBody, ParentFrame, Permission, PermissionScope, RuntimeLimits,
        RuntimeProfile, UnscopedPermission, admit_parent_body, canonical_permission_hash,
        decode_host_call_request, inspect_component_for_runtime, private_body_types as neutral,
    };
    use wasmtime::{Config, Engine, StoreLimitsBuilder, component::Linker};
    use wasmtime_wasi::{WasiCtxBuilder, p2::pipe::MemoryOutputPipe};

    use crate::bindings::junban::plugin::host_completions::Host as _;

    use super::{
        CallbackBridge, CancelResult, InvocationState, InvokeRequest, LoadRequest, LoadedRuntime,
        OutboundMessage, PendingCallback, RuntimeLimiter, SharedInvocationAdmission,
        SharedRuntimeStatus, StopReason, StoreState, add_actual_imports,
    };

    fn fence() -> AuthorityFence {
        AuthorityFence {
            plugin_id: "test-plugin".into(),
            package_generation: 7,
            activation_epoch: 9,
            host_session_id: "00000000-0000-4000-8000-000000000001".into(),
            invocation_id: "00000000-0000-4000-8000-000000000002".into(),
        }
    }

    #[test]
    fn selective_linker_covers_all_generated_host_import_adapters() {
        const INTERFACES: &[&str] = &[
            "junban:plugin/completion-types@0.1.0",
            "junban:plugin/host-tasks@0.1.0",
            "junban:plugin/host-completions@0.1.0",
            "junban:plugin/host-projects@0.1.0",
            "junban:plugin/host-tags@0.1.0",
            "junban:plugin/host-settings@0.1.0",
            "junban:plugin/host-storage@0.1.0",
            "junban:plugin/host-clock@0.1.0",
            "junban:plugin/host-http@0.1.0",
            "junban:plugin/host-log@0.1.0",
            "junban:plugin/host-services@0.1.0",
        ];
        assert_eq!(HOST_CALL_KINDS.len(), 12);

        let mut config = Config::new();
        config.wasm_component_model(true);
        let engine = Engine::new(&config).unwrap();
        let mut linker = Linker::<StoreState>::new(&engine);
        let imports = INTERFACES
            .iter()
            .map(|interface| (*interface).to_owned())
            .collect::<Vec<_>>();
        add_actual_imports(&mut linker, &imports).unwrap();
    }

    fn completion_callback_store(
        mode: InvocationMode,
        grant: bool,
    ) -> (StoreState, mpsc::Receiver<OutboundMessage>) {
        let grants: Vec<_> = grant
            .then_some(Permission {
                capability: Capability::TasksRead,
                scope: PermissionScope::Unscoped(UnscopedPermission {}),
            })
            .into_iter()
            .collect();
        let fence = fence();
        let status = Arc::new(SharedRuntimeStatus::new(
            fence.plugin_id.clone(),
            Arc::new(SharedInvocationAdmission::default()),
        ));
        status.mark_loaded();
        status.start(fence.clone(), Duration::from_secs(5)).unwrap();
        let (outbound, receiver) = mpsc::sync_channel(1);
        let store = StoreState {
            limiter: RuntimeLimiter {
                inner: StoreLimitsBuilder::new().build(),
                resource_failure: false,
            },
            table: wasmtime::component::ResourceTable::new(),
            wasi: WasiCtxBuilder::new().build(),
            stderr: MemoryOutputPipe::new(1),
            bridge: CallbackBridge { outbound, status },
            grants,
            runtime_limits: RuntimeLimits::for_profile(RuntimeProfile::Rust),
            invocation: Some(InvocationState {
                fence,
                mode,
                next_callback_id: 1,
                log_bytes: 0,
                host_failure: None,
            }),
        };
        (store, receiver)
    }

    #[test]
    fn completion_host_call_returns_typed_success_error_and_cancellation() {
        let summary = neutral::CompletionSummary {
            as_of_date: "2026-11-29".into(),
            from: "2026-11-23".into(),
            before: "2026-11-30".into(),
            count: 42,
            daily: vec![0, 0, 10, 0, 12, 0, 20],
        };
        let error = neutral::HostError {
            code: neutral::ErrorCode::Unavailable,
            field: None,
            message: "completion count unavailable".into(),
        };
        let kind = HostCallKind::CountCompleted;
        for (window, reply, expected) in [
            (
                None,
                HostCallReply::CountCompleted(neutral::WitResult::Ok(summary.clone())),
                Ok(summary),
            ),
            (
                Some(neutral::CompletionWindow {
                    from: "2026-11-23".into(),
                    before: "2026-11-30".into(),
                }),
                HostCallReply::CountCompleted(neutral::WitResult::Err(error.clone())),
                Err(error),
            ),
            (
                None,
                HostCallReply::Cancelled(kind),
                Err(neutral::HostError {
                    code: neutral::ErrorCode::Cancelled,
                    field: None,
                    message: "capability call cancelled".into(),
                }),
            ),
        ] {
            let (mut store, receiver) = completion_callback_store(InvocationMode::Render, true);
            let status = Arc::clone(&store.bridge.status);
            let binding_window = window.clone().map(Into::into);
            let result = std::thread::scope(|scope| {
                scope.spawn(move || {
                    // A failed assertion must still unblock the host trait call.
                    struct UnloadOnDrop(Arc<SharedRuntimeStatus>);
                    impl Drop for UnloadOnDrop {
                        fn drop(&mut self) {
                            self.0.mark_unloaded();
                        }
                    }
                    let status = UnloadOnDrop(status);
                    let message = receiver.recv_timeout(Duration::from_secs(2)).unwrap();
                    let ChildFrame::CapabilityRequest {
                        callback,
                        kind: actual_kind,
                        ..
                    } = message.frame
                    else {
                        panic!("expected completion callback");
                    };
                    assert_eq!(actual_kind, kind);
                    assert_eq!(callback.authority(), fence());
                    assert_eq!(
                        decode_host_call_request(actual_kind, &message.body).unwrap(),
                        HostCallRequest::CountCompleted(window),
                    );
                    let (frame, body) = reply.into_parent_message(callback).unwrap().into_parts();
                    let ParentBody::CapabilityReply(admitted) =
                        admit_parent_body(&frame, body).unwrap()
                    else {
                        panic!("callback reply was not admitted as a reply");
                    };
                    let ParentFrame::CapabilityReply { callback, kind, .. } = frame else {
                        unreachable!("the frame came from a capability reply");
                    };
                    status.0.route_callback(&callback, kind, admitted).unwrap();
                });
                store.count_completed(binding_window).unwrap()
            });
            let result = result
                .map(|summary| summary.try_into().unwrap())
                .map_err(|error| error.try_into().unwrap());
            assert_eq!(result, expected);
        }
    }

    #[test]
    fn completion_host_call_denies_missing_grant_and_resync() {
        for (mode, grant) in [
            (InvocationMode::Render, false),
            (InvocationMode::Resync, true),
        ] {
            let (mut store, receiver) = completion_callback_store(mode, grant);
            // Avoid waiting for any callback that a regression might dispatch.
            drop(receiver);
            assert!(store.count_completed(None).is_err());
            assert_eq!(
                store.invocation.unwrap().host_failure,
                Some(HostFailureCode::PermissionDenied),
            );
        }
    }

    #[test]
    fn completed_terminal_accepts_only_its_exact_late_cancel() {
        let admission = Arc::new(SharedInvocationAdmission::default());
        let status = SharedRuntimeStatus::new("test-plugin".into(), admission.clone());
        status.mark_loaded();
        let first = fence();
        status.start(first.clone(), Duration::ZERO).unwrap();
        let (outbound, receiver) = mpsc::sync_channel(2);
        let discarded = Cell::new(false);

        status.complete(&first, Err(HostFailureCode::GuestError), &outbound, || {
            discarded.set(true)
        });

        assert!(discarded.get());
        assert!(status.lock().active.is_none());
        assert!(matches!(
            receiver.recv().unwrap().frame,
            ChildFrame::Failed {
                fence,
                code: HostFailureCode::Timeout,
            } if fence == first
        ));
        assert_eq!(status.cancel_and_wait(&first), CancelResult::Lost);

        let mut changed_invocation = first.clone();
        changed_invocation.invocation_id = "00000000-0000-4000-8000-000000000003".into();
        assert_eq!(
            status.cancel_and_wait(&changed_invocation),
            CancelResult::Stale
        );
        let mut changed_activation = first.clone();
        changed_activation.activation_epoch += 1;
        assert_eq!(
            status.cancel_and_wait(&changed_activation),
            CancelResult::Stale
        );

        status
            .start(changed_invocation.clone(), Duration::from_secs(1))
            .unwrap();
        assert_eq!(status.cancel_and_wait(&first), CancelResult::Stale);
        let outcome = InvocationOutcome::Activate(neutral::WitResult::Ok(()))
            .into_child_message(changed_invocation.clone())
            .unwrap();
        status.complete(&changed_invocation, Ok(outcome), &outbound, || {
            panic!("successful Store must be retained")
        });
        assert!(matches!(
            receiver.recv().unwrap().frame,
            ChildFrame::Outcome { fence, .. } if fence == changed_invocation
        ));
        assert_eq!(status.cancel_and_wait(&first), CancelResult::Stale);
        assert_eq!(
            status.cancel_and_wait(&changed_invocation),
            CancelResult::Lost
        );
        assert_eq!(admission.active_count(), 0);
    }

    #[test]
    fn timeout_completion_winning_before_cancel_emits_one_terminal() {
        let admission = Arc::new(SharedInvocationAdmission::default());
        let status = Arc::new(SharedRuntimeStatus::new(
            "test-plugin".into(),
            admission.clone(),
        ));
        status.mark_loaded();
        let fence = fence();
        status.start(fence.clone(), Duration::ZERO).unwrap();
        let (outbound, receiver) = mpsc::sync_channel(2);
        let (completion_entered, completion_entered_rx) = mpsc::channel();
        let (release_completion, release_completion_rx) = mpsc::channel();
        let (cancel_linearized, cancel_linearized_rx) = mpsc::channel();
        let (release_cancel, release_cancel_rx) = mpsc::channel();

        let cancel_result = std::thread::scope(|scope| {
            let completion_status = &status;
            let completion_fence = &fence;
            let completion_outbound = &outbound;
            let completion = scope.spawn(move || {
                completion_status.complete(
                    completion_fence,
                    Err(HostFailureCode::GuestError),
                    completion_outbound,
                    || {
                        completion_entered.send(()).unwrap();
                        release_completion_rx.recv().unwrap();
                    },
                );
            });
            completion_entered_rx.recv().unwrap();

            let cancel_status = &status;
            let cancel_fence = &fence;
            let cancel = scope.spawn(move || {
                cancel_status.cancel_and_wait_after_linearization(cancel_fence, |won| {
                    assert!(!won, "timeout completion must own terminal authority");
                    cancel_linearized.send(()).unwrap();
                    release_cancel_rx.recv().unwrap();
                })
            });
            cancel_linearized_rx.recv().unwrap();
            release_completion.send(()).unwrap();
            release_cancel.send(()).unwrap();

            completion.join().unwrap();
            cancel.join().unwrap()
        });
        assert_eq!(cancel_result, CancelResult::Lost);
        crate::handle_cancel_result(&outbound, fence.clone(), cancel_result).unwrap();

        let terminal = receiver.recv().unwrap();
        assert!(matches!(
            terminal.frame,
            ChildFrame::Failed {
                fence: terminal_fence,
                code: HostFailureCode::Timeout,
            } if terminal_fence == fence
        ));
        assert!(matches!(
            receiver.try_recv(),
            Err(mpsc::TryRecvError::Empty)
        ));
        assert_eq!(admission.active_count(), 0);
    }

    #[test]
    fn cancellation_before_arming_stops_loaded_and_replacement_stores() {
        const COMPONENT: &[u8] =
            include_bytes!("../../junban-plugin-sdk/consumers/rust/rust-consumer.wasm");
        let grants: Vec<_> = [
            Capability::Logging,
            Capability::Settings,
            Capability::Storage,
            Capability::TasksRead,
        ]
        .into_iter()
        .map(|capability| Permission {
            capability,
            scope: PermissionScope::Unscoped(UnscopedPermission {}),
        })
        .collect();
        let permission_hash = canonical_permission_hash(&grants).unwrap();
        let inspection =
            inspect_component_for_runtime(COMPONENT, RuntimeProfile::Rust, &grants).unwrap();
        let engine = crate::build_engine().unwrap();
        let admission = Arc::new(SharedInvocationAdmission::default());
        let status = Arc::new(SharedRuntimeStatus::new(
            "test-plugin".into(),
            admission.clone(),
        ));
        let (outbound, receiver) = mpsc::sync_channel(4);
        let mut runtime = LoadedRuntime::load(
            &engine,
            LoadRequest {
                component: COMPONENT.to_vec(),
                import_export_fingerprint: inspection.import_export_fingerprint,
                runtime_profile: RuntimeProfile::Rust,
                grants,
                limits: RuntimeLimits::for_profile(RuntimeProfile::Rust),
            },
            outbound.clone(),
            status.clone(),
        )
        .unwrap();
        status.mark_loaded();

        std::thread::scope(|scope| {
            let (epoch_advanced, epochs) = mpsc::channel();
            let status_ref = &status;
            let engine_ref = &engine;
            scope.spawn(move || {
                status_ref.run_watchdog_with(|| {
                    engine_ref.increment_epoch();
                    let _ = epoch_advanced.send(());
                });
            });
            struct Shutdown<'a>(&'a SharedRuntimeStatus);
            impl Drop for Shutdown<'_> {
                fn drop(&mut self) {
                    self.0.shutdown_watchdog();
                }
            }
            let _shutdown = Shutdown(&status);

            for replacement in [false, true] {
                let mut fence = fence();
                if replacement {
                    fence.invocation_id = "00000000-0000-4000-8000-000000000003".into();
                }
                assert_eq!(runtime.instance.is_none(), replacement);
                // The previous stop cannot publish ticks after completion.
                while epochs.try_recv().is_ok() {}
                status.start(fence.clone(), Duration::from_secs(5)).unwrap();
                let mut locked = status.lock();
                // Hold dispatch before either path arms its Store, and prove
                // the first interrupt isn't a one-shot notification.
                locked.active.as_mut().unwrap().stop = Some(StopReason::Cancelled);
                status.changed.notify_all();
                drop(locked);
                for _ in 0..2 {
                    epochs.recv_timeout(Duration::from_secs(2)).unwrap();
                }

                let (frame, body) = InvocationRequest::activate(None)
                    .into_parent_message(fence.clone(), permission_hash.clone())
                    .unwrap()
                    .into_parts();
                let ParentFrame::Invoke { mode, .. } = &frame else {
                    panic!("activation was not an invocation");
                };
                let mode = *mode;
                let ParentBody::Invocation(request) = admit_parent_body(&frame, body).unwrap()
                else {
                    panic!("activation was not admitted as an invocation");
                };
                let result = runtime.invoke(InvokeRequest {
                    fence: fence.clone(),
                    mode,
                    request,
                });
                assert!(matches!(result, Err(HostFailureCode::StaleAuthority)));
                status.complete(&fence, result, &outbound, || runtime.discard_instance());
                assert_eq!(
                    receiver.try_recv().unwrap().frame,
                    ChildFrame::Cancelled { fence },
                );
                assert!(matches!(
                    receiver.try_recv(),
                    Err(mpsc::TryRecvError::Empty)
                ));
                assert_eq!(admission.active_count(), 0);
            }
        });
    }

    #[test]
    fn full_writer_queue_rejects_callback_and_discards_unpublished_success() {
        let admission = Arc::new(SharedInvocationAdmission::default());
        let status = SharedRuntimeStatus::new("test-plugin".into(), admission.clone());
        status.mark_loaded();
        let fence = fence();
        status.start(fence.clone(), Duration::from_secs(1)).unwrap();

        let (outbound, _receiver) = mpsc::sync_channel(1);
        outbound
            .send(OutboundMessage::frame(ChildFrame::Failed {
                fence: fence.clone(),
                code: junban_plugin_sdk::HostFailureCode::Unavailable,
            }))
            .unwrap();
        let (reply, _reply_receiver) = mpsc::sync_channel(1);
        let callback = CallbackFence {
            plugin_id: fence.plugin_id.clone(),
            package_generation: fence.package_generation,
            activation_epoch: fence.activation_epoch,
            host_session_id: fence.host_session_id.clone(),
            invocation_id: fence.invocation_id.clone(),
            callback_id: 1,
        };
        assert!(
            status
                .register_callback(
                    PendingCallback {
                        callback,
                        kind: HostCallKind::Log,
                        reply,
                    },
                    OutboundMessage::frame(ChildFrame::Failed {
                        fence: fence.clone(),
                        code: junban_plugin_sdk::HostFailureCode::Unavailable,
                    }),
                    &outbound,
                )
                .is_err()
        );
        assert!(status.lock().pending.is_none());
        assert_eq!(admission.active_count(), 1);

        let outcome = InvocationOutcome::Activate(neutral::WitResult::Ok(()))
            .into_child_message(fence.clone())
            .unwrap();
        let discarded = Cell::new(false);
        status.complete(&fence, Ok(outcome), &outbound, || discarded.set(true));

        assert!(discarded.get());
        assert!(!status.is_loaded());
        assert!(status.lock().active.is_none());
        assert_eq!(admission.active_count(), 0);
    }
}
