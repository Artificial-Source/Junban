//! The Today and Quick Capture state machine. It performs no I/O: intents, owner replies and
//! live updates go in; view updates and owner requests come out.

use std::collections::{HashSet, VecDeque};

use jiff::civil::Date;
use junban_cli::{CliError, ExactPostFailure, ExactWrite, LiveUpdate};
use junban_server::{
    CaptureTaskRequest, CatalogResponse, CommittedEventDto, MutationResponse, PatchTaskRequest,
    ResourceSnapshotDto, TaskDto, TaskListResponse,
};
use uuid::Uuid;

use crate::rows::{self, Names, Row, RowChange};

/// Unconfirmed writes kept for an exact retry. Older ones are forgotten.
const UNCONFIRMED_LIMIT: usize = 32;
const UNDO_LIMIT: usize = 50;

pub(crate) const UNCONFIRMED: &str =
    "Couldn’t confirm the save. It may have gone through. Check the list before trying again.";
pub(crate) const CONFLICT: &str = "This change conflicts with a more recent one. Check the list.";
pub(crate) const RESTORED: &str = "Your data was restored; unsaved changes were cleared.";

/// What the person asked for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Intent {
    Complete {
        task_id: String,
    },
    /// Rename a task, unless it changed since `revision`, the version the edit began from.
    Rename {
        task_id: String,
        revision: u64,
        title: String,
    },
    /// `today` schedules an otherwise undated task for today.
    Capture {
        text: String,
        today: bool,
    },
    Undo,
    LoadMore,
    /// Reload everything and reconnect live updates if they stopped.
    Refresh,
    /// Finish saving accepted changes, then stop.
    Quit,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CaptureState {
    Ready,
    Saving,
    /// Saved: clear the draft and close.
    Saved,
    /// Not saved; the draft may be edited and sent again.
    Failed(String),
    /// Maybe saved. Only the same draft may be sent again, and it will not be added twice.
    Unconfirmed,
}

/// What the view should show now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Update {
    Rows(Vec<RowChange>),
    Heading(String),
    HasMore(bool),
    /// A message for the person; empty clears it.
    Notice(String),
    Capture(CaptureState),
    Undo {
        label: Option<&'static str>,
        pending: bool,
    },
    /// The owner answered a rename: close its editor if saved, else let it be edited again.
    Renamed {
        task_id: String,
        saved: bool,
    },
}

/// A request for the owner, performed by the driver.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Effect {
    Write(ExactWrite),
    Catalog,
    Load { pages: usize },
}

/// The owner's answer to an [`Effect`].
#[expect(
    clippy::large_enum_variant,
    reason = "a reply is moved once from the driver into the store; boxing it would only add an allocation per write"
)]
pub(crate) enum Reply {
    Wrote(Result<MutationResponse, ExactPostFailure>),
    Catalog(Result<CatalogResponse, CliError>),
    Loaded(Result<Vec<TaskListResponse>, CliError>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Complete,
    Rename,
    Capture,
    Undo,
}

impl Kind {
    fn undo_label(self) -> Option<&'static str> {
        match self {
            Self::Complete => Some("Complete task"),
            Self::Rename => Some("Edit task"),
            Self::Capture => Some("Add task"),
            Self::Undo => None,
        }
    }
}

struct Write {
    request: ExactWrite,
    kind: Kind,
    /// The task this write changes, shown as pending meanwhile.
    task_id: Option<String>,
    /// For an undo, the operation it reverses.
    reverses: Option<Uuid>,
}

struct UndoEntry {
    operation_id: Uuid,
    label: &'static str,
    revision: u64,
}

struct Today {
    tasks: Vec<TaskDto>,
    as_of: Date,
    revision: u64,
    more: bool,
}

/// A reload that runs one at a time, with any request during a run queued as one more.
#[derive(Default)]
struct Reload {
    running: bool,
    again: bool,
    /// The last attempt failed; retry when the owner is reachable again.
    stale: bool,
}

impl Reload {
    fn request(&mut self) {
        self.again = true;
    }

    fn take(&mut self) -> bool {
        if self.running || !self.again {
            return false;
        }
        self.again = false;
        self.running = true;
        true
    }

    fn finish(&mut self, ok: bool) {
        self.running = false;
        self.stale = !ok;
    }

    fn retry_if_stale(&mut self) {
        if self.stale {
            self.again = true;
        }
    }
}

pub(crate) struct Store {
    today: Option<Today>,
    names: Names,
    shown: Vec<Row>,
    pages: usize,
    tasks: Reload,
    catalog: Reload,
    queued: VecDeque<Write>,
    sending: Option<Write>,
    unconfirmed: VecDeque<Write>,
    undo: Vec<UndoEntry>,
    capture: CaptureState,
    epoch: Option<Uuid>,
    quitting: bool,
    updates: Vec<Update>,
}

