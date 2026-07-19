import { useState, useMemo, useCallback, useRef, useEffect } from "react";
import { AlertTriangle, ListChecks, Clock, Rocket } from "lucide-react";
import { toDateKey } from "../../utils/format-date.js";
import { useGeneralSettings } from "../context/SettingsContext.js";
import { useFocusTrap } from "../hooks/useFocusTrap.js";
import type { Task, Project, UpdateTaskInput } from "../../core/types.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../task-mutations.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "./TaskMutationFeedback.js";

interface DailyPlanningModalProps {
  open: boolean;
  onComplete: () => void;
  tasks: Task[];
  projects: Project[];
  onUpdateTask: (id: string, updates: UpdateTaskInput) => Promise<TaskMutationOutcome<Task>>;
}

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
}: DailyPlanningModalProps) {
  const { settings } = useGeneralSettings();
  const [step, setStep] = useState(0);
  const [excludedIds, setExcludedIds] = useState<Set<string>>(new Set());
  const [estimates, setEstimates] = useState<Map<string, number>>(new Map());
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

  const overdueTasks = useMemo(
    () =>
      tasks.filter((t) => t.status === "pending" && t.dueDate && t.dueDate.split("T")[0] < today),
    [tasks, today],
  );

  const todayTasks = useMemo(
    () => tasks.filter((t) => t.status === "pending" && t.dueDate?.startsWith(today)),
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

  const setPendingIfMounted = useCallback((value: boolean) => {
    if (mountedRef.current) setPending(value);
  }, []);

  const setErrorIfMounted = useCallback((message: string | null) => {
    if (mountedRef.current) setError(message);
  }, []);

  const handleReschedule = useCallback(
    async (id: string) => {
      if (pendingRef.current) return;
      pendingRef.current = true;
      setPendingIfMounted(true);
      setErrorIfMounted(null);
      try {
        const outcome = await onUpdateTask(id, { dueDate: today });
        if (!isTaskMutationApplied(outcome)) setErrorIfMounted(outcome.message);
      } catch (caught) {
        setErrorIfMounted(taskMutationThrownMessage(caught, "The task could not be rescheduled."));
      } finally {
        pendingRef.current = false;
        setPendingIfMounted(false);
      }
    },
    [onUpdateTask, today, setPendingIfMounted, setErrorIfMounted],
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

  const handleFinish = useCallback(async () => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPendingIfMounted(true);
    setErrorIfMounted(null);
    try {
      // Apply updated estimates in order and stop at the first rejected mutation.
      for (const [id, mins] of estimates) {
        const task = todayTasks.find((candidate) => candidate.id === id);
        if (task && mins !== (task.estimatedMinutes ?? 0)) {
          const outcome = await onUpdateTask(id, { estimatedMinutes: mins });
          if (!isTaskMutationApplied(outcome)) {
            setErrorIfMounted(outcome.message);
            return;
          }
        }
      }
      onComplete();
    } catch (caught) {
      setErrorIfMounted(taskMutationThrownMessage(caught, "The daily plan could not be saved."));
    } finally {
      pendingRef.current = false;
      setPendingIfMounted(false);
    }
  }, [estimates, todayTasks, onUpdateTask, onComplete, setPendingIfMounted, setErrorIfMounted]);

  if (!open) return null;

  const currentStep = STEPS[step];
  const Icon = currentStep.icon;
  const isLast = step === STEPS.length - 1;

  const renderStepContent = () => {
    switch (step) {
      case 0:
        return (
          <div className="space-y-2 max-h-48 sm:max-h-64 overflow-auto">
            {overdueTasks.length === 0 ? (
              <p className="text-sm text-on-surface-muted text-center py-4">
                No overdue tasks. You're all caught up!
              </p>
            ) : (
              overdueTasks.map((task) => (
                <div
                  key={task.id}
                  className="flex items-center justify-between gap-2 p-2 rounded-lg bg-surface-secondary"
                >
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-on-surface truncate">{task.title}</p>
                    {task.projectId && (
                      <p className="text-xs text-on-surface-muted">
                        {projectMap.get(task.projectId)?.name}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <button
                      onClick={() => void handleReschedule(task.id)}
                      disabled={pending}
                      className="px-2 py-1 text-xs font-medium rounded bg-accent-action/10 text-accent-foreground hover:bg-accent-action/20 transition-colors"
                    >
                      Reschedule to today
                    </button>
                    <button
                      onClick={() => {
                        /* Skip = do nothing, leave as-is */
                      }}
                      className="px-2 py-1 text-xs rounded text-on-surface-muted hover:bg-surface-tertiary transition-colors"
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
          <div className="space-y-2 max-h-48 sm:max-h-64 overflow-auto">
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
                    className={`flex items-center gap-3 p-2 rounded-lg cursor-pointer transition-colors ${
                      excluded ? "bg-surface-secondary/50 opacity-60" : "bg-surface-secondary"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={!excluded}
                      onChange={() => handleToggleExclude(task.id)}
                      className="rounded border-border text-accent-foreground focus:ring-focus"
                    />
                    <span className="text-sm text-on-surface flex-1 truncate">{task.title}</span>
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
            <div className="h-2 rounded-full bg-surface-tertiary overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${over ? "bg-error" : "bg-accent-action"}`}
                style={{ width: `${Math.min((totalPlanned / capacityMinutes) * 100, 100)}%` }}
              />
            </div>
            <div className="space-y-2 max-h-48 overflow-auto">
              {selectedTodayTasks.map((task) => (
                <div
                  key={task.id}
                  className="flex items-center justify-between gap-2 p-2 rounded-lg bg-surface-secondary"
                >
                  <span className="text-sm text-on-surface flex-1 truncate">{task.title}</span>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <input
                      type="number"
                      min={0}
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
          <div className="text-center py-4">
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

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === overlayRef.current && !pendingRef.current) onComplete();
      }}
      data-testid="daily-planning-backdrop"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="daily-planning-title"
        aria-busy={pending || undefined}
        className="w-full max-w-full sm:max-w-lg mx-3 sm:mx-4 bg-surface rounded-xl shadow-2xl border border-border animate-scale-fade-in p-4 sm:p-6"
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
          id="daily-planning-title"
          className="text-lg font-semibold text-on-surface text-center mb-4"
        >
          {currentStep.title}
        </h2>

        {/* Step content */}
        {renderStepContent()}

        <TaskMutationFeedback message={error} className="mt-4 text-sm text-error" />

        {pending && (
          <span role="status" aria-live="polite" className="sr-only">
            Saving daily plan changes…
          </span>
        )}

        {/* Actions */}
        <div className="flex justify-between mt-6">
          {step > 0 ? (
            <button
              onClick={() => setStep((s) => s - 1)}
              disabled={pending}
              className="px-4 py-2.5 text-sm text-on-surface-muted hover:text-on-surface transition-colors min-h-[44px]"
            >
              Back
            </button>
          ) : (
            <button
              onClick={onComplete}
              disabled={pending}
              className="px-4 py-2.5 text-sm text-on-surface-muted hover:text-on-surface transition-colors min-h-[44px]"
            >
              Skip
            </button>
          )}
          <button
            data-autofocus
            onClick={isLast ? () => void handleFinish() : () => setStep((s) => s + 1)}
            disabled={pending}
            className="px-5 py-2.5 text-sm font-medium bg-accent-action text-on-accent-action rounded-lg hover:bg-accent-action-hover transition-colors min-h-[44px]"
          >
            {isLast ? "Start My Day" : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
}
