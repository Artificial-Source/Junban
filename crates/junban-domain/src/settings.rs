//! Typed application settings aggregate and patch validation.
//!
//! Settings are the sole authority for appearance, temporal defaults, feature
//! visibility, planning capacity, notifications, and custom keyboard shortcuts.
//! Storage persists one JSON blob; this module owns shape and validation only.

use serde::{Deserialize, Serialize};

use crate::{
    EstimatedMinutes, NudgeRuleKind, NudgeRuleSettings, Priority, ReminderChannel,
    ReminderChannelSet, ReminderSettings, TaskViewPreset, ValidationError, WeekStart, WorkHours,
};

/// Daily planning capacity bounds accepted by settings (minutes).
pub const MIN_CAPACITY_MINUTES: u32 = 60;
pub const MAX_CAPACITY_MINUTES: u32 = 1440;

/// Browser chords that must never be claimed by the application.
pub const RESERVED_BROWSER_CHORDS: &[&str] = &[
    "Ctrl+T",
    "Ctrl+W",
    "Ctrl+N",
    "Ctrl+D",
    "F5",
    "F11",
    "F12",
    "Ctrl+Shift+T",
    "Ctrl+Shift+N",
    "Alt+D",
];

// ── Appearance ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Theme {
    Light,
    Dark,
    Nord,
}

