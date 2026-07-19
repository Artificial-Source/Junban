import { useState, useMemo, useCallback, useRef, useEffect } from "react";
import { Trophy, ArrowRight, CalendarCheck, PartyPopper } from "lucide-react";
import { toDateKey } from "../../utils/format-date.js";
import { useFocusTrap } from "../hooks/useFocusTrap.js";
import type { Task, UpdateTaskInput } from "../../core/types.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../task-mutations.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "./TaskMutationFeedback.js";

interface DailyReviewModalProps {
  open: boolean;
  onComplete: () => void;
  tasks: Task[];
  onUpdateTask: (id: string, updates: UpdateTaskInput) => Promise<TaskMutationOutcome<Task>>;
}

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

export function DailyReviewModal({ open, onComplete, tasks, onUpdateTask }: DailyReviewModalProps) {
  const [step, setStep] = useState(0);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useFocusTrap(dialogRef, open);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pendingRef.current) {
        e.preventDefault();
        onComplete();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, onComplete]);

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
          toDateKey(new Date(t.completedAt)) === today,
      ),
    [tasks, today],
  );

  const pendingToday = useMemo(
    () => tasks.filter((t) => t.status === "pending" && t.dueDate?.startsWith(today)),
    [tasks, today],
  );

  const tomorrowTasks = useMemo(
    () => tasks.filter((t) => t.status === "pending" && t.dueDate?.startsWith(tomorrow)),
    [tasks, tomorrow],
  );

  const tomorrowEstimate = useMemo(
    () => tomorrowTasks.reduce((sum, t) => sum + (t.estimatedMinutes ?? 0), 0),
    [tomorrowTasks],
  );

  const todayTotal = completedToday.length + pendingToday.length;
  const completionRate =
    todayTotal > 0 ? Math.round((completedToday.length / todayTotal) * 100) : 0;

  const setPendingIfMounted = useCallback((value: boolean) => {
    if (mountedRef.current) setPending(value);
  }, []);

  const setErrorIfMounted = useCallback((message: string | null) => {
    if (mountedRef.current) setError(message);
  }, []);

  const updateCarryOver = useCallback(
    async (id: string, updates: UpdateTaskInput) => {
      if (pendingRef.current) return;
      pendingRef.current = true;
      setPendingIfMounted(true);
      setErrorIfMounted(null);
      try {
        const outcome = await onUpdateTask(id, updates);
        if (!isTaskMutationApplied(outcome)) setErrorIfMounted(outcome.message);
      } catch (caught) {
        setErrorIfMounted(
          taskMutationThrownMessage(caught, "The carry-over task could not be updated."),
        );
      } finally {
        pendingRef.current = false;
        setPendingIfMounted(false);
      }
    },
    [onUpdateTask, setPendingIfMounted, setErrorIfMounted],
  );

  const handleMoveToTomorrow = useCallback(
    (id: string) => void updateCarryOver(id, { dueDate: tomorrow }),
    [updateCarryOver, tomorrow],
  );

  const handleMoveToSomeday = useCallback(
    (id: string) => void updateCarryOver(id, { isSomeday: true, dueDate: null }),
    [updateCarryOver],
  );

  if (!open) return null;

  const currentStep = STEPS[step];
  const Icon = currentStep.icon;
  const isLast = step === STEPS.length - 1;

  const renderStepContent = () => {
    switch (step) {
      case 0:
        return (
          <div className="space-y-3">
            <div className="flex items-center justify-center gap-6 py-2">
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
              <div className="space-y-1 max-h-48 overflow-auto">
                {completedToday.map((task) => (
                  <div
                    key={task.id}
                    className="flex items-center gap-2 p-2 rounded-lg bg-surface-secondary"
                  >
                    <span className="text-accent-foreground">✓</span>
                    <span className="text-sm text-on-surface truncate">{task.title}</span>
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
          <div className="space-y-2 max-h-64 overflow-auto">
            {pendingToday.length === 0 ? (
              <p className="text-sm text-on-surface-muted text-center py-4">
                All tasks completed! Nothing to carry over.
              </p>
            ) : (
              pendingToday.map((task) => (
                <div
                  key={task.id}
                  className="flex items-center justify-between gap-2 p-2 rounded-lg bg-surface-secondary"
                >
                  <span className="text-sm text-on-surface flex-1 truncate">{task.title}</span>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <button
                      onClick={() => handleMoveToTomorrow(task.id)}
                      disabled={pending}
                      className="px-2 py-1 text-xs font-medium rounded bg-accent-action/10 text-accent-foreground hover:bg-accent-action/20 transition-colors"
                    >
                      Move to Tomorrow
                    </button>
                    <button
                      onClick={() => handleMoveToSomeday(task.id)}
                      disabled={pending}
                      className="px-2 py-1 text-xs rounded text-on-surface-muted hover:bg-surface-tertiary transition-colors"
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
              <div className="space-y-1 max-h-40 overflow-auto">
                {tomorrowTasks.map((task) => (
                  <div
                    key={task.id}
                    className="flex items-center gap-2 p-2 rounded-lg bg-surface-secondary"
                  >
                    <span className="text-sm text-on-surface truncate">{task.title}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      }

      case 3:
        return (
          <div className="text-center py-4">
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

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === overlayRef.current && !pendingRef.current) onComplete();
      }}
      data-testid="daily-review-backdrop"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="daily-review-title"
        aria-busy={pending || undefined}
        className="w-full max-w-lg mx-4 bg-surface rounded-xl shadow-2xl border border-border animate-scale-fade-in p-6"
      >
        {/* Progress dots */}
        <div className="flex justify-center gap-2 mb-6">
          {STEPS.map((_, i) => (
            <div
              key={i}
              className={`h-1.5 rounded-full transition-all ${
                i === step ? "w-6 bg-accent-action" : "w-1.5 bg-surface-tertiary"
              }`}
            />
          ))}
        </div>

        {/* Icon + title */}
        <div className="flex justify-center mb-3">
          <div className="w-12 h-12 rounded-xl bg-accent-action/10 flex items-center justify-center">
            <Icon size={24} className="text-accent-foreground" />
          </div>
        </div>
        <h2
          id="daily-review-title"
          className="text-lg font-semibold text-on-surface text-center mb-4"
        >
          {currentStep.title}
        </h2>

        {/* Step content */}
        {renderStepContent()}

        <TaskMutationFeedback message={error} className="mt-4 text-sm text-error" />

        {pending && (
          <span role="status" aria-live="polite" className="sr-only">
            Saving daily review changes…
          </span>
        )}

        {/* Actions */}
        <div className="flex justify-between mt-6">
          {step > 0 ? (
            <button
              onClick={() => setStep((s) => s - 1)}
              disabled={pending}
              className="px-4 py-2 text-sm text-on-surface-muted hover:text-on-surface transition-colors"
            >
              Back
            </button>
          ) : (
            <button
              onClick={onComplete}
              disabled={pending}
              className="px-4 py-2 text-sm text-on-surface-muted hover:text-on-surface transition-colors"
            >
              Skip
            </button>
          )}
          <button
            data-autofocus
            onClick={isLast ? onComplete : () => setStep((s) => s + 1)}
            disabled={pending}
            className="px-5 py-2 text-sm font-medium bg-accent-action text-on-accent-action rounded-lg hover:bg-accent-action-hover transition-colors"
          >
            {isLast ? "End My Day" : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
}
