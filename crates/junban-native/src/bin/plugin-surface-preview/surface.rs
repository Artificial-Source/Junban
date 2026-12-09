//! Turns a plugin's declared surface into flat rows that a toolkit without recursive components
//! can draw, and holds what the user has entered until a button submits it.
//!
//! Nothing here depends on the toolkit. The rules mirror the web renderer so both shells accept,
//! show and submit exactly the same surfaces.

use std::collections::{HashMap, HashSet};

use junban_plugin_sdk::private_body_types::{
    InputProps, ScalarNamedValue, ScalarValue, Surface, TextProps, UiAlign, UiContent, UiNode,
    UiSize, UiTone,
};
use serde::Deserialize;

/// The deepest chain of nodes a surface may declare, the root counting as one. The view draws
/// nesting with exactly this many levels, so the two must change together.
pub const DEPTH_MAX: usize = 8;
const NODES_MAX: usize = 256;
const TEXT_MAX: usize = 2048;
const SURFACE_UNITS_MAX: usize = 32 * 1024;
const OPTIONS_MAX: usize = 32;
const TASK_IDS_MAX: usize = 64;
const GAP_MAX: u8 = 64;

/// Why a surface cannot be shown.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Invalid(pub &'static str);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Kind {
    Stack,
    Row,
    Heading,
    Text,
    Badge,
    Metric,
    Progress,
    Button,
    TextInput,
    NumberInput,
    Select,
    Toggle,
    TaskList,
    TaskRef,
    Divider,
    EmptyState,
    ErrorState,
}

/// One node, ready to draw. Its position in the list is the node's index in the surface.
#[derive(Clone, Debug, PartialEq)]
pub struct Row {
    pub kind: Kind,
    /// Rows drawn inside a stack or row, in declared order. Empty for every other kind.
    pub children: Vec<usize>,
    /// The words on the node: its text, or its label.
    pub text: String,
    /// A metric's value, or what an input currently holds.
    pub value: String,
    pub tone: UiTone,
    pub size: UiSize,
    pub gap: u8,
    pub align: UiAlign,
    pub progress: u16,
    pub maximum: u16,
    pub checked: bool,
    /// A select's choices, or a task list's ids.
    pub options: Vec<String>,
    /// The choice a select shows.
    pub selected: usize,
}

/// What the user did to an input.
pub enum Edit<'a> {
    Typed(&'a str),
    Toggled(bool),
    Chose(usize),
}

struct Field {
    action_id: String,
    initial: ScalarValue,
    /// A select only submits one of its own options.
    options: Option<Vec<ScalarNamedValue>>,
}

/// A validated surface with the values entered into it.
pub struct SurfaceForm {
    surface: Surface,
    children: Vec<Vec<usize>>,
    fields: Vec<Field>,
    edits: HashMap<String, ScalarValue>,
}

impl SurfaceForm {
    /// Accepts the surface exactly as the server returned it, or says why it cannot be shown.
    pub fn new(raw: serde_json::Value) -> Result<Self, Invalid> {
        // The host forwards guest output without these checks, so the view is where they hold.
        let units = serde_json::to_string(&raw).map_or(usize::MAX, |text| utf16_len(&text));
        if units > SURFACE_UNITS_MAX {
            return Err(Invalid("surface exceeds byte bound"));
        }
        let surface = Surface::deserialize(raw).map_err(|_| Invalid("invalid surface"))?;
        let children = validate(&surface)?;
        let fields = fields(&surface, &children);
        Ok(Self {
            surface,
            children,
            fields,
            edits: HashMap::new(),
        })
    }

    /// Carries entered values into a fresh render of the same form: the same surface with the same
    /// inputs holding the same kinds of value, as the web renderer does.
    /// Says whether it was the same form.
    pub fn keep_edits_from(&mut self, previous: Self) -> bool {
        let shape = |form: &Self| {
            form.fields
                .iter()
                .map(|field| {
                    (
                        field.action_id.clone(),
                        std::mem::discriminant(&field.initial),
                    )
                })
                .collect::<Vec<_>>()
        };
        let same = self.surface.surface_id == previous.surface.surface_id
            && shape(self) == shape(&previous);
        if same {
            self.edits = previous.edits;
        }
        same
    }

    pub fn root(&self) -> usize {
        usize::from(self.surface.root_index)
    }

    pub fn rows(&self) -> Vec<Row> {
        (0..self.surface.nodes.len())
            .map(|index| self.row(index))
            .collect()
    }

