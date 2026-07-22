import { useState, useRef, useCallback } from "react";
import { Calendar, AlertTriangle, X } from "lucide-react";
import type { Task, UpdateTaskInput } from "../../../core/types.js";
import { DatePicker } from "../DatePicker.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "../TaskMutationFeedback.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../../task-mutations.js";
import { calendarDayKey, currentCalendarDayKey } from "../../../utils/calendar-day.js";
import { formatDate } from "../../../utils/dates.js";

interface DateFieldsProps {
  task: Task;
  onUpdate: (id: string, input: UpdateTaskInput) => Promise<TaskMutationOutcome<Task>>;
  showDeadline: boolean;
}

export function DateFields({ task, onUpdate, showDeadline }: DateFieldsProps) {
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showDeadlinePicker, setShowDeadlinePicker] = useState(false);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const dueDateBtnRef = useRef<HTMLButtonElement>(null);
  const deadlineBtnRef = useRef<HTMLButtonElement>(null);
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const deadlineDay = task.deadline ? calendarDayKey(task.deadline) : null;

  const handleDueDateChange = useCallback(
    async (date: string | null) => {
      if (!date) return onUpdate(task.id, { dueDate: null, dueTime: false });
      return onUpdate(task.id, { dueDate: new Date(date).toISOString(), dueTime: false });
    },
    [task.id, onUpdate],
  );

  const handleDeadlineChange = useCallback(
    async (date: string | null) =>
      onUpdate(task.id, { deadline: date ? new Date(date).toISOString() : null }),
    [task.id, onUpdate],
  );

  const clearValue = async (
    update: () => Promise<TaskMutationOutcome<Task>>,
    focusTarget: HTMLElement | null,
  ) => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    try {
      const outcome = await update();
      if (!isTaskMutationApplied(outcome)) {
        setError(outcome.message);
        requestAnimationFrame(() => focusTarget?.focus({ preventScroll: true }));
      }
    } catch (caught) {
      setError(taskMutationThrownMessage(caught, "The date could not be updated."));
      requestAnimationFrame(() => focusTarget?.focus({ preventScroll: true }));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  return (
    <div className="space-y-4" aria-busy={pending || undefined}>
      {/* Due Date */}
      <div className="relative">
        <label className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-on-surface-muted">
          <Calendar size={12} /> Date
        </label>
        <button
          ref={dueDateBtnRef}
          onClick={(event) => {
            setPortalTarget(
              event.currentTarget.closest<HTMLElement>('[role="dialog"][aria-modal="true"]'),
            );
            setShowDatePicker((prev) => !prev);
          }}
          className="w-full rounded-xl px-2 py-2 text-left text-sm text-on-surface transition-colors hover:bg-surface-tertiary"
        >
          {task.dueDate ? (
            formatDate(task.dueDate)
          ) : (
            <span className="text-on-surface-muted">No date</span>
          )}
        </button>
        {task.dueDate && (
          <button
            onClick={(event) =>
              void clearValue(() => handleDueDateChange(null), event.currentTarget)
            }
            disabled={pending}
            className="absolute top-0 right-0 text-on-surface-muted hover:text-on-surface transition-colors p-0.5"
            title="Clear date"
          >
            <X size={12} />
          </button>
        )}
        {showDatePicker && (
          <DatePicker
            value={task.dueDate}
            onChange={handleDueDateChange}
            onClose={() => setShowDatePicker(false)}
            triggerRef={dueDateBtnRef}
            portalTarget={portalTarget}
          />
        )}
      </div>

      {/* Deadline */}
      {showDeadline && (
        <div className="relative">
          <label className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-on-surface-muted">
            <AlertTriangle size={12} /> Deadline
          </label>
          <button
            ref={deadlineBtnRef}
            onClick={(event) => {
              setPortalTarget(
                event.currentTarget.closest<HTMLElement>('[role="dialog"][aria-modal="true"]'),
              );
              setShowDeadlinePicker((prev) => !prev);
            }}
            className="w-full rounded-xl px-2 py-2 text-left text-sm text-on-surface transition-colors hover:bg-surface-tertiary"
          >
            {task.deadline ? (
              <span
                className={
                  deadlineDay !== null && deadlineDay < currentCalendarDayKey() ? "text-error" : ""
                }
              >
                {formatDate(task.deadline)}
              </span>
            ) : (
              <span className="text-on-surface-muted">No deadline</span>
            )}
          </button>
          {task.deadline && (
            <button
              onClick={(event) =>
                void clearValue(() => handleDeadlineChange(null), event.currentTarget)
              }
              disabled={pending}
              className="absolute top-0 right-0 text-on-surface-muted hover:text-on-surface transition-colors p-0.5"
              title="Clear deadline"
            >
              <X size={12} />
            </button>
          )}
          {showDeadlinePicker && (
            <DatePicker
              value={task.deadline}
              onChange={handleDeadlineChange}
              onClose={() => setShowDeadlinePicker(false)}
              triggerRef={deadlineBtnRef}
              portalTarget={portalTarget}
            />
          )}
        </div>
      )}
      <TaskMutationFeedback message={error} />
    </div>
  );
}
