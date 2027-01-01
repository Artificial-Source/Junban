/**
 * Saved filter result view: evaluates a saved filter query and shows results.
 */
import type { ToggleTask } from "../hooks/useTaskMutations";
import { useState, useMemo, useEffect } from "react";
import { SlidersHorizontal } from "lucide-react";
import type { ParsedFilterResponse, TaskListParams } from "../api/client";
import { parseFilter } from "../api/client";
import { useWorkspace } from "../context/WorkspaceContext";
import { useViewTasks } from "../hooks/useViewTasks";
import { TaskList, TaskPagination } from "../components/TaskList";
import { useToday } from "../hooks/useToday";
import { taskListParamsFromParsedFilter } from "../lib/filterQueryParams";
import { VIEW_HEADING_ID } from "../lib/pageTitle";

interface FilterViewProps {
  filterId: string;
  onSelectTask: (id: string) => void;
  selectedTaskId: string | null;
  selectedTaskIds?: Set<string>;
  onMultiSelect?: (
    id: string,
    event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
    orderedIds: string[],
  ) => void;
  onToggleTask: ToggleTask;
}

export function FilterView(props: FilterViewProps) {
  return (
    <FilterCatalog>
      <SavedFilterView {...props} />
    </FilterCatalog>
  );
}

export function FilterCatalog({ children }: { children: React.ReactNode }) {
  const { catalog, catalogLoading, catalogError, refreshCatalog, settings } = useWorkspace();
  if (settings?.workflow?.filters_enabled === false)
    return <p>Filters &amp; Labels is turned off in Settings.</p>;
  if (catalogError)
    return (
      <div role="alert" className="space-y-2 text-sm">
        <p>Could not load filters and labels. {catalogError}</p>
        <button className="rounded border border-border px-3 py-1.5" onClick={refreshCatalog}>
          Retry
        </button>
      </div>
    );
  if (!catalog || catalogLoading)
    return (
      <p role="status" className="text-sm text-on-surface-muted">
        Loading filters and labels…
      </p>
    );
  return children;
}

function SavedFilterView({
  filterId,
  onSelectTask,
  selectedTaskId,
  selectedTaskIds,
  onMultiSelect,
  onToggleTask,
}: FilterViewProps) {
  const { catalog } = useWorkspace();

  const savedFilter = useMemo(
    () => catalog?.saved_filters.find((f) => f.id === filterId) ?? null,
    [catalog, filterId],
  );

  const filterQuery = savedFilter?.query;
  const [parsed, setParsed] = useState<{
    filterId: string;
    query: string;
    result?: ParsedFilterResponse;
    error?: string;
  }>();
  const current = parsed?.filterId === filterId && parsed.query === filterQuery ? parsed : null;
  const resolved = useMemo(
    () =>
      current?.result && catalog
        ? taskListParamsFromParsedFilter(current.result.filter, catalog)
        : null,
    [current, catalog],
  );
  const parseError = current?.error ?? (resolved?.ok === false ? resolved.error : null);

  useEffect(() => {
    if (filterQuery === undefined) return;
    let cancelled = false;
    void parseFilter({ input: filterQuery }).then(
      (result) => {
        if (!cancelled) setParsed({ filterId, query: filterQuery, result });
      },
      (error: unknown) => {
        if (!cancelled) {
          setParsed({
            filterId,
            query: filterQuery,
            error: error instanceof Error ? error.message : "Invalid filter query.",
          });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [filterId, filterQuery]);

  if (!savedFilter) {
    return (
      <div>
        <h1 id={VIEW_HEADING_ID} className="text-xl md:text-2xl font-bold text-on-surface">
          Filter not found
        </h1>
        <p className="mt-2 text-sm text-on-surface-muted">
          This saved filter may have been deleted.
        </p>
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center gap-3 mb-4 md:mb-6">
        <SlidersHorizontal size={24} className="text-accent-foreground" />
        <h1 id={VIEW_HEADING_ID} className="text-xl md:text-2xl font-bold text-on-surface">
          {savedFilter.name}
        </h1>
      </div>
      <p className="text-sm text-on-surface-muted mb-4 font-mono">{savedFilter.query}</p>

      {parseError && (
        <p role="alert" className="mb-4 text-sm text-error">
          {parseError}
        </p>
      )}

      {resolved?.ok ? (
        <FilterResults
          params={resolved.params}
          onToggleTask={onToggleTask}
          onSelectTask={onSelectTask}
          selectedTaskId={selectedTaskId}
          selectedTaskIds={selectedTaskIds}
          onMultiSelect={onMultiSelect}
        />
      ) : !parseError ? (
        <p className="text-sm text-on-surface-muted" role="status">
          Loading…
        </p>
      ) : null}
    </div>
  );
}

export function FilterResults({
  params,
  showCount,
  onToggleTask,
  onSelectTask,
  selectedTaskId,
  selectedTaskIds,
  onMultiSelect,
}: Omit<FilterViewProps, "filterId"> & { params: TaskListParams; showCount?: boolean }) {
  const today = useToday();
  const query = useViewTasks(params);
  const { tasks, loading, error, nextCursor } = query;
  const initialError = error && !nextCursor;

  return (
    <>
      {showCount && (
        <h2 className="text-xs font-semibold text-on-surface-muted uppercase tracking-wider mb-2">
          {loading || initialError
            ? "Results"
            : `Results (${tasks.length}${nextCursor ? " loaded" : ""})`}
        </h2>
      )}
      {loading ? (
        <p className="text-sm text-on-surface-muted" role="status">
          Loading…
        </p>
      ) : !initialError ? (
        <TaskList
          tasks={tasks}
          onToggle={onToggleTask}
          onSelect={onSelectTask}
          selectedTaskId={selectedTaskId}
          selectedTaskIds={selectedTaskIds}
          onMultiSelect={onMultiSelect}
          emptyMessage="No matching tasks"
          todayKey={today}
        />
      ) : null}
      <TaskPagination query={query} showInitialError />
    </>
  );
}
