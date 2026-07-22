import { useState, useMemo, useCallback, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { Trophy, ArrowRight, CalendarCheck, PartyPopper } from "lucide-react";
import { calendarDayKey } from "../../utils/calendar-day.js";
import { toDateKey } from "../../utils/format-date.js";
import { findTopmostFocusTrap } from "../context/RecoveryNoticeContext.js";
import { useBeforeUnloadGuard } from "../hooks/useBeforeUnloadGuard.js";
import { useFocusTrap } from "../hooks/useFocusTrap.js";
import type { RegisterNavigationBlocker } from "../hooks/useRouting.js";
import type { Task, UpdateTaskInput } from "../../core/types.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../task-mutations.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "./TaskMutationFeedback.js";

interface DailyReviewModalProps {
  open: boolean;
  onComplete: () => void;
  tasks: Task[];
  onUpdateTask: (id: string, updates: UpdateTaskInput) => Promise<TaskMutationOutcome<Task>>;
  registerNavigationBlocker?: RegisterNavigationBlocker;
}

const PENDING_DISMISS_MESSAGE =
  "Save in progress. Wait for it to finish before closing the daily review.";

const STEPS = [
  { icon: Trophy, title: "Today's Wins" },
  { icon: ArrowRight, title: "Carried Over" },
  { icon: CalendarCheck, title: "Tomorrow Preview" },
  { icon: PartyPopper, title: "Done!" },
];

function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

export function DailyReviewModal({
  open,
  onComplete,
  tasks,
  onUpdateTask,
  registerNavigationBlocker,
}: DailyReviewModalProps) {
  const [step, setStep] = useState(0);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [retainedOpen, setRetainedOpen] = useState(open);
  const openRef = useRef(open);
  const closeRequestedRef = useRef(false);
  const retryActionRef = useRef<HTMLButtonElement | null>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  openRef.current = open;
  const visible = open || retainedOpen;

  useEffect(() => {
    if (open) {
      closeRequestedRef.current = false;
      setRetainedOpen(true);
      return;
    }
    if (pendingRef.current) {
      closeRequestedRef.current = true;
      setRetainedOpen(true);
      setError(PENDING_DISMISS_MESSAGE);
      return;
    }
    setRetainedOpen(false);
  }, [open]);

  useFocusTrap(dialogRef, visible);
  useBeforeUnloadGuard(pending);

  const focusRetryAction = useCallback(() => {
    requestAnimationFrame(() => {
      const dialog = dialogRef.current;
      const action = retryActionRef.current;
      if (dialog && findTopmostFocusTrap() === dialog && action?.isConnected) {
        action.focus({ preventScroll: true });
      }
    });
  }, []);

  const requestDismiss = useCallback(() => {
    const dialog = dialogRef.current;
    if (!dialog || findTopmostFocusTrap() !== dialog) return;
    if (pendingRef.current) {
      setError(PENDING_DISMISS_MESSAGE);
      return;
    }
    if (!openRef.current) setRetainedOpen(false);
    onComplete();
  }, [onComplete]);

  const routeNavigationIsBlocked = useCallback(() => {
    if (!pendingRef.current) return false;
    setError(PENDING_DISMISS_MESSAGE);
    return true;
  }, []);

  useEffect(() => {
    if (!registerNavigationBlocker) return;
    return registerNavigationBlocker(routeNavigationIsBlocked);
  }, [registerNavigationBlocker, routeNavigationIsBlocked]);

  useEffect(() => {
    if (!visible) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || findTopmostFocusTrap() !== dialogRef.current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      requestDismiss();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [requestDismiss, visible]);

  const today = toDateKey(new Date());

  const tomorrow = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return toDateKey(d);
  }, []);

  const completedToday = useMemo(
    () =>
      tasks.filter(
        (t) =>
          t.status === "completed" &&
          t.completedAt != null &&
          calendarDayKey(t.completedAt) === today,
      ),
    [tasks, today],
  );

  const pendingToday = useMemo(
    () =>
      tasks.filter(
        (t) => t.status === "pending" && t.dueDate && calendarDayKey(t.dueDate) === today,
      ),
    [tasks, today],
  );

  const tomorrowTasks = useMemo(
    () =>
      tasks.filter(
        (t) => t.status === "pending" && t.dueDate && calendarDayKey(t.dueDate) === tomorrow,
      ),
    [tasks, tomorrow],
  );

  const tomorrowEstimate = useMemo(
    () => tomorrowTasks.reduce((sum, t) => sum + (t.estimatedMinutes ?? 0), 0),
    [tomorrowTasks],
  );

  const todayTotal = completedToday.length + pendingToday.length;
  const completionRate =
    todayTotal > 0 ? Math.round((completedToday.length / todayTotal) * 100) : 0;

  const updateCarryOver = useCallback(
    async (id: string, updates: UpdateTaskInput, action: HTMLButtonElement) => {
      if (pendingRef.current) return;
      retryActionRef.current = action;
      pendingRef.current = true;
      setPending(true);
      setError(null);
      let applied = false;
      try {
        const outcome = await onUpdateTask(id, updates);
        if (!isTaskMutationApplied(outcome)) {
          setError(outcome.message);
          focusRetryAction();
        } else {
          applied = true;
        }
      } catch (caught) {
        setError(taskMutationThrownMessage(caught, "The carry-over task could not be updated."));
        focusRetryAction();
      } finally {
        pendingRef.current = false;
        setPending(false);
        if (applied && !openRef.current && closeRequestedRef.current) setRetainedOpen(false);
      }
    },
    [focusRetryAction, onUpdateTask],
  );

  const handleMoveToTomorrow = useCallback(
    (id: string, action: HTMLButtonElement) =>
      void updateCarryOver(id, { dueDate: tomorrow }, action),
    [updateCarryOver, tomorrow],
  );

  const handleMoveToSomeday = useCallback(
    (id: string, action: HTMLButtonElement) =>
      void updateCarryOver(id, { isSomeday: true, dueDate: null }, action),
    [updateCarryOver],
  );

  if (!visible) return null;

  const currentStep = STEPS[step];
  const Icon = currentStep.icon;
  const isLast = step === STEPS.length - 1;

  const renderStepContent = () => {
    switch (step) {
      case 0:
        return (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 py-2">
              <div className="text-center">
                <p className="text-3xl font-bold text-accent-foreground">{completedToday.length}</p>
                <p className="text-xs text-on-surface-muted">completed</p>
              </div>
              {todayTotal > 0 && (
                <div className="text-center">
                  <p className="text-3xl font-bold text-on-surface">{completionRate}%</p>
                  <p className="text-xs text-on-surface-muted">completion rate</p>
                </div>
              )}
            </div>
            {completedToday.length > 0 && (
              <div className="max-h-[min(12rem,40dvh)] space-y-1 overflow-y-auto overscroll-contain">
                {completedToday.map((task) => (
                  <div
                    key={task.id}
                    className="flex items-center gap-2 p-2 rounded-lg bg-surface-secondary"
                  >
                    <span className="text-accent-foreground" aria-hidden="true">
                      ✓
                    </span>
                    <span className="min-w-0 break-words text-sm text-on-surface [overflow-wrap:anywhere]">
                      {task.title}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {completedToday.length === 0 && (
              <p className="text-sm text-on-surface-muted text-center py-2">
                No tasks completed today yet.
              </p>
            )}
          </div>
        );

      case 1:
        return (
          <div className="max-h-[min(16rem,40dvh)] space-y-2 overflow-y-auto overscroll-contain">
            {pendingToday.length === 0 ? (
              <p className="text-sm text-on-surface-muted text-center py-4">
                All tasks completed! Nothing to carry over.
              </p>
            ) : (
              pendingToday.map((task) => (
                <div
                  key={task.id}
                  className="flex flex-col items-stretch gap-2 rounded-lg bg-surface-secondary p-2 sm:flex-row sm:items-center sm:justify-between"
                >
                  <span className="min-w-0 flex-1 break-words text-sm text-on-surface [overflow-wrap:anywhere]">
                    {task.title}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0 sm:justify-end">
                    <button
                      type="button"
                      onClick={(event) => handleMoveToTomorrow(task.id, event.currentTarget)}
                      disabled={pending}
                      className="min-h-6 break-words rounded bg-accent-action/10 px-2 py-1 text-xs font-medium text-accent-foreground transition-colors hover:bg-accent-action/20 [overflow-wrap:anywhere] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                    >
                      Move to Tomorrow
                    </button>
                    <button
                      type="button"
                      onClick={(event) => handleMoveToSomeday(task.id, event.currentTarget)}
                      disabled={pending}
                      className="min-h-6 rounded px-2 py-1 text-xs text-on-surface-muted transition-colors hover:bg-surface-tertiary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                    >
                      Someday
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        );

      case 2: {
        const heavy = tomorrowTasks.length > 8 || tomorrowEstimate > 480;
        return (
          <div className="space-y-3">
            <div className="text-center py-2">
              <p className="text-2xl font-bold text-on-surface">{tomorrowTasks.length}</p>
              <p className="text-xs text-on-surface-muted">
                {tomorrowTasks.length === 1 ? "task" : "tasks"} tomorrow
              </p>
              {tomorrowEstimate > 0 && (
                <p className="text-sm text-on-surface-muted mt-1">
                  {formatDuration(tomorrowEstimate)} estimated
                </p>
              )}
            </div>
            <div
              className={`text-center text-sm font-medium ${heavy ? "text-warning" : "text-accent-foreground"}`}
            >
              {heavy ? "Heavy day ahead — consider trimming" : "Looks manageable"}
            </div>
            {tomorrowTasks.length > 0 && (
              <div className="max-h-[min(10rem,40dvh)] space-y-1 overflow-y-auto overscroll-contain">
                {tomorrowTasks.map((task) => (
                  <div
                    key={task.id}
                    className="flex items-center gap-2 p-2 rounded-lg bg-surface-secondary"
                  >
                    <span className="break-words text-sm text-on-surface [overflow-wrap:anywhere]">
                      {task.title}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      }

      case 3:
        return (
          <div className="break-words py-4 text-center [overflow-wrap:anywhere]">
            {completedToday.length > 0 && (
              <p className="text-lg font-semibold text-on-surface mb-2">Great work today!</p>
            )}
            <p className="text-sm text-on-surface-muted">
              {completedToday.length} {completedToday.length === 1 ? "task" : "tasks"} completed
              {todayTotal > 0 ? ` (${completionRate}% completion rate)` : ""}
            </p>
            <p className="text-sm text-on-surface-muted mt-3">
              Rest up and come back strong tomorrow.
            </p>
          </div>
        );

      default:
        return null;
    }
  };

  // Escape ViewRenderer's animated stacking context while leaving z-50 nested modals topmost.
  return createPortal(
    <div
      ref={overlayRef}
      className="fixed inset-0 z-40 flex items-center justify-center overflow-y-auto overscroll-contain bg-black/40 p-2 backdrop-blur-sm sm:p-4"
      onClick={(event) => {
        if (event.target === overlayRef.current) requestDismiss();
      }}
      data-testid="daily-review-backdrop"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="daily-review-title"
        aria-busy={pending || undefined}
        className="max-h-[calc(100dvh-1rem)] w-full max-w-lg overflow-y-auto overscroll-contain rounded-xl border border-border bg-surface p-3 shadow-2xl animate-scale-fade-in sm:p-6"
      >
        {/* Progress dots */}
        <div aria-hidden="true" className="mb-3 flex justify-center gap-2 sm:mb-6">
          {STEPS.map((_, index) => (
            <span
              key={index}
              className={`h-1.5 rounded-full transition-[width,background-color] ${
                index === step ? "w-6 bg-accent-action" : "w-1.5 bg-surface-tertiary"
              }`}
            />
          ))}
        </div>

        {/* Icon + title */}
        <div className="mb-3 flex justify-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-accent-action/10">
            <Icon aria-hidden="true" size={24} className="text-accent-foreground" />
          </div>
        </div>
        <h2
          id="daily-review-title"
          className="mb-4 break-words text-center text-lg font-semibold text-on-surface text-balance [overflow-wrap:anywhere]"
        >
          {currentStep.title}
        </h2>

        {/* Step content */}
        {renderStepContent()}

        <TaskMutationFeedback
          message={error}
          className="mt-4 break-words text-sm text-error [overflow-wrap:anywhere]"
        />

        {pending && (
          <span role="status" aria-live="polite" className="sr-only">
            Saving daily review changes…
          </span>
        )}

        {/* Actions */}
        <div className="mt-4 flex flex-wrap justify-between gap-2 sm:mt-6">
          {step > 0 ? (
            <button
              type="button"
              onClick={() => setStep((current) => current - 1)}
              disabled={pending}
              className="min-h-[44px] rounded px-4 py-2 text-sm text-on-surface-muted transition-colors hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            >
              Back
            </button>
          ) : (
            <button
              type="button"
              onClick={requestDismiss}
              disabled={pending}
              className="min-h-[44px] rounded px-4 py-2 text-sm text-on-surface-muted transition-colors hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            >
              Skip
            </button>
          )}
          <button
            type="button"
            data-autofocus
            onClick={isLast ? requestDismiss : () => setStep((current) => current + 1)}
            disabled={pending}
            className="min-h-[44px] rounded-lg bg-accent-action px-5 py-2 text-sm font-medium text-on-accent-action transition-colors hover:bg-accent-action-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            {isLast ? "End My Day" : "Next"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
