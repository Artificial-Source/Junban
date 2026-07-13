import type { RouteRegistrar } from "./types.js";
import { parseBody } from "./types.js";
import { DEFAULT_LMSTUDIO_BASE_URL } from "../src/config/defaults.js";
import { getSecureSetting } from "../src/storage/encrypted-settings.js";
import { isAllowedAIBaseUrl } from "../src/ai/base-url-policy.js";
import {
  AiChatInput,
  AiModelActionInput,
  getStoredBaseUrl,
  validationErrorBody,
} from "../src/api/ai-contracts.js";
import { sendCanonicalError, useCanonicalAsyncRoutes } from "./operation-response.js";
import type { AiMutationOptions } from "../src/ai/durable-mutations.js";

function mutationOptions(req: {
  headers: Record<string, string | string[] | undefined>;
}): AiMutationOptions {
  const raw = req.headers["idempotency-key"];
  const requestId = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  return requestId ? { requestId } : {};
}

function mutationArgs(req: {
  headers: Record<string, string | string[] | undefined>;
}): [] | [AiMutationOptions] {
  const options = mutationOptions(req);
  return options.requestId ? [options] : [];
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

export const registerAIRoutes: RouteRegistrar = (server, getServices) => {
  const use = useCanonicalAsyncRoutes(server);
  // GET /api/ai/providers — list all registered AI providers
  use(async (req, res, next) => {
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
  use(async (req, res, next) => {
    if (!req.url?.startsWith("/api/ai/config")) return next();

    const svc = await getServices();

    if (req.method === "GET") {
      sendJson(res, 200, await svc.aiConfigurationService.read());
      return;
    }

    if (req.method === "PUT") {
      try {
        await svc.aiConfigurationService.update(await parseBody(req), ...mutationArgs(req));
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        sendCanonicalError(res, err);
      }
      return;
    }

    next();
  });

  // GET /api/ai/providers/:name/models — fetch available models for a provider
  use(async (req, res, next) => {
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
  use(async (req, res, next) => {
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
      sendCanonicalError(res, err);
    }
  });

  // POST /api/ai/chat — SSE streaming chat
  use(async (req, res, next) => {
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
      sendCanonicalError(res, err);
      return;
    }

    try {
      const requestId = mutationOptions(req).requestId;
      const session = await svc.aiChatService.startMessage(message, {
        voiceCall,
        focusedTaskId,
        requestId,
      });
      if (!session) {
        res.setHeader("Content-Type", "text/event-stream");
        res.setHeader("Cache-Control", "no-cache");
        res.setHeader("Connection", "keep-alive");
        res.write(
          `data: ${JSON.stringify({ type: "error", data: "No AI provider configured. Go to Settings to set one up." })}\n\n`,
        );
        res.end();
        return;
      }

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      for await (const event of svc.aiChatService.run(session, requestId)) {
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
  use(async (req, res, next) => {
    if (req.url !== "/api/ai/messages" || req.method !== "GET") return next();

    const svc = await getServices();
    try {
      await svc.aiChatService.restoreLatest();
    } catch {
      // A missing or temporarily unavailable provider does not make history fatal.
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(svc.aiChatService.getMessages()));
  });

  // POST /api/ai/clear — reset chat session
  use(async (req, res, next) => {
    if (req.url !== "/api/ai/clear" || req.method !== "POST") return next();

    const svc = await getServices();
    await svc.aiChatService.clear(...mutationArgs(req));
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ ok: true }));
  });

  // ── AI Session Endpoints ──────────────────────────

  // GET /api/ai/sessions — list all chat sessions
  use(async (req, res, next) => {
    if (req.url !== "/api/ai/sessions" || req.method !== "GET") return next();

    const svc = await getServices();
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(svc.chatSessionService.list()));
  });

  // POST /api/ai/sessions/new — start a new chat session
  use(async (req, res, next) => {
    if (req.url !== "/api/ai/sessions/new" || req.method !== "POST") return next();

    const svc = await getServices();
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(svc.aiChatService.startNew()));
  });

  // AI session operations: rename, delete, switch, unload
  use(async (req, res, next) => {
    // PUT /api/ai/sessions/:id/title — rename a session
    const titleMatch = req.url?.match(/^\/api\/ai\/sessions\/([^/]+)\/title$/);
    if (titleMatch && req.method === "PUT") {
      try {
        const svc = await getServices();
        const sessionId = decodeURIComponent(titleMatch[1]);
        await svc.chatSessionService.rename(sessionId, await parseBody(req), ...mutationArgs(req));
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true }));
      } catch (err: unknown) {
        sendCanonicalError(res, err);
      }
      return;
    }

    // POST /api/ai/sessions/:id/switch — switch to a session
    const switchMatch = req.url?.match(/^\/api\/ai\/sessions\/([^/]+)\/switch$/);
    if (switchMatch && req.method === "POST") {
      try {
        const svc = await getServices();
        const sessionId = decodeURIComponent(switchMatch[1]);
        const messages = await svc.aiChatService.switch(sessionId);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(messages));
      } catch (err: unknown) {
        sendCanonicalError(res, err);
      }
      return;
    }

    // DELETE /api/ai/sessions/:id — delete a session
    const deleteMatch = req.url?.match(/^\/api\/ai\/sessions\/([^/]+)$/);
    if (deleteMatch && req.method === "DELETE") {
      try {
        const svc = await getServices();
        const sessionId = decodeURIComponent(deleteMatch[1]);
        await svc.aiChatService.delete(sessionId, ...mutationArgs(req));
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true }));
      } catch (err: unknown) {
        sendCanonicalError(res, err);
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
        sendCanonicalError(res, err);
      }
      return;
    }

    next();
  });

  // ── AI Memory Endpoints ──────────────────────────

  // GET /api/ai/memories — list all AI memories
  use(async (req, res, next) => {
    if (req.url !== "/api/ai/memories" || req.method !== "GET") return next();

    const svc = await getServices();
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(svc.aiMemoryService.list()));
  });

  // AI memory operations: update, delete
  use(async (req, res, next) => {
    // PUT /api/ai/memories/:id — update a memory
    const updateMatch = req.url?.match(/^\/api\/ai\/memories\/([^/]+)$/);
    if (updateMatch && req.method === "PUT") {
      try {
        const svc = await getServices();
        const id = decodeURIComponent(updateMatch[1]);
        await svc.aiMemoryService.update(id, await parseBody(req), ...mutationArgs(req));
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true }));
      } catch (err: unknown) {
        sendCanonicalError(res, err);
      }
      return;
    }

    // DELETE /api/ai/memories/:id — delete a memory
    const deleteMatch = req.url?.match(/^\/api\/ai\/memories\/([^/]+)$/);
    if (deleteMatch && req.method === "DELETE") {
      try {
        const svc = await getServices();
        const id = decodeURIComponent(deleteMatch[1]);
        await svc.aiMemoryService.delete(id, ...mutationArgs(req));
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true }));
      } catch (err: unknown) {
        sendCanonicalError(res, err);
      }
      return;
    }

    next();
  });
};
