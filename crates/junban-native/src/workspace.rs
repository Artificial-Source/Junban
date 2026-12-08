use std::{collections::HashMap, rc::Rc};

use junban_cli::{CliError, Session};
use serde::Deserialize;
use serde_json::{Value, json};
use slint::{Color, Model, ModelRc, VecModel, Weak};
use tokio::sync::mpsc::UnboundedReceiver;
use uuid::Uuid;

use crate::{CaptureWindow, MainWindow, TagChip, TaskRow};

pub enum Command {
    Refresh,
    More,
    Capture(CaptureDraft),
    Complete(String),
    Edit(TaskEdit),
    Undo,
    Quit,
}

pub struct CaptureDraft {
    pub input: String,
    pub today_default: bool,
}

pub struct TaskEdit {
    pub id: String,
    /// The revision the user started editing, so a change made elsewhere is refused instead of overwritten.
    pub revision: u64,
    pub title: String,
}

/// What a command that the owner accepted means for the windows.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Applied,
    CaptureSaved,
    EditSaved,
    /// Someone else changed or removed the task being edited.
    EditStale,
}

/// Where a failure is shown.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Surface {
    Today,
    Capture,
}

pub struct Failure {
    pub error: CliError,
    pub surface: Surface,
}

#[derive(Deserialize)]
struct Named {
    id: String,
    name: String,
    color: String,
}
#[derive(Deserialize)]
struct Catalog {
    projects: Vec<Named>,
    tags: Vec<Named>,
}
#[derive(Deserialize)]
struct Task {
    id: String,
    title: String,
    due_date: Option<jiff::civil::Date>,
    project_id: Option<String>,
    tag_ids: Vec<String>,
    priority: Option<i32>,
    revision: u64,
}
#[derive(Deserialize)]
struct Page {
    tasks: Vec<Task>,
    next_cursor: Option<String>,
    as_of_date: jiff::civil::Date,
}

/// A capture whose save may have committed. Retrying must replay it exactly, under the same operation ID.
struct PendingCapture {
    draft: CaptureDraft,
    operation_id: Uuid,
}

#[derive(Default)]
struct Workspace {
    cursor: Option<String>,
    undo: Option<String>,
    pending: Option<PendingCapture>,
}
impl Workspace {
    async fn page(
        &mut self,
        session: &mut Session,
        more: bool,
    ) -> Result<(Page, Catalog), CliError> {
        let list = session.call_tool("list_tasks", json!({"view":"today", "status":"pending", "cursor": if more {self.cursor.as_deref()} else {None}, "limit":100})).await?;
        let page: Page = serde_json::from_value(list.value).map_err(decode)?;
        let catalog: Catalog =
            serde_json::from_value(session.call_tool("get_catalog", json!({})).await?.value)
                .map_err(decode)?;
        self.cursor.clone_from(&page.next_cursor);
        Ok((page, catalog))
    }

    /// An unconfirmed save locks the draft: only a retry of the same request may follow.
    fn capture_locked(&self) -> bool {
        self.pending.is_some()
    }

    async fn capture(&mut self, s: &mut Session, draft: CaptureDraft) -> Result<(), CliError> {
        let retrying = self.pending.is_some();
        let pending = self.pending.get_or_insert_with(|| PendingCapture {
            draft,
            operation_id: Uuid::new_v4(),
        });
        let sent = s
            .capture_task(
                &pending.draft.input,
                pending.draft.today_default,
                pending.operation_id,
            )
            .await;
        match sent {
            Ok(()) => {
                self.undo = Some(pending.operation_id.to_string());
                self.pending = None;
                Ok(())
            }
            Err(e) => {
                if !retrying && e.code() != "capture_unconfirmed" {
                    self.pending = None;
                }
                Err(e)
            }
        }
    }

    async fn mutate(&mut self, s: &mut Session, tool: &str, args: Value) -> Result<(), CliError> {
        let result = s.call_tool(tool, args).await?;
        self.undo = result
            .value
            .pointer("/event/operation_id")
            .and_then(Value::as_str)
            .map(str::to_owned);
        Ok(())
    }

