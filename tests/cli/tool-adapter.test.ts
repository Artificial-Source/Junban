import { describe, expect, it, vi } from "vitest";
import { createDefaultToolRegistry } from "../../src/ai/tool-registry.js";
import {
  assertNoDuplicateSharedAdapterOptions,
  buildPropertyFlagPlan,
  buildToolCatalog,
  catalogFromRegistry,
  compareRawToolNames,
  decideDirectAliases,
  isRegistrySurfaceArgv,
  kebabFlagToCommanderKey,
  listExposedPropertyFlags,
  mergeToolCommandInput,
  parseAndReserializeToolOutput,
  parseInputJsonOption,
  parseSchemaPropertyFlagValue,
  rawNameToDirectAlias,
  redirectConsoleToStderr,
  RESERVED_COMMAND_NAMES,
  RESERVED_OPTION_NAMES,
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

  it("covers every core tool with unique direct commands", () => {
    const plan = createStaticToolCommandPlan();
    const expectedNames = createDefaultToolRegistry({ quiet: true })
      .getDefinitions()
      .map((definition) => definition.name);

    expect(expectedNames.length).toBeGreaterThan(0);
    expect(plan.definitions.map((definition) => definition.name)).toEqual(expectedNames);
    expect(plan.commandToRawName.size).toBe(expectedNames.length);
    expect(plan.directCommands.size).toBe(expectedNames.length);

    for (const definition of plan.definitions) {
      const decision = plan.aliasDecisions.get(definition.name);
      expect(decision, definition.name).toEqual({
        command: expect.stringMatching(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
        commandUnavailableReason: null,
      });
      expect(RESERVED_COMMAND_NAMES).not.toContain(decision?.command);
    }

    // Collision-free reverse map with complete core-name coverage.
    expect(new Set(plan.commandToRawName.values())).toEqual(new Set(expectedNames));
  });
});

describe("CLI tool adapter catalog", () => {
  it("emits deterministic versioned catalog sorted by raw name", () => {
    const registry = createDefaultToolRegistry({ quiet: true });
    const decisions = decideDirectAliases(registry.getDefinitions().map((tool) => tool.name));
    const catalog = catalogFromRegistry(registry, decisions);

    expect(catalog.format).toBe(TOOL_CATALOG_FORMAT);
    expect(catalog.version).toBe(TOOL_CATALOG_VERSION);
    expect(catalog.tools).toHaveLength(registry.getDefinitions().length);
    expect(catalog.tools.length).toBeGreaterThan(0);

    const names = catalog.tools.map((tool) => tool.name);
    expect(names).toEqual([...names].sort(compareRawToolNames));

    for (const entry of catalog.tools) {
      expect(entry).toEqual({
        name: expect.any(String),
        source: "builtin",
        origin: "builtin",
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
        origin: "plugin",
        command: null,
        commandUnavailableReason: "dynamic-plugin-tool",
      }),
      expect.objectContaining({
        name: "create_task",
        source: "builtin",
        origin: "builtin",
        command: "create-task",
        commandUnavailableReason: null,
      }),
    ]);
  });

  it("does not let a plugin whose ID is builtin spoof core provenance or aliases", () => {
    const tools: RegisteredTool[] = [
      {
        definition: {
          name: "builtin__scoped_tool",
          description: "Plugin using the compatible builtin ID",
          parameters: { type: "object", properties: {} },
        },
        executor: async () => "{}",
        source: "builtin",
      },
    ];

    const staticBuiltinDecisions = createStaticToolCommandPlan().aliasDecisions;
    expect(staticBuiltinDecisions.has("builtin__scoped_tool")).toBe(false);
    expect(buildToolCatalog(tools, staticBuiltinDecisions).tools).toEqual([
      expect.objectContaining({
        name: "builtin__scoped_tool",
        source: "builtin",
        origin: "plugin",
        command: null,
        commandUnavailableReason: "dynamic-plugin-tool",
      }),
    ]);
  });

  it("sorts non-ASCII raw names with the locale-independent catalog comparator", () => {
    const names = ["中_tool", "é_tool", "alpha", "Ω_tool"];
    const tools: RegisteredTool[] = names.map((name) => ({
      definition: {
        name,
        description: name,
        parameters: { type: "object", properties: {} },
      },
      executor: async () => "{}",
      source: "plugin",
    }));

    expect(buildToolCatalog(tools, new Map()).tools.map((tool) => tool.name)).toEqual([
      "alpha",
      "é_tool",
      "Ω_tool",
      "中_tool",
    ]);
  });
});

