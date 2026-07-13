import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import {
  assertTrustedPathSync,
  ensurePrivateDirectorySync,
  readPrivateFileSync,
  repairPrivateFileSync,
  writePrivateFileSync,
} from "../utils/private-fs.js";

export const NODE_MIGRATION_BACKUP_RETENTION = 3;
export const NODE_MIGRATION_BACKUP_DIRECTORY = "backups";
export const NODE_RESTORE_MARKER_SUFFIX = ".restore-in-progress.json";

export interface MigrationBackupOptions {
  now?: () => Date;
  retention?: number;
}

export type NodeRestorePhase = "prepared" | "staged" | "quarantined" | "published" | "validated";

export interface NodeRestoreOptions {
  /** Test-only crash boundary. Throwing leaves the durable protocol for startup recovery. */
  afterPhase?: (phase: NodeRestorePhase) => void;
}

export type NodeRestoreRecoveryResult = "none" | "rolled-back" | "completed";

type RestoreComponent = "main" | "wal" | "shm";
type RestorePhase = NodeRestorePhase;

interface NodeRestoreMarker {
  version: 1;
  transactionId: string;
  phase: RestorePhase;
  originals: Record<RestoreComponent, boolean>;
}

interface NodeRestorePaths {
  db: string;
  wal: string;
  shm: string;
  marker: string;
  stage: string;
  failed: string;
  quarantine: Record<RestoreComponent, string>;
}

const RESTORE_COMPONENTS: RestoreComponent[] = ["main", "wal", "shm"];
const RESTORE_PHASES: RestorePhase[] = [
  "prepared",
  "staged",
  "quarantined",
  "published",
  "validated",
];

function backupPrefix(dbPath: string): string {
  return `${path.basename(dbPath)}.pre-migration.`;
}

export function getNodeMigrationBackupDirectory(dbPath: string): string {
  return path.join(path.dirname(path.resolve(dbPath)), NODE_MIGRATION_BACKUP_DIRECTORY);
}

