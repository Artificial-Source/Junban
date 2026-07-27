/**
 * Pure ToolRegistry → CLI contract adapter.
 * Alias conversion, catalog generation, input decoding, and output validation.
 */

import type { ToolDefinition, RegisteredTool } from "../ai/tools/types.js";
import type { ToolRegistry } from "../ai/tools/registry.js";

export const TOOL_CATALOG_FORMAT = "junban-tool-catalog" as const;
export const TOOL_CATALOG_VERSION = 1 as const;

export const RESERVED_COMMAND_NAMES = Object.freeze([
  "add",
  "list",
  "done",
  "edit",
  "delete",
  "storage",
  "recovery",
  "tools",
  "tool",
  "help",
] as const);

export const RESERVED_OPTION_NAMES = Object.freeze([
  "help",
  "version",
  "json",
  "input-json",
] as const);

export type CommandUnavailableReason =
  "dynamic-plugin-tool" | "reserved-command" | "ambiguous-alias" | "invalid-alias" | null;

export interface ToolCatalogEntry {
  name: string;
  /** Raw registry source: "builtin" for core tools, otherwise the plugin ID. */
  source: string;
  /** Provenance classification independent of the raw source value. */
  origin: "builtin" | "plugin";
  command: string | null;
  commandUnavailableReason: CommandUnavailableReason;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolCatalog {
  format: typeof TOOL_CATALOG_FORMAT;
  version: typeof TOOL_CATALOG_VERSION;
  tools: ToolCatalogEntry[];
}

export interface AliasDecision {
  command: string | null;
  commandUnavailableReason: Exclude<CommandUnavailableReason, "dynamic-plugin-tool">;
}

export interface CliCodedError extends Error {
  code: string;
}

export function createCliCodedError(message: string, code: string): CliCodedError {
  const error = new Error(message) as CliCodedError;
  error.code = code;
  error.name = "CliCodedError";
  return error;
}

/** Convert a registry raw name to a kebab-case direct command alias, or null if illegal. */
export function rawNameToDirectAlias(rawName: string): string | null {
  const withCamelBoundaries = rawName
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2");
  const alias = withCamelBoundaries.replace(/_+/g, "-").toLowerCase();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(alias)) return null;
  return alias;
}

/**
 * Decide direct-command aliases for a set of raw registry names.
 * Reserved, invalid, and ambiguous aliases are omitted for every affected name.
 */
export function decideDirectAliases(rawNames: readonly string[]): Map<string, AliasDecision> {
  const reserved = new Set<string>(RESERVED_COMMAND_NAMES);
  const decisions = new Map<string, AliasDecision>();
  const aliasOwners = new Map<string, string[]>();

  for (const rawName of rawNames) {
    const alias = rawNameToDirectAlias(rawName);
    if (alias === null) {
      decisions.set(rawName, { command: null, commandUnavailableReason: "invalid-alias" });
      continue;
    }
    if (reserved.has(alias)) {
      decisions.set(rawName, { command: null, commandUnavailableReason: "reserved-command" });
      continue;
    }
    const owners = aliasOwners.get(alias) ?? [];
    owners.push(rawName);
    aliasOwners.set(alias, owners);
  }

  for (const [alias, owners] of aliasOwners) {
    if (owners.length === 1) {
      decisions.set(owners[0], { command: alias, commandUnavailableReason: null });
      continue;
    }
    for (const owner of owners) {
      decisions.set(owner, { command: null, commandUnavailableReason: "ambiguous-alias" });
    }
  }

  return decisions;
}

export function buildStaticDirectCommandMap(
  definitions: readonly ToolDefinition[],
): Map<string, string> {
  const decisions = decideDirectAliases(definitions.map((definition) => definition.name));
  const commandToRaw = new Map<string, string>();
  for (const [rawName, decision] of decisions) {
    if (decision.command) commandToRaw.set(decision.command, rawName);
  }
  return commandToRaw;
}

