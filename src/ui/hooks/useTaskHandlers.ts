import { useState, useCallback, useMemo, useRef } from "react";
import { useTaskContext } from "../context/TaskContext.js";
import { useUndoContext } from "../context/UndoContext.js";
import { useSoundEffect } from "./useSoundEffect.js";
import {
  addTaskRelation,
  indentTask,
  listTaskRelations,
  outdentTask,
  reorderTasks,
} from "../api/tasks.js";
import {
  createCompleteAction,
  createDeleteAction,
  createUpdateAction,
} from "../../core/actions.js";
import type { ApplicationMutationOptions } from "../../application/operations.js";
import type { Task, CreateTaskInput, UpdateTaskInput } from "../../core/types.js";
import {
  isTaskMutationApplied,
  requireTaskMutationApplied,
  type TaskMutationOutcome,
} from "../task-mutations.js";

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

const RETAINED_CREATE_INPUT_LIMIT = 512;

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
  const { state, createTask, updateTask, completeTask, deleteTask, restoreTask, refreshTasks } =
    useTaskContext();
  const { undoManager } = useUndoContext();
  const playSound = useSoundEffect();
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const retainedCreateInputsRef = useRef(new Map<string, RetainedCreateInput>());

  // O(1) task lookups instead of O(n) per lookup
  const taskMap = useMemo(() => new Map(state.tasks.map((t) => [t.id, t])), [state.tasks]);

  // Command bridge: known-applied outcomes resolve (and may be undone), while
  // pre-commit/unknown failures reject so UndoManager never records false success.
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
      completeManyTasks: async () => {},
      deleteManyTasks: async () => {},
      updateManyTasks: async () => {},
      refreshTasks: async () => {
        await refreshTasks();
      },
    }),
    [completeTask, deleteTask, updateTask, createTask, restoreTask, refreshTasks],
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
        if (!mutation) requireTaskMutationApplied(outcome);
        if (isTaskMutationApplied(outcome)) playSound("create");
        return outcome;
      } finally {
        retained.active -= 1;
      }
    },
    [createTask, playSound, projects, selectedProjectId],
  );

  const handleToggleTask = async (id: string) => {
    const task = taskMap.get(id);
    if (!task) return;
    if (task.status === "completed") {
      // Uncomplete: wrap in update action so it's undoable
      await undoManager.perform(
        createUpdateAction(
          actionApi,
          id,
          { status: "completed", completedAt: task.completedAt },
          { status: "pending", completedAt: null },
        ),
      );
    } else {
      // Complete: wrap in complete action
      await undoManager.perform(createCompleteAction(actionApi, task as Task));
      playSound("complete");
    }
  };

  const handleSelectTask = (id: string) => {
    setSelectedTaskId(id);
  };

  const handleCloseDetail = () => {
    setSelectedTaskId(null);
  };

  const handleUpdateTask = async (id: string, input: Parameters<typeof updateTask>[1]) => {
    const task = taskMap.get(id);
    if (!task) {
      // Fallback: no snapshot available, just update without undo
      requireTaskMutationApplied(await updateTask(id, input));
      return;
    }
    // Snapshot old fields for the keys being changed
    const oldFields: Record<string, unknown> = {};
    for (const key of Object.keys(input)) {
      if (key === "tags") {
        oldFields.tags = task.tags.map((t) => t.name);
      } else {
        oldFields[key] = task[key as keyof Task];
      }
    }
    await undoManager.perform(
      createUpdateAction(actionApi, id, oldFields as UpdateTaskInput, input),
    );
  };

  const handleDeleteTask = async (id: string) => {
    const task = taskMap.get(id);
    if (task) {
      await undoManager.perform(createDeleteAction(actionApi, task as Task));
    } else {
      requireTaskMutationApplied(await deleteTask(id));
    }
    playSound("delete");
    setSelectedTaskId(null);
  };

  const handleUpdateDueDate = useCallback(
    async (taskId: string, dueDate: string | null) => {
      const task = taskMap.get(taskId);
      const newFields: UpdateTaskInput = dueDate
        ? { dueDate: new Date(dueDate).toISOString(), dueTime: false }
        : { dueDate: null, dueTime: false };

      if (task) {
        const oldFields: UpdateTaskInput = {
          dueDate: task.dueDate,
          dueTime: task.dueTime,
        };
        await undoManager.perform(createUpdateAction(actionApi, taskId, oldFields, newFields));
      } else {
        requireTaskMutationApplied(await updateTask(taskId, newFields));
      }
    },
    [updateTask, undoManager, actionApi, taskMap],
  );

  const handleAddSubtask = useCallback(
    async (parentId: string, title: string) => {
      requireTaskMutationApplied(
        await createTask({
          title,
          priority: null,
          dueDate: null,
          dueTime: false,
          tags: [],
          projectId: selectedProjectId,
          parentId,
        }),
      );
    },
    [createTask, selectedProjectId],
  );

  const handleIndent = useCallback(async (id: string) => {
    await indentTask(id);
  }, []);

  const handleOutdent = useCallback(async (id: string) => {
    await outdentTask(id);
  }, []);

  const handleReorder = useCallback(async (orderedIds: string[]) => {
    await reorderTasks(orderedIds);
  }, []);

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
