import { useState, useMemo, useCallback, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, ListChecks, Clock, Rocket } from "lucide-react";
import { calendarDayKey } from "../../utils/calendar-day.js";
import { toDateKey } from "../../utils/format-date.js";
import { useGeneralSettings } from "../context/SettingsContext.js";
import { findTopmostFocusTrap } from "../context/RecoveryNoticeContext.js";
import { useBeforeUnloadGuard } from "../hooks/useBeforeUnloadGuard.js";
import { useFocusTrap } from "../hooks/useFocusTrap.js";
import type { RegisterNavigationBlocker } from "../hooks/useRouting.js";
import type { Task, Project, UpdateTaskInput } from "../../core/types.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../task-mutations.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "./TaskMutationFeedback.js";

interface DailyPlanningModalProps {
  open: boolean;
  onComplete: () => void;
  tasks: Task[];
  projects: Project[];
  onUpdateTask: (id: string, updates: UpdateTaskInput) => Promise<TaskMutationOutcome<Task>>;
  registerNavigationBlocker?: RegisterNavigationBlocker;
}

const PENDING_DISMISS_MESSAGE =
  "Save in progress. Wait for it to finish before closing the daily plan.";

const STEPS = [
  { icon: AlertTriangle, title: "Review Overdue" },
  { icon: ListChecks, title: "Today's Focus" },
  { icon: Clock, title: "Time Budget" },
  { icon: Rocket, title: "Ready!" },
];

function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

