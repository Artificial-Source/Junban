import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type Database from "better-sqlite3";
import fs from "node:fs";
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
const DRIZZLE_MIGRATION_JOURNAL = "__drizzle_migrations";
const WEB_MIGRATION_JOURNAL = "__junban_web_migrations";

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
  /** Test-only failure boundary inside the transactional web-journal handoff. */
  beforeWebJournalHandoffEntry?: (migrationId: string, index: number) => void;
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

interface CanonicalMigration {
  id: string;
  hash: string;
  folderMillis: number;
}

interface WebJournalHandoff {
  migrations: CanonicalMigration[];
}

function tableExists(
  db: BetterSQLite3Database<Record<string, unknown>>,
  tableName: string,
): boolean {
  const rows = db.all(
    sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ${tableName} LIMIT 1`,
  ) as unknown[];
  return rows.length > 0;
}

function hasApplicationTables(db: BetterSQLite3Database<Record<string, unknown>>): boolean {
  const rows = db.all(
    sql`SELECT name FROM sqlite_master
        WHERE type = 'table'
          AND name NOT LIKE 'sqlite_%'
          AND name NOT IN (${DRIZZLE_MIGRATION_JOURNAL}, ${WEB_MIGRATION_JOURNAL})
        LIMIT 1`,
  ) as unknown[];
  return rows.length > 0;
}

function readCanonicalMigrations(migrationsFolder: string): CanonicalMigration[] {
  const migrations = readMigrationFiles({ migrationsFolder });
  const journalPath = path.join(migrationsFolder, "meta", "_journal.json");
  const parsed = JSON.parse(fs.readFileSync(journalPath, "utf8")) as unknown;
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !Array.isArray((parsed as { entries?: unknown }).entries)
  ) {
    throw new Error(`Migration metadata journal "${journalPath}" is malformed`);
  }

  const entries = (parsed as { entries: unknown[] }).entries;
  if (entries.length !== migrations.length) {
    throw new Error(`Migration metadata journal "${journalPath}" does not match its SQL files`);
  }

  const ids = new Set<string>();
  return entries.map((value, index) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`Migration metadata journal entry ${index} is malformed`);
    }
    const entry = value as Record<string, unknown>;
    const migration = migrations[index];
    if (
      entry.idx !== index ||
      typeof entry.tag !== "string" ||
      !entry.tag ||
      !Number.isSafeInteger(entry.when) ||
      typeof entry.breakpoints !== "boolean" ||
      !migration ||
      migration.folderMillis !== entry.when ||
      ids.has(entry.tag)
    ) {
      throw new Error(`Migration metadata journal entry ${index} is malformed or out of order`);
    }
    ids.add(entry.tag);
    return {
      id: entry.tag,
      hash: migration.hash,
      folderMillis: migration.folderMillis,
    };
  });
}

function legacyJournalError(detail: string): Error {
  return new Error(
    `Legacy sql.js migration journal handoff blocked: ${detail}. Preserve the published server-owned database and retained pre-cutover backup; use Junban desktop recovery or restore a validated migration backup before retrying`,
  );
}

function validateWebJournalHandoff(
  db: BetterSQLite3Database<Record<string, unknown>>,
  canonical: CanonicalMigration[],
): WebJournalHandoff {
  const columns = db.all(sql.raw(`PRAGMA table_info("${WEB_MIGRATION_JOURNAL}")`)) as Array<{
    name?: unknown;
    type?: unknown;
    notnull?: unknown;
    pk?: unknown;
  }>;
  const idColumn = columns.find((column) => column.name === "id");
  const appliedAtColumn = columns.find((column) => column.name === "applied_at");
  if (
    columns.length !== 2 ||
    String(idColumn?.type).toLowerCase() !== "text" ||
    Number(idColumn?.notnull) !== 1 ||
    Number(idColumn?.pk) !== 1 ||
    String(appliedAtColumn?.type).toLowerCase() !== "text" ||
    Number(appliedAtColumn?.notnull) !== 1 ||
    Number(appliedAtColumn?.pk) !== 0
  ) {
    throw legacyJournalError(`${WEB_MIGRATION_JOURNAL} has an unexpected schema`);
  }

  let rows: Array<{ id: unknown; applied_at: unknown }>;
  try {
    rows = db.all(
      sql.raw(`SELECT id, applied_at FROM "${WEB_MIGRATION_JOURNAL}" ORDER BY rowid`),
    ) as Array<{ id: unknown; applied_at: unknown }>;
  } catch (error) {
    throw legacyJournalError(
      `${WEB_MIGRATION_JOURNAL} cannot be read in original application order (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  if (rows.length === 0) {
    throw legacyJournalError(`${WEB_MIGRATION_JOURNAL} contains no applied migration IDs`);
  }

  const knownIds = new Set(canonical.map(({ id }) => id));
  const seen = new Set<string>();
  for (const [index, row] of rows.entries()) {
    if (
      typeof row.id !== "string" ||
      typeof row.applied_at !== "string" ||
      !Number.isFinite(Date.parse(row.applied_at))
    ) {
      throw legacyJournalError(`${WEB_MIGRATION_JOURNAL} row ${index + 1} is malformed`);
    }
    if (!knownIds.has(row.id)) {
      throw legacyJournalError(
        `${WEB_MIGRATION_JOURNAL} contains unknown migration ID "${row.id}"`,
      );
    }
    if (seen.has(row.id)) {
      throw legacyJournalError(
        `${WEB_MIGRATION_JOURNAL} contains duplicate migration ID "${row.id}"`,
      );
    }
    seen.add(row.id);
    const expected = canonical[index]?.id;
    if (row.id !== expected) {
      throw legacyJournalError(
        `${WEB_MIGRATION_JOURNAL} is not an exact contiguous prefix; expected "${expected ?? "end of canonical migrations"}" at row ${index + 1}, found "${row.id}"`,
      );
    }
  }

  return { migrations: canonical.slice(0, rows.length) };
}

function handoffWebJournal(
  db: BetterSQLite3Database<Record<string, unknown>>,
  handoff: WebJournalHandoff,
  options: RunMigrationOptions,
): void {
  db.run(sql`BEGIN`);
  try {
    db.run(
      sql.raw(`CREATE TABLE IF NOT EXISTS "${DRIZZLE_MIGRATION_JOURNAL}" (
      id SERIAL PRIMARY KEY,
      hash text NOT NULL,
      created_at numeric
    )`),
    );
    for (const [index, migration] of handoff.migrations.entries()) {
      options.beforeWebJournalHandoffEntry?.(migration.id, index);
      db.run(
        sql`INSERT INTO __drizzle_migrations (hash, created_at) VALUES (${migration.hash}, ${migration.folderMillis})`,
      );
    }
    db.run(sql`COMMIT`);
  } catch (error) {
    try {
      db.run(sql`ROLLBACK`);
    } catch {
      // Preserve the handoff failure that triggered rollback.
    }
    throw legacyJournalError(
      `transactional ${WEB_MIGRATION_JOURNAL} conversion failed (${error instanceof Error ? error.message : String(error)})`,
    );
  }
}

function hasPendingNodeMigrations(
  db: BetterSQLite3Database<Record<string, unknown>>,
  migrations: CanonicalMigration[],
): boolean {
  if (migrations.length === 0) return false;
  if (!tableExists(db, DRIZZLE_MIGRATION_JOURNAL)) return true;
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
  let canonicalMigrations: CanonicalMigration[];
  try {
    canonicalMigrations = readCanonicalMigrations(migrationsFolder);
  } catch (error) {
    throw migrationFailure(error, options.databasePath, null);
  }

  const populated = hasApplicationTables(db);
  const hasDrizzleJournal = tableExists(db, DRIZZLE_MIGRATION_JOURNAL);
  let handoff: WebJournalHandoff | null = null;
  if (populated && !hasDrizzleJournal) {
    if (!tableExists(db, WEB_MIGRATION_JOURNAL)) {
      throw migrationFailure(
        legacyJournalError(
          `the populated database has neither ${DRIZZLE_MIGRATION_JOURNAL} nor ${WEB_MIGRATION_JOURNAL}`,
        ),
        options.databasePath,
        null,
      );
    }
    try {
      handoff = validateWebJournalHandoff(db, canonicalMigrations);
    } catch (error) {
      throw migrationFailure(error, options.databasePath, null);
    }
  }

  const hasPendingMigrations = hasPendingNodeMigrations(db, canonicalMigrations);
  let backupPath: string | null = null;
  if (
    options.databasePath &&
    options.databasePath !== ":memory:" &&
    populated &&
    (handoff || hasPendingMigrations)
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

  if (handoff) {
    try {
      handoffWebJournal(db, handoff, options);
      logger.info("Legacy sql.js migration journal handed off to Drizzle", {
        migrationCount: handoff.migrations.length,
      });
    } catch (error) {
      throw migrationFailure(error, options.databasePath, backupPath);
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
