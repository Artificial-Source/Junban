/**
 * Inbox view: unprojected pending tasks + recently completed.
 * Uses server view preset "inbox" which returns pending first plus
 * recently completed from the last 14 calendar days.
 */
import type { ToggleTask } from "../hooks/useTaskMutations";
import { useMemo } from "react";
import { Inbox as InboxIcon } from "lucide-react";
import type { TagDto } from "../api/client";
import { TaskInput } from "../components/TaskInput";
import { TaskList, TaskViewResults } from "../components/TaskList";
import { useToday } from "../hooks/useToday";
import { useViewTasks } from "../hooks/useViewTasks";
import { useHierarchyActions } from "../hooks/useHierarchyActions";
import { useWorkspace } from "../context/WorkspaceContext";
import { VIEW_HEADING_ID } from "../lib/pageTitle";

interface InboxProps {
  onOpenAiSettings: () => void;
  onToggleTask: ToggleTask;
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
  onOpenAiSettings,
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
  const { tasks, loading, error, nextCursor, asOfDate } = query;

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
  return (
    <div>
      <div className="flex items-center gap-3 mb-4 md:mb-6">
        <InboxIcon size={24} className="text-accent-foreground" />
        <h1 id={VIEW_HEADING_ID} className="text-xl md:text-2xl font-bold text-on-surface">
          Inbox
        </h1>
        {!loading && (!error || nextCursor) && (
          <span className="text-sm text-on-surface-secondary">
            {pendingCount} {pendingCount === 1 ? "task" : "tasks"}
            {nextCursor && " loaded"}
          </span>
        )}
      </div>
      <TaskInput
        origin={{ name: "inbox" }}
        onOpenAiSettings={onOpenAiSettings}
        ownerDate={asOfDate}
        firstRun
        autoFocusTrigger={autoFocusTrigger}
      />
      <TaskViewResults query={query}>
        <TaskList
          tasks={inboxTasks}
          onToggle={onToggleTask}
          onSelect={onSelectTask}
          selectedTaskId={selectedTaskId}
          selectedTaskIds={selectedTaskIds}
          onMultiSelect={onMultiSelect}
          emptyMessage={nextCursor || error ? null : "Your inbox is empty."}
          emptyDescription={
            showGettingStarted
              ? undefined
              : "Add a task above to keep it here until you choose a project."
          }
          todayKey={today}
          tagMap={tagMap}
          onIndent={indent}
          onOutdent={outdent}
        />
      </TaskViewResults>
    </div>
  );
}