export function compareRawToolNames(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function buildToolCatalog(
  tools: readonly RegisteredTool[],
  builtinAliasDecisions: ReadonlyMap<string, AliasDecision>,
): ToolCatalog {
  const sorted = [...tools].sort((left, right) =>
    compareRawToolNames(left.definition.name, right.definition.name),
  );

  return {
    format: TOOL_CATALOG_FORMAT,
    version: TOOL_CATALOG_VERSION,
    tools: sorted.map((tool) => {
      const name = tool.definition.name;
      const decision = builtinAliasDecisions.get(name);
      const isBuiltin = tool.source === "builtin" && decision !== undefined;
      if (!isBuiltin) {
        return {
          name,
          source: tool.source,
          origin: "plugin",
          command: null,
          commandUnavailableReason: "dynamic-plugin-tool",
          description: tool.definition.description,
          inputSchema: tool.definition.parameters,
        };
      }

      return {
        name,
        source: tool.source,
        origin: "builtin",
        command: decision.command,
        commandUnavailableReason: decision.commandUnavailableReason,
        description: tool.definition.description,
        inputSchema: tool.definition.parameters,
      };
    }),
  };
}

export function catalogFromRegistry(
  registry: ToolRegistry,
  builtinAliasDecisions: ReadonlyMap<string, AliasDecision>,
): ToolCatalog {
  const tools: RegisteredTool[] = registry
    .getDefinitions()
    .map((definition) => registry.get(definition.name))
    .filter((tool): tool is RegisteredTool => tool !== undefined);
  return buildToolCatalog(tools, builtinAliasDecisions);
}

interface JsonSchemaNode {
  type?: string | string[];
  description?: string;
  enum?: unknown[];
  properties?: Record<string, JsonSchemaNode>;
  required?: string[];
  additionalProperties?: boolean | JsonSchemaNode;
  items?: JsonSchemaNode;
  anyOf?: JsonSchemaNode[];
  oneOf?: JsonSchemaNode[];
  allOf?: JsonSchemaNode[];
}

function schemaTypes(node: JsonSchemaNode): { types: string[]; nullable: boolean } {
  const rawTypes = Array.isArray(node.type) ? node.type : node.type ? [node.type] : [];
  return {
    types: rawTypes.filter((type) => type !== "null"),
    nullable: rawTypes.includes("null"),
  };
}

function isJsonDecodedProperty(node: JsonSchemaNode): boolean {
  // Compositional schemas are never plain scalar flag values.
  if (
    (Array.isArray(node.anyOf) && node.anyOf.length > 0) ||
    (Array.isArray(node.oneOf) && node.oneOf.length > 0) ||
    (Array.isArray(node.allOf) && node.allOf.length > 0)
  ) {
    return true;
  }

  const { types, nullable } = schemaTypes(node);
  if (nullable) return true;
  if (types.length === 0) {
    return Boolean(node.properties || node.additionalProperties || node.items);
  }
  if (types.length > 1) return true;
  const primary = types[0];
  return primary === "array" || primary === "object";
}

/** Shared adapter option names that must never be repeated on registry surfaces. */
export const SHARED_ADAPTER_OPTION_NAMES = Object.freeze(["input-json", "json"] as const);

/**
 * Reject repeated shared adapter options (`--input-json`, `--json`), including
 * separate-token and `--flag=value` spellings. Public error text uses kebab flags.
 */
export function assertNoDuplicateSharedAdapterOptions(argv: readonly string[]): void {
  const shared = new Set<string>(SHARED_ADAPTER_OPTION_NAMES);
  const seen = new Set<string>();

  for (const arg of argv) {
    if (arg === "--") break;
    let optionName: string | null = null;
    if (arg.startsWith("--") && arg.includes("=")) {
      optionName = arg.slice(2, arg.indexOf("="));
    } else if (arg.startsWith("--")) {
      optionName = arg.slice(2);
    }
    if (!optionName || !shared.has(optionName)) continue;
    if (seen.has(optionName)) {
      throw createCliCodedError(`Option --${optionName} cannot be repeated.`, "VALIDATION_ERROR");
    }
    seen.add(optionName);
  }
}

export function listTopLevelInputProperties(
  parameters: Record<string, unknown>,
): Array<{ name: string; schema: JsonSchemaNode; required: boolean }> {
  const node = parameters as JsonSchemaNode;
  const properties = node.properties ?? {};
  const required = new Set(node.required ?? []);
  return Object.entries(properties).map(([name, schema]) => ({
    name,
    schema,
    required: required.has(name),
  }));
}

export type PropertyFlagUnavailableReason =
  "reserved-option" | "invalid-alias" | "ambiguous-alias" | null;

/** One top-level schema property and its public direct-command flag decision. */
export interface PropertyFlagPlanEntry {
  /** Exact ToolRegistry/JSON Schema property name. */
  rawName: string;
  /** Public kebab-case flag without leading dashes, or null when omitted. */
  flag: string | null;
  flagUnavailableReason: PropertyFlagUnavailableReason;
  schema: JsonSchemaNode;
  required: boolean;
}

export interface ExposedPropertyFlag {
  rawName: string;
  flag: string;
  schema: JsonSchemaNode;
  required: boolean;
}

/**
 * Convert a public kebab-case flag to the camelCase key Commander stores on options.
 * Example: task-id → taskId, input-json → inputJson.
 */
export function kebabFlagToCommanderKey(flag: string): string {
  return flag.replace(/-([a-z0-9])/g, (_, char: string) => char.toUpperCase());
}

/**
 * Build the per-definition property-flag plan.
 * Uses the same camel/snake → kebab grammar as direct commands. Flags that are
 * invalid, reserved (help/version/json/input-json), or ambiguous within the
 * definition are omitted; those properties remain available via --input-json.
 */
export function buildPropertyFlagPlan(
  parameters: Record<string, unknown>,
): PropertyFlagPlanEntry[] {
  const properties = listTopLevelInputProperties(parameters);
  const reserved = new Set<string>(RESERVED_OPTION_NAMES);
  const decisions = new Map<
    string,
    { flag: string | null; flagUnavailableReason: PropertyFlagUnavailableReason }
  >();
  const aliasOwners = new Map<string, string[]>();

  for (const property of properties) {
    const alias = rawNameToDirectAlias(property.name);
    if (alias === null) {
      decisions.set(property.name, { flag: null, flagUnavailableReason: "invalid-alias" });
      continue;
    }
    if (reserved.has(alias)) {
      decisions.set(property.name, { flag: null, flagUnavailableReason: "reserved-option" });
      continue;
    }
    const owners = aliasOwners.get(alias) ?? [];
    owners.push(property.name);
    aliasOwners.set(alias, owners);
  }

  for (const [alias, owners] of aliasOwners) {
    if (owners.length === 1) {
      decisions.set(owners[0], { flag: alias, flagUnavailableReason: null });
      continue;
    }
    for (const owner of owners) {
      decisions.set(owner, { flag: null, flagUnavailableReason: "ambiguous-alias" });
    }
  }

  return properties.map((property) => {
    const decision = decisions.get(property.name) ?? {
      flag: null,
      flagUnavailableReason: "invalid-alias" as const,
    };
    return {
      rawName: property.name,
      flag: decision.flag,
      flagUnavailableReason: decision.flagUnavailableReason,
      schema: property.schema,
      required: property.required,
    };
  });
}

/** Property flags that Commander should register for a definition. */
export function listExposedPropertyFlags(
  parameters: Record<string, unknown>,
): ExposedPropertyFlag[] {
  return buildPropertyFlagPlan(parameters).flatMap((entry) =>
    entry.flag
      ? [
          {
            rawName: entry.rawName,
            flag: entry.flag,
            schema: entry.schema,
            required: entry.required,
          },
        ]
      : [],
  );
}

function parseJsonValue(raw: string, label: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw createCliCodedError(`Invalid JSON for ${label}.`, "VALIDATION_ERROR");
  }
}

