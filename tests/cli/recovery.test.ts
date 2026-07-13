import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listRecoveryBackups, restoreRecoveryBackup } from "../../src/cli/commands/recovery.js";
import {
  acquireNodeLiveConnectionLease,
  createNodeMigrationBackup,
  getNodeRestoreLockPath,
  withNodeRestoreLock,
} from "../../src/db/migration-backup.js";

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of tempDirs.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function createRecoverableDatabase(): { dbPath: string; backupPath: string } {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "junban-cli-recovery-"));
  tempDirs.push(directory);
  const dbPath = path.join(directory, "junban.db");
  const sqlite = new Database(dbPath);
  try {
    sqlite.exec("CREATE TABLE data (value TEXT); INSERT INTO data VALUES ('snapshot')");
    const backupPath = createNodeMigrationBackup(sqlite, dbPath);
    sqlite.exec("UPDATE data SET value = 'newer'");
    return { dbPath, backupPath };
  } finally {
    sqlite.close();
  }
}

describe("CLI recovery commands", () => {
  it("lists retained snapshots and restore protocol status as JSON", () => {
    const { dbPath, backupPath } = createRecoverableDatabase();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    listRecoveryBackups({ db: dbPath, json: true });

    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      databasePath: path.resolve(dbPath),
      interruptedRestore: null,
      restoreLock: null,
      connectionLeases: [],
      backups: [backupPath],
    });
  });

  it("reports an active restore ownership lock without bootstrapping storage", () => {
    const { dbPath } = createRecoverableDatabase();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    withNodeRestoreLock(dbPath, "restore", () => {
      listRecoveryBackups({ db: dbPath, json: true });
      expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
        restoreLock: getNodeRestoreLockPath(dbPath),
      });
    });
  });

  it("reports live connection leases without opening the database", () => {
    const { dbPath } = createRecoverableDatabase();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const lease = acquireNodeLiveConnectionLease(dbPath);

    try {
      listRecoveryBackups({ db: dbPath, json: true });
      expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
        connectionLeases: [
          {
            leasePath: lease.leasePath,
            nonce: lease.nonce,
            pid: process.pid,
            live: true,
          },
        ],
      });
    } finally {
      lease.release();
    }
  });

  it("explicitly restores the operator-selected snapshot", () => {
    const { dbPath, backupPath } = createRecoverableDatabase();
    vi.spyOn(console, "log").mockImplementation(() => undefined);

    restoreRecoveryBackup(backupPath, { db: dbPath });

    const restored = new Database(dbPath, { readonly: true });
    try {
      expect(restored.prepare("SELECT value FROM data").get()).toEqual({ value: "snapshot" });
    } finally {
      restored.close();
    }
  });
});
