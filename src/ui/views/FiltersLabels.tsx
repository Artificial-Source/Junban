import { useState, useEffect, useMemo, useCallback, useId, useRef } from "react";
import {
  SlidersHorizontal,
  Tag,
  ChevronDown,
  ChevronRight,
  Plus,
  Pencil,
  X,
  Filter,
} from "lucide-react";
import { api } from "../api/index.js";
import type { Task } from "../../core/types.js";
import { createLogger } from "../../utils/logger.js";
import { sanitizeUrlsInTextForLogging } from "../../utils/url-sanitizer.js";
import {
  adoptSavedFiltersSnapshot,
  coordinateSavedFiltersMutation,
  discardSavedFiltersMutationFailure,
  getSavedFiltersCoordinatorState,
  getSavedFiltersWriteGeneration,
  parseSavedFilters,
  retrySavedFiltersMutation,
  SAVED_FILTERS_CHANGED_EVENT,
  SAVED_FILTERS_KEY,
  type SavedFilter,
  type SavedFiltersCoordinatorState,
  type SavedFiltersMutation,
  type SavedFiltersRetainedFailure,
  type SavedFiltersUpdatePatch,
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

type FilterEditor =
  | { kind: "add"; recoveryGeneration?: number }
  | {
      kind: "update";
      filterId: string;
      baseFilter: SavedFilter;
      recoveryGeneration?: number;
    };

type FilterFocusRequest =
  | { kind: "destination"; filterId: string }
  | { kind: "delete"; filterId: string }
  | { kind: "edit"; filterId: string }
  | { kind: "recovery"; generation: number }
  | { kind: "editor" }
  | { kind: "add" };

function retainedFailureName(failure: SavedFiltersRetainedFailure): string {
  return boundedFilterName(
    failure.draft?.name ?? failure.baseFilter?.name ?? failure.mutation.kind,
  );
}

function patchHas(
  failure: SavedFiltersRetainedFailure,
  field: "name" | "query" | "color",
): boolean {
  return (
    failure.fieldPatch !== null && Object.prototype.hasOwnProperty.call(failure.fieldPatch, field)
  );
}

function retainedUpdateDraft(
  failure: SavedFiltersRetainedFailure,
  filters: SavedFilter[],
): SavedFilter | null {
  const mutation = failure.mutation;
  if (mutation.kind !== "update" || !failure.fieldPatch) return failure.draft;
  const latest = filters.find((filter) => filter.id === mutation.filterId);
  const authority = latest ?? failure.baseFilter;
  return authority ? { ...authority, ...failure.fieldPatch } : failure.draft;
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
  const [filterEditor, setFilterEditor] = useState<FilterEditor | null>(null);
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
  const [filterWritePending, setFilterWritePending] = useState(false);
  const [filterMutationStatus, setFilterMutationStatus] = useState("");
  const [filterFocusRequest, setFilterFocusRequest] = useState<FilterFocusRequest | null>(() => {
    const failures = getSavedFiltersCoordinatorState().retainedFailures;
    const newestFailure = failures[failures.length - 1];
    return newestFailure ? { kind: "recovery", generation: newestFailure.generation } : null;
  });
  const [tagLoadState, setTagLoadState] = useState<{
    status: "loading" | "ready" | "error";
    hasData: boolean;
    error: string | null;
  }>({ status: "loading", hasData: false, error: null });
  const filterFocusRequestRef = useRef(filterFocusRequest);
  const requestFilterFocus = useCallback((request: FilterFocusRequest | null) => {
    filterFocusRequestRef.current = request;
    setFilterFocusRequest(request);
  }, []);
  const mountedRef = useRef(false);
  const filterLoadSequenceRef = useRef(0);
  const filterHasDataRef = useRef(getSavedFiltersCoordinatorState().snapshot !== null);
  const filterWritePendingRef = useRef(false);
  const retainedFailuresRef = useRef(getSavedFiltersCoordinatorState().retainedFailures);
  const tagLoadSequenceRef = useRef(0);
  const filterDestinationRefs = useRef(new Map<string, HTMLButtonElement>());
  const filterEditRefs = useRef(new Map<string, HTMLButtonElement>());
  const filterDeleteRefs = useRef(new Map<string, HTMLButtonElement>());
  const filterRetryButtonRefs = useRef(new Map<number, HTMLButtonElement>());
  const filterRecoveryEditButtonRefs = useRef(new Map<number, HTMLButtonElement>());
  const filterDiscardButtonRefs = useRef(new Map<number, HTMLButtonElement>());
  const filterNameInputRef = useRef<HTMLInputElement>(null);
  const filterQueryInputRef = useRef<HTMLInputElement>(null);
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
    const recoveryRetryActive =
      filterFocusRequest?.kind === "recovery" &&
      filterCoordinatorState.activeRetryGenerations.includes(filterFocusRequest.generation);
    if (!filterFocusRequest || filterWritePending || recoveryRetryActive) return;

    const target =
      filterFocusRequest.kind === "destination"
        ? filterDestinationRefs.current.get(filterFocusRequest.filterId)
        : filterFocusRequest.kind === "delete"
          ? filterDeleteRefs.current.get(filterFocusRequest.filterId)
          : filterFocusRequest.kind === "edit"
            ? filterEditRefs.current.get(filterFocusRequest.filterId)
            : filterFocusRequest.kind === "recovery"
              ? (filterRetryButtonRefs.current.get(filterFocusRequest.generation) ??
                filterRecoveryEditButtonRefs.current.get(filterFocusRequest.generation) ??
                filterDiscardButtonRefs.current.get(filterFocusRequest.generation))
              : filterFocusRequest.kind === "editor"
                ? filterNameInputRef.current && !filterNameInputRef.current.disabled
                  ? filterNameInputRef.current
                  : filterQueryInputRef.current
                : addFilterButtonRef.current;
    if (!target?.isConnected) return;

    target.focus({ preventScroll: true });
    requestFilterFocus(null);
  }, [
    filterCoordinatorState.activeRetryGenerations,
    filterCoordinatorState.retainedFailures,
    filterEditor,
    filterFocusRequest,
    filterWritePending,
    requestFilterFocus,
    savedFilters,
  ]);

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
      const recoveryRefGroups = [
        ["retry", filterRetryButtonRefs.current],
        ["edit", filterRecoveryEditButtonRefs.current],
        ["cancel", filterDiscardButtonRefs.current],
      ] as const;
      const focusedRecovery = recoveryRefGroups
        .map(([kind, refs]) => {
          const generation = Array.from(refs).find(
            ([, element]) => element === document.activeElement,
          )?.[0];
          return generation === undefined ? null : { kind, generation };
        })
        .find((control) => control !== null);
      const pendingRecoveryGeneration =
        filterFocusRequestRef.current?.kind === "recovery"
          ? filterFocusRequestRef.current.generation
          : undefined;
      const previousFailureGeneration = focusedRecovery?.generation ?? pendingRecoveryGeneration;
      const previousFailure = retainedFailuresRef.current.find(
        (failure) => failure.generation === previousFailureGeneration,
      );
      retainedFailuresRef.current = event.detail.retainedFailures;

      setFilterCoordinatorState({
        snapshot: event.detail.snapshot?.map((filter) => ({ ...filter })) ?? null,
        latestRequestedGeneration: event.detail.latestRequestedGeneration,
        latestAppliedGeneration: event.detail.latestAppliedGeneration,
        pendingDurability: event.detail.pendingDurability.map((pending) => ({ ...pending })),
        currentDurability: { ...event.detail.currentDurability },
        retainedFailures: event.detail.retainedFailures.map((failure) => ({
          ...failure,
          mutation:
            failure.mutation.kind === "add"
              ? { ...failure.mutation, filter: { ...failure.mutation.filter } }
              : failure.mutation.kind === "update"
                ? { ...failure.mutation, changes: { ...failure.mutation.changes } }
                : { ...failure.mutation },
          baseFilter: failure.baseFilter ? { ...failure.baseFilter } : null,
          fieldPatch: failure.fieldPatch ? { ...failure.fieldPatch } : null,
          draft: failure.draft ? { ...failure.draft } : null,
        })),
        activeRetryGenerations: [...event.detail.activeRetryGenerations],
      });

      if (event.detail.snapshot !== null) {
        filterHasDataRef.current = true;
        // Queued events only fence reads. Every settlement restores the exact
        // authority; failed add/update drafts remain in the coordinator alert.
        if (event.detail.transition !== "queued") {
          setSavedFilters(event.detail.snapshot.map((filter) => ({ ...filter })));
        }
        setFilterLoadState({ status: "ready", hasData: true, error: null });
      } else if (event.detail.transition === "failed") {
        void loadSavedFilters();
      }

      const newestFailure = event.detail.retainedFailures[event.detail.retainedFailures.length - 1];
      let repairedRemovedControl = false;
      if (previousFailure) {
        const retained = event.detail.retainedFailures.find(
          (failure) => failure.generation === previousFailure.generation,
        );
        if (retained) {
          if (focusedRecovery?.kind === "retry" && retained.status !== "retryable") {
            // A conflict removes Retry but leaves Edit/Cancel for this generation.
            requestFilterFocus({ kind: "recovery", generation: retained.generation });
            repairedRemovedControl = true;
          }
        } else if (event.detail.transition === "failed" && newestFailure) {
          // A failed retry replaces its old descriptor with a new generation.
          requestFilterFocus({ kind: "recovery", generation: newestFailure.generation });
          repairedRemovedControl = true;
        } else {
          const targetId =
            previousFailure.mutation.kind === "add"
              ? previousFailure.mutation.filter.id
              : previousFailure.mutation.filterId;
          const targetStillExists = event.detail.snapshot?.some((filter) => filter.id === targetId);
          requestFilterFocus(
            targetStillExists
              ? { kind: "destination", filterId: targetId }
              : event.detail.snapshot?.[0]
                ? { kind: "destination", filterId: event.detail.snapshot[0].id }
                : { kind: "add" },
          );
          repairedRemovedControl = true;
        }
      }

      if (
        !repairedRemovedControl &&
        event.detail.transition === "failed" &&
        !filterWritePendingRef.current &&
        newestFailure
      ) {
        requestFilterFocus({ kind: "recovery", generation: newestFailure.generation });
      }
    };

    window.addEventListener(SAVED_FILTERS_CHANGED_EVENT, handleSavedFiltersChanged);
    return () => window.removeEventListener(SAVED_FILTERS_CHANGED_EVENT, handleSavedFiltersChanged);
  }, [loadSavedFilters, requestFilterFocus]);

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

  const runFilterMutation = useCallback(
    async (
      mutation: SavedFiltersMutation,
      options: {
        retryFailure?: SavedFiltersRetainedFailure;
        supersedesFailureGeneration?: number;
      } = {},
    ) => {
      if (filterWritePendingRef.current) return;

      filterWritePendingRef.current = true;
      setFilterWritePending(true);
      setFilterMutationStatus("");

      const outcome = options.retryFailure
        ? await retrySavedFiltersMutation(options.retryFailure.generation, (serializedFilters) =>
            api.setAppSetting(SAVED_FILTERS_KEY, serializedFilters),
          )
        : await coordinateSavedFiltersMutation(
            mutation,
            (serializedFilters) => api.setAppSetting(SAVED_FILTERS_KEY, serializedFilters),
            { supersedesFailureGeneration: options.supersedesFailureGeneration },
          );
      if (!mountedRef.current) return;

      filterWritePendingRef.current = false;
      setFilterWritePending(false);

      if (outcome.state === "failed") {
        log.error("Failed to persist saved-filter mutation", {
          kind: mutation.kind,
          error: outcome.failure.error,
        });
        setSavedFilters(getSavedFiltersCoordinatorState().snapshot ?? outcome.previousFilters);
        setFilterEditor(null);
        setNewFilterName("");
        setNewFilterQuery("");
        requestFilterFocus(
          !options.retryFailure && mutation.kind === "delete"
            ? { kind: "delete", filterId: mutation.filterId }
            : { kind: "recovery", generation: outcome.failure.generation },
        );
        return;
      }

      setSavedFilters(outcome.filters);
      setFilterEditor(null);
      setNewFilterName("");
      setNewFilterQuery("");

      if (mutation.kind === "add") {
        setFilterMutationStatus(`Added filter "${boundedFilterName(mutation.filter.name)}".`);
        requestFilterFocus({ kind: "destination", filterId: mutation.filter.id });
        return;
      }

      if (mutation.kind === "update") {
        const updated = outcome.filters.find((filter) => filter.id === mutation.filterId);
        setFilterMutationStatus(
          `Updated filter "${boundedFilterName(updated?.name ?? options.retryFailure?.draft?.name ?? mutation.filterId)}".`,
        );
        requestFilterFocus({ kind: "destination", filterId: mutation.filterId });
        return;
      }

      const deletedFilter =
        outcome.previousFilters.find((filter) => filter.id === mutation.filterId) ??
        options.retryFailure?.baseFilter ??
        null;
      const deletedIndex = outcome.previousFilters.findIndex(
        (filter) => filter.id === mutation.filterId,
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
      setFilterMutationStatus(
        `Deleted filter "${boundedFilterName(deletedFilter?.name ?? mutation.filterId)}".`,
      );
      requestFilterFocus(
        focusFilter ? { kind: "destination", filterId: focusFilter.id } : { kind: "add" },
      );
    },
    [requestFilterFocus],
  );

  const submitFilterEditor = () => {
    if (!filterEditor || !newFilterName.trim() || !newFilterQuery.trim()) return;
    const recoveryGeneration = filterEditor.recoveryGeneration;
    if (
      recoveryGeneration !== undefined &&
      getSavedFiltersCoordinatorState().activeRetryGenerations.includes(recoveryGeneration)
    ) {
      return;
    }

    if (filterEditor.kind === "add") {
      const retained = filterCoordinatorState.retainedFailures.find(
        (failure) => failure.generation === recoveryGeneration,
      );
      if (recoveryGeneration !== undefined && !retained) {
        closeFilterEditor();
        return;
      }
      void runFilterMutation(
        {
          kind: "add",
          filter: {
            id: retained?.draft?.id ?? generateId(),
            name: newFilterName.trim(),
            query: newFilterQuery.trim(),
            ...(retained?.draft?.color ? { color: retained.draft.color } : {}),
          },
        },
        { supersedesFailureGeneration: recoveryGeneration },
      );
      return;
    }

    const retained = filterCoordinatorState.retainedFailures.find(
      (failure) => failure.generation === recoveryGeneration,
    );
    if (recoveryGeneration !== undefined && !retained) {
      closeFilterEditor();
      return;
    }
    const changes: SavedFiltersUpdatePatch = {};
    if (retained?.mutation.kind === "update") {
      if (patchHas(retained, "name")) changes.name = newFilterName.trim();
      if (patchHas(retained, "query")) changes.query = newFilterQuery.trim();
      if (patchHas(retained, "color")) changes.color = retained.draft?.color;
    } else {
      if (newFilterName.trim() !== filterEditor.baseFilter.name) {
        changes.name = newFilterName.trim();
      }
      if (newFilterQuery.trim() !== filterEditor.baseFilter.query) {
        changes.query = newFilterQuery.trim();
      }
    }
    if (Object.keys(changes).length === 0) {
      closeFilterEditor();
      return;
    }

    void runFilterMutation(
      { kind: "update", filterId: filterEditor.filterId, changes },
      { supersedesFailureGeneration: recoveryGeneration },
    );
  };

  const openAddFilter = () => {
    setFilterMutationStatus("");
    setNewFilterName("");
    setNewFilterQuery("");
    setFilterEditor({ kind: "add" });
  };

  const openFilterEditor = (filter: SavedFilter) => {
    if (filterWritePendingRef.current) return;
    setFilterMutationStatus("");
    setNewFilterName(filter.name);
    setNewFilterQuery(filter.query);
    setFilterEditor({ kind: "update", filterId: filter.id, baseFilter: { ...filter } });
    requestFilterFocus({ kind: "editor" });
  };

  const editRetainedFailure = (failure: SavedFiltersRetainedFailure) => {
    const retryActive = getSavedFiltersCoordinatorState().activeRetryGenerations.includes(
      failure.generation,
    );
    const draft = retainedUpdateDraft(failure, savedFilters);
    if (
      filterWritePendingRef.current ||
      retryActive ||
      failure.mutation.kind === "delete" ||
      !draft
    ) {
      return;
    }
    setNewFilterName(draft.name);
    setNewFilterQuery(draft.query);
    setFilterEditor(
      failure.mutation.kind === "add"
        ? { kind: "add", recoveryGeneration: failure.generation }
        : {
            kind: "update",
            filterId: failure.mutation.filterId,
            baseFilter: { ...draft },
            recoveryGeneration: failure.generation,
          },
    );
    requestFilterFocus({ kind: "editor" });
  };

  const closeFilterEditor = useCallback(() => {
    if (filterWritePendingRef.current) return;
    const currentEditor = filterEditor;
    setNewFilterName("");
    setNewFilterQuery("");
    setFilterEditor(null);
    requestFilterFocus(
      currentEditor?.recoveryGeneration !== undefined
        ? { kind: "recovery", generation: currentEditor.recoveryGeneration }
        : currentEditor?.kind === "update"
          ? { kind: "edit", filterId: currentEditor.filterId }
          : { kind: "add" },
    );
  }, [filterEditor, requestFilterFocus]);

  const discardRetainedFailure = (failure: SavedFiltersRetainedFailure) => {
    if (filterWritePendingRef.current || !discardSavedFiltersMutationFailure(failure.generation)) {
      return;
    }
    setFilterMutationStatus(
      `Discarded unsaved ${failure.mutation.kind} change for "${retainedFailureName(failure)}".`,
    );
    requestFilterFocus(
      failure.mutation.kind === "delete" && failure.baseFilter
        ? { kind: "delete", filterId: failure.baseFilter.id }
        : failure.mutation.kind === "update" && failure.baseFilter
          ? { kind: "edit", filterId: failure.baseFilter.id }
          : { kind: "add" },
    );
  };

  const handleDeleteFilter = useCallback(
    (id: string) => {
      if (filterWritePendingRef.current) return;
      const filter = savedFilters.find((candidate) => candidate.id === id);
      if (!filter) return;
      void runFilterMutation({ kind: "delete", filterId: id });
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

  const editorRecoveryFailure =
    filterEditor?.kind === "update" && filterEditor.recoveryGeneration !== undefined
      ? filterCoordinatorState.retainedFailures.find(
          (failure) => failure.generation === filterEditor.recoveryGeneration,
        )
      : undefined;
  const editorRecoveryActive =
    filterEditor?.recoveryGeneration !== undefined &&
    filterCoordinatorState.activeRetryGenerations.includes(filterEditor.recoveryGeneration);
  const editorPending = filterWritePending || editorRecoveryActive;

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
            {filterCoordinatorState.retainedFailures.map((failure) => {
              const failureName = retainedFailureName(failure);
              const retryPending = filterCoordinatorState.activeRetryGenerations.includes(
                failure.generation,
              );
              return (
                <div
                  key={failure.generation}
                  className="mx-3 my-2 rounded border border-error/30 bg-error/5 p-2"
                  role="alert"
                  aria-busy={retryPending || undefined}
                >
                  <p
                    id={`${generatedId}-filter-failure-${failure.generation}`}
                    className="text-sm text-error"
                  >
                    {failure.mutation.kind === "delete"
                      ? `Filter "${failureName}" was not deleted. `
                      : failure.mutation.kind === "update"
                        ? `Changes to filter "${failureName}" were not saved. Your draft is retained. `
                        : `Filter "${failureName}" was not added. Your draft is retained. `}
                    {failure.error}
                    {failure.conflict ? ` ${failure.conflict}` : ""}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {failure.status === "retryable" && (
                      <button
                        ref={(element) => {
                          if (element) {
                            filterRetryButtonRefs.current.set(failure.generation, element);
                          } else {
                            filterRetryButtonRefs.current.delete(failure.generation);
                          }
                        }}
                        type="button"
                        className="rounded border border-current px-2 py-1 text-xs font-medium text-error hover:bg-error/10 disabled:cursor-wait disabled:opacity-60"
                        onClick={() =>
                          void runFilterMutation(failure.mutation, { retryFailure: failure })
                        }
                        disabled={filterWritePending || retryPending}
                        aria-busy={retryPending || undefined}
                        aria-describedby={`${generatedId}-filter-failure-${failure.generation}`}
                      >
                        {retryPending
                          ? "Retrying filter save…"
                          : failure.mutation.kind === "delete"
                            ? `Retry deleting filter "${failureName}"`
                            : "Retry saving filters"}
                      </button>
                    )}
                    {failure.mutation.kind !== "delete" && failure.draft && (
                      <button
                        ref={(element) => {
                          if (element) {
                            filterRecoveryEditButtonRefs.current.set(failure.generation, element);
                          } else {
                            filterRecoveryEditButtonRefs.current.delete(failure.generation);
                          }
                        }}
                        type="button"
                        className="rounded border border-current px-2 py-1 text-xs font-medium text-error hover:bg-error/10 disabled:cursor-wait disabled:opacity-60"
                        onClick={() => editRetainedFailure(failure)}
                        disabled={filterWritePending || retryPending}
                        aria-busy={retryPending || undefined}
                        aria-describedby={`${generatedId}-filter-failure-${failure.generation}`}
                      >
                        Edit retained draft
                      </button>
                    )}
                    <button
                      ref={(element) => {
                        if (element) {
                          filterDiscardButtonRefs.current.set(failure.generation, element);
                        } else {
                          filterDiscardButtonRefs.current.delete(failure.generation);
                        }
                      }}
                      type="button"
                      className="rounded border border-current px-2 py-1 text-xs font-medium text-error hover:bg-error/10 disabled:cursor-wait disabled:opacity-60"
                      onClick={() => discardRetainedFailure(failure)}
                      disabled={filterWritePending || retryPending}
                      aria-busy={retryPending || undefined}
                      aria-describedby={`${generatedId}-filter-failure-${failure.generation}`}
                    >
                      Cancel change
                    </button>
                  </div>
                </div>
              );
            })}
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
            {filterLoadState.status === "ready" && savedFilters.length === 0 && !filterEditor && (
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
                      if (element) filterEditRefs.current.set(filter.id, element);
                      else filterEditRefs.current.delete(filter.id);
                    }}
                    type="button"
                    onClick={() => openFilterEditor(filter)}
                    aria-label={`Edit filter "${filter.name}"`}
                    disabled={filterWritePending}
                    className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded text-on-surface-muted opacity-100 transition-opacity hover:text-accent-foreground-hover sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 sm:focus-visible:opacity-100 pointer-coarse:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Pencil size={14} aria-hidden="true" />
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
                    className="mr-2 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded text-on-surface-muted opacity-100 transition-opacity hover:text-error sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 sm:focus-visible:opacity-100 pointer-coarse:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>

            {filterLoadState.hasData &&
              (filterEditor ? (
                <form
                  className="mt-2 px-3 space-y-2"
                  aria-busy={editorRecoveryActive || undefined}
                  onSubmit={(event) => {
                    event.preventDefault();
                    submitFilterEditor();
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    event.preventDefault();
                    closeFilterEditor();
                  }}
                >
                  <label htmlFor={filterNameInputId} className="sr-only">
                    Filter name
                  </label>
                  <input
                    ref={filterNameInputRef}
                    id={filterNameInputId}
                    type="text"
                    value={newFilterName}
                    onChange={(e) => setNewFilterName(e.target.value)}
                    placeholder="Filter name"
                    className="w-full px-3 py-1.5 text-sm border border-border rounded-lg bg-surface text-on-surface placeholder-on-surface-muted focus:outline-none focus:ring-2 focus:ring-focus disabled:opacity-60"
                    autoFocus
                    disabled={
                      editorPending ||
                      (editorRecoveryFailure !== undefined &&
                        !patchHas(editorRecoveryFailure, "name"))
                    }
                  />
                  <label htmlFor={filterQueryInputId} className="sr-only">
                    Filter query
                  </label>
                  <input
                    ref={filterQueryInputRef}
                    id={filterQueryInputId}
                    type="text"
                    value={newFilterQuery}
                    onChange={(e) => setNewFilterQuery(e.target.value)}
                    placeholder="Query (e.g., p1, #work, overdue)"
                    className="w-full px-3 py-1.5 text-sm border border-border rounded-lg bg-surface text-on-surface placeholder-on-surface-muted focus:outline-none focus:ring-2 focus:ring-focus disabled:opacity-60"
                    disabled={
                      editorPending ||
                      (editorRecoveryFailure !== undefined &&
                        !patchHas(editorRecoveryFailure, "query"))
                    }
                  />
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={editorPending}
                      aria-busy={editorRecoveryActive || undefined}
                      className="px-3 py-1 text-xs font-medium rounded-md bg-accent-action text-on-accent-action hover:bg-accent-action-hover transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {editorPending
                        ? filterEditor.kind === "add"
                          ? "Adding…"
                          : "Saving…"
                        : filterEditor.kind === "add"
                          ? "Add"
                          : "Save changes"}
                    </button>
                    <button
                      type="button"
                      onClick={closeFilterEditor}
                      disabled={editorPending}
                      aria-busy={editorRecoveryActive || undefined}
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
                  onClick={openAddFilter}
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
