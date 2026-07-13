import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import type { AppServices } from "../bootstrap.js";
import type { ProviderRegistration } from "../ai/provider/registry.js";
import { DEFAULT_LMSTUDIO_BASE_URL } from "../config/defaults.js";
import {
  AiChatInput,
  AiModelActionInput,
  getStoredBaseUrl,
  validationErrorBody,
} from "./ai-contracts.js";
import { getSecureSetting } from "../storage/encrypted-settings.js";
import { isAllowedAIBaseUrl } from "../ai/base-url-policy.js";
import type { AiMutationOptions } from "../ai/durable-mutations.js";

function mutationOptions(c: Context): AiMutationOptions {
  const requestId = c.req.header("Idempotency-Key")?.trim();
  return requestId ? { requestId } : {};
}

function mutationArgs(c: Context): [] | [AiMutationOptions] {
  const options = mutationOptions(c);
  return options.requestId ? [options] : [];
}

export function aiRoutes(services: AppServices): Hono {
  const app = new Hono();

  // GET /ai/providers
  app.get("/providers", async (c) => {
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
    return c.json(await services.aiConfigurationService.read());
  });

  // PUT /ai/config
  app.put("/config", async (c) => {
    await services.aiConfigurationService.update(await c.req.json(), ...mutationArgs(c));
    return c.json({ ok: true });
  });

  // GET /ai/providers/:name/models
  app.get("/providers/:name/models", async (c) => {
    try {
      const providerName = c.req.param("name");
      const baseUrlOverride = c.req.query("baseUrl");

      // Validate baseUrl override — only allow HTTP(S) on localhost or known provider domains
      if (baseUrlOverride && !isAllowedAIBaseUrl(baseUrlOverride)) {
        return c.json({ models: [] });
      }

      const apiKey = await getSecureSetting(services.storage, "ai_api_key");
      const storedBaseUrl = getStoredBaseUrl(services);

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
    const providerName = c.req.param("name");
    const parsed = AiModelActionInput.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(validationErrorBody(parsed.error), 400);
    }
    const { model: modelKey, baseUrl: baseUrlOverride } = parsed.data;
    // Validate baseUrl override to prevent SSRF
    if (baseUrlOverride && !isAllowedAIBaseUrl(baseUrlOverride)) {
      return c.json({ error: "Invalid baseUrl" }, 400);
    }

    const storedBaseUrl = getStoredBaseUrl(services);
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
    const providerName = decodeURIComponent(c.req.param("name"));
    const parsed = AiModelActionInput.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(validationErrorBody(parsed.error), 400);
    }
    const { model: modelKey, baseUrl: baseUrlOverride } = parsed.data;

    // Validate baseUrl override to prevent SSRF
    if (baseUrlOverride && !isAllowedAIBaseUrl(baseUrlOverride)) {
      return c.json({ error: "Invalid baseUrl" }, 400);
    }

    const storedBaseUrl = getStoredBaseUrl(services);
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
    const parsed = AiChatInput.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(validationErrorBody(parsed.error), 400);
    }
    const { message, voiceCall, focusedTaskId } = parsed.data;

    try {
      const requestId = mutationOptions(c).requestId;
      const session = await services.aiChatService.startMessage(message, {
        voiceCall,
        focusedTaskId,
        requestId,
      });
      if (!session) {
        return streamSSE(c, async (stream) => {
          await stream.writeSSE({
            data: JSON.stringify({
              type: "error",
              data: "No AI provider configured. Go to Settings to set one up.",
            }),
          });
        });
      }

      return streamSSE(c, async (stream) => {
        try {
          for await (const event of services.aiChatService.run(session, requestId)) {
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
    try {
      await services.aiChatService.restoreLatest();
    } catch {
      // A missing or temporarily unavailable provider does not make history fatal.
    }
    return c.json(services.aiChatService.getMessages());
  });

  // POST /ai/clear
  app.post("/clear", async (c) => {
    await services.aiChatService.clear(...mutationArgs(c));
    return c.json({ ok: true });
  });

  // GET /ai/sessions
  app.get("/sessions", async (c) => {
    return c.json(services.chatSessionService.list());
  });

  // POST /ai/sessions/new
  app.post("/sessions/new", async (c) => {
    return c.json(services.aiChatService.startNew());
  });

  // PUT /ai/sessions/:id/title
  app.put("/sessions/:id/title", async (c) => {
    const sessionId = decodeURIComponent(c.req.param("id"));
    await services.chatSessionService.rename(sessionId, await c.req.json(), ...mutationArgs(c));
    return c.json({ ok: true });
  });

  // POST /ai/sessions/:id/switch
  app.post("/sessions/:id/switch", async (c) => {
    const sessionId = decodeURIComponent(c.req.param("id"));
    return c.json(await services.aiChatService.switch(sessionId));
  });

  // DELETE /ai/sessions/:id
  app.delete("/sessions/:id", async (c) => {
    const sessionId = decodeURIComponent(c.req.param("id"));
    await services.aiChatService.delete(sessionId, ...mutationArgs(c));
    return c.json({ ok: true });
  });

  // GET /ai/memories
  app.get("/memories", async (c) => {
    return c.json(services.aiMemoryService.list());
  });

  // PUT /ai/memories/:id
  app.put("/memories/:id", async (c) => {
    const id = decodeURIComponent(c.req.param("id"));
    await services.aiMemoryService.update(id, await c.req.json(), ...mutationArgs(c));
    return c.json({ ok: true });
  });

  // DELETE /ai/memories/:id
  app.delete("/memories/:id", async (c) => {
    const id = decodeURIComponent(c.req.param("id"));
    await services.aiMemoryService.delete(id, ...mutationArgs(c));
    return c.json({ ok: true });
  });

  return app;
}
