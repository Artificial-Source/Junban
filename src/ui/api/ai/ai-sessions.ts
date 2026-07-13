import {
  useDirectServices,
  BASE,
  handleResponse,
  handleVoidResponse,
  apiFetch,
} from "../helpers.js";
import { executeDirectMutation, getServices } from "../direct-services.js";
import { generateId } from "../../../utils/ids.js";
import type { AIChatMessage, ChatSessionInfo } from "./ai-types.js";

export async function listChatSessions(): Promise<ChatSessionInfo[]> {
  if (useDirectServices()) {
    const svc = await getServices();
    return svc.chatSessionService.list();
  }
  const res = await apiFetch(`${BASE}/ai/sessions`);
  return handleResponse<ChatSessionInfo[]>(res);
}

export async function renameChatSession(sessionId: string, title: string): Promise<void> {
  const requestId = generateId();
  if (useDirectServices()) {
    const svc = await getServices();
    await executeDirectMutation(() =>
      svc.chatSessionService.rename(sessionId, { title }, { requestId }),
    );
    return;
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/ai/sessions/${encodeURIComponent(sessionId)}/title`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "Idempotency-Key": requestId },
      body: JSON.stringify({ title }),
    }),
  );
}

export async function deleteChatSession(sessionId: string): Promise<void> {
  const requestId = generateId();
  if (useDirectServices()) {
    const svc = await getServices();
    await executeDirectMutation(() =>
      svc.getAIChatService().then((chat) => chat.delete(sessionId, { requestId })),
    );
    return;
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/ai/sessions/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": requestId },
    }),
  );
}

export async function switchChatSession(sessionId: string): Promise<AIChatMessage[]> {
  if (useDirectServices()) {
    const svc = await getServices();
    return (await (await svc.getAIChatService()).switch(sessionId)) as AIChatMessage[];
  }

  const res = await apiFetch(`${BASE}/ai/sessions/${encodeURIComponent(sessionId)}/switch`, {
    method: "POST",
  });
  return handleResponse<AIChatMessage[]>(res);
}

export async function createNewChatSession(): Promise<string> {
  if (useDirectServices()) {
    const svc = await getServices();
    return (await svc.getAIChatService()).startNew().sessionId;
  }
  const res = await apiFetch(`${BASE}/ai/sessions/new`, { method: "POST" });
  const data = await handleResponse<{ sessionId: string }>(res);
  return data.sessionId;
}
