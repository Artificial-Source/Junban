/**
 * Renderer API facade over checked generated.ts types.
 * Components never know transport details; this is the only fetch boundary.
 */
import { isDesktop } from "../desktop/bridge";

import { isCommittedEvent, isKnownEventType, isResyncRequired } from "./events";
import type {
  AcquireReminderLeaseRequest,
  AddRelationRequest,
  AppendTimeSlotTaskRequest,
  ApplyTemplateRequest,
  AppSettingsResponse,
  AutomaticBackupsResponse,
  BulkTasksRequest,
  CalendarTasksParams,
  CalendarTasksResponse,
  CaptureTaskRequest,
  CatalogResponse,
  ClaimRemindersRequest,
  ClaimRemindersResponse,
  CommentListResponse,
  CommittedEventDto,
  CreateCommentRequest,
  CreateProjectRequest,
  CreateSavedFilterRequest,
  CreateSectionRequest,
  CreateTagRequest,
  CreateTaskRequest,
  CreateTemplateRequest,
  CreateTimeBlockRequest,
  CreateTimeSlotRequest,
  DailyPlanResponse,
  DiagnosticsResponse,
  DopamineMenuResponse,
  DownloadArtifact,
  DuplicateTaskRequest,
  EatTheFrogResponse,
  EndOfDayResponse,
  ErrorEnvelope,
  ExportTasksParams,
  HealthResponse,
  HostListRequest,
  HostListResponse,
  ImportApplyRequest,
  ImportPreviewRequest,
  MarkOwnerLostRemindersRequest,
  MarkOwnerLostRemindersResponse,
  MoveTaskRequest,
  MoveTimeBlockRequest,
  MutationResponse,
  NudgesResponse,
  ParseFilterRequest,
  ParseQuickEntryRequest,
  ParseTextImportRequest,
  ParsedFilterResponse,
  PatchCommentRequest,
  PatchProjectRequest,
  PatchSavedFilterRequest,
  PatchSectionRequest,
  PatchSettingsRequest,
  PatchTagRequest,
  PatchTaskRequest,
  PatchTemplateRequest,
  PatchTimeBlockRequest,
  PatchTimeSlotRequest,
  ProfileResponse,
  QuickEntryDto,
  RecurrencePreviewRequest,
  RecurrencePreviewResponse,
  RelationListResponse,
  ReleaseReminderLeaseRequest,
  ReminderDeliveryLeaseDto,
  ReminderListResponse,
  RenewReminderLeaseRequest,
  ReorderTasksRequest,
  ReplaceTimeSlotTasksRequest,
  ReplanTimeBlocksPreviewResponse,
  ReplanTimeBlocksRequest,
  RescheduleReminderRequest,
  ResizeTimeBlockRequest,
  RestoreResponse,
  SettleReminderDeliveredRequest,
  SettleReminderFailedRequest,
  StatsParams,
  StatsResponse,
  SyncStateResponse,
  TaskActivityResponse,
  TaskJarResponse,
  TaskListParams,
  TaskListResponse,
  TemporalSettingsResponse,
  TextImportResponse,
  TimeBlockListResponse,
  TimeBlockRangeParams,
  TimeSlotListResponse,
  TimeSlotRangeParams,
  TokenRotationResponse,
  TransferPreviewResponse,
  WeeklyReviewResponse,
} from "./types";

export type * from "./types";
export {
  KNOWN_EVENT_TYPES,
  PLUGIN_EVENT_TYPES,
  RESYNC_REQUIRED_TYPE,
  isCommittedEvent,
  isKnownEventType,
  isResyncRequired,
  shouldPatchTaskFromEvent,
  taskFromCommittedEvent,
  taskSnapshotFrom,
} from "./events";

const TOKEN_STORAGE_KEY = "junban-access-token";
const TOKEN_INVALIDATED = "junban:token-invalidated";
let tokenGeneration = 0;
let desktopToken: string | null = null;
let credentialLifetime = new AbortController();

function credentialChanged(): void {
  tokenGeneration += 1;
  const previous = credentialLifetime;
  credentialLifetime = new AbortController();
  previous.abort();
}

export function getCredentialGeneration(): number {
  return tokenGeneration;
}

/** Set the native launch bearer for this document only. */
export function setDesktopToken(token: string): void {
  if (!isDesktop() || !token) throw new Error("Could not connect to the Junban desktop session.");
  desktopToken = token;
  credentialChanged();
}
const MAX_TASK_PAGE_LIMIT = 100;
const DEFAULT_SSE_BACKOFF_MS = 1000;
const MAX_SSE_BACKOFF_MS = 30_000;
/** Bound ordinary finite API calls; long-lived SSE opts out explicitly. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 8_000;

/** A typed API error with the server's error envelope. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;
  readonly requestId: string;
  readonly fields: Record<string, string> | null;
  readonly details: unknown | null;

  constructor(
    message: string,
    options: {
      status: number;
      code: string;
      retryable: boolean;
      requestId: string;
      fields?: Record<string, string> | null;
      details?: unknown | null;
    },
  ) {
    super(message);
    this.name = "ApiError";
    this.status = options.status;
    this.code = options.code;
    this.retryable = options.retryable;
    this.requestId = options.requestId;
    this.fields = options.fields ?? null;
    this.details = options.details ?? null;
  }
}

/** A network-level error when the server is unreachable or returns an invalid response. */
export class NetworkError extends Error {
  readonly retryable: boolean;
  readonly aborted: boolean;

  constructor(message: string, retryable = true, aborted = false) {
    super(message);
    this.name = "NetworkError";
    this.retryable = retryable && !aborted;
    this.aborted = aborted;
  }
}

