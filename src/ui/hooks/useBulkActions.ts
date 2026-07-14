import { useMemo } from "react";
import { useTaskContext } from "../context/TaskContext.js";
import { useUndoContext } from "../context/UndoContext.js";
import { useSoundEffect } from "./useSoundEffect.js";
import {
  createBulkCompleteAction,
  createBulkDeleteAction,
  createBulkUpdateAction,
} from "../../core/actions.js";
import { addTaskRelation, listTaskRelations } from "../api/tasks.js";
import type { Task, CreateTaskInput, UpdateTaskInput } from "../../core/types.js";
import {
  durablyAcknowledgedTaskMutation,
  isTaskMutationApplied,
  requireTaskMutationApplied,
  taskMutationErrorOutcome,
  type PendingTaskMutation,
  type TaskMutationOperation,
  type TaskMutationOutcome,
} from "../task-mutations.js";

async function performBulkOutcomeAction<T>(
  operation: TaskMutationOperation,
  perform: (capture: (outcome: TaskMutationOutcome<T>) => void) => Promise<void>,
): Promise<TaskMutationOutcome<T>> {
  let captured: TaskMutationOutcome<T> | undefined;
  try {
    await perform((outcome) => {
      captured = outcome;
    });
  } catch (error) {
    return captured ?? taskMutationErrorOutcome<T>(operation, error);
  }
  return (
    captured ??
    taskMutationErrorOutcome<T>(operation, new Error("The bulk mutation returned no outcome"))
  );
}

export function useBulkActions(multiSelectedIds: Set<string>, clearSelection: () => void) {
  const {
    state,
    completeManyTasks,
    deleteManyTasks,
    updateManyTasks,
    updateTask,
    createTask,
    restoreTask,
    completeTask,
    deleteTask,
    refreshTasks,
  } = useTaskContext();
  const { undoManager } = useUndoContext();
  const playSound = useSoundEffect();

  // Command bridge rejects only non-applied outcomes. A known commit pending
  // persistence remains undoable, but is never represented as a durable save.
  const actionApi = useMemo(
    () => ({
      completeTask: async (id: string) => {
        requireTaskMutationApplied(await completeTask(id));
      },
      deleteTask: async (id: string) => {
        requireTaskMutationApplied(await deleteTask(id));
      },
      updateTask: async (id: string, input: UpdateTaskInput) => {
        requireTaskMutationApplied(await updateTask(id, input));
      },
      createTask: async (input: CreateTaskInput) => {
        requireTaskMutationApplied(await createTask(input));
      },
      restoreTask: async (task: Task) => {
        requireTaskMutationApplied(await restoreTask(task));
      },
      listTaskRelations,
      addTaskRelation,
      completeManyTasks: async (ids: string[]) => {
        requireTaskMutationApplied(await completeManyTasks(ids));
      },
      deleteManyTasks: async (ids: string[]) => {
        requireTaskMutationApplied(await deleteManyTasks(ids));
      },
      updateManyTasks: async (ids: string[], changes: UpdateTaskInput) => {
        requireTaskMutationApplied(await updateManyTasks(ids, changes));
      },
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
      completeManyTasks,
      deleteManyTasks,
      updateManyTasks,
      refreshTasks,
    ],
  );

  const handleBulkComplete = async (): Promise<TaskMutationOutcome<Task[]>> => {
    const ids = Array.from(multiSelectedIds);
    const tasks = ids.map((id) => state.tasks.find((t) => t.id === id)).filter(Boolean) as Task[];
    const outcome =
      tasks.length > 0
        ? await performBulkOutcomeAction<Task[]>("tasks.bulkComplete", async (capture) => {
            const scopedActionApi = {
              ...actionApi,
              completeManyTasks: async (taskIds: string[]) => {
                const result = await completeManyTasks(taskIds);
                capture(result);
                requireTaskMutationApplied(result);
              },
            };
            await undoManager.perform(createBulkCompleteAction(scopedActionApi, tasks));
          })
        : await completeManyTasks(ids);

    if (isTaskMutationApplied(outcome)) {
      playSound("complete");
      clearSelection();
    }
    return outcome;
  };

  const handleBulkDelete = async (): Promise<TaskMutationOutcome<void>> => {
    const ids = Array.from(multiSelectedIds);
    const tasks = ids.map((id) => state.tasks.find((t) => t.id === id)).filter(Boolean) as Task[];
    const outcome =
      tasks.length > 0
        ? await performBulkOutcomeAction<void>("tasks.bulkDelete", async (capture) => {
            const scopedActionApi = {
              ...actionApi,
              deleteManyTasks: async (taskIds: string[]) => {
                const result = await deleteManyTasks(taskIds);
                capture(result);
                requireTaskMutationApplied(result);
              },
            };
            await undoManager.perform(createBulkDeleteAction(scopedActionApi, tasks));
          })
        : await deleteManyTasks(ids);

    if (isTaskMutationApplied(outcome)) {
      playSound("delete");
      clearSelection();
    }
    return outcome;
  };

  const handleBulkMoveToProject = async (
    projectId: string | null,
  ): Promise<TaskMutationOutcome<Task[]>> => {
    const ids = Array.from(multiSelectedIds);
    const tasks = ids.map((id) => state.tasks.find((t) => t.id === id)).filter(Boolean) as Task[];
    const outcome =
      tasks.length > 0
        ? await performBulkOutcomeAction<Task[]>("tasks.bulkUpdate", async (capture) => {
            const scopedActionApi = {
              ...actionApi,
              updateManyTasks: async (taskIds: string[], changes: UpdateTaskInput) => {
                const result = await updateManyTasks(taskIds, changes);
                capture(result);
                requireTaskMutationApplied(result);
              },
            };
            await undoManager.perform(
              createBulkUpdateAction(scopedActionApi, tasks, { projectId }),
            );
          })
        : await updateManyTasks(ids, { projectId });

    if (isTaskMutationApplied(outcome)) clearSelection();
    return outcome;
  };

  const handleBulkAddTag = async (tag: string): Promise<TaskMutationOutcome<Task[]>> => {
    // Per-task loop with different tag sets — too complex for a single undo action.
    const ids = Array.from(multiSelectedIds);
    const updated: Task[] = [];
    let pendingOutcome: PendingTaskMutation | null = null;
    for (const id of ids) {
      const task = state.tasks.find((candidate) => candidate.id === id);
      if (!task) continue;
      const existingTags = task.tags.map((taskTag) => taskTag.name);
      if (existingTags.includes(tag)) {
        updated.push(task);
        continue;
      }

      const outcome = await updateTask(id, { tags: [...existingTags, tag] });
      if (!isTaskMutationApplied(outcome)) return outcome;
      if (outcome.state === "committed-persistence-pending") pendingOutcome = outcome;
      else updated.push(outcome.value);
    }

    const outcome: TaskMutationOutcome<Task[]> =
      pendingOutcome ?? durablyAcknowledgedTaskMutation("tasks.bulkUpdate", updated);
    clearSelection();
    return outcome;
  };

  return {
    handleBulkComplete,
    handleBulkDelete,
    handleBulkMoveToProject,
    handleBulkAddTag,
  };
}
