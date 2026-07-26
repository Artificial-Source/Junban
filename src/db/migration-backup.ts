import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import { recordDiagnostic } from "../utils/diagnostics.js";
import { directoryFsyncSupported } from "../utils/fsync-policy.js";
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
export const NODE_RESTORE_LOCK_SUFFIX = ".restore.lock.json";
export const NODE_LIVE_CONNECTION_LEASE_DIRECTORY_SUFFIX = ".live-connections";
export const NODE_RESTORE_LOCK_WAIT_MS = 1_000;

export interface MigrationBackupOptions {
  now?: () => Date;
  retention?: number;
}

export type NodeRestorePhase = "prepared" | "staged" | "quarantined" | "published" | "validated";

export interface NodeRestoreOptions {
  /** Test-only crash boundary. Throwing leaves the durable protocol for startup recovery. */
  afterPhase?: (phase: NodeRestorePhase) => void;
  /** Bounded cross-process lock wait. Primarily useful for focused tests and operators. */
  lockWaitMs?: number;
}

export type NodeRestoreRecoveryResult = "none" | "rolled-back" | "completed";
export type NodeRestoreLockPurpose = "restore" | "recovery" | "startup" | "migration";

export interface NodeRestoreLockOptions {
  waitMs?: number;
}

export interface NodeLiveConnectionLease {
  readonly databasePath: string;
  readonly leasePath: string;
  readonly nonce: string;
  release(): void;
}

export interface NodeLiveConnectionLeaseStatus {
  leasePath: string;
  ownerId: string;
  nonce: string;
  pid: number;
  processStartedAt: string;
  processStartId: string | null;
  startedAt: string;
  live: boolean;
  reason: string;
}

type RestoreComponent = "main" | "wal" | "shm";
type RestorePhase = NodeRestorePhase;

type NodeRestoreLockMarker = {
  version: 1;
  databasePath: string;
  ownerId: string;
  nonce: string;
  pid: number;
  processStartedAt: string;
  processStartId: string | null;
  startedAt: string;
  purpose: NodeRestoreLockPurpose;
};

type NodeRestoreLockIdentity = {
  dev: number;
  ino: number;
};

type OwnedNodeRestoreLock = {
  marker: NodeRestoreLockMarker;
  identity: NodeRestoreLockIdentity;
  depth: number;
};

type NodeLiveConnectionLeaseMarker = {
  version: 1;
  kind: "better-sqlite3-live-connection";
  databasePath: string;
  ownerId: string;
  nonce: string;
  pid: number;
  processStartedAt: string;
  processStartId: string | null;
  startedAt: string;
};

type OwnedNodeLiveConnectionLease = {
  marker: NodeLiveConnectionLeaseMarker;
  identity: NodeRestoreLockIdentity;
  leasePath: string;
  references: number;
};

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
const RESTORE_LOCK_PURPOSES: NodeRestoreLockPurpose[] = [
  "restore",
  "recovery",
  "startup",
  "migration",
];
const RESTORE_LOCK_ID_PATTERN = /^[a-f0-9]{32}$/;
const LIVE_CONNECTION_LEASE_FILE_PATTERN = /^([a-f0-9]{32})\.lease\.json$/;
const RESTORE_LOCK_POLL_MS = 25;
const PROCESS_OWNER_ID = randomBytes(16).toString("hex");
const PROCESS_STARTED_AT_MS = Date.now() - process.uptime() * 1_000;
const PROCESS_STARTED_AT = new Date(PROCESS_STARTED_AT_MS).toISOString();
const ownedRestoreLocks = new Map<string, OwnedNodeRestoreLock>();
const ownedLiveConnectionLeases = new Map<string, OwnedNodeLiveConnectionLease>();

function backupPrefix(dbPath: string): string {
  return `${path.basename(dbPath)}.pre-migration.`;
}

export function getNodeMigrationBackupDirectory(dbPath: string): string {
  return path.join(path.dirname(path.resolve(dbPath)), NODE_MIGRATION_BACKUP_DIRECTORY);
}

export function getNodeRestoreMarkerPath(dbPath: string): string {
  return `${path.resolve(dbPath)}${NODE_RESTORE_MARKER_SUFFIX}`;
}

export function getNodeRestoreLockPath(dbPath: string): string {
  return `${path.resolve(dbPath)}${NODE_RESTORE_LOCK_SUFFIX}`;
}

export function getNodeLiveConnectionLeaseDirectory(dbPath: string): string {
  return `${path.resolve(dbPath)}${NODE_LIVE_CONNECTION_LEASE_DIRECTORY_SUFFIX}`;
}

function errnoCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth += 1) {
    const code = (current as NodeJS.ErrnoException).code;
    if (typeof code === "string") return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

function linuxProcessStartId(pid: number): string | null {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const commandEnd = stat.lastIndexOf(")");
    if (commandEnd < 0) return null;
    // Fields after the command begin at field 3; process start time is field 22.
    const fields = stat
      .slice(commandEnd + 2)
      .trim()
      .split(/\s+/);
    const startTicks = fields[19];
    const bootId = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    if (!startTicks || !/^\d+$/.test(startTicks) || !bootId) return null;
    return `linux:${bootId}:${startTicks}`;
  } catch {
    return null;
  }
}

