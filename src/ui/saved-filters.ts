export const SAVED_FILTERS_KEY = "saved_filters";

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
  return parsed;
}
