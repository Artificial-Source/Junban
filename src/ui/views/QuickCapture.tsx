import { useCallback, useEffect, useRef, useState } from "react";
import { TaskInput } from "../components/TaskInput.js";
import { isTauri } from "../../utils/tauri.js";
import { generateId } from "../../utils/ids.js";
import type { ParsedTask } from "../../parser/task-parser.js";
import {
  parseQuickCaptureAck,
  QUICK_CAPTURE_ACK_EVENT,
  QUICK_CAPTURE_MAIN_WINDOW_LABEL,
  QUICK_CAPTURE_REQUEST_EVENT,
  QUICK_CAPTURE_WINDOW_LABEL,
  type QuickCaptureRequestPayload,
} from "../quick-capture-protocol.js";

export const QUICK_CAPTURE_ACK_TIMEOUT_MS = 8_000;

interface LogicalSubmission {
  request: QuickCaptureRequestPayload;
  draft: string;
}

interface ActiveAttempt {
  requestId: string;
  cancelled: boolean;
  timeout: ReturnType<typeof globalThis.setTimeout> | null;
  unlisten: (() => void) | null;
}

type CaptureStatus =
  | { kind: "idle" }
  | { kind: "submitting"; requestId: string }
  | { kind: "error"; requestId: string; message: string; retrySafe: boolean }
  | { kind: "committed-persistence-pending"; requestId: string; message: string };

const TIMEOUT_MESSAGE =
  "Junban did not confirm the task in time. Your draft is unchanged; retry to safely check the same submission.";
const LISTENER_MESSAGE =
  "Quick Capture could not wait for the main app. Your draft is unchanged and is safe to retry.";
const EMIT_MESSAGE =
  "Quick Capture could not confirm delivery to the main app. Your draft is unchanged and is safe to retry.";
const UNAVAILABLE_MESSAGE =
  "Quick Capture cannot reach the main app right now. Your draft is unchanged and is safe to retry.";

function safelyUnlisten(unlisten: () => void): void {
  try {
    void Promise.resolve(unlisten()).catch(() => {});
  } catch {
    // Some event adapters can fail synchronously during teardown.
  }
}