    async fn change(&mut self, s: &mut Session, command: Command) -> Result<Outcome, Failure> {
        let today = |error| Failure {
            error,
            surface: Surface::Today,
        };
        match command {
            Command::Capture(draft) => {
                self.capture(s, draft).await.map_err(|error| Failure {
                    error,
                    surface: Surface::Capture,
                })?;
                Ok(Outcome::CaptureSaved)
            }
            Command::Complete(id) => {
                let args = json!({"task_id":id});
                self.mutate(s, "complete_task", args).await.map_err(today)?;
                Ok(Outcome::Applied)
            }
            Command::Edit(edit) => {
                let args =
                    json!({"task_id":edit.id,"title":edit.title,"expected_revision":edit.revision});
                match self.mutate(s, "patch_task", args).await {
                    Ok(()) => Ok(Outcome::EditSaved),
                    Err(e) if matches!(e.code(), "conflict" | "not_found") => {
                        Ok(Outcome::EditStale)
                    }
                    Err(e) => Err(today(e)),
                }
            }
            Command::Undo => {
                let args = json!({"source_operation_id":self.undo.as_deref()});
                s.call_tool("undo_operation", args).await.map_err(today)?;
                self.undo = None;
                Ok(Outcome::Applied)
            }
            Command::Refresh | Command::More | Command::Quit => Ok(Outcome::Applied),
        }
    }
}
fn decode(error: serde_json::Error) -> CliError {
    CliError::runtime("invalid_owner_response", error.to_string())
}

/// Builds the visible rows on the UI thread: a row's tag model cannot be sent there from the worker.
fn task_rows(page: Page, catalog: Catalog) -> (Vec<TaskRow>, String) {
    let named = |items: Vec<Named>| {
        items
            .into_iter()
            .map(|n| (n.id, (n.name, hex_color(&n.color))))
            .collect::<HashMap<_, _>>()
    };
    let projects = named(catalog.projects);
    let tags = named(catalog.tags);
    let heading = page.as_of_date.strftime("%b %-d · Today · %A").to_string();
    let rows = page
        .tasks
        .into_iter()
        .map(|t| {
            let project = t.project_id.as_ref().and_then(|p| projects.get(p));
            let mut tag_names = String::new();
            let mut chips = Vec::new();
            for (name, tint) in t.tag_ids.iter().filter_map(|id| tags.get(id)) {
                if !tag_names.is_empty() {
                    tag_names.push_str(", ");
                }
                tag_names.push_str(name);
                chips.push(TagChip {
                    name: name.as_str().into(),
                    color: *tint,
                });
            }
            TaskRow {
                id: t.id.into(),
                revision: t.revision.to_string().into(),
                title: t.title.into(),
                overdue: t.due_date.is_some_and(|d| d < page.as_of_date),
                due: t
                    .due_date
                    .map(|d| d.strftime("%-m/%-d/%Y").to_string())
                    .unwrap_or_default()
                    .into(),
                priority: t.priority.unwrap_or(0),
                project: project.map(|p| p.0.as_str()).unwrap_or_default().into(),
                project_color: project.map(|p| p.1).unwrap_or_default(),
                tags: tag_names.into(),
                chips: if chips.is_empty() {
                    ModelRc::default()
                } else {
                    Rc::new(VecModel::from(chips)).into()
                },
            }
        })
        .collect();
    (rows, heading)
}

/// The owner stores every project and tag colour as `#RRGGBB`.
fn hex_color(hex: &str) -> Color {
    let rgb = u32::from_str_radix(hex.trim_start_matches('#'), 16).unwrap_or_default();
    Color::from_argb_encoded(0xff00_0000 | rgb)
}

pub async fn serve(
    mut session: Session,
    mut recv: UnboundedReceiver<Command>,
    main: Weak<MainWindow>,
    capture: Weak<CaptureWindow>,
) {
    let mut state = Workspace::default();
    while let Some(cmd) = recv.recv().await {
        if matches!(cmd, Command::Quit) {
            break;
        }
        let more = matches!(cmd, Command::More);
        let update = match state.change(&mut session, cmd).await {
            Ok(outcome) => Ok((outcome, state.page(&mut session, more).await)),
            Err(failure) => Err(failure),
        };
        let (next, undo, locked) = (
            state.cursor.is_some(),
            state.undo.is_some(),
            state.capture_locked(),
        );
        let c = capture.clone();
        if main
            .upgrade_in_event_loop(move |m| {
                m.set_busy(false);
                m.set_has_more(next);
                m.set_can_undo(undo);
                let Some(c) = c.upgrade() else {
                    return;
                };
                c.set_busy(false);
                c.set_locked(locked);
                let (outcome, listing) = match update {
                    Ok(done) => done,
                    Err(Failure { error, surface }) => {
                        match surface {
                            Surface::Capture => c.set_status(error.to_string().into()),
                            Surface::Today => m.set_status(error.to_string().into()),
                        }
                        return;
                    }
                };
                if outcome == Outcome::EditSaved {
                    m.invoke_edit_saved();
                }
                if outcome == Outcome::CaptureSaved {
                    c.set_draft("".into());
                    c.set_status("".into());
                    crate::hide_capture(&c);
                }
                match listing {
                    Ok((page, catalog)) => {
                        let (mut rows, heading) = task_rows(page, catalog);
                        m.set_today_heading(heading.into());
                        if more {
                            let model = m.get_tasks();
                            rows = model.iter().chain(rows).collect();
                        }
                        // Keep the owner's list order within each section, also across pages.
                        rows.sort_by_key(|row| !row.overdue);
                        let overdue = rows.iter().take_while(|row| row.overdue).count();
                        m.set_overdue_count(overdue as i32);
                        m.set_tasks(Rc::new(VecModel::from(rows)).into());
                        m.set_status(if outcome == Outcome::EditStale {
                            "This task changed. Your draft is still open; cancel and reopen the current task to edit it."
                        } else { "" }.into());
                    }
                    Err(e) => m.set_status(e.to_string().into()),
                }
            })
            .is_err()
        {
            break;
        }
    }
    session.shutdown().await;
}

