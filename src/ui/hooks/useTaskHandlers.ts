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
  durablyAcknowledgedTaskMutation,
  isTaskMutationApplied,
  requireTaskMutationApplied,
  taskMutationErrorOutcome,
  type TaskMutationOperation,
  type TaskMutationOutcome,
} from "../task-mutations.js";
import { recordError } from "../errors/error-log.js";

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

async function performOutcomeAction<T>(
  operation: TaskMutationOperation,
  perform: (capture: (outcome: TaskMutationOutcome<T>) => void) => Promise<void>,
): Promise<TaskMutationOutcome<T>> {
  let captured: TaskMutationOutcome<T> | undefined;
  try {
    await perform((outcome) => {
      captured = outcome;
    });
  } catch (error) {
    if (captured) return captured;
    recordError(operation, error);
    return taskMutationErrorOutcome<T>(operation, error);
  }

  return (
    captured ??
    taskMutationErrorOutcome<T>(operation, new Error("The task mutation returned no outcome"))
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
    const outcome = await performOutcomeAction<Task>(operation, async (capture) => {
      const scopedActionApi = {
        ...actionApi,
        updateTask: async (taskId: string, input: UpdateTaskInput) => {
          const result = await updateTask(taskId, input);
          capture(result);
          requireTaskMutationApplied(result);
        },
        completeTask: async (taskId: string) => {
          const result = await completeTask(taskId);
          capture(result);
          requireTaskMutationApplied(result);
        },
      };

      if (task.status === "completed") {
        await undoManager.perform(
          createUpdateAction(
            scopedActionApi,
            id,
            { status: "completed", completedAt: task.completedAt },
            { status: "pending", completedAt: null },
          ),
        );
      } else {
        await undoManager.perform(createCompleteAction(scopedActionApi, task as Task));
      }
    });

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

    return performOutcomeAction<Task>("tasks.update", async (capture) => {
      const scopedActionApi = {
        ...actionApi,
        updateTask: async (taskId: string, changes: UpdateTaskInput) => {
          const result = await updateTask(taskId, changes);
          capture(result);
          requireTaskMutationApplied(result);
        },
      };
      await undoManager.perform(
        createUpdateAction(scopedActionApi, id, oldFields as UpdateTaskInput, input),
      );
    });
  };

  const handleDeleteTask = async (id: string): Promise<TaskMutationOutcome<void>> => {
    const task = taskMap.get(id);
    const outcome = task
      ? await performOutcomeAction<void>("tasks.delete", async (capture) => {
          const scopedActionApi = {
            ...actionApi,
            deleteTask: async (taskId: string) => {
              const result = await deleteTask(taskId);
              capture(result);
              requireTaskMutationApplied(result);
            },
          };
          await undoManager.perform(createDeleteAction(scopedActionApi, task as Task));
        })
      : await deleteTask(id);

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
      return performOutcomeAction<Task>("tasks.update", async (capture) => {
        const scopedActionApi = {
          ...actionApi,
          updateTask: async (id: string, changes: UpdateTaskInput) => {
            const result = await updateTask(id, changes);
            capture(result);
            requireTaskMutationApplied(result);
          },
        };
        await undoManager.perform(
          createUpdateAction(scopedActionApi, taskId, oldFields, newFields),
        );
      });
    },
    [updateTask, undoManager, actionApi, taskMap],
  );

  const handleAddSubtask = useCallback(
    async (parentId: string, title: string): Promise<TaskMutationOutcome<Task>> =>
      createTask({
        title,
        priority: null,
        dueDate: null,
        dueTime: false,
        tags: [],
        projectId: selectedProjectId,
        parentId,
      }),
    [createTask, selectedProjectId],
  );

  const handleIndent = useCallback(
    async (id: string): Promise<TaskMutationOutcome<Task>> => {
      try {
        const task = await indentTask(id);
        await refreshTasks();
        return durablyAcknowledgedTaskMutation("tasks.indent", task);
      } catch (error) {
        recordError("tasks.indent", error);
        const outcome = taskMutationErrorOutcome<Task>("tasks.indent", error);
        await refreshTasks();
        return outcome;
      }
    },
    [refreshTasks],
  );

  const handleOutdent = useCallback(
    async (id: string): Promise<TaskMutationOutcome<Task>> => {
      try {
        const task = await outdentTask(id);
        await refreshTasks();
        return durablyAcknowledgedTaskMutation("tasks.outdent", task);
      } catch (error) {
        recordError("tasks.outdent", error);
        const outcome = taskMutationErrorOutcome<Task>("tasks.outdent", error);
        await refreshTasks();
        return outcome;
      }
    },
    [refreshTasks],
  );

  const handleReorder = useCallback(
    async (orderedIds: string[]): Promise<TaskMutationOutcome<void>> => {
      try {
        await reorderTasks(orderedIds);
        await refreshTasks();
        return durablyAcknowledgedTaskMutation("tasks.reorder", undefined);
      } catch (error) {
        recordError("tasks.reorder", error);
        const outcome = taskMutationErrorOutcome<void>("tasks.reorder", error);
        await refreshTasks();
        return outcome;
      }
    },
    [refreshTasks],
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
