/**
 * Registry-backed CLI command registration and execution.
 */

import type { Command } from "commander";
import type { AppServices } from "../bootstrap.js";
import { createDefaultToolRegistry } from "../ai/tool-registry.js";
import { createToolContext } from "../ai/tools/context.js";
import type { ToolDefinition } from "../ai/tools/types.js";
import {
  assertNoDuplicateSharedAdapterOptions,
  buildStaticDirectCommandMap,
  catalogFromRegistry,
  createCliCodedError,
  decideDirectAliases,
  kebabFlagToCommanderKey,
  listExposedPropertyFlags,
  mapToolExecutionError,
  mergeToolCommandInput,
  parseAndReserializeToolOutput,
  parseInputJsonOption,
  parseSchemaPropertyFlagValue,
  type AliasDecision,
} from "./tool-adapter.js";

export interface StaticToolCommandPlan {
  definitions: ToolDefinition[];
  aliasDecisions: Map<string, AliasDecision>;
  /** direct command → raw registry name */
  commandToRawName: Map<string, string>;
  directCommands: Set<string>;
}

export function createStaticToolCommandPlan(): StaticToolCommandPlan {
  const registry = createDefaultToolRegistry({ quiet: true });
  const definitions = registry.getDefinitions();
  const aliasDecisions = decideDirectAliases(definitions.map((definition) => definition.name));
  const commandToRawName = buildStaticDirectCommandMap(definitions);
  return {
    definitions,
    aliasDecisions,
    commandToRawName,
    directCommands: new Set(commandToRawName.keys()),
  };
}

export type ToolExecutionMode = "direct-builtin" | "plugin-catalog";

export interface ToolRuntimeHandle {
  services: AppServices;
  mode: ToolExecutionMode;
  loadedPlugins: boolean;
}

export async function prepareToolRuntime(
  getServices: () => AppServices,
  mode: ToolExecutionMode,
): Promise<ToolRuntimeHandle> {
  const services = getServices();
  if (mode !== "plugin-catalog") {
    return { services, mode, loadedPlugins: false };
  }

  try {
    await services.pluginLoader.loadAll();
    return { services, mode, loadedPlugins: true };
  } catch (error) {
    // loadAll may partially activate plugins; dispose before surfacing the failure.
    try {
      await services.pluginLoader.dispose();
    } catch {
      // Prefer the original load failure.
    }
    throw error;
  }
}

export async function cleanupToolRuntime(handle: ToolRuntimeHandle | null): Promise<void> {
  if (!handle) return;
  const { services, loadedPlugins } = handle;
  try {
    if (loadedPlugins) {
      await services.pluginLoader.dispose();
    }
  } finally {
    services.closeStorage();
  }
}

export async function executeRegistryTool(options: {
  handle: ToolRuntimeHandle;
  rawName: string;
  input: Record<string, unknown>;
}): Promise<string> {
  const { handle, rawName, input } = options;
  const { services } = handle;

  if (!services.toolRegistry.has(rawName)) {
    throw createCliCodedError(`Unknown tool: ${rawName}`, "TOOL_NOT_FOUND");
  }

  try {
    const context = createToolContext(services);
    const output = await services.toolRegistry.execute(rawName, input, context);
    return parseAndReserializeToolOutput(output);
  } catch (error) {
    throw mapToolExecutionError(error);
  }
}

export function buildCatalogJson(
  handle: ToolRuntimeHandle,
  aliasDecisions: ReadonlyMap<string, AliasDecision>,
): string {
  const catalog = catalogFromRegistry(handle.services.toolRegistry, aliasDecisions);
  return `${JSON.stringify(catalog)}\n`;
}

function definitionByName(
  definitions: readonly ToolDefinition[],
  rawName: string,
): ToolDefinition | undefined {
  return definitions.find((definition) => definition.name === rawName);
}

/** Attach schema-derived kebab-case property flags plus shared JSON options. */
export function attachToolInputOptions(command: Command, definition: ToolDefinition): Command {
  command.option("--input-json <object>", "JSON object of tool arguments");
  command.option("--json", "JSON output (always enabled for registry commands)");

  for (const property of listExposedPropertyFlags(definition.parameters)) {
    const description =
      typeof property.schema.description === "string" && property.schema.description.length > 0
        ? property.schema.description
        : `Tool input property ${property.rawName}`;
    // Do not use requiredOption — --input-json may satisfy requirements.
    // Public contract uses stable kebab-case flags only.
    command.option(`--${property.flag} <value>`, description);
  }

  return command;
}

