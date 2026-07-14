import type { Task, CreateTaskInput, UpdateTaskInput } from "../../core/types.js";
import type { ImportedTask, ImportResult } from "../../core/import.js";
import type {
  TaskCompletionDelta,
  TaskCompletionReceipt,
  TaskDeleteReceipt,
  TaskUpdateDelta,
  TaskUpdateReceipt,
} from "../../core/tasks.js";
import {
  applicationMutationOptionsFromIdempotencyKey,
  type ApplicationMutationOptions,
  type BulkTaskCompletionReceipt,
  type BulkTaskDeleteReceipt,
  type BulkTaskUpdateReceipt,
} from "../../application/operations.js";
import {
  useDirectServices,
  BASE,
  buildApiUrl,
  handleResponse,
  handleVoidResponse,
  apiFetch,
} from "./helpers.js";
import { executeDirectOperationMutation, getOperations } from "./direct-services.js";
import { generateOperationIdentity } from "../../utils/ids.js";

const retainedRelationMutations = new Map<string, ApplicationMutationOptions>();

async function withStableRelationMutation<T>(
  logicalKey: string,
  supplied: ApplicationMutationOptions | undefined,
  execute: (mutation: ApplicationMutationOptions) => Promise<T>,
): Promise<T> {
  if (supplied) return execute(supplied);
  let mutation = retainedRelationMutations.get(logicalKey);
  if (!mutation) {
    mutation = { idempotencyKey: generateOperationIdentity() };
    retainedRelationMutations.set(logicalKey, mutation);
  }
  try {
    const value = await execute(mutation);
    retainedRelationMutations.delete(logicalKey);
    return value;
  } catch (error) {
    const metadata = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
    if (metadata.committed === false && metadata.retryable !== true) {
      retainedRelationMutations.delete(logicalKey);
    }
    throw error;
  }
}

function taskMutationHeaderInit(
  mutation: ApplicationMutationOptions | undefined,
  json = false,
): Pick<RequestInit, "headers"> {
  const headers: Record<string, string> = json ? { "Content-Type": "application/json" } : {};
  const retained = applicationMutationOptionsFromIdempotencyKey(mutation?.idempotencyKey);
  if (retained?.idempotencyKey) headers["Idempotency-Key"] = retained.idempotencyKey;
  return Object.keys(headers).length > 0 ? { headers } : {};
}

export async function listTasks(params?: {
  search?: string;
  projectId?: string;
  status?: string;
}): Promise<Task[]> {
  if (useDirectServices()) return (await getOperations()).tasks.list(params);
  return handleResponse<Task[]>(
    await apiFetch(
      buildApiUrl("/tasks", {
        search: params?.search,
        projectId: params?.projectId,
        status: params?.status,
      }),
    ),
  );
}

export async function getTask(id: string): Promise<Task> {
  if (useDirectServices()) return (await getOperations()).tasks.get(id);
  return handleResponse<Task>(await apiFetch(`${BASE}/tasks/${encodeURIComponent(id)}`));
}

export async function createTask(
  input: CreateTaskInput,
  mutation?: ApplicationMutationOptions,
): Promise<Task> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.tasks.create(input, retained),
      mutation,
    );
  }
  return handleResponse<Task>(
    await apiFetch(`${BASE}/tasks`, {
      method: "POST",
      ...taskMutationHeaderInit(mutation, true),
      body: JSON.stringify(input),
    }),
  );
}

export async function completeTask(
  id: string,
  mutation?: ApplicationMutationOptions,
): Promise<TaskCompletionReceipt> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.tasks.complete(id, retained),
      mutation,
    );
  }
  return handleResponse<TaskCompletionReceipt>(
    await apiFetch(`${BASE}/tasks/${encodeURIComponent(id)}/complete`, {
      method: "POST",
      ...taskMutationHeaderInit(mutation),
    }),
  );
}

export async function updateTask(
  id: string,
  input: UpdateTaskInput,
  mutation?: ApplicationMutationOptions,
): Promise<TaskUpdateReceipt> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.tasks.update(id, input, retained),
      mutation,
    );
  }
  return handleResponse<TaskUpdateReceipt>(
    await apiFetch(`${BASE}/tasks/${encodeURIComponent(id)}`, {
      method: "PATCH",
      ...taskMutationHeaderInit(mutation, true),
      body: JSON.stringify(input),
    }),
  );
}

