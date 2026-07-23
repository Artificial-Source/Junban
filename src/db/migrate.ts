import { sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type Database from "better-sqlite3";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { TextDecoder } from "node:util";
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
const STATEMENT_BREAKPOINT = "--> statement-breakpoint";
const MAX_MIGRATION_COUNT = 512;
const MAX_MIGRATION_JOURNAL_BYTES = 1024 * 1024;
const MAX_MIGRATION_FILE_BYTES = 4 * 1024 * 1024;
const MAX_MIGRATION_AGGREGATE_BYTES = 32 * 1024 * 1024;

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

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
  statements: readonly string[];
}

interface CanonicalMigrationSnapshot {
  migrations: readonly CanonicalMigration[];
}

interface DatabaseMigrationState {
  populated: boolean;
  drizzleExists: boolean;
  drizzlePrefixLength: number;
  webPrefixLength: number | null;
  handoffLength: number | null;
  needsMutation: boolean;
}

interface TableColumn {
  cid?: unknown;
  name?: unknown;
  type?: unknown;
  notnull?: unknown;
  dflt_value?: unknown;
  pk?: unknown;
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

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value).sort();
  return keys.length === expected.length && keys.every((key, index) => key === expected[index]);
}

function readBoundedRegularFile(filePath: string, maximumBytes: number, label: string): Buffer {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch (error) {
    throw new Error(
      `${label} "${filePath}" cannot be inspected (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`${label} "${filePath}" must be a regular file`);
  }
  if (stat.size > maximumBytes) {
    throw new Error(`${label} "${filePath}" exceeds the ${maximumBytes}-byte limit`);
  }
  const bytes = fs.readFileSync(filePath);
  if (bytes.length > maximumBytes) {
    throw new Error(`${label} "${filePath}" exceeds the ${maximumBytes}-byte limit`);
  }
  return bytes;
}

function decodeUtf8(bytes: Buffer, label: string): string {
  try {
    return utf8Decoder.decode(bytes);
  } catch {
    throw new Error(`${label} is not valid UTF-8`);
  }
}

function readCanonicalMigrationSnapshot(migrationsFolder: string): CanonicalMigrationSnapshot {
  let inventory: fs.Dirent[];
  try {
    inventory = fs.readdirSync(migrationsFolder, { withFileTypes: true });
  } catch (error) {
    throw new Error(
      `Migration directory "${migrationsFolder}" cannot be read (${error instanceof Error ? error.message : String(error)})`,
    );
  }

  const journalPath = path.join(migrationsFolder, "meta", "_journal.json");
  const journalText = decodeUtf8(
    readBoundedRegularFile(journalPath, MAX_MIGRATION_JOURNAL_BYTES, "Migration metadata journal"),
    `Migration metadata journal "${journalPath}"`,
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(journalText) as unknown;
  } catch {
    throw new Error(`Migration metadata journal "${journalPath}" is malformed`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Migration metadata journal "${journalPath}" is malformed`);
  }
  const journal = parsed as Record<string, unknown>;
  if (
    !hasExactKeys(journal, ["dialect", "entries", "version"]) ||
    journal.dialect !== "sqlite" ||
    journal.version !== "7" ||
    !Array.isArray(journal.entries) ||
    journal.entries.length > MAX_MIGRATION_COUNT
  ) {
    throw new Error(`Migration metadata journal "${journalPath}" is malformed`);
  }

  const expectedFiles: string[] = [];
  const ids = new Set<string>();
  let previousWhen = -1;
  for (const [index, value] of journal.entries.entries()) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`Migration metadata journal entry ${index} is malformed`);
    }
    const entry = value as Record<string, unknown>;
    const expectedPrefix = String(index).padStart(4, "0");
    if (
      !hasExactKeys(entry, ["breakpoints", "idx", "tag", "version", "when"]) ||
      entry.idx !== index ||
      entry.version !== "6" ||
      typeof entry.tag !== "string" ||
      !new RegExp(`^${expectedPrefix}_[a-z0-9]+(?:_[a-z0-9]+)*$`).test(entry.tag) ||
      !Number.isSafeInteger(entry.when) ||
      Number(entry.when) < 0 ||
      Number(entry.when) <= previousWhen ||
      typeof entry.breakpoints !== "boolean" ||
      ids.has(entry.tag)
    ) {
      throw new Error(`Migration metadata journal entry ${index} is malformed or out of order`);
    }
    ids.add(entry.tag);
    previousWhen = Number(entry.when);
    expectedFiles.push(`${entry.tag}.sql`);
  }

  const rootNames = inventory.map(({ name }) => name).sort();
  const expectedRootNames = [...expectedFiles, "meta"].sort();
  if (
    rootNames.length !== expectedRootNames.length ||
    rootNames.some((name, index) => name !== expectedRootNames[index]) ||
    inventory.some(
      (entry) =>
        (entry.name === "meta" && !entry.isDirectory()) ||
        (entry.name !== "meta" && !entry.isFile()),
    )
  ) {
    throw new Error(
      `Migration directory "${migrationsFolder}" inventory does not exactly match its metadata journal`,
    );
  }

  let aggregateBytes = 0;
  const migrations = journal.entries.map((value): CanonicalMigration => {
    const entry = value as Record<string, unknown>;
    const id = entry.tag as string;
    const migrationPath = path.join(migrationsFolder, `${id}.sql`);
    const bytes = readBoundedRegularFile(
      migrationPath,
      MAX_MIGRATION_FILE_BYTES,
      `Migration SQL for "${id}"`,
    );
    aggregateBytes += bytes.length;
    if (aggregateBytes > MAX_MIGRATION_AGGREGATE_BYTES) {
      throw new Error(
        `Migration SQL aggregate exceeds the ${MAX_MIGRATION_AGGREGATE_BYTES}-byte limit`,
      );
    }
    const source = decodeUtf8(bytes, `Migration SQL "${migrationPath}"`);
    return Object.freeze({
      id,
      hash: crypto.createHash("sha256").update(source).digest("hex"),
      folderMillis: entry.when as number,
      statements: Object.freeze(source.split(STATEMENT_BREAKPOINT)),
    });
  });

  return Object.freeze({ migrations: Object.freeze(migrations) });
}

