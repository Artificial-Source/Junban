import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pluginRoutes } from "../../src/api/plugins.js";
import {
  PLUGIN_REGISTRY_ERROR_CODE,
  PluginRegistry,
  PluginRegistryError,
} from "../../src/plugins/registry.js";
import { PLUGIN_INSTALL_FAILURE_CODES } from "../../src/plugins/install-result.js";

const { installerConstructorMock, installMock, uninstallMock } = vi.hoisted(() => ({
  installerConstructorMock: vi.fn(),
  installMock: vi.fn(),
  uninstallMock: vi.fn(),
}));

vi.mock("../../src/plugins/installer.js", () => ({
  PluginInstaller: class {
    constructor(...args: unknown[]) {
      installerConstructorMock(...args);
    }
    install = installMock;
    uninstall = uninstallMock;
  },
}));

beforeEach(() => {
  installerConstructorMock.mockReset();
  installMock.mockReset();
  uninstallMock.mockReset();
});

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
    pluginConfig: {
      directory: "/custom/plugins",
      registrySource: "/custom/registry.json",
      maxArchiveBytes: 3 * 1024 * 1024,
    },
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

describe("pluginRoutes store", () => {
  it("uses the configured local registry path for a successful empty store", async () => {
    const loadSpy = vi.spyOn(PluginRegistry.prototype, "loadLocal").mockResolvedValue([]);
    const { app } = makeApp();

    try {
      const response = await app.request("http://localhost/plugins/store");

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ plugins: [] });
      expect(loadSpy).toHaveBeenCalledOnce();
    } finally {
      loadSpy.mockRestore();
    }
  });

  it("loads a configured HTTP registry instead of the local file", async () => {
    const fetchSpy = vi.spyOn(PluginRegistry.prototype, "fetchRemote").mockResolvedValue([]);
    const { app } = makeApp({
      pluginConfig: {
        directory: "/custom/plugins",
        registrySource: "https://registry.example/custom.json",
        maxArchiveBytes: 3 * 1024 * 1024,
      },
    });

    try {
      const response = await app.request("http://localhost/plugins/store");

      expect(response.status).toBe(200);
      expect(fetchSpy).toHaveBeenCalledWith("https://registry.example/custom.json");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("returns a sanitized typed 503 for an unsafe remote registry", async () => {
    const { app } = makeApp({
      pluginConfig: {
        directory: "/custom/plugins",
        registrySource: "http://user:pass@example.com/custom.json?token=secret",
        maxArchiveBytes: 3 * 1024 * 1024,
      },
    });

    const response = await app.request("http://localhost/plugins/store");

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: "Plugin registry request failed",
      code: PLUGIN_REGISTRY_ERROR_CODE,
    });
  });

  it("maps invalid registry failures to the typed store error contract", async () => {
    const loadSpy = vi
      .spyOn(PluginRegistry.prototype, "loadLocal")
      .mockRejectedValue(new PluginRegistryError("invalid"));
    const { app } = makeApp();

    try {
      const response = await app.request("http://localhost/plugins/store");

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toEqual({
        error: "Plugin registry is invalid; schema version 2 is required",
        code: PLUGIN_REGISTRY_ERROR_CODE,
      });
    } finally {
      loadSpy.mockRestore();
    }
  });
});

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

