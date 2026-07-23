import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type Database from "better-sqlite3";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createLogger } from "../utils/logger.js";
import { recordDiagnostic } from "../utils/diagnostics.js";
import {
  createNodeMigrationBackup,
  getNodeMigrationBackupDirectory,
  listNodeMigrationBackups,
  nodeMigrationRollbackCommand,
  restoreNodeMigrationBackup,
  withNodeRestoreLock,
} from "./migration-backup.js";

const logger = createLogger("migrate");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultMigrationsFolder = path.resolve(__dirname, "migrations");

type MigrationDatabase = BetterSQLite3Database<Record<string, unknown>> & {
  $client?: Database.Database;
};

export interface RunMigrationOptions {
  databasePath?: string;
  migrationsFolder?: string;
  createBackup?: (sqlite: Database.Database, dbPath: string) => string;
  applyMigrations?: (
    db: BetterSQLite3Database<Record<string, unknown>>,
    migrationsFolder: string,
  ) => void;
}

export interface RunMigrationResult {
  backupPath: string | null;
}

function getForeignKeyViolations(db: BetterSQLite3Database<Record<string, unknown>>): unknown[] {
  return db.all(sql`PRAGMA foreign_key_check`) as unknown[];
}

function assertNodeSqliteIntegrity(db: BetterSQLite3Database<Record<string, unknown>>): void {
  const rows = db.all(sql`PRAGMA integrity_check`) as Array<Record<string, unknown>>;
  const value = rows[0] ? Object.values(rows[0])[0] : undefined;
  if (value !== "ok") {
    throw new Error(`Database failed integrity_check (${String(value ?? "no result")})`);
  }
}

function hasApplicationTables(db: BetterSQLite3Database<Record<string, unknown>>): boolean {
  const rows = db.all(
    sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != '__drizzle_migrations' LIMIT 1`,
  ) as unknown[];
  return rows.length > 0;
}

function hasPendingNodeMigrations(
  db: BetterSQLite3Database<Record<string, unknown>>,
  migrationsFolder: string,
): boolean {
  const migrations = readMigrationFiles({ migrationsFolder });
  if (migrations.length === 0) return false;
  const journalExists = db.all(
    sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations' LIMIT 1`,
  ) as unknown[];
  if (journalExists.length === 0) return true;
  const rows = db.all(
    sql`SELECT created_at FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1`,
  ) as Array<{ created_at: number | string | null }>;
  const latestApplied = Number(rows[0]?.created_at ?? -1);
  return migrations.some((migration) => migration.folderMillis > latestApplied);
}

function migrationFailure(
  error: unknown,
  dbPath: string | undefined,
  backupPath: string | null,
): Error {
  const detail = error instanceof Error ? error.message : String(error);
  const rollback = dbPath && backupPath ? nodeMigrationRollbackCommand(dbPath, backupPath) : null;
  recordDiagnostic(
    "migration",
    "SQLite migration failed; existing data was not intentionally replaced",
    { error: detail, backupPath, rollbackCommand: rollback },
    "error",
  );
  return new Error(
    `SQLite migration failed: ${detail}.${rollback ? ` A pre-migration backup is retained at "${backupPath}". Stop all Junban processes, then restore with: ${rollback}` : " No migration backup was created."}`,
    { cause: error },
  );
}

function runMigrationsWithRestoreLock(
  db: BetterSQLite3Database<Record<string, unknown>>,
  options: RunMigrationOptions,
): RunMigrationResult {
  logger.info("Running database migrations");
  assertNodeSqliteIntegrity(db);
  const existingFkViolations = getForeignKeyViolations(db);
  if (existingFkViolations.length > 0) {
    throw migrationFailure(
      new Error(
        `Database migration blocked before applying migrations: ${existingFkViolations.length} foreign key violation(s)`,
      ),
      options.databasePath,
      null,
    );
  }

  const migrationsFolder = options.migrationsFolder ?? defaultMigrationsFolder;
  let backupPath: string | null = null;
  if (
    options.databasePath &&
    options.databasePath !== ":memory:" &&
    hasApplicationTables(db) &&
    hasPendingNodeMigrations(db, migrationsFolder)
  ) {
    const sqlite = (db as MigrationDatabase).$client;
    if (!sqlite) {
      throw migrationFailure(
        new Error("The native SQLite client is unavailable for pre-migration backup"),
        options.databasePath,
        null,
      );
    }
    try {
      backupPath = (options.createBackup ?? createNodeMigrationBackup)(
        sqlite,
        options.databasePath,
      );
      logger.info("Pre-migration SQLite backup created", { backupPath });
    } catch (error) {
      throw migrationFailure(
        new Error(
          `Pre-migration backup failure; migrations were not started: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        ),
        options.databasePath,
        null,
      );
    }
  }

  db.run(sql`PRAGMA foreign_keys=OFF`);
  try {
    (
      options.applyMigrations ??
      ((database, migrationsFolder) => {
        migrate(database, { migrationsFolder });
      })
    )(db, migrationsFolder);
  } catch (error) {
    throw migrationFailure(error, options.databasePath, backupPath);
  } finally {
    db.run(sql`PRAGMA foreign_keys=ON`);
  }

  try {
    assertNodeSqliteIntegrity(db);
    const fkViolations = getForeignKeyViolations(db);
    if (fkViolations.length > 0) {
      throw new Error(
        `Database migration completed with ${fkViolations.length} foreign key violation(s)`,
      );
    }
  } catch (error) {
    throw migrationFailure(error, options.databasePath, backupPath);
  }

  logger.info("Migrations applied successfully", { backupPath });
  return { backupPath };
}

export function runMigrations(
  db: BetterSQLite3Database<Record<string, unknown>>,
  options: RunMigrationOptions = {},
): RunMigrationResult {
  const dbPath = options.databasePath;
  if (!dbPath || dbPath === ":memory:") return runMigrationsWithRestoreLock(db, options);
  return withNodeRestoreLock(dbPath, "migration", () => runMigrationsWithRestoreLock(db, options));
}

function argumentValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

export function isStandaloneMigrationEntrypoint(
  moduleUrl = import.meta.url,
  argvEntry = process.argv[1],
): boolean {
  if (!argvEntry || !/^migrate\.(?:[cm]?js|ts)$/.test(path.basename(fileURLToPath(moduleUrl)))) {
    return false;
  }
  return moduleUrl === pathToFileURL(path.resolve(argvEntry)).href;
}

// Standalone execution: pnpm db:migrate. The basename guard prevents a
// bundled server entry from inheriting this module's import.meta main check.
if (isStandaloneMigrationEntrypoint()) {
  const { loadEnv } = await import("../config/env.js");
  const args = process.argv.slice(2);
  const env = loadEnv();
  const dbPath = argumentValue(args, "--db") ?? env.DB_PATH;
  const restorePath = argumentValue(args, "--restore");

  if (restorePath) {
    restoreNodeMigrationBackup(dbPath, restorePath);
    logger.info("SQLite migration backup restored", { dbPath, backupPath: restorePath });
  } else if (args.includes("--list-backups")) {
    const backups = listNodeMigrationBackups(dbPath);
    logger.info("SQLite migration backups", {
      directory: getNodeMigrationBackupDirectory(dbPath),
      backups,
    });
  } else {
    const { getDb } = await import("./client.js");
    withNodeRestoreLock(dbPath, "startup", () => {
      const db = getDb(dbPath);
      runMigrations(db, { databasePath: dbPath });
    });
  }
}
