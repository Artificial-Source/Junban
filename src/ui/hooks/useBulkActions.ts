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
import { requireTaskMutationApplied } from "../task-mutations.js";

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

  const handleBulkComplete = async () => {
    const ids = Array.from(multiSelectedIds);
    const tasks = ids.map((id) => state.tasks.find((t) => t.id === id)).filter(Boolean) as Task[];
    if (tasks.length > 0) {
      await undoManager.perform(createBulkCompleteAction(actionApi, tasks));
    } else {
      requireTaskMutationApplied(await completeManyTasks(ids));
    }
    playSound("complete");
    clearSelection();
  };

  const handleBulkDelete = async () => {
    const ids = Array.from(multiSelectedIds);
    const tasks = ids.map((id) => state.tasks.find((t) => t.id === id)).filter(Boolean) as Task[];
    if (tasks.length > 0) {
      await undoManager.perform(createBulkDeleteAction(actionApi, tasks));
    } else {
      requireTaskMutationApplied(await deleteManyTasks(ids));
    }
    playSound("delete");
    clearSelection();
  };

  const handleBulkMoveToProject = async (projectId: string | null) => {
    const ids = Array.from(multiSelectedIds);
    const tasks = ids.map((id) => state.tasks.find((t) => t.id === id)).filter(Boolean) as Task[];
    if (tasks.length > 0) {
      await undoManager.perform(createBulkUpdateAction(actionApi, tasks, { projectId }));
    } else {
      requireTaskMutationApplied(await updateManyTasks(ids, { projectId }));
    }
    clearSelection();
  };

  const handleBulkAddTag = async (tag: string) => {
    // Per-task loop with different tag sets — too complex for a single undo action
    const ids = Array.from(multiSelectedIds);
    for (const id of ids) {
      const task = state.tasks.find((t) => t.id === id);
      if (task) {
        const existingTags = task.tags.map((t) => t.name);
        if (!existingTags.includes(tag)) {
          requireTaskMutationApplied(await updateTask(id, { tags: [...existingTags, tag] }));
        }
      }
    }
    clearSelection();
  };

  return {
    handleBulkComplete,
    handleBulkDelete,
    handleBulkMoveToProject,
    handleBulkAddTag,
  };
}
