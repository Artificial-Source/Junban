import { useState, useCallback, useMemo, useRef } from "react";
import { useTaskContext } from "../context/TaskContext.js";
import { useUndoContext } from "../context/UndoContext.js";
import { useSoundEffect } from "./useSoundEffect.js";
import { addTaskRelation, listTaskRelations } from "../api/tasks.js";
import {
  createCompleteAction,
  createDeleteAction,
  createUpdateAction,
} from "../../core/actions.js";
import type { ApplicationMutationOptions } from "../../application/operations.js";
import type { UndoableAction } from "../../core/undo.js";
import type { Task, CreateTaskInput, UpdateTaskInput } from "../../core/types.js";
import {
  isTaskMutationApplied,
  requireTaskMutationApplied,
  taskMutationErrorOutcome,
  type TaskMutationOperation,
  type TaskMutationOutcome,
} from "../task-mutations.js";
import { recordError } from "../errors/error-log.js";
import { generateOperationIdentity } from "../../utils/ids.js";

interface ParsedCreateTask {
  title: string;
  priority: number | null;
  tags: string[];
  project: string | null;
  dueDate: Date | null;
  dueTime: boolean;
  recurrence?: string | null;
  estimatedMinutes?: number | null;
  deadline?: Date | null;
  isSomeday?: boolean;
  dreadLevel?: number | null;
}

interface RetainedCreateInput {
  fingerprint: string;
  input: CreateTaskInput;
  active: number;
}

interface RetainedActionRecord<T> {
  action: UndoableAction;
  outcome?: TaskMutationOutcome<T>;
}

interface RetainedSubtask {
  mutation: ApplicationMutationOptions;
  input: CreateTaskInput;
}

const RETAINED_CREATE_INPUT_LIMIT = 512;

function retainedMutationFor(
  records: Map<string, ApplicationMutationOptions>,
  fingerprint: string,
): ApplicationMutationOptions {
  let mutation = records.get(fingerprint);
  if (!mutation) {
    mutation = { idempotencyKey: generateOperationIdentity() };
    records.set(fingerprint, mutation);
  }
  return mutation;
}

function settleRetainedMutation<T, TValue>(
  records: Map<string, TValue>,
  fingerprint: string,
  outcome: TaskMutationOutcome<T>,
): void {
  if (isTaskMutationApplied(outcome) || outcome.committed === false) records.delete(fingerprint);
}

function withoutMutationValue<T>(outcome: TaskMutationOutcome<T>): TaskMutationOutcome<void> {
  return outcome.state === "failed" ? outcome : { ...outcome, value: undefined };
}

async function performRetainedAction<T>(
  operation: TaskMutationOperation,
  undoManager: { perform(action: UndoableAction): Promise<void> },
  record: RetainedActionRecord<T>,
): Promise<TaskMutationOutcome<T>> {
  record.outcome = undefined;
  try {
    await undoManager.perform(record.action);
  } catch (error) {
    if (record.outcome) return record.outcome;
    recordError(operation, error);
    return taskMutationErrorOutcome(operation, error);
  }
  return (
    record.outcome ??
    taskMutationErrorOutcome(operation, new Error("The task mutation returned no outcome"))
  );
}

function parsedCreateFingerprint(parsed: ParsedCreateTask): string {
  return JSON.stringify([
    parsed.title,
    parsed.priority,
    parsed.tags,
    parsed.project,
    parsed.dueDate?.toISOString() ?? null,
    parsed.dueTime,
    parsed.recurrence ?? null,
    parsed.estimatedMinutes ?? null,
    parsed.deadline?.toISOString() ?? null,
    parsed.isSomeday ?? false,
    parsed.dreadLevel ?? null,
  ]);
}

