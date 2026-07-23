import Database from "better-sqlite3";
import { lstatSync, readFileSync, unlinkSync } from "node:fs";
import { chmod, lstat, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";

export const DESKTOP_OWNER_LOCK_ENV = "JUNBAN_DESKTOP_OWNER_LOCK" as const;
const OWNER_LOCK_FORMAT = "junban-desktop-owner" as const;
const OWNER_LOCK_VERSION = 1 as const;
const OWNER_LOCK_MAX_BYTES = 1024;
const OWNER_LOCK_TEMP_SUFFIX = ".tmp";

interface OwnerMarker {
  format: typeof OWNER_LOCK_FORMAT;
  version: typeof OWNER_LOCK_VERSION;
  pid: number;
  buildVersion: string;
}

export interface DesktopOwnerLock {
  release: () => Promise<void>;
}

async function syncDirectory(directory: string): Promise<void> {
  if (process.platform === "win32") return;
  const handle = await open(directory, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function validateLockPath(value: string | undefined): string {
  if (
    !value ||
    Buffer.byteLength(value, "utf8") > 4096 ||
    value.includes("\0") ||
    !path.isAbsolute(value)
  ) {
    throw new Error("DESKTOP_OWNER_LOCK_PATH_INVALID");
  }
  return path.resolve(value);
}

async function acquireProcessGuard(lockPath: string): Promise<Database.Database> {
  const guardPath = `${lockPath}.sqlite`;
  try {
    const details = await lstat(guardPath);
    if (!details.isFile() || details.isSymbolicLink()) {
      throw new Error("DESKTOP_OWNER_LOCK_INVALID");
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  let database: Database.Database | null = null;
  try {
    database = new Database(guardPath, { timeout: 0 });
    database.pragma("journal_mode = DELETE");
    database.exec("CREATE TABLE IF NOT EXISTS owner_guard (id INTEGER PRIMARY KEY CHECK (id = 1))");
    database.exec("BEGIN EXCLUSIVE");
    if (process.platform !== "win32") await chmod(guardPath, 0o600);
    return database;
  } catch (error) {
    database?.close();
    if (
      error instanceof Error &&
      (error.message.includes("database is locked") || error.message.includes("database is busy"))
    ) {
      throw new Error("DESKTOP_OWNER_ACTIVE");
    }
    throw new Error("DESKTOP_OWNER_LOCK_INVALID");
  }
}

function releaseProcessGuard(database: Database.Database): void {
  try {
    if (database.inTransaction) database.exec("ROLLBACK");
  } finally {
    database.close();
  }
}

async function inspectStaleDiagnostic(filePath: string): Promise<boolean> {
  try {
    const details = await lstat(filePath);
    if (!details.isFile() || details.isSymbolicLink() || details.size > OWNER_LOCK_MAX_BYTES) {
      throw new Error("DESKTOP_OWNER_LOCK_INVALID");
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    if (error instanceof Error && error.message === "DESKTOP_OWNER_LOCK_INVALID") throw error;
    throw new Error("DESKTOP_OWNER_LOCK_INVALID");
  }
}

/**
 * BEGIN EXCLUSIVE is the ownership authority. Once it succeeds no conforming
 * owner exists, so bounded plain marker bytes (including partial JSON or a PID
 * reused by another process) are stale diagnostics rather than ownership.
 */
async function removeStaleDiagnostics(lockPath: string): Promise<void> {
  const temporaryPath = `${lockPath}${OWNER_LOCK_TEMP_SUFFIX}`;
  const [hasMarker, hasTemporary] = await Promise.all([
    inspectStaleDiagnostic(lockPath),
    inspectStaleDiagnostic(temporaryPath),
  ]);
  if (hasMarker) await rm(lockPath);
  if (hasTemporary) await rm(temporaryPath);
  if (hasMarker || hasTemporary) await syncDirectory(path.dirname(lockPath));
}

async function publishDiagnosticMarker(lockPath: string, markerBytes: Buffer): Promise<void> {
  const temporaryPath = `${lockPath}${OWNER_LOCK_TEMP_SUFFIX}`;
  let handle;
  try {
    handle = await open(temporaryPath, "wx", 0o600);
    await handle.writeFile(markerBytes);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporaryPath, lockPath);
    await syncDirectory(path.dirname(lockPath));
  } catch (error) {
    await handle?.close().catch(() => undefined);
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function removeOwnDiagnostic(lockPath: string, markerBytes: Buffer): Promise<void> {
  try {
    if (!(await inspectStaleDiagnostic(lockPath))) return;
    if (!Buffer.from(await readFile(lockPath)).equals(markerBytes)) return;
    await rm(lockPath);
    await syncDirectory(path.dirname(lockPath));
  } catch {
    // The SQLite guard is still released. An unsafe or replaced diagnostic is
    // intentionally left for the next guarded acquisition to reject.
  }
}

export async function acquireDesktopOwnerLockAtPath(
  configured: string,
  buildVersion: string,
): Promise<DesktopOwnerLock> {
  const lockPath = validateLockPath(configured);
  if (
    Buffer.byteLength(buildVersion, "utf8") > 128 ||
    !/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/.test(buildVersion)
  ) {
    throw new Error("DESKTOP_OWNER_LOCK_INVALID");
  }
  const processGuard = await acquireProcessGuard(lockPath);
  let guardTransferred = false;

  try {
    await removeStaleDiagnostics(lockPath);
    const marker: OwnerMarker = {
      format: OWNER_LOCK_FORMAT,
      version: OWNER_LOCK_VERSION,
      pid: process.pid,
      buildVersion,
    };
    const markerBytes = Buffer.from(`${JSON.stringify(marker)}\n`);
    if (markerBytes.byteLength > OWNER_LOCK_MAX_BYTES) {
      throw new Error("DESKTOP_OWNER_LOCK_INVALID");
    }
    await publishDiagnosticMarker(lockPath, markerBytes);

    let released = false;
    const releaseAtExit = (): void => {
      if (released) return;
      released = true;
      try {
        const details = lstatSync(lockPath);
        if (
          details.isFile() &&
          !details.isSymbolicLink() &&
          details.size <= OWNER_LOCK_MAX_BYTES &&
          readFileSync(lockPath).equals(markerBytes)
        ) {
          unlinkSync(lockPath);
        }
      } catch {
        // Best effort during process teardown; stale diagnostics are reclaimed
        // only after a later owner acquires the SQLite guard.
      }
      try {
        releaseProcessGuard(processGuard);
      } catch {
        // The OS releases SQLite locks when the process exits.
      }
    };
    process.once("exit", releaseAtExit);
    guardTransferred = true;
    return {
      release: async () => {
        if (released) return;
        released = true;
        process.off("exit", releaseAtExit);
        try {
          await removeOwnDiagnostic(lockPath, markerBytes);
        } finally {
          releaseProcessGuard(processGuard);
        }
      },
    };
  } finally {
    if (!guardTransferred) releaseProcessGuard(processGuard);
  }
}

export async function acquireDesktopOwnerLock(
  source: NodeJS.ProcessEnv,
  buildVersion: string,
): Promise<DesktopOwnerLock | null> {
  const configured = source[DESKTOP_OWNER_LOCK_ENV];
  if (configured === undefined) return null;
  return acquireDesktopOwnerLockAtPath(configured, buildVersion);
}
