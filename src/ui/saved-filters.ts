import { POST_COMMIT_DURABILITY_ERROR_CODE } from "../core/errors.js";
import { sanitizeUrlsInTextForLogging } from "../utils/url-sanitizer.js";

export const SAVED_FILTERS_KEY = "saved_filters";
export const SAVED_FILTERS_CHANGED_EVENT = "junban:saved-filters-changed";

const MAX_RETAINED_FAILURE_ERROR_LENGTH = 240;

export interface SavedFilter {
  id: string;
  name: string;
  query: string;
  color?: string;
}

function isSavedFilter(value: unknown): value is SavedFilter {
  if (typeof value !== "object" || value === null) return false;
  const filter = value as Record<string, unknown>;
  return (
    typeof filter.id === "string" &&
    typeof filter.name === "string" &&
    typeof filter.query === "string" &&
    (filter.color === undefined || typeof filter.color === "string")
  );
}

export function parseSavedFilters(value: string | null): SavedFilter[] {
  if (!value) return [];
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || !parsed.every(isSavedFilter)) {
    throw new Error("Saved filter data is invalid");
  }
  return cloneFilters(parsed);
}

/** A replayable user-level operation, never a stale replacement list. */
export type SavedFiltersMutation =
  | { kind: "add"; filter: SavedFilter }
  | {
      kind: "update";
      filterId: string;
      changes: Partial<Pick<SavedFilter, "name" | "query" | "color">>;
    }
  | { kind: "delete"; filterId: string };

export interface SavedFiltersPendingDurability {
  generation: number;
  serializedFilters: string;
  recovery: "application-lifecycle" | "manual-guidance";
}

/**
 * An exact pre-commit failure retained independently of the component that
 * submitted it. `baseFilter` supports compare-and-set retry while `draft`
 * keeps the user's editable add/update values available after remount.
 */
export interface SavedFiltersRetainedFailure {
  generation: number;
  mutation: SavedFiltersMutation;
  baseFilter: SavedFilter | null;
  draft: SavedFilter | null;
  error: string;
  status: "retryable" | "conflict";
  conflict: string | null;
}

export interface SavedFiltersCoordinatorState {
  /** Latest read or mutation snapshot accepted as app-wide authority. */
  snapshot: SavedFilter[] | null;
  latestRequestedGeneration: number;
  latestAppliedGeneration: number;
  /** Exact applied snapshots whose durability has not yet been acknowledged. */
  pendingDurability: SavedFiltersPendingDurability[];
  currentDurability:
    | { state: "durable" }
    | {
        state: "persistence-pending";
        generation: number;
        serializedFilters: string;
        recovery: "application-lifecycle" | "manual-guidance";
      };
  /** Definitive pre-commit failures awaiting retry, edit, or discard. */
  retainedFailures: SavedFiltersRetainedFailure[];
}

export interface SavedFiltersChangedDetail extends SavedFiltersCoordinatorState {
  transition: "queued" | "hydrated" | "applied" | "failed" | "recovered" | "discarded";
  generation: number;
}

declare global {
  interface WindowEventMap {
    [SAVED_FILTERS_CHANGED_EVENT]: CustomEvent<SavedFiltersChangedDetail>;
  }
}

interface SavedFiltersWriteSuccess {
  generation: number;
  previousFilters: SavedFilter[];
  filters: SavedFilter[];
  published: true;
}

export type SavedFiltersWriteResult =
  | (SavedFiltersWriteSuccess & { state: "persisted" })
  | (SavedFiltersWriteSuccess & { state: "reconciled" })
  | (SavedFiltersWriteSuccess & {
      state: "committed-persistence-pending";
      error: unknown;
      recovery: "application-lifecycle" | "manual-guidance";
    })
  | {
      state: "failed";
      generation: number;
      previousFilters: SavedFilter[];
      filters: SavedFilter[];
      published: false;
      error: unknown;
      failure: SavedFiltersRetainedFailure;
    };

