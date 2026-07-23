import Database from "better-sqlite3";
import { closeSync, unlinkSync } from "node:fs";
import { chmod, lstat, open, readFile, rm } from "node:fs/promises";
import path from "node:path";

export const DESKTOP_OWNER_LOCK_ENV = "JUNBAN_DESKTOP_OWNER_LOCK" as const;
const OWNER_LOCK_FORMAT = "junban-desktop-owner" as const;
const OWNER_LOCK_VERSION = 1 as const;
const OWNER_LOCK_MAX_BYTES = 1024;

interface OwnerMarker {
  format: typeof OWNER_LOCK_FORMAT;
  version: typeof OWNER_LOCK_VERSION;
  pid: number;
  buildVersion: string;
}

export interface DesktopOwnerLock {
  release: () => Promise<void>;
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  return Object.keys(value).length === expected.length && expected.every((key) => key in value);
}

function parseMarker(value: unknown): OwnerMarker {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !exactKeys(value as Record<string, unknown>, ["format", "version", "pid", "buildVersion"])
  ) {
    throw new Error("DESKTOP_OWNER_LOCK_INVALID");
  }
  const marker = value as Record<string, unknown>;
  if (
    marker.format !== OWNER_LOCK_FORMAT ||
    marker.version !== OWNER_LOCK_VERSION ||
    !Number.isSafeInteger(marker.pid) ||
    Number(marker.pid) <= 0 ||
    typeof marker.buildVersion !== "string" ||
    !/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/.test(marker.buildVersion)
  ) {
    throw new Error("DESKTOP_OWNER_LOCK_INVALID");
  }
  return marker as unknown as OwnerMarker;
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

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function validateLockPath(value: string | undefined): string {
  if (!value || value.length > 4096 || value.includes("\0") || !path.isAbsolute(value)) {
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

async function removeDeadOwner(lockPath: string): Promise<boolean> {
  let details;
  try {
    details = await lstat(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw new Error("DESKTOP_OWNER_LOCK_INVALID");
  }
  if (!details.isFile() || details.isSymbolicLink() || details.size > OWNER_LOCK_MAX_BYTES) {
    throw new Error("DESKTOP_OWNER_LOCK_INVALID");
  }
  let marker: OwnerMarker;
  try {
    marker = parseMarker(JSON.parse(await readFile(lockPath, "utf8")) as unknown);
  } catch {
    throw new Error("DESKTOP_OWNER_LOCK_INVALID");
  }
  if (processIsAlive(marker.pid)) return false;
  await rm(lockPath);
  await syncDirectory(path.dirname(lockPath));
  return true;
}

export async function acquireDesktopOwnerLockAtPath(
  configured: string,
  buildVersion: string,
): Promise<DesktopOwnerLock> {
  const lockPath = validateLockPath(configured);
  const directory = path.dirname(lockPath);
  const processGuard = await acquireProcessGuard(lockPath);
  let guardTransferred = false;

  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const handle = await open(lockPath, "wx", 0o600);
        const marker: OwnerMarker = {
          format: OWNER_LOCK_FORMAT,
          version: OWNER_LOCK_VERSION,
          pid: process.pid,
          buildVersion,
        };
        try {
          await handle.writeFile(`${JSON.stringify(marker)}\n`);
          await handle.sync();
          await syncDirectory(directory);
        } catch (error) {
          await handle.close().catch(() => undefined);
          await rm(lockPath, { force: true }).catch(() => undefined);
          throw error;
        }
        let released = false;
        const releaseAtExit = (): void => {
          if (released) return;
          released = true;
          try {
            closeSync(handle.fd);
          } catch {
            // Best effort during process teardown.
          }
          try {
            unlinkSync(lockPath);
          } catch {
            // A stale marker remains fail-closed and is reclaimed only after PID validation.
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
              await handle.close();
              await rm(lockPath, { force: true });
              await syncDirectory(directory);
            } finally {
              releaseProcessGuard(processGuard);
            }
          },
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (!(await removeDeadOwner(lockPath))) throw new Error("DESKTOP_OWNER_ACTIVE");
      }
    }
    throw new Error("DESKTOP_OWNER_LOCK_RACE");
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
