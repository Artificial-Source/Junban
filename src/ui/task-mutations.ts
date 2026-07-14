import type { ApplicationMutationOptions } from "../application/operations.js";
import { generateOperationIdentity } from "../utils/ids.js";
import { getErrorMessage } from "./errors/error-log.js";

export type TaskMutationOperation =
  | "tasks.create"
  | "tasks.update"
  | "tasks.complete"
  | "tasks.delete"
  | "tasks.restore"
  | "tasks.bulkComplete"
  | "tasks.undoCompletion"
  | "tasks.undoUpdate"
  | "tasks.undoDelete"
  | "tasks.bulkDelete"
  | "tasks.bulkUpdate"
  | "tasks.indent"
  | "tasks.outdent"
  | "tasks.reorder";

/**
 * Caller-owned identity for one logical UI mutation. Ambiguous/retryable
 * failures retain it; success and definitive pre-commit rejection rotate it.
 */
export class TaskMutationIdentity {
  private mutation: ApplicationMutationOptions | undefined;

  async run<T>(execute: (mutation: ApplicationMutationOptions) => Promise<T>): Promise<T> {
    const mutation = (this.mutation ??= { idempotencyKey: generateOperationIdentity() });
    try {
      const value = await execute(mutation);
      this.mutation = undefined;
      return value;
    } catch (error) {
      const metadata =
        error !== null && typeof error === "object"
          ? (error as { committed?: unknown; retryable?: unknown })
          : undefined;
      if (metadata?.committed === false && metadata.retryable !== true) {
        this.mutation = undefined;
      }
      throw error;
    }
  }

  rotate(): void {
    this.mutation = undefined;
  }
}

interface CanonicalMutationError {
  code?: unknown;
  committed?: unknown;
  hasCommittedValue?: unknown;
  committedValue?: unknown;
  retryable?: unknown;
}

export interface DurablyAcknowledgedTaskMutation<T> {
  state: "durably-acknowledged";
  operation: TaskMutationOperation;
  committed: true;
  durablyAcknowledged: true;
  value: T;
}

export interface PendingTaskMutation<T = unknown> {
  state: "committed-persistence-pending";
  operation: TaskMutationOperation;
  committed: true;
  durablyAcknowledged: false;
  /** Exact committed result/delta retained by the direct durability boundary. */
  value: T;
  code?: string;
  message: string;
  retryable: boolean;
}

export interface FailedTaskMutation {
  state: "failed";
  operation: TaskMutationOperation;
  /** False when the transport knows no commit occurred; undefined when it cannot know. */
  committed: false | undefined;
  code?: string;
  message: string;
  retryable: boolean;
}

/** The UI-facing result of one task domain mutation. */
export type TaskMutationOutcome<T> =
  | DurablyAcknowledgedTaskMutation<T>
  | PendingTaskMutation<T>
  | FailedTaskMutation;

export type AppliedTaskMutation<T> = DurablyAcknowledgedTaskMutation<T> | PendingTaskMutation<T>;

export function durablyAcknowledgedTaskMutation<T>(
  operation: TaskMutationOperation,
  value: T,
): DurablyAcknowledgedTaskMutation<T> {
  return {
    state: "durably-acknowledged",
    operation,
    committed: true,
    durablyAcknowledged: true,
    value,
  };
}

/** Convert a canonical API/direct error without losing commit or retry metadata. */
export function taskMutationErrorOutcome<T>(
  operation: TaskMutationOperation,
  error: unknown,
): TaskMutationOutcome<T> {
  const canonical =
    error !== null && typeof error === "object" ? (error as CanonicalMutationError) : undefined;
  const code = typeof canonical?.code === "string" ? canonical.code : undefined;
  const retryable = typeof canonical?.retryable === "boolean" ? canonical.retryable : false;
  const message = error instanceof Error ? error.message : getErrorMessage(error);

  if (
    canonical?.committed === true &&
    canonical.hasCommittedValue === true &&
    Object.prototype.hasOwnProperty.call(canonical, "committedValue")
  ) {
    return {
      state: "committed-persistence-pending",
      operation,
      committed: true,
      durablyAcknowledged: false,
      value: canonical.committedValue as T,
      ...(code ? { code } : {}),
      message,
      retryable,
    };
  }

  return {
    state: "failed",
    operation,
    committed: canonical?.committed === false ? false : undefined,
    ...(code ? { code } : {}),
    message,
    retryable,
  };
}

export function isTaskMutationApplied<T>(
  outcome: TaskMutationOutcome<T>,
): outcome is AppliedTaskMutation<T> {
  return outcome.state !== "failed";
}

/** Runtime guard for generic UI action boundaries that also accept non-task actions. */
export function isTaskMutationOutcome(value: unknown): value is TaskMutationOutcome<unknown> {
  if (value === null || typeof value !== "object") return false;
  const state = (value as { state?: unknown }).state;
  return (
    state === "durably-acknowledged" ||
    state === "committed-persistence-pending" ||
    state === "failed"
  );
}

export function isTaskMutationDurablyAcknowledged<T>(
  outcome: TaskMutationOutcome<T>,
): outcome is DurablyAcknowledgedTaskMutation<T> {
  return outcome.state === "durably-acknowledged";
}

/** Error used only at command/action boundaries that require rejection semantics. */
export class TaskMutationCommandError extends Error {
  readonly operation: TaskMutationOperation;
  readonly code?: string;
  readonly committed: false | undefined;
  readonly retryable: boolean;

  constructor(failure: FailedTaskMutation) {
    super(failure.message);
    this.name = "TaskMutationCommandError";
    this.operation = failure.operation;
    this.code = failure.code;
    this.committed = failure.committed;
    this.retryable = failure.retryable;
  }
}

/** Treat durable and known-applied outcomes as command success; reject only failures. */
export function requireTaskMutationApplied<T>(
  outcome: TaskMutationOutcome<T>,
): AppliedTaskMutation<T> {
  if (outcome.state === "failed") throw new TaskMutationCommandError(outcome);
  return outcome;
}
