import { POST_COMMIT_DURABILITY_ERROR_CODE } from "../core/errors.js";

export const SAVED_FILTERS_KEY = "saved_filters";
export const SAVED_FILTERS_CHANGED_EVENT = "junban:saved-filters-changed";
export const SAVED_FILTERS_WRITE_STATE_EVENT = "junban:saved-filters-write-state";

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

export interface SavedFiltersChangedDetail {
  filters: SavedFilter[];
  generation: number;
  persistencePending: boolean;
}

export interface SavedFiltersWriteStateDetail {
  generation: number;
  state: "started" | "failed";
}

declare global {
  interface WindowEventMap {
    [SAVED_FILTERS_CHANGED_EVENT]: CustomEvent<SavedFiltersChangedDetail>;
    [SAVED_FILTERS_WRITE_STATE_EVENT]: CustomEvent<SavedFiltersWriteStateDetail>;
  }
}

export function parseSavedFilters(value: string | null): SavedFilter[] {
  if (!value) return [];
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || !parsed.every(isSavedFilter)) {
    throw new Error("Saved filter data is invalid");
  }
  return parsed;
}

export type SavedFiltersWriteResult =
  | {
      state: "persisted";
      generation: number;
      filters: SavedFilter[];
      published: boolean;
    }
  | {
      state: "committed-persistence-pending";
      generation: number;
      filters: SavedFilter[];
      published: boolean;
      error: unknown;
      recovery: "application-lifecycle" | "manual-guidance";
    }
  | {
      state: "failed";
      generation: number;
      filters: SavedFilter[];
      published: false;
      error: unknown;
    };

let latestStartedWriteGeneration = 0;

function cloneFilters(filters: SavedFilter[]): SavedFilter[] {
  return filters.map((filter) => ({ ...filter }));
}

function dispatchWriteState(detail: SavedFiltersWriteStateDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<SavedFiltersWriteStateDetail>(SAVED_FILTERS_WRITE_STATE_EVENT, { detail }),
  );
}

function publishSavedFiltersChanged(
  filters: SavedFilter[],
  generation: number,
  persistencePending: boolean,
): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<SavedFiltersChangedDetail>(SAVED_FILTERS_CHANGED_EVENT, {
      detail: {
        filters: cloneFilters(filters),
        generation,
        persistencePending,
      },
    }),
  );
}

function isCommittedPersistencePending(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const metadata = error as { code?: unknown; committed?: unknown };
  return metadata.committed === true || metadata.code === POST_COMMIT_DURABILITY_ERROR_CODE;
}

/** Current app-lifetime write generation, used to fence reads started before a mutation. */
export function getSavedFiltersWriteGeneration(): number {
  return latestStartedWriteGeneration;
}

/**
 * Owns app-wide saved-filter write ordering. Every logical add/edit/delete must
 * pass its complete next snapshot through this coordinator. A component may
 * unmount while the writer is unresolved; only the newest started generation
 * may publish an applied snapshot when it settles.
 */
export async function coordinateSavedFiltersWrite(
  filters: SavedFilter[],
  persist: (serializedFilters: string) => Promise<void>,
): Promise<SavedFiltersWriteResult> {
  const snapshot = cloneFilters(filters);
  const generation = ++latestStartedWriteGeneration;
  dispatchWriteState({ generation, state: "started" });

  let pendingError: unknown;
  try {
    await persist(JSON.stringify(snapshot));
  } catch (error) {
    if (!isCommittedPersistencePending(error)) {
      if (generation === latestStartedWriteGeneration) {
        dispatchWriteState({ generation, state: "failed" });
      }
      return { state: "failed", generation, filters: snapshot, published: false, error };
    }
    pendingError = error;
  }

  const published = generation === latestStartedWriteGeneration;
  if (published) {
    publishSavedFiltersChanged(snapshot, generation, pendingError !== undefined);
  }

  if (pendingError !== undefined) {
    const retryDurability = (pendingError as { retryDurability?: unknown }).retryDurability;
    return {
      state: "committed-persistence-pending",
      generation,
      filters: snapshot,
      published,
      error: pendingError,
      recovery: typeof retryDurability === "function" ? "application-lifecycle" : "manual-guidance",
    };
  }

  return { state: "persisted", generation, filters: snapshot, published };
}
