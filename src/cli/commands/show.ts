import type { AppServices } from "../../bootstrap.js";
import { NotFoundError } from "../../core/errors.js";
import { formatTaskDetail } from "../formatter.js";

interface ShowOptions {
  json?: boolean;
}

export async function showTask(
  id: string,
  services: AppServices,
  options: ShowOptions = {},
): Promise<void> {
  const task = await services.taskService.get(id);
  if (!task) {
    throw new NotFoundError("Task", id);
  }

  if (options.json) {
    console.log(JSON.stringify(task, null, 2));
    return;
  }

  const project = task.projectId ? await services.projectService.get(task.projectId) : null;
  console.log(formatTaskDetail(task, { projectName: project?.name ?? null }));
}
