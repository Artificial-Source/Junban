#!/usr/bin/env node
import { Command, CommanderError } from "commander";
import { bootstrap, type AppServices } from "../bootstrap.js";
import { APP_VERSION } from "../config/defaults.js";
import { NotFoundError } from "../core/errors.js";
import {
  cleanupToolRuntime,
  createStaticToolCommandPlan,
  prepareToolRuntime,
  registerRegistryCommandsWithRuntime,
  type ToolExecutionMode,
  type ToolRuntimeHandle,
} from "./tool-commands.js";
import {
  createCliCodedError,
  isRegistrySurfaceArgv,
  redirectConsoleToStderr,
  type CliCodedError,
} from "./tool-adapter.js";

const invocationArgv = process.argv.slice(2);
const staticToolPlan = createStaticToolCommandPlan();

const restoreConsole = isRegistrySurfaceArgv(invocationArgv, staticToolPlan.directCommands)
  ? redirectConsoleToStderr()
  : null;

const program = new Command();
program.exitOverride((error) => {
  if (error.code === "commander.helpDisplayed" || error.code === "commander.version") {
    restoreConsole?.();
    process.exit(error.exitCode);
  }
  throw error;
});

let services: AppServices | null = null;
let toolRuntime: ToolRuntimeHandle | null = null;
let toolRuntimeClosed = false;

function getServices(): AppServices {
  services ??= bootstrap();
  return services;
}

function closeServices(): void {
  if (services) {
    services.closeStorage();
    services = null;
  }
}

async function closeToolRuntime(): Promise<void> {
  if (!toolRuntime || toolRuntimeClosed) return;
  toolRuntimeClosed = true;
  const handle = toolRuntime;
  toolRuntime = null;
  // Ownership of storage close moves to cleanupToolRuntime.
  services = null;
  await cleanupToolRuntime(handle);
}

/**
 * Run registry-backed work: prepare runtime, buffer success JSON, clean up,
 * then emit exactly one stdout document only if cleanup succeeds.
 */
async function runRegistry(
  mode: ToolExecutionMode,
  work: (handle: ToolRuntimeHandle) => Promise<string>,
): Promise<void> {
  let buffered: string | null = null;
  try {
    toolRuntime = await prepareToolRuntime(getServices, mode);
    toolRuntimeClosed = false;
    buffered = await work(toolRuntime);
  } catch (error) {
    try {
      await closeToolRuntime();
    } catch (cleanupError) {
      throw mapCleanupError(cleanupError, error);
    }
    throw error;
  }

  try {
    await closeToolRuntime();
  } catch (cleanupError) {
    throw mapCleanupError(cleanupError);
  }

  if (buffered !== null) {
    process.stdout.write(buffered.endsWith("\n") ? buffered : `${buffered}\n`);
  }
}

function mapCleanupError(cleanupError: unknown, primaryError?: unknown): CliCodedError {
  void primaryError;
  const message =
    cleanupError instanceof Error
      ? `CLI cleanup failed: ${cleanupError.message}`
      : "CLI cleanup failed.";
  return createCliCodedError(message, "CLI_ERROR");
}

program
  .name("junban")
  .description("ASF Junban — Task management from the terminal")
  .version(APP_VERSION);

program
  .command("add <description>")
  .description("Add a new task (supports natural language)")
  .option("--json", "Output as JSON")
  .action(async (description: string, options) => {
    const { addTask } = await import("./commands/add.js");
    await addTask(description, getServices(), options);
  });

program
  .command("list")
  .description("List tasks")
  .option("--today", "Show only today's tasks")
  .option("--project <name>", "Filter by project")
  .option("--tag <name>", "Filter by tag")
  .option("--search <query>", "Search tasks")
  .option("--json", "Output as JSON")
  .action(async (options) => {
    const { listTasks } = await import("./commands/list.js");
    await listTasks(options, getServices());
  });

program
  .command("done <id>")
  .allowUnknownOption()
  .description("Mark a task as completed")
  .option("--json", "Output as JSON")
  .action(async (id: string, options) => {
    const { doneTask } = await import("./commands/done.js");
    await doneTask(id, getServices(), options);
  });

program
  .command("edit <id>")
  .allowUnknownOption()
  .description("Edit a task")
  .option("--title <title>", "New title")
  .option("--priority <p>", "New priority (1-4)")
  .option("--due <date>", "New due date")
  .option("--description <desc>", "New description")
  .option("--json", "Output as JSON")
  .action(async (id: string, options) => {
    const { editTask } = await import("./commands/edit.js");
    await editTask(id, options, getServices());
  });