function parseBooleanFlag(raw: string, publicFlag: string): boolean {
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw createCliCodedError(
    `Option --${publicFlag} must be the exact boolean value true or false.`,
    "VALIDATION_ERROR",
  );
}

function parseNumberFlag(raw: string, publicFlag: string, integer: boolean): number {
  if (raw.trim() === "") {
    throw createCliCodedError(
      `Option --${publicFlag} must be a finite number.`,
      "VALIDATION_ERROR",
    );
  }
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw createCliCodedError(
      `Option --${publicFlag} must be a finite number.`,
      "VALIDATION_ERROR",
    );
  }
  if (integer && !Number.isInteger(value)) {
    throw createCliCodedError(`Option --${publicFlag} must be an integer.`, "VALIDATION_ERROR");
  }
  // Reject scientific notation / partial parses that Number accepts unevenly by requiring full match.
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw.trim())) {
    throw createCliCodedError(
      `Option --${publicFlag} must be a finite number.`,
      "VALIDATION_ERROR",
    );
  }
  return value;
}

function valuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left === "number" && typeof right === "number") return left === right;
  return false;
}

/**
 * Parse one schema-derived CLI flag value.
 * `publicFlag` is the kebab-case option name used in help and error text.
 */
export function parseSchemaPropertyFlagValue(
  publicFlag: string,
  raw: string,
  schema: JsonSchemaNode,
): unknown {
  if (isJsonDecodedProperty(schema)) {
    return parseJsonValue(raw, `--${publicFlag}`);
  }

  const { types } = schemaTypes(schema);
  const primary = types[0] ?? "string";

  let parsed: unknown;
  if (primary === "boolean") {
    parsed = parseBooleanFlag(raw, publicFlag);
  } else if (primary === "integer") {
    parsed = parseNumberFlag(raw, publicFlag, true);
  } else if (primary === "number") {
    parsed = parseNumberFlag(raw, publicFlag, false);
  } else {
    parsed = raw;
  }

  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    const matched = schema.enum.some((candidate) => valuesEqual(candidate, parsed));
    if (!matched) {
      throw createCliCodedError(
        `Option --${publicFlag} must be one of: ${schema.enum.map(String).join(", ")}.`,
        "VALIDATION_ERROR",
      );
    }
  }

  return parsed;
}

