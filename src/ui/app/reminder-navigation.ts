type Navigate = (view: string, id?: string) => void;
type SelectTask = (id: string) => void;

export function activateReminderTask(
  currentView: string,
  taskId: string,
  handleNavigate: Navigate,
  handleSelectTask: SelectTask,
): void {
  if (currentView === "task") {
    handleNavigate("task", taskId);
    return;
  }
  handleSelectTask(taskId);
}

/** Build a View action that reads routing state when the user activates it, not when queued. */
export function createReminderTaskAction(
  getCurrentView: () => string,
  taskId: string,
  handleNavigate: Navigate,
  handleSelectTask: SelectTask,
): () => void {
  return () => activateReminderTask(getCurrentView(), taskId, handleNavigate, handleSelectTask);
}
