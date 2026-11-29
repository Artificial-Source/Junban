/**
 * Inbox view: unprojected pending tasks + recently completed.
 * Uses server view preset "inbox" which returns pending first plus
 * recently completed from the last 14 calendar days.
 */
import { useMemo } from "react";
import { Inbox as InboxIcon } from "lucide-react";
import type { TagDto } from "../api/client";
import { TaskInput } from "../components/TaskInput";
import { TaskList, TaskPagination } from "../components/TaskList";
import { useToday } from "../hooks/useToday";
import { useViewTasks } from "../hooks/useViewTasks";
import { useHierarchyActions } from "../hooks/useHierarchyActions";
import { useWorkspace } from "../context/WorkspaceContext";

interface InboxProps {
  onToggleTask: (id: string) => Promise<boolean>;
  onSelectTask: (id: string) => void;
  selectedTaskId: string | null;
  selectedTaskIds?: Set<string>;
  onMultiSelect?: (
    id: string,
    event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
    orderedIds: string[],
  ) => void;
  autoFocusTrigger?: number;
}

export function Inbox({
  onToggleTask,
  onSelectTask,
  selectedTaskId,
  selectedTaskIds,
  onMultiSelect,
  autoFocusTrigger,
}: InboxProps) {
  const today = useToday();
  const { catalog, showGettingStarted } = useWorkspace();
  const query = useViewTasks({ view: "inbox", status: "pending,completed", limit: 100 });
  const { tasks, loading, error, reload, nextCursor, asOfDate } = query;

  const tagMap = useMemo(() => {
    const map = new Map<string, TagDto>();
    for (const tag of catalog?.tags ?? []) map.set(tag.id, tag);
    return map;
  }, [catalog]);

  const { inboxTasks, pendingCount } = useMemo(() => {
    const pending = [];
    const completed = [];
    for (const task of tasks) {
      if (task.status === "pending") pending.push(task);
      else if (task.status === "completed") completed.push(task);
    }
    return { inboxTasks: pending.concat(completed), pendingCount: pending.length };
  }, [tasks]);

  const { indent, outdent } = useHierarchyActions(inboxTasks);
  if (loading) {
    return (
      <div>
        <div className="flex items-center gap-3 mb-4 md:mb-6">
          <InboxIcon size={24} className="text-accent-foreground" />
          <h1 className="text-xl md:text-2xl font-bold text-on-surface">Inbox</h1>
        </div>
        <p className="text-sm text-on-surface-muted" role="status">
          Loading tasks…
        </p>
      </div>
    );
  }

  if (error && !nextCursor) {
    return (
      <div role="alert" className="rounded-lg border border-error/30 bg-error/5 p-4">
        <p className="text-sm font-medium text-error">Could not load inbox: {error}</p>
        <button
          onClick={reload}
          className="mt-2 rounded-md bg-accent-action px-3 py-1.5 text-sm text-on-accent-action"
        >
          Retry
        </button>
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center gap-3 mb-4 md:mb-6">
        <InboxIcon size={24} className="text-accent-foreground" />
        <h1 className="text-xl md:text-2xl font-bold text-on-surface">Inbox</h1>
        <span className="text-sm text-on-surface-secondary">
          {pendingCount} {pendingCount === 1 ? "task" : "tasks"}
          {nextCursor && " loaded"}
        </span>
      </div>
      <TaskInput origin={{ name: "inbox" }} ownerDate={asOfDate} firstRun autoFocusTrigger={autoFocusTrigger} />
      <TaskList
        tasks={inboxTasks}
        onToggle={onToggleTask}
        onSelect={onSelectTask}
        selectedTaskId={selectedTaskId}
        selectedTaskIds={selectedTaskIds}
        onMultiSelect={onMultiSelect}
        emptyMessage={nextCursor || error ? null : "Your inbox is empty."}
        emptyDescription={showGettingStarted ? undefined : "Add a task above to keep it here until you choose a project."}
        todayKey={today}
        tagMap={tagMap}
        onIndent={indent}
        onOutdent={outdent}
      />
      <TaskPagination query={query} />
    </div>
  );
}
