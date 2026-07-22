/**
 * Compact task card rendered inline in AI chat messages after tool calls.
 * Shows task title, status, priority flag, due date, tags, and project.
 * Clickable to open task detail. Interactive completion checkbox.
 */

import { useState, useCallback } from "react";
import { CheckCircle2, Circle, Flag, Calendar } from "lucide-react";
import { calendarDayKey } from "../../utils/calendar-day.js";

interface ChatTaskCardProps {
  task: {
    id: string;
    title: string;
    status?: string;
    priority?: number | null;
    dueDate?: string | null;
    tags?: { name: string; color?: string }[];
    projectName?: string;
    projectColor?: string;
  };
  onClick?: (taskId: string) => void;
  onComplete?: (taskId: string) => void;
}

const PRIORITY_COLORS: Record<number, string> = {
  1: "text-error",
  2: "text-warning",
  3: "text-info",
  4: "text-on-surface-muted",
};

export function ChatTaskCard({ task, onClick, onComplete }: ChatTaskCardProps) {
  const [completing, setCompleting] = useState(false);
  const isCompleted = task.status === "completed" || completing;

  const handleComplete = useCallback(() => {
    if (onComplete && task.id && !isCompleted) {
      setCompleting(true);
      onComplete(task.id);
    }
  }, [onComplete, task.id, isCompleted]);

  const content = (
    <>
      <div className="flex-1 min-w-0">
        <span
          className={`text-xs truncate block ${
            isCompleted ? "line-through text-on-surface-muted" : "text-on-surface"
          }`}
        >
          {task.title}
        </span>
        {((task.tags && task.tags.length > 0) || task.projectName) && (
          <div className="flex items-center gap-1 mt-0.5">
            {task.projectName && (
              <span className="inline-flex items-center gap-0.5 text-[9px] text-on-surface-muted">
                <span
                  aria-hidden="true"
                  className="w-1.5 h-1.5 rounded-full"
                  style={{ backgroundColor: task.projectColor || "var(--color-accent)" }}
                />
                {task.projectName}
              </span>
            )}
            {task.tags?.map((tag) => (
              <span
                key={tag.name}
                aria-hidden="true"
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{ backgroundColor: tag.color || "#6b7280" }}
                title={tag.name}
              />
            ))}
          </div>
        )}
      </div>
      {task.priority && task.priority >= 1 && task.priority <= 4 && (
        <Flag size={10} className={`shrink-0 ${PRIORITY_COLORS[task.priority]}`} />
      )}
      {task.dueDate && (
        <span className="shrink-0 flex items-center gap-0.5 text-[10px] text-on-surface-muted">
          <Calendar size={9} />
          {calendarDayKey(task.dueDate) ?? task.dueDate}
        </span>
      )}
    </>
  );

  return (
    <div className="w-full rounded-xl border border-border bg-surface shadow-sm transition-all flex items-center gap-1.5 group animate-scale-fade-in p-1.5 hover:bg-surface-secondary hover:shadow">
      {onComplete ? (
        <button
          type="button"
          onClick={handleComplete}
          disabled={isCompleted}
          aria-label={isCompleted ? `${task.title} completed` : `Complete task: ${task.title}`}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-on-surface-muted transition-colors hover:bg-surface-tertiary hover:text-accent-foreground-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:text-success"
        >
          {isCompleted ? <CheckCircle2 size={14} /> : <Circle size={14} />}
        </button>
      ) : (
        <span
          className={`flex h-6 w-6 shrink-0 items-center justify-center ${isCompleted ? "text-success" : "text-on-surface-muted"}`}
        >
          {isCompleted ? <CheckCircle2 size={14} /> : <Circle size={14} />}
        </span>
      )}
      {onClick ? (
        <button
          type="button"
          onClick={() => onClick(task.id)}
          aria-label={`Open task: ${task.title}`}
          className="flex min-h-6 min-w-0 flex-1 items-center gap-2 text-left rounded px-1 py-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          {content}
        </button>
      ) : (
        <div className="flex min-h-6 min-w-0 flex-1 items-center gap-2 px-1 py-0.5">{content}</div>
      )}
    </div>
  );
}
