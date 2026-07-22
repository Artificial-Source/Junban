import { z } from "zod";
import type { TaskFilter } from "../core/filters.js";
import { importTasksWithRollback } from "../core/import-execution.js";
import { IMPORT_TASK_MAX_COUNT, ImportedTasksInput } from "../core/import.js";
import {
  ConflictError,
  NotFoundError,
  PostCommitDurabilityError,
  type DomainErrorCode,
} from "../core/errors.js";
import {
  generateOperationIdentity,
  OPERATION_IDENTITY_MAX_FUTURE_SKEW_MS,
  parseOperationIdentity,
} from "../utils/ids.js";
import {
  parseReminderClaimOutcome,
  parseReminderLeaseOutcome,
  parseReminderOccurrenceOutcome,
  parseReminderReleaseOutcome,
} from "./reminder-results.js";
import {
  assertDurableReceiptResultByteEstimate,
  assertDurableReceiptResultFits,
  executeWithDurableReceipt,
} from "./durable-receipts.js";
import {
  AddTaskRelationInput,
  BulkTaskIdsInput,
  CreateProjectInput,
  CreateSectionInput,
  CreateTagInput,
  CreateTaskInput,
  PERSISTED_RECEIPT_TASK_TAG_MAX_COUNT,
  PersistedReceiptTagSnapshotInput,
  PersistedReceiptTaskSnapshotInput,
  CreateTemplateInput,
  InstantiateTemplateInput,
  ReorderInput,
  RestoreTaskInput,
  TaskStatus,
  UpdateProjectInput,
  UpdateSectionInput,
  UpdateTaskInput,
  UpdateTemplateInput,
  type Project,
  type Section,
  type Tag,
  type Task,
  type TaskTemplate,
} from "../core/types.js";
import type { EventBus } from "../core/event-bus.js";
import type { ProjectService } from "../core/projects.js";
import type { SectionService } from "../core/sections.js";
import type { StatsService } from "../core/stats.js";
import type { TagService } from "../core/tags.js";
import {
  TASK_CASCADE_RECEIPT_MAX_COUNT,
  TASK_REMINDER_RECEIPT_MAX_COUNT,
  type TaskService,
  type TaskCompletionDelta,
  type TaskCompletionReceipt,
  type TaskDeleteDelta,
  type TaskDeleteReceipt,
  type TaskUpdateDelta,
  validateTaskDeleteDelta,
  type TaskUpdateReceipt,
} from "../core/tasks.js";
import type { TemplateService } from "../core/templates.js";
import {
  ClaimDueRemindersInput,
  CompleteReminderDeliveryInput,
  FailReminderDeliveryInput,
  ReminderOwnerInput,
  type ReminderDeliveryService,
} from "../core/reminder-delivery.js";
import type {
  IStorage,
  ReminderDeliveryDiagnostics,
  ReminderOccurrenceRow,
} from "../storage/interface.js";

export type OperationErrorCode =
  | DomainErrorCode
  | "INVALID_JSON"
  | "INVALID_URL_ENCODING"
  | "PAYLOAD_TOO_LARGE"
  | "IDEMPOTENCY_OUTCOME_EXPIRED"
  | "IDEMPOTENCY_OUTCOME_UNVERIFIABLE"
  | "IDEMPOTENCY_CAPACITY_EXCEEDED"
  | "BACKUP_SIZE_INVALID"
  | "BACKUP_UTF8_INVALID"
  | "BACKUP_JSON_INVALID"
  | "BACKUP_VERSION_UNSUPPORTED"
  | "BACKUP_SCHEMA_INVALID"
  | "BACKUP_PROJECTION_INVALID"
  | "BACKUP_INTEGRITY_INVALID"
  | "BACKUP_INVENTORY_INVALID"
  | "BACKUP_CHECKSUM_INVALID"
  | "BACKUP_AI_SECRET_INVALID"
  | "BACKUP_TARGET_NOT_EMPTY"
  | "BACKUP_AUTHORITY_UNVERIFIABLE"
  | "BACKUP_CAPTURE_FAILED"
  | "BACKUP_RESTORE_FAILED"
  | "INTERNAL_ERROR";

export interface ApplicationOperationErrorMetadata {
  /** False only when the application boundary knows that no commit occurred. */
  committed?: false;
  /** Whether repeating the same logical request may make progress. */
  retryable?: boolean;
}

/** A transport-neutral application failure. HTTP mapping belongs to adapters. */
export class ApplicationOperationError extends Error {
  readonly code: OperationErrorCode;
  readonly details?: unknown;
  readonly committed?: false;
  readonly retryable?: boolean;

  constructor(
    code: OperationErrorCode,
    message: string,
    details?: unknown,
    metadata: ApplicationOperationErrorMetadata = {},
  ) {
    super(message);
    this.name = "ApplicationOperationError";
    this.code = code;
    this.details = details;
    this.committed = metadata.committed;
    this.retryable = metadata.retryable;
  }
}

/** Raised only by a transport while explicitly parsing a JSON request body. */
export class InvalidJsonBodyError extends ApplicationOperationError {
  constructor() {
    super("INVALID_JSON", "Invalid JSON in request body", undefined, { committed: false });
    this.name = "InvalidJsonBodyError";
  }
}

/** Raised only by a transport's explicit request-body size boundary. */
export class RequestBodyTooLargeError extends ApplicationOperationError {
  constructor(message = "Request body too large") {
    super("PAYLOAD_TOO_LARGE", message, undefined, { committed: false });
    this.name = "RequestBodyTooLargeError";
  }
}

function isPostCommitDurabilityError(error: unknown): error is Error & {
  code: "POST_COMMIT_DURABILITY_FAILED";
  committed: true;
  retryable: true;
  hasCommittedValue?: boolean;
  committedValue?: unknown;
  retryDurability?: () => Promise<void>;
} {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "POST_COMMIT_DURABILITY_FAILED" &&
    "committed" in error &&
    error.committed === true &&
    "retryable" in error &&
    error.retryable === true
  );
}

function hasPostCommitValue(error: unknown): error is Error & {
  code: "POST_COMMIT_DURABILITY_FAILED";
  committed: true;
  retryable: true;
  hasCommittedValue: true;
  committedValue: unknown;
  retryDurability?: () => Promise<void>;
} {
  return (
    isPostCommitDurabilityError(error) &&
    error.hasCommittedValue === true &&
    "committedValue" in error
  );
}

function isPossiblyCommittedIdempotencyError(error: unknown): boolean {
  if (error === null || typeof error !== "object" || !("code" in error)) return false;
  return ["IDEMPOTENCY_OUTCOME_EXPIRED", "IDEMPOTENCY_OUTCOME_UNVERIFIABLE"].includes(
    String((error as { code?: unknown }).code),
  );
}

function hasOperationErrorCode(error: unknown): error is Error & {
  code: OperationErrorCode;
  details?: unknown;
  committed?: unknown;
  retryable?: unknown;
} {
  if (!(error instanceof Error) || !("code" in error)) return false;
  return [
    "NOT_FOUND",
    "VALIDATION_ERROR",
    "CONFLICT",
    "MARKDOWN_VAULT_CAPACITY_EXCEEDED",
    "INVALID_JSON",
    "INVALID_URL_ENCODING",
    "PAYLOAD_TOO_LARGE",
    "IDEMPOTENCY_OUTCOME_EXPIRED",
    "IDEMPOTENCY_OUTCOME_UNVERIFIABLE",
    "IDEMPOTENCY_CAPACITY_EXCEEDED",
    "COMPLETE_BACKUP_RESTORE_IN_PROGRESS",
    "RESTORE_RESTART_REQUIRED",
    "BACKUP_SIZE_INVALID",
    "BACKUP_UTF8_INVALID",
    "BACKUP_JSON_INVALID",
    "BACKUP_VERSION_UNSUPPORTED",
    "BACKUP_SCHEMA_INVALID",
    "BACKUP_PROJECTION_INVALID",
    "BACKUP_INTEGRITY_INVALID",
    "BACKUP_INVENTORY_INVALID",
    "BACKUP_CHECKSUM_INVALID",
    "BACKUP_AI_SECRET_INVALID",
    "BACKUP_TARGET_NOT_EMPTY",
    "BACKUP_AUTHORITY_UNVERIFIABLE",
    "BACKUP_CAPTURE_FAILED",
    "BACKUP_RESTORE_FAILED",
    "INTERNAL_ERROR",
  ].includes((error as { code?: string }).code ?? "");
}

