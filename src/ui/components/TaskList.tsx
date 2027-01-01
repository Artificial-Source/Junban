/**
 * TaskList with multiselect support and optional drag-and-drop reorder.
 */
import type { ToggleTask } from "../hooks/useTaskMutations";
import { useState, useRef, useCallback, useMemo, type ReactNode } from "react";
import { ClipboardList } from "lucide-react";
import type { TaskDto, TagDto } from "../api/client";
import { depthsFromParentGraph } from "../lib/taskHierarchy";
import { TaskItem } from "./TaskItem";
import { EmptyState } from "./EmptyState";

interface TaskPaginationProps {
  query: {
    nextCursor: string | null;
    loadingMore: boolean;
    error: string | null;
    loadMore: () => Promise<void>;
    reload: () => void;
  };
  showInitialError?: boolean;
}

export function TaskPagination({ query, showInitialError }: TaskPaginationProps) {
  const { nextCursor, loadingMore, error, loadMore, reload } = query;
  if (!nextCursor && !(showInitialError && error)) return null;

  return (
    <div className="mt-3 space-y-1">
      {error && (
        <p role="alert" className="text-sm text-error">
          Could not load {nextCursor ? "more tasks" : "tasks"}: {error}
        </p>
      )}
      <button
        type="button"
        aria-disabled={loadingMore || undefined}
        onClick={() => {
          if (loadingMore) return;
          if (nextCursor) void loadMore();
          else reload();
        }}
        className="min-h-8 rounded-md border border-border px-3 py-1 text-sm text-on-surface-secondary hover:bg-surface-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus aria-disabled:cursor-wait aria-disabled:opacity-60"
      >
        {loadingMore ? "Loading more tasks…" : error ? "Retry" : "Load more tasks"}
      </button>
    </div>
  );
}

/** Keep read failures and refreshes below the independently mounted composer. */
export function TaskViewResults({
  query,
  children,
}: {
  query: TaskPaginationProps["query"] & { loading: boolean };
  children: ReactNode;
}) {
  if (query.loading) {
    return (
      <p className="text-sm text-on-surface-muted" role="status">
        Loading tasks…
      </p>
    );
  }
  return (
    <>
      {(!query.error || query.nextCursor) && children}
      <TaskPagination query={query} showInitialError />
    </>
  );
}

function siblingIds(tasks: TaskDto[], id: string): string[] {
  const task = tasks.find((row) => row.id === id);
  if (!task) return [];
  return tasks
    .filter(
      (row) =>
        (row.parent_id ?? null) === (task.parent_id ?? null) &&
        (row.project_id ?? null) === (task.project_id ?? null) &&
        (row.section_id ?? null) === (task.section_id ?? null),
    )
    .map((row) => row.id);
}

interface TaskListProps {
  tasks: TaskDto[];
  onToggle: ToggleTask;
  onSelect: (id: string) => void;
  selectedTaskId: string | null;
  selectedTaskIds?: Set<string>;
  onMultiSelect?: (
    id: string,
    event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
    orderedIds: string[],
  ) => void;
  emptyMessage: string | null;
  emptyDescription?: string;
  todayKey: string;
  projectName?: (taskId: string) => string | null;
  projectColor?: (taskId: string) => string | null;
  tagMap?: Map<string, TagDto>;
  onReorder?: (orderedIds: string[]) => Promise<boolean>;
  onIndent?: (id: string) => Promise<boolean>;
  onOutdent?: (id: string) => Promise<boolean>;
}

