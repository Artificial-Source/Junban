import {
  useDirectServices,
  BASE,
  handleResponse,
  handleVoidResponse,
  apiFetch,
} from "../helpers.js";
import { getServices } from "../direct-services.js";
import { AiConfigInput, applyAiConfigUpdate, readAiConfig } from "../../../api/ai-contracts.js";
import type { AIConfigInfo } from "./ai-types.js";

export async function getAIConfig(): Promise<AIConfigInfo> {
  if (useDirectServices()) {
    const svc = await getServices();
    return readAiConfig(svc.storage);
  }
  const res = await apiFetch(`${BASE}/ai/config`);
  return handleResponse<AIConfigInfo>(res);
}

export async function updateAIConfig(config: {
  provider?: string;
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  authType?: string;
  oauthToken?: string;
}): Promise<void> {
  if (useDirectServices()) {
    const parsed = AiConfigInput.safeParse(config);
    if (!parsed.success) {
      throw new Error("Validation failed");
    }
    const svc = await getServices();
    await applyAiConfigUpdate(svc.appSettingsService, svc.storage, parsed.data);

    // Persist config first so writes are durable even if later session work fails.

    const ai = await svc.getAIRuntime();
    svc.chatSessionService.clearCurrent(ai.chatManager);
    return;
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/ai/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(config),
    }),
  );
}
