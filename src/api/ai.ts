import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import type { AppServices } from "../bootstrap.js";
import type { ProviderRegistration } from "../ai/provider/registry.js";
import { deserializeChatMessages } from "../ai/message-utils.js";
import { DEFAULT_LMSTUDIO_BASE_URL } from "../config/defaults.js";
import { createLogger } from "../utils/logger.js";
import { getSecureSetting, setSecureSetting } from "../storage/encrypted-settings.js";
import { isAllowedAIBaseUrl } from "../ai/base-url-policy.js";

const logger = createLogger("api:ai");

const AiConfigInput = z.object({
  provider: z.string().optional(),
  apiKey: z.string().optional(),
  model: z.string().optional(),
  baseUrl: z.string().optional(),
  authType: z.union([z.enum(["api-key", "oauth"]), z.literal("")]).optional(),
  oauthToken: z.string().optional(),
});

const ModelLifecycleInput = z.object({
  model: z.string().min(1),
  baseUrl: z.string().optional(),
});

const ChatInput = z.object({
  message: z.string().min(1),
  voiceCall: z.boolean().optional(),
  focusedTaskId: z.string().optional(),
});

const SessionTitleInput = z.object({
  title: z.string().min(1).max(200),
});

const AiMemoryInput = z.object({
  content: z.string().min(1).max(10000),
  category: z.enum(["preference", "habit", "context", "instruction", "pattern"]),
});

export interface AiRoutesOptions {
  ensurePluginsLoaded?: () => Promise<void>;
}

