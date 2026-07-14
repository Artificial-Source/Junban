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

export interface SavedFiltersChangedDetail {
  filters: SavedFilter[];
}

declare global {
  interface WindowEventMap {
    [SAVED_FILTERS_CHANGED_EVENT]: CustomEvent<SavedFiltersChangedDetail>;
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

/** Publish an acknowledged persisted snapshot to app-level saved-filter consumers. */
export function publishSavedFiltersChanged(filters: SavedFilter[]): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<SavedFiltersChangedDetail>(SAVED_FILTERS_CHANGED_EVENT, {
      detail: { filters: filters.map((filter) => ({ ...filter })) },
    }),
  );
}