export function resolveToolInputFromCli(options: {
  definition: ToolDefinition;
  argv: readonly string[];
  commanderOptions: Record<string, unknown>;
}): Record<string, unknown> {
  const exposedFlags = listExposedPropertyFlags(options.definition.parameters);
  const flagValuesByRawName: Record<string, unknown> = {};

  for (const property of exposedFlags) {
    const commanderKey = kebabFlagToCommanderKey(property.flag);
    const raw = options.commanderOptions[commanderKey];
    if (raw === undefined) continue;
    if (typeof raw !== "string") {
      throw createCliCodedError(
        `Option --${property.flag} must be provided as a string value.`,
        "VALIDATION_ERROR",
      );
    }
    flagValuesByRawName[property.rawName] = parseSchemaPropertyFlagValue(
      property.flag,
      raw,
      property.schema,
    );
  }

  let inputJsonRaw: string | undefined;
  if (options.commanderOptions.inputJson === undefined) {
    inputJsonRaw = undefined;
  } else if (typeof options.commanderOptions.inputJson === "string") {
    inputJsonRaw = options.commanderOptions.inputJson;
  } else {
    throw createCliCodedError("--input-json must be a JSON object string.", "VALIDATION_ERROR");
  }

  return mergeToolCommandInput({
    argv: options.argv,
    inputJsonRaw,
    flagValuesByRawName,
    exposedFlags,
  });
}

function parseInputJsonOnly(
  commanderOptions: Record<string, unknown>,
  argv: readonly string[],
): Record<string, unknown> {
  assertNoDuplicateSharedAdapterOptions(argv);
  if (commanderOptions.inputJson === undefined) {
    return parseInputJsonOption(undefined);
  }
  if (typeof commanderOptions.inputJson !== "string") {
    throw createCliCodedError("--input-json must be a JSON object string.", "VALIDATION_ERROR");
  }
  return parseInputJsonOption(commanderOptions.inputJson);
}

export function registerRegistryCommandsWithRuntime(options: {
  program: Command;
  plan: StaticToolCommandPlan;
  /**
   * Execute registry work. The runner owns runtime prepare/cleanup, success
   * buffering, and error envelope emission.
   */
  runRegistry: (
    mode: ToolExecutionMode,
    work: (handle: ToolRuntimeHandle) => Promise<string>,
  ) => Promise<void>;
  getArgv: () => string[];
}): void {
  const { program, plan, runRegistry, getArgv } = options;

  program
    .command("tools")
    .description("List shared agent tools as a deterministic JSON catalog")
    .option("--json", "JSON output (always enabled)")
    .action(async () => {
      // Reject shared-option duplicates before bootstrap/plugin load.
      assertNoDuplicateSharedAdapterOptions(getArgv());
      await runRegistry("plugin-catalog", async (handle) =>
        buildCatalogJson(handle, plan.aliasDecisions),
      );
    });

  const tool = program
    .command("tool")
    .description("Invoke a shared agent tool by exact registry name");

  tool
    .command("call <registryName>")
    .description("Call a registered tool by exact raw name with optional JSON input")
    .option("--input-json <object>", "JSON object of tool arguments")
    .option("--json", "JSON output (always enabled)")
    .action(async (registryName: string, commanderOptions: Record<string, unknown>) => {
      const input = parseInputJsonOnly(commanderOptions, getArgv());
      await runRegistry("plugin-catalog", async (handle) =>
        executeRegistryTool({ handle, rawName: registryName, input }),
      );
    });

  for (const [commandName, rawName] of plan.commandToRawName) {
    const definition = definitionByName(plan.definitions, rawName);
    if (!definition) continue;

    const command = program
      .command(commandName)
      .description(`${definition.description} (registry tool ${rawName})`);

    attachToolInputOptions(command, definition);

    command.action(async (commanderOptions: Record<string, unknown>) => {
      const input = resolveToolInputFromCli({
        definition,
        argv: getArgv(),
        commanderOptions,
      });
      await runRegistry("direct-builtin", async (handle) =>
        executeRegistryTool({ handle, rawName, input }),
      );
    });
  }
}