impl Store {
    pub(crate) fn new() -> Self {
        let mut store = Self {
            today: None,
            names: Names::default(),
            shown: Vec::new(),
            pages: 1,
            tasks: Reload::default(),
            catalog: Reload::default(),
            queued: VecDeque::new(),
            sending: None,
            unconfirmed: VecDeque::new(),
            undo: Vec::new(),
            capture: CaptureState::Ready,
            epoch: None,
            quitting: false,
            updates: Vec::new(),
        };
        store.catalog.request();
        store.tasks.request();
        store
    }

    pub(crate) fn take_updates(&mut self) -> Vec<Update> {
        std::mem::take(&mut self.updates)
    }

    /// Done once quitting and every accepted write has been sent.
    pub(crate) fn finished(&self) -> bool {
        self.quitting && self.sending.is_none() && self.queued.is_empty()
    }

    /// The next owner request. Writes go first, then names, then the list.
    pub(crate) fn next_effect(&mut self) -> Option<Effect> {
        if self.sending.is_none()
            && let Some(write) = self.queued.pop_front()
        {
            let request = write.request.clone();
            self.sending = Some(write);
            return Some(Effect::Write(request));
        }
        if self.sending.is_some() || self.quitting {
            return None;
        }
        if self.catalog.take() {
            return Some(Effect::Catalog);
        }
        if self.tasks.take() {
            return Some(Effect::Load { pages: self.pages });
        }
        None
    }

    pub(crate) fn intent(&mut self, intent: Intent) {
        let (kind, method, path, body, task_id, reverses) = match intent {
            Intent::Quit => {
                self.quitting = true;
                return;
            }
            Intent::Refresh => {
                self.catalog.request();
                self.tasks.request();
                return;
            }
            Intent::LoadMore => {
                if self.today.as_ref().is_some_and(|today| today.more) {
                    self.pages += 1;
                    self.tasks.request();
                }
                return;
            }
            Intent::Complete { task_id } => {
                let path = format!("/api/v1/tasks/{task_id}/complete");
                (Kind::Complete, "POST", path, None, Some(task_id), None)
            }
            Intent::Rename {
                task_id,
                revision,
                title,
            } => {
                let body = PatchTaskRequest {
                    expected_revision: Some(revision),
                    title: Some(title),
                    ..PatchTaskRequest::default()
                };
                let path = format!("/api/v1/tasks/{task_id}");
                (
                    Kind::Rename,
                    "PATCH",
                    path,
                    Some(json(&body)),
                    Some(task_id),
                    None,
                )
            }
            Intent::Capture { text, today } => {
                let body = CaptureTaskRequest {
                    input: text,
                    today_default: today,
                };
                let path = "/api/v1/tasks/capture".to_owned();
                (Kind::Capture, "POST", path, Some(json(&body)), None, None)
            }
            Intent::Undo => {
                let Some(entry) = self.undo.last() else {
                    return;
                };
                let path = format!("/api/v1/operations/{}/undo", entry.operation_id);
                (
                    Kind::Undo,
                    "POST",
                    path,
                    None,
                    None,
                    Some(entry.operation_id),
                )
            }
        };
        if self.quitting || self.busy(kind, task_id.as_deref()) {
            return;
        }
        // Sending the same request again replays it: the owner answers with the first receipt.
        let request = match self.unconfirmed.iter().position(|write| {
            write.request.method == method
                && write.request.path == path
                && write.request.body == body
        }) {
            Some(index) => self.unconfirmed[index].request.clone(),
            None => ExactWrite {
                method,
                path,
                body,
                operation_id: Uuid::now_v7(),
                event_epoch: self.epoch.map(|epoch| epoch.to_string()),
            },
        };
        if kind == Kind::Capture && self.capture == CaptureState::Unconfirmed {
            let same = self
                .unconfirmed
                .iter()
                .any(|write| write.kind == Kind::Capture && write.request == request);
            if !same {
                return;
            }
        }
        self.queued.push_back(Write {
            request,
            kind,
            task_id,
            reverses,
        });
        self.notice(String::new());
        match kind {
            Kind::Capture => self.set_capture(CaptureState::Saving),
            Kind::Undo => self.emit_undo(),
            Kind::Complete | Kind::Rename => self.refresh_rows(),
        }
    }

    /// Whether an earlier change to the same thing is still being sent.
    fn busy(&self, kind: Kind, task_id: Option<&str>) -> bool {
        self.sending.iter().chain(&self.queued).any(|write| {
            (write.kind == kind && matches!(kind, Kind::Capture | Kind::Undo))
                || (task_id.is_some() && write.task_id.as_deref() == task_id)
        })
    }

