import type { ApplicationMutationOptions } from "../application/operations.js";
import { generateId, getNextOccurrenceId } from "../utils/ids.js";
import type { UndoableAction } from "./undo.js";
import type { Task, CreateTaskInput, UpdateTaskInput } from "./types.js";

interface CompletionUndoInput {
  changedTaskIds: string[];
  createdOccurrences: Array<{ id: string; sourceId: string }>;
}

interface ActionAPI {
  completeTask: (id: string, mutation?: ApplicationMutationOptions) => Promise<void>;
  deleteTask: (id: string, mutation?: ApplicationMutationOptions) => Promise<void>;
  updateTask: (
    id: string,
    input: UpdateTaskInput,
    mutation?: ApplicationMutationOptions,
  ) => Promise<void>;
  createTask: (input: CreateTaskInput, mutation?: ApplicationMutationOptions) => Promise<void>;
  restoreTask: (task: Task, mutation?: ApplicationMutationOptions) => Promise<void>;
  listTasks: () => Promise<Task[]>;
  listTaskRelations: () => Promise<
    Array<{ taskId: string; relatedTaskId: string; type: "blocks" }>
  >;
  addTaskRelation: (
    taskId: string,
    relatedTaskId: string,
    type?: "blocks",
    mutation?: ApplicationMutationOptions,
  ) => Promise<void>;
  completeManyTasks: (ids: string[], mutation?: ApplicationMutationOptions) => Promise<void>;
  undoTaskCompletion: (
    changedTaskIds: string[],
    createdOccurrences: Array<{ id: string; sourceId: string }>,
    mutation?: ApplicationMutationOptions,
  ) => Promise<void>;
  deleteManyTasks: (ids: string[], mutation?: ApplicationMutationOptions) => Promise<void>;
  updateManyTasks: (
    ids: string[],
    changes: UpdateTaskInput,
    mutation?: ApplicationMutationOptions,
  ) => Promise<void>;
  refreshTasks: () => Promise<void>;
}

function isDefinitivePreCommitFailure(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "committed" in error &&
    (error as { committed?: unknown }).committed === false
  );
}

/** Retain one identity across ambiguous retries, then rotate for the next logical execution. */
class RetryableMutationStep {
  private mutation: ApplicationMutationOptions | undefined;

  async run<T>(operation: (mutation: ApplicationMutationOptions) => Promise<T>): Promise<T> {
    const mutation = (this.mutation ??= { idempotencyKey: generateId() });
    try {
      const result = await operation(mutation);
      this.mutation = undefined;
      return result;
    } catch (error) {
      if (isDefinitivePreCommitFailure(error)) this.mutation = undefined;
      throw error;
    }
  }
}

function completionUndoInput(allTasks: Task[], rootIds: string[]): CompletionUndoInput {
  const taskById = new Map(allTasks.map((task) => [task.id, task]));
  const childrenByParent = new Map<string, Task[]>();
  for (const task of allTasks) {
    if (!task.parentId) continue;
    const children = childrenByParent.get(task.parentId) ?? [];
    children.push(task);
    childrenByParent.set(task.parentId, children);
  }

  const changedTaskIds: string[] = [];
  const changed = new Set<string>();
  const visit = (id: string): void => {
    const task = taskById.get(id);
    // Completion does not recurse through a child that was already completed.
    if (!task || task.status !== "pending" || changed.has(id)) return;
    changed.add(id);
    changedTaskIds.push(id);
    for (const child of childrenByParent.get(id) ?? []) visit(child.id);
  };
  for (const id of rootIds) visit(id);

  const existingRecurrenceSources = new Set(
    allTasks
      .map((task) => task.recurrenceSourceId)
      .filter((sourceId): sourceId is string => Boolean(sourceId)),
  );
  const createdOccurrences = changedTaskIds.flatMap((id) => {
    const task = taskById.get(id)!;
    return task.recurrence && !existingRecurrenceSources.has(id)
      ? [{ id: getNextOccurrenceId(id), sourceId: id }]
      : [];
  });

  return { changedTaskIds, createdOccurrences };
}

function createCompletionAction(
  api: ActionAPI,
  roots: Task[],
  complete: (ids: string[], mutation: ApplicationMutationOptions) => Promise<void>,
  description: string,
): UndoableAction {
  const rootIds = roots.map((task) => task.id);
  const executeStep = new RetryableMutationStep();
  const undoStep = new RetryableMutationStep();
  let undoInput = completionUndoInput(roots, rootIds);

  return {
    description,
    async execute() {
      const currentTasks = await api.listTasks();
      const captured = completionUndoInput(currentTasks.length > 0 ? currentTasks : roots, rootIds);
      await executeStep.run((mutation) => complete(rootIds, mutation));
      undoInput = captured;
    },
    async undo() {
      await undoStep.run((mutation) =>
        api.undoTaskCompletion(undoInput.changedTaskIds, undoInput.createdOccurrences, mutation),
      );
      await api.refreshTasks();
    },
  };
}

export function createCompleteAction(api: ActionAPI, task: Task): UndoableAction {
  return createCompletionAction(
    api,
    [task],
    async ([id], mutation) => api.completeTask(id, mutation),
    `Complete "${task.title}"`,
  );
}

