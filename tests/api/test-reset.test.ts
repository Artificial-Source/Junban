import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { AppServices } from "../../src/bootstrap.js";
import { isTestResetAllowed, resetE2EState, testResetRoutes } from "../../src/api/test-reset.js";

function createServices(): AppServices {
  const settings = [
    { key: "onboarding_completed", value: "true", updatedAt: "now" },
    { key: "saved_filters", value: "[]", updatedAt: "now" },
    {
      key: "plugin_permissions:stats",
      value: '["ui:view"]',
      updatedAt: "now",
    },
    { key: "community_plugins_enabled", value: "true", updatedAt: "now" },
    { key: "ai_api_key", value: "keep-secret", updatedAt: "now" },
  ];

  return {
    taskService: {
      list: vi.fn().mockResolvedValue([{ id: "task-1" }]),
      deleteMany: vi.fn().mockResolvedValue(undefined),
    },
    projectService: {
      list: vi.fn().mockResolvedValue([{ id: "project-1" }]),
      delete: vi.fn().mockResolvedValue(undefined),
    },
    tagService: {
      list: vi.fn().mockResolvedValue([{ id: "tag-1" }]),
      delete: vi.fn().mockResolvedValue(undefined),
    },
    pluginLoader: {
      unloadAll: vi.fn().mockResolvedValue(undefined),
      discoverBuiltin: vi.fn().mockResolvedValue([]),
      discover: vi.fn().mockResolvedValue([]),
      getAll: vi
        .fn()
        .mockReturnValue([{ manifest: { id: "stats" } }, { manifest: { id: "timeblocking" } }]),
    },
    settingsManager: {
      reset: vi.fn(),
    },
    storage: {
      listAllAppSettings: vi.fn().mockReturnValue(settings),
      deleteAppSetting: vi.fn().mockReturnValue({ changes: 1 }),
    },
  } as unknown as AppServices;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("test reset contract", () => {
  it("restores canonical E2E-owned data, settings, and plugin state", async () => {
    const services = createServices();

    await resetE2EState(services);

    expect(services.pluginLoader.unloadAll).toHaveBeenCalledBefore(
      vi.mocked(services.taskService.list),
    );
    expect(services.taskService.deleteMany).toHaveBeenCalledWith(["task-1"]);
    expect(services.projectService.delete).toHaveBeenCalledWith("project-1");
    expect(services.tagService.delete).toHaveBeenCalledWith("tag-1");
    expect(services.storage.deleteAppSetting).toHaveBeenCalledWith("onboarding_completed");
    expect(services.storage.deleteAppSetting).toHaveBeenCalledWith("saved_filters");
    expect(services.storage.deleteAppSetting).toHaveBeenCalledWith("plugin_permissions:stats");
    expect(services.storage.deleteAppSetting).toHaveBeenCalledWith("community_plugins_enabled");
    expect(services.storage.deleteAppSetting).not.toHaveBeenCalledWith("ai_api_key");
    expect(services.pluginLoader.discoverBuiltin).toHaveBeenCalled();
    expect(services.pluginLoader.discover).toHaveBeenCalled();
    expect(services.settingsManager.reset).toHaveBeenCalledWith("stats");
    expect(services.settingsManager.reset).toHaveBeenCalledWith("timeblocking");
  });

  it("registers only in test/E2E mode", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("E2E_MODE", "false");
    expect(isTestResetAllowed()).toBe(false);

    vi.stubEnv("E2E_MODE", " TrUe ");
    expect(isTestResetAllowed()).toBe(true);

    vi.stubEnv("E2E_MODE", "yes");
    expect(() => isTestResetAllowed()).toThrow(/E2E_MODE/);
  });

  it("rejects non-loopback Hono requests before resetting state", async () => {
    const services = createServices();
    const app = new Hono();
    app.route(
      "/api/test-reset",
      testResetRoutes(services, () => false),
    );

    const response = await app.request("/api/test-reset", { method: "POST" });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "Test reset is only available to loopback clients",
    });
    expect(services.pluginLoader.unloadAll).not.toHaveBeenCalled();
  });

  it("resets state for an allowed Hono loopback request", async () => {
    const services = createServices();
    const app = new Hono();
    app.route(
      "/api/test-reset",
      testResetRoutes(services, () => true),
    );

    const response = await app.request("/api/test-reset", { method: "POST" });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(services.pluginLoader.unloadAll).toHaveBeenCalled();
  });
});
