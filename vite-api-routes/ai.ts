import type { RouteRegistrar } from "./types.js";
import { InvalidJsonBodyError, parseBody, RequestBodyTooLargeError } from "./types.js";
import { DEFAULT_LMSTUDIO_BASE_URL } from "../src/config/defaults.js";
import { getSecureSetting } from "../src/storage/encrypted-settings.js";
import { isAllowedAIBaseUrl } from "../src/ai/base-url-policy.js";
import {
  AiChatInput,
  AiConfigInput,
  applyAiConfigUpdate,
  applyAiMemoryUpdate,
  AiMemoryUpdateInput,
  AiModelActionInput,
  AiSessionTitleInput,
  getStoredBaseUrl,
  readAiConfig,
  validationErrorBody,
} from "../src/api/ai-contracts.js";
import { isSafeIdSegment } from "../src/utils/safe-id.js";
import { ValidationError } from "../src/core/errors.js";

function normalizeAuthType(value: string | undefined): "api-key" | "oauth" | undefined {
  return value === "api-key" || value === "oauth" ? value : undefined;
}

function sendJson(
  res: {
    statusCode: number;
    setHeader: (name: string, value: string) => void;
    end: (chunk: string) => void;
  },
  status: number,
  body: unknown,
): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

function safeIdOr400(
  id: string,
  label: string,
  res: {
    statusCode: number;
    setHeader: (name: string, value: string) => void;
    end: (chunk: string) => void;
  },
): boolean {
  if (isSafeIdSegment(id)) return true;
  sendJson(res, 400, {
    error: `${label} must not contain slashes, path traversal, or control characters`,
  });
  return false;
}

function routeErrorStatus(err: unknown, fallback = 500): number {
  if (err instanceof ValidationError || err instanceof InvalidJsonBodyError) return 400;
  if (err instanceof RequestBodyTooLargeError) return 413;
  return fallback;
}

function sendRouteError(
  res: {
    statusCode: number;
    setHeader: (name: string, value: string) => void;
    end: (chunk: string) => void;
  },
  err: unknown,
  fallbackMessage: string,
): void {
  const message = err instanceof Error ? err.message : fallbackMessage;
  sendJson(res, routeErrorStatus(err), { error: message });
}