#[cfg(test)]
#[path = "../../../tests/support/temp_dir.rs"]
mod temp_dir;

#[cfg(test)]
mod tests {
    use super::*;
    use junban_cli::TargetOptions;

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_edit_keeps_its_original_revision_after_refresh() {
        let root = temp_dir::unique_temp("native-edit");
        let target = TargetOptions::with_defaults(Some(root.join("profile")), None, None);
        let mut native = Session::connect(target.clone()).await.unwrap();
        let mut cli = Session::connect(target).await.unwrap();
        native
            .capture_task("Draft", true, Uuid::new_v4())
            .await
            .unwrap();
        let mut state = Workspace::default();
        let row = state
            .page(&mut native, false)
            .await
            .unwrap()
            .0
            .tasks
            .remove(0);
        let id = row.id;
        let edit = Command::Edit(TaskEdit {
            id: id.clone(),
            revision: row.revision,
            title: "Stale title".into(),
        });
        cli.call_tool(
            "patch_task",
            json!({"task_id":id,"title":"Newer CLI title","due_date":null}),
        )
        .await
        .unwrap();
        assert!(
            state
                .page(&mut native, false)
                .await
                .unwrap()
                .0
                .tasks
                .is_empty()
        );
        assert!(matches!(
            state.change(&mut native, edit).await,
            Ok(Outcome::EditStale)
        ));
        let saved = cli
            .call_tool("get_task", json!({"task_id":id}))
            .await
            .unwrap()
            .value;
        assert_eq!(saved["title"], "Newer CLI title");
        cli.shutdown().await;
        native.shutdown().await;
        std::fs::remove_dir_all(root).unwrap();
    }

    async fn titles(state: &mut Workspace, native: &mut Session) -> Vec<String> {
        let page = state.page(native, false).await.unwrap().0;
        page.tasks.into_iter().map(|t| t.title).collect()
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_retried_capture_keeps_its_operation_id_and_text() {
        let root = temp_dir::unique_temp("native-retry");
        let profile = root.join("profile");
        let target = TargetOptions::with_defaults(Some(profile.clone()), None, None);
        let mut native = Session::connect(target).await.unwrap();
        let db = rusqlite::Connection::open(profile.join("junban.sqlite3")).unwrap();
        let draft = |input: &str| {
            Command::Capture(CaptureDraft {
                input: input.into(),
                today_default: true,
            })
        };
        let mut state = Workspace::default();
        db.execute_batch("CREATE TRIGGER reject_task BEFORE INSERT ON tasks BEGIN SELECT injected_storage_failure(); END").unwrap();
        let Err(failure) = state.change(&mut native, draft("First")).await else {
            panic!("the injected failure must reach the caller");
        };
        assert_eq!(failure.error.code(), "capture_unconfirmed");
        assert!(state.capture_locked());
        db.execute_batch("DROP TRIGGER reject_task").unwrap();
        // The owner may have committed the lost attempt, so the retry must replay it whatever the window now holds.
        assert!(matches!(
            state.change(&mut native, draft("Different")).await,
            Ok(Outcome::CaptureSaved)
        ));
        assert!(!state.capture_locked());
        assert_eq!(titles(&mut state, &mut native).await, ["First"]);
        // A confirmed save releases the operation ID: the next draft is a new task.
        assert!(matches!(
            state.change(&mut native, draft("Second")).await,
            Ok(Outcome::CaptureSaved)
        ));
        assert_eq!(titles(&mut state, &mut native).await.len(), 2);
        native.shutdown().await;
        std::fs::remove_dir_all(root).unwrap();
    }
}
