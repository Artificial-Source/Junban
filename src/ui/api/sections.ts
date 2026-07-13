import type { Section } from "../../core/types.js";
import type { ApplicationMutationOptions } from "../../application/operations.js";
import {
  useDirectServices,
  BASE,
  handleResponse,
  handleVoidResponse,
  apiFetch,
} from "./helpers.js";
import { executeDirectOperationMutation, getOperations } from "./direct-services.js";

export async function listSections(projectId: string): Promise<Section[]> {
  if (useDirectServices()) return (await getOperations()).sections.list({ projectId });
  const res = await apiFetch(`${BASE}/sections?projectId=${encodeURIComponent(projectId)}`);
  return handleResponse<Section[]>(res);
}

export async function createSection(
  projectId: string,
  name: string,
  mutation?: ApplicationMutationOptions,
): Promise<Section> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.sections.create({ projectId, name }, retained),
      mutation,
    );
  }
  const res = await apiFetch(`${BASE}/sections`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId, name }),
  });
  return handleResponse<Section>(res);
}

export async function updateSection(
  id: string,
  data: { name?: string; isCollapsed?: boolean },
  mutation?: ApplicationMutationOptions,
): Promise<void> {
  if (useDirectServices()) {
    await executeDirectOperationMutation(
      (operations, retained) => operations.sections.update(id, data, retained),
      mutation,
    );
    return;
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/sections/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }),
  );
}

export async function deleteSection(
  id: string,
  mutation?: ApplicationMutationOptions,
): Promise<void> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.sections.delete(id, retained),
      mutation,
    );
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/sections/${encodeURIComponent(id)}`, { method: "DELETE" }),
  );
}

export async function reorderSections(
  orderedIds: string[],
  mutation?: ApplicationMutationOptions,
): Promise<void> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.sections.reorder({ orderedIds }, retained),
      mutation,
    );
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/sections/reorder`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderedIds }),
    }),
  );
}
