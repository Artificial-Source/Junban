import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Filter } from "lucide-react";
import { TaskList } from "../components/TaskList.js";
import { parseQuery } from "../../core/query-parser.js";
import { filterTasks } from "../../core/filters.js";
import { api } from "../api/index.js";
import type { Task } from "../../core/types.js";
import type { TaskMutationOutcome } from "../task-mutations.js";
import { sanitizeUrlsInTextForLogging } from "../../utils/url-sanitizer.js";
import { parseSavedFilters, SAVED_FILTERS_KEY, type SavedFilter } from "../saved-filters.js";

interface FilterViewProps {
  filterId: string;
  tasks: Task[];
  onToggleTask: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onSelectTask: (id: string) => void;
  selectedTaskId: string | null;
  selectedTaskIds?: Set<string>;
  onMultiSelect?: (
    id: string,
    event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  ) => void;
  onReorder?: (orderedIds: string[]) => Promise<TaskMutationOutcome<void>>;
  onAddSubtask?: (parentId: string, title: string) => Promise<TaskMutationOutcome<Task>>;
  onUpdateDueDate?: (taskId: string, dueDate: string | null) => Promise<TaskMutationOutcome<Task>>;
  onContextMenu?: (
    taskId: string,
    position: { x: number; y: number },
    returnFocusTarget: HTMLElement,
  ) => void;
}

export function FilterView({
  filterId,
  tasks,
  onToggleTask,
  onSelectTask,
  selectedTaskId,
  selectedTaskIds,
  onMultiSelect,
  onReorder,
  onAddSubtask,
  onUpdateDueDate,
  onContextMenu,
}: FilterViewProps) {
  const [savedFilter, setSavedFilter] = useState<SavedFilter | null>(null);
  const [loadState, setLoadState] = useState<{
    status: "loading" | "ready" | "error";
    error: string | null;
  }>({ status: "loading", error: null });
  const mountedRef = useRef(false);
  const loadSequenceRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadSequenceRef.current += 1;
    };
  }, []);

  const loadSavedFilter = useCallback(async () => {
    const sequence = ++loadSequenceRef.current;
    setLoadState({ status: "loading", error: null });
    try {
      const value = await api.getAppSetting(SAVED_FILTERS_KEY);
      const found = parseSavedFilters(value).find((filter) => filter.id === filterId) ?? null;
      if (!mountedRef.current || sequence !== loadSequenceRef.current) return;
      setSavedFilter(found);
      setLoadState({ status: "ready", error: null });
    } catch (error) {
      if (!mountedRef.current || sequence !== loadSequenceRef.current) return;
      setLoadState({
        status: "error",
        error: sanitizeUrlsInTextForLogging(
          error instanceof Error ? error.message : "Saved filters are temporarily unavailable",
        ),
      });
    }
  }, [filterId]);

  useEffect(() => {
    setSavedFilter(null);
    void loadSavedFilter();
  }, [loadSavedFilter]);

  const filteredTasks = useMemo(() => {
    if (!savedFilter) return [];
    const parsed = parseQuery(savedFilter.query);
    return filterTasks(tasks, parsed.filter);
  }, [tasks, savedFilter]);

  if (loadState.status === "loading") {
    return (
      <p className="text-on-surface-muted text-sm p-4" role="status">
        Loading filter...
      </p>
    );
  }

  if (loadState.status === "error") {
    return (
      <div className="m-4 rounded-lg border border-error/30 bg-error/5 p-3" role="alert">
        <p className="text-sm text-error">
          Saved filter could not be loaded.
          {loadState.error ? ` ${loadState.error}` : ""}
        </p>
        <button
          type="button"
          className="mt-2 rounded border border-border px-3 py-1.5 text-sm font-medium text-on-surface-secondary hover:bg-surface-secondary"
          onClick={() => void loadSavedFilter()}
        >
          Retry filter
        </button>
      </div>
    );
  }

  if (!savedFilter) {
    return <p className="text-on-surface-muted text-sm p-4">Filter not found.</p>;
  }

  return (
    <div>
      <div className="flex items-center gap-3 mb-4 md:mb-6">
        <div className="w-8 h-8 rounded-lg bg-accent-action/10 flex items-center justify-center">
          <Filter size={16} className="text-accent-foreground" />
        </div>
        <div>
          <h1 className="text-2xl md:text-3xl font-bold text-on-surface">{savedFilter.name}</h1>
          <p className="text-xs text-on-surface-muted">{savedFilter.query}</p>
        </div>
        <span className="text-sm text-on-surface-muted ml-auto">
          {filteredTasks.length} {filteredTasks.length === 1 ? "task" : "tasks"}
        </span>
      </div>

      <TaskList
        tasks={filteredTasks}
        onToggle={onToggleTask}
        onSelect={onSelectTask}
        selectedTaskId={selectedTaskId}
        emptyMessage="No tasks match this filter."
        selectedTaskIds={selectedTaskIds}
        onMultiSelect={onMultiSelect}
        onReorder={onReorder}
        onAddSubtask={onAddSubtask}
        onUpdateDueDate={onUpdateDueDate}
        onContextMenu={onContextMenu}
      />
    </div>
  );
}