    pub fn row(&self, index: usize) -> Row {
        let mut row = Row {
            kind: Kind::Divider,
            children: Vec::new(),
            text: String::new(),
            value: String::new(),
            tone: UiTone::Neutral,
            size: UiSize::Medium,
            gap: 0,
            align: UiAlign::Start,
            progress: 0,
            maximum: 0,
            checked: false,
            options: Vec::new(),
            selected: 0,
        };
        let words = |row: &mut Row, kind, props: &TextProps| {
            row.kind = kind;
            row.text.clone_from(&props.text);
            row.tone = props.tone;
            row.size = props.size;
        };
        match &self.surface.nodes[index].content {
            UiContent::Stack(layout) | UiContent::Row(layout) => {
                let is_row = matches!(self.surface.nodes[index].content, UiContent::Row(_));
                row.kind = if is_row { Kind::Row } else { Kind::Stack };
                row.children.clone_from(&self.children[index]);
                row.gap = layout.gap;
                row.align = layout.align;
            }
            UiContent::Heading(props) => words(&mut row, Kind::Heading, props),
            UiContent::Text(props) => words(&mut row, Kind::Text, props),
            UiContent::Badge(props) => words(&mut row, Kind::Badge, props),
            UiContent::EmptyState(props) => words(&mut row, Kind::EmptyState, props),
            UiContent::ErrorState(props) => words(&mut row, Kind::ErrorState, props),
            UiContent::Metric(props) => {
                row.kind = Kind::Metric;
                row.text.clone_from(&props.label);
                row.value.clone_from(&props.value);
                row.tone = props.tone;
            }
            UiContent::Progress(props) => {
                row.kind = Kind::Progress;
                row.text.clone_from(&props.label);
                row.progress = props.value;
                row.maximum = props.maximum;
            }
            UiContent::Button(props) => {
                row.kind = Kind::Button;
                row.text.clone_from(&props.label);
                row.tone = props.tone;
            }
            UiContent::TextInput(props) => {
                row.kind = Kind::TextInput;
                row.text.clone_from(&props.label);
                row.value = display(self.current(props));
            }
            UiContent::NumberInput(props) => {
                row.kind = Kind::NumberInput;
                row.text.clone_from(&props.label);
                row.value = match self.current(props) {
                    ScalarValue::IntegerValue(number) => number.to_string(),
                    other => number_text(&display(other)),
                };
            }
            UiContent::Select(props) => {
                row.kind = Kind::Select;
                row.text.clone_from(&props.label);
                row.options = props
                    .options
                    .iter()
                    .map(|option| option.name.clone())
                    .collect();
                let shown = display(self.current(props));
                // Like a web select, an unmatched value shows the first choice without adopting it.
                row.selected = props
                    .options
                    .iter()
                    .position(|option| display(&option.value) == shown)
                    .unwrap_or(0);
            }
            UiContent::Toggle(props) => {
                row.kind = Kind::Toggle;
                row.text.clone_from(&props.label);
                row.checked = matches!(self.current(props), ScalarValue::BooleanValue(true));
            }
            UiContent::TaskList(props) => {
                row.kind = Kind::TaskList;
                row.options.clone_from(&props.task_ids);
            }
            UiContent::TaskRef(id) => {
                row.kind = Kind::TaskRef;
                row.text.clone_from(id);
            }
            UiContent::Divider(()) => {}
        }
        row
    }

    /// Records an edit and returns every row that shows the edited value.
    pub fn edit(&mut self, index: usize, edit: Edit<'_>) -> Vec<usize> {
        let Some(node) = self.surface.nodes.get(index) else {
            return Vec::new();
        };
        let (props, value) = match (&node.content, edit) {
            (UiContent::TextInput(props), Edit::Typed(text)) => {
                (props, ScalarValue::StringValue(text.to_owned()))
            }
            (UiContent::NumberInput(props), Edit::Typed(text)) => {
                (props, ScalarValue::IntegerValue(integer(text)))
            }
            (UiContent::Toggle(props), Edit::Toggled(on)) => (props, ScalarValue::BooleanValue(on)),
            (UiContent::Select(props), Edit::Chose(choice)) => {
                // Choices are told apart by their shown value, so equal ones resolve to the first.
                let Some(chosen) = props
                    .options
                    .get(choice)
                    .map(|option| display(&option.value))
                else {
                    return Vec::new();
                };
                let Some(first) = props
                    .options
                    .iter()
                    .find(|option| display(&option.value) == chosen)
                else {
                    return Vec::new();
                };
                (props, first.value.clone())
            }
            _ => return Vec::new(),
        };
        let action_id = props.action_id.clone();
        self.edits.insert(action_id.clone(), value);
        (0..self.surface.nodes.len())
            .filter(|&other| {
                input(&self.surface.nodes[other]).is_some_and(|props| props.action_id == action_id)
            })
            .collect()
    }

