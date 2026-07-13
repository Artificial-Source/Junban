import { describe, expect, it, vi } from "vitest";
import {
  createPluginAPI,
  createPluginAPILifecycleController,
} from "../../src/plugins/api.js";
import { CommandRegistry } from "../../src/plugins/command-registry.js";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("CommandRegistry", () => {
  it("waits for async command callbacks before resolving", async () => {
    const registry = new CommandRegistry();
    const gate = deferred<void>();
    const callback = vi.fn(() => gate.promise);
    registry.register({ id: "plugin:async", name: "Async", pluginId: "plugin", callback });

    let settled = false;
    const execution = registry.execute("plugin:async").then(() => {
      settled = true;
    });

    await Promise.resolve();
    expect(callback).toHaveBeenCalledOnce();
    expect(settled).toBe(false);

    gate.resolve();
    await execution;
    expect(settled).toBe(true);
  });

  it("propagates async callback rejection to its caller", async () => {
    const registry = new CommandRegistry();
    registry.register({
      id: "plugin:reject",
      name: "Reject",
      pluginId: "plugin",
      callback: async () => {
        throw new Error("async command failed");
      },
    });

    await expect(registry.execute("plugin:reject")).rejects.toThrow("async command failed");
  });

  it("rejects an async command that completes after its lifecycle generation is invalidated", async () => {
    const registry = new CommandRegistry();
    const lifecycle = createPluginAPILifecycleController();
    const gate = deferred<void>();
    const api = createPluginAPI({
      pluginId: "plugin",
      permissions: ["commands"],
      taskService: {} as never,
      projectService: {} as never,
      tagService: {} as never,
      eventBus: { on: vi.fn(), off: vi.fn(), emit: vi.fn() } as never,
      settingsManager: {} as never,
      commandRegistry: registry,
      uiRegistry: {} as never,
      settingDefinitions: [],
      lifecycle,
    });
    api.commands.register({
      id: "stale",
      name: "Stale",
      callback: () => gate.promise,
    });

    const execution = registry.execute("plugin:stale");
    await Promise.resolve();
    lifecycle.invalidate();
    gate.resolve();

    await expect(execution).rejects.toThrow("no longer current");
  });
});
