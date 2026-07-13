import { z } from "zod";
import { isAllowedAIBaseUrl } from "./base-url-policy.js";
import type { EventBus } from "../core/event-bus.js";
import { ValidationError } from "../core/errors.js";
import { getSecureSetting, prepareSecureSettingValue } from "../storage/encrypted-settings.js";
import type { IStorage } from "../storage/interface.js";
import {
  aiMutationKey,
  aiPayloadFingerprint,
  DurableMutationCoordinator,
  type AiMutationOptions,
  type DurableMutationOptions,
} from "./durable-mutations.js";

export const AiConfigInput = z.object({
  provider: z.string().min(1).optional(),
  apiKey: z.string().optional(),
  model: z.string().optional(),
  baseUrl: z.string().nullable().optional(),
  authType: z.enum(["api-key", "oauth"]).optional(),
  oauthToken: z.string().optional(),
});

export interface AiConfigInfo {
  provider: string | null;
  model: string | null;
  baseUrl: string | null;
  hasApiKey: boolean;
  authType?: "api-key" | "oauth";
  hasOAuthToken?: boolean;
}

export type AiConfigUpdate = z.infer<typeof AiConfigInput>;

export function normalizeBaseUrl(baseUrl: unknown): string | null {
  if (baseUrl == null) return null;
  if (typeof baseUrl !== "string") throw new ValidationError("Invalid baseUrl");
  const trimmed = baseUrl.trim();
  if (!trimmed) return null;
  if (!isAllowedAIBaseUrl(trimmed)) throw new ValidationError("Invalid baseUrl");
  return trimmed;
}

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

interface AiConfigurationServiceOptions extends DurableMutationOptions {
  /** Clears any provider-bound in-memory session after the settings commit. */
  invalidateChat?: () => void;
  /** Injectable for deterministic encryption-failure tests. */
  prepareSecret?: (key: string, value: string) => Promise<string>;
}

/** Owns validation, secret preparation, atomic AI settings commit, and invalidation. */
export class AiConfigurationService {
  private readonly mutations: DurableMutationCoordinator;
  private readonly invalidateChat?: () => void;
  private readonly prepareSecret: (key: string, value: string) => Promise<string>;

  constructor(
    private readonly storage: IStorage,
    private readonly eventBus?: EventBus,
    options: AiConfigurationServiceOptions = {},
  ) {
    this.mutations = new DurableMutationCoordinator(options);
    this.invalidateChat = options.invalidateChat;
    this.prepareSecret = options.prepareSecret ?? prepareSecureSettingValue;
  }

  read(): Promise<AiConfigInfo> {
    return readAiConfig(this.storage);
  }

  update(input: unknown, options: AiMutationOptions = {}): Promise<void> {
    const parsed = AiConfigInput.safeParse(input);
    if (!parsed.success) {
      throw new ValidationError("Validation failed", parsed.error.flatten());
    }
    const normalized: AiConfigUpdate = {
      ...parsed.data,
      ...(parsed.data.baseUrl === undefined
        ? {}
        : { baseUrl: normalizeBaseUrl(parsed.data.baseUrl) }),
    };
    const fingerprint = aiPayloadFingerprint(normalized);
    const key = aiMutationKey("config", fingerprint, options);

    return this.mutations.run(
      key,
      fingerprint,
      async () => {
        // Secret preparation can be asynchronous in browsers. Complete every
        // validation/encryption step before opening the atomic settings write.
        const [apiKey, oauthToken] = await Promise.all([
          normalized.apiKey
            ? this.prepareSecret("ai_api_key", normalized.apiKey)
            : Promise.resolve(undefined),
          normalized.oauthToken
            ? this.prepareSecret("ai_oauth_token", normalized.oauthToken)
            : Promise.resolve(undefined),
        ]);

        this.storage.runInTransaction(() => {
          if (normalized.provider !== undefined) {
            this.storage.setAppSetting("ai_provider", normalized.provider);
          }
          if (apiKey !== undefined) this.storage.setAppSetting("ai_api_key", apiKey);
          if (normalized.model !== undefined) {
            if (normalized.model) this.storage.setAppSetting("ai_model", normalized.model);
            else this.storage.deleteAppSetting("ai_model");
          }
          if (normalized.baseUrl !== undefined) {
            if (normalized.baseUrl) this.storage.setAppSetting("ai_base_url", normalized.baseUrl);
            else this.storage.deleteAppSetting("ai_base_url");
          }
          if (normalized.authType !== undefined) {
            this.storage.setAppSetting("ai_auth_type", normalized.authType);
          }
          if (oauthToken !== undefined) this.storage.setAppSetting("ai_oauth_token", oauthToken);
        });

        return { outcome: undefined, changed: Object.keys(normalized).length > 0 };
      },
      () => {
        this.invalidateChat?.();
        this.eventBus?.emit("setting:change", { key: "ai_config" });
      },
    );
  }
}
