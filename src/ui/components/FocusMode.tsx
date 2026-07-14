import { useState, useEffect, useCallback, useRef } from "react";
import { X, Check, SkipForward, ChevronLeft } from "lucide-react";
import type { Task } from "../../core/types.js";
import { findTopmostFocusTrap } from "../context/RecoveryNoticeContext.js";
import { useFocusTrap } from "../hooks/useFocusTrap.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../task-mutations.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "./TaskMutationFeedback.js";

const PRIORITY_DECORATION_CLASSES: Record<number, string> = {
  1: "bg-priority-1",
  2: "bg-priority-2",
  3: "bg-priority-3",
  4: "bg-priority-4",
};

const EDITABLE_SELECTOR = [
  "input",
  "select",
  "textarea",
  '[contenteditable]:not([contenteditable="false"])',
  '[role="textbox"]',
  '[role="searchbox"]',
  '[role="combobox"]',
  '[role="spinbutton"]',
].join(",");

const SPACE_NATIVE_OWNERSHIP_SELECTOR = [
  "button",
  "a[href]",
  "audio[controls]",
  "video[controls]",
  '[tabindex]:not([tabindex="-1"])',
  '[role="button"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="gridcell"]',
  '[role="listbox"]',
  '[role="menu"]',
  '[role="menubar"]',
  '[role="radiogroup"]',
  '[role="scrollbar"]',
  '[role="slider"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="tab"]',
  '[role="tree"]',
  '[role="treegrid"]',
  '[role="treeitem"]',
  EDITABLE_SELECTOR,
].join(",");

function hasIgnoredShortcutState(event: KeyboardEvent): boolean {
  return (
    event.defaultPrevented ||
    event.repeat ||
    event.isComposing ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey
  );
}

function eventOriginMatches(event: KeyboardEvent, selector: string): boolean {
  return event.target instanceof Element && event.target.closest(selector) !== null;
}

interface FocusModeProps {
  tasks: Task[];
  onComplete: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onClose: () => void;
  onPendingChange?: (pending: boolean) => void;
}