function createDeleteActionForTasks(
  api: ActionAPI,
  tasks: Task[],
  executeDelete: (ids: string[], mutation: ApplicationMutationOptions) => Promise<void>,
  description: string,
): UndoableAction {
  const ids = tasks.map((task) => task.id);
  let deletedIds = new Set(ids);
  let taskSnapshot = tasks;
  const executeStep = new RetryableMutationStep();
  const restoreSteps = new Map(tasks.map((task) => [task.id, new RetryableMutationStep()]));
  const relationSteps = new Map<string, RetryableMutationStep>();
  let relationSnapshot: Array<{ taskId: string; relatedTaskId: string; type: "blocks" }> = [];
  let restoreRemaining = new Map(tasks.map((task) => [task.id, task]));
  let relationRemaining = new Map<
    string,
    { taskId: string; relatedTaskId: string; type: "blocks" }
  >();
  let executionPrepared = false;

  return {
    description,
    async execute() {
      if (!executionPrepared) {
        const listedTasks = await api.listTasks();
        const taskById = new Map(listedTasks.map((task) => [task.id, task]));
        for (const task of tasks) taskById.set(task.id, task);
        const childrenByParent = new Map<string, Task[]>();
        for (const task of listedTasks) {
          if (!task.parentId) continue;
          const children = childrenByParent.get(task.parentId) ?? [];
          children.push(task);
          childrenByParent.set(task.parentId, children);
        }
        const captured: Task[] = [];
        const visited = new Set<string>();
        const capture = (id: string): void => {
          if (visited.has(id)) return;
          visited.add(id);
          const task = taskById.get(id);
          if (task) captured.push(task);
          for (const child of childrenByParent.get(id) ?? []) capture(child.id);
        };
        const selectedIds = new Set(ids);
        const hasSelectedAncestor = (id: string): boolean => {
          let parentId = taskById.get(id)?.parentId;
          const seen = new Set<string>();
          while (parentId && !seen.has(parentId)) {
            if (selectedIds.has(parentId)) return true;
            seen.add(parentId);
            parentId = taskById.get(parentId)?.parentId;
          }
          return false;
        };
        for (const id of ids.filter((candidate) => !hasSelectedAncestor(candidate))) capture(id);
        for (const id of ids) capture(id);
        taskSnapshot = captured;
        deletedIds = new Set(taskSnapshot.map((task) => task.id));
        for (const task of taskSnapshot) {
          if (!restoreSteps.has(task.id)) restoreSteps.set(task.id, new RetryableMutationStep());
        }
        relationSnapshot = (await api.listTaskRelations()).filter(
          (relation) => deletedIds.has(relation.taskId) || deletedIds.has(relation.relatedTaskId),
        );
        executionPrepared = true;
      }
      await executeStep.run((mutation) => executeDelete(ids, mutation));
      restoreRemaining = new Map(taskSnapshot.map((task) => [task.id, task]));
      relationRemaining = new Map(
        relationSnapshot.map((relation) => [
          `${relation.taskId}\u0000${relation.relatedTaskId}`,
          relation,
        ]),
      );
    },
    async undo() {
      for (const [id, task] of [...restoreRemaining]) {
        const step = restoreSteps.get(id)!;
        await step.run((mutation) => api.restoreTask(task, mutation));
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
      executionPrepared = false;
    },
  };
}

export function createDeleteAction(api: ActionAPI, task: Task): UndoableAction {
  return createDeleteActionForTasks(
    api,
    [task],
    async ([id], mutation) => api.deleteTask(id, mutation),
    `Delete "${task.title}"`,
  );
}

export function createUpdateAction(
  api: ActionAPI,
  id: string,
  oldFields: UpdateTaskInput,
  newFields: UpdateTaskInput,
): UndoableAction {
  const executeStep = new RetryableMutationStep();
  const undoStep = new RetryableMutationStep();
  return {
    description: "Update task",
    async execute() {
      await executeStep.run((mutation) => api.updateTask(id, newFields, mutation));
    },
    async undo() {
      await undoStep.run((mutation) => api.updateTask(id, oldFields, mutation));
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
  const undoSteps = new Map(tasks.map((task) => [task.id, new RetryableMutationStep()]));
  const oldSnapshots = tasks.map((task) => ({
    id: task.id,
    fields: {
      title: task.title,
      description: task.description,
      priority: task.priority,
      dueDate: task.dueDate,
      dueTime: task.dueTime,
      projectId: task.projectId,
      tags: task.tags.map((tag) => tag.name),
    } as UpdateTaskInput,
  }));
  let undoRemaining = new Map(oldSnapshots.map((snapshot) => [snapshot.id, snapshot]));

  return {
    description: `Update ${tasks.length} tasks`,
    async execute() {
      await executeStep.run((mutation) => api.updateManyTasks(ids, newFields, mutation));
      undoRemaining = new Map(oldSnapshots.map((snapshot) => [snapshot.id, snapshot]));
    },
    async undo() {
      for (const [id, snapshot] of [...undoRemaining]) {
        await undoSteps
          .get(id)!
          .run((mutation) => api.updateTask(snapshot.id, snapshot.fields, mutation));
        undoRemaining.delete(id);
      }
      await api.refreshTasks();
    },
  };
}
