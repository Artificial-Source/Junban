import { useState, useEffect, useMemo, useCallback, useId, useRef } from "react";
import { SlidersHorizontal, Tag, ChevronDown, ChevronRight, Plus, X, Filter } from "lucide-react";
import { api } from "../api/index.js";
import type { Task } from "../../core/types.js";
import { createLogger } from "../../utils/logger.js";
import { sanitizeUrlsInTextForLogging } from "../../utils/url-sanitizer.js";
import {
  coordinateSavedFiltersWrite,
  getSavedFiltersWriteGeneration,
  parseSavedFilters,
  SAVED_FILTERS_CHANGED_EVENT,
  SAVED_FILTERS_KEY,
  SAVED_FILTERS_WRITE_STATE_EVENT,
  type SavedFilter,
  type SavedFiltersWriteResult,
} from "../saved-filters.js";

const log = createLogger("filters");

interface FiltersLabelsProps {
  tasks: Task[];
  onNavigateToFilter: (query: string) => void;
}

function generateId(): string {
  return Math.random().toString(36).slice(2, 10);
}

function boundedFilterName(name: string): string {
  const normalized = name.replace(/\s+/g, " ").trim();
  return normalized.length <= 80 ? normalized : `${normalized.slice(0, 77)}…`;
}

type FilterWriteFailure =
  | { kind: "snapshot"; filters: SavedFilter[]; error: string }
  | { kind: "delete"; filterId: string; filterName: string; error: string };

type FilterFocusRequest =
  | { kind: "destination"; filterId: string }
  | { kind: "delete"; filterId: string }
  | { kind: "add" };

interface FilterMutationStatus {
  message: string;
  persistencePending: boolean;
}

function pendingPersistenceGuidance(
  outcome: Extract<SavedFiltersWriteResult, { state: "committed-persistence-pending" }>,
): string {
  return outcome.recovery === "application-lifecycle"
    ? "Use Retry save in the persistence alert; do not repeat the filter change."
    : "Check server storage before refreshing; do not repeat the filter change.";
}

