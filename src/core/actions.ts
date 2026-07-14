import type {
  ApplicationMutationOptions,
  BulkTaskCompletionReceipt,
  BulkTaskDeleteReceipt,
  BulkTaskUpdateReceipt,
} from "../application/operations.js";
import { generateOperationIdentity } from "../utils/ids.js";
import type { UndoableAction } from "./undo.js";
import type {
  TaskCompletionDelta,
  TaskCompletionReceipt,
  TaskDeleteReceipt,
  TaskUpdateDelta,
  TaskUpdateReceipt,
} from "./tasks.js";
import type { Task, UpdateTaskInput } from "./types.js";

interface ActionAPI {
  completeTask: (
    id: string,
    mutation?: ApplicationMutationOptions,
  ) => Promise<TaskCompletionReceipt>;
  deleteTask: (id: string, mutation?: ApplicationMutationOptions) => Promise<TaskDeleteReceipt>;
  updateTask: (
    id: string,
    input: UpdateTaskInput,
    mutation?: ApplicationMutationOptions,
  ) => Promise<TaskUpdateReceipt>;
  restoreTask: (task: Task, mutation?: ApplicationMutationOptions) => Promise<unknown>;
  addTaskRelation: (
    taskId: string,
    relatedTaskId: string,
    type?: "blocks",
    mutation?: ApplicationMutationOptions,
  ) => Promise<void>;
  completeManyTasks: (
    ids: string[],
    mutation?: ApplicationMutationOptions,
  ) => Promise<BulkTaskCompletionReceipt>;
  undoTaskCompletion: (
    delta: TaskCompletionDelta,
    mutation?: ApplicationMutationOptions,
  ) => Promise<unknown>;
  undoTaskUpdate: (
    delta: TaskUpdateDelta,
    mutation?: ApplicationMutationOptions,
  ) => Promise<unknown>;
  deleteManyTasks: (
    ids: string[],
    mutation?: ApplicationMutationOptions,
  ) => Promise<BulkTaskDeleteReceipt>;
  updateManyTasks: (
    ids: string[],
    changes: UpdateTaskInput,
    mutation?: ApplicationMutationOptions,
  ) => Promise<BulkTaskUpdateReceipt>;
  refreshTasks: () => Promise<void>;
}

function isDefinitiveNonRetryablePreCommitFailure(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "committed" in error &&
    (error as { committed?: unknown }).committed === false &&
    (!("retryable" in error) || (error as { retryable?: unknown }).retryable !== true)
  );
}

/** Retain one identity across ambiguous/retryable failures, then rotate at a terminal boundary. */
class RetryableMutationStep {
  private mutation: ApplicationMutationOptions | undefined;

  async run<T>(operation: (mutation: ApplicationMutationOptions) => Promise<T>): Promise<T> {
    const mutation = (this.mutation ??= { idempotencyKey: generateOperationIdentity() });
    try {
      const result = await operation(mutation);
      this.mutation = undefined;
      return result;
    } catch (error) {
      if (isDefinitiveNonRetryablePreCommitFailure(error)) this.mutation = undefined;
      throw error;
    }
  }
}

function createCompletionAction(
  api: ActionAPI,
  roots: Task[],
  complete: (
    ids: string[],
    mutation: ApplicationMutationOptions,
  ) => Promise<BulkTaskCompletionReceipt>,
  description: string,
): UndoableAction {
  const rootIds = roots.map((task) => task.id);
  const executeStep = new RetryableMutationStep();
  const undoStep = new RetryableMutationStep();
  let ownedDelta: TaskCompletionDelta | undefined;

  return {
    description,
    async execute() {
      const receipt = await executeStep.run((mutation) => complete(rootIds, mutation));
      ownedDelta = receipt.completionDelta;
    },
    async undo() {
      if (!ownedDelta) throw new Error("Completion has no committed transaction receipt to undo");
      await undoStep.run((mutation) => api.undoTaskCompletion(ownedDelta!, mutation));
      await api.refreshTasks();
    },
  };
}

export function createCompleteAction(api: ActionAPI, task: Task): UndoableAction {
  return createCompletionAction(
    api,
    [task],
    async ([id], mutation) => {
      const receipt = await api.completeTask(id, mutation);
      const { completionDelta, ...task } = receipt;
      return { results: [task], completionDelta };
    },
    `Complete "${task.title}"`,
  );
}

function relationKey(relation: { taskId: string; relatedTaskId: string }): string {
  return `${relation.taskId}\u0000${relation.relatedTaskId}`;
}

