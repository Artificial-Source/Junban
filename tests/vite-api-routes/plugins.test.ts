import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerPluginRoutes } from "../../vite-api-routes/plugins.js";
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

type Handler = (
  req: Record<string, unknown>,
  res: Record<string, unknown>,
  next: (err?: unknown) => void,
) => unknown;

function createHarness(
  serviceOverrides: Record<string, unknown> = {},
  getServicesOverride?: () => Promise<never>,
) {
  const handlers: Handler[] = [];
  const server = {
    middlewares: {
      use: vi.fn((handler: Handler) => handlers.push(handler)),
    },
    ssrLoadModule: vi.fn(),
  } as never;
  const storage = { getAppSetting: vi.fn(), setAppSetting: vi.fn() };
  const services = {
    pluginConfig: {
      directory: "/custom/plugins",
      registrySource: "/custom/registry.json",
      maxArchiveBytes: 3 * 1024 * 1024,
    },
    storage,
    pluginLoader: {
      setModuleLoader: vi.fn(),
      loadAll: vi.fn().mockResolvedValue(undefined),
      getAll: vi.fn(() => []),
      get: vi.fn(),
    },
    settingsManager: {
      get: vi.fn(),
      setSetting: vi.fn().mockResolvedValue(undefined),
    },
    taskService: {
      list: vi.fn().mockResolvedValue([]),
    },
    commandRegistry: {
      get: vi.fn(),
      execute: vi.fn(),
    },
    ...serviceOverrides,
  };

  registerPluginRoutes(server, getServicesOverride ?? (async () => services as never));

  return {
    services,
    storage,
    async request(method: string, url: string, body?: unknown, raw = false) {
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

      return {
        status: res.statusCode as number,
        json: text ? (JSON.parse(text) as unknown) : undefined,
      };
    },
  };
}

