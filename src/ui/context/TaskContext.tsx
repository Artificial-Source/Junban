import React, {
  createContext,
  useContext,
  useReducer,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
import type {
  ApplicationMutationOptions,
  BulkTaskCompletionReceipt,
  BulkTaskDeleteReceipt,
  BulkTaskUpdateReceipt,
} from "../../application/operations.js";
import type { Task, CreateTaskInput, UpdateTaskInput } from "../../core/types.js";
import type {
  TaskCompletionDelta,
  TaskCompletionReceipt,
  TaskDeleteDelta,
  TaskDeleteReceipt,
  TaskUpdateDelta,
  TaskUpdateReceipt,
} from "../../core/tasks.js";
import {
  completeManyTasks as completeManyTasksApi,
  completeTask as completeTaskApi,
  createTask as createTaskApi,
  deleteManyTasks as deleteManyTasksApi,
  deleteTask as deleteTaskApi,
  indentTask as indentTaskApi,
  listTasks,
  outdentTask as outdentTaskApi,
  reorderTasks as reorderTasksApi,
  restoreTask as restoreTaskApi,
  undoTaskCompletion as undoTaskCompletionApi,
  undoTaskDelete as undoTaskDeleteApi,
  undoTaskUpdate as undoTaskUpdateApi,
  updateManyTasks as updateManyTasksApi,
  updateTask as updateTaskApi,
} from "../api/tasks.js";
import {
  durablyAcknowledgedTaskMutation,
  taskMutationErrorOutcome,
  type TaskMutationOperation,
  type TaskMutationOutcome,
} from "../task-mutations.js";
import { endNamedPerfSpan, markPerf, measureAsync } from "../../utils/perf.js";
import { getErrorMessage, recordError } from "../errors/error-log.js";

export type {
  AppliedTaskMutation,
  DurablyAcknowledgedTaskMutation,
  FailedTaskMutation,
  PendingTaskMutation,
  TaskMutationOperation,
  TaskMutationOutcome,
} from "../task-mutations.js";
export {
  isTaskMutationApplied,
  isTaskMutationDurablyAcknowledged,
  requireTaskMutationApplied,
  TaskMutationCommandError,
} from "../task-mutations.js";

export interface TaskState {
  tasks: Task[];
  /** True after at least one complete task snapshot has loaded successfully. */
  hasLoaded: boolean;
  loading: boolean;
  /** Blocks the task view only when no task snapshot has ever loaded. */
  loadError: string | null;
  /** A non-destructive read/reconciliation error after a snapshot has loaded. */
  refreshError: string | null;
}

export type TaskRefreshOutcome =
  | { state: "loaded"; tasks: Task[] }
  | { state: "failed"; error: string; initial: boolean };

type TaskAction =
  | { type: "LOAD_START" }
  | { type: "LOAD_SUCCESS"; tasks: Task[] }
  | { type: "LOAD_ERROR"; error: string }
  | { type: "LOAD_DISCARDED" }
  | { type: "TASK_ADDED"; task: Task }
  | { type: "TASK_UPDATED"; task: Task }
  | { type: "TASK_REMOVED"; id: string }
  | { type: "TASKS_UPDATED"; tasks: Task[] }
  | { type: "TASKS_REMOVED"; ids: string[] };

function taskReducer(state: TaskState, action: TaskAction): TaskState {
  switch (action.type) {
    case "LOAD_START":
      return {
        ...state,
        loading: true,
        ...(state.hasLoaded ? { refreshError: null } : { loadError: null }),
      };
    case "LOAD_SUCCESS":
      return {
        tasks: action.tasks,
        hasLoaded: true,
        loading: false,
        loadError: null,
        refreshError: null,
      };
    case "LOAD_ERROR":
      return state.hasLoaded
        ? { ...state, loading: false, refreshError: action.error }
        : { ...state, loading: false, loadError: action.error };
    case "LOAD_DISCARDED":
      return { ...state, loading: false };
    case "TASK_ADDED": {
      const existingIndex = state.tasks.findIndex((task) => task.id === action.task.id);
      if (existingIndex < 0) return { ...state, tasks: [...state.tasks, action.task] };
      return {
        ...state,
        tasks: state.tasks.map((task, index) => (index === existingIndex ? action.task : task)),
      };
    }
    case "TASK_UPDATED":
      return {
        ...state,
        tasks: state.tasks.map((task) => (task.id === action.task.id ? action.task : task)),
      };
    case "TASK_REMOVED":
      return {
        ...state,
        tasks: state.tasks.filter((task) => task.id !== action.id),
      };
    case "TASKS_UPDATED": {
      const updatedMap = new Map(action.tasks.map((task) => [task.id, task]));
      return {
        ...state,
        tasks: state.tasks.map((task) => updatedMap.get(task.id) ?? task),
      };
    }
    case "TASKS_REMOVED": {
      const removedIds = new Set(action.ids);
      return {
        ...state,
        tasks: state.tasks.filter((task) => !removedIds.has(task.id)),
      };
    }
    default:
      return state;
  }
}

export interface TaskContextValue {
  state: TaskState;
  createTask: (
    input: CreateTaskInput,
    mutation?: ApplicationMutationOptions,
  ) => Promise<TaskMutationOutcome<Task>>;
  updateTask: (
    id: string,
    input: UpdateTaskInput,
    mutation?: ApplicationMutationOptions,
  ) => Promise<TaskMutationOutcome<TaskUpdateReceipt>>;
  completeTask: (
    id: string,
    mutation?: ApplicationMutationOptions,
  ) => Promise<TaskMutationOutcome<TaskCompletionReceipt>>;
  deleteTask: (
    id: string,
    mutation?: ApplicationMutationOptions,
  ) => Promise<TaskMutationOutcome<TaskDeleteReceipt>>;
  restoreTask: (
    task: Task,
    mutation?: ApplicationMutationOptions,
  ) => Promise<TaskMutationOutcome<Task>>;
  completeManyTasks: (
    ids: string[],
    mutation?: ApplicationMutationOptions,
  ) => Promise<TaskMutationOutcome<BulkTaskCompletionReceipt>>;
  undoTaskCompletion: (
    delta: TaskCompletionDelta,
    mutation?: ApplicationMutationOptions,
  ) => Promise<TaskMutationOutcome<Task[]>>;
  undoTaskUpdate: (
    delta: TaskUpdateDelta,
    mutation?: ApplicationMutationOptions,
  ) => Promise<TaskMutationOutcome<Task[]>>;
  undoTaskDelete: (
    delta: TaskDeleteDelta,
    mutation?: ApplicationMutationOptions,
  ) => Promise<TaskMutationOutcome<Task[]>>;
  deleteManyTasks: (
    ids: string[],
    mutation?: ApplicationMutationOptions,
  ) => Promise<TaskMutationOutcome<BulkTaskDeleteReceipt>>;
  updateManyTasks: (
    ids: string[],
    changes: UpdateTaskInput,
    mutation?: ApplicationMutationOptions,
  ) => Promise<TaskMutationOutcome<BulkTaskUpdateReceipt>>;
  indentTask: (
    id: string,
    mutation?: ApplicationMutationOptions,
  ) => Promise<TaskMutationOutcome<Task>>;
  outdentTask: (
    id: string,
    mutation?: ApplicationMutationOptions,
  ) => Promise<TaskMutationOutcome<Task>>;
  reorderTasks: (
    orderedIds: string[],
    mutation?: ApplicationMutationOptions,
  ) => Promise<TaskMutationOutcome<void>>;
  refreshTasks: () => Promise<TaskRefreshOutcome>;
}

const TaskContext = createContext<TaskContextValue | null>(null);

function reportTaskReadError(err: unknown): string {
  recordError("tasks.refresh", err);
  return getErrorMessage(err);
}

function reportTaskMutationError<T>(
  operation: TaskMutationOperation,
  err: unknown,
): TaskMutationOutcome<T> {
  recordError(operation, err);
  return taskMutationErrorOutcome<T>(operation, err);
}

export function TaskProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(taskReducer, {
    tasks: [],
    hasLoaded: false,
    loading: true,
    loadError: null,
    refreshError: null,
  });
  const initialLoadMeasuredRef = useRef(false);
  const hasLoadedRef = useRef(false);
  const latestReadRequestRef = useRef(0);
  const appliedMutationEpochRef = useRef(0);

  const applyMutationAction = useCallback((action: TaskAction): void => {
    appliedMutationEpochRef.current += 1;
    dispatch(action);
  }, []);

  const refreshTasks = useCallback(async (): Promise<TaskRefreshOutcome> => {
    const request = ++latestReadRequestRef.current;
    const mutationEpoch = appliedMutationEpochRef.current;
    const wasInitialLoad = !hasLoadedRef.current;
    return measureAsync("junban:tasks-refresh", async () => {
      dispatch({ type: "LOAD_START" });
      try {
        const tasks = await listTasks();
        // An older read, or a read that began before a mutation was applied,
        // cannot replace the newer task snapshot.
        if (request === latestReadRequestRef.current) {
          if (mutationEpoch === appliedMutationEpochRef.current) {
            hasLoadedRef.current = true;
            dispatch({ type: "LOAD_SUCCESS", tasks });

            if (!initialLoadMeasuredRef.current) {
              initialLoadMeasuredRef.current = true;
              markPerf("junban:startup-ready");
              endNamedPerfSpan("junban:startup", { taskCount: tasks.length });
            }
          } else {
            dispatch({ type: "LOAD_DISCARDED" });
          }
        }
        return { state: "loaded", tasks };
      } catch (err) {
        const error = reportTaskReadError(err);
        if (request === latestReadRequestRef.current) {
          dispatch(
            mutationEpoch === appliedMutationEpochRef.current
              ? { type: "LOAD_ERROR", error }
              : { type: "LOAD_DISCARDED" },
          );
        }
        return { state: "failed", error, initial: wasInitialLoad };
      }
    });
  }, []);

  /** Reconcile a known commit by reading state; never repeat the domain mutation. */
  const reconcilePendingMutation = useCallback(async () => {
    // Fence reads that began before the gateway reported the known commit.
    appliedMutationEpochRef.current += 1;
    await refreshTasks();
  }, [refreshTasks]);

  const createTask = useCallback(
    async (
      input: CreateTaskInput,
      mutation?: ApplicationMutationOptions,
    ): Promise<TaskMutationOutcome<Task>> =>
      measureAsync("junban:task-create", async () => {
        try {
          const task = mutation ? await createTaskApi(input, mutation) : await createTaskApi(input);
          applyMutationAction({ type: "TASK_ADDED", task });
          return durablyAcknowledgedTaskMutation("tasks.create", task);
        } catch (err) {
          const outcome = reportTaskMutationError<Task>("tasks.create", err);
          if (outcome.state === "committed-persistence-pending") {
            await reconcilePendingMutation();
          }
          return outcome;
        }
      }),
    [applyMutationAction, reconcilePendingMutation],
  );

  const updateTask = useCallback(
    async (
      id: string,
      input: UpdateTaskInput,
      mutation?: ApplicationMutationOptions,
    ): Promise<TaskMutationOutcome<TaskUpdateReceipt>> => {
      try {
        const task = mutation
          ? await updateTaskApi(id, input, mutation)
          : await updateTaskApi(id, input);
        applyMutationAction({ type: "TASK_UPDATED", task });
        return durablyAcknowledgedTaskMutation("tasks.update", task);
      } catch (err) {
        const outcome = reportTaskMutationError<TaskUpdateReceipt>("tasks.update", err);
        if (outcome.state === "committed-persistence-pending") {
          await reconcilePendingMutation();
        }
        return outcome;
      }
    },
    [applyMutationAction, reconcilePendingMutation],
  );

  const completeTask = useCallback(
    async (
      id: string,
      mutation?: ApplicationMutationOptions,
    ): Promise<TaskMutationOutcome<TaskCompletionReceipt>> =>
      measureAsync("junban:task-complete", async () => {
        try {
          const task = mutation ? await completeTaskApi(id, mutation) : await completeTaskApi(id);
          // Keep the exact committed value even when recurrence reconciliation later fails.
          applyMutationAction({ type: "TASK_UPDATED", task });
          // Completion may cascade to descendants and create recurrence rows.
          await refreshTasks();
          return durablyAcknowledgedTaskMutation("tasks.complete", task);
        } catch (err) {
          const outcome = reportTaskMutationError<TaskCompletionReceipt>("tasks.complete", err);
          if (outcome.state === "committed-persistence-pending") {
            await reconcilePendingMutation();
          }
          return outcome;
        }
      }),
    [applyMutationAction, reconcilePendingMutation, refreshTasks],
  );

  const deleteTask = useCallback(
    async (
      id: string,
      mutation?: ApplicationMutationOptions,
    ): Promise<TaskMutationOutcome<TaskDeleteReceipt>> => {
      try {
        const value = mutation ? await deleteTaskApi(id, mutation) : await deleteTaskApi(id);
        applyMutationAction({ type: "TASKS_REMOVED", ids: value.tasks.map((task) => task.id) });
        return durablyAcknowledgedTaskMutation("tasks.delete", value);
      } catch (err) {
        const outcome = reportTaskMutationError<TaskDeleteReceipt>("tasks.delete", err);
        if (outcome.state === "committed-persistence-pending") {
          await reconcilePendingMutation();
        }
        return outcome;
      }
    },
    [applyMutationAction, reconcilePendingMutation],
  );

  const restoreTask = useCallback(
    async (
      task: Task,
      mutation?: ApplicationMutationOptions,
    ): Promise<TaskMutationOutcome<Task>> => {
      try {
        const restored = mutation
          ? await restoreTaskApi(task, mutation)
          : await restoreTaskApi(task);
        applyMutationAction({ type: "TASK_ADDED", task: restored });
        return durablyAcknowledgedTaskMutation("tasks.restore", restored);
      } catch (err) {
        const outcome = reportTaskMutationError<Task>("tasks.restore", err);
        if (outcome.state === "committed-persistence-pending") {
          await reconcilePendingMutation();
        }
        return outcome;
      }
    },
    [applyMutationAction, reconcilePendingMutation],
  );

  const completeManyTasks = useCallback(
    async (
      ids: string[],
      mutation?: ApplicationMutationOptions,
    ): Promise<TaskMutationOutcome<BulkTaskCompletionReceipt>> => {
      try {
        const receipt = mutation
          ? await completeManyTasksApi(ids, mutation)
          : await completeManyTasksApi(ids);
        applyMutationAction({ type: "TASKS_UPDATED", tasks: receipt.results });
        await refreshTasks();
        return durablyAcknowledgedTaskMutation("tasks.bulkComplete", receipt);
      } catch (err) {
        const outcome = reportTaskMutationError<BulkTaskCompletionReceipt>(
          "tasks.bulkComplete",
          err,
        );
        if (outcome.state === "committed-persistence-pending") {
          await reconcilePendingMutation();
        }
        return outcome;
      }
    },
    [applyMutationAction, reconcilePendingMutation, refreshTasks],
  );

  const undoTaskCompletion = useCallback(
    async (
      delta: TaskCompletionDelta,
      mutation?: ApplicationMutationOptions,
    ): Promise<TaskMutationOutcome<Task[]>> => {
      try {
        const tasks = mutation
          ? await undoTaskCompletionApi(delta, mutation)
          : await undoTaskCompletionApi(delta);
        applyMutationAction({ type: "TASKS_UPDATED", tasks });
        await refreshTasks();
        return durablyAcknowledgedTaskMutation("tasks.undoCompletion", tasks);
      } catch (err) {
        const outcome = reportTaskMutationError<Task[]>("tasks.undoCompletion", err);
        if (outcome.state === "committed-persistence-pending") {
          await reconcilePendingMutation();
        }
        return outcome;
      }
    },
    [applyMutationAction, reconcilePendingMutation, refreshTasks],
  );

  const undoTaskUpdate = useCallback(
    async (
      delta: TaskUpdateDelta,
      mutation?: ApplicationMutationOptions,
    ): Promise<TaskMutationOutcome<Task[]>> => {
      try {
        const tasks = mutation
          ? await undoTaskUpdateApi(delta, mutation)
          : await undoTaskUpdateApi(delta);
        applyMutationAction({ type: "TASKS_UPDATED", tasks });
        await refreshTasks();
        return durablyAcknowledgedTaskMutation("tasks.undoUpdate", tasks);
      } catch (err) {
        const outcome = reportTaskMutationError<Task[]>("tasks.undoUpdate", err);
        if (outcome.state === "committed-persistence-pending") {
          await reconcilePendingMutation();
        }
        return outcome;
      }
    },
    [applyMutationAction, reconcilePendingMutation, refreshTasks],
  );

  const undoTaskDelete = useCallback(
    async (
      delta: TaskDeleteDelta,
      mutation?: ApplicationMutationOptions,
    ): Promise<TaskMutationOutcome<Task[]>> => {
      try {
        const tasks = mutation
          ? await undoTaskDeleteApi(delta, mutation)
          : await undoTaskDeleteApi(delta);
        await refreshTasks();
        return durablyAcknowledgedTaskMutation("tasks.undoDelete", tasks);
      } catch (err) {
        const outcome = reportTaskMutationError<Task[]>("tasks.undoDelete", err);
        if (outcome.state === "committed-persistence-pending") {
          await reconcilePendingMutation();
        }
        return outcome;
      }
    },
    [reconcilePendingMutation, refreshTasks],
  );

  const deleteManyTasks = useCallback(
    async (
      ids: string[],
      mutation?: ApplicationMutationOptions,
    ): Promise<TaskMutationOutcome<BulkTaskDeleteReceipt>> => {
      try {
        const value = mutation
          ? await deleteManyTasksApi(ids, mutation)
          : await deleteManyTasksApi(ids);
        applyMutationAction({ type: "TASKS_REMOVED", ids: value.results.map((task) => task.id) });
        return durablyAcknowledgedTaskMutation("tasks.bulkDelete", value);
      } catch (err) {
        const outcome = reportTaskMutationError<BulkTaskDeleteReceipt>("tasks.bulkDelete", err);
        if (outcome.state === "committed-persistence-pending") {
          await reconcilePendingMutation();
        }
        return outcome;
      }
    },
    [applyMutationAction, reconcilePendingMutation],
  );

  const updateManyTasks = useCallback(
    async (
      ids: string[],
      changes: UpdateTaskInput,
      mutation?: ApplicationMutationOptions,
    ): Promise<TaskMutationOutcome<BulkTaskUpdateReceipt>> => {
      try {
        const receipt = mutation
          ? await updateManyTasksApi(ids, changes, mutation)
          : await updateManyTasksApi(ids, changes);
        applyMutationAction({ type: "TASKS_UPDATED", tasks: receipt.results });
        return durablyAcknowledgedTaskMutation("tasks.bulkUpdate", receipt);
      } catch (err) {
        const outcome = reportTaskMutationError<BulkTaskUpdateReceipt>("tasks.bulkUpdate", err);
        if (outcome.state === "committed-persistence-pending") {
          await reconcilePendingMutation();
        }
        return outcome;
      }
    },
    [applyMutationAction, reconcilePendingMutation],
  );

  const indentTask = useCallback(
    async (
      id: string,
      mutation?: ApplicationMutationOptions,
    ): Promise<TaskMutationOutcome<Task>> => {
      try {
        const task = mutation ? await indentTaskApi(id, mutation) : await indentTaskApi(id);
        applyMutationAction({ type: "TASK_UPDATED", task });
        return durablyAcknowledgedTaskMutation("tasks.indent", task);
      } catch (err) {
        const outcome = reportTaskMutationError<Task>("tasks.indent", err);
        if (outcome.state === "committed-persistence-pending") await reconcilePendingMutation();
        return outcome;
      }
    },
    [applyMutationAction, reconcilePendingMutation],
  );

  const outdentTask = useCallback(
    async (
      id: string,
      mutation?: ApplicationMutationOptions,
    ): Promise<TaskMutationOutcome<Task>> => {
      try {
        const task = mutation ? await outdentTaskApi(id, mutation) : await outdentTaskApi(id);
        applyMutationAction({ type: "TASK_UPDATED", task });
        return durablyAcknowledgedTaskMutation("tasks.outdent", task);
      } catch (err) {
        const outcome = reportTaskMutationError<Task>("tasks.outdent", err);
        if (outcome.state === "committed-persistence-pending") await reconcilePendingMutation();
        return outcome;
      }
    },
    [applyMutationAction, reconcilePendingMutation],
  );

  const reorderTasks = useCallback(
    async (
      orderedIds: string[],
      mutation?: ApplicationMutationOptions,
    ): Promise<TaskMutationOutcome<void>> => {
      try {
        const value = mutation
          ? await reorderTasksApi(orderedIds, mutation)
          : await reorderTasksApi(orderedIds);
        appliedMutationEpochRef.current += 1;
        await refreshTasks();
        return durablyAcknowledgedTaskMutation("tasks.reorder", value);
      } catch (err) {
        const outcome = reportTaskMutationError<void>("tasks.reorder", err);
        if (outcome.state === "committed-persistence-pending") await reconcilePendingMutation();
        return outcome;
      }
    },
    [reconcilePendingMutation, refreshTasks],
  );

  useEffect(() => {
    void refreshTasks();
  }, [refreshTasks]);

  const contextValue = useMemo<TaskContextValue>(
    () => ({
      state,
      createTask,
      updateTask,
      completeTask,
      deleteTask,
      restoreTask,
      completeManyTasks,
      undoTaskCompletion,
      undoTaskUpdate,
      undoTaskDelete,
      deleteManyTasks,
      updateManyTasks,
      indentTask,
      outdentTask,
      reorderTasks,
      refreshTasks,
    }),
    [
      state,
      createTask,
      updateTask,
      completeTask,
      deleteTask,
      restoreTask,
      completeManyTasks,
      undoTaskCompletion,
      undoTaskUpdate,
      undoTaskDelete,
      deleteManyTasks,
      updateManyTasks,
      indentTask,
      outdentTask,
      reorderTasks,
      refreshTasks,
    ],
  );

  return <TaskContext.Provider value={contextValue}>{children}</TaskContext.Provider>;
}

export function useTaskContext(): TaskContextValue {
  const ctx = useContext(TaskContext);
  if (!ctx) throw new Error("useTaskContext must be used within TaskProvider");
  return ctx;
}