export function getNodeRestoreMarkerPath(dbPath: string): string {
  return `${path.resolve(dbPath)}${NODE_RESTORE_MARKER_SUFFIX}`;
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

function restorePaths(dbPath: string, transactionId: string): NodeRestorePaths {
  const db = path.resolve(dbPath);
  const prefix = `${db}.restore-${transactionId}`;
  return {
    db,
    wal: `${db}-wal`,
    shm: `${db}-shm`,
    marker: getNodeRestoreMarkerPath(db),
    stage: `${prefix}.stage.db`,
    failed: `${prefix}.failed.db`,
    quarantine: {
      main: `${prefix}.original.db`,
      wal: `${prefix}.original.wal`,
      shm: `${prefix}.original.shm`,
    },
  };
}

function componentPath(paths: NodeRestorePaths, component: RestoreComponent): string {
  if (component === "main") return paths.db;
  return paths[component];
}

function isUnsupportedDirectorySync(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "EINVAL" || code === "ENOTSUP" || code === "ENOSYS" || code === "EBADF";
}

function syncRestoreDirectory(dbPath: string): void {
  const directory = path.dirname(path.resolve(dbPath));
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(directory, fs.constants.O_RDONLY);
    fs.fsyncSync(descriptor);
  } catch (error) {
    if (!isUnsupportedDirectorySync(error)) throw error;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function privateRegularFileExists(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  assertTrustedPathSync(filePath);
  repairPrivateFileSync(filePath);
  return true;
}

function writeRestoreMarker(paths: NodeRestorePaths, marker: NodeRestoreMarker): void {
  writePrivateFileSync(paths.marker, `${JSON.stringify(marker)}\n`);
}

function createRestoreMarker(paths: NodeRestorePaths, marker: NodeRestoreMarker): void {
  assertTrustedPathSync(paths.marker);
  const noFollow = process.platform === "win32" ? 0 : (fs.constants.O_NOFOLLOW ?? 0);
  let descriptor: number | undefined;
  let created = false;
  try {
    descriptor = fs.openSync(
      paths.marker,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollow,
      0o600,
    );
    created = true;
    const bytes = Buffer.from(`${JSON.stringify(marker)}\n`);
    let offset = 0;
    while (offset < bytes.byteLength) {
      const written = fs.writeSync(descriptor, bytes, offset, bytes.byteLength - offset, null);
      if (written <= 0) throw new Error(`short write while creating "${paths.marker}"`);
      offset += written;
    }
    if (process.platform !== "win32") fs.fchmodSync(descriptor, 0o600);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    syncRestoreDirectory(paths.db);
  } catch (error) {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    if (created) {
      try {
        fs.rmSync(paths.marker, { force: true });
        syncRestoreDirectory(paths.db);
      } catch {
        // Preserve the original failure. Startup will fail closed if cleanup
        // left a malformed marker rather than opening SQLite through it.
      }
    }
    throw error;
  }
}

function parseRestoreMarker(dbPath: string): NodeRestoreMarker | null {
  const markerPath = getNodeRestoreMarkerPath(dbPath);
  if (!fs.existsSync(markerPath)) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(String(readPrivateFileSync(markerPath, "utf8")));
  } catch (error) {
    throw new Error(
      `Interrupted SQLite restore marker "${markerPath}" is unreadable or malformed. Preserve the database, WAL/SHM, marker, and restore artifacts; repair the marker only with SQLite recovery assistance.`,
      { cause: error },
    );
  }

  const candidate = parsed as Partial<NodeRestoreMarker>;
  const validOriginals =
    candidate.originals !== null &&
    typeof candidate.originals === "object" &&
    RESTORE_COMPONENTS.every((component) => typeof candidate.originals?.[component] === "boolean");
  if (
    candidate.version !== 1 ||
    typeof candidate.transactionId !== "string" ||
    !/^[a-f0-9]{32}$/.test(candidate.transactionId) ||
    typeof candidate.phase !== "string" ||
    !RESTORE_PHASES.includes(candidate.phase as RestorePhase) ||
    !validOriginals
  ) {
    throw new Error(
      `Interrupted SQLite restore marker "${markerPath}" has an unsupported shape. Preserve the database, WAL/SHM, marker, and restore artifacts; seek SQLite recovery assistance.`,
    );
  }

  return candidate as NodeRestoreMarker;
}

function removeDurably(filePath: string, dbPath: string): void {
  if (!fs.existsSync(filePath)) return;
  repairPrivateFileSync(filePath);
  fs.rmSync(filePath);
  syncRestoreDirectory(dbPath);
}

function renameDurably(source: string, destination: string, dbPath: string): void {
  repairPrivateFileSync(source);
  if (fs.existsSync(destination)) {
    throw new Error(`Refusing SQLite restore because "${destination}" already exists`);
  }
  assertTrustedPathSync(destination);
  fs.renameSync(source, destination);
  syncRestoreDirectory(dbPath);
}

function clearRestoreMarker(paths: NodeRestorePaths): void {
  removeDurably(paths.marker, paths.db);
}

function assertQuarantinedSetReady(paths: NodeRestorePaths, marker: NodeRestoreMarker): void {
  for (const component of RESTORE_COMPONENTS) {
    const livePath = componentPath(paths, component);
    const quarantinePath = paths.quarantine[component];
    const liveExists = privateRegularFileExists(livePath);
    const quarantineExists = privateRegularFileExists(quarantinePath);
    if (marker.originals[component]) {
      if (liveExists || !quarantineExists) {
        throw new Error(
          `Interrupted SQLite restore has an incomplete quarantined ${component} file. Preserve "${paths.marker}" and all restore artifacts for operator recovery.`,
        );
      }
    } else if (liveExists || quarantineExists) {
      throw new Error(
        `Interrupted SQLite restore found an unexpected ${component} file. Preserve "${paths.marker}" and all restore artifacts for operator recovery.`,
      );
    }
  }
}

function cleanupCompletedRestore(paths: NodeRestorePaths): void {
  for (const component of RESTORE_COMPONENTS) {
    removeDurably(paths.quarantine[component], paths.db);
  }
  clearRestoreMarker(paths);
}

function completeInterruptedRestore(
  paths: NodeRestorePaths,
  marker: NodeRestoreMarker,
): NodeRestoreRecoveryResult {
  const stageExists = privateRegularFileExists(paths.stage);
  if (stageExists) {
    assertQuarantinedSetReady(paths, marker);
    renameDurably(paths.stage, paths.db, paths.db);
  } else {
    if (!privateRegularFileExists(paths.db)) {
      return rollbackInterruptedRestore(paths, marker);
    }
    if (privateRegularFileExists(paths.wal) || privateRegularFileExists(paths.shm)) {
      throw new Error(
        `Interrupted SQLite restore found live WAL/SHM files beside a published image. Startup is blocked to prevent stale WAL replay. Preserve "${paths.marker}" and all restore artifacts for operator recovery.`,
      );
    }
  }

  try {
    validateNodeMigrationBackup(paths.db);
  } catch {
    return rollbackInterruptedRestore(paths, marker);
  }
  cleanupCompletedRestore(paths);
  return "completed";
}

function rollbackInterruptedRestore(
  paths: NodeRestorePaths,
  marker: NodeRestoreMarker,
): NodeRestoreRecoveryResult {
  const stageExists = privateRegularFileExists(paths.stage);
  const publishedMainExists = privateRegularFileExists(paths.db);
  const quarantinedMainExists = privateRegularFileExists(paths.quarantine.main);

  if (!stageExists && publishedMainExists && (quarantinedMainExists || !marker.originals.main)) {
    renameDurably(paths.db, paths.failed, paths.db);
  }

  for (const component of RESTORE_COMPONENTS) {
    const livePath = componentPath(paths, component);
    const quarantinePath = paths.quarantine[component];
    const liveExists = privateRegularFileExists(livePath);
    const quarantineExists = privateRegularFileExists(quarantinePath);

    if (quarantineExists && liveExists) {
      throw new Error(
        `Interrupted SQLite restore contains both live and quarantined ${component} files. Startup is blocked; preserve "${paths.marker}" and all restore artifacts for operator recovery.`,
      );
    }
    if (marker.originals[component]) {
      if (quarantineExists) renameDurably(quarantinePath, livePath, paths.db);
      else if (!liveExists) {
        throw new Error(
          `Interrupted SQLite restore is missing the original ${component} file. Startup is blocked; preserve "${paths.marker}" and all restore artifacts for operator recovery.`,
        );
      }
    } else if (quarantineExists || liveExists) {
      throw new Error(
        `Interrupted SQLite restore found an unexpected ${component} file while rolling back. Startup is blocked; preserve "${paths.marker}" and all restore artifacts for operator recovery.`,
      );
    }
  }

  removeDurably(paths.stage, paths.db);
  clearRestoreMarker(paths);
  return "rolled-back";
}

/**
 * Complete or roll back a restore interrupted after its durable marker was
 * written. This must run before better-sqlite3 opens the target pathname.
 */
export function recoverInterruptedNodeRestore(dbPath: string): NodeRestoreRecoveryResult {
  if (dbPath === ":memory:") return "none";
  const resolvedDbPath = path.resolve(dbPath);
  const marker = parseRestoreMarker(resolvedDbPath);
  if (!marker) return "none";

  const paths = restorePaths(resolvedDbPath, marker.transactionId);
  for (const artifact of [
    paths.marker,
    paths.stage,
    paths.failed,
    ...Object.values(paths.quarantine),
  ]) {
    if (fs.existsSync(artifact)) privateRegularFileExists(artifact);
  }

  if (marker.phase === "prepared" || marker.phase === "staged") {
    return rollbackInterruptedRestore(paths, marker);
  }
  return completeInterruptedRestore(paths, marker);
}

function performRestoreOperation<T>(dbPath: string, operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    try {
      recoverInterruptedNodeRestore(dbPath);
    } catch (recoveryError) {
      throw new AggregateError(
        [error, recoveryError],
        `SQLite restore failed and automatic protocol recovery could not complete. Preserve "${getNodeRestoreMarkerPath(dbPath)}", the database, WAL/SHM, and restore artifacts for operator recovery.`,
      );
    }
    throw error;
  }
}

