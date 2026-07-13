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

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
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
    hasPendingWebMigrations: vi.fn(() => false),
    runWebMigrations: vi.fn(() => false),
  }));
  vi.doMock("../../../src/db/persistence.js", () => ({
    loadDbFile: vi.fn().mockResolvedValue(null),
    saveDbFile: vi.fn().mockResolvedValue(undefined),
    saveDbMigrationBackup: vi.fn().mockResolvedValue(undefined),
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

  it("serializes revoke and blocks stale direct-service registrations", async () => {
    const pendingLoad = deferred<void>();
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
              this.app.commands.register({ id: "late", name: "Late", callback: () => {} });
            }

            async onUnload() {}
          },
        }),
      },
    }));

    const storage = createStorage();
    const services = await bootstrapWithStorage(storage);
    const olderApproval = services.approveBuiltinPlugin("controlled", ["commands"]);
    await flushMicrotasks();
    const revoke = services.revokeBuiltinPlugin("controlled");
    pendingLoad.resolve();

    await expect(olderApproval).rejects.toThrow("no longer current");
    await revoke;
    expect(storage.getPluginPermissions("controlled")).toBeNull();
    expect(services.commandRegistry.get("controlled:late")).toBeUndefined();
  });

  it("joins duplicate browser approvals and revocations", async () => {
    const loadGate = deferred<void>();
    const unloadGate = deferred<void>();
    const onLoad = vi.fn(() => loadGate.promise);
    const onUnload = vi.fn(() => unloadGate.promise);
    vi.doMock("../../../src/plugins/builtin/registry.js", () => ({
      BUILTIN_MANIFESTS: [
        {
          id: "joined",
          name: "Joined",
          version: "1.0.0",
          author: "test",
          description: "Joined transition plugin",
          main: "index.js",
          minJunbanVersion: "1.0.0",
          permissions: ["commands"],
          settings: [],
        },
      ],
      BUILTIN_PLUGIN_LOADERS: {
        joined: async () => ({
          default: class JoinedPlugin {
            onLoad = onLoad;
            onUnload = onUnload;
          },
        }),
      },
    }));

    const storage = createStorage();
    const services = await bootstrapWithStorage(storage);
    const firstApproval = services.approveBuiltinPlugin("joined", ["commands"]);
    const approvalRetry = services.approveBuiltinPlugin("joined", ["commands"]);
    await flushMicrotasks();
    expect(onLoad).toHaveBeenCalledTimes(1);

    loadGate.resolve();
    await Promise.all([firstApproval, approvalRetry]);
    const firstRevoke = services.revokeBuiltinPlugin("joined");
    const revokeRetry = services.revokeBuiltinPlugin("joined");
    await flushMicrotasks();
    expect(onUnload).toHaveBeenCalledTimes(1);

    unloadGate.resolve();
    await Promise.all([firstRevoke, revokeRetry]);
    expect(storage.getPluginPermissions("joined")).toBeNull();
  });

  it("completes browser cleanup when onUnload fails", async () => {
    const onUnload = vi.fn(async () => {
      throw new Error("unload failed");
    });
    vi.doMock("../../../src/plugins/builtin/registry.js", () => ({
      BUILTIN_MANIFESTS: [
        {
          id: "failed-unload",
          name: "Failed unload",
          version: "1.0.0",
          author: "test",
          description: "Failed unload plugin",
          main: "index.js",
          minJunbanVersion: "1.0.0",
          permissions: ["commands"],
          settings: [],
        },
      ],
      BUILTIN_PLUGIN_LOADERS: {
        "failed-unload": async () => ({
          default: class FailedUnloadPlugin {
            async onLoad() {
              this.app.commands.register({ id: "command", name: "Command", callback: () => {} });
            }
            onUnload = onUnload;
          },
        }),
      },
    }));

    const storage = createStorage();
    const services = await bootstrapWithStorage(storage);
    await services.approveBuiltinPlugin("failed-unload", ["commands"]);
    await services.revokeBuiltinPlugin("failed-unload");

    expect(onUnload).toHaveBeenCalledTimes(1);
    expect(services.commandRegistry.get("failed-unload:command")).toBeUndefined();
    expect(storage.getPluginPermissions("failed-unload")).toBeNull();
  });

  it("joins shutdown preparation and permits only unload cleanup writes", async () => {
    const ticks = vi.fn();
    const callback = vi.fn();
    const onUnload = vi.fn(async function (this: any) {
      this.app.events.off("task:create", callback);
      await this.app.storage.set("lastShutdown", "clean");
      clearInterval(this.timer);
    });
    vi.doMock("../../../src/plugins/builtin/registry.js", () => ({
      BUILTIN_MANIFESTS: [
        {
          id: "cleanup",
          name: "Cleanup",
          version: "1.0.0",
          author: "test",
          description: "Shutdown cleanup test plugin",
          main: "index.js",
          minJunbanVersion: "1.0.0",
          permissions: ["task:read", "storage"],
          settings: [],
        },
      ],
      BUILTIN_PLUGIN_LOADERS: {
        cleanup: async () => ({
          default: class CleanupPlugin {
            timer: ReturnType<typeof setInterval> | undefined;
            app: any;

            async onLoad() {
              this.app.events.on("task:create", callback);
              this.timer = setInterval(ticks, 10);
            }

            onUnload = onUnload;
          },
        }),
      },
    }));

    const storage = createStorage();
    const services = await bootstrapWithStorage(storage);
    await services.approveBuiltinPlugin("cleanup", ["task:read", "storage"]);
    const { saveDbFile } = await import("../../../src/db/persistence.js");
    vi.mocked(saveDbFile).mockClear();
    await vi.advanceTimersByTimeAsync(20);
    expect(ticks).toHaveBeenCalledTimes(2);
    expect(services.eventBus.listenerCount("task:create")).toBe(1);

    const first = services.prepareShutdown("quit");
    const repeated = services.prepareShutdown("restart");
    expect(repeated).toBe(first);
    storage.setPluginPermissions.mockClear();
    expect(() => services.storage.setPluginPermissions("late", [])).toThrow("shutting down");
    expect(storage.setPluginPermissions).not.toHaveBeenCalled();
    await Promise.all([first, repeated]);

    expect(onUnload).toHaveBeenCalledTimes(1);
    expect(services.eventBus.listenerCount("task:create")).toBe(0);
    expect(storage.loadPluginSettings("cleanup")).toMatchObject({
      settings: JSON.stringify({ lastShutdown: "clean" }),
    });
    expect(saveDbFile).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30);
    expect(ticks).toHaveBeenCalledTimes(2);
    services.eventBus.emit("task:create", {} as never);
    expect(callback).not.toHaveBeenCalled();
  });

  it("joins cancellation and reloads exactly the plugins active at preparation", async () => {
    const activeLoad = vi.fn(async () => undefined);
    const activeUnload = vi.fn(async () => undefined);
    const inactiveLoad = vi.fn(async () => undefined);
    vi.doMock("../../../src/plugins/builtin/registry.js", () => ({
      BUILTIN_MANIFESTS: [
        {
          id: "active",
          name: "Active",
          version: "1.0.0",
          author: "test",
          description: "Active cancellation test plugin",
          main: "index.js",
          minJunbanVersion: "1.0.0",
          permissions: ["commands"],
          settings: [],
        },
        {
          id: "inactive",
          name: "Inactive",
          version: "1.0.0",
          author: "test",
          description: "Inactive cancellation test plugin",
          main: "index.js",
          minJunbanVersion: "1.0.0",
          permissions: ["commands"],
          settings: [],
        },
      ],
      BUILTIN_PLUGIN_LOADERS: {
        active: async () => ({
          default: class ActivePlugin {
            onLoad = activeLoad;
            onUnload = activeUnload;
          },
        }),
        inactive: async () => ({
          default: class InactivePlugin {
            onLoad = inactiveLoad;
            async onUnload() {}
          },
        }),
      },
    }));

    const storage = createStorage();
    const services = await bootstrapWithStorage(storage);
    await services.approveBuiltinPlugin("active", ["commands"]);
    await services.prepareShutdown("quit");

    const first = services.cancelShutdownPreparation();
    const repeated = services.cancelShutdownPreparation();
    expect(repeated).toBe(first);
    await Promise.all([first, repeated]);

    expect(activeLoad).toHaveBeenCalledTimes(2);
    expect(activeUnload).toHaveBeenCalledTimes(1);
    expect(inactiveLoad).not.toHaveBeenCalled();
    expect(services.builtinPlugins.find((plugin) => plugin.id === "active")?.enabled).toBe(true);
    expect(services.builtinPlugins.find((plugin) => plugin.id === "inactive")?.enabled).toBe(false);
    expect(() => services.storage.setPluginPermissions("accepted", [])).not.toThrow();
  });

  it("keeps ordinary writes quiesced until a deferred reactivation onLoad settles", async () => {
    const reactivationStarted = deferred<void>();
    const reactivationGate = deferred<void>();
    let loads = 0;
    vi.doMock("../../../src/plugins/builtin/registry.js", () => ({
      BUILTIN_MANIFESTS: [
        {
          id: "deferred-reactivation",
          name: "Deferred reactivation",
          version: "1.0.0",
          author: "test",
          description: "Deferred cancellation reactivation plugin",
          main: "index.js",
          minJunbanVersion: "1.0.0",
          permissions: ["storage"],
          settings: [],
        },
      ],
      BUILTIN_PLUGIN_LOADERS: {
        "deferred-reactivation": async () => ({
          default: class DeferredReactivationPlugin {
            app: any;

            async onLoad() {
              loads += 1;
              if (loads !== 2) return;
              await this.app.storage.set("reactivated", true);
              reactivationStarted.resolve();
              await reactivationGate.promise;
            }

            async onUnload() {}
          },
        }),
      },
    }));

    const storage = createStorage();
    const services = await bootstrapWithStorage(storage);
    expect(services.settingsManager).not.toHaveProperty("setStorageValueForReactivation");
    await services.approveBuiltinPlugin("deferred-reactivation", ["storage"]);
    await services.prepareShutdown("quit");

    const cancellation = services.cancelShutdownPreparation();
    await reactivationStarted.promise;
    storage.setPluginPermissions.mockClear();
    expect(() => services.storage.setPluginPermissions("ordinary", [])).toThrow("shutting down");
    expect(storage.setPluginPermissions).not.toHaveBeenCalled();
    await expect(
      services.settingsManager.setStorageValue("deferred-reactivation", "ordinary", true),
    ).rejects.toThrow("shutting down");
    expect(services.settingsManager.getAll("deferred-reactivation")).not.toHaveProperty("ordinary");

    reactivationGate.resolve();
    await cancellation;
    expect(storage.loadPluginSettings("deferred-reactivation")).toMatchObject({
      settings: JSON.stringify({ reactivated: true }),
    });
    expect(() => services.storage.setPluginPermissions("accepted", [])).not.toThrow();
  });

  it("stays quiesced after failed restoration and retries missing plugins", async () => {
    let loads = 0;
    vi.doMock("../../../src/plugins/builtin/registry.js", () => ({
      BUILTIN_MANIFESTS: [
        {
          id: "retry-reactivation",
          name: "Retry reactivation",
          version: "1.0.0",
          author: "test",
          description: "Failed cancellation reactivation plugin",
          main: "index.js",
          minJunbanVersion: "1.0.0",
          permissions: ["commands"],
          settings: [],
        },
      ],
      BUILTIN_PLUGIN_LOADERS: {
        "retry-reactivation": async () => ({
          default: class RetryReactivationPlugin {
            async onLoad() {
              loads += 1;
              if (loads === 2) throw new Error("reactivation failed once");
            }

            async onUnload() {}
          },
        }),
      },
    }));

    const storage = createStorage();
    const services = await bootstrapWithStorage(storage);
    await services.approveBuiltinPlugin("retry-reactivation", ["commands"]);
    await services.prepareShutdown("quit");

    await expect(services.cancelShutdownPreparation()).rejects.toThrow("partially restored");
    expect(services.builtinPlugins[0].enabled).toBe(false);
    storage.setPluginPermissions.mockClear();
    expect(() => services.storage.setPluginPermissions("ordinary", [])).toThrow("shutting down");
    expect(storage.setPluginPermissions).not.toHaveBeenCalled();
    expect(() => services.approveBuiltinPlugin("retry-reactivation", ["commands"])).toThrow(
      "preparing to shut down",
    );

    await expect(services.cancelShutdownPreparation()).resolves.toBeUndefined();
    expect(loads).toBe(3);
    expect(services.builtinPlugins[0].enabled).toBe(true);
    expect(() => services.storage.setPluginPermissions("accepted", [])).not.toThrow();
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
