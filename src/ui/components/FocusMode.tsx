import { useState, useEffect, useCallback, useRef } from "react";
import { X, Check, SkipForward, ChevronLeft } from "lucide-react";
import type { Task } from "../../core/types.js";
import { useFocusTrap } from "../hooks/useFocusTrap.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../task-mutations.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "./TaskMutationFeedback.js";

const PRIORITY_DECORATION_CLASSES: Record<number, string> = {
  1: "bg-priority-1",
  2: "bg-priority-2",
  3: "bg-priority-3",
  4: "bg-priority-4",
};

interface FocusModeProps {
  tasks: Task[];
  onComplete: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onClose: () => void;
}

export function FocusMode({ tasks, onComplete, onClose }: FocusModeProps) {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const completeButtonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, true);

  useEffect(() => {
    if (!pending && error) completeButtonRef.current?.focus({ preventScroll: true });
  }, [error, pending]);

  const currentTask = tasks[currentIndex] ?? null;
  const total = tasks.length;
  const progress = total > 0 ? currentIndex + 1 : 0;

  const goNext = useCallback(() => {
    if (currentIndex < total - 1) {
      setCurrentIndex((i) => i + 1);
    }
  }, [currentIndex, total]);

  const goPrev = useCallback(() => {
    if (currentIndex > 0) {
      setCurrentIndex((i) => i - 1);
    }
  }, [currentIndex]);

  const completeAndAdvance = useCallback(async () => {
    if (!currentTask || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    try {
      const outcome = await onComplete(currentTask.id);
      if (!isTaskMutationApplied(outcome)) {
        setError(outcome.message);
        requestAnimationFrame(() => completeButtonRef.current?.focus({ preventScroll: true }));
        return;
      }
      // After completing, the task list shrinks. Stay at the same index when possible.
      if (currentIndex >= total - 1) setCurrentIndex(Math.max(0, total - 2));
    } catch (caught) {
      setError(taskMutationThrownMessage(caught, "The task could not be completed."));
      requestAnimationFrame(() => completeButtonRef.current?.focus({ preventScroll: true }));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }, [currentTask, currentIndex, total, onComplete]);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't capture if user is typing in an input
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }

      switch (e.key) {
        case " ":
          e.preventDefault();
          void completeAndAdvance();
          break;
        case "n":
        case "ArrowRight":
        case "ArrowDown":
          e.preventDefault();
          goNext();
          break;
        case "p":
        case "ArrowLeft":
        case "ArrowUp":
          e.preventDefault();
          goPrev();
          break;
        case "Escape":
          e.preventDefault();
          onClose();
          break;
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [completeAndAdvance, goNext, goPrev, onClose]);

  if (total === 0 || !currentTask) {
    return (
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Focus mode"
        className="fixed inset-0 z-50 bg-surface/95 backdrop-blur-sm flex items-center justify-center"
      >
        <div className="text-center">
          <h2 className="text-2xl font-bold text-on-surface mb-2">All done!</h2>
          <p className="text-on-surface-muted mb-6">No more pending tasks to focus on.</p>
          <button
            data-autofocus
            onClick={onClose}
            className="px-6 py-2 bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors"
          >
            Exit Focus Mode
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Focus mode"
      className="fixed inset-0 z-50 bg-surface/95 backdrop-blur-sm flex flex-col"
      aria-busy={pending || undefined}
    >
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-4">
        <div className="flex items-center gap-3">
          <span className="text-sm font-medium text-on-surface-muted">Focus Mode</span>
          <span className="text-xs px-2 py-0.5 rounded-full bg-accent/10 text-accent font-medium">
            {progress}/{total}
          </span>
        </div>
        <button
          data-autofocus
          onClick={onClose}
          aria-label="Exit focus mode"
          className="p-2 text-on-surface-muted hover:text-on-surface hover:bg-surface-tertiary rounded-lg transition-colors"
        >
          <X size={20} />
        </button>
      </div>

      {/* Progress bar */}
      <div className="h-1 bg-surface-tertiary">
        <div
          className="h-full bg-accent transition-all duration-300"
          style={{ width: `${(progress / total) * 100}%` }}
        />
      </div>

      {/* Main content */}
      <div className="flex-1 flex items-center justify-center px-6">
        <div className="max-w-2xl w-full text-center">
          {/* Priority indicator */}
          {currentTask.priority && (
            <span
              data-testid="focus-priority"
              className="mb-4 inline-flex items-center gap-1.5 rounded-full border border-accent-action bg-surface-tertiary px-2 py-0.5 text-xs font-medium text-on-surface-secondary"
            >
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${PRIORITY_DECORATION_CLASSES[currentTask.priority]}`}
              />
              P{currentTask.priority}
            </span>
          )}

          <h1 className="text-4xl font-bold text-on-surface mb-4 leading-tight">
            {currentTask.title}
          </h1>

          {currentTask.description && (
            <p className="text-lg text-on-surface-secondary mb-6 whitespace-pre-wrap">
              {currentTask.description}
            </p>
          )}

          {/* Tags */}
          {currentTask.tags.length > 0 && (
            <div className="flex gap-2 justify-center mb-6 flex-wrap">
              {currentTask.tags.map((tag) => (
                <span
                  key={tag.id}
                  className="font-mono text-sm px-2.5 py-1 rounded-lg bg-surface-tertiary text-on-surface-secondary"
                >
                  #{tag.name}
                </span>
              ))}
            </div>
          )}

          {/* Due date */}
          {currentTask.dueDate && (
            <p
              className={`text-sm mb-6 ${
                new Date(currentTask.dueDate) < new Date()
                  ? "text-error font-medium"
                  : "text-on-surface-muted"
              }`}
            >
              Due: {new Date(currentTask.dueDate).toLocaleDateString()}
            </p>
          )}

          {/* Sub-tasks checklist */}
          {currentTask.children && currentTask.children.length > 0 && (
            <div className="text-left max-w-md mx-auto mb-6 space-y-2">
              {currentTask.children.map((child) => (
                <div
                  key={child.id}
                  className="flex items-center gap-3 px-3 py-2 rounded-lg bg-surface-secondary"
                >
                  <span
                    className={`w-4 h-4 rounded-full border-2 flex-shrink-0 ${
                      child.status === "completed"
                        ? "bg-success border-success"
                        : "border-on-surface-muted"
                    }`}
                  />
                  <span
                    className={`text-sm ${
                      child.status === "completed"
                        ? "line-through text-on-surface-muted"
                        : "text-on-surface"
                    }`}
                  >
                    {child.title}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Footer controls */}
      <div className="px-6 py-6 flex items-center justify-center gap-4">
        <button
          onClick={goPrev}
          disabled={currentIndex === 0}
          aria-label="Previous task"
          className="flex items-center gap-1 px-4 py-2.5 rounded-lg text-sm font-medium bg-surface-tertiary text-on-surface-secondary hover:text-on-surface transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
        >
          <ChevronLeft size={16} /> Previous
        </button>

        <button
          ref={completeButtonRef}
          onClick={() => void completeAndAdvance()}
          disabled={pending}
          className="flex items-center gap-2 rounded-lg bg-accent-action px-8 py-3 text-base font-medium text-on-accent-action shadow-sm transition-colors hover:bg-accent-action-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-action focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
        >
          <Check size={20} /> Complete
        </button>

        <button
          onClick={goNext}
          disabled={currentIndex >= total - 1}
          aria-label="Skip to next task"
          className="flex items-center gap-1 px-4 py-2.5 rounded-lg text-sm font-medium bg-surface-tertiary text-on-surface-secondary hover:text-on-surface transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
        >
          Skip <SkipForward size={16} />
        </button>
      </div>

      <TaskMutationFeedback message={error} className="px-6 pb-2 text-center text-sm text-error" />

      {/* Keyboard hint */}
      <div className="pb-4 text-center">
        <p className="text-xs text-on-surface-muted">
          <kbd className="px-1.5 py-0.5 bg-surface-tertiary rounded text-xs">Space</kbd> Complete
          {" · "}
          <kbd className="px-1.5 py-0.5 bg-surface-tertiary rounded text-xs">N</kbd> Next
          {" · "}
          <kbd className="px-1.5 py-0.5 bg-surface-tertiary rounded text-xs">P</kbd> Previous
          {" · "}
          <kbd className="px-1.5 py-0.5 bg-surface-tertiary rounded text-xs">Esc</kbd> Exit
        </p>
      </div>
    </div>
  );
}
