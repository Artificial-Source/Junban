import React, {
  createContext,
  useContext,
  useReducer,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
import type { ApplicationMutationOptions } from "../../application/operations.js";
import type { Task, CreateTaskInput, UpdateTaskInput } from "../../core/types.js";
import {
  completeManyTasks as completeManyTasksApi,
  completeTask as completeTaskApi,
  createTask as createTaskApi,
  deleteManyTasks as deleteManyTasksApi,
  deleteTask as deleteTaskApi,
  listTasks,
  restoreTask as restoreTaskApi,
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
  updateTask: (id: string, input: UpdateTaskInput) => Promise<TaskMutationOutcome<Task>>;
  completeTask: (id: string) => Promise<TaskMutationOutcome<Task>>;
  deleteTask: (id: string) => Promise<TaskMutationOutcome<void>>;
  restoreTask: (task: Task) => Promise<TaskMutationOutcome<Task>>;
  completeManyTasks: (ids: string[]) => Promise<TaskMutationOutcome<Task[]>>;
  deleteManyTasks: (ids: string[]) => Promise<TaskMutationOutcome<void>>;
  updateManyTasks: (
    ids: string[],
    changes: UpdateTaskInput,
  ) => Promise<TaskMutationOutcome<Task[]>>;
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

  const refreshTasks = useCallback(async (): Promise<TaskRefreshOutcome> => {
    const wasInitialLoad = !hasLoadedRef.current;
    return measureAsync("junban:tasks-refresh", async () => {
      dispatch({ type: "LOAD_START" });
      try {
        const tasks = await listTasks();
        hasLoadedRef.current = true;
        dispatch({ type: "LOAD_SUCCESS", tasks });

        if (!initialLoadMeasuredRef.current) {
          initialLoadMeasuredRef.current = true;
          markPerf("junban:startup-ready");
          endNamedPerfSpan("junban:startup", { taskCount: tasks.length });
        }
        return { state: "loaded", tasks };
      } catch (err) {
        const error = reportTaskReadError(err);
        dispatch({ type: "LOAD_ERROR", error });
        return { state: "failed", error, initial: wasInitialLoad };
      }
    });
  }, []);

  /** Reconcile a known commit by reading state; never repeat the domain mutation. */
  const reconcilePendingMutation = useCallback(async () => {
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
          dispatch({ type: "TASK_ADDED", task });
          return durablyAcknowledgedTaskMutation("tasks.create", task);
        } catch (err) {
          const outcome = reportTaskMutationError<Task>("tasks.create", err);
          if (outcome.state === "committed-persistence-pending") {
            await reconcilePendingMutation();
          }
          return outcome;
        }
      }),
    [reconcilePendingMutation],
  );

  const updateTask = useCallback(
    async (id: string, input: UpdateTaskInput): Promise<TaskMutationOutcome<Task>> => {
      try {
        const task = await updateTaskApi(id, input);
        dispatch({ type: "TASK_UPDATED", task });
        return durablyAcknowledgedTaskMutation("tasks.update", task);
      } catch (err) {
        const outcome = reportTaskMutationError<Task>("tasks.update", err);
        if (outcome.state === "committed-persistence-pending") {
          await reconcilePendingMutation();
        }
        return outcome;
      }
    },
    [reconcilePendingMutation],
  );

  const completeTask = useCallback(
    async (id: string): Promise<TaskMutationOutcome<Task>> =>
      measureAsync("junban:task-complete", async () => {
        try {
          const task = await completeTaskApi(id);
          // Keep the exact committed value even when recurrence reconciliation later fails.
          dispatch({ type: "TASK_UPDATED", task });
          if (task.recurrence) await refreshTasks();
          return durablyAcknowledgedTaskMutation("tasks.complete", task);
        } catch (err) {
          const outcome = reportTaskMutationError<Task>("tasks.complete", err);
          if (outcome.state === "committed-persistence-pending") {
            await reconcilePendingMutation();
          }
          return outcome;
        }
      }),
    [reconcilePendingMutation, refreshTasks],
  );

  const deleteTask = useCallback(
    async (id: string): Promise<TaskMutationOutcome<void>> => {
      try {
        const value = await deleteTaskApi(id);
        dispatch({ type: "TASK_REMOVED", id });
        return durablyAcknowledgedTaskMutation("tasks.delete", value);
      } catch (err) {
        const outcome = reportTaskMutationError<void>("tasks.delete", err);
        if (outcome.state === "committed-persistence-pending") {
          await reconcilePendingMutation();
        }
        return outcome;
      }
    },
    [reconcilePendingMutation],
  );

  const restoreTask = useCallback(
    async (task: Task): Promise<TaskMutationOutcome<Task>> => {
      try {
        const restored = await restoreTaskApi(task);
        dispatch({ type: "TASK_ADDED", task: restored });
        return durablyAcknowledgedTaskMutation("tasks.restore", restored);
      } catch (err) {
        const outcome = reportTaskMutationError<Task>("tasks.restore", err);
        if (outcome.state === "committed-persistence-pending") {
          await reconcilePendingMutation();
        }
        return outcome;
      }
    },
    [reconcilePendingMutation],
  );

  const completeManyTasks = useCallback(
    async (ids: string[]): Promise<TaskMutationOutcome<Task[]>> => {
      try {
        const tasks = await completeManyTasksApi(ids);
        dispatch({ type: "TASKS_UPDATED", tasks });
        if (tasks.some((task) => task.recurrence)) await refreshTasks();
        return durablyAcknowledgedTaskMutation("tasks.bulkComplete", tasks);
      } catch (err) {
        const outcome = reportTaskMutationError<Task[]>("tasks.bulkComplete", err);
        if (outcome.state === "committed-persistence-pending") {
          await reconcilePendingMutation();
        }
        return outcome;
      }
    },
    [reconcilePendingMutation, refreshTasks],
  );

  const deleteManyTasks = useCallback(
    async (ids: string[]): Promise<TaskMutationOutcome<void>> => {
      try {
        const value = await deleteManyTasksApi(ids);
        dispatch({ type: "TASKS_REMOVED", ids });
        return durablyAcknowledgedTaskMutation("tasks.bulkDelete", value);
      } catch (err) {
        const outcome = reportTaskMutationError<void>("tasks.bulkDelete", err);
        if (outcome.state === "committed-persistence-pending") {
          await reconcilePendingMutation();
        }
        return outcome;
      }
    },
    [reconcilePendingMutation],
  );

  const updateManyTasks = useCallback(
    async (ids: string[], changes: UpdateTaskInput): Promise<TaskMutationOutcome<Task[]>> => {
      try {
        const tasks = await updateManyTasksApi(ids, changes);
        dispatch({ type: "TASKS_UPDATED", tasks });
        return durablyAcknowledgedTaskMutation("tasks.bulkUpdate", tasks);
      } catch (err) {
        const outcome = reportTaskMutationError<Task[]>("tasks.bulkUpdate", err);
        if (outcome.state === "committed-persistence-pending") {
          await reconcilePendingMutation();
        }
        return outcome;
      }
    },
    [reconcilePendingMutation],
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
      deleteManyTasks,
      updateManyTasks,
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
      deleteManyTasks,
      updateManyTasks,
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
