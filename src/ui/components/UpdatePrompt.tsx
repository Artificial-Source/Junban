import { Download, X } from "lucide-react";
import type { DesktopUpdateProgress, DesktopUpdateStatus } from "../hooks/useDesktopUpdate.js";

interface UpdatePromptProps {
  version: string;
  body?: string | null;
  status: DesktopUpdateStatus;
  errorMessage?: string | null;
  progress?: DesktopUpdateProgress | null;
  onInstall: () => void;
  onDismiss: () => void;
}

export function UpdatePrompt({
  version,
  body,
  status,
  errorMessage,
  progress,
  onInstall,
  onDismiss,
}: UpdatePromptProps) {
  const installing = status === "installing";

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-labelledby="desktop-update-title"
      className="fixed bottom-[calc(var(--height-bottom-nav)+1rem)] right-4 z-[180] w-[calc(100vw-2rem)] max-w-sm rounded-2xl border border-border bg-surface shadow-2xl ring-1 ring-black/5 md:bottom-6"
    >
      <div className="flex items-start gap-3 p-4">
        <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent">
          <Download size={20} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 id="desktop-update-title" className="text-sm font-semibold text-on-surface">
                Junban v{version} is available
              </h2>
              <p className="mt-1 text-xs text-on-surface-muted">
                Install the update and restart when you are ready.
              </p>
            </div>
            <button
              type="button"
              onClick={onDismiss}
              disabled={installing}
              aria-label="Dismiss update prompt"
              className="rounded-md p-1 text-on-surface-muted transition-colors hover:bg-surface-secondary hover:text-on-surface disabled:cursor-not-allowed disabled:opacity-50"
            >
              <X size={16} />
            </button>
          </div>

          {body?.trim() && (
            <p className="mt-3 max-h-24 overflow-auto whitespace-pre-wrap rounded-lg bg-surface-secondary p-2 text-xs text-on-surface-secondary">
              {body}
            </p>
          )}

          {installing && (
            <div className="mt-3 space-y-1.5" aria-live="polite">
              <div className="h-2 overflow-hidden rounded-full bg-surface-secondary">
                <div
                  className="h-full rounded-full bg-accent transition-all"
                  style={{ width: `${progress?.percent ?? 18}%` }}
                />
              </div>
              <p className="text-xs text-on-surface-muted">
                {progress?.percent !== null && progress?.percent !== undefined
                  ? `Downloading update... ${progress.percent}%`
                  : "Downloading update..."}
              </p>
            </div>
          )}

          {errorMessage && (
            <p className="mt-3 text-xs text-error" role="alert">
              {errorMessage}
            </p>
          )}

          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={onDismiss}
              disabled={installing}
              className="rounded-lg px-3 py-1.5 text-sm text-on-surface-secondary transition-colors hover:bg-surface-secondary disabled:cursor-not-allowed disabled:opacity-50"
            >
              Later
            </button>
            <button
              type="button"
              onClick={onInstall}
              disabled={installing}
              className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-accent-hover disabled:cursor-wait disabled:opacity-70"
            >
              {installing ? "Installing..." : "Install and Restart"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
