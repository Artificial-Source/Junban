import React, {
  createContext,
  useContext,
  useReducer,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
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
import { endNamedPerfSpan, markPerf, measureAsync } from "../../utils/perf.js";
import { getErrorMessage, recordError } from "../errors/error-log.js";

interface TaskState {
  tasks: Task[];
  loading: boolean;
  error: string | null;
}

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
      return { ...state, loading: true, error: null };
    case "LOAD_SUCCESS":
      return { tasks: action.tasks, loading: false, error: null };
    case "LOAD_ERROR":
      return { ...state, loading: false, error: action.error };
    case "TASK_ADDED":
      return { ...state, tasks: [...state.tasks, action.task] };
    case "TASK_UPDATED":
      return {
        ...state,
        tasks: state.tasks.map((t) => (t.id === action.task.id ? action.task : t)),
      };
    case "TASK_REMOVED":
      return {
        ...state,
        tasks: state.tasks.filter((t) => t.id !== action.id),
      };
    case "TASKS_UPDATED": {
      const updatedMap = new Map(action.tasks.map((t) => [t.id, t]));
      return {
        ...state,
        tasks: state.tasks.map((t) => updatedMap.get(t.id) ?? t),
      };
    }
    case "TASKS_REMOVED": {
      const removedIds = new Set(action.ids);
      return {
        ...state,
        tasks: state.tasks.filter((t) => !removedIds.has(t.id)),
      };
    }
    default:
      return state;
  }
}

interface TaskContextValue {
  state: TaskState;
  createTask: (input: CreateTaskInput) => Promise<void>;
  updateTask: (id: string, input: UpdateTaskInput) => Promise<void>;
  completeTask: (id: string) => Promise<void>;
  deleteTask: (id: string) => Promise<void>;
  restoreTask: (task: Task) => Promise<void>;
  completeManyTasks: (ids: string[]) => Promise<void>;
  deleteManyTasks: (ids: string[]) => Promise<void>;
  updateManyTasks: (ids: string[], changes: UpdateTaskInput) => Promise<void>;
  refreshTasks: () => Promise<void>;
}

const TaskContext = createContext<TaskContextValue | null>(null);

function reportTaskError(source: string, err: unknown, prefix?: string): string {
  recordError(source, err);
  const message = getErrorMessage(err);
  return prefix ? `${prefix}: ${message}` : message;
}

export function TaskProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(taskReducer, {
    tasks: [],
    loading: true,
    error: null,
  });
  const initialLoadMeasuredRef = useRef(false);

  const refreshTasks = useCallback(async () => {
    await measureAsync("junban:tasks-refresh", async () => {
      dispatch({ type: "LOAD_START" });
      try {
        const tasks = await listTasks();
        dispatch({ type: "LOAD_SUCCESS", tasks });

        if (!initialLoadMeasuredRef.current) {
          initialLoadMeasuredRef.current = true;
          markPerf("junban:startup-ready");
          endNamedPerfSpan("junban:startup", { taskCount: tasks.length });
        }
      } catch (err) {
        dispatch({ type: "LOAD_ERROR", error: reportTaskError("tasks.refresh", err) });
      }
    });
  }, []);

  const createTask = useCallback(async (input: CreateTaskInput) => {
    await measureAsync("junban:task-create", async () => {
      try {
        const task = await createTaskApi(input);
        dispatch({ type: "TASK_ADDED", task });
      } catch (err) {
        dispatch({
          type: "LOAD_ERROR",
          error: reportTaskError("tasks.create", err, "Failed to create task"),
        });
      }
    });
  }, []);

  const updateTask = useCallback(async (id: string, input: UpdateTaskInput) => {
    try {
      const task = await updateTaskApi(id, input);
      dispatch({ type: "TASK_UPDATED", task });
    } catch (err) {
      dispatch({
        type: "LOAD_ERROR",
        error: reportTaskError("tasks.update", err, "Failed to update task"),
      });
    }
  }, []);

  const completeTask = useCallback(
    async (id: string) => {
      await measureAsync("junban:task-complete", async () => {
        try {
          const task = await completeTaskApi(id);
          // If the task has recurrence, refresh to pick up the new occurrence
          if (task.recurrence) {
            await refreshTasks();
          } else {
            dispatch({ type: "TASK_UPDATED", task });
          }
        } catch (err) {
          dispatch({
            type: "LOAD_ERROR",
            error: reportTaskError("tasks.complete", err, "Failed to complete task"),
          });
        }
      });
    },
    [refreshTasks],
  );

  const deleteTask = useCallback(async (id: string) => {
    try {
      await deleteTaskApi(id);
      dispatch({ type: "TASK_REMOVED", id });
    } catch (err) {
      dispatch({
        type: "LOAD_ERROR",
        error: reportTaskError("tasks.delete", err, "Failed to delete task"),
      });
    }
  }, []);

  const restoreTask = useCallback(async (task: Task) => {
    try {
      const restored = await restoreTaskApi(task);
      dispatch({ type: "TASK_ADDED", task: restored });
    } catch (err) {
      dispatch({
        type: "LOAD_ERROR",
        error: reportTaskError("tasks.restore", err, "Failed to restore task"),
      });
    }
  }, []);

  const completeManyTasks = useCallback(
    async (ids: string[]) => {
      try {
        const tasks = await completeManyTasksApi(ids);
        // If any had recurrence, refresh all
        if (tasks.some((t) => t.recurrence)) {
          await refreshTasks();
        } else {
          dispatch({ type: "TASKS_UPDATED", tasks });
        }
      } catch (err) {
        dispatch({
          type: "LOAD_ERROR",
          error: reportTaskError("tasks.completeMany", err, "Failed to complete tasks"),
        });
      }
    },
    [refreshTasks],
  );

  const deleteManyTasks = useCallback(async (ids: string[]) => {
    try {
      await deleteManyTasksApi(ids);
      dispatch({ type: "TASKS_REMOVED", ids });
    } catch (err) {
      dispatch({
        type: "LOAD_ERROR",
        error: reportTaskError("tasks.deleteMany", err, "Failed to delete tasks"),
      });
    }
  }, []);

  const updateManyTasks = useCallback(async (ids: string[], changes: UpdateTaskInput) => {
    try {
      const tasks = await updateManyTasksApi(ids, changes);
      dispatch({ type: "TASKS_UPDATED", tasks });
    } catch (err) {
      dispatch({
        type: "LOAD_ERROR",
        error: reportTaskError("tasks.updateMany", err, "Failed to update tasks"),
      });
    }
  }, []);

  useEffect(() => {
    void refreshTasks();
  }, [refreshTasks]);

  const contextValue = useMemo(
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

export function useTaskContext() {
  const ctx = useContext(TaskContext);
  if (!ctx) throw new Error("useTaskContext must be used within TaskProvider");
  return ctx;
}