impl Theme {
    pub fn parse(value: &str) -> Result<Self, ValidationError> {
        match value {
            "light" => Ok(Self::Light),
            "dark" => Ok(Self::Dark),
            "nord" => Ok(Self::Nord),
            _ => Err(ValidationError::InvalidFormat {
                field: "theme",
                expected: "light|dark|nord",
            }),
        }
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Light => "light",
            Self::Dark => "dark",
            Self::Nord => "nord",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AccentColor {
    Blue,
    Green,
    Purple,
    Orange,
    Red,
    Pink,
    Teal,
    Yellow,
}

impl AccentColor {
    pub fn parse(value: &str) -> Result<Self, ValidationError> {
        match value {
            "blue" => Ok(Self::Blue),
            "green" => Ok(Self::Green),
            "purple" => Ok(Self::Purple),
            "orange" => Ok(Self::Orange),
            "red" => Ok(Self::Red),
            "pink" => Ok(Self::Pink),
            "teal" => Ok(Self::Teal),
            "yellow" => Ok(Self::Yellow),
            _ => Err(ValidationError::InvalidFormat {
                field: "accent",
                expected: "blue|green|purple|orange|red|pink|teal|yellow",
            }),
        }
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Blue => "blue",
            Self::Green => "green",
            Self::Purple => "purple",
            Self::Orange => "orange",
            Self::Red => "red",
            Self::Pink => "pink",
            Self::Teal => "teal",
            Self::Yellow => "yellow",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Density {
    Comfortable,
    Compact,
}

impl Density {
    pub fn parse(value: &str) -> Result<Self, ValidationError> {
        match value {
            "comfortable" => Ok(Self::Comfortable),
            "compact" => Ok(Self::Compact),
            _ => Err(ValidationError::InvalidFormat {
                field: "density",
                expected: "comfortable|compact",
            }),
        }
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Comfortable => "comfortable",
            Self::Compact => "compact",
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppearanceSettings {
    pub theme: Theme,
    pub accent: AccentColor,
    pub density: Density,
    pub font_size: FontSize,
    pub reduced_motion: bool,
}

impl AppearanceSettings {
    #[must_use]
    pub fn default_settings() -> Self {
        Self {
            theme: Theme::Light,
            accent: AccentColor::Blue,
            density: Density::Comfortable,
            font_size: FontSize::Medium,
            reduced_motion: false,
        }
    }

    pub fn validate(&self) -> Result<(), ValidationError> {
        // Closed enums are already typed; keep a seam for future bounds.
        let _ = self.theme.as_str();
        let _ = self.accent.as_str();
        let _ = self.density.as_str();
        let _ = self.font_size.as_str();
        Ok(())
    }
}

// ── Date & time ─────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CalendarDefault {
    Week,
    Month,
}

impl CalendarDefault {
    pub fn parse(value: &str) -> Result<Self, ValidationError> {
        match value {
            "week" => Ok(Self::Week),
            "month" => Ok(Self::Month),
            _ => Err(ValidationError::InvalidFormat {
                field: "calendar_default",
                expected: "week|month",
            }),
        }
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Week => "week",
            Self::Month => "month",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DateFormat {
    Iso,
    Locale,
}

impl DateFormat {
    pub fn parse(value: &str) -> Result<Self, ValidationError> {
        match value {
            "iso" => Ok(Self::Iso),
            "locale" => Ok(Self::Locale),
            _ => Err(ValidationError::InvalidFormat {
                field: "date_format",
                expected: "iso|locale",
            }),
        }
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Iso => "iso",
            Self::Locale => "locale",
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
pub struct DateTimeSettings {
    pub week_start: WeekStart,
    pub time_zone: String,
    pub calendar_default: CalendarDefault,
    pub date_format: DateFormat,
    pub time_format: TimeFormat,
}

impl DateTimeSettings {
    /// Default temporal display. Callers replace `time_zone` with a sampled zone.
    #[must_use]
    pub fn default_settings() -> Self {
        Self {
            week_start: WeekStart::Sunday,
            time_zone: "UTC".to_owned(),
            calendar_default: CalendarDefault::Week,
            date_format: DateFormat::Locale,
            time_format: TimeFormat::H24,
        }
    }

    pub fn validate(&self) -> Result<(), ValidationError> {
        validate_time_zone(&self.time_zone)?;
        Ok(())
    }
}

fn validate_time_zone(value: &str) -> Result<(), ValidationError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(ValidationError::Empty { field: "time_zone" });
    }
    if trimmed.chars().count() > crate::MAX_TIMEZONE_NAME_CHARS {
        return Err(ValidationError::TooLong {
            field: "time_zone",
            max: crate::MAX_TIMEZONE_NAME_CHARS,
        });
    }
    Ok(())
}

// ── Task defaults ───────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskDefaults {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_priority: Option<Priority>,
    pub default_view: TaskViewPreset,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_estimated_minutes: Option<EstimatedMinutes>,
}

impl TaskDefaults {
    #[must_use]
    pub fn default_settings() -> Self {
        Self {
            default_priority: None,
            default_view: TaskViewPreset::Today,
            default_estimated_minutes: None,
        }
    }

    pub fn validate(&self) -> Result<(), ValidationError> {
        Ok(())
    }
}

// ── Keyboard ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeyboardShortcut {
    /// Stable action id (`quick_add`, `command_palette`, …).
    pub action: String,
    /// Display chord such as `Ctrl+K` or `Ctrl+Shift+P`.
    pub chord: String,
}

impl KeyboardShortcut {
    pub fn validate(&self) -> Result<(), ValidationError> {
        if self.action.trim().is_empty() {
            return Err(ValidationError::Empty {
                field: "keyboard_shortcut.action",
            });
        }
        if self.chord.trim().is_empty() {
            return Err(ValidationError::Empty {
                field: "keyboard_shortcut.chord",
            });
        }
        if is_reserved_browser_chord(&self.chord) {
            return Err(ValidationError::Invalid {
                field: "keyboard_shortcut.chord",
                reason: "chord is reserved by the browser",
            });
        }
        Ok(())
    }
}

/// Normalize a chord for reserved-list comparison (`ctrl+shift+t` form).
#[must_use]
pub fn normalize_chord(chord: &str) -> String {
    let mut parts: Vec<String> = chord
        .split('+')
        .map(|part| part.trim())
        .filter(|part| !part.is_empty())
        .map(|part| {
            let lower = part.to_ascii_lowercase();
            match lower.as_str() {
                "control" | "ctl" => "ctrl".to_owned(),
                "option" => "alt".to_owned(),
                "meta" | "cmd" | "command" | "super" | "win" => "meta".to_owned(),
                other => other.to_owned(),
            }
        })
        .collect();
    if parts.is_empty() {
        return String::new();
    }
    let key = parts.pop().unwrap_or_default();
    parts.sort_unstable();
    parts.push(key);
    parts.join("+")
}

#[must_use]
pub fn is_reserved_browser_chord(chord: &str) -> bool {
    let normalized = normalize_chord(chord);
    RESERVED_BROWSER_CHORDS
        .iter()
        .any(|reserved| normalize_chord(reserved) == normalized)
}

// ── Notifications ───────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotificationSettings {
    pub channels: ReminderChannelSet,
    pub reminder_defaults: ReminderSettings,
    pub sound_enabled: bool,
}

impl NotificationSettings {
    pub fn default_settings() -> Result<Self, ValidationError> {
        let channels = ReminderChannelSet::new(vec![ReminderChannel::InApp])?;
        Ok(Self {
            channels: channels.clone(),
            reminder_defaults: ReminderSettings::new(channels, None),
            sound_enabled: true,
        })
    }

    pub fn validate(&self) -> Result<(), ValidationError> {
        if self.channels.as_slice().is_empty() {
            return Err(ValidationError::Empty {
                field: "notification_channels",
            });
        }
        if self.reminder_defaults.channels.as_slice().is_empty() {
            return Err(ValidationError::Empty {
                field: "reminder_defaults.channels",
            });
        }
        Ok(())
    }
}

// ── Features ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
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

// ── Planning ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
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
        if !(MIN_CAPACITY_MINUTES..=MAX_CAPACITY_MINUTES).contains(&self.capacity_minutes) {
            return Err(ValidationError::OutOfRange {
                field: "capacity_minutes",
                min: i64::from(MIN_CAPACITY_MINUTES),
                max: i64::from(MAX_CAPACITY_MINUTES),
            });
        }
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
            // kind is a closed enum; threshold is free u32 when present.
            let _ = rule.kind.as_str();
        }
        Ok(())
    }
}

fn default_nudge_rules() -> Vec<NudgeRuleSettings> {
    NudgeRuleKind::ALL
        .into_iter()
        .map(|kind| {
            let threshold = match kind {
                NudgeRuleKind::StaleTask => Some(14),
                NudgeRuleKind::ApproachingDeadline => Some(3),
                _ => None,
            };
            NudgeRuleSettings::new(kind, true, threshold)
        })
        .collect()
}

// ── Aggregate ───────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppSettings {
    pub appearance: AppearanceSettings,
    pub date_time: DateTimeSettings,
    pub task_defaults: TaskDefaults,
    pub notifications: NotificationSettings,
    pub features: FeatureSettings,
    pub planning: PlanningSettings,
    pub keyboard_shortcuts: Vec<KeyboardShortcut>,
}