/** Read the active bearer from memory on desktop or sessionStorage in a browser. */
export function getStoredToken(): string | null {
  if (isDesktop()) return desktopToken;
  try {
    return sessionStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Save the bearer token to sessionStorage. */
export function storeToken(token: string): void {
  if (isDesktop()) return;
  sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
  credentialChanged();
}

/** Remove the bearer token from sessionStorage. */
export function clearStoredToken(): void {
  if (isDesktop()) desktopToken = null;
  else sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  credentialChanged();
}

/** Check whether a token is present (without exposing it). */
export function hasStoredToken(): boolean {
  return getStoredToken() !== null;
}

export function onStoredTokenInvalidated(listener: () => void): () => void {
  window.addEventListener(TOKEN_INVALIDATED, listener);
  return () => window.removeEventListener(TOKEN_INVALIDATED, listener);
}

function decodeFragmentToken(fragment: string): string | null {
  const prefix = "access_token=";
  if (!fragment.startsWith(prefix)) return null;

  const encodedToken = fragment.slice(prefix.length);
  if (!encodedToken || encodedToken.includes("&")) return null;

  try {
    const token = decodeURIComponent(encodedToken.replace(/\+/g, " "));
    return token ? token : null;
  } catch {
    return null;
  }
}

/**
 * Parse and save an exact URL-fragment token, then scrub all token-bearing URL parts.
 * Query-string tokens are deliberately discarded and never used for authentication.
 * Tokens are never written to localStorage or logs.
 */
export function bootstrapFragmentToken(): boolean {
  if (isDesktop()) return false;
  const fragment = window.location.hash.startsWith("#")
    ? window.location.hash.slice(1)
    : window.location.hash;
  const token = decodeFragmentToken(fragment);
  const query = new URLSearchParams(window.location.search);
  const hadQueryToken = query.has("access_token");
  query.delete("access_token");

  if (window.location.hash || hadQueryToken) {
    const search = query.toString();
    history.replaceState(null, "", `${window.location.pathname}${search ? `?${search}` : ""}`);
  }

  if (!token) return false;
  storeToken(token);
  return true;
}

/** Generate a UUID v4 idempotency key for one logical operation. */
export function generateOperationId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  // Fallback for older browsers.
  return "00000000-0000-4000-8000-000000000000".replace(/0/g, () =>
    Math.floor(Math.random() * 16).toString(16),
  );
}

function authHeaders(): Record<string, string> {
  const token = getStoredToken();
  if (!token) throw new NetworkError("No access token available", false);
  return { Authorization: `Bearer ${token}` };
}

function jsonHeaders(operationId?: string): Record<string, string> {
  const headers: Record<string, string> = {
    ...authHeaders(),
    "Content-Type": "application/json",
  };
  if (operationId) {
    headers["Idempotency-Key"] = operationId;
  }
  return headers;
}

function mutationHeaders(operationId: string): Record<string, string> {
  return {
    ...authHeaders(),
    "Idempotency-Key": operationId,
  };
}

type RawFetchOptions = {
  /**
   * Milliseconds before the request is aborted as a retryable timeout.
   * `null` disables the timer (authenticated SSE). Default: {@link DEFAULT_REQUEST_TIMEOUT_MS}.
   */
  timeoutMs?: number | null;
};

async function rawFetch<T = Response>(
  input: RequestInfo | URL,
  init?: RequestInit,
  options?: RawFetchOptions,
  consume?: (response: Response) => T | Promise<T>,
): Promise<T> {
  const timeoutMs =
    options?.timeoutMs === null ? null : (options?.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
  const external = init?.signal ?? undefined;
  if (external?.aborted) throw new NetworkError("Request aborted", false, true);
  const deadline = timeoutMs === null ? undefined : new AbortController();
  const signal =
    deadline && external
      ? AbortSignal.any([external, deadline.signal])
      : (deadline?.signal ?? external);
  const timer =
    timeoutMs === null ? undefined : setTimeout(() => deadline?.abort(), Math.max(1, timeoutMs));
  const generation = tokenGeneration;

  try {
    const response = await fetch(input, {
      ...init,
      signal,
      credentials: "same-origin",
      ...(isDesktop() ? { redirect: "error" } : {}),
    });
    if (consume && signal?.aborted) throw signal.reason;
    if (!signal?.aborted && response.status === 401 && generation === tokenGeneration) {
      const token = getStoredToken();
      if (token && new Headers(init?.headers).get("Authorization") === `Bearer ${token}`) {
        clearStoredToken();
        window.dispatchEvent(new Event(TOKEN_INVALIDATED));
      }
    }
    const value = consume ? await consume(response) : (response as T);
    if (consume && signal?.aborted) throw signal.reason;
    return value;
  } catch (error) {
    if (deadline?.signal.aborted) throw new NetworkError("Request timed out");
    if (isAbortError(error) || external?.aborted) {
      throw new NetworkError("Request aborted", false, true);
    }
    if (error instanceof ApiError || error instanceof NetworkError) throw error;
    throw new NetworkError("Network request failed");
  } finally {
    clearTimeout(timer);
  }
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function isErrorEnvelope(body: unknown): body is ErrorEnvelope {
  if (!body || typeof body !== "object") return false;
  const envelope = body as Record<string, unknown>;
  if (
    typeof envelope.request_id !== "string" ||
    !envelope.error ||
    typeof envelope.error !== "object"
  ) {
    return false;
  }
  const error = envelope.error as Record<string, unknown>;
  return (
    typeof error.code === "string" &&
    typeof error.message === "string" &&
    typeof error.retryable === "boolean"
  );
}

function fieldsFromError(error: Record<string, unknown>): Record<string, string> | null {
  const fields = error.fields;
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) return null;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (typeof value === "string") out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function detailsFromError(error: Record<string, unknown>): unknown | null {
  if (!("details" in error)) return null;
  const details = error.details;
  if (details === null || details === undefined) return null;
  // Accept only JSON-ish values; never surface HTML response text here.
  if (
    typeof details === "string" ||
    typeof details === "number" ||
    typeof details === "boolean" ||
    (typeof details === "object" && !Array.isArray(details)) ||
    Array.isArray(details)
  ) {
    return details;
  }
  return null;
}

async function parseResponse<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;

  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    if (isAbortError(error)) {
      throw new NetworkError("Request aborted", false, true);
    }
    throw new NetworkError("Could not read the server response", response.ok);
  }
  if (!text) {
    throw new NetworkError(
      `Server returned an empty response (status ${response.status})`,
      response.ok,
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    // Never include response body text (may be HTML) in the thrown message.
    throw new NetworkError(
      `Server returned non-JSON response (status ${response.status})`,
      response.ok,
    );
  }

  if (!response.ok) {
    if (!isErrorEnvelope(body)) {
      throw new NetworkError(
        `Server returned an invalid error response (status ${response.status})`,
        false,
      );
    }
    const error = body.error as unknown as Record<string, unknown>;
    throw new ApiError(body.error.message, {
      status: response.status,
      code: body.error.code,
      retryable: body.error.retryable,
      requestId: body.request_id,
      fields: fieldsFromError(error),
      details: detailsFromError(error),
    });
  }
  return body as T;
}

/**
 * Retry an explicitly repeatable read once. Never use this to resolve an
 * ambiguous write: only its owner knows the credential, epoch, body and key.
 */
async function withNetworkRetry<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (!(error instanceof NetworkError) || !error.retryable || error.aborted) {
      throw error;
    }
    return operation();
  }
}

function clampLimit(limit: number | undefined): number | undefined {
  if (limit === undefined) return undefined;
  if (!Number.isFinite(limit) || limit < 1) return 1;
  return Math.min(Math.trunc(limit), MAX_TASK_PAGE_LIMIT);
}

function toQuery(params: TaskListParams | undefined): string {
  if (!params) return "";
  const search = new URLSearchParams();
  const limit = clampLimit(params.limit);
  const entries: [string, string | number | boolean | undefined][] = [
    ["view", params.view],
    ["search", params.search],
    ["status", params.status],
    ["project_id", params.project_id],
    ["section_id", params.section_id],
    ["parent_id", params.parent_id],
    ["tag_id", params.tag_id],
    ["tag_ids", params.tag_ids],
    ["priority", params.priority],
    ["due_on", params.due_on],
    ["due_before", params.due_before],
    ["due_after", params.due_after],
    ["someday", params.someday],
    ["overdue", params.overdue],
    ["sort", params.sort],
    ["cursor", params.cursor],
    ["limit", limit],
  ];
  for (const [key, value] of entries) {
    if (value === undefined || value === null) continue;
    search.set(key, String(value));
  }
  const qs = search.toString();
  return qs ? `?${qs}` : "";
}

