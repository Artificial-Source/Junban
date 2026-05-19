import type { AppServices } from "../../bootstrap.js";
import { NotFoundError } from "../../core/errors.js";

interface DoneOptions {
  json?: boolean;
}

export async function doneTask(id: string, services: AppServices, options?: DoneOptions) {
  try {
    const task = await services.taskService.complete(id);

    if (options?.json) {
      console.log(JSON.stringify(task, null, 2));
    } else {
      console.log(`Completed: ${task.title} [${task.id.slice(0, 8)}]`);
    }
  } catch (err) {
    if (err instanceof NotFoundError) {
      throw new NotFoundError("Task", id);
    }
    throw err;
  }
}

export async function reopenTask(id: string, services: AppServices, options?: DoneOptions) {
  try {
    const task = await services.taskService.uncomplete(id);

    if (options?.json) {
      console.log(JSON.stringify(task, null, 2));
    } else {
      console.log(`Reopened: ${task.title} [${task.id.slice(0, 8)}]`);
    }
  } catch (err) {
    if (err instanceof NotFoundError) {
      throw new NotFoundError("Task", id);
    }
    throw err;
  }
}

export async function cancelTask(id: string, services: AppServices, options?: DoneOptions) {
  try {
    const task = await services.taskService.update(id, {
      status: "cancelled",
      completedAt: null,
    });

    if (options?.json) {
      console.log(JSON.stringify(task, null, 2));
    } else {
      console.log(`Cancelled: ${task.title} [${task.id.slice(0, 8)}]`);
    }
  } catch (err) {
    if (err instanceof NotFoundError) {
      throw new NotFoundError("Task", id);
    }
    throw err;
  }
}
