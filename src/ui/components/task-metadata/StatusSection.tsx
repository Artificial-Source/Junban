import { useRef, useState } from "react";
import type { Task, UpdateTaskInput } from "../../../core/types.js";
import { STATUS_OPTIONS } from "./metadata-constants.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../../task-mutations.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "../TaskMutationFeedback.js";

interface StatusSectionProps {
  task: Task;
  onUpdate: (id: string, input: UpdateTaskInput) => Promise<TaskMutationOutcome<Task>>;
}

export function StatusSection({ task, onUpdate }: StatusSectionProps) {
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleStatusChange = async (newStatus: "pending" | "completed" | "cancelled") => {
    if (newStatus === task.status || pendingRef.current) return;
    const updates: Record<string, unknown> = { status: newStatus };
    if (newStatus === "pending") {
      updates.completedAt = null;
    } else if (newStatus === "completed" && !task.completedAt) {
      updates.completedAt = new Date().toISOString();
    }
    pendingRef.current = true;
    setPending(true);
    setError(null);
    try {
      const outcome = await onUpdate(task.id, updates as UpdateTaskInput);
      if (!isTaskMutationApplied(outcome)) setError(outcome.message);
    } catch (caught) {
      setError(taskMutationThrownMessage(caught, "The task status could not be updated."));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  return (
    <div aria-busy={pending || undefined}>
      <label className="mb-2 block text-xs font-medium uppercase tracking-wider text-on-surface-muted">
        Status
      </label>
      <div className="flex flex-wrap gap-2">
        {STATUS_OPTIONS.map((opt) => {
          const Icon = opt.icon;
          const isActive = task.status === opt.value;
          return (
            <button
              key={opt.value}
              onClick={() => void handleStatusChange(opt.value)}
              disabled={pending}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                isActive
                  ? `bg-surface-tertiary ${opt.color} ring-1 ring-current/20`
                  : "bg-surface-tertiary text-on-surface-muted hover:text-on-surface-secondary"
              }`}
            >
              <Icon size={12} />
              {opt.label}
            </button>
          );
        })}
      </div>
      <TaskMutationFeedback message={error} />
    </div>
  );
}
