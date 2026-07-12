import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { describe, expect, it, vi } from "vitest";
import { pluginRoutes } from "../../src/api/plugins.js";

function makeApp(serviceOverrides: Record<string, unknown> = {}) {
  const app = new Hono();
  app.use("*", bodyLimit({ maxSize: 1024 }));
  app.onError((err, c) => {
    if (err instanceof SyntaxError) {
      return c.json({ error: "Invalid JSON in request body" }, 400);
    }
    if (err instanceof HTTPException) {
      return c.json({ error: err.message }, err.status);
    }
    return c.json({ error: "Internal server error" }, 500);
  });
  const storage = {
    getAppSetting: vi.fn(() => ({ value: "true" })),
    setAppSetting: vi.fn(),
  };
  const services = {
    storage,
    pluginLoader: {
      loadAll: vi.fn().mockResolvedValue(undefined),
      get: vi.fn(),
      approveAndLoad: vi.fn().mockResolvedValue(undefined),
      unload: vi.fn().mockResolvedValue(undefined),
    },
    ...serviceOverrides,
  };
  app.route("/plugins", pluginRoutes(services as never));
  return { app, storage, services };
}

describe("pluginRoutes community mode", () => {
  it("requires enabled to be a boolean", async () => {
    const { app, storage } = makeApp();

    const response = await app.request("http://localhost/plugins/community-mode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: "false", localConfirmation: "trusted-local-plugin" }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "enabled must be a boolean" });
    expect(storage.setAppSetting).not.toHaveBeenCalled();
  });
});

describe("pluginRoutes toggle", () => {
  function makeToggleApp() {
    const services = {
      pluginLoader: {
        loadAll: vi.fn().mockResolvedValue(undefined),
        get: vi.fn(() => ({
          enabled: false,
          builtin: false,
          manifest: { id: "community-plugin", permissions: [] },
        })),
        approveAndLoad: vi.fn().mockResolvedValue(undefined),
        revokePermissions: vi.fn().mockResolvedValue(undefined),
        unload: vi.fn().mockResolvedValue(undefined),
      },
    };
    return makeApp(services);
  }

  it("deactivates through the guarded permission transition", async () => {
    const { app, services } = makeToggleApp();
    services.pluginLoader.get.mockReturnValue({
      enabled: true,
      builtin: true,
      manifest: { id: "community-plugin", permissions: [] },
    });

    const response = await app.request("http://localhost/plugins/community-plugin/toggle", {
      method: "POST",
    });

    expect(response.status).toBe(200);
    expect(services.pluginLoader.revokePermissions).toHaveBeenCalledWith("community-plugin");
    expect(services.pluginLoader.unload).not.toHaveBeenCalled();
  });

  it("returns 400 for malformed community plugin toggle JSON", async () => {
    const { app, services } = makeToggleApp();

    const response = await app.request("http://localhost/plugins/community-plugin/toggle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{",
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "Invalid JSON in request body" });
    expect(services.pluginLoader.approveAndLoad).not.toHaveBeenCalled();
  });

  it("returns 413 for oversized community plugin toggle JSON", async () => {
    const { app, services } = makeToggleApp();

    const response = await app.request("http://localhost/plugins/community-plugin/toggle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        localConfirmation: "trusted-local-plugin",
        padding: "x".repeat(2048),
      }),
    });

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toMatchObject({ error: expect.any(String) });
    expect(services.pluginLoader.approveAndLoad).not.toHaveBeenCalled();
  });
});
