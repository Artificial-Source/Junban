import type { IncomingMessage, ServerResponse } from "node:http";
import type { RouteRegistrar } from "./types.js";
import { parseBody } from "./types.js";
import { DEFAULT_LMSTUDIO_BASE_URL } from "../src/config/defaults.js";
import { getSecureSetting } from "../src/storage/encrypted-settings.js";
import { isAllowedAIBaseUrl } from "../src/ai/base-url-policy.js";
import { getStoredBaseUrl, parseAiChat, parseAiModelAction } from "../src/api/ai-contracts.js";
import {
  operationResponse,
  sendCanonicalError,
  useCanonicalAsyncRoutes,
} from "./operation-response.js";
import type { AiMutationOptions } from "../src/ai/durable-mutations.js";
import { ValidationError } from "../src/core/errors.js";
import { operationIdFromUrl } from "../src/application/operations.js";
import { generateId } from "../src/utils/ids.js";

function mutationOptions(req: IncomingMessage): AiMutationOptions {
  const raw = req.headers["idempotency-key"];
  const requestId = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  return requestId ? { requestId } : {};
}

function mutationArgs(req: IncomingMessage): [] | [AiMutationOptions] {
  const options = mutationOptions(req);
  return options.requestId ? [options] : [];
}

function requestUrl(req: IncomingMessage): URL {
  const host = Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host;
  return new URL(req.url ?? "/", `http://${host ?? "localhost"}`);
}

function assertAllowedBaseUrl(baseUrl: string | undefined): void {
  if (baseUrl && !isAllowedAIBaseUrl(baseUrl)) {
    throw new ValidationError("Invalid baseUrl");
  }
}

function setSseHeaders(res: ServerResponse): void {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
}