function processStartId(pid: number): string | null {
  if (process.platform === "linux") return linuxProcessStartId(pid);

  if (process.platform === "win32") {
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().Ticks`,
      ],
      { encoding: "utf8", timeout: 1_000, windowsHide: true },
    );
    const value = result.status === 0 ? result.stdout.trim() : "";
    return /^\d+$/.test(value) ? `win32:${value}` : null;
  }

  const result = spawnSync("ps", ["-p", String(pid), "-o", "lstart="], {
    encoding: "utf8",
    timeout: 1_000,
  });
  const value = result.status === 0 ? result.stdout.trim().replace(/\s+/g, " ") : "";
  return value ? `posix:${value}` : null;
}

function lockIdentity(stats: fs.Stats): NodeRestoreLockIdentity {
  return { dev: stats.dev, ino: stats.ino };
}

function sameLockIdentity(stats: fs.Stats, identity: NodeRestoreLockIdentity): boolean {
  return stats.dev === identity.dev && stats.ino === identity.ino;
}

function exactObjectKeys(value: Record<string, unknown>, expected: string[]): boolean {
  return Object.keys(value).sort().join("\0") === [...expected].sort().join("\0");
}

function invalidRestoreLockError(lockPath: string, detail: string, cause?: unknown): Error {
  const message = `SQLite restore ownership lock "${lockPath}" is ${detail}. Preserve the lock, restore marker, database, WAL/SHM, and restore artifacts; refusing marker recovery, database startup, and migrations.`;
  recordDiagnostic(
    "storage",
    "SQLite restore ownership lock is invalid; recovery and startup were blocked",
    { lockPath, error: detail },
    "error",
  );
  return new Error(message, cause === undefined ? undefined : { cause });
}

function parseRestoreLock(
  dbPath: string,
): { marker: NodeRestoreLockMarker; identity: NodeRestoreLockIdentity } | null {
  const resolvedDbPath = path.resolve(dbPath);
  const lockPath = getNodeRestoreLockPath(resolvedDbPath);
  let stats: fs.Stats;
  let parsed: unknown;
  try {
    stats = fs.lstatSync(lockPath);
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw invalidRestoreLockError(lockPath, "not a trusted regular file");
    }
    parsed = JSON.parse(String(readPrivateFileSync(lockPath, "utf8")));
    const current = fs.lstatSync(lockPath);
    if (!sameLockIdentity(current, lockIdentity(stats))) {
      throw invalidRestoreLockError(lockPath, "changed while it was being read");
    }
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return null;
    if (error instanceof Error && error.message.includes("SQLite restore ownership lock")) {
      throw error;
    }
    throw invalidRestoreLockError(lockPath, "unreadable or malformed", error);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw invalidRestoreLockError(lockPath, "malformed");
  }
  const value = parsed as Record<string, unknown>;
  const expectedKeys = [
    "databasePath",
    "nonce",
    "ownerId",
    "pid",
    "processStartId",
    "processStartedAt",
    "purpose",
    "startedAt",
    "version",
  ];
  const processStartedAt =
    typeof value.processStartedAt === "string" ? Date.parse(value.processStartedAt) : Number.NaN;
  const startedAt = typeof value.startedAt === "string" ? Date.parse(value.startedAt) : Number.NaN;
  if (
    !exactObjectKeys(value, expectedKeys) ||
    value.version !== 1 ||
    typeof value.databasePath !== "string" ||
    path.resolve(value.databasePath) !== resolvedDbPath ||
    typeof value.ownerId !== "string" ||
    !RESTORE_LOCK_ID_PATTERN.test(value.ownerId) ||
    typeof value.nonce !== "string" ||
    !RESTORE_LOCK_ID_PATTERN.test(value.nonce) ||
    typeof value.pid !== "number" ||
    !Number.isSafeInteger(value.pid) ||
    value.pid <= 0 ||
    typeof value.processStartedAt !== "string" ||
    !Number.isFinite(processStartedAt) ||
    typeof value.startedAt !== "string" ||
    !Number.isFinite(startedAt) ||
    startedAt + 1_000 < processStartedAt ||
    (value.processStartId !== null &&
      (typeof value.processStartId !== "string" ||
        value.processStartId.length === 0 ||
        value.processStartId.length > 512)) ||
    typeof value.purpose !== "string" ||
    !RESTORE_LOCK_PURPOSES.includes(value.purpose as NodeRestoreLockPurpose)
  ) {
    throw invalidRestoreLockError(lockPath, "an unsupported or corrupt shape");
  }

  return {
    marker: value as NodeRestoreLockMarker,
    identity: lockIdentity(stats),
  };
}

function createRestoreLock(dbPath: string, purpose: NodeRestoreLockPurpose): OwnedNodeRestoreLock {
  const resolvedDbPath = path.resolve(dbPath);
  const lockPath = getNodeRestoreLockPath(resolvedDbPath);
  const marker: NodeRestoreLockMarker = {
    version: 1,
    databasePath: resolvedDbPath,
    ownerId: PROCESS_OWNER_ID,
    nonce: randomBytes(16).toString("hex"),
    pid: process.pid,
    processStartedAt: PROCESS_STARTED_AT,
    processStartId: processStartId(process.pid),
    startedAt: new Date().toISOString(),
    purpose,
  };
  const noFollow = process.platform === "win32" ? 0 : (fs.constants.O_NOFOLLOW ?? 0);
  let descriptor: number | undefined;
  let createdIdentity: NodeRestoreLockIdentity | undefined;
  try {
    assertTrustedPathSync(lockPath);
    descriptor = fs.openSync(
      lockPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollow,
      0o600,
    );
    const opened = fs.fstatSync(descriptor);
    if (!opened.isFile()) throw new Error(`Refusing non-file SQLite restore lock "${lockPath}"`);
    createdIdentity = lockIdentity(opened);
    if (process.platform !== "win32") fs.fchmodSync(descriptor, 0o600);
    const bytes = Buffer.from(`${JSON.stringify(marker)}\n`);
    let offset = 0;
    while (offset < bytes.byteLength) {
      const written = fs.writeSync(descriptor, bytes, offset, bytes.byteLength - offset, null);
      if (written <= 0) throw new Error(`short write while creating "${lockPath}"`);
      offset += written;
    }
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    const current = fs.lstatSync(lockPath);
    if (!sameLockIdentity(current, createdIdentity)) {
      throw new Error(`SQLite restore lock "${lockPath}" changed while it was being created`);
    }
    syncRestoreDirectory(resolvedDbPath);
    return { marker, identity: createdIdentity, depth: 1 };
  } catch (error) {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    if (createdIdentity) {
      try {
        const current = fs.lstatSync(lockPath);
        if (sameLockIdentity(current, createdIdentity)) {
          fs.rmSync(lockPath);
          syncRestoreDirectory(resolvedDbPath);
        }
      } catch {
        // Preserve the original failure. A partial lock blocks startup rather
        // than allowing recovery through uncertain ownership state.
      }
    }
    throw error;
  }
}

type ProcessOwnerMarker = Pick<
  NodeRestoreLockMarker,
  "ownerId" | "nonce" | "pid" | "processStartedAt" | "processStartId"
>;
type RestoreLockOwnerState = { live: boolean; reason: string };

function runningProcessOwnerState(marker: ProcessOwnerMarker): RestoreLockOwnerState {
  try {
    process.kill(marker.pid, 0);
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ESRCH") return { live: false, reason: "owner PID is no longer running" };
    if (code === "EPERM") {
      return { live: true, reason: "owner PID exists but cannot be signaled" };
    }
    return {
      live: true,
      reason: `owner liveness could not be proved (${code ?? "unknown error"})`,
    };
  }

  const currentStartId = processStartId(marker.pid);
  if (marker.processStartId && currentStartId && marker.processStartId !== currentStartId) {
    return { live: false, reason: "owner PID was reused by a different process" };
  }
  if (marker.pid === process.pid) {
    const recordedStart = Date.parse(marker.processStartedAt);
    if (Math.abs(recordedStart - PROCESS_STARTED_AT_MS) > 2_000) {
      return { live: false, reason: "owner PID matches but its process start time does not" };
    }
  }
  return {
    live: true,
    reason:
      marker.processStartId && currentStartId
        ? "owner PID and process start identity are live"
        : "owner PID is live and process start identity is unavailable",
  };
}

function restoreLockOwnerState(
  dbPath: string,
  marker: NodeRestoreLockMarker,
): RestoreLockOwnerState {
  const active = ownedRestoreLocks.get(path.resolve(dbPath));
  if (
    marker.ownerId === PROCESS_OWNER_ID &&
    active?.marker.nonce === marker.nonce &&
    active.marker.pid === marker.pid
  ) {
    return { live: true, reason: "owned by this active process" };
  }
  if (marker.ownerId === PROCESS_OWNER_ID && marker.pid === process.pid) {
    return { live: false, reason: "the current process no longer owns this nonce" };
  }
  return runningProcessOwnerState(marker);
}

function removeStaleRestoreLock(
  dbPath: string,
  stale: { marker: NodeRestoreLockMarker; identity: NodeRestoreLockIdentity },
  reason: string,
): boolean {
  const resolvedDbPath = path.resolve(dbPath);
  const lockPath = getNodeRestoreLockPath(resolvedDbPath);
  // A deterministic exclusive claim (hard link where supported, exclusive
  // copy fallback on Windows/filesystems without links) elects one stale-lock
  // reclaimer. Otherwise two startups can inspect the dead owner and the
  // slower unlink can remove the faster startup's newly acquired lock.
  const reclaimPath = `${lockPath}.reclaim-${stale.marker.nonce}`;
  assertTrustedPathSync(reclaimPath);
  let hardLinkClaim = true;
  try {
    fs.linkSync(lockPath, reclaimPath);
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "EEXIST") return false;
    if (!["EACCES", "EPERM", "ENOTSUP", "ENOSYS", "EXDEV"].includes(code ?? "")) {
      throw error;
    }
    hardLinkClaim = false;
    try {
      fs.copyFileSync(lockPath, reclaimPath, fs.constants.COPYFILE_EXCL);
      if (process.platform !== "win32") fs.chmodSync(reclaimPath, 0o600);
    } catch (copyError) {
      const copyCode = errnoCode(copyError);
      if (copyCode === "ENOENT" || copyCode === "EEXIST") return false;
      throw copyError;
    }
  }

  try {
    const claimed = fs.lstatSync(reclaimPath);
    if (hardLinkClaim && !sameLockIdentity(claimed, stale.identity)) return false;
    const current = parseRestoreLock(resolvedDbPath);
    if (!current) return false;
    if (
      current.identity.dev !== stale.identity.dev ||
      current.identity.ino !== stale.identity.ino ||
      current.marker.nonce !== stale.marker.nonce ||
      current.marker.ownerId !== stale.marker.ownerId
    ) {
      return false;
    }
    const owner = restoreLockOwnerState(resolvedDbPath, current.marker);
    if (owner.live) return false;

    fs.rmSync(lockPath);
    syncRestoreDirectory(resolvedDbPath);
    recordDiagnostic(
      "storage",
      "Reclaimed a stale SQLite restore ownership lock",
      {
        databasePath: resolvedDbPath,
        lockPath,
        ownerId: stale.marker.ownerId,
        pid: stale.marker.pid,
        startedAt: stale.marker.startedAt,
        reason,
      },
      "warn",
    );
    return true;
  } finally {
    try {
      fs.rmSync(reclaimPath, { force: true });
      syncRestoreDirectory(resolvedDbPath);
    } catch {
      // The authoritative lock path remains absent or owned by a newer process.
      // A retained claim is inert and causes later stale reclamation to fail
      // closed rather than risking deletion of that newer owner's lock.
    }
  }
}

function sleepSync(milliseconds: number): void {
  if (milliseconds <= 0) return;
  const signal = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(signal, 0, 0, milliseconds);
}

function assertOwnedRestoreLock(dbPath: string, owned: OwnedNodeRestoreLock): void {
  const resolvedDbPath = path.resolve(dbPath);
  const current = parseRestoreLock(resolvedDbPath);
  if (
    !current ||
    current.marker.ownerId !== owned.marker.ownerId ||
    current.marker.nonce !== owned.marker.nonce ||
    current.identity.dev !== owned.identity.dev ||
    current.identity.ino !== owned.identity.ino
  ) {
    throw new Error(
      `SQLite restore ownership lock "${getNodeRestoreLockPath(resolvedDbPath)}" was lost or replaced; refusing database file operations`,
    );
  }
}

function acquireRestoreLock(
  dbPath: string,
  purpose: NodeRestoreLockPurpose,
  options: NodeRestoreLockOptions = {},
): OwnedNodeRestoreLock {
  const resolvedDbPath = path.resolve(dbPath);
  const databaseDirectory = path.dirname(resolvedDbPath);
  if (fs.existsSync(databaseDirectory)) {
    // Startup must not chmod the database parent before the existing DB/WAL/SHM
    // set receives its all-or-nothing privacy preflight in getDb().
    assertTrustedPathSync(getNodeRestoreLockPath(resolvedDbPath));
  } else {
    ensurePrivateDirectorySync(databaseDirectory);
  }
  const nested = ownedRestoreLocks.get(resolvedDbPath);
  if (nested) {
    assertOwnedRestoreLock(resolvedDbPath, nested);
    nested.depth += 1;
    return nested;
  }

  const waitMs = Math.max(0, options.waitMs ?? NODE_RESTORE_LOCK_WAIT_MS);
  const deadline = process.hrtime.bigint() + BigInt(Math.ceil(waitMs * 1_000_000));
  let lastLive:
    | { marker: NodeRestoreLockMarker; identity: NodeRestoreLockIdentity; reason: string }
    | undefined;

  while (true) {
    try {
      const owned = createRestoreLock(resolvedDbPath, purpose);
      ownedRestoreLocks.set(resolvedDbPath, owned);
      return owned;
    } catch (error) {
      if (errnoCode(error) !== "EEXIST") throw error;
    }

    const existing = parseRestoreLock(resolvedDbPath);
    if (!existing) continue;
    const owner = restoreLockOwnerState(resolvedDbPath, existing.marker);
    if (!owner.live) {
      const reclaimed = removeStaleRestoreLock(resolvedDbPath, existing, owner.reason);
      if (!reclaimed) {
        const remainingNanoseconds = deadline - process.hrtime.bigint();
        if (remainingNanoseconds <= 0) {
          lastLive = {
            ...existing,
            reason: `stale owner was proven but another reclaimer did not finish (${owner.reason})`,
          };
          break;
        }
        sleepSync(RESTORE_LOCK_POLL_MS);
      }
      continue;
    }
    lastLive = { ...existing, reason: owner.reason };

    const remainingNanoseconds = deadline - process.hrtime.bigint();
    if (remainingNanoseconds <= 0) break;
    const remainingMilliseconds = Number(remainingNanoseconds / 1_000_000n);
    sleepSync(Math.min(RESTORE_LOCK_POLL_MS, Math.max(1, remainingMilliseconds)));
  }

  const lockPath = getNodeRestoreLockPath(resolvedDbPath);
  const marker = lastLive?.marker;
  const detail = marker
    ? `purpose=${marker.purpose}, pid=${marker.pid}, owner=${marker.ownerId}, nonce=${marker.nonce}, processStartedAt=${marker.processStartedAt}, lockStartedAt=${marker.startedAt}, liveness=${lastLive?.reason}`
    : "owner details changed during the bounded wait";
  recordDiagnostic(
    "storage",
    "SQLite restore ownership lock is held by a live process; startup failed closed",
    { databasePath: resolvedDbPath, lockPath, waitMs, owner: detail },
    "error",
  );
  throw new Error(
    `SQLite restore ownership lock "${lockPath}" is held by a live process (${detail}). Waited ${waitMs}ms; refusing marker recovery, database startup, and migrations. Stop the owning Junban process or wait for its restore/startup operation to finish.`,
  );
}

function releaseRestoreLock(dbPath: string, owned: OwnedNodeRestoreLock): void {
  const resolvedDbPath = path.resolve(dbPath);
  const active = ownedRestoreLocks.get(resolvedDbPath);
  if (active !== owned) {
    throw new Error(`Refusing to release an unowned SQLite restore lock for "${resolvedDbPath}"`);
  }
  if (owned.depth > 1) {
    owned.depth -= 1;
    return;
  }

  assertOwnedRestoreLock(resolvedDbPath, owned);
  fs.rmSync(getNodeRestoreLockPath(resolvedDbPath));
  syncRestoreDirectory(resolvedDbPath);
  ownedRestoreLocks.delete(resolvedDbPath);
}

/**
 * Serialize restore/recovery with database open and migration boundaries. Calls
 * are re-entrant within this process and exclusive across processes.
 */
export function withNodeRestoreLock<T>(
  dbPath: string,
  purpose: NodeRestoreLockPurpose,
  operation: () => T,
  options: NodeRestoreLockOptions = {},
): T {
  if (dbPath === ":memory:") return operation();
  const resolvedDbPath = path.resolve(dbPath);
  const owned = acquireRestoreLock(resolvedDbPath, purpose, options);
  let result: T;
  try {
    result = operation();
  } catch (error) {
    try {
      releaseRestoreLock(resolvedDbPath, owned);
    } catch (releaseError) {
      throw new AggregateError(
        [error, releaseError],
        `SQLite operation failed and its restore ownership lock could not be released for "${resolvedDbPath}"`,
      );
    }
    throw error;
  }
  releaseRestoreLock(resolvedDbPath, owned);
  return result;
}

function syncLiveConnectionLeaseDirectory(dbPath: string): void {
  if (!directoryFsyncSupported()) return;
  const directory = getNodeLiveConnectionLeaseDirectory(dbPath);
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

function ensureLiveConnectionLeaseDirectory(dbPath: string): string {
  const directory = getNodeLiveConnectionLeaseDirectory(dbPath);
  const existed = fs.existsSync(directory);
  ensurePrivateDirectorySync(directory);
  if (!existed) syncRestoreDirectory(dbPath);
  return directory;
}

function invalidLiveConnectionLeaseError(
  leasePath: string,
  detail: string,
  cause?: unknown,
): Error {
  const message = `SQLite live connection lease "${leasePath}" is ${detail}. Preserve the lease directory, database, WAL/SHM, restore lock, marker, and restore artifacts; refusing explicit restore and marked recovery.`;
  recordDiagnostic(
    "storage",
    "SQLite live connection lease is invalid; restore was blocked",
    { leasePath, error: detail },
    "error",
  );
  return new Error(message, cause === undefined ? undefined : { cause });
}

function parseLiveConnectionLease(
  dbPath: string,
  leasePath: string,
): { marker: NodeLiveConnectionLeaseMarker; identity: NodeRestoreLockIdentity } | null {
  const resolvedDbPath = path.resolve(dbPath);
  const match = LIVE_CONNECTION_LEASE_FILE_PATTERN.exec(path.basename(leasePath));
  if (!match) throw invalidLiveConnectionLeaseError(leasePath, "named unexpectedly");

  let stats: fs.Stats;
  let parsed: unknown;
  try {
    stats = fs.lstatSync(leasePath);
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw invalidLiveConnectionLeaseError(leasePath, "not a trusted regular file");
    }
    parsed = JSON.parse(String(readPrivateFileSync(leasePath, "utf8")));
    const current = fs.lstatSync(leasePath);
    if (!sameLockIdentity(current, lockIdentity(stats))) {
      throw invalidLiveConnectionLeaseError(leasePath, "changed while it was being read");
    }
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return null;
    if (error instanceof Error && error.message.includes("SQLite live connection lease")) {
      throw error;
    }
    throw invalidLiveConnectionLeaseError(leasePath, "unreadable or malformed", error);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw invalidLiveConnectionLeaseError(leasePath, "malformed");
  }
  const value = parsed as Record<string, unknown>;
  const expectedKeys = [
    "databasePath",
    "kind",
    "nonce",
    "ownerId",
    "pid",
    "processStartId",
    "processStartedAt",
    "startedAt",
    "version",
  ];
  const processStartedAt =
    typeof value.processStartedAt === "string" ? Date.parse(value.processStartedAt) : Number.NaN;
  const startedAt = typeof value.startedAt === "string" ? Date.parse(value.startedAt) : Number.NaN;
  if (
    !exactObjectKeys(value, expectedKeys) ||
    value.version !== 1 ||
    value.kind !== "better-sqlite3-live-connection" ||
    typeof value.databasePath !== "string" ||
    path.resolve(value.databasePath) !== resolvedDbPath ||
    typeof value.ownerId !== "string" ||
    !RESTORE_LOCK_ID_PATTERN.test(value.ownerId) ||
    typeof value.nonce !== "string" ||
    !RESTORE_LOCK_ID_PATTERN.test(value.nonce) ||
    value.nonce !== match[1] ||
    typeof value.pid !== "number" ||
    !Number.isSafeInteger(value.pid) ||
    value.pid <= 0 ||
    typeof value.processStartedAt !== "string" ||
    !Number.isFinite(processStartedAt) ||
    typeof value.startedAt !== "string" ||
    !Number.isFinite(startedAt) ||
    startedAt + 1_000 < processStartedAt ||
    (value.processStartId !== null &&
      (typeof value.processStartId !== "string" ||
        value.processStartId.length === 0 ||
        value.processStartId.length > 512))
  ) {
    throw invalidLiveConnectionLeaseError(leasePath, "an unsupported or corrupt shape");
  }

  return {
    marker: value as NodeLiveConnectionLeaseMarker,
    identity: lockIdentity(stats),
  };
}

function readLiveConnectionLeaseRecords(dbPath: string): Array<{
  leasePath: string;
  marker: NodeLiveConnectionLeaseMarker;
  identity: NodeRestoreLockIdentity;
}> {
  const resolvedDbPath = path.resolve(dbPath);
  const directory = getNodeLiveConnectionLeaseDirectory(resolvedDbPath);
  if (!fs.existsSync(directory)) return [];
  ensurePrivateDirectorySync(directory);

  const records: Array<{
    leasePath: string;
    marker: NodeLiveConnectionLeaseMarker;
    identity: NodeRestoreLockIdentity;
  }> = [];
  for (const entry of fs.readdirSync(directory)) {
    const leasePath = path.join(directory, entry);
    const parsed = parseLiveConnectionLease(resolvedDbPath, leasePath);
    if (parsed) records.push({ leasePath, ...parsed });
  }
  return records;
}

function liveConnectionLeaseOwnerState(
  dbPath: string,
  marker: NodeLiveConnectionLeaseMarker,
): RestoreLockOwnerState {
  const active = ownedLiveConnectionLeases.get(path.resolve(dbPath));
  if (
    marker.ownerId === PROCESS_OWNER_ID &&
    active?.marker.nonce === marker.nonce &&
    active.marker.pid === marker.pid
  ) {
    return { live: true, reason: "owned by this process's cached connection" };
  }
  if (marker.ownerId === PROCESS_OWNER_ID && marker.pid === process.pid) {
    return { live: false, reason: "the current process no longer references this lease nonce" };
  }
  return runningProcessOwnerState(marker);
}

function assertOwnedLiveConnectionLease(dbPath: string, owned: OwnedNodeLiveConnectionLease): void {
  const current = parseLiveConnectionLease(dbPath, owned.leasePath);
  if (
    !current ||
    current.marker.ownerId !== owned.marker.ownerId ||
    current.marker.nonce !== owned.marker.nonce ||
    current.identity.dev !== owned.identity.dev ||
    current.identity.ino !== owned.identity.ino
  ) {
    throw new Error(
      `SQLite live connection lease "${owned.leasePath}" was lost or replaced; refusing to continue with untracked connection ownership`,
    );
  }
}

function createLiveConnectionLeaseOwned(dbPath: string): OwnedNodeLiveConnectionLease {
  const resolvedDbPath = path.resolve(dbPath);
  const restoreLock = ownedRestoreLocks.get(resolvedDbPath);
  if (!restoreLock) {
    throw new Error(
      `Refusing to acquire a SQLite live connection lease for "${resolvedDbPath}" outside its startup lock`,
    );
  }
  assertOwnedRestoreLock(resolvedDbPath, restoreLock);

  const directory = ensureLiveConnectionLeaseDirectory(resolvedDbPath);
  const marker: NodeLiveConnectionLeaseMarker = {
    version: 1,
    kind: "better-sqlite3-live-connection",
    databasePath: resolvedDbPath,
    ownerId: PROCESS_OWNER_ID,
    nonce: randomBytes(16).toString("hex"),
    pid: process.pid,
    processStartedAt: PROCESS_STARTED_AT,
    processStartId: processStartId(process.pid),
    startedAt: new Date().toISOString(),
  };
  const leasePath = path.join(directory, `${marker.nonce}.lease.json`);
  const noFollow = process.platform === "win32" ? 0 : (fs.constants.O_NOFOLLOW ?? 0);
  let descriptor: number | undefined;
  let createdIdentity: NodeRestoreLockIdentity | undefined;
  try {
    assertTrustedPathSync(leasePath);
    descriptor = fs.openSync(
      leasePath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollow,
      0o600,
    );
    const opened = fs.fstatSync(descriptor);
    if (!opened.isFile()) {
      throw new Error(`Refusing non-file SQLite live connection lease "${leasePath}"`);
    }
    createdIdentity = lockIdentity(opened);
    if (process.platform !== "win32") fs.fchmodSync(descriptor, 0o600);
    const bytes = Buffer.from(`${JSON.stringify(marker)}\n`);
    let offset = 0;
    while (offset < bytes.byteLength) {
      const written = fs.writeSync(descriptor, bytes, offset, bytes.byteLength - offset, null);
      if (written <= 0) throw new Error(`short write while creating "${leasePath}"`);
      offset += written;
    }
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    const current = fs.lstatSync(leasePath);
    if (!sameLockIdentity(current, createdIdentity)) {
      throw new Error(`SQLite live connection lease "${leasePath}" changed while being created`);
    }
    syncLiveConnectionLeaseDirectory(resolvedDbPath);
    return { marker, identity: createdIdentity, leasePath, references: 1 };
  } catch (error) {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    if (createdIdentity) {
      try {
        const current = fs.lstatSync(leasePath);
        if (sameLockIdentity(current, createdIdentity)) {
          fs.rmSync(leasePath);
          syncLiveConnectionLeaseDirectory(resolvedDbPath);
        }
      } catch {
        // Preserve the original failure. Any uncertain lease record blocks a
        // later restore instead of allowing replacement through ambiguity.
      }
    }
    throw error;
  }
}

function acquireLiveConnectionLeaseOwned(dbPath: string): OwnedNodeLiveConnectionLease {
  const resolvedDbPath = path.resolve(dbPath);
  const active = ownedLiveConnectionLeases.get(resolvedDbPath);
  if (active) {
    assertOwnedLiveConnectionLease(resolvedDbPath, active);
    active.references += 1;
    return active;
  }
  reclaimStaleLiveConnectionLeases(resolvedDbPath);
  const owned = createLiveConnectionLeaseOwned(resolvedDbPath);
  ownedLiveConnectionLeases.set(resolvedDbPath, owned);
  return owned;
}

function releaseLiveConnectionLeaseOwned(
  dbPath: string,
  owned: OwnedNodeLiveConnectionLease,
): void {
  const resolvedDbPath = path.resolve(dbPath);
  const active = ownedLiveConnectionLeases.get(resolvedDbPath);
  if (active !== owned) {
    throw new Error(
      `Refusing to release an unowned SQLite live connection lease for "${resolvedDbPath}"`,
    );
  }
  if (owned.references > 1) {
    owned.references -= 1;
    return;
  }

  assertOwnedLiveConnectionLease(resolvedDbPath, owned);
  fs.rmSync(owned.leasePath);
  syncLiveConnectionLeaseDirectory(resolvedDbPath);
  ownedLiveConnectionLeases.delete(resolvedDbPath);
}

/**
 * Retain one durable, cross-process-visible lease for a live better-sqlite3
 * connection. Same-process callers share its owner record by reference count.
 */
export function acquireNodeLiveConnectionLease(dbPath: string): NodeLiveConnectionLease {
  if (dbPath === ":memory:") {
    return {
      databasePath: dbPath,
      leasePath: "",
      nonce: "",
      release: () => undefined,
    };
  }
  const resolvedDbPath = path.resolve(dbPath);
  const owned = withNodeRestoreLock(resolvedDbPath, "startup", () =>
    acquireLiveConnectionLeaseOwned(resolvedDbPath),
  );
  let released = false;
  return {
    databasePath: resolvedDbPath,
    leasePath: owned.leasePath,
    nonce: owned.marker.nonce,
    release: () => {
      if (released) return;
      releaseLiveConnectionLeaseOwned(resolvedDbPath, owned);
      released = true;
    },
  };
}

export function inspectNodeLiveConnectionLeases(dbPath: string): NodeLiveConnectionLeaseStatus[] {
  if (dbPath === ":memory:") return [];
  const resolvedDbPath = path.resolve(dbPath);
  return readLiveConnectionLeaseRecords(resolvedDbPath).map(({ leasePath, marker }) => {
    const owner = liveConnectionLeaseOwnerState(resolvedDbPath, marker);
    return {
      leasePath,
      ownerId: marker.ownerId,
      nonce: marker.nonce,
      pid: marker.pid,
      processStartedAt: marker.processStartedAt,
      processStartId: marker.processStartId,
      startedAt: marker.startedAt,
      live: owner.live,
      reason: owner.reason,
    };
  });
}

function removeStaleLiveConnectionLease(
  dbPath: string,
  stale: {
    leasePath: string;
    marker: NodeLiveConnectionLeaseMarker;
    identity: NodeRestoreLockIdentity;
  },
  reason: string,
): boolean {
  const resolvedDbPath = path.resolve(dbPath);
  const current = parseLiveConnectionLease(resolvedDbPath, stale.leasePath);
  if (!current) return true;
  if (
    current.identity.dev !== stale.identity.dev ||
    current.identity.ino !== stale.identity.ino ||
    current.marker.ownerId !== stale.marker.ownerId ||
    current.marker.nonce !== stale.marker.nonce
  ) {
    return false;
  }
  if (liveConnectionLeaseOwnerState(resolvedDbPath, current.marker).live) return false;

  try {
    fs.rmSync(stale.leasePath);
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") throw error;
  }
  syncLiveConnectionLeaseDirectory(resolvedDbPath);
  recordDiagnostic(
    "storage",
    "Reclaimed a stale SQLite live connection lease",
    {
      databasePath: resolvedDbPath,
      leasePath: stale.leasePath,
      ownerId: stale.marker.ownerId,
      pid: stale.marker.pid,
      startedAt: stale.marker.startedAt,
      reason,
    },
    "warn",
  );
  return true;
}

function reclaimStaleLiveConnectionLeases(dbPath: string): void {
  const resolvedDbPath = path.resolve(dbPath);
  for (const record of readLiveConnectionLeaseRecords(resolvedDbPath)) {
    const owner = liveConnectionLeaseOwnerState(resolvedDbPath, record.marker);
    if (!owner.live) removeStaleLiveConnectionLease(resolvedDbPath, record, owner.reason);
  }
}

function assertNoLiveConnectionLeases(dbPath: string, operation: "restore" | "recovery"): void {
  const resolvedDbPath = path.resolve(dbPath);
  const live: Array<{
    leasePath: string;
    marker: NodeLiveConnectionLeaseMarker;
    reason: string;
  }> = [];

  for (const record of readLiveConnectionLeaseRecords(resolvedDbPath)) {
    const owner = liveConnectionLeaseOwnerState(resolvedDbPath, record.marker);
    if (owner.live) {
      live.push({ leasePath: record.leasePath, marker: record.marker, reason: owner.reason });
      continue;
    }
    if (!removeStaleLiveConnectionLease(resolvedDbPath, record, owner.reason)) {
      live.push({
        leasePath: record.leasePath,
        marker: record.marker,
        reason: `stale ownership changed while being reclaimed (${owner.reason})`,
      });
    }
  }

  if (live.length === 0) return;
  const ownerDetails = live
    .slice(0, 5)
    .map(
      ({ leasePath, marker, reason }) =>
        `lease=${leasePath}, pid=${marker.pid}, owner=${marker.ownerId}, nonce=${marker.nonce}, processStartedAt=${marker.processStartedAt}, leaseStartedAt=${marker.startedAt}, liveness=${reason}`,
    )
    .join("; ");
  recordDiagnostic(
    "storage",
    "SQLite restore refused because live database connections remain",
    {
      databasePath: resolvedDbPath,
      operation,
      liveLeaseCount: live.length,
      owners: ownerDetails,
    },
    "error",
  );
  throw new Error(
    `SQLite ${operation} refused because ${live.length} live connection lease(s) exist for "${resolvedDbPath}" (${ownerDetails}). Close every Junban server, CLI, MCP, and development backend using this database before restoring it.`,
  );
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
  if (!directoryFsyncSupported()) return;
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

function recoverInterruptedNodeRestoreOwned(dbPath: string): NodeRestoreRecoveryResult {
  const resolvedDbPath = path.resolve(dbPath);
  const owned = ownedRestoreLocks.get(resolvedDbPath);
  if (!owned) {
    throw new Error(
      `Refusing SQLite restore marker recovery for "${resolvedDbPath}" without its ownership lock`,
    );
  }
  assertOwnedRestoreLock(resolvedDbPath, owned);

  const marker = parseRestoreMarker(resolvedDbPath);
  if (!marker) return "none";
  assertNoLiveConnectionLeases(resolvedDbPath, "recovery");
  assertOwnedRestoreLock(resolvedDbPath, owned);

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

/**
 * Complete or roll back a restore interrupted after its durable marker was
 * written. Recovery first owns the per-database cross-process lock and never
 * interprets an active restore's marker as abandoned.
 */
export function recoverInterruptedNodeRestore(
  dbPath: string,
  options: NodeRestoreLockOptions = {},
): NodeRestoreRecoveryResult {
  if (dbPath === ":memory:") return "none";
  return withNodeRestoreLock(
    dbPath,
    "recovery",
    () => recoverInterruptedNodeRestoreOwned(dbPath),
    options,
  );
}

function performRestoreOperation<T>(dbPath: string, operation: () => T): T {
  const resolvedDbPath = path.resolve(dbPath);
  const owned = ownedRestoreLocks.get(resolvedDbPath);
  if (!owned) {
    throw new Error(`Refusing SQLite restore operation for "${resolvedDbPath}" without its lock`);
  }
  assertOwnedRestoreLock(resolvedDbPath, owned);
  try {
    return operation();
  } catch (error) {
    try {
      recoverInterruptedNodeRestoreOwned(resolvedDbPath);
    } catch (recoveryError) {
      throw new AggregateError(
        [error, recoveryError],
        `SQLite restore failed and automatic protocol recovery could not complete. Preserve "${getNodeRestoreMarkerPath(dbPath)}", "${getNodeRestoreLockPath(dbPath)}", the database, WAL/SHM, and restore artifacts for operator recovery.`,
      );
    }
    throw error;
  }
}

/**
 * Restore an explicitly selected snapshot as one recoverable main/WAL/SHM set.
 * A durable live-connection lease check enforces that no process has the target
 * database open before any restore marker or database component is changed.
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

  return withNodeRestoreLock(
    resolvedDbPath,
    "restore",
    () => {
      ensurePrivateDirectorySync(path.dirname(resolvedDbPath));
      assertNoLiveConnectionLeases(resolvedDbPath, "restore");
      recoverInterruptedNodeRestoreOwned(resolvedDbPath);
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
    },
    { waitMs: options.lockWaitMs },
  );
}

export function nodeMigrationRollbackCommand(dbPath: string, backupPath: string): string {
  const quote = (value: string): string => `"${value.replace(/["\\$`]/g, "\\$&")}"`;
  return `pnpm cli -- recovery restore ${quote(backupPath)} --db ${quote(path.resolve(dbPath))}`;
}