function toSimpleQuery(
  params: Record<string, string | number | boolean | null | undefined> | undefined,
): string {
  if (!params) return "";
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    search.set(key, String(value));
  }
  const qs = search.toString();
  return qs ? `?${qs}` : "";
}

/** Authenticated JSON POST/PUT without an idempotency key (control-plane). */
async function sendJsonNoIdempotency<T>(
  path: string,
  options: {
    method: "POST" | "PUT" | "PATCH" | "DELETE";
    body?: unknown;
  },
): Promise<T> {
  const headers =
    options.body === undefined
      ? authHeaders()
      : { ...authHeaders(), "Content-Type": "application/json" };
  return rawFetch(
    path,
    {
      method: options.method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    },
    undefined,
    parseResponse<T>,
  );
}

async function getJson<T>(path: string, init?: RequestInit): Promise<T> {
  return rawFetch(
    path,
    {
      ...init,
      method: "GET",
      headers: { ...authHeaders(), ...(init?.headers as Record<string, string> | undefined) },
    },
    undefined,
    parseResponse<T>,
  );
}

/** Both HTTP replies and prepared writes must prove which change committed. */
export function verifyMutationReceipt(body: unknown, operationId: string): MutationResponse {
  if (
    !body ||
    typeof body !== "object" ||
    !("event" in body) ||
    !isCommittedEvent(body.event) ||
    body.event.operation_id !== operationId
  ) {
    throw new NetworkError("The server did not confirm this save.", false);
  }
  return body as MutationResponse;
}

async function sendMutation(
  path: string,
  options: {
    method: "POST" | "PUT" | "PATCH" | "DELETE";
    operationId: string;
    body?: unknown;
    json?: boolean;
    expectedEventEpoch?: string;
  },
): Promise<MutationResponse> {
  const headers =
    options.body !== undefined || options.json
      ? jsonHeaders(options.operationId)
      : mutationHeaders(options.operationId);
  if (options.expectedEventEpoch !== undefined) {
    headers["X-Junban-Event-Epoch"] = options.expectedEventEpoch;
  }
  return rawFetch(
    path,
    {
      method: options.method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    },
    undefined,
    async (response) => verifyMutationReceipt(await parseResponse(response), options.operationId),
  );
}

// ---------------------------------------------------------------------------
// Shared authenticated request seam (feature transports)
// ---------------------------------------------------------------------------

/**
 * Minimal options for feature-local transports (AI, etc.).
 * Keeps Authorization construction and envelope parsing in one place without
 * growing the endpoint facade.
 */
export type AuthenticatedRequestOptions = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** When set, sends the Idempotency-Key header. */
  operationId?: string;
  /** JSON-encoded body. */
  body?: unknown;
  /** Force Content-Type application/json even when body is omitted. */
  forceJson?: boolean;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /**
   * Milliseconds before abort; `null` disables (SSE). Default ordinary timeout.
   */
  timeoutMs?: number | null;
  /**
   * Opt in to one retry for a repeatable GET. A lost effect response never
   * silently re-dispatches provider, plugin, or workspace authority.
   */
  retryNetwork?: boolean;
};

function buildAuthenticatedHeaders(options: AuthenticatedRequestOptions): Record<string, string> {
  const headers: Record<string, string> = {
    ...authHeaders(),
    ...(options.headers ?? {}),
  };
  if (options.operationId) {
    headers["Idempotency-Key"] = options.operationId;
  }
  if (options.body !== undefined || options.forceJson) {
    if (!headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }
  }
  return headers;
}

/**
 * Authenticated fetch returning the raw Response (SSE and non-JSON callers).
 * Never logs Authorization or request bodies.
 */
export async function authenticatedFetch(
  path: string,
  options: AuthenticatedRequestOptions = {},
): Promise<Response> {
  const method = options.method ?? "GET";
  const retryNetwork = options.retryNetwork === true && method === "GET";
  const run = () =>
    rawFetch(
      path,
      {
        method,
        headers: buildAuthenticatedHeaders(options),
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: options.signal,
      },
      { timeoutMs: options.timeoutMs },
    );
  if (!retryNetwork) {
    return run();
  }
  return withNetworkRetry(run);
}

/**
 * Authenticated JSON request with standard error-envelope parsing.
 */
export async function authenticatedJson<T>(
  path: string,
  options: AuthenticatedRequestOptions = {},
): Promise<T> {
  const method = options.method ?? "GET";
  const run = () =>
    rawFetch(
      path,
      {
        method,
        headers: buildAuthenticatedHeaders(options),
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: options.signal,
      },
      { timeoutMs: options.timeoutMs },
      parseResponse<T>,
    );
  return options.retryNetwork === true && method === "GET" ? withNetworkRetry(run) : run();
}

/**
 * Parse a non-OK or JSON Response with the shared envelope rules.
 * Used by streaming callers after checking content-type.
 */
export async function parseAuthenticatedResponse<T>(response: Response): Promise<T> {
  return parseResponse<T>(response);
}

// ---------------------------------------------------------------------------
// Health / profile
// ---------------------------------------------------------------------------

/** Check server health (unauthenticated). */
export async function checkHealth(): Promise<boolean> {
  try {
    return await rawFetch("/api/v1/health", undefined, undefined, async (response) => {
      await response.body?.cancel();
      return response.ok;
    });
  } catch {
    return false;
  }
}

/** Health payload (unauthenticated). */
export async function getHealth(): Promise<HealthResponse> {
  return rawFetch("/api/v1/health", undefined, undefined, parseResponse<HealthResponse>);
}

export async function getProfile(): Promise<ProfileResponse> {
  return getJson<ProfileResponse>("/api/v1/profile");
}

/** Atomic event-stream epoch and revision snapshot. */
export async function getSyncState(signal?: AbortSignal): Promise<SyncStateResponse> {
  return getJson<SyncStateResponse>("/api/v1/sync-state", { signal });
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

/** Keyset task list/view/filter page. Limit is clamped to 1–100. */
export async function listTasks(
  params?: TaskListParams,
  signal?: AbortSignal,
): Promise<TaskListResponse> {
  return getJson<TaskListResponse>(`/api/v1/tasks${toQuery(params)}`, { signal });
}

export async function getTask(
  taskId: string,
  signal?: AbortSignal,
): Promise<TaskListResponse["tasks"][number]> {
  return getJson(`/api/v1/tasks/${taskId}`, { signal });
}

export async function createTask(
  body: CreateTaskRequest,
  operationId: string,
  expectedEventEpoch?: string,
): Promise<MutationResponse> {
  return sendMutation("/api/v1/tasks", { method: "POST", operationId, body, expectedEventEpoch });
}

/** Parse typed text and save it as one task on the owner, creating its new tags with it. */
export function captureTask(
  body: CaptureTaskRequest,
  operationId: string,
  expectedEventEpoch?: string,
): Promise<MutationResponse> {
  return sendMutation("/api/v1/tasks/capture", {
    method: "POST",
    operationId,
    body,
    expectedEventEpoch,
  });
}

export async function duplicateTask(
  taskId: string,
  body: DuplicateTaskRequest,
  operationId: string,
  expectedEventEpoch?: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/tasks/${taskId}/duplicate`, {
    method: "POST",
    operationId,
    body,
    expectedEventEpoch,
  });
}

export async function patchTask(
  taskId: string,
  body: PatchTaskRequest,
  operationId: string,
  expectedEventEpoch?: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/tasks/${taskId}`, {
    method: "PATCH",
    operationId,
    body,
    expectedEventEpoch,
  });
}