export const registerAIRoutes: RouteRegistrar = (server, getServices) => {
  // GET /api/ai/providers — list all registered AI providers
  server.middlewares.use(async (req, res, next) => {
    if (req.url !== "/api/ai/providers" || req.method !== "GET") return next();

    const svc = await getServices();
    const registry = svc.aiProviderRegistry;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const providers = registry.getAll().map((r: any) => ({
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
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(providers));
  });

  // GET/PUT /api/ai/config
  server.middlewares.use(async (req, res, next) => {
    if (!req.url?.startsWith("/api/ai/config")) return next();

    const svc = await getServices();

    if (req.method === "GET") {
      sendJson(res, 200, await readAiConfig(svc.storage));
      return;
    }

    if (req.method === "PUT") {
      try {
        const parsed = AiConfigInput.safeParse(await parseBody(req));
        if (!parsed.success) {
          sendJson(res, 400, validationErrorBody(parsed.error));
          return;
        }
        await applyAiConfigUpdate(svc.storage, parsed.data);
        // Reset chat session when provider config changes
        svc.chatManager.clearSession(svc.storage);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        sendRouteError(res, err, "Invalid AI config");
      }
      return;
    }

    next();
  });

  // GET /api/ai/providers/:name/models — fetch available models for a provider
  server.middlewares.use(async (req, res, next) => {
    const modelsMatch = req.url?.match(/^\/api\/ai\/providers\/([^/]+)\/models(\?.*)?$/);
    if (!modelsMatch || req.method !== "GET") return next();

    try {
      const providerName = decodeURIComponent(modelsMatch[1]);
      const svc = await getServices();
      const url = new URL(req.url!, `http://${req.headers.host ?? "localhost"}`);
      const baseUrlOverride = url.searchParams.get("baseUrl");

      if (baseUrlOverride && !isAllowedAIBaseUrl(baseUrlOverride)) {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ models: [] }));
        return;
      }

      const apiKey = await getSecureSetting(svc.storage, "ai_api_key");
      const storedBaseUrl = getStoredBaseUrl(svc);

      const { fetchAvailableModels } = await import("../src/ai/model-discovery.js");
      const models = await fetchAvailableModels(providerName, {
        apiKey: apiKey ?? undefined,
        baseUrl: baseUrlOverride || storedBaseUrl,
      });

      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ models }));
    } catch {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ models: [] }));
    }
  });

  // POST /api/ai/providers/:name/models/load — load a model (LM Studio)
  server.middlewares.use(async (req, res, next) => {
    const loadMatch = req.url?.match(/^\/api\/ai\/providers\/([^/]+)\/models\/load$/);
    if (!loadMatch || req.method !== "POST") return next();

    try {
      const providerName = decodeURIComponent(loadMatch[1]);
      const svc = await getServices();
      const parsed = AiModelActionInput.safeParse(await parseBody(req));
      if (!parsed.success) {
        sendJson(res, 400, validationErrorBody(parsed.error));
        return;
      }
      const { model: modelKey, baseUrl: baseUrlOverride } = parsed.data;

      if (baseUrlOverride && !isAllowedAIBaseUrl(baseUrlOverride)) {
        sendJson(res, 400, { error: "Invalid baseUrl" });
        return;
      }

      const storedBaseUrl = getStoredBaseUrl(svc);
      const apiKey = await getSecureSetting(svc.storage, "ai_api_key");

      if (providerName === "lmstudio") {
        const { loadLMStudioModel } = await import("../src/ai/model-discovery.js");
        await loadLMStudioModel(
          modelKey,
          baseUrlOverride || storedBaseUrl || DEFAULT_LMSTUDIO_BASE_URL,
          apiKey ?? undefined,
        );
      }

      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to load model";
      res.statusCode = routeErrorStatus(err);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: message }));
    }
  });

  // POST /api/ai/chat — SSE streaming chat
  server.middlewares.use(async (req, res, next) => {
    if (req.url !== "/api/ai/chat" || req.method !== "POST") return next();

    const svc = await getServices();
    let message: string;
    let voiceCall: boolean | undefined;
    let focusedTaskId: string | undefined;
    try {
      const parsed = AiChatInput.safeParse(await parseBody(req));
      if (!parsed.success) {
        sendJson(res, 400, validationErrorBody(parsed.error));
        return;
      }
      ({ message, voiceCall, focusedTaskId } = parsed.data);
    } catch (err) {
      sendRouteError(res, err, "Invalid chat request");
      return;
    }

    // Load provider config
    const providerSetting = svc.storage.getAppSetting("ai_provider");
    if (!providerSetting?.value) {
      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.write(
        `data: ${JSON.stringify({ type: "error", data: "No AI provider configured. Go to Settings to set one up." })}\n\n`,
      );
      res.end();
      return;
    }

    try {
      const { gatherContext } = await import("../src/ai/chat.js");
      const apiKey = await getSecureSetting(svc.storage, "ai_api_key");
      const modelSetting = svc.storage.getAppSetting("ai_model");
      const storedBaseUrl = getStoredBaseUrl(svc);
      const authTypeSetting = svc.storage.getAppSetting("ai_auth_type");
      const oauthToken = await getSecureSetting(svc.storage, "ai_oauth_token");

      const providerConfig = {
        provider: providerSetting.value as string,
        apiKey: apiKey ?? undefined,
        model: modelSetting?.value,
        baseUrl: storedBaseUrl,
        authType: normalizeAuthType(authTypeSetting?.value),
        oauthToken: oauthToken ?? undefined,
      };

      const executor = svc.aiProviderRegistry.createExecutor(providerConfig);

      const toolServices = {
        taskService: svc.taskService,
        projectService: svc.projectService,
        tagService: svc.tagService,
        statsService: svc.statsService,
        storage: svc.storage,
      };

      // Gather context for new sessions
      const isLocalProvider =
        providerSetting.value === "ollama" || providerSetting.value === "lmstudio";
      const contextBlock = await gatherContext(toolServices, {
        compact: isLocalProvider,
        voiceCall,
        focusedTaskId,
      });

      const session = svc.chatManager.getOrCreateSession(executor, toolServices, {
        queries: svc.storage,
        contextBlock,
        toolRegistry: svc.toolRegistry,
        model: modelSetting?.value ?? undefined,
        providerName: providerSetting.value as string,
      });

      session.addUserMessage(message);

      // SSE response
      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");

      for await (const event of session.run()) {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      }

      res.end();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } catch (err: any) {
      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.write(
        `data: ${JSON.stringify({ type: "error", data: err.message ?? "Unknown error" })}\n\n`,
      );
      res.end();
    }
  });

  // GET /api/ai/messages — current chat history (from memory or DB)
  server.middlewares.use(async (req, res, next) => {
    if (req.url !== "/api/ai/messages" || req.method !== "GET") return next();

    const svc = await getServices();
    let session = svc.chatManager.getSession();

    // Try to restore from DB if no in-memory session
    if (!session) {
      try {
        const providerSetting = svc.storage.getAppSetting("ai_provider");
        if (providerSetting?.value) {
          const apiKey = await getSecureSetting(svc.storage, "ai_api_key");
          const modelSetting = svc.storage.getAppSetting("ai_model");
          const storedBaseUrl = getStoredBaseUrl(svc);
          const authTypeSetting = svc.storage.getAppSetting("ai_auth_type");
          const oauthToken = await getSecureSetting(svc.storage, "ai_oauth_token");

          const executor = svc.aiProviderRegistry.createExecutor({
            provider: providerSetting.value as string,
            apiKey: apiKey ?? undefined,
            model: modelSetting?.value,
            baseUrl: storedBaseUrl,
            authType: normalizeAuthType(authTypeSetting?.value),
            oauthToken: oauthToken ?? undefined,
          });

          session = svc.chatManager.restoreSession(
            executor,
            {
              taskService: svc.taskService,
              projectService: svc.projectService,
              tagService: svc.tagService,
              statsService: svc.statsService,
              storage: svc.storage,
            },
            svc.storage,
            {
              toolRegistry: svc.toolRegistry,
              model: modelSetting?.value ?? undefined,
              providerName: providerSetting.value as string,
            },
          );
        }
      } catch {
        // Non-critical — just return empty messages
      }
    }

    const messages = session ? session.getMessages() : [];
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(messages));
  });

  // POST /api/ai/clear — reset chat session
  server.middlewares.use(async (req, res, next) => {
    if (req.url !== "/api/ai/clear" || req.method !== "POST") return next();

    const svc = await getServices();
    svc.chatManager.clearSession(svc.storage);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ ok: true }));
  });

  // ── AI Session Endpoints ──────────────────────────

  // GET /api/ai/sessions — list all chat sessions
  server.middlewares.use(async (req, res, next) => {
    if (req.url !== "/api/ai/sessions" || req.method !== "GET") return next();

    const svc = await getServices();
    const sessions = svc.storage.listChatSessions();
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(sessions));
  });

  // POST /api/ai/sessions/new — start a new chat session
  server.middlewares.use(async (req, res, next) => {
    if (req.url !== "/api/ai/sessions/new" || req.method !== "POST") return next();

    const svc = await getServices();
    // Fire-and-forget memory extraction from current session
    const currentSession = svc.chatManager.getSession();
    if (currentSession) {
      currentSession.extractMemories().catch(() => {});
    }
    svc.chatManager.setSession(null);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ sessionId: "" }));
  });

  // AI session operations: rename, delete, switch, unload
  server.middlewares.use(async (req, res, next) => {
    // PUT /api/ai/sessions/:id/title — rename a session
    const titleMatch = req.url?.match(/^\/api\/ai\/sessions\/([^/]+)\/title$/);
    if (titleMatch && req.method === "PUT") {
      try {
        const svc = await getServices();
        const sessionId = decodeURIComponent(titleMatch[1]);
        if (!safeIdOr400(sessionId, "sessionId", res)) return;
        const parsed = AiSessionTitleInput.safeParse(await parseBody(req));
        if (!parsed.success) {
          sendJson(res, 400, validationErrorBody(parsed.error));
          return;
        }
        svc.storage.renameChatSession(sessionId, parsed.data.title);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true }));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Internal server error";
        res.statusCode = routeErrorStatus(err);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: message }));
      }
      return;
    }

    // POST /api/ai/sessions/:id/switch — switch to a session
    const switchMatch = req.url?.match(/^\/api\/ai\/sessions\/([^/]+)\/switch$/);
    if (switchMatch && req.method === "POST") {
      try {
        const svc = await getServices();
        // Fire-and-forget memory extraction from current session
        const currentSession = svc.chatManager.getSession();
        if (currentSession) {
          currentSession.extractMemories().catch(() => {});
        }
        const sessionId = decodeURIComponent(switchMatch[1]);
        if (!safeIdOr400(sessionId, "sessionId", res)) return;
        const providerSetting = svc.storage.getAppSetting("ai_provider");
        if (!providerSetting?.value) {
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify([]));
          return;
        }

        const apiKey = await getSecureSetting(svc.storage, "ai_api_key");
        const modelSetting = svc.storage.getAppSetting("ai_model");
        const storedBaseUrl = getStoredBaseUrl(svc);
        const authTypeSetting = svc.storage.getAppSetting("ai_auth_type");
        const oauthToken = await getSecureSetting(svc.storage, "ai_oauth_token");

        const executor = svc.aiProviderRegistry.createExecutor({
          provider: providerSetting.value as string,
          apiKey: apiKey ?? undefined,
          model: modelSetting?.value,
          baseUrl: storedBaseUrl,
          authType: normalizeAuthType(authTypeSetting?.value),
          oauthToken: oauthToken ?? undefined,
        });

        const rows = svc.storage.listChatMessages(sessionId);
        if (rows.length === 0) {
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify([]));
          return;
        }

        const toolServices = {
          taskService: svc.taskService,
          projectService: svc.projectService,
          tagService: svc.tagService,
          statsService: svc.statsService,
          storage: svc.storage,
        };

        const systemMessage = svc.chatManager.buildSystemMessage(
          toolServices,
          "",
          providerSetting.value as string,
        );
        const { ChatSession } = await import("../src/ai/chat.js");
        const session = new ChatSession(executor, toolServices, systemMessage, {
          sessionId,
          queries: svc.storage,
          toolRegistry: svc.toolRegistry,
          model: modelSetting?.value ?? undefined,
          providerName: providerSetting.value as string,
        });

        const { deserializeChatMessages } = await import("../src/ai/message-utils.js");
        session.restoreMessages(deserializeChatMessages(rows));

        svc.chatManager.setSession(session);
        const messages = session.getMessages();
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(messages));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Internal server error";
        res.statusCode = routeErrorStatus(err);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: message }));
      }
      return;
    }

    // DELETE /api/ai/sessions/:id — delete a session
    const deleteMatch = req.url?.match(/^\/api\/ai\/sessions\/([^/]+)$/);
    if (deleteMatch && req.method === "DELETE") {
      try {
        const svc = await getServices();
        const sessionId = decodeURIComponent(deleteMatch[1]);
        if (!safeIdOr400(sessionId, "sessionId", res)) return;
        svc.storage.deleteChatSession(sessionId);
        svc.storage.deleteAppSetting(`chat_session_title:${sessionId}`);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true }));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Internal server error";
        res.statusCode = routeErrorStatus(err);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: message }));
      }
      return;
    }

    // POST /api/ai/providers/:name/models/unload — unload a model
    const unloadMatch = req.url?.match(/^\/api\/ai\/providers\/([^/]+)\/models\/unload$/);
    if (unloadMatch && req.method === "POST") {
      try {
        const providerName = decodeURIComponent(unloadMatch[1]);
        const svc = await getServices();
        const parsed = AiModelActionInput.safeParse(await parseBody(req));
        if (!parsed.success) {
          sendJson(res, 400, validationErrorBody(parsed.error));
          return;
        }
        const { model: modelKey, baseUrl: baseUrlOverride } = parsed.data;

        if (baseUrlOverride && !isAllowedAIBaseUrl(baseUrlOverride)) {
          sendJson(res, 400, { error: "Invalid baseUrl" });
          return;
        }

        const storedBaseUrl = getStoredBaseUrl(svc);
        const apiKey = await getSecureSetting(svc.storage, "ai_api_key");

        if (providerName === "lmstudio") {
          const { unloadLMStudioModel } = await import("../src/ai/model-discovery.js");
          await unloadLMStudioModel(
            modelKey,
            baseUrlOverride || storedBaseUrl || DEFAULT_LMSTUDIO_BASE_URL,
            apiKey ?? undefined,
          );
        }

        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true }));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Failed to unload model";
        res.statusCode = routeErrorStatus(err);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: message }));
      }
      return;
    }

    next();
  });

  // ── AI Memory Endpoints ──────────────────────────

  // GET /api/ai/memories — list all AI memories
  server.middlewares.use(async (req, res, next) => {
    if (req.url !== "/api/ai/memories" || req.method !== "GET") return next();

    const svc = await getServices();
    const memories = svc.storage.listAiMemories();
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(memories));
  });

  // AI memory operations: update, delete
  server.middlewares.use(async (req, res, next) => {
    // PUT /api/ai/memories/:id — update a memory
    const updateMatch = req.url?.match(/^\/api\/ai\/memories\/([^/]+)$/);
    if (updateMatch && req.method === "PUT") {
      try {
        const svc = await getServices();
        const id = decodeURIComponent(updateMatch[1]);
        if (!safeIdOr400(id, "memoryId", res)) return;
        const parsed = AiMemoryUpdateInput.safeParse(await parseBody(req));
        if (!parsed.success) {
          sendJson(res, 400, validationErrorBody(parsed.error));
          return;
        }
        applyAiMemoryUpdate(svc.storage, id, parsed.data);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true }));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Internal server error";
        res.statusCode = routeErrorStatus(err);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: message }));
      }
      return;
    }

    // DELETE /api/ai/memories/:id — delete a memory
    const deleteMatch = req.url?.match(/^\/api\/ai\/memories\/([^/]+)$/);
    if (deleteMatch && req.method === "DELETE") {
      try {
        const svc = await getServices();
        const id = decodeURIComponent(deleteMatch[1]);
        if (!safeIdOr400(id, "memoryId", res)) return;
        svc.storage.deleteAiMemory(id);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true }));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Internal server error";
        res.statusCode = routeErrorStatus(err);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: message }));
      }
      return;
    }

    next();
  });
};
