export function activateReminderTask(
  currentView: string,
  taskId: string,
  handleNavigate: (view: string, id?: string) => void,
  handleSelectTask: (id: string) => void,
): void {
  if (currentView === "task") {
    handleNavigate("task", taskId);
    return;
  }
  handleSelectTask(taskId);
}
