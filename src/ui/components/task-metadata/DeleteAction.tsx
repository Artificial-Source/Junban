import { useState } from "react";
import { Trash2 } from "lucide-react";
import { ConfirmDialog } from "../ConfirmDialog.js";
import { useGeneralSettings } from "../../context/SettingsContext.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../../task-mutations.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "../TaskMutationFeedback.js";

interface DeleteActionProps {
  taskId: string;
  onDelete: (id: string) => Promise<TaskMutationOutcome<void>>;
}

export function DeleteAction({ taskId, onDelete }: DeleteActionProps) {
  const { settings } = useGeneralSettings();
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleDelete = async () => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const outcome = await onDelete(taskId);
      if (isTaskMutationApplied(outcome)) setConfirmDeleteOpen(false);
      else setError(outcome.message);
    } catch (caught) {
      setError(taskMutationThrownMessage(caught, "The task could not be deleted."));
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <button
        onClick={() => {
          if (settings.confirm_delete === "true") {
            setConfirmDeleteOpen(true);
            return;
          }
          void handleDelete();
        }}
        disabled={pending}
        className="flex w-full items-center gap-2 rounded-xl px-1 py-1 text-sm text-error transition-colors hover:text-error/80"
      >
        <Trash2 size={14} />
        Delete task
      </button>

      <ConfirmDialog
        open={confirmDeleteOpen}
        title="Delete task"
        message="This task will be permanently deleted. This cannot be undone."
        confirmLabel="Delete"
        variant="danger"
        onConfirm={() => void handleDelete()}
        onCancel={() => setConfirmDeleteOpen(false)}
        pending={pending}
        error={error}
      />
      {!confirmDeleteOpen && <TaskMutationFeedback message={error} />}
    </>
  );
}
