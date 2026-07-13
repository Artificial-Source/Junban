import type { TaskComment } from "./types.js";
import { CommentContentInput } from "./types.js";
import { NotFoundError, ValidationError } from "./errors.js";
import type { EventBus } from "./event-bus.js";
import type { TaskService } from "./tasks.js";
import type { IStorage } from "../storage/interface.js";
import { generateId } from "../utils/ids.js";

export interface TaskCommentMutationOutcome {
  commentId: string;
  changed: boolean;
}

export interface TaskCommentServices {
  storage: Pick<
    IStorage,
    | "insertTaskComment"
    | "updateTaskComment"
    | "deleteTaskComment"
    | "listTaskComments"
    | "runInTransaction"
  >;
  taskService: Pick<TaskService, "get">;
  eventBus?: EventBus;
  taskCommentService?: Pick<TaskCommentService, "create">;
}

/** Application service owning task-comment validation, persistence, and invalidation. */
export class TaskCommentService {
  constructor(
    private readonly storage: TaskCommentServices["storage"],
    private readonly taskService: TaskCommentServices["taskService"],
    private readonly eventBus?: EventBus,
  ) {}

  list(taskId: string): TaskComment[] {
    return this.storage.listTaskComments(taskId);
  }

  async create(taskId: string, input: unknown): Promise<TaskComment> {
    const content = this.parseContent(input);
    const task = await this.taskService.get(taskId);
    if (!task) throw new NotFoundError("Task", taskId);

    const now = new Date().toISOString();
    const comment: TaskComment = {
      id: generateId(),
      taskId,
      content,
      createdAt: now,
      updatedAt: now,
    };
    const created = this.storage.runInTransaction(() => {
      this.storage.insertTaskComment(comment);
      return comment;
    });
    this.eventBus?.emit("comment:change", {
      operation: "create",
      commentId: created.id,
      taskId: created.taskId,
    });
    return created;
  }

  update(commentId: string, input: unknown): TaskCommentMutationOutcome {
    const content = this.parseContent(input);
    const outcome = this.storage.runInTransaction(() => ({
      commentId,
      changed:
        this.storage.updateTaskComment(commentId, {
          content,
          updatedAt: new Date().toISOString(),
        }).changes > 0,
    }));
    if (outcome.changed) {
      this.eventBus?.emit("comment:change", { operation: "update", commentId });
    }
    return outcome;
  }

  delete(commentId: string): TaskCommentMutationOutcome {
    const outcome = this.storage.runInTransaction(() => ({
      commentId,
      changed: this.storage.deleteTaskComment(commentId).changes > 0,
    }));
    if (outcome.changed) {
      this.eventBus?.emit("comment:change", { operation: "delete", commentId });
    }
    return outcome;
  }

  private parseContent(input: unknown): string {
    const candidate = typeof input === "string" ? { content: input } : input;
    const parsed = CommentContentInput.safeParse(candidate);
    if (!parsed.success) throw new ValidationError("Validation failed");
    return parsed.data.content;
  }
}

/** Compatibility entry used by the task route while transport ownership is split. */
export async function createTaskComment(
  services: TaskCommentServices,
  taskId: string,
  content: string,
): Promise<TaskComment> {
  if (services.taskCommentService) {
    return services.taskCommentService.create(taskId, { content });
  }
  return new TaskCommentService(services.storage, services.taskService, services.eventBus).create(
    taskId,
    { content },
  );
}
