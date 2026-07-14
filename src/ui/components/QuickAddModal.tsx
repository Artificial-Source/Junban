import { useEffect, useRef, useCallback, useState } from "react";
import { X } from "lucide-react";
import { TaskInput } from "./TaskInput.js";
import { useFocusTrap } from "../hooks/useFocusTrap.js";
import type { parseTask } from "../../parser/task-parser.js";
import type { Task } from "../../core/types.js";
import type { ApplicationMutationOptions } from "../../application/operations.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../task-mutations.js";

interface QuickAddModalProps {
  open: boolean;
  onClose: () => void;
  onCreateTask: (
    input: ReturnType<typeof parseTask>,
    mutation?: ApplicationMutationOptions,
  ) => void | TaskMutationOutcome<Task> | Promise<void | TaskMutationOutcome<Task>>;
}

export function QuickAddModal({ open, onClose, onCreateTask }: QuickAddModalProps) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const [submitting, setSubmitting] = useState(false);
  useFocusTrap(dialogRef, open);

  const handleSubmit = useCallback(
    (
      input: ReturnType<typeof parseTask>,
      _submittedValue: string,
      mutation?: ApplicationMutationOptions,
    ) => {
      const finish = (outcome: void | TaskMutationOutcome<Task>) => {
        // The undefined branch preserves compatibility for isolated legacy callers;
        // app plumbing always supplies the canonical outcome.
        if (!outcome || isTaskMutationApplied(outcome)) onClose();
        return outcome;
      };
      const result = onCreateTask(input, mutation);
      if (!(result instanceof Promise)) return finish(result);

      setSubmitting(true);
      return result.then(finish).finally(() => setSubmitting(false));
    },
    [onCreateTask, onClose],
  );

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose, submitting]);

  if (!open) return null;

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex items-start justify-center pt-[20vh] bg-black/40 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === overlayRef.current && !submitting) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="quick-add-title"
        className="w-full max-w-lg mx-4 bg-surface rounded-xl shadow-2xl border border-border animate-scale-fade-in"
        aria-busy={submitting || undefined}
      >
        <div className="flex items-center justify-between px-4 pt-3 pb-1">
          <span
            id="quick-add-title"
            className="text-xs font-medium text-on-surface-muted uppercase tracking-wider"
          >
            Quick Add
          </span>
          <button
            onClick={onClose}
            disabled={submitting}
            aria-label="Close quick add"
            className="p-1 text-on-surface-muted hover:text-on-surface rounded-md hover:bg-surface-tertiary transition-colors focus:outline-none focus:ring-2 focus:ring-accent"
          >
            <X size={16} />
          </button>
        </div>
        <div className="px-4 pb-4">
          <TaskInput
            onSubmit={handleSubmit}
            placeholder='Add a task... (e.g., "buy milk tomorrow p1 #groceries")'
            autoFocus
          />
        </div>
      </div>
    </div>
  );
}
