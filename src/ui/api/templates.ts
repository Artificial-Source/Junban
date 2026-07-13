import type {
  Task,
  TaskTemplate,
  CreateTemplateInput,
  UpdateTemplateInput,
} from "../../core/types.js";
import {
  useDirectServices,
  BASE,
  handleResponse,
  handleVoidResponse,
  apiFetch,
} from "./helpers.js";
import { getOperations } from "./direct-services.js";

export async function listTemplates(): Promise<TaskTemplate[]> {
  if (useDirectServices()) return (await getOperations()).templates.list();
  const res = await apiFetch(`${BASE}/templates`);
  return handleResponse<TaskTemplate[]>(res);
}

export async function createTemplate(input: CreateTemplateInput): Promise<TaskTemplate> {
  if (useDirectServices()) return (await getOperations()).templates.create(input);
  const res = await apiFetch(`${BASE}/templates`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return handleResponse<TaskTemplate>(res);
}

export async function updateTemplate(
  id: string,
  input: UpdateTemplateInput,
): Promise<TaskTemplate> {
  if (useDirectServices()) return (await getOperations()).templates.update(id, input);
  const res = await apiFetch(`${BASE}/templates/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return handleResponse<TaskTemplate>(res);
}

export async function deleteTemplate(id: string): Promise<void> {
  if (useDirectServices()) return (await getOperations()).templates.delete(id);
  await handleVoidResponse(
    await apiFetch(`${BASE}/templates/${encodeURIComponent(id)}`, { method: "DELETE" }),
  );
}

export async function instantiateTemplate(
  id: string,
  variables?: Record<string, string>,
): Promise<Task> {
  if (useDirectServices()) {
    return (await getOperations()).templates.instantiate(id, { variables: variables ?? {} });
  }
  const res = await apiFetch(`${BASE}/templates/${encodeURIComponent(id)}/instantiate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ variables: variables ?? {} }),
  });
  return handleResponse<Task>(res);
}
