import { useCallback, useMemo, useRef, useState } from "react";
import { useTaskContext } from "../context/TaskContext.js";
import { useUndoContext } from "../context/UndoContext.js";
import { useSoundEffect } from "./useSoundEffect.js";
import {
  createBulkCompleteAction,
  createBulkDeleteAction,
  createBulkUpdateAction,
} from "../../core/actions.js";
import type { ApplicationMutationOptions } from "../../application/operations.js";
import type { UndoableAction } from "../../core/undo.js";
import { generateOperationIdentity } from "../../utils/ids.js";
import type { Task, UpdateTaskInput } from "../../core/types.js";
import {
  durablyAcknowledgedTaskMutation,
  isTaskMutationApplied,
  requireTaskMutationApplied,
  taskMutationErrorOutcome,
  type PendingTaskMutation,
  type TaskMutationOperation,
  type TaskMutationOutcome,
} from "../task-mutations.js";

interface RetainedBulkAction<T> {
  action: UndoableAction;
  outcome?: TaskMutationOutcome<T>;
}

interface RetainedTagBatch {
  updates: Array<{ taskId: string; tags: string[] }>;
  nextIndex: number;
  mutation?: ApplicationMutationOptions;
}

export interface BulkActionRecovery {
  message: string;
  actionLabel: string;
  focusCanRemainOnSelectedTasks: boolean;
  retry: () => Promise<TaskMutationOutcome<unknown>>;
}

function withoutMutationValue<T>(outcome: TaskMutationOutcome<T>): TaskMutationOutcome<void> {
  return outcome.state === "failed" ? outcome : { ...outcome, value: undefined };
}

function withBulkResults<T extends { results: Task[] }>(
  outcome: TaskMutationOutcome<T>,
): TaskMutationOutcome<Task[]> {
  return outcome.state === "failed" ? outcome : { ...outcome, value: outcome.value.results };
}

async function performBulkOutcomeAction<T>(
  operation: TaskMutationOperation,
  undoManager: { perform(action: UndoableAction): Promise<void> },
  record: RetainedBulkAction<T>,
): Promise<TaskMutationOutcome<T>> {
  record.outcome = undefined;
  try {
    await undoManager.perform(record.action);
  } catch (error) {
    return record.outcome ?? taskMutationErrorOutcome<T>(operation, error);
  }
  return (
    record.outcome ??
    taskMutationErrorOutcome<T>(operation, new Error("The bulk mutation returned no outcome"))
  );
}

