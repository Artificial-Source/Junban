import { useCallback, useRef, useState } from "react";
import type { Task, UpdateTaskInput } from "../../../core/types.js";
import { DreadLevelSelector } from "../DreadLevelSelector.js";
import { useGeneralSettings } from "../../context/SettingsContext.js";
import { PRIORITIES } from "./metadata-constants.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../../task-mutations.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "../TaskMutationFeedback.js";

interface PriorityDreadSectionProps {
  task: Task;
  onUpdate: (id: string, input: UpdateTaskInput) => Promise<TaskMutationOutcome<Task>>;
}

export function PriorityDreadSection({ task, onUpdate }: PriorityDreadSectionProps) {
  const { settings } = useGeneralSettings();
  const showDreadLevel = settings.eat_the_frog_enabled !== "false";
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const updateValue = useCallback(
    async (changes: UpdateTaskInput) => {
      if (pendingRef.current) return;
      pendingRef.current = true;
      setPending(true);
      setError(null);
      try {
        const outcome = await onUpdate(task.id, changes);
        if (!isTaskMutationApplied(outcome)) setError(outcome.message);
      } catch (caught) {
        setError(taskMutationThrownMessage(caught, "The task metadata could not be updated."));
      } finally {
        pendingRef.current = false;
        setPending(false);
      }
    },
    [task.id, onUpdate],
  );

  const handlePriorityClick = (priority: number) => {
    const newPriority = task.priority === priority ? null : priority;
    void updateValue({ priority: newPriority });
  };

  const handleDreadLevelChange = useCallback(
    (level: number | null) => void updateValue({ dreadLevel: level }),
    [updateValue],
  );

  return (
    <div className="space-y-4" aria-busy={pending || undefined}>
      {/* Priority */}
      <div>
        <label className="mb-2 block text-xs font-medium uppercase tracking-wider text-on-surface-muted">
          Priority
        </label>
        <div className="flex flex-wrap gap-2">
          {PRIORITIES.map((p) => (
            <button
              key={p.value}
              onClick={() => handlePriorityClick(p.value)}
              disabled={pending}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                task.priority === p.value
                  ? p.activeClass
                  : "bg-surface-tertiary text-on-surface-muted hover:text-on-surface-secondary"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {/* Dread Level */}
      {showDreadLevel && (
        <div>
          <label className="mb-2 block text-xs font-medium uppercase tracking-wider text-on-surface-muted">
            Dread Level
          </label>
          <div>
            <DreadLevelSelector
              value={task.dreadLevel}
              onChange={handleDreadLevelChange}
              disabled={pending}
            />
          </div>
        </div>
      )}
      <TaskMutationFeedback message={error} />
    </div>
  );
}