export function TaskList({
  tasks,
  onToggle,
  onSelect,
  selectedTaskId,
  selectedTaskIds,
  onMultiSelect,
  emptyMessage,
  emptyDescription,
  todayKey,
  projectName,
  projectColor,
  tagMap,
  onReorder,
  onIndent,
  onOutdent,
}: TaskListProps) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const dragOverIdRef = useRef<string | null>(null);

  const handleDragStart = useCallback((id: string) => {
    setDraggingId(id);
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent, id: string) => {
    e.preventDefault();
    dragOverIdRef.current = id;
  }, []);

  const [announcement, setAnnouncement] = useState("");
  const taskTitle = useCallback(
    (id: string) => tasks.find((task) => task.id === id)?.title ?? "Task",
    [tasks],
  );
  const reorder = useCallback(
    async (ids: string[], id: string) => {
      if (!onReorder || !(await onReorder(ids))) return;
      setAnnouncement(`Moved ${taskTitle(id)} to position ${ids.indexOf(id) + 1} of ${ids.length}`);
    },
    [onReorder, taskTitle],
  );

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      const draggingIdCopy = draggingId;
      const overId = dragOverIdRef.current;
      setDraggingId(null);
      dragOverIdRef.current = null;
      if (!draggingIdCopy || !overId || draggingIdCopy === overId || !onReorder) return;

      const ids = siblingIds(tasks, draggingIdCopy);
      const fromIdx = ids.indexOf(draggingIdCopy);
      const toIdx = ids.indexOf(overId);
      if (fromIdx === -1 || toIdx === -1) return;

      ids.splice(fromIdx, 1);
      ids.splice(toIdx, 0, draggingIdCopy);
      void reorder(ids, draggingIdCopy);
    },
    [draggingId, tasks, onReorder, reorder],
  );

  /** Keyboard and menu path for the same sibling permutation as pointer reorder. */
  const handleKeyboardMove = useCallback(
    (id: string, direction: "up" | "down") => {
      if (!onReorder) return;
      const ids = siblingIds(tasks, id);
      const fromIdx = ids.indexOf(id);
      if (fromIdx === -1) return;
      const toIdx = direction === "up" ? fromIdx - 1 : fromIdx + 1;
      if (toIdx < 0 || toIdx >= ids.length) {
        setAnnouncement(`${taskTitle(id)} is already ${direction === "up" ? "first" : "last"}`);
        return;
      }
      ids.splice(fromIdx, 1);
      ids.splice(toIdx, 0, id);
      void reorder(ids, id);
    },
    [tasks, onReorder, reorder, taskTitle],
  );

  const orderedIds = useMemo(() => tasks.map((t) => t.id), [tasks]);
  const depthById = useMemo(() => depthsFromParentGraph(tasks), [tasks]);

  if (tasks.length === 0) {
    if (!emptyMessage) return null;
    return (
      <EmptyState
        icon={<ClipboardList size={40} strokeWidth={1.25} />}
        title={emptyMessage}
        description={emptyDescription}
      />
    );
  }

  const handleItemMultiSelect = onMultiSelect
    ? (id: string, event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) =>
        onMultiSelect(id, event, orderedIds)
    : undefined;

  return (
    <>
      <ul aria-label="Tasks" className="space-y-0" onDragOver={(e) => e.preventDefault()}>
        {tasks.map((task) => (
          <li
            key={task.id}
            onDragOver={(e) => handleDragOver(e, task.id)}
            onDrop={handleDrop}
            onDragEnd={() => {
              setDraggingId(null);
              dragOverIdRef.current = null;
            }}
            className={draggingId === task.id ? "opacity-30" : ""}
          >
            <TaskItem
              task={task}
              onToggle={onToggle}
              onSelect={onSelect}
              isSelected={selectedTaskId === task.id}
              isMultiSelected={selectedTaskIds?.has(task.id) ?? false}
              onMultiSelect={handleItemMultiSelect}
              todayKey={todayKey}
              projectName={projectName?.(task.id)}
              projectColor={projectColor?.(task.id)}
              tagMap={tagMap}
              depth={depthById.get(task.id) ?? 0}
              onIndent={onIndent}
              onOutdent={onOutdent}
              onMove={onReorder ? handleKeyboardMove : undefined}
              showDragHandle={!!onReorder || !!(onIndent || onOutdent)}
              onDragStart={onReorder ? handleDragStart : undefined}
            />
          </li>
        ))}
      </ul>
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </>
  );
}
