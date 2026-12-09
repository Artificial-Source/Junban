//! Store behaviour without a window: pure reducer cases, then the driver against a real owner
//! while a second session plays the command line.

use std::time::Duration;

use junban_cli::{ExactPostFailure, ExactWrite, LiveUpdate, Session, TargetOptions};
use junban_server::{CaptureTaskRequest, MutationResponse, ResourceSnapshotDto};
use serde_json::{Value, json};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use uuid::Uuid;

use crate::store::{CONFLICT, Effect, Reply, Store};
use crate::{CaptureState, Intent, Row, RowChange, Update, drive, temp_dir};

fn receipt(operation_id: Uuid, revision: u64) -> MutationResponse {
    serde_json::from_value(json!({
        "event": {
            "revision": revision,
            "operation_id": operation_id,
            "event_type": "task.created",
            "occurred_at": "2026-01-01T00:00:00Z",
            "snapshot": {"resource_type": "task", "task": {
                "id": Uuid::now_v7(), "title": "Call the plumber", "description": "",
                "someday": false, "tag_ids": [], "sort_order": 0, "status": "pending",
                "created_at": "2026-01-01T00:00:00Z", "updated_at": "2026-01-01T00:00:00Z",
                "revision": 1
            }},
            "affected": {},
            "resync": {"tasks": false, "catalog": false, "settings": false}
        }
    }))
    .unwrap()
}

fn sent(store: &mut Store) -> ExactWrite {
    match store.next_effect() {
        Some(Effect::Write(write)) => write,
        other => panic!("expected a write, got {other:?}"),
    }
}

fn idle_store() -> Store {
    let mut store = Store::new();
    while store.next_effect().is_some() {}
    store.reply(Reply::Catalog(Err(junban_cli::CliError::runtime("t", "t"))));
    store.reply(Reply::Loaded(Err(junban_cli::CliError::runtime("t", "t"))));
    store.take_updates();
    store
}

fn capture(text: &str) -> Intent {
    Intent::Capture {
        text: text.to_owned(),
        today: true,
    }
}

#[test]
fn repeating_an_unconfirmed_capture_replays_the_same_operation() {
    let mut store = idle_store();
    store.intent(capture("Call the plumber"));
    let first = sent(&mut store);
    store.reply(Reply::Wrote(Err(ExactPostFailure::Ambiguous)));
    let updates = store.take_updates();
    assert!(updates.contains(&Update::Capture(CaptureState::Unconfirmed)));

    // A different draft cannot be sent while the first one is unconfirmed.
    store.intent(capture("Something else"));
    assert_eq!(store.next_effect(), Some(Effect::Load { pages: 1 }));
    store.reply(Reply::Loaded(Err(junban_cli::CliError::runtime("t", "t"))));

    store.intent(capture("Call the plumber"));
    let replay = sent(&mut store);
    assert_eq!(replay, first);
    store.reply(Reply::Wrote(Ok(receipt(first.operation_id, 7))));
    let updates = store.take_updates();
    assert!(updates.contains(&Update::Capture(CaptureState::Saved)));
    assert!(updates.contains(&Update::Undo {
        label: Some("Add task"),
        pending: false
    }));

    // Confirmed: the same words are now a new task with a new operation.
    store.intent(capture("Call the plumber"));
    assert_ne!(sent(&mut store).operation_id, first.operation_id);
}

#[test]
fn the_live_stream_confirms_an_unconfirmed_capture() {
    let mut store = idle_store();
    store.intent(capture("Call the plumber"));
    let first = sent(&mut store);
    store.reply(Reply::Wrote(Err(ExactPostFailure::Ambiguous)));
    store.take_updates();

    let event = receipt(first.operation_id, 7).event;
    store.live(LiveUpdate::Event(Box::new(event)), None);
    let updates = store.take_updates();
    assert!(updates.contains(&Update::Capture(CaptureState::Saved)));
    assert!(updates.contains(&Update::Undo {
        label: Some("Add task"),
        pending: false
    }));

    // Confirmed once: the same words are now a new task with a new operation.
    store.intent(capture("Call the plumber"));
    assert_ne!(sent(&mut store).operation_id, first.operation_id);
}

