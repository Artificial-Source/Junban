import { describe, it, expect, vi } from "vitest";
import { Plugin } from "../../src/plugins/lifecycle.js";
import { EventBus } from "../../src/core/event-bus.js";
import type { Task } from "../../src/core/types.js";
import type { PluginAPI, PluginSettingsAccessor } from "../../src/plugins/api.js";
import { PluginLoader } from "../../src/plugins/loader.js";
import type { PluginServices } from "../../src/plugins/loader.js";

class TestPlugin extends Plugin {
  loaded = false;
  unloaded = false;

  async onLoad(): Promise<void> {
    this.loaded = true;
  }

  async onUnload(): Promise<void> {
    this.unloaded = true;
  }
}

class ErrorPlugin extends Plugin {
  async onLoad(): Promise<void> {
    throw new Error("Load failed");
  }

  async onUnload(): Promise<void> {
    throw new Error("Unload failed");
  }
}

class TaskHookPlugin extends Plugin {
  createdTasks: any[] = [];
  completedTasks: any[] = [];

  async onLoad(): Promise<void> {}
  async onUnload(): Promise<void> {}

  onTaskCreate(task: any): void {
    this.createdTasks.push(task);
  }

  onTaskComplete(task: any): void {
    this.completedTasks.push(task);
  }
}

const mockAPI: PluginAPI = {} as any;
const mockSettings: PluginSettingsAccessor = {} as any;

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