export function normalizeOperationError(
  error: unknown,
  metadata: ApplicationOperationErrorMetadata = {},
): ApplicationOperationError {
  if (error instanceof ApplicationOperationError) {
    if (metadata.committed === undefined && metadata.retryable === undefined) return error;
    return new ApplicationOperationError(error.code, error.message, error.details, {
      committed: metadata.committed ?? error.committed,
      retryable: metadata.retryable ?? error.retryable,
    });
  }

  // The structural code check keeps typed errors stable across Vite SSR module instances.
  if (hasOperationErrorCode(error)) {
    return new ApplicationOperationError(error.code, error.message, error.details, {
      committed: metadata.committed ?? (error.committed === false ? (false as const) : undefined),
      retryable:
        metadata.retryable ?? (typeof error.retryable === "boolean" ? error.retryable : undefined),
    });
  }

  // A raw SyntaxError may come from corrupt persisted JSON or application code.
  // Only InvalidJsonBodyError above is allowed to identify malformed request JSON.
  return new ApplicationOperationError("INTERNAL_ERROR", "Internal server error", undefined, {
    committed: metadata.committed,
    retryable: metadata.retryable,
  });
}

function validationError(details: unknown): ApplicationOperationError {
  return new ApplicationOperationError("VALIDATION_ERROR", "Validation failed", details, {
    committed: false,
    retryable: false,
  });
}

function parseInput<TSchema extends z.ZodTypeAny>(
  schema: TSchema,
  input: unknown,
  message = "Validation failed",
): z.output<TSchema> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new ApplicationOperationError("VALIDATION_ERROR", message, parsed.error.flatten(), {
      committed: false,
      retryable: false,
    });
  }
  return parsed.data;
}

