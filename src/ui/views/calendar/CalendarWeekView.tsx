import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ProjectDto, TaskDto } from "../../api/client";
import { CalendarTaskCard } from "./CalendarTaskCard";
import {
  getWeekDays,
  groupTasksByDueDate,
  toCivilDateKey,
  todayKey as civilToday,
} from "./calendarRange";

const SHORT_WEEKDAY_FORMATTER = new Intl.DateTimeFormat("en-US", { weekday: "short" });
const MONTH_YEAR_FORMATTER = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" });
const FULL_DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});

const PHONE_WEEK_LAYOUT = "(max-width: 767px)";

interface CalendarWeekViewProps {
  selectedDate: Date;
  weekStartDay: number;
  tasks: TaskDto[];
  projects: ProjectDto[];
  onSelectTask: (id: string) => void;
  onToggleTask: (id: string) => Promise<boolean>;
  onDayClick: (date: Date) => void;
  onDropTaskOnDay: (taskId: string, dueDate: string) => Promise<boolean>;
  onDragStart?: (taskId: string) => void;
}

export function CalendarWeekView({
  selectedDate,
  weekStartDay,
  tasks,
  projects,
  onSelectTask,
  onToggleTask,
  onDayClick,
  onDropTaskOnDay,
  onDragStart,
}: CalendarWeekViewProps) {
  const weekDays = useMemo(
    () => getWeekDays(selectedDate, weekStartDay),
    [selectedDate, weekStartDay],
  );
  const today = civilToday();
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);
  const selectedKey = toCivilDateKey(selectedDate);
  const selectedLane = useRef<HTMLElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const hintId = useId();
  useLayoutEffect(() => {
    const container = track.current;
    const lane = selectedLane.current;
    if (!container || !lane || !window.matchMedia(PHONE_WEEK_LAYOUT).matches) return;
    container.scrollLeft +=
      lane.getBoundingClientRect().left - container.getBoundingClientRect().left;
  }, [selectedDate, weekStartDay]);

  const projectMap = useMemo(() => {
    const map = new Map<string, ProjectDto>();
    for (const p of projects) map.set(p.id, p);
    return map;
  }, [projects]);

  const tasksByDay = useMemo(() => {
    const grouped = groupTasksByDueDate(tasks);
    const map = new Map<string, TaskDto[]>();
    for (const day of weekDays) {
      const key = toCivilDateKey(day);
      map.set(key, grouped.get(key) ?? []);
    }
    return map;
  }, [tasks, weekDays]);

  return (
    <div
      ref={track}
      role="region"
      aria-label="Calendar week"
      aria-describedby={hintId}
      tabIndex={0}
      className="relative flex min-h-0 min-w-0 flex-1 snap-x snap-mandatory gap-4 overflow-auto overscroll-x-contain focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus md:grid md:grid-cols-7 md:gap-0 md:snap-none"
    >
      <p id={hintId} className="sr-only">
        Scroll for other days. Choose a date to see one day.
      </p>
      {weekDays.map((day) => {
        const key = toCivilDateKey(day);
        const dayTasks = tasksByDay.get(key) ?? [];
        const isToday = key === today;
        const fullDate = FULL_DATE_FORMATTER.format(day);
        return (
          <section
            key={key}
            ref={key === selectedKey ? selectedLane : undefined}
            aria-label={fullDate}
            onFocus={(event) => {
              const container = track.current;
              if (
                !container ||
                !event.target.matches(":focus-visible") ||
                !window.matchMedia(PHONE_WEEK_LAYOUT).matches
              )
                return;
              const lane = event.currentTarget;
              // Let native focus scrolling finish before adjusting the horizontal lane.
              requestAnimationFrame(() => {
                if (!lane.contains(document.activeElement)) return;
                const { left } = container.getBoundingClientRect();
                const bounds = lane.getBoundingClientRect();
                if (bounds.left < left || bounds.right > left + container.clientWidth) {
                  container.scrollLeft += bounds.left - left;
                }
              });
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOverKey(key);
            }}
            onDragLeave={() => setDragOverKey((current) => (current === key ? null : current))}
            onDrop={(e) => {
              e.preventDefault();
              setDragOverKey(null);
              const taskId =
                e.dataTransfer.getData("text/junban-task-id") ||
                e.dataTransfer.getData("text/plain");
              if (!taskId) return;
              void onDropTaskOnDay(taskId, key);
            }}
            className={`min-w-0 w-[calc(100%-3rem)] shrink-0 snap-start border-e border-border last:border-e-0 last:snap-end md:w-auto ${
              isToday ? "bg-accent-action/[0.03]" : ""
            } ${dragOverKey === key ? "ring-2 ring-inset ring-accent-action/40" : ""}`}
          >
            <button
              type="button"
              onClick={() => onDayClick(day)}
              aria-current={isToday ? "date" : undefined}
              className={`sticky top-0 z-10 flex min-h-[56px] w-full flex-col items-center border-b border-border bg-surface py-3 transition-colors hover:bg-surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus md:min-h-0 md:py-2.5 ${
                isToday
                  ? "before:pointer-events-none before:absolute before:inset-0 before:bg-accent-action/5"
                  : ""
              }`}
            >
              <span
                className={`text-xs font-medium uppercase tracking-wider md:text-[10px] ${
                  isToday ? "text-accent-foreground" : "text-on-surface-muted"
                }`}
              >
                {SHORT_WEEKDAY_FORMATTER.format(day)}
              </span>{" "}
              <span
                className={`mt-0.5 flex h-8 w-8 items-center justify-center rounded-full text-lg font-semibold ${
                  isToday ? "bg-accent-action text-on-accent-action" : "text-on-surface"
                }`}
              >
                {day.getDate()}
              </span>
              <span className="sr-only">{MONTH_YEAR_FORMATTER.format(day)}</span>
            </button>
            <div className="space-y-1.5 p-2 md:space-y-1 md:p-1.5">
              {dayTasks.map((task) => (
                <CalendarTaskCard
                  key={task.id}
                  task={task}
                  project={task.project_id ? (projectMap.get(task.project_id) ?? null) : null}
                  onSelectTask={onSelectTask}
                  onToggleTask={onToggleTask}
                  onDragStart={onDragStart}
                  size="week"
                  draggable
                />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
