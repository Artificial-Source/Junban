import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sql } from "drizzle-orm";
import Database from "better-sqlite3";
import { getDb, resetDbConnectionForTests } from "../../src/db/client.js";
import {
  createNodeMigrationBackup,
  getNodeRestoreLockPath,
  getNodeRestoreMarkerPath,
  inspectNodeLiveConnectionLeases,
  restoreNodeMigrationBackup,
} from "../../src/db/migration-backup.js";

const tempDirs: string[] = [];
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const restoreOwnerFixture = path.join(__dirname, "fixtures", "node-restore-owner.ts");
const liveConnectionOwnerFixture = path.join(
  __dirname,
  "fixtures",
  "node-live-connection-owner.ts",
);

async function waitForFile(
  filePath: string,
  child: ChildProcess,
  stderr: () => string,
): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!fs.existsSync(filePath)) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Restore owner exited before becoming ready: ${stderr()}`);
    }
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${filePath}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function killChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
}

async function waitForChildExit(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await once(child, "exit");
}

function spawnLiveConnectionOwner(
  dbPath: string,
  readyPath: string,
  shutdownPath?: string,
): { child: ChildProcess; stderr: () => string } {
  let childStderr = "";
  const args = ["--import", "tsx", liveConnectionOwnerFixture, dbPath, readyPath];
  if (shutdownPath) args.push(shutdownPath);
  const child = spawn(process.execPath, args, { stdio: ["ignore", "ignore", "pipe"] });
  child.stderr?.on("data", (chunk) => {
    childStderr += String(chunk);
  });
  return { child, stderr: () => childStderr };
}

function createRecoverableDatabase(name: string): { dbPath: string; backupPath: string } {
  const dbPath = makeTempDbPath(name);
  const native = new Database(dbPath);
  try {
    native.exec("CREATE TABLE lease_test (value TEXT); INSERT INTO lease_test VALUES ('snapshot')");
    const backupPath = createNodeMigrationBackup(native, dbPath);
    native.exec("UPDATE lease_test SET value = 'current'");
    return { dbPath, backupPath };
  } finally {
    native.close();
  }
}

function makeTempDbPath(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-db-client-test-"));
  tempDirs.push(dir);
  return path.join(dir, name);
}

afterEach(() => {
  resetDbConnectionForTests();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("db client singleton path handling", () => {
  it("reuses the same connection and one live lease for the same path", () => {
    const dbPath = makeTempDbPath("same.sqlite");

    const first = getDb(dbPath);
    const second = getDb(dbPath);

    expect(second).toBe(first);
    const leases = inspectNodeLiveConnectionLeases(dbPath);
    expect(leases).toHaveLength(1);
    expect(leases[0]).toMatchObject({ pid: process.pid, live: true });
  });

  it("durably releases the cached connection lease on reset", () => {
    const dbPath = makeTempDbPath("reset.sqlite");
    getDb(dbPath);
    expect(inspectNodeLiveConnectionLeases(dbPath)).toHaveLength(1);

    resetDbConnectionForTests();

    expect(inspectNodeLiveConnectionLeases(dbPath)).toEqual([]);
  });

  it("switches connection when DB path changes", () => {
    const firstPath = makeTempDbPath("first.sqlite");
    const secondPath = makeTempDbPath("second.sqlite");

    const first = getDb(firstPath);
    const second = getDb(secondPath);

    expect(second).not.toBe(first);
    expect(inspectNodeLiveConnectionLeases(firstPath)).toEqual([]);
    expect(inspectNodeLiveConnectionLeases(secondPath)).toHaveLength(1);
  });

  it("does not keep stale instance when switching back", () => {
    const firstPath = makeTempDbPath("first.sqlite");
    const secondPath = makeTempDbPath("second.sqlite");

    const first = getDb(firstPath);
    getDb(secondPath);
    const reopenedFirst = getDb(firstPath);

    expect(reopenedFirst).not.toBe(first);
  });

  it("creates the database, parent, and WAL sidecars privately under umask 022", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "junban-db-client-test-"));
    tempDirs.push(root);
    const dbPath = path.join(root, "owned", "junban.db");
    const oldUmask = process.umask(0o022);
    try {
      const database = getDb(dbPath);
      database.run(sql`CREATE TABLE privacy_test (id INTEGER PRIMARY KEY)`);
    } finally {
      process.umask(oldUmask);
    }

    expect(fs.existsSync(`${dbPath}-wal`)).toBe(true);
    expect(fs.existsSync(`${dbPath}-shm`)).toBe(true);
    if (process.platform !== "win32") {
      expect(fs.statSync(path.dirname(dbPath)).mode & 0o777).toBe(0o700);
      for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
        expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      }
    }
  });

  it("completes an interrupted restore before opening SQLite or replaying sidecars", () => {
    const dbPath = makeTempDbPath("interrupted-restore.sqlite");
    const sqlite = new Database(dbPath);
    let backupPath = "";
    try {
      sqlite.exec(
        "CREATE TABLE restore_test (value TEXT); INSERT INTO restore_test VALUES ('old')",
      );
      backupPath = createNodeMigrationBackup(sqlite, dbPath);
      sqlite.exec("UPDATE restore_test SET value = 'new'");
    } finally {
      sqlite.close();
    }
    fs.writeFileSync(`${dbPath}-wal`, "stale wal");
    fs.writeFileSync(`${dbPath}-shm`, "stale shm");

    expect(() =>
      restoreNodeMigrationBackup(dbPath, backupPath, {
        afterPhase: (phase) => {
          if (phase === "quarantined") throw new Error("injected process crash");
        },
      }),
    ).toThrow("injected process crash");
    expect(fs.existsSync(getNodeRestoreMarkerPath(dbPath))).toBe(true);

    const db = getDb(dbPath);
    expect(db.all(sql`SELECT value FROM restore_test`)).toEqual([{ value: "old" }]);
    expect(fs.existsSync(getNodeRestoreMarkerPath(dbPath))).toBe(false);
  });

  it(
    "blocks explicit restore while another process keeps an idle cached connection open",
    { timeout: 15_000 },
    async () => {
      const { dbPath, backupPath } = createRecoverableDatabase("idle-live-connection.sqlite");
      const readyPath = `${dbPath}.owner-ready`;
      const { child, stderr } = spawnLiveConnectionOwner(dbPath, readyPath);

      try {
        await waitForFile(readyPath, child, stderr);
        expect(inspectNodeLiveConnectionLeases(dbPath)).toEqual([
          expect.objectContaining({ pid: child.pid, live: true }),
        ]);

        expect(() => restoreNodeMigrationBackup(dbPath, backupPath, { lockWaitMs: 0 })).toThrow(
          /restore refused because 1 live connection lease/i,
        );

        const current = new Database(dbPath, { readonly: true });
        try {
          expect(current.prepare("SELECT value FROM lease_test").get()).toEqual({
            value: "current",
          });
        } finally {
          current.close();
        }
      } finally {
        await killChild(child);
      }
    },
  );

  it(
    "reclaims a killed connection owner's stale lease before explicit restore",
    { timeout: 15_000 },
    async () => {
      const { dbPath, backupPath } = createRecoverableDatabase("killed-live-connection.sqlite");
      const readyPath = `${dbPath}.owner-ready`;
      const { child, stderr } = spawnLiveConnectionOwner(dbPath, readyPath);

      try {
        await waitForFile(readyPath, child, stderr);
        await killChild(child);
        expect(inspectNodeLiveConnectionLeases(dbPath)).toEqual([
          expect.objectContaining({ pid: child.pid, live: false }),
        ]);

        restoreNodeMigrationBackup(dbPath, backupPath, { lockWaitMs: 0 });

        expect(inspectNodeLiveConnectionLeases(dbPath)).toEqual([]);
        const restored = new Database(dbPath, { readonly: true });
        try {
          expect(restored.prepare("SELECT value FROM lease_test").get()).toEqual({
            value: "snapshot",
          });
        } finally {
          restored.close();
        }
      } finally {
        await killChild(child);
      }
    },
  );

  it(
    "durably releases the live lease during orderly process shutdown",
    { timeout: 15_000 },
    async () => {
      const { dbPath, backupPath } = createRecoverableDatabase("shutdown-live-connection.sqlite");
      const readyPath = `${dbPath}.owner-ready`;
      const shutdownPath = `${dbPath}.shutdown`;
      const { child, stderr } = spawnLiveConnectionOwner(dbPath, readyPath, shutdownPath);

      try {
        await waitForFile(readyPath, child, stderr);
        expect(inspectNodeLiveConnectionLeases(dbPath)).toHaveLength(1);

        fs.writeFileSync(shutdownPath, "shutdown\n", { mode: 0o600 });
        await waitForChildExit(child);

        expect(child.exitCode).toBe(0);
        expect(inspectNodeLiveConnectionLeases(dbPath)).toEqual([]);
        expect(() =>
          restoreNodeMigrationBackup(dbPath, backupPath, { lockWaitMs: 0 }),
        ).not.toThrow();
      } finally {
        await killChild(child);
      }
    },
  );

  it(
    "fails closed while another process actively restores, then recovers after its owner is killed",
    { timeout: 15_000 },
    async () => {
      const dbPath = makeTempDbPath("multiprocess-restore.sqlite");
      const readyPath = `${dbPath}.owner-ready`;
      const sqlite = new Database(dbPath);
      let backupPath = "";
      try {
        sqlite.exec(
          "CREATE TABLE restore_test (value TEXT); INSERT INTO restore_test VALUES ('snapshot')",
        );
        backupPath = createNodeMigrationBackup(sqlite, dbPath);
        sqlite.exec("UPDATE restore_test SET value = 'current'");
      } finally {
        sqlite.close();
      }
      fs.writeFileSync(`${dbPath}-wal`, "stale wal");
      fs.writeFileSync(`${dbPath}-shm`, "stale shm");

      let childStderr = "";
      const child = spawn(
        process.execPath,
        ["--import", "tsx", restoreOwnerFixture, dbPath, backupPath, "quarantined", readyPath],
        { stdio: ["ignore", "ignore", "pipe"] },
      );
      child.stderr?.on("data", (chunk) => {
        childStderr += String(chunk);
      });

      try {
        await waitForFile(readyPath, child, () => childStderr);
        expect(fs.existsSync(getNodeRestoreLockPath(dbPath))).toBe(true);
        expect(fs.existsSync(getNodeRestoreMarkerPath(dbPath))).toBe(true);
        expect(fs.existsSync(dbPath)).toBe(false);

        expect(() => getDb(dbPath)).toThrow(/restore ownership lock.*live process.*Waited 1000ms/i);

        // Startup did not interpret the live owner's marker or publish/open a DB.
        expect(fs.existsSync(dbPath)).toBe(false);
        expect(fs.existsSync(getNodeRestoreMarkerPath(dbPath))).toBe(true);
        expect(fs.existsSync(getNodeRestoreLockPath(dbPath))).toBe(true);

        await killChild(child);
        const recovered = getDb(dbPath);
        expect(recovered.all(sql`SELECT value FROM restore_test`)).toEqual([{ value: "snapshot" }]);
        expect(fs.existsSync(getNodeRestoreMarkerPath(dbPath))).toBe(false);
        expect(fs.existsSync(getNodeRestoreLockPath(dbPath))).toBe(false);
        expect(fs.existsSync(`${dbPath}-wal`)).toBe(true);
        expect(fs.existsSync(`${dbPath}-shm`)).toBe(true);
      } finally {
        await killChild(child);
      }
    },
  );

  it("diagnoses a corrupt database without replacing its bytes", () => {
    const dbPath = makeTempDbPath("corrupt.sqlite");
    const corrupt = Buffer.from("not a sqlite database");
    fs.writeFileSync(dbPath, corrupt, { mode: 0o600 });

    expect(() => getDb(dbPath)).toThrow(
      /Failed to open or validate SQLite database.*existing data was left in place/i,
    );
    expect(fs.readFileSync(dbPath)).toEqual(corrupt);
  });

  it("repairs an existing owned database and directory", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "junban-db-client-test-"));
    tempDirs.push(root);
    const directory = path.join(root, "owned");
    const dbPath = path.join(directory, "junban.db");
    fs.mkdirSync(directory, { mode: 0o755 });
    fs.writeFileSync(dbPath, "", { mode: 0o644 });

    getDb(dbPath);

    if (process.platform !== "win32") {
      expect(fs.statSync(directory).mode & 0o777).toBe(0o700);
      expect(fs.statSync(dbPath).mode & 0o777).toBe(0o600);
    }
  });

  it.skipIf(process.platform === "win32")(
    "preflights DB, WAL, and SHM before repairing any existing mode",
    () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "junban-db-client-test-"));
      tempDirs.push(root);
      const directory = path.join(root, "owned");
      const dbPath = path.join(directory, "junban.db");
      const walPath = `${dbPath}-wal`;
      const shmPath = `${dbPath}-shm`;
      const external = path.join(root, "external-shm");
      fs.mkdirSync(directory, { mode: 0o755 });
      fs.writeFileSync(dbPath, "", { mode: 0o644 });
      fs.writeFileSync(walPath, "wal", { mode: 0o644 });
      fs.writeFileSync(external, "external", { mode: 0o644 });
      fs.symlinkSync(external, shmPath);

      expect(() => getDb(dbPath)).toThrow(/symbolic link/i);

      expect(fs.statSync(directory).mode & 0o777).toBe(0o755);
      expect(fs.statSync(dbPath).mode & 0o777).toBe(0o644);
      expect(fs.statSync(walPath).mode & 0o777).toBe(0o644);
      expect(fs.statSync(external).mode & 0o777).toBe(0o644);
    },
  );

  it.skipIf(process.platform === "win32")("rejects a symlink database path", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "junban-db-client-test-"));
    tempDirs.push(root);
    const target = path.join(root, "external.db");
    const dbPath = path.join(root, "junban.db");
    fs.writeFileSync(target, "", { mode: 0o644 });
    fs.symlinkSync(target, dbPath);

    expect(() => getDb(dbPath)).toThrow(/symbolic link/i);
    expect(fs.statSync(target).mode & 0o777).toBe(0o644);
  });

  it.skipIf(process.platform === "win32")(
    "rejects an intermediate database symlink without creating external files",
    () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "junban-db-client-test-"));
      tempDirs.push(root);
      const external = path.join(root, "external");
      const linkedParent = path.join(root, "linked-parent");
      fs.mkdirSync(external, { mode: 0o700 });
      fs.symlinkSync(external, linkedParent, "dir");
      const dbPath = path.join(linkedParent, "nested", "junban.db");

      expect(() => getDb(dbPath)).toThrow(/ancestor|real directory/i);
      expect(fs.existsSync(path.join(external, "nested", "junban.db"))).toBe(false);
    },
  );

  it.skipIf(process.platform === "win32")(
    "rejects a database below a non-sticky writable ancestor",
    () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "junban-db-client-test-"));
      tempDirs.push(root);
      const writable = path.join(root, "writable");
      const privateChild = path.join(writable, "private-child");
      fs.mkdirSync(privateChild, { recursive: true, mode: 0o700 });
      fs.chmodSync(writable, 0o777);
      const dbPath = path.join(privateChild, "junban.db");

      expect(() => getDb(dbPath)).toThrow(/group\/other-writable.*sticky/i);
      expect(fs.existsSync(dbPath)).toBe(false);
    },
  );
});
