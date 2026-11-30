import { useEffect, useRef, useState } from "react";
import type { CaptureShortcutDto } from "../api/types";
import {
  SettingRow,
  SettingsSection,
  SettingsStatusBanner,
  SettingsToggle,
} from "../views/settings/settingsComponents";
import { secondaryButtonClass } from "../views/settings/settingsHelpers";
import { desktop } from "./bridge";
import { useDesktopStatus } from "./DesktopStatus";

const DEFAULT_CAPTURE = "CmdOrCtrl+Shift+Space";

function readAccelerator(event: KeyboardEvent): string | null {
  const { code, ctrlKey, altKey, shiftKey, metaKey } = event;
  const primary = /^Key[A-Z]$/.test(code)
    ? code.slice(3)
    : /^Digit[0-9]$/.test(code)
      ? code.slice(5)
      : /^(Space|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|F([1-9]|1[0-9]|2[0-4]))$/.test(code)
        ? code
        : null;
  if (!primary || !(ctrlKey || altKey || shiftKey || metaKey)) return null;
  return [ctrlKey && "Ctrl", altKey && "Alt", shiftKey && "Shift", metaKey && "Super", primary]
    .filter(Boolean)
    .join("+");
}

export function DesktopCaptureShortcut({
  shortcut,
  refreshSettings,
  disabled,
}: {
  shortcut: CaptureShortcutDto;
  refreshSettings: () => Promise<void>;
  disabled: boolean;
}) {
  const { status, error: statusError, refresh } = useDesktopStatus() ?? {};
  const [verified, setVerified] = useState<{
    previous: CaptureShortcutDto;
    value: CaptureShortcutDto;
  } | null>(null);
  const current = verified?.previous === shortcut ? verified.value : shortcut;
  const [recording, setRecording] = useState(false);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const recordButton = useRef<HTMLButtonElement>(null);

  async function save(next: CaptureShortcutDto) {
    setPending(true);
    setFeedback(null);
    try {
      setVerified({ previous: shortcut, value: await desktop.setShortcut(next) });
      await refreshSettings();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Could not register this shortcut.");
    } finally {
      await refresh?.();
      setPending(false);
    }
  }

  useEffect(() => {
    if (!recording) return;
    const record = (event: KeyboardEvent) => {
      if (event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || event.isComposing) return;
      if (event.key === "Escape") {
        setRecording(false);
        setFeedback(null);
        recordButton.current?.focus();
        return;
      }
      if (["Control", "Shift", "Alt", "Meta"].includes(event.key)) return;
      const accelerator = readAccelerator(event);
      if (!accelerator) {
        setFeedback("Press a modifier and a letter, number, arrow, function key, or Space.");
        return;
      }
      setRecording(false);
      void save({ enabled: current.enabled, accelerator });
    };
    window.addEventListener("keydown", record, true);
    return () => window.removeEventListener("keydown", record, true);
  });

  const unavailable = status?.shortcut_available === false;
  const registered = status?.shortcut_registered === true;
  const busy = disabled || pending || !status || unavailable;
  return (
    <div className="mb-5 max-w-lg rounded-lg border border-border bg-surface-secondary p-4">
      <SettingsSection
        title="Quick Capture"
        description="Add a task even when the Junban workspace is closed."
      >
        {unavailable && (
          <SettingsStatusBanner kind="info">
            {status?.shortcut_reason ?? "Global shortcuts are not available on this desktop."} Use
            the tray, or bind <code>junban-desktop --quick-capture</code> in your desktop’s keyboard
            settings.
          </SettingsStatusBanner>
        )}
        {!unavailable && status?.shortcut_reason && (
          <SettingsStatusBanner kind="error">{status.shortcut_reason}</SettingsStatusBanner>
        )}
        {!status &&
          (statusError ? (
            <SettingsStatusBanner kind="error">
              {statusError}{" "}
              <button type="button" className="underline" onClick={() => void refresh?.()}>
                Retry status
              </button>
            </SettingsStatusBanner>
          ) : (
            <p role="status" className="text-sm text-on-surface-muted">
              Reading shortcut availability…
            </p>
          ))}
        <SettingRow label="Enable global shortcut">
          <SettingsToggle
            label="Enable global shortcut"
            enabled={registered}
            disabled={busy || recording}
            onToggle={() => void save({ ...current, enabled: !registered })}
          />
        </SettingRow>
        <div className="flex flex-wrap items-center gap-2">
          <kbd className="rounded border border-border bg-surface px-2 py-1 text-xs">
            {current.accelerator}
          </kbd>
          <button
            ref={recordButton}
            type="button"
            disabled={busy}
            aria-pressed={recording}
            className={secondaryButtonClass(busy)}
            onClick={() => {
              setFeedback(null);
              setRecording(!recording);
            }}
          >
            {recording ? "Cancel recording" : "Record shortcut"}
          </button>
          <button
            type="button"
            disabled={busy || recording || current.accelerator === DEFAULT_CAPTURE}
            className={secondaryButtonClass(
              busy || recording || current.accelerator === DEFAULT_CAPTURE,
            )}
            onClick={() => void save({ ...current, accelerator: DEFAULT_CAPTURE })}
          >
            Reset shortcut
          </button>
        </div>
        {recording && (
          <p role="status" className="text-xs text-on-surface-muted">
            Press your shortcut, or Esc to cancel.
          </p>
        )}
        {pending && (
          <p role="status" className="text-xs text-on-surface-muted">
            Saving shortcut…
          </p>
        )}
        {feedback && <SettingsStatusBanner kind="error">{feedback}</SettingsStatusBanner>}
      </SettingsSection>
    </div>
  );
}