export function parseInputJsonOption(raw: string | undefined): Record<string, unknown> {
  if (raw === undefined) return {};
  const parsed = parseJsonValue(raw, "--input-json");
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw createCliCodedError("--input-json must be a JSON object.", "VALIDATION_ERROR");
  }
  return parsed as Record<string, unknown>;
}

/**
 * Merge schema-derived flags with --input-json.
 * Duplicate detection uses public kebab flag spellings (including --flag=value).
 * Overlap detection with --input-json uses exact raw schema property names.
 * Returned object keys are always raw ToolRegistry property names.
 */
export function mergeToolCommandInput(options: {
  argv: readonly string[];
  inputJsonRaw: string | undefined;
  /** Parsed flag values keyed by exact raw schema property name. */
  flagValuesByRawName: Record<string, unknown>;
  /** Exposed public flags for this definition. */
  exposedFlags: ReadonlyArray<Pick<ExposedPropertyFlag, "rawName" | "flag">>;
}): Record<string, unknown> {
  assertNoDuplicateSharedAdapterOptions(options.argv);

  const flagByKebab = new Map(options.exposedFlags.map((entry) => [entry.flag, entry]));
  const seenFlags = new Set<string>();

  for (const arg of options.argv) {
    if (arg === "--") break;
    let optionName: string | null = null;
    if (arg.startsWith("--") && arg.includes("=")) {
      optionName = arg.slice(2, arg.indexOf("="));
    } else if (arg.startsWith("--")) {
      optionName = arg.slice(2);
    }
    if (!optionName || !flagByKebab.has(optionName)) continue;
    if (seenFlags.has(optionName)) {
      throw createCliCodedError(`Option --${optionName} cannot be repeated.`, "VALIDATION_ERROR");
    }
    seenFlags.add(optionName);
  }

  const fromJson = parseInputJsonOption(options.inputJsonRaw);
  const fromFlags: Record<string, unknown> = {};

  for (const entry of options.exposedFlags) {
    const value = options.flagValuesByRawName[entry.rawName];
    if (value === undefined) continue;
    fromFlags[entry.rawName] = value;
  }

  for (const entry of options.exposedFlags) {
    if (!Object.hasOwn(fromFlags, entry.rawName)) continue;
    if (Object.hasOwn(fromJson, entry.rawName)) {
      throw createCliCodedError(
        `Option --${entry.flag} cannot be supplied together with --input-json.`,
        "VALIDATION_ERROR",
      );
    }
  }

  return { ...fromJson, ...fromFlags };
}

