import { useCallback, useRef, useState } from "react";
import type { Task } from "../../core/types.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../task-mutations.js";
import { taskMutationThrownMessage } from "../components/TaskMutationFeedback.js";

interface UseTaskCompletionOptions {
  task: Task;
  onToggle?: (id: string) => Promise<TaskMutationOutcome<Task>>;
}

/**
 * Owns one leaf completion activation. The pending ref closes the same-render
 * duplicate-activation window before React can disable the control.
 */
export function useTaskCompletion({ task, onToggle }: UseTaskCompletionOptions) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const activate = useCallback(async () => {
    if (!onToggle || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    try {
      const outcome = await onToggle(task.id);
      if (!isTaskMutationApplied(outcome)) {
        setError(outcome.message);
        requestAnimationFrame(() => buttonRef.current?.focus({ preventScroll: true }));
      }
      // committed-persistence-pending is already applied. It intentionally does
      // not enter a retry state or invoke the domain mutation again.
    } catch (caught) {
      setError(taskMutationThrownMessage(caught, "The task completion could not be saved."));
      requestAnimationFrame(() => buttonRef.current?.focus({ preventScroll: true }));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }, [onToggle, task.id]);

  return { activate, buttonRef, error, pending, available: onToggle != null };
}
