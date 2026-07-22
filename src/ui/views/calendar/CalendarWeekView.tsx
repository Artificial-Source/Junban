import { useMemo } from "react";
import { calendarDayKey } from "../../../utils/calendar-day.js";
import { toDateKey } from "../../../utils/format-date.js";
import { getWeekDays } from "./useCalendarNavigation.js";
import { CalendarTaskCard } from "./CalendarTaskCard.js";
import type { Task, Project } from "../../../core/types.js";
import type { TaskMutationOutcome } from "../../task-mutations.js";

const SHORT_WEEKDAY_FORMATTER = new Intl.DateTimeFormat("en-US", { weekday: "short" });
const FULL_DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});

interface CalendarWeekViewProps {
  selectedDate: Date;
  weekStartDay: number;
  tasks: Task[];
  projects: Project[];
  onSelectTask: (id: string) => void;
  onToggleTask: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onDayClick: (date: Date) => void;
}

export function CalendarWeekView({
  selectedDate,
  weekStartDay,
  tasks,
  projects,
  onSelectTask,
  onToggleTask,
  onDayClick,
}: CalendarWeekViewProps) {
  const weekDays = useMemo(
    () => getWeekDays(selectedDate, weekStartDay),
    [selectedDate, weekStartDay],
  );
  const today = toDateKey(new Date());

  const projectMap = useMemo(() => {
    const map = new Map<string, Project>();
    for (const p of projects) map.set(p.id, p);
    return map;
  }, [projects]);

  const tasksByDay = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const day of weekDays) {
      map.set(toDateKey(day), []);
    }
    for (const task of tasks) {
      if (task.dueDate) {
        const key = calendarDayKey(task.dueDate);
        if (key !== null && map.has(key)) {
          map.get(key)!.push(task);
        }
      }
    }
    return map;
  }, [tasks, weekDays]);

  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-x-auto">
      <div className="min-w-[700px] md:min-w-0 flex flex-col flex-1">
        {/* Day headers */}
        <div className="grid grid-cols-7 border-b border-border bg-surface shrink-0 sticky top-0 z-10">
          {weekDays.map((day) => {
            const key = toDateKey(day);
            const isToday = key === today;
            const weekday = SHORT_WEEKDAY_FORMATTER.format(day);
            const fullDate = FULL_DATE_FORMATTER.format(day);
            const dayNum = day.getDate();

            return (
              <button
                key={key}
                type="button"
                aria-label={`View ${fullDate}`}
                onClick={() => onDayClick(day)}
                className={`flex min-h-[56px] flex-col items-center py-3 transition-colors hover:bg-surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus md:min-h-0 md:py-2.5 ${
                  isToday ? "bg-accent-action/5" : ""
                }`}
              >
                <span
                  className={`text-xs md:text-[10px] uppercase tracking-wider font-medium ${
                    isToday ? "text-accent-foreground" : "text-on-surface-muted"
                  }`}
                >
                  {weekday}
                </span>
                <span
                  className={`text-lg font-semibold mt-0.5 w-8 h-8 flex items-center justify-center rounded-full ${
                    isToday ? "bg-accent-action text-on-accent-action" : "text-on-surface"
                  }`}
                >
                  {dayNum}
                </span>
              </button>
            );
          })}
        </div>

        {/* Week grid */}
        <div className="grid grid-cols-7 flex-1 min-h-0 overflow-auto">
          {weekDays.map((day) => {
            const key = toDateKey(day);
            const dayTasks = tasksByDay.get(key) ?? [];
            const isToday = key === today;
            const fullDate = FULL_DATE_FORMATTER.format(day);

            return (
              <section
                key={key}
                aria-label={fullDate}
                className={`overflow-y-auto border-r border-border p-2 last:border-r-0 md:p-1.5 ${
                  isToday ? "bg-accent-action/[0.03]" : ""
                }`}
              >
                <div className="space-y-1.5 md:space-y-1">
                  {dayTasks.map((task) => (
                    <CalendarTaskCard
                      key={task.id}
                      task={task}
                      project={task.projectId ? (projectMap.get(task.projectId) ?? null) : null}
                      onSelectTask={onSelectTask}
                      onToggleTask={onToggleTask}
                      size="week"
                    />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
