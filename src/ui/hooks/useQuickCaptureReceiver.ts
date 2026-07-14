import { useEffect } from "react";
import type { ApplicationMutationOptions } from "../../application/operations.js";
import type { Task } from "../../core/types.js";
import { isTauri } from "../../utils/tauri.js";
import type { TaskMutationOutcome } from "../task-mutations.js";
import {
  extractQuickCaptureRequestId,
  parseQuickCaptureRequest,
  QUICK_CAPTURE_ACK_EVENT,
  QUICK_CAPTURE_MAIN_WINDOW_LABEL,
  QUICK_CAPTURE_REQUEST_EVENT,
  QUICK_CAPTURE_WINDOW_LABEL,
  type QuickCaptureAckPayload,
  type QuickCaptureRequestPayload,
} from "../quick-capture-protocol.js";

export interface QuickCaptureCreateInput {
  title: string;
  priority: number | null;
  tags: string[];
  project: string | null;
  dueDate: Date | null;
  dueTime: boolean;
  recurrence?: string | null;
  estimatedMinutes?: number | null;
  deadline?: Date | null;
  isSomeday?: boolean;
  dreadLevel?: number | null;
}

export type QuickCaptureCreateTask = (
  input: QuickCaptureCreateInput,
  mutation: ApplicationMutationOptions,
) => Promise<TaskMutationOutcome<Task>>;

const PENDING_MESSAGE =
  "Task added, but saving is still pending. Check save with this exact submission, or close and use Retry save in the main app. Do not submit it again.";
const INVALID_REQUEST_MESSAGE =
  "Junban could not use this capture request. Edit the draft and submit it again.";
const CONFLICT_MESSAGE =
  "This capture no longer matches its original submission. Edit the draft and submit it again.";
const UNKNOWN_RETRYABLE_MESSAGE =
  "Junban could not confirm whether the task was added. Retry to safely check the same submission.";
const UNKNOWN_FINAL_MESSAGE =
  "Junban can no longer safely verify this capture identity. Check the main app before beginning a different capture; do not submit this task again.";
const RETRYABLE_FAILURE_MESSAGE = "The task was not added. Retry when you are ready.";
const FINAL_FAILURE_MESSAGE =
  "The task could not be added. Edit the draft before submitting it again.";

function safelyUnlisten(unlisten: () => void): void {
  try {
    void Promise.resolve(unlisten()).catch(() => {});
  } catch {
    // Some event adapters can fail synchronously during teardown.
  }
}

function failedAck(
  requestId: string,
  commitState: "not-applied" | "unknown",
  message: string,
  retryable: boolean,
): QuickCaptureAckPayload {
  return { requestId, state: "failed", commitState, message, retryable };
}

function ackFromOutcome(
  requestId: string,
  outcome: TaskMutationOutcome<Task>,
): QuickCaptureAckPayload {
  if (outcome.state === "durably-acknowledged") {
    return { requestId, state: "durably-acknowledged" };
  }

  if (outcome.state === "committed-persistence-pending") {
    return {
      requestId,
      state: "committed-persistence-pending",
      message: PENDING_MESSAGE,
      retryable: false,
    };
  }

  const commitState = outcome.committed === false ? "not-applied" : "unknown";
  if (outcome.code === "CONFLICT") {
    return failedAck(requestId, commitState, CONFLICT_MESSAGE, false);
  }
  if (outcome.code === "VALIDATION_ERROR") {
    return failedAck(requestId, commitState, FINAL_FAILURE_MESSAGE, false);
  }

  const retryable = outcome.retryable;
  const message =
    commitState === "unknown"
      ? retryable
        ? UNKNOWN_RETRYABLE_MESSAGE
        : UNKNOWN_FINAL_MESSAGE
      : retryable
        ? RETRYABLE_FAILURE_MESSAGE
        : FINAL_FAILURE_MESSAGE;
  return failedAck(requestId, commitState, message, retryable);
}

function toCreateInput(request: QuickCaptureRequestPayload): QuickCaptureCreateInput {
  const { task } = request;
  return {
    title: task.title,
    priority: task.priority,
    tags: task.tags,
    project: task.project,
    dueDate: task.dueDate ? new Date(task.dueDate) : null,
    dueTime: task.dueTime,
    recurrence: task.recurrence,
    estimatedMinutes: task.estimatedMinutes,
    deadline: task.deadline ? new Date(task.deadline) : null,
    isSomeday: task.isSomeday,
    dreadLevel: task.dreadLevel,
  };
}

/** Register the versioned quick-capture request receiver in the main Tauri webview. */
export function useQuickCaptureReceiver(handleCreateTask: QuickCaptureCreateTask): void {
  useEffect(() => {
    if (!isTauri()) return;

    let cancelled = false;
    let unlisten: (() => void) | null = null;

    void (async () => {
      try {
        const { emitTo, listen } = await import("@tauri-apps/api/event");
        const registeredUnlisten = await listen<unknown>(
          QUICK_CAPTURE_REQUEST_EVENT,
          (event) => {
            if (cancelled) return;
            void (async () => {
              const request = parseQuickCaptureRequest(event.payload);
              let ack: QuickCaptureAckPayload;

              if (!request) {
                const requestId = extractQuickCaptureRequestId(event.payload);
                if (!requestId) return;
                ack = failedAck(requestId, "not-applied", INVALID_REQUEST_MESSAGE, false);
              } else {
                try {
                  const outcome = await handleCreateTask(toCreateInput(request), {
                    idempotencyKey: request.requestId,
                  });
                  ack = ackFromOutcome(request.requestId, outcome);
                } catch {
                  // An unexpected throw has no typed replay guarantee. Preserve the identity and
                  // require main-app inspection instead of suggesting an unsafe automatic retry.
                  ack = failedAck(request.requestId, "unknown", UNKNOWN_FINAL_MESSAGE, false);
                }
              }

              if (cancelled) return;
              try {
                await emitTo(QUICK_CAPTURE_WINDOW_LABEL, QUICK_CAPTURE_ACK_EVENT, ack);
              } catch {
                // The capture window may have closed; its stable request ID makes retry safe.
              }
            })();
          },
          { target: { kind: "WebviewWindow", label: QUICK_CAPTURE_MAIN_WINDOW_LABEL } },
        );

        if (cancelled) {
          safelyUnlisten(registeredUnlisten);
        } else {
          unlisten = registeredUnlisten;
        }
      } catch {
        // Tauri event APIs can be unavailable during startup or outside a desktop webview.
      }
    })();

    return () => {
      cancelled = true;
      if (unlisten) safelyUnlisten(unlisten);
      unlisten = null;
    };
  }, [handleCreateTask]);
}
