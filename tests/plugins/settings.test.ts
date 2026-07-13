import { describe, it, expect } from "vitest";
import { createApplicationLifecycle } from "../../src/application-lifecycle.js";
import { PluginSettingsManager } from "../../src/plugins/settings.js";
import type { SettingDefinition } from "../../src/plugins/types.js";
import { createMutationTrackedStorage } from "../../src/storage/mutation-tracked.js";
import { createTestServices } from "../integration/helpers.js";

const DEFINITIONS: SettingDefinition[] = [
  { id: "workMinutes", name: "Work", type: "number", default: 25 },
  { id: "greeting", name: "Greeting", type: "text", default: "Hello" },
  { id: "enabled", name: "Enabled", type: "boolean", default: true },
];

function createManager() {
  const { storage } = createTestServices();
  return new PluginSettingsManager(storage);
}

function createLifecycleTrackedManager() {
  const { storage: backend } = createTestServices();
  const lifecycle = createApplicationLifecycle({
    write: async () => undefined,
    debounceMs: 60_000,
    tauri: false,
  });
  const storage = createMutationTrackedStorage(backend, lifecycle);
  const cleanupStorage = createMutationTrackedStorage(backend, {
    reserveMutation: lifecycle.cleanupMutations.reserveMutation,
  });

  const writers = PluginSettingsManager.createWithLifecycleWriters(
    storage,
    cleanupStorage,
    cleanupStorage,
  );
  return { backend, lifecycle, ...writers };
}

