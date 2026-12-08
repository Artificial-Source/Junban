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
    Capture(String, bool),
    Complete(String),
    Edit(String, String, String),
    Undo,
    Quit,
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

#[derive(Default)]
struct Workspace {
    cursor: Option<String>,
    undo: Option<String>,
    pending: Option<(String, bool, Uuid)>,
    uncertain: bool,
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
    async fn change(&mut self, s: &mut Session, command: Command) -> Result<(), CliError> {
        if let Command::Capture(input, today_default) = command {
            let (draft, today_default, op) = self
                .pending
                .get_or_insert_with(|| (input, today_default, Uuid::new_v4()));
            match s.capture_task(draft, *today_default, *op).await {
                Ok(()) => {
                    self.undo = Some(op.to_string());
                    self.pending = None;
                    self.uncertain = false;
                }
                Err(e) => {
                    self.uncertain |= e.code() == "capture_unconfirmed";
                    if !self.uncertain {
                        self.pending = None;
                    }
                    return Err(e);
                }
            }
            return Ok(());
        }
        let (name, args) = match command {
            Command::Complete(id) => ("complete_task", json!({"task_id":id})),
            Command::Edit(id, original_revision, title) => {
                let revision: u64 = original_revision.parse().map_err(|_| {
                    CliError::runtime("invalid_revision", "Reload this task before editing.")
                })?;
                (
                    "patch_task",
                    json!({"task_id":id,"title":title,"expected_revision":revision}),
                )
            }
            Command::Undo => (
                "undo_operation",
                json!({"source_operation_id":self.undo.as_deref()}),
            ),
            _ => return Ok(()),
        };
        let result = s.call_tool(name, args).await?;
        self.undo = if name == "undo_operation" {
            None
        } else {
            result
                .value
                .pointer("/event/operation_id")
                .and_then(Value::as_str)
                .map(str::to_owned)
        };
        Ok(())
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
        let saving = matches!(cmd, Command::Capture(..));
        let editing = matches!(cmd, Command::Edit(..));
        let mutation = state.change(&mut session, cmd).await;
        let saved = saving && mutation.is_ok();
        let edited = editing && mutation.is_ok();
        let stale = editing
            && mutation
                .as_ref()
                .is_err_and(|e| matches!(e.code(), "conflict" | "not_found"));
        let fetched = match mutation {
            Ok(()) => state.page(&mut session, more).await,
            Err(_) if stale => state.page(&mut session, false).await,
            Err(e) => Err(e),
        };
        let (next, undo, locked) = (
            state.cursor.is_some(),
            state.undo.is_some(),
            state.uncertain,
        );
        let c = capture.clone();
        if main
            .upgrade_in_event_loop(move |m| {
                m.set_busy(false);
                m.set_has_more(next);
                m.set_can_undo(undo);
                if edited {
                    m.invoke_edit_saved();
                }
                let Some(c) = c.upgrade() else {
                    return;
                };
                c.set_busy(false);
                c.set_locked(locked);
                if saved {
                    c.set_draft("".into());
                    c.set_status("".into());
                    crate::hide_capture(&c);
                }
                match fetched {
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
                        m.set_status(if stale {
                            "This task changed. Your draft is still open; cancel and reopen the current task to edit it."
                        } else { "" }.into());
                    }
                    Err(e) => {
                        if saving && !saved {
                            c.set_status(e.to_string().into());
                        } else {
                            m.set_status(e.to_string().into());
                        }
                    }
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
        let edit = Command::Edit(id.clone(), row.revision.to_string(), "Stale title".into());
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
        assert!(state.change(&mut native, edit).await.is_err());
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
}
