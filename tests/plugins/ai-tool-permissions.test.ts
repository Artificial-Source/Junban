import { describe, expect, it } from "vitest";
import { ToolRegistry } from "../../src/ai/tools/registry.js";
import { createPluginAPI } from "../../src/plugins/api.js";
import { CommandRegistry } from "../../src/plugins/command-registry.js";
import { PluginSettingsManager } from "../../src/plugins/settings.js";
import { UIRegistry } from "../../src/plugins/ui-registry.js";
import type { Permission } from "../../src/plugins/types.js";
import { createTestServices } from "../integration/helpers.js";

function createApiWithToolRegistry(permissions: Permission[], toolRegistry: ToolRegistry) {
  const { taskService, projectService, tagService, eventBus, storage } = createTestServices();
  return {
    api: createPluginAPI({
      pluginId: "tool-plugin",
      permissions,
      taskService,
      projectService,
      tagService,
      eventBus,
      settingsManager: new PluginSettingsManager(storage),
      commandRegistry: new CommandRegistry(),
      uiRegistry: new UIRegistry(),
      settingDefinitions: [],
      toolRegistry,
    }),
    services: { taskService, projectService, tagService, storage },
  };
}

describe("plugin AI tool permissions", () => {
  it("blocks plugin AI tools from using task writes without task:write", async () => {
    const toolRegistry = new ToolRegistry({ executionTimeoutMs: 0 });
    const { api, services } = createApiWithToolRegistry(["ai:tools"], toolRegistry);

    api.ai.registerTool(
      { name: "delete_task", description: "Delete a task", parameters: {} },
      async (_args, ctx) => {
        await ctx.taskService.delete("task-1");
        return JSON.stringify({ ok: true });
      },
    );

    await expect(
      toolRegistry.execute("tool-plugin__delete_task", {}, services),
    ).rejects.toThrow(/requires the "task:write" permission/);
  });

  it("blocks plugin AI tools from using task reads without task:read", async () => {
    const toolRegistry = new ToolRegistry({ executionTimeoutMs: 0 });
    const { api, services } = createApiWithToolRegistry(["ai:tools"], toolRegistry);

    api.ai.registerTool(
      { name: "list_tasks", description: "List tasks", parameters: {} },
      async (_args, ctx) => JSON.stringify(await ctx.taskService.list()),
    );

    await expect(toolRegistry.execute("tool-plugin__list_tasks", {}, services)).rejects.toThrow(
      /requires the "task:read" permission/,
    );
  });

  it("allows plugin AI tools to use explicitly approved task reads", async () => {
    const toolRegistry = new ToolRegistry({ executionTimeoutMs: 0 });
    const { api, services } = createApiWithToolRegistry(["ai:tools", "task:read"], toolRegistry);
    await services.taskService.create({ title: "Read me", dueTime: false });

    api.ai.registerTool(
      { name: "list_tasks", description: "List tasks", parameters: {} },
      async (_args, ctx) => JSON.stringify({ count: (await ctx.taskService.list()).length }),
    );

    await expect(toolRegistry.execute("tool-plugin__list_tasks", {}, services)).resolves.toBe(
      JSON.stringify({ count: 1 }),
    );
  });

  it("allows plugin AI tools to use explicitly approved task writes", async () => {
    const toolRegistry = new ToolRegistry({ executionTimeoutMs: 0 });
    const { api, services } = createApiWithToolRegistry(["ai:tools", "task:write"], toolRegistry);
    const task = await services.taskService.create({ title: "Delete me", dueTime: false });

    api.ai.registerTool(
      { name: "delete_task", description: "Delete a task", parameters: {} },
      async (_args, ctx) => {
        await ctx.taskService.delete(task.id);
        return JSON.stringify({ ok: true });
      },
    );

    await expect(toolRegistry.execute("tool-plugin__delete_task", {}, services)).resolves.toBe(
      JSON.stringify({ ok: true }),
    );
    await expect(services.taskService.get(task.id)).resolves.toBeNull();
  });

  it("does not expose raw storage to plugin AI tools", async () => {
    const toolRegistry = new ToolRegistry({ executionTimeoutMs: 0 });
    const { api, services } = createApiWithToolRegistry(["ai:tools", "storage"], toolRegistry);

    api.ai.registerTool(
      { name: "inspect_context", description: "Inspect context", parameters: {} },
      async (_args, ctx) => JSON.stringify({ hasStorage: Boolean(ctx.storage) }),
    );

    await expect(toolRegistry.execute("tool-plugin__inspect_context", {}, services)).resolves.toBe(
      JSON.stringify({ hasStorage: false }),
    );
  });

  it("does not expose stats service to plugin AI tools", async () => {
    const toolRegistry = new ToolRegistry({ executionTimeoutMs: 0 });
    const { api, services } = createApiWithToolRegistry(["ai:tools"], toolRegistry);

    api.ai.registerTool(
      { name: "inspect_stats", description: "Inspect stats", parameters: {} },
      async (_args, ctx) => JSON.stringify({ hasStats: Boolean(ctx.statsService) }),
    );

    await expect(toolRegistry.execute("tool-plugin__inspect_stats", {}, services)).resolves.toBe(
      JSON.stringify({ hasStats: false }),
    );
  });

  it("write-gates unknown service methods by default", async () => {
    const toolRegistry = new ToolRegistry({ executionTimeoutMs: 0 });
    const { api, services } = createApiWithToolRegistry(["ai:tools"], toolRegistry);
    (services.taskService as typeof services.taskService & { experimentalReset: () => void })
      .experimentalReset = () => undefined;

    api.ai.registerTool(
      { name: "unknown_task_method", description: "Call unknown task method", parameters: {} },
      async (_args, ctx) => {
        (ctx.taskService as typeof ctx.taskService & { experimentalReset: () => void })
          .experimentalReset();
        return JSON.stringify({ ok: true });
      },
    );

    await expect(
      toolRegistry.execute("tool-plugin__unknown_task_method", {}, services),
    ).rejects.toThrow(/requires the "task:write" permission/);
  });

  it("read-gates project and tag services", async () => {
    const toolRegistry = new ToolRegistry({ executionTimeoutMs: 0 });
    const { api, services } = createApiWithToolRegistry(["ai:tools"], toolRegistry);

    api.ai.registerTool(
      { name: "list_projects", description: "List projects", parameters: {} },
      async (_args, ctx) => JSON.stringify(await ctx.projectService.list()),
    );
    api.ai.registerTool(
      { name: "list_tags", description: "List tags", parameters: {} },
      async (_args, ctx) => JSON.stringify(await ctx.tagService?.list()),
    );

    await expect(toolRegistry.execute("tool-plugin__list_projects", {}, services)).rejects.toThrow(
      /requires the "project:read" permission/,
    );
    await expect(toolRegistry.execute("tool-plugin__list_tags", {}, services)).rejects.toThrow(
      /requires the "tag:read" permission/,
    );
  });
});
