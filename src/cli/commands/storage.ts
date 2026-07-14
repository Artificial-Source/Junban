import path from "node:path";
import type { AppServices } from "../../bootstrap.js";
import { loadEnv } from "../../config/env.js";
import {
  isMarkdownCapacityStorage,
  MARKDOWN_CAPACITY_MIGRATION_COMMAND,
  MARKDOWN_CAPACITY_MIGRATION_PROCEDURE,
} from "../../storage/markdown/capacity.js";
import {
  getMarkdownMigrationDurabilityStatus,
  migrateMarkdownToSqlite,
  verifyPublishedMarkdownMigration,
  type MarkdownMigrationDurabilityStatus,
  type MarkdownToSqliteMigrationReport,
} from "../../storage/markdown-to-sqlite-migration.js";

export interface StorageStatusOptions {
  json?: boolean;
}

export interface StorageStatusReport {
  mode: "markdown" | "sqlite";
  path: string;
  currentCount: number;
  ceiling: number | null;
  uncapped: boolean;
  overLimit: boolean;
  recognizedTaskFiles?: number;
  remainingFiles?: number;
  migration?: {
    command: typeof MARKDOWN_CAPACITY_MIGRATION_COMMAND;
    procedure: readonly string[];
  };
  migrationDurability?: MarkdownMigrationDurabilityStatus;
}

export function getStorageStatusReport(services: AppServices): StorageStatusReport {
  const configuredPath =
    services.env.STORAGE_MODE === "markdown" ? services.env.MARKDOWN_PATH : services.env.DB_PATH;
  if (isMarkdownCapacityStorage(services.storage)) {
    const capacity = services.storage.getCapacityInfo();
    return {
      mode: "markdown",
      path: path.resolve(configuredPath),
      currentCount: capacity.recognizedFiles,
      ceiling: capacity.ceiling,
      uncapped: false,
      overLimit: capacity.overLimit,
      recognizedTaskFiles: capacity.recognizedTaskFiles,
      remainingFiles: capacity.remainingFiles,
      migration: {
        command: MARKDOWN_CAPACITY_MIGRATION_COMMAND,
        procedure: MARKDOWN_CAPACITY_MIGRATION_PROCEDURE,
      },
    };
  }

  const sqlitePath = configuredPath === ":memory:" ? configuredPath : path.resolve(configuredPath);
  return {
    mode: "sqlite",
    path: sqlitePath,
    currentCount: services.storage.listTasks().length,
    ceiling: null,
    uncapped: true,
    overLimit: false,
    ...(sqlitePath === ":memory:"
      ? {}
      : { migrationDurability: getMarkdownMigrationDurabilityStatus(sqlitePath) }),
  };
}

function printStorageStatusReport(
  report: StorageStatusReport,
  options: StorageStatusOptions = {},
): void {
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`Storage mode: ${report.mode}`);
  console.log(`Storage path: ${report.path}`);
  if (report.uncapped) {
    console.log(`Current tasks: ${report.currentCount.toLocaleString("en-US")}`);
    console.log("Ceiling: uncapped (SQLite)");
    if (report.migrationDurability) {
      console.log(
        `Migration durability: pending (validated inventory=${report.migrationDurability.inventoryMatch ? "match" : "mismatch"}, checksum=${report.migrationDurability.checksumMatch ? "match" : "mismatch"})`,
      );
      console.log(`Retry safely: ${report.migrationDurability.retryCommand}`);
    }
    return;
  }

  console.log(`User-recognized Junban files: ${report.currentCount.toLocaleString("en-US")}`);
  console.log(`Recognized task files: ${report.recognizedTaskFiles!.toLocaleString("en-US")}`);
  console.log(`Supported ceiling: ${report.ceiling!.toLocaleString("en-US")}`);
  console.log(
    `Status: ${report.overLimit ? "over limit — recognized-file growth blocked; cleanup writes allowed" : "supported"}`,
  );
  console.log(
    `Remaining recognized-file capacity: ${report.remainingFiles!.toLocaleString("en-US")}`,
  );
  console.log("");
  console.log("Verified full-record Markdown to SQLite migration:");
  report.migration!.procedure.forEach((step, index) => console.log(`${index + 1}. ${step}`));
}

export function reportStorageStatus(
  services: AppServices,
  options: StorageStatusOptions = {},
): void {
  printStorageStatusReport(getStorageStatusReport(services), options);
}

