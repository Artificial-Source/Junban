//! Unshipped preview of plugin surfaces drawn natively. It opens one plugin view, and that
//! plugin's status bar item, through the same server calls the web app makes.
use std::{cell::RefCell, path::PathBuf, rc::Rc, time::Duration};

use clap::Parser;
use junban_cli::{CliError, Session, TargetOptions};
use junban_plugin_sdk::private_body_types::{ScalarNamedValue, UiAlign, UiSize, UiTone};
use serde::Deserialize;
use serde_json::{Value, json};
use slint::{ComponentHandle, Model, ModelRc, SharedString, VecModel, Weak};
use surface::{Edit, Kind, Row, SurfaceForm};
use tokio::{runtime::Builder, sync::mpsc};

mod surface;

slint::slint! {
    #[edition = "1.19"]
    export { PluginSurfacePreview, SurfaceAlign, SurfaceKind, SurfaceNode, SurfaceSize, SurfaceTone, SurfaceUse }
        from "../../../ui/plugin-surface-preview.slint";
}

#[derive(Parser)]
struct Args {
    #[arg(long)]
    data_dir: Option<PathBuf>,
    /// The plugin whose view to open.
    #[arg(long)]
    plugin: String,
    /// The view's id within the plugin.
    #[arg(long)]
    view: String,
    #[arg(long)]
    dark: bool,
    /// Window size in logical pixels, such as 390x844.
    #[arg(long, value_parser = window_size)]
    size: Option<(f32, f32)>,
}

fn window_size(text: &str) -> Result<(f32, f32), String> {
    let (width, height) = text.split_once('x').ok_or("expected WIDTHxHEIGHT")?;
    let number = |text: &str| text.parse::<f32>().map_err(|error| error.to_string());
    Ok((number(width)?, number(height)?))
}

#[derive(Clone, Deserialize)]
struct Contribution {
    plugin_id: String,
    local_id: String,
    kind: String,
    title: String,
    package_generation: u64,
    activation_epoch: u64,
    host_session_id: String,
}

impl Contribution {
    fn path(&self) -> String {
        format!(
            "/api/v1/plugins/{}/surfaces/{}",
            self.plugin_id, self.local_id
        )
    }

    fn fence(&self) -> Value {
        json!({
            "package_generation": self.package_generation,
            "activation_epoch": self.activation_epoch,
            "host_session_id": self.host_session_id,
        })
    }
}

#[derive(Deserialize)]
struct Contributions {
    contributions: Vec<Contribution>,
}

#[derive(Deserialize)]
struct Rendered {
    surface: Value,
}

#[derive(Deserialize)]
struct Invocation {
    status: String,
    rejection: Option<String>,
}

const VIEW: usize = 0;
const STATUS: usize = 1;

enum Request {
    Act {
        slot: usize,
        action: String,
        values: Vec<ScalarNamedValue>,
    },
    Render,
}

enum Reply {
    Found {
        title: String,
        has_status: bool,
    },
    Shown {
        slot: usize,
        form: Result<SurfaceForm, String>,
    },
    ActionFailed(String),
    Idle,
}

/// One drawn surface: the form behind it, its last rows, and the model the window draws.
struct Slot {
    form: Option<SurfaceForm>,
    rows: Vec<Row>,
    model: Rc<VecModel<SurfaceNode>>,
}

impl Slot {
    fn new() -> Self {
        Self {
            form: None,
            rows: Vec::new(),
            model: Rc::new(VecModel::default()),
        }
    }

    fn show(&mut self, mut form: SurfaceForm) {
        let same_form = self
            .form
            .take()
            .is_some_and(|previous| form.keep_edits_from(previous));
        let rows = form.rows();
        if same_form && rows.len() == self.rows.len() {
            // Redrawing only what changed keeps focus and typed text in place.
            for (index, (row, old)) in rows.iter().zip(&self.rows).enumerate() {
                if row != old {
                    self.model.set_row_data(index, node(row));
                }
            }
        } else {
            self.model
                .set_vec(rows.iter().map(node).collect::<Vec<_>>());
        }
        self.rows = rows;
        self.form = Some(form);
    }

