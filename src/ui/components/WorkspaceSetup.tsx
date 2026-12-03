import { useId, useRef, useState } from "react";
import type { AppSettingsResponse, PatchSettingsRequest } from "../api/client";
import {
  WORKSPACE_PRESETS,
  workspacePresetPatch,
  type WorkspacePreset,
} from "../lib/workspacePresets";
import {
  ColorSwatchPicker,
  SettingsSegmentedControl,
  SettingsStatusBanner,
} from "../views/settings/settingsComponents";
import { primaryButtonClass } from "../views/settings/settingsHelpers";

interface SaveState {
  settings: AppSettingsResponse | null;
  settingsLoading: boolean;
  settingsError: string | null;
  refreshSettings: () => void;
  savingKey: string | null;
  savePatch: (key: string, patch: PatchSettingsRequest) => Promise<boolean>;
}
type Appearance = AppSettingsResponse["appearance"];
const THEMES = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "nord", label: "Nord" },
] satisfies { value: Appearance["theme"]; label: string }[];
const ACCENTS = [
  "#3b82f6",
  "#8b5cf6",
  "#ec4899",
  "#f59e0b",
  "#10b981",
  "#ef4444",
  "#f97316",
  "#06b6d4",
];

interface SetupProps {
  state: SaveState;
  onOpenAiSettings: () => void;
  onFinish?: () => void;
}

export function WorkspaceSetup({ state, onOpenAiSettings, onFinish }: SetupProps) {
  const [open, setOpen] = useState(false);
  const details = useRef<HTMLDetailsElement>(null);
  const finish = (openAi: boolean) => {
    if (!details.current?.open) return;
    details.current.open = false;
    details.current.querySelector("summary")?.focus();
    onFinish?.();
    if (openAi) onOpenAiSettings();
  };

  return (
    <details ref={details} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary
        onClick={(event) => {
          if (state.savingKey === "workspace-setup") event.preventDefault();
        }}
        className="w-fit cursor-pointer rounded py-2 text-sm font-medium text-on-surface-secondary hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        Set up workspace
      </summary>
      {open &&
        (state.settings ? (
          <SetupForm settings={state.settings} state={state} finish={finish} />
        ) : state.settingsLoading ? (
          <p role="status" className="text-sm text-on-surface-muted">
            Loading settings…
          </p>
        ) : (
          <SettingsStatusBanner kind="error">
            {state.settingsError ?? "Settings are unavailable."}{" "}
            <button
              type="button"
              className="underline"
              onClick={() => void state.refreshSettings()}
            >
              Retry
            </button>
          </SettingsStatusBanner>
        ))}
    </details>
  );
}

function SetupForm({
  settings,
  state,
  finish,
}: {
  settings: AppSettingsResponse;
  state: SaveState;
  finish: (openAi: boolean) => void;
}) {
  const [theme, setTheme] = useState<Appearance["theme"]>();
  const [accent, setAccent] = useState<string>();
  const [preset, setPreset] = useState<WorkspacePreset>();
  const [openAi, setOpenAi] = useState(false);
  const name = useId();
  const busy = state.savingKey !== null;
  const appearanceChanged =
    (theme !== undefined && theme !== settings.appearance.theme) ||
    (accent !== undefined && accent !== settings.appearance.accent);
  async function apply() {
    if (appearanceChanged || preset) {
      const patch = preset ? workspacePresetPatch(preset) : {};
      const ok = await state.savePatch("workspace-setup", {
        ...patch,
        fields: {
          ...patch.fields,
          ...(theme !== undefined && theme !== settings.appearance.theme && { theme }),
          ...(accent !== undefined && accent !== settings.appearance.accent && { accent }),
        },
      });
      if (!ok) return;
    }
    finish(openAi);
  }

  return (
    <form
      aria-label="Workspace setup"
      className="max-w-md border-t border-border pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        void apply();
      }}
    >
      <fieldset disabled={busy} className="space-y-4">
        <legend className="sr-only">Workspace choices</legend>
        <div className="space-y-1.5">
          <p className="text-sm text-on-surface">Color scheme</p>
          <SettingsSegmentedControl
            label="Color scheme"
            options={THEMES}
            value={theme ?? settings.appearance.theme}
            onChange={setTheme}
          />
        </div>
        <ColorSwatchPicker
          label="Accent color"
          colors={ACCENTS}
          value={accent ?? settings.appearance.accent}
          onChange={setAccent}
        />
        <fieldset className="space-y-2">
          <legend className="mb-1 text-sm font-medium text-on-surface">Workspace preset</legend>
          {WORKSPACE_PRESETS.map(({ value, label, description }) => (
            <label
              key={value}
              className="flex cursor-pointer items-baseline gap-2 text-sm text-on-surface"
            >
              <input
                type="radio"
                name={name}
                value={value}
                checked={value === preset}
                onChange={() => setPreset(value)}
                aria-describedby={`${name}-${value}`}
                aria-label={label}
                className="accent-accent-action"
              />
              <span>
                {label}
                <span id={`${name}-${value}`} className="block text-xs text-on-surface-muted">
                  {description}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        <label className="flex items-center gap-2 text-sm text-on-surface">
          <input
            type="checkbox"
            checked={openAi}
            onChange={(event) => setOpenAi(event.target.checked)}
            className="accent-accent-action"
          />
          Open AI settings when finished
        </label>
        <button type="submit" className={primaryButtonClass(busy)}>
          {busy ? "Saving…" : appearanceChanged || preset ? "Save setup" : "Done"}
        </button>
      </fieldset>
    </form>
  );
}
