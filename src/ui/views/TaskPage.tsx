/**
 * Task page: full-page task editor (mobile route /tasks/{id}).
 * Preserves the desktop panel's field set in a full-page layout.
 */
import { FileQuestion } from "lucide-react";
import { useTaskRecord } from "../hooks/useTaskDetail";
import { TaskDetailPanel } from "../components/TaskDetailPanel";
import { EmptyState } from "../components/EmptyState";

export function TaskPage({ taskId, onClose }: { taskId: string; onClose: () => void }) {
  const { task, authorityEpoch, loading, error, retry } = useTaskRecord(taskId);

  if (!task && loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <p className="text-sm text-on-surface-muted" role="status">
          Loading task…
        </p>
      </div>
    );
  }

  if (!task) {
    return (
      <>
        <EmptyState
          icon={<FileQuestion size={40} strokeWidth={1.25} />}
          title={error ?? "Task not found."}
          description="Check the task link or try loading it again."
        />
        <div className="flex justify-center gap-4">
          <button type="button" onClick={onClose} className="underline">
            Back
          </button>
          <button type="button" onClick={retry} className="underline">
            Retry
          </button>
        </div>
      </>
    );
  }

  return (
    <TaskDetailPanel
      key={task.id}
      task={task}
      authorityEpoch={authorityEpoch}
      page
      onClose={onClose}
    />
  );
}
