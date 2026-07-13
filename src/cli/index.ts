#!/usr/bin/env node
import { Command } from "commander";
import { bootstrap, type AppServices } from "../bootstrap.js";
import { APP_VERSION } from "../config/defaults.js";

const program = new Command();
let services: AppServices | null = null;

function getServices(): AppServices {
  services ??= bootstrap();
  return services;
}

function closeServices(): void {
  if (services) services.closeStorage();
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
  .description("Mark a task as completed")
  .option("--json", "Output as JSON")
  .action(async (id: string, options) => {
    const { doneTask } = await import("./commands/done.js");
    await doneTask(id, getServices(), options);
  });

program
  .command("edit <id>")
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

try {
  await program.parseAsync();
} finally {
  closeServices();
}