    /// The action a button fires, with every input's value, or `None` for any other row.
    pub fn action(&self, index: usize) -> Option<(&str, Vec<ScalarNamedValue>)> {
        let UiContent::Button(button) = &self.surface.nodes.get(index)?.content else {
            return None;
        };
        let values = self
            .fields
            .iter()
            .map(|field| ScalarNamedValue {
                name: field.action_id.clone(),
                value: self.value(field).clone(),
            })
            .collect();
        Some((&button.action_id, values))
    }

    fn current<'a>(&'a self, props: &'a InputProps) -> &'a ScalarValue {
        self.fields
            .iter()
            .find(|field| field.action_id == props.action_id)
            .map_or(&props.value, |field| self.value(field))
    }

    fn value<'a>(&'a self, field: &'a Field) -> &'a ScalarValue {
        match (self.edits.get(&field.action_id), &field.options) {
            (Some(edit), None) => edit,
            (Some(edit), Some(options)) if options.iter().any(|option| option.value == *edit) => {
                edit
            }
            _ => &field.initial,
        }
    }
}

fn input(node: &UiNode) -> Option<&InputProps> {
    match &node.content {
        UiContent::TextInput(props)
        | UiContent::NumberInput(props)
        | UiContent::Select(props)
        | UiContent::Toggle(props) => Some(props),
        _ => None,
    }
}

/// The inputs a button submits: those reachable from the root, one per action id, in node order.
/// A later input with the same id replaces the earlier one's starting value but keeps its place.
fn fields(surface: &Surface, children: &[Vec<usize>]) -> Vec<Field> {
    let root = usize::from(surface.root_index);
    let mut reached = vec![false; surface.nodes.len()];
    reached[root] = true;
    let mut fields: Vec<Field> = Vec::new();
    // Parents come before their children, so one pass in node order finds every reachable node.
    for (index, node) in surface.nodes.iter().enumerate().skip(root) {
        if !reached[index] {
            continue;
        }
        children[index]
            .iter()
            .for_each(|&child| reached[child] = true);
        let Some(props) = input(node) else { continue };
        let field = Field {
            action_id: props.action_id.clone(),
            initial: props.value.clone(),
            options: matches!(node.content, UiContent::Select(_)).then(|| props.options.clone()),
        };
        match fields
            .iter_mut()
            .find(|known| known.action_id == field.action_id)
        {
            Some(known) => *known = field,
            None => fields.push(field),
        }
    }
    fields
}

/// Checks the surface against the contract and returns each container's children.
fn validate(surface: &Surface) -> Result<Vec<Vec<usize>>, Invalid> {
    let nodes = &surface.nodes;
    text(&surface.surface_id)?;
    if nodes.is_empty() || nodes.len() > NODES_MAX {
        return Err(Invalid("ui nodes out of bound"));
    }
    let root = usize::from(surface.root_index);
    if root >= nodes.len() {
        return Err(Invalid("ui root-index out of range"));
    }
    let mut ids = HashSet::with_capacity(nodes.len());
    let mut depths = vec![1_usize; nodes.len()];
    let mut children = vec![Vec::new(); nodes.len()];
    for (index, node) in nodes.iter().enumerate() {
        text(&node.id)?;
        if !ids.insert(node.id.as_str()) {
            return Err(Invalid("duplicate ui node id"));
        }
        content(&node.content)?;
        match node.parent_index.map(usize::from) {
            None if index == root => {}
            None => return Err(Invalid("non-root ui node missing parent")),
            Some(_) if index == root => return Err(Invalid("ui root must not have a parent")),
            // A parent always comes first, which rules out cycles and keeps the depth walk one pass.
            Some(parent) if parent >= index => {
                return Err(Invalid("ui parent-index must be less than own index"));
            }
            Some(parent) => {
                depths[index] = depths[parent] + 1;
                if depths[index] > DEPTH_MAX {
                    return Err(Invalid("ui depth exceeds bound"));
                }
                // Only stacks and rows draw what is inside them.
                if matches!(
                    nodes[parent].content,
                    UiContent::Stack(_) | UiContent::Row(_)
                ) {
                    children[parent].push(index);
                }
            }
        }
    }
    Ok(children)
}