#[test]
fn a_refused_replay_proves_nothing_was_saved() {
    let mut store = idle_store();
    store.intent(capture("Call the plumber"));
    let first = sent(&mut store);
    store.reply(Reply::Wrote(Err(ExactPostFailure::Ambiguous)));
    store.intent(capture("Call the plumber"));
    assert_eq!(sent(&mut store), first);
    store.reply(Reply::Wrote(Err(ExactPostFailure::Rejected(
        junban_cli::CliError::usage("invalid_input", "Title is too long"),
    ))));
    assert!(
        store
            .take_updates()
            .contains(&Update::Capture(CaptureState::Failed(
                "Title is too long".into()
            )))
    );
    store.intent(capture("Call the plumber"));
    assert_ne!(sent(&mut store).operation_id, first.operation_id);
}

#[test]
fn changes_to_different_tasks_do_not_wait_for_each_other() {
    let mut store = idle_store();
    store.intent(Intent::Complete {
        task_id: "a".into(),
    });
    store.intent(Intent::Complete {
        task_id: "b".into(),
    });
    // A repeated click on a task already being saved is ignored.
    store.intent(Intent::Complete {
        task_id: "a".into(),
    });
    assert_eq!(sent(&mut store).path, "/api/v1/tasks/a/complete");
    store.reply(Reply::Wrote(Err(ExactPostFailure::Local(
        junban_cli::CliError::runtime("http_connect_failed", "Junban is not running"),
    ))));
    assert_eq!(sent(&mut store).path, "/api/v1/tasks/b/complete");
    assert_eq!(store.next_effect(), None);
}

/// Every request the store makes names an operation in the published API.
#[test]
fn requests_match_the_published_api() {
    let api: Value = serde_json::from_slice(
        &std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../openapi/junban-v1.json"
        ))
        .unwrap(),
    )
    .unwrap();
    let mut store = Store::new();
    let mut requests = Vec::new();
    while let Some(effect) = store.next_effect() {
        requests.push(match effect {
            Effect::Catalog => ("GET".to_owned(), "/api/v1/catalog".to_owned()),
            Effect::Load { .. } => ("GET".to_owned(), crate::today_path(Some("abc"))),
            Effect::Write(_) => unreachable!(),
        });
    }
    store.reply(Reply::Catalog(Err(junban_cli::CliError::runtime("t", "t"))));
    store.reply(Reply::Loaded(Err(junban_cli::CliError::runtime("t", "t"))));
    let task = Uuid::now_v7().to_string();
    for intent in [
        Intent::Complete {
            task_id: task.clone(),
        },
        Intent::Rename {
            task_id: task.clone(),
            revision: 3,
            title: "Renamed".into(),
        },
        capture("Call the plumber"),
        Intent::Undo,
    ] {
        store.intent(intent);
        let write = sent(&mut store);
        requests.push((write.method.to_owned(), write.path.clone()));
        let reply = receipt(write.operation_id, 9);
        store.reply(Reply::Wrote(Ok(reply)));
    }
    for (method, path) in requests {
        let (route, query) = path.split_once('?').unwrap_or((&path, ""));
        let operation = api["paths"]
            .as_object()
            .unwrap()
            .iter()
            .find(|(template, _)| same_route(template, route))
            .and_then(|(_, operations)| operations.get(method.to_lowercase()))
            .unwrap_or_else(|| panic!("{method} {route} is not in the published API"));
        let parameters: Vec<&str> = operation["parameters"]
            .as_array()
            .map(|list| list.iter().filter_map(|p| p["name"].as_str()).collect())
            .unwrap_or_default();
        for pair in query.split('&').filter(|pair| !pair.is_empty()) {
            let name = pair.split('=').next().unwrap();
            assert!(
                parameters.contains(&name),
                "{method} {route} has no `{name}`"
            );
        }
    }
}

fn same_route(template: &str, path: &str) -> bool {
    let (template, path): (Vec<_>, Vec<_>) =
        (template.split('/').collect(), path.split('/').collect());
    template.len() == path.len()
        && template
            .iter()
            .zip(&path)
            .all(|(t, p)| t == p || (t.starts_with('{') && t.ends_with('}')))
}

// ── against a real owner ────────────────────────────────────────────────────

/// A window's view of the store: rows and the latest state of everything else.
struct Window {
    intents: UnboundedSender<Intent>,
    updates: UnboundedReceiver<Vec<Update>>,
    rows: Vec<Row>,
    last_changes: Vec<RowChange>,
    capture: Vec<CaptureState>,
    heading: String,
    notice: String,
    undo: Option<&'static str>,
    renamed: Vec<(String, bool)>,
}

