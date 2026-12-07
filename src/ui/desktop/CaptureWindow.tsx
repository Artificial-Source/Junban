import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { primaryButtonClass } from "../views/settings/settingsHelpers";
import { getSettings, hasStoredToken, setDesktopToken } from "../api/client";
import { applyAppearance } from "../themes/manager";
import { desktop, isDesktop } from "./bridge";
import { captureSubmission, type CaptureSubmission } from "./captureSubmission";

type RecoveredDraft = { text: string; state: "available" | "editing" | "saved" };

declare global {
  interface Window {
    __JUNBAN_CAPTURE_PRESENTATION__?: number;
    __JUNBAN_CLAIM_EMPTY_CAPTURE__?: (presentation: number) => boolean;
  }
}

export function CaptureWindow() {
  const input = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const hiding = useRef(false);
  const attempt = useRef<CaptureSubmission | null>(null);
  const opening = useRef<Promise<void> | null>(null);
  const edited = useRef(false);
  const recoveryClear = useRef(false);
  const claimed = useRef(false);
  const confirmedPresentation = useRef<number | undefined>(undefined);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [recovery, setRecovery] = useState<RecoveredDraft | null>(null);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);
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

  const hide = useCallback(
    async (presentation = window.__JUNBAN_CAPTURE_PRESENTATION__, confirmed = false) => {
      if (hiding.current) return;
      hiding.current = true;
      try {
        await desktop.hideCapture(presentation, confirmed);
      } catch {
        setError(
          (current) =>
            current ?? { message: "Could not hide Quick Capture. Try again.", locked: false },
        );
      } finally {
        hiding.current = false;
      }
    },
    [],
  );

  async function hideAfterConfirmedReceipt(presentation: number | undefined) {
    attempt.current = null;
    setDraft("");
    if (recovery?.state === "editing") {
      setRecovery({ ...recovery, state: "saved" });
      try {
        await desktop.clearRecoveredCaptureDraft();
        recoveryClear.current = true;
        setRecovery(null);
        setRecoveryError(null);
      } catch {
        setRecoveryError("Task saved, but the recovered draft could not be cleared.");
        return;
      }
    }
    if (presentation !== window.__JUNBAN_CAPTURE_PRESENTATION__) return;
    if (recoveryClear.current) confirmedPresentation.current = presentation;
    await hide(presentation, recoveryClear.current);
  }

  useEffect(() => {
    if (!native) return;
    let appearanceRead = 0;
    window.__JUNBAN_CLAIM_EMPTY_CAPTURE__ = (presentation) => {
      const field = input.current;
      if (
        presentation !== confirmedPresentation.current ||
        presentation !== window.__JUNBAN_CAPTURE_PRESENTATION__ ||
        !field ||
        field.value !== "" ||
        busy.current ||
        hiding.current ||
        attempt.current ||
        !recoveryClear.current
      )
        return false;
      field.readOnly = true;
      claimed.current = true;
      return true;
    };
    const focus = () => {
      // A cancelled retirement must leave the original input editable.
      confirmedPresentation.current = undefined;
      if (claimed.current && input.current) input.current.readOnly = false;
      claimed.current = false;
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
    let disposed = false;
    void desktop
      .readRecoveredCaptureDraft()
      .then((text) => {
        if (!disposed) recoveryClear.current = !text;
        if (disposed || !text) return;
        if (edited.current) {
          setRecovery({ text, state: "available" });
        } else {
          setRecovery({ text, state: "editing" });
          setDraft(text);
        }
      })
      .catch(() => {
        if (!disposed) setRecoveryError("Could not check for a recovered draft.");
      });
    window.addEventListener("focus", focus);
    window.addEventListener("blur", hideOnBlur);
    window.addEventListener("keydown", hideOnEscape);
    return () => {
      delete window.__JUNBAN_CLAIM_EMPTY_CAPTURE__;
      disposed = true;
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
    const presentation = window.__JUNBAN_CAPTURE_PRESENTATION__;
    setSaving(true);
    setError(null);
    try {
      await ensureSession();
      attempt.current ??= captureSubmission(draft.trim());
      await attempt.current.save();
      await hideAfterConfirmedReceipt(presentation);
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

  async function discardRecovery() {
    if (busy.current) return;
    busy.current = true;
    setDiscarding(true);
    try {
      await desktop.clearRecoveredCaptureDraft();
      recoveryClear.current = true;
      if (recovery?.state === "editing") {
        attempt.current = null;
        setDraft("");
        setError(null);
      }
      setRecovery(null);
      setRecoveryError(null);
    } catch {
      setRecoveryError("Could not discard the recovered draft. Try again.");
    } finally {
      busy.current = false;
      setDiscarding(false);
      input.current?.focus();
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
          disabled={saving || discarding}
          onClick={() => void hide()}
          className="grid size-6 place-items-center rounded text-on-surface-secondary hover:bg-surface-tertiary hover:text-on-surface focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-50"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      <form
        onSubmit={(event) => void submit(event)}
        aria-busy={saving || discarding}
        className="space-y-1.5"
      >
        <div className="flex gap-2">
          <label htmlFor="capture-draft" className="sr-only">
            Task
          </label>
          <input
            id="capture-draft"
            ref={input}
            value={draft}
            readOnly={saving || discarding || error?.locked}
            aria-describedby="capture-feedback"
            placeholder={'Quick capture... (e.g., "buy milk tomorrow p1 #groceries")'}
            onChange={(event) => {
              edited.current = true;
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
            disabled={saving || discarding || !draft.trim()}
            className={primaryButtonClass(saving || discarding || !draft.trim())}
          >
            {saving ? "Saving…" : error && draft.trim() ? "Retry" : "Add task"}
          </button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <p
            id="capture-feedback"
            className={`text-xs ${error || recoveryError ? "text-error" : "text-on-surface-muted"}`}
            role="status"
          >
            {error?.message ??
              recoveryError ??
              (recovery?.state === "editing"
                ? "Draft recovered after restart. Review it before adding."
                : recovery?.state === "available"
                  ? "An earlier capture draft is available."
                  : "Enter to add · Esc to hide")}
          </p>
          {recovery && (
            <div className="flex flex-wrap gap-2">
              {recovery.state === "available" && (
                <button
                  type="button"
                  disabled={saving || discarding || error?.locked}
                  onClick={() => {
                    attempt.current = null;
                    setError(null);
                    setDraft(recovery.text);
                    setRecovery({ ...recovery, state: "editing" });
                    input.current?.focus();
                  }}
                  className="rounded text-xs text-accent-foreground underline focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-50"
                >
                  Use recovered draft
                </button>
              )}
              <button
                type="button"
                disabled={saving || discarding || error?.locked}
                onClick={() => void discardRecovery()}
                className="rounded text-xs text-on-surface-secondary underline focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-50"
              >
                {discarding ? "Discarding…" : "Discard recovered draft"}
              </button>
            </div>
          )}
        </div>
      </form>
    </main>
  );
}
