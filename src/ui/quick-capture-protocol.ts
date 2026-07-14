import { parseOperationIdentity } from "../utils/ids.js";

export const QUICK_CAPTURE_PROTOCOL_VERSION = 1 as const;
export const QUICK_CAPTURE_REQUEST_EVENT = "junban://quick-capture/v1/request" as const;
export const QUICK_CAPTURE_ACK_EVENT = "junban://quick-capture/v1/ack" as const;
export const QUICK_CAPTURE_MAIN_WINDOW_LABEL = "main" as const;
export const QUICK_CAPTURE_WINDOW_LABEL = "quick-capture" as const;

const REQUEST_ID_MAX_LENGTH = 128;
const TITLE_MAX_LENGTH = 500;
const TAG_MAX_LENGTH = 100;
const TAGS_MAX_LENGTH = 100;
const PROJECT_MAX_LENGTH = 200;
const RECURRENCE_MAX_LENGTH = 500;
const ACK_MESSAGE_MAX_LENGTH = 500;
const ISO_DATE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

export interface QuickCaptureTaskPayload {
  title: string;
  priority: number | null;
  tags: string[];
  project: string | null;
  dueDate: string | null;
  dueTime: boolean;
  recurrence: string | null;
  estimatedMinutes: number | null;
  deadline: string | null;
  isSomeday: boolean;
  dreadLevel: number | null;
}

export interface QuickCaptureRequestPayload {
  requestId: string;
  task: QuickCaptureTaskPayload;
}

export type QuickCaptureAckPayload =
  | {
      requestId: string;
      state: "durably-acknowledged";
    }
  | {
      requestId: string;
      state: "committed-persistence-pending";
      message: string;
      retryable: false;
    }
  | {
      requestId: string;
      state: "failed";
      commitState: "not-applied" | "unknown";
      message: string;
      retryable: boolean;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && actual.every((key) => keys.includes(key));
}

function isBoundedString(value: unknown, minimum: number, maximum: number): value is string {
  return typeof value === "string" && value.length >= minimum && value.length <= maximum;
}

function isNullableBoundedString(value: unknown, maximum: number): value is string | null {
  return value === null || isBoundedString(value, 1, maximum);
}

function isRequestId(value: unknown): value is string {
  return isBoundedString(value, 1, REQUEST_ID_MAX_LENGTH) && parseOperationIdentity(value) !== null;
}

function isIsoDateTime(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_DATE_TIME_PATTERN.test(value)) return false;
  const timestamp = Date.parse(value);
  return !Number.isNaN(timestamp) && new Date(timestamp).toISOString() === value;
}

function isNullableIsoDateTime(value: unknown): value is string | null {
  return value === null || isIsoDateTime(value);
}

function isNullableIntegerInRange(
  value: unknown,
  minimum: number,
  maximum: number,
): value is number | null {
  return (
    value === null ||
    (typeof value === "number" && Number.isInteger(value) && value >= minimum && value <= maximum)
  );
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= TAGS_MAX_LENGTH &&
    value.every((item) => isBoundedString(item, 1, TAG_MAX_LENGTH))
  );
}

const QUICK_CAPTURE_TASK_KEYS = [
  "title",
  "priority",
  "tags",
  "project",
  "dueDate",
  "dueTime",
  "recurrence",
  "estimatedMinutes",
  "deadline",
  "isSomeday",
  "dreadLevel",
] as const;

function isQuickCaptureTask(value: unknown): value is QuickCaptureTaskPayload {
  if (!isRecord(value) || !hasExactKeys(value, QUICK_CAPTURE_TASK_KEYS)) return false;
  return (
    isBoundedString(value.title, 1, TITLE_MAX_LENGTH) &&
    value.title.trim().length > 0 &&
    isNullableIntegerInRange(value.priority, 1, 4) &&
    isStringArray(value.tags) &&
    isNullableBoundedString(value.project, PROJECT_MAX_LENGTH) &&
    isNullableIsoDateTime(value.dueDate) &&
    typeof value.dueTime === "boolean" &&
    isNullableBoundedString(value.recurrence, RECURRENCE_MAX_LENGTH) &&
    isNullableIntegerInRange(value.estimatedMinutes, 1, 10_000_000) &&
    isNullableIsoDateTime(value.deadline) &&
    typeof value.isSomeday === "boolean" &&
    isNullableIntegerInRange(value.dreadLevel, 1, 5)
  );
}

/** Parse an untrusted Tauri request payload without retaining validation details or task content. */
export function parseQuickCaptureRequest(payload: unknown): QuickCaptureRequestPayload | null {
  if (!isRecord(payload) || !hasExactKeys(payload, ["requestId", "task"])) return null;
  if (!isRequestId(payload.requestId) || !isQuickCaptureTask(payload.task)) return null;
  return { requestId: payload.requestId, task: payload.task };
}

/** Extract only a valid correlation ID so malformed requests can receive a safe rejection. */
export function extractQuickCaptureRequestId(payload: unknown): string | null {
  if (!isRecord(payload) || !isRequestId(payload.requestId)) return null;
  return payload.requestId;
}

/** Parse an untrusted Tauri acknowledgement and reject extra or malformed fields. */
export function parseQuickCaptureAck(payload: unknown): QuickCaptureAckPayload | null {
  if (!isRecord(payload) || !isRequestId(payload.requestId) || typeof payload.state !== "string") {
    return null;
  }

  if (payload.state === "durably-acknowledged") {
    if (!hasExactKeys(payload, ["requestId", "state"])) return null;
    return { requestId: payload.requestId, state: payload.state };
  }

  if (payload.state === "committed-persistence-pending") {
    if (!hasExactKeys(payload, ["requestId", "state", "message", "retryable"])) return null;
    if (
      !isBoundedString(payload.message, 1, ACK_MESSAGE_MAX_LENGTH) ||
      payload.retryable !== false
    ) {
      return null;
    }
    return {
      requestId: payload.requestId,
      state: payload.state,
      message: payload.message,
      retryable: false,
    };
  }

  if (payload.state === "failed") {
    if (!hasExactKeys(payload, ["requestId", "state", "commitState", "message", "retryable"])) {
      return null;
    }
    if (
      (payload.commitState !== "not-applied" && payload.commitState !== "unknown") ||
      !isBoundedString(payload.message, 1, ACK_MESSAGE_MAX_LENGTH) ||
      typeof payload.retryable !== "boolean"
    ) {
      return null;
    }
    return {
      requestId: payload.requestId,
      state: payload.state,
      commitState: payload.commitState,
      message: payload.message,
      retryable: payload.retryable,
    };
  }

  return null;
}
