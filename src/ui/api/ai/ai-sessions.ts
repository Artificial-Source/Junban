import {
  useDirectServices,
  BASE,
  handleResponse,
  handleVoidResponse,
  apiFetch,
} from "../helpers.js";
import { getServices } from "../direct-services.js";
import type { AIChatMessage, ChatSessionInfo } from "./ai-types.js";
import { deserializeChatMessages } from "../../../ai/message-utils.js";
import { getStoredBaseUrl } from "../../../api/ai-contracts.js";
import { getSecureSetting } from "../../../storage/encrypted-settings.js";

function normalizeAuthType(value: string | undefined): "api-key" | "oauth" | undefined {
  return value === "api-key" || value === "oauth" ? value : undefined;
}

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
    svc.chatSessionService.rename(sessionId, { title });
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
    svc.chatSessionService.delete(sessionId);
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
    const ai = await svc.getAIRuntime();
    const rows = svc.chatSessionService.beginSwitch(ai.chatManager, sessionId);
    const providerSetting = svc.storage.getAppSetting("ai_provider");
    if (!providerSetting?.value) return [];

    const apiKey = await getSecureSetting(svc.storage, "ai_api_key");
    const modelSetting = svc.storage.getAppSetting("ai_model");
    const storedBaseUrl = getStoredBaseUrl(svc);
    const authTypeSetting = svc.storage.getAppSetting("ai_auth_type");
    const oauthToken = await getSecureSetting(svc.storage, "ai_oauth_token");

    const executor = ai.aiProviderRegistry.createExecutor({
      provider: providerSetting.value as string,
      apiKey: apiKey ?? undefined,
      model: modelSetting?.value,
      baseUrl: storedBaseUrl,
      authType: normalizeAuthType(authTypeSetting?.value),
      oauthToken: oauthToken ?? undefined,
    });

    if (rows.length === 0) return [];

    const toolServices = {
      taskService: svc.taskService,
      projectService: svc.projectService,
      tagService: svc.tagService,
      statsService: svc.statsService,
      storage: svc.storage,
      aiMemoryService: svc.aiMemoryService,
    };

    // Build system message and create a session from stored messages
    const systemMessage = ai.chatManager.buildSystemMessage(
      toolServices,
      "",
      providerSetting.value as string,
    );
    const { ChatSession } = await import("../../../ai/chat.js");
    const session = new ChatSession(executor, toolServices, systemMessage, {
      sessionId,
      queries: svc.storage,
      toolRegistry: ai.toolRegistry,
      model: modelSetting?.value ?? undefined,
      providerName: providerSetting.value as string,
    });

    session.restoreMessages(deserializeChatMessages(rows));

    return svc.chatSessionService.activate(ai.chatManager, session) as AIChatMessage[];
  }

  const res = await apiFetch(`${BASE}/ai/sessions/${encodeURIComponent(sessionId)}/switch`, {
    method: "POST",
  });
  return handleResponse<AIChatMessage[]>(res);
}

export async function createNewChatSession(): Promise<string> {
  if (useDirectServices()) {
    const svc = await getServices();
    const ai = await svc.getAIRuntime();
    return svc.chatSessionService.startNew(ai.chatManager).sessionId;
  }
  const res = await apiFetch(`${BASE}/ai/sessions/new`, { method: "POST" });
  const data = await handleResponse<{ sessionId: string }>(res);
  return data.sessionId;
}