    pub(crate) fn reply(&mut self, reply: Reply) {
        match reply {
            Reply::Wrote(result) => {
                let write = self
                    .sending
                    .take()
                    .expect("a reply answers the write in flight");
                self.wrote(write, result);
            }
            Reply::Catalog(Ok(catalog)) => {
                self.catalog.finish(true);
                self.names = Names::new(catalog);
                self.refresh_rows();
            }
            Reply::Catalog(Err(error)) => {
                self.catalog.finish(false);
                self.notice(format!("Couldn’t load projects and tags: {error}"));
            }
            Reply::Loaded(Ok(pages)) => {
                self.tasks.finish(true);
                self.loaded(pages);
            }
            Reply::Loaded(Err(error)) => {
                self.tasks.finish(false);
                self.notice(format!("Couldn’t load Today: {error}"));
            }
        }
    }

    pub(crate) fn live(&mut self, update: LiveUpdate, epoch: Option<Uuid>) {
        self.epoch = epoch;
        match update {
            LiveUpdate::Connected => {
                self.tasks.retry_if_stale();
                self.catalog.retry_if_stale();
            }
            LiveUpdate::Event(event) => self.committed(&event),
            LiveUpdate::Resync {
                scope,
                revision,
                history_replaced,
                ..
            } => {
                if history_replaced {
                    self.undo.clear();
                    self.unconfirmed.clear();
                    if self.capture == CaptureState::Unconfirmed {
                        self.set_capture(CaptureState::Ready);
                    }
                    self.emit_undo();
                    self.notice(RESTORED.to_owned());
                }
                if history_replaced || (scope.tasks && self.list_revision() < Some(revision)) {
                    self.tasks.request();
                }
                if history_replaced || (scope.catalog && self.names.revision < revision) {
                    self.catalog.request();
                }
            }
            LiveUpdate::Disconnected { .. } => {}
            LiveUpdate::Stopped(error) => {
                self.notice(format!("Live updates stopped: {error}"));
            }
        }
    }

    fn wrote(&mut self, write: Write, result: Result<MutationResponse, ExactPostFailure>) {
        let replay = self
            .unconfirmed
            .iter()
            .position(|sent| sent.request == write.request);
        match result {
            Ok(reply) if receipt_matches(&write, &reply.event) => {
                if let Some(index) = replay {
                    self.unconfirmed.remove(index);
                }
                self.confirmed(&write, &reply.event);
            }
            // Not sent this time, so an earlier attempt is exactly as uncertain as before.
            Err(ExactPostFailure::Local(_)) if replay.is_some() => self.uncertain(write, replay),
            Err(ExactPostFailure::Local(error)) => self.failed(&write, error.to_string()),
            Err(ExactPostFailure::Rejected(error))
                if replay.is_some()
                    && (matches!(error, CliError::Auth { .. })
                        || matches!(error.code(), "event_reset_required" | "restart_required")) =>
            {
                // The owner refused before reading its receipts; the first attempt is still unknown.
                self.uncertain(write, replay);
            }
            Err(ExactPostFailure::Rejected(error)) => {
                // The owner checks its receipt first, so a refusal proves nothing was saved.
                if let Some(index) = replay {
                    self.unconfirmed.remove(index);
                }
                if matches!(error.code(), "conflict" | "not_found") {
                    if let Some(reverses) = write.reverses {
                        self.undo.retain(|entry| entry.operation_id != reverses);
                    }
                    self.failed(&write, CONFLICT.to_owned());
                    self.catalog.request();
                    self.tasks.request();
                } else {
                    self.failed(&write, error.to_string());
                }
            }
            Ok(_) | Err(ExactPostFailure::Ambiguous) => self.uncertain(write, replay),
        }
        self.emit_undo();
        self.refresh_rows();
    }

    fn confirmed(&mut self, write: &Write, event: &CommittedEventDto) {
        match write.kind {
            Kind::Undo => {
                if let Some(reverses) = write.reverses {
                    self.undo.retain(|entry| entry.operation_id != reverses);
                }
            }
            kind => {
                let label = kind.undo_label().expect("only undo has no label");
                self.undo.push(UndoEntry {
                    operation_id: write.request.operation_id,
                    label,
                    revision: event.revision,
                });
                self.undo.sort_by_key(|entry| entry.revision);
                if self.undo.len() > UNDO_LIMIT {
                    self.undo.remove(0);
                }
            }
        }
        match write.kind {
            Kind::Capture => self.set_capture(CaptureState::Saved),
            Kind::Rename => self.renamed(write, true),
            Kind::Complete | Kind::Undo => {}
        }
        self.committed(event);
    }

    fn renamed(&mut self, write: &Write, saved: bool) {
        let task_id = write.task_id.clone().expect("a rename names its task");
        self.updates.push(Update::Renamed { task_id, saved });
    }

