import { useState } from "react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { SettingsStatusBanner } from "../views/settings/settingsComponents";
import { primaryButtonClass, secondaryButtonClass } from "../views/settings/settingsHelpers";
import { desktop, type DesktopUpdate } from "./bridge";
import { useDesktopStatus } from "./DesktopStatus";

const credits = [
  ["React", "https://react.dev", "Task views and settings"],
  ["Lucide", "https://lucide.dev", "Interface icons"],
  ["Axum", "https://github.com/tokio-rs/axum", "Rust web server"],
  ["SQLite", "https://sqlite.org", "Local workspace storage"],
  ["Tauri", "https://tauri.app", "Desktop application"],
  ["Third-party licenses", "/licenses/THIRD-PARTY.txt", "Package notices and attributions"],
] as const;

export function SoftwareCredits() {
  return (
    <details className="border-t border-border pt-3 text-sm">
      <summary className="w-fit cursor-pointer rounded py-1 font-semibold text-on-surface hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-focus">
        Open source credits
      </summary>
      <ul className="mt-2 space-y-2">
        {credits.map(([name, url, contribution]) => (
          <li key={name}>
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded font-medium text-accent-foreground underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-focus"
            >
              {name}
            </a>
            <span className="ml-2 text-on-surface-muted">{contribution}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function DesktopAbout() {
  const { status, error: statusError, refresh } = useDesktopStatus() ?? {};
  const [update, setUpdate] = useState<DesktopUpdate | null>(null);
  const [upToDate, setUpToDate] = useState(false);
  const [pending, setPending] = useState<"check" | "install" | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function check() {
    setPending("check");
    setUpdate(null);
    setUpToDate(false);
    setError(null);
    try {
      const available = await desktop.checkUpdate();
      setUpdate(available);
      setUpToDate(available === null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not check for an update.");
    } finally {
      setPending(null);
    }
  }

  async function install() {
    setPending("install");
    setError(null);
    try {
      await desktop.installUpdate();
    } catch (err) {
      setConfirm(false);
      setUpdate(null);
      setPending(null);
      setError(err instanceof Error ? err.message : "Could not install the update.");
    }
  }

  return (
    <section className="max-w-lg space-y-4 text-sm text-on-surface">
      <h2 className="text-lg font-semibold">About Junban</h2>
      {!status && !statusError && (
        <p role="status" className="text-on-surface-muted">
          Reading desktop status…
        </p>
      )}
      {statusError && (
        <SettingsStatusBanner kind="error">
          {statusError}{" "}
          <button type="button" className="underline" onClick={() => void refresh?.()}>
            Retry status
          </button>
        </SettingsStatusBanner>
      )}
      {status?.update_configured === false && (
        <p className="text-on-surface-muted">Updates are not configured for this installation.</p>
      )}
      {status?.update_configured && (
        <>
          <h3 className="font-semibold">Software updates</h3>
          <button
            type="button"
            disabled={pending !== null}
            className={secondaryButtonClass(pending !== null)}
            onClick={() => void check()}
          >
            {pending === "check" ? "Checking…" : "Check for updates"}
          </button>
          {upToDate && (
            <SettingsStatusBanner kind="info">No update is available.</SettingsStatusBanner>
          )}
          {update && (
            <div className="space-y-3 rounded-lg border border-border bg-surface-secondary p-4">
              <h4 className="font-medium">Junban {update.version} is available</h4>
              {update.notes && (
                <p className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-on-surface-secondary">
                  {update.notes}
                </p>
              )}
              <button
                type="button"
                disabled={pending !== null}
                className={primaryButtonClass(pending !== null)}
                onClick={() => setConfirm(true)}
              >
                Install update…
              </button>
            </div>
          )}
        </>
      )}
      {error && <SettingsStatusBanner kind="error">{error}</SettingsStatusBanner>}
      <SoftwareCredits />
      <ConfirmDialog
        open={confirm}
        title="Install and restart Junban?"
        message={`Install Junban ${update?.version ?? ""} and reopen the workspace when the update finishes.`}
        confirmLabel="Install and restart"
        confirmData={{ "data-desktop-install-update": true }}
        cancelLabel="Cancel"
        pending={pending === "install"}
        onConfirm={() => void install()}
        onCancel={() => setConfirm(false)}
      />
    </section>
  );
}