function legacyJournalError(detail: string): Error {
  return new Error(
    `Legacy sql.js migration journal handoff blocked: ${detail}. Preserve the published server-owned database and retained pre-cutover backup; use Junban desktop recovery or restore a validated migration backup before retrying`,
  );
}

function assertExactJournalTableSchema(
  db: BetterSQLite3Database<Record<string, unknown>>,
  tableName: typeof DRIZZLE_MIGRATION_JOURNAL | typeof WEB_MIGRATION_JOURNAL,
): void {
  const columns = db.all(sql.raw(`PRAGMA table_info("${tableName}")`)) as TableColumn[];
  const expected =
    tableName === DRIZZLE_MIGRATION_JOURNAL
      ? [
          [0, "id", "serial", 0, null, 1],
          [1, "hash", "text", 1, null, 0],
          [2, "created_at", "numeric", 0, null, 0],
        ]
      : [
          [0, "id", "text", 1, null, 1],
          [1, "applied_at", "text", 1, null, 0],
        ];
  const columnsMatch =
    columns.length === expected.length &&
    columns.every(
      (column, index) =>
        Number(column.cid) === expected[index]?.[0] &&
        column.name === expected[index]?.[1] &&
        String(column.type).toLowerCase() === expected[index]?.[2] &&
        Number(column.notnull) === expected[index]?.[3] &&
        column.dflt_value === expected[index]?.[4] &&
        Number(column.pk) === expected[index]?.[5],
    );
  const indexes = db.all(sql.raw(`PRAGMA index_list("${tableName}")`)) as Array<{
    name?: unknown;
    unique?: unknown;
    origin?: unknown;
    partial?: unknown;
  }>;
  const foreignKeys = db.all(sql.raw(`PRAGMA foreign_key_list("${tableName}")`)) as unknown[];
  const triggers = db.all(
    sql`SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ${tableName} LIMIT 1`,
  ) as unknown[];
  const tableRows = db.all(
    sql`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ${tableName} LIMIT 1`,
  ) as Array<{ sql?: unknown }>;
  const normalizedTableSql = String(tableRows[0]?.sql ?? "")
    .replaceAll('"', "")
    .replace(/\s+/g, " ")
    .replace(/\(\s*/g, "( ")
    .replace(/\s*\)/g, " )")
    .replace(/\s*,\s*/g, ", ")
    .replace(/;$/, "")
    .trim()
    .toLowerCase();
  const expectedTableSql =
    tableName === DRIZZLE_MIGRATION_JOURNAL
      ? "create table __drizzle_migrations ( id serial primary key, hash text not null, created_at numeric )"
      : "create table __junban_web_migrations ( id text primary key not null, applied_at text not null )";
  const expectedIndexName = `sqlite_autoindex_${tableName}_1`;
  const indexesMatch =
    indexes.length === 1 &&
    indexes[0]?.name === expectedIndexName &&
    Number(indexes[0]?.unique) === 1 &&
    indexes[0]?.origin === "pk" &&
    Number(indexes[0]?.partial) === 0;
  if (
    !columnsMatch ||
    !indexesMatch ||
    foreignKeys.length !== 0 ||
    triggers.length !== 0 ||
    normalizedTableSql !== expectedTableSql
  ) {
    throw legacyJournalError(`${tableName} has an unexpected schema`);
  }
}