    fn failed(&mut self, write: &Write, message: String) {
        if write.kind == Kind::Rename {
            self.renamed(write, false);
        }
        if write.kind == Kind::Capture {
            self.set_capture(CaptureState::Failed(message));
        } else {
            self.notice(message);
        }
    }

    fn uncertain(&mut self, write: Write, replay: Option<usize>) {
        if write.kind == Kind::Rename {
            self.renamed(&write, false);
        }
        if write.kind == Kind::Capture {
            self.set_capture(CaptureState::Unconfirmed);
        } else {
            self.notice(UNCONFIRMED.to_owned());
        }
        if replay.is_none() {
            if self.unconfirmed.len() == UNCONFIRMED_LIMIT {
                self.unconfirmed.pop_front();
            }
            self.unconfirmed.push_back(write);
        }
        // Show whatever the owner has now; the change may be in it.
        self.tasks.request();
    }

    /// A change the owner committed, from a receipt or the live stream.
    fn committed(&mut self, event: &CommittedEventDto) {
        if let Some(index) = self
            .unconfirmed
            .iter()
            .position(|write| write.request.operation_id.to_string() == event.operation_id)
        {
            // The stream proves an unconfirmed write was saved.
            let write = self.unconfirmed.remove(index).expect("found above");
            self.notice(String::new());
            self.confirmed(&write, event);
            self.emit_undo();
            return;
        }
        let task = matches!(event.snapshot, Some(ResourceSnapshotDto::Task { .. }));
        if (event.resync.tasks || task || !event.affected.task_ids.is_empty())
            && self.list_revision() < Some(event.revision)
        {
            self.tasks.request();
        }
        let affected = &event.affected;
        let names = matches!(
            event.snapshot,
            Some(ResourceSnapshotDto::Project { .. } | ResourceSnapshotDto::Tag { .. })
        );
        if (event.resync.catalog
            || names
            || !affected.project_ids.is_empty()
            || !affected.tag_ids.is_empty())
            && self.names.revision < event.revision
        {
            self.catalog.request();
        }
    }

    fn loaded(&mut self, pages: Vec<TaskListResponse>) {
        let Some(first) = pages.first() else {
            return;
        };
        let today = Today {
            as_of: first.as_of_date,
            revision: pages.iter().map(|page| page.revision).min().unwrap_or(0),
            more: pages.last().is_some_and(|page| page.next_cursor.is_some()),
            tasks: pages.into_iter().flat_map(|page| page.tasks).collect(),
        };
        if self
            .today
            .as_ref()
            .is_none_or(|old| old.as_of != today.as_of)
        {
            self.updates
                .push(Update::Heading(rows::heading(today.as_of)));
        }
        if self.today.as_ref().is_none_or(|old| old.more != today.more) {
            self.updates.push(Update::HasMore(today.more));
        }
        if self.names.revision < today.revision
            && today.tasks.iter().any(|task| self.names.misses(task))
        {
            self.catalog.request();
        }
        self.today = Some(today);
        self.refresh_rows();
    }

    fn list_revision(&self) -> Option<u64> {
        self.today.as_ref().map(|today| today.revision)
    }

    /// Rebuild the rows and emit only what changed.
    fn refresh_rows(&mut self) {
        let Some(today) = &self.today else {
            return;
        };
        let pending: HashSet<&str> = self
            .sending
            .iter()
            .chain(&self.queued)
            .filter_map(|write| write.task_id.as_deref())
            .collect();
        let rows = rows::build(&today.tasks, today.as_of, &self.names, &pending);
        let changes = rows::diff(&self.shown, &rows);
        if !changes.is_empty() {
            self.shown = rows;
            self.updates.push(Update::Rows(changes));
        }
    }

    fn set_capture(&mut self, state: CaptureState) {
        if self.capture != state || state == CaptureState::Saved {
            self.updates.push(Update::Capture(state.clone()));
        }
        // A saved capture leaves an empty, ready window behind.
        self.capture = if state == CaptureState::Saved {
            CaptureState::Ready
        } else {
            state
        };
    }

    fn emit_undo(&mut self) {
        let pending = self
            .sending
            .iter()
            .chain(&self.queued)
            .any(|write| write.kind == Kind::Undo);
        let update = Update::Undo {
            label: self.undo.last().map(|entry| entry.label),
            pending,
        };
        if self.updates.last() != Some(&update) {
            self.updates.push(update);
        }
    }

    fn notice(&mut self, message: String) {
        self.updates.push(Update::Notice(message));
    }
}

fn receipt_matches(write: &Write, event: &CommittedEventDto) -> bool {
    event.operation_id == write.request.operation_id.to_string()
        && (write.kind != Kind::Capture
            || matches!(event.snapshot, Some(ResourceSnapshotDto::Task { .. })))
}

fn json(body: &impl serde::Serialize) -> Vec<u8> {
    serde_json::to_vec(body).expect("request bodies are plain data")
}
