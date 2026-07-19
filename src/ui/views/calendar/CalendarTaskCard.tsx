import { useId } from "react";
import { Circle, CheckCircle2 } from "lucide-react";
import { useTaskCompletion } from "../../hooks/useTaskCompletion.js";
import { TaskMutationFeedback } from "../../components/TaskMutationFeedback.js";
import type { Task, Project } from "../../../core/types.js";
import type { TaskMutationOutcome } from "../../task-mutations.js";

interface CalendarTaskCardProps {
  task: Task;
  project: Project | null;
  onSelectTask: (id: string) => void;
  onToggleTask: (id: string) => Promise<TaskMutationOutcome<Task>>;
  size?: "week" | "day";
  timeLabel?: string | null;
}

const PRIORITY_COLORS: Record<number, string> = {
  1: "border-l-red-500",
  2: "border-l-amber-500",
  3: "border-l-accent-action",
};

const PRIORITY_LABELS: Record<number, string> = {
  1: "P1",
  2: "P2",
  3: "P3",
  4: "P4",
};

const PRIORITY_TAG_COLORS: Record<number, string> = {
  1: "bg-red-500/10 text-red-500",
  2: "bg-amber-500/10 text-amber-500",
  3: "bg-blue-500/10 text-accent-foreground",
  4: "bg-surface-tertiary text-on-surface-muted",
};

export function CalendarTaskCard({
  task,
  project,
  onSelectTask,
  onToggleTask,
  size = "week",
  timeLabel = null,
}: CalendarTaskCardProps) {
  const isCompleted = task.status === "completed";
  const priority = task.priority;
  const {
    activate: activateCompletion,
    buttonRef: completionButtonRef,
    error: completionError,
    pending: completionPending,
  } = useTaskCompletion({ task, onToggle: onToggleTask });

  const errorId = `${useId()}-calendar-task-feedback`;

  const priorityBorder =
    !isCompleted && priority
      ? (PRIORITY_COLORS[priority] ?? "border-l-transparent")
      : "border-l-transparent";

  const completionLabel = isCompleted
    ? `Mark task incomplete: ${task.title}`
    : `Complete task: ${task.title}`;
  const openLabel = `Open task: ${task.title}`;

  const isDay = size === "day";

  return (
    <div
      className={`group relative ${
        isDay ? "rounded-lg border-l-3" : "rounded-md border-l-2"
      } ${priorityBorder} transition-[box-shadow,opacity] ${isCompleted ? "opacity-50" : "hover:shadow-sm"}`}
    >
      <div className="flex items-start">
        <button
          ref={completionButtonRef}
          type="button"
          onClick={() => void activateCompletion()}
          disabled={completionPending}
          aria-busy={completionPending || undefined}
          aria-describedby={completionError ? errorId : undefined}
          aria-label={completionLabel}
          className={`flex min-h-6 min-w-6 shrink-0 items-center justify-center rounded text-on-surface-muted transition-colors hover:text-accent-foreground-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-wait disabled:opacity-60 ${
            isDay ? "mt-0.5 min-h-8 min-w-8" : "mt-px"
          }`}
        >
          {isCompleted ? (
            <CheckCircle2
              size={isDay ? 18 : 14}
              className="text-accent-foreground md:w-3 md:h-3"
              aria-hidden="true"
            />
          ) : (
            <Circle size={isDay ? 18 : 14} className="md:w-3 md:h-3" aria-hidden="true" />
          )}
        </button>

        <button
          type="button"
          onClick={() => onSelectTask(task.id)}
          aria-label={openLabel}
          className={`min-w-0 flex-1 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
            isCompleted
              ? "bg-surface-secondary/50"
              : "bg-surface-secondary hover:bg-surface-tertiary"
          } ${
            isDay
              ? "px-3 py-2.5 rounded-r-lg text-sm"
              : "px-2 py-2.5 md:px-1.5 md:py-1.5 min-h-[44px] md:min-h-0 text-xs md:text-[11px] leading-tight rounded-r-md"
          }`}
        >
          <span
            className={`block line-clamp-2 break-words [overflow-wrap:anywhere] ${
              isCompleted ? "line-through text-on-surface-muted" : "text-on-surface"
            }`}
          >
            {task.title}
          </span>

          {isDay ? (
            <span className="mt-1 flex flex-wrap items-center gap-2">
              {timeLabel && <span className="text-xs text-on-surface-muted">{timeLabel}</span>}
              {project && (
                <span className="flex items-center gap-1 text-xs text-on-surface-muted">
                  <span
                    className="inline-block w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: project.color }}
                    aria-hidden="true"
                  />
                  {project.name}
                </span>
              )}
              {!isCompleted && priority && (
                <span
                  className={`text-[10px] font-medium px-1.5 py-0.5 rounded ${
                    PRIORITY_TAG_COLORS[priority] ?? ""
                  }`}
                >
                  {PRIORITY_LABELS[priority]}
                </span>
              )}
              {task.tags.length > 0 && (
                <span className="text-xs text-on-surface-muted">
                  {task.tags.map((t) => `#${t.name}`).join(" ")}
                </span>
              )}
            </span>
          ) : (
            project && (
              <span className="ml-5 mt-0.5 flex items-center gap-1 md:ml-4">
                <span
                  className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ backgroundColor: project.color }}
                  aria-hidden="true"
                />
                <span className="text-[10px] text-on-surface-muted truncate">{project.name}</span>
              </span>
            )
          )}
        </button>
      </div>

      <TaskMutationFeedback
        id={errorId}
        message={completionError}
        className="mx-2 mt-1 text-xs text-error"
      />
    </div>
  );
}
