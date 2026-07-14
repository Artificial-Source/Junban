import { useState, useRef, useCallback } from "react";
import { Bell, Repeat, X } from "lucide-react";
import type { Task, UpdateTaskInput } from "../../../core/types.js";
import { DatePicker } from "../DatePicker.js";
import { RecurrencePicker, formatRecurrenceLabel } from "../RecurrencePicker.js";
import { useGeneralSettings } from "../../context/SettingsContext.js";
import { defaultReminderIso } from "../../utils/local-wall-time.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "../TaskMutationFeedback.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../../task-mutations.js";

interface ReminderRecurrenceSectionProps {
  task: Task;
  onUpdate: (id: string, input: UpdateTaskInput) => Promise<TaskMutationOutcome<Task>>;
}

export function ReminderRecurrenceSection({ task, onUpdate }: ReminderRecurrenceSectionProps) {
  const { settings } = useGeneralSettings();
  const currentRemindAt = task.remindAt ?? null;
  const [showRemindAtPicker, setShowRemindAtPicker] = useState(false);
  const [reminderPortalTarget, setReminderPortalTarget] = useState<HTMLElement | null>(null);
  const [showRecurrencePicker, setShowRecurrencePicker] = useState(false);
  const reminderBtnRef = useRef<HTMLButtonElement>(null);
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleRemindAtChange = useCallback(
    async (date: string | null) =>
      onUpdate(task.id, { remindAt: date ? new Date(date).toISOString() : null }),
    [task.id, onUpdate],
  );

  const handleRecurrenceChange = useCallback(
    async (recurrence: string | null) => onUpdate(task.id, { recurrence }),
    [task.id, onUpdate],
  );

  const clearValue = async (
    update: () => Promise<TaskMutationOutcome<Task>>,
    focusTarget: HTMLElement,
  ) => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    try {
      const outcome = await update();
      if (!isTaskMutationApplied(outcome)) {
        setError(outcome.message);
        requestAnimationFrame(() => focusTarget.focus({ preventScroll: true }));
      }
    } catch (caught) {
      setError(taskMutationThrownMessage(caught, "The schedule could not be updated."));
      requestAnimationFrame(() => focusTarget.focus({ preventScroll: true }));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  return (
    <div className="space-y-4" aria-busy={pending || undefined}>
      {/* Reminder */}
      <div className="relative">
        <label className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-on-surface-muted">
          <Bell size={12} /> Reminder
        </label>
        <button
          ref={reminderBtnRef}
          onClick={(event) => {
            setReminderPortalTarget(
              event.currentTarget.closest<HTMLElement>('[role="dialog"][aria-modal="true"]'),
            );
            setShowRemindAtPicker((prev) => !prev);
          }}
          aria-label={currentRemindAt ? "Edit reminder" : "Set reminder"}
          aria-haspopup="dialog"
          aria-expanded={showRemindAtPicker}
          className="w-full rounded-xl px-2 py-2 text-left text-sm text-on-surface transition-colors hover:bg-surface-tertiary"
        >
          {currentRemindAt ? (
            new Date(currentRemindAt).toLocaleString(undefined, {
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
            })
          ) : (
            <span className="text-on-surface-muted">No reminder</span>
          )}
        </button>
        {currentRemindAt && (
          <button
            onClick={(event) =>
              void clearValue(() => handleRemindAtChange(null), event.currentTarget)
            }
            disabled={pending}
            aria-label="Clear reminder"
            className="absolute top-0 right-0 text-on-surface-muted hover:text-on-surface transition-colors p-0.5"
            title="Clear reminder"
          >
            <X size={12} />
          </button>
        )}
        {showRemindAtPicker && (
          <DatePicker
            value={currentRemindAt}
            defaultValue={
              currentRemindAt
                ? undefined
                : defaultReminderIso({
                    dueDate: task.dueDate,
                    dueTime: task.dueTime,
                    offsetSetting: settings.notif_default_offset,
                  })
            }
            onChange={handleRemindAtChange}
            showTime={true}
            onClose={() => setShowRemindAtPicker(false)}
            triggerRef={reminderBtnRef}
            portalTarget={reminderPortalTarget}
          />
        )}
      </div>

      {/* Recurrence */}
      <div className="border-t border-border/60 pt-4" />
      <div className="relative">
        <label className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-on-surface-muted">
          <Repeat size={12} /> Recurrence
        </label>
        <button
          onClick={() => setShowRecurrencePicker((prev) => !prev)}
          className="w-full rounded-xl px-2 py-2 text-left text-sm text-on-surface transition-colors hover:bg-surface-tertiary"
        >
          {task.recurrence ? (
            formatRecurrenceLabel(task.recurrence)
          ) : (
            <span className="text-on-surface-muted">No repeat</span>
          )}
        </button>
        {task.recurrence && (
          <button
            onClick={(event) =>
              void clearValue(() => handleRecurrenceChange(null), event.currentTarget)
            }
            disabled={pending}
            className="absolute top-0 right-0 text-on-surface-muted hover:text-on-surface transition-colors p-0.5"
            title="Clear recurrence"
          >
            <X size={12} />
          </button>
        )}
        {showRecurrencePicker && (
          <RecurrencePicker
            value={task.recurrence ?? null}
            onChange={handleRecurrenceChange}
            onClose={() => setShowRecurrencePicker(false)}
          />
        )}
      </div>
      <TaskMutationFeedback message={error} />
    </div>
  );
}
