//! Typed application settings aggregate and patch validation.
//!
//! Settings are the sole authority for appearance, temporal defaults, feature
//! visibility, planning capacity, notifications, and custom keyboard shortcuts.
//! Storage persists one JSON blob; this module owns shape and validation only.

use serde::{Deserialize, Serialize};

use crate::ai::{AiSettings, VoiceSettings};
use crate::{
    EstimatedMinutes, HexColor, NudgeRuleKind, NudgeRuleSettings, Priority, ReminderChannel,
    ReminderChannelSet, TaskViewPreset, ValidationError, WeekStart, WorkHours,
};

/// Daily planning capacity bounds accepted by settings (minutes).
pub const MIN_CAPACITY_MINUTES: u32 = 60;
pub const MAX_CAPACITY_MINUTES: u32 = 1440;

pub(super) fn validate_capacity_minutes(minutes: u32) -> Result<(), ValidationError> {
    if !(MIN_CAPACITY_MINUTES..=MAX_CAPACITY_MINUTES).contains(&minutes) {
        return Err(ValidationError::OutOfRange {
            field: "capacity_minutes",
            min: i64::from(MIN_CAPACITY_MINUTES),
            max: i64::from(MAX_CAPACITY_MINUTES),
        });
    }
    Ok(())
}

/// Browser chords that must never be claimed by the application.
pub const RESERVED_BROWSER_CHORDS: &[&str] = &[
    "cmd+t",
    "cmd+w",
    "cmd+n",
    "cmd+d",
    "cmd+l",
    "cmd+r",
    "cmd+shift+r",
    "cmd+shift+t",
    "cmd+shift+n",
    "f5",
    "f11",
    "f12",
];

/// Commands currently owned by `AppLayout` and therefore safe to persist.
pub const KEYBOARD_SHORTCUT_ACTIONS: &[&str] = &[
    "quick-add",
    "search",
    "command-palette",
    "new-project",
    "undo",
    "redo",
    "today",
    "inbox",
    "upcoming",
    "someday",
    "completed",
    "cancelled",
    "filters",
    "focus-mode",
    "plan-my-day",
    "end-of-day",
    "weekly-review",
    "toggle-theme",
    "next-task",
    "previous-task",
];

// ── Appearance ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Theme {
    System,
    Light,
    Dark,
    Nord,
}

