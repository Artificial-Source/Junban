/**
 * Settings — typed AppSettings editor with section tabs.
 * Saves only changed top-level sections via PATCH /api/v1/settings.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ApiError,
  type AppSettingsResponse,
  type AppearanceSettingsDto,
  type DateTimeSettingsDto,
  type FeatureSettingsDto,
  type NotificationSettingsDto,
  type NudgeRuleKindDto,
  type NudgeRuleSettingsDto,
  type PatchSettingsRequest,
  type PlanningSettingsDto,
  type ReminderChannelDto,
  type TaskDefaultsDto,
  type TaskViewPresetDto,
} from "../../api/client";
import { useWorkspace } from "../../context/WorkspaceContext";
import type { SettingsSection } from "../../hooks/useRouting";
import { SegmentedControl } from "../../components/SegmentedControl";
import {
  Field,
  SelectField,
  SettingsCard,
  SettingsShell,
  StatusBanner,
  TextInput,
  ToggleField,
} from "./settingsShared";
import {
  formatShortcutAction,
  minutesToTimeInput,
  primaryButtonClass,
  secondaryButtonClass,
  timeInputToMinutes,
} from "./settingsHelpers";

const SETTINGS_TABS = [
  { id: "appearance", label: "Appearance" },
  { id: "date-time", label: "Date & Time" },
  { id: "task-defaults", label: "Task Defaults" },
  { id: "notifications", label: "Notifications" },
  { id: "features", label: "Features" },
  { id: "planning", label: "Planning" },
  { id: "keyboard", label: "Keyboard" },
] as const;

type SettingsTabId = (typeof SETTINGS_TABS)[number]["id"];

const THEME_OPTIONS = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "nord", label: "Nord" },
];

const ACCENT_OPTIONS = [
  { value: "blue", label: "Blue" },
  { value: "green", label: "Green" },
  { value: "purple", label: "Purple" },
  { value: "orange", label: "Orange" },
  { value: "red", label: "Red" },
  { value: "pink", label: "Pink" },
  { value: "teal", label: "Teal" },
  { value: "yellow", label: "Yellow" },
];

const DENSITY_OPTIONS = [
  { value: "comfortable", label: "Comfortable" },
  { value: "compact", label: "Compact" },
];

const FONT_SIZE_OPTIONS = [
  { value: "small", label: "Small" },
  { value: "medium", label: "Medium" },
  { value: "large", label: "Large" },
];

const WEEK_START_OPTIONS = [
  { value: "sunday", label: "Sunday" },
  { value: "monday", label: "Monday" },
];

const CALENDAR_DEFAULT_OPTIONS = [
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
];

const DATE_FORMAT_OPTIONS = [
  { value: "iso", label: "ISO (YYYY-MM-DD)" },
  { value: "locale", label: "Locale" },
];

const TIME_FORMAT_OPTIONS = [
  { value: "h24", label: "24-hour" },
  { value: "h12", label: "12-hour" },
];

const VIEW_OPTIONS: { value: TaskViewPresetDto; label: string }[] = [
  { value: "inbox", label: "Inbox" },
  { value: "today", label: "Today" },
  { value: "upcoming", label: "Upcoming" },
  { value: "someday", label: "Someday" },
  { value: "completed", label: "Completed" },
  { value: "cancelled", label: "Cancelled" },
  { value: "project", label: "Project" },
];

const PRIORITY_OPTIONS = [
  { value: "", label: "None" },
  { value: "1", label: "P1 — Highest" },
  { value: "2", label: "P2" },
  { value: "3", label: "P3" },
  { value: "4", label: "P4 — Lowest" },
];

const CHANNEL_OPTIONS: { value: ReminderChannelDto; label: string }[] = [
  { value: "in_app", label: "In-app" },
  { value: "web_notification", label: "Web notification" },
  { value: "sound", label: "Sound" },
];

const NUDGE_LABELS: Record<NudgeRuleKindDto, string> = {
  overdue: "Overdue tasks",
  approaching_deadline: "Approaching deadlines",
  stale_task: "Stale tasks",
  empty_today: "Empty Today",
  overloaded_day: "Overloaded day",
};

function cloneSettings(settings: AppSettingsResponse): AppSettingsResponse {
  return structuredClone(settings);
}

function sectionEqual<T>(a: T, b: T): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function buildPatch(
  baseline: AppSettingsResponse,
  draft: AppSettingsResponse,
): PatchSettingsRequest | null {
  const patch: PatchSettingsRequest = {};
  if (!sectionEqual(baseline.appearance, draft.appearance)) patch.appearance = draft.appearance;
  if (!sectionEqual(baseline.date_time, draft.date_time)) patch.date_time = draft.date_time;
  if (!sectionEqual(baseline.task_defaults, draft.task_defaults)) {
    patch.task_defaults = draft.task_defaults;
  }
  if (!sectionEqual(baseline.notifications, draft.notifications)) {
    patch.notifications = draft.notifications;
  }
  if (!sectionEqual(baseline.features, draft.features)) patch.features = draft.features;
  if (!sectionEqual(baseline.planning, draft.planning)) patch.planning = draft.planning;
  // Keyboard is view-only in this surface.
  return Object.keys(patch).length > 0 ? patch : null;
}

export function SettingsPage({
  onNavigateSection,
}: {
  onNavigateSection: (section: SettingsSection) => void;
}) {
  const { settings, settingsLoading, settingsError, refreshSettings, saveSettings, showToast } =
    useWorkspace();
  const [draft, setDraft] = useState<AppSettingsResponse | null>(null);
  const [tab, setTab] = useState<SettingsTabId>("appearance");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (settings) {
      setDraft(cloneSettings(settings));
      setFieldErrors({});
      setFormError(null);
    }
  }, [settings]);

  const dirty = useMemo(() => {
    if (!settings || !draft) return false;
    return buildPatch(settings, draft) !== null;
  }, [settings, draft]);

  const updateAppearance = useCallback((patch: Partial<AppearanceSettingsDto>) => {
    setDraft((prev) => (prev ? { ...prev, appearance: { ...prev.appearance, ...patch } } : prev));
  }, []);

  const updateDateTime = useCallback((patch: Partial<DateTimeSettingsDto>) => {
    setDraft((prev) => (prev ? { ...prev, date_time: { ...prev.date_time, ...patch } } : prev));
  }, []);

  const updateTaskDefaults = useCallback((patch: Partial<TaskDefaultsDto>) => {
    setDraft((prev) =>
      prev ? { ...prev, task_defaults: { ...prev.task_defaults, ...patch } } : prev,
    );
  }, []);

  const updateNotifications = useCallback((patch: Partial<NotificationSettingsDto>) => {
    setDraft((prev) =>
      prev ? { ...prev, notifications: { ...prev.notifications, ...patch } } : prev,
    );
  }, []);

  const updateFeatures = useCallback((patch: Partial<FeatureSettingsDto>) => {
    setDraft((prev) => (prev ? { ...prev, features: { ...prev.features, ...patch } } : prev));
  }, []);

  const updatePlanning = useCallback((patch: Partial<PlanningSettingsDto>) => {
    setDraft((prev) => (prev ? { ...prev, planning: { ...prev.planning, ...patch } } : prev));
  }, []);

  const updateNudgeRule = useCallback((kind: NudgeRuleKindDto, patch: Partial<NudgeRuleSettingsDto>) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const rules = prev.planning.nudge_rules.map((rule) =>
        rule.kind === kind ? { ...rule, ...patch } : rule,
      );
      return { ...prev, planning: { ...prev.planning, nudge_rules: rules } };
    });
  }, []);

  const toggleChannel = useCallback((channel: ReminderChannelDto, enabled: boolean) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const current = new Set(prev.notifications.channels);
      if (enabled) current.add(channel);
      else current.delete(channel);
      const channels = CHANNEL_OPTIONS.map((opt) => opt.value).filter((value) => current.has(value));
      return {
        ...prev,
        notifications: {
          ...prev.notifications,
          channels,
          reminder_defaults: {
            ...prev.notifications.reminder_defaults,
            channels:
              prev.notifications.reminder_defaults.channels.length > 0
                ? CHANNEL_OPTIONS.map((opt) => opt.value).filter((value) => current.has(value))
                : prev.notifications.reminder_defaults.channels,
          },
        },
      };
    });
  }, []);

  const handleSave = useCallback(async () => {
    if (!settings || !draft || saving) return;
    const patch = buildPatch(settings, draft);
    if (!patch) {
      showToast("info", "No changes to save");
      return;
    }
    setSaving(true);
    setFormError(null);
    setFieldErrors({});
    try {
      const result = await saveSettings(patch);
      if (!result) {
        setFormError("Could not save settings. Try again.");
        return;
      }
      showToast("success", "Saved");
    } catch (error) {
      if (error instanceof ApiError) {
        setFormError(error.message);
        if (error.fields) setFieldErrors(error.fields);
      } else {
        setFormError(error instanceof Error ? error.message : "Could not save settings");
      }
    } finally {
      setSaving(false);
    }
  }, [settings, draft, saving, saveSettings, showToast]);

  const handleReset = useCallback(() => {
    if (!settings) return;
    setDraft(cloneSettings(settings));
    setFieldErrors({});
    setFormError(null);
  }, [settings]);

  if (settingsLoading && !draft) {
    return (
      <SettingsShell
        title="Settings"
        description="Application preferences"
        section="general"
        onNavigateSection={(next) => onNavigateSection(next)}
      >
        <p className="text-sm text-on-surface-muted">Loading settings…</p>
      </SettingsShell>
    );
  }

  if ((settingsError || !draft) && !settingsLoading) {
    return (
      <SettingsShell
        title="Settings"
        description="Application preferences"
        section="general"
        onNavigateSection={(next) => onNavigateSection(next)}
      >
        <StatusBanner kind="error">
          {settingsError ?? "Settings are unavailable."}{" "}
          <button
            type="button"
            className="font-medium text-accent-foreground underline"
            onClick={() => void refreshSettings()}
          >
            Retry
          </button>
        </StatusBanner>
      </SettingsShell>
    );
  }

  if (!draft) return null;

  const workHours = draft.planning.work_hours ?? null;

  return (
    <SettingsShell
      title="Settings"
      description="Application preferences stored on the server"
      section="general"
      onNavigateSection={(next) => onNavigateSection(next)}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!dirty || saving}
            onClick={handleReset}
            className={secondaryButtonClass(!dirty || saving)}
          >
            Reset
          </button>
          <button
            type="button"
            disabled={!dirty || saving}
            onClick={() => void handleSave()}
            className={primaryButtonClass(!dirty || saving)}
          >
            {saving ? "Saving…" : "Save changes"}
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        {(formError || Object.keys(fieldErrors).length > 0) && (
          <StatusBanner kind="error">
            {formError ?? "Some fields need attention before saving."}
          </StatusBanner>
        )}

        <div className="overflow-x-auto">
          <SegmentedControl
            label="Settings category"
            options={SETTINGS_TABS.map((item) => ({ value: item.id, label: item.label }))}
            value={tab}
            onChange={setTab}
          />
        </div>

        {tab === "appearance" && (
          <SettingsCard title="Appearance" description="Theme, accent, density, and motion">
            <SelectField
              id="settings-theme"
              label="Theme"
              value={draft.appearance.theme}
              options={THEME_OPTIONS}
              onChange={(value) =>
                updateAppearance({ theme: value as AppearanceSettingsDto["theme"] })
              }
              error={fieldErrors["appearance.theme"] ?? fieldErrors.theme}
            />
            <SelectField
              id="settings-accent"
              label="Accent color"
              value={draft.appearance.accent}
              options={ACCENT_OPTIONS}
              onChange={(value) =>
                updateAppearance({ accent: value as AppearanceSettingsDto["accent"] })
              }
              error={fieldErrors["appearance.accent"] ?? fieldErrors.accent}
            />
            <SelectField
              id="settings-density"
              label="Density"
              value={draft.appearance.density}
              options={DENSITY_OPTIONS}
              onChange={(value) =>
                updateAppearance({ density: value as AppearanceSettingsDto["density"] })
              }
              error={fieldErrors["appearance.density"] ?? fieldErrors.density}
            />
            <SelectField
              id="settings-font-size"
              label="Font size"
              value={draft.appearance.font_size}
              options={FONT_SIZE_OPTIONS}
              onChange={(value) =>
                updateAppearance({ font_size: value as AppearanceSettingsDto["font_size"] })
              }
              error={fieldErrors["appearance.font_size"] ?? fieldErrors.font_size}
            />
            <ToggleField
              id="settings-reduced-motion"
              label="Reduced motion"
              description="Minimize animations and transitions"
              checked={draft.appearance.reduced_motion}
              onChange={(checked) => updateAppearance({ reduced_motion: checked })}
            />
          </SettingsCard>
        )}

        {tab === "date-time" && (
          <SettingsCard title="Date & Time" description="Calendar and clock preferences">
            <SelectField
              id="settings-week-start"
              label="Week starts on"
              value={draft.date_time.week_start}
              options={WEEK_START_OPTIONS}
              onChange={(value) =>
                updateDateTime({ week_start: value as DateTimeSettingsDto["week_start"] })
              }
              error={fieldErrors["date_time.week_start"] ?? fieldErrors.week_start}
            />
            <Field
              id="settings-time-zone"
              label="Time zone"
              hint="IANA time zone identifier (for example America/New_York)"
              error={fieldErrors["date_time.time_zone"] ?? fieldErrors.time_zone}
            >
              <TextInput
                id="settings-time-zone"
                value={draft.date_time.time_zone}
                onChange={(value) => updateDateTime({ time_zone: value })}
                error={fieldErrors["date_time.time_zone"] ?? fieldErrors.time_zone}
              />
            </Field>
            <SelectField
              id="settings-calendar-default"
              label="Calendar default"
              value={draft.date_time.calendar_default}
              options={CALENDAR_DEFAULT_OPTIONS}
              onChange={(value) =>
                updateDateTime({
                  calendar_default: value as DateTimeSettingsDto["calendar_default"],
                })
              }
            />
            <SelectField
              id="settings-date-format"
              label="Date format"
              value={draft.date_time.date_format}
              options={DATE_FORMAT_OPTIONS}
              onChange={(value) =>
                updateDateTime({ date_format: value as DateTimeSettingsDto["date_format"] })
              }
            />
            <SelectField
              id="settings-time-format"
              label="Time format"
              value={draft.date_time.time_format}
              options={TIME_FORMAT_OPTIONS}
              onChange={(value) =>
                updateDateTime({ time_format: value as DateTimeSettingsDto["time_format"] })
              }
            />
          </SettingsCard>
        )}

        {tab === "task-defaults" && (
          <SettingsCard title="Task Defaults" description="Values applied to new work">
            <SelectField
              id="settings-default-priority"
              label="Default priority"
              value={
                draft.task_defaults.default_priority == null
                  ? ""
                  : String(draft.task_defaults.default_priority)
              }
              options={PRIORITY_OPTIONS}
              onChange={(value) =>
                updateTaskDefaults({
                  default_priority: value === "" ? null : Number(value),
                })
              }
              error={fieldErrors["task_defaults.default_priority"]}
            />
            <SelectField
              id="settings-default-view"
              label="Default view"
              value={draft.task_defaults.default_view}
              options={VIEW_OPTIONS}
              onChange={(value) =>
                updateTaskDefaults({ default_view: value as TaskViewPresetDto })
              }
            />
            <Field
              id="settings-default-estimated"
              label="Default estimated minutes"
              hint="Leave blank for no default estimate"
              error={fieldErrors["task_defaults.default_estimated_minutes"]}
            >
              <TextInput
                id="settings-default-estimated"
                type="number"
                min={1}
                max={10080}
                inputMode="numeric"
                value={draft.task_defaults.default_estimated_minutes ?? ""}
                onChange={(value) =>
                  updateTaskDefaults({
                    default_estimated_minutes: value.trim() === "" ? null : Number(value),
                  })
                }
                error={fieldErrors["task_defaults.default_estimated_minutes"]}
              />
            </Field>
          </SettingsCard>
        )}

        {tab === "notifications" && (
          <SettingsCard title="Notifications" description="Reminder channels and defaults">
            <div className="space-y-3">
              <p className="text-sm font-medium text-on-surface">Channels</p>
              {CHANNEL_OPTIONS.map((channel) => (
                <ToggleField
                  key={channel.value}
                  id={`settings-channel-${channel.value}`}
                  label={channel.label}
                  checked={draft.notifications.channels.includes(channel.value)}
                  onChange={(checked) => toggleChannel(channel.value, checked)}
                />
              ))}
            </div>
            <ToggleField
              id="settings-sound-enabled"
              label="Sound enabled"
              description="Play notification sounds when the sound channel is active"
              checked={draft.notifications.sound_enabled}
              onChange={(checked) => updateNotifications({ sound_enabled: checked })}
            />
            <Field
              id="settings-default-lead"
              label="Default reminder lead (minutes)"
              hint="How far ahead of due times reminders fire by default"
              error={fieldErrors["notifications.reminder_defaults.default_lead_minutes"]}
            >
              <TextInput
                id="settings-default-lead"
                type="number"
                min={0}
                max={10080}
                inputMode="numeric"
                value={draft.notifications.reminder_defaults.default_lead_minutes ?? ""}
                onChange={(value) =>
                  updateNotifications({
                    reminder_defaults: {
                      ...draft.notifications.reminder_defaults,
                      default_lead_minutes: value.trim() === "" ? null : Number(value),
                    },
                  })
                }
              />
            </Field>
          </SettingsCard>
        )}

        {tab === "features" && (
          <SettingsCard
            title="Features"
            description="Visibility toggles only — turning a feature off never deletes data"
          >
            <ToggleField
              id="settings-feature-nudges"
              label="Smart Nudges"
              checked={draft.features.nudges_enabled}
              onChange={(checked) => updateFeatures({ nudges_enabled: checked })}
            />
            <ToggleField
              id="settings-feature-frog"
              label="Eat the Frog"
              checked={draft.features.eat_the_frog_enabled}
              onChange={(checked) => updateFeatures({ eat_the_frog_enabled: checked })}
            />
            <ToggleField
              id="settings-feature-jar"
              label="Task Jar"
              checked={draft.features.task_jar_enabled}
              onChange={(checked) => updateFeatures({ task_jar_enabled: checked })}
            />
            <ToggleField
              id="settings-feature-focus"
              label="Focus Mode"
              checked={draft.features.focus_mode_enabled}
              onChange={(checked) => updateFeatures({ focus_mode_enabled: checked })}
            />
            <ToggleField
              id="settings-feature-daily"
              label="Daily planning"
              checked={draft.features.daily_planning_enabled}
              onChange={(checked) => updateFeatures({ daily_planning_enabled: checked })}
            />
            <ToggleField
              id="settings-feature-weekly"
              label="Weekly review"
              checked={draft.features.weekly_review_enabled}
              onChange={(checked) => updateFeatures({ weekly_review_enabled: checked })}
            />
          </SettingsCard>
        )}

        {tab === "planning" && (
          <SettingsCard title="Planning" description="Capacity, work hours, and nudge rules">
            <Field
              id="settings-capacity"
              label="Daily capacity (minutes)"
              hint="Between 60 and 1440"
              error={fieldErrors["planning.capacity_minutes"] ?? fieldErrors.capacity_minutes}
            >
              <TextInput
                id="settings-capacity"
                type="number"
                min={60}
                max={1440}
                inputMode="numeric"
                value={draft.planning.capacity_minutes}
                onChange={(value) =>
                  updatePlanning({
                    capacity_minutes: value.trim() === "" ? draft.planning.capacity_minutes : Number(value),
                  })
                }
              />
            </Field>

            <ToggleField
              id="settings-work-hours-enabled"
              label="Limit planning to work hours"
              description="Optional start and end times in local minutes"
              checked={workHours !== null}
              onChange={(checked) =>
                updatePlanning({
                  work_hours: checked
                    ? { start_minute: 9 * 60, end_minute: 17 * 60 }
                    : null,
                })
              }
            />

            {workHours && (
              <div className="grid gap-4 sm:grid-cols-2">
                <Field id="settings-work-start" label="Work hours start">
                  <TextInput
                    id="settings-work-start"
                    type="time"
                    value={minutesToTimeInput(workHours.start_minute)}
                    onChange={(value) => {
                      const minutes = timeInputToMinutes(value);
                      if (minutes == null) return;
                      updatePlanning({
                        work_hours: { ...workHours, start_minute: minutes },
                      });
                    }}
                  />
                </Field>
                <Field id="settings-work-end" label="Work hours end">
                  <TextInput
                    id="settings-work-end"
                    type="time"
                    value={minutesToTimeInput(workHours.end_minute)}
                    onChange={(value) => {
                      const minutes = timeInputToMinutes(value);
                      if (minutes == null) return;
                      updatePlanning({
                        work_hours: { ...workHours, end_minute: minutes },
                      });
                    }}
                  />
                </Field>
              </div>
            )}

            <div className="space-y-3 border-t border-border pt-4">
              <p className="text-sm font-medium text-on-surface">Nudge rules</p>
              {draft.planning.nudge_rules.map((rule) => (
                <div
                  key={rule.kind}
                  className="flex flex-col gap-2 rounded-lg border border-border/70 px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
                >
                  <ToggleField
                    id={`settings-nudge-${rule.kind}`}
                    label={NUDGE_LABELS[rule.kind] ?? rule.kind}
                    checked={rule.enabled}
                    onChange={(checked) => updateNudgeRule(rule.kind, { enabled: checked })}
                  />
                  {rule.kind !== "empty_today" && (
                    <div className="sm:w-36">
                      <label
                        htmlFor={`settings-nudge-threshold-${rule.kind}`}
                        className="mb-1 block text-xs text-on-surface-muted"
                      >
                        Threshold
                      </label>
                      <TextInput
                        id={`settings-nudge-threshold-${rule.kind}`}
                        type="number"
                        min={0}
                        inputMode="numeric"
                        className="max-w-none"
                        value={rule.threshold ?? ""}
                        onChange={(value) =>
                          updateNudgeRule(rule.kind, {
                            threshold: value.trim() === "" ? null : Number(value),
                          })
                        }
                      />
                    </div>
                  )}
                </div>
              ))}
            </div>
          </SettingsCard>
        )}

        {tab === "keyboard" && (
          <SettingsCard
            title="Keyboard shortcuts"
            description="View-only list of current chords. Custom editing arrives later."
          >
            <div className="overflow-hidden rounded-lg border border-border">
              <table className="w-full text-left text-sm">
                <thead className="bg-surface-secondary text-on-surface-secondary">
                  <tr>
                    <th className="px-3 py-2 font-medium">Action</th>
                    <th className="px-3 py-2 font-medium">Chord</th>
                  </tr>
                </thead>
                <tbody>
                  {draft.keyboard_shortcuts.length === 0 ? (
                    <tr>
                      <td colSpan={2} className="px-3 py-4 text-on-surface-muted">
                        No shortcuts configured.
                      </td>
                    </tr>
                  ) : (
                    draft.keyboard_shortcuts.map((shortcut) => (
                      <tr key={`${shortcut.action}-${shortcut.chord}`} className="border-t border-border">
                        <td className="px-3 py-2 text-on-surface">
                          {formatShortcutAction(shortcut.action)}
                        </td>
                        <td className="px-3 py-2">
                          <kbd className="rounded border border-border bg-surface-secondary px-1.5 py-0.5 font-mono text-xs text-on-surface">
                            {shortcut.chord}
                          </kbd>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </SettingsCard>
        )}
      </div>
    </SettingsShell>
  );
}