/**
 * Restore an explicitly selected snapshot as one recoverable main/WAL/SHM set.
 * The caller must ensure no Junban process has the target database open.
 */
export function restoreNodeMigrationBackup(
  dbPath: string,
  backupPath: string,
  options: NodeRestoreOptions = {},
): void {
  if (dbPath === ":memory:") throw new Error("Cannot restore an in-memory database");
  const resolvedDbPath = path.resolve(dbPath);
  const resolvedBackup = path.resolve(backupPath);
  if (resolvedBackup === resolvedDbPath) {
    throw new Error("The SQLite restore source and destination must be different files");
  }

  ensurePrivateDirectorySync(path.dirname(resolvedDbPath));
  recoverInterruptedNodeRestore(resolvedDbPath);
  validateNodeMigrationBackup(resolvedBackup);

  const transactionId = randomBytes(16).toString("hex");
  const paths = restorePaths(resolvedDbPath, transactionId);
  const marker: NodeRestoreMarker = {
    version: 1,
    transactionId,
    phase: "prepared",
    originals: {
      main: privateRegularFileExists(paths.db),
      wal: privateRegularFileExists(paths.wal),
      shm: privateRegularFileExists(paths.shm),
    },
  };

  // Exclusive creation prevents two operator restore commands from replacing
  // one another's protocol state. Later phase updates are atomic replacements.
  createRestoreMarker(paths, marker);
  options.afterPhase?.("prepared");

  performRestoreOperation(resolvedDbPath, () => {
    writePrivateFileSync(paths.stage, fs.readFileSync(resolvedBackup));
    validateNodeMigrationBackup(paths.stage);
    marker.phase = "staged";
    writeRestoreMarker(paths, marker);
  });
  options.afterPhase?.("staged");

  performRestoreOperation(resolvedDbPath, () => {
    for (const component of RESTORE_COMPONENTS) {
      if (!marker.originals[component]) continue;
      renameDurably(componentPath(paths, component), paths.quarantine[component], paths.db);
    }
    marker.phase = "quarantined";
    writeRestoreMarker(paths, marker);
  });
  options.afterPhase?.("quarantined");

  performRestoreOperation(resolvedDbPath, () => {
    assertQuarantinedSetReady(paths, marker);
    renameDurably(paths.stage, paths.db, paths.db);
    marker.phase = "published";
    writeRestoreMarker(paths, marker);
  });
  options.afterPhase?.("published");

  performRestoreOperation(resolvedDbPath, () => {
    validateNodeMigrationBackup(paths.db);
    marker.phase = "validated";
    writeRestoreMarker(paths, marker);
  });
  options.afterPhase?.("validated");

  performRestoreOperation(resolvedDbPath, () => cleanupCompletedRestore(paths));
}

export function nodeMigrationRollbackCommand(dbPath: string, backupPath: string): string {
  const quote = (value: string): string => `"${value.replace(/["\\$`]/g, "\\$&")}"`;
  return `pnpm cli -- recovery restore ${quote(backupPath)} --db ${quote(path.resolve(dbPath))}`;
}
