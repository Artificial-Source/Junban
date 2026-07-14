import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { aiRoutes } from "../../src/api/ai.js";
import { ValidationError } from "../../src/core/errors.js";

function makeApp(services: unknown): Hono {
  const app = new Hono();
  app.onError((err, c) => {
    if (err instanceof ValidationError) return c.json({ error: err.message }, 400);
    return c.json({ error: "Internal server error" }, 500);
  });
  app.route("/", aiRoutes(services as never));
  return app;
}

function makeServices() {
  const storage = {
    getAppSetting: vi.fn(),
    setAppSetting: vi.fn(),
    deleteAppSetting: vi.fn(),
  };
  const chatManager = { getSession: vi.fn(() => null), clearSession: vi.fn() };
  const aiConfigurationService = {
    read: vi.fn(async () => ({ provider: null, model: null, baseUrl: null, hasApiKey: false })),
    update: vi.fn(async (input: unknown) => {
      const baseUrl = (input as { baseUrl?: unknown })?.baseUrl;
      if (baseUrl === "http://169.254.169.254/latest/meta-data") {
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
  const aiMemoryService = {
    update: vi.fn((_id: string, input: { content: string; category: string }) => {
      const categories = ["preference", "habit", "context", "instruction", "pattern"];
      if (!input.content || !categories.includes(input.category)) {
        throw new ValidationError("Validation failed");
      }
    }),
  };
  return {
    storage,
    aiConfigurationService,
    chatSessionService: {
      clearCurrent: vi.fn(() => chatManager.clearSession()),
    },
    aiChatService,
    aiMemoryService,
    chatManager,
  };
}

describe("aiRoutes memory validation", () => {
  it("rejects invalid AI memory categories through the application service", async () => {
    const services = makeServices();
    const app = makeApp(services);

    const response = await app.request("http://localhost/memories/mem-1", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "Remember this", category: "server" }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Validation failed",
      code: "VALIDATION_ERROR",
    });
    expect(services.aiMemoryService.update).toHaveBeenCalledWith("mem-1", {
      content: "Remember this",
      category: "server",
    });
  });

  it("accepts valid AI memory categories through the same contract", async () => {
    const services = makeServices();
    const app = makeApp(services);

    const response = await app.request("http://localhost/memories/mem-1", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "Remember this", category: "context" }),
    });

    expect(response.status).toBe(200);
    expect(services.aiMemoryService.update).toHaveBeenCalledWith("mem-1", {
      content: "Remember this",
      category: "context",
    });
  });
});

describe("aiRoutes chat validation", () => {
  it("uses the shared chat switch use case", async () => {
    const services = makeServices();
    const response = await makeApp(services).request("http://localhost/sessions/session-1/switch", {
      method: "POST",
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual([
      { role: "user", content: "restored:session-1" },
    ]);
    expect(services.aiChatService.switch).toHaveBeenCalledWith("session-1");
  });

  it("assigns distinct server identities to identical chats without an idempotency header", async () => {
    const services = makeServices();
    const app = makeApp(services);
    const request = () =>
      app.request("http://localhost/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "intentional duplicate" }),
      });

    const [first, second] = await Promise.all([request(), request()]);
    await Promise.all([first.text(), second.text()]);

    const firstId = services.aiChatService.startMessage.mock.calls[0][1].requestId;
    const secondId = services.aiChatService.startMessage.mock.calls[1][1].requestId;
    expect(firstId).toEqual(expect.any(String));
    expect(secondId).toEqual(expect.any(String));
    expect(secondId).not.toBe(firstId);
    expect(services.aiChatService.run).toHaveBeenCalledWith(expect.anything(), firstId);
    expect(services.aiChatService.run).toHaveBeenCalledWith(expect.anything(), secondId);
  });

  it("preserves an explicit idempotency key for chat retries", async () => {
    const services = makeServices();
    const response = await makeApp(services).request("http://localhost/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "chat-retry-1",
      },
      body: JSON.stringify({ message: "retry" }),
    });
    await response.text();

    expect(services.aiChatService.startMessage).toHaveBeenCalledWith("retry", {
      voiceCall: undefined,
      focusedTaskId: undefined,
      requestId: "chat-retry-1",
    });
    expect(services.aiChatService.run).toHaveBeenCalledWith(expect.anything(), "chat-retry-1");
  });

  it("uses shared validation error body for invalid chat requests", async () => {
    const services = makeServices();
    const app = makeApp(services);
    const response = await app.request("http://localhost/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "" }),
    });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: "Validation failed",
      code: "VALIDATION_ERROR",
      details: { fieldErrors: { message: expect.any(Array) }, formErrors: [] },
    });
  });

  it("maps malformed chat JSON through the canonical request contract", async () => {
    const response = await makeApp(makeServices()).request("http://localhost/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{",
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Invalid JSON in request body",
      code: "INVALID_JSON",
      committed: false,
    });
  });

  it("decodes session IDs exactly once and rejects malformed encoding canonically", async () => {
    const services = makeServices();
    const app = makeApp(services);
    const encoded = await app.request("http://localhost/sessions/session%2525literal/switch", {
      method: "POST",
    });
    expect(encoded.status).toBe(200);
    expect(services.aiChatService.switch).toHaveBeenLastCalledWith("session%25literal");

    const malformed = await app.request("http://localhost/sessions/session%ZZ/switch", {
      method: "POST",
    });
    expect(malformed.status).toBe(400);
    await expect(malformed.json()).resolves.toEqual({
      error: "Invalid URL encoding",
      code: "INVALID_URL_ENCODING",
      committed: false,
      retryable: false,
    });
  });
});

describe("aiRoutes config baseUrl validation", () => {
  it("rejects unsafe baseUrl values before saving", async () => {
    const services = makeServices();
    const app = makeApp(services);
    const response = await app.request("http://localhost/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl: "http://169.254.169.254/latest/meta-data" }),
    });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Invalid baseUrl",
      code: "VALIDATION_ERROR",
    });
    expect(services.aiConfigurationService.update).toHaveBeenCalledWith({
      baseUrl: "http://169.254.169.254/latest/meta-data",
    });
  });

  it("does not route a startsWith-compatible config typo to the mutation", async () => {
    const services = makeServices();
    const response = await makeApp(services).request("http://localhost/configuration", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "openai" }),
    });

    expect(response.status).toBe(404);
    expect(services.aiConfigurationService.update).not.toHaveBeenCalled();
  });

  it("delegates config to the shared application service", async () => {
    const services = makeServices();
    const app = makeApp(services);
    const response = await app.request("http://localhost/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl: " https://api.openai.com/v1 " }),
    });
    expect(response.status).toBe(200);
    expect(services.aiConfigurationService.update).toHaveBeenCalledWith({
      baseUrl: " https://api.openai.com/v1 ",
    });
  });

  it("clears baseUrl when given an empty string", async () => {
    const services = makeServices();
    const app = makeApp(services);
    const response = await app.request("http://localhost/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl: "   " }),
    });
    expect(response.status).toBe(200);
    expect(services.aiConfigurationService.update).toHaveBeenCalledWith({ baseUrl: "   " });
  });
});