export function aiRoutes(services: AppServices, options: AiRoutesOptions = {}): Hono {
  const app = new Hono();

  // Promise lock to prevent double plugin init
  let pluginInitPromise: Promise<void> | null = null;
  async function ensurePluginsViaLoader() {
    if (!pluginInitPromise) {
      pluginInitPromise = services.pluginLoader.loadAll().catch((err) => {
        pluginInitPromise = null;
        throw err;
      });
    }
    await pluginInitPromise;
  }

  const ensurePlugins = options.ensurePluginsLoaded ?? ensurePluginsViaLoader;

  function getValidatedStoredBaseUrl(): string | undefined {
    const baseUrlSetting = services.storage.getAppSetting("ai_base_url");
    if (!baseUrlSetting?.value) return undefined;
    if (!isAllowedAIBaseUrl(baseUrlSetting.value)) {
      throw new Error("Stored AI provider baseUrl is not allowed");
    }
    return baseUrlSetting.value;
  }

  async function ensurePluginsBestEffort(route: string): Promise<void> {
    try {
      await ensurePlugins();
    } catch (err) {
      logger.warn(
        `Continuing without plugin AI extensions for ${route}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }

  // GET /ai/providers
  app.get("/providers", async (c) => {
    await ensurePluginsBestEffort("GET /ai/providers");
    const providers = services.aiProviderRegistry.getAll().map((r: ProviderRegistration) => ({
      name: r.plugin.name,
      displayName: r.plugin.displayName,
      needsApiKey: r.plugin.needsApiKey,
      optionalApiKey: r.plugin.optionalApiKey ?? false,
      supportsOAuth: r.plugin.supportsOAuth ?? false,
      defaultModel: r.plugin.defaultModel,
      defaultBaseUrl: r.plugin.defaultBaseUrl,
      showBaseUrl: r.plugin.showBaseUrl ?? false,
      pluginId: r.pluginId,
    }));
    return c.json(providers);
  });

  // GET /ai/config
  app.get("/config", async (c) => {
    const providerSetting = services.storage.getAppSetting("ai_provider");
    const modelSetting = services.storage.getAppSetting("ai_model");
    const baseUrlSetting = services.storage.getAppSetting("ai_base_url");
    const apiKey = await getSecureSetting(services.storage, "ai_api_key");
    const authTypeSetting = services.storage.getAppSetting("ai_auth_type");
    const oauthToken = await getSecureSetting(services.storage, "ai_oauth_token");
    return c.json({
      provider: providerSetting?.value ?? null,
      model: modelSetting?.value ?? null,
      baseUrl: baseUrlSetting?.value ?? null,
      hasApiKey: !!apiKey,
      authType: authTypeSetting?.value ?? undefined,
      hasOAuthToken: !!oauthToken,
    });
  });

  // PUT /ai/config
  app.put("/config", async (c) => {
    const parsed = AiConfigInput.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: "Invalid config payload", details: parsed.error.flatten() }, 400);
    }
    const { provider, apiKey, model, baseUrl, authType, oauthToken } = parsed.data;
    if (provider !== undefined) {
      if (provider) {
        services.storage.setAppSetting("ai_provider", provider);
      } else {
        services.storage.deleteAppSetting("ai_provider");
      }
    }
    if (apiKey !== undefined) {
      if (apiKey) {
        await setSecureSetting(services.storage, "ai_api_key", apiKey);
      } else {
        services.storage.deleteAppSetting("ai_api_key");
      }
    }
    if (model !== undefined) {
      if (model) {
        services.storage.setAppSetting("ai_model", model);
      } else {
        services.storage.deleteAppSetting("ai_model");
      }
    }
    if (baseUrl !== undefined) {
      if (baseUrl) {
        if (!isAllowedAIBaseUrl(baseUrl)) {
          return c.json({ error: "Invalid baseUrl" }, 400);
        }
        services.storage.setAppSetting("ai_base_url", baseUrl);
      } else {
        services.storage.deleteAppSetting("ai_base_url");
      }
    }
    if (authType !== undefined) {
      if (authType) {
        services.storage.setAppSetting("ai_auth_type", authType);
      } else {
        services.storage.deleteAppSetting("ai_auth_type");
      }
    }
    if (oauthToken !== undefined) {
      if (oauthToken) {
        await setSecureSetting(services.storage, "ai_oauth_token", oauthToken);
      } else {
        services.storage.deleteAppSetting("ai_oauth_token");
      }
    }
    services.chatManager.clearSession(services.storage);
    return c.json({ ok: true });
  });

  // GET /ai/providers/:name/models
  app.get("/providers/:name/models", async (c) => {
    await ensurePluginsBestEffort("GET /ai/providers/:name/models");
    try {
      const providerName = c.req.param("name");
      const baseUrlOverride = c.req.query("baseUrl");

      // Validate baseUrl override — only allow HTTP(S) on localhost or known provider domains
      if (baseUrlOverride && !isAllowedAIBaseUrl(baseUrlOverride)) {
        return c.json({ models: [] });
      }

      const apiKey = await getSecureSetting(services.storage, "ai_api_key");
      const storedBaseUrl = getValidatedStoredBaseUrl();

      const { fetchAvailableModels } = await import("../ai/model-discovery.js");
      const models = await fetchAvailableModels(providerName, {
        apiKey: apiKey ?? undefined,
        baseUrl: baseUrlOverride || storedBaseUrl,
      });
      return c.json({ models });
    } catch {
      return c.json({ models: [] });
    }
  });

  // POST /ai/providers/:name/models/load
  app.post("/providers/:name/models/load", async (c) => {
    await ensurePluginsBestEffort("POST /ai/providers/:name/models/load");
    const providerName = c.req.param("name");
    const parsed = ModelLifecycleInput.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: "Invalid model payload", details: parsed.error.flatten() }, 400);
    }
    const { model: modelKey, baseUrl: baseUrlOverride } = parsed.data;
    // Validate baseUrl override to prevent SSRF
    if (baseUrlOverride && !isAllowedAIBaseUrl(baseUrlOverride)) {
      return c.json({ error: "Invalid baseUrl" }, 400);
    }

    let storedBaseUrl: string | undefined;
    try {
      storedBaseUrl = getValidatedStoredBaseUrl();
    } catch {
      return c.json({ error: "Invalid stored baseUrl" }, 400);
    }
    const apiKey = await getSecureSetting(services.storage, "ai_api_key");

    if (providerName === "lmstudio") {
      const { loadLMStudioModel } = await import("../ai/model-discovery.js");
      await loadLMStudioModel(
        modelKey,
        baseUrlOverride || storedBaseUrl || DEFAULT_LMSTUDIO_BASE_URL,
        apiKey ?? undefined,
      );
    }
    return c.json({ ok: true });
  });

  // POST /ai/providers/:name/models/unload
  app.post("/providers/:name/models/unload", async (c) => {
    await ensurePluginsBestEffort("POST /ai/providers/:name/models/unload");
    const providerName = decodeURIComponent(c.req.param("name"));
    const parsed = ModelLifecycleInput.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: "Invalid model payload", details: parsed.error.flatten() }, 400);
    }
    const { model: modelKey, baseUrl: baseUrlOverride } = parsed.data;

    // Validate baseUrl override to prevent SSRF
    if (baseUrlOverride && !isAllowedAIBaseUrl(baseUrlOverride)) {
      return c.json({ error: "Invalid baseUrl" }, 400);
    }

    let storedBaseUrl: string | undefined;
    try {
      storedBaseUrl = getValidatedStoredBaseUrl();
    } catch {
      return c.json({ error: "Invalid stored baseUrl" }, 400);
    }
    const apiKey = await getSecureSetting(services.storage, "ai_api_key");

    if (providerName === "lmstudio") {
      const { unloadLMStudioModel } = await import("../ai/model-discovery.js");
      await unloadLMStudioModel(
        modelKey,
        baseUrlOverride || storedBaseUrl || DEFAULT_LMSTUDIO_BASE_URL,
        apiKey ?? undefined,
      );
    }
    return c.json({ ok: true });
  });

  // POST /ai/chat — SSE streaming chat
  app.post("/chat", async (c) => {
    await ensurePluginsBestEffort("POST /ai/chat");
    const parsed = ChatInput.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: "Invalid chat payload", details: parsed.error.flatten() }, 400);
    }
    const { message, voiceCall, focusedTaskId } = parsed.data;

    const providerSetting = services.storage.getAppSetting("ai_provider");
    if (!providerSetting?.value) {
      return streamSSE(c, async (stream) => {
        await stream.writeSSE({
          data: JSON.stringify({
            type: "error",
            data: "No AI provider configured. Go to Settings to set one up.",
          }),
        });
      });
    }

    try {
      const { gatherContext } = await import("../ai/chat.js");
      const apiKey = await getSecureSetting(services.storage, "ai_api_key");
      const modelSetting = services.storage.getAppSetting("ai_model");
      const storedBaseUrl = getValidatedStoredBaseUrl();
      const authTypeSetting = services.storage.getAppSetting("ai_auth_type");
      const oauthToken = await getSecureSetting(services.storage, "ai_oauth_token");

      const executor = services.aiProviderRegistry.createExecutor({
        provider: providerSetting.value as string,
        apiKey: apiKey ?? undefined,
        model: modelSetting?.value,
        baseUrl: storedBaseUrl,
        authType: authTypeSetting?.value as "api-key" | "oauth" | undefined,
        oauthToken: oauthToken ?? undefined,
      });

      const toolServices = {
        taskService: services.taskService,
        projectService: services.projectService,
        tagService: services.tagService,
        statsService: services.statsService,
        storage: services.storage,
      };

      const isLocalProvider =
        providerSetting.value === "ollama" || providerSetting.value === "lmstudio";
      const contextBlock = await gatherContext(toolServices, {
        compact: isLocalProvider,
        voiceCall,
        focusedTaskId,
      });

      const session = services.chatManager.getOrCreateSession(executor, toolServices, {
        queries: services.storage,
        contextBlock,
        toolRegistry: services.toolRegistry,
        model: modelSetting?.value ?? undefined,
        providerName: providerSetting.value as string,
      });

      session.addUserMessage(message);

      return streamSSE(c, async (stream) => {
        try {
          for await (const event of session.run()) {
            await stream.writeSSE({ data: JSON.stringify(event) });
          }
        } catch (err: unknown) {
          const errorMsg = err instanceof Error ? err.message : "Unknown error";
          await stream.writeSSE({
            data: JSON.stringify({ type: "error", data: errorMsg }),
          });
        }
      });
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : "Unknown error";
      return streamSSE(c, async (stream) => {
        await stream.writeSSE({
          data: JSON.stringify({ type: "error", data: errorMsg }),
        });
      });
    }
  });

  // GET /ai/messages
  app.get("/messages", async (c) => {
    await ensurePluginsBestEffort("GET /ai/messages");
    let session = services.chatManager.getSession();

    if (!session) {
      try {
        const providerSetting = services.storage.getAppSetting("ai_provider");
        if (providerSetting?.value) {
          const apiKey = await getSecureSetting(services.storage, "ai_api_key");
          const modelSetting = services.storage.getAppSetting("ai_model");
          const storedBaseUrl = getValidatedStoredBaseUrl();
          const authTypeSetting = services.storage.getAppSetting("ai_auth_type");
          const oauthToken = await getSecureSetting(services.storage, "ai_oauth_token");

          const executor = services.aiProviderRegistry.createExecutor({
            provider: providerSetting.value as string,
            apiKey: apiKey ?? undefined,
            model: modelSetting?.value,
            baseUrl: storedBaseUrl,
            authType: authTypeSetting?.value as "api-key" | "oauth" | undefined,
            oauthToken: oauthToken ?? undefined,
          });

          session = services.chatManager.restoreSession(
            executor,
            {
              taskService: services.taskService,
              projectService: services.projectService,
              tagService: services.tagService,
              statsService: services.statsService,
              storage: services.storage,
            },
            services.storage,
            {
              toolRegistry: services.toolRegistry,
              model: modelSetting?.value ?? undefined,
              providerName: providerSetting.value as string,
            },
          );
        }
      } catch {
        // Non-critical
      }
    }

    const messages = session ? session.getMessages() : [];
    return c.json(messages);
  });

  // POST /ai/clear
  app.post("/clear", async (c) => {
    services.chatManager.clearSession(services.storage);
    return c.json({ ok: true });
  });

  // GET /ai/sessions
  app.get("/sessions", async (c) => {
    const sessions = services.storage.listChatSessions();
    return c.json(sessions);
  });

  // POST /ai/sessions/new
  app.post("/sessions/new", async (c) => {
    const currentSession = services.chatManager.getSession();
    if (currentSession) {
      currentSession
        .extractMemories()
        .catch((err: unknown) =>
          logger.warn(`Memory extraction failed: ${err instanceof Error ? err.message : err}`),
        );
    }
    services.chatManager.setSession(null);
    return c.json({ sessionId: "" });
  });

  // PUT /ai/sessions/:id/title
  app.put("/sessions/:id/title", async (c) => {
    const sessionId = decodeURIComponent(c.req.param("id"));
    const parsed = SessionTitleInput.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: "Invalid title payload", details: parsed.error.flatten() }, 400);
    }
    const { title } = parsed.data;
    services.storage.renameChatSession(sessionId, title);
    return c.json({ ok: true });
  });

  // POST /ai/sessions/:id/switch
  app.post("/sessions/:id/switch", async (c) => {
    await ensurePluginsBestEffort("POST /ai/sessions/:id/switch");
    const currentSession = services.chatManager.getSession();
    if (currentSession) {
      currentSession
        .extractMemories()
        .catch((err: unknown) =>
          logger.warn(`Memory extraction failed: ${err instanceof Error ? err.message : err}`),
        );
    }
    const sessionId = decodeURIComponent(c.req.param("id"));
    const providerSetting = services.storage.getAppSetting("ai_provider");
    if (!providerSetting?.value) {
      return c.json([]);
    }

    const apiKey = await getSecureSetting(services.storage, "ai_api_key");
    const modelSetting = services.storage.getAppSetting("ai_model");
    let storedBaseUrl: string | undefined;
    try {
      storedBaseUrl = getValidatedStoredBaseUrl();
    } catch {
      return c.json({ error: "Invalid stored baseUrl" }, 400);
    }
    const authTypeSetting = services.storage.getAppSetting("ai_auth_type");
    const oauthToken = await getSecureSetting(services.storage, "ai_oauth_token");

    const executor = services.aiProviderRegistry.createExecutor({
      provider: providerSetting.value as string,
      apiKey: apiKey ?? undefined,
      model: modelSetting?.value,
      baseUrl: storedBaseUrl,
      authType: authTypeSetting?.value as "api-key" | "oauth" | undefined,
      oauthToken: oauthToken ?? undefined,
    });

    const rows = services.storage.listChatMessages(sessionId);
    if (rows.length === 0) {
      return c.json([]);
    }

    const toolServices = {
      taskService: services.taskService,
      projectService: services.projectService,
      tagService: services.tagService,
      statsService: services.statsService,
      storage: services.storage,
    };

    const systemMessage = services.chatManager.buildSystemMessage(
      toolServices,
      "",
      providerSetting.value as string,
    );
    const { ChatSession } = await import("../ai/chat.js");
    const session = new ChatSession(executor, toolServices, systemMessage, {
      sessionId,
      queries: services.storage,
      toolRegistry: services.toolRegistry,
      model: modelSetting?.value ?? undefined,
      providerName: providerSetting.value as string,
    });

    session.restoreMessages(deserializeChatMessages(rows));

    services.chatManager.setSession(session);
    const messages = session.getMessages();
    return c.json(messages);
  });

  // DELETE /ai/sessions/:id
  app.delete("/sessions/:id", async (c) => {
    const sessionId = decodeURIComponent(c.req.param("id"));
    services.storage.deleteChatSession(sessionId);
    services.storage.deleteAppSetting(`chat_session_title:${sessionId}`);
    return c.json({ ok: true });
  });

  // GET /ai/memories
  app.get("/memories", async (c) => {
    const memories = services.storage.listAiMemories();
    return c.json(memories);
  });

  // PUT /ai/memories/:id
  app.put("/memories/:id", async (c) => {
    const id = decodeURIComponent(c.req.param("id"));
    const parsed = AiMemoryInput.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: "Invalid memory payload", details: parsed.error.flatten() }, 400);
    }
    const { content, category } = parsed.data;
    services.storage.updateAiMemory(id, content, category);
    return c.json({ ok: true });
  });

  // DELETE /ai/memories/:id
  app.delete("/memories/:id", async (c) => {
    const id = decodeURIComponent(c.req.param("id"));
    services.storage.deleteAiMemory(id);
    return c.json({ ok: true });
  });

  return app;
}