describe("CLI tool adapter property flags", () => {
  it("converts camel/snake property names to kebab flags and maps Commander keys", () => {
    expect(rawNameToDirectAlias("taskId")).toBe("task-id");
    expect(rawNameToDirectAlias("remindAt")).toBe("remind-at");
    expect(rawNameToDirectAlias("isSomeday")).toBe("is-someday");
    expect(kebabFlagToCommanderKey("task-id")).toBe("taskId");
    expect(kebabFlagToCommanderKey("remind-at")).toBe("remindAt");
    expect(kebabFlagToCommanderKey("is-someday")).toBe("isSomeday");
    expect(kebabFlagToCommanderKey("input-json")).toBe("inputJson");
  });

  it("omits reserved, invalid, and ambiguous property flags while keeping raw names", () => {
    const plan = buildPropertyFlagPlan({
      type: "object",
      properties: {
        title: { type: "string" },
        taskId: { type: "string" },
        task_id: { type: "string" },
        json: { type: "string" },
        inputJson: { type: "string" },
        "bad name": { type: "string" },
        version: { type: "string" },
        help: { type: "boolean" },
      },
      required: ["title"],
    });

    const byRaw = Object.fromEntries(plan.map((entry) => [entry.rawName, entry]));
    expect(byRaw.title).toMatchObject({ flag: "title", flagUnavailableReason: null });
    expect(byRaw.taskId).toMatchObject({ flag: null, flagUnavailableReason: "ambiguous-alias" });
    expect(byRaw.task_id).toMatchObject({ flag: null, flagUnavailableReason: "ambiguous-alias" });
    expect(byRaw.json).toMatchObject({ flag: null, flagUnavailableReason: "reserved-option" });
    expect(byRaw.inputJson).toMatchObject({ flag: null, flagUnavailableReason: "reserved-option" });
    expect(byRaw.version).toMatchObject({ flag: null, flagUnavailableReason: "reserved-option" });
    expect(byRaw.help).toMatchObject({ flag: null, flagUnavailableReason: "reserved-option" });
    expect(byRaw["bad name"]).toMatchObject({
      flag: null,
      flagUnavailableReason: "invalid-alias",
    });

    for (const reserved of RESERVED_OPTION_NAMES) {
      expect(plan.some((entry) => entry.flag === reserved)).toBe(false);
    }

    const exposed = listExposedPropertyFlags({
      type: "object",
      properties: {
        title: { type: "string" },
        taskId: { type: "string" },
        task_id: { type: "string" },
        json: { type: "string" },
      },
    });
    expect(exposed.map((entry) => entry.flag)).toEqual(["title"]);
  });

  it("still accepts omitted property keys through --input-json raw names", () => {
    const exposed = listExposedPropertyFlags({
      type: "object",
      properties: {
        title: { type: "string" },
        taskId: { type: "string" },
        task_id: { type: "string" },
        json: { type: "string" },
      },
    });

    expect(
      mergeToolCommandInput({
        argv: ["demo", "--input-json", '{"taskId":"abc","json":true,"task_id":"x"}'],
        inputJsonRaw: '{"taskId":"abc","json":true,"task_id":"x","title":"t"}',
        flagValuesByRawName: {},
        exposedFlags: exposed,
      }),
    ).toEqual({
      title: "t",
      taskId: "abc",
      task_id: "x",
      json: true,
    });
  });
});