/** Parse and reserialize exactly one JSON value from a tool executor string. */
export function parseAndReserializeToolOutput(output: string): string {
  const trimmed = output.trim();
  if (!trimmed) {
    throw createCliCodedError("Tool output was empty.", "TOOL_OUTPUT_INVALID");
  }

  // JSON.parse accepts exactly one value plus optional surrounding whitespace.
  // Concatenated documents and non-JSON text both fail closed here.
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw createCliCodedError(
      "Tool output was not valid JSON or contained multiple JSON values.",
      "TOOL_OUTPUT_INVALID",
    );
  }

  return `${JSON.stringify(parsed)}\n`;
}

export function mapToolExecutionError(error: unknown): CliCodedError {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") {
      return createCliCodedError(error instanceof Error ? error.message : "Command failed.", code);
    }
  }

  if (error instanceof Error) {
    if (error.message.startsWith("Unknown tool:")) {
      return createCliCodedError(error.message, "TOOL_NOT_FOUND");
    }
    if (error.message.startsWith("Invalid arguments for tool ")) {
      return createCliCodedError(error.message, "VALIDATION_ERROR");
    }
    return createCliCodedError(error.message, "CLI_ERROR");
  }

  return createCliCodedError("Command failed.", "CLI_ERROR");
}

export function isHelpOrVersionArgv(argv: readonly string[]): boolean {
  return argv.some(
    (argument) =>
      argument === "--help" || argument === "-h" || argument === "--version" || argument === "-V",
  );
}

const VALUELESS_CLI_FLAGS = new Set([
  "--json",
  "--today",
  "--dry-run",
  "--verify",
  "--help",
  "-h",
  "--version",
  "-V",
]);

/** Return argv starting at the first command/positional token. */
export function stripLeadingCliOptions(argv: readonly string[]): string[] {
  let index = 0;
  while (index < argv.length) {
    const argument = argv[index];
    if (argument === "--") return argv.slice(index + 1);
    if (!argument.startsWith("-")) break;
    if (argument.includes("=") || VALUELESS_CLI_FLAGS.has(argument)) {
      index += 1;
      continue;
    }
    // Flag with a separate value token.
    index += argument.startsWith("--") || argument.length === 2 ? 2 : 1;
  }
  return argv.slice(index);
}

/**
 * True for registry-backed surfaces that must emit JSON and redirect console to stderr.
 * Help/version paths return false so they stay ordinary human text.
 */
export function isRegistrySurfaceArgv(
  argv: readonly string[],
  directCommands: ReadonlySet<string>,
): boolean {
  if (isHelpOrVersionArgv(argv)) return false;

  const positional = stripLeadingCliOptions(argv);
  const command = positional[0];
  if (!command) return false;

  if (command === "tools") return true;

  if (command === "tool") {
    return stripLeadingCliOptions(positional.slice(1))[0] === "call";
  }

  return directCommands.has(command);
}

export function redirectConsoleToStderr(): () => void {
  const originalLog = console.log;
  const originalDebug = console.debug;
  const originalInfo = console.info;
  const originalWarn = console.warn;

  const write = (...args: unknown[]) => {
    const line = args.map((value) => (typeof value === "string" ? value : String(value))).join(" ");
    process.stderr.write(`${line}\n`);
  };

  console.log = write;
  console.debug = write;
  console.info = write;
  console.warn = write;

  return () => {
    console.log = originalLog;
    console.debug = originalDebug;
    console.info = originalInfo;
    console.warn = originalWarn;
  };
}