fn content(content: &UiContent) -> Result<(), Invalid> {
    match content {
        UiContent::Stack(layout) | UiContent::Row(layout) => {
            if layout.gap > GAP_MAX {
                return Err(Invalid("ui gap out of range"));
            }
        }
        UiContent::Heading(props)
        | UiContent::Text(props)
        | UiContent::Badge(props)
        | UiContent::EmptyState(props)
        | UiContent::ErrorState(props) => text(&props.text)?,
        UiContent::Metric(props) => {
            text(&props.label)?;
            text(&props.value)?;
        }
        UiContent::Progress(props) => {
            text(&props.label)?;
            if props.maximum == 0 || props.value > props.maximum {
                return Err(Invalid("progress out of range"));
            }
        }
        UiContent::Button(props) => {
            text(&props.label)?;
            text(&props.action_id)?;
            props.icon.as_deref().map_or(Ok(()), text)?;
        }
        UiContent::TextInput(props)
        | UiContent::NumberInput(props)
        | UiContent::Select(props)
        | UiContent::Toggle(props) => {
            text(&props.label)?;
            text(&props.action_id)?;
            scalar(&props.value)?;
            if props.options.len() > OPTIONS_MAX {
                return Err(Invalid("too many input options"));
            }
            for option in &props.options {
                text(&option.name)?;
                scalar(&option.value)?;
            }
        }
        UiContent::TaskList(props) => {
            if props.task_ids.len() > TASK_IDS_MAX {
                return Err(Invalid("too many task ids"));
            }
            props.task_ids.iter().try_for_each(|id| text(id))?;
        }
        UiContent::TaskRef(id) => text(id)?,
        UiContent::Divider(()) => {}
    }
    Ok(())
}

fn scalar(value: &ScalarValue) -> Result<(), Invalid> {
    match value {
        ScalarValue::IntegerValue(_) | ScalarValue::BooleanValue(_) => Ok(()),
        ScalarValue::StringValue(value)
        | ScalarValue::DateValue(value)
        | ScalarValue::TimestampValue(value)
        | ScalarValue::TaskId(value)
        | ScalarValue::ProjectId(value)
        | ScalarValue::TagId(value)
        | ScalarValue::PluginId(value)
        | ScalarValue::OptionId(value) => text(value),
    }
}

fn text(value: &str) -> Result<(), Invalid> {
    if utf16_len(value) > TEXT_MAX {
        return Err(Invalid("text exceeds bound"));
    }
    if value
        .chars()
        .any(|c| c < ' ' && !matches!(c, '\t' | '\n' | '\r'))
    {
        return Err(Invalid("text contains control characters"));
    }
    Ok(())
}

/// The web renderer measures in UTF-16 units; counting the same way keeps both shells agreeing.
fn utf16_len(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}

fn display(value: &ScalarValue) -> String {
    match value {
        ScalarValue::BooleanValue(on) => on.to_string(),
        ScalarValue::IntegerValue(number) => number.to_string(),
        ScalarValue::StringValue(value)
        | ScalarValue::DateValue(value)
        | ScalarValue::TimestampValue(value)
        | ScalarValue::TaskId(value)
        | ScalarValue::ProjectId(value)
        | ScalarValue::TagId(value)
        | ScalarValue::PluginId(value)
        | ScalarValue::OptionId(value) => value.clone(),
    }
}

fn number(text: &str) -> f64 {
    let text = text.trim();
    if text.is_empty() {
        return 0.0;
    }
    text.parse::<f64>()
        .ok()
        .filter(|number| number.is_finite())
        .unwrap_or(0.0)
}

/// What a number field shows for a value that is not an integer: the number it reads as, else 0.
fn number_text(text: &str) -> String {
    number(text).to_string()
}