interface InternalPendingDurability extends SavedFiltersPendingDurability {
  error: unknown;
}

interface MutationContext {
  baseFilter: SavedFilter | null;
  draft: SavedFilter | null;
}

interface MutationOptions {
  retryFailureGeneration?: number;
  supersedesFailureGeneration?: number;
}

type RecoveryEvaluation =
  | { state: "apply"; filters: SavedFilter[] }
  | { state: "reconciled" }
  | { state: "conflict"; message: string };

let latestRequestedWriteGeneration = 0;
let latestAppliedWriteGeneration = 0;
let authoritativeFilters: SavedFilter[] | null = null;
let writeTail: Promise<void> = Promise.resolve();
const pendingDurability = new Map<number, InternalPendingDurability>();
const retainedFailures = new Map<number, SavedFiltersRetainedFailure>();
const activeFailureRetries = new Map<number, Promise<SavedFiltersWriteResult>>();
let lifecycleRecoveryListenerInstalled = false;

function cloneFilter(filter: SavedFilter | null): SavedFilter | null {
  return filter ? { ...filter } : null;
}

function cloneFilters(filters: SavedFilter[]): SavedFilter[] {
  return filters.map((filter) => ({ ...filter }));
}

function cloneMutation(mutation: SavedFiltersMutation): SavedFiltersMutation {
  switch (mutation.kind) {
    case "add":
      return { kind: "add", filter: { ...mutation.filter } };
    case "update":
      return { kind: "update", filterId: mutation.filterId, changes: { ...mutation.changes } };
    case "delete":
      return { ...mutation };
  }
}

function clonePending(record: InternalPendingDurability): SavedFiltersPendingDurability {
  return {
    generation: record.generation,
    serializedFilters: record.serializedFilters,
    recovery: record.recovery,
  };
}

function cloneFailure(record: SavedFiltersRetainedFailure): SavedFiltersRetainedFailure {
  return {
    generation: record.generation,
    mutation: cloneMutation(record.mutation),
    baseFilter: cloneFilter(record.baseFilter),
    draft: cloneFilter(record.draft),
    error: record.error,
    status: record.status,
    conflict: record.conflict,
  };
}

export function getSavedFiltersCoordinatorState(): SavedFiltersCoordinatorState {
  const currentPending = pendingDurability.get(latestAppliedWriteGeneration);
  return {
    snapshot: authoritativeFilters ? cloneFilters(authoritativeFilters) : null,
    latestRequestedGeneration: latestRequestedWriteGeneration,
    latestAppliedGeneration: latestAppliedWriteGeneration,
    pendingDurability: Array.from(pendingDurability.values(), clonePending),
    currentDurability: currentPending
      ? {
          state: "persistence-pending",
          generation: currentPending.generation,
          serializedFilters: currentPending.serializedFilters,
          recovery: currentPending.recovery,
        }
      : { state: "durable" },
    retainedFailures: Array.from(retainedFailures.values(), cloneFailure),
  };
}

function publishCoordinatorState(
  transition: SavedFiltersChangedDetail["transition"],
  generation: number,
): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<SavedFiltersChangedDetail>(SAVED_FILTERS_CHANGED_EVENT, {
      detail: { ...getSavedFiltersCoordinatorState(), transition, generation },
    }),
  );
}

function isCommittedPersistencePending(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const metadata = error as { code?: unknown; committed?: unknown };
  return metadata.committed === true || metadata.code === POST_COMMIT_DURABILITY_ERROR_CODE;
}

function recoveryFor(error: unknown): SavedFiltersPendingDurability["recovery"] {
  const retryDurability = (error as { retryDurability?: unknown } | null)?.retryDurability;
  return typeof retryDurability === "function" ? "application-lifecycle" : "manual-guidance";
}