export function DailyPlanningModal({
  open,
  onComplete,
  tasks,
  projects,
  onUpdateTask,
  registerNavigationBlocker,
}: DailyPlanningModalProps) {
  const { settings } = useGeneralSettings();
  const [step, setStep] = useState(0);
  const [excludedIds, setExcludedIds] = useState<Set<string>>(new Set());
  const [estimates, setEstimates] = useState<Map<string, number>>(new Map());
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

  const overdueTasks = useMemo(
    () =>
      tasks.filter((t) => {
        const dueDay = t.dueDate ? calendarDayKey(t.dueDate) : null;
        return t.status === "pending" && dueDay !== null && dueDay < today;
      }),
    [tasks, today],
  );

  const todayTasks = useMemo(
    () =>
      tasks.filter(
        (t) => t.status === "pending" && t.dueDate && calendarDayKey(t.dueDate) === today,
      ),
    [tasks, today],
  );

  const selectedTodayTasks = useMemo(
    () => todayTasks.filter((t) => !excludedIds.has(t.id)),
    [todayTasks, excludedIds],
  );

  const capacityMinutes = parseInt(settings.daily_capacity_minutes, 10) || 480;

  const totalPlanned = useMemo(() => {
    return selectedTodayTasks.reduce(
      (sum, t) => sum + (estimates.get(t.id) ?? t.estimatedMinutes ?? 0),
      0,
    );
  }, [selectedTodayTasks, estimates]);

  const projectMap = useMemo(() => {
    const map = new Map<string, Project>();
    for (const p of projects) map.set(p.id, p);
    return map;
  }, [projects]);

  const handleReschedule = useCallback(
    async (id: string, action: HTMLButtonElement) => {
      if (pendingRef.current) return;
      retryActionRef.current = action;
      pendingRef.current = true;
      setPending(true);
      setError(null);
      let applied = false;
      try {
        const outcome = await onUpdateTask(id, { dueDate: today });
        if (!isTaskMutationApplied(outcome)) {
          setError(outcome.message);
          focusRetryAction();
        } else {
          applied = true;
        }
      } catch (caught) {
        setError(taskMutationThrownMessage(caught, "The task could not be rescheduled."));
        focusRetryAction();
      } finally {
        pendingRef.current = false;
        setPending(false);
        if (applied && !openRef.current && closeRequestedRef.current) setRetainedOpen(false);
      }
    },
    [focusRetryAction, onUpdateTask, today],
  );

  const handleToggleExclude = useCallback((id: string) => {
    setExcludedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleEstimateChange = useCallback((id: string, value: number) => {
    setEstimates((prev) => {
      const next = new Map(prev);
      next.set(id, value);
      return next;
    });
  }, []);

  const handleFinish = useCallback(
    async (action: HTMLButtonElement) => {
      if (pendingRef.current) return;
      retryActionRef.current = action;
      pendingRef.current = true;
      setPending(true);
      setError(null);
      let applied = false;
      try {
        // Apply updated estimates in order and stop at the first rejected mutation.
        for (const [id, mins] of estimates) {
          const task = todayTasks.find((candidate) => candidate.id === id);
          if (task && mins !== (task.estimatedMinutes ?? 0)) {
            const outcome = await onUpdateTask(id, { estimatedMinutes: mins });
            if (!isTaskMutationApplied(outcome)) {
              setError(outcome.message);
              focusRetryAction();
              return;
            }
          }
        }
        applied = true;
      } catch (caught) {
        setError(taskMutationThrownMessage(caught, "The daily plan could not be saved."));
        focusRetryAction();
      } finally {
        pendingRef.current = false;
        setPending(false);
        if (applied && !openRef.current && closeRequestedRef.current) setRetainedOpen(false);
      }
      if (applied) onComplete();
    },
    [estimates, focusRetryAction, onComplete, onUpdateTask, todayTasks],
  );

  if (!visible) return null;

  const currentStep = STEPS[step];
  const Icon = currentStep.icon;
  const isLast = step === STEPS.length - 1;

  const renderStepContent = () => {
    switch (step) {
      case 0:
        return (
          <div className="max-h-[min(16rem,40dvh)] space-y-2 overflow-y-auto overscroll-contain">
            {overdueTasks.length === 0 ? (
              <p className="text-sm text-on-surface-muted text-center py-4">
                No overdue tasks. You're all caught up!
              </p>
            ) : (
              overdueTasks.map((task) => (
                <div
                  key={task.id}
                  className="flex flex-col items-stretch gap-2 rounded-lg bg-surface-secondary p-2 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm text-on-surface [overflow-wrap:anywhere]">
                      {task.title}
                    </p>
                    {task.projectId && (
                      <p className="break-words text-xs text-on-surface-muted [overflow-wrap:anywhere]">
                        {projectMap.get(task.projectId)?.name}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0 sm:justify-end">
                    <button
                      type="button"
                      onClick={(event) => void handleReschedule(task.id, event.currentTarget)}
                      disabled={pending}
                      className="min-h-6 break-words rounded bg-accent-action/10 px-2 py-1 text-xs font-medium text-accent-foreground transition-colors hover:bg-accent-action/20 [overflow-wrap:anywhere] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                    >
                      Reschedule to today
                    </button>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => {
                        /* Skip = do nothing, leave as-is */
                      }}
                      className="min-h-6 rounded px-2 py-1 text-xs text-on-surface-muted transition-colors hover:bg-surface-tertiary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                    >
                      Skip
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        );

      case 1:
        return (
          <div className="max-h-[min(16rem,40dvh)] space-y-2 overflow-y-auto overscroll-contain">
            {todayTasks.length === 0 ? (
              <p className="text-sm text-on-surface-muted text-center py-4">
                No tasks scheduled for today yet.
              </p>
            ) : (
              todayTasks.map((task) => {
                const excluded = excludedIds.has(task.id);
                return (
                  <label
                    key={task.id}
                    className={`flex cursor-pointer items-center gap-3 rounded-lg p-2 transition-colors ${
                      excluded ? "bg-surface-secondary/50 opacity-60" : "bg-surface-secondary"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={!excluded}
                      disabled={pending}
                      onChange={() => handleToggleExclude(task.id)}
                      className="rounded border-border text-accent-foreground focus:ring-focus"
                    />
                    <span className="min-w-0 flex-1 break-words text-sm text-on-surface [overflow-wrap:anywhere]">
                      {task.title}
                    </span>
                  </label>
                );
              })
            )}
          </div>
        );

      case 2: {
        const over = totalPlanned > capacityMinutes;
        return (
          <div className="space-y-4">
            <div className="flex items-center justify-between text-sm">
              <span className="text-on-surface-muted">Total planned</span>
              <span
                className={over ? "text-error font-medium" : "text-accent-foreground font-medium"}
              >
                {formatDuration(totalPlanned)} / {formatDuration(capacityMinutes)}
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-surface-tertiary">
              <div
                className={`h-full rounded-full transition-[width,background-color] ${over ? "bg-error" : "bg-accent-action"}`}
                style={{ width: `${Math.min((totalPlanned / capacityMinutes) * 100, 100)}%` }}
              />
            </div>
            <div className="max-h-[min(12rem,40dvh)] space-y-2 overflow-y-auto overscroll-contain">
              {selectedTodayTasks.map((task) => (
                <div
                  key={task.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface-secondary p-2"
                >
                  <span className="min-w-0 flex-1 break-words text-sm text-on-surface [overflow-wrap:anywhere]">
                    {task.title}
                  </span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <input
                      type="number"
                      inputMode="numeric"
                      min={0}
                      name={`estimated-minutes-${task.id}`}
                      autoComplete="off"
                      aria-label={`Estimated minutes for ${task.title}`}
                      disabled={pending}
                      value={estimates.get(task.id) ?? task.estimatedMinutes ?? 0}
                      onChange={(e) =>
                        handleEstimateChange(
                          task.id,
                          Math.max(0, parseInt(e.target.value, 10) || 0),
                        )
                      }
                      className="w-16 text-xs text-center rounded border border-border bg-surface px-1 py-1 focus:outline-none focus:ring-1 focus:ring-focus"
                    />
                    <span className="text-xs text-on-surface-muted">min</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      }

      case 3:
        return (
          <div className="break-words py-4 text-center [overflow-wrap:anywhere]">
            <p className="text-lg font-semibold text-on-surface">
              {selectedTodayTasks.length} {selectedTodayTasks.length === 1 ? "task" : "tasks"}
            </p>
            {totalPlanned > 0 && (
              <p className="text-sm text-on-surface-muted mt-1">
                ~{formatDuration(totalPlanned)} estimated
              </p>
            )}
            <p className="text-sm text-on-surface-muted mt-3">Let's make today count.</p>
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
      data-testid="daily-planning-backdrop"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="daily-planning-title"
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
          id="daily-planning-title"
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
            Saving daily plan changes…
          </span>
        )}

        {/* Actions */}
        <div className="mt-4 flex flex-wrap justify-between gap-2 sm:mt-6">
          {step > 0 ? (
            <button
              type="button"
              onClick={() => setStep((current) => current - 1)}
              disabled={pending}
              className="min-h-[44px] rounded px-4 py-2.5 text-sm text-on-surface-muted transition-colors hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            >
              Back
            </button>
          ) : (
            <button
              type="button"
              onClick={requestDismiss}
              disabled={pending}
              className="min-h-[44px] rounded px-4 py-2.5 text-sm text-on-surface-muted transition-colors hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            >
              Skip
            </button>
          )}
          <button
            type="button"
            data-autofocus
            onClick={(event) => {
              if (isLast) void handleFinish(event.currentTarget);
              else setStep((current) => current + 1);
            }}
            disabled={pending}
            className="min-h-[44px] rounded-lg bg-accent-action px-5 py-2.5 text-sm font-medium text-on-accent-action transition-colors hover:bg-accent-action-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            {isLast ? "Start My Day" : "Next"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
