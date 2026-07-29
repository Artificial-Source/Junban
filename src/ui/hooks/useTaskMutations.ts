/**
 * Task mutation helpers bound to the workspace context.
 * Each helper mints one operation ID, runs the mutation, and tracks undo.
 */
import { useCallback } from "react";
import type {
  CreateTaskRequest,
  PatchTaskRequest,
  MoveTaskRequest,
  ReorderTasksRequest,
  BulkTasksRequest,
  QuickEntryDto,
} from "../api/client";
import {
  createTask as createTaskApi,
  patchTask as patchTaskApi,
  deleteTask as deleteTaskApi,
  completeTask as completeTaskApi,
  uncompleteTask as uncompleteTaskApi,
  cancelTask as cancelTaskApi,
  reopenTask as reopenTaskApi,
  moveTask as moveTaskApi,
  reorderTasks as reorderTasksApi,
  bulkTasks as bulkTasksApi,
  parseQuickEntry as parseQuickEntryApi,
  applyTemplate as applyTemplateApi,
} from "../api/client";
import { useWorkspace } from "../context/WorkspaceContext";

export function useTaskMutations() {
  const { runMutation } = useWorkspace();

  const createTask = useCallback(
    async (body: CreateTaskRequest, undoLabel?: string) =>
      runMutation((opId) => createTaskApi(body, opId), {
        undoLabel: undoLabel ?? "Create task",
        successToast: "Task created",
      }),
    [runMutation],
  );

  const createFromQuickEntry = useCallback(
    async (parsed: QuickEntryDto, defaults?: Partial<CreateTaskRequest>) => {
      const body: CreateTaskRequest = {
        title: parsed.title,
        priority: parsed.priority ?? null,
        due_date: parsed.due_date ?? null,
        deadline: parsed.deadline ?? null,
        someday: parsed.someday,
        estimated_minutes: parsed.estimated_minutes ?? null,
        dread: parsed.dread ?? null,
        recurrence_rule: parsed.recurrence_rule ?? null,
        ...defaults,
      };
      return runMutation((opId) => createTaskApi(body, opId), {
        undoLabel: "Create task",
        successToast: "Task created",
      });
    },
    [runMutation],
  );

  const patchTask = useCallback(
    async (taskId: string, body: PatchTaskRequest, undoLabel?: string) =>
      runMutation((opId) => patchTaskApi(taskId, body, opId), {
        undoLabel: undoLabel ?? "Edit task",
        successToast: "Task updated",
      }),
    [runMutation],
  );

  const deleteTask = useCallback(
    async (taskId: string) =>
      runMutation((opId) => deleteTaskApi(taskId, opId), {
        undoLabel: "Delete task",
        successToast: "Task deleted",
      }),
    [runMutation],
  );

  const completeTask = useCallback(
    async (taskId: string) =>
      runMutation((opId) => completeTaskApi(taskId, opId), {
        undoLabel: "Complete task",
        successToast: "Task completed",
      }),
    [runMutation],
  );

  const uncompleteTask = useCallback(
    async (taskId: string) =>
      runMutation((opId) => uncompleteTaskApi(taskId, opId), {
        undoLabel: "Uncomplete task",
        successToast: "Task reopened",
      }),
    [runMutation],
  );

  const cancelTask = useCallback(
    async (taskId: string) =>
      runMutation((opId) => cancelTaskApi(taskId, opId), {
        undoLabel: "Cancel task",
        successToast: "Task cancelled",
      }),
    [runMutation],
  );

  const reopenTask = useCallback(
    async (taskId: string) =>
      runMutation((opId) => reopenTaskApi(taskId, opId), {
        undoLabel: "Reopen task",
        successToast: "Task reopened",
      }),
    [runMutation],
  );

  const moveTask = useCallback(
    async (taskId: string, body: MoveTaskRequest) =>
      runMutation((opId) => moveTaskApi(taskId, body, opId), {
        undoLabel: "Move task",
        successToast: "Task moved",
      }),
    [runMutation],
  );

  const reorderTasks = useCallback(
    async (body: ReorderTasksRequest) =>
      runMutation((opId) => reorderTasksApi(body, opId), {
        undoLabel: "Reorder tasks",
      }),
    [runMutation],
  );

  const bulkTasks = useCallback(
    async (body: BulkTasksRequest, undoLabel?: string) =>
      runMutation((opId) => bulkTasksApi(body, opId), {
        undoLabel: undoLabel ?? "Bulk action",
        successToast: `${body.task_ids.length} tasks updated`,
      }),
    [runMutation],
  );

  const parseQuickEntry = useCallback((input: string) => parseQuickEntryApi({ input }), []);

  const applyTemplate = useCallback(
    async (templateId: string, variables?: Array<{ name: string; value: string }>) =>
      runMutation((opId) => applyTemplateApi({ template_id: templateId, variables }, opId), {
        undoLabel: "Apply template",
        successToast: "Task created from template",
      }),
    [runMutation],
  );

  return {
    createTask,
    createFromQuickEntry,
    patchTask,
    deleteTask,
    completeTask,
    uncompleteTask,
    cancelTask,
    reopenTask,
    moveTask,
    reorderTasks,
    bulkTasks,
    parseQuickEntry,
    applyTemplate,
  };
}