/** Report retained publication state before normal SQLite bootstrap can create WAL/SHM. */
export function reportPendingMigrationStorageStatus(options: StorageStatusOptions = {}): boolean {
  const env = loadEnv(process.env);
  if (env.STORAGE_MODE !== "sqlite" || env.DB_PATH === ":memory:") return false;
  const sqlitePath = path.resolve(env.DB_PATH);
  const migrationDurability = getMarkdownMigrationDurabilityStatus(sqlitePath);
  if (!migrationDurability) return false;
  printStorageStatusReport(
    {
      mode: "sqlite",
      path: sqlitePath,
      currentCount: migrationDurability.inventory.tasks,
      ceiling: null,
      uncapped: true,
      overLimit: false,
      migrationDurability,
    },
    options,
  );
  return true;
}

export interface StorageMigrateOptions {
  source?: string;
  destination?: string;
  profile?: "daily" | "dev";
  dryRun?: boolean;
  verify?: boolean;
  json?: boolean;
}

export function resolveMigrationDestination(options: StorageMigrateOptions): string {
  if (options.destination && options.profile) {
    throw new Error("Choose either --destination or --profile, not both");
  }
  if (options.destination) return options.destination;
  if (!options.profile) {
    throw new Error(
      "Specify an explicit destination with --destination <path> or --profile <daily|dev>",
    );
  }
  if (options.profile !== "daily" && options.profile !== "dev") {
    throw new Error("Migration profile must be either daily or dev");
  }
  return loadEnv({
    ...process.env,
    JUNBAN_PROFILE: options.profile,
    DB_PATH: undefined,
  }).DB_PATH;
}

function reportHumanMigration(report: MarkdownToSqliteMigrationReport): void {
  console.log(
    report.dryRun
      ? "Markdown migration dry run passed."
      : report.verificationRetry
        ? "Markdown migration publication verified; durability is confirmed."
        : "Markdown migration completed with confirmed durability.",
  );
  console.log(`Source (read-only): ${report.source.path}`);
  console.log(`Destination: ${report.destination.path}`);
  console.log(
    `User-recognized Markdown files: ${report.source.recognizedFiles.toLocaleString("en-US")}${
      report.source.overMarkdownCeiling
        ? " (over ordinary mutation ceiling; migration remained uncapped)"
        : ""
    }`,
  );
  console.log("Record inventory (source / destination):");
  for (const category of Object.keys(report.source.inventory) as Array<
    keyof typeof report.source.inventory
  >) {
    console.log(
      `  ${category}: ${report.source.inventory[category].toLocaleString("en-US")} / ${report.destination.inventory[
        category
      ].toLocaleString("en-US")}`,
    );
  }
  console.log(`SHA-256 source:      ${report.source.checksum}`);
  console.log(`SHA-256 destination: ${report.destination.checksum}`);
  console.log(
    `Validation: inventory=${report.validation.inventoryMatch ? "match" : "mismatch"}, checksum=${
      report.validation.checksumMatch ? "match" : "mismatch"
    }, source=${report.validation.sourceStable ? "stable" : "changed"}, SQLite=${
      report.validation.sqliteIntegrity
    }, foreign-keys=${report.validation.foreignKeyViolations}, directory-sync=${report.validation.directorySync}`,
  );
  if (report.synthesized.chatMessageIds > 0) {
    console.log(
      `Synthesized ${report.synthesized.chatMessageIds} SQLite message ID(s) for Markdown messages that had no persisted numeric ID.`,
    );
  }
  if (report.synthesized.pluginPermissionTimestamps > 0) {
    console.log(
      `Synthesized ${report.synthesized.pluginPermissionTimestamps} SQLite permission timestamp(s); Markdown stores permission values without timestamps.`,
    );
  }
  if (report.emptyChatSessionsNotRepresentable > 0) {
    console.log(
      `Not representable: ${report.emptyChatSessionsNotRepresentable} empty chat session file(s) (SQLite derives sessions from messages).`,
    );
  }
  console.log("Intentionally not migrated (not domain records):");
  for (const omission of report.intentionallyNotMigrated) console.log(`  - ${omission}`);
  if (report.dryRun) console.log("No destination file was created.");
}

/** Dedicated full-fidelity Markdown migration; intentionally does not bootstrap active storage. */
export function migrateStorage(options: StorageMigrateOptions): MarkdownToSqliteMigrationReport {
  const destination = resolveMigrationDestination(options);
  let report: MarkdownToSqliteMigrationReport;
  if (options.verify) {
    if (options.dryRun) throw new Error("--verify cannot be combined with --dry-run");
    report = verifyPublishedMarkdownMigration(destination);
  } else {
    if (!options.source?.trim()) {
      throw new Error("Markdown migration requires --source <vault> unless --verify is used");
    }
    report = migrateMarkdownToSqlite({
      source: options.source,
      destination,
      dryRun: options.dryRun,
      sourcePrivateFiles: loadEnv(process.env).JUNBAN_MARKDOWN_PRIVATE,
    });
  }
  if (options.json) console.log(JSON.stringify(report, null, 2));
  else reportHumanMigration(report);
  return report;
}