const mockTask: Task = {
  id: "task-1",
  title: "Test task",
  description: null,
  status: "pending",
  priority: null,
  dueDate: null,
  dueTime: false,
  completedAt: null,
  projectId: null,
  recurrence: null,
  parentId: null,
  remindAt: null,
  estimatedMinutes: null,
  actualMinutes: null,
  deadline: null,
  isSomeday: false,
  sectionId: null,
  dreadLevel: null,
  tags: [],
  sortOrder: 0,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

describe("Plugin lifecycle", () => {
  it("onLoad sets loaded state", async () => {
    const plugin = new TestPlugin();
    plugin.app = mockAPI;
    plugin.settings = mockSettings;
    await plugin.onLoad();
    expect(plugin.loaded).toBe(true);
    expect(plugin.unloaded).toBe(false);
  });

  it("onUnload sets unloaded state", async () => {
    const plugin = new TestPlugin();
    plugin.app = mockAPI;
    plugin.settings = mockSettings;
    await plugin.onLoad();
    await plugin.onUnload();
    expect(plugin.unloaded).toBe(true);
  });

  it("plugin has app and settings properties", () => {
    const plugin = new TestPlugin();
    plugin.app = mockAPI;
    plugin.settings = mockSettings;
    expect(plugin.app).toBe(mockAPI);
    expect(plugin.settings).toBe(mockSettings);
  });

  it("onLoad error propagates", async () => {
    const plugin = new ErrorPlugin();
    plugin.app = mockAPI;
    plugin.settings = mockSettings;
    await expect(plugin.onLoad()).rejects.toThrow("Load failed");
  });

  it("onUnload error propagates", async () => {
    const plugin = new ErrorPlugin();
    plugin.app = mockAPI;
    plugin.settings = mockSettings;
    await expect(plugin.onUnload()).rejects.toThrow("Unload failed");
  });

  it("optional task hooks are undefined by default", () => {
    const plugin = new TestPlugin();
    expect(plugin.onTaskCreate).toBeUndefined();
    expect(plugin.onTaskComplete).toBeUndefined();
    expect(plugin.onTaskUpdate).toBeUndefined();
    expect(plugin.onTaskDelete).toBeUndefined();
  });

  it("task hooks can be implemented", () => {
    const plugin = new TaskHookPlugin();
    plugin.app = mockAPI;
    plugin.settings = mockSettings;

    const task = { id: "t1", title: "Test" };
    plugin.onTaskCreate!(task as any);
    expect(plugin.createdTasks).toEqual([task]);

    plugin.onTaskComplete!(task as any);
    expect(plugin.completedTasks).toEqual([task]);
  });

  it("lifecycle runs in correct order", async () => {
    const order: string[] = [];

    class OrderPlugin extends Plugin {
      async onLoad(): Promise<void> {
        order.push("load");
      }
      async onUnload(): Promise<void> {
        order.push("unload");
      }
    }

    const plugin = new OrderPlugin();
    plugin.app = mockAPI;
    plugin.settings = mockSettings;

    await plugin.onLoad();
    await plugin.onUnload();

    expect(order).toEqual(["load", "unload"]);
  });
});

// ── Loader integration tests ─────────────────────────────────────────────────

/**
 * Helper to create a PluginLoader with a mock module loader that returns
 * the given plugin class as the default export.
 */
function createTestLoader(
  PluginClass: new () => Plugin,
  overrides?: Partial<PluginServices>,
) {
  const eventBus = new EventBus();
  const services: PluginServices = {
    taskService: {} as any,
    projectService: {} as any,
    tagService: {} as any,
    eventBus,
    settingsManager: { load: vi.fn() } as any,
    commandRegistry: {
      unregisterByPlugin: vi.fn(),
    } as any,
    uiRegistry: { removeByPlugin: vi.fn() } as any,
    queries: {
      getAppSetting: vi.fn().mockReturnValue({ value: "true" }),
      getPluginPermissions: vi.fn().mockReturnValue([]),
      setPluginPermissions: vi.fn(),
      deletePluginPermissions: vi.fn(),
    } as any,
    ...overrides,
  };

  const loader = new PluginLoader("/tmp/test-plugins", services);

  // Inject a fake plugin into the internal map via discoverOne-like approach:
  // We use setModuleLoader so that `load()` gets our class.
  loader.setModuleLoader(async () => ({ default: PluginClass }));

  // Manually insert a plugin entry so load() finds it
  const pluginId = "test-plugin";
  const fakeManifest = {
    id: pluginId,
    name: "Test Plugin",
    version: "1.0.0",
    author: "test",
    description: "test",
    main: "index.js",
    permissions: ["task:read"],
  };
  // Access the private map — acceptable in tests
  (loader as any).plugins.set(pluginId, {
    manifest: fakeManifest,
    path: "/tmp/test-plugins/test-plugin",
    enabled: false,
    builtin: true,
  });

  return { loader, eventBus, services, pluginId };
}

describe("PluginLoader — task hook wiring", () => {
  it("fires onTaskCreate when EventBus emits task:create", async () => {
    const createSpy = vi.fn();

    class HookPlugin extends Plugin {
      async onLoad(): Promise<void> {}
      async onUnload(): Promise<void> {}
      onTaskCreate(task: Task): void {
        createSpy(task);
      }
    }

    const { loader, eventBus, pluginId } = createTestLoader(HookPlugin);
    await loader.load(pluginId);

    eventBus.emit("task:create", mockTask);
    expect(createSpy).toHaveBeenCalledWith(mockTask);
  });

  it("fires onTaskComplete when EventBus emits task:complete", async () => {
    const completeSpy = vi.fn();

    class HookPlugin extends Plugin {
      async onLoad(): Promise<void> {}
      async onUnload(): Promise<void> {}
      onTaskComplete(task: Task): void {
        completeSpy(task);
      }
    }

    const { loader, eventBus, pluginId } = createTestLoader(HookPlugin);
    await loader.load(pluginId);

    eventBus.emit("task:complete", mockTask);
    expect(completeSpy).toHaveBeenCalledWith(mockTask);
  });

  it("fires onTaskUpdate with task and changes", async () => {
    const updateSpy = vi.fn();

    class HookPlugin extends Plugin {
      async onLoad(): Promise<void> {}
      async onUnload(): Promise<void> {}
      onTaskUpdate(task: Task, changes: Partial<Task>): void {
        updateSpy(task, changes);
      }
    }

    const { loader, eventBus, pluginId } = createTestLoader(HookPlugin);
    await loader.load(pluginId);

    const changes = { title: "Updated" };
    eventBus.emit("task:update", { task: mockTask, changes });
    expect(updateSpy).toHaveBeenCalledWith(mockTask, changes);
  });

  it("fires onTaskDelete when EventBus emits task:delete", async () => {
    const deleteSpy = vi.fn();

    class HookPlugin extends Plugin {
      async onLoad(): Promise<void> {}
      async onUnload(): Promise<void> {}
      onTaskDelete(task: Task): void {
        deleteSpy(task);
      }
    }

    const { loader, eventBus, pluginId } = createTestLoader(HookPlugin);
    await loader.load(pluginId);

    eventBus.emit("task:delete", mockTask);
    expect(deleteSpy).toHaveBeenCalledWith(mockTask);
  });

  it("does not register listeners for hooks that are not implemented", async () => {
    // TestPlugin has no task hooks
    const { loader, eventBus, pluginId } = createTestLoader(TestPlugin);
    await loader.load(pluginId);

    expect(eventBus.listenerCount("task:create")).toBe(0);
    expect(eventBus.listenerCount("task:complete")).toBe(0);
    expect(eventBus.listenerCount("task:update")).toBe(0);
    expect(eventBus.listenerCount("task:delete")).toBe(0);
  });

  it("does not wire lifecycle task hooks without task:read permission", async () => {
    const createSpy = vi.fn();

    class HookPlugin extends Plugin {
      async onLoad(): Promise<void> {}
      async onUnload(): Promise<void> {}
      onTaskCreate(task: Task): void {
        createSpy(task);
      }
    }

    const { loader, eventBus, pluginId } = createTestLoader(HookPlugin);
    (loader as any).plugins.get(pluginId).manifest.permissions = ["task:write"];

    await loader.load(pluginId);

    expect(eventBus.listenerCount("task:create")).toBe(0);
    eventBus.emit("task:create", mockTask);
    expect(createSpy).not.toHaveBeenCalled();
  });
});

describe("PluginLoader — crash isolation", () => {
  it("a crashing onTaskCreate hook does not propagate", async () => {
    class CrashPlugin extends Plugin {
      async onLoad(): Promise<void> {}
      async onUnload(): Promise<void> {}
      onTaskCreate(): void {
        throw new Error("Hook crash!");
      }
    }

    const { loader, eventBus, pluginId } = createTestLoader(CrashPlugin);
    await loader.load(pluginId);

    // Should not throw
    expect(() => eventBus.emit("task:create", mockTask)).not.toThrow();
  });

  it("a crashing hook does not prevent other listeners from firing", async () => {
    const spy = vi.fn();

    class CrashPlugin extends Plugin {
      async onLoad(): Promise<void> {}
      async onUnload(): Promise<void> {}
      onTaskCreate(): void {
        throw new Error("Hook crash!");
      }
    }

    const { loader, eventBus, pluginId } = createTestLoader(CrashPlugin);
    await loader.load(pluginId);

    // Add another listener after the plugin's
    eventBus.on("task:create", spy);
    eventBus.emit("task:create", mockTask);

    expect(spy).toHaveBeenCalledWith(mockTask);
  });
});

describe("PluginLoader — coordinated transitions", () => {
  it("joins concurrent duplicate loads and runs onLoad once", async () => {
    const gate = deferred<void>();
    const onLoad = vi.fn(() => gate.promise);

    class DeferredLoadPlugin extends Plugin {
      onLoad = onLoad;
      async onUnload(): Promise<void> {}
    }

    const { loader, pluginId } = createTestLoader(DeferredLoadPlugin);
    const first = loader.load(pluginId);
    const retry = loader.load(pluginId);
    await flushMicrotasks();

    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(loader.getLifecycleState(pluginId)).toBe("loading");

    gate.resolve();
    await Promise.all([first, retry]);
    expect(loader.getLifecycleState(pluginId)).toBe("active");
  });

  it("serializes revoke behind load, invalidates stale registrations, and cleans once", async () => {
    const gate = deferred<void>();
    const registered: string[] = [];
    const permissions = new Map<string, string[]>();

    class DeferredRegistrationPlugin extends Plugin {
      async onLoad(): Promise<void> {
        await gate.promise;
        await this.app.tasks.list();
        this.app.commands.register({ id: "late", name: "Late", callback: () => {} });
      }
      async onUnload(): Promise<void> {}
    }

    const commandRegistry = {
      register: vi.fn((command: { id: string }) => registered.push(command.id)),
      unregisterByPlugin: vi.fn(() => {
        registered.length = 0;
      }),
    } as any;
    const queries = {
      getAppSetting: vi.fn().mockReturnValue({ value: "true" }),
      getPluginPermissions: vi.fn((id: string) => permissions.get(id) ?? null),
      setPluginPermissions: vi.fn((id: string, value: string[]) => {
        permissions.set(id, [...value]);
      }),
      deletePluginPermissions: vi.fn((id: string) => {
        permissions.delete(id);
      }),
    } as any;
    const listTasks = vi.fn();
    const { loader, pluginId } = createTestLoader(DeferredRegistrationPlugin, {
      taskService: { list: listTasks } as any,
      commandRegistry,
      queries,
    });
    (loader as any).plugins.get(pluginId).manifest.permissions = [
      "task:read",
      "commands",
    ];

    const approval = loader.approveAndLoad(pluginId, ["task:read", "commands"]);
    await flushMicrotasks();
    const revoke = loader.revokePermissions(pluginId);
    gate.resolve();

    await expect(approval).rejects.toThrow("no longer current");
    await revoke;
    expect(registered).toEqual([]);
    expect(listTasks).not.toHaveBeenCalled();
    expect(permissions.has(pluginId)).toBe(false);
    expect(commandRegistry.unregisterByPlugin).toHaveBeenCalledTimes(1);
    expect(loader.getLifecycleState(pluginId)).toBe("inactive");
  });

  it("treats an intervening unload as an ordering boundary for a later load", async () => {
    const firstLoadGate = deferred<void>();
    let loadCount = 0;

    class OrderedPlugin extends Plugin {
      async onLoad(): Promise<void> {
        loadCount += 1;
        if (loadCount === 1) await firstLoadGate.promise;
      }
      async onUnload(): Promise<void> {}
    }

    const { loader, pluginId } = createTestLoader(OrderedPlugin);
    const firstLoad = loader.load(pluginId);
    await flushMicrotasks();
    const unload = loader.unload(pluginId);
    const finalLoad = loader.load(pluginId);
    firstLoadGate.resolve();

    await expect(firstLoad).rejects.toThrow("no longer current");
    await unload;
    await finalLoad;
    expect(loadCount).toBe(2);
    expect(loader.getLifecycleState(pluginId)).toBe("active");
  });

  it("joins uninstall retries and executes filesystem removal once", async () => {
    class InstalledPlugin extends Plugin {
      async onLoad(): Promise<void> {}
      async onUnload(): Promise<void> {}
    }

    const diskGate = deferred<{ success: boolean }>();
    const uninstallFromDisk = vi.fn(() => diskGate.promise);
    const { loader, pluginId } = createTestLoader(InstalledPlugin);
    (loader as any).plugins.get(pluginId).builtin = false;
    const first = loader.uninstall(pluginId, uninstallFromDisk);
    const retry = loader.uninstall(pluginId, uninstallFromDisk);
    await flushMicrotasks();
    expect(uninstallFromDisk).toHaveBeenCalledTimes(1);

    diskGate.resolve({ success: true });
    await expect(Promise.all([first, retry])).resolves.toEqual([
      { success: true },
      { success: true },
    ]);
    expect(loader.get(pluginId)).toBeUndefined();
    expect(loader.getLifecycleState(pluginId)).toBe("removed");
    await expect(loader.uninstall(pluginId, uninstallFromDisk)).resolves.toEqual({
      success: true,
    });
    expect(uninstallFromDisk).toHaveBeenCalledTimes(1);
  });

  it("joins reversible shutdown preparation and keeps coordinator closure separate", async () => {
    const gate = deferred<void>();
    const onUnload = vi.fn(() => gate.promise);

    class PreparedPlugin extends Plugin {
      async onLoad(): Promise<void> {}
      onUnload = onUnload;
    }

    const { loader, pluginId } = createTestLoader(PreparedPlugin);
    await loader.load(pluginId);
    const first = loader.prepareShutdown();
    const repeated = loader.prepareShutdown();
    expect(repeated).toBe(first);
    await flushMicrotasks();
    expect(onUnload).toHaveBeenCalledTimes(1);
    await expect(loader.load(pluginId)).rejects.toThrow("preparing to shut down");

    gate.resolve();
    await Promise.all([first, repeated]);
    expect(loader.getLifecycleState(pluginId)).toBe("inactive");

    await loader.cancelShutdownPreparation();
    expect(loader.getLifecycleState(pluginId)).toBe("active");
    await loader.dispose();
    expect(loader.getLifecycleState(pluginId)).toBe("disposed");
  });

  it("invalidates two queued approvals during shutdown and restores only the active snapshot", async () => {
    const queuedLoadStarted = deferred<void>();
    const queuedLoadGate = deferred<void>();
    const registrations = new Map<string, string>();
    let queuedLoads = 0;

    class StablePlugin extends Plugin {
      async onLoad(): Promise<void> {
        this.app.commands.register({ id: "stable", name: "Stable", callback: () => {} });
      }
      async onUnload(): Promise<void> {}
    }

    class QueuedPlugin extends Plugin {
      async onLoad(): Promise<void> {
        queuedLoads += 1;
        if (queuedLoads === 1) {
          queuedLoadStarted.resolve();
          await queuedLoadGate.promise;
        }
        this.app.commands.register({ id: `queued-${queuedLoads}`, name: "Queued", callback: () => {} });
      }
      async onUnload(): Promise<void> {}
    }

    const commandRegistry = {
      register: vi.fn((command: { id: string; pluginId: string }) => {
        registrations.set(command.id, command.pluginId);
      }),
      unregisterByPlugin: vi.fn((id: string) => {
        for (const [commandId, owner] of registrations) {
          if (owner === id) registrations.delete(commandId);
        }
      }),
    } as any;
    const { loader, pluginId } = createTestLoader(StablePlugin, { commandRegistry });
    const queuedPluginId = "queued-plugin";
    (loader as any).plugins.get(pluginId).manifest.permissions = ["commands"];
    (loader as any).plugins.set(queuedPluginId, {
      manifest: {
        id: queuedPluginId,
        name: "Queued Plugin",
        version: "1.0.0",
        author: "test",
        description: "test",
        main: "index.js",
        permissions: ["commands", "storage"],
      },
      path: `/tmp/test-plugins/${queuedPluginId}`,
      enabled: false,
      builtin: true,
    });
    loader.setModuleLoader(async (specifier) => ({
      default: specifier.includes(queuedPluginId) ? QueuedPlugin : StablePlugin,
    }));

    await loader.load(pluginId);
    const firstApproval = loader.approveAndLoad(queuedPluginId, ["commands"]);
    await queuedLoadStarted.promise;
    const secondApproval = loader.approveAndLoad(queuedPluginId, ["commands", "storage"]);
    const approvalResults = Promise.allSettled([firstApproval, secondApproval]);
    const preparation = loader.prepareShutdown();
    queuedLoadGate.resolve();

    await expect(preparation).resolves.toBeUndefined();
    expect(await approvalResults).toEqual([
      expect.objectContaining({ status: "rejected" }),
      expect.objectContaining({ status: "rejected" }),
    ]);
    expect(loader.get(pluginId)?.enabled).toBe(false);
    expect(loader.get(pluginId)?.instance).toBeUndefined();
    expect(loader.get(queuedPluginId)?.enabled).toBe(false);
    expect(loader.get(queuedPluginId)?.instance).toBeUndefined();
    expect(registrations.size).toBe(0);

    await loader.cancelShutdownPreparation();
    expect(loader.get(pluginId)?.enabled).toBe(true);
    expect(loader.get(pluginId)?.instance).toBeDefined();
    expect(loader.get(queuedPluginId)?.enabled).toBe(false);
    expect(loader.get(queuedPluginId)?.instance).toBeUndefined();
    expect([...registrations.keys()]).toEqual([`${pluginId}:stable`]);
  });

  it("stays quiesced after a partial cancellation reload and retries the snapshot", async () => {
    let badLoads = 0;
    class GoodPlugin extends Plugin {
      async onLoad(): Promise<void> {}
      async onUnload(): Promise<void> {}
    }
    class BadReloadPlugin extends Plugin {
      async onLoad(): Promise<void> {
        badLoads += 1;
        if (badLoads === 2) throw new Error("reload failed once");
      }
      async onUnload(): Promise<void> {}
    }

    const { loader, pluginId } = createTestLoader(GoodPlugin);
    const badPluginId = "bad-plugin";
    (loader as any).plugins.set(badPluginId, {
      manifest: {
        id: badPluginId,
        name: "Bad Plugin",
        version: "1.0.0",
        author: "test",
        description: "test",
        main: "index.js",
        permissions: [],
      },
      path: `/tmp/test-plugins/${badPluginId}`,
      enabled: false,
      builtin: true,
    });
    loader.setModuleLoader(async (specifier) => ({
      default: specifier.includes(badPluginId) ? BadReloadPlugin : GoodPlugin,
    }));

    await Promise.all([loader.load(pluginId), loader.load(badPluginId)]);
    await loader.prepareShutdown();
    const first = loader.cancelShutdownPreparation();
    const repeated = loader.cancelShutdownPreparation();
    expect(repeated).toBe(first);
    await expect(first).rejects.toThrow("partially restored");

    expect(loader.get(pluginId)?.enabled).toBe(true);
    expect(loader.get(badPluginId)?.enabled).toBe(false);
    await expect(loader.load(pluginId)).rejects.toThrow("preparing to shut down");

    await expect(loader.cancelShutdownPreparation()).resolves.toBeUndefined();
    expect(loader.get(pluginId)?.enabled).toBe(true);
    expect(loader.get(badPluginId)?.enabled).toBe(true);
    expect(badLoads).toBe(3);
    await expect(loader.load(pluginId)).resolves.toBeUndefined();
  });

  it("joins runtime disposal cleanup and rejects later transitions", async () => {
    const gate = deferred<void>();
    const onUnload = vi.fn(() => gate.promise);

    class DisposablePlugin extends Plugin {
      async onLoad(): Promise<void> {}
      onUnload = onUnload;
    }

    const { loader, pluginId } = createTestLoader(DisposablePlugin);
    await loader.load(pluginId);
    const first = loader.dispose();
    const retry = loader.dispose();
    await flushMicrotasks();
    expect(onUnload).toHaveBeenCalledTimes(1);

    gate.resolve();
    await Promise.all([first, retry]);
    expect(loader.getLifecycleState(pluginId)).toBe("disposed");
    await expect(loader.load(pluginId)).rejects.toThrow("disposed");
  });

  it("joins concurrent unload retries and runs onUnload and cleanup once", async () => {
    const gate = deferred<void>();
    const onUnload = vi.fn(() => gate.promise);

    class DeferredUnloadPlugin extends Plugin {
      async onLoad(): Promise<void> {}
      onUnload = onUnload;
    }

    const { loader, pluginId, services } = createTestLoader(DeferredUnloadPlugin);
    await loader.load(pluginId);
    const first = loader.unload(pluginId);
    const retry = loader.unload(pluginId);
    await flushMicrotasks();

    expect(onUnload).toHaveBeenCalledTimes(1);
    gate.resolve();
    await Promise.all([first, retry]);
    expect(services.commandRegistry.unregisterByPlugin).toHaveBeenCalledTimes(1);
    expect(loader.getLifecycleState(pluginId)).toBe("inactive");
  });
});

describe("PluginLoader — lifecycle timeouts", () => {
  it("onLoad times out if it never resolves", async () => {
    class HangPlugin extends Plugin {
      async onLoad(): Promise<void> {
        // Never resolves
        await new Promise(() => {});
      }
      async onUnload(): Promise<void> {}
    }

    const { loader, pluginId } = createTestLoader(HangPlugin);

    // Override the timeout to be short for testing
    const origTimeout = (PluginLoader as any).lifecycleTimeout;
    (PluginLoader as any).lifecycleTimeout = (id: string, _ms: number) =>
      origTimeout(id, 100);

    try {
      await expect(loader.load(pluginId)).rejects.toThrow(/timed out/);
    } finally {
      (PluginLoader as any).lifecycleTimeout = origTimeout;
    }
  });

  it("blocks a late registration after onLoad timeout cleanup", async () => {
    const gate = deferred<void>();

    class LatePlugin extends Plugin {
      async onLoad(): Promise<void> {
        await gate.promise;
        this.app.commands.register({ id: "late", name: "Late", callback: () => {} });
      }
      async onUnload(): Promise<void> {}
    }

    const register = vi.fn();
    const { loader, pluginId, services } = createTestLoader(LatePlugin, {
      commandRegistry: {
        register,
        unregisterByPlugin: vi.fn(),
      } as any,
    });
    (loader as any).plugins.get(pluginId).manifest.permissions = ["commands"];
    (services.queries.getPluginPermissions as any).mockReturnValue(["commands"]);
    const origTimeout = (PluginLoader as any).lifecycleTimeout;
    (PluginLoader as any).lifecycleTimeout = (id: string, _ms: number) =>
      origTimeout(id, 20);

    try {
      await expect(loader.load(pluginId)).rejects.toThrow(/timed out/);
      gate.resolve();
      await flushMicrotasks();
      expect(register).not.toHaveBeenCalled();
      expect(services.commandRegistry.unregisterByPlugin).toHaveBeenCalledTimes(1);
    } finally {
      (PluginLoader as any).lifecycleTimeout = origTimeout;
    }
  });

  it("onUnload times out if it never resolves", async () => {
    class HangUnloadPlugin extends Plugin {
      async onLoad(): Promise<void> {}
      async onUnload(): Promise<void> {
        await new Promise(() => {});
      }
    }

    const { loader, pluginId } = createTestLoader(HangUnloadPlugin);
    await loader.load(pluginId);

    const origTimeout = (PluginLoader as any).lifecycleTimeout;
    (PluginLoader as any).lifecycleTimeout = (id: string, _ms: number) =>
      origTimeout(id, 100);

    try {
      // unload catches the error internally, so it should not throw
      await loader.unload(pluginId);
      // Verify the plugin was still cleaned up
      const plugin = loader.get(pluginId);
      expect(plugin?.enabled).toBe(false);
      expect(plugin?.instance).toBeUndefined();
    } finally {
      (PluginLoader as any).lifecycleTimeout = origTimeout;
    }
  });
});

describe("PluginLoader — hook cleanup on unload", () => {
  it("keeps the unload cleanup facet usable and blocks stale work afterward", async () => {
    vi.useFakeTimers();
    const ticks = vi.fn();
    const eventCallback = vi.fn();
    const finalWrite = vi.fn(async () => undefined);
    let timer: ReturnType<typeof setInterval> | undefined;

    class CleanupPlugin extends Plugin {
      async onLoad(): Promise<void> {
        this.app.events.on("task:create", eventCallback);
        timer = setInterval(ticks, 10);
      }

      async onUnload(): Promise<void> {
        this.app.events.off("task:create", eventCallback);
        await this.app.storage.set("lastShutdown", "clean");
        if (timer) clearInterval(timer);
      }
    }

    const { loader, eventBus, pluginId, services } = createTestLoader(CleanupPlugin, {
      settingsManager: {
        load: vi.fn(),
        getAll: vi.fn(() => ({})),
        setStorageValue: finalWrite,
      } as any,
    });
    (loader as any).plugins.get(pluginId).manifest.permissions = ["task:read", "storage"];
    (services.queries.getPluginPermissions as any).mockReturnValue(["task:read", "storage"]);

    try {
      await loader.load(pluginId);
      await vi.advanceTimersByTimeAsync(20);
      expect(ticks).toHaveBeenCalledTimes(2);
      expect(eventBus.listenerCount("task:create")).toBe(1);

      const retainedApi = loader.get(pluginId)!.instance!.app;
      await loader.unload(pluginId);
      expect(finalWrite).toHaveBeenCalledWith(pluginId, "lastShutdown", "clean");
      expect(eventBus.listenerCount("task:create")).toBe(0);

      await vi.advanceTimersByTimeAsync(30);
      expect(ticks).toHaveBeenCalledTimes(2);
      eventBus.emit("task:create", mockTask);
      expect(eventCallback).not.toHaveBeenCalled();
      expect(() => retainedApi.storage.set("late", true)).toThrow("no longer current");
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("removes EventBus listeners when plugin is unloaded", async () => {
    const spy = vi.fn();

    class HookPlugin extends Plugin {
      async onLoad(): Promise<void> {}
      async onUnload(): Promise<void> {}
      onTaskCreate(task: Task): void {
        spy(task);
      }
    }

    const { loader, eventBus, pluginId } = createTestLoader(HookPlugin);
    await loader.load(pluginId);

    expect(eventBus.listenerCount("task:create")).toBe(1);

    await loader.unload(pluginId);

    expect(eventBus.listenerCount("task:create")).toBe(0);

    // Emitting after unload should not call the hook
    eventBus.emit("task:create", mockTask);
    expect(spy).not.toHaveBeenCalled();
  });

  it("removes app.events.on listeners registered by plugin API on unload", async () => {
    class EventApiPlugin extends Plugin {
      private onCreate = () => {};

      async onLoad(): Promise<void> {
        this.app.events.on("task:create", this.onCreate);
      }

      async onUnload(): Promise<void> {}
    }

    const { loader, eventBus, pluginId, services } = createTestLoader(EventApiPlugin);
    (loader as any).plugins.get(pluginId).manifest.permissions = ["task:read"];
    (services.queries.getPluginPermissions as any).mockReturnValue(["task:read"]);

    await loader.load(pluginId);
    expect(eventBus.listenerCount("task:create")).toBe(1);

    await loader.unload(pluginId);
    expect(eventBus.listenerCount("task:create")).toBe(0);
  });

  it("removes app.events.on listeners when onLoad fails", async () => {
    class FailingEventApiPlugin extends Plugin {
      async onLoad(): Promise<void> {
        this.app.events.on("task:create", () => {});
        throw new Error("boom");
      }

      async onUnload(): Promise<void> {}
    }

    const { loader, eventBus, pluginId, services } = createTestLoader(
      FailingEventApiPlugin,
    );
    (loader as any).plugins.get(pluginId).manifest.permissions = ["task:read"];
    (services.queries.getPluginPermissions as any).mockReturnValue(["task:read"]);

    await expect(loader.load(pluginId)).rejects.toThrow("boom");
    expect(eventBus.listenerCount("task:create")).toBe(0);
  });

  it("unregisters plugin tools on normal unload", async () => {
    class BasicPlugin extends Plugin {
      async onLoad(): Promise<void> {}
      async onUnload(): Promise<void> {}
    }

    const unregisterBySource = vi.fn();
    const { loader, pluginId } = createTestLoader(BasicPlugin, {
      toolRegistry: {
        unregisterBySource,
      } as any,
    });

    await loader.load(pluginId);
    await loader.unload(pluginId);

    expect(unregisterBySource).toHaveBeenCalledWith(pluginId);
  });
});

describe("PluginLoader — lifecycle timeout cleanup", () => {
  it("cancels load timeout when onLoad resolves", async () => {
    class FastPlugin extends Plugin {
      async onLoad(): Promise<void> {}
      async onUnload(): Promise<void> {}
    }

    const cancel = vi.fn();
    const origTimeout = (PluginLoader as any).lifecycleTimeout;
    (PluginLoader as any).lifecycleTimeout = (_id: string, _ms: number) => ({
      promise: new Promise(() => {}),
      cancel,
    });

    const { loader, pluginId } = createTestLoader(FastPlugin);
    try {
      await loader.load(pluginId);
      expect(cancel).toHaveBeenCalled();
    } finally {
      (PluginLoader as any).lifecycleTimeout = origTimeout;
    }
  });
});

describe("PluginLoader — constructor instantiation", () => {
  it("instantiates plugin class only once during load", async () => {
    let constructorCalls = 0;

    class SingleConstructPlugin extends Plugin {
      constructor() {
        super();
        constructorCalls++;
      }

      async onLoad(): Promise<void> {}
      async onUnload(): Promise<void> {}
    }

    const { loader, pluginId } = createTestLoader(SingleConstructPlugin);
    await loader.load(pluginId);

    expect(constructorCalls).toBe(1);
  });
});

describe("PluginLoader — module export validation", () => {
  it("rejects a default export that is not a function", async () => {
    const eventBus = new EventBus();
    const services: PluginServices = {
      taskService: {} as any,
      projectService: {} as any,
      tagService: {} as any,
      eventBus,
      settingsManager: { load: vi.fn() } as any,
      commandRegistry: { unregisterByPlugin: vi.fn() } as any,
      uiRegistry: { removeByPlugin: vi.fn() } as any,
      queries: {
        getAppSetting: vi.fn().mockReturnValue({ value: "true" }),
        getPluginPermissions: vi.fn().mockReturnValue([]),
      } as any,
    };

    const loader = new PluginLoader("/tmp/test-plugins", services);
    loader.setModuleLoader(async () => ({ default: "not-a-class" }));

    (loader as any).plugins.set("bad-plugin", {
      manifest: {
        id: "bad-plugin",
        name: "Bad",
        version: "1.0.0",
        author: "test",
        description: "test",
        main: "index.js",
      },
      path: "/tmp/test-plugins/bad-plugin",
      enabled: false,
      builtin: true,
    });

    await expect(loader.load("bad-plugin")).rejects.toThrow(
      /does not have a default export class/,
    );
  });

  it("rejects a class missing onLoad method", async () => {
    const eventBus = new EventBus();
    const services: PluginServices = {
      taskService: {} as any,
      projectService: {} as any,
      tagService: {} as any,
      eventBus,
      settingsManager: { load: vi.fn() } as any,
      commandRegistry: { unregisterByPlugin: vi.fn() } as any,
      uiRegistry: { removeByPlugin: vi.fn() } as any,
      queries: {
        getAppSetting: vi.fn().mockReturnValue({ value: "true" }),
        getPluginPermissions: vi.fn().mockReturnValue([]),
      } as any,
    };

    const loader = new PluginLoader("/tmp/test-plugins", services);
    // A class with no onLoad
    class BadPlugin {
      onUnload() {}
    }
    loader.setModuleLoader(async () => ({ default: BadPlugin }));

    (loader as any).plugins.set("bad-plugin", {
      manifest: {
        id: "bad-plugin",
        name: "Bad",
        version: "1.0.0",
        author: "test",
        description: "test",
        main: "index.js",
      },
      path: "/tmp/test-plugins/bad-plugin",
      enabled: false,
      builtin: true,
    });

    await expect(loader.load("bad-plugin")).rejects.toThrow(
      /must have an onLoad\(\) method/,
    );
  });

  it("rejects a class missing onUnload method", async () => {
    const eventBus = new EventBus();
    const services: PluginServices = {
      taskService: {} as any,
      projectService: {} as any,
      tagService: {} as any,
      eventBus,
      settingsManager: { load: vi.fn() } as any,
      commandRegistry: { unregisterByPlugin: vi.fn() } as any,
      uiRegistry: { removeByPlugin: vi.fn() } as any,
      queries: {
        getAppSetting: vi.fn().mockReturnValue({ value: "true" }),
        getPluginPermissions: vi.fn().mockReturnValue([]),
      } as any,
    };

    const loader = new PluginLoader("/tmp/test-plugins", services);
    class BadPlugin {
      onLoad() {}
    }
    loader.setModuleLoader(async () => ({ default: BadPlugin }));

    (loader as any).plugins.set("bad-plugin", {
      manifest: {
        id: "bad-plugin",
        name: "Bad",
        version: "1.0.0",
        author: "test",
        description: "test",
        main: "index.js",
      },
      path: "/tmp/test-plugins/bad-plugin",
      enabled: false,
      builtin: true,
    });

    await expect(loader.load("bad-plugin")).rejects.toThrow(
      /must have an onUnload\(\) method/,
    );
  });
});
