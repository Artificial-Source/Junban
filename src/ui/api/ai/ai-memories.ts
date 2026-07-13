import {
  useDirectServices,
  BASE,
  handleResponse,
  handleVoidResponse,
  apiFetch,
} from "../helpers.js";
import { executeDirectMutation, getServices } from "../direct-services.js";
import type { AiMemoryRow } from "../../../storage/interface.js";
import { generateId } from "../../../utils/ids.js";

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
  const requestId = generateId();
  if (useDirectServices()) {
    const svc = await getServices();
    await executeDirectMutation(() =>
      svc.aiMemoryService.update(id, { content, category }, { requestId }),
    );
    return;
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/ai/memories/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "Idempotency-Key": requestId },
      body: JSON.stringify({ content, category }),
    }),
  );
}

export async function deleteAiMemory(id: string): Promise<void> {
  const requestId = generateId();
  if (useDirectServices()) {
    const svc = await getServices();
    await executeDirectMutation(() => svc.aiMemoryService.delete(id, { requestId }));
    return;
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/ai/memories/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": requestId },
    }),
  );
}

export async function deleteAllAiMemories(): Promise<void> {
  if (useDirectServices()) {
    const requestId = generateId();
    const svc = await getServices();
    await executeDirectMutation(() => svc.aiMemoryService.deleteAll({ requestId }));
    return;
  }
  // Delete one by one since we don't have a bulk endpoint
  const memories = await getAiMemories();
  for (const m of memories) {
    await deleteAiMemory(m.id);
  }
}
