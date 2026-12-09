/**
 * Task mutation helpers bound to the workspace context.
 * Each helper mints one operation ID, runs the mutation, and tracks undo.
 *
 * Quick-entry parsing is read-only; a confirmed submission freezes all writes.
 */
import { useCallback } from "react";
import type {
  AddRelationRequest,
  CreateTaskRequest,
  PatchTaskRequest,
  MoveTaskRequest,
  ReorderTasksRequest,
  BulkTasksRequest,
  QuickEntryDto,
  TaskDto,
} from "../api/client";
import {
  ApiError,
  NetworkError,
  createTask as createTaskApi,
  createTag as createTagApi,
  getCatalog,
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
import {
  catalogNameKey,
  formatCatalogResolveError,
  resolveCatalogEntity,
  trimCatalogName,
} from "../lib/catalogResolve";
import { appHref } from "../lib/routeLocation";
import { routeToPath, type AppRoute } from "./useRouting";
import type { MutationOutcome } from "./useMutations";

import { prepareQuickEntry, QUICK_ENTRY_TAG_COLOR, tagFromReceipt } from "./prepareQuickEntry";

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
    refreshCatalog,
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
      parsed: QuickEntryDto,
      defaults: Partial<CreateTaskRequest>,
      origin: AppRoute | null,
      asOfDate: string | null,
      callbacks?: CaptureCallbacks,
    ): PreparedCapture => {
      const scope = getMutationScope();
      const projects = catalog?.projects ?? [];
      const tags = catalog?.tags ?? [];
      const resolvedTagIds = new Map<string, string>();
      let body: CreateTaskRequest | undefined;
      let pendingOperationId: string | undefined;

      function confirm(outcome: MutationOutcome) {
        if (outcome.status === "confirmed") {
          if (pendingOperationId) forgetMutation(pendingOperationId);
          pendingOperationId = undefined;
          return outcome.receipt;
        }
        if (outcome.status === "outcome-unknown") {
          pendingOperationId = outcome.operationId;
          throw new Error("Unconfirmed capture");
        }
        throw outcome.error;
      }

      async function resolveTag(name: string): Promise<string> {
        const key = catalogNameKey(name);
        const frozen = resolvedTagIds.get(key);
        if (frozen) return frozen;
        const existing = resolveCatalogEntity(tags, name);
        let id: string;
        if (existing.kind === "found") {
          id = existing.id;
        } else if (existing.kind === "ambiguous") {
          throw new Error(formatCatalogResolveError("tag", name, existing));
        } else {
          if (!scope) throw new Error("Wait for Junban to reconnect before adding a new tag.");
          const tagBody = { name: trimCatalogName(name), color: QUICK_ENTRY_TAG_COLOR };
          try {
            const outcome = pendingOperationId
              ? await retryMutation(pendingOperationId)
              : await submitMutation(
                  async (operationId, epoch) => {
                    callbacks?.onDispatch(operationId);
                    const receipt = await createTagApi(tagBody, operationId, epoch);
                    if (!tagFromReceipt(receipt)?.id) {
                      throw new NetworkError("The tag receipt could not be verified.");
                    }
                    return receipt;
                  },
                  { scope, replay: true, onExpired: callbacks?.onExpired },
                );
            const tag = tagFromReceipt(confirm(outcome));
            if (!tag) throw new Error("Couldn’t confirm the new tag.");
            id = tag.id;
          } catch (error) {
            // Only a definitive collision permits using an independently created tag.
            if (pendingOperationId || !(error instanceof ApiError) || error.code !== "conflict") {
              throw error;
            }
            const found = resolveCatalogEntity((await getCatalog()).tags, name);
            refreshCatalog();
            if (found.kind !== "found") {
              throw new Error(formatCatalogResolveError("tag", name, found));
            }
            id = found.id;
          }
        }
        resolvedTagIds.set(key, id);
        return id;
      }

      return {
        async save() {
          try {
            const frozen = (body ??= await prepareQuickEntry(
              parsed,
              projects,
              resolveTag,
              defaults,
            ));
            const outcome = pendingOperationId
              ? await retryMutation(pendingOperationId)
              : await submitMutation(
                  async (operationId, epoch) => {
                    callbacks?.onDispatch(operationId);
                    const receipt = await createTaskApi(frozen, operationId, epoch);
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
            confirm(outcome);
            return { status: "confirmed" };
          } catch (error) {
            return pendingOperationId
              ? { status: "unconfirmed", operationId: pendingOperationId }
              : { status: "rejected", error };
          }
        },
      };
    },
    [getMutationScope, catalog, retryMutation, submitMutation, forgetMutation, refreshCatalog],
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
