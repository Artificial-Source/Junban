import {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { getAllSettings, setAppSetting } from "../api/settings.js";
import { recordDiagnostic } from "../../utils/diagnostics.js";
import { createLogger } from "../../utils/logger.js";
import { sanitizeUrlsInTextForLogging } from "../../utils/url-sanitizer.js";
import { normalizeReminderOffset, type ReminderOffsetSetting } from "../utils/local-wall-time.js";
import { focusAfterRecoveryNoticeRemoval, RecoveryNoticePortal } from "./RecoveryNoticeContext.js";

const log = createLogger("settings");

export interface GeneralSettings {
  accent_color: string;
  density: "compact" | "default" | "comfortable";
  font_size: "small" | "default" | "large";
  reduce_animations: "true" | "false";
  week_start: "sunday" | "monday" | "saturday";
  date_format: "relative" | "short" | "long" | "iso";
  time_format: "12h" | "24h";
  default_priority: "none" | "p1" | "p2" | "p3" | "p4";
  confirm_delete: "true" | "false";
  start_view: string;
  sound_enabled: "true" | "false";
  sound_volume: string;
  sound_complete: "true" | "false";
  sound_create: "true" | "false";
  sound_delete: "true" | "false";
  sound_reminder: "true" | "false";
  notif_browser: "true" | "false";
  notif_toast: "true" | "false";
  notif_default_offset: ReminderOffsetSetting;
  calendar_default_mode: "day" | "week" | "month";
  font_family: "outfit" | "inter" | "system";
  feature_sections: "true" | "false";
  feature_kanban: "true" | "false";
  feature_deadlines: "true" | "false";
  feature_duration: "true" | "false";
  feature_someday: "true" | "false";
  feature_comments: "true" | "false";
  feature_stats: "true" | "false";
  feature_chords: "true" | "false";
  feature_cancelled: "true" | "false";
  feature_matrix: "true" | "false";
  feature_calendar: "true" | "false";
  feature_filters_labels: "true" | "false";
  feature_completed: "true" | "false";
  sidebar_nav_order: string;
  sidebar_favorite_views: string;
  sidebar_section_order: string;
  daily_capacity_minutes: string;
  nudge_enabled: "true" | "false";
  nudge_overdue_alert: "true" | "false";
  nudge_deadline_approaching: "true" | "false";
  nudge_stale_tasks: "true" | "false";
  nudge_empty_today: "true" | "false";
  nudge_overloaded_day: "true" | "false";
  quick_capture_hotkey: string;
  quick_capture_enabled: "true" | "false";
  eat_the_frog_enabled: "true" | "false";
  eat_the_frog_morning_only: "true" | "false";
  feature_dopamine_menu: "true" | "false";
  community_plugins_enabled: "true" | "false";
}

export const DEFAULT_SETTINGS: GeneralSettings = {
  accent_color: "#3b82f6",
  density: "default",
  font_size: "default",
  reduce_animations: "false",
  week_start: "sunday",
  date_format: "relative",
  time_format: "12h",
  default_priority: "none",
  confirm_delete: "true",
  start_view: "inbox",
  sound_enabled: "true",
  sound_volume: "70",
  sound_complete: "true",
  sound_create: "true",
  sound_delete: "true",
  sound_reminder: "true",
  notif_browser: "false",
  notif_toast: "true",
  notif_default_offset: "0",
  calendar_default_mode: "week",
  font_family: "outfit",
  feature_sections: "true",
  feature_kanban: "true",
  feature_deadlines: "true",
  feature_duration: "true",
  feature_someday: "false",
  feature_comments: "true",
  feature_stats: "false",
  feature_chords: "false",
  feature_cancelled: "false",
  feature_matrix: "false",
  feature_calendar: "false",
  feature_filters_labels: "false",
  feature_completed: "false",
  sidebar_nav_order: "",
  sidebar_favorite_views: "",
  sidebar_section_order: "",
  daily_capacity_minutes: "480",
  nudge_enabled: "false",
  nudge_overdue_alert: "false",
  nudge_deadline_approaching: "false",
  nudge_stale_tasks: "false",
  nudge_empty_today: "false",
  nudge_overloaded_day: "false",
  quick_capture_hotkey: "CmdOrCtrl+Shift+Space",
  quick_capture_enabled: "true",
  eat_the_frog_enabled: "false",
  eat_the_frog_morning_only: "false",
  feature_dopamine_menu: "false",
  community_plugins_enabled: "false",
};

const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof GeneralSettings)[];
const VALID_NOTIFICATION_OFFSETS = new Set(["0", "5", "15", "30", "60"]);
const ENUM_SETTING_VALUES: Partial<Record<keyof GeneralSettings, ReadonlySet<string>>> = {
  density: new Set(["compact", "default", "comfortable"]),
  font_size: new Set(["small", "default", "large"]),
  week_start: new Set(["sunday", "monday", "saturday"]),
  date_format: new Set(["relative", "short", "long", "iso"]),
  time_format: new Set(["12h", "24h"]),
  default_priority: new Set(["none", "p1", "p2", "p3", "p4"]),
  calendar_default_mode: new Set(["day", "week", "month"]),
  font_family: new Set(["outfit", "inter", "system"]),
};