impl AppSettings {
    /// Phase 3-preserving defaults. `time_zone` is `"UTC"` until callers sample.
    pub fn default_settings() -> Self {
        Self {
            appearance: AppearanceSettings::default_settings(),
            date_time: DateTimeSettings::default_settings(),
            task_defaults: TaskDefaults::default_settings(),
            notifications: NotificationSettings::default_settings()
                .expect("default notification channels are valid"),
            features: FeatureSettings::default_settings(),
            planning: PlanningSettings::default_settings(),
            keyboard_shortcuts: default_keyboard_shortcuts(),
        }
    }

    /// Defaults with an explicit time zone name (already validated or caller-owned).
    pub fn default_with_time_zone(time_zone: impl Into<String>) -> Self {
        let mut settings = Self::default_settings();
        settings.date_time.time_zone = time_zone.into();
        settings
    }

    pub fn validate(&self) -> Result<(), ValidationError> {
        self.appearance.validate()?;
        self.date_time.validate()?;
        self.task_defaults.validate()?;
        self.notifications.validate()?;
        self.features.validate()?;
        self.planning.validate()?;
        validate_keyboard_shortcuts(&self.keyboard_shortcuts)?;
        Ok(())
    }

    /// Merge a section-level patch and validate the resulting aggregate.
    pub fn apply_patch(&self, patch: &SettingsPatch) -> Result<Self, ValidationError> {
        patch.validate()?;
        let mut next = self.clone();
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
        next.validate()?;
        Ok(next)
    }
}

impl Default for AppSettings {
    fn default() -> Self {
        Self::default_settings()
    }
}

fn default_keyboard_shortcuts() -> Vec<KeyboardShortcut> {
    vec![
        KeyboardShortcut {
            action: "quick_add".to_owned(),
            chord: "Ctrl+K".to_owned(),
        },
        KeyboardShortcut {
            action: "command_palette".to_owned(),
            chord: "Ctrl+Shift+P".to_owned(),
        },
        KeyboardShortcut {
            action: "search".to_owned(),
            chord: "Ctrl+F".to_owned(),
        },
    ]
}

fn validate_keyboard_shortcuts(shortcuts: &[KeyboardShortcut]) -> Result<(), ValidationError> {
    let mut seen_actions = Vec::with_capacity(shortcuts.len());
    for shortcut in shortcuts {
        shortcut.validate()?;
        let action = shortcut.action.trim();
        if seen_actions
            .iter()
            .any(|existing: &String| existing == action)
        {
            return Err(ValidationError::Duplicate {
                field: "keyboard_shortcuts.action",
            });
        }
        seen_actions.push(action.to_owned());
    }
    Ok(())
}

