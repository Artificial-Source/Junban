import { describe, expect, it, vi } from "vitest";
import { createPluginAPI } from "../../src/plugins/api.js";
import { PluginSettingsManager } from "../../src/plugins/settings.js";
import { CommandRegistry } from "../../src/plugins/command-registry.js";
import { UIRegistry } from "../../src/plugins/ui-registry.js";
import type { Permission } from "../../src/plugins/types.js";

function createAPI(permissions: Permission[]) {
  const storage = {
    getAppSetting: vi.fn(),
    setAppSetting: vi.fn(),
    deleteAppSetting: vi.fn(),
    loadPluginSettings: vi.fn(),
    savePluginSettings: vi.fn(),
  };
  const taskService = {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    complete: vi.fn(),
    uncomplete: vi.fn(),
    delete: vi.fn(),
  };
  const projectService = {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  };
  const tagService = {
    list: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
  };
  const api = createPluginAPI({
    pluginId: "runtime-validation",
    permissions,
    taskService: taskService as never,
    projectService: projectService as never,
    tagService: tagService as never,
    eventBus: { on: vi.fn(), off: vi.fn(), emit: vi.fn() } as never,
    settingsManager: new PluginSettingsManager(storage as never),
    commandRegistry: new CommandRegistry(),
    uiRegistry: new UIRegistry(),
    settingDefinitions: [],
  });
  return { api, taskService, projectService, tagService };
}

describe("plugin API runtime validation", () => {
  it("rejects invalid task create payloads before service calls", async () => {
    const { api, taskService } = createAPI(["task:write"]);

    await expect(
      api.tasks.create({ title: "", priority: 99, tags: "not-array" } as never),
    ).rejects.toThrow(/Validation failed/);

    expect(taskService.create).not.toHaveBeenCalled();
  });

  it("preserves the stable v2 task result shapes without exposing internal receipts", async () => {
    const { api, taskService } = createAPI(["task:write"]);
    const updated = { id: "task-1", title: "Updated", status: "pending" };
    const completed = { ...updated, status: "completed" };
    taskService.update.mockResolvedValue({
      ...updated,
      updateDelta: { changedTasks: [], reminderOccurrences: [] },
    });
    taskService.complete.mockResolvedValue({
      ...completed,
      completionDelta: {
        changedTasks: [],
        createdOccurrences: [],
        reminderOccurrences: [],
      },
    });
    taskService.delete
      .mockResolvedValueOnce({ tasks: [completed], deleteDelta: {} })
      .mockResolvedValueOnce({ tasks: [], deleteDelta: {} });

    await expect(api.tasks.update(updated.id, { title: updated.title })).resolves.toEqual(updated);
    await expect(api.tasks.complete(updated.id)).resolves.toEqual(completed);
    await expect(api.tasks.delete(updated.id)).resolves.toBe(true);
    await expect(api.tasks.delete("missing")).resolves.toBe(false);
  });

  it("rejects invalid project update payloads before service calls", async () => {
    const { api, projectService } = createAPI(["project:write"]);

    await expect(api.projects.update("project-1", { viewStyle: "grid" } as never)).rejects.toThrow(
      /Validation failed/,
    );

    expect(projectService.update).not.toHaveBeenCalled();
  });

  it("rejects invalid tag create payloads before service calls", async () => {
    const { api, tagService } = createAPI(["tag:write"]);

    await expect(api.tags.create("", "#fff")).rejects.toThrow(/Validation failed/);

    expect(tagService.create).not.toHaveBeenCalled();
  });
});