function validateWebJournal(
  db: BetterSQLite3Database<Record<string, unknown>>,
  canonical: readonly CanonicalMigration[],
): number {
  assertExactJournalTableSchema(db, WEB_MIGRATION_JOURNAL);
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

  for (const [index, row] of rows.entries()) {
    const expected = canonical[index];
    const timestamp = typeof row.applied_at === "string" ? row.applied_at : "";
    const exactTimestamp =
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(timestamp) &&
      Number.isFinite(Date.parse(timestamp)) &&
      new Date(timestamp).toISOString() === timestamp;
    if (typeof row.id !== "string" || !exactTimestamp) {
      throw legacyJournalError(`${WEB_MIGRATION_JOURNAL} row ${index + 1} is malformed`);
    }
    if (!expected) {
      throw legacyJournalError(
        `${WEB_MIGRATION_JOURNAL} contains unknown migration ID "${row.id}"`,
      );
    }
    if (row.id !== expected.id) {
      const known = canonical.some(({ id }) => id === row.id);
      if (!known) {
        throw legacyJournalError(
          `${WEB_MIGRATION_JOURNAL} contains unknown migration ID "${row.id}"`,
        );
      }
      throw legacyJournalError(
        `${WEB_MIGRATION_JOURNAL} is not an exact contiguous prefix; expected "${expected.id}" at row ${index + 1}, found "${row.id}"`,
      );
    }
  }
  return rows.length;
}