export async function deleteTask(
  id: string,
  mutation?: ApplicationMutationOptions,
): Promise<TaskDeleteReceipt> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.tasks.delete(id, retained),
      mutation,
    );
  }
  return handleResponse<TaskDeleteReceipt>(
    await apiFetch(`${BASE}/tasks/${encodeURIComponent(id)}`, {
      method: "DELETE",
      ...taskMutationHeaderInit(mutation),
    }),
  );
}

export async function restoreTask(
  task: Task,
  mutation?: ApplicationMutationOptions,
): Promise<Task> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.tasks.restore(task, retained),
      mutation,
    );
  }
  return handleResponse<Task>(
    await apiFetch(`${BASE}/tasks/restore`, {
      method: "POST",
      ...taskMutationHeaderInit(mutation, true),
      body: JSON.stringify(task),
    }),
  );
}

export async function completeManyTasks(
  ids: string[],
  mutation?: ApplicationMutationOptions,
): Promise<BulkTaskCompletionReceipt> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.tasks.bulkComplete({ ids }, retained),
      mutation,
    );
  }
  return handleResponse<BulkTaskCompletionReceipt>(
    await apiFetch(`${BASE}/tasks/bulk/complete`, {
      method: "POST",
      ...taskMutationHeaderInit(mutation, true),
      body: JSON.stringify({ ids }),
    }),
  );
}

export async function undoTaskCompletion(
  delta: TaskCompletionDelta,
  mutation?: ApplicationMutationOptions,
): Promise<Task[]> {
  const input = { delta };
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.tasks.undoCompletion(input, retained),
      mutation,
    );
  }
  return handleResponse<Task[]>(
    await apiFetch(`${BASE}/tasks/completion/undo`, {
      method: "POST",
      ...taskMutationHeaderInit(mutation, true),
      body: JSON.stringify(input),
    }),
  );
}

export async function undoTaskUpdate(
  delta: TaskUpdateDelta,
  mutation?: ApplicationMutationOptions,
): Promise<Task[]> {
  const input = { delta };
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.tasks.undoUpdate(input, retained),
      mutation,
    );
  }
  return handleResponse<Task[]>(
    await apiFetch(`${BASE}/tasks/update/undo`, {
      method: "POST",
      ...taskMutationHeaderInit(mutation, true),
      body: JSON.stringify(input),
    }),
  );
}

export async function deleteManyTasks(
  ids: string[],
  mutation?: ApplicationMutationOptions,
): Promise<BulkTaskDeleteReceipt> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.tasks.bulkDelete({ ids }, retained),
      mutation,
    );
  }
  return handleResponse<BulkTaskDeleteReceipt>(
    await apiFetch(`${BASE}/tasks/bulk/delete`, {
      method: "POST",
      ...taskMutationHeaderInit(mutation, true),
      body: JSON.stringify({ ids }),
    }),
  );
}

export async function updateManyTasks(
  ids: string[],
  changes: UpdateTaskInput,
  mutation?: ApplicationMutationOptions,
): Promise<BulkTaskUpdateReceipt> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.tasks.bulkUpdate({ ids, changes }, retained),
      mutation,
    );
  }
  return handleResponse<BulkTaskUpdateReceipt>(
    await apiFetch(`${BASE}/tasks/bulk/update`, {
      method: "POST",
      ...taskMutationHeaderInit(mutation, true),
      body: JSON.stringify({ ids, changes }),
    }),
  );
}

export async function fetchDueReminders(): Promise<Task[]> {
  if (useDirectServices()) return (await getOperations()).tasks.dueReminders();
  return handleResponse<Task[]>(await apiFetch(`${BASE}/tasks/reminders/due`));
}

export async function listTaskTree(): Promise<Task[]> {
  if (useDirectServices()) return (await getOperations()).tasks.tree();
  return handleResponse<Task[]>(await apiFetch(`${BASE}/tasks/tree`));
}

export async function getChildren(parentId: string): Promise<Task[]> {
  if (useDirectServices()) return (await getOperations()).tasks.children(parentId);
  return handleResponse<Task[]>(
    await apiFetch(`${BASE}/tasks/${encodeURIComponent(parentId)}/children`),
  );
}