function boundedFailureMessage(error: unknown, fallback: string): string {
  const raw =
    error instanceof Error && error.message.trim()
      ? error.message
      : typeof error === "string" && error.trim()
        ? error
        : fallback;
  const sanitized = sanitizeUrlsInTextForLogging(raw).replace(/\s+/g, " ").trim() || fallback;
  return sanitized.length <= MAX_RETAINED_FAILURE_ERROR_LENGTH
    ? sanitized
    : `${sanitized.slice(0, MAX_RETAINED_FAILURE_ERROR_LENGTH - 1)}…`;
}

function fallbackFor(mutation: SavedFiltersMutation): string {
  switch (mutation.kind) {
    case "add":
      return "Saved filter could not be added";
    case "update":
      return "Saved filter could not be updated";
    case "delete":
      return "Saved filter could not be deleted";
  }
}

function acknowledgeLifecycleRecovery(): void {
  let recovered = false;
  for (const [generation, pending] of pendingDurability) {
    if (pending.recovery !== "application-lifecycle") continue;
    pendingDurability.delete(generation);
    recovered = true;
  }
  if (recovered) publishCoordinatorState("recovered", latestAppliedWriteGeneration);
}

function ensureLifecycleRecoveryListener(): void {
  if (lifecycleRecoveryListenerInstalled || typeof window === "undefined") return;
  window.addEventListener("junban:lifecycle-recovered", acknowledgeLifecycleRecovery);
  lifecycleRecoveryListenerInstalled = true;
}

function filtersEqual(left: SavedFilter, right: SavedFilter): boolean {
  return (
    left.id === right.id &&
    left.name === right.name &&
    left.query === right.query &&
    left.color === right.color
  );
}

function mutationContext(
  filters: SavedFilter[] | null,
  mutation: SavedFiltersMutation,
): MutationContext {
  const current = filters ?? [];
  switch (mutation.kind) {
    case "add":
      return {
        baseFilter: cloneFilter(current.find((filter) => filter.id === mutation.filter.id) ?? null),
        draft: { ...mutation.filter },
      };
    case "update": {
      const baseFilter = current.find((filter) => filter.id === mutation.filterId) ?? null;
      const completeDraft = baseFilter
        ? { ...baseFilter, ...mutation.changes, id: mutation.filterId }
        : typeof mutation.changes.name === "string" && typeof mutation.changes.query === "string"
          ? {
              id: mutation.filterId,
              name: mutation.changes.name,
              query: mutation.changes.query,
              ...(mutation.changes.color === undefined ? {} : { color: mutation.changes.color }),
            }
          : null;
      return { baseFilter: cloneFilter(baseFilter), draft: cloneFilter(completeDraft) };
    }
    case "delete": {
      const baseFilter = current.find((filter) => filter.id === mutation.filterId) ?? null;
      return { baseFilter: cloneFilter(baseFilter), draft: null };
    }
  }
}

function applyMutation(filters: SavedFilter[], mutation: SavedFiltersMutation): SavedFilter[] {
  const current = cloneFilters(filters);
  let next: SavedFilter[];

  switch (mutation.kind) {
    case "add": {
      const existing = current.find((filter) => filter.id === mutation.filter.id);
      if (existing && !filtersEqual(existing, mutation.filter)) {
        throw new Error("A different saved filter already uses this draft identity");
      }
      next = existing ? current : [...current, { ...mutation.filter }];
      break;
    }
    case "update": {
      const existingIndex = current.findIndex((filter) => filter.id === mutation.filterId);
      if (existingIndex < 0) {
        throw new Error("The saved filter to update is no longer available");
      }
      next = [...current];
      next[existingIndex] = { ...current[existingIndex], ...mutation.changes };
      break;
    }
    case "delete": {
      const existingIndex = current.findIndex((filter) => filter.id === mutation.filterId);
      if (existingIndex < 0) {
        throw new Error("The saved filter to delete is no longer available");
      }
      next = current.filter((filter) => filter.id !== mutation.filterId);
      break;
    }
  }

  if (!Array.isArray(next) || !next.every(isSavedFilter)) {
    throw new Error("Saved filter mutation produced invalid data");
  }
  return cloneFilters(next);
}

