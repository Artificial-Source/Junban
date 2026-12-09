wit_bindgen::generate!({
    path: "wit",
    world: "surface-gallery",
    generate_all,
    generate_unused_types: true,
});

mod resync;

use exports::junban::plugin::guest::Guest;
use junban::plugin::types::*;

const LAST: &str = "last";
struct Plugin;

fn not_found(field: &str, message: &str) -> PluginError {
    PluginError { code: ErrorCode::NotFound, field: Some(field.into()), message: message.into() }
}

/// Builds a surface whose nodes list their parent by position, the first being the root.
struct Tree {
    nodes: Vec<UiNode>,
}

impl Tree {
    fn new(root: UiContent) -> Self {
        Self { nodes: vec![UiNode { id: "n0".into(), parent_index: None, content: root }] }
    }

    fn add(&mut self, parent: u16, content: UiContent) -> u16 {
        let index = u16::try_from(self.nodes.len()).expect("small surface");
        self.nodes.push(UiNode { id: format!("n{index}"), parent_index: Some(parent), content });
        index
    }

    fn finish(self, surface_id: String) -> Surface {
        Surface { surface_id, root_index: 0, nodes: self.nodes }
    }
}

fn stack(gap: u8, align: UiAlign) -> UiContent {
    UiContent::Stack(LayoutProps { gap, align })
}

fn row(gap: u8, align: UiAlign) -> UiContent {
    UiContent::Row(LayoutProps { gap, align })
}

fn words(text: &str, tone: UiTone, size: UiSize) -> TextProps {
    TextProps { text: text.into(), tone, size }
}

fn button(label: &str, action: &str, tone: UiTone) -> UiContent {
    UiContent::Button(ButtonProps { label: label.into(), action_id: action.into(), tone, icon: None })
}

fn input(label: &str, action: &str, value: ScalarValue, options: Vec<ScalarNamedValue>) -> InputProps {
    InputProps { label: label.into(), action_id: action.into(), value, options }
}

fn option(name: &str, id: &str) -> ScalarNamedValue {
    ScalarNamedValue { name: name.into(), value: ScalarValue::OptionId(id.into()) }
}

fn kinds(surface_id: String) -> Surface {
    let mut tree = Tree::new(stack(4, UiAlign::Stretch));
    tree.add(0, UiContent::Heading(words("Every element", UiTone::Neutral, UiSize::Large)));
    let texts = tree.add(0, stack(1, UiAlign::Start));
    tree.add(texts, UiContent::Heading(words("Text sizes and tones", UiTone::Accent, UiSize::Small)));
    tree.add(texts, UiContent::Text(words("Small neutral text", UiTone::Neutral, UiSize::Small)));
    tree.add(texts, UiContent::Text(words("Medium positive text", UiTone::Positive, UiSize::Medium)));
    tree.add(texts, UiContent::Text(words("Large warning text", UiTone::Warning, UiSize::Large)));
    tree.add(
        texts,
        UiContent::Text(words(
            "A longer danger sentence wraps onto a second line when the window is narrow, the way a paragraph does in the browser.",
            UiTone::Danger,
            UiSize::Medium,
        )),
    );
    let badges = tree.add(0, row(2, UiAlign::Center));
    for (label, tone) in [
        ("Neutral", UiTone::Neutral),
        ("Accent", UiTone::Accent),
        ("Positive", UiTone::Positive),
        ("Warning", UiTone::Warning),
        ("Danger", UiTone::Danger),
    ] {
        tree.add(badges, UiContent::Badge(words(label, tone, UiSize::Small)));
    }
    let metrics = tree.add(0, row(6, UiAlign::Start));
    for (label, value, tone) in
        [("Open", "12", UiTone::Neutral), ("Focus", "25:00", UiTone::Accent), ("Overdue", "3", UiTone::Danger)]
    {
        tree.add(metrics, UiContent::Metric(MetricProps { label: label.into(), value: value.into(), tone }));
    }
    tree.add(0, UiContent::Progress(ProgressProps { label: "Weekly goal".into(), value: 5, maximum: 8 }));
    tree.add(0, UiContent::Progress(ProgressProps { label: String::new(), value: 1, maximum: 3 }));
    tree.add(0, UiContent::Divider);
    tree.add(
        0,
        UiContent::TaskList(TaskListProps {
            task_ids: vec![
                "0197a5b2-6c1e-7d3f-9a40-1b2c3d4e5f60".into(),
                "0197a5b2-6c1e-7d3f-9a40-1b2c3d4e5f61".into(),
            ],
        }),
    );
    tree.add(0, UiContent::TaskRef("0197a5b2-6c1e-7d3f-9a40-1b2c3d4e5f62".into()));
    tree.add(0, UiContent::EmptyState(words("Nothing scheduled.", UiTone::Neutral, UiSize::Medium)));
    tree.add(0, UiContent::ErrorState(words("Sync failed. Try again.", UiTone::Neutral, UiSize::Medium)));
    // The deepest nesting a surface may declare: eight nodes from the root to the badge.
    let mut parent = 0;
    for level in 2..8 {
        let layout = if level % 2 == 0 { stack(1, UiAlign::Start) } else { row(1, UiAlign::Center) };
        parent = tree.add(parent, layout);
    }
    tree.add(parent, UiContent::Badge(words("Eight levels deep", UiTone::Accent, UiSize::Small)));
    tree.finish(surface_id)
}