/** Minimal, acknowledgement-driven sender rendered in the Tauri quick-capture webview. */
export function QuickCapture() {
  const [focusTrigger, setFocusTrigger] = useState(1);
  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState<CaptureStatus>({ kind: "idle" });
  const mountedRef = useRef(false);
  const draftRef = useRef("");
  const statusRef = useRef<CaptureStatus>({ kind: "idle" });
  const logicalSubmissionRef = useRef<LogicalSubmission | null>(null);
  const activeAttemptRef = useRef<ActiveAttempt | null>(null);

  const updateStatus = useCallback((next: CaptureStatus) => {
    statusRef.current = next;
    if (mountedRef.current) setStatus(next);
  }, []);

  const finishAttempt = useCallback((attempt: ActiveAttempt) => {
    attempt.cancelled = true;
    if (attempt.timeout !== null) {
      globalThis.clearTimeout(attempt.timeout);
      attempt.timeout = null;
    }
    if (attempt.unlisten) {
      safelyUnlisten(attempt.unlisten);
      attempt.unlisten = null;
    }
    if (activeAttemptRef.current === attempt) activeAttemptRef.current = null;
  }, []);

  const hideWindow = useCallback(async () => {
    if (!isTauri()) return;
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().hide();
    } catch {
      // Window APIs may be unavailable while a webview is closing.
    }
  }, []);

  const failAttempt = useCallback(
    (attempt: ActiveAttempt, message: string) => {
      if (activeAttemptRef.current !== attempt || attempt.cancelled) return;
      finishAttempt(attempt);
      updateStatus({ kind: "error", requestId: attempt.requestId, message, retrySafe: true });
    },
    [finishAttempt, updateStatus],
  );

  const sendLogicalSubmission = useCallback(
    (logical: LogicalSubmission) => {
      if (
        activeAttemptRef.current ||
        statusRef.current.kind === "submitting" ||
        statusRef.current.kind === "committed-persistence-pending"
      ) {
        return;
      }

      const attempt: ActiveAttempt = {
        requestId: logical.request.requestId,
        cancelled: false,
        timeout: null,
        unlisten: null,
      };
      activeAttemptRef.current = attempt;
      updateStatus({ kind: "submitting", requestId: attempt.requestId });
      attempt.timeout = globalThis.setTimeout(
        () => failAttempt(attempt, TIMEOUT_MESSAGE),
        QUICK_CAPTURE_ACK_TIMEOUT_MS,
      );

      if (!isTauri()) {
        failAttempt(attempt, UNAVAILABLE_MESSAGE);
        return;
      }

      void (async () => {
        let eventApi: typeof import("@tauri-apps/api/event");
        try {
          eventApi = await import("@tauri-apps/api/event");
        } catch {
          failAttempt(attempt, LISTENER_MESSAGE);
          return;
        }
        if (attempt.cancelled || activeAttemptRef.current !== attempt) return;

        let registeredUnlisten: () => void;
        try {
          registeredUnlisten = await eventApi.listen<unknown>(
            QUICK_CAPTURE_ACK_EVENT,
            (event) => {
              if (attempt.cancelled || activeAttemptRef.current !== attempt) return;
              const ack = parseQuickCaptureAck(event.payload);
              if (!ack || ack.requestId !== attempt.requestId) return;

              finishAttempt(attempt);
              if (ack.state === "durably-acknowledged") {
                logicalSubmissionRef.current = null;
                draftRef.current = "";
                setDraft("");
                updateStatus({ kind: "idle" });
                void hideWindow();
                return;
              }

              if (ack.state === "committed-persistence-pending") {
                updateStatus({
                  kind: "committed-persistence-pending",
                  requestId: ack.requestId,
                  message: ack.message,
                });
                return;
              }

              updateStatus({
                kind: "error",
                requestId: ack.requestId,
                message: ack.message,
                retrySafe: ack.retryable,
              });
            },
            { target: { kind: "WebviewWindow", label: QUICK_CAPTURE_WINDOW_LABEL } },
          );
        } catch {
          failAttempt(attempt, LISTENER_MESSAGE);
          return;
        }

        if (attempt.cancelled || activeAttemptRef.current !== attempt) {
          safelyUnlisten(registeredUnlisten);
          return;
        }
        attempt.unlisten = registeredUnlisten;

        try {
          await eventApi.emitTo(
            QUICK_CAPTURE_MAIN_WINDOW_LABEL,
            QUICK_CAPTURE_REQUEST_EVENT,
            logical.request,
          );
        } catch {
          failAttempt(attempt, EMIT_MESSAGE);
        }
      })();
    },
    [failAttempt, finishAttempt, hideWindow, updateStatus],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const activeAttempt = activeAttemptRef.current;
      if (activeAttempt) finishAttempt(activeAttempt);
    };
  }, [finishAttempt]);

  useEffect(() => {
    const handleFocus = () => setFocusTrigger((current) => current + 1);
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && statusRef.current.kind === "idle") void hideWindow();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [hideWindow]);

  useEffect(() => {
    const handleBlur = () => {
      if (statusRef.current.kind === "idle") void hideWindow();
    };
    window.addEventListener("blur", handleBlur);
    return () => window.removeEventListener("blur", handleBlur);
  }, [hideWindow]);

  const handleDraftChange = useCallback(
    (nextDraft: string) => {
      draftRef.current = nextDraft;
      setDraft(nextDraft);
      if (statusRef.current.kind === "error") {
        logicalSubmissionRef.current = null;
        updateStatus({ kind: "idle" });
      }
    },
    [updateStatus],
  );

  const handleSubmit = useCallback(
    (input: ParsedTask, submittedDraft: string) => {
      if (statusRef.current.kind !== "idle" || activeAttemptRef.current) return;
      const currentDraft = draftRef.current;
      if (currentDraft !== submittedDraft || !currentDraft.trim()) return;

      const logical: LogicalSubmission = {
        request: {
          requestId: generateId(),
          task: {
            title: input.title,
            priority: input.priority,
            tags: input.tags,
            project: input.project,
            dueDate: input.dueDate?.toISOString() ?? null,
            dueTime: input.dueTime,
            recurrence: input.recurrence,
            estimatedMinutes: input.estimatedMinutes,
            deadline: input.deadline?.toISOString() ?? null,
            isSomeday: input.isSomeday,
            dreadLevel: input.dreadLevel,
          },
        },
        draft: currentDraft,
      };
      logicalSubmissionRef.current = logical;
      sendLogicalSubmission(logical);
    },
    [sendLogicalSubmission],
  );

  const handleRetry = useCallback(() => {
    const currentStatus = statusRef.current;
    const logical = logicalSubmissionRef.current;
    if (
      currentStatus.kind !== "error" ||
      !currentStatus.retrySafe ||
      !logical ||
      logical.draft !== draftRef.current
    ) {
      return;
    }
    sendLogicalSubmission(logical);
  }, [sendLogicalSubmission]);

  const unresolved =
    status.kind === "submitting" || status.kind === "committed-persistence-pending";
  const feedback =
    status.kind === "error" || status.kind === "committed-persistence-pending" ? status : null;

  return (
    <div
      className="min-h-screen w-screen bg-surface flex flex-col justify-center px-3 py-2 shadow-2xl border border-border rounded-xl"
      data-status={status.kind}
    >
      <TaskInput
        onSubmit={handleSubmit}
        placeholder='Quick capture... (e.g., "buy milk tomorrow p1 #groceries")'
        autoFocusTrigger={focusTrigger}
        value={draft}
        onValueChange={handleDraftChange}
        disabled={unresolved}
        inputAriaDescribedBy={feedback ? "quick-capture-feedback" : undefined}
      />
      {feedback ? (
        <div
          id="quick-capture-feedback"
          role="alert"
          className="flex items-center justify-between gap-3 px-1 text-xs text-on-surface"
        >
          <span>{feedback.message}</span>
          {feedback.kind === "error" && feedback.retrySafe ? (
            <button
              type="button"
              onClick={handleRetry}
              className="shrink-0 rounded-md border border-border px-3 py-1.5 font-medium focus:outline-none focus:ring-2 focus:ring-accent"
            >
              Retry
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
