import React, { useState } from "react";
import { Calendar, Pencil } from "lucide-react";
import type { Task } from "../../../core/types.js";
import { DatePicker } from "../DatePicker.js";

interface TaskItemActionsProps {
  task: Task;
  onSelect: (id: string) => void;
  onUpdateDueDate?: (taskId: string, dueDate: string | null) => void;
}

export const TaskItemActions = React.memo(function TaskItemActions({
  task,
  onSelect,
  onUpdateDueDate,
}: TaskItemActionsProps) {
  const [showDatePicker, setShowDatePicker] = useState(false);

  const stopActionKeyPropagation = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") e.stopPropagation();
  };

  return (
    <div className="relative flex items-center gap-0.5 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-opacity duration-150 flex-shrink-0">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onSelect(task.id);
        }}
        onKeyDown={stopActionKeyPropagation}
        aria-label={`Edit task: ${task.title}`}
        className="flex h-6 w-6 items-center justify-center rounded hover:bg-surface-tertiary text-on-surface-muted hover:text-on-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-action"
      >
        <Pencil size={14} />
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setShowDatePicker((prev) => !prev);
        }}
        onKeyDown={stopActionKeyPropagation}
        aria-label={`Set due date for ${task.title}`}
        className="flex h-6 w-6 items-center justify-center rounded hover:bg-surface-tertiary text-on-surface-muted hover:text-on-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-action"
      >
        <Calendar size={14} />
      </button>
      {showDatePicker && (
        <DatePicker
          value={task.dueDate}
          onChange={(date) => {
            if (onUpdateDueDate) {
              onUpdateDueDate(task.id, date);
            }
            setShowDatePicker(false);
          }}
          onClose={() => setShowDatePicker(false)}
        />
      )}
    </div>
  );
});