program
  .command("delete <id>")
  .allowUnknownOption()
  .description("Delete a task")
  .option("--json", "Output as JSON")
  .action(async (id: string, options) => {
    const { deleteTask } = await import("./commands/delete.js");
    await deleteTask(id, getServices(), options);
  });

const storage = program.command("storage").description("Inspect or migrate storage backends");

storage
  .command("status")
  .description("Report current size, Markdown ceiling, and verified migration command")
  .option("--json", "Output as JSON")
  .action(async (options) => {
    const { reportPendingMigrationStorageStatus, reportStorageStatus } =
      await import("./commands/storage.js");
    if (!reportPendingMigrationStorageStatus(options)) reportStorageStatus(getServices(), options);
  });

storage
  .command("migrate")
  .description("Migrate Markdown to new SQLite or verify a retained published migration")
  .option("--source <vault>", "Explicit source Markdown vault (always read-only)")
  .option("--destination <path>", "Explicit absent/new destination SQLite path")
  .option("--profile <profile>", "Explicit destination profile: daily or dev")
  .option("--dry-run", "Read, inventory, checksum, and validate without creating a destination")
  .option("--verify", "Validate retained publication state and retry destination-directory fsync")
  .option("--json", "Output a machine-readable validation report")
  .action(async (options) => {
    const { migrateStorage } = await import("./commands/storage.js");
    migrateStorage(options);
  });

const recovery = program
  .command("recovery")
  .description("List or explicitly restore retained SQLite migration snapshots");

recovery
  .command("list")
  .description("List retained migration snapshots without opening the database")
  .option("--db <path>", "Database path (defaults to DB_PATH)")
  .option("--json", "Output as JSON")
  .action(async (options) => {
    const { listRecoveryBackups } = await import("./commands/recovery.js");
    listRecoveryBackups(options);
  });

recovery
  .command("restore <backup>")
  .description("Explicitly restore a selected migration snapshot")
  .option("--db <path>", "Database path (defaults to DB_PATH)")
  .option("--json", "Output as JSON")
  .action(async (backup: string, options) => {
    const { restoreRecoveryBackup } = await import("./commands/recovery.js");
    restoreRecoveryBackup(backup, options);
  });

registerRegistryCommandsWithRuntime({
  program,
  plan: staticToolPlan,
  runRegistry,
  getArgv: () => invocationArgv,
});

function isJsonInvocation(argv = invocationArgv): boolean {
  if (argv.includes("--help") || argv.includes("-h")) return false;
  if (argv.includes("--version") || argv.includes("-V")) return false;

  if (isRegistrySurfaceArgv(argv, staticToolPlan.directCommands)) return true;

  if (!argv.includes("--json")) return false;

  const [command, subcommand] = argv;
  if (["add", "list", "done", "edit", "delete"].includes(command)) return true;
  if (command === "storage") return ["status", "migrate"].includes(subcommand);
  if (command === "recovery") return ["list", "restore"].includes(subcommand);
  return false;
}

function cliErrorBody(error: unknown): { error: string; code: string } {
  if (error instanceof NotFoundError) {
    const entity = error.message.match(/^(.+) not found:/)?.[1] ?? "Resource";
    return { error: `${entity} not found.`, code: error.code };
  }
  if (error instanceof CommanderError) {
    return { error: error.message, code: "VALIDATION_ERROR" };
  }
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") {
      return {
        error: error instanceof Error ? error.message : "Command failed.",
        code,
      };
    }
  }
  return {
    error: error instanceof Error ? error.message : "Command failed.",
    code: "CLI_ERROR",
  };
}

try {
  await program.parseAsync();
} catch (error) {
  if (isJsonInvocation()) {
    process.stdout.write(`${JSON.stringify(cliErrorBody(error))}\n`);
  } else if (!(error instanceof CommanderError)) {
    console.error(cliErrorBody(error).error);
  }
  process.exitCode = 1;
} finally {
  try {
    if (toolRuntime && !toolRuntimeClosed) {
      await closeToolRuntime();
    } else {
      closeServices();
    }
  } catch (cleanupError) {
    if (process.exitCode) {
      // Prefer the original failure; still surface cleanup on stderr diagnostics.
      process.stderr.write(`${cliErrorBody(mapCleanupError(cleanupError)).error}\n`);
    } else if (isJsonInvocation()) {
      process.stdout.write(`${JSON.stringify(cliErrorBody(mapCleanupError(cleanupError)))}\n`);
      process.exitCode = 1;
    } else {
      console.error(cliErrorBody(mapCleanupError(cleanupError)).error);
      process.exitCode = 1;
    }
  } finally {
    restoreConsole?.();
  }
}
