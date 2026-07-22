import type { AppServices } from "../../bootstrap.js";
interface DoneOptions {
  json?: boolean;
}

export async function doneTask(id: string, services: AppServices, options?: DoneOptions) {
  const task = await services.taskService.complete(id);

  if (options?.json) {
    const { completionDelta: _completionDelta, ...publicTask } = task;
    console.log(JSON.stringify(publicTask, null, 2));
  } else {
    console.log(` Completed: ${task.title} [${task.id.slice(0, 8)}]`);
  }
}
