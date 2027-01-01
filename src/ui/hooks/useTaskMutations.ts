/**
 * Task mutation helpers bound to the workspace context.
 * Each helper mints one operation ID, runs the mutation, and tracks undo.
 *
 * Quick entry sends the typed text once; the owner parses it and saves its tags and task together.
 */
import { useCallback } from "react";
import type {
  AddRelationRequest,
  CaptureTaskRequest,
  CreateTaskRequest,
  PatchTaskRequest,
  MoveTaskRequest,
  ReorderTasksRequest,
  BulkTasksRequest,
  TaskDto,
} from "../api/client";
import {
  NetworkError,
  captureTask as captureTaskApi,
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
  taskFromCommittedEvent,
  applyTemplate as applyTemplateApi,
  addRelation as addRelationApi,
  removeRelation as removeRelationApi,
} from "../api/client";
import { useWorkspace } from "../context/WorkspaceContext";
import { appHref } from "../lib/routeLocation";
import { routeToPath, type AppRoute } from "./useRouting";

/** Pick the action offered by the rendered control, even if a newer task exists. */
export type ToggleTask = (id: string, displayedStatus: TaskDto["status"]) => Promise<boolean>;

export type CaptureResult =
  | { status: "confirmed" }
  | { status: "unconfirmed"; operationId: string }
  | { status: "rejected"; error: unknown };

export type PreparedCapture = {
  save: () => Promise<CaptureResult>;
};

type CaptureCallbacks = {
  onDispatch: (operationId: string) => void;
  onTaskSaved: (operationId: string) => void;
  onExpired: (operationId: string) => void;
};

function captureConfirmation(
  task: TaskDto,
  origin: AppRoute | null,
  asOfDate: string | null,
  projects: readonly { id: string; name: string }[],
) {
  const due = task.due_date;
  const inbox = !task.project_id && !task.someday;
  if (
    (origin?.name === "today" && due && asOfDate && due <= asOfDate) ||
    (origin?.name === "inbox" && inbox) ||
    (origin?.name === "upcoming" && due && asOfDate && due !== asOfDate) ||
    (origin?.name === "someday" && task.someday) ||
    (origin?.name === "project" &&
      origin.layout !== "calendar" &&
      origin.projectId === task.project_id)
  ) {
    return { message: "Task added" };
  }

  let label: string;
  let destination: AppRoute;
  const exactTask: AppRoute = { name: "task", taskId: task.id };
  if (task.project_id) {
    label = projects.find(({ id }) => id === task.project_id)?.name ?? "your project";
    // Project order, pagination or a calendar range can hide the new task.
    destination = exactTask;
  } else if (task.someday) {
    label = "Someday / Maybe";
    destination = { name: "someday" };
  } else if (due && asOfDate && due <= asOfDate) {
    label = "Today";
    destination = { name: "today" };
  } else if (due && asOfDate) {
    label = "Upcoming";
    destination = { name: "upcoming" };
  } else if (due) {
    return { message: "Task added", href: appHref(routeToPath(exactTask)), hrefLabel: "Show" };
  } else {
    label = "Inbox";
    destination = { name: "inbox" };
  }
  const date =
    due && destination.name === "upcoming"
      ? new Intl.DateTimeFormat(undefined, {
          timeZone: "UTC",
          weekday: "short",
          month: "short",
          day: "numeric",
          ...(due.slice(0, 4) === asOfDate?.slice(0, 4) ? {} : { year: "numeric" }),
        }).format(new Date(`${due}T12:00:00Z`))
      : null;
  return {
    message: `Added to ${label}${date ? ` · ${date}` : ""}`,
    href: appHref(routeToPath(destination)),
    hrefLabel: "Show",
  };
}

