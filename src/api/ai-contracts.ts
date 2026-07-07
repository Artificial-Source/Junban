import { z } from "zod";
import { isAllowedAIBaseUrl } from "../ai/base-url-policy.js";
import { ValidationError } from "../core/errors.js";
import { getSecureSetting, setSecureSetting } from "../storage/encrypted-settings.js";
import type { IStorage } from "../storage/interface.js";

export const AiConfigInput = z.object({
  provider: z.string().min(1).optional(),
  apiKey: z.string().optional(),
  model: z.string().optional(),
  baseUrl: z.string().nullable().optional(),
  authType: z.enum(["api-key", "oauth"]).optional(),
  oauthToken: z.string().optional(),
});

export const AiModelActionInput = z.object({
  model: z.string().min(1),
  baseUrl: z.string().optional(),
});

export const AiChatInput = z.object({
  message: z.string().min(1),
  voiceCall: z.boolean().optional(),
  focusedTaskId: z.string().optional(),
});

export const AiSessionTitleInput = z.object({ title: z.string().min(1).max(200) });

export const AiMemoryUpdateInput = z.object({
  content: z.string().min(1).max(10000),
  category: z.enum(["preference", "habit", "context", "instruction", "pattern"]),
});
export type AiMemoryUpdate = z.infer<typeof AiMemoryUpdateInput>;

export function normalizeBaseUrl(baseUrl: unknown): string | null {
  if (baseUrl == null) return null;
  if (typeof baseUrl !== "string") {
    throw new ValidationError("Invalid baseUrl");
  }
  const trimmed = baseUrl.trim();
  if (!trimmed) return null;
  if (!isAllowedAIBaseUrl(trimmed)) {
    throw new ValidationError("Invalid baseUrl");
  }
  return trimmed;
}

export interface AiConfigInfo {
  provider: string | null;
  model: string | null;
  baseUrl: string | null;
  hasApiKey: boolean;
  authType?: "api-key" | "oauth";
  hasOAuthToken?: boolean;
}

export type AiConfigUpdate = z.infer<typeof AiConfigInput>;

export function getStoredBaseUrl(services: {
  storage: Pick<IStorage, "getAppSetting">;
}): string | undefined {
  const baseUrlSetting = services.storage.getAppSetting("ai_base_url");
  if (!baseUrlSetting?.value) return undefined;
  if (!isAllowedAIBaseUrl(baseUrlSetting.value)) {
    throw new ValidationError("Stored AI baseUrl is no longer allowed");
  }
  return baseUrlSetting.value;
}

export async function readAiConfig(storage: IStorage): Promise<AiConfigInfo> {
  const providerSetting = storage.getAppSetting("ai_provider");
  const modelSetting = storage.getAppSetting("ai_model");
  const baseUrlSetting = storage.getAppSetting("ai_base_url");
  const apiKey = await getSecureSetting(storage, "ai_api_key");
  const authTypeSetting = storage.getAppSetting("ai_auth_type");
  const oauthToken = await getSecureSetting(storage, "ai_oauth_token");
  return {
    provider: providerSetting?.value ?? null,
    model: modelSetting?.value ?? null,
    baseUrl: baseUrlSetting?.value ?? null,
    hasApiKey: !!apiKey,
    authType:
      authTypeSetting?.value === "api-key" || authTypeSetting?.value === "oauth"
        ? authTypeSetting.value
        : undefined,
    hasOAuthToken: !!oauthToken,
  };
}

export async function applyAiConfigUpdate(
  storage: IStorage,
  config: AiConfigUpdate,
): Promise<void> {
  const normalizedBaseUrl =
    config.baseUrl !== undefined ? normalizeBaseUrl(config.baseUrl) : undefined;

  if (config.provider) storage.setAppSetting("ai_provider", config.provider);
  if (config.apiKey) await setSecureSetting(storage, "ai_api_key", config.apiKey);
  if (config.model !== undefined) {
    if (config.model) {
      storage.setAppSetting("ai_model", config.model);
    } else {
      storage.deleteAppSetting("ai_model");
    }
  }
  if (normalizedBaseUrl !== undefined) {
    if (normalizedBaseUrl) {
      storage.setAppSetting("ai_base_url", normalizedBaseUrl);
    } else {
      storage.deleteAppSetting("ai_base_url");
    }
  }
  if (config.authType !== undefined) {
    if (config.authType) {
      storage.setAppSetting("ai_auth_type", config.authType);
    } else {
      storage.deleteAppSetting("ai_auth_type");
    }
  }
  if (config.oauthToken) await setSecureSetting(storage, "ai_oauth_token", config.oauthToken);
}

export function applyAiMemoryUpdate(
  storage: Pick<IStorage, "updateAiMemory">,
  id: string,
  update: AiMemoryUpdate,
): void {
  storage.updateAiMemory(id, update.content, update.category);
}

export function validationErrorBody(error: z.ZodError): { error: string; details: unknown } {
  return { error: "Validation failed", details: error.flatten() };
}
