import type { Task, CreateTaskInput, UpdateTaskInput } from "../../core/types.js";
import type { ImportedTask, ImportResult } from "../../core/import.js";
import {
  useDirectServices,
  BASE,
  buildApiUrl,
  handleResponse,
  handleVoidResponse,
  apiFetch,
} from "./helpers.js";
import { getOperations } from "./direct-services.js";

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

export async function createTask(input: CreateTaskInput): Promise<Task> {
  if (useDirectServices()) return (await getOperations()).tasks.create(input);
  return handleResponse<Task>(
    await apiFetch(`${BASE}/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
  );
}

export async function completeTask(id: string): Promise<Task> {
  if (useDirectServices()) return (await getOperations()).tasks.complete(id);
  return handleResponse<Task>(
    await apiFetch(`${BASE}/tasks/${encodeURIComponent(id)}/complete`, { method: "POST" }),
  );
}

export async function updateTask(id: string, input: UpdateTaskInput): Promise<Task> {
  if (useDirectServices()) return (await getOperations()).tasks.update(id, input);
  return handleResponse<Task>(
    await apiFetch(`${BASE}/tasks/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
  );
}

export async function deleteTask(id: string): Promise<void> {
  if (useDirectServices()) return (await getOperations()).tasks.delete(id);
  await handleVoidResponse(
    await apiFetch(`${BASE}/tasks/${encodeURIComponent(id)}`, { method: "DELETE" }),
  );
}

export async function restoreTask(task: Task): Promise<Task> {
  if (useDirectServices()) return (await getOperations()).tasks.restore(task);
  return handleResponse<Task>(
    await apiFetch(`${BASE}/tasks/restore`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(task),
    }),
  );
}

export async function completeManyTasks(ids: string[]): Promise<Task[]> {
  if (useDirectServices()) return (await getOperations()).tasks.bulkComplete({ ids });
  return handleResponse<Task[]>(
    await apiFetch(`${BASE}/tasks/bulk/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
    }),
  );
}

export async function deleteManyTasks(ids: string[]): Promise<void> {
  if (useDirectServices()) return (await getOperations()).tasks.bulkDelete({ ids });
  await handleVoidResponse(
    await apiFetch(`${BASE}/tasks/bulk/delete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
    }),
  );
}

export async function updateManyTasks(ids: string[], changes: UpdateTaskInput): Promise<Task[]> {
  if (useDirectServices()) return (await getOperations()).tasks.bulkUpdate({ ids, changes });
  return handleResponse<Task[]>(
    await apiFetch(`${BASE}/tasks/bulk/update`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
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

export async function indentTask(id: string): Promise<Task> {
  if (useDirectServices()) return (await getOperations()).tasks.indent(id);
  return handleResponse<Task>(
    await apiFetch(`${BASE}/tasks/${encodeURIComponent(id)}/indent`, { method: "POST" }),
  );
}

export async function outdentTask(id: string): Promise<Task> {
  if (useDirectServices()) return (await getOperations()).tasks.outdent(id);
  return handleResponse<Task>(
    await apiFetch(`${BASE}/tasks/${encodeURIComponent(id)}/outdent`, { method: "POST" }),
  );
}

export async function reorderTasks(orderedIds: string[]): Promise<void> {
  if (useDirectServices()) return (await getOperations()).tasks.reorder({ orderedIds });
  await handleVoidResponse(
    await apiFetch(`${BASE}/tasks/reorder`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderedIds }),
    }),
  );
}

export async function importTasks(tasks: ImportedTask[]): Promise<ImportResult> {
  if (!Array.isArray(tasks)) throw new Error("tasks must be an array");
  if (useDirectServices()) return (await getOperations()).tasks.import({ tasks });
  return handleResponse<ImportResult>(
    await apiFetch(`${BASE}/tasks/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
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
): Promise<void> {
  if (useDirectServices()) {
    return (await getOperations()).tasks.addRelation(taskId, { relatedTaskId, type });
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/tasks/${encodeURIComponent(taskId)}/relations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ relatedTaskId, type }),
    }),
  );
}

export async function removeTaskRelation(taskId: string, relatedTaskId: string): Promise<void> {
  if (useDirectServices()) {
    return (await getOperations()).tasks.removeRelation(taskId, relatedTaskId);
  }
  await handleVoidResponse(
    await apiFetch(
      `${BASE}/tasks/${encodeURIComponent(taskId)}/relations/${encodeURIComponent(relatedTaskId)}`,
      { method: "DELETE" },
    ),
  );
}
