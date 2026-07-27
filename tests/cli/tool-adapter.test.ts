import { describe, expect, it } from "vitest";
import { createDefaultToolRegistry } from "../../src/ai/tool-registry.js";
import {
  buildToolCatalog,
  catalogFromRegistry,
  decideDirectAliases,
  isRegistrySurfaceArgv,
  mergeToolCommandInput,
  parseAndReserializeToolOutput,
  parseInputJsonOption,
  parseSchemaPropertyFlagValue,
  rawNameToDirectAlias,
  RESERVED_COMMAND_NAMES,
  TOOL_CATALOG_FORMAT,
  TOOL_CATALOG_VERSION,
} from "../../src/cli/tool-adapter.js";
import { createStaticToolCommandPlan } from "../../src/cli/tool-commands.js";
import type { RegisteredTool } from "../../src/ai/tools/types.js";

describe("CLI tool adapter aliases", () => {
  it("converts snake and camel boundaries into kebab aliases", () => {
    expect(rawNameToDirectAlias("create_task")).toBe("create-task");
    expect(rawNameToDirectAlias("planMyDay")).toBe("plan-my-day");
    expect(rawNameToDirectAlias("XMLParser")).toBe("xml-parser");
    expect(rawNameToDirectAlias("foo__bar")).toBe("foo-bar");
  });

  it("rejects invalid aliases", () => {
    expect(rawNameToDirectAlias("")).toBeNull();
    expect(rawNameToDirectAlias("bad alias")).toBeNull();
    expect(rawNameToDirectAlias("foo-_bar")).toBeNull();
    expect(rawNameToDirectAlias("-leading")).toBeNull();
  });

  it("omits reserved, invalid, and ambiguous aliases for every affected name", () => {
    const decisions = decideDirectAliases([
      "list",
      "add_item",
      "addItem",
      "bad name",
      "unique_tool",
      "help_me",
    ]);

    // "list" aliases to reserved "list"
    expect(decisions.get("list")).toEqual({
      command: null,
      commandUnavailableReason: "reserved-command",
    });
    // add_item and addItem both become add-item
    expect(decisions.get("add_item")).toEqual({
      command: null,
      commandUnavailableReason: "ambiguous-alias",
    });
    expect(decisions.get("addItem")).toEqual({
      command: null,
      commandUnavailableReason: "ambiguous-alias",
    });
    expect(decisions.get("bad name")).toEqual({
      command: null,
      commandUnavailableReason: "invalid-alias",
    });
    expect(decisions.get("unique_tool")).toEqual({
      command: "unique-tool",
      commandUnavailableReason: null,
    });
    expect(decisions.get("help_me")).toEqual({
      command: "help-me",
      commandUnavailableReason: null,
    });
  });

  it("covers all 38 core tools with unique direct commands", () => {
    const plan = createStaticToolCommandPlan();
    expect(plan.definitions).toHaveLength(38);
    expect(plan.commandToRawName.size).toBe(38);
    expect(plan.directCommands.size).toBe(38);

    for (const definition of plan.definitions) {
      const decision = plan.aliasDecisions.get(definition.name);
      expect(decision, definition.name).toEqual({
        command: expect.stringMatching(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
        commandUnavailableReason: null,
      });
      expect(RESERVED_COMMAND_NAMES).not.toContain(decision?.command);
    }

    // Collision-free reverse map
    expect(new Set(plan.commandToRawName.values()).size).toBe(38);
  });
});

describe("CLI tool adapter catalog", () => {
  it("emits deterministic versioned catalog sorted by raw name", () => {
    const registry = createDefaultToolRegistry({ quiet: true });
    const decisions = decideDirectAliases(registry.getDefinitions().map((tool) => tool.name));
    const catalog = catalogFromRegistry(registry, decisions);

    expect(catalog.format).toBe(TOOL_CATALOG_FORMAT);
    expect(catalog.version).toBe(TOOL_CATALOG_VERSION);
    expect(catalog.tools).toHaveLength(38);

    const names = catalog.tools.map((tool) => tool.name);
    expect(names).toEqual([...names].sort((left, right) => left.localeCompare(right)));

    for (const entry of catalog.tools) {
      expect(entry).toEqual({
        name: expect.any(String),
        source: "builtin",
        command: expect.any(String),
        commandUnavailableReason: null,
        description: expect.any(String),
        inputSchema: expect.objectContaining({ type: "object" }),
      });
      expect(entry.inputSchema).toBe(registry.get(entry.name)?.definition.parameters);
    }
  });

  it("marks plugin tools as dynamic and preserves builtin alias decisions", () => {
    const tools: RegisteredTool[] = [
      {
        definition: {
          name: "create_task",
          description: "Create",
          parameters: { type: "object", properties: {} },
        },
        executor: async () => "{}",
        source: "builtin",
      },
      {
        definition: {
          name: "auto_schedule_day",
          description: "Plugin",
          parameters: { type: "object", properties: {} },
        },
        executor: async () => "{}",
        source: "timeblocking",
      },
    ];
    const decisions = decideDirectAliases(["create_task"]);
    const catalog = buildToolCatalog(tools, decisions);
    expect(catalog.tools).toEqual([
      expect.objectContaining({
        name: "auto_schedule_day",
        source: "timeblocking",
        command: null,
        commandUnavailableReason: "dynamic-plugin-tool",
      }),
      expect.objectContaining({
        name: "create_task",
        source: "builtin",
        command: "create-task",
        commandUnavailableReason: null,
      }),
    ]);
  });
});

describe("CLI tool adapter input parsing", () => {
  it("parses scalar, enum, boolean, number, and structured JSON values", () => {
    expect(parseSchemaPropertyFlagValue("title", "hello", { type: "string" })).toBe("hello");
    expect(parseSchemaPropertyFlagValue("priority", "2", { type: "number", enum: [1, 2, 3, 4] })).toBe(
      2,
    );
    expect(
      parseSchemaPropertyFlagValue("estimatedMinutes", "30", { type: "integer" }),
    ).toBe(30);
    expect(parseSchemaPropertyFlagValue("isSomeday", "true", { type: "boolean" })).toBe(true);
    expect(parseSchemaPropertyFlagValue("isSomeday", "false", { type: "boolean" })).toBe(false);
    expect(
      parseSchemaPropertyFlagValue("tags", '["a","b"]', { type: "array", items: { type: "string" } }),
    ).toEqual(["a", "b"]);
    expect(
      parseSchemaPropertyFlagValue("meta", '{"k":1}', { type: "object" }),
    ).toEqual({ k: 1 });
    expect(
      parseSchemaPropertyFlagValue("maybe", "null", { type: ["string", "null"] }),
    ).toBeNull();
  });

  it("rejects invalid scalars and enums", () => {
    expect(() => parseSchemaPropertyFlagValue("isSomeday", "yes", { type: "boolean" })).toThrow(
      /true or false/,
    );
    expect(() => parseSchemaPropertyFlagValue("priority", "9", { type: "number", enum: [1, 2, 3, 4] })).toThrow(
      /one of/,
    );
    expect(() => parseSchemaPropertyFlagValue("count", "1.5", { type: "integer" })).toThrow(/integer/);
    expect(() => parseSchemaPropertyFlagValue("count", "NaN", { type: "number" })).toThrow(/finite/);
  });

  it("merges flags with input JSON and rejects duplicates", () => {
    expect(
      mergeToolCommandInput({
        argv: ["create-task", "--title", "from-flag"],
        inputJsonRaw: undefined,
        flagValues: { title: "from-flag" },
        propertyNames: ["title", "priority"],
      }),
    ).toEqual({ title: "from-flag" });

    expect(
      mergeToolCommandInput({
        argv: ["create-task", "--input-json", '{"priority":1}'],
        inputJsonRaw: '{"priority":1,"extra":true}',
        flagValues: { title: "flag" },
        propertyNames: ["title", "priority"],
      }),
    ).toEqual({ priority: 1, extra: true, title: "flag" });

    expect(() =>
      mergeToolCommandInput({
        argv: ["create-task", "--title", "a", "--title", "b"],
        inputJsonRaw: undefined,
        flagValues: { title: "b" },
        propertyNames: ["title"],
      }),
    ).toThrow(/cannot be repeated/);

    expect(() =>
      mergeToolCommandInput({
        argv: ["create-task", "--title", "a", "--input-json", '{"title":"b"}'],
        inputJsonRaw: '{"title":"b"}',
        flagValues: { title: "a" },
        propertyNames: ["title"],
      }),
    ).toThrow(/together with --input-json/);
  });

  it("supports dash-leading values through equals form and input JSON", () => {
    expect(parseSchemaPropertyFlagValue("id", "-abc", { type: "string" })).toBe("-abc");
    expect(parseInputJsonOption('{"id":"-abc"}')).toEqual({ id: "-abc" });
  });

  it("defaults omitted input JSON to an empty object", () => {
    expect(parseInputJsonOption(undefined)).toEqual({});
  });
});

describe("CLI tool adapter output and argv classification", () => {
  it("parses and reserializes one JSON document and rejects malformed output", () => {
    expect(parseAndReserializeToolOutput('{"ok":true}')).toBe('{"ok":true}\n');
    expect(parseAndReserializeToolOutput('{"error":"logical","success":false}')).toBe(
      '{"error":"logical","success":false}\n',
    );
    expect(() => parseAndReserializeToolOutput("not-json")).toThrow(/not valid JSON/);
    expect(() => parseAndReserializeToolOutput('{"a":1}{"b":2}')).toThrow(
      /not valid JSON or contained multiple JSON/,
    );
    expect(() => parseAndReserializeToolOutput("")).toThrow(/empty/);
  });

  it("classifies registry surfaces and excludes help/version", () => {
    const plan = createStaticToolCommandPlan();
    expect(isRegistrySurfaceArgv(["tools"], plan.directCommands)).toBe(true);
    expect(isRegistrySurfaceArgv(["tools", "--json"], plan.directCommands)).toBe(true);
    expect(isRegistrySurfaceArgv(["tool", "call", "create_task"], plan.directCommands)).toBe(true);
    expect(isRegistrySurfaceArgv(["create-task", "--title", "x"], plan.directCommands)).toBe(true);
    expect(isRegistrySurfaceArgv(["create-task", "--help"], plan.directCommands)).toBe(false);
    expect(isRegistrySurfaceArgv(["--version"], plan.directCommands)).toBe(false);
    expect(isRegistrySurfaceArgv(["add", "task", "--json"], plan.directCommands)).toBe(false);
    expect(isRegistrySurfaceArgv(["list"], plan.directCommands)).toBe(false);
  });
});

describe("CLI catalog and MCP registry name parity", () => {
  it("exposes the same loaded registry names for the default builtin set", () => {
    const registry = createDefaultToolRegistry({ quiet: true });
    const decisions = decideDirectAliases(registry.getDefinitions().map((tool) => tool.name));
    const catalogNames = catalogFromRegistry(registry, decisions).tools.map((tool) => tool.name);
    const mcpNames = registry
      .getDefinitions()
      .map((tool) => tool.name)
      .sort((left, right) => left.localeCompare(right));
    expect(catalogNames).toEqual(mcpNames);
  });
});