impl Window {
    async fn until(&mut self, what: &str, done: impl Fn(&Self) -> bool) {
        let settled = self.settle(Duration::from_secs(30), done).await;
        assert!(
            settled,
            "timed out waiting for {what}; rows {:?}",
            self.rows
        );
    }

    /// Applies updates until `done` holds; false if that takes longer than `within`.
    async fn settle(&mut self, within: Duration, done: impl Fn(&Self) -> bool) -> bool {
        let deadline = tokio::time::Instant::now() + within;
        while !done(self) {
            let Ok(batch) = tokio::time::timeout_at(deadline, self.updates.recv()).await else {
                return false;
            };
            for update in batch.expect("store running") {
                match update {
                    Update::Rows(changes) => {
                        for change in &changes {
                            match change.clone() {
                                RowChange::Insert(index, row) => self.rows.insert(index, row),
                                RowChange::Remove(index) => {
                                    self.rows.remove(index);
                                }
                                RowChange::Set(index, row) => self.rows[index] = row,
                            }
                        }
                        self.last_changes = changes;
                    }
                    Update::Capture(state) => self.capture.push(state),
                    Update::Notice(notice) => self.notice = notice,
                    Update::Undo { label, .. } => self.undo = label,
                    Update::Renamed { task_id, saved } => self.renamed.push((task_id, saved)),
                    Update::Heading(heading) => self.heading = heading,
                    Update::HasMore(_) => {}
                }
            }
        }
        true
    }

    fn titles(&self) -> Vec<&str> {
        self.rows.iter().map(|row| row.title.as_str()).collect()
    }

    fn send(&self, intent: Intent) {
        self.intents.send(intent).unwrap();
    }
}

struct Owner {
    root: std::path::PathBuf,
    cli: Session,
    target: TargetOptions,
}

impl Owner {
    async fn start(label: &str) -> Self {
        let root = temp_dir::unique_temp(label);
        let target = TargetOptions::with_defaults(Some(root.join("profile")), None, None);
        let cli = Session::connect(target.clone()).await.unwrap();
        Self { root, cli, target }
    }

    /// Open a window whose first owner reply passes through `deliver`.
    async fn window(
        &self,
        deliver: impl FnMut(Reply) -> Reply + Send + 'static,
    ) -> (Window, tokio::task::JoinHandle<()>) {
        let mut session = Session::connect(self.target.clone()).await.unwrap();
        let (intents, receiver) = unbounded_channel();
        let (sender, updates) = unbounded_channel();
        let task = tokio::spawn(async move {
            let emit = move |batch| {
                let _ = sender.send(batch);
            };
            drive(&mut session, receiver, emit, deliver).await;
            session.shutdown().await;
        });
        let window = Window {
            intents,
            updates,
            rows: Vec::new(),
            last_changes: Vec::new(),
            capture: Vec::new(),
            heading: String::new(),
            notice: String::new(),
            undo: None,
            renamed: Vec::new(),
        };
        (window, task)
    }

    async fn capture(&mut self, text: &str) -> String {
        let write = ExactWrite {
            method: "POST",
            path: "/api/v1/tasks/capture".to_owned(),
            body: Some(
                serde_json::to_vec(&CaptureTaskRequest {
                    input: text.to_owned(),
                    today_default: true,
                })
                .unwrap(),
            ),
            operation_id: Uuid::now_v7(),
            event_epoch: None,
        };
        let reply: MutationResponse = self.cli.write_exact(&write).await.unwrap();
        match reply.event.snapshot {
            Some(ResourceSnapshotDto::Task { task }) => task.id,
            other => panic!("capture returned {other:?}"),
        }
    }

    async fn tool(&mut self, name: &str, input: Value) -> Value {
        self.cli.call_tool(name, input).await.unwrap().value
    }

    async fn close(self, window: Window, task: tokio::task::JoinHandle<()>) {
        window.send(Intent::Quit);
        task.await.unwrap();
        self.cli.shutdown().await;
        std::fs::remove_dir_all(self.root).unwrap();
    }
}