impl Theme {
    pub fn parse(value: &str) -> Result<Self, ValidationError> {
        match value {
            "system" => Ok(Self::System),
            "light" => Ok(Self::Light),
            "dark" => Ok(Self::Dark),
            "nord" => Ok(Self::Nord),
            _ => Err(ValidationError::InvalidFormat {
                field: "theme",
                expected: "system|light|dark|nord",
            }),
        }
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::Light => "light",
            Self::Dark => "dark",
            Self::Nord => "nord",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Density {
    Compact,
    Default,
    Comfortable,
}

impl Density {
    pub fn parse(value: &str) -> Result<Self, ValidationError> {
        match value {
            "compact" => Ok(Self::Compact),
            "default" => Ok(Self::Default),
            "comfortable" => Ok(Self::Comfortable),
            _ => Err(ValidationError::InvalidFormat {
                field: "density",
                expected: "compact|default|comfortable",
            }),
        }
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Compact => "compact",
            Self::Default => "default",
            Self::Comfortable => "comfortable",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FontSize {
    Small,
    Medium,
    Large,
}

impl FontSize {
    pub fn parse(value: &str) -> Result<Self, ValidationError> {
        match value {
            "small" => Ok(Self::Small),
            "medium" => Ok(Self::Medium),
            "large" => Ok(Self::Large),
            _ => Err(ValidationError::InvalidFormat {
                field: "font_size",
                expected: "small|medium|large",
            }),
        }
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Small => "small",
            Self::Medium => "medium",
            Self::Large => "large",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FontFamily {
    Outfit,
    Inter,
    System,
}

impl FontFamily {
    pub fn parse(value: &str) -> Result<Self, ValidationError> {
        match value {
            "outfit" => Ok(Self::Outfit),
            "inter" => Ok(Self::Inter),
            "system" => Ok(Self::System),
            _ => Err(ValidationError::InvalidFormat {
                field: "font_family",
                expected: "outfit|inter|system",
            }),
        }
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Outfit => "outfit",
            Self::Inter => "inter",
            Self::System => "system",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AppearanceSettings {
    pub theme: Theme,
    pub accent: HexColor,
    pub density: Density,
    pub font_size: FontSize,
    pub font_family: FontFamily,
    pub reduced_motion: bool,
}

impl AppearanceSettings {
    #[must_use]
    pub fn default_settings() -> Self {
        Self {
            // Phase 3-preserving defaults. System/Default remain selectable options.
            theme: Theme::Light,
            accent: HexColor::new("#3b82f6").expect("default accent is valid"),
            density: Density::Comfortable,
            font_size: FontSize::Medium,
            font_family: FontFamily::Outfit,
            reduced_motion: false,
        }
    }

    pub fn validate(&self) -> Result<(), ValidationError> {
        // `HexColor` uses transparent serde for transport reuse, so validate the
        // inner value again after deserialization instead of trusting construction.
        HexColor::new(self.accent.as_str()).map_err(|_| ValidationError::InvalidFormat {
            field: "accent",
            expected: "#RRGGBB",
        })?;
        let _ = self.theme.as_str();
        let _ = self.density.as_str();
        let _ = self.font_size.as_str();
        let _ = self.font_family.as_str();
        Ok(())
    }
}

// ── Date & time ─────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CalendarDefault {
    Day,
    Week,
    Month,
}

impl CalendarDefault {
    pub fn parse(value: &str) -> Result<Self, ValidationError> {
        match value {
            "day" => Ok(Self::Day),
            "week" => Ok(Self::Week),
            "month" => Ok(Self::Month),
            _ => Err(ValidationError::InvalidFormat {
                field: "calendar_default",
                expected: "day|week|month",
            }),
        }
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Day => "day",
            Self::Week => "week",
            Self::Month => "month",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DateFormat {
    Relative,
    Short,
    Long,
    Iso,
}

impl DateFormat {
    pub fn parse(value: &str) -> Result<Self, ValidationError> {
        match value {
            "relative" => Ok(Self::Relative),
            "short" => Ok(Self::Short),
            "long" => Ok(Self::Long),
            "iso" => Ok(Self::Iso),
            _ => Err(ValidationError::InvalidFormat {
                field: "date_format",
                expected: "relative|short|long|iso",
            }),
        }
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Relative => "relative",
            Self::Short => "short",
            Self::Long => "long",
            Self::Iso => "iso",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimeFormat {
    H24,
    H12,
}

impl TimeFormat {
    pub fn parse(value: &str) -> Result<Self, ValidationError> {
        match value {
            "h24" => Ok(Self::H24),
            "h12" => Ok(Self::H12),
            _ => Err(ValidationError::InvalidFormat {
                field: "time_format",
                expected: "h24|h12",
            }),
        }
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::H24 => "h24",
            Self::H12 => "h12",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DateTimeSettings {
    pub week_start: WeekStart,
    pub calendar_default: CalendarDefault,
    pub date_format: DateFormat,
    pub time_format: TimeFormat,
}

impl DateTimeSettings {
    /// Default temporal display preferences.
    ///
    /// Civil-date authority remains the server-local/system zone; it is not a
    /// persisted user setting.
    #[must_use]
    pub fn default_settings() -> Self {
        Self {
            week_start: WeekStart::Sunday,
            calendar_default: CalendarDefault::Week,
            // Short replaces removed locale semantics; Relative/H12 remain selectable.
            date_format: DateFormat::Short,
            time_format: TimeFormat::H24,
        }
    }

    pub fn validate(&self) -> Result<(), ValidationError> {
        let _ = self.week_start;
        let _ = self.calendar_default.as_str();
        let _ = self.date_format.as_str();
        let _ = self.time_format.as_str();
        Ok(())
    }
}

// ── Task defaults ───────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TaskDefaults {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_priority: Option<Priority>,
    pub default_view: TaskViewPreset,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_estimated_minutes: Option<EstimatedMinutes>,
    pub confirm_before_delete: bool,
}

impl TaskDefaults {
    #[must_use]
    pub fn default_settings() -> Self {
        Self {
            default_priority: None,
            default_view: TaskViewPreset::Today,
            default_estimated_minutes: None,
            confirm_before_delete: true,
        }
    }

    pub fn validate(&self) -> Result<(), ValidationError> {
        Ok(())
    }
}

// ── Keyboard ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct KeyboardShortcut {
    /// Stable hyphenated `AppLayout` command id.
    pub action: String,
    /// Platform-independent canonical chord (`cmd+k`, `g t`, …).
    pub chord: String,
}

impl KeyboardShortcut {
    pub fn new(
        action: impl Into<String>,
        chord: impl Into<String>,
    ) -> Result<Self, ValidationError> {
        let action = canonicalize_shortcut_action(&action.into())?;
        let chord = canonicalize_chord(&chord.into())?;
        let shortcut = Self { action, chord };
        shortcut.validate()?;
        Ok(shortcut)
    }

    pub fn validate(&self) -> Result<(), ValidationError> {
        let action = canonicalize_shortcut_action(&self.action)?;
        if action != self.action {
            return Err(ValidationError::InvalidFormat {
                field: "keyboard_shortcut.action",
                expected: "a canonical supported action id",
            });
        }
        let chord = canonicalize_chord(&self.chord)?;
        if chord != self.chord {
            return Err(ValidationError::InvalidFormat {
                field: "keyboard_shortcut.chord",
                expected: "a canonical shortcut chord",
            });
        }
        if is_reserved_browser_chord(&chord) {
            return Err(ValidationError::Invalid {
                field: "keyboard_shortcut.chord",
                reason: "chord is reserved by the browser",
            });
        }
        Ok(())
    }
}

fn canonicalize_shortcut_action(action: &str) -> Result<String, ValidationError> {
    let mut canonical = String::new();
    let mut separator = false;
    for character in action.trim().chars() {
        if character == '_' || character == '-' || character.is_ascii_whitespace() {
            separator = !canonical.is_empty();
            continue;
        }
        if !character.is_ascii_alphanumeric() {
            return Err(ValidationError::InvalidFormat {
                field: "keyboard_shortcut.action",
                expected: "a supported action id",
            });
        }
        if separator {
            canonical.push('-');
            separator = false;
        }
        canonical.push(character.to_ascii_lowercase());
    }
    if canonical.is_empty() {
        return Err(ValidationError::Empty {
            field: "keyboard_shortcut.action",
        });
    }
    if !KEYBOARD_SHORTCUT_ACTIONS.contains(&canonical.as_str()) {
        return Err(ValidationError::Invalid {
            field: "keyboard_shortcut.action",
            reason: "action is not supported",
        });
    }
    Ok(canonical)
}

fn canonicalize_chord(chord: &str) -> Result<String, ValidationError> {
    let compact = chord.trim().replace(" +", "+").replace("+ ", "+");
    let strokes: Vec<_> = compact.split_ascii_whitespace().collect();
    if strokes.is_empty() {
        return Err(ValidationError::Empty {
            field: "keyboard_shortcut.chord",
        });
    }
    if strokes.len() > 2 {
        return Err(malformed_chord());
    }
    strokes
        .into_iter()
        .map(canonicalize_stroke)
        .collect::<Result<Vec<_>, _>>()
        .map(|strokes| strokes.join(" "))
}

fn canonicalize_stroke(stroke: &str) -> Result<String, ValidationError> {
    let parts: Vec<_> = stroke.split('+').collect();
    if parts.is_empty() || parts.iter().any(|part| part.is_empty()) {
        return Err(malformed_chord());
    }

    let mut cmd = false;
    let mut shift = false;
    let mut key: Option<String> = None;
    for part in parts {
        let part = part.to_ascii_lowercase();
        match part.as_str() {
            "cmd" | "command" | "control" | "ctrl" | "ctl" | "meta" | "super" | "win" => {
                if cmd {
                    return Err(malformed_chord());
                }
                cmd = true;
            }
            "shift" => {
                if shift {
                    return Err(malformed_chord());
                }
                shift = true;
            }
            "alt" | "option" => return Err(malformed_chord()),
            value if is_valid_shortcut_key(value) && key.is_none() => key = Some(value.to_owned()),
            _ => return Err(malformed_chord()),
        }
    }
    let key = key.ok_or_else(malformed_chord)?;
    let mut canonical = Vec::with_capacity(3);
    if cmd {
        canonical.push("cmd".to_owned());
    }
    if shift {
        canonical.push("shift".to_owned());
    }
    canonical.push(key);
    Ok(canonical.join("+"))
}

fn is_valid_shortcut_key(value: &str) -> bool {
    (value.len() == 1 && value.as_bytes()[0].is_ascii_alphanumeric())
        || matches!(
            value,
            "space"
                | "enter"
                | "escape"
                | "tab"
                | "arrowup"
                | "arrowdown"
                | "arrowleft"
                | "arrowright"
                | "home"
                | "end"
                | "pageup"
                | "pagedown"
                | "delete"
                | "backspace"
                | "f1"
                | "f2"
                | "f3"
                | "f4"
                | "f5"
                | "f6"
                | "f7"
                | "f8"
                | "f9"
                | "f10"
                | "f11"
                | "f12"
        )
}

fn malformed_chord() -> ValidationError {
    ValidationError::InvalidFormat {
        field: "keyboard_shortcut.chord",
        expected: "cmd/shift modifiers plus a key, or a two-key chord",
    }
}

/// Normalize supported aliases to the persisted platform-independent spelling.
#[must_use]
pub fn normalize_chord(chord: &str) -> String {
    canonicalize_chord(chord).unwrap_or_default()
}

#[must_use]
pub fn is_reserved_browser_chord(chord: &str) -> bool {
    let normalized = normalize_chord(chord);
    !normalized.is_empty() && RESERVED_BROWSER_CHORDS.contains(&normalized.as_str())
}

// ── Notifications ───────────────────────────────────────────────────────────

/// Master sound volume as a whole percent in `0..=100`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct VolumePercent(u8);

impl VolumePercent {
    pub const MIN: u8 = 0;
    pub const MAX: u8 = 100;
    pub const DEFAULT: Self = Self(70);

    pub fn new(value: u8) -> Result<Self, ValidationError> {
        if value > Self::MAX {
            return Err(ValidationError::OutOfRange {
                field: "volume_percent",
                min: i64::from(Self::MIN),
                max: i64::from(Self::MAX),
            });
        }
        Ok(Self(value))
    }

    #[must_use]
    pub const fn get(self) -> u8 {
        self.0
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NotificationSettings {
    pub channels: ReminderChannelSet,
    pub sound_enabled: bool,
    pub volume_percent: VolumePercent,
    pub task_completed_sound: bool,
    pub task_created_sound: bool,
    pub task_deleted_sound: bool,
    pub reminder_sound: bool,
}

impl NotificationSettings {
    pub fn default_settings() -> Result<Self, ValidationError> {
        let channels =
            ReminderChannelSet::new(vec![ReminderChannel::InApp, ReminderChannel::Sound])?;
        Ok(Self {
            channels,
            sound_enabled: true,
            volume_percent: VolumePercent::DEFAULT,
            task_completed_sound: true,
            task_created_sound: true,
            task_deleted_sound: true,
            reminder_sound: true,
        })
    }

    pub fn validate(&self) -> Result<(), ValidationError> {
        if self.channels.as_slice().is_empty() {
            return Err(ValidationError::Empty {
                field: "notification_channels",
            });
        }
        // Transparent serde can admit out-of-range values; re-check construction.
        VolumePercent::new(self.volume_percent.get())?;
        Ok(())
    }
}

// ── Features ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FeatureSettings {
    pub nudges_enabled: bool,
    pub eat_the_frog_enabled: bool,
    pub task_jar_enabled: bool,
    pub focus_mode_enabled: bool,
    pub daily_planning_enabled: bool,
    pub weekly_review_enabled: bool,
}

impl FeatureSettings {
    /// Phase 3 feature visibility defaults.
    #[must_use]
    pub fn default_settings() -> Self {
        Self {
            nudges_enabled: true,
            eat_the_frog_enabled: false,
            task_jar_enabled: false,
            focus_mode_enabled: false,
            daily_planning_enabled: true,
            weekly_review_enabled: true,
        }
    }

    pub fn validate(&self) -> Result<(), ValidationError> {
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkflowSettings {
    pub sections_enabled: bool,
    pub board_enabled: bool,
    pub deadlines_enabled: bool,
    pub duration_enabled: bool,
    pub comments_enabled: bool,
    pub chords_enabled: bool,
    pub filters_enabled: bool,
}

impl WorkflowSettings {
    /// A new profile starts without keyboard chords and saved filters; both stay
    /// one switch away in Settings.
    #[must_use]
    pub fn default_settings() -> Self {
        Self {
            chords_enabled: false,
            filters_enabled: false,
            ..Self::all_enabled()
        }
    }

    /// What settings saved without a workflow section keep: every workflow on.
    fn all_enabled() -> Self {
        Self {
            sections_enabled: true,
            board_enabled: true,
            deadlines_enabled: true,
            duration_enabled: true,
            comments_enabled: true,
            chords_enabled: true,
            filters_enabled: true,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkflowPatch {
    pub sections_enabled: Option<bool>,
    pub board_enabled: Option<bool>,
    pub deadlines_enabled: Option<bool>,
    pub duration_enabled: Option<bool>,
    pub comments_enabled: Option<bool>,
    pub chords_enabled: Option<bool>,
    pub filters_enabled: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TimeblockingSettings {
    pub columns: u8,
    pub grid_interval_minutes: u8,
    pub default_duration_minutes: u8,
}

impl Default for TimeblockingSettings {
    fn default() -> Self {
        Self {
            columns: 1,
            grid_interval_minutes: 15,
            default_duration_minutes: 30,
        }
    }
}

impl TimeblockingSettings {
    fn validate(&self) -> Result<(), ValidationError> {
        if !(1..=7).contains(&self.columns) {
            return Err(ValidationError::OutOfRange {
                field: "columns",
                min: 1,
                max: 7,
            });
        }
        if !matches!(self.grid_interval_minutes, 15 | 30 | 60) {
            return Err(ValidationError::Invalid {
                field: "grid_interval_minutes",
                reason: "expected 15, 30 or 60 minutes",
            });
        }
        if !matches!(self.default_duration_minutes, 15 | 30 | 45 | 60 | 90 | 120) {
            return Err(ValidationError::Invalid {
                field: "default_duration_minutes",
                reason: "unsupported block duration",
            });
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TimeblockingPatch {
    pub columns: Option<u8>,
    pub grid_interval_minutes: Option<u8>,
    pub default_duration_minutes: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FavoriteViewPatch {
    pub view: String,
    pub favorite: bool,
}

const SIDEBAR_VIEWS: &[&str] = &[
    "inbox",
    "today",
    "upcoming",
    "filters-labels",
    "someday",
    "completed",
    "cancelled",
    "dopamine-menu",
    "calendar",
    "matrix",
    "stats",
    "timeblocking",
    "ai-chat",
];

const OPTIONAL_VIEWS: &[&str] = &[
    "calendar",
    "completed",
    "stats",
    "someday",
    "cancelled",
    "matrix",
    "dopamine-menu",
];

/// The optional views a new profile shows. The rest stay available in Settings.
const STARTER_VIEWS: &[&str] = &["calendar", "completed", "stats", "someday"];

fn owned_views(views: &[&str]) -> Vec<String> {
    views.iter().map(|view| (*view).to_owned()).collect()
}

/// What settings saved without a visible-views list keep: every optional view.
fn all_optional_views() -> Vec<String> {
    owned_views(OPTIONAL_VIEWS)
}

fn validate_views(
    views: &[String],
    allowed: &[&str],
    field: &'static str,
) -> Result<(), ValidationError> {
    for (index, view) in views.iter().enumerate() {
        if !allowed.contains(&view.as_str()) {
            return Err(ValidationError::Invalid {
                field,
                reason: "unknown view",
            });
        }
        if views[..index].contains(view) {
            return Err(ValidationError::Duplicate { field });
        }
    }
    Ok(())
}
// ── Planning ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PlanningSettings {
    pub capacity_minutes: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub work_hours: Option<WorkHours>,
    pub nudge_rules: Vec<NudgeRuleSettings>,
}

impl PlanningSettings {
    #[must_use]
    pub fn default_settings() -> Self {
        Self {
            capacity_minutes: 480,
            work_hours: None,
            nudge_rules: default_nudge_rules(),
        }
    }

    pub fn validate(&self) -> Result<(), ValidationError> {
        validate_capacity_minutes(self.capacity_minutes)?;
        if let Some(hours) = self.work_hours {
            // Re-validate bounds even when constructed outside WorkHours::new.
            WorkHours::new(hours.start_minute, hours.end_minute)?;
        }
        let mut seen = Vec::with_capacity(self.nudge_rules.len());
        for rule in &self.nudge_rules {
            if seen.contains(&rule.kind) {
                return Err(ValidationError::Duplicate {
                    field: "nudge_rules",
                });
            }
            seen.push(rule.kind);
            let _ = rule.kind.as_str();
            // Only stale_task evaluation consumes a threshold. Reject inert values
            // so they cannot be persisted as if they were authoritative.
            if rule.threshold.is_some() && rule.kind != NudgeRuleKind::StaleTask {
                return Err(ValidationError::Invalid {
                    field: "nudge_rules.threshold",
                    reason: "only stale_task may carry a threshold",
                });
            }
        }
        Ok(())
    }
}

/// A new profile is nudged about overdue tasks and approaching deadlines. The
/// other rules exist, switched off, so turning one on keeps its threshold.
fn default_nudge_rules() -> Vec<NudgeRuleSettings> {
    NudgeRuleKind::ALL
        .into_iter()
        .map(|kind| {
            let enabled = matches!(
                kind,
                NudgeRuleKind::Overdue | NudgeRuleKind::ApproachingDeadline
            );
            let threshold = match kind {
                NudgeRuleKind::StaleTask => Some(14),
                _ => None,
            };
            NudgeRuleSettings::new(kind, enabled, threshold)
        })
        .collect()
}

/// System-wide capture binding. Native notification preference uses the existing
/// `notifications.channels` setting, not a second copy on the desktop.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CaptureShortcut {
    pub enabled: bool,
    pub accelerator: String,
}
impl Default for CaptureShortcut {
    fn default() -> Self {
        Self {
            enabled: true,
            accelerator: "CmdOrCtrl+Shift+Space".into(),
        }
    }
}
impl CaptureShortcut {
    fn validate(&self) -> Result<(), ValidationError> {
        if self.accelerator.is_empty()
            || self.accelerator.len() > 96
            || !self.accelerator.bytes().all(|c| c.is_ascii_graphic())
        {
            return Err(ValidationError::Invalid {
                field: "capture_shortcut.accelerator",
                reason: "expected a printable accelerator of at most 96 bytes",
            });
        }
        Ok(())
    }
}

// ── Aggregate ───────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AppSettings {
    pub appearance: AppearanceSettings,
    pub date_time: DateTimeSettings,
    pub task_defaults: TaskDefaults,
    pub notifications: NotificationSettings,
    pub features: FeatureSettings,
    #[serde(default = "WorkflowSettings::all_enabled")]
    pub workflow: WorkflowSettings,
    #[serde(default)]
    pub timeblocking: TimeblockingSettings,
    #[serde(default)]
    pub favorite_views: Vec<String>,
    #[serde(default = "all_optional_views")]
    pub visible_views: Vec<String>,
    #[serde(default)]
    pub frog_morning_only: bool,
    pub planning: PlanningSettings,
    #[serde(default)]
    pub capture_shortcut: CaptureShortcut,
    /// Daily rotating workspace backups kept by the profile owner. On unless turned off;
    /// the default is not written, so stored settings stay readable by earlier versions.
    #[serde(default = "enabled", skip_serializing_if = "is_enabled")]
    pub automatic_backups: bool,
    pub keyboard_shortcuts: Vec<KeyboardShortcut>,
    /// Defaults leave cloud AI disabled when absent from older snapshots.
    #[serde(default)]
    pub ai: AiSettings,
    /// Defaults leave cloud speech disabled when absent from older snapshots.
    #[serde(default)]
    pub voice: VoiceSettings,
}

impl AppSettings {
    /// What a new profile starts with: the same choices as the "Standard"
    /// workspace preset. Changing these never rewrites a stored profile.
    pub fn default_settings() -> Self {
        Self {
            appearance: AppearanceSettings::default_settings(),
            date_time: DateTimeSettings::default_settings(),
            task_defaults: TaskDefaults::default_settings(),
            notifications: NotificationSettings::default_settings()
                .expect("default notification channels are valid"),
            features: FeatureSettings::default_settings(),
            workflow: WorkflowSettings::default_settings(),
            timeblocking: TimeblockingSettings::default(),
            favorite_views: Vec::new(),
            visible_views: owned_views(STARTER_VIEWS),
            frog_morning_only: false,
            planning: PlanningSettings::default_settings(),
            keyboard_shortcuts: default_keyboard_shortcuts(),
            capture_shortcut: CaptureShortcut::default(),
            automatic_backups: true,
            ai: AiSettings::default_settings(),
            voice: VoiceSettings::default_settings(),
        }
    }

    /// What profiles were given before new ones started simpler: every optional
    /// view, keyboard chords, saved filters and every nudge. A profile older than
    /// the settings row keeps this when it is upgraded.
    pub fn everything_enabled() -> Self {
        let mut settings = Self::default_settings();
        settings.workflow = WorkflowSettings::all_enabled();
        settings.visible_views = all_optional_views();
        for rule in &mut settings.planning.nudge_rules {
            rule.enabled = true;
        }
        settings
    }

    pub fn validate(&self) -> Result<(), ValidationError> {
        self.appearance.validate()?;
        self.date_time.validate()?;
        self.task_defaults.validate()?;
        self.notifications.validate()?;
        self.features.validate()?;
        self.timeblocking.validate()?;
        validate_views(&self.favorite_views, SIDEBAR_VIEWS, "favorite_views")?;
        validate_views(&self.visible_views, OPTIONAL_VIEWS, "visible_views")?;
        self.planning.validate()?;
        self.capture_shortcut.validate()?;
        validate_keyboard_shortcuts(&self.keyboard_shortcuts)?;
        self.ai.validate()?;
        self.voice.validate()?;
        Ok(())
    }

    /// Merge a section-level patch and validate the resulting aggregate.
    pub fn apply_patch(&self, patch: &SettingsPatch) -> Result<Self, ValidationError> {
        patch.validate()?;
        let mut next = self.clone();
        if let Some(views) = &patch.visible_views {
            next.visible_views.clone_from(views);
        }
        if let Some(morning_only) = patch.frog_morning_only {
            next.frog_morning_only = morning_only;
        }
        if let Some(edits) = &patch.workflow {
            if let Some(value) = edits.sections_enabled {
                next.workflow.sections_enabled = value;
            }
            if let Some(value) = edits.board_enabled {
                next.workflow.board_enabled = value;
            }
            if let Some(value) = edits.deadlines_enabled {
                next.workflow.deadlines_enabled = value;
            }
            if let Some(value) = edits.duration_enabled {
                next.workflow.duration_enabled = value;
            }
            if let Some(value) = edits.comments_enabled {
                next.workflow.comments_enabled = value;
            }
            if let Some(value) = edits.chords_enabled {
                next.workflow.chords_enabled = value;
            }
            if let Some(value) = edits.filters_enabled {
                next.workflow.filters_enabled = value;
            }
        }
        if let Some(edits) = &patch.timeblocking {
            if let Some(value) = edits.columns {
                next.timeblocking.columns = value;
            }
            if let Some(value) = edits.grid_interval_minutes {
                next.timeblocking.grid_interval_minutes = value;
            }
            if let Some(value) = edits.default_duration_minutes {
                next.timeblocking.default_duration_minutes = value;
            }
        }
        if let Some(edit) = &patch.favorite_view {
            if !edit.favorite {
                next.favorite_views.retain(|view| view != &edit.view);
            } else if !next.favorite_views.contains(&edit.view) {
                next.favorite_views.push(edit.view.clone());
            }
        }
        if let Some(appearance) = &patch.appearance {
            next.appearance = appearance.clone();
        }
        if let Some(date_time) = &patch.date_time {
            next.date_time = date_time.clone();
        }
        if let Some(task_defaults) = &patch.task_defaults {
            next.task_defaults = task_defaults.clone();
        }
        if let Some(notifications) = &patch.notifications {
            next.notifications = notifications.clone();
        }
        if let Some(features) = &patch.features {
            next.features = features.clone();
        }
        if let Some(planning) = &patch.planning {
            next.planning = planning.clone();
        }
        if let Some(keyboard_shortcuts) = &patch.keyboard_shortcuts {
            next.keyboard_shortcuts = keyboard_shortcuts.clone();
        }
        if let Some(shortcut) = &patch.capture_shortcut {
            next.capture_shortcut = shortcut.clone();
        }
        if let Some(enabled) = patch.automatic_backups {
            next.automatic_backups = enabled;
        }
        if let Some(ai) = &patch.ai {
            next.ai = ai.clone();
        }
        if let Some(voice) = &patch.voice {
            next.voice = voice.clone();
        }
        if let Some(fields) = &patch.fields {
            fields.apply(&mut next)?;
        }
        next.validate()?;
        Ok(next)
    }

    /// Candidate-restore sanitization: drop credential bindings and force AI/cloud
    /// speech disabled while preserving non-secret preferences.
    #[must_use]
    pub fn cleared_for_restore(&self) -> Self {
        let mut next = self.clone();
        next.ai = self.ai.cleared_for_restore();
        next.voice = self.voice.cleared_for_restore();
        next
    }
}

impl Default for AppSettings {
    fn default() -> Self {
        Self::default_settings()
    }
}

const fn enabled() -> bool {
    true
}

// serde hands `skip_serializing_if` the field by reference.
const fn is_enabled(value: &bool) -> bool {
    *value
}

fn default_keyboard_shortcuts() -> Vec<KeyboardShortcut> {
    [
        ("quick-add", "cmd+a"),
        ("search", "cmd+k"),
        ("command-palette", "cmd+shift+p"),
        ("new-project", "g n"),
        ("undo", "cmd+z"),
        ("redo", "cmd+shift+z"),
        ("today", "g t"),
        ("inbox", "g i"),
        ("upcoming", "g u"),
        ("someday", "g s"),
        ("completed", "g c"),
        ("cancelled", "g x"),
        ("filters", "g f"),
        ("focus-mode", "cmd+shift+f"),
        ("plan-my-day", "g p"),
        ("end-of-day", "g e"),
        ("weekly-review", "g w"),
        ("toggle-theme", "cmd+shift+d"),
        ("next-task", "j"),
        ("previous-task", "k"),
    ]
    .into_iter()
    .map(|(action, chord)| KeyboardShortcut::new(action, chord).expect("default shortcut is valid"))
    .collect()
}

fn validate_keyboard_shortcuts(shortcuts: &[KeyboardShortcut]) -> Result<(), ValidationError> {
    let mut seen_actions = Vec::with_capacity(shortcuts.len());
    let mut seen_chords = Vec::with_capacity(shortcuts.len());
    for shortcut in shortcuts {
        shortcut.validate()?;
        if seen_actions.contains(&shortcut.action) {
            return Err(ValidationError::Duplicate {
                field: "keyboard_shortcuts.action",
            });
        }
        if seen_chords.contains(&shortcut.chord) {
            return Err(ValidationError::Duplicate {
                field: "keyboard_shortcuts.chord",
            });
        }
        seen_actions.push(shortcut.action.clone());
        seen_chords.push(shortcut.chord.clone());
    }

    for chord in &seen_chords {
        if !chord.contains(' ')
            && seen_chords
                .iter()
                .any(|candidate| candidate.starts_with(&format!("{chord} ")))
        {
            return Err(ValidationError::Invalid {
                field: "keyboard_shortcuts.chord",
                reason: "single-key shortcut conflicts with a chord prefix",
            });
        }
    }
    Ok(())
}

// ── Patch ───────────────────────────────────────────────────────────────────

/// Individual controls shared by workspace setup and the timeline. Unspecified controls
/// are read from the current settings inside the write transaction.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SettingsFields {
    pub theme: Option<Theme>,
    pub accent: Option<HexColor>,
    pub work_start_minute: Option<u16>,
    pub work_end_minute: Option<u16>,
    pub nudges_enabled: Option<bool>,
    pub eat_the_frog_enabled: Option<bool>,
    pub enabled_nudges: Option<Vec<NudgeRuleKind>>,
}

impl SettingsFields {
    fn apply(&self, settings: &mut AppSettings) -> Result<(), ValidationError> {
        if let Some(theme) = self.theme {
            settings.appearance.theme = theme;
        }
        if let Some(accent) = &self.accent {
            settings.appearance.accent.clone_from(accent);
        }
        if let Some(enabled) = self.nudges_enabled {
            settings.features.nudges_enabled = enabled;
        }
        if let Some(enabled) = self.eat_the_frog_enabled {
            settings.features.eat_the_frog_enabled = enabled;
        }
        if self.work_start_minute.is_some() || self.work_end_minute.is_some() {
            let hours = settings.planning.work_hours.unwrap_or(WorkHours::DEFAULT);
            settings.planning.work_hours = Some(WorkHours::new(
                self.work_start_minute.unwrap_or(hours.start_minute),
                self.work_end_minute.unwrap_or(hours.end_minute),
            )?);
        }
        if let Some(enabled) = &self.enabled_nudges {
            for (index, kind) in enabled.iter().enumerate() {
                if enabled[..index].contains(kind) {
                    return Err(ValidationError::Duplicate {
                        field: "enabled_nudges",
                    });
                }
            }
            for kind in NudgeRuleKind::ALL {
                let active = enabled.contains(&kind);
                if let Some(rule) = settings
                    .planning
                    .nudge_rules
                    .iter_mut()
                    .find(|rule| rule.kind == kind)
                {
                    rule.enabled = active;
                } else {
                    settings
                        .planning
                        .nudge_rules
                        .push(NudgeRuleSettings::new(kind, active, None));
                }
            }
        }
        Ok(())
    }
}

/// Complete sections retain replacement semantics; field edits merge into the result.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SettingsPatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fields: Option<SettingsFields>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub appearance: Option<AppearanceSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date_time: Option<DateTimeSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_defaults: Option<TaskDefaults>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notifications: Option<NotificationSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub features: Option<FeatureSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workflow: Option<WorkflowPatch>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeblocking: Option<TimeblockingPatch>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub favorite_view: Option<FavoriteViewPatch>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visible_views: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frog_morning_only: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub planning: Option<PlanningSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keyboard_shortcuts: Option<Vec<KeyboardShortcut>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub capture_shortcut: Option<CaptureShortcut>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub automatic_backups: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai: Option<AiSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice: Option<VoiceSettings>,
}

impl SettingsPatch {
    /// Validate only the sections present in the patch (before merge).
    pub fn validate(&self) -> Result<(), ValidationError> {
        if let Some(edit) = &self.favorite_view
            && !SIDEBAR_VIEWS.contains(&edit.view.as_str())
        {
            return Err(ValidationError::Invalid {
                field: "favorite_view",
                reason: "unknown sidebar view",
            });
        }
        if let Some(appearance) = &self.appearance {
            appearance.validate()?;
        }
        if let Some(date_time) = &self.date_time {
            date_time.validate()?;
        }
        if let Some(task_defaults) = &self.task_defaults {
            task_defaults.validate()?;
        }
        if let Some(notifications) = &self.notifications {
            notifications.validate()?;
        }
        if let Some(features) = &self.features {
            features.validate()?;
        }
        if let Some(planning) = &self.planning {
            planning.validate()?;
        }
        if let Some(shortcuts) = &self.keyboard_shortcuts {
            validate_keyboard_shortcuts(shortcuts)?;
        }
        if let Some(shortcut) = &self.capture_shortcut {
            shortcut.validate()?;
        }
        if let Some(ai) = &self.ai {
            ai.validate()?;
        }
        if let Some(voice) = &self.voice {
            voice.validate()?;
        }
        Ok(())
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.fields.is_none()
            && self.appearance.is_none()
            && self.date_time.is_none()
            && self.task_defaults.is_none()
            && self.notifications.is_none()
            && self.features.is_none()
            && self.workflow.is_none()
            && self.timeblocking.is_none()
            && self.favorite_view.is_none()
            && self.visible_views.is_none()
            && self.frog_morning_only.is_none()
            && self.planning.is_none()
            && self.keyboard_shortcuts.is_none()
            && self.capture_shortcut.is_none()
            && self.automatic_backups.is_none()
            && self.ai.is_none()
            && self.voice.is_none()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ReminderChannel;

    #[test]
    fn automatic_backups_default_on_and_only_a_change_is_stored() {
        let defaults = AppSettings::default_settings();
        assert!(defaults.automatic_backups);
        let stored = serde_json::to_value(&defaults).unwrap();
        assert!(stored.get("automatic_backups").is_none());
        // Settings written before the option existed keep backups on.
        let reread: AppSettings = serde_json::from_value(stored).unwrap();
        assert!(reread.automatic_backups);

        let off = defaults
            .apply_patch(&SettingsPatch {
                automatic_backups: Some(false),
                ..SettingsPatch::default()
            })
            .unwrap();
        assert!(!off.automatic_backups);
        let stored = serde_json::to_string(&off).unwrap();
        let reread: AppSettings = serde_json::from_str(&stored).unwrap();
        assert!(!reread.automatic_backups);
        // An unrelated change leaves the choice alone.
        let later = off
            .apply_patch(&SettingsPatch {
                frog_morning_only: Some(true),
                ..SettingsPatch::default()
            })
            .unwrap();
        assert!(!later.automatic_backups);
    }

    #[test]
    fn new_profile_defaults_match_the_standard_preset() {
        let settings = AppSettings::default_settings();
        assert_eq!(
            settings.visible_views,
            ["calendar", "completed", "stats", "someday"]
        );
        assert!(!settings.workflow.chords_enabled);
        assert!(!settings.workflow.filters_enabled);
        assert!(settings.workflow.sections_enabled);
        assert!(settings.workflow.board_enabled);
        assert!(settings.workflow.deadlines_enabled);
        assert!(settings.workflow.duration_enabled);
        assert!(settings.workflow.comments_enabled);
        assert!(settings.features.nudges_enabled);
        assert!(!settings.features.eat_the_frog_enabled);
        assert!(!settings.frog_morning_only);
        let enabled_nudges: Vec<_> = settings
            .planning
            .nudge_rules
            .iter()
            .filter(|rule| rule.enabled)
            .map(|rule| rule.kind)
            .collect();
        assert_eq!(
            enabled_nudges,
            [NudgeRuleKind::Overdue, NudgeRuleKind::ApproachingDeadline]
        );
        assert_eq!(
            settings.planning.nudge_rules.len(),
            NudgeRuleKind::ALL.len()
        );
        settings.validate().unwrap();
    }

    #[test]
    fn stored_settings_without_newer_sections_keep_everything_enabled() {
        let mut json = serde_json::to_value(AppSettings::default_settings()).unwrap();
        let stored = json.as_object_mut().unwrap();
        stored.remove("workflow");
        stored.remove("visible_views");
        let settings: AppSettings = serde_json::from_value(json).unwrap();
        assert!(settings.workflow.chords_enabled);
        assert!(settings.workflow.filters_enabled);
        assert_eq!(settings.visible_views, OPTIONAL_VIEWS);
    }

    #[test]
    fn stored_everything_enabled_settings_reload_unchanged() {
        let everything = AppSettings::everything_enabled();
        assert!(everything.workflow.chords_enabled);
        assert!(everything.workflow.filters_enabled);
        assert_eq!(everything.visible_views, OPTIONAL_VIEWS);
        assert!(
            everything
                .planning
                .nudge_rules
                .iter()
                .all(|rule| rule.enabled)
        );
        let stored = serde_json::to_string(&everything).unwrap();
        let reloaded: AppSettings = serde_json::from_str(&stored).unwrap();
        assert_eq!(reloaded, everything);
    }

    #[test]
    fn defaults_preserve_phase_3_temporal_behavior() {
        let settings = AppSettings::default_settings();
        assert_eq!(settings.date_time.week_start, WeekStart::Sunday);
        assert_eq!(settings.date_time.calendar_default, CalendarDefault::Week);
        assert_eq!(settings.planning.capacity_minutes, 480);
        assert!(settings.planning.work_hours.is_none());
        assert!(settings.features.nudges_enabled);
        assert!(!settings.features.eat_the_frog_enabled);
        assert!(!settings.features.task_jar_enabled);
        assert_eq!(settings.appearance.theme, Theme::Light);
        assert_eq!(settings.appearance.accent.as_str(), "#3b82f6");
        assert_eq!(settings.appearance.density, Density::Comfortable);
        assert_eq!(settings.appearance.font_size, FontSize::Medium);
        assert_eq!(settings.appearance.font_family, FontFamily::Outfit);
        assert_eq!(settings.date_time.date_format, DateFormat::Short);
        assert_eq!(settings.date_time.time_format, TimeFormat::H24);
        assert_eq!(settings.task_defaults.default_view, TaskViewPreset::Today);
        assert!(settings.task_defaults.default_priority.is_none());
        assert!(settings.task_defaults.default_estimated_minutes.is_none());
        assert!(settings.task_defaults.confirm_before_delete);
        assert!(settings.notifications.sound_enabled);
        assert_eq!(
            settings.notifications.channels.as_slice(),
            &[ReminderChannel::InApp, ReminderChannel::Sound]
        );
        assert_eq!(settings.notifications.volume_percent.get(), 70);
        assert!(!settings.ai.enabled);
        assert!(!settings.voice.cloud_speech_enabled);
        assert!(settings.ai.credential_id.is_none());
        assert!(settings.notifications.task_completed_sound);
        assert!(settings.notifications.task_created_sound);
        assert!(settings.notifications.task_deleted_sound);
        assert!(settings.notifications.reminder_sound);
        let approaching = settings
            .planning
            .nudge_rules
            .iter()
            .find(|rule| rule.kind == NudgeRuleKind::ApproachingDeadline)
            .expect("approaching_deadline rule");
        assert!(approaching.threshold.is_none());
        let stale = settings
            .planning
            .nudge_rules
            .iter()
            .find(|rule| rule.kind == NudgeRuleKind::StaleTask)
            .expect("stale_task rule");
        assert_eq!(stale.threshold, Some(14));
        // Selectable non-default options remain available.
        assert_eq!(Theme::System.as_str(), "system");
        assert_eq!(Density::Default.as_str(), "default");
        assert_eq!(DateFormat::Relative.as_str(), "relative");
        assert_eq!(TimeFormat::H12.as_str(), "h12");
        assert_eq!(
            settings.keyboard_shortcuts.len(),
            KEYBOARD_SHORTCUT_ACTIONS.len()
        );
        settings.validate().unwrap();
    }

    #[test]
    fn rejects_volume_percent_out_of_range() {
        assert!(matches!(
            VolumePercent::new(101),
            Err(ValidationError::OutOfRange {
                field: "volume_percent",
                ..
            })
        ));
        let mut settings = AppSettings::default_settings();
        settings.notifications.volume_percent = VolumePercent(150);
        assert!(matches!(
            settings.validate(),
            Err(ValidationError::OutOfRange {
                field: "volume_percent",
                ..
            })
        ));
    }

    #[test]
    fn rejects_threshold_on_non_stale_nudge_rules() {
        let mut settings = AppSettings::default_settings();
        settings.planning.nudge_rules = vec![NudgeRuleSettings::new(
            NudgeRuleKind::ApproachingDeadline,
            true,
            Some(3),
        )];
        assert!(matches!(
            settings.validate(),
            Err(ValidationError::Invalid {
                field: "nudge_rules.threshold",
                ..
            })
        ));
    }

    #[test]
    fn rejects_capacity_out_of_range() {
        let mut settings = AppSettings::default_settings();
        settings.planning.capacity_minutes = 30;
        assert!(matches!(
            settings.validate(),
            Err(ValidationError::OutOfRange {
                field: "capacity_minutes",
                ..
            })
        ));
        settings.planning.capacity_minutes = 2000;
        assert!(matches!(
            settings.validate(),
            Err(ValidationError::OutOfRange {
                field: "capacity_minutes",
                ..
            })
        ));
    }

    #[test]
    fn rejects_work_hours_with_end_before_start() {
        let mut settings = AppSettings::default_settings();
        settings.planning.work_hours = Some(WorkHours {
            start_minute: 600,
            end_minute: 500,
        });
        assert!(matches!(
            settings.validate(),
            Err(ValidationError::Invalid {
                field: "work_hours",
                ..
            })
        ));
    }

    #[test]
    fn rejects_duplicate_nudge_rule_kinds() {
        let mut settings = AppSettings::default_settings();
        settings.planning.nudge_rules = vec![
            NudgeRuleSettings::new(NudgeRuleKind::Overdue, true, None),
            NudgeRuleSettings::new(NudgeRuleKind::Overdue, false, None),
        ];
        assert!(matches!(
            settings.validate(),
            Err(ValidationError::Duplicate {
                field: "nudge_rules"
            })
        ));
    }

    #[test]
    fn shortcuts_reject_unknown_and_duplicate_actions() {
        assert!(matches!(
            KeyboardShortcut::new("open_tab", "cmd+k"),
            Err(ValidationError::Invalid {
                field: "keyboard_shortcut.action",
                ..
            })
        ));

        let mut settings = AppSettings::default_settings();
        settings.keyboard_shortcuts = vec![
            KeyboardShortcut::new("quick_add", "cmd+a").unwrap(),
            KeyboardShortcut::new("quick-add", "cmd+k").unwrap(),
        ];
        assert!(matches!(
            settings.validate(),
            Err(ValidationError::Duplicate {
                field: "keyboard_shortcuts.action"
            })
        ));
    }

    #[test]
    fn shortcuts_reject_duplicate_reserved_malformed_and_prefix_ambiguous_bindings() {
        let mut settings = AppSettings::default_settings();
        settings.keyboard_shortcuts = vec![
            KeyboardShortcut::new("quick-add", "Control + K").unwrap(),
            KeyboardShortcut::new("search", "cmd+k").unwrap(),
        ];
        assert!(matches!(
            settings.validate(),
            Err(ValidationError::Duplicate {
                field: "keyboard_shortcuts.chord"
            })
        ));

        assert!(matches!(
            KeyboardShortcut::new("new-project", "Control+Shift+N"),
            Err(ValidationError::Invalid {
                field: "keyboard_shortcut.chord",
                ..
            })
        ));
        assert!(matches!(
            KeyboardShortcut::new("search", "cmd++k"),
            Err(ValidationError::InvalidFormat {
                field: "keyboard_shortcut.chord",
                ..
            })
        ));

        settings.keyboard_shortcuts = vec![
            KeyboardShortcut::new("search", "g").unwrap(),
            KeyboardShortcut::new("today", "g t").unwrap(),
        ];
        assert!(matches!(
            settings.validate(),
            Err(ValidationError::Invalid {
                field: "keyboard_shortcuts.chord",
                ..
            })
        ));
    }

    #[test]
    fn shortcuts_allow_shared_multi_key_prefixes_and_canonicalize_input() {
        let shortcuts = vec![
            KeyboardShortcut::new("today", "G T").unwrap(),
            KeyboardShortcut::new("cancelled", "g x").unwrap(),
        ];
        assert_eq!(shortcuts[0].chord, "g t");
        assert_eq!(shortcuts[1].action, "cancelled");
        validate_keyboard_shortcuts(&shortcuts).unwrap();
    }

    #[test]
    fn rejects_empty_notification_channels() {
        // Construct via JSON so we can bypass ReminderChannelSet::new.
        let json = r##"{
            "appearance":{"theme":"light","accent":"#3b82f6","density":"comfortable","font_size":"medium","font_family":"outfit","reduced_motion":false},
            "date_time":{"week_start":"sunday","calendar_default":"week","date_format":"short","time_format":"h24"},
            "task_defaults":{"default_view":"today","confirm_before_delete":true},
            "notifications":{"channels":{"channels":[]},"sound_enabled":true,"volume_percent":70,"task_completed_sound":true,"task_created_sound":true,"task_deleted_sound":true,"reminder_sound":true},
            "features":{"nudges_enabled":true,"eat_the_frog_enabled":false,"task_jar_enabled":false,"focus_mode_enabled":false,"daily_planning_enabled":true,"weekly_review_enabled":true},
            "planning":{"capacity_minutes":480,"nudge_rules":[]},
            "keyboard_shortcuts":[]
        }"##;
        let settings: AppSettings = serde_json::from_str(json).unwrap();
        assert!(matches!(
            settings.validate(),
            Err(ValidationError::Empty {
                field: "notification_channels"
            })
        ));
    }

    #[test]
    fn patch_replaces_only_provided_sections() {
        let base = AppSettings::default_settings();
        let patch = SettingsPatch {
            features: Some(FeatureSettings {
                nudges_enabled: false,
                eat_the_frog_enabled: true,
                task_jar_enabled: true,
                focus_mode_enabled: false,
                daily_planning_enabled: true,
                weekly_review_enabled: true,
            }),
            planning: Some(PlanningSettings {
                capacity_minutes: 240,
                work_hours: Some(WorkHours::new(9 * 60, 17 * 60).unwrap()),
                nudge_rules: default_nudge_rules(),
            }),
            ..SettingsPatch::default()
        };
        let next = base.apply_patch(&patch).unwrap();
        assert!(!next.features.nudges_enabled);
        assert!(next.features.eat_the_frog_enabled);
        assert_eq!(next.planning.capacity_minutes, 240);
        assert_eq!(next.appearance.theme, Theme::Light);
        assert_eq!(next.date_time.week_start, WeekStart::Sunday);
    }

    #[test]
    fn patch_with_reserved_chord_is_rejected() {
        let base = AppSettings::default_settings();
        let patch = SettingsPatch {
            keyboard_shortcuts: Some(vec![KeyboardShortcut {
                action: "new-project".into(),
                chord: "f5".into(),
            }]),
            ..SettingsPatch::default()
        };
        assert!(patch.validate().is_err());
        assert!(base.apply_patch(&patch).is_err());
    }

    #[test]
    fn theme_and_font_family_parse_round_trip() {
        assert_eq!(Theme::parse("system").unwrap(), Theme::System);
        assert_eq!(Theme::parse("nord").unwrap(), Theme::Nord);
        assert!(Theme::parse("solarized").is_err());
        assert_eq!(FontFamily::parse("inter").unwrap().as_str(), "inter");
        assert_eq!(
            ReminderChannel::InApp.as_str(),
            NotificationSettings::default_settings()
                .unwrap()
                .channels
                .as_slice()[0]
                .as_str()
        );
    }

    #[test]
    fn malformed_hex_accent_is_rejected_after_deserialization() {
        let mut json = serde_json::to_value(AppSettings::default_settings()).unwrap();
        json["appearance"]["accent"] = serde_json::Value::String("blue".into());
        let settings: AppSettings = serde_json::from_value(json).unwrap();
        assert!(matches!(
            settings.validate(),
            Err(ValidationError::InvalidFormat {
                field: "accent",
                ..
            })
        ));
    }

    #[test]
    fn normalize_chord_collapses_modifier_aliases() {
        assert_eq!(normalize_chord("Control + Shift + T"), "cmd+shift+t");
        assert_eq!(normalize_chord("CTRL+k"), "cmd+k");
        assert!(is_reserved_browser_chord("Control+Shift+N"));
        assert!(!is_reserved_browser_chord("Ctrl+K"));
    }
}