describe("pluginRoutes commands", () => {
  it("uses the canonical success and explicit missing-command contracts", async () => {
    const commandRegistry = {
      get: vi.fn((id: string) => (id === "start-timer" ? { id } : undefined)),
      execute: vi.fn(),
    };
    const { app } = makeApp({ commandRegistry });

    const success = await app.request(
      "http://localhost/plugins/commands/start-timer?source=command-palette",
      { method: "POST" },
    );
    expect(success.status).toBe(200);
    await expect(success.json()).resolves.toEqual({ ok: true });
    expect(commandRegistry.execute).toHaveBeenCalledWith("start-timer");

    const missing = await app.request("http://localhost/plugins/commands/missing", {
      method: "POST",
    });
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toEqual({
      error: 'Command "missing" not found',
      code: "NOT_FOUND",
    });
  });

  it("decodes IDs once and awaits async callback failures in the canonical envelope", async () => {
    const commandRegistry = {
      get: vi.fn((id: string) =>
        id === "timer%25literal" || id === "plugin/command" ? { id } : undefined,
      ),
      execute: vi.fn(async (id: string) => {
        if (id === "timer%25literal") throw new Error("secret callback detail");
      }),
    };
    const { app } = makeApp({ commandRegistry });

    const callbackFailure = await app.request(
      "http://localhost/plugins/commands/timer%2525literal",
      { method: "POST" },
    );
    expect(commandRegistry.execute).toHaveBeenCalledWith("timer%25literal");
    expect(callbackFailure.status).toBe(500);
    await expect(callbackFailure.json()).resolves.toEqual({
      error: "Internal server error",
      code: "INTERNAL_ERROR",
    });

    const encodedSegment = await app.request("http://localhost/plugins/commands/plugin%2Fcommand", {
      method: "POST",
    });
    expect(encodedSegment.status).toBe(200);
    expect(commandRegistry.execute).toHaveBeenCalledWith("plugin/command");

    const malformed = await app.request("http://localhost/plugins/commands/timer%ZZ", {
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

  it("does not treat a trailing path segment as a command alias", async () => {
    const commandRegistry = {
      get: vi.fn(() => ({ id: "start-timer" })),
      execute: vi.fn(),
    };
    const { app } = makeApp({ commandRegistry });

    const response = await app.request(
      "http://localhost/plugins/commands/not-a-command/start-timer",
      { method: "POST" },
    );

    expect(response.status).toBe(404);
    expect(commandRegistry.get).not.toHaveBeenCalled();
    expect(commandRegistry.execute).not.toHaveBeenCalled();
  });
});

describe("pluginRoutes install integrity", () => {
  it("rejects a missing package digest", async () => {
    const { app } = makeApp();

    const response = await app.request("http://localhost/plugins/install", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pluginId: "community-plugin",
        downloadUrl: "https://example.com/plugin.tar.gz",
        localConfirmation: "trusted-local-plugin",
      }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: expect.stringContaining("SHA-256"),
      code: PLUGIN_INSTALL_FAILURE_CODES.INVALID_REQUEST,
    });
    expect(installMock).not.toHaveBeenCalled();
  });

  it("passes a normalized digest and maps typed installer failures", async () => {
    installMock.mockResolvedValue({
      success: false,
      error: "Plugin archive SHA-256 digest mismatch",
      code: PLUGIN_INSTALL_FAILURE_CODES.DIGEST_MISMATCH,
    });
    const { app } = makeApp();

    const response = await app.request("http://localhost/plugins/install", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pluginId: "community-plugin",
        downloadUrl: "https://example.com/plugin.tar.gz",
        sha256: "A".repeat(64),
        localConfirmation: "trusted-local-plugin",
      }),
    });

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({
      success: false,
      error: "Plugin archive SHA-256 digest mismatch",
      code: PLUGIN_INSTALL_FAILURE_CODES.DIGEST_MISMATCH,
    });
    expect(installerConstructorMock).toHaveBeenCalledWith("/custom/plugins", undefined, {
      maxCompressedBytes: 3 * 1024 * 1024,
    });
    expect(installMock).toHaveBeenCalledWith(
      "community-plugin",
      "https://example.com/plugin.tar.gz",
      "a".repeat(64),
    );
  });
});

describe("pluginRoutes uninstall", () => {
  function makeUninstallApp() {
    const pluginLoader = {
      loadAll: vi.fn().mockResolvedValue(undefined),
      get: vi.fn(() => ({
        enabled: false,
        builtin: false,
        manifest: { id: "community-plugin", permissions: ["task:read"] },
      })),
      uninstall: vi.fn(async (_pluginId: string, uninstallFromDisk: () => Promise<unknown>) =>
        uninstallFromDisk(),
      ),
    };
    return makeApp({ pluginLoader });
  }

  it("delegates an uninstall to the loader-owned lifecycle transition", async () => {
    uninstallMock.mockResolvedValue({ success: true });
    const { app, services } = makeUninstallApp();

    const response = await app.request("http://localhost/plugins/community-plugin/uninstall", {
      method: "POST",
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ success: true });
    expect(services.pluginLoader.uninstall).toHaveBeenCalledWith(
      "community-plugin",
      expect.any(Function),
    );
    expect(uninstallMock).toHaveBeenCalledWith("community-plugin");
  });

  it("returns a loader-owned filesystem uninstall failure", async () => {
    uninstallMock.mockResolvedValue({ success: false, error: "filesystem failure" });
    const { app, services } = makeUninstallApp();

    const response = await app.request("http://localhost/plugins/community-plugin/uninstall", {
      method: "POST",
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: false,
      error: "filesystem failure",
    });
    expect(services.pluginLoader.uninstall).toHaveBeenCalledWith(
      "community-plugin",
      expect.any(Function),
    );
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
