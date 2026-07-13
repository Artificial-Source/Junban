import type {
  Task,
  TaskTemplate,
  CreateTemplateInput,
  UpdateTemplateInput,
} from "../../core/types.js";
import type { ApplicationMutationOptions } from "../../application/operations.js";
import {
  useDirectServices,
  BASE,
  handleResponse,
  handleVoidResponse,
  apiFetch,
} from "./helpers.js";
import { executeDirectOperationMutation, getOperations } from "./direct-services.js";

export async function listTemplates(): Promise<TaskTemplate[]> {
  if (useDirectServices()) return (await getOperations()).templates.list();
  const res = await apiFetch(`${BASE}/templates`);
  return handleResponse<TaskTemplate[]>(res);
}

export async function createTemplate(
  input: CreateTemplateInput,
  mutation?: ApplicationMutationOptions,
): Promise<TaskTemplate> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.templates.create(input, retained),
      mutation,
    );
  }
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
  mutation?: ApplicationMutationOptions,
): Promise<TaskTemplate> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.templates.update(id, input, retained),
      mutation,
    );
  }
  const res = await apiFetch(`${BASE}/templates/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return handleResponse<TaskTemplate>(res);
}

export async function deleteTemplate(
  id: string,
  mutation?: ApplicationMutationOptions,
): Promise<void> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.templates.delete(id, retained),
      mutation,
    );
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/templates/${encodeURIComponent(id)}`, { method: "DELETE" }),
  );
}

export async function instantiateTemplate(
  id: string,
  variables?: Record<string, string>,
  mutation?: ApplicationMutationOptions,
): Promise<Task> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) =>
        operations.templates.instantiate(id, { variables: variables ?? {} }, retained),
      mutation,
    );
  }
  const res = await apiFetch(`${BASE}/templates/${encodeURIComponent(id)}/instantiate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ variables: variables ?? {} }),
  });
  return handleResponse<Task>(res);
}
