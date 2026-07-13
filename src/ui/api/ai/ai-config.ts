import {
  useDirectServices,
  BASE,
  handleResponse,
  handleVoidResponse,
  apiFetch,
} from "../helpers.js";
import { executeDirectMutation, getServices } from "../direct-services.js";
import type { AiConfigUpdate } from "../../../ai/configuration.js";
import { generateId } from "../../../utils/ids.js";
import type { AIConfigInfo } from "./ai-types.js";

export async function getAIConfig(): Promise<AIConfigInfo> {
  if (useDirectServices()) {
    const svc = await getServices();
    return svc.aiConfigurationService.read();
  }
  const res = await apiFetch(`${BASE}/ai/config`);
  return handleResponse<AIConfigInfo>(res);
}

export async function updateAIConfig(config: AiConfigUpdate): Promise<void> {
  const requestId = generateId();
  if (useDirectServices()) {
    const svc = await getServices();
    await executeDirectMutation(() => svc.aiConfigurationService.update(config, { requestId }));
    return;
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/ai/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "Idempotency-Key": requestId },
      body: JSON.stringify(config),
    }),
  );
}
