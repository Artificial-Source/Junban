import {
  useDirectServices,
  BASE,
  handleResponse,
  handleVoidResponse,
  apiFetch,
} from "../helpers.js";
import { getServices } from "../direct-services.js";
import type { AiMemoryRow } from "../../../storage/interface.js";

export async function getAiMemories(): Promise<AiMemoryRow[]> {
  if (useDirectServices()) {
    const svc = await getServices();
    return svc.aiMemoryService.list();
  }
  const res = await apiFetch(`${BASE}/ai/memories`);
  return handleResponse<AiMemoryRow[]>(res);
}

export async function updateAiMemory(
  id: string,
  content: string,
  category: AiMemoryRow["category"],
): Promise<void> {
  if (useDirectServices()) {
    const svc = await getServices();
    await svc.aiMemoryService.update(id, { content, category });
    return;
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/ai/memories/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, category }),
    }),
  );
}

export async function deleteAiMemory(id: string): Promise<void> {
  if (useDirectServices()) {
    const svc = await getServices();
    await svc.aiMemoryService.delete(id);
    return;
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/ai/memories/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  );
}

export async function deleteAllAiMemories(): Promise<void> {
  if (useDirectServices()) {
    const svc = await getServices();
    await svc.aiMemoryService.deleteAll();
    return;
  }
  // Delete one by one since we don't have a bulk endpoint
  const memories = await getAiMemories();
  for (const m of memories) {
    await deleteAiMemory(m.id);
  }
}
