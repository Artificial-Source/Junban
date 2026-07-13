import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AppServices } from "../bootstrap.js";
import type { ProviderRegistration } from "../ai/provider/registry.js";
import { DEFAULT_LMSTUDIO_BASE_URL } from "../config/defaults.js";
import { getStoredBaseUrl, parseAiChat, parseAiModelAction } from "./ai-contracts.js";
import { getSecureSetting } from "../storage/encrypted-settings.js";
import { isAllowedAIBaseUrl } from "../ai/base-url-policy.js";
import type { AiMutationOptions } from "../ai/durable-mutations.js";
import { ValidationError } from "../core/errors.js";
import { operationIdFromUrl } from "../application/operations.js";
import { operationErrorEnvelope } from "./operation-error.js";
import { operationJsonBody, operationResponse } from "./operation-response.js";
import { generateId } from "../utils/ids.js";

function mutationOptions(c: Context): AiMutationOptions {
  const requestId = c.req.header("Idempotency-Key")?.trim();
  return requestId ? { requestId } : {};
}

function mutationArgs(c: Context): [] | [AiMutationOptions] {
  const options = mutationOptions(c);
  return options.requestId ? [options] : [];
}

function canonicalError(c: Context, error: unknown): Response {
  const mapped = operationErrorEnvelope(error);
  return c.json(mapped.body, mapped.status as ContentfulStatusCode);
}

function assertAllowedBaseUrl(baseUrl: string | undefined): void {
  if (baseUrl && !isAllowedAIBaseUrl(baseUrl)) {
    throw new ValidationError("Invalid baseUrl");
  }
}

export function aiRoutes(services: AppServices): Hono {
  const app = new Hono();

  app.get("/providers", (c) =>
    operationResponse(c, async () =>
      services.aiProviderRegistry.getAll().map((r: ProviderRegistration) => ({
        name: r.plugin.name,
        displayName: r.plugin.displayName,
        needsApiKey: r.plugin.needsApiKey,
        optionalApiKey: r.plugin.optionalApiKey ?? false,
        supportsOAuth: r.plugin.supportsOAuth ?? false,
        defaultModel: r.plugin.defaultModel,
        defaultBaseUrl: r.plugin.defaultBaseUrl,
        showBaseUrl: r.plugin.showBaseUrl ?? false,
        pluginId: r.pluginId,
      })),
    ),
  );

  app.get("/config", (c) => operationResponse(c, () => services.aiConfigurationService.read()));

  app.put("/config", (c) =>
    operationResponse(c, async () => {
      await services.aiConfigurationService.update(await operationJsonBody(c), ...mutationArgs(c));
      return { ok: true };
    }),
  );

  app.get("/providers/:name/models", (c) =>
    operationResponse(c, async () => {
      // Read the raw URL segment and decode it exactly once in the shared
      // transport contract; Hono's decoded params must not be decoded again.
      const providerName = operationIdFromUrl(c.req.url, 1);
      try {
        const baseUrlOverride = c.req.query("baseUrl");
        if (baseUrlOverride && !isAllowedAIBaseUrl(baseUrlOverride)) return { models: [] };

        const apiKey = await getSecureSetting(services.storage, "ai_api_key");
        const storedBaseUrl = getStoredBaseUrl(services);
        const { fetchAvailableModels } = await import("../ai/model-discovery.js");
        const models = await fetchAvailableModels(providerName, {
          apiKey: apiKey ?? undefined,
          baseUrl: baseUrlOverride || storedBaseUrl,
        });
        return { models };
      } catch {
        return { models: [] };
      }
    }),
  );

  app.post("/providers/:name/models/load", (c) =>
    operationResponse(c, async () => {
      const providerName = operationIdFromUrl(c.req.url, 2);
      const { model: modelKey, baseUrl: baseUrlOverride } = parseAiModelAction(
        await operationJsonBody(c),
      );
      assertAllowedBaseUrl(baseUrlOverride);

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
      return { ok: true };
    }),
  );

  app.post("/providers/:name/models/unload", (c) =>
    operationResponse(c, async () => {
      const providerName = operationIdFromUrl(c.req.url, 2);
      const { model: modelKey, baseUrl: baseUrlOverride } = parseAiModelAction(
        await operationJsonBody(c),
      );
      assertAllowedBaseUrl(baseUrlOverride);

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
      return { ok: true };
    }),
  );

  app.post("/chat", async (c) => {
    let session;
    let requestId: string | undefined;
    try {
      const { message, voiceCall, focusedTaskId } = parseAiChat(await operationJsonBody(c));
      requestId = mutationOptions(c).requestId ?? generateId();
      session = await services.aiChatService.startMessage(message, {
        voiceCall,
        focusedTaskId,
        requestId,
      });
    } catch (error) {
      return canonicalError(c, error);
    }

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
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : "Unknown error";
        await stream.writeSSE({
          data: JSON.stringify({ type: "error", data: errorMsg }),
        });
      }
    });
  });

  app.get("/messages", (c) =>
    operationResponse(c, async () => {
      try {
        await services.aiChatService.restoreLatest();
      } catch {
        // A missing or temporarily unavailable provider does not make history fatal.
      }
      return services.aiChatService.getMessages();
    }),
  );

  app.post("/clear", (c) =>
    operationResponse(c, async () => {
      await services.aiChatService.clear(...mutationArgs(c));
      return { ok: true };
    }),
  );

  app.get("/sessions", (c) => operationResponse(c, async () => services.chatSessionService.list()));

  app.post("/sessions/new", (c) =>
    operationResponse(c, async () => services.aiChatService.startNew()),
  );

  app.put("/sessions/:id/title", (c) =>
    operationResponse(c, async () => {
      const sessionId = operationIdFromUrl(c.req.url, 1);
      await services.chatSessionService.rename(
        sessionId,
        await operationJsonBody(c),
        ...mutationArgs(c),
      );
      return { ok: true };
    }),
  );

  app.post("/sessions/:id/switch", (c) =>
    operationResponse(c, () => services.aiChatService.switch(operationIdFromUrl(c.req.url, 1))),
  );

  app.delete("/sessions/:id", (c) =>
    operationResponse(c, async () => {
      await services.aiChatService.delete(operationIdFromUrl(c.req.url), ...mutationArgs(c));
      return { ok: true };
    }),
  );

  app.get("/memories", (c) => operationResponse(c, async () => services.aiMemoryService.list()));

  app.put("/memories/:id", (c) =>
    operationResponse(c, async () => {
      await services.aiMemoryService.update(
        operationIdFromUrl(c.req.url),
        await operationJsonBody(c),
        ...mutationArgs(c),
      );
      return { ok: true };
    }),
  );

  app.delete("/memories/:id", (c) =>
    operationResponse(c, async () => {
      await services.aiMemoryService.delete(operationIdFromUrl(c.req.url), ...mutationArgs(c));
      return { ok: true };
    }),
  );

  return app;
}