function isValidPersistedSetting(key: keyof GeneralSettings, value: string): boolean {
  if (typeof value !== "string") return false;
  const defaultValue = DEFAULT_SETTINGS[key];
  if (defaultValue === "true" || defaultValue === "false") {
    return value === "true" || value === "false";
  }
  if (key === "notif_default_offset") return VALID_NOTIFICATION_OFFSETS.has(value);
  if (key === "accent_color") return /^#[0-9a-f]{6}$/i.test(value);
  if (key === "sound_volume") {
    const volume = Number(value);
    return Number.isFinite(volume) && volume >= 0 && volume <= 100;
  }
  return ENUM_SETTING_VALUES[key]?.has(value) ?? true;
}

function validatedPersistedSettings(allSettings: Record<string, string>): GeneralSettings {
  const next = { ...DEFAULT_SETTINGS };
  for (const key of SETTING_KEYS) {
    if (key in allSettings && isValidPersistedSetting(key, allSettings[key])) {
      (next as Record<keyof GeneralSettings, string>)[key] =
        key === "notif_default_offset"
          ? normalizeReminderOffset(allSettings[key])
          : allSettings[key];
    }
  }
  return next;
}

export type SettingsHydrationStatus = "loading" | "ready" | "error";

export type SettingWriteOutcome<K extends keyof GeneralSettings = keyof GeneralSettings> =
  | { ok: true; key: K; value: GeneralSettings[K] }
  | { ok: false; key: K; value: GeneralSettings[K]; error: string };

export type SettingWriteState =
  | { status: "pending"; value: GeneralSettings[keyof GeneralSettings] }
  | { status: "retrying"; value: GeneralSettings[keyof GeneralSettings]; error: string }
  | { status: "error"; value: GeneralSettings[keyof GeneralSettings]; error: string };

export interface SettingsContextValue {
  /** UI settings; safe defaults remain renderable when hydration fails. */
  settings: GeneralSettings;
  /** Last fully hydrated persisted settings, or null while delivery must stay paused. */
  authoritativeSettings: GeneralSettings | null;
  loaded: boolean;
  hydrationStatus: SettingsHydrationStatus;
  hydrationError: string | null;
  /** Per-key optimistic write state. Missing keys have no pending or failed write. */
  settingWriteStates: Partial<Record<keyof GeneralSettings, SettingWriteState>>;
  updateSetting: <K extends keyof GeneralSettings>(
    key: K,
    value: GeneralSettings[K],
  ) => Promise<SettingWriteOutcome<K>>;
  /** Retry the exact value retained by the latest failed write for this key. */
  retrySetting: <K extends keyof GeneralSettings>(key: K) => Promise<SettingWriteOutcome<K> | null>;
  /** Fetch, validate, apply, and return one exact persisted snapshot. */
  refreshSettings: () => Promise<GeneralSettings>;
}

const SettingsContext = createContext<SettingsContextValue>({
  settings: DEFAULT_SETTINGS,
  authoritativeSettings: null,
  loaded: false,
  hydrationStatus: "loading",
  hydrationError: null,
  settingWriteStates: {},
  updateSetting: async (key, value) => ({ ok: true, key, value }),
  retrySetting: async () => null,
  refreshSettings: async () => DEFAULT_SETTINGS,
});