export function FiltersLabels({ tasks, onNavigateToFilter }: FiltersLabelsProps) {
  const generatedId = useId();
  const filtersRegionId = `${generatedId}-filters`;
  const labelsRegionId = `${generatedId}-labels`;
  const filterNameInputId = `${generatedId}-filter-name`;
  const filterQueryInputId = `${generatedId}-filter-query`;
  const tagNameInputId = `${generatedId}-tag-name`;
  const [filtersExpanded, setFiltersExpanded] = useState(true);
  const [labelsExpanded, setLabelsExpanded] = useState(true);
  const [savedFilters, setSavedFilters] = useState<SavedFilter[]>([]);
  const [tags, setTags] = useState<{ id: string; name: string; color: string }[]>([]);
  const [showAddFilter, setShowAddFilter] = useState(false);
  const [newFilterName, setNewFilterName] = useState("");
  const [newFilterQuery, setNewFilterQuery] = useState("");
  const [showAddTag, setShowAddTag] = useState(false);
  const [newTagName, setNewTagName] = useState("");
  const [filterLoadState, setFilterLoadState] = useState<{
    status: "loading" | "ready" | "error";
    hasData: boolean;
    error: string | null;
  }>({ status: "loading", hasData: false, error: null });
  const [filterWriteFailure, setFilterWriteFailure] = useState<FilterWriteFailure | null>(null);
  const [filterWritePending, setFilterWritePending] = useState(false);
  const [filterMutationStatus, setFilterMutationStatus] = useState<FilterMutationStatus | null>(
    null,
  );
  const [filterFocusRequest, setFilterFocusRequest] = useState<FilterFocusRequest | null>(null);
  const [tagLoadState, setTagLoadState] = useState<{
    status: "loading" | "ready" | "error";
    hasData: boolean;
    error: string | null;
  }>({ status: "loading", hasData: false, error: null });
  const mountedRef = useRef(false);
  const filterLoadSequenceRef = useRef(0);
  const filterHasDataRef = useRef(false);
  const filterWritePendingRef = useRef(false);
  const tagLoadSequenceRef = useRef(0);
  const filterDestinationRefs = useRef(new Map<string, HTMLButtonElement>());
  const filterDeleteRefs = useRef(new Map<string, HTMLButtonElement>());
  const addFilterButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      filterLoadSequenceRef.current += 1;
      filterWritePendingRef.current = false;
      tagLoadSequenceRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!filterFocusRequest || filterWritePending) return;

    const target =
      filterFocusRequest.kind === "destination"
        ? filterDestinationRefs.current.get(filterFocusRequest.filterId)
        : filterFocusRequest.kind === "delete"
          ? filterDeleteRefs.current.get(filterFocusRequest.filterId)
          : addFilterButtonRef.current;
    if (!target?.isConnected) return;

    target.focus({ preventScroll: true });
    setFilterFocusRequest(null);
  }, [filterFocusRequest, filterWritePending, savedFilters]);

  const loadSavedFilters = useCallback(async () => {
    const sequence = ++filterLoadSequenceRef.current;
    const writeGeneration = getSavedFiltersWriteGeneration();
    setFilterLoadState((current) => ({
      status: "loading",
      hasData: current.hasData,
      error: null,
    }));
    try {
      const value = await api.getAppSetting(SAVED_FILTERS_KEY);
      const parsed = parseSavedFilters(value);
      if (
        !mountedRef.current ||
        sequence !== filterLoadSequenceRef.current ||
        writeGeneration !== getSavedFiltersWriteGeneration()
      )
        return;
      filterHasDataRef.current = true;
      setSavedFilters(parsed);
      setFilterLoadState({ status: "ready", hasData: true, error: null });
    } catch (error) {
      if (
        !mountedRef.current ||
        sequence !== filterLoadSequenceRef.current ||
        writeGeneration !== getSavedFiltersWriteGeneration()
      )
        return;
      const message = sanitizeUrlsInTextForLogging(
        error instanceof Error ? error.message : "Saved filters are temporarily unavailable",
      );
      log.error("Failed to load saved filters", { error: message });
      setFilterLoadState((current) => ({
        status: "error",
        hasData: current.hasData,
        error: message,
      }));
    }
  }, []);

  useEffect(() => {
    void loadSavedFilters();
  }, [loadSavedFilters]);

  useEffect(() => {
    const handleSavedFiltersChanged = (
      event: WindowEventMap[typeof SAVED_FILTERS_CHANGED_EVENT],
    ) => {
      filterLoadSequenceRef.current += 1;
      filterHasDataRef.current = true;
      setSavedFilters(event.detail.filters.map((filter) => ({ ...filter })));
      setFilterLoadState({ status: "ready", hasData: true, error: null });
    };
    const handleSavedFiltersWriteState = (
      event: WindowEventMap[typeof SAVED_FILTERS_WRITE_STATE_EVENT],
    ) => {
      filterLoadSequenceRef.current += 1;
      if (
        event.detail.state !== "failed" ||
        event.detail.generation !== getSavedFiltersWriteGeneration()
      )
        return;
      if (filterHasDataRef.current) {
        setFilterLoadState({ status: "ready", hasData: true, error: null });
      } else {
        void loadSavedFilters();
      }
    };

    window.addEventListener(SAVED_FILTERS_CHANGED_EVENT, handleSavedFiltersChanged);
    window.addEventListener(SAVED_FILTERS_WRITE_STATE_EVENT, handleSavedFiltersWriteState);
    return () => {
      window.removeEventListener(SAVED_FILTERS_CHANGED_EVENT, handleSavedFiltersChanged);
      window.removeEventListener(SAVED_FILTERS_WRITE_STATE_EVENT, handleSavedFiltersWriteState);
    };
  }, [loadSavedFilters]);

  const loadTags = useCallback(async () => {
    const sequence = ++tagLoadSequenceRef.current;
    setTagLoadState((current) => ({
      status: "loading",
      hasData: current.hasData,
      error: null,
    }));
    try {
      const nextTags = await api.listTags();
      if (!mountedRef.current || sequence !== tagLoadSequenceRef.current) return;
      setTags(nextTags);
      setTagLoadState({ status: "ready", hasData: true, error: null });
    } catch (error) {
      if (!mountedRef.current || sequence !== tagLoadSequenceRef.current) return;
      const message = sanitizeUrlsInTextForLogging(
        error instanceof Error ? error.message : String(error),
      );
      log.error("Failed to load tags", { error: message });
      setTagLoadState((current) => ({
        status: "error",
        hasData: current.hasData,
        error: message,
      }));
    }
  }, []);

  // Load tags without replacing a previously successful list on failure.
  useEffect(() => {
    void loadTags();
    return () => {
      tagLoadSequenceRef.current += 1;
    };
  }, [loadTags]);

  const persistFilters = useCallback(async (filters: SavedFilter[]) => {
    if (filterWritePendingRef.current) return;

    filterWritePendingRef.current = true;
    setSavedFilters(filters);
    setFilterWritePending(true);
    setFilterWriteFailure(null);
    setFilterMutationStatus(null);

    const outcome = await coordinateSavedFiltersWrite(filters, (serializedFilters) =>
      api.setAppSetting(SAVED_FILTERS_KEY, serializedFilters),
    );
    if (!mountedRef.current) return;

    filterWritePendingRef.current = false;
    setFilterWritePending(false);
    if (outcome.generation !== getSavedFiltersWriteGeneration()) return;

    if (outcome.state === "failed") {
      const message = sanitizeUrlsInTextForLogging(
        outcome.error instanceof Error ? outcome.error.message : "Saved filters could not be saved",
      );
      log.error("Failed to persist filters", { error: message });
      setFilterWriteFailure({ kind: "snapshot", filters: outcome.filters, error: message });
      return;
    }

    if (outcome.state === "committed-persistence-pending") {
      setFilterMutationStatus({
        persistencePending: true,
        message: `The filter change was applied, but saving to disk is still pending. ${pendingPersistenceGuidance(outcome)}`,
      });
    }
  }, []);

  const handleAddFilter = () => {
    if (!newFilterName.trim() || !newFilterQuery.trim()) return;
    const filter: SavedFilter = {
      id: generateId(),
      name: newFilterName.trim(),
      query: newFilterQuery.trim(),
    };
    void persistFilters([...savedFilters, filter]);
    setNewFilterName("");
    setNewFilterQuery("");
    setShowAddFilter(false);
  };

  const handleDeleteFilter = useCallback(
    async (id: string) => {
      if (filterWritePendingRef.current) return;

      const deletedIndex = savedFilters.findIndex((filter) => filter.id === id);
      if (deletedIndex < 0) return;

      const deletedFilter = savedFilters[deletedIndex];
      const nextFilter = savedFilters[deletedIndex + 1] ?? savedFilters[deletedIndex - 1] ?? null;
      const nextFilters = savedFilters.filter((filter) => filter.id !== id);
      filterWritePendingRef.current = true;
      setFilterWritePending(true);
      setFilterWriteFailure(null);
      setFilterMutationStatus(null);

      const outcome = await coordinateSavedFiltersWrite(nextFilters, (serializedFilters) =>
        api.setAppSetting(SAVED_FILTERS_KEY, serializedFilters),
      );
      if (!mountedRef.current) return;

      filterWritePendingRef.current = false;
      setFilterWritePending(false);
      if (outcome.generation !== getSavedFiltersWriteGeneration()) return;

      if (outcome.state === "failed") {
        const message = sanitizeUrlsInTextForLogging(
          outcome.error instanceof Error
            ? outcome.error.message
            : "Saved filter could not be deleted",
        );
        log.error("Failed to delete filter", { error: message });
        setFilterWriteFailure({
          kind: "delete",
          filterId: deletedFilter.id,
          filterName: deletedFilter.name,
          error: message,
        });
        setFilterFocusRequest({ kind: "delete", filterId: deletedFilter.id });
        return;
      }

      setSavedFilters(nextFilters);
      const deletedMessage = `Deleted filter "${boundedFilterName(deletedFilter.name)}".`;
      setFilterMutationStatus(
        outcome.state === "committed-persistence-pending"
          ? {
              persistencePending: true,
              message: `${deletedMessage} The deletion was applied, but saving to disk is still pending. ${pendingPersistenceGuidance(outcome)}`,
            }
          : { persistencePending: false, message: deletedMessage },
      );
      setFilterFocusRequest(
        nextFilter ? { kind: "destination", filterId: nextFilter.id } : { kind: "add" },
      );
    },
    [savedFilters],
  );

  const handleAddTag = async () => {
    if (!newTagName.trim()) return;
    // Creating a tag by creating and immediately filtering - for now just navigate to the tag query
    // Tags are auto-created when assigned to tasks, so we just navigate
    setNewTagName("");
    setShowAddTag(false);
    onNavigateToFilter(`#${newTagName.trim()}`);
  };

  // Compute pending task count per tag
  const tagCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of tasks) {
      if (task.status !== "pending") continue;
      for (const tag of task.tags) {
        counts.set(tag.name, (counts.get(tag.name) ?? 0) + 1);
      }
    }
    return counts;
  }, [tasks]);

  return (
    <div>
      <div className="flex items-center gap-3 mb-4 md:mb-6">
        <SlidersHorizontal size={24} className="text-accent-foreground" />
        <h1 className="text-xl md:text-2xl font-bold text-on-surface">Filters & Labels</h1>
      </div>

      {/* My Filters Section */}
      <div className="mb-6">
        <button
          type="button"
          onClick={() => setFiltersExpanded(!filtersExpanded)}
          aria-expanded={filtersExpanded}
          aria-controls={filtersRegionId}
          className="flex items-center gap-2 text-sm font-semibold text-on-surface mb-2 hover:text-accent-foreground-hover transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          {filtersExpanded ? (
            <ChevronDown size={16} aria-hidden="true" />
          ) : (
            <ChevronRight size={16} aria-hidden="true" />
          )}
          My Filters
        </button>

        {filtersExpanded && (
          <div id={filtersRegionId} className="ml-1">
            {filterLoadState.status === "loading" && !filterLoadState.hasData && (
              <p className="text-sm text-on-surface-muted py-2 px-3" role="status">
                Loading filters...
              </p>
            )}
            {filterLoadState.status === "error" && (
              <div className="mx-3 my-2 rounded border border-error/30 bg-error/5 p-2" role="alert">
                <p className="text-sm text-error">
                  {filterLoadState.hasData
                    ? "Saved filters could not be refreshed. Showing the last known filters."
                    : "Saved filters could not be loaded."}
                  {filterLoadState.error ? ` ${filterLoadState.error}` : ""}
                </p>
                <button
                  type="button"
                  className="mt-2 rounded border border-border px-2 py-1 text-xs text-on-surface-secondary hover:bg-surface-secondary"
                  onClick={() => void loadSavedFilters()}
                >
                  Retry filters
                </button>
              </div>
            )}
            {filterWriteFailure && (
              <div className="mx-3 my-2 rounded border border-error/30 bg-error/5 p-2" role="alert">
                {filterWriteFailure.kind === "snapshot" ? (
                  <>
                    <p className="text-sm text-error">
                      Filter changes are not saved. Your draft list is retained.{" "}
                      {filterWriteFailure.error}
                    </p>
                    <button
                      type="button"
                      className="mt-2 rounded border border-current px-2 py-1 text-xs font-medium text-error hover:bg-error/10"
                      onClick={() => persistFilters(filterWriteFailure.filters)}
                    >
                      Retry saving filters
                    </button>
                  </>
                ) : (
                  <>
                    <p className="text-sm text-error">
                      Filter "{filterWriteFailure.filterName}" was not deleted.{" "}
                      {filterWriteFailure.error}
                    </p>
                    <button
                      type="button"
                      className="mt-2 rounded border border-current px-2 py-1 text-xs font-medium text-error hover:bg-error/10"
                      onClick={() => void handleDeleteFilter(filterWriteFailure.filterId)}
                    >
                      Retry deleting filter "{filterWriteFailure.filterName}"
                    </button>
                  </>
                )}
              </div>
            )}
            <div
              className={
                filterMutationStatus?.persistencePending
                  ? "mx-3 my-2 rounded border border-amber-400/40 bg-amber-950/30 p-2 text-sm text-amber-100"
                  : "sr-only"
              }
              role="status"
              aria-live="polite"
              aria-atomic="true"
            >
              {filterMutationStatus?.message ?? ""}
            </div>
            {filterLoadState.status === "ready" && savedFilters.length === 0 && !showAddFilter && (
              <p className="text-sm text-on-surface-muted py-2 px-3">
                Your list of filters will show up here.
              </p>
            )}

            <div className="space-y-0.5">
              {savedFilters.map((filter) => (
                <div
                  key={filter.id}
                  className="group flex items-center rounded-lg transition-colors hover:bg-surface-secondary focus-within:bg-surface-secondary"
                >
                  <button
                    ref={(element) => {
                      if (element) filterDestinationRefs.current.set(filter.id, element);
                      else filterDestinationRefs.current.delete(filter.id);
                    }}
                    type="button"
                    onClick={() => onNavigateToFilter(filter.query)}
                    aria-label={`Open filter "${filter.name}" (${filter.query})`}
                    className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                  >
                    <Filter
                      size={16}
                      aria-hidden="true"
                      className="text-on-surface-muted flex-shrink-0"
                    />
                    <span className="min-w-0 flex-1 truncate text-sm text-on-surface">
                      {filter.name}
                    </span>
                    <span className="max-w-48 truncate text-xs text-on-surface-muted">
                      {filter.query}
                    </span>
                  </button>
                  <button
                    ref={(element) => {
                      if (element) filterDeleteRefs.current.set(filter.id, element);
                      else filterDeleteRefs.current.delete(filter.id);
                    }}
                    type="button"
                    onClick={() => void handleDeleteFilter(filter.id)}
                    aria-label={`Delete filter "${filter.name}"`}
                    disabled={filterWritePending}
                    className="mr-2 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded text-on-surface-muted opacity-0 transition-opacity hover:text-error group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>

            {filterLoadState.hasData &&
              (showAddFilter ? (
                <div className="mt-2 px-3 space-y-2">
                  <label htmlFor={filterNameInputId} className="sr-only">
                    Filter name
                  </label>
                  <input
                    id={filterNameInputId}
                    type="text"
                    value={newFilterName}
                    onChange={(e) => setNewFilterName(e.target.value)}
                    placeholder="Filter name"
                    className="w-full px-3 py-1.5 text-sm border border-border rounded-lg bg-surface text-on-surface placeholder-on-surface-muted focus:outline-none focus:ring-2 focus:ring-focus"
                    autoFocus
                  />
                  <label htmlFor={filterQueryInputId} className="sr-only">
                    Filter query
                  </label>
                  <input
                    id={filterQueryInputId}
                    type="text"
                    value={newFilterQuery}
                    onChange={(e) => setNewFilterQuery(e.target.value)}
                    placeholder="Query (e.g., p1, #work, overdue)"
                    className="w-full px-3 py-1.5 text-sm border border-border rounded-lg bg-surface text-on-surface placeholder-on-surface-muted focus:outline-none focus:ring-2 focus:ring-focus"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleAddFilter();
                      if (e.key === "Escape") setShowAddFilter(false);
                    }}
                  />
                  <div className="flex gap-2">
                    <button
                      onClick={handleAddFilter}
                      disabled={filterWritePending}
                      className="px-3 py-1 text-xs font-medium rounded-md bg-accent-action text-on-accent-action hover:bg-accent-action-hover transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Add
                    </button>
                    <button
                      onClick={() => setShowAddFilter(false)}
                      className="px-3 py-1 text-xs font-medium rounded-md text-on-surface-secondary hover:bg-surface-tertiary transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  ref={addFilterButtonRef}
                  onClick={() => setShowAddFilter(true)}
                  className="flex items-center gap-2 mt-1 px-3 py-1.5 text-sm text-on-surface-muted hover:text-accent-foreground-hover transition-colors"
                >
                  <Plus size={14} />
                  Add filter
                </button>
              ))}
          </div>
        )}
      </div>

      {/* Labels Section */}
      <div>
        <button
          type="button"
          onClick={() => setLabelsExpanded(!labelsExpanded)}
          aria-expanded={labelsExpanded}
          aria-controls={labelsRegionId}
          className="flex items-center gap-2 text-sm font-semibold text-on-surface mb-2 hover:text-accent-foreground-hover transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          {labelsExpanded ? (
            <ChevronDown size={16} aria-hidden="true" />
          ) : (
            <ChevronRight size={16} aria-hidden="true" />
          )}
          Labels
        </button>

        {labelsExpanded && (
          <div id={labelsRegionId} className="ml-1">
            {tagLoadState.status === "loading" && !tagLoadState.hasData && (
              <p className="text-sm text-on-surface-muted py-2 px-3" role="status">
                Loading labels...
              </p>
            )}
            {tagLoadState.status === "error" && (
              <div className="mx-3 my-2 rounded border border-error/30 bg-error/5 p-2" role="alert">
                <p className="text-sm text-error">
                  {tagLoadState.hasData
                    ? "Labels could not be refreshed. Showing the last known labels."
                    : "Labels could not be loaded."}
                </p>
                <button
                  type="button"
                  className="mt-2 rounded border border-border px-2 py-1 text-xs text-on-surface-secondary hover:bg-surface-secondary"
                  onClick={() => void loadTags()}
                >
                  Retry labels
                </button>
              </div>
            )}
            {tagLoadState.hasData && tags.length === 0 && !showAddTag && (
              <p className="text-sm text-on-surface-muted py-2 px-3">
                No labels yet. Labels are created when you add tags to tasks.
              </p>
            )}

            <div className="space-y-0.5">
              {tags.map((tag) => {
                const count = tagCounts.get(tag.name) ?? 0;
                return (
                  <button
                    key={tag.id}
                    type="button"
                    className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                    onClick={() => onNavigateToFilter(`#${tag.name}`)}
                    aria-label={`Open label "${tag.name}"${
                      count > 0 ? ` (${count} pending ${count === 1 ? "task" : "tasks"})` : ""
                    }`}
                  >
                    {tag.color ? (
                      <span
                        aria-hidden="true"
                        className="w-3 h-3 rounded-full flex-shrink-0"
                        style={{ backgroundColor: tag.color }}
                      />
                    ) : (
                      <Tag
                        size={16}
                        aria-hidden="true"
                        className="text-on-surface-muted flex-shrink-0"
                      />
                    )}
                    <span className="flex-1 text-sm text-on-surface">{tag.name}</span>
                    {count > 0 && (
                      <span className="text-xs px-1.5 py-0.5 rounded-full bg-surface-tertiary text-on-surface-secondary">
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {showAddTag ? (
              <div className="mt-2 px-3 flex items-center gap-2">
                <label htmlFor={tagNameInputId} className="sr-only">
                  Label name
                </label>
                <input
                  id={tagNameInputId}
                  type="text"
                  value={newTagName}
                  onChange={(e) => setNewTagName(e.target.value)}
                  placeholder="Tag name"
                  className="flex-1 px-3 py-1.5 text-sm border border-border rounded-lg bg-surface text-on-surface placeholder-on-surface-muted focus:outline-none focus:ring-2 focus:ring-focus"
                  autoFocus
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleAddTag();
                    if (e.key === "Escape") setShowAddTag(false);
                  }}
                />
                <button
                  onClick={handleAddTag}
                  className="px-3 py-1 text-xs font-medium rounded-md bg-accent-action text-on-accent-action hover:bg-accent-action-hover transition-colors"
                >
                  Go
                </button>
                <button
                  onClick={() => setShowAddTag(false)}
                  className="px-3 py-1 text-xs font-medium rounded-md text-on-surface-secondary hover:bg-surface-tertiary transition-colors"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                onClick={() => setShowAddTag(true)}
                className="flex items-center gap-2 mt-1 px-3 py-1.5 text-sm text-on-surface-muted hover:text-accent-foreground-hover transition-colors"
              >
                <Plus size={14} />
                Add label
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
