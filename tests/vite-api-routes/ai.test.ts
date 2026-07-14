import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerAIRoutes } from "../../vite-api-routes/ai.js";
import { DEFAULT_JSON_BODY_LIMIT_BYTES } from "../../vite-api-routes/types.js";
import { ValidationError } from "../../src/core/errors.js";

const modelDiscoveryMocks = vi.hoisted(() => ({
  fetchAvailableModels: vi.fn(),
  loadLMStudioModel: vi.fn(),
}));

vi.mock("../../src/ai/model-discovery.js", () => modelDiscoveryMocks);

type Handler = (
  req: Record<string, unknown>,
  res: Record<string, unknown>,
  next: (err?: unknown) => void,
) => unknown;

function createHarness(options: { bootstrapError?: Error } = {}) {
  const handlers: Handler[] = [];
  const settings = new Map<string, { value: string }>();
  const storage = {
    getAppSetting: vi.fn((key: string) => settings.get(key)),
    setAppSetting: vi.fn((key: string, value: string) => settings.set(key, { value })),
    deleteAppSetting: vi.fn((key: string) => settings.delete(key)),
    listAiMemories: vi.fn(() => []),
    updateAiMemory: vi.fn(),
    deleteAiMemory: vi.fn(),
    listChatSessions: vi.fn(() => []),
    renameChatSession: vi.fn(),
    deleteChatSession: vi.fn(),
    listChatMessages: vi.fn(() => []),
  };
  const chatManager = {
    clearSession: vi.fn(),
    getSession: vi.fn(() => null),
    setSession: vi.fn(),
  };
  const aiConfigurationService = {
    read: vi.fn(async () => ({ provider: null, model: null, baseUrl: null, hasApiKey: false })),
    update: vi.fn(async (input: unknown) => {
      if ((input as { baseUrl?: unknown })?.baseUrl === "http://169.254.169.254/latest/meta-data") {
        throw new ValidationError("Invalid baseUrl");
      }
    }),
  };
  const chatSession = { sessionId: "chat-session" };
  const aiChatService = {
    switch: vi.fn(async (sessionId: string) => [
      { role: "user" as const, content: `restored:${sessionId}` },
    ]),
    startMessage: vi.fn(async (_message: string, _options: { requestId?: string }) => chatSession),
    run: vi.fn(async function* () {
      yield { type: "done" as const, data: "" };
    }),
  };
  const svc = {
    storage,
    aiConfigurationService,
    chatSessionService: {
      clearCurrent: vi.fn(() => chatManager.clearSession()),
    },
    aiMemoryService: {
      update: vi.fn((_id: string, input: { content: string; category: string }) => {
        const categories = ["preference", "habit", "context", "instruction", "pattern"];
        if (!input.content || !categories.includes(input.category)) {
          throw new ValidationError("Validation failed");
        }
      }),
    },
    chatManager,
    aiChatService,
    aiProviderRegistry: {
      getAll: vi.fn(() => []),
      createExecutor: vi.fn(() => ({})),
    },
  };
  const server = {
    middlewares: {
      use: vi.fn((handler: Handler) => handlers.push(handler)),
    },
  } as never;

  registerAIRoutes(server, async () => {
    if (options.bootstrapError) throw options.bootstrapError;
    return svc;
  });

  async function request(method: string, url: string, body?: unknown, raw = false) {
    const chunks =
      body === undefined ? [] : [Buffer.from(raw ? String(body) : JSON.stringify(body))];
    const req = Readable.from(chunks) as Record<string, unknown>;
    req.method = method;
    req.url = url;
    req.headers = { host: "localhost", "content-type": "application/json" };

    let ended = false;
    let text = "";
    const res = {
      statusCode: 200,
      setHeader: vi.fn(),
      write(chunk: string | Buffer) {
        text += chunk.toString();
      },
      end(chunk?: string | Buffer) {
        ended = true;
        if (chunk) text += chunk.toString();
      },
    } as Record<string, unknown>;

    async function dispatch(index: number): Promise<void> {
      if (ended || index >= handlers.length) return;
      let nextPromise: Promise<void> | undefined;
      const next = (err?: unknown) => {
        if (err) throw err;
        nextPromise = dispatch(index + 1);
      };
      await Promise.resolve(handlers[index](req, res, next));
      if (nextPromise) await nextPromise;
    }

    await dispatch(0);
    let json: unknown;
    try {
      json = text ? (JSON.parse(text) as unknown) : undefined;
    } catch {
      json = undefined;
    }
    return {
      status: res.statusCode as number,
      json,
    };
  }

  return { request, svc, settings };
}