export function useBulkActions(multiSelectedIds: Set<string>, clearSelection: () => void) {
  const {
    state,
    completeManyTasks,
    undoTaskCompletion,
    undoTaskUpdate,
    undoTaskDelete,
    deleteManyTasks,
    updateManyTasks,
    updateTask,
    completeTask,
    deleteTask,
    refreshTasks,
  } = useTaskContext();
  const { undoManager } = useUndoContext();
  const playSound = useSoundEffect();
  const retainedActionsRef = useRef(new Map<string, RetainedBulkAction<unknown>>());
  const retainedTagBatchesRef = useRef(new Map<string, RetainedTagBatch>());
  const pendingRef = useRef(false);
  const recoveryRef = useRef<BulkActionRecovery | null>(null);
  const [bulkMutationPending, setBulkMutationPending] = useState(false);
  const [bulkActionRecovery, setBulkActionRecovery] = useState<BulkActionRecovery | null>(null);

  const ownBulkAction = useCallback(
    async <T>(
      operation: TaskMutationOperation,
      actionLabel: string,
      focusCanRemainOnSelectedTasks: boolean,
      action: () => Promise<TaskMutationOutcome<T>>,
    ): Promise<TaskMutationOutcome<T>> => {
      const attempt = async (): Promise<TaskMutationOutcome<T>> => {
        if (pendingRef.current) {
          return taskMutationErrorOutcome<T>(
            operation,
            new Error("A bulk action is already saving"),
          );
        }

        pendingRef.current = true;
        const retryingRetainedAction = recoveryRef.current?.retry === attempt;
        if (!retryingRetainedAction) {
          recoveryRef.current = null;
          setBulkActionRecovery(null);
        }
        setBulkMutationPending(true);
        let outcome: TaskMutationOutcome<T>;
        try {
          try {
            outcome = await action();
          } catch (caught) {
            outcome = taskMutationErrorOutcome<T>(operation, caught);
          }

          if (isTaskMutationApplied(outcome)) {
            recoveryRef.current = null;
            setBulkActionRecovery(null);
          } else {
            const nextRecovery: BulkActionRecovery = {
              message: outcome.message,
              actionLabel: `Retry ${actionLabel}`,
              focusCanRemainOnSelectedTasks,
              retry: attempt as () => Promise<TaskMutationOutcome<unknown>>,
            };
            recoveryRef.current = nextRecovery;
            setBulkActionRecovery(nextRecovery);
          }
          return outcome;
        } finally {
          pendingRef.current = false;
          setBulkMutationPending(false);
        }
      };

      return attempt();
    },
    [],
  );

  const isBulkMutationPending = useCallback(() => pendingRef.current, []);
  const retryBulkAction = useCallback((): Promise<TaskMutationOutcome<unknown>> => {
    const retry = recoveryRef.current?.retry;
    return retry
      ? retry()
      : Promise.resolve(
          taskMutationErrorOutcome<unknown>(
            "tasks.bulkUpdate",
            new Error("No bulk action is available to retry"),
          ),
        );
  }, []);

  // Command bridge rejects only non-applied outcomes. A known commit pending
  // persistence remains undoable, but is never represented as a durable save.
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
      completeManyTasks: async (ids: string[], mutation?: ApplicationMutationOptions) =>
        requireTaskMutationApplied(await completeManyTasks(ids, mutation)).value,
      undoTaskCompletion: async (
        delta: import("../../core/tasks.js").TaskCompletionDelta,
        mutation?: ApplicationMutationOptions,
      ) => requireTaskMutationApplied(await undoTaskCompletion(delta, mutation)).value,
      undoTaskUpdate: async (
        delta: import("../../core/tasks.js").TaskUpdateDelta,
        mutation?: ApplicationMutationOptions,
      ) => requireTaskMutationApplied(await undoTaskUpdate(delta, mutation)).value,
      undoTaskDelete: async (
        delta: import("../../core/tasks.js").TaskDeleteDelta,
        mutation?: ApplicationMutationOptions,
      ) => requireTaskMutationApplied(await undoTaskDelete(delta, mutation)).value,
      deleteManyTasks: async (ids: string[], mutation?: ApplicationMutationOptions) =>
        requireTaskMutationApplied(await deleteManyTasks(ids, mutation)).value,
      updateManyTasks: async (
        ids: string[],
        changes: UpdateTaskInput,
        mutation?: ApplicationMutationOptions,
      ) => requireTaskMutationApplied(await updateManyTasks(ids, changes, mutation)).value,
      refreshTasks: async () => {
        await refreshTasks();
      },
    }),
    [
      completeTask,
      deleteTask,
      updateTask,
      completeManyTasks,
      undoTaskCompletion,
      undoTaskUpdate,
      undoTaskDelete,
      deleteManyTasks,
      updateManyTasks,
      refreshTasks,
    ],
  );

  const performBulkComplete = async (): Promise<TaskMutationOutcome<Task[]>> => {
    const ids = Array.from(multiSelectedIds);
    const tasks = ids.map((id) => state.tasks.find((t) => t.id === id)).filter(Boolean) as Task[];
    let outcome: TaskMutationOutcome<Task[]>;
    if (tasks.length > 0) {
      const fingerprint = JSON.stringify(["bulk-complete", ids]);
      let record = retainedActionsRef.current.get(fingerprint) as
        | RetainedBulkAction<Task[]>
        | undefined;
      if (!record) {
        const next = {} as RetainedBulkAction<Task[]>;
        const scopedActionApi = {
          ...actionApi,
          completeManyTasks: async (taskIds: string[], mutation?: ApplicationMutationOptions) => {
            const result = await completeManyTasks(taskIds, mutation);
            next.outcome = withBulkResults(result);
            return requireTaskMutationApplied(result).value;
          },
        };
        next.action = createBulkCompleteAction(scopedActionApi, tasks);
        record = next;
        retainedActionsRef.current.set(fingerprint, record);
      }
      outcome = await performBulkOutcomeAction("tasks.bulkComplete", undoManager, record);
      if (isTaskMutationApplied(outcome) || outcome.committed === false) {
        retainedActionsRef.current.delete(fingerprint);
      }
    } else {
      outcome = withBulkResults(await completeManyTasks(ids));
    }

    if (isTaskMutationApplied(outcome)) {
      playSound("complete");
      clearSelection();
    }
    return outcome;
  };

  const performBulkDelete = async (): Promise<TaskMutationOutcome<void>> => {
    const ids = Array.from(multiSelectedIds);
    const tasks = ids.map((id) => state.tasks.find((t) => t.id === id)).filter(Boolean) as Task[];
    let outcome: TaskMutationOutcome<void>;
    if (tasks.length > 0) {
      const fingerprint = JSON.stringify(["bulk-delete", ids]);
      let record = retainedActionsRef.current.get(fingerprint) as
        | RetainedBulkAction<void>
        | undefined;
      if (!record) {
        const next = {} as RetainedBulkAction<void>;
        const scopedActionApi = {
          ...actionApi,
          deleteManyTasks: async (taskIds: string[], mutation?: ApplicationMutationOptions) => {
            const result = await deleteManyTasks(taskIds, mutation);
            next.outcome = withoutMutationValue(result);
            return requireTaskMutationApplied(result).value;
          },
        };
        next.action = createBulkDeleteAction(scopedActionApi, tasks);
        record = next;
        retainedActionsRef.current.set(fingerprint, record);
      }
      outcome = await performBulkOutcomeAction("tasks.bulkDelete", undoManager, record);
      if (isTaskMutationApplied(outcome) || outcome.committed === false) {
        retainedActionsRef.current.delete(fingerprint);
      }
    } else {
      outcome = withoutMutationValue(await deleteManyTasks(ids));
    }

    if (isTaskMutationApplied(outcome)) {
      playSound("delete");
      clearSelection();
    }
    return outcome;
  };

  const performBulkMoveToProject = async (
    projectId: string | null,
  ): Promise<TaskMutationOutcome<Task[]>> => {
    const ids = Array.from(multiSelectedIds);
    const tasks = ids.map((id) => state.tasks.find((t) => t.id === id)).filter(Boolean) as Task[];
    let outcome: TaskMutationOutcome<Task[]>;
    if (tasks.length > 0) {
      const fingerprint = JSON.stringify(["bulk-update", ids, { projectId }]);
      let record = retainedActionsRef.current.get(fingerprint) as
        | RetainedBulkAction<Task[]>
        | undefined;
      if (!record) {
        const next = {} as RetainedBulkAction<Task[]>;
        const scopedActionApi = {
          ...actionApi,
          updateManyTasks: async (
            taskIds: string[],
            changes: UpdateTaskInput,
            mutation?: ApplicationMutationOptions,
          ) => {
            const result = await updateManyTasks(taskIds, changes, mutation);
            next.outcome = withBulkResults(result);
            return requireTaskMutationApplied(result).value;
          },
        };
        next.action = createBulkUpdateAction(scopedActionApi, tasks, { projectId });
        record = next;
        retainedActionsRef.current.set(fingerprint, record);
      }
      outcome = await performBulkOutcomeAction("tasks.bulkUpdate", undoManager, record);
      if (isTaskMutationApplied(outcome) || outcome.committed === false) {
        retainedActionsRef.current.delete(fingerprint);
      }
    } else {
      outcome = withBulkResults(await updateManyTasks(ids, { projectId }));
    }

    if (isTaskMutationApplied(outcome)) clearSelection();
    return outcome;
  };

  const performBulkAddTag = async (tag: string): Promise<TaskMutationOutcome<Task[]>> => {
    const normalized = tag.trim();
    if (!normalized) {
      return durablyAcknowledgedTaskMutation("tasks.bulkUpdate", []);
    }
    const ids = Array.from(multiSelectedIds);
    const fingerprint = JSON.stringify(["bulk-add-tag", ids, normalized.toLowerCase()]);
    let batch = retainedTagBatchesRef.current.get(fingerprint);
    if (!batch) {
      batch = {
        updates: ids.flatMap((id) => {
          const task = state.tasks.find((candidate) => candidate.id === id);
          if (!task) return [];
          const existingTags = task.tags.map((taskTag) => taskTag.name);
          return existingTags.some(
            (existingTag) => existingTag.toLowerCase() === normalized.toLowerCase(),
          )
            ? []
            : [{ taskId: task.id, tags: [...existingTags, normalized] }];
        }),
        nextIndex: 0,
      };
      retainedTagBatchesRef.current.set(fingerprint, batch);
    }

    const updated: Task[] = [];
    let pendingOutcome: PendingTaskMutation<Task[]> | null = null;
    while (batch.nextIndex < batch.updates.length) {
      const update = batch.updates[batch.nextIndex];
      batch.mutation ??= { idempotencyKey: generateOperationIdentity() };
      const outcome = await updateTask(update.taskId, { tags: update.tags }, batch.mutation);
      if (!isTaskMutationApplied(outcome)) {
        if (outcome.committed === false) batch.mutation = undefined;
        return outcome;
      }
      if (outcome.state === "committed-persistence-pending") {
        pendingOutcome = { ...outcome, value: [...updated, outcome.value] };
      } else updated.push(outcome.value);
      batch.nextIndex += 1;
      batch.mutation = undefined;
    }

    retainedTagBatchesRef.current.delete(fingerprint);
    const outcome: TaskMutationOutcome<Task[]> =
      pendingOutcome ?? durablyAcknowledgedTaskMutation("tasks.bulkUpdate", updated);
    clearSelection();
    return outcome;
  };

  const handleBulkComplete = () =>
    ownBulkAction("tasks.bulkComplete", "complete", false, performBulkComplete);
  const handleBulkDelete = () =>
    ownBulkAction("tasks.bulkDelete", "delete", false, performBulkDelete);
  const handleBulkMoveToProject = (projectId: string | null) =>
    ownBulkAction("tasks.bulkUpdate", "move", false, () => performBulkMoveToProject(projectId));
  const handleBulkAddTag = (tag: string) =>
    ownBulkAction("tasks.bulkUpdate", "tag", true, () => performBulkAddTag(tag));

  return {
    handleBulkComplete,
    handleBulkDelete,
    handleBulkMoveToProject,
    handleBulkAddTag,
    bulkMutationPending,
    bulkActionRecovery,
    retryBulkAction,
    isBulkMutationPending,
  };
}