function createDeleteActionForTasks(
  api: ActionAPI,
  tasks: Task[],
  executeDelete: (
    ids: string[],
    mutation: ApplicationMutationOptions,
  ) => Promise<BulkTaskDeleteReceipt>,
  description: string,
): UndoableAction {
  const ids = tasks.map((task) => task.id);
  const executeStep = new RetryableMutationStep();
  const restoreSteps = new Map<string, RetryableMutationStep>();
  const relationSteps = new Map<string, RetryableMutationStep>();
  let restoreRemaining = new Map<string, Task>();
  let relationRemaining = new Map<
    string,
    { taskId: string; relatedTaskId: string; type: "blocks" }
  >();
  let hasReceipt = false;
  let undoCompleted = false;

  return {
    description,
    async execute() {
      const receipt = await executeStep.run((mutation) => executeDelete(ids, mutation));
      restoreRemaining = new Map(receipt.results.map((task) => [task.id, task]));
      relationRemaining = new Map(
        receipt.deleteDelta.relations.map((relation) => [relationKey(relation), relation]),
      );
      for (const task of receipt.results) {
        if (!restoreSteps.has(task.id)) restoreSteps.set(task.id, new RetryableMutationStep());
      }
      hasReceipt = true;
      undoCompleted = false;
    },
    async undo() {
      if (undoCompleted) return;
      if (!hasReceipt) throw new Error("Deletion has no committed transaction receipt to undo");
      for (const [id, task] of [...restoreRemaining]) {
        await restoreSteps.get(id)!.run((mutation) => api.restoreTask(task, mutation));
        restoreRemaining.delete(id);
      }
      for (const [key, relation] of [...relationRemaining]) {
        let step = relationSteps.get(key);
        if (!step) {
          step = new RetryableMutationStep();
          relationSteps.set(key, step);
        }
        await step.run((mutation) =>
          api.addTaskRelation(relation.taskId, relation.relatedTaskId, relation.type, mutation),
        );
        relationRemaining.delete(key);
      }
      await api.refreshTasks();
      undoCompleted = true;
    },
  };
}

export function createDeleteAction(api: ActionAPI, task: Task): UndoableAction {
  return createDeleteActionForTasks(
    api,
    [task],
    async ([id], mutation) => {
      const receipt = await api.deleteTask(id, mutation);
      return { results: receipt.tasks, deleteDelta: { relations: receipt.relations } };
    },
    `Delete "${task.title}"`,
  );
}

export function createUpdateAction(
  api: ActionAPI,
  id: string,
  _oldFields: UpdateTaskInput,
  newFields: UpdateTaskInput,
): UndoableAction {
  const executeStep = new RetryableMutationStep();
  const undoStep = new RetryableMutationStep();
  let ownedDelta: TaskUpdateDelta | undefined;
  return {
    description: "Update task",
    async execute() {
      const receipt = await executeStep.run((mutation) => api.updateTask(id, newFields, mutation));
      ownedDelta = receipt.updateDelta;
    },
    async undo() {
      if (!ownedDelta) throw new Error("Update has no committed transaction receipt to undo");
      await undoStep.run((mutation) => api.undoTaskUpdate(ownedDelta!, mutation));
      await api.refreshTasks();
    },
  };
}

export function createBulkCompleteAction(api: ActionAPI, tasks: Task[]): UndoableAction {
  return createCompletionAction(
    api,
    tasks,
    (ids, mutation) => api.completeManyTasks(ids, mutation),
    `Complete ${tasks.length} tasks`,
  );
}

export function createBulkDeleteAction(api: ActionAPI, tasks: Task[]): UndoableAction {
  return createDeleteActionForTasks(
    api,
    tasks,
    (ids, mutation) => api.deleteManyTasks(ids, mutation),
    `Delete ${tasks.length} tasks`,
  );
}

export function createBulkUpdateAction(
  api: ActionAPI,
  tasks: Task[],
  newFields: UpdateTaskInput,
): UndoableAction {
  const ids = tasks.map((task) => task.id);
  const executeStep = new RetryableMutationStep();
  const undoStep = new RetryableMutationStep();
  let ownedDelta: TaskUpdateDelta | undefined;

  return {
    description: `Update ${tasks.length} tasks`,
    async execute() {
      const receipt = await executeStep.run((mutation) =>
        api.updateManyTasks(ids, newFields, mutation),
      );
      ownedDelta = receipt.updateDelta;
    },
    async undo() {
      if (!ownedDelta) throw new Error("Bulk update has no committed transaction receipt to undo");
      await undoStep.run((mutation) => api.undoTaskUpdate(ownedDelta!, mutation));
      await api.refreshTasks();
    },
  };
}