const NonEmptyId = z.string().min(1);
const TaskListInput = z.object({
  search: z.string().optional(),
  projectId: z.string().optional(),
  status: TaskStatus.optional(),
});
const ImportTasksInput = z.object({
  tasks: ImportedTasksInput,
});
const BulkTaskUpdateInput = z.object({
  ids: BulkTaskIdsInput.shape.ids,
  changes: UpdateTaskInput,
});
const TaskCompletionStateInput = z.object({
  status: TaskStatus,
  completedAt: z.string().datetime().nullable(),
  // RestoreTaskInput intentionally accepts persisted legacy timestamp strings.
  updatedAt: z.string(),
});
const TaskRowSnapshotInput = PersistedReceiptTaskSnapshotInput.omit({ tags: true }).extend({
  recurrenceSourceId: z.string().nullable(),
  creationIdentity: z.string().nullable().optional(),
  creationFingerprint: z.string().nullable().optional(),
});
const TagRowSnapshotInput = PersistedReceiptTagSnapshotInput.extend({
  id: NonEmptyId,
});
const TaskTagSnapshotInput = z.object({ taskId: NonEmptyId, tagId: NonEmptyId });
const TaskCommentSnapshotInput = z.object({
  id: NonEmptyId,
  taskId: NonEmptyId,
  content: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
const TaskActivitySnapshotInput = z.object({
  id: NonEmptyId,
  taskId: NonEmptyId,
  action: z.string(),
  field: z.string().nullable(),
  oldValue: z.string().nullable(),
  newValue: z.string().nullable(),
  createdAt: z.string(),
});
const TaskRelationSnapshotInput = z.object({
  taskId: NonEmptyId,
  relatedTaskId: NonEmptyId,
  type: z.literal("blocks"),
});
const ReminderOccurrenceSnapshotInput = z.object({
  id: NonEmptyId,
  taskId: NonEmptyId,
  scheduledAt: z.string().datetime(),
  status: z.enum(["pending", "claimed", "delivered", "cancelled"]),
  claimOwner: z.string().nullable(),
  claimExpiresAt: z.string().datetime().nullable(),
  attempts: z.number().int().nonnegative(),
  nextAttemptAt: z.string().datetime(),
  deliveredAt: z.string().datetime().nullable(),
  deliveredChannel: z.string().nullable(),
  lastError: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
const TaskCompletionReminderDeltaInput = z.object({
  before: ReminderOccurrenceSnapshotInput.nullable(),
  after: ReminderOccurrenceSnapshotInput.nullable(),
});
const TaskOwnedSnapshotInput = z.object({
  task: TaskRowSnapshotInput,
  tags: z.array(TagRowSnapshotInput).max(PERSISTED_RECEIPT_TASK_TAG_MAX_COUNT),
  taskTags: z.array(TaskTagSnapshotInput).max(PERSISTED_RECEIPT_TASK_TAG_MAX_COUNT),
  comments: z.array(TaskCommentSnapshotInput).max(500_000),
  activity: z.array(TaskActivitySnapshotInput).max(500_000),
  relations: z.array(TaskRelationSnapshotInput).max(500_000),
  reminderOccurrences: z
    .array(TaskCompletionReminderDeltaInput)
    .max(TASK_REMINDER_RECEIPT_MAX_COUNT),
});

const TaskCompletionDeltaInput = z.object({
  changedTasks: z
    .array(
      z.object({
        id: NonEmptyId,
        before: TaskCompletionStateInput,
        after: TaskCompletionStateInput,
      }),
    )
    .max(TASK_CASCADE_RECEIPT_MAX_COUNT),
  createdOccurrences: z
    .array(z.object({ id: NonEmptyId, sourceId: NonEmptyId, snapshot: TaskOwnedSnapshotInput }))
    .max(TASK_CASCADE_RECEIPT_MAX_COUNT),
  reminderOccurrences: z
    .array(TaskCompletionReminderDeltaInput)
    .max(TASK_REMINDER_RECEIPT_MAX_COUNT),
});
const UndoTaskCompletionInput = z.object({ delta: TaskCompletionDeltaInput });
const TaskUpdateDeltaInput = z.object({
  changedTasks: z
    .array(
      z.object({
        id: NonEmptyId,
        before: PersistedReceiptTaskSnapshotInput,
        after: PersistedReceiptTaskSnapshotInput,
      }),
    )
    .max(TASK_CASCADE_RECEIPT_MAX_COUNT),
  reminderOccurrences: z
    .array(TaskCompletionReminderDeltaInput)
    .max(TASK_REMINDER_RECEIPT_MAX_COUNT),
});
const UndoTaskUpdateInput = z.object({ delta: TaskUpdateDeltaInput });
const UndoTaskDeleteEnvelopeInput = z.object({ delta: z.unknown() });
const DateOnly = z.string().refine((value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "Expected YYYY-MM-DD date");
const DailyStatsInput = z
  .object({ startDate: DateOnly, endDate: DateOnly })
  .refine(({ startDate, endDate }) => startDate <= endDate, {
    message: "startDate must be on or before endDate",
    path: ["endDate"],
  });

const APPLICATION_MUTATION_REPLAY_CACHE_LIMIT = 512;

/**
 * Bounded process-local replay for authenticated HTTP mutations.
 *
 * The newest `cacheLimit` completed outcomes replay exactly. The next
 * `cacheLimit` retired identities are retained as fail-closed tombstones, so an
 * outcome displaced by capacity is never silently executed again. Admission is
 * also bounded while commands are in flight. Direct sql.js uses its stronger
 * persistence-aware gateway instead.
 */
export function createApplicationMutationReplayGateway(
  cacheLimit = APPLICATION_MUTATION_REPLAY_CACHE_LIMIT,
): ApplicationMutationGateway {
  if (!Number.isSafeInteger(cacheLimit) || cacheLimit < 1) {
    throw new RangeError("Application mutation replay cache limit must be a positive integer");
  }
  type ReplayRecord = {
    fingerprint: string;
    value: unknown;
    state: "committed" | "persistence-pending";
    persistenceError?: unknown;
    retryPersistence?: () => Promise<void>;
  };
  type RetiredRecord = { fingerprint: string };
  const completed = new Map<string, ReplayRecord>();
  const retired = new Map<string, RetiredRecord>();
  // Durable task receipts own completed replay and expiry. This map exists only
  // while the current process can still retry an active persistence boundary.
  const durablePersistenceRetries = new Map<string, ReplayRecord>();
  const retainDurablePersistenceRetry = (key: string, record: ReplayRecord): void => {
    durablePersistenceRetries.delete(key);
    durablePersistenceRetries.set(key, record);
    while (durablePersistenceRetries.size > cacheLimit) {
      durablePersistenceRetries.delete(durablePersistenceRetries.keys().next().value!);
    }
  };
  const inFlight = new Map<
    string,
    { fingerprint: string; outcome: Promise<ApplicationMutationOutcome<unknown>> }
  >();
  const keyFor = (request: ApplicationMutationRequest<unknown>): string =>
    `${request.operation}\u0000${request.identity}`;
  const conflict = <T>(request: ApplicationMutationRequest<T>): ApplicationMutationOutcome<T> => ({
    state: "pre-commit-failure",
    identity: request.identity,
    error: new ConflictError("Application mutation identity was reused with a different payload"),
    retryable: false,
  });
  const expired = <T>(request: ApplicationMutationRequest<T>): ApplicationMutationOutcome<T> => ({
    state: "pre-commit-failure",
    identity: request.identity,
    error: new ApplicationOperationError(
      "IDEMPOTENCY_OUTCOME_EXPIRED",
      "The retained idempotency outcome is no longer available; use a new key for a new action",
    ),
    retryable: false,
  });
  const capacity = <T>(request: ApplicationMutationRequest<T>): ApplicationMutationOutcome<T> => ({
    state: "pre-commit-failure",
    identity: request.identity,
    error: new ApplicationOperationError(
      "IDEMPOTENCY_CAPACITY_EXCEEDED",
      "The idempotency replay gateway is at capacity; retry this same request shortly",
    ),
    retryable: true,
  });
  const touch = (key: string, record: ReplayRecord): void => {
    completed.delete(key);
    completed.set(key, record);
  };
  const retireOldest = (targetSize = cacheLimit): void => {
    while (completed.size > targetSize) {
      const candidate = [...completed].find(([, record]) => record.state === "committed");
      if (!candidate) break;
      const [key, record] = candidate;
      completed.delete(key);
      retired.set(key, { fingerprint: record.fingerprint });
    }
    while (retired.size > cacheLimit) retired.delete(retired.keys().next().value!);
  };

  return {
    async execute<T>(
      request: ApplicationMutationRequest<T>,
    ): Promise<ApplicationMutationOutcome<T>> {
      if (request.identityRetained === false) {
        try {
          return { state: "committed", identity: request.identity, value: await request.execute() };
        } catch (error) {
          if (hasPostCommitValue(error)) {
            return {
              state: "committed-persistence-pending",
              identity: request.identity,
              value: error.committedValue as T,
              persistenceError: error,
              retryPersistence: error.retryDurability,
            };
          }
          return { state: "pre-commit-failure", identity: request.identity, error };
        }
      }

      const key = keyFor(request);
      const pending = inFlight.get(key);
      if (pending) {
        if (pending.fingerprint !== request.fingerprint) return conflict(request);
        return pending.outcome as Promise<ApplicationMutationOutcome<T>>;
      }

      if (request.durableAuthority) {
        if (inFlight.size >= cacheLimit) return capacity(request);
        const durableOutcome = Promise.resolve().then(
          async (): Promise<ApplicationMutationOutcome<T>> => {
            try {
              // Always consult durable authority before using any process-local
              // retry closure. A touched/pruned receipt therefore cannot be
              // hidden by an older in-memory replay record.
              const value = await request.execute();
              durablePersistenceRetries.delete(key);
              return { state: "committed", identity: request.identity, value };
            } catch (error) {
              if (!hasPostCommitValue(error)) {
                if (durablePersistenceRetries.get(key)?.fingerprint === request.fingerprint) {
                  durablePersistenceRetries.delete(key);
                }
                return { state: "pre-commit-failure", identity: request.identity, error };
              }

              let pendingError = error;
              const retained = durablePersistenceRetries.get(key);
              if (retained?.fingerprint === request.fingerprint && retained.retryPersistence) {
                retainDurablePersistenceRetry(key, retained);
                try {
                  await retained.retryPersistence();
                  const value = await request.execute();
                  durablePersistenceRetries.delete(key);
                  return { state: "committed", identity: request.identity, value };
                } catch (retryError) {
                  if (hasPostCommitValue(retryError)) pendingError = retryError;
                }
              }

              if (pendingError.retryDurability) {
                retainDurablePersistenceRetry(key, {
                  fingerprint: request.fingerprint,
                  value: pendingError.committedValue,
                  state: "persistence-pending",
                  persistenceError: pendingError,
                  retryPersistence: pendingError.retryDurability,
                });
              }
              return {
                state: "committed-persistence-pending",
                identity: request.identity,
                value: pendingError.committedValue as T,
                persistenceError: pendingError,
                retryPersistence: pendingError.retryDurability,
              };
            }
          },
        );
        const active = {
          fingerprint: request.fingerprint,
          outcome: durableOutcome as Promise<ApplicationMutationOutcome<unknown>>,
        };
        inFlight.set(key, active);
        try {
          return await durableOutcome;
        } finally {
          if (inFlight.get(key) === active) inFlight.delete(key);
        }
      }

      const prior = completed.get(key);
      if (prior) {
        if (prior.fingerprint !== request.fingerprint) return conflict(request);
        touch(key, prior);
        if (prior.state === "committed") {
          return { state: "committed", identity: request.identity, value: prior.value as T };
        }
        if (!prior.retryPersistence) {
          return {
            state: "committed-persistence-pending",
            identity: request.identity,
            value: prior.value as T,
            persistenceError: prior.persistenceError,
          };
        }

        const retryOutcome = Promise.resolve().then(
          async (): Promise<ApplicationMutationOutcome<T>> => {
            try {
              await prior.retryPersistence!();
              completed.set(key, { ...prior, state: "committed", retryPersistence: undefined });
              return { state: "committed", identity: request.identity, value: prior.value as T };
            } catch (error) {
              const persistenceError = isPostCommitDurabilityError(error)
                ? error
                : new PostCommitDurabilityError(error, prior.retryPersistence, prior.value);
              completed.set(key, { ...prior, persistenceError });
              return {
                state: "committed-persistence-pending",
                identity: request.identity,
                value: prior.value as T,
                persistenceError,
                retryPersistence: prior.retryPersistence,
              };
            }
          },
        );
        const active = {
          fingerprint: request.fingerprint,
          outcome: retryOutcome as Promise<ApplicationMutationOutcome<unknown>>,
        };
        inFlight.set(key, active);
        try {
          return await retryOutcome;
        } finally {
          if (inFlight.get(key) === active) inFlight.delete(key);
        }
      }
      const retiredRecord = retired.get(key);
      if (retiredRecord) {
        if (retiredRecord.fingerprint !== request.fingerprint) return conflict(request);
        return expired(request);
      }
      retireOldest(cacheLimit - 1);
      if (completed.size + inFlight.size >= cacheLimit) return capacity(request);

      const outcome = Promise.resolve().then(async (): Promise<ApplicationMutationOutcome<T>> => {
        try {
          const value = await request.execute();
          completed.set(key, { fingerprint: request.fingerprint, value, state: "committed" });
          retireOldest();
          return { state: "committed", identity: request.identity, value };
        } catch (error) {
          if (hasPostCommitValue(error)) {
            completed.set(key, {
              fingerprint: request.fingerprint,
              value: error.committedValue,
              state: "persistence-pending",
              persistenceError: error,
              retryPersistence: error.retryDurability,
            });
            retireOldest();
            return {
              state: "committed-persistence-pending",
              identity: request.identity,
              value: error.committedValue as T,
              persistenceError: error,
              retryPersistence: error.retryDurability,
            };
          }
          return { state: "pre-commit-failure", identity: request.identity, error };
        }
      });
      const active = {
        fingerprint: request.fingerprint,
        outcome: outcome as Promise<ApplicationMutationOutcome<unknown>>,
      };
      inFlight.set(key, active);
      try {
        return await outcome;
      } finally {
        if (inFlight.get(key) === active) inFlight.delete(key);
      }
    },
  };
}

/** Decode one raw URL path segment without allowing malformed percent escapes. */
export function decodeOperationId(rawId: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawId);
  } catch {
    throw new ApplicationOperationError("INVALID_URL_ENCODING", "Invalid URL encoding", undefined, {
      committed: false,
      retryable: false,
    });
  }
  return parseInput(NonEmptyId, decoded);
}

/** Read and decode a path segment by its offset from the end of a request URL. */
export function operationIdFromUrl(url: string, offsetFromEnd = 0): string {
  const pathname = new URL(url, "http://localhost").pathname;
  const segments = pathname.split("/").filter(Boolean);
  const rawId = segments.at(-(offsetFromEnd + 1));
  if (!rawId) throw validationError({ fieldErrors: { id: ["Required"] }, formErrors: [] });
  return decodeOperationId(rawId);
}

export function validateOperationId(id: string): string {
  return parseInput(NonEmptyId, id);
}

function canonicalPayloadSerialization(
  value: unknown,
  references = new Map<object, number>(),
): string {
  if (value === null) return "null";

  switch (typeof value) {
    case "undefined":
      return "undefined";
    case "boolean":
      return `boolean:${value}`;
    case "number":
      if (Number.isNaN(value)) return "number:NaN";
      if (value === Infinity) return "number:Infinity";
      if (value === -Infinity) return "number:-Infinity";
      if (Object.is(value, -0)) return "number:-0";
      return `number:${value}`;
    case "bigint":
      return `bigint:${value}`;
    case "string":
      return `string:${JSON.stringify(value)}`;
    case "symbol":
      return `symbol:${JSON.stringify(value.description ?? "")}`;
    case "function":
      return `function:${JSON.stringify(value.name)}`;
  }

  const retainedReference = references.get(value);
  if (retainedReference !== undefined) return `reference:${retainedReference}`;
  references.set(value, references.size);

  if (Array.isArray(value)) {
    const entries = Array.from({ length: value.length }, (_, index) =>
      Object.prototype.hasOwnProperty.call(value, index)
        ? canonicalPayloadSerialization(value[index], references)
        : "hole",
    );
    return `array:[${entries.join(",")}]`;
  }
  if (value instanceof Date) {
    return `date:${Number.isNaN(value.getTime()) ? "invalid" : value.toISOString()}`;
  }
  if (ArrayBuffer.isView(value)) {
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return `bytes:${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  }
  if (value instanceof ArrayBuffer) {
    return `bytes:${Array.from(new Uint8Array(value), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("")}`;
  }

  const record = value as Record<string, unknown>;
  const tag = Object.prototype.toString.call(value);
  const entries = Object.keys(record)
    .sort()
    .map(
      (key) => `${JSON.stringify(key)}:${canonicalPayloadSerialization(record[key], references)}`,
    );
  return `object:${tag}:{${entries.join(",")}}`;
}

/**
 * Hash a stable, key-ordered representation of the raw mutation target/body.
 * Only the digest crosses into retry records or errors, so request content is
 * never retained or exposed while changed invalid inputs remain distinguishable.
 */
export async function applicationMutationFingerprint(payload: unknown): Promise<string> {
  const encoded = new TextEncoder().encode(canonicalPayloadSerialization(payload));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", encoded);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface ApplicationOperationServices {
  taskService: TaskService;
  projectService: ProjectService;
  tagService: TagService;
  templateService: TemplateService;
  sectionService: SectionService;
  statsService: StatsService;
  reminderDeliveryService: ReminderDeliveryService;
  eventBus: EventBus;
  storage: IStorage;
}

export interface ApplicationMutationOptions {
  /** Reuse this key only when retrying the same logical mutation. */
  idempotencyKey?: string;
  /** Internal adapters set false when no caller can retry after a successful response. */
  identityRetainedAfterCompletion?: boolean;
}

const APPLICATION_MUTATION_IDENTITY_MAX_LENGTH = 200;

/** Parse the shared HTTP/direct mutation identity contract before domain work starts. */
export function applicationMutationOptionsFromIdempotencyKey(
  raw: string | string[] | undefined,
): ApplicationMutationOptions | undefined {
  if (raw === undefined) return undefined;
  if (Array.isArray(raw) && raw.length !== 1) {
    throw new ApplicationOperationError(
      "VALIDATION_ERROR",
      "Invalid Idempotency-Key header",
      undefined,
      { committed: false, retryable: false },
    );
  }
  const value = (Array.isArray(raw) ? raw[0] : raw).trim();
  const hasControlCharacter = Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127;
  });
  if (
    !value ||
    value.length > APPLICATION_MUTATION_IDENTITY_MAX_LENGTH ||
    hasControlCharacter ||
    value.includes(",")
  ) {
    throw new ApplicationOperationError(
      "VALIDATION_ERROR",
      "Invalid Idempotency-Key header",
      undefined,
      { committed: false, retryable: false },
    );
  }
  const structured = parseOperationIdentity(value);
  if (!structured || structured.issuedAt > Date.now() + OPERATION_IDENTITY_MAX_FUTURE_SKEW_MS) {
    throw new ApplicationOperationError(
      "VALIDATION_ERROR",
      "Idempotency-Key must be a valid Junban versioned operation identity",
      undefined,
      { committed: false, retryable: false },
    );
  }
  return { idempotencyKey: value };
}

export interface ApplicationMutationRequest<T> {
  identity: string;
  operation: string;
  /** SHA-256 of the canonical raw target/body payload; never the payload itself. */
  fingerprint: string;
  execute: () => Promise<T>;
  /** False only when no caller can repeat this generated identity. */
  identityRetained?: boolean;
  /** Completed replay/expiry is owned by a durable receipt store, not this process. */
  durableAuthority?: boolean;
}

export type ApplicationMutationOutcome<T> =
  | {
      state: "committed";
      identity: string;
      value: T;
    }
  | {
      state: "committed-persistence-pending";
      identity: string;
      value: T;
      persistenceError: unknown;
      /** Retries only whole-image persistence and retains the result for caller replay. */
      retryPersistence?: () => Promise<void>;
    }
  | {
      state: "pre-commit-failure";
      identity: string;
      error: unknown;
      retryable?: boolean;
    };

/**
 * Owns the boundary between an application mutation and any adapter-specific
 * persistence acknowledgement. A committed-persistence-pending outcome must
 * retain its value and must never re-run `execute` on an idempotent retry.
 */
export interface ApplicationMutationGateway {
  execute<T>(request: ApplicationMutationRequest<T>): Promise<ApplicationMutationOutcome<T>>;
}

export interface ApplicationOperationOptions {
  mutationGateway?: ApplicationMutationGateway;
  onMutationOutcome?: (outcome: ApplicationMutationOutcome<unknown>) => void;
  /** Reject retained direct requests rather than reporting false durable success. */
  surfaceCommittedPersistencePending?: boolean;
}

export interface BulkTaskCompletionReceipt {
  results: Task[];
  completionDelta: TaskCompletionDelta;
}

export interface BulkTaskUpdateReceipt {
  results: Task[];
  updateDelta: TaskUpdateDelta;
}

export interface BulkTaskDeleteReceipt {
  results: Task[];
  deleteDelta: TaskDeleteDelta;
}

export interface ApplicationOperations {
  tasks: {
    list(input?: unknown): Promise<Task[]>;
    create(input: unknown, mutation?: ApplicationMutationOptions): Promise<Task>;
    get(id: string): Promise<Task>;
    update(
      id: string,
      input: unknown,
      mutation?: ApplicationMutationOptions,
    ): Promise<TaskUpdateReceipt>;
    delete(id: string, mutation?: ApplicationMutationOptions): Promise<TaskDeleteReceipt>;
    complete(id: string, mutation?: ApplicationMutationOptions): Promise<TaskCompletionReceipt>;
    uncomplete(id: string, mutation?: ApplicationMutationOptions): Promise<Task>;
    indent(id: string, mutation?: ApplicationMutationOptions): Promise<Task>;
    outdent(id: string, mutation?: ApplicationMutationOptions): Promise<Task>;
    children(id: string): Promise<Task[]>;
    tree(): Promise<Task[]>;
    dueReminders(): Promise<Task[]>;
    restore(input: unknown, mutation?: ApplicationMutationOptions): Promise<Task>;
    bulkComplete(
      input: unknown,
      mutation?: ApplicationMutationOptions,
    ): Promise<BulkTaskCompletionReceipt>;
    undoCompletion(input: unknown, mutation?: ApplicationMutationOptions): Promise<Task[]>;
    undoUpdate(input: unknown, mutation?: ApplicationMutationOptions): Promise<Task[]>;
    undoDelete(input: unknown, mutation?: ApplicationMutationOptions): Promise<Task[]>;
    bulkDelete(
      input: unknown,
      mutation?: ApplicationMutationOptions,
    ): Promise<BulkTaskDeleteReceipt>;
    bulkUpdate(
      input: unknown,
      mutation?: ApplicationMutationOptions,
    ): Promise<BulkTaskUpdateReceipt>;
    reorder(input: unknown, mutation?: ApplicationMutationOptions): Promise<void>;
    import(
      input: unknown,
      mutation?: ApplicationMutationOptions,
    ): Promise<Awaited<ReturnType<typeof importTasksWithRollback>>>;
    listRelations(): Promise<Awaited<ReturnType<TaskService["listAllRelations"]>>>;
    getRelations(id: string): Promise<{ blocks: Task[]; blockedBy: Task[] }>;
    addRelation(id: string, input: unknown, mutation?: ApplicationMutationOptions): Promise<void>;
    removeRelation(
      id: string,
      relatedId: string,
      mutation?: ApplicationMutationOptions,
    ): Promise<void>;
  };
  projects: {
    list(): Promise<Project[]>;
    create(input: unknown, mutation?: ApplicationMutationOptions): Promise<Project>;
    update(id: string, input: unknown, mutation?: ApplicationMutationOptions): Promise<Project>;
    delete(id: string, mutation?: ApplicationMutationOptions): Promise<void>;
  };
  tags: {
    list(): Promise<Tag[]>;
    create(input: unknown, mutation?: ApplicationMutationOptions): Promise<Tag>;
    delete(id: string, mutation?: ApplicationMutationOptions): Promise<void>;
  };
  sections: {
    list(input: unknown): Promise<Section[]>;
    create(input: unknown, mutation?: ApplicationMutationOptions): Promise<Section>;
    update(id: string, input: unknown, mutation?: ApplicationMutationOptions): Promise<Section>;
    delete(id: string, mutation?: ApplicationMutationOptions): Promise<void>;
    reorder(input: unknown, mutation?: ApplicationMutationOptions): Promise<void>;
  };
  templates: {
    list(): Promise<TaskTemplate[]>;
    create(input: unknown, mutation?: ApplicationMutationOptions): Promise<TaskTemplate>;
    update(
      id: string,
      input: unknown,
      mutation?: ApplicationMutationOptions,
    ): Promise<TaskTemplate>;
    delete(id: string, mutation?: ApplicationMutationOptions): Promise<void>;
    instantiate(id: string, input: unknown, mutation?: ApplicationMutationOptions): Promise<Task>;
  };
  stats: {
    daily(input: unknown): Promise<Awaited<ReturnType<StatsService["getStats"]>>>;
    today(
      mutation?: ApplicationMutationOptions,
    ): Promise<Awaited<ReturnType<StatsService["getToday"]>>>;
  };
  reminders: {
    acquireOwner(
      input: unknown,
      mutation?: ApplicationMutationOptions,
    ): Promise<{
      acquired: boolean;
      lease: import("../storage/interface.js").ReminderDeliveryLeaseRow | null;
    }>;
    renewOwner(
      input: unknown,
      mutation?: ApplicationMutationOptions,
    ): Promise<{
      acquired: boolean;
      lease: import("../storage/interface.js").ReminderDeliveryLeaseRow | null;
    }>;
    releaseOwner(
      input: unknown,
      mutation?: ApplicationMutationOptions,
    ): Promise<{ released: boolean }>;
    claimDue(
      input: unknown,
      mutation?: ApplicationMutationOptions,
    ): Promise<ReminderOccurrenceRow[]>;
    delivered(
      occurrenceId: string,
      input: unknown,
      mutation?: ApplicationMutationOptions,
    ): Promise<ReminderOccurrenceRow>;
    failed(
      occurrenceId: string,
      input: unknown,
      mutation?: ApplicationMutationOptions,
    ): Promise<ReminderOccurrenceRow>;
    diagnostics(): Promise<ReminderDeliveryDiagnostics>;
  };
}

const TASK_RECEIPT_ESTIMATE_OVERHEAD_BYTES = 1024 * 1024;

function serializedBytes(value: unknown): number {
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch (error) {
    throw new ApplicationOperationError(
      "VALIDATION_ERROR",
      `Mutation input is not serializable: ${error instanceof Error ? error.message : String(error)}`,
      undefined,
      { committed: false, retryable: false },
    );
  }
  return new TextEncoder().encode(serialized).byteLength;
}

function taskWithoutCompletionDelta(receipt: TaskCompletionReceipt): Task {
  const { completionDelta: _completionDelta, ...task } = receipt;
  return task;
}

function taskWithoutUpdateDelta(receipt: TaskUpdateReceipt): Task {
  const { updateDelta: _updateDelta, ...task } = receipt;
  return task;
}

function compactCompletionReceipt(receipts: TaskCompletionReceipt[]): BulkTaskCompletionReceipt {
  return {
    results: receipts.map(taskWithoutCompletionDelta),
    completionDelta: receipts[0]?.completionDelta ?? {
      changedTasks: [],
      createdOccurrences: [],
      reminderOccurrences: [],
    },
  };
}

function compactUpdateReceipt(receipts: TaskUpdateReceipt[]): BulkTaskUpdateReceipt {
  return {
    results: receipts.map(taskWithoutUpdateDelta),
    updateDelta: receipts[0]?.updateDelta ?? { changedTasks: [], reminderOccurrences: [] },
  };
}

function estimatedUpdatedTagBytes(changes: unknown, taskCount: number): number {
  if (
    changes === null ||
    typeof changes !== "object" ||
    !("tags" in changes) ||
    !Array.isArray((changes as { tags?: unknown }).tags)
  ) {
    return 0;
  }
  const tags = (changes as { tags: unknown[] }).tags;
  // Each normalized tag can add a generated ID and default color, and appears
  // in both the compact result and exact update delta after-state.
  return taskCount * tags.reduce<number>((total, tag) => total + serializedBytes(tag) * 2 + 384, 0);
}

function reminderRowsForTasks(
  services: ApplicationOperationServices,
  taskIds: readonly string[],
): ReminderOccurrenceRow[] {
  const list = services.storage.listReminderOccurrencesByTaskIds;
  return typeof list === "function" ? list.call(services.storage, [...taskIds]) : [];
}

function taskMutationTargetIds(payload: unknown): string[] {
  if (payload === null || typeof payload !== "object") return [];
  if ("id" in payload && typeof (payload as { id?: unknown }).id === "string") {
    return [(payload as { id: string }).id];
  }
  if ("ids" in payload && Array.isArray((payload as { ids?: unknown }).ids)) {
    return (payload as { ids: unknown[] }).ids.filter(
      (value): value is string => typeof value === "string",
    );
  }
  return [];
}

function completionCascadeTasks(tasks: Task[], rootIds: readonly string[]): Task[] {
  const children = new Map<string, Task[]>();
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const statusById = new Map(tasks.map((task) => [task.id, task.status]));
  for (const task of tasks) {
    if (!task.parentId) continue;
    const siblings = children.get(task.parentId) ?? [];
    siblings.push(task);
    children.set(task.parentId, siblings);
  }

  const selected: Task[] = [];
  for (const rootId of rootIds) {
    const root = byId.get(rootId);
    if (!root || statusById.get(rootId) === "completed") continue;
    const stack = [rootId];
    while (stack.length > 0) {
      const id = stack.pop()!;
      const task = byId.get(id);
      if (!task || statusById.get(id) === "completed") continue;
      statusById.set(id, "completed");
      selected.push(task);
      const descendants = children.get(id) ?? [];
      for (let index = descendants.length - 1; index >= 0; index -= 1) {
        const child = descendants[index]!;
        // Descendant cascades preserve TaskService semantics: only pending
        // children transition implicitly; a cancelled child changes only when
        // it is also named as an explicit root later in the request.
        if (statusById.get(child.id) === "pending") stack.push(child.id);
      }
    }
  }
  return selected;
}

/**
 * Conservatively bound every retained task result before domain dispatch.
 * Delete/complete include the targeted descendant closure and affected
 * relations so cascade growth is not discovered only after commit. The
 * exhaustive switch makes a newly added task mutation fail closed until it
 * supplies a receipt-size preflight policy.
 */
async function preflightTaskMutationReceipt(
  services: ApplicationOperationServices,
  operationName: string,
  payload: unknown,
): Promise<void> {
  const listTasks = async (): Promise<Task[]> => services.taskService.list();

  switch (operationName) {
    case "tasks.create":
    case "tasks.restore":
      assertDurableReceiptResultByteEstimate(
        TASK_RECEIPT_ESTIMATE_OVERHEAD_BYTES + serializedBytes(payload) * 4,
      );
      return;
    case "tasks.import":
      // Imports return only a bounded count and one rollback error; generated
      // task/tag IDs and joins are storage state, never replay-result payload.
      assertDurableReceiptResultFits({ imported: IMPORT_TASK_MAX_COUNT, errors: [] });
      return;
    case "tasks.reorder":
    case "tasks.addRelation":
    case "tasks.removeRelation":
      assertDurableReceiptResultFits(undefined);
      return;
    case "tasks.update": {
      const targetId =
        payload !== null && typeof payload === "object" && "id" in payload
          ? String((payload as { id?: unknown }).id)
          : "";
      const current = (await listTasks()).filter((task) => task.id === targetId);
      const changes =
        payload !== null && typeof payload === "object" && "input" in payload
          ? (payload as { input?: unknown }).input
          : undefined;
      const reminderRows = reminderRowsForTasks(
        services,
        current.map((task) => task.id),
      );
      assertDurableReceiptResultByteEstimate(
        TASK_RECEIPT_ESTIMATE_OVERHEAD_BYTES +
          serializedBytes(current) * 3 +
          serializedBytes(changes) * Math.max(2, current.length * 2) +
          estimatedUpdatedTagBytes(changes, Math.max(1, current.length)) +
          serializedBytes(reminderRows) * 2 +
          current.length * 4096,
      );
      return;
    }
    case "tasks.bulkUpdate": {
      const ids =
        payload !== null && typeof payload === "object" && "ids" in payload
          ? new Set(
              Array.isArray((payload as { ids?: unknown }).ids)
                ? ((payload as { ids: unknown[] }).ids.map(String) as string[])
                : [],
            )
          : new Set<string>();
      const current = (await listTasks()).filter((task) => ids.has(task.id));
      const changes =
        payload !== null && typeof payload === "object" && "changes" in payload
          ? (payload as { changes?: unknown }).changes
          : undefined;
      const reminderRows = reminderRowsForTasks(
        services,
        current.map((task) => task.id),
      );
      assertDurableReceiptResultByteEstimate(
        TASK_RECEIPT_ESTIMATE_OVERHEAD_BYTES +
          serializedBytes(current) * 3 +
          serializedBytes(changes) * Math.max(2, current.length * 2) +
          estimatedUpdatedTagBytes(changes, Math.max(1, current.length)) +
          serializedBytes(reminderRows) * 2 +
          current.length * 4096,
      );
      return;
    }
    case "tasks.complete":
    case "tasks.bulkComplete": {
      const allTasks = await listTasks();
      const targetIds = taskMutationTargetIds(payload);
      const affectedTasks = completionCascadeTasks(allTasks, targetIds);
      if (affectedTasks.length > TASK_CASCADE_RECEIPT_MAX_COUNT) {
        throw new ApplicationOperationError(
          "IDEMPOTENCY_CAPACITY_EXCEEDED",
          `Completion may change at most ${TASK_CASCADE_RECEIPT_MAX_COUNT.toLocaleString("en-US")} tasks`,
          {
            maximum: TASK_CASCADE_RECEIPT_MAX_COUNT,
            actual: affectedTasks.length,
          },
          { committed: false, retryable: false },
        );
      }
      const byId = new Map(allTasks.map((task) => [task.id, task]));
      const results = targetIds.flatMap((id) => {
        const task = byId.get(id);
        return task ? [task] : [];
      });
      const states = affectedTasks.map((task) => ({
        id: task.id,
        before: {
          status: task.status,
          completedAt: task.completedAt,
          updatedAt: task.updatedAt,
        },
        after: {
          status: "completed" as const,
          completedAt: task.updatedAt,
          updatedAt: task.updatedAt,
        },
      }));
      // Every pending recurring task can add a server-generated task row, tag
      // IDs/colors and task-tag joins, plus one reminder sidecar. Existing task
      // bytes scale ID/name lengths; the fixed allowance covers generated UUIDs,
      // timestamps, join keys, empty owned arrays, and reminder state.
      const generatedOccurrenceBytes = affectedTasks
        .filter((task) => task.status !== "completed" && task.recurrence)
        .reduce((total, task) => total + serializedBytes(task) * 4 + 4096, 0);
      const reminderRows = reminderRowsForTasks(
        services,
        affectedTasks.map((task) => task.id),
      );
      assertDurableReceiptResultByteEstimate(
        TASK_RECEIPT_ESTIMATE_OVERHEAD_BYTES +
          serializedBytes({ results, completionDelta: { changedTasks: states } }) +
          generatedOccurrenceBytes +
          serializedBytes(reminderRows) * 2,
      );
      // Completion is accepted only when the exact follow-up undo can also be
      // durably keyed. Undo returns every changed task with its full body/tags,
      // which can be much larger than the compact completion delta.
      assertDurableReceiptResultByteEstimate(
        TASK_RECEIPT_ESTIMATE_OVERHEAD_BYTES + serializedBytes(affectedTasks),
      );
      return;
    }
    case "tasks.delete":
    case "tasks.bulkDelete": {
      const preview = await services.taskService.previewDelete(taskMutationTargetIds(payload));
      validateTaskDeleteDelta(preview.deleteDelta);
      assertDurableReceiptResultFits(
        operationName === "tasks.delete"
          ? preview
          : { results: preview.tasks, deleteDelta: preview.deleteDelta },
      );
      return;
    }
    case "tasks.undoCompletion": {
      const changedIds =
        payload !== null &&
        typeof payload === "object" &&
        "delta" in payload &&
        payload.delta !== null &&
        typeof payload.delta === "object" &&
        "changedTasks" in payload.delta &&
        Array.isArray(payload.delta.changedTasks)
          ? payload.delta.changedTasks.flatMap((change) =>
              change !== null &&
              typeof change === "object" &&
              "id" in change &&
              typeof change.id === "string"
                ? [change.id]
                : [],
            )
          : [];
      const ids = new Set(changedIds);
      assertDurableReceiptResultFits((await listTasks()).filter((task) => ids.has(task.id)));
      return;
    }
    case "tasks.undoUpdate": {
      const { delta } = parseInput(UndoTaskUpdateInput, payload);
      assertDurableReceiptResultFits(
        await services.taskService.previewUndoUpdate(delta as TaskUpdateDelta),
      );
      return;
    }
    case "tasks.undoDelete": {
      const envelope = parseInput(UndoTaskDeleteEnvelopeInput, payload);
      const delta = validateTaskDeleteDelta(envelope.delta);
      assertDurableReceiptResultFits(await services.taskService.previewUndoDelete(delta));
      return;
    }
    case "tasks.uncomplete":
    case "tasks.indent":
    case "tasks.outdent": {
      const ids = new Set(taskMutationTargetIds(payload));
      const current = (await listTasks()).filter((task) => ids.has(task.id));
      assertDurableReceiptResultByteEstimate(
        TASK_RECEIPT_ESTIMATE_OVERHEAD_BYTES + serializedBytes(current) * 2,
      );
      return;
    }
    default:
      throw new ApplicationOperationError(
        "INTERNAL_ERROR",
        `Task mutation ${operationName} has no durable receipt preflight policy`,
        undefined,
        { committed: false, retryable: false },
      );
  }
}

export function createApplicationOperations(
  services: ApplicationOperationServices,
  options: ApplicationOperationOptions = {},
): ApplicationOperations {
  const execute = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      throw normalizeOperationError(error);
    }
  };

  const mutationGateway: ApplicationMutationGateway = options.mutationGateway ?? {
    execute: async <T>({ identity, execute: operation }: ApplicationMutationRequest<T>) => {
      try {
        return { state: "committed", identity, value: await operation() };
      } catch (error) {
        if (hasPostCommitValue(error)) {
          return {
            state: "committed-persistence-pending",
            identity,
            value: error.committedValue as T,
            persistenceError: error,
            retryPersistence: error.retryDurability,
          };
        }
        return { state: "pre-commit-failure", identity, error };
      }
    },
  };

  const observeMutation = (outcome: ApplicationMutationOutcome<unknown>): void => {
    try {
      options.onMutationOutcome?.(outcome);
    } catch {
      // Observability must not turn a committed mutation into an apparent failure.
    }
  };

  interface MutationExecutionContext {
    /** Namespaced durable identity, present only for a caller-retained key. */
    durableIdentity?: string;
    fingerprint: string;
  }

  const mutate = async <T>(
    operationName: string,
    payload: unknown,
    mutation: ApplicationMutationOptions | undefined,
    operation: (context: MutationExecutionContext) => Promise<T>,
  ): Promise<T> => {
    const retainedIdentity = applicationMutationOptionsFromIdempotencyKey(
      mutation?.idempotencyKey,
    )?.idempotencyKey;
    const fingerprint = await applicationMutationFingerprint(payload);
    const request: ApplicationMutationRequest<T> = {
      identity: retainedIdentity || generateOperationIdentity(),
      operation: operationName,
      fingerprint,
      execute: () => {
        const executeOperation = () =>
          operation({
            ...(retainedIdentity
              ? { durableIdentity: `${operationName}\u0000${retainedIdentity}` }
              : {}),
            fingerprint,
          });
        return retainedIdentity && operationName.startsWith("tasks.")
          ? executeWithDurableReceipt(
              services.storage,
              operationName,
              retainedIdentity,
              fingerprint,
              executeOperation,
              {
                preflight: () => preflightTaskMutationReceipt(services, operationName, payload),
              },
            )
          : executeOperation();
      },
      identityRetained:
        Boolean(retainedIdentity) && mutation?.identityRetainedAfterCompletion !== false,
      durableAuthority: Boolean(retainedIdentity) && operationName.startsWith("tasks."),
    };

    try {
      const outcome = await mutationGateway.execute(request);
      observeMutation(outcome);
      if (outcome.state === "pre-commit-failure") {
        if (
          outcome.error instanceof PostCommitDurabilityError ||
          isPostCommitDurabilityError(outcome.error)
        ) {
          throw outcome.error;
        }
        throw normalizeOperationError(outcome.error, {
          ...(isPossiblyCommittedIdempotencyError(outcome.error) ? {} : { committed: false }),
          retryable: outcome.retryable,
        });
      }
      if (
        outcome.state === "committed-persistence-pending" &&
        retainedIdentity &&
        options.surfaceCommittedPersistencePending
      ) {
        if (
          outcome.persistenceError instanceof PostCommitDurabilityError ||
          isPostCommitDurabilityError(outcome.persistenceError)
        ) {
          throw outcome.persistenceError;
        }
        const retryDurability = async (): Promise<void> => {
          try {
            await outcome.retryPersistence?.();
          } catch (cause) {
            throw new PostCommitDurabilityError(cause, retryDurability);
          }
        };
        throw new PostCommitDurabilityError(
          outcome.persistenceError,
          retryDurability,
          outcome.value,
        );
      }
      return outcome.value;
    } catch (error) {
      // The structural check preserves metadata across Vite SSR module instances.
      if (error instanceof PostCommitDurabilityError || isPostCommitDurabilityError(error)) {
        throw error;
      }
      throw normalizeOperationError(error);
    }
  };

  const id = (value: string): string => validateOperationId(value);

  return {
    tasks: {
      list: (input = {}) =>
        execute(() => {
          const parsed = parseInput(TaskListInput, input);
          const filter = Object.keys(parsed).length > 0 ? (parsed as TaskFilter) : undefined;
          return services.taskService.list(filter);
        }),
      create: (input, mutation) =>
        mutate("tasks.create", input, mutation, (context) =>
          services.taskService.create(
            parseInput(CreateTaskInput, input),
            context.durableIdentity
              ? { identity: context.durableIdentity, fingerprint: context.fingerprint }
              : undefined,
          ),
        ),
      get: (taskId) =>
        execute(async () => {
          const task = await services.taskService.get(id(taskId));
          if (!task) throw new NotFoundError("Task", taskId);
          return task;
        }),
      update: (taskId, input, mutation) =>
        mutate("tasks.update", { id: taskId, input }, mutation, () =>
          services.taskService.update(
            id(taskId),
            parseInput(UpdateTaskInput, input),
            assertDurableReceiptResultFits,
          ),
        ),
      delete: (taskId, mutation) =>
        mutate("tasks.delete", { id: taskId }, mutation, () =>
          services.taskService.delete(id(taskId), (receipt) =>
            assertDurableReceiptResultFits(receipt),
          ),
        ),
      complete: (taskId, mutation) =>
        mutate("tasks.complete", { id: taskId }, mutation, () =>
          services.taskService.complete(id(taskId), {}, (receipt, eventualUndoResult) => {
            assertDurableReceiptResultFits(receipt);
            assertDurableReceiptResultFits(eventualUndoResult);
          }),
        ),
      uncomplete: (taskId, mutation) =>
        mutate("tasks.uncomplete", { id: taskId }, mutation, () =>
          services.taskService.uncomplete(id(taskId)),
        ),
      indent: (taskId, mutation) =>
        mutate("tasks.indent", { id: taskId }, mutation, () =>
          services.taskService.indent(id(taskId)),
        ),
      outdent: (taskId, mutation) =>
        mutate("tasks.outdent", { id: taskId }, mutation, () =>
          services.taskService.outdent(id(taskId)),
        ),
      children: (taskId) => execute(() => services.taskService.getChildren(id(taskId))),
      tree: () => execute(() => services.taskService.listTree()),
      dueReminders: () => execute(() => services.taskService.getDueReminders()),
      restore: (input, mutation) =>
        mutate("tasks.restore", input, mutation, () =>
          services.taskService.restoreTask(parseInput(RestoreTaskInput, input)),
        ),
      bulkComplete: async (input, mutation) => {
        const { ids } = parseInput(BulkTaskIdsInput, input, "Invalid task IDs");
        return mutate("tasks.bulkComplete", input, mutation, async () => {
          const receipts = await services.taskService.completeMany(
            ids,
            (candidates, eventualUndoResult) => {
              assertDurableReceiptResultFits(compactCompletionReceipt(candidates));
              assertDurableReceiptResultFits(eventualUndoResult);
            },
          );
          return compactCompletionReceipt(receipts);
        });
      },
      undoCompletion: (input, mutation) =>
        mutate("tasks.undoCompletion", input, mutation, () => {
          const { delta } = parseInput(UndoTaskCompletionInput, input);
          return services.taskService.undoCompletion(
            delta as TaskCompletionDelta,
            assertDurableReceiptResultFits,
          );
        }),
      undoUpdate: (input, mutation) =>
        mutate("tasks.undoUpdate", input, mutation, () => {
          const { delta } = parseInput(UndoTaskUpdateInput, input);
          return services.taskService.undoUpdate(delta as TaskUpdateDelta);
        }),
      undoDelete: (input, mutation) =>
        mutate("tasks.undoDelete", input, mutation, () => {
          const envelope = parseInput(UndoTaskDeleteEnvelopeInput, input);
          return services.taskService.undoDelete(validateTaskDeleteDelta(envelope.delta));
        }),
      bulkDelete: async (input, mutation) => {
        const { ids } = parseInput(BulkTaskIdsInput, input, "Invalid task IDs");
        return mutate("tasks.bulkDelete", input, mutation, async () => {
          const receipt = await services.taskService.deleteMany(ids, (candidate) =>
            assertDurableReceiptResultFits({
              results: candidate.tasks,
              deleteDelta: candidate.deleteDelta,
            }),
          );
          return {
            results: receipt.tasks,
            deleteDelta: receipt.deleteDelta,
          };
        });
      },
      bulkUpdate: async (input, mutation) => {
        const parsed = parseInput(BulkTaskUpdateInput, input);
        return mutate("tasks.bulkUpdate", input, mutation, async () => {
          const receipts = await services.taskService.updateMany(
            parsed.ids,
            parsed.changes,
            (candidates) => assertDurableReceiptResultFits(compactUpdateReceipt(candidates)),
          );
          return compactUpdateReceipt(receipts);
        });
      },
      reorder: (input, mutation) =>
        mutate("tasks.reorder", input, mutation, async () => {
          const { orderedIds } = parseInput(ReorderInput, input, "Invalid reorder payload");
          await services.taskService.reorder(orderedIds);
        }),
      import: async (input, mutation) => {
        if (
          typeof input !== "object" ||
          input === null ||
          !("tasks" in input) ||
          !Array.isArray(input.tasks)
        ) {
          throw new ApplicationOperationError(
            "VALIDATION_ERROR",
            "tasks must be an array",
            undefined,
            {
              committed: false,
              retryable: false,
            },
          );
        }
        const { tasks } = parseInput(ImportTasksInput, input);
        return mutate("tasks.import", input, mutation, (context) =>
          importTasksWithRollback(
            { storage: services.storage, eventBus: services.eventBus },
            tasks,
            context.durableIdentity
              ? { identity: context.durableIdentity, fingerprint: context.fingerprint }
              : undefined,
          ),
        );
      },
      listRelations: () => execute(() => services.taskService.listAllRelations()),
      getRelations: (taskId) =>
        execute(async () => {
          const resolvedId = id(taskId);
          if (!(await services.taskService.get(resolvedId))) {
            throw new NotFoundError("Task", resolvedId);
          }
          const relations = await services.taskService.getRelations(resolvedId);
          const blocks = (
            await Promise.all(relations.blocks.map((item) => services.taskService.get(item)))
          ).filter((task): task is Task => task !== null);
          const blockedBy = (
            await Promise.all(relations.blockedBy.map((item) => services.taskService.get(item)))
          ).filter((task): task is Task => task !== null);
          return { blocks, blockedBy };
        }),
      addRelation: (taskId, input, mutation) =>
        mutate("tasks.addRelation", { id: taskId, input }, mutation, async () => {
          const parsed = parseInput(AddTaskRelationInput, input, "Invalid relation payload");
          await services.taskService.addRelation(id(taskId), parsed.relatedTaskId, parsed.type);
        }),
      removeRelation: (taskId, relatedId, mutation) =>
        mutate("tasks.removeRelation", { id: taskId, relatedId }, mutation, async () => {
          await services.taskService.removeRelation(id(taskId), id(relatedId));
        }),
    },
    projects: {
      list: () => execute(() => services.projectService.list()),
      create: (input, mutation) =>
        mutate("projects.create", input, mutation, async () => {
          const parsed = parseInput(CreateProjectInput, input);
          return services.projectService.create(parsed.name, {
            color: parsed.color || undefined,
            icon: parsed.icon || undefined,
            parentId: parsed.parentId || null,
            isFavorite: parsed.isFavorite,
            viewStyle: parsed.viewStyle,
          });
        }),
      update: (projectId, input, mutation) =>
        mutate("projects.update", { id: projectId, input }, mutation, async () => {
          const resolvedId = id(projectId);
          const project = await services.projectService.update(
            resolvedId,
            parseInput(UpdateProjectInput, input),
          );
          if (!project) throw new NotFoundError("Project", resolvedId);
          return project;
        }),
      delete: (projectId, mutation) =>
        mutate("projects.delete", { id: projectId }, mutation, async () => {
          await services.projectService.delete(id(projectId));
        }),
    },
    tags: {
      list: () => execute(() => services.tagService.list()),
      create: (input, mutation) =>
        mutate("tags.create", input, mutation, () => {
          const parsed = parseInput(CreateTagInput, input);
          return services.tagService.create(parsed.name, parsed.color);
        }),
      delete: (tagId, mutation) =>
        mutate("tags.delete", { id: tagId }, mutation, async () => {
          await services.tagService.delete(id(tagId));
        }),
    },
    sections: {
      list: (input) =>
        execute(() => {
          const projectId = parseInput(z.object({ projectId: NonEmptyId }), input).projectId;
          return services.sectionService.list(projectId);
        }),
      create: (input, mutation) =>
        mutate("sections.create", input, mutation, () =>
          services.sectionService.create(parseInput(CreateSectionInput, input)),
        ),
      update: (sectionId, input, mutation) =>
        mutate("sections.update", { id: sectionId, input }, mutation, () =>
          services.sectionService.update(id(sectionId), parseInput(UpdateSectionInput, input)),
        ),
      delete: (sectionId, mutation) =>
        mutate("sections.delete", { id: sectionId }, mutation, async () => {
          await services.sectionService.delete(id(sectionId));
        }),
      reorder: (input, mutation) =>
        mutate("sections.reorder", input, mutation, async () => {
          const { orderedIds } = parseInput(ReorderInput, input);
          await services.sectionService.reorder(orderedIds);
        }),
    },
    templates: {
      list: () => execute(() => services.templateService.list()),
      create: (input, mutation) =>
        mutate("templates.create", input, mutation, () =>
          services.templateService.create(parseInput(CreateTemplateInput, input)),
        ),
      update: (templateId, input, mutation) =>
        mutate("templates.update", { id: templateId, input }, mutation, () =>
          services.templateService.update(id(templateId), parseInput(UpdateTemplateInput, input)),
        ),
      delete: (templateId, mutation) =>
        mutate("templates.delete", { id: templateId }, mutation, async () => {
          await services.templateService.delete(id(templateId));
        }),
      instantiate: (templateId, input, mutation) =>
        mutate("templates.instantiate", { id: templateId, input }, mutation, async () => {
          const parsed = parseInput(InstantiateTemplateInput, input);
          return await services.templateService.instantiate(id(templateId), parsed.variables);
        }),
    },
    stats: {
      daily: (input) =>
        execute(() => {
          const parsed = parseInput(DailyStatsInput, input);
          return services.statsService.getStats(parsed.startDate, parsed.endDate);
        }),
      today: (mutation) =>
        mutate("stats.today", null, mutation, () => services.statsService.getToday()),
    },
    reminders: {
      acquireOwner: (input, mutation) =>
        mutate("reminders.acquireOwner", input, mutation, async () => {
          const parsed = parseInput(ReminderOwnerInput, input);
          return parseReminderLeaseOutcome(
            services.reminderDeliveryService.acquireOwner(parsed.ownerId),
          );
        }),
      renewOwner: (input, mutation) =>
        mutate("reminders.renewOwner", input, mutation, async () => {
          const parsed = parseInput(ReminderOwnerInput, input);
          return parseReminderLeaseOutcome(
            services.reminderDeliveryService.renewOwner(parsed.ownerId),
          );
        }),
      releaseOwner: (input, mutation) =>
        mutate("reminders.releaseOwner", input, mutation, async () => {
          const parsed = parseInput(ReminderOwnerInput, input);
          return parseReminderReleaseOutcome(
            services.reminderDeliveryService.releaseOwner(parsed.ownerId),
          );
        }),
      claimDue: (input, mutation) =>
        mutate("reminders.claimDue", input, mutation, async () => {
          const parsed = parseInput(ClaimDueRemindersInput, input);
          return parseReminderClaimOutcome(
            services.reminderDeliveryService.claimDue(parsed.ownerId, parsed.limit).occurrences,
          );
        }),
      delivered: (occurrenceId, input, mutation) =>
        mutate("reminders.delivered", { occurrenceId, input }, mutation, async () => {
          const parsed = parseInput(CompleteReminderDeliveryInput, input);
          return parseReminderOccurrenceOutcome(
            services.reminderDeliveryService.delivered(
              id(occurrenceId),
              parsed.ownerId,
              parsed.channel,
            ),
          );
        }),
      failed: (occurrenceId, input, mutation) =>
        mutate("reminders.failed", { occurrenceId, input }, mutation, async () => {
          const parsed = parseInput(FailReminderDeliveryInput, input);
          return parseReminderOccurrenceOutcome(
            services.reminderDeliveryService.failed(id(occurrenceId), parsed.ownerId, parsed.error),
          );
        }),
      diagnostics: () => execute(async () => services.reminderDeliveryService.diagnostics()),
    },
  };
}