function validateDrizzleJournal(
  db: BetterSQLite3Database<Record<string, unknown>>,
  canonical: readonly CanonicalMigration[],
): number {
  assertExactJournalTableSchema(db, DRIZZLE_MIGRATION_JOURNAL);
  let rows: Array<{ hash: unknown; created_at: unknown }>;
  try {
    rows = db.all(
      sql.raw(`SELECT hash, created_at FROM "${DRIZZLE_MIGRATION_JOURNAL}" ORDER BY rowid`),
    ) as Array<{ hash: unknown; created_at: unknown }>;
  } catch (error) {
    throw legacyJournalError(
      `${DRIZZLE_MIGRATION_JOURNAL} cannot be read in original application order (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  for (const [index, row] of rows.entries()) {
    const expected = canonical[index];
    if (
      !expected ||
      typeof row.hash !== "string" ||
      row.hash !== expected.hash ||
      typeof row.created_at !== "number" ||
      !Number.isSafeInteger(row.created_at) ||
      row.created_at !== expected.folderMillis
    ) {
      throw legacyJournalError(
        `${DRIZZLE_MIGRATION_JOURNAL} row ${index + 1} is not the exact canonical hash/created_at prefix`,
      );
    }
  }
  return rows.length;
}

function inspectDatabaseMigrationState(
  db: BetterSQLite3Database<Record<string, unknown>>,
  snapshot: CanonicalMigrationSnapshot,
): DatabaseMigrationState {
  const canonical = snapshot.migrations;
  const populated = hasApplicationTables(db);
  const drizzleExists = tableExists(db, DRIZZLE_MIGRATION_JOURNAL);
  const webExists = tableExists(db, WEB_MIGRATION_JOURNAL);
  const drizzlePrefixLength = drizzleExists ? validateDrizzleJournal(db, canonical) : 0;
  const webPrefixLength = webExists ? validateWebJournal(db, canonical) : null;

  if (!populated) {
    if (webPrefixLength !== null || drizzlePrefixLength > 0) {
      throw legacyJournalError(
        "migration journal rows claim an applied prefix but the database has no application tables",
      );
    }
    return {
      populated,
      drizzleExists,
      drizzlePrefixLength,
      webPrefixLength,
      handoffLength: null,
      needsMutation: !drizzleExists || drizzlePrefixLength < canonical.length,
    };
  }

  let handoffLength: number | null = null;
  if (!drizzleExists || drizzlePrefixLength === 0) {
    if (webPrefixLength === null) {
      throw legacyJournalError(
        `the populated database has neither ${DRIZZLE_MIGRATION_JOURNAL} nor ${WEB_MIGRATION_JOURNAL} with a verifiable applied prefix`,
      );
    }
    handoffLength = webPrefixLength;
  } else if (webPrefixLength !== null && drizzlePrefixLength < webPrefixLength) {
    throw legacyJournalError(
      `${DRIZZLE_MIGRATION_JOURNAL} conflicts with the longer ${WEB_MIGRATION_JOURNAL} prefix`,
    );
  }

  const appliedLength = handoffLength ?? drizzlePrefixLength;
  return {
    populated,
    drizzleExists,
    drizzlePrefixLength,
    webPrefixLength,
    handoffLength,
    needsMutation: handoffLength !== null || appliedLength < canonical.length,
  };
}

function createDrizzleJournal(db: BetterSQLite3Database<Record<string, unknown>>): void {
  db.run(
    sql.raw(`CREATE TABLE IF NOT EXISTS "${DRIZZLE_MIGRATION_JOURNAL}" (
      id SERIAL PRIMARY KEY,
      hash text NOT NULL,
      created_at numeric
    )`),
  );
}

function insertDrizzleJournalEntry(
  db: BetterSQLite3Database<Record<string, unknown>>,
  migration: CanonicalMigration,
): void {
  db.run(
    sql`INSERT INTO __drizzle_migrations (hash, created_at) VALUES (${migration.hash}, ${migration.folderMillis})`,
  );
}

function applySnapshotInImmediateTransaction(
  db: BetterSQLite3Database<Record<string, unknown>>,
  snapshot: CanonicalMigrationSnapshot,
  migrationsFolder: string,
  options: RunMigrationOptions,
): { handoffCount: number } {
  db.run(sql.raw("BEGIN IMMEDIATE"));
  try {
    // This transaction-local read is the only database state authorized to
    // choose the handoff and suffix. The pre-backup read is advisory only.
    const state = inspectDatabaseMigrationState(db, snapshot);
    let appliedLength = state.drizzlePrefixLength;
    let handoffCount = 0;

    if (!state.drizzleExists) createDrizzleJournal(db);
    if (state.handoffLength !== null) {
      try {
        for (let index = 0; index < state.handoffLength; index += 1) {
          const migration = snapshot.migrations[index];
          if (!migration) throw new Error(`missing canonical migration ${index}`);
          options.beforeWebJournalHandoffEntry?.(migration.id, index);
          insertDrizzleJournalEntry(db, migration);
        }
      } catch (error) {
        throw legacyJournalError(
          `transactional ${WEB_MIGRATION_JOURNAL} conversion failed (${error instanceof Error ? error.message : String(error)})`,
        );
      }
      appliedLength = state.handoffLength;
      handoffCount = state.handoffLength;
    }

    if (options.applyMigrations) {
      options.applyMigrations(db, migrationsFolder);
    } else {
      for (let index = appliedLength; index < snapshot.migrations.length; index += 1) {
        const migration = snapshot.migrations[index];
        if (!migration) throw new Error(`missing canonical migration ${index}`);
        for (const statement of migration.statements) db.run(sql.raw(statement));
        insertDrizzleJournalEntry(db, migration);
      }
    }

    const finalState = inspectDatabaseMigrationState(db, snapshot);
    if (
      finalState.drizzlePrefixLength !== snapshot.migrations.length ||
      finalState.handoffLength !== null ||
      finalState.needsMutation
    ) {
      throw new Error("Migration transaction did not produce the exact canonical journal");
    }

    db.run(sql`COMMIT`);
    return { handoffCount };
  } catch (error) {
    try {
      db.run(sql`ROLLBACK`);
    } catch {
      // Preserve the migration failure that triggered rollback.
    }
    throw error;
  }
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
  let snapshot: CanonicalMigrationSnapshot;
  let preflightState: DatabaseMigrationState;
  try {
    snapshot = readCanonicalMigrationSnapshot(migrationsFolder);
    preflightState = inspectDatabaseMigrationState(db, snapshot);
  } catch (error) {
    throw migrationFailure(error, options.databasePath, null);
  }

  if (!preflightState.needsMutation) {
    logger.info("Migrations applied successfully", { backupPath: null });
    return { backupPath: null };
  }

  let backupPath: string | null = null;
  if (options.databasePath && options.databasePath !== ":memory:" && preflightState.populated) {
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
    const { handoffCount } = applySnapshotInImmediateTransaction(
      db,
      snapshot,
      migrationsFolder,
      options,
    );
    if (handoffCount > 0) {
      logger.info("Legacy sql.js migration journal handed off to Drizzle", {
        migrationCount: handoffCount,
      });
    }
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