fn pass(reply: Reply) -> Reply {
    reply
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn changes_from_the_command_line_appear_in_place() {
    let mut owner = Owner::start("view-live").await;
    let first = owner.capture("Water the plants").await;
    owner.capture("Pay rent").await;
    let (mut window, task) = owner.window(pass).await;
    window.until("both tasks", |w| w.rows.len() == 2).await;

    owner
        .tool(
            "patch_task",
            json!({"task_id": first, "title": "Water the ferns"}),
        )
        .await;
    window
        .until("the new title", |w| w.titles().contains(&"Water the ferns"))
        .await;
    // Only the edited row changed, so a focused or scrolled-to row stays put.
    assert!(matches!(window.last_changes.as_slice(), [RowChange::Set(_, row)] if row.id == first));

    owner.capture("Buy stamps").await;
    window.until("the new task", |w| w.rows.len() == 3).await;
    assert!(matches!(
        window.last_changes.as_slice(),
        [RowChange::Insert(..)]
    ));

    owner.tool("complete_task", json!({"task_id": first})).await;
    window
        .until("the completed task to leave", |w| w.rows.len() == 2)
        .await;
    assert!(matches!(
        window.last_changes.as_slice(),
        [RowChange::Remove(_)]
    ));
    owner.close(window, task).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_stale_rename_is_refused_and_the_list_reloads() {
    let mut owner = Owner::start("view-conflict").await;
    let id = owner.capture("Draft the report").await;
    let (mut window, task) = owner.window(pass).await;
    window.until("the task", |w| w.rows.len() == 1).await;
    let seen = window.rows[0].revision;

    owner
        .tool("patch_task", json!({"task_id": id, "title": "Report sent"}))
        .await;
    window.send(Intent::Rename {
        task_id: id.clone(),
        revision: seen,
        title: "Draft the summary".into(),
    });
    window
        .until("the conflict", |w| {
            w.notice == CONFLICT && w.titles() == ["Report sent"] && !w.rows[0].pending
        })
        .await;
    assert_eq!(
        window.renamed,
        [(id.clone(), false)],
        "the editor stays open"
    );
    let saved = owner.tool("get_task", json!({"task_id": id})).await;
    assert_eq!(saved["title"], "Report sent");
    owner.close(window, task).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_reverses_the_last_change() {
    let mut owner = Owner::start("view-undo").await;
    let id = owner.capture("Book flights").await;
    let (mut window, task) = owner.window(pass).await;
    window.until("the task", |w| w.rows.len() == 1).await;

    window.send(Intent::Complete {
        task_id: id.clone(),
    });
    window
        .until("completion", |w| {
            w.rows.is_empty() && w.undo == Some("Complete task")
        })
        .await;
    window.send(Intent::Undo);
    window
        .until("the task to return", |w| {
            w.titles() == ["Book flights"] && w.undo.is_none()
        })
        .await;
    let saved = owner.tool("get_task", json!({"task_id": id})).await;
    assert_eq!(saved["status"], "pending");
    owner.close(window, task).await;
}

/// The owner saves the capture but its reply is lost. The window shows the saved task at once
/// and never adds it twice: the live stream confirms the save when it saw the commit, and
/// sending the same draft again is confirmed by the owner's receipt when it did not.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lost_capture_reply_never_adds_the_task_twice() {
    let mut owner = Owner::start("view-lost-reply").await;
    let mut lost = false;
    let (mut window, task) = owner
        .window(move |reply| match reply {
            Reply::Wrote(Ok(_)) if !lost => {
                lost = true;
                Reply::Wrote(Err(ExactPostFailure::Ambiguous))
            }
            reply => reply,
        })
        .await;
    window
        .until("the first load", |w| !w.heading.is_empty())
        .await;
    window.send(capture("Call the plumber"));
    window
        .until("the lost save to show", |w| w.rows.len() == 1)
        .await;
    assert!(window.capture.contains(&CaptureState::Unconfirmed));
    let saved = |w: &Window| w.capture.last() == Some(&CaptureState::Saved);
    if !window.settle(Duration::from_secs(2), saved).await {
        window.send(capture("Call the plumber"));
        window.until("the replay to be confirmed", saved).await;
    }
    assert_eq!(window.titles(), ["Call the plumber"]);
    assert_eq!(window.undo, Some("Add task"));

    let listed = owner
        .tool("list_tasks", json!({"view": "today", "status": "pending"}))
        .await;
    assert_eq!(listed["tasks"].as_array().unwrap().len(), 1);
    owner.close(window, task).await;
}