/// What a number field submits: the whole part of what was typed, else 0.
fn integer(text: &str) -> i64 {
    // The cast saturates at the ends of the range and truncates toward zero.
    number(text) as i64
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn node(id: &str, parent: Option<usize>, tag: &str, val: Value) -> Value {
        json!({"id": id, "parent-index": parent, "content": {"tag": tag, "val": val}})
    }

    fn layout() -> Value {
        json!({"gap": 2, "align": "start"})
    }

    fn words(text: &str) -> Value {
        json!({"text": text, "tone": "neutral", "size": "medium"})
    }

    fn field(label: &str, action: &str, value: Value, options: Value) -> Value {
        json!({"label": label, "action-id": action, "value": value, "options": options})
    }

    fn surface(nodes: Vec<Value>) -> Value {
        json!({"surface-id": "form", "root-index": 0, "nodes": nodes})
    }

    fn chain(depth: usize) -> Value {
        let mut nodes = vec![node("n0", None, "stack", layout())];
        for index in 1..depth {
            let last = index + 1 == depth;
            let (tag, val) = if last {
                ("text", words("deepest"))
            } else {
                ("row", layout())
            };
            nodes.push(node(&format!("n{index}"), Some(index - 1), tag, val));
        }
        surface(nodes)
    }

    fn reason(raw: Value) -> &'static str {
        SurfaceForm::new(raw)
            .err()
            .map_or("accepted", |invalid| invalid.0)
    }

    #[test]
    fn children_follow_declared_order_and_only_containers_have_any() {
        let form = SurfaceForm::new(surface(vec![
            node("root", None, "stack", layout()),
            node("first", Some(0), "text", words("one")),
            node("row", Some(0), "row", layout()),
            node("inner", Some(2), "badge", words("two")),
            node("last", Some(0), "divider", Value::Null),
            node("orphan", Some(1), "text", words("under a text node")),
        ]))
        .unwrap();
        let rows = form.rows();
        assert_eq!(rows[0].children, [1, 2, 4]);
        assert_eq!(rows[2].children, [3]);
        assert!(rows[1].children.is_empty(), "text draws nothing inside it");
        assert_eq!((rows[3].kind, rows[3].text.as_str()), (Kind::Badge, "two"));
    }

    #[test]
    fn the_deepest_allowed_surface_is_accepted_and_one_deeper_is_refused() {
        let form = SurfaceForm::new(chain(DEPTH_MAX)).unwrap();
        let rows = form.rows();
        let mut index = form.root();
        for _ in 1..DEPTH_MAX {
            index = rows[index].children[0];
        }
        assert_eq!(rows[index].text, "deepest");
        assert_eq!(reason(chain(DEPTH_MAX + 1)), "ui depth exceeds bound");
    }

    #[test]
    fn surfaces_outside_the_contract_are_refused() {
        let root = || node("root", None, "stack", layout());
        assert_eq!(reason(surface(Vec::new())), "ui nodes out of bound");
        let crowd =
            (0..NODES_MAX).map(|index| node(&format!("t{index}"), Some(0), "divider", Value::Null));
        assert_eq!(
            reason(surface(std::iter::once(root()).chain(crowd).collect())),
            "ui nodes out of bound"
        );
        assert_eq!(
            reason(surface(vec![
                root(),
                node("root", Some(0), "divider", Value::Null)
            ])),
            "duplicate ui node id"
        );
        assert_eq!(
            reason(surface(vec![
                root(),
                node("stray", None, "divider", Value::Null)
            ])),
            "non-root ui node missing parent"
        );
        assert_eq!(
            reason(surface(vec![
                root(),
                node("loop", Some(1), "divider", Value::Null)
            ])),
            "ui parent-index must be less than own index"
        );
        assert_eq!(
            reason(surface(vec![node(
                "root",
                None,
                "row",
                json!({"gap": 65, "align": "start"})
            )])),
            "ui gap out of range"
        );
        for progress in [
            json!({"label": "", "value": 3, "maximum": 2}),
            json!({"label": "", "value": 0, "maximum": 0}),
        ] {
            assert_eq!(
                reason(surface(vec![
                    root(),
                    node("bar", Some(0), "progress", progress)
                ])),
                "progress out of range"
            );
        }
        assert_eq!(
            reason(surface(vec![
                root(),
                node("bell", Some(0), "text", words("ding\u{7}"))
            ])),
            "text contains control characters"
        );
        assert_eq!(
            reason(surface(vec![
                root(),
                node("new", Some(0), "carousel", Value::Null)
            ])),
            "invalid surface"
        );
        let long = "x".repeat(TEXT_MAX);
        let heavy = (0..17).map(|index| node(&format!("t{index}"), Some(0), "text", words(&long)));
        assert_eq!(
            reason(surface(std::iter::once(root()).chain(heavy).collect())),
            "surface exceeds byte bound"
        );
    }

    fn form() -> SurfaceForm {
        let choices = json!([
            {"name": "Low", "value": {"tag": "option-id", "val": "low"}},
            {"name": "High", "value": {"tag": "option-id", "val": "high"}},
        ]);
        SurfaceForm::new(surface(vec![
            node("root", None, "stack", layout()),
            node(
                "title",
                Some(0),
                "text-input",
                field(
                    "Title",
                    "title",
                    json!({"tag": "string-value", "val": "Draft"}),
                    json!([]),
                ),
            ),
            node(
                "count",
                Some(0),
                "number-input",
                field(
                    "Count",
                    "count",
                    json!({"tag": "integer-value", "val": 3}),
                    json!([]),
                ),
            ),
            node(
                "level",
                Some(0),
                "select",
                field(
                    "Level",
                    "level",
                    json!({"tag": "option-id", "val": "low"}),
                    choices,
                ),
            ),
            node(
                "done",
                Some(0),
                "toggle",
                field(
                    "Done",
                    "done",
                    json!({"tag": "boolean-value", "val": false}),
                    json!([]),
                ),
            ),
            node(
                "echo",
                Some(0),
                "toggle",
                field(
                    "Done again",
                    "done",
                    json!({"tag": "boolean-value", "val": false}),
                    json!([]),
                ),
            ),
            node(
                "save",
                Some(0),
                "button",
                json!({"label": "Save", "action-id": "save", "tone": "accent", "icon": null}),
            ),
        ]))
        .unwrap()
    }

    fn submitted(form: &SurfaceForm) -> Value {
        let (action, values) = form.action(6).unwrap();
        assert_eq!(action, "save");
        serde_json::to_value(values).unwrap()
    }

    #[test]
    fn a_button_submits_every_input_once_starting_from_the_declared_values() {
        let form = form();
        assert!(form.action(1).is_none(), "only buttons fire actions");
        assert_eq!(
            submitted(&form),
            json!([
                {"name": "title", "value": {"tag": "string-value", "val": "Draft"}},
                {"name": "count", "value": {"tag": "integer-value", "val": 3}},
                {"name": "level", "value": {"tag": "option-id", "val": "low"}},
                {"name": "done", "value": {"tag": "boolean-value", "val": false}},
            ])
        );
    }

    #[test]
    fn edits_reach_the_rows_and_the_submitted_values() {
        let mut form = form();
        assert_eq!(form.edit(1, Edit::Typed("Ship it")), [1]);
        assert_eq!(form.edit(2, Edit::Typed(" 41.9 ")), [2]);
        assert_eq!(form.edit(3, Edit::Chose(1)), [3]);
        assert_eq!(
            form.edit(4, Edit::Toggled(true)),
            [4, 5],
            "inputs sharing an action share a value"
        );
        let rows = form.rows();
        assert_eq!(rows[1].value, "Ship it");
        assert_eq!(rows[2].value, "41");
        assert_eq!(
            (rows[3].selected, rows[3].options.as_slice()),
            (1, ["Low".to_owned(), "High".to_owned()].as_slice())
        );
        assert!(rows[4].checked && rows[5].checked);
        assert_eq!(
            submitted(&form),
            json!([
                {"name": "title", "value": {"tag": "string-value", "val": "Ship it"}},
                {"name": "count", "value": {"tag": "integer-value", "val": 41}},
                {"name": "level", "value": {"tag": "option-id", "val": "high"}},
                {"name": "done", "value": {"tag": "boolean-value", "val": true}},
            ])
        );
    }

    #[test]
    fn edits_that_do_not_fit_the_input_change_nothing() {
        let mut form = form();
        assert!(form.edit(3, Edit::Chose(9)).is_empty());
        assert!(form.edit(1, Edit::Toggled(true)).is_empty());
        assert!(form.edit(6, Edit::Typed("on a button")).is_empty());
        form.edit(2, Edit::Typed("many"));
        assert_eq!(
            form.row(2).value,
            "0",
            "text that is not a number counts as zero"
        );
        assert_eq!(submitted(&form)[1]["value"]["val"], 0);
    }

    #[test]
    fn entered_values_survive_a_fresh_render_of_the_same_form_only() {
        let mut first = form();
        first.edit(1, Edit::Typed("Kept"));
        let mut again = form();
        again.keep_edits_from(first);
        assert_eq!(again.row(1).value, "Kept");

        let mut other = SurfaceForm::new(surface(vec![
            node("root", None, "stack", layout()),
            node(
                "title",
                Some(0),
                "text-input",
                field(
                    "Title",
                    "title",
                    json!({"tag": "integer-value", "val": 1}),
                    json!([]),
                ),
            ),
        ]))
        .unwrap();
        other.keep_edits_from(again);
        assert_eq!(
            other.row(1).value,
            "1",
            "a different form starts from its own values"
        );
    }
}