    fn clear(&mut self) {
        self.form = None;
        self.rows.clear();
        self.model.set_vec(Vec::new());
    }

    fn edit(&mut self, index: usize, edit: Edit<'_>) {
        let Some(form) = self.form.as_mut() else {
            return;
        };
        for changed in form.edit(index, edit) {
            let row = form.row(changed);
            if row != self.rows[changed] {
                self.model.set_row_data(changed, node(&row));
                self.rows[changed] = row;
            }
        }
    }
}

fn node(row: &Row) -> SurfaceNode {
    let strings = |items: &[String]| {
        ModelRc::new(VecModel::from(
            items.iter().map(SharedString::from).collect::<Vec<_>>(),
        ))
    };
    let index = |value: usize| i32::try_from(value).unwrap_or(i32::MAX);
    SurfaceNode {
        kind: match row.kind {
            Kind::Stack => SurfaceKind::Stack,
            Kind::Row => SurfaceKind::Row,
            Kind::Heading => SurfaceKind::Heading,
            Kind::Text => SurfaceKind::Text,
            Kind::Badge => SurfaceKind::Badge,
            Kind::Metric => SurfaceKind::Metric,
            Kind::Progress => SurfaceKind::Progress,
            Kind::Button => SurfaceKind::Button,
            Kind::TextInput => SurfaceKind::TextInput,
            Kind::NumberInput => SurfaceKind::NumberInput,
            Kind::Select => SurfaceKind::Select,
            Kind::Toggle => SurfaceKind::Toggle,
            Kind::TaskList => SurfaceKind::TaskList,
            Kind::TaskRef => SurfaceKind::TaskRef,
            Kind::Divider => SurfaceKind::Divider,
            Kind::EmptyState => SurfaceKind::EmptyState,
            Kind::ErrorState => SurfaceKind::ErrorState,
        },
        children: ModelRc::new(VecModel::from(
            row.children.iter().copied().map(index).collect::<Vec<_>>(),
        )),
        text: row.text.as_str().into(),
        value: row.value.as_str().into(),
        tone: match row.tone {
            UiTone::Neutral => SurfaceTone::Neutral,
            UiTone::Accent => SurfaceTone::Accent,
            UiTone::Positive => SurfaceTone::Positive,
            UiTone::Warning => SurfaceTone::Warning,
            UiTone::Danger => SurfaceTone::Danger,
        },
        size: match row.size {
            UiSize::Small => SurfaceSize::Small,
            UiSize::Medium => SurfaceSize::Medium,
            UiSize::Large => SurfaceSize::Large,
        },
        gap: i32::from(row.gap),
        align: match row.align {
            UiAlign::Start => SurfaceAlign::Start,
            UiAlign::Center => SurfaceAlign::Center,
            UiAlign::End => SurfaceAlign::End,
            UiAlign::Stretch => SurfaceAlign::Stretch,
        },
        progress: i32::from(row.progress),
        maximum: i32::from(row.maximum),
        checked: row.checked,
        options: strings(&row.options),
        selected: index(row.selected),
    }
}