describe("CLI tool adapter input parsing", () => {
  it("parses scalar, enum, boolean, number, and structured JSON values", () => {
    expect(parseSchemaPropertyFlagValue("title", "hello", { type: "string" })).toBe("hello");
    expect(
      parseSchemaPropertyFlagValue("priority", "2", { type: "number", enum: [1, 2, 3, 4] }),
    ).toBe(2);
    expect(parseSchemaPropertyFlagValue("estimated-minutes", "30", { type: "integer" })).toBe(30);
    expect(parseSchemaPropertyFlagValue("is-someday", "true", { type: "boolean" })).toBe(true);
    expect(parseSchemaPropertyFlagValue("is-someday", "false", { type: "boolean" })).toBe(false);
    expect(
      parseSchemaPropertyFlagValue("tags", '["a","b"]', {
        type: "array",
        items: { type: "string" },
      }),
    ).toEqual(["a", "b"]);
    expect(parseSchemaPropertyFlagValue("meta", '{"k":1}', { type: "object" })).toEqual({ k: 1 });
    expect(parseSchemaPropertyFlagValue("maybe", "null", { type: ["string", "null"] })).toBeNull();
    expect(
      parseSchemaPropertyFlagValue("union", '{"kind":"a"}', {
        anyOf: [{ type: "string" }, { type: "object" }],
      }),
    ).toEqual({ kind: "a" });
    expect(
      parseSchemaPropertyFlagValue("choice", '"exact"', {
        oneOf: [{ type: "string" }, { type: "number" }],
      }),
    ).toBe("exact");
    expect(
      parseSchemaPropertyFlagValue("composed", '{"a":1}', {
        allOf: [{ type: "object" }, { properties: { a: { type: "number" } } }],
      }),
    ).toEqual({ a: 1 });
    expect(
      parseSchemaPropertyFlagValue("nullable-union", "null", {
        anyOf: [{ type: "string" }, { type: "null" }],
      }),
    ).toBeNull();
  });

  it("rejects invalid scalars and enums with kebab flag names in errors", () => {
    expect(() => parseSchemaPropertyFlagValue("is-someday", "yes", { type: "boolean" })).toThrow(
      /--is-someday/,
    );
    expect(() =>
      parseSchemaPropertyFlagValue("priority", "9", { type: "number", enum: [1, 2, 3, 4] }),
    ).toThrow(/one of/);
    expect(() => parseSchemaPropertyFlagValue("count", "1.5", { type: "integer" })).toThrow(
      /integer/,
    );
    expect(() => parseSchemaPropertyFlagValue("count", "NaN", { type: "number" })).toThrow(
      /finite/,
    );
  });

  it("merges flags with input JSON and rejects duplicates using kebab flags", () => {
    const exposed = [
      { rawName: "title", flag: "title" },
      { rawName: "taskId", flag: "task-id" },
      { rawName: "priority", flag: "priority" },
    ];

    expect(
      mergeToolCommandInput({
        argv: ["create-task", "--title", "from-flag", "--task-id", "abc"],
        inputJsonRaw: undefined,
        flagValuesByRawName: { title: "from-flag", taskId: "abc" },
        exposedFlags: exposed,
      }),
    ).toEqual({ title: "from-flag", taskId: "abc" });

    expect(
      mergeToolCommandInput({
        argv: ["create-task", "--input-json", '{"priority":1}'],
        inputJsonRaw: '{"priority":1,"extra":true}',
        flagValuesByRawName: { title: "flag" },
        exposedFlags: exposed,
      }),
    ).toEqual({ priority: 1, extra: true, title: "flag" });

    expect(() =>
      mergeToolCommandInput({
        argv: ["update-task", "--task-id", "a", "--task-id", "b"],
        inputJsonRaw: undefined,
        flagValuesByRawName: { taskId: "b" },
        exposedFlags: exposed,
      }),
    ).toThrow(/--task-id cannot be repeated/);

    expect(() =>
      mergeToolCommandInput({
        argv: ["update-task", "--task-id=a", "--task-id=b"],
        inputJsonRaw: undefined,
        flagValuesByRawName: { taskId: "b" },
        exposedFlags: exposed,
      }),
    ).toThrow(/--task-id cannot be repeated/);

    expect(() =>
      mergeToolCommandInput({
        argv: ["update-task", "--task-id", "a", "--input-json", '{"taskId":"b"}'],
        inputJsonRaw: '{"taskId":"b"}',
        flagValuesByRawName: { taskId: "a" },
        exposedFlags: exposed,
      }),
    ).toThrow(/--task-id cannot be supplied together with --input-json/);

    expect(() =>
      mergeToolCommandInput({
        argv: ["create-task", "--input-json", "{}", "--input-json", '{"title":"x"}'],
        inputJsonRaw: '{"title":"x"}',
        flagValuesByRawName: {},
        exposedFlags: exposed,
      }),
    ).toThrow(/--input-json cannot be repeated/);

    expect(() =>
      mergeToolCommandInput({
        argv: ["create-task", "--json", "--json"],
        inputJsonRaw: undefined,
        flagValuesByRawName: { title: "x" },
        exposedFlags: exposed,
      }),
    ).toThrow(/--json cannot be repeated/);

    expect(() =>
      assertNoDuplicateSharedAdapterOptions([
        "tool",
        "call",
        "create_task",
        "--input-json={}",
        '--input-json={"title":"x"}',
      ]),
    ).toThrow(/--input-json cannot be repeated/);

    expect(() => assertNoDuplicateSharedAdapterOptions(["tools", "--json", "--json"])).toThrow(
      /--json cannot be repeated/,
    );
  });

  it("supports dash-leading values through equals form and input JSON", () => {
    expect(parseSchemaPropertyFlagValue("task-id", "-abc", { type: "string" })).toBe("-abc");
    expect(parseInputJsonOption('{"taskId":"-abc"}')).toEqual({ taskId: "-abc" });
  });

  it("defaults omitted input JSON to an empty object", () => {
    expect(parseInputJsonOption(undefined)).toEqual({});
  });

  it("exposes kebab flags for create_task core properties", () => {
    const plan = createStaticToolCommandPlan();
    const definition = plan.definitions.find((tool) => tool.name === "create_task");
    expect(definition).toBeDefined();
    const flags = listExposedPropertyFlags(definition!.parameters).map((entry) => entry.flag);
    expect(flags).toEqual(
      expect.arrayContaining([
        "title",
        "priority",
        "due-date",
        "is-someday",
        "estimated-minutes",
        "project-id",
        "remind-at",
      ]),
    );
    expect(flags).not.toEqual(expect.arrayContaining(["dueDate", "isSomeday", "taskId"]));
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

  it("redirects and restores console.debug with the other registry diagnostics", () => {
    const originals = {
      log: console.log,
      debug: console.debug,
      info: console.info,
      warn: console.warn,
    };
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const restore = redirectConsoleToStderr();

    try {
      console.debug("plugin-debug", 7);
      expect(stderr).toHaveBeenCalledWith("plugin-debug 7\n");
    } finally {
      restore();
      stderr.mockRestore();
    }

    expect(console.log).toBe(originals.log);
    expect(console.debug).toBe(originals.debug);
    expect(console.info).toBe(originals.info);
    expect(console.warn).toBe(originals.warn);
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
      .sort(compareRawToolNames);
    expect(catalogNames).toEqual(mcpNames);
  });
});