export async function indentTask(id: string, mutation?: ApplicationMutationOptions): Promise<Task> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.tasks.indent(id, retained),
      mutation,
    );
  }
  return handleResponse<Task>(
    await apiFetch(`${BASE}/tasks/${encodeURIComponent(id)}/indent`, {
      method: "POST",
      ...taskMutationHeaderInit(mutation),
    }),
  );
}

export async function outdentTask(
  id: string,
  mutation?: ApplicationMutationOptions,
): Promise<Task> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.tasks.outdent(id, retained),
      mutation,
    );
  }
  return handleResponse<Task>(
    await apiFetch(`${BASE}/tasks/${encodeURIComponent(id)}/outdent`, {
      method: "POST",
      ...taskMutationHeaderInit(mutation),
    }),
  );
}

export async function reorderTasks(
  orderedIds: string[],
  mutation?: ApplicationMutationOptions,
): Promise<void> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.tasks.reorder({ orderedIds }, retained),
      mutation,
    );
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/tasks/reorder`, {
      method: "POST",
      ...taskMutationHeaderInit(mutation, true),
      body: JSON.stringify({ orderedIds }),
    }),
  );
}

export async function importTasks(
  tasks: ImportedTask[],
  mutation?: ApplicationMutationOptions,
): Promise<ImportResult> {
  if (!Array.isArray(tasks)) throw new Error("tasks must be an array");
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.tasks.import({ tasks }, retained),
      mutation,
    );
  }
  return handleResponse<ImportResult>(
    await apiFetch(`${BASE}/tasks/import`, {
      method: "POST",
      ...taskMutationHeaderInit(mutation, true),
      body: JSON.stringify({ tasks }),
    }),
  );
}

export async function listTaskRelations(): Promise<
  Array<{ taskId: string; relatedTaskId: string; type: "blocks" }>
> {
  if (useDirectServices()) {
    return (await getOperations()).tasks.listRelations() as Promise<
      Array<{ taskId: string; relatedTaskId: string; type: "blocks" }>
    >;
  }
  return handleResponse<Array<{ taskId: string; relatedTaskId: string; type: "blocks" }>>(
    await apiFetch(`${BASE}/tasks/relations`),
  );
}

export async function getTaskRelations(
  taskId: string,
): Promise<{ blocks: Task[]; blockedBy: Task[] }> {
  if (useDirectServices()) return (await getOperations()).tasks.getRelations(taskId);
  return handleResponse<{ blocks: Task[]; blockedBy: Task[] }>(
    await apiFetch(`${BASE}/tasks/${encodeURIComponent(taskId)}/relations`),
  );
}

export async function addTaskRelation(
  taskId: string,
  relatedTaskId: string,
  type: "blocks" = "blocks",
  mutation?: ApplicationMutationOptions,
): Promise<void> {
  return withStableRelationMutation(
    `add\0${taskId}\0${relatedTaskId}\0${type}`,
    mutation,
    async (retained) => {
      if (useDirectServices()) {
        return executeDirectOperationMutation(
          (operations, directMutation) =>
            operations.tasks.addRelation(taskId, { relatedTaskId, type }, directMutation),
          retained,
        );
      }
      await handleVoidResponse(
        await apiFetch(`${BASE}/tasks/${encodeURIComponent(taskId)}/relations`, {
          method: "POST",
          ...taskMutationHeaderInit(retained, true),
          body: JSON.stringify({ relatedTaskId, type }),
        }),
      );
    },
  );
}

export async function removeTaskRelation(
  taskId: string,
  relatedTaskId: string,
  mutation?: ApplicationMutationOptions,
): Promise<void> {
  return withStableRelationMutation(
    `remove\0${taskId}\0${relatedTaskId}`,
    mutation,
    async (retained) => {
      if (useDirectServices()) {
        return executeDirectOperationMutation(
          (operations, directMutation) =>
            operations.tasks.removeRelation(taskId, relatedTaskId, directMutation),
          retained,
        );
      }
      await handleVoidResponse(
        await apiFetch(
          `${BASE}/tasks/${encodeURIComponent(taskId)}/relations/${encodeURIComponent(relatedTaskId)}`,
          { method: "DELETE", ...taskMutationHeaderInit(retained) },
        ),
      );
    },
  );
}
