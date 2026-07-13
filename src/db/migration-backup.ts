import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import {
  assertTrustedPathSync,
  ensurePrivateDirectorySync,
  repairPrivateFileSync,
  repairPrivateSqliteSidecarsSync,
  writePrivateFileSync,
} from "../utils/private-fs.js";

export const NODE_MIGRATION_BACKUP_RETENTION = 3;
export const NODE_MIGRATION_BACKUP_DIRECTORY = "backups";

export interface MigrationBackupOptions {
  now?: () => Date;
  retention?: number;
}

function backupPrefix(dbPath: string): string {
  return `${path.basename(dbPath)}.pre-migration.`;
}

export function getNodeMigrationBackupDirectory(dbPath: string): string {
  return path.join(path.dirname(path.resolve(dbPath)), NODE_MIGRATION_BACKUP_DIRECTORY);
}

export function listNodeMigrationBackups(dbPath: string): string[] {
  const resolvedDbPath = path.resolve(dbPath);
  const directory = getNodeMigrationBackupDirectory(resolvedDbPath);
  if (!fs.existsSync(directory)) return [];
  ensurePrivateDirectorySync(directory);
  const prefix = backupPrefix(resolvedDbPath);
  return fs
    .readdirSync(directory)
    .filter((entry) => entry.startsWith(prefix) && entry.endsWith(".db"))
    .map((entry) => path.join(directory, entry))
    .filter((entry) => fs.lstatSync(entry).isFile())
    .sort()
    .reverse();
}

function removeExpiredBackups(dbPath: string, retention: number): void {
  for (const expired of listNodeMigrationBackups(dbPath).slice(retention)) {
    repairPrivateFileSync(expired);
    fs.rmSync(expired);
  }
}

/** Create a consistent, self-contained SQLite snapshot, including committed WAL state. */
export function createNodeMigrationBackup(
  sqlite: Database.Database,
  dbPath: string,
  options: MigrationBackupOptions = {},
): string {
  if (dbPath === ":memory:") {
    throw new Error("Cannot create a migration backup for an in-memory database");
  }
  const resolvedDbPath = path.resolve(dbPath);

  const directory = getNodeMigrationBackupDirectory(resolvedDbPath);
  ensurePrivateDirectorySync(directory);
  const timestamp = (options.now?.() ?? new Date()).toISOString().replace(/[-:.]/g, "");
  let sequence = 0;
  let backupPath: string;
  do {
    const suffix = sequence === 0 ? "" : `-${sequence}`;
    backupPath = path.join(directory, `${backupPrefix(resolvedDbPath)}${timestamp}${suffix}.db`);
    sequence += 1;
  } while (fs.existsSync(backupPath));

  try {
    sqlite.prepare("VACUUM INTO ?").run(backupPath);
    repairPrivateFileSync(backupPath);
    validateNodeMigrationBackup(backupPath);
    removeExpiredBackups(resolvedDbPath, options.retention ?? NODE_MIGRATION_BACKUP_RETENTION);
    return backupPath;
  } catch (error) {
    fs.rmSync(backupPath, { force: true });
    throw new Error(
      `Failed to create SQLite migration backup at "${backupPath}"; migrations were not started: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

export function validateNodeMigrationBackup(backupPath: string): void {
  const resolvedBackup = path.resolve(backupPath);
  assertTrustedPathSync(resolvedBackup);
  repairPrivateFileSync(resolvedBackup);
  const sqlite = new Database(resolvedBackup, { readonly: true, fileMustExist: true });
  try {
    const integrity = sqlite.pragma("integrity_check", { simple: true });
    if (integrity !== "ok") {
      throw new Error(`integrity_check returned ${String(integrity)}`);
    }
    const violations = sqlite.pragma("foreign_key_check") as unknown[];
    if (violations.length > 0) {
      throw new Error(`foreign_key_check returned ${violations.length} violation(s)`);
    }
  } finally {
    sqlite.close();
  }
}

/**
 * Restore a validated snapshot with atomic replacement. The caller must ensure
 * no Junban process has the target database open.
 */
export function restoreNodeMigrationBackup(dbPath: string, backupPath: string): void {
  const resolvedDbPath = path.resolve(dbPath);
  const resolvedBackup = path.resolve(backupPath);
  validateNodeMigrationBackup(resolvedBackup);
  assertTrustedPathSync(resolvedDbPath);
  if (fs.existsSync(resolvedDbPath)) repairPrivateFileSync(resolvedDbPath);
  repairPrivateSqliteSidecarsSync(resolvedDbPath);

  const bytes = fs.readFileSync(resolvedBackup);
  writePrivateFileSync(resolvedDbPath, bytes);
  for (const sidecar of [`${resolvedDbPath}-wal`, `${resolvedDbPath}-shm`]) {
    fs.rmSync(sidecar, { force: true });
  }

  const restored = new Database(resolvedDbPath, { readonly: true, fileMustExist: true });
  try {
    const integrity = restored.pragma("integrity_check", { simple: true });
    if (integrity !== "ok")
      throw new Error(`restored integrity_check returned ${String(integrity)}`);
    const violations = restored.pragma("foreign_key_check") as unknown[];
    if (violations.length > 0) {
      throw new Error(`restored foreign_key_check returned ${violations.length} violation(s)`);
    }
  } finally {
    restored.close();
  }
}

export function nodeMigrationRollbackCommand(dbPath: string, backupPath: string): string {
  const quote = (value: string): string => `"${value.replace(/["\\$`]/g, "\\$&")}"`;
  return `pnpm db:migrate -- --restore ${quote(backupPath)} --db ${quote(path.resolve(dbPath))}`;
}