export async function deleteTask(taskId: string, operationId: string): Promise<MutationResponse> {
  return sendMutation(`/api/v1/tasks/${taskId}`, { method: "DELETE", operationId });
}

export async function completeTask(taskId: string, operationId: string): Promise<MutationResponse> {
  return sendMutation(`/api/v1/tasks/${taskId}/complete`, { method: "POST", operationId });
}

export async function uncompleteTask(
  taskId: string,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/tasks/${taskId}/uncomplete`, { method: "POST", operationId });
}

export async function cancelTask(taskId: string, operationId: string): Promise<MutationResponse> {
  return sendMutation(`/api/v1/tasks/${taskId}/cancel`, { method: "POST", operationId });
}

export async function reopenTask(taskId: string, operationId: string): Promise<MutationResponse> {
  return sendMutation(`/api/v1/tasks/${taskId}/reopen`, { method: "POST", operationId });
}

export async function moveTask(
  taskId: string,
  body: MoveTaskRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/tasks/${taskId}/move`, { method: "POST", operationId, body });
}

export async function reorderTasks(
  body: ReorderTasksRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation("/api/v1/tasks/reorder", { method: "POST", operationId, body });
}

export async function bulkTasks(
  body: BulkTasksRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation("/api/v1/tasks/actions", { method: "POST", operationId, body });
}

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

export async function getCatalog(): Promise<CatalogResponse> {
  return getJson<CatalogResponse>("/api/v1/catalog");
}

export async function createProject(
  body: CreateProjectRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation("/api/v1/projects", { method: "POST", operationId, body });
}

export async function patchProject(
  projectId: string,
  body: PatchProjectRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/projects/${projectId}`, { method: "PATCH", operationId, body });
}

export async function deleteProject(
  projectId: string,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/projects/${projectId}`, { method: "DELETE", operationId });
}

export async function createSection(
  body: CreateSectionRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation("/api/v1/sections", { method: "POST", operationId, body });
}

export async function patchSection(
  sectionId: string,
  body: PatchSectionRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/sections/${sectionId}`, { method: "PATCH", operationId, body });
}

export async function deleteSection(
  sectionId: string,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/sections/${sectionId}`, { method: "DELETE", operationId });
}

export async function createTag(
  body: CreateTagRequest,
  operationId: string,
  expectedEventEpoch?: string,
): Promise<MutationResponse> {
  return sendMutation("/api/v1/tags", { method: "POST", operationId, body, expectedEventEpoch });
}

export async function patchTag(
  tagId: string,
  body: PatchTagRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/tags/${tagId}`, { method: "PATCH", operationId, body });
}

export async function deleteTag(tagId: string, operationId: string): Promise<MutationResponse> {
  return sendMutation(`/api/v1/tags/${tagId}`, { method: "DELETE", operationId });
}

export async function createTemplate(
  body: CreateTemplateRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation("/api/v1/templates", { method: "POST", operationId, body });
}

export async function patchTemplate(
  templateId: string,
  body: PatchTemplateRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/templates/${templateId}`, { method: "PATCH", operationId, body });
}

export async function deleteTemplate(
  templateId: string,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/templates/${templateId}`, { method: "DELETE", operationId });
}

export async function applyTemplate(
  body: ApplyTemplateRequest,
  operationId: string,
  expectedEventEpoch?: string,
): Promise<MutationResponse> {
  return sendMutation("/api/v1/templates/apply", {
    method: "POST",
    operationId,
    body,
    expectedEventEpoch,
  });
}

export async function createSavedFilter(
  body: CreateSavedFilterRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation("/api/v1/saved_filters", { method: "POST", operationId, body });
}

export async function patchSavedFilter(
  filterId: string,
  body: PatchSavedFilterRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/saved_filters/${filterId}`, {
    method: "PATCH",
    operationId,
    body,
  });
}

export async function deleteSavedFilter(
  filterId: string,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/saved_filters/${filterId}`, { method: "DELETE", operationId });
}

// ---------------------------------------------------------------------------
// Comments / relations / activity
// ---------------------------------------------------------------------------

export async function listComments(taskId: string): Promise<CommentListResponse> {
  return getJson(`/api/v1/tasks/${taskId}/comments`);
}

export async function createComment(
  taskId: string,
  body: CreateCommentRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/tasks/${taskId}/comments`, { method: "POST", operationId, body });
}

export async function patchComment(
  commentId: string,
  body: PatchCommentRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/comments/${commentId}`, { method: "PATCH", operationId, body });
}

export async function deleteComment(
  commentId: string,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/comments/${commentId}`, { method: "DELETE", operationId });
}

export async function listRelations(taskId: string): Promise<RelationListResponse> {
  return getJson(`/api/v1/tasks/${taskId}/relations`);
}

export async function addRelation(
  taskId: string,
  body: AddRelationRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/tasks/${taskId}/relations`, { method: "POST", operationId, body });
}

export async function removeRelation(
  taskId: string,
  toTaskId: string,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/tasks/${taskId}/relations/${toTaskId}`, {
    method: "DELETE",
    operationId,
  });
}

export async function listTaskActivity(taskId: string): Promise<TaskActivityResponse> {
  return getJson(`/api/v1/tasks/${taskId}/activity`);
}

// ---------------------------------------------------------------------------
// Parsers (read-only; no idempotency key)
// ---------------------------------------------------------------------------

export async function parseQuickEntry(
  body: ParseQuickEntryRequest,
  signal?: AbortSignal,
): Promise<QuickEntryDto> {
  return authenticatedJson("/api/v1/parse/quick-entry", {
    method: "POST",
    body,
    signal,
    retryNetwork: false,
  });
}

export function previewTaskRecurrence(
  taskId: string,
  body: RecurrencePreviewRequest,
  signal?: AbortSignal,
): Promise<RecurrencePreviewResponse> {
  return authenticatedJson(`/api/v1/tasks/${taskId}/recurrence-preview`, {
    method: "POST",
    body,
    signal,
    retryNetwork: false,
  });
}

export async function parseFilter(body: ParseFilterRequest): Promise<ParsedFilterResponse> {
  return authenticatedJson("/api/v1/parse/filter", { method: "POST", body, retryNetwork: false });
}

