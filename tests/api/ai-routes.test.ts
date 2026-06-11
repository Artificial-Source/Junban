import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { aiRoutes } from "../../src/api/ai.js";
import { ValidationError } from "../../src/core/errors.js";

function makeApp(services: unknown): Hono {
  const app = new Hono();
  app.onError((err, c) => {
    if (err instanceof ValidationError) {
      return c.json({ error: err.message }, 400);
    }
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
  return {
    storage,
    chatManager: { clearSession: vi.fn() },
  };
}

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
    expect(services.storage.setAppSetting).not.toHaveBeenCalled();
    expect(services.storage.deleteAppSetting).not.toHaveBeenCalled();
    expect(services.chatManager.clearSession).not.toHaveBeenCalled();
  });

  it("saves trimmed allowed baseUrl values", async () => {
    const services = makeServices();
    const app = makeApp(services);

    const response = await app.request("http://localhost/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl: " https://api.openai.com/v1 " }),
    });

    expect(response.status).toBe(200);
    expect(services.storage.setAppSetting).toHaveBeenCalledWith(
      "ai_base_url",
      "https://api.openai.com/v1",
    );
    expect(services.chatManager.clearSession).toHaveBeenCalledWith(services.storage);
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
    expect(services.storage.deleteAppSetting).toHaveBeenCalledWith("ai_base_url");
  });
});