function changedUpdateKeys(
  changes: Extract<SavedFiltersMutation, { kind: "update" }>["changes"],
): Array<"name" | "query" | "color"> {
  const keys: Array<"name" | "query" | "color"> = [];
  if (Object.prototype.hasOwnProperty.call(changes, "name")) keys.push("name");
  if (Object.prototype.hasOwnProperty.call(changes, "query")) keys.push("query");
  if (Object.prototype.hasOwnProperty.call(changes, "color")) keys.push("color");
  return keys;
}

function evaluateFailureRecovery(
  filters: SavedFilter[],
  failure: SavedFiltersRetainedFailure,
): RecoveryEvaluation {
  const { mutation, baseFilter, draft } = failure;

  switch (mutation.kind) {
    case "add": {
      const current = filters.find((filter) => filter.id === mutation.filter.id);
      if (!current) return { state: "apply", filters: applyMutation(filters, mutation) };
      return filtersEqual(current, mutation.filter)
        ? { state: "reconciled" }
        : {
            state: "conflict",
            message:
              "A newer filter now uses this draft identity. Edit or discard the retained change.",
          };
    }
    case "update": {
      const current = filters.find((filter) => filter.id === mutation.filterId);
      if (!current || !baseFilter || !draft) {
        return {
          state: "conflict",
          message: "The filter changed or was removed before this update could be retried.",
        };
      }
      const keys = changedUpdateKeys(mutation.changes);
      if (keys.every((key) => current[key] === draft[key])) return { state: "reconciled" };
      if (keys.some((key) => current[key] !== baseFilter[key] && current[key] !== draft[key])) {
        return {
          state: "conflict",
          message:
            "A newer change updated the same filter fields. Edit or discard the retained change.",
        };
      }
      return { state: "apply", filters: applyMutation(filters, mutation) };
    }
    case "delete": {
      const current = filters.find((filter) => filter.id === mutation.filterId);
      if (!current) return { state: "reconciled" };
      if (!baseFilter || !filtersEqual(current, baseFilter)) {
        return {
          state: "conflict",
          message: "The filter changed after the failed deletion. Review it before deleting again.",
        };
      }
      return { state: "apply", filters: applyMutation(filters, mutation) };
    }
  }
}

function reconcileRetainedFailures(): void {
  if (authoritativeFilters === null) return;
  for (const [generation, failure] of retainedFailures) {
    const evaluation = evaluateFailureRecovery(authoritativeFilters, failure);
    if (evaluation.state === "reconciled") {
      retainedFailures.delete(generation);
      continue;
    }
    if (evaluation.state === "conflict") {
      failure.status = "conflict";
      failure.conflict = boundedFailureMessage(evaluation.message, "The retained change conflicts");
    } else {
      failure.status = "retryable";
      failure.conflict = null;
    }
  }
}

function retainFailure(
  generation: number,
  mutation: SavedFiltersMutation,
  context: MutationContext,
  error: unknown,
  options: MutationOptions,
): SavedFiltersRetainedFailure {
  if (options.retryFailureGeneration !== undefined) {
    retainedFailures.delete(options.retryFailureGeneration);
  }
  if (options.supersedesFailureGeneration !== undefined) {
    retainedFailures.delete(options.supersedesFailureGeneration);
  }

  const failure: SavedFiltersRetainedFailure = {
    generation,
    mutation: cloneMutation(mutation),
    baseFilter: cloneFilter(context.baseFilter),
    draft: cloneFilter(context.draft),
    error: boundedFailureMessage(error, fallbackFor(mutation)),
    status: "retryable",
    conflict: null,
  };

  if (authoritativeFilters !== null) {
    const evaluation = evaluateFailureRecovery(authoritativeFilters, failure);
    if (evaluation.state === "conflict") {
      failure.status = "conflict";
      failure.conflict = boundedFailureMessage(evaluation.message, "The retained change conflicts");
    }
  }

  retainedFailures.set(generation, failure);
  return cloneFailure(failure);
}