// ── Patch ───────────────────────────────────────────────────────────────────

/// Section-level settings patch. `None` leaves a section unchanged; `Some` replaces it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SettingsPatch {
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
    pub planning: Option<PlanningSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keyboard_shortcuts: Option<Vec<KeyboardShortcut>>,
}

impl SettingsPatch {
    /// Validate only the sections present in the patch (before merge).
    pub fn validate(&self) -> Result<(), ValidationError> {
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
        Ok(())
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.appearance.is_none()
            && self.date_time.is_none()
            && self.task_defaults.is_none()
            && self.notifications.is_none()
            && self.features.is_none()
            && self.planning.is_none()
            && self.keyboard_shortcuts.is_none()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ReminderChannel;

    #[test]
    fn defaults_preserve_phase_3_temporal_behavior() {
        let settings = AppSettings::default_settings();
        assert_eq!(settings.date_time.week_start, WeekStart::Sunday);
        assert_eq!(settings.date_time.time_zone, "UTC");
        assert_eq!(settings.date_time.calendar_default, CalendarDefault::Week);
        assert_eq!(settings.planning.capacity_minutes, 480);
        assert!(settings.planning.work_hours.is_none());
        assert!(settings.features.nudges_enabled);
        assert!(!settings.features.eat_the_frog_enabled);
        assert!(!settings.features.task_jar_enabled);
        assert_eq!(settings.appearance.theme, Theme::Light);
        settings.validate().unwrap();
    }

    #[test]
    fn rejects_empty_time_zone() {
        let mut settings = AppSettings::default_settings();
        settings.date_time.time_zone = "   ".into();
        assert!(matches!(
            settings.validate(),
            Err(ValidationError::Empty { field: "time_zone" })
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
    fn rejects_duplicate_shortcut_actions_and_reserved_chords() {
        let mut settings = AppSettings::default_settings();
        settings.keyboard_shortcuts = vec![
            KeyboardShortcut {
                action: "quick_add".into(),
                chord: "Ctrl+K".into(),
            },
            KeyboardShortcut {
                action: "quick_add".into(),
                chord: "Ctrl+J".into(),
            },
        ];
        assert!(matches!(
            settings.validate(),
            Err(ValidationError::Duplicate {
                field: "keyboard_shortcuts.action"
            })
        ));

        settings.keyboard_shortcuts = vec![KeyboardShortcut {
            action: "open_tab".into(),
            chord: "ctrl + t".into(),
        }];
        assert!(matches!(
            settings.validate(),
            Err(ValidationError::Invalid {
                field: "keyboard_shortcut.chord",
                ..
            })
        ));
    }

    #[test]
    fn rejects_empty_notification_channels() {
        // Construct via JSON so we can bypass ReminderChannelSet::new.
        let json = r#"{
            "appearance":{"theme":"light","accent":"blue","density":"comfortable","font_size":"medium","reduced_motion":false},
            "date_time":{"week_start":"sunday","time_zone":"UTC","calendar_default":"week","date_format":"locale","time_format":"h24"},
            "task_defaults":{"default_view":"today"},
            "notifications":{"channels":{"channels":[]},"reminder_defaults":{"channels":{"channels":["in_app"]}},"sound_enabled":true},
            "features":{"nudges_enabled":true,"eat_the_frog_enabled":false,"task_jar_enabled":false,"focus_mode_enabled":false,"daily_planning_enabled":true,"weekly_review_enabled":true},
            "planning":{"capacity_minutes":480,"nudge_rules":[]},
            "keyboard_shortcuts":[]
        }"#;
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
                action: "reload".into(),
                chord: "F5".into(),
            }]),
            ..SettingsPatch::default()
        };
        assert!(patch.validate().is_err());
        assert!(base.apply_patch(&patch).is_err());
    }

    #[test]
    fn theme_and_accent_parse_round_trip() {
        assert_eq!(Theme::parse("nord").unwrap(), Theme::Nord);
        assert!(Theme::parse("solarized").is_err());
        assert_eq!(AccentColor::parse("teal").unwrap().as_str(), "teal");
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
    fn normalize_chord_collapses_modifier_aliases() {
        assert_eq!(normalize_chord("Control + Shift + T"), "ctrl+shift+t");
        assert_eq!(normalize_chord("CTRL+t"), "ctrl+t");
        assert!(is_reserved_browser_chord("Control+Shift+N"));
        assert!(!is_reserved_browser_chord("Ctrl+K"));
    }
}
