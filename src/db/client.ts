import path from "node:path";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema.js";
import { createLogger } from "../utils/logger.js";
import { recordDiagnostic } from "../utils/diagnostics.js";
import {
  assertTrustedPathSync,
  preparePrivateSqlitePathSync,
  repairPrivateFileSync,
  repairPrivateSqliteSidecarsSync,
} from "../utils/private-fs.js";
import { recoverInterruptedNodeRestore, withNodeRestoreLock } from "./migration-backup.js";

const logger = createLogger("db");

let db: BetterSQLite3Database<typeof schema> | null = null;
let sqlite: InstanceType<typeof Database> | null = null;
let activeDbKey: string | null = null;

function normalizeDbPath(dbPath: string): string {
  if (dbPath === ":memory:") return dbPath;
  return path.resolve(dbPath);
}

function closeCurrentConnection(): void {
  if (!sqlite) return;
  try {
    try {
      if (activeDbKey) repairPrivateSqliteSidecarsSync(activeDbKey);
    } finally {
      sqlite.close();
    }
  } finally {
    sqlite = null;
    db = null;
    activeDbKey = null;
  }
}

function getDbWithRestoreLock(dbPath: string, dbKey: string): BetterSQLite3Database<typeof schema> {
  if (db && activeDbKey === dbKey) {
    return db;
  }

  if (db && activeDbKey !== dbKey) {
    logger.warn("Switching SQLite connection to a new path", {
      from: activeDbKey,
      to: dbKey,
    });
    closeCurrentConnection();
  }

  logger.debug("Opening SQLite database", { path: dbPath });
  let nextSqlite: InstanceType<typeof Database> | null = null;
  try {
    const restoreRecovery = recoverInterruptedNodeRestore(dbKey);
    if (restoreRecovery !== "none") {
      logger.warn("Recovered interrupted SQLite restore before opening database", {
        databasePath: dbKey,
        outcome: restoreRecovery,
      });
      recordDiagnostic(
        "storage",
        "Recovered interrupted SQLite restore before opening database",
        { databasePath: dbKey, outcome: restoreRecovery },
        "warn",
      );
    }
    preparePrivateSqlitePathSync(dbKey);
    nextSqlite = new Database(dbKey);
    if (dbKey !== ":memory:") {
      // better-sqlite3 opens by pathname. Recheck immediately after open so an
      // ancestor swap cannot silently bypass the preflight.
      assertTrustedPathSync(dbKey);
      repairPrivateFileSync(dbKey);
    }
    nextSqlite.pragma("journal_mode = WAL");
    nextSqlite.pragma("foreign_keys = ON");
    const integrity = nextSqlite.pragma("integrity_check", { simple: true });
    if (integrity !== "ok") {
      throw new Error(`integrity_check returned ${String(integrity)}`);
    }
    repairPrivateSqliteSidecarsSync(dbKey);
  } catch (error) {
    nextSqlite?.close();
    const detail = error instanceof Error ? error.message : String(error);
    recordDiagnostic(
      "storage",
      "Failed to open or validate SQLite database; existing data was left in place",
      { databasePath: dbKey, error: detail },
      "error",
    );
    throw new Error(
      `Failed to open or validate SQLite database "${dbKey}"; existing data was left in place. ${detail}`,
      { cause: error },
    );
  }
  if (!nextSqlite) throw new Error("SQLite initialization completed without a connection");
  sqlite = nextSqlite;
  db = drizzle(nextSqlite, { schema });
  activeDbKey = dbKey;
  logger.debug("Database pragmas configured (WAL, FK)");

  return db;
}

export function getDb(dbPath: string): BetterSQLite3Database<typeof schema> {
  const dbKey = normalizeDbPath(dbPath);
  return withNodeRestoreLock(dbKey, "startup", () => getDbWithRestoreLock(dbPath, dbKey));
}

/** Test-only helper to clear the module-level DB singleton safely. */
export function resetDbConnectionForTests(): void {
  closeCurrentConnection();
}