/** Darken a hex color by reducing lightness in HSL space. */
function darkenColor(hex: string, amount: number): string {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  let l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }

  l = Math.max(0, l - amount);

  const hue2rgb = (p: number, q: number, t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };

  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const rr = Math.round(hue2rgb(p, q, h + 1 / 3) * 255);
  const gg = Math.round(hue2rgb(p, q, h) * 255);
  const bb = Math.round(hue2rgb(p, q, h - 1 / 3) * 255);

  return `#${rr.toString(16).padStart(2, "0")}${gg.toString(16).padStart(2, "0")}${bb.toString(16).padStart(2, "0")}`;
}

function applyAccentColor(color: string) {
  document.documentElement.style.setProperty("--color-accent", color);
  document.documentElement.style.setProperty("--color-accent-hover", darkenColor(color, 0.08));
}

function applyDensity(density: GeneralSettings["density"]) {
  const el = document.documentElement;
  el.classList.remove("density-compact", "density-comfortable");
  if (density === "compact") el.classList.add("density-compact");
  else if (density === "comfortable") el.classList.add("density-comfortable");
}

function applyFontSize(size: GeneralSettings["font_size"]) {
  const el = document.documentElement;
  el.classList.remove("font-small", "font-large");
  if (size === "small") el.classList.add("font-small");
  else if (size === "large") el.classList.add("font-large");
}

function applyReduceAnimations(reduce: GeneralSettings["reduce_animations"]) {
  const el = document.documentElement;
  el.classList.toggle("reduce-motion", reduce === "true");
}

function applyFontFamily(family: GeneralSettings["font_family"]) {
  const fonts: Record<GeneralSettings["font_family"], string> = {
    outfit: '"Outfit", ui-sans-serif, system-ui, sans-serif',
    inter: '"Inter", ui-sans-serif, system-ui, sans-serif',
    system: "ui-sans-serif, system-ui, -apple-system, sans-serif",
  };
  document.documentElement.style.setProperty("--font-sans", fonts[family]);
}

