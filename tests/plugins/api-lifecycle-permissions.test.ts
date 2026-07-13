import { describe, expect, it, vi } from "vitest";
import {
  createPluginAPI,
  createPluginAPILifecycleController,
} from "../../src/plugins/api.js";
import type { PluginSettingsMutationWriter } from "../../src/plugins/settings.js";
import type { Permission, SettingDefinition } from "../../src/plugins/types.js";

const SETTING_DEFINITIONS: SettingDefinition[] = [
  { id: "label", name: "Label", type: "text", default: "default" },
];

function createWriter(): PluginSettingsMutationWriter {
  return {
    setStorageValue: vi.fn(async () => undefined),
    setSetting: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
  };
}

function createLifecycleAPI(
  permissions: Permission[],
  options: { reactivating?: boolean; assertActive?: () => void } = {},
) {
  const cleanupWriter = createWriter();
  const reactivationWriter = createWriter();
  const lifecycle = createPluginAPILifecycleController(options);
  const api = createPluginAPI({
    pluginId: "lifecycle-permissions",
    permissions,
    taskService: {} as never,
    projectService: {} as never,
    tagService: {} as never,
    eventBus: { on: vi.fn(), off: vi.fn(), emit: vi.fn() } as never,
    settingsManager: {
      getAll: vi.fn(() => ({})),
      setStorageValue: vi.fn(async () => undefined),
      delete: vi.fn(async () => undefined),
      get: vi.fn(),
      setSetting: vi.fn(async () => undefined),
      keys: vi.fn(() => []),
    } as never,
    cleanupSettingsWriter: cleanupWriter,
    reactivationSettingsWriter: reactivationWriter,
    commandRegistry: {} as never,
    uiRegistry: {} as never,
    settingDefinitions: SETTING_DEFINITIONS,
    lifecycle,
  });

  return { api, cleanupWriter, lifecycle, reactivationWriter };
}

function expectNoWrites(writer: PluginSettingsMutationWriter): void {
  expect(writer.setStorageValue).not.toHaveBeenCalled();
  expect(writer.setSetting).not.toHaveBeenCalled();
  expect(writer.delete).not.toHaveBeenCalled();
}

describe("plugin API lifecycle writer permissions", () => {
  it("does not expose unload or reactivation writers without storage/settings permissions", () => {
    const unloading = createLifecycleAPI([]);
    unloading.lifecycle.beginUnload();

    expect(() => unloading.api.storage.set("state", true)).toThrow("no longer current");
    expect(() => unloading.api.storage.delete("state")).toThrow("no longer current");
    expect(() => unloading.api.settings.set("label", "saved")).toThrow("no longer current");
    expectNoWrites(unloading.cleanupWriter);

    const reactivating = createLifecycleAPI([], { reactivating: true });
    expect(() => reactivating.api.storage.set("state", true)).toThrow(
      'requires the "storage" permission',
    );
    expect(() => reactivating.api.storage.delete("state")).toThrow(
      'requires the "storage" permission',
    );
    expect(() => reactivating.api.settings.set("label", "saved")).toThrow(
      'requires the "settings" permission',
    );
    expectNoWrites(reactivating.reactivationWriter);
  });

  it("rechecks storage/settings permissions inside unload and reactivation writers", () => {
    const unloadPermissions: Permission[] = ["storage", "settings"];
    const unloading = createLifecycleAPI(unloadPermissions);
    unloadPermissions.length = 0;
    unloading.lifecycle.beginUnload();

    expect(() => unloading.api.storage.set("state", true)).toThrow(
      'requires the "storage" permission',
    );
    expect(() => unloading.api.settings.set("label", "saved")).toThrow(
      'requires the "settings" permission',
    );
    expectNoWrites(unloading.cleanupWriter);

    const reactivationPermissions: Permission[] = ["storage", "settings"];
    const reactivating = createLifecycleAPI(reactivationPermissions, { reactivating: true });
    reactivationPermissions.length = 0;

    expect(() => reactivating.api.storage.delete("state")).toThrow(
      'requires the "storage" permission',
    );
    expect(() => reactivating.api.settings.set("label", "saved")).toThrow(
      'requires the "settings" permission',
    );
    expectNoWrites(reactivating.reactivationWriter);
  });

  it("rejects stale unload and reactivation generations before alternate writes", () => {
    const unloading = createLifecycleAPI(["storage", "settings"]);
    unloading.lifecycle.beginUnload();
    unloading.lifecycle.invalidate();

    expect(() => unloading.api.storage.set("state", true)).toThrow("no longer current");
    expect(() => unloading.api.settings.set("label", "saved")).toThrow("no longer current");
    expectNoWrites(unloading.cleanupWriter);

    const reactivating = createLifecycleAPI(["storage", "settings"], {
      reactivating: true,
      assertActive: () => {
        throw new Error("stale generation");
      },
    });

    expect(() => reactivating.api.storage.delete("state")).toThrow("stale generation");
    expect(() => reactivating.api.settings.set("label", "saved")).toThrow("stale generation");
    expectNoWrites(reactivating.reactivationWriter);
  });
});
