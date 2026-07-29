/**
 * Saved filter result view: evaluates a saved filter query and shows results.
 */
import { useState, useMemo, useEffect } from "react";
import { SlidersHorizontal } from "lucide-react";
import { parseFilter } from "../api/client";
import { useWorkspace } from "../context/WorkspaceContext";
import { useViewTasks } from "../hooks/useViewTasks";
import { TaskList } from "../components/TaskList";
import { useToday } from "../hooks/useToday";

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
  onToggleTask: (id: string) => Promise<boolean>;
}

export function FilterView({
  filterId,
  onSelectTask,
  selectedTaskId,
  selectedTaskIds,
  onMultiSelect,
  onToggleTask,
}: FilterViewProps) {
  const { catalog } = useWorkspace();
  const today = useToday();
  const [parseError, setParseError] = useState<string | null>(null);

  const savedFilter = useMemo(
    () => catalog?.saved_filters.find((f) => f.id === filterId) ?? null,
    [catalog, filterId],
  );

  const [queryParams, setQueryParams] = useState<Record<string, unknown> | undefined>(undefined);

  useEffect(() => {
    if (!savedFilter) return;
    setParseError(null);
    void parseFilter({ input: savedFilter.query })
      .then((result) => {
        const f = result.filter;
        setQueryParams({
          search: f.search ?? undefined,
          priority: f.priority ?? undefined,
          tag_id: f.tag_names?.length ? f.tag_names[0] : undefined,
          overdue: f.overdue ?? undefined,
          due_on: f.due_on ?? undefined,
          due_before: f.due_before ?? undefined,
          due_after: f.due_after ?? undefined,
          someday: f.someday ?? undefined,
          limit: 100,
        });
      })
      .catch((err) => {
        setParseError(err instanceof Error ? err.message : "Invalid filter query.");
      });
  }, [savedFilter]);

  const { tasks, loading, error } = useViewTasks(queryParams);

  if (!savedFilter) {
    return (
      <div>
        <h1 className="text-xl md:text-2xl font-bold text-on-surface">Filter not found</h1>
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
        <h1 className="text-xl md:text-2xl font-bold text-on-surface">{savedFilter.name}</h1>
      </div>
      <p className="text-sm text-on-surface-muted mb-4 font-mono">{savedFilter.query}</p>

      {parseError && (
        <p role="alert" className="mb-4 text-sm text-error">
          {parseError}
        </p>
      )}

      {loading ? (
        <p className="text-sm text-on-surface-muted" role="status">
          Loading…
        </p>
      ) : error ? (
        <p role="alert" className="text-sm text-error">
          {error}
        </p>
      ) : (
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
      )}
    </div>
  );
}
