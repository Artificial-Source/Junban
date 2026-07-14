import { useState, useEffect, useMemo, useCallback, useId, useRef } from "react";
import { SlidersHorizontal, Tag, ChevronDown, ChevronRight, Plus, X, Filter } from "lucide-react";
import { api } from "../api/index.js";
import type { Task } from "../../core/types.js";
import { createLogger } from "../../utils/logger.js";
import { sanitizeUrlsInTextForLogging } from "../../utils/url-sanitizer.js";
import {
  adoptSavedFiltersSnapshot,
  coordinateSavedFiltersMutation,
  getSavedFiltersCoordinatorState,
  getSavedFiltersWriteGeneration,
  parseSavedFilters,
  SAVED_FILTERS_CHANGED_EVENT,
  SAVED_FILTERS_KEY,
  type SavedFilter,
  type SavedFiltersCoordinatorState,
  type SavedFiltersMutation,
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

type FilterMutationIntent =
  | { kind: "add"; filter: SavedFilter }
  | {
      kind: "update";
      filterId: string;
      filterName: string;
      changes: Extract<SavedFiltersMutation, { kind: "update" }>["changes"];
    }
  | { kind: "delete"; filterId: string; filterName: string };

interface FilterWriteFailure {
  intent: FilterMutationIntent;
  error: string;
}

type FilterFocusRequest =
  | { kind: "destination"; filterId: string }
  | { kind: "delete"; filterId: string }
  | { kind: "retry" }
  | { kind: "add" };

function mutationForIntent(intent: FilterMutationIntent): SavedFiltersMutation {
  switch (intent.kind) {
    case "add":
      return { kind: "add", filter: intent.filter };
    case "update":
      return { kind: "update", filterId: intent.filterId, changes: intent.changes };
    case "delete":
      return { kind: "delete", filterId: intent.filterId };
  }
}

function pendingPersistenceGuidance(recovery: "application-lifecycle" | "manual-guidance"): string {
  return recovery === "application-lifecycle"
    ? "Use Retry save in the persistence alert; do not repeat the filter change."
    : "The exact applied filter list is retained. Check server storage before refreshing; do not repeat the filter change.";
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
  const [filterCoordinatorState, setFilterCoordinatorState] =
    useState<SavedFiltersCoordinatorState>(getSavedFiltersCoordinatorState);
  const [savedFilters, setSavedFilters] = useState<SavedFilter[]>(
    () => getSavedFiltersCoordinatorState().snapshot ?? [],
  );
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
  }>(() => {
    const hasData = getSavedFiltersCoordinatorState().snapshot !== null;
    return { status: hasData ? "ready" : "loading", hasData, error: null };
  });
  const [filterWriteFailure, setFilterWriteFailure] = useState<FilterWriteFailure | null>(null);
  const [filterWritePending, setFilterWritePending] = useState(false);
  const [filterMutationStatus, setFilterMutationStatus] = useState("");
  const [filterFocusRequest, setFilterFocusRequest] = useState<FilterFocusRequest | null>(null);
  const [tagLoadState, setTagLoadState] = useState<{
    status: "loading" | "ready" | "error";
    hasData: boolean;
    error: string | null;
  }>({ status: "loading", hasData: false, error: null });
  const mountedRef = useRef(false);
  const filterLoadSequenceRef = useRef(0);
  const filterHasDataRef = useRef(getSavedFiltersCoordinatorState().snapshot !== null);
  const filterWritePendingRef = useRef(false);
  const tagLoadSequenceRef = useRef(0);
  const filterDestinationRefs = useRef(new Map<string, HTMLButtonElement>());
  const filterDeleteRefs = useRef(new Map<string, HTMLButtonElement>());
  const filterRetryButtonRef = useRef<HTMLButtonElement>(null);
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
          : filterFocusRequest.kind === "retry"
            ? filterRetryButtonRef.current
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

      const adopted = adoptSavedFiltersSnapshot(parsed, writeGeneration);
      const coordinatorSnapshot = getSavedFiltersCoordinatorState().snapshot;
      if (!adopted && coordinatorSnapshot === null) return;

      const authoritative = coordinatorSnapshot ?? parsed;
      filterHasDataRef.current = true;
      setSavedFilters(authoritative);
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
      setFilterCoordinatorState({
        snapshot: event.detail.snapshot?.map((filter) => ({ ...filter })) ?? null,
        latestRequestedGeneration: event.detail.latestRequestedGeneration,
        latestAppliedGeneration: event.detail.latestAppliedGeneration,
        pendingDurability: event.detail.pendingDurability.map((pending) => ({ ...pending })),
        currentDurability: { ...event.detail.currentDurability },
      });

      if (event.detail.snapshot !== null) {
        filterHasDataRef.current = true;
        // A local precommit failure owns its retained draft. Other transitions
        // publish the app-wide authoritative snapshot into this management view.
        if (event.detail.transition !== "queued" && event.detail.transition !== "failed") {
          setSavedFilters(event.detail.snapshot.map((filter) => ({ ...filter })));
        }
        setFilterLoadState({ status: "ready", hasData: true, error: null });
      } else if (event.detail.transition === "failed") {
        void loadSavedFilters();
      }
    };

    window.addEventListener(SAVED_FILTERS_CHANGED_EVENT, handleSavedFiltersChanged);
    return () => window.removeEventListener(SAVED_FILTERS_CHANGED_EVENT, handleSavedFiltersChanged);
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

  const runFilterMutation = useCallback(async (intent: FilterMutationIntent, retry = false) => {
    if (filterWritePendingRef.current) return;

    filterWritePendingRef.current = true;
    setFilterWritePending(true);
    if (!retry) setFilterWriteFailure(null);
    setFilterMutationStatus("");

    if (intent.kind === "add") {
      setSavedFilters((current) => {
        const existing = current.findIndex((filter) => filter.id === intent.filter.id);
        if (existing < 0) return [...current, { ...intent.filter }];
        const next = [...current];
        next[existing] = { ...intent.filter };
        return next;
      });
    }

    const outcome = await coordinateSavedFiltersMutation(
      mutationForIntent(intent),
      (serializedFilters) => api.setAppSetting(SAVED_FILTERS_KEY, serializedFilters),
    );
    if (!mountedRef.current) return;

    filterWritePendingRef.current = false;
    setFilterWritePending(false);

    if (outcome.state === "failed") {
      const fallback =
        intent.kind === "delete"
          ? "Saved filter could not be deleted"
          : "Saved filters could not be saved";
      const message = sanitizeUrlsInTextForLogging(
        outcome.error instanceof Error ? outcome.error.message : fallback,
      );
      log.error("Failed to persist saved-filter mutation", {
        kind: intent.kind,
        error: message,
      });
      setSavedFilters(intent.kind === "delete" ? outcome.previousFilters : outcome.filters);
      setFilterWriteFailure({ intent, error: message });
      setFilterFocusRequest(
        retry || intent.kind !== "delete"
          ? { kind: "retry" }
          : { kind: "delete", filterId: intent.filterId },
      );
      return;
    }

    setFilterWriteFailure(null);
    setSavedFilters(outcome.filters);

    if (intent.kind === "add") {
      setNewFilterName("");
      setNewFilterQuery("");
      setShowAddFilter(false);
      setFilterMutationStatus(`Added filter "${boundedFilterName(intent.filter.name)}".`);
      setFilterFocusRequest({ kind: "destination", filterId: intent.filter.id });
      return;
    }

    if (intent.kind === "update") {
      setFilterMutationStatus(`Updated filter "${boundedFilterName(intent.filterName)}".`);
      setFilterFocusRequest({ kind: "destination", filterId: intent.filterId });
      return;
    }

    const deletedIndex = outcome.previousFilters.findIndex(
      (filter) => filter.id === intent.filterId,
    );
    const adjacent =
      deletedIndex < 0
        ? null
        : (outcome.previousFilters[deletedIndex + 1] ??
          outcome.previousFilters[deletedIndex - 1] ??
          null);
    const focusFilter =
      (adjacent && outcome.filters.find((filter) => filter.id === adjacent.id)) ??
      outcome.filters[0] ??
      null;
    setFilterMutationStatus(`Deleted filter "${boundedFilterName(intent.filterName)}".`);
    setFilterFocusRequest(
      focusFilter ? { kind: "destination", filterId: focusFilter.id } : { kind: "add" },
    );
  }, []);

  const handleAddFilter = () => {
    if (!newFilterName.trim() || !newFilterQuery.trim()) return;
    void runFilterMutation({
      kind: "add",
      filter: {
        id: generateId(),
        name: newFilterName.trim(),
        query: newFilterQuery.trim(),
      },
    });
  };

  const closeAddFilter = useCallback(() => {
    if (filterWritePendingRef.current) return;
    if (filterWriteFailure?.intent.kind === "add") {
      setFilterWriteFailure(null);
      setSavedFilters(getSavedFiltersCoordinatorState().snapshot ?? []);
    }
    setNewFilterName("");
    setNewFilterQuery("");
    setShowAddFilter(false);
    setFilterFocusRequest({ kind: "add" });
  }, [filterWriteFailure]);

  const handleDeleteFilter = useCallback(
    (id: string) => {
      if (filterWritePendingRef.current) return;
      const filter = savedFilters.find((candidate) => candidate.id === id);
      if (!filter) return;
      void runFilterMutation({ kind: "delete", filterId: id, filterName: filter.name });
    },
    [runFilterMutation, savedFilters],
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
              <div
                className="mx-3 my-2 rounded border border-error/30 bg-error/5 p-2"
                role="alert"
                aria-busy={filterWritePending || undefined}
              >
                <p className="text-sm text-error">
                  {filterWriteFailure.intent.kind === "delete"
                    ? `Filter "${filterWriteFailure.intent.filterName}" was not deleted. `
                    : "Filter changes are not saved. Your draft list is retained. "}
                  {filterWriteFailure.error}
                </p>
                <button
                  ref={filterRetryButtonRef}
                  type="button"
                  className="mt-2 rounded border border-current px-2 py-1 text-xs font-medium text-error hover:bg-error/10 disabled:cursor-wait disabled:opacity-60"
                  onClick={() => void runFilterMutation(filterWriteFailure.intent, true)}
                  disabled={filterWritePending}
                  aria-busy={filterWritePending || undefined}
                >
                  {filterWritePending
                    ? "Retrying filter save…"
                    : filterWriteFailure.intent.kind === "delete"
                      ? `Retry deleting filter "${filterWriteFailure.intent.filterName}"`
                      : "Retry saving filters"}
                </button>
              </div>
            )}
            {filterCoordinatorState.currentDurability.state === "persistence-pending" && (
              <div
                className="mx-3 my-2 rounded border border-amber-400/40 bg-amber-950/30 p-2 text-sm text-amber-100"
                role="alert"
              >
                The filter change was applied, but saving is still pending.{" "}
                {pendingPersistenceGuidance(filterCoordinatorState.currentDurability.recovery)}
              </div>
            )}
            <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
              {filterMutationStatus}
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
                <form
                  className="mt-2 px-3 space-y-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    handleAddFilter();
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    event.preventDefault();
                    closeAddFilter();
                  }}
                >
                  <label htmlFor={filterNameInputId} className="sr-only">
                    Filter name
                  </label>
                  <input
                    id={filterNameInputId}
                    type="text"
                    value={newFilterName}
                    onChange={(e) => setNewFilterName(e.target.value)}
                    placeholder="Filter name"
                    className="w-full px-3 py-1.5 text-sm border border-border rounded-lg bg-surface text-on-surface placeholder-on-surface-muted focus:outline-none focus:ring-2 focus:ring-focus disabled:opacity-60"
                    autoFocus
                    disabled={filterWritePending}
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
                    className="w-full px-3 py-1.5 text-sm border border-border rounded-lg bg-surface text-on-surface placeholder-on-surface-muted focus:outline-none focus:ring-2 focus:ring-focus disabled:opacity-60"
                    disabled={filterWritePending}
                  />
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={filterWritePending || filterWriteFailure?.intent.kind === "add"}
                      className="px-3 py-1 text-xs font-medium rounded-md bg-accent-action text-on-accent-action hover:bg-accent-action-hover transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {filterWritePending ? "Adding…" : "Add"}
                    </button>
                    <button
                      type="button"
                      onClick={closeAddFilter}
                      disabled={filterWritePending}
                      className="px-3 py-1 text-xs font-medium rounded-md text-on-surface-secondary hover:bg-surface-tertiary transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  ref={addFilterButtonRef}
                  type="button"
                  onClick={() => {
                    setFilterMutationStatus("");
                    setShowAddFilter(true);
                  }}
                  className="flex items-center gap-2 mt-1 px-3 py-1.5 text-sm text-on-surface-muted hover:text-accent-foreground-hover transition-colors"
                >
                  <Plus size={14} aria-hidden="true" />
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
