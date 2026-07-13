import {
  useDirectServices,
  BASE,
  handleResponse,
  handleVoidResponse,
  apiFetch,
} from "../helpers.js";
import { getServices } from "../direct-services.js";
import type { AIConfigInfo } from "./ai-types.js";

export async function getAIConfig(): Promise<AIConfigInfo> {
  if (useDirectServices()) {
    const svc = await getServices();
    return svc.aiConfigurationService.read();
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
    const svc = await getServices();
    await svc.aiConfigurationService.update(config);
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