thread_local! {
    // The drawn surfaces belong to the window's thread; the worker reaches them through its event loop.
    static SLOTS: RefCell<[Slot; 2]> = RefCell::new([Slot::new(), Slot::new()]);
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args = Args::parse();
    let runtime = Builder::new_multi_thread()
        .worker_threads(1)
        .enable_all()
        .build()?;
    let session = runtime.block_on(Session::connect(TargetOptions::with_defaults(
        args.data_dir,
        None,
        None,
    )))?;
    let window = PluginSurfacePreview::new()?;
    window.set_dark(args.dark);
    window.set_plugin_id(args.plugin.as_str().into());
    window.set_view_title(args.view.as_str().into());
    window.set_view_note(format!("Loading {}…", args.view).into());
    window.set_busy(true);
    if let Some((width, height)) = args.size {
        window
            .window()
            .set_size(slint::LogicalSize::new(width, height));
    }
    SLOTS.with_borrow(|slots| {
        window.set_view_nodes(ModelRc::from(slots[VIEW].model.clone()));
        window.set_status_nodes(ModelRc::from(slots[STATUS].model.clone()));
    });

    let (send, receive) = mpsc::unbounded_channel();
    let worker = runtime.spawn(serve(
        session,
        args.plugin,
        args.view,
        receive,
        window.as_weak(),
    ));
    let dispatch = {
        let window = window.as_weak();
        move |request: Request| {
            let Some(window) = window.upgrade() else {
                return;
            };
            // Like the web, controls wait while a request is in flight.
            if !window.get_busy() && send.send(request).is_ok() {
                window.set_busy(true);
                window.set_action_error(SharedString::new());
            }
        }
    };
    window.on_retry({
        let dispatch = dispatch.clone();
        move || dispatch(Request::Render)
    });
    window.on_acted(move |slot, index, event| {
        let (slot, Ok(index)) = (slot_index(slot), usize::try_from(index)) else {
            return;
        };
        let request = SLOTS.with_borrow_mut(|slots| {
            let edit = match event.kind {
                SurfaceUse::Pressed => {
                    let (action, values) = slots[slot].form.as_ref()?.action(index)?;
                    return Some(Request::Act {
                        slot,
                        action: action.to_owned(),
                        values,
                    });
                }
                SurfaceUse::Typed => Edit::Typed(&event.text),
                SurfaceUse::Toggled => Edit::Toggled(event.on),
                SurfaceUse::Chose => Edit::Chose(usize::try_from(event.choice).ok()?),
            };
            slots[slot].edit(index, edit);
            None
        });
        if let Some(request) = request {
            dispatch(request);
        }
    });

    window.run()?;
    // Closing the window drops its callbacks, and with them the worker's queue.
    drop(window);
    runtime.block_on(async {
        let _ = tokio::time::timeout(Duration::from_secs(2), worker).await;
    });
    Ok(())
}

fn slot_index(slot: i32) -> usize {
    if slot == 1 { STATUS } else { VIEW }
}

fn reply(window: &Weak<PluginSurfacePreview>, reply: Reply) {
    let _ = window.upgrade_in_event_loop(move |window| {
        SLOTS.with_borrow_mut(|slots| match reply {
            Reply::Found { title, has_status } => {
                window.set_view_title(title.as_str().into());
                window.set_view_note(format!("Loading {title}…").into());
                window.set_view_failed(false);
                if !has_status {
                    slots[STATUS].clear();
                }
            }
            Reply::Shown {
                slot,
                form: Ok(form),
            } => {
                let root = i32::try_from(form.root()).unwrap_or(0);
                slots[slot].show(form);
                if slot == VIEW {
                    window.set_view_root(root);
                } else {
                    window.set_status_root(root);
                }
            }
            Reply::Shown {
                slot,
                form: Err(message),
            } => {
                slots[slot].clear();
                if slot == VIEW {
                    window.set_view_failed(true);
                    window.set_view_note(message.into());
                }
            }
            Reply::ActionFailed(message) => window.set_action_error(message.into()),
            Reply::Idle => window.set_busy(false),
        });
    });
}

async fn serve(
    mut session: Session,
    plugin: String,
    view: String,
    mut requests: mpsc::UnboundedReceiver<Request>,
    window: Weak<PluginSurfacePreview>,
) {
    let mut request = Some(Request::Render);
    while let Some(next) = request.take() {
        match next {
            Request::Render => {
                if let Err(message) = discover(&mut session, &plugin, &view, &window).await {
                    reply(
                        &window,
                        Reply::Shown {
                            slot: VIEW,
                            form: Err(message),
                        },
                    );
                }
            }
            Request::Act {
                slot,
                action,
                values,
            } => {
                if let Err(message) =
                    act(&mut session, &plugin, &view, slot, &action, values, &window).await
                {
                    reply(&window, Reply::ActionFailed(message));
                }
            }
        }
        reply(&window, Reply::Idle);
        request = requests.recv().await;
    }
    session.shutdown().await;
}