fn last_submitted() -> Result<Option<String>, PluginError> {
    let entries = junban::plugin::host_storage::get_kv(&[LAST.into()]).map_err(|_| PluginError {
        code: ErrorCode::Unavailable,
        field: Some(LAST.into()),
        message: "Saved values are unavailable.".into(),
    })?;
    Ok(entries.into_iter().find(|entry| entry.key == LAST).map(|entry| String::from_utf8_lossy(&entry.value).into_owned()))
}

fn form(surface_id: String) -> Result<Surface, PluginError> {
    let mut tree = Tree::new(stack(4, UiAlign::Start));
    tree.add(0, UiContent::Heading(words("Plan a task", UiTone::Neutral, UiSize::Medium)));
    let fields = tree.add(0, stack(3, UiAlign::Stretch));
    tree.add(fields, UiContent::TextInput(input("Title", "title", ScalarValue::StringValue("Draft agenda".into()), Vec::new())));
    tree.add(fields, UiContent::NumberInput(input("Minutes", "minutes", ScalarValue::IntegerValue(25), Vec::new())));
    let priorities = vec![option("Low", "low"), option("Medium", "medium"), option("High", "high")];
    tree.add(fields, UiContent::Select(input("Priority", "priority", ScalarValue::OptionId("medium".into()), priorities)));
    tree.add(fields, UiContent::Toggle(input("Remind me", "remind-me", ScalarValue::BooleanValue(false), Vec::new())));
    let actions = tree.add(0, row(2, UiAlign::Center));
    tree.add(actions, button("Save", "save", UiTone::Accent));
    tree.add(actions, button("Approve", "approve", UiTone::Positive));
    tree.add(actions, button("Remind", "remind", UiTone::Warning));
    tree.add(actions, button("Keep", "keep", UiTone::Neutral));
    tree.add(actions, button("Clear", "clear", UiTone::Danger));
    // Under start alignment an unsized rule has no width, on the web and natively alike.
    tree.add(0, UiContent::Divider);
    tree.add(0, UiContent::Heading(words("Last submitted", UiTone::Neutral, UiSize::Small)));
    match last_submitted()? {
        None => {
            tree.add(0, UiContent::EmptyState(words("Nothing submitted yet.", UiTone::Neutral, UiSize::Small)));
        }
        Some(text) => {
            let echo = tree.add(0, stack(1, UiAlign::Start));
            for line in text.lines() {
                tree.add(echo, UiContent::Text(words(line, UiTone::Neutral, UiSize::Small)));
            }
        }
    }
    Ok(tree.finish(surface_id))
}

fn shown(value: &ScalarValue) -> String {
    match value {
        ScalarValue::StringValue(text) => format!("{text:?} (string-value)"),
        ScalarValue::IntegerValue(number) => format!("{number} (integer-value)"),
        ScalarValue::BooleanValue(on) => format!("{on} (boolean-value)"),
        ScalarValue::OptionId(id) => format!("{id} (option-id)"),
        ScalarValue::DateValue(text)
        | ScalarValue::TimestampValue(text)
        | ScalarValue::TaskId(text)
        | ScalarValue::ProjectId(text)
        | ScalarValue::TagId(text)
        | ScalarValue::PluginId(text) => format!("{text} (other)"),
    }
}

impl Guest for Plugin {
    fn activate(_context: InvocationContext) -> Result<(), PluginError> {
        Ok(())
    }

    fn deactivate(_context: InvocationContext) -> Result<(), PluginError> {
        Ok(())
    }

    fn invoke_command(_context: InvocationContext, _call: CommandCall) -> Result<PluginOutcome, PluginError> {
        Err(not_found("command-id", "This plugin declares no commands."))
    }

    fn handle_event(_context: InvocationContext, _event: EventEnvelope) -> Result<PluginOutcome, PluginError> {
        Ok(PluginOutcome { effect: None })
    }

    fn render_surface(_context: InvocationContext, request: SurfaceRequest) -> Result<Surface, PluginError> {
        match request.surface_id.as_str() {
            "kinds" => Ok(kinds(request.surface_id)),
            "form" => form(request.surface_id),
            _ => Err(not_found("surface-id", "Unknown surface.")),
        }
    }

    fn handle_surface_action(_context: InvocationContext, action: SurfaceAction) -> Result<PluginOutcome, PluginError> {
        if action.surface_id != "form" {
            return Err(not_found("surface-id", "Unknown surface."));
        }
        let operation = if action.action_id == "clear" {
            KvOperation::Delete(LAST.into())
        } else {
            let mut text = format!("action = {}", action.action_id);
            for value in &action.values {
                text.push_str(&format!("\n{} = {}", value.name, shown(&value.value)));
            }
            KvOperation::Set(KvSet { key: LAST.into(), value: text.into_bytes() })
        };
        Ok(PluginOutcome { effect: Some(PluginEffect::KvPatch(KvPatch { operations: vec![operation] })) })
    }

    fn validate_settings(_context: InvocationContext, _values: SettingValues) -> Result<Vec<ValidationIssue>, PluginError> {
        Ok(Vec::new())
    }

    fn resync(_context: InvocationContext, page: ResyncPage) -> Result<ResyncPageOutcome, PluginError> {
        Ok(resync::leave_kv(page))
    }

    fn call_service(_context: InvocationContext, _call: ServiceCall) -> Result<ServiceData, PluginError> {
        Err(not_found("service-id", "This plugin declares no services."))
    }
}

export!(Plugin);