describe("PluginSettingsManager", () => {
  it("returns manifest default when no stored value", () => {
    const manager = createManager();
    expect(manager.get<number>("test-plugin", "workMinutes", DEFINITIONS)).toBe(25);
    expect(manager.get<string>("test-plugin", "greeting", DEFINITIONS)).toBe("Hello");
    expect(manager.get<boolean>("test-plugin", "enabled", DEFINITIONS)).toBe(true);
  });

  it("returns stored value when set", async () => {
    const manager = createManager();
    await manager.setSetting("test-plugin", "workMinutes", 30, DEFINITIONS);
    expect(manager.get<number>("test-plugin", "workMinutes", DEFINITIONS)).toBe(30);
  });

  it("stored value takes precedence over default", async () => {
    const manager = createManager();
    await manager.setSetting("test-plugin", "greeting", "Hi there", DEFINITIONS);
    expect(manager.get<string>("test-plugin", "greeting", DEFINITIONS)).toBe("Hi there");
  });

  it("throws for unknown setting with no default", () => {
    const manager = createManager();
    expect(() => manager.get("test-plugin", "nonexistent", DEFINITIONS)).toThrow(
      "Setting not found: test-plugin/nonexistent",
    );
  });

  it("isolates settings between plugins", async () => {
    const manager = createManager();
    await manager.setSetting("plugin-a", "workMinutes", 30, DEFINITIONS);
    await manager.setSetting("plugin-b", "workMinutes", 50, DEFINITIONS);
    expect(manager.get<number>("plugin-a", "workMinutes", DEFINITIONS)).toBe(30);
    expect(manager.get<number>("plugin-b", "workMinutes", DEFINITIONS)).toBe(50);
  });

  it("load initializes empty cache for new plugin", async () => {
    const manager = createManager();
    const settings = await manager.load("test-plugin");
    expect(settings).toEqual({});
  });

  it("set after load persists in cache", async () => {
    const manager = createManager();
    await manager.load("test-plugin");
    await manager.setSetting("test-plugin", "workMinutes", 45, DEFINITIONS);
    expect(manager.get<number>("test-plugin", "workMinutes", DEFINITIONS)).toBe(45);
  });

  it("rejects unknown setting keys", async () => {
    const manager = createManager();
    await expect(
      manager.setSetting("test-plugin", "not-in-manifest", "value", DEFINITIONS),
    ).rejects.toThrow('Invalid setting key "not-in-manifest" for plugin "test-plugin"');
  });

  it("rejects invalid setting types", async () => {
    const manager = createManager();
    await expect(
      manager.setSetting("test-plugin", "enabled", "true", DEFINITIONS),
    ).rejects.toThrow('Invalid value for setting "test-plugin/enabled"');
  });

  it("rejects numbers outside min/max constraints", async () => {
    const manager = createManager();
    const defs: SettingDefinition[] = [
      { id: "workMinutes", name: "Work", type: "number", default: 25, min: 1, max: 60 },
    ];

    await expect(manager.setSetting("test-plugin", "workMinutes", 0, defs)).rejects.toThrow(
      'Invalid value for setting "test-plugin/workMinutes": must be >= 1.',
    );
    await expect(manager.setSetting("test-plugin", "workMinutes", 61, defs)).rejects.toThrow(
      'Invalid value for setting "test-plugin/workMinutes": must be <= 60.',
    );
  });

  it("rejects select values not in options", async () => {
    const manager = createManager();
    const defs: SettingDefinition[] = [
      {
        id: "mode",
        name: "Mode",
        type: "select",
        default: "auto",
        options: ["auto", "manual"],
      },
    ];

    await expect(manager.setSetting("test-plugin", "mode", "invalid", defs)).rejects.toThrow(
      'Invalid value for setting "test-plugin/mode": must be one of auto, manual.',
    );
  });

  it("does not leak a quiesce-rejected inactive-plugin setting through unload or reactivation writes", async () => {
    const { backend, lifecycle, manager, cleanupWriter } = createLifecycleTrackedManager();
    const pluginId = "inactive-plugin";
    backend.savePluginSettings(pluginId, JSON.stringify({ greeting: "persisted" }));
    await manager.load(pluginId);
    const priorCache = manager.getAll(pluginId);
    const priorStorage = backend.loadPluginSettings(pluginId)?.settings;

    lifecycle.quiesce();
    await expect(
      manager.setSetting(pluginId, "workMinutes", 55, DEFINITIONS),
    ).rejects.toThrow("cannot accept mutations");
    expect(manager.getAll(pluginId)).toBe(priorCache);
    expect(manager.getAll(pluginId)).toEqual({ greeting: "persisted" });
    expect(backend.loadPluginSettings(pluginId)?.settings).toBe(priorStorage);

    await cleanupWriter.setSetting(pluginId, "enabled", false, DEFINITIONS);
    expect(manager.getAll(pluginId)).toEqual({ greeting: "persisted", enabled: false });
    expect(JSON.parse(backend.loadPluginSettings(pluginId)!.settings)).toEqual({
      greeting: "persisted",
      enabled: false,
    });

    lifecycle.resume();
    await manager.setStorageValue(pluginId, "reactivated", true);
    expect(JSON.parse(backend.loadPluginSettings(pluginId)!.settings)).toEqual({
      greeting: "persisted",
      enabled: false,
      reactivated: true,
    });
    await lifecycle.dispose();
  });

  it("does not leak a quiesce-rejected delete through a later cleanup delete", async () => {
    const { backend, lifecycle, manager, cleanupWriter } = createLifecycleTrackedManager();
    const pluginId = "cleanup-delete-plugin";
    backend.savePluginSettings(
      pluginId,
      JSON.stringify({ workMinutes: 30, greeting: "remove during unload" }),
    );
    await manager.load(pluginId);
    const priorCache = manager.getAll(pluginId);
    const priorStorage = backend.loadPluginSettings(pluginId)?.settings;

    lifecycle.quiesce();
    await expect(manager.delete(pluginId, "workMinutes")).rejects.toThrow(
      "cannot accept mutations",
    );
    expect(manager.getAll(pluginId)).toBe(priorCache);
    expect(backend.loadPluginSettings(pluginId)?.settings).toBe(priorStorage);

    await cleanupWriter.delete(pluginId, "greeting");
    expect(manager.getAll(pluginId)).toEqual({ workMinutes: 30 });
    expect(JSON.parse(backend.loadPluginSettings(pluginId)!.settings)).toEqual({
      workMinutes: 30,
    });
    await lifecycle.dispose();
  });

  it("retains cache and storage when unload-reserved set or delete is rejected", async () => {
    const { storage: backend } = createTestServices();
    let rejectCleanup = true;
    const cleanupStorage = createMutationTrackedStorage(backend, {
      reserveMutation: () => {
        if (rejectCleanup) throw new Error("cleanup reservation rejected");
        return { markDirty: () => undefined };
      },
    });
    const { manager, cleanupWriter } = PluginSettingsManager.createWithLifecycleWriters(
      backend,
      cleanupStorage,
      cleanupStorage,
    );
    const pluginId = "cleanup-failure-plugin";
    backend.savePluginSettings(pluginId, JSON.stringify({ keep: true, remove: true }));
    await manager.load(pluginId);
    const priorCache = manager.getAll(pluginId);
    const priorStorage = backend.loadPluginSettings(pluginId)?.settings;

    await expect(cleanupWriter.setStorageValue(pluginId, "rejected", true)).rejects.toThrow(
      "cleanup reservation rejected",
    );
    await expect(cleanupWriter.delete(pluginId, "keep")).rejects.toThrow(
      "cleanup reservation rejected",
    );
    expect(manager.getAll(pluginId)).toBe(priorCache);
    expect(manager.getAll(pluginId)).toEqual({ keep: true, remove: true });
    expect(backend.loadPluginSettings(pluginId)?.settings).toBe(priorStorage);

    rejectCleanup = false;
    await cleanupWriter.setStorageValue(pluginId, "accepted", true);
    expect(manager.getAll(pluginId)).toEqual({ keep: true, remove: true, accepted: true });
    expect(JSON.parse(backend.loadPluginSettings(pluginId)!.settings)).toEqual({
      keep: true,
      remove: true,
      accepted: true,
    });
  });
});
