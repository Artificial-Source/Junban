import type { TaskComment } from "./types.js";
import { NotFoundError } from "./errors.js";
import type { TaskService } from "./tasks.js";
import type { IStorage } from "../storage/interface.js";
import { generateId } from "../utils/ids.js";

export interface TaskCommentServices {
  storage: Pick<
    IStorage,
    "insertTaskComment" | "updateTaskComment" | "deleteTaskComment" | "listTaskComments"
  >;
  taskService: Pick<TaskService, "get">;
}

export async function createTaskComment(
  services: TaskCommentServices,
  taskId: string,
  content: string,
): Promise<TaskComment> {
  const task = await services.taskService.get(taskId);
  if (!task) {
    throw new NotFoundError("Task", taskId);
  }

  const now = new Date().toISOString();
  const comment: TaskComment = {
    id: generateId(),
    taskId,
    content,
    createdAt: now,
    updatedAt: now,
  };
  services.storage.insertTaskComment(comment);
  return comment;
}

export function updateTaskCommentContent(
  services: Pick<TaskCommentServices, "storage">,
  commentId: string,
  content: string,
): void {
  services.storage.updateTaskComment(commentId, {
    content,
    updatedAt: new Date().toISOString(),
  });
}
