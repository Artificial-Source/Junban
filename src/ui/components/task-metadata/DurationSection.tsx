import { useEffect, useId, useRef, useState } from "react";
import { Clock } from "lucide-react";
import type { Task, UpdateTaskInput } from "../../../core/types.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../../task-mutations.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "../TaskMutationFeedback.js";

interface DurationSectionProps {
  task: Task;
  onUpdate: (id: string, input: UpdateTaskInput) => Promise<TaskMutationOutcome<Task>>;
}

function DurationInput({
  label,
  value,
  min,
  onCommit,
}: {
  label: string;
  value: number | null;
  min: number;
  onCommit: (value: number | null) => Promise<TaskMutationOutcome<Task>>;
}) {
  const [draft, setDraft] = useState(value == null ? "" : String(value));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const errorId = useId();

  useEffect(() => {
    setDraft(value == null ? "" : String(value));
  }, [value]);

  useEffect(() => {
    if (!pending && error) inputRef.current?.focus({ preventScroll: true });
  }, [error, pending]);

  const commit = async () => {
    if (pendingRef.current) return;
    const parsed = draft === "" ? null : Number.parseInt(draft, 10);
    const nextValue = parsed !== null && Number.isFinite(parsed) ? Math.max(min, parsed) : null;
    if (nextValue === value) return;

    pendingRef.current = true;
    setPending(true);
    setError(null);
    try {
      const outcome = await onCommit(nextValue);
      if (!isTaskMutationApplied(outcome)) {
        setError(outcome.message);
        requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
      }
    } catch (caught) {
      setError(taskMutationThrownMessage(caught, "The duration could not be saved."));
      requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  return (
    <div aria-busy={pending || undefined}>
      <label className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-on-surface-muted">
        <Clock size={12} /> {label}
      </label>
      <input
        ref={inputRef}
        type="number"
        min={min}
        inputMode="numeric"
        value={draft}
        placeholder="Minutes"
        disabled={pending}
        aria-describedby={error ? errorId : undefined}
        onChange={(event) => {
          setDraft(event.target.value);
          setError(null);
        }}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
        className="w-full rounded-xl border border-border/70 bg-surface-secondary/65 px-3 py-2.5 text-sm text-on-surface placeholder-on-surface-muted/50 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none focus:outline-none focus:ring-1 focus:ring-accent"
      />
      <TaskMutationFeedback message={error} id={errorId} />
    </div>
  );
}

export function DurationSection({ task, onUpdate }: DurationSectionProps) {
  return (
    <div className="space-y-4">
      <DurationInput
        label="Estimated time"
        value={task.estimatedMinutes}
        min={1}
        onCommit={(estimatedMinutes) => onUpdate(task.id, { estimatedMinutes })}
      />
      {task.estimatedMinutes != null && task.estimatedMinutes > 0 && (
        <span className="block text-xs text-on-surface-muted">
          {task.estimatedMinutes < 60
            ? `${task.estimatedMinutes}m`
            : `${Math.floor(task.estimatedMinutes / 60)}h${task.estimatedMinutes % 60 > 0 ? ` ${task.estimatedMinutes % 60}m` : ""}`}
        </span>
      )}

      {task.status === "completed" && (
        <>
          <DurationInput
            label="Actual time (minutes)"
            value={task.actualMinutes}
            min={0}
            onCommit={(actualMinutes) => onUpdate(task.id, { actualMinutes })}
          />
          {task.estimatedMinutes != null &&
            task.actualMinutes != null &&
            task.actualMinutes > 0 && (
              <span
                className={`block text-xs ${
                  task.actualMinutes <= task.estimatedMinutes * 1.2
                    ? "text-success"
                    : "text-warning"
                }`}
              >
                {Math.round((task.actualMinutes / task.estimatedMinutes) * 100)}% of estimate
              </span>
            )}
        </>
      )}
    </div>
  );
}
