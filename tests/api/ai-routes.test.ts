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
    appSettingsService: {
      setRaw: vi.fn((key: string, value: string) => storage.setAppSetting(key, value)),
      deleteRaw: vi.fn((key: string) => storage.deleteAppSetting(key)),
    },
    chatSessionService: {
      clearCurrent: vi.fn(() => chatManager.clearSession()),
    },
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
    await expect(response.json()).resolves.toEqual({ error: "Validation failed" });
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
  it("uses shared validation error body for invalid chat requests", async () => {
    const services = makeServices();
    const app = makeApp(services);
    const response = await app.request("http://localhost/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "" }),
    });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: "Validation failed" });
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
    await expect(response.json()).resolves.toEqual({ error: "Invalid baseUrl" });
    expect(services.appSettingsService.setRaw).not.toHaveBeenCalled();
    expect(services.chatSessionService.clearCurrent).not.toHaveBeenCalled();
  });

  it("saves normalized config before invalidating chat", async () => {
    const services = makeServices();
    const app = makeApp(services);
    const response = await app.request("http://localhost/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl: " https://api.openai.com/v1 " }),
    });
    expect(response.status).toBe(200);
    expect(services.appSettingsService.setRaw).toHaveBeenCalledWith(
      "ai_base_url",
      "https://api.openai.com/v1",
    );
    expect(services.chatSessionService.clearCurrent).toHaveBeenCalled();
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
    expect(services.appSettingsService.deleteRaw).toHaveBeenCalledWith("ai_base_url");
  });
});