export async function parseTextImport(body: ParseTextImportRequest): Promise<TextImportResponse> {
  return authenticatedJson("/api/v1/parse/text-import", {
    method: "POST",
    body,
    retryNetwork: false,
  });
}

// ---------------------------------------------------------------------------
// Calendar, planning, statistics and motivation
// ---------------------------------------------------------------------------

/** Bounded calendar range read. Civil `from`/`to` are required by the server. */
export async function listCalendarTasks(
  params: CalendarTasksParams,
): Promise<CalendarTasksResponse> {
  return getJson<CalendarTasksResponse>(`/api/v1/calendar/tasks${toSimpleQuery(params)}`);
}

export async function getDailyPlan(): Promise<DailyPlanResponse> {
  return getJson<DailyPlanResponse>("/api/v1/planning/daily");
}

export async function getEndOfDayPlan(): Promise<EndOfDayResponse> {
  return getJson<EndOfDayResponse>("/api/v1/planning/end-of-day");
}

export async function getWeeklyReview(): Promise<WeeklyReviewResponse> {
  return getJson<WeeklyReviewResponse>("/api/v1/planning/weekly");
}

export async function getTemporalSettings(): Promise<TemporalSettingsResponse> {
  return getJson<TemporalSettingsResponse>("/api/v1/settings/temporal");
}

/** Server-authoritative stats aggregates for an inclusive civil range. */
export async function getStats(params: StatsParams): Promise<StatsResponse> {
  return getJson<StatsResponse>(`/api/v1/stats${toSimpleQuery(params)}`);
}

export async function getNudges(signal?: AbortSignal): Promise<NudgesResponse> {
  return getJson<NudgesResponse>("/api/v1/nudges", { signal });
}

export async function getDopamineMenu(): Promise<DopamineMenuResponse> {
  return getJson<DopamineMenuResponse>("/api/v1/motivation/dopamine-menu");
}

export async function getEatTheFrog(params?: { scope: "today" }): Promise<EatTheFrogResponse> {
  return getJson<EatTheFrogResponse>(`/api/v1/motivation/eat-the-frog${toSimpleQuery(params)}`);
}

export async function getTaskJar(): Promise<TaskJarResponse> {
  return getJson<TaskJarResponse>("/api/v1/motivation/task-jar");
}

// ---------------------------------------------------------------------------
// Time blocks and slots
// ---------------------------------------------------------------------------

export async function listTimeBlocks(
  params?: TimeBlockRangeParams,
): Promise<TimeBlockListResponse> {
  return getJson<TimeBlockListResponse>(`/api/v1/time-blocks${toSimpleQuery(params)}`);
}

export async function createTimeBlock(
  body: CreateTimeBlockRequest,
  operationId: string,
  expectedEventEpoch?: string,
): Promise<MutationResponse> {
  return sendMutation("/api/v1/time-blocks", {
    method: "POST",
    operationId,
    body,
    expectedEventEpoch,
  });
}

export async function patchTimeBlock(
  timeBlockId: string,
  body: PatchTimeBlockRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/time-blocks/${timeBlockId}`, {
    method: "PATCH",
    operationId,
    body,
  });
}

export async function deleteTimeBlock(
  timeBlockId: string,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/time-blocks/${timeBlockId}`, {
    method: "DELETE",
    operationId,
  });
}

export async function moveTimeBlock(
  timeBlockId: string,
  body: MoveTimeBlockRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/time-blocks/${timeBlockId}/move`, {
    method: "POST",
    operationId,
    body,
  });
}

export async function resizeTimeBlock(
  timeBlockId: string,
  body: ResizeTimeBlockRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/time-blocks/${timeBlockId}/resize`, {
    method: "POST",
    operationId,
    body,
  });
}

export async function previewReplanTimeBlocks(): Promise<ReplanTimeBlocksPreviewResponse> {
  return getJson<ReplanTimeBlocksPreviewResponse>("/api/v1/time-blocks/replan/preview");
}

export async function replanTimeBlocks(
  body: ReplanTimeBlocksRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation("/api/v1/time-blocks/replan", { method: "POST", operationId, body });
}

export async function listTimeSlots(params?: TimeSlotRangeParams): Promise<TimeSlotListResponse> {
  return getJson<TimeSlotListResponse>(`/api/v1/time-slots${toSimpleQuery(params)}`);
}

export async function createTimeSlot(
  body: CreateTimeSlotRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation("/api/v1/time-slots", { method: "POST", operationId, body });
}

export async function patchTimeSlot(
  timeSlotId: string,
  body: PatchTimeSlotRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/time-slots/${timeSlotId}`, {
    method: "PATCH",
    operationId,
    body,
  });
}

export async function deleteTimeSlot(
  timeSlotId: string,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/time-slots/${timeSlotId}`, {
    method: "DELETE",
    operationId,
  });
}

export async function replaceTimeSlotTasks(
  timeSlotId: string,
  body: ReplaceTimeSlotTasksRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/time-slots/${timeSlotId}/tasks`, {
    method: "PUT",
    operationId,
    body,
    json: true,
  });
}

export async function appendTimeSlotTask(
  timeSlotId: string,
  body: AppendTimeSlotTaskRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/time-slots/${timeSlotId}/tasks`, {
    method: "POST",
    operationId,
    body,
  });
}

export async function removeTimeSlotTask(
  timeSlotId: string,
  taskId: string,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/time-slots/${timeSlotId}/tasks/${taskId}`, {
    method: "DELETE",
    operationId,
  });
}

// ---------------------------------------------------------------------------
// Reminders and delivery leases
// ---------------------------------------------------------------------------

export async function listTaskReminders(taskId: string): Promise<ReminderListResponse> {
  return getJson<ReminderListResponse>(`/api/v1/tasks/${taskId}/reminders`);
}

export async function rescheduleReminder(
  taskId: string,
  body: RescheduleReminderRequest,
  operationId: string,
  expectedEventEpoch?: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/tasks/${taskId}/reminders/reschedule`, {
    method: "POST",
    operationId,
    body,
    expectedEventEpoch,
  });
}

