import type { TaskComment } from "./types.js";
import { CommentContentInput } from "./types.js";
import { NotFoundError, ValidationError } from "./errors.js";
import {
  PostCommitMutationCoordinator,
  postCommitEvent,
  type PostCommitMutationOptions,
} from "./post-commit.js";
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
  private readonly commits: PostCommitMutationCoordinator;

  constructor(
    private readonly storage: TaskCommentServices["storage"],
    private readonly taskService: TaskCommentServices["taskService"],
    mutationOptions: PostCommitMutationOptions = {},
  ) {
    this.commits = new PostCommitMutationCoordinator(mutationOptions);
  }

  list(taskId: string): TaskComment[] {
    return this.storage.listTaskComments(taskId);
  }

  async create(taskId: string, input: unknown): Promise<TaskComment> {
    const content = this.parseContent(input);

    return this.commits.execute(
      `comment:create:${JSON.stringify([taskId, content])}`,
      async () => {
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
        return this.storage.runInTransaction(() => {
          this.storage.insertTaskComment(comment);
          return comment;
        });
      },
      (comment) =>
        postCommitEvent("comment:change", {
          operation: "create",
          commentId: comment.id,
          taskId: comment.taskId,
        }),
    );
  }

  async update(commentId: string, input: unknown): Promise<TaskCommentMutationOutcome> {
    const content = this.parseContent(input);
    return this.commits.execute(
      `comment:update:${JSON.stringify([commentId, content])}`,
      () =>
        this.storage.runInTransaction(() => ({
          commentId,
          changed:
            this.storage.updateTaskComment(commentId, {
              content,
              updatedAt: new Date().toISOString(),
            }).changes > 0,
        })),
      (outcome) =>
        outcome.changed
          ? postCommitEvent("comment:change", { operation: "update", commentId })
          : undefined,
    );
  }

  async delete(commentId: string): Promise<TaskCommentMutationOutcome> {
    return this.commits.execute(
      `comment:delete:${JSON.stringify([commentId])}`,
      () =>
        this.storage.runInTransaction(() => ({
          commentId,
          changed: this.storage.deleteTaskComment(commentId).changes > 0,
        })),
      (outcome) =>
        outcome.changed
          ? postCommitEvent("comment:change", { operation: "delete", commentId })
          : undefined,
    );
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
  return new TaskCommentService(services.storage, services.taskService, {
    eventPublisher: services.eventBus,
  }).create(taskId, { content });
}
