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
import {
  acquireNodeLiveConnectionLease,
  recoverInterruptedNodeRestore,
  withNodeRestoreLock,
  type NodeLiveConnectionLease,
} from "./migration-backup.js";

const logger = createLogger("db");

let db: BetterSQLite3Database<typeof schema> | null = null;
let sqlite: InstanceType<typeof Database> | null = null;
let activeDbKey: string | null = null;
let activeLease: NodeLiveConnectionLease | null = null;
let exitHookInstalled = false;

function normalizeDbPath(dbPath: string): string {
  if (dbPath === ":memory:") return dbPath;
  return path.resolve(dbPath);
}

function closeCurrentConnection(): void {
  if (!sqlite) {
    if (!activeLease) return;
    activeLease.release();
    activeLease = null;
    activeDbKey = null;
    db = null;
    return;
  }
  const currentSqlite = sqlite;
  const currentDbKey = activeDbKey;
  const currentLease = activeLease;
  const errors: unknown[] = [];

  try {
    if (currentDbKey && currentDbKey !== ":memory:") {
      repairPrivateSqliteSidecarsSync(currentDbKey);
    }
  } catch (error) {
    errors.push(error);
  }

  let closed = false;
  try {
    currentSqlite.close();
    closed = true;
  } catch (error) {
    errors.push(error);
  }

  // A lease must never disappear while better-sqlite3 might still hold the
  // pathname open. Preserve both the cached connection and lease if close did
  // not complete; explicit restore will continue to fail closed.
  if (closed) {
    sqlite = null;
    db = null;
    try {
      currentLease?.release();
      activeLease = null;
      activeDbKey = null;
    } catch (error) {
      // Keep the released connection's lease handle reachable so a caller can
      // retry the durable removal without reopening SQLite.
      errors.push(error);
    }
  }

  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) {
    throw new AggregateError(errors, "Failed to close SQLite and durably release its live lease");
  }
}

function installExitCleanup(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once("exit", () => {
    try {
      closeCurrentConnection();
    } catch {
      // Process exit cannot recover from a cleanup error. A retained lease is
      // intentionally reclaimed only after the next process proves us stale.
    }
  });
}

function getDbWithRestoreLock(dbPath: string, dbKey: string): BetterSQLite3Database<typeof schema> {
  if (!db && (sqlite || activeLease)) closeCurrentConnection();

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
  let nextLease: NodeLiveConnectionLease | null = null;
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
    // This durable cross-process lease is acquired under the same restore lock
    // before better-sqlite3 opens the pathname, then retained for the complete
    // cached connection lifetime.
    nextLease = acquireNodeLiveConnectionLease(dbKey);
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
    const cleanupErrors: unknown[] = [];
    let closed = nextSqlite === null;
    if (nextSqlite) {
      try {
        nextSqlite.close();
        closed = true;
      } catch (closeError) {
        cleanupErrors.push(closeError);
      }
    }
    if (closed) {
      try {
        nextLease?.release();
      } catch (releaseError) {
        cleanupErrors.push(releaseError);
      }
    } else if (nextSqlite && nextLease) {
      // Keep an unclosed native handle reachable so reset/exit can retry close;
      // its lease remains live and continues to block explicit restore.
      sqlite = nextSqlite;
      activeDbKey = dbKey;
      activeLease = nextLease;
      installExitCleanup();
    }
    const detail = error instanceof Error ? error.message : String(error);
    recordDiagnostic(
      "storage",
      "Failed to open or validate SQLite database; existing data was left in place",
      { databasePath: dbKey, error: detail },
      "error",
    );
    const openError = new Error(
      `Failed to open or validate SQLite database "${dbKey}"; existing data was left in place. ${detail}`,
      { cause: error },
    );
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        [openError, ...cleanupErrors],
        `SQLite open failed and its connection/lease cleanup did not complete for "${dbKey}"`,
      );
    }
    throw openError;
  }
  if (!nextSqlite || !nextLease) {
    throw new Error("SQLite initialization completed without a connection and live lease");
  }
  sqlite = nextSqlite;
  db = drizzle(nextSqlite, { schema });
  activeDbKey = dbKey;
  activeLease = nextLease;
  installExitCleanup();
  logger.debug("Database pragmas configured (WAL, FK)");

  return db;
}

export function getDb(dbPath: string): BetterSQLite3Database<typeof schema> {
  const dbKey = normalizeDbPath(dbPath);
  return withNodeRestoreLock(dbKey, "startup", () => getDbWithRestoreLock(dbPath, dbKey));
}

/** Close the cached Node connection and durably release its live lease. */
export function closeDbConnection(): void {
  closeCurrentConnection();
}

/** Test-only helper to clear the module-level DB singleton safely. */
export function resetDbConnectionForTests(): void {
  closeDbConnection();
}