export async function dismissReminder(
  taskId: string,
  operationId: string,
  expectedEventEpoch?: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/tasks/${taskId}/reminders/dismiss`, {
    method: "POST",
    operationId,
    expectedEventEpoch,
  });
}

/** Control-plane lease acquire — no user revision / idempotency key. */
export async function acquireReminderLease(
  body: AcquireReminderLeaseRequest = {},
): Promise<ReminderDeliveryLeaseDto> {
  return sendJsonNoIdempotency("/api/v1/reminders/lease", { method: "POST", body });
}

export async function renewReminderLease(
  body: RenewReminderLeaseRequest,
): Promise<ReminderDeliveryLeaseDto> {
  return sendJsonNoIdempotency("/api/v1/reminders/lease/renew", { method: "POST", body });
}

export async function releaseReminderLease(body: ReleaseReminderLeaseRequest): Promise<void> {
  return sendJsonNoIdempotency("/api/v1/reminders/lease/release", { method: "POST", body });
}

export async function claimDueReminders(
  body: ClaimRemindersRequest,
): Promise<ClaimRemindersResponse> {
  return sendJsonNoIdempotency("/api/v1/reminders/claim", { method: "POST", body });
}

export async function settleReminderDelivered(body: SettleReminderDeliveredRequest): Promise<void> {
  return sendJsonNoIdempotency("/api/v1/reminders/settle/delivered", { method: "POST", body });
}

export async function settleReminderFailed(body: SettleReminderFailedRequest): Promise<void> {
  return sendJsonNoIdempotency("/api/v1/reminders/settle/failed", { method: "POST", body });
}

export async function markOwnerLostReminders(
  body: MarkOwnerLostRemindersRequest,
): Promise<MarkOwnerLostRemindersResponse> {
  return sendJsonNoIdempotency("/api/v1/reminders/owner-lost", { method: "POST", body });
}

// ---------------------------------------------------------------------------
// Settings, data transfers and hosted operations
// ---------------------------------------------------------------------------

const BACKUP_REQUEST_TIMEOUT_MS = 60_000;

function filenameFromContentDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const utf8 = /filename\*=(?:UTF-8''|utf-8'')([^;]+)/i.exec(header);
  if (utf8?.[1]) {
    try {
      return decodeURIComponent(utf8[1].trim().replace(/^"|"$/g, ""));
    } catch {
      // fall through
    }
  }
  const plain = /filename="([^"]+)"|filename=([^;]+)/i.exec(header);
  const raw = plain?.[1] ?? plain?.[2];
  if (raw) return raw.trim();
  return fallback;
}

async function throwIfNotOk(response: Response): Promise<void> {
  if (response.ok) return;
  // parseResponse throws ApiError / NetworkError for error envelopes.
  await parseResponse(response);
}

async function downloadAuthenticated(
  path: string,
  fallbackFilename: string,
  options?: RawFetchOptions,
): Promise<DownloadArtifact> {
  return withNetworkRetry(() =>
    rawFetch(path, { method: "GET", headers: authHeaders() }, options, async (response) => {
      await throwIfNotOk(response);
      const blob = await response.blob();
      const contentType = response.headers.get("content-type") ?? "application/octet-stream";
      const filename = filenameFromContentDisposition(
        response.headers.get("content-disposition"),
        fallbackFilename,
      );
      return { blob, filename, contentType };
    }),
  );
}

/** Full typed settings aggregate. */
export async function getSettings(): Promise<AppSettingsResponse> {
  return getJson<AppSettingsResponse>("/api/v1/settings");
}

/** Patch one or more settings sections. Requires an Idempotency-Key. */
export async function patchSettings(
  body: PatchSettingsRequest,
  operationId: string,
): Promise<MutationResponse> {
  return sendMutation("/api/v1/settings", {
    method: "PATCH",
    operationId,
    body,
  });
}

/** Preview a transfer import without writing. */
export async function previewImport(body: ImportPreviewRequest): Promise<TransferPreviewResponse> {
  return sendJsonNoIdempotency("/api/v1/imports/preview", { method: "POST", body });
}

/** Apply a previously previewed import (fingerprint must match). */
export async function applyImport(
  body: ImportApplyRequest,
  operationId: string,
  expectedEventEpoch?: string,
): Promise<MutationResponse> {
  return sendMutation("/api/v1/imports/apply", {
    method: "POST",
    operationId,
    body,
    expectedEventEpoch,
  });
}

/** Download tasks in a transfer format. */
export async function exportTasks(params: ExportTasksParams): Promise<DownloadArtifact> {
  const format = params.format || "json";
  const fallback =
    format === "csv"
      ? "junban-tasks.csv"
      : format === "markdown"
        ? "junban-tasks.md"
        : "junban-tasks.json";
  return downloadAuthenticated(`/api/v1/exports/tasks${toSimpleQuery(params)}`, fallback);
}

/** Create a complete profile backup download. */
export async function createBackup(): Promise<DownloadArtifact> {
  return downloadAuthenticated("/api/v1/backup", "junban.junban-backup", {
    timeoutMs: BACKUP_REQUEST_TIMEOUT_MS,
  });
}

function uploadBackup<T>(
  path: string,
  body: Blob,
  consume: (response: Response) => Promise<T>,
): Promise<T> {
  return rawFetch(
    path,
    {
      method: "POST",
      headers: { ...authHeaders(), "Content-Type": "application/octet-stream" },
      body,
    },
    { timeoutMs: BACKUP_REQUEST_TIMEOUT_MS },
    consume,
  );
}

export function validateBackup(file: File): Promise<void> {
  return uploadBackup("/api/v1/backup/validate", file, async (response) => {
    await throwIfNotOk(response);
    if (response.status !== 204)
      throw new NetworkError("Couldn't confirm the backup check.", false);
  });
}

/** Never automatically replay a possibly committed restore on either transport. */
export function restoreBackup(body: Blob): Promise<RestoreResponse> {
  return uploadBackup("/api/v1/backup/restore", body, parseResponse<RestoreResponse>);
}

/** Daily backups Junban keeps by itself on the computer running it. */
export async function getAutomaticBackups(): Promise<AutomaticBackupsResponse> {
  return getJson<AutomaticBackupsResponse>("/api/v1/backup/automatic");
}

export async function setAutomaticBackups(
  enabled: boolean,
  operationId: string,
): Promise<AutomaticBackupsResponse> {
  return authenticatedJson("/api/v1/backup/automatic", {
    method: "PUT",
    operationId,
    body: { enabled },
  });
}

/** Delete every kept automatic backup. */
export function deleteAutomaticBackups(): Promise<AutomaticBackupsResponse> {
  return authenticatedJson("/api/v1/backup/automatic", { method: "DELETE" });
}

/** Restore the automatic backup kept for `date`. Never replayed automatically. */
export function restoreAutomaticBackup(date: string): Promise<RestoreResponse> {
  return authenticatedJson("/api/v1/backup/automatic/restore", {
    method: "POST",
    body: { date },
    timeoutMs: BACKUP_REQUEST_TIMEOUT_MS,
  });
}

/** Effective Host allowlist (CLI + persisted). */
export async function getHosts(): Promise<HostListResponse> {
  return getJson<HostListResponse>("/api/v1/hosts");
}

/** Replace the persisted Host allowlist. */
export async function putHosts(body: HostListRequest): Promise<HostListResponse> {
  return sendJsonNoIdempotency("/api/v1/hosts", { method: "PUT", body });
}

/** Rotate the access token. The new token is shown once. */
export async function rotateToken(operationId: string): Promise<TokenRotationResponse> {
  return authenticatedJson("/api/v1/auth/rotate", {
    method: "POST",
    operationId,
  });
}

/** Bounded diagnostic ring snapshot. */
export async function getDiagnostics(): Promise<DiagnosticsResponse> {
  return getJson<DiagnosticsResponse>("/api/v1/diagnostics");
}

/** Clear the diagnostic ring (returns 204). */
export async function clearDiagnostics(): Promise<void> {
  return sendJsonNoIdempotency("/api/v1/diagnostics", { method: "DELETE" });
}

// ---------------------------------------------------------------------------
// Undo
// ---------------------------------------------------------------------------

/** Undo uses the source operation id in the path and a fresh Idempotency-Key. */
export async function undoOperation(
  sourceOperationId: string,
  operationId: string,
  expectedEventEpoch?: string,
): Promise<MutationResponse> {
  return sendMutation(`/api/v1/operations/${sourceOperationId}/undo`, {
    method: "POST",
    operationId,
    expectedEventEpoch,
  });
}

// ---------------------------------------------------------------------------
// SSE
// ---------------------------------------------------------------------------

/** SSE event parsed from the authenticated fetch stream. */
export interface SseEvent {
  id: string;
  event: string;
  data: CommittedEventDto;
}

export type SseTerminalError = {
  kind: "authentication" | "protocol";
  message: string;
};

export type SseResyncScope = { tasks: boolean; catalog: boolean; settings?: boolean };

export type SseSubscribeHandlers = {
  onEvent: (event: SseEvent) => void;
  /** Called when the stream asks for a coalesced query/catalog/settings refresh. */
  onResync: (scope: SseResyncScope, reason: string) => void | Promise<void>;
  onReconnect: () => void;
  onTerminal: (error: SseTerminalError) => void;
};

function reconnectDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timeout = window.setTimeout(done, ms);
    function resume() {
      if (document.visibilityState === "visible") done();
    }
    function done() {
      window.clearTimeout(timeout);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("pageshow", resume);
      signal.removeEventListener("abort", done);
      resolve();
    }
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pageshow", resume);
    if (signal.aborted) done();
    else signal.addEventListener("abort", done, { once: true });
  });
}

function nextBackoff(current: number): number {
  return Math.min(current * 2, MAX_SSE_BACKOFF_MS);
}

// One indefinite workspace response for this origin, not one per tab or bearer.
// No lock (including insecure contexts) means a finite authenticated read.
function tryLiveReader(): Promise<(() => void) | null> {
  return new Promise((resolve) => {
    try {
      if (!navigator.locks) return resolve(null);
      void navigator.locks
        .request("junban:live-reader", { ifAvailable: true }, (lock) => {
          if (!lock) return resolve(null);
          return new Promise<void>((release) => resolve(release));
        })
        .catch(() => resolve(null));
    } catch {
      resolve(null); // Storage access can be denied by browser policy.
    }
  });
}

/**
 * Subscribe to the revisioned SSE event stream using authenticated fetch.
 * Supports Last-Event-ID catch-up, bounded reconnect backoff, and treats unknown
 * event types / sync.resync_required as resync signals rather than fatal errors.
 * Browser EventSource is not used because the Authorization header is required.
 */
export function subscribeToEvents(
  onEvent: (event: SseEvent) => void | Promise<void>,
  onReconnect: () => void,
  onTerminal: (error: SseTerminalError) => void,
  initialSince = 0,
  onResync?: (scope: SseResyncScope, reason: string) => void | Promise<void>,
  options?: {
    resyncOnStart?: boolean;
    onConnected?: () => void;
    onEpoch?: (epoch: string) => void;
    onCommit?: (event: CommittedEventDto, epoch: string) => void;
    onCheckpoint?: (epoch: string, revision: number) => void;
  },
): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  const all = { tasks: true, catalog: true, settings: true };
  let checkpoint: { epoch: string; revision: number } | null = null;
  let resetAttempted = false;
  let backoff = DEFAULT_SSE_BACKOFF_MS;
  let connected = false;
  let generation = getCredentialGeneration();
  const controlCursors = new Map<string, string>();

  const stop = (kind: SseTerminalError["kind"], message: string) => {
    if (signal.aborted) return;
    controller.abort();
    onTerminal({ kind, message });
  };
  const resync = async (scope: SseResyncScope, reason: string) => {
    if (onResync) await onResync(scope, reason);
    else onReconnect();
  };
  const sample = async (requestSignal: AbortSignal, reason?: string) => {
    const sync = await getSyncState(requestSignal);
    if (!sync.event_epoch || !Number.isSafeInteger(sync.revision) || sync.revision < 0) {
      stop("protocol", "Event synchronization state is unavailable.");
      return null;
    }
    if (requestSignal.aborted) return null;
    // Fence obsolete forms before awaiting any list or settings refresh.
    options?.onEpoch?.(sync.event_epoch);
    if (reason) await resync(all, reason);
    if (requestSignal.aborted) return null;
    const revision = reason ? sync.revision : initialSince;
    options?.onCheckpoint?.(sync.event_epoch, revision);
    return { epoch: sync.event_epoch, revision };
  };

  void (async () => {
    while (!signal.aborted) {
      let release: (() => void) | null = null;
      const credential = getCredentialGeneration();
      const lifetime = credentialLifetime.signal;
      const session = AbortSignal.any([signal, lifetime]);
      try {
        if (!hasStoredToken()) {
          stop("authentication", "Event stream authentication failed.");
          return;
        }
        const changed = generation !== credential;
        if (changed) {
          checkpoint = null;
          connected = false;
          resetAttempted = false;
          generation = credential;
        }
        checkpoint ??= await sample(
          session,
          changed || options?.resyncOnStart ? "stream_restarted" : undefined,
        );
        if (lifetime.aborted) continue;
        if (!checkpoint || signal.aborted) return;
        const { epoch, revision } = checkpoint;
        release = await tryLiveReader();
        if (session.aborted) continue;
        const browser = release ? "live" : "snapshot";
        const query = new URLSearchParams({ event_epoch: epoch, since: String(revision), browser });
        const response = await rawFetch(
          `/api/v1/events?${query}`,
          {
            headers: { ...authHeaders(), "Last-Event-ID": String(revision) },
            signal: session,
          },
          // With no consume callback, rawFetch clears the deadline at headers.
          { timeoutMs: release ? null : DEFAULT_REQUEST_TIMEOUT_MS },
        );
        if (session.aborted) {
          void response.body?.cancel().catch(() => undefined);
          continue;
        }
        if (!response.ok || !isEventStream(response)) {
          void response.body?.cancel().catch(() => undefined);
          if (response.status === 401 || response.status === 403) {
            stop("authentication", "Event stream authentication failed.");
            return;
          }
          if (response.status === 409) {
            if (resetAttempted) {
              stop("protocol", "Event stream reset could not converge.");
              return;
            }
            resetAttempted = true;
            // Only a failed authoritative resample or a second 409 is terminal.
            checkpoint = null;
            checkpoint = await sample(session, "event_reset_required");
            continue;
          }
          if (response.status !== 408 && response.status !== 429 && response.status < 500) {
            stop("protocol", "Event stream returned an invalid response.");
            return;
          }
        } else {
          resetAttempted = false;
          const page = response.headers.get("x-junban-page");
          if (!release && page !== "end" && page !== "more") {
            await response.body.cancel();
            stop("protocol", "Event stream did not return a finite page.");
            return;
          }
          const instance = response.headers.get("x-junban-instance");
          if (!connected) options?.onConnected?.();
          connected = true;
          const openedAt = performance.now();
          const applyFrame = async (frame: EventFrame) => {
            let data: unknown;
            try {
              data = JSON.parse(frame.data);
            } catch {
              stop("protocol", "Event stream contained invalid JSON.");
              return;
            }
            const control =
              frame.event === "reminders_due"
                ? reminderControl
                : frame.event === "plugin_contributions_changed"
                  ? pluginControl
                  : undefined;
            if (control) {
              const cursor = `${credential}:${instance}:${frame.id}`;
              if (release || controlCursors.get(control) !== cursor) {
                publishControl(control, data, credential);
                controlCursors.set(control, cursor);
              }
              return;
            }
            if (!isCommittedEvent(data) || (frame.id && frame.id !== String(data.revision))) {
              stop("protocol", "Event stream contained an invalid event.");
              return;
            }
            const applied = checkpoint?.revision ?? revision;
            const marker = isResyncRequired(data.event_type);
            if (data.revision < applied || (!marker && data.revision === applied)) return;
            if (marker) {
              await resync(all, "sync.resync_required");
            } else {
              // Leave the checkpoint untouched and reopen for retained-log catch-up.
              if (data.revision !== applied + 1) throw new Error("Noncontiguous event stream");
              options?.onCommit?.(data, epoch);
              if (isKnownEventType(data.event_type)) {
                await onEvent({ id: String(data.revision), event: frame.event, data });
              } else {
                const { tasks, catalog, settings } = data.resync;
                await resync(
                  tasks || catalog || settings
                    ? { tasks, catalog, settings: Boolean(settings) }
                    : all,
                  "unknown_event_type",
                );
              }
            }
            if (!session.aborted) {
              checkpoint = { epoch, revision: data.revision };
              options?.onCheckpoint?.(epoch, data.revision);
              backoff = DEFAULT_SSE_BACKOFF_MS;
            }
          };
          // Applying a revision may await a REST read. Drain the bounded snapshot
          // first, so it cannot occupy the very slot that read is queued for.
          const batch: EventFrame[] | null = release ? null : [];
          await readEventFrames(
            response.body,
            session,
            batch
              ? (frame) => {
                  batch.push(frame);
                }
              : applyFrame,
            batch ? DEFAULT_REQUEST_TIMEOUT_MS : undefined,
          );
          session.throwIfAborted();
          if (batch) {
            for (const frame of batch) {
              if (session.aborted) break;
              await applyFrame(frame);
            }
          }
          if (!release) {
            backoff = DEFAULT_SSE_BACKOFF_MS;
            if (page === "end") await reconnectDelay(backoff, session);
            continue;
          }
          if (performance.now() - openedAt > MAX_SSE_BACKOFF_MS) backoff = DEFAULT_SSE_BACKOFF_MS;
        }
      } catch (error) {
        if (lifetime.aborted) continue;
        if (signal.aborted) return;
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          stop("authentication", "Event stream authentication failed.");
          return;
        }
        if (resetAttempted && !checkpoint) {
          stop("protocol", "Event stream reset could not converge.");
          return;
        }
      } finally {
        release?.();
      }
      if (signal.aborted) return;
      connected = false;
      onReconnect();
      await reconnectDelay(backoff, session);
      backoff = nextBackoff(backoff);
    }
  })();

  return () => controller.abort();
}

// ---------------------------------------------------------------------------
// Reminder wake SSE (control-plane, not revisioned)
// ---------------------------------------------------------------------------

export type ReminderWakeHandler = (payload: { sequence: number; server_now: string }) => void;

function isEventStream(
  response: Response,
): response is Response & { body: ReadableStream<Uint8Array> } {
  return Boolean(
    response.body && response.headers.get("content-type")?.includes("text/event-stream"),
  );
}

type EventFrame = { id: string; event: string; data: string };

async function readEventFrames(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onFrame: (frame: EventFrame) => void | Promise<void>,
  idleTimeoutMs?: number,
) {
  const reader = body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  let idleTimer: number | undefined;
  let stalled = false;
  const armIdleTimer =
    idleTimeoutMs === undefined
      ? undefined
      : () => {
          clearTimeout(idleTimer);
          idleTimer = window.setTimeout(() => {
            stalled = true;
            cancel();
          }, idleTimeoutMs);
        };
  const decoder = new TextDecoder();
  let pending = "";
  let frame: EventFrame = { id: "", event: "", data: "" };
  try {
    armIdleTimer?.();
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (stalled) throw new NetworkError("Event page stalled");
      if (done || signal.aborted) return;
      if (value.byteLength > 0) armIdleTimer?.();
      const lines = (pending + decoder.decode(value, { stream: true })).split("\n");
      pending = lines.pop() ?? "";
      for (const raw of lines) {
        if (signal.aborted) return;
        const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
        if (line === "") {
          if (frame.data) await onFrame(frame);
          frame = { id: "", event: "", data: "" };
        } else if (line.startsWith("event:")) {
          frame.event = line.slice(6).trim();
        } else if (line.startsWith("id:")) {
          frame.id = line.slice(3).trim();
        } else if (line.startsWith("data:")) {
          const text = line.startsWith("data: ") ? line.slice(6) : line.slice(5);
          frame.data += frame.data ? `\n${text}` : text;
        }
      }
    }
  } finally {
    clearTimeout(idleTimer);
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

const reminderControl = "/api/v1/reminders/events";
const pluginControl = "/api/v1/plugins/contributions/events";
type ControlPath = typeof reminderControl | typeof pluginControl;
type ControlListener = (value: unknown) => void;
const controls = new Map<ControlPath, Set<ControlListener>>();
const lastControls = new Map<ControlPath, { value: unknown; generation: number }>();

function publishControl(path: ControlPath, value: unknown, generation: number) {
  // A late plugin subscriber needs a full refresh, not just the most recent ID.
  lastControls.set(path, {
    value: path === pluginControl ? { plugin_id: null } : value,
    generation,
  });
  for (const listener of controls.get(path) ?? []) listener(value);
}

/** Control signals arrive on this tab's own authenticated workspace response. */
export function subscribeControlEvents(path: ControlPath, onData: ControlListener): () => void {
  let listeners = controls.get(path);
  if (!listeners) controls.set(path, (listeners = new Set()));
  listeners.add(onData);
  const last = lastControls.get(path);
  if (last?.generation === getCredentialGeneration()) onData(last.value);
  return () => {
    listeners.delete(onData);
  };
}

export function subscribeReminderWakes(onWake: ReminderWakeHandler): () => void {
  return subscribeControlEvents(reminderControl, (payload) => {
    if (
      payload &&
      typeof payload === "object" &&
      "sequence" in payload &&
      typeof payload.sequence === "number" &&
      "server_now" in payload &&
      typeof payload.server_now === "string"
    ) {
      onWake({ sequence: payload.sequence, server_now: payload.server_now });
    }
  });
}

export const TASK_PAGE_LIMIT = MAX_TASK_PAGE_LIMIT;
