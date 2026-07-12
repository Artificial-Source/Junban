import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createStorage() {
  const permissions = new Map<string, string[]>();
  const pluginSettings = new Map<string, string>();

  return {
    getPluginPermissions: vi.fn((pluginId: string) => permissions.get(pluginId) ?? null),
    setPluginPermissions: vi.fn((pluginId: string, pluginPermissions: string[]) => {
      permissions.set(pluginId, [...pluginPermissions]);
    }),
    deletePluginPermissions: vi.fn((pluginId: string) => {
      const deleted = permissions.delete(pluginId);
      return { changes: deleted ? 1 : 0 };
    }),
    loadPluginSettings: vi.fn((pluginId: string) => {
      const settings = pluginSettings.get(pluginId);
      return settings ? { pluginId, settings, updatedAt: "2026-01-01T00:00:00.000Z" } : undefined;
    }),
    savePluginSettings: vi.fn((pluginId: string, settings: string) => {
      pluginSettings.set(pluginId, settings);
    }),
  } as any;
}

async function bootstrapWithStorage(storage: ReturnType<typeof createStorage>) {
  const sqlite = { export: vi.fn(() => new Uint8Array()) };

  vi.doMock("../../../src/db/client-web.js", () => ({
    createWebDb: vi.fn().mockResolvedValue({ db: {}, sqlite }),
  }));
  vi.doMock("../../../src/db/migrate-web.js", () => ({
    runWebMigrations: vi.fn(() => false),
  }));
  vi.doMock("../../../src/db/persistence.js", () => ({
    loadDbFile: vi.fn().mockResolvedValue(null),
    saveDbFile: vi.fn().mockResolvedValue(undefined),
  }));
  vi.doMock("../../../src/storage/sqlite-backend.js", () => ({
    SQLiteBackend: vi.fn(function SQLiteBackend() {
      return storage;
    }),
  }));
  vi.doMock("../../../src/utils/tauri.js", () => ({
    isTauri: vi.fn(() => false),
  }));

  const { bootstrapWeb } = await import("../../../src/bootstrap-web.js");
  return bootstrapWeb();
}

describe("bootstrapWeb built-in plugins", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.doUnmock("../../../src/db/client-web.js");
    vi.doUnmock("../../../src/db/migrate-web.js");
    vi.doUnmock("../../../src/db/persistence.js");
    vi.doUnmock("../../../src/storage/sqlite-backend.js");
    vi.doUnmock("../../../src/utils/tauri.js");
    vi.doUnmock("../../../src/plugins/builtin/registry.js");
    vi.resetModules();
  });

  it("keeps built-in plugins disabled when no permissions have been approved", async () => {
    const services = await bootstrapWithStorage(createStorage());

    expect(services.builtinPlugins.length).toBeGreaterThan(0);
    expect(services.builtinPlugins.every((plugin) => plugin.enabled === false)).toBe(true);
    expect(services.commandRegistry.getAll()).toEqual([]);
    expect(services.uiRegistry.getViews()).toEqual([]);
    expect(services.uiRegistry.getStatusBarItems()).toEqual([]);
  });

  it("does not restore a stale direct-service approval after a newer revoke", async () => {
    const pendingLoad = deferred<void>();
    const loadError = new Error("older direct activation failed");
    vi.doMock("../../../src/plugins/builtin/registry.js", () => ({
      BUILTIN_MANIFESTS: [
        {
          id: "controlled",
          name: "Controlled",
          version: "1.0.0",
          author: "test",
          description: "Controlled concurrency test plugin",
          main: "index.js",
          minJunbanVersion: "1.0.0",
          permissions: ["commands"],
          settings: [],
        },
      ],
      BUILTIN_PLUGIN_LOADERS: {
        controlled: async () => ({
          default: class ControlledPlugin {
            async onLoad() {
              await pendingLoad.promise;
            }

            async onUnload() {}
          },
        }),
      },
    }));

    const storage = createStorage();
    const services = await bootstrapWithStorage(storage);
    const olderApproval = services.approveBuiltinPlugin("controlled", ["commands"]);
    expect(storage.getPluginPermissions("controlled")).toEqual(["commands"]);

    await services.revokeBuiltinPlugin("controlled");
    expect(storage.getPluginPermissions("controlled")).toBeNull();

    const rejection = expect(olderApproval).rejects.toBe(loadError);
    pendingLoad.reject(loadError);
    await rejection;
    expect(storage.getPluginPermissions("controlled")).toBeNull();
  });

  it("loads, unloads, and reloads a built-in plugin through approval and toggle actions", async () => {
    const storage = createStorage();
    const services = await bootstrapWithStorage(storage);
    const pomodoro = services.builtinPlugins.find((plugin) => plugin.id === "pomodoro");

    expect(pomodoro).toBeDefined();
    expect(pomodoro?.enabled).toBe(false);

    await services.approveBuiltinPlugin("pomodoro", pomodoro!.permissions);

    expect(pomodoro?.enabled).toBe(true);
    expect(storage.setPluginPermissions).toHaveBeenCalledWith("pomodoro", pomodoro!.permissions);
    expect(services.commandRegistry.get("pomodoro:start")).toBeDefined();
    expect(services.uiRegistry.getViews()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "pomodoro:pomodoro", pluginId: "pomodoro", icon: "timer" }),
      ]),
    );
    expect(services.uiRegistry.getStatusBarItems()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "pomodoro:pomodoro-timer",
          pluginId: "pomodoro",
          icon: "timer",
        }),
      ]),
    );

    await services.toggleBuiltinPlugin("pomodoro");

    expect(pomodoro?.enabled).toBe(false);
    expect(storage.deletePluginPermissions).toHaveBeenCalledWith("pomodoro");
    expect(services.commandRegistry.getAll()).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ pluginId: "pomodoro" })]),
    );
    expect(services.uiRegistry.getViews()).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ pluginId: "pomodoro" })]),
    );
    expect(services.uiRegistry.getStatusBarItems()).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ pluginId: "pomodoro" })]),
    );

    await services.toggleBuiltinPlugin("pomodoro");

    expect(pomodoro?.enabled).toBe(true);
    expect(services.commandRegistry.get("pomodoro:start")).toBeDefined();
  });
});
