import { useState } from "react";
import { AlertTriangle, Calendar, ChevronDown, ChevronRight } from "lucide-react";
import type { Task, Project } from "../../core/types.js";
import type { TaskMutationOutcome } from "../task-mutations.js";
import { useTaskCompletion } from "../hooks/useTaskCompletion.js";
import { TaskMutationFeedback } from "./TaskMutationFeedback.js";

/** Map priority level to Tailwind border color class for the checkbox circle */
function getPriorityBorderClass(priority: number | null): string {
  switch (priority) {
    case 1:
      return "border-priority-1";
    case 2:
      return "border-priority-2";
    case 3:
      return "border-priority-3";
    default:
      return "border-on-surface-muted/30";
  }
}

interface OverdueSectionProps {
  tasks: Task[];
  projects: Map<string, Project>;
  onSelectTask: (id: string) => void;
  onToggleTask: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onReschedule: () => void | Promise<void>;
  selectedTaskId: string | null;
}

function OverdueTaskRow({
  task,
  project,
  selected,
  onSelectTask,
  onToggleTask,
}: {
  task: Task;
  project: Project | null;
  selected: boolean;
  onSelectTask: (id: string) => void;
  onToggleTask: (id: string) => Promise<TaskMutationOutcome<Task>>;
}) {
  const {
    activate: activateCompletion,
    buttonRef: completionButtonRef,
    error: completionError,
    pending: completionPending,
  } = useTaskCompletion({ task, onToggle: onToggleTask });
  const errorId = `overdue-completion-error-${task.id}`;

  return (
    <div
      className={`relative flex items-start gap-3 rounded-lg border-b border-border/30 px-3 py-3 transition-colors last:border-b-0 ${
        selected ? "bg-accent-action/5 ring-1 ring-accent-action/50" : "hover:bg-surface-secondary"
      }`}
    >
      <button
        ref={completionButtonRef}
        type="button"
        onClick={() => void activateCompletion()}
        disabled={completionPending}
        aria-busy={completionPending || undefined}
        aria-describedby={completionError ? errorId : undefined}
        aria-label={`Complete task: ${task.title}`}
        className={`mt-0.5 flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full border-2 ${getPriorityBorderClass(task.priority)} transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 disabled:cursor-wait disabled:opacity-60`}
      />
      <button
        type="button"
        onClick={() => onSelectTask(task.id)}
        aria-label={`Open task: ${task.title}`}
        className="min-w-0 flex-1 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        <span className="block truncate text-sm text-on-surface">{task.title}</span>
        <span className="mt-0.5 flex items-center gap-1 text-xs font-medium text-error">
          <Calendar size={11} aria-hidden="true" />
          {new Date(task.dueDate!).toLocaleDateString(undefined, {
            month: "short",
            day: "numeric",
            year: "numeric",
            hour: "numeric",
            minute: "2-digit",
          })}
        </span>
      </button>
      {project && (
        <span className="mt-0.5 flex flex-shrink-0 items-center gap-1.5 text-xs text-on-surface-muted">
          <span
            className="h-2 w-2 rounded-full"
            style={{ backgroundColor: project.color }}
            aria-hidden="true"
          />
          {project.name}
        </span>
      )}
      <TaskMutationFeedback
        id={errorId}
        message={completionError}
        className="absolute bottom-0 left-12 right-3 translate-y-full rounded-md border border-error/30 bg-surface p-2 text-xs text-error shadow-lg z-20"
      />
    </div>
  );
}

export function OverdueSection({
  tasks,
  projects,
  onSelectTask,
  onToggleTask,
  onReschedule,
  selectedTaskId,
}: OverdueSectionProps) {
  const [expanded, setExpanded] = useState(true);

  if (tasks.length === 0) return null;

  return (
    <section className="mb-6" aria-labelledby="overdue-heading">
      <div className="mb-2 flex items-center gap-2">
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
          aria-controls="overdue-task-list"
          className="flex min-h-6 items-center gap-1 rounded text-sm font-semibold text-error transition-colors hover:text-error/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          {expanded ? (
            <ChevronDown size={16} aria-hidden="true" />
          ) : (
            <ChevronRight size={16} aria-hidden="true" />
          )}
          <AlertTriangle size={14} aria-hidden="true" />
          <span id="overdue-heading">Overdue</span>
        </button>
        <span className="text-xs font-medium text-error">{tasks.length}</span>
        <button
          type="button"
          onClick={() => void onReschedule()}
          className="ml-auto min-h-6 rounded px-1 text-xs font-medium text-accent-foreground transition-colors hover:text-accent-foreground-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          Reschedule
        </button>
      </div>
      {expanded && (
        <div id="overdue-task-list">
          {tasks.map((task) => (
            <OverdueTaskRow
              key={task.id}
              task={task}
              project={task.projectId ? (projects.get(task.projectId) ?? null) : null}
              selected={selectedTaskId === task.id}
              onSelectTask={onSelectTask}
              onToggleTask={onToggleTask}
            />
          ))}
        </div>
      )}
    </section>
  );
}