export const registerAIRoutes: RouteRegistrar = (server, getServices) => {
  const use = useCanonicalAsyncRoutes(server);

  use(async (req, res, next) => {
    const { pathname } = requestUrl(req);
    if (pathname !== "/api/ai" && !pathname.startsWith("/api/ai/")) return next();

    if (pathname === "/api/ai/providers" && req.method === "GET") {
      await operationResponse(res, async () => {
        const registry = (await getServices()).aiProviderRegistry;
        return registry.getAll().map((registration) => ({
          name: registration.plugin.name,
          displayName: registration.plugin.displayName,
          needsApiKey: registration.plugin.needsApiKey,
          optionalApiKey: registration.plugin.optionalApiKey ?? false,
          supportsOAuth: registration.plugin.supportsOAuth ?? false,
          defaultModel: registration.plugin.defaultModel,
          defaultBaseUrl: registration.plugin.defaultBaseUrl,
          showBaseUrl: registration.plugin.showBaseUrl ?? false,
          pluginId: registration.pluginId,
        }));
      });
      return;
    }

    if (pathname === "/api/ai/config" && req.method === "GET") {
      await operationResponse(res, async () => (await getServices()).aiConfigurationService.read());
      return;
    }

    if (pathname === "/api/ai/config" && req.method === "PUT") {
      await operationResponse(res, async () => {
        const services = await getServices();
        await services.aiConfigurationService.update(
          await parseBody(req, { allowEmpty: false }),
          ...mutationArgs(req),
        );
        return { ok: true };
      });
      return;
    }

    const modelsMatch = pathname.match(/^\/api\/ai\/providers\/[^/]+\/models$/);
    if (modelsMatch && req.method === "GET") {
      await operationResponse(res, async () => {
        // Decode from the raw request URL exactly once in the shared contract.
        const providerName = operationIdFromUrl(req.url ?? pathname, 1);
        try {
          const services = await getServices();
          const baseUrlOverride = requestUrl(req).searchParams.get("baseUrl");
          if (baseUrlOverride && !isAllowedAIBaseUrl(baseUrlOverride)) return { models: [] };

          const apiKey = await getSecureSetting(services.storage, "ai_api_key");
          const storedBaseUrl = getStoredBaseUrl(services);
          const { fetchAvailableModels } = await import("../src/ai/model-discovery.js");
          const models = await fetchAvailableModels(providerName, {
            apiKey: apiKey ?? undefined,
            baseUrl: baseUrlOverride || storedBaseUrl,
          });
          return { models };
        } catch {
          return { models: [] };
        }
      });
      return;
    }

    const loadMatch = pathname.match(/^\/api\/ai\/providers\/[^/]+\/models\/load$/);
    if (loadMatch && req.method === "POST") {
      await operationResponse(res, async () => {
        const providerName = operationIdFromUrl(req.url ?? pathname, 2);
        const services = await getServices();
        const { model: modelKey, baseUrl: baseUrlOverride } = parseAiModelAction(
          await parseBody(req, { allowEmpty: false }),
        );
        assertAllowedBaseUrl(baseUrlOverride);

        const storedBaseUrl = getStoredBaseUrl(services);
        const apiKey = await getSecureSetting(services.storage, "ai_api_key");
        if (providerName === "lmstudio") {
          const { loadLMStudioModel } = await import("../src/ai/model-discovery.js");
          await loadLMStudioModel(
            modelKey,
            baseUrlOverride || storedBaseUrl || DEFAULT_LMSTUDIO_BASE_URL,
            apiKey ?? undefined,
          );
        }
        return { ok: true };
      });
      return;
    }

    const unloadMatch = pathname.match(/^\/api\/ai\/providers\/[^/]+\/models\/unload$/);
    if (unloadMatch && req.method === "POST") {
      await operationResponse(res, async () => {
        const providerName = operationIdFromUrl(req.url ?? pathname, 2);
        const services = await getServices();
        const { model: modelKey, baseUrl: baseUrlOverride } = parseAiModelAction(
          await parseBody(req, { allowEmpty: false }),
        );
        assertAllowedBaseUrl(baseUrlOverride);

        const storedBaseUrl = getStoredBaseUrl(services);
        const apiKey = await getSecureSetting(services.storage, "ai_api_key");
        if (providerName === "lmstudio") {
          const { unloadLMStudioModel } = await import("../src/ai/model-discovery.js");
          await unloadLMStudioModel(
            modelKey,
            baseUrlOverride || storedBaseUrl || DEFAULT_LMSTUDIO_BASE_URL,
            apiKey ?? undefined,
          );
        }
        return { ok: true };
      });
      return;
    }

    if (pathname === "/api/ai/chat" && req.method === "POST") {
      let session;
      let requestId: string | undefined;
      try {
        const { message, voiceCall, focusedTaskId } = parseAiChat(
          await parseBody(req, { allowEmpty: false }),
        );
        const services = await getServices();
        requestId = mutationOptions(req).requestId ?? generateId();
        session = await services.aiChatService.startMessage(message, {
          voiceCall,
          focusedTaskId,
          requestId,
        });
        if (!session) {
          setSseHeaders(res);
          res.write(
            `data: ${JSON.stringify({ type: "error", data: "No AI provider configured. Go to Settings to set one up." })}\n\n`,
          );
          res.end();
          return;
        }

        setSseHeaders(res);
        try {
          for await (const event of services.aiChatService.run(session, requestId)) {
            res.write(`data: ${JSON.stringify(event)}\n\n`);
          }
          res.end();
        } catch (error) {
          const errorMsg = error instanceof Error ? error.message : "Unknown error";
          res.write(`data: ${JSON.stringify({ type: "error", data: errorMsg })}\n\n`);
          res.end();
        }
      } catch (error) {
        sendCanonicalError(res, error);
      }
      return;
    }

    if (pathname === "/api/ai/messages" && req.method === "GET") {
      await operationResponse(res, async () => {
        const services = await getServices();
        try {
          await services.aiChatService.restoreLatest();
        } catch {
          // A missing or temporarily unavailable provider does not make history fatal.
        }
        return services.aiChatService.getMessages();
      });
      return;
    }

    if (pathname === "/api/ai/clear" && req.method === "POST") {
      await operationResponse(res, async () => {
        await (await getServices()).aiChatService.clear(...mutationArgs(req));
        return { ok: true };
      });
      return;
    }

    if (pathname === "/api/ai/sessions" && req.method === "GET") {
      await operationResponse(res, async () => (await getServices()).chatSessionService.list());
      return;
    }

    if (pathname === "/api/ai/sessions/new" && req.method === "POST") {
      await operationResponse(res, async () => (await getServices()).aiChatService.startNew());
      return;
    }

    const titleMatch = pathname.match(/^\/api\/ai\/sessions\/[^/]+\/title$/);
    if (titleMatch && req.method === "PUT") {
      await operationResponse(res, async () => {
        const services = await getServices();
        await services.chatSessionService.rename(
          operationIdFromUrl(req.url ?? pathname, 1),
          await parseBody(req, { allowEmpty: false }),
          ...mutationArgs(req),
        );
        return { ok: true };
      });
      return;
    }

    const switchMatch = pathname.match(/^\/api\/ai\/sessions\/[^/]+\/switch$/);
    if (switchMatch && req.method === "POST") {
      await operationResponse(res, async () =>
        (await getServices()).aiChatService.switch(operationIdFromUrl(req.url ?? pathname, 1)),
      );
      return;
    }

    const sessionMatch = pathname.match(/^\/api\/ai\/sessions\/[^/]+$/);
    if (sessionMatch && req.method === "DELETE") {
      await operationResponse(res, async () => {
        await (
          await getServices()
        ).aiChatService.delete(operationIdFromUrl(req.url ?? pathname), ...mutationArgs(req));
        return { ok: true };
      });
      return;
    }

    if (pathname === "/api/ai/memories" && req.method === "GET") {
      await operationResponse(res, async () => (await getServices()).aiMemoryService.list());
      return;
    }

    const memoryMatch = pathname.match(/^\/api\/ai\/memories\/[^/]+$/);
    if (memoryMatch && req.method === "PUT") {
      await operationResponse(res, async () => {
        const services = await getServices();
        await services.aiMemoryService.update(
          operationIdFromUrl(req.url ?? pathname),
          await parseBody(req, { allowEmpty: false }),
          ...mutationArgs(req),
        );
        return { ok: true };
      });
      return;
    }

    if (memoryMatch && req.method === "DELETE") {
      await operationResponse(res, async () => {
        await (
          await getServices()
        ).aiMemoryService.delete(operationIdFromUrl(req.url ?? pathname), ...mutationArgs(req));
        return { ok: true };
      });
      return;
    }

    // A miss must fall through without mutating a startsWith-compatible typo.
    next();
  });
};