function removeSupersededFailure(options: MutationOptions): void {
  if (options.retryFailureGeneration !== undefined) {
    retainedFailures.delete(options.retryFailureGeneration);
  }
  if (options.supersedesFailureGeneration !== undefined) {
    retainedFailures.delete(options.supersedesFailureGeneration);
  }
}

/** Current requested generation, used to fence reads that began before a queued mutation. */
export function getSavedFiltersWriteGeneration(): number {
  return latestRequestedWriteGeneration;
}

/** Latest generation known to have applied, independent of later queued or failed generations. */
export function getSavedFiltersAppliedGeneration(): number {
  return latestAppliedWriteGeneration;
}

/**
 * Accept a read only if no mutation was requested after it began and no exact
 * applied snapshot is waiting for durability acknowledgement. Retained failed
 * descriptors are re-evaluated against the newly accepted authority.
 */
export function adoptSavedFiltersSnapshot(
  filters: SavedFilter[],
  observedWriteGeneration: number,
): boolean {
  if (observedWriteGeneration !== latestRequestedWriteGeneration || pendingDurability.size > 0) {
    return false;
  }
  authoritativeFilters = cloneFilters(filters);
  reconcileRetainedFailures();
  publishCoordinatorState("hydrated", latestAppliedWriteGeneration);
  return true;
}

function enqueueSavedFiltersMutation(
  mutation: SavedFiltersMutation,
  persist: (serializedFilters: string) => Promise<void>,
  options: MutationOptions = {},
): Promise<SavedFiltersWriteResult> {
  const descriptor = cloneMutation(mutation);
  const generation = ++latestRequestedWriteGeneration;
  publishCoordinatorState("queued", generation);

  const execution = writeTail.then(async (): Promise<SavedFiltersWriteResult> => {
    const previousFilters = cloneFilters(authoritativeFilters ?? []);
    let context = mutationContext(authoritativeFilters, descriptor);
    let nextFilters = previousFilters;

    if (options.retryFailureGeneration !== undefined) {
      const retained = retainedFailures.get(options.retryFailureGeneration);
      if (!retained) {
        publishCoordinatorState("recovered", generation);
        return {
          state: "reconciled",
          generation,
          previousFilters,
          filters: previousFilters,
          published: true,
        };
      }

      context = {
        baseFilter: cloneFilter(retained.baseFilter),
        draft: cloneFilter(retained.draft),
      };
      const evaluation =
        authoritativeFilters === null
          ? {
              state: "conflict" as const,
              message: "Saved filters must finish loading before this change can be retried.",
            }
          : evaluateFailureRecovery(authoritativeFilters, retained);

      if (evaluation.state === "reconciled") {
        retainedFailures.delete(options.retryFailureGeneration);
        publishCoordinatorState("recovered", generation);
        return {
          state: "reconciled",
          generation,
          previousFilters,
          filters: previousFilters,
          published: true,
        };
      }
      if (evaluation.state === "conflict") {
        retained.status = "conflict";
        retained.conflict = boundedFailureMessage(
          evaluation.message,
          "The retained change conflicts",
        );
        publishCoordinatorState("failed", generation);
        return {
          state: "failed",
          generation,
          previousFilters,
          filters: previousFilters,
          published: false,
          error: new Error(retained.conflict),
          failure: cloneFailure(retained),
        };
      }
      nextFilters = evaluation.filters;
    } else {
      try {
        if (authoritativeFilters === null) {
          throw new Error("Saved filters are not loaded yet");
        }
        nextFilters = applyMutation(authoritativeFilters, descriptor);
      } catch (error) {
        const failure = retainFailure(generation, descriptor, context, error, options);
        publishCoordinatorState("failed", generation);
        return {
          state: "failed",
          generation,
          previousFilters,
          filters: cloneFilters(nextFilters),
          published: false,
          error,
          failure,
        };
      }
    }

    const serializedFilters = JSON.stringify(nextFilters);
    let pendingError: unknown;
    try {
      await persist(serializedFilters);
    } catch (error) {
      if (!isCommittedPersistencePending(error)) {
        const failure = retainFailure(generation, descriptor, context, error, options);
        publishCoordinatorState("failed", generation);
        return {
          state: "failed",
          generation,
          previousFilters,
          filters: cloneFilters(nextFilters),
          published: false,
          error,
          failure,
        };
      }
      pendingError = error;
    }

    authoritativeFilters = cloneFilters(nextFilters);
    latestAppliedWriteGeneration = generation;
    removeSupersededFailure(options);
    reconcileRetainedFailures();

    if (pendingError === undefined) {
      // A successful post-commit boundary also acknowledges any earlier pending
      // writes serialized ahead of this snapshot in the same transport.
      pendingDurability.clear();
      publishCoordinatorState("applied", generation);
      return {
        state: "persisted",
        generation,
        previousFilters,
        filters: cloneFilters(nextFilters),
        published: true,
      };
    }

    const recovery = recoveryFor(pendingError);
    pendingDurability.set(generation, {
      generation,
      serializedFilters,
      recovery,
      error: pendingError,
    });
    if (recovery === "application-lifecycle") ensureLifecycleRecoveryListener();
    publishCoordinatorState("applied", generation);
    return {
      state: "committed-persistence-pending",
      generation,
      previousFilters,
      filters: cloneFilters(nextFilters),
      published: true,
      error: pendingError,
      recovery,
    };
  });

  writeTail = execution.then(
    () => undefined,
    () => undefined,
  );
  return execution;
}

