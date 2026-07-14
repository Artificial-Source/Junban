import type { AppServices } from "../../bootstrap.js";
import { NotFoundError } from "../../core/errors.js";

interface DoneOptions {
  json?: boolean;
}

export async function doneTask(id: string, services: AppServices, options?: DoneOptions) {
  try {
    const task = await services.taskService.complete(id);

    if (options?.json) {
      const { completionDelta: _completionDelta, ...publicTask } = task;
      console.log(JSON.stringify(publicTask, null, 2));
    } else {
      console.log(` Completed: ${task.title} [${task.id.slice(0, 8)}]`);
    }
  } catch (err) {
    if (err instanceof NotFoundError) {
      console.error(`Task not found: ${id}`);
      process.exit(1);
    }
    throw err;
  }
}
