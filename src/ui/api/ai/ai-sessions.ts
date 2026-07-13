import {
  useDirectServices,
  BASE,
  handleResponse,
  handleVoidResponse,
  apiFetch,
} from "../helpers.js";
import { getServices } from "../direct-services.js";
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
  if (useDirectServices()) {
    const svc = await getServices();
    await svc.chatSessionService.rename(sessionId, { title });
    return;
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/ai/sessions/${encodeURIComponent(sessionId)}/title`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title }),
    }),
  );
}

export async function deleteChatSession(sessionId: string): Promise<void> {
  if (useDirectServices()) {
    const svc = await getServices();
    await (await svc.getAIChatService()).delete(sessionId);
    return;
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/ai/sessions/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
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
