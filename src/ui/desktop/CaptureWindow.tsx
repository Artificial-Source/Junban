import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { primaryButtonClass } from "../views/settings/settingsHelpers";
import { getSettings, hasStoredToken, setDesktopToken } from "../api/client";
import { applyAppearance } from "../themes/manager";
import { desktop, isDesktop } from "./bridge";
import { captureSubmission, type CaptureSubmission } from "./captureSubmission";

export function CaptureWindow() {
  const input = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const hiding = useRef(false);
  const attempt = useRef<CaptureSubmission | null>(null);
  const opening = useRef<Promise<void> | null>(null);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ message: string; locked: boolean } | null>(null);
  const native = isDesktop();

  const ensureSession = useCallback(async () => {
    if (hasStoredToken()) return;
    opening.current ??= desktop
      .bootstrap()
      .then(setDesktopToken)
      .finally(() => {
        opening.current = null;
      });
    await opening.current;
  }, []);

  const hide = useCallback(async () => {
    if (hiding.current) return;
    hiding.current = true;
    try {
      await desktop.hideCapture();
    } catch {
      setError(
        (current) =>
          current ?? { message: "Could not hide Quick Capture. Try again.", locked: false },
      );
    } finally {
      hiding.current = false;
    }
  }, []);

  useEffect(() => {
    if (!native) return;
    let appearanceRead = 0;
    const focus = () => {
      input.current?.focus();
      const read = ++appearanceRead;
      void ensureSession()
        .then(getSettings)
        .then(({ appearance }) => {
          if (read === appearanceRead) applyAppearance(appearance);
        })
        .catch(() => {
          // Capture can still use the first-paint theme and retry connecting on submit.
        });
    };
    const hideOnBlur = () => {
      if (!busy.current) void hide();
    };
    const hideOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || busy.current) return;
      event.preventDefault();
      void hide();
    };
    focus();
    window.addEventListener("focus", focus);
    window.addEventListener("blur", hideOnBlur);
    window.addEventListener("keydown", hideOnEscape);
    return () => {
      appearanceRead++;
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", hideOnBlur);
      window.removeEventListener("keydown", hideOnEscape);
    };
  }, [ensureSession, hide, native]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || !draft.trim()) return;
    busy.current = true;
    setSaving(true);
    setError(null);
    try {
      await ensureSession();
      attempt.current ??= captureSubmission(draft.trim());
      await attempt.current.save();
      attempt.current = null;
      setDraft("");
      await hide();
    } catch (err) {
      const message = err instanceof Error ? err.message : "The task could not be saved.";
      const locked = Boolean(attempt.current?.mustRetry(err));
      setError({
        locked,
        message: locked ? "Save not confirmed. Retry to finish this task." : message,
      });
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  if (!native) {
    return (
      <main className="p-5 text-sm text-on-surface">
        Quick Capture is available in Junban desktop.
      </main>
    );
  }

  return (
    <main className="min-h-dvh bg-surface p-4 text-on-surface">
      <header className="mb-2 flex min-h-6 items-center justify-between gap-2">
        <h1 className="text-sm font-semibold">Quick Capture</h1>
        <button
          type="button"
          aria-label="Close"
          title="Close"
          disabled={saving}
          onClick={() => void hide()}
          className="grid size-6 place-items-center rounded text-on-surface-secondary hover:bg-surface-tertiary hover:text-on-surface focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-50"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      <form onSubmit={(event) => void submit(event)} aria-busy={saving} className="space-y-1.5">
        <div className="flex gap-2">
          <label htmlFor="capture-draft" className="sr-only">
            Task
          </label>
          <input
            id="capture-draft"
            ref={input}
            value={draft}
            readOnly={saving || error?.locked}
            aria-describedby="capture-feedback"
            placeholder={'Quick capture... (e.g., "buy milk tomorrow p1 #groceries")'}
            onChange={(event) => {
              attempt.current = null;
              setDraft(event.target.value);
              setError(null);
            }}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                (event.nativeEvent.isComposing || event.keyCode === 229)
              ) {
                event.preventDefault();
              }
            }}
            className="min-w-0 flex-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm placeholder-on-surface-muted focus-visible:outline-2 focus-visible:outline-focus"
          />
          <button
            type="submit"
            disabled={saving || !draft.trim()}
            className={primaryButtonClass(saving || !draft.trim())}
          >
            {saving ? "Saving…" : error && draft.trim() ? "Retry" : "Add task"}
          </button>
        </div>
        <p
          id="capture-feedback"
          className={`text-xs ${error ? "text-error" : "text-on-surface-muted"}`}
          role="status"
        >
          {error?.message ?? "Enter to add · Esc to hide"}
        </p>
      </form>
    </main>
  );
}