export function FocusMode({ tasks, onComplete, onClose, onPendingChange }: FocusModeProps) {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const completeButtonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, true);

  const focusDialogFallback = useCallback(() => {
    const dialog = dialogRef.current;
    if (dialog && findTopmostFocusTrap() === dialog) {
      dialog.focus({ preventScroll: true });
    }
  }, []);
  const focusCompleteAction = useCallback(() => {
    if (findTopmostFocusTrap() === dialogRef.current) {
      completeButtonRef.current?.focus({ preventScroll: true });
    }
  }, []);

  useEffect(() => {
    if (!pending && error) focusCompleteAction();
  }, [error, focusCompleteAction, pending]);

  const currentTask = tasks[currentIndex] ?? null;
  const total = tasks.length;
  const progress = total > 0 ? currentIndex + 1 : 0;

  const goNext = useCallback(() => {
    if (pendingRef.current) return;
    if (currentIndex < total - 1) {
      setCurrentIndex((i) => i + 1);
    }
  }, [currentIndex, total]);

  const goPrev = useCallback(() => {
    if (pendingRef.current) return;
    if (currentIndex > 0) {
      setCurrentIndex((i) => i - 1);
    }
  }, [currentIndex]);

  const requestClose = useCallback(() => {
    if (pendingRef.current) return;
    onClose();
  }, [onClose]);

  const completeAndAdvance = useCallback(async () => {
    if (!currentTask || pendingRef.current) return;
    pendingRef.current = true;
    // Move focus before React disables the currently focused action. Otherwise
    // browsers may drop focus to body while every task control is disabled.
    focusDialogFallback();
    setPending(true);
    onPendingChange?.(true);
    setError(null);
    try {
      const outcome = await onComplete(currentTask.id);
      if (!isTaskMutationApplied(outcome)) {
        setError(outcome.message);
        requestAnimationFrame(focusCompleteAction);
        return;
      }
      // After completing, the task list shrinks. Stay at the same index when possible.
      if (currentIndex >= total - 1) setCurrentIndex(Math.max(0, total - 2));
    } catch (caught) {
      setError(taskMutationThrownMessage(caught, "The task could not be completed."));
      requestAnimationFrame(focusCompleteAction);
    } finally {
      pendingRef.current = false;
      setPending(false);
      onPendingChange?.(false);
    }
  }, [
    currentTask,
    currentIndex,
    focusCompleteAction,
    focusDialogFallback,
    onComplete,
    onPendingChange,
    total,
  ]);

  useEffect(() => {
    if (!pending) return;
    const blockUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", blockUnload);
    return () => window.removeEventListener("beforeunload", blockUnload);
  }, [pending]);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        findTopmostFocusTrap() !== dialogRef.current ||
        hasIgnoredShortcutState(e) ||
        eventOriginMatches(e, EDITABLE_SELECTOR)
      ) {
        return;
      }

      switch (e.key) {
        case " ":
          // Space is the only shortcut that conflicts with native button/widget
          // activation. Interactive controls retain it, including portaled notices.
          if (eventOriginMatches(e, SPACE_NATIVE_OWNERSHIP_SELECTOR)) return;
          e.preventDefault();
          if (!pendingRef.current) void completeAndAdvance();
          break;
        case "n":
          e.preventDefault();
          if (!pendingRef.current) goNext();
          break;
        case "p":
          e.preventDefault();
          if (!pendingRef.current) goPrev();
          break;
        case "ArrowRight":
        case "ArrowDown":
          if (eventOriginMatches(e, SPACE_NATIVE_OWNERSHIP_SELECTOR)) return;
          e.preventDefault();
          if (!pendingRef.current) goNext();
          break;
        case "ArrowLeft":
        case "ArrowUp":
          if (eventOriginMatches(e, SPACE_NATIVE_OWNERSHIP_SELECTOR)) return;
          e.preventDefault();
          if (!pendingRef.current) goPrev();
          break;
        case "Escape":
          e.preventDefault();
          requestClose();
          break;
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [completeAndAdvance, goNext, goPrev, requestClose]);

  if (total === 0 || !currentTask) {
    return (
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Focus mode"
        aria-busy={pending || undefined}
        className="fixed inset-0 z-50 flex h-dvh max-h-dvh w-full max-w-[100vw] items-center justify-center overflow-x-hidden overflow-y-auto overscroll-contain bg-surface/95 px-3 py-4 backdrop-blur-sm"
      >
        <div className="my-auto min-w-0 max-w-full text-center">
          <h2 className="mb-2 break-words text-2xl font-bold text-on-surface">All done!</h2>
          <p className="mb-6 break-words text-on-surface-muted">
            No more pending tasks to focus on.
          </p>
          {pending && (
            <p
              id="focus-mode-empty-pending"
              role="status"
              className="mb-3 text-sm text-on-surface-secondary"
            >
              Saving completion. Focus Mode cannot close yet.
            </p>
          )}
          <button
            data-autofocus
            onClick={requestClose}
            disabled={pending}
            aria-describedby={pending ? "focus-mode-empty-pending" : undefined}
            className="px-6 py-2 bg-accent-action text-on-accent-action rounded-lg hover:bg-accent-action-hover transition-colors disabled:cursor-wait disabled:opacity-60"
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
      className="fixed inset-0 z-50 flex h-dvh max-h-dvh w-full max-w-[100vw] flex-col overflow-x-hidden overflow-y-auto overscroll-contain bg-surface/95 backdrop-blur-sm"
      aria-busy={pending || undefined}
    >
      {/* Header */}
      <div className="flex shrink-0 flex-wrap items-start justify-between gap-2 px-3 py-2 sm:px-6 sm:py-4">
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 sm:gap-3">
          <span className="text-sm font-medium text-on-surface-muted">Focus Mode</span>
          <span className="text-xs px-2 py-0.5 rounded-full bg-accent-action/10 text-accent-foreground font-medium">
            {progress}/{total}
          </span>
        </div>
        <button
          data-autofocus
          onClick={requestClose}
          aria-label="Exit focus mode"
          disabled={pending}
          aria-describedby={pending ? "focus-mode-pending" : undefined}
          className="shrink-0 rounded-lg p-2 text-on-surface-muted transition-colors hover:bg-surface-tertiary hover:text-on-surface disabled:cursor-wait disabled:opacity-60"
        >
          <X size={20} />
        </button>
      </div>

      {/* Progress bar */}
      <div className="h-1 shrink-0 bg-surface-tertiary">
        <div
          className="h-full bg-accent-action transition-all duration-300"
          style={{ width: `${(progress / total) * 100}%` }}
        />
      </div>

      {/* Main content */}
      <div className="flex min-w-0 flex-1 shrink-0 items-center justify-center px-3 py-4 sm:px-6 sm:py-6">
        <div className="w-full min-w-0 max-w-2xl text-center">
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

          <h1 className="mb-3 break-words text-2xl font-bold leading-tight text-on-surface [overflow-wrap:anywhere] sm:mb-4 sm:text-4xl">
            {currentTask.title}
          </h1>

          {currentTask.description && (
            <p className="mb-4 break-words whitespace-pre-wrap text-base text-on-surface-secondary [overflow-wrap:anywhere] sm:mb-6 sm:text-lg">
              {currentTask.description}
            </p>
          )}

          {/* Tags */}
          {currentTask.tags.length > 0 && (
            <div className="mb-4 flex flex-wrap justify-center gap-2 sm:mb-6">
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
            <ul
              aria-label="Sub-tasks"
              className="mx-auto mb-4 max-w-md space-y-2 text-left sm:mb-6"
            >
              {currentTask.children.map((child) => (
                <li
                  key={child.id}
                  className="flex min-w-0 items-center gap-3 rounded-lg bg-surface-secondary px-3 py-2"
                >
                  <span
                    aria-hidden="true"
                    className={`h-4 w-4 flex-shrink-0 rounded-full border-2 ${
                      child.status === "completed"
                        ? "border-success bg-success"
                        : "border-on-surface-muted"
                    }`}
                  />
                  <span
                    className={`min-w-0 break-words text-sm [overflow-wrap:anywhere] ${
                      child.status === "completed"
                        ? "line-through text-on-surface-muted"
                        : "text-on-surface"
                    }`}
                  >
                    <span className="sr-only">
                      {child.status === "completed"
                        ? "Completed sub-task:"
                        : "Pending sub-task:"}{" "}
                    </span>
                    {child.title}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Footer controls */}
      <div className="flex shrink-0 flex-col items-stretch justify-center gap-2 px-3 py-4 sm:flex-row sm:items-center sm:gap-4 sm:px-6 sm:py-6">
        <button
          onClick={goPrev}
          disabled={pending || currentIndex === 0}
          aria-label="Previous task"
          aria-describedby={pending ? "focus-mode-pending" : undefined}
          className="flex w-full items-center justify-center gap-1 rounded-lg bg-surface-tertiary px-4 py-2.5 text-sm font-medium text-on-surface-secondary transition-colors hover:text-on-surface disabled:cursor-not-allowed disabled:opacity-30 sm:w-auto"
        >
          <ChevronLeft size={16} /> Previous
        </button>

        <button
          ref={completeButtonRef}
          onClick={() => void completeAndAdvance()}
          disabled={pending}
          aria-busy={pending || undefined}
          aria-describedby={pending ? "focus-mode-pending" : undefined}
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-accent-action px-4 py-3 text-base font-medium text-on-accent-action shadow-sm transition-colors hover:bg-accent-action-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-wait disabled:opacity-60 sm:w-auto sm:px-8"
        >
          <Check size={20} /> Complete
        </button>

        <button
          onClick={goNext}
          disabled={pending || currentIndex >= total - 1}
          aria-label="Skip to next task"
          aria-describedby={pending ? "focus-mode-pending" : undefined}
          className="flex w-full items-center justify-center gap-1 rounded-lg bg-surface-tertiary px-4 py-2.5 text-sm font-medium text-on-surface-secondary transition-colors hover:text-on-surface disabled:cursor-not-allowed disabled:opacity-30 sm:w-auto"
        >
          Skip <SkipForward size={16} />
        </button>
      </div>

      {pending && (
        <p
          id="focus-mode-pending"
          role="status"
          aria-live="polite"
          className="shrink-0 px-3 pb-2 text-center text-sm font-medium text-on-surface-secondary sm:px-6"
        >
          Saving completion. Focus Mode controls are unavailable until saving finishes.
        </p>
      )}
      <TaskMutationFeedback
        message={error}
        className="shrink-0 px-3 pb-2 text-center text-sm text-error sm:px-6"
      />

      {/* Keyboard hint */}
      <div className="shrink-0 px-3 pb-4 text-center">
        <p className="break-words text-xs text-on-surface-muted">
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
