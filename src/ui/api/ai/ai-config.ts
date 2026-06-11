import {
  useDirectServices,
  BASE,
  handleResponse,
  handleVoidResponse,
  apiFetch,
} from "../helpers.js";
import { getServices } from "../direct-services.js";
import { isAllowedAIBaseUrl } from "../../../ai/base-url-policy.js";
import { getSecureSetting, setSecureSetting } from "../../../storage/encrypted-settings.js";
import type { AIConfigInfo } from "./ai-types.js";

function normalizeBaseUrl(baseUrl: unknown): string | null {
  if (baseUrl == null) return null;
  if (typeof baseUrl !== "string") {
    throw new Error("Invalid baseUrl");
  }
  const trimmed = baseUrl.trim();
  if (!trimmed) return null;
  if (!isAllowedAIBaseUrl(trimmed)) {
    throw new Error("Invalid baseUrl");
  }
  return trimmed;
}

export async function getAIConfig(): Promise<AIConfigInfo> {
  if (useDirectServices()) {
    const svc = await getServices();
    const providerSetting = svc.storage.getAppSetting("ai_provider");
    const modelSetting = svc.storage.getAppSetting("ai_model");
    const baseUrlSetting = svc.storage.getAppSetting("ai_base_url");
    const apiKey = await getSecureSetting(svc.storage, "ai_api_key");
    const authTypeSetting = svc.storage.getAppSetting("ai_auth_type");
    const oauthToken = await getSecureSetting(svc.storage, "ai_oauth_token");
    return {
      provider: providerSetting?.value ?? null,
      model: modelSetting?.value ?? null,
      baseUrl: baseUrlSetting?.value ?? null,
      hasApiKey: !!apiKey,
      authType: (authTypeSetting?.value as "api-key" | "oauth") ?? undefined,
      hasOAuthToken: !!oauthToken,
    };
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
    if (config.provider) svc.storage.setAppSetting("ai_provider", config.provider);
    if (config.apiKey) await setSecureSetting(svc.storage, "ai_api_key", config.apiKey);
    if (config.model !== undefined) {
      if (config.model) {
        svc.storage.setAppSetting("ai_model", config.model);
      } else {
        svc.storage.deleteAppSetting("ai_model");
      }
    }
    if (config.baseUrl !== undefined) {
      const normalized = normalizeBaseUrl(config.baseUrl);
      if (normalized) {
        svc.storage.setAppSetting("ai_base_url", normalized);
      } else {
        svc.storage.deleteAppSetting("ai_base_url");
      }
    }
    if (config.authType !== undefined) {
      if (config.authType) {
        svc.storage.setAppSetting("ai_auth_type", config.authType);
      } else {
        svc.storage.deleteAppSetting("ai_auth_type");
      }
    }
    if (config.oauthToken) await setSecureSetting(svc.storage, "ai_oauth_token", config.oauthToken);

    // Persist config first so writes are durable even if later session work fails.
    svc.save();

    const ai = await svc.getAIRuntime();
    ai.chatManager.clearSession(svc.storage);
    svc.save();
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