export function useTaskMutations() {
  const {
    runMutation,
    catalog,
    showToast,
    getMutationScope,
    submitMutation,
    retryMutation,
    forgetMutation,
  } = useWorkspace();

  const createTask = useCallback(
    async (body: CreateTaskRequest, undoLabel?: string) =>
      runMutation((opId) => createTaskApi(body, opId), {
        undoLabel: undoLabel ?? "Create task",
        successToast: "Task created",
      }),
    [runMutation],
  );

  const prepareCapture = useCallback(
    (
      request: CaptureTaskRequest,
      origin: AppRoute | null,
      asOfDate: string | null,
      callbacks?: CaptureCallbacks,
    ): PreparedCapture => {
      const scope = getMutationScope();
      const projects = catalog?.projects ?? [];
      let pendingOperationId: string | undefined;

      return {
        async save() {
          const outcome = pendingOperationId
            ? await retryMutation(pendingOperationId)
            : await submitMutation(
                async (operationId, epoch) => {
                  callbacks?.onDispatch(operationId);
                  const receipt = await captureTaskApi(request, operationId, epoch);
                  if (!taskFromCommittedEvent(receipt.event)?.id) {
                    throw new NetworkError("The task receipt could not be verified.");
                  }
                  return receipt;
                },
                {
                  scope: scope ?? undefined,
                  replay: true,
                  onExpired: callbacks?.onExpired,
                  onConfirmed: ({ event }) => {
                    callbacks?.onTaskSaved(event.operation_id);
                    forgetMutation(event.operation_id);
                  },
                  undoLabel: "Add task",
                  successToast: (receipt) => {
                    const task = taskFromCommittedEvent(receipt.event);
                    return task
                      ? captureConfirmation(task, origin, asOfDate, projects)
                      : { message: "Task added" };
                  },
                },
              );
          if (outcome.status === "confirmed") {
            if (pendingOperationId) forgetMutation(pendingOperationId);
            pendingOperationId = undefined;
            return { status: "confirmed" };
          }
          // Once a save may have landed, only a retry of the same operation can settle it.
          if (outcome.status === "outcome-unknown") pendingOperationId = outcome.operationId;
          else if (!pendingOperationId) return { status: "rejected", error: outcome.error };
          return { status: "unconfirmed", operationId: pendingOperationId };
        },
      };
    },
    [getMutationScope, catalog, retryMutation, submitMutation, forgetMutation],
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
    async (taskId: string) => {
      const result = await runMutation((opId) => uncompleteTaskApi(taskId, opId), {
        undoLabel: "Uncomplete task",
      });
      if (result) {
        const sourceOnly = result.uncomplete_outcome === "source_only";
        showToast(
          sourceOnly ? "info" : "success",
          sourceOnly ? "Task reopened. Recurring changes were kept." : "Task reopened",
        );
      }
      return result;
    },
    [runMutation, showToast],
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
        successToast:
          body.task_ids.length === 1 ? "1 task updated" : `${body.task_ids.length} tasks updated`,
      }),
    [runMutation],
  );

  const applyTemplate = useCallback(
    async (templateId: string, variables?: Array<{ name: string; value: string }>) =>
      submitMutation(
        (opId, epoch) => applyTemplateApi({ template_id: templateId, variables }, opId, epoch),
        { replay: true, undoLabel: "Apply template", successToast: "Task created from template" },
      ),
    [submitMutation],
  );

  const addRelation = useCallback(
    async (taskId: string, body: AddRelationRequest) =>
      runMutation((opId) => addRelationApi(taskId, body, opId), {
        undoLabel: "Add relation",
        successToast: "Relation added",
      }),
    [runMutation],
  );

  const removeRelation = useCallback(
    async (taskId: string, toTaskId: string) =>
      runMutation((opId) => removeRelationApi(taskId, toTaskId, opId), {
        undoLabel: "Remove relation",
        successToast: "Relation removed",
      }),
    [runMutation],
  );

  return {
    createTask,
    prepareCapture,
    patchTask,
    deleteTask,
    completeTask,
    uncompleteTask,
    cancelTask,
    reopenTask,
    moveTask,
    reorderTasks,
    bulkTasks,
    applyTemplate,
    addRelation,
    removeRelation,
  };
}
