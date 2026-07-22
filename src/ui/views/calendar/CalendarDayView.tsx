import { useMemo } from "react";
import { CalendarOff } from "lucide-react";
import { calendarDayKey } from "../../../utils/calendar-day.js";
import { toDateKey, formatTaskTime } from "../../../utils/format-date.js";
import { useGeneralSettings } from "../../context/SettingsContext.js";
import { EmptyState } from "../../components/EmptyState.js";
import { CalendarTaskCard } from "./CalendarTaskCard.js";
import type { Task, Project } from "../../../core/types.js";
import type { TaskMutationOutcome } from "../../task-mutations.js";

interface CalendarDayViewProps {
  selectedDate: Date;
  tasks: Task[];
  projects: Project[];
  onSelectTask: (id: string) => void;
  onToggleTask: (id: string) => Promise<TaskMutationOutcome<Task>>;
}

export function CalendarDayView({
  selectedDate,
  tasks,
  projects,
  onSelectTask,
  onToggleTask,
}: CalendarDayViewProps) {
  const { settings } = useGeneralSettings();
  const dateKey = toDateKey(selectedDate);

  const projectMap = useMemo(() => {
    const map = new Map<string, Project>();
    for (const p of projects) map.set(p.id, p);
    return map;
  }, [projects]);

  const dayTasks = useMemo(
    () => tasks.filter((t) => t.dueDate && calendarDayKey(t.dueDate) === dateKey),
    [tasks, dateKey],
  );

  const { allDayTasks, timedTasks } = useMemo(() => {
    const allDay: Task[] = [];
    const timed: Task[] = [];
    for (const task of dayTasks) {
      if (task.dueTime && task.dueDate) {
        timed.push(task);
      } else {
        allDay.push(task);
      }
    }
    // Sort timed tasks by their due date/time
    timed.sort((a, b) => (a.dueDate! > b.dueDate! ? 1 : -1));
    return { allDayTasks: allDay, timedTasks: timed };
  }, [dayTasks]);

  if (dayTasks.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <EmptyState
          icon={<CalendarOff size={40} />}
          title="No tasks for this day"
          description="Tasks with a due date on this day will appear here"
        />
      </div>
    );
  }

  const renderTaskCard = (task: Task) => {
    const project = task.projectId ? (projectMap.get(task.projectId) ?? null) : null;
    const timeLabel =
      task.dueTime && task.dueDate ? formatTaskTime(task.dueDate, settings.time_format) : null;

    return (
      <CalendarTaskCard
        key={task.id}
        task={task}
        project={project}
        onSelectTask={onSelectTask}
        onToggleTask={onToggleTask}
        size="day"
        timeLabel={timeLabel}
      />
    );
  };

  return (
    <div className="flex-1 overflow-auto p-4 space-y-6">
      {/* All-day tasks */}
      {allDayTasks.length > 0 && (
        <section>
          <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-on-surface">
            All Day
          </h3>
          <div className="space-y-1.5">{allDayTasks.map(renderTaskCard)}</div>
        </section>
      )}

      {/* Timed tasks */}
      {timedTasks.length > 0 && (
        <section>
          <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-on-surface">
            Scheduled
          </h3>
          <div className="space-y-1.5">{timedTasks.map(renderTaskCard)}</div>
        </section>
      )}
    </div>
  );
}
