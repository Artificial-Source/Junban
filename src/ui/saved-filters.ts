import { POST_COMMIT_DURABILITY_ERROR_CODE } from "../core/errors.js";

export const SAVED_FILTERS_KEY = "saved_filters";
export const SAVED_FILTERS_CHANGED_EVENT = "junban:saved-filters-changed";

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

export type SavedFiltersMutation =
  | { kind: "add"; filter: SavedFilter }
  | {
      kind: "update";
      filterId: string;
      changes: Partial<Pick<SavedFilter, "name" | "query" | "color">>;
    }
  | { kind: "delete"; filterId: string }
  | { kind: "apply"; apply: (filters: SavedFilter[]) => SavedFilter[] };

export interface SavedFiltersPendingDurability {
  generation: number;
  serializedFilters: string;
  recovery: "application-lifecycle" | "manual-guidance";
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
}

export interface SavedFiltersChangedDetail extends SavedFiltersCoordinatorState {
  transition: "queued" | "hydrated" | "applied" | "failed" | "recovered";
  generation: number;
}

declare global {
  interface WindowEventMap {
    [SAVED_FILTERS_CHANGED_EVENT]: CustomEvent<SavedFiltersChangedDetail>;
  }
}

export type SavedFiltersWriteResult =
  | {
      state: "persisted";
      generation: number;
      previousFilters: SavedFilter[];
      filters: SavedFilter[];
      published: true;
    }
  | {
      state: "committed-persistence-pending";
      generation: number;
      previousFilters: SavedFilter[];
      filters: SavedFilter[];
      published: true;
      error: unknown;
      recovery: "application-lifecycle" | "manual-guidance";
    }
  | {
      state: "failed";
      generation: number;
      previousFilters: SavedFilter[];
      filters: SavedFilter[];
      published: false;
      error: unknown;
    };

interface InternalPendingDurability extends SavedFiltersPendingDurability {
  error: unknown;
}

let latestRequestedWriteGeneration = 0;
let latestAppliedWriteGeneration = 0;
let authoritativeFilters: SavedFilter[] | null = null;
let writeTail: Promise<void> = Promise.resolve();
const pendingDurability = new Map<number, InternalPendingDurability>();
let lifecycleRecoveryListenerInstalled = false;

function cloneFilters(filters: SavedFilter[]): SavedFilter[] {
  return filters.map((filter) => ({ ...filter }));
}

function clonePending(record: InternalPendingDurability): SavedFiltersPendingDurability {
  return {
    generation: record.generation,
    serializedFilters: record.serializedFilters,
    recovery: record.recovery,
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

function applyMutation(filters: SavedFilter[], mutation: SavedFiltersMutation): SavedFilter[] {
  const current = cloneFilters(filters);
  let next: SavedFilter[];

  switch (mutation.kind) {
    case "add": {
      const existingIndex = current.findIndex((filter) => filter.id === mutation.filter.id);
      if (existingIndex < 0) next = [...current, { ...mutation.filter }];
      else {
        next = [...current];
        next[existingIndex] = { ...mutation.filter };
      }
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
    case "delete":
      next = current.filter((filter) => filter.id !== mutation.filterId);
      break;
    case "apply":
      next = mutation.apply(current);
      break;
  }

  if (!Array.isArray(next) || !next.every(isSavedFilter)) {
    throw new Error("Saved filter mutation produced invalid data");
  }
  return cloneFilters(next);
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
 * applied snapshot is waiting for durability acknowledgement.
 */
export function adoptSavedFiltersSnapshot(
  filters: SavedFilter[],
  observedWriteGeneration: number,
): boolean {
  if (observedWriteGeneration !== latestRequestedWriteGeneration || pendingDurability.size > 0) {
    return false;
  }
  authoritativeFilters = cloneFilters(filters);
  publishCoordinatorState("hydrated", latestAppliedWriteGeneration);
  return true;
}

/**
 * Serialize every app-wide saved-filter mutation. The semantic mutation is
 * evaluated only when it reaches the head of the queue, against the latest
 * authoritative applied snapshot, so a remounted caller cannot commit a stale
 * full-list replacement. Every applied generation publishes before the next
 * queued persistence attempt begins; a later precommit failure therefore
 * cannot suppress an older applied result.
 */
export function coordinateSavedFiltersMutation(
  mutation: SavedFiltersMutation,
  persist: (serializedFilters: string) => Promise<void>,
): Promise<SavedFiltersWriteResult> {
  const generation = ++latestRequestedWriteGeneration;
  publishCoordinatorState("queued", generation);

  const execution = writeTail.then(async (): Promise<SavedFiltersWriteResult> => {
    const previousFilters = cloneFilters(authoritativeFilters ?? []);
    let nextFilters = previousFilters;
    let serializedFilters: string;

    try {
      if (authoritativeFilters === null) {
        throw new Error("Saved filters are not loaded yet");
      }
      nextFilters = applyMutation(authoritativeFilters, mutation);
      serializedFilters = JSON.stringify(nextFilters);
    } catch (error) {
      publishCoordinatorState("failed", generation);
      return {
        state: "failed",
        generation,
        previousFilters,
        filters: cloneFilters(nextFilters),
        published: false,
        error,
      };
    }

    let pendingError: unknown;
    try {
      await persist(serializedFilters);
    } catch (error) {
      if (!isCommittedPersistencePending(error)) {
        publishCoordinatorState("failed", generation);
        return {
          state: "failed",
          generation,
          previousFilters,
          filters: cloneFilters(nextFilters),
          published: false,
          error,
        };
      }
      pendingError = error;
    }

    authoritativeFilters = cloneFilters(nextFilters);
    latestAppliedWriteGeneration = generation;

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

/** Test-only reset for the app-lifetime singleton. */
export function resetSavedFiltersCoordinatorForTests(): void {
  latestRequestedWriteGeneration = 0;
  latestAppliedWriteGeneration = 0;
  authoritativeFilters = null;
  pendingDurability.clear();
  writeTail = Promise.resolve();
}
