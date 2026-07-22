import type { Task, UpdateTaskInput } from "../../core/types.js";
import type { DataLoadState } from "../context/AppStateContext.js";
import { useGeneralSettings } from "../context/SettingsContext.js";
import { StatusSection } from "./task-metadata/StatusSection.js";
import { DateFields } from "./task-metadata/DateFields.js";
import { PriorityDreadSection } from "./task-metadata/PriorityDreadSection.js";
import { TagsSection } from "./task-metadata/TagsSection.js";
import { ReminderRecurrenceSection } from "./task-metadata/ReminderRecurrenceSection.js";
import { DurationSection } from "./task-metadata/DurationSection.js";
import { DeleteAction } from "./task-metadata/DeleteAction.js";
import type { TaskMutationOutcome } from "../task-mutations.js";
import { calendarDayKey } from "../../utils/calendar-day.js";

const PRIORITY_LABELS: Record<number, string> = {
  1: "P1",
  2: "P2",
  3: "P3",
  4: "P4",
};

interface TaskMetadataSidebarProps {
  task: Task;
  onUpdate: (id: string, input: UpdateTaskInput) => Promise<TaskMutationOutcome<Task>>;
  onDelete: (id: string) => Promise<TaskMutationOutcome<void>>;
  availableTags?: string[];
  tagLoadState?: DataLoadState;
  onRetryTags?: () => void;
}

export function TaskMetadataSidebar({
  task,
  onUpdate,
  onDelete,
  availableTags = [],
  tagLoadState,
  onRetryTags,
}: TaskMetadataSidebarProps) {
  const { settings } = useGeneralSettings();

  const dueDay = task.dueDate ? calendarDayKey(task.dueDate) : null;
  const dueLabel = dueDay
    ? new Date(`${dueDay}T00:00:00`).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
      })
    : (task.dueDate ?? "No date");

  return (
    <aside className="scrollbar-panel w-full flex-shrink-0 overflow-visible border-t border-border bg-surface-secondary/35 p-3 min-[240px]:p-4 md:w-80 md:overflow-auto md:border-t-0 md:border-l md:bg-[linear-gradient(180deg,color-mix(in_oklab,var(--color-surface-secondary)_84%,transparent),transparent_22%)] md:p-5">
      <div className="space-y-3">
        <div className="rounded-2xl border border-border/70 bg-surface/80 px-4 py-3 shadow-[0_10px_30px_-20px_rgba(0,0,0,0.45)] backdrop-blur-sm">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-on-surface-muted">
                Task details
              </p>
              <p className="mt-1 text-sm text-on-surface-secondary">
                Metadata and scheduling controls
              </p>
            </div>
            <div className="h-10 w-1 rounded-full bg-gradient-to-b from-accent-action via-accent-action/60 to-transparent" />
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <span className="rounded-full border border-border/60 bg-surface-secondary px-2.5 py-1 text-[11px] font-medium text-on-surface-secondary">
              {task.status}
            </span>
            {task.priority && (
              <span className="rounded-full border border-accent-action/20 bg-accent-action/10 px-2.5 py-1 text-[11px] font-semibold text-accent-foreground">
                {PRIORITY_LABELS[task.priority]}
              </span>
            )}
            <span className="rounded-full border border-border/60 bg-surface-secondary px-2.5 py-1 text-[11px] font-medium text-on-surface-secondary">
              {dueLabel}
            </span>
          </div>
        </div>

        <div className="rounded-2xl border border-border/70 bg-surface/72 px-4 py-3 shadow-[0_8px_24px_-22px_rgba(0,0,0,0.4)]">
          <StatusSection task={task} onUpdate={onUpdate} />
        </div>

        <div className="rounded-2xl border border-border/70 bg-surface/72 px-4 py-3 shadow-[0_8px_24px_-22px_rgba(0,0,0,0.4)]">
          <DateFields
            task={task}
            onUpdate={onUpdate}
            showDeadline={settings.feature_deadlines !== "false"}
          />
        </div>

        <div className="rounded-2xl border border-border/70 bg-surface/72 px-4 py-3 shadow-[0_8px_24px_-22px_rgba(0,0,0,0.4)]">
          <PriorityDreadSection task={task} onUpdate={onUpdate} />
        </div>

        <div className="rounded-2xl border border-border/70 bg-surface/72 px-4 py-3 shadow-[0_8px_24px_-22px_rgba(0,0,0,0.4)]">
          {tagLoadState?.status === "error" && (
            <div
              role="alert"
              className="mb-2 rounded border border-error/30 bg-error/5 p-2 text-xs"
            >
              <p className="text-error">
                {tagLoadState.hasData
                  ? "Tag suggestions could not be refreshed; showing the last known tags."
                  : "Tag suggestions could not be loaded."}
              </p>
              {onRetryTags && (
                <button
                  type="button"
                  className="mt-1 rounded border border-border px-2 py-1 text-on-surface-secondary hover:bg-surface-secondary"
                  onClick={onRetryTags}
                >
                  Retry tags
                </button>
              )}
            </div>
          )}
          {tagLoadState?.status === "loading" && !tagLoadState.hasData && (
            <p className="mb-2 text-xs text-on-surface-muted" role="status">
              Loading tag suggestions...
            </p>
          )}
          <TagsSection task={task} onUpdate={onUpdate} availableTags={availableTags} />
        </div>

        <div className="rounded-2xl border border-border/70 bg-surface/72 px-4 py-3 shadow-[0_8px_24px_-22px_rgba(0,0,0,0.4)]">
          <ReminderRecurrenceSection task={task} onUpdate={onUpdate} />
        </div>

        {settings.feature_duration !== "false" && (
          <div className="rounded-2xl border border-border/70 bg-surface/72 px-4 py-3 shadow-[0_8px_24px_-22px_rgba(0,0,0,0.4)]">
            <DurationSection task={task} onUpdate={onUpdate} />
          </div>
        )}

        <div className="rounded-2xl border border-error/20 bg-error/5 px-4 py-3 shadow-[0_8px_24px_-22px_rgba(0,0,0,0.4)]">
          <DeleteAction taskId={task.id} onDelete={onDelete} />
        </div>
      </div>
    </aside>
  );
}