/**
 * Serialize an app-wide semantic mutation. It is evaluated only at the head of
 * the queue against current authority. An edited recovery can explicitly
 * supersede the retained descriptor it replaces without losing failures that
 * settle after its caller unmounts.
 */
export function coordinateSavedFiltersMutation(
  mutation: SavedFiltersMutation,
  persist: (serializedFilters: string) => Promise<void>,
  options: { supersedesFailureGeneration?: number } = {},
): Promise<SavedFiltersWriteResult> {
  return enqueueSavedFiltersMutation(mutation, persist, options);
}

/** Retry one retained descriptor exactly once, serialized behind current writes. */
export function retrySavedFiltersMutation(
  failureGeneration: number,
  persist: (serializedFilters: string) => Promise<void>,
): Promise<SavedFiltersWriteResult> {
  const active = activeFailureRetries.get(failureGeneration);
  if (active) return active;

  const failure = retainedFailures.get(failureGeneration);
  if (!failure) {
    const filters = cloneFilters(authoritativeFilters ?? []);
    return Promise.resolve({
      state: "reconciled",
      generation: latestRequestedWriteGeneration,
      previousFilters: filters,
      filters: cloneFilters(filters),
      published: true,
    });
  }

  const execution = enqueueSavedFiltersMutation(cloneMutation(failure.mutation), persist, {
    retryFailureGeneration: failureGeneration,
  });
  activeFailureRetries.set(failureGeneration, execution);
  const clearActiveRetry = () => {
    if (activeFailureRetries.get(failureGeneration) === execution) {
      activeFailureRetries.delete(failureGeneration);
    }
  };
  void execution.then(clearActiveRetry, clearActiveRetry);
  return execution;
}

/** Explicitly discard a retained pre-commit failure and its draft. */
export function discardSavedFiltersMutationFailure(generation: number): boolean {
  if (!retainedFailures.delete(generation)) return false;
  publishCoordinatorState("discarded", generation);
  return true;
}

/** Test-only reset for the app-lifetime singleton. */
export function resetSavedFiltersCoordinatorForTests(): void {
  latestRequestedWriteGeneration = 0;
  latestAppliedWriteGeneration = 0;
  authoritativeFilters = null;
  pendingDurability.clear();
  retainedFailures.clear();
  activeFailureRetries.clear();
  writeTail = Promise.resolve();
}
