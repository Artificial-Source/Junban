import type { ToggleTask } from "../../hooks/useTaskMutations";
import { TaskList } from "../../components/TaskList";
import type { TaskDto } from "../../api/client";

const monthFormat = new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" });
const weekdayFormat = new Intl.DateTimeFormat(undefined, { weekday: "long", timeZone: "UTC" });

interface TodayTaskListProps {
  todayTasks: TaskDto[];
  overdueTasks: TaskDto[];
  completedToday: number;
  partial?: boolean;
  firstRun?: boolean;
  onToggleTask: ToggleTask;
  onSelectTask: (id: string) => void;
  selectedTaskId: string | null;
  selectedTaskIds?: Set<string>;
  onMultiSelect?: (
    id: string,
    event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
    orderedIds: string[],
  ) => void;
  todayKey: string;
}

export function TodayTaskList({
  todayTasks,
  overdueTasks,
  completedToday,
  partial,
  firstRun,
  onToggleTask,
  onSelectTask,
  selectedTaskId,
  selectedTaskIds,
  onMultiSelect,
  todayKey,
}: TodayTaskListProps) {
  // Format the server's civil day without projecting it into the browser's time zone.
  const date = new Date(todayKey);
  return (
    <div>
      <h2 className="text-base font-bold text-on-surface mb-1 px-1">
        <time dateTime={todayKey}>
          {monthFormat.format(date)} {date.getUTCDate()} · Today · {weekdayFormat.format(date)}
        </time>
      </h2>
      <div className="h-0.5 bg-accent-action mb-3 rounded-full" />
      <TaskList
        tasks={todayTasks}
        onToggle={onToggleTask}
        onSelect={onSelectTask}
        selectedTaskId={selectedTaskId}
        selectedTaskIds={selectedTaskIds}
        onMultiSelect={onMultiSelect}
        emptyMessage={
          partial
            ? null
            : overdueTasks.length > 0
              ? "Nothing else due today."
              : completedToday > 0
                ? `All done — ${completedToday} finished today`
                : "Nothing due today."
        }
        emptyDescription={firstRun ? undefined : "Tasks dated today show up here."}
        todayKey={todayKey}
      />
    </div>
  );
}