export function useTaskHandlers(
  selectedProjectId: string | null,
  projects?: { id: string; name: string }[],
) {
  const {
    state,
    createTask,
    updateTask,
    completeTask,
    deleteTask,
    restoreTask,
    undoTaskCompletion,
    undoTaskUpdate,
    indentTask,
    outdentTask,
    reorderTasks,
    refreshTasks,
  } = useTaskContext();
  const { undoManager } = useUndoContext();
  const playSound = useSoundEffect();
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const retainedCreateInputsRef = useRef(new Map<string, RetainedCreateInput>());
  const retainedLeafMutationsRef = useRef(new Map<string, ApplicationMutationOptions>());
  const retainedSubtasksRef = useRef(new Map<string, RetainedSubtask>());
  const retainedActionsRef = useRef(new Map<string, RetainedActionRecord<unknown>>());

  // O(1) task lookups instead of O(n) per lookup
  const taskMap = useMemo(() => new Map(state.tasks.map((t) => [t.id, t])), [state.tasks]);

  // Command bridge: known-applied outcomes resolve (and may be undone), while
  // pre-commit/unknown failures reject so UndoManager never records false success.
  const actionApi = useMemo(
    () => ({
      completeTask: async (id: string, mutation?: ApplicationMutationOptions) =>
        requireTaskMutationApplied(await completeTask(id, mutation)).value,
      deleteTask: async (id: string, mutation?: ApplicationMutationOptions) =>
        requireTaskMutationApplied(await deleteTask(id, mutation)).value,
      updateTask: async (
        id: string,
        input: UpdateTaskInput,
        mutation?: ApplicationMutationOptions,
      ) => requireTaskMutationApplied(await updateTask(id, input, mutation)).value,
      createTask: async (input: CreateTaskInput, mutation?: ApplicationMutationOptions) => {
        requireTaskMutationApplied(await createTask(input, mutation));
      },
      restoreTask: async (task: Task, mutation?: ApplicationMutationOptions) =>
        requireTaskMutationApplied(await restoreTask(task, mutation)).value,
      listTasks: async () => state.tasks,
      listTaskRelations,
      addTaskRelation: (
        taskId: string,
        relatedTaskId: string,
        type: "blocks" = "blocks",
        mutation?: ApplicationMutationOptions,
      ) => addTaskRelation(taskId, relatedTaskId, type, mutation),
      completeManyTasks: async () => ({
        results: [],
        completionDelta: { changedTasks: [], createdOccurrences: [] },
      }),
      undoTaskCompletion: async (
        delta: import("../../core/tasks.js").TaskCompletionDelta,
        mutation?: ApplicationMutationOptions,
      ) => requireTaskMutationApplied(await undoTaskCompletion(delta, mutation)).value,
      undoTaskUpdate: async (
        delta: import("../../core/tasks.js").TaskUpdateDelta,
        mutation?: ApplicationMutationOptions,
      ) => requireTaskMutationApplied(await undoTaskUpdate(delta, mutation)).value,
      deleteManyTasks: async () => ({ results: [], deleteDelta: { relations: [] } }),
      updateManyTasks: async () => ({ results: [], updateDelta: { changedTasks: [] } }),
      refreshTasks: async () => {
        await refreshTasks();
      },
    }),
    [
      completeTask,
      deleteTask,
      updateTask,
      createTask,
      restoreTask,
      undoTaskCompletion,
      undoTaskUpdate,
      refreshTasks,
      state.tasks,
    ],
  );

  const handleCreateTask = useCallback(
    async (
      parsed: ParsedCreateTask,
      mutation?: ApplicationMutationOptions,
    ): Promise<TaskMutationOutcome<Task>> => {
      if (!parsed.title.trim()) {
        return {
          state: "failed",
          operation: "tasks.create",
          committed: false,
          code: "VALIDATION_ERROR",
          message: "Task title is required",
          retryable: false,
        };
      }
      const retainedKey = mutation?.idempotencyKey;
      const fingerprint = parsedCreateFingerprint(parsed);
      let retained = retainedKey ? retainedCreateInputsRef.current.get(retainedKey) : undefined;

      if (retained && retained.fingerprint !== fingerprint) {
        return {
          state: "failed",
          operation: "tasks.create",
          committed: false,
          code: "CONFLICT",
          message: "Task create identity was reused with changed input",
          retryable: false,
        };
      }

      if (!retained) {
        let projectId = selectedProjectId;
        if (parsed.project && projects) {
          const match = projects.find(
            (p) => p.name.toLowerCase() === parsed.project!.toLowerCase(),
          );
          if (match) projectId = match.id;
        }
        const input: CreateTaskInput = {
          title: parsed.title,
          priority: parsed.priority,
          dueDate: parsed.dueDate?.toISOString() ?? null,
          dueTime: parsed.dueTime,
          tags: parsed.tags,
          projectId,
          recurrence: parsed.recurrence ?? undefined,
          estimatedMinutes: parsed.estimatedMinutes ?? undefined,
          deadline: parsed.deadline?.toISOString() ?? undefined,
          isSomeday: parsed.isSomeday ?? undefined,
          dreadLevel: parsed.dreadLevel ?? undefined,
        };
        retained = { fingerprint, input, active: 0 };

        if (retainedKey) {
          const records = retainedCreateInputsRef.current;
          if (records.size >= RETAINED_CREATE_INPUT_LIMIT) {
            const evictable = [...records].find(([, record]) => record.active === 0);
            if (!evictable) {
              return {
                state: "failed",
                operation: "tasks.create",
                committed: false,
                code: "CAPACITY_EXCEEDED",
                message: "Too many task creates are active",
                retryable: true,
              };
            }
            records.delete(evictable[0]);
          }
          records.set(retainedKey, retained);
        }
      } else if (retainedKey) {
        retainedCreateInputsRef.current.delete(retainedKey);
        retainedCreateInputsRef.current.set(retainedKey, retained);
      }

      retained.active += 1;
      try {
        const outcome = mutation
          ? await createTask(retained.input, mutation)
          : await createTask(retained.input);
        if (isTaskMutationApplied(outcome)) playSound("create");
        return outcome;
      } finally {
        retained.active -= 1;
      }
    },
    [createTask, playSound, projects, selectedProjectId],
  );

  const handleToggleTask = async (id: string): Promise<TaskMutationOutcome<Task>> => {
    const task = taskMap.get(id);
    if (!task) {
      return taskMutationErrorOutcome<Task>("tasks.update", new Error("Task not found"));
    }

    const operation = task.status === "completed" ? "tasks.update" : "tasks.complete";
    const fingerprint = JSON.stringify([operation, id, task.completedAt]);
    let record = retainedActionsRef.current.get(fingerprint) as
      | RetainedActionRecord<Task>
      | undefined;
    if (!record) {
      const next = {} as RetainedActionRecord<Task>;
      const scopedActionApi = {
        ...actionApi,
        updateTask: async (
          taskId: string,
          input: UpdateTaskInput,
          mutation?: ApplicationMutationOptions,
        ) => {
          const result = await updateTask(taskId, input, mutation);
          next.outcome = result;
          return requireTaskMutationApplied(result).value;
        },
        completeTask: async (taskId: string, mutation?: ApplicationMutationOptions) => {
          const result = await completeTask(taskId, mutation);
          next.outcome = result;
          return requireTaskMutationApplied(result).value;
        },
      };
      next.action =
        task.status === "completed"
          ? createUpdateAction(
              scopedActionApi,
              id,
              { status: "completed", completedAt: task.completedAt },
              { status: "pending", completedAt: null },
            )
          : createCompleteAction(scopedActionApi, task as Task);
      record = next;
      retainedActionsRef.current.set(fingerprint, record);
    }

    const outcome = await performRetainedAction(operation, undoManager, record);
    settleRetainedMutation(retainedActionsRef.current, fingerprint, outcome);
    if (task.status !== "completed" && isTaskMutationApplied(outcome)) playSound("complete");
    return outcome;
  };

  const handleSelectTask = (id: string) => {
    setSelectedTaskId(id);
  };

  const handleCloseDetail = () => {
    setSelectedTaskId(null);
  };

  const handleUpdateTask = async (
    id: string,
    input: Parameters<typeof updateTask>[1],
  ): Promise<TaskMutationOutcome<Task>> => {
    const task = taskMap.get(id);
    if (!task) return updateTask(id, input);

    // Snapshot old fields for the keys being changed.
    const oldFields: Record<string, unknown> = {};
    for (const key of Object.keys(input)) {
      if (key === "tags") {
        oldFields.tags = task.tags.map((t) => t.name);
      } else {
        oldFields[key] = task[key as keyof Task];
      }
    }

    const fingerprint = JSON.stringify(["update", id, input]);
    let record = retainedActionsRef.current.get(fingerprint) as
      | RetainedActionRecord<Task>
      | undefined;
    if (!record) {
      const next = {} as RetainedActionRecord<Task>;
      const scopedActionApi = {
        ...actionApi,
        updateTask: async (
          taskId: string,
          changes: UpdateTaskInput,
          mutation?: ApplicationMutationOptions,
        ) => {
          const result = await updateTask(taskId, changes, mutation);
          next.outcome = result;
          return requireTaskMutationApplied(result).value;
        },
      };
      next.action = createUpdateAction(scopedActionApi, id, oldFields as UpdateTaskInput, input);
      record = next;
      retainedActionsRef.current.set(fingerprint, record);
    }
    const outcome = await performRetainedAction("tasks.update", undoManager, record);
    settleRetainedMutation(retainedActionsRef.current, fingerprint, outcome);
    return outcome;
  };

  const handleDeleteTask = async (id: string): Promise<TaskMutationOutcome<void>> => {
    const task = taskMap.get(id);
    let outcome: TaskMutationOutcome<void>;
    if (task) {
      const fingerprint = JSON.stringify(["delete", id]);
      let record = retainedActionsRef.current.get(fingerprint) as
        | RetainedActionRecord<void>
        | undefined;
      if (!record) {
        const next = {} as RetainedActionRecord<void>;
        const scopedActionApi = {
          ...actionApi,
          deleteTask: async (taskId: string, mutation?: ApplicationMutationOptions) => {
            const result = await deleteTask(taskId, mutation);
            next.outcome = withoutMutationValue(result);
            return requireTaskMutationApplied(result).value;
          },
        };
        next.action = createDeleteAction(scopedActionApi, task as Task);
        record = next;
        retainedActionsRef.current.set(fingerprint, record);
      }
      outcome = await performRetainedAction("tasks.delete", undoManager, record);
      settleRetainedMutation(retainedActionsRef.current, fingerprint, outcome);
    } else {
      outcome = withoutMutationValue(await deleteTask(id));
    }

    if (isTaskMutationApplied(outcome)) {
      playSound("delete");
      setSelectedTaskId(null);
    }
    return outcome;
  };

  const handleUpdateDueDate = useCallback(
    async (taskId: string, dueDate: string | null): Promise<TaskMutationOutcome<Task>> => {
      const task = taskMap.get(taskId);
      const newFields: UpdateTaskInput = dueDate
        ? { dueDate: new Date(dueDate).toISOString(), dueTime: false }
        : { dueDate: null, dueTime: false };

      if (!task) return updateTask(taskId, newFields);

      const oldFields: UpdateTaskInput = {
        dueDate: task.dueDate,
        dueTime: task.dueTime,
      };
      const fingerprint = JSON.stringify(["due-date", taskId, newFields]);
      let record = retainedActionsRef.current.get(fingerprint) as
        | RetainedActionRecord<Task>
        | undefined;
      if (!record) {
        const next = {} as RetainedActionRecord<Task>;
        const scopedActionApi = {
          ...actionApi,
          updateTask: async (
            id: string,
            changes: UpdateTaskInput,
            mutation?: ApplicationMutationOptions,
          ) => {
            const result = await updateTask(id, changes, mutation);
            next.outcome = result;
            return requireTaskMutationApplied(result).value;
          },
        };
        next.action = createUpdateAction(scopedActionApi, taskId, oldFields, newFields);
        record = next;
        retainedActionsRef.current.set(fingerprint, record);
      }
      const outcome = await performRetainedAction("tasks.update", undoManager, record);
      settleRetainedMutation(retainedActionsRef.current, fingerprint, outcome);
      return outcome;
    },
    [updateTask, undoManager, actionApi, taskMap],
  );

  const handleAddSubtask = useCallback(
    async (parentId: string, title: string): Promise<TaskMutationOutcome<Task>> => {
      const fingerprint = JSON.stringify(["subtask", parentId, title]);
      let retained = retainedSubtasksRef.current.get(fingerprint);
      if (!retained) {
        retained = {
          mutation: { idempotencyKey: generateOperationIdentity() },
          input: {
            title,
            priority: null,
            dueDate: null,
            dueTime: false,
            tags: [],
            projectId: selectedProjectId,
            parentId,
          },
        };
        retainedSubtasksRef.current.set(fingerprint, retained);
      }
      const outcome = await createTask(retained.input, retained.mutation);
      settleRetainedMutation(retainedSubtasksRef.current, fingerprint, outcome);
      return outcome;
    },
    [createTask, selectedProjectId],
  );

  const handleIndent = useCallback(
    async (id: string): Promise<TaskMutationOutcome<Task>> => {
      const fingerprint = JSON.stringify(["indent", id]);
      const outcome = await indentTask(
        id,
        retainedMutationFor(retainedLeafMutationsRef.current, fingerprint),
      );
      settleRetainedMutation(retainedLeafMutationsRef.current, fingerprint, outcome);
      return outcome;
    },
    [indentTask],
  );

  const handleOutdent = useCallback(
    async (id: string): Promise<TaskMutationOutcome<Task>> => {
      const fingerprint = JSON.stringify(["outdent", id]);
      const outcome = await outdentTask(
        id,
        retainedMutationFor(retainedLeafMutationsRef.current, fingerprint),
      );
      settleRetainedMutation(retainedLeafMutationsRef.current, fingerprint, outcome);
      return outcome;
    },
    [outdentTask],
  );

  const handleReorder = useCallback(
    async (orderedIds: string[]): Promise<TaskMutationOutcome<void>> => {
      const fingerprint = JSON.stringify(["reorder", orderedIds]);
      const outcome = await reorderTasks(
        orderedIds,
        retainedMutationFor(retainedLeafMutationsRef.current, fingerprint),
      );
      settleRetainedMutation(retainedLeafMutationsRef.current, fingerprint, outcome);
      return outcome;
    },
    [reorderTasks],
  );

  const selectedTask = selectedTaskId ? (taskMap.get(selectedTaskId) ?? null) : null;

  return {
    selectedTaskId,
    setSelectedTaskId,
    selectedTask,
    handleCreateTask,
    handleToggleTask,
    handleSelectTask,
    handleCloseDetail,
    handleUpdateTask,
    handleDeleteTask,
    handleUpdateDueDate,
    handleAddSubtask,
    handleIndent,
    handleOutdent,
    handleReorder,
  };
}
