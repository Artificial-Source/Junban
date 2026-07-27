import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createTestServices } from "../integration/helpers.js";
import type { AppServices } from "../../src/bootstrap.js";
import { createDefaultToolRegistry } from "../../src/ai/tool-registry.js";
import {
  buildCatalogJson,
  cleanupToolRuntime,
  createStaticToolCommandPlan,
  executeRegistryTool,
  prepareToolRuntime,
  resolveToolInputFromCli,
} from "../../src/cli/tool-commands.js";
import { createCliCodedError } from "../../src/cli/tool-adapter.js";

const temporaryRoots: string[] = [];

function temporaryRoot(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "junban-cli-tool-commands-"));
  temporaryRoots.push(directory);
  return directory;
}

function createToolTestServices(): AppServices {
  const base = createTestServices();
  const toolRegistry = createDefaultToolRegistry({ quiet: true });
  const loadAll = vi.fn(async () => undefined);
  const dispose = vi.fn(async () => undefined);
  const closeStorage = vi.fn(() => undefined);

  return {
    ...base,
    statsService: undefined,
    toolRegistry,
    pluginLoader: {
      loadAll,
      dispose,
    },
    closeStorage,
  } as unknown as AppServices;
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("CLI tool command helpers", () => {
  it("resolves schema-derived flags for create_task", () => {
    const plan = createStaticToolCommandPlan();
    const definition = plan.definitions.find((tool) => tool.name === "create_task");
    expect(definition).toBeDefined();

    const input = resolveToolInputFromCli({
      definition: definition!,
      argv: [
        "create-task",
        "--title",
        "Ship CLI",
        "--priority",
        "1",
        "--is-someday",
        "false",
        "--remind-at",
        "2099-01-01T00:00:00.000Z",
      ],
      commanderOptions: {
        // Commander stores kebab flags as camelCase option keys.
        title: "Ship CLI",
        priority: "1",
        isSomeday: "false",
        remindAt: "2099-01-01T00:00:00.000Z",
      },
    });

    expect(input).toEqual({
      title: "Ship CLI",
      priority: 1,
      isSomeday: false,
      remindAt: "2099-01-01T00:00:00.000Z",
    });
  });

  it("executes built-in tools without loading plugins", async () => {
    const services = createToolTestServices();
    const loadAll = services.pluginLoader.loadAll as ReturnType<typeof vi.fn>;
    const dispose = services.pluginLoader.dispose as ReturnType<typeof vi.fn>;

    const handle = await prepareToolRuntime(() => services, "direct-builtin");
    expect(loadAll).not.toHaveBeenCalled();

    const output = await executeRegistryTool({
      handle,
      rawName: "create_task",
      input: { title: "from registry" },
    });
    expect(JSON.parse(output)).toMatchObject({
      success: true,
      task: { title: "from registry" },
    });

    await cleanupToolRuntime(handle);
    expect(dispose).not.toHaveBeenCalled();
    expect(services.closeStorage).toHaveBeenCalledOnce();
  });

  it("loads plugins for catalog mode and disposes before storage close", async () => {
    const services = createToolTestServices();
    const order: string[] = [];
    const loadAll = services.pluginLoader.loadAll as ReturnType<typeof vi.fn>;
    const dispose = services.pluginLoader.dispose as ReturnType<typeof vi.fn>;
    loadAll.mockImplementation(async () => {
      order.push("load");
    });
    dispose.mockImplementation(async () => {
      order.push("dispose");
    });
    const originalClose = services.closeStorage;
    services.closeStorage = () => {
      order.push("close");
      originalClose();
    };

    const handle = await prepareToolRuntime(() => services, "plugin-catalog");
    expect(loadAll).toHaveBeenCalledOnce();

    const plan = createStaticToolCommandPlan();
    const catalogJson = buildCatalogJson(handle, plan.aliasDecisions);
    const catalog = JSON.parse(catalogJson);
    const expectedNames = createDefaultToolRegistry({ quiet: true })
      .getDefinitions()
      .map((definition) => definition.name);
    expect(catalog.format).toBe("junban-tool-catalog");
    expect(expectedNames.length).toBeGreaterThan(0);
    expect(catalog.tools.map((tool: { name: string }) => tool.name)).toEqual(
      expect.arrayContaining(expectedNames),
    );
    expect(catalog.tools).toHaveLength(expectedNames.length);

    await cleanupToolRuntime(handle);
    expect(order).toEqual(["load", "dispose", "close"]);
  });

  it("maps unknown tools and invalid executor JSON to coded errors", async () => {
    const services = createToolTestServices();
    const handle = await prepareToolRuntime(() => services, "direct-builtin");

    await expect(
      executeRegistryTool({ handle, rawName: "no_such_tool", input: {} }),
    ).rejects.toMatchObject({ code: "TOOL_NOT_FOUND" });

    services.toolRegistry.register(
      {
        name: "broken_output_tool",
        description: "returns non-json",
        parameters: { type: "object", properties: {} },
      },
      async () => "not-json",
      "test",
    );

    await expect(
      executeRegistryTool({ handle, rawName: "broken_output_tool", input: {} }),
    ).rejects.toMatchObject({ code: "TOOL_OUTPUT_INVALID" });

    services.toolRegistry.register(
      {
        name: "throws_coded",
        description: "throws",
        parameters: { type: "object", properties: {} },
      },
      async () => {
        throw createCliCodedError("boom", "CUSTOM_CODE");
      },
      "test",
    );

    await expect(
      executeRegistryTool({ handle, rawName: "throws_coded", input: {} }),
    ).rejects.toMatchObject({ code: "CUSTOM_CODE", message: "boom" });

    await cleanupToolRuntime(handle);
  });

  it("preserves logical resolved failures as transport success payloads", async () => {
    const services = createToolTestServices();
    services.toolRegistry.register(
      {
        name: "logical_failure",
        description: "returns error payload",
        parameters: { type: "object", properties: {} },
      },
      async () => JSON.stringify({ success: false, error: "nope" }),
      "test",
    );

    const handle = await prepareToolRuntime(() => services, "direct-builtin");
    const output = await executeRegistryTool({
      handle,
      rawName: "logical_failure",
      input: {},
    });
    expect(JSON.parse(output)).toEqual({ success: false, error: "nope" });
    await cleanupToolRuntime(handle);
  });

  it("attempts dispose after rejected plugin load and leaves storage closable", async () => {
    const services = createToolTestServices();
    const loadAll = services.pluginLoader.loadAll as ReturnType<typeof vi.fn>;
    const dispose = services.pluginLoader.dispose as ReturnType<typeof vi.fn>;
    loadAll.mockRejectedValue(new Error("load failed"));

    await expect(prepareToolRuntime(() => services, "plugin-catalog")).rejects.toThrow(
      /load failed/,
    );
    expect(dispose).toHaveBeenCalledOnce();
    expect(services.closeStorage).not.toHaveBeenCalled();

    // Outer caller remains responsible for storage closure after prepare rejection.
    services.closeStorage();
    expect(services.closeStorage).toHaveBeenCalledOnce();
  });

  it("closes storage even when plugin dispose rejects", async () => {
    const services = createToolTestServices();
    const loadAll = services.pluginLoader.loadAll as ReturnType<typeof vi.fn>;
    const dispose = services.pluginLoader.dispose as ReturnType<typeof vi.fn>;
    loadAll.mockResolvedValue(undefined);
    dispose.mockRejectedValue(new Error("dispose failed"));

    const handle = await prepareToolRuntime(() => services, "plugin-catalog");
    await expect(cleanupToolRuntime(handle)).rejects.toThrow(/dispose failed/);
    expect(dispose).toHaveBeenCalledOnce();
    expect(services.closeStorage).toHaveBeenCalledOnce();
  });

  it("uses private disposable paths only", () => {
    const root = temporaryRoot();
    expect(path.isAbsolute(root)).toBe(true);
  });
});
