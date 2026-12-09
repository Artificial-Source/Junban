import type { NudgeRuleKindDto, PatchSettingsRequest } from "../api/client";

export const OPTIONAL_VIEWS = [
  { id: "calendar", label: "Calendar" },
  { id: "completed", label: "Completed" },
  { id: "stats", label: "Stats" },
  { id: "someday", label: "Someday" },
  { id: "cancelled", label: "Cancelled" },
  { id: "matrix", label: "Eisenhower Matrix" },
  { id: "dopamine-menu", label: "Quick Wins" },
] as const;

export const WORKSPACE_PRESETS = [
  {
    value: "minimal",
    label: "Minimal",
    description: "Hide optional views, nudges and keyboard chords.",
  },
  {
    value: "standard",
    label: "Standard",
    description: "Add Calendar, Completed, Stats and Someday, with overdue and deadline nudges.",
  },
  {
    value: "power",
    label: "Power",
    description:
      "Show every optional view, keyboard chords, all nudges and a morning Eat the Frog suggestion.",
  },
] as const;

export type WorkspacePreset = (typeof WORKSPACE_PRESETS)[number]["value"];

const NUDGE_KINDS: NudgeRuleKindDto[] = [
  "overdue",
  "approaching_deadline",
  "stale_task",
  "empty_today",
  "overloaded_day",
];

export function workspacePresetPatch(preset: WorkspacePreset): PatchSettingsRequest {
  const power = preset === "power";
  return {
    visible_views: power
      ? OPTIONAL_VIEWS.map(({ id }) => id)
      : preset === "standard"
        ? ["calendar", "completed", "stats", "someday"]
        : [],
    workflow: { chords_enabled: power, filters_enabled: power },
    ...(power && { frog_morning_only: true }),
    fields: {
      eat_the_frog_enabled: power,
      nudges_enabled: preset !== "minimal",
      ...(preset !== "minimal" && {
        enabled_nudges: power ? NUDGE_KINDS : ["overdue", "approaching_deadline"],
      }),
    },
  };
}
