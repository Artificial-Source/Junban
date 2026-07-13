import type { Section } from "../../core/types.js";
import {
  useDirectServices,
  BASE,
  handleResponse,
  handleVoidResponse,
  apiFetch,
} from "./helpers.js";
import { getOperations } from "./direct-services.js";

export async function listSections(projectId: string): Promise<Section[]> {
  if (useDirectServices()) return (await getOperations()).sections.list({ projectId });
  const res = await apiFetch(`${BASE}/sections?projectId=${encodeURIComponent(projectId)}`);
  return handleResponse<Section[]>(res);
}

export async function createSection(projectId: string, name: string): Promise<Section> {
  if (useDirectServices()) return (await getOperations()).sections.create({ projectId, name });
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
): Promise<void> {
  if (useDirectServices()) {
    await (await getOperations()).sections.update(id, data);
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

export async function deleteSection(id: string): Promise<void> {
  if (useDirectServices()) return (await getOperations()).sections.delete(id);
  await handleVoidResponse(
    await apiFetch(`${BASE}/sections/${encodeURIComponent(id)}`, { method: "DELETE" }),
  );
}

export async function reorderSections(orderedIds: string[]): Promise<void> {
  if (useDirectServices()) return (await getOperations()).sections.reorder({ orderedIds });
  await handleVoidResponse(
    await apiFetch(`${BASE}/sections/reorder`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderedIds }),
    }),
  );
}