async fn contributions(
    session: &mut Session,
    plugin: &str,
    view: &str,
) -> Result<[Option<Contribution>; 2], String> {
    let list: Contributions = session
        .get_json_authenticated("/api/v1/plugins/contributions")
        .await
        .map_err(|error| error.to_string())?;
    let mine = |kind: &str, id: Option<&str>| {
        list.contributions
            .iter()
            .find(|item| {
                item.plugin_id == plugin
                    && item.kind == kind
                    && id.is_none_or(|id| item.local_id == id)
            })
            .cloned()
    };
    Ok([mine("view", Some(view)), mine("status", None)])
}

async fn discover(
    session: &mut Session,
    plugin: &str,
    view: &str,
    window: &Weak<PluginSurfacePreview>,
) -> Result<(), String> {
    let found = contributions(session, plugin, view).await?;
    let Some(view_contribution) = &found[VIEW] else {
        return Err("This plugin view is unavailable.".into());
    };
    reply(
        window,
        Reply::Found {
            title: view_contribution.title.clone(),
            has_status: found[STATUS].is_some(),
        },
    );
    render_all(session, &found, window).await;
    Ok(())
}

async fn act(
    session: &mut Session,
    plugin: &str,
    view: &str,
    slot: usize,
    action: &str,
    values: Vec<ScalarNamedValue>,
    window: &Weak<PluginSurfacePreview>,
) -> Result<(), String> {
    let found = contributions(session, plugin, view).await?;
    let Some(contribution) = &found[slot] else {
        return Err("The plugin surface is no longer available.".into());
    };
    let mut body = contribution.fence();
    body["values"] = serde_json::to_value(values).map_err(|error| error.to_string())?;
    let path = format!("{}/actions/{action}", contribution.path());
    let outcome: Result<Invocation, CliError> = session.post_json_authenticated(&path, &body).await;
    match outcome {
        Ok(result) if result.status == "completed" => {}
        Ok(result) if result.status == "cancelled" => {
            reply(
                window,
                Reply::ActionFailed("The plugin cancelled the request. You can try again.".into()),
            );
        }
        Ok(result) => {
            let detail = result
                .rejection
                .map(|reason| format!(" ({reason})"))
                .unwrap_or_default();
            let message = format!(
                "The plugin did not complete the request{detail}. Check the inputs and try again."
            );
            reply(window, Reply::ActionFailed(message));
        }
        Err(error) => reply(window, Reply::ActionFailed(error.to_string())),
    }
    // Like the web, every surface of the plugin draws again after one of its actions.
    render_all(session, &found, window).await;
    Ok(())
}

async fn render_all(
    session: &mut Session,
    found: &[Option<Contribution>; 2],
    window: &Weak<PluginSurfacePreview>,
) {
    for (slot, contribution) in found.iter().enumerate() {
        let Some(contribution) = contribution else {
            continue;
        };
        let form = render(session, contribution).await;
        reply(window, Reply::Shown { slot, form });
    }
}

async fn render(session: &mut Session, contribution: &Contribution) -> Result<SurfaceForm, String> {
    let path = format!("{}/render", contribution.path());
    let mut delays = [150, 350].into_iter();
    loop {
        match session
            .post_json_authenticated::<Rendered>(&path, &contribution.fence())
            .await
        {
            Ok(rendered) => {
                return SurfaceForm::new(rendered.surface).map_err(|invalid| {
                    eprintln!("Refused a plugin surface: {}", invalid.0);
                    "Invalid plugin surface.".to_owned()
                });
            }
            // The host runs one call per plugin at a time; a busy refusal is safe to repeat.
            Err(error) if error.code() == "plugin_busy" => match delays.next() {
                Some(delay) => tokio::time::sleep(Duration::from_millis(delay)).await,
                None => return Err(error.to_string()),
            },
            Err(error) => return Err(error.to_string()),
        }
    }
}