describe("vite plugin routes", () => {
  it("masks command-route bootstrap rejections with the canonical response", async () => {
    const getServices = vi.fn(async () => {
      throw new Error("secret bootstrap detail");
    });
    const { request } = createHarness({}, getServices);

    const response = await request("POST", "/api/plugins/commands/start-timer");

    expect(response).toEqual({
      status: 500,
      json: { error: "Internal server error", code: "INTERNAL_ERROR" },
    });
  });

  it("preserves the plugin command success response", async () => {
    const commandRegistry = {
      get: vi.fn(() => ({ id: "start-timer" })),
      execute: vi.fn(),
    };
    const { request } = createHarness({ commandRegistry });

    const response = await request(
      "POST",
      "/api/plugins/commands/start-timer?source=command-palette",
    );

    expect(response).toEqual({ status: 200, json: { ok: true } });
    expect(commandRegistry.execute).toHaveBeenCalledWith("start-timer");
  });

  it("preserves the missing plugin command response", async () => {
    const { request } = createHarness();

    const response = await request("POST", "/api/plugins/commands/missing");

    expect(response).toEqual({
      status: 404,
      json: { error: 'Command "missing" not found', code: "NOT_FOUND" },
    });
  });

  it("serializes discovered plugin, command, and UI registry contracts", async () => {
    const pluginLoader = {
      setModuleLoader: vi.fn(),
      loadAll: vi.fn().mockResolvedValue(undefined),
      getAll: vi.fn(() => [
        {
          enabled: true,
          builtin: true,
          manifest: {
            id: "builtin-focus",
            name: "Focus",
            version: "1.2.3",
            author: "ASF",
            description: "Focus tools",
            permissions: ["task:read"],
            settings: [{ id: "duration", type: "number", default: 25 }],
            icon: "timer",
          },
        },
      ]),
      get: vi.fn(),
    };
    const commandRegistry = {
      getAll: vi.fn(() => [{ id: "focus:start", name: "Start focus", hotkey: "Mod+F" }]),
      get: vi.fn(),
      execute: vi.fn(),
    };
    const uiRegistry = {
      getStatusBarItems: vi.fn(() => [{ id: "focus-status", text: "25:00", icon: "timer" }]),
      getPanels: vi.fn(() => [
        { id: "focus-panel", pluginId: "builtin-focus", title: "Focus", icon: "timer" },
      ]),
      getPanelContent: vi.fn(() => "<p>Ready</p>"),
      getViews: vi.fn(() => [
        {
          id: "focus-view",
          name: "Focus",
          icon: "timer",
          slot: "sidebar",
          contentType: "html",
          pluginId: "builtin-focus",
        },
      ]),
    };
    const { request } = createHarness({ pluginLoader, commandRegistry, uiRegistry });

    await expect(request("GET", "/api/plugins")).resolves.toEqual({
      status: 200,
      json: [
        {
          id: "builtin-focus",
          name: "Focus",
          version: "1.2.3",
          author: "ASF",
          description: "Focus tools",
          enabled: true,
          permissions: ["task:read"],
          settings: [{ id: "duration", type: "number", default: 25 }],
          builtin: true,
          icon: "timer",
        },
      ],
    });
    await expect(request("GET", "/api/plugins/commands")).resolves.toEqual({
      status: 200,
      json: [{ id: "focus:start", name: "Start focus", hotkey: "Mod+F" }],
    });
    await expect(request("GET", "/api/plugins/ui/status-bar")).resolves.toEqual({
      status: 200,
      json: [{ id: "focus-status", text: "25:00", icon: "timer" }],
    });
    await expect(request("GET", "/api/plugins/ui/panels")).resolves.toEqual({
      status: 200,
      json: [
        {
          id: "focus-panel",
          pluginId: "builtin-focus",
          title: "Focus",
          icon: "timer",
          content: "<p>Ready</p>",
        },
      ],
    });
    await expect(request("GET", "/api/plugins/ui/views")).resolves.toEqual({
      status: 200,
      json: [
        {
          id: "focus-view",
          name: "Focus",
          icon: "timer",
          slot: "sidebar",
          contentType: "html",
          pluginId: "builtin-focus",
        },
      ],
    });
    expect(pluginLoader.loadAll).toHaveBeenCalledOnce();
    expect(uiRegistry.getPanelContent).toHaveBeenCalledWith("focus-panel");
  });

  it("decodes command IDs exactly once and rejects malformed percent escapes", async () => {
    const commandRegistry = {
      get: vi.fn((id: string) =>
        id === "timer%25literal" || id === "plugin/command" ? { id } : undefined,
      ),
      execute: vi.fn(),
    };
    const { request } = createHarness({ commandRegistry });

    const encoded = await request("POST", "/api/plugins/commands/timer%2525literal");
    expect(encoded).toEqual({ status: 200, json: { ok: true } });
    expect(commandRegistry.execute).toHaveBeenCalledWith("timer%25literal");

    const encodedSegment = await request("POST", "/api/plugins/commands/plugin%2Fcommand");
    expect(encodedSegment).toEqual({ status: 200, json: { ok: true } });
    expect(commandRegistry.execute).toHaveBeenCalledWith("plugin/command");

    const malformed = await request("POST", "/api/plugins/commands/timer%ZZ");
    expect(malformed).toEqual({
      status: 400,
      json: {
        error: "Invalid URL encoding",
        code: "INVALID_URL_ENCODING",
        committed: false,
        retryable: false,
      },
    });
    expect(commandRegistry.get).toHaveBeenCalledTimes(2);
  });

  it("awaits and masks async plugin command callback failures", async () => {
    const commandRegistry = {
      get: vi.fn(() => ({ id: "start-timer" })),
      execute: vi.fn(async () => {
        throw new Error("secret callback detail");
      }),
    };
    const { request } = createHarness({ commandRegistry });

    const response = await request("POST", "/api/plugins/commands/start-timer");

    expect(response).toEqual({
      status: 500,
      json: { error: "Internal server error", code: "INTERNAL_ERROR" },
    });
  });

  it("does not treat a trailing path segment as a command alias", async () => {
    const commandRegistry = {
      get: vi.fn(() => ({ id: "start-timer" })),
      execute: vi.fn(),
    };
    const { request } = createHarness({ commandRegistry });

    const response = await request("POST", "/api/plugins/commands/not-a-command/start-timer");

    expect(response.json).toBeUndefined();
    expect(commandRegistry.get).not.toHaveBeenCalled();
    expect(commandRegistry.execute).not.toHaveBeenCalled();
  });

  it("uses the configured local registry path for a successful empty store", async () => {
    const loadSpy = vi.spyOn(PluginRegistry.prototype, "loadLocal").mockResolvedValue([]);
    const { request } = createHarness();

    try {
      const response = await request("GET", "/api/plugins/store");

      expect(response.status).toBe(200);
      expect(response.json).toEqual({ plugins: [] });
    } finally {
      loadSpy.mockRestore();
    }
  });

  it("loads a configured HTTP registry instead of the local file", async () => {
    const fetchSpy = vi.spyOn(PluginRegistry.prototype, "fetchRemote").mockResolvedValue([]);
    const { request } = createHarness({
      pluginConfig: {
        directory: "/custom/plugins",
        registrySource: "https://registry.example/custom.json",
        maxArchiveBytes: 3 * 1024 * 1024,
      },
    });

    try {
      const response = await request("GET", "/api/plugins/store");

      expect(response.status).toBe(200);
      expect(fetchSpy).toHaveBeenCalledWith("https://registry.example/custom.json");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("returns a sanitized typed 503 for an unsafe remote registry", async () => {
    const { request } = createHarness({
      pluginConfig: {
        directory: "/custom/plugins",
        registrySource: "http://user:pass@example.com/custom.json?token=secret",
        maxArchiveBytes: 3 * 1024 * 1024,
      },
    });

    const response = await request("GET", "/api/plugins/store");

    expect(response.status).toBe(503);
    expect(response.json).toEqual({
      error: "Plugin registry request failed",
      code: PLUGIN_REGISTRY_ERROR_CODE,
    });
  });

  it("maps invalid registry failures to the typed store error contract", async () => {
    const loadSpy = vi
      .spyOn(PluginRegistry.prototype, "loadLocal")
      .mockRejectedValue(new PluginRegistryError("invalid"));
    const { request } = createHarness();

    try {
      const response = await request("GET", "/api/plugins/store");

      expect(response.status).toBe(503);
      expect(response.json).toEqual({
        error: "Plugin registry is invalid; schema version 2 is required",
        code: PLUGIN_REGISTRY_ERROR_CODE,
      });
    } finally {
      loadSpy.mockRestore();
    }
  });

  it("requires a boolean enabled field for community plugin mode", async () => {
    const { request, storage } = createHarness();

    const response = await request("POST", "/api/plugins/community-mode", {
      enabled: "false",
      localConfirmation: "trusted-local-plugin",
    });

    expect(response.status).toBe(400);
    expect(response.json).toEqual({ error: "enabled must be a boolean" });
    expect(storage.setAppSetting).not.toHaveBeenCalled();
  });

  it("returns 400 for malformed community-mode JSON", async () => {
    const { request, storage } = createHarness();

    const response = await request("POST", "/api/plugins/community-mode", "{", true);

    expect(response.status).toBe(400);
    expect(response.json).toEqual({ error: "Invalid JSON in request body" });
    expect(storage.setAppSetting).not.toHaveBeenCalled();
  });

  it("returns 413 for oversized community-mode JSON", async () => {
    const { request, storage } = createHarness();
    const oversizedBody = `{"enabled":true,"localConfirmation":"trusted-local-plugin","padding":"${"x".repeat(10 * 1024 * 1024 + 1)}"}`;

    const response = await request("POST", "/api/plugins/community-mode", oversizedBody, true);

    expect(response.status).toBe(413);
    expect(response.json).toMatchObject({ error: expect.stringContaining("too large") });
    expect(storage.setAppSetting).not.toHaveBeenCalled();
  });

  it("rejects plugin install without a package digest", async () => {
    const { request } = createHarness();

    const response = await request("POST", "/api/plugins/install", {
      pluginId: "community-plugin",
      downloadUrl: "https://example.com/plugin.tar.gz",
      localConfirmation: "trusted-local-plugin",
    });

    expect(response.status).toBe(400);
    expect(response.json).toMatchObject({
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
    const { request } = createHarness();

    const response = await request("POST", "/api/plugins/install", {
      pluginId: "community-plugin",
      downloadUrl: "https://example.com/plugin.tar.gz",
      sha256: "A".repeat(64),
      localConfirmation: "trusted-local-plugin",
    });

    expect(response.status).toBe(422);
    expect(response.json).toEqual({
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

  it("delegates an uninstall to the loader-owned lifecycle transition", async () => {
    uninstallMock.mockResolvedValue({ success: true });
    const pluginLoader = {
      setModuleLoader: vi.fn(),
      loadAll: vi.fn().mockResolvedValue(undefined),
      getAll: vi.fn(() => []),
      get: vi.fn(() => ({
        enabled: false,
        builtin: false,
        manifest: { id: "community-plugin", permissions: ["task:read"] },
      })),
      uninstall: vi.fn(async (_pluginId: string, uninstallFromDisk: () => Promise<unknown>) =>
        uninstallFromDisk(),
      ),
    };
    const { request } = createHarness({ pluginLoader });

    const response = await request("POST", "/api/plugins/community-plugin/uninstall");

    expect(response.status).toBe(200);
    expect(response.json).toEqual({ success: true });
    expect(pluginLoader.uninstall).toHaveBeenCalledWith("community-plugin", expect.any(Function));
    expect(uninstallMock).toHaveBeenCalledWith("community-plugin");
  });

  it("returns a loader-owned filesystem uninstall failure", async () => {
    uninstallMock.mockResolvedValue({ success: false, error: "filesystem failure" });
    const pluginLoader = {
      setModuleLoader: vi.fn(),
      loadAll: vi.fn().mockResolvedValue(undefined),
      getAll: vi.fn(() => []),
      get: vi.fn(() => ({
        enabled: false,
        builtin: false,
        manifest: { id: "community-plugin", permissions: ["task:read"] },
      })),
      uninstall: vi.fn(async (_pluginId: string, uninstallFromDisk: () => Promise<unknown>) =>
        uninstallFromDisk(),
      ),
    };
    const { request } = createHarness({ pluginLoader });

    const response = await request("POST", "/api/plugins/community-plugin/uninstall");

    expect(response.status).toBe(200);
    expect(response.json).toEqual({ success: false, error: "filesystem failure" });
    expect(pluginLoader.uninstall).toHaveBeenCalledWith("community-plugin", expect.any(Function));
  });

  it("deactivates through the guarded permission transition", async () => {
    const pluginLoader = {
      setModuleLoader: vi.fn(),
      loadAll: vi.fn().mockResolvedValue(undefined),
      getAll: vi.fn(() => []),
      get: vi.fn(() => ({
        enabled: true,
        builtin: true,
        manifest: { id: "builtin-plugin", permissions: [] },
      })),
      revokePermissions: vi.fn().mockResolvedValue(undefined),
      unload: vi.fn().mockResolvedValue(undefined),
    };
    const { request } = createHarness({ pluginLoader });

    const response = await request("POST", "/api/plugins/builtin-plugin/toggle");

    expect(response.status).toBe(200);
    expect(pluginLoader.revokePermissions).toHaveBeenCalledWith("builtin-plugin");
    expect(pluginLoader.unload).not.toHaveBeenCalled();
  });

  it("returns 400 for malformed community plugin toggle JSON", async () => {
    const pluginLoader = {
      setModuleLoader: vi.fn(),
      loadAll: vi.fn().mockResolvedValue(undefined),
      getAll: vi.fn(() => []),
      get: vi.fn(() => ({
        enabled: false,
        builtin: false,
        manifest: { id: "community-plugin", permissions: [] },
      })),
      approveAndLoad: vi.fn().mockResolvedValue(undefined),
    };
    const { request } = createHarness({ pluginLoader });

    const response = await request("POST", "/api/plugins/community-plugin/toggle", "{", true);

    expect(response.status).toBe(400);
    expect(response.json).toEqual({ error: "Invalid JSON in request body" });
    expect(pluginLoader.approveAndLoad).not.toHaveBeenCalled();
  });

  it("returns 413 for oversized community plugin toggle JSON", async () => {
    const pluginLoader = {
      setModuleLoader: vi.fn(),
      loadAll: vi.fn().mockResolvedValue(undefined),
      getAll: vi.fn(() => []),
      get: vi.fn(() => ({
        enabled: false,
        builtin: false,
        manifest: { id: "community-plugin", permissions: [] },
      })),
      approveAndLoad: vi.fn().mockResolvedValue(undefined),
    };
    const { request } = createHarness({ pluginLoader });
    const oversizedBody = `{"localConfirmation":"trusted-local-plugin","padding":"${"x".repeat(10 * 1024 * 1024 + 1)}"}`;

    const response = await request(
      "POST",
      "/api/plugins/community-plugin/toggle",
      oversizedBody,
      true,
    );

    expect(response.status).toBe(413);
    expect(response.json).toMatchObject({ error: expect.stringContaining("too large") });
    expect(pluginLoader.approveAndLoad).not.toHaveBeenCalled();
  });

  it("routes timeblocking slot update and delete calls like the Hono plugin route", async () => {
    const updatedSlot = { id: "slot-1", title: "Deep Work", taskIds: [] };
    const store = {
      updateSlot: vi.fn().mockResolvedValue(updatedSlot),
      deleteSlot: vi.fn().mockResolvedValue(undefined),
    };
    const pluginLoader = {
      setModuleLoader: vi.fn(),
      loadAll: vi.fn().mockResolvedValue(undefined),
      getAll: vi.fn().mockReturnValue([
        {
          enabled: true,
          manifest: { id: "timeblocking", permissions: [] },
          instance: { store },
        },
      ]),
      get: vi.fn(),
    };
    const { request } = createHarness({ pluginLoader });

    const updateResponse = await request("POST", "/api/plugins/timeblocking/rpc", {
      method: "updateSlot",
      args: ["slot-1", { taskIds: [] }],
    });
    expect(updateResponse.status).toBe(200);
    expect(updateResponse.json).toEqual({ result: updatedSlot });
    expect(store.updateSlot).toHaveBeenCalledWith("slot-1", { taskIds: [] });

    const invalidUpdateResponse = await request("POST", "/api/plugins/timeblocking/rpc", {
      method: "updateSlot",
      args: ["slot-1", null],
    });
    expect(invalidUpdateResponse.status).toBe(400);
    expect(invalidUpdateResponse.json).toEqual({
      error: "slot updates (args[1]) must be an object",
    });
    expect(store.updateSlot).toHaveBeenCalledTimes(1);

    const deleteResponse = await request("POST", "/api/plugins/timeblocking/rpc", {
      method: "deleteSlot",
      args: ["slot-1"],
    });
    expect(deleteResponse.status).toBe(200);
    expect(deleteResponse.json).toEqual({ result: null });
    expect(store.deleteSlot).toHaveBeenCalledWith("slot-1");
  });
});