describe("vite AI routes", () => {
  beforeEach(() => {
    modelDiscoveryMocks.fetchAvailableModels.mockReset();
    modelDiscoveryMocks.loadLMStudioModel.mockReset();
  });

  it("rejects disallowed provider base URLs when saving config", async () => {
    const { request, svc } = createHarness();

    const response = await request("PUT", "/api/ai/config", {
      provider: "lmstudio",
      baseUrl: "http://169.254.169.254/latest/meta-data",
    });

    expect(response.status).toBe(400);
    expect(response.json).toEqual({ error: "Invalid baseUrl", code: "VALIDATION_ERROR" });
    expect(svc.storage.setAppSetting).not.toHaveBeenCalled();
  });

  it("serializes provider capabilities with explicit transport defaults", async () => {
    const { request, svc } = createHarness();
    svc.aiProviderRegistry.getAll.mockReturnValue([
      {
        pluginId: "provider-plugin",
        plugin: {
          name: "provider:custom",
          displayName: "Custom Provider",
          needsApiKey: true,
          defaultModel: "custom-model",
          defaultBaseUrl: "https://ai.example/v1",
        },
      },
    ]);

    const response = await request("GET", "/api/ai/providers");

    expect(response).toEqual({
      status: 200,
      json: [
        {
          name: "provider:custom",
          displayName: "Custom Provider",
          needsApiKey: true,
          optionalApiKey: false,
          supportsOAuth: false,
          defaultModel: "custom-model",
          defaultBaseUrl: "https://ai.example/v1",
          showBaseUrl: false,
          pluginId: "provider-plugin",
        },
      ],
    });
  });

  it("rejects unsafe model-load base URLs before invoking provider adapters", async () => {
    const { request } = createHarness();

    const response = await request("POST", "/api/ai/providers/lmstudio/models/load", {
      model: "local-model",
      baseUrl: "http://169.254.169.254/latest/meta-data",
    });

    expect(response).toEqual({
      status: 400,
      json: { error: "Invalid baseUrl", code: "VALIDATION_ERROR" },
    });
    expect(modelDiscoveryMocks.loadLMStudioModel).not.toHaveBeenCalled();
  });

  it("matches AI routes by parsed pathname when a query is present", async () => {
    const { request, svc } = createHarness();

    const response = await request("GET", "/api/ai/config?refresh=true");

    expect(response.status).toBe(200);
    expect(response.json).toEqual({ provider: null, model: null, baseUrl: null, hasApiKey: false });
    expect(svc.aiConfigurationService.read).toHaveBeenCalledOnce();
  });

  it("returns 400 for malformed config JSON", async () => {
    const { request } = createHarness();

    const response = await request("PUT", "/api/ai/config", "{", true);

    expect(response.status).toBe(400);
    expect(response.json).toEqual({
      error: "Invalid JSON in request body",
      code: "INVALID_JSON",
      committed: false,
    });
  });

  it("uses the same shared chat switch use case as Hono and direct mode", async () => {
    const { request, svc } = createHarness();
    const response = await request("POST", "/api/ai/sessions/session-1/switch");

    expect(response.status).toBe(200);
    expect(response.json).toEqual([{ role: "user", content: "restored:session-1" }]);
    expect(svc.aiChatService.switch).toHaveBeenCalledWith("session-1");
  });

  it("returns the canonical oversized-body envelope", async () => {
    const { request } = createHarness();
    const oversized = `{"message":"${"x".repeat(DEFAULT_JSON_BODY_LIMIT_BYTES)}"}`;

    const response = await request("POST", "/api/ai/chat", oversized, true);

    expect(response).toEqual({
      status: 413,
      json: { error: "Request body too large", code: "PAYLOAD_TOO_LARGE", committed: false },
    });
  });

  it("assigns distinct server identities to identical chats without an idempotency header", async () => {
    const { request, svc } = createHarness();

    await Promise.all([
      request("POST", "/api/ai/chat", { message: "intentional duplicate" }),
      request("POST", "/api/ai/chat", { message: "intentional duplicate" }),
    ]);

    const firstId = svc.aiChatService.startMessage.mock.calls[0][1].requestId;
    const secondId = svc.aiChatService.startMessage.mock.calls[1][1].requestId;
    expect(firstId).toEqual(expect.any(String));
    expect(secondId).toEqual(expect.any(String));
    expect(secondId).not.toBe(firstId);
    expect(svc.aiChatService.run).toHaveBeenCalledWith(expect.anything(), firstId);
    expect(svc.aiChatService.run).toHaveBeenCalledWith(expect.anything(), secondId);
  });

  it("validates AI chat bodies like Hono", async () => {
    const { request } = createHarness();

    const response = await request("POST", "/api/ai/chat", { message: "" });

    expect(response.status).toBe(400);
    expect(response.json).toMatchObject({
      error: "Validation failed",
      code: "VALIDATION_ERROR",
      details: { fieldErrors: { message: expect.any(Array) }, formErrors: [] },
    });
  });

  it("uses exact config pathnames instead of mutating a startsWith-compatible typo", async () => {
    const { request, svc } = createHarness();

    const response = await request("PUT", "/api/ai/configuration", { provider: "openai" });

    expect(response.json).toBeUndefined();
    expect(svc.aiConfigurationService.update).not.toHaveBeenCalled();
  });

  it("decodes session IDs once and maps malformed URL encoding canonically", async () => {
    const { request, svc } = createHarness();

    const encoded = await request("POST", "/api/ai/sessions/session%2525literal/switch");
    expect(encoded.status).toBe(200);
    expect(svc.aiChatService.switch).toHaveBeenLastCalledWith("session%25literal");

    const malformed = await request("POST", "/api/ai/sessions/session%ZZ/switch");
    expect(malformed).toEqual({
      status: 400,
      json: {
        error: "Invalid URL encoding",
        code: "INVALID_URL_ENCODING",
        committed: false,
        retryable: false,
      },
    });
  });

  it("validates AI memory categories like Hono", async () => {
    const { request, svc } = createHarness();

    const response = await request("PUT", "/api/ai/memories/mem-1", {
      content: "remember this",
      category: "not-a-category",
    });

    expect(response.status).toBe(400);
    expect(response.json).toMatchObject({ error: "Validation failed" });
    expect(svc.storage.updateAiMemory).not.toHaveBeenCalled();
  });

  it("masks bootstrap failures and always terminates AI requests", async () => {
    const { request } = createHarness({ bootstrapError: new Error("secret migration path") });

    for (const [method, path] of [
      ["GET", "/api/ai/providers"],
      ["GET", "/api/ai/config"],
      ["GET", "/api/ai/memories"],
    ] as const) {
      await expect(request(method, path)).resolves.toEqual({
        status: 500,
        json: { error: "Internal server error", code: "INTERNAL_ERROR" },
      });
    }
  });

  it("decodes encoded provider names when fetching models", async () => {
    modelDiscoveryMocks.fetchAvailableModels.mockResolvedValue(["plugin-model"]);
    const { request } = createHarness();

    const response = await request("GET", "/api/ai/providers/plugin%3Acustom/models");

    expect(response.status).toBe(200);
    expect(response.json).toEqual({ models: ["plugin-model"] });
    expect(modelDiscoveryMocks.fetchAvailableModels).toHaveBeenCalledWith("plugin:custom", {
      apiKey: undefined,
      baseUrl: undefined,
    });
  });
});