function applyVisualSettings(settings: GeneralSettings): void {
  applyAccentColor(settings.accent_color);
  applyDensity(settings.density);
  applyFontSize(settings.font_size);
  applyReduceAnimations(settings.reduce_animations);
  applyFontFamily(settings.font_family);
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<GeneralSettings>(DEFAULT_SETTINGS);
  const [authoritativeSettings, setAuthoritativeSettings] = useState<GeneralSettings | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [hydrationStatus, setHydrationStatus] = useState<SettingsHydrationStatus>("loading");
  const [hydrationError, setHydrationError] = useState<string | null>(null);
  const [hydrationRetryPending, setHydrationRetryPending] = useState(false);
  const [settingWriteStates, setSettingWriteStates] = useState<
    Partial<Record<keyof GeneralSettings, SettingWriteState>>
  >({});
  const settingWriteStatesRef = useRef(settingWriteStates);
  const loadSequence = useRef(0);
  const localWriteSequence = useRef(0);
  const latestKeyWriteSequence = useRef<Partial<Record<keyof GeneralSettings, number>>>({});
  const writeTail = useRef<Promise<void> | null>(null);

  const updateWriteStates = useCallback(
    (
      updater: (
        current: Partial<Record<keyof GeneralSettings, SettingWriteState>>,
      ) => Partial<Record<keyof GeneralSettings, SettingWriteState>>,
    ) => {
      setSettingWriteStates((current) => {
        const next = updater(current);
        settingWriteStatesRef.current = next;
        return next;
      });
    },
    [],
  );

  const loadSettings = useCallback(
    async (
      shouldApply: () => boolean = () => true,
      recoveryRetry = false,
    ): Promise<GeneralSettings> => {
      const hydrationSequence = ++loadSequence.current;
      if (shouldApply()) {
        if (recoveryRetry) setHydrationRetryPending(true);
        else {
          setHydrationStatus("loading");
          setHydrationError(null);
        }
      }
      try {
        let next: GeneralSettings;
        // A refresh starts only after already-requested writes settle. If a new
        // local write starts while the read is in flight, discard that response
        // and read again after the newer write. This keeps both UI and worker
        // snapshots from moving behind acknowledged local state.
        for (;;) {
          const writeSequence = localWriteSequence.current;
          await writeTail.current;
          if (writeSequence !== localWriteSequence.current) continue;
          try {
            const allSettings = await getAllSettings();
            if (writeSequence !== localWriteSequence.current) continue;
            next = validatedPersistedSettings(allSettings);
            break;
          } catch (error) {
            if (writeSequence !== localWriteSequence.current) continue;
            throw error;
          }
        }

        // A superseded caller must not authorize work from an older response.
        // The newest hydration alone may update state or return a worker-usable
        // snapshot; stale sequences fail closed without changing the alert.
        if (hydrationSequence !== loadSequence.current) {
          throw new Error("Settings refresh was superseded by a newer request");
        }
        if (shouldApply()) {
          setSettings(next);
          setAuthoritativeSettings(next);
          applyVisualSettings(next);
          setLoaded(true);
          setHydrationStatus("ready");
        }
        return next;
      } catch (err) {
        if (shouldApply() && hydrationSequence === loadSequence.current) {
          const error = err instanceof Error ? err.message : String(err);
          log.warn("Failed to load settings, using defaults", { error });
          recordDiagnostic(
            "settings",
            "Persisted settings could not be hydrated; reminder delivery is paused",
            { error },
            "warn",
          );
          setSettings(DEFAULT_SETTINGS);
          setAuthoritativeSettings(null);
          applyVisualSettings(DEFAULT_SETTINGS);
          setLoaded(true);
          setHydrationError(error);
          setHydrationStatus("error");
        }
        throw err;
      } finally {
        if (recoveryRetry) setHydrationRetryPending(false);
      }
    },
    [],
  );

  // Load all settings on mount via single batch fetch.
  useEffect(() => {
    let mounted = true;
    void loadSettings(() => mounted).catch(() => undefined);
    return () => {
      mounted = false;
    };
  }, [loadSettings]);

  const updateSetting = useCallback(
    <K extends keyof GeneralSettings>(
      key: K,
      value: GeneralSettings[K],
      retryError?: string,
    ): Promise<SettingWriteOutcome<K>> => {
      const writeSequence = ++localWriteSequence.current;
      latestKeyWriteSequence.current[key] = writeSequence;
      updateWriteStates((current) => ({
        ...current,
        [key]: retryError
          ? { status: "retrying", value, error: retryError }
          : { status: "pending", value },
      }));
      setSettings((prev) => {
        const next = { ...prev, [key]: value };
        if (key === "accent_color") applyAccentColor(value as string);
        if (key === "density") applyDensity(value as GeneralSettings["density"]);
        if (key === "font_size") applyFontSize(value as GeneralSettings["font_size"]);
        if (key === "reduce_animations")
          applyReduceAnimations(value as GeneralSettings["reduce_animations"]);
        if (key === "font_family") applyFontFamily(value as GeneralSettings["font_family"]);
        return next;
      });

      // Serialize writes in invocation order. Later writes join a settled tail,
      // so one rejection does not block the queue and responses remain ordered.
      const prior = writeTail.current;
      const persisted = prior
        ? prior.then(() => setAppSetting(key, String(value)))
        : setAppSetting(key, String(value));
      const settled = persisted.catch(() => undefined);
      writeTail.current = settled;
      void settled.finally(() => {
        if (writeTail.current === settled) writeTail.current = null;
      });

      return persisted.then<SettingWriteOutcome<K>, SettingWriteOutcome<K>>(
        () => {
          // Delivery consumes only acknowledged values. An older acknowledged
          // value can be authoritative while a newer optimistic write is pending.
          setAuthoritativeSettings((current) => (current ? { ...current, [key]: value } : current));
          if (latestKeyWriteSequence.current[key] === writeSequence) {
            updateWriteStates((current) => {
              const next = { ...current };
              delete next[key];
              return next;
            });
          }
          return { ok: true, key, value };
        },
        (err: unknown) => {
          const error = sanitizeUrlsInTextForLogging(
            err instanceof Error ? err.message : String(err),
          );
          log.error("Failed to persist setting", { key, error });
          recordDiagnostic("settings", "A setting write failed", { key, error }, "warn");
          if (latestKeyWriteSequence.current[key] === writeSequence) {
            updateWriteStates((current) => ({
              ...current,
              [key]: { status: "error", value, error },
            }));
          }
          return { ok: false, key, value, error };
        },
      );
    },
    [updateWriteStates],
  );

  const retrySetting = useCallback(
    <K extends keyof GeneralSettings>(key: K): Promise<SettingWriteOutcome<K> | null> => {
      const failed = settingWriteStatesRef.current[key];
      if (!failed || failed.status !== "error") return Promise.resolve(null);
      return updateSetting(key, failed.value as GeneralSettings[K], failed.error);
    },
    [updateSetting],
  );

  const contextValue = useMemo(
    () => ({
      settings,
      authoritativeSettings,
      loaded,
      hydrationStatus,
      hydrationError,
      settingWriteStates,
      updateSetting,
      retrySetting,
      refreshSettings: () => loadSettings(),
    }),
    [
      settings,
      authoritativeSettings,
      loaded,
      hydrationStatus,
      hydrationError,
      settingWriteStates,
      updateSetting,
      retrySetting,
      loadSettings,
    ],
  );

  return (
    <SettingsContext.Provider value={contextValue}>
      {hydrationStatus === "error" && (
        <RecoveryNoticePortal>
          <div
            role={hydrationRetryPending ? "status" : "alert"}
            aria-busy={hydrationRetryPending || undefined}
            className="pointer-events-auto flex items-start justify-between gap-4 rounded-xl border border-amber-400/60 bg-amber-950 px-4 py-3 text-sm text-amber-50 shadow-xl"
          >
            <span>
              {hydrationRetryPending
                ? "Retrying persisted settings."
                : "Junban could not load persisted settings. Defaults are shown, but reminder delivery is paused to avoid using the wrong channels."}
              {hydrationError && !hydrationRetryPending ? ` ${hydrationError}` : ""}
            </span>
            <button
              type="button"
              className="shrink-0 rounded bg-white/10 px-2 py-1 font-medium hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-wait disabled:opacity-60"
              onClick={() => {
                void loadSettings(() => true, true)
                  .then(() => focusAfterRecoveryNoticeRemoval())
                  .catch(() => undefined);
              }}
              disabled={hydrationRetryPending}
            >
              Retry settings
            </button>
          </div>
        </RecoveryNoticePortal>
      )}
      {Object.keys(settingWriteStates).length > 0 && (
        <RecoveryNoticePortal>
          <div className="pointer-events-auto space-y-2">
            {(
              Object.entries(settingWriteStates) as [keyof GeneralSettings, SettingWriteState][]
            ).map(([key, state]) => (
              <div
                key={key}
                role={state.status === "error" ? "alert" : "status"}
                aria-busy={state.status === "retrying" || undefined}
                className={`rounded-lg border px-3 py-2 text-sm shadow-lg ${
                  state.status === "error"
                    ? "border-error/40 bg-surface text-error"
                    : "border-border bg-surface text-on-surface-secondary"
                }`}
              >
                <div className="flex items-center justify-between gap-3">
                  <span>
                    {state.status === "pending"
                      ? "Saving"
                      : state.status === "retrying"
                        ? "Retrying"
                        : "Could not save"}{" "}
                    {String(key).replaceAll("_", " ")}.
                    {state.status === "error" ? ` ${state.error}` : ""}
                  </span>
                  {(state.status === "error" || state.status === "retrying") && (
                    <button
                      type="button"
                      disabled={state.status === "retrying"}
                      className="shrink-0 rounded border border-current px-2 py-1 font-medium hover:bg-error/10 disabled:cursor-wait disabled:opacity-60"
                      onClick={() => {
                        void retrySetting(key).then((outcome) => {
                          if (outcome?.ok) focusAfterRecoveryNoticeRemoval();
                        });
                      }}
                    >
                      Retry
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </RecoveryNoticePortal>
      )}
      {children}
    </SettingsContext.Provider>
  );
}

export function useGeneralSettings() {
  return useContext(SettingsContext);
}
