import Database from "better-sqlite3";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  resolvePendingDesktopExplicitRecovery,
  restoreDesktopPreCutoverBackup,
  type DesktopExplicitRecoveryBoundary,
} from "../../src/desktop-server/explicit-recovery.js";
import {
  DESKTOP_DURABLE_MARKER_PROTOCOL_VERSION,
  prepareDesktopStorageAuthority,
} from "../../src/desktop-server/storage-authority.js";
import {
  DESKTOP_RECOVERY_OPERATION,
  DESKTOP_SERVER_ADMIT_FRAME,
  DESKTOP_SERVER_ENV,
  DESKTOP_SERVER_PROTOCOL_VERSION,
} from "../../src/desktop-server/protocol.js";
import { DESKTOP_OWNER_LOCK_ENV } from "../../src/desktop-server/owner-lock.js";

const BUILD_VERSION = "1.0.19";
const SOURCE_BUILD_VERSION = "0.0.0-development";
const roots: string[] = [];
const children = new Set<ChildProcess>();

interface Fixture {
  root: string;
  legacy: string;
  server: string;
  backup: string;
  current: Map<string, Buffer>;
}

function createDatabase(filePath: string, title: string): void {
  const database = new Database(filePath);
  database.exec("CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL)");
  database.prepare("INSERT INTO tasks VALUES (?, ?)").run("task-1", title);
  database.close();
}

async function fixture(): Promise<Fixture> {
  const root = await mkdtemp(path.join(os.homedir(), ".junban-explicit-recovery-test-"));
  roots.push(root);
  const legacy = path.join(root, "ASF Junban");
  const server = path.join(legacy, "server");
  await mkdir(legacy, { recursive: true });
  createDatabase(path.join(legacy, "junban.db"), "pre-cutover");
  await prepareDesktopStorageAuthority({
    legacyDirectory: legacy,
    serverDirectory: server,
    buildVersion: BUILD_VERSION,
  });

  const databasePath = path.join(server, "junban.db");
  const database = new Database(databasePath);
  database.prepare("UPDATE tasks SET title = ? WHERE id = ?").run("post-cutover", "task-1");
  database.close();
  await writeFile(path.join(server, "junban.db-wal"), "post-cutover wal");
  await writeFile(path.join(server, "junban.db-shm"), "post-cutover shm");
  const current = new Map<string, Buffer>();
  for (const name of ["junban.db", "junban.db-wal", "junban.db-shm"]) {
    current.set(name, await readFile(path.join(server, name)));
  }
  return {
    root,
    legacy,
    server,
    backup: path.join(legacy, "backups", "desktop-authority-v1", "junban.db.pre-cutover.db"),
    current,
  };
}

function options(value: Fixture) {
  return {
    legacyDirectory: value.legacy,
    serverDirectory: value.server,
    buildVersion: BUILD_VERSION,
  };
}

async function sha256(filePath: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(filePath))
    .digest("hex");
}

const RECOVERY_TEMPORARY_FILES = [
  "explicit-recovery.json.tmp",
  "junban.db.explicit-recovery.tmp",
  "junban.db.explicit-recovery.rollback.tmp",
  "junban.db-wal.explicit-recovery.rollback.tmp",
  "junban.db-shm.explicit-recovery.rollback.tmp",
];

async function recoveryMarker(value: Fixture): Promise<{ archiveId: string }> {
  return JSON.parse(await readFile(path.join(value.server, "explicit-recovery.json"), "utf8")) as {
    archiveId: string;
  };
}

async function pinLiteralProtocolOneMarkers(value: Fixture): Promise<void> {
  for (const name of ["storage-authority.json", "explicit-recovery.json"]) {
    const markerPath = path.join(value.server, name);
    const marker = JSON.parse(await readFile(markerPath, "utf8")) as Record<string, unknown>;
    await writeFile(markerPath, `${JSON.stringify({ ...marker, protocol: 1 })}\n`, { mode: 0o600 });
  }
}

async function assertNoRecoveryTemporaries(value: Fixture): Promise<void> {
  for (const name of RECOVERY_TEMPORARY_FILES) {
    await expect(readFile(path.join(value.server, name))).rejects.toMatchObject({ code: "ENOENT" });
  }
}

async function assertCompleted(value: Fixture): Promise<void> {
  expect(await readFile(path.join(value.server, "junban.db"))).toEqual(
    await readFile(value.backup),
  );
  await expect(readFile(path.join(value.server, "junban.db-wal"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(readFile(path.join(value.server, "junban.db-shm"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(readFile(path.join(value.server, "explicit-recovery.json"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await assertNoRecoveryTemporaries(value);

  const archiveRoot = path.join(
    value.legacy,
    "backups",
    "desktop-authority-v1",
    "explicit-recovery",
  );
  const archives = await readdir(archiveRoot);
  expect(archives).toHaveLength(1);
  for (const [name, bytes] of value.current) {
    expect(await readFile(path.join(archiveRoot, archives[0], name))).toEqual(bytes);
  }
  expect(await readdir(path.join(archiveRoot, archives[0]))).toEqual([
    "junban.db",
    "junban.db-shm",
    "junban.db-wal",
  ]);
}

function recoveryEnvironment(value: Fixture): NodeJS.ProcessEnv {
  const source: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "production",
    [DESKTOP_SERVER_ENV.mode]: "1",
    [DESKTOP_SERVER_ENV.protocol]: String(DESKTOP_SERVER_PROTOCOL_VERSION),
    [DESKTOP_SERVER_ENV.expectedBuildVersion]: SOURCE_BUILD_VERSION,
    [DESKTOP_SERVER_ENV.operation]: DESKTOP_RECOVERY_OPERATION,
    [DESKTOP_SERVER_ENV.legacyDatabaseDirectory]: value.legacy,
    [DESKTOP_SERVER_ENV.serverDatabaseDirectory]: value.server,
    [DESKTOP_OWNER_LOCK_ENV]: path.join(value.server, "owner.lock"),
    STORAGE_MODE: "sqlite",
    DB_PATH: path.join(value.server, "junban.db"),
  };
  for (const name of ["API_TOKEN", "FRONTEND_DIST_PATH", "PLUGIN_DIR", "PLUGIN_REGISTRY_URL"]) {
    delete source[name];
  }
  return source;
}

function spawnRecovery(value: Fixture): ChildProcess {
  const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: process.cwd(),
    env: recoveryEnvironment(value),
    stdio: ["pipe", "pipe", "pipe"],
  });
  children.add(child);
  child.stdin?.write(DESKTOP_SERVER_ADMIT_FRAME);
  return child;
}

async function waitForLine(child: ChildProcess): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let output = "";
    const timeout = setTimeout(
      () => reject(new Error("Timed out waiting for recovery protocol")),
      10_000,
    );
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      output += String(chunk);
      const newline = output.indexOf("\n");
      if (newline < 0) return;
      clearTimeout(timeout);
      try {
        resolve(JSON.parse(output.slice(0, newline)) as Record<string, unknown>);
      } catch (error) {
        reject(error);
      }
    });
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
}

async function waitForExit(child: ChildProcess): Promise<number | null> {
  if (child.exitCode !== null) return child.exitCode;
  return new Promise((resolve) => child.once("exit", (code) => resolve(code)));
}

async function spawnCompetingOwner(lockPath: string): Promise<ChildProcess> {
  const moduleUrl = pathToFileURL(
    path.join(process.cwd(), "src", "desktop-server", "owner-lock.ts"),
  ).href;
  const script = `
    const { acquireDesktopOwnerLockAtPath } = await import(${JSON.stringify(moduleUrl)});
    const owner = await acquireDesktopOwnerLockAtPath(process.argv[1], ${JSON.stringify(BUILD_VERSION)});
    process.stdout.write("owned\\n");
    process.stdin.resume();
    process.stdin.once("end", async () => { await owner.release(); process.exit(0); });
  `;
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", script, lockPath],
    { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"] },
  );
  children.add(child);
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Competing owner did not start")), 10_000);
    child.stdout?.setEncoding("utf8");
    child.stdout?.once("data", (chunk) => {
      clearTimeout(timeout);
      if (String(chunk) === "owned\n") resolve();
      else reject(new Error("Invalid competing-owner handshake"));
    });
    child.once("error", reject);
  });
  return child;
}

afterEach(async () => {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  children.clear();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("desktop explicit pre-cutover recovery", () => {
  it("replays every durable archive/removal/publication/cleanup boundary", async () => {
    const boundaries: DesktopExplicitRecoveryBoundary[] = [
      "marker-published",
      "archive-published",
      "wal-removed",
      "database-published",
      "marker-cleared",
    ];
    for (const boundary of boundaries) {
      const value = await fixture();
      await expect(
        restoreDesktopPreCutoverBackup({
          ...options(value),
          onBoundary: (current) => {
            if (current === boundary) throw new Error(`CRASH:${boundary}`);
          },
        }),
        boundary,
      ).rejects.toThrow(`CRASH:${boundary}`);

      const replay = await resolvePendingDesktopExplicitRecovery(options(value));
      expect(replay).toBe(boundary === "marker-cleared" ? null : "completed");
      await assertCompleted(value);
    }
  }, 15_000);

  it("discards a bounded partial marker temporary before any recovery boundary is published", async () => {
    const value = await fixture();
    const markerTemporary = path.join(value.server, "explicit-recovery.json.tmp");
    await writeFile(markerTemporary, "{partial", { mode: 0o600 });

    await expect(resolvePendingDesktopExplicitRecovery(options(value))).resolves.toBeNull();
    await expect(readFile(markerTemporary)).rejects.toMatchObject({ code: "ENOENT" });
    for (const [name, bytes] of value.current) {
      expect(await readFile(path.join(value.server, name))).toEqual(bytes);
    }
  });

  it.each(["directory", "oversized", "symlink"])(
    "fails closed without deleting an unsafe unpublished marker temporary: %s",
    async (kind) => {
      const value = await fixture();
      const markerTemporary = path.join(value.server, "explicit-recovery.json.tmp");
      if (kind === "directory") await mkdir(markerTemporary);
      else if (kind === "oversized") {
        await writeFile(markerTemporary, "x".repeat(16 * 1024 + 1), { mode: 0o600 });
      } else {
        await symlink(path.join(value.root, "missing-marker"), markerTemporary);
      }

      await expect(resolvePendingDesktopExplicitRecovery(options(value))).rejects.toThrow(
        "DESKTOP_RECOVERY_TRANSITION_INVALID",
      );
      if (kind === "directory") expect((await lstat(markerTemporary)).isDirectory()).toBe(true);
      else if (kind === "oversized")
        expect((await lstat(markerTemporary)).size).toBe(16 * 1024 + 1);
      else expect((await lstat(markerTemporary)).isSymbolicLink()).toBe(true);
    },
  );

  it("recreates a partial archive-copy temporary only from the hash-verified current generation", async () => {
    const value = await fixture();
    await expect(
      restoreDesktopPreCutoverBackup({
        ...options(value),
        onBoundary: (boundary) => {
          if (boundary === "marker-published") throw new Error("CRASH:marker-published");
        },
      }),
    ).rejects.toThrow("CRASH:marker-published");
    const marker = await recoveryMarker(value);
    const archive = path.join(
      value.legacy,
      "backups",
      "desktop-authority-v1",
      "explicit-recovery",
      marker.archiveId,
    );
    await mkdir(archive, { recursive: true });
    await writeFile(path.join(archive, "junban.db.tmp"), "partial archive copy", { mode: 0o600 });

    await expect(resolvePendingDesktopExplicitRecovery(options(value))).resolves.toBe("completed");
    await assertCompleted(value);
  });

  it("recreates a partial backup-to-active stage only from the hash-verified retained backup", async () => {
    const value = await fixture();
    await expect(
      restoreDesktopPreCutoverBackup({
        ...options(value),
        onBoundary: (boundary) => {
          if (boundary === "wal-removed") throw new Error("CRASH:wal-removed");
        },
      }),
    ).rejects.toThrow("CRASH:wal-removed");
    await writeFile(path.join(value.server, "junban.db.explicit-recovery.tmp"), "partial stage", {
      mode: 0o600,
    });
    expect(DESKTOP_SERVER_PROTOCOL_VERSION).toBe(2);
    expect(DESKTOP_DURABLE_MARKER_PROTOCOL_VERSION).toBe(1);
    await pinLiteralProtocolOneMarkers(value);

    await expect(resolvePendingDesktopExplicitRecovery(options(value))).resolves.toBe("completed");
    await assertCompleted(value);
  });

  it("recreates partial rollback DB, WAL, and SHM stages only from the hash-verified archive", async () => {
    const value = await fixture();
    await expect(
      restoreDesktopPreCutoverBackup({
        ...options(value),
        onBoundary: (boundary) => {
          if (boundary === "database-published") throw new Error("CRASH:database-published");
        },
      }),
    ).rejects.toThrow("CRASH:database-published");
    await writeFile(value.backup, "corrupted backup");
    for (const name of [
      "junban.db.explicit-recovery.rollback.tmp",
      "junban.db-wal.explicit-recovery.rollback.tmp",
      "junban.db-shm.explicit-recovery.rollback.tmp",
    ]) {
      await writeFile(path.join(value.server, name), `partial ${name}`, { mode: 0o600 });
    }

    await expect(resolvePendingDesktopExplicitRecovery(options(value))).resolves.toBe(
      "rolled-back",
    );
    for (const [name, bytes] of value.current) {
      expect(await readFile(path.join(value.server, name))).toEqual(bytes);
    }
    await expect(readFile(path.join(value.server, "explicit-recovery.json"))).rejects.toMatchObject(
      { code: "ENOENT" },
    );
    await assertNoRecoveryTemporaries(value);
  });

  it("fails closed and preserves a partial archive temporary when its current source is tampered", async () => {
    const value = await fixture();
    await expect(
      restoreDesktopPreCutoverBackup({
        ...options(value),
        onBoundary: (boundary) => {
          if (boundary === "marker-published") throw new Error("CRASH:marker-published");
        },
      }),
    ).rejects.toThrow("CRASH:marker-published");
    const marker = await recoveryMarker(value);
    const archive = path.join(
      value.legacy,
      "backups",
      "desktop-authority-v1",
      "explicit-recovery",
      marker.archiveId,
    );
    await mkdir(archive, { recursive: true });
    const temporary = path.join(archive, "junban.db.tmp");
    await writeFile(temporary, "partial archive copy", { mode: 0o600 });
    await writeFile(path.join(value.server, "junban.db"), "tampered current source");

    await expect(resolvePendingDesktopExplicitRecovery(options(value))).rejects.toThrow(
      "DESKTOP_RECOVERY_CURRENT_DATABASE_CHANGED",
    );
    expect(await readFile(temporary, "utf8")).toBe("partial archive copy");
  });

  it("fails closed and preserves partial rollback stages when their archive source is tampered", async () => {
    const value = await fixture();
    await expect(
      restoreDesktopPreCutoverBackup({
        ...options(value),
        onBoundary: (boundary) => {
          if (boundary === "database-published") throw new Error("CRASH:database-published");
        },
      }),
    ).rejects.toThrow("CRASH:database-published");
    const marker = await recoveryMarker(value);
    const archive = path.join(
      value.legacy,
      "backups",
      "desktop-authority-v1",
      "explicit-recovery",
      marker.archiveId,
    );
    await writeFile(value.backup, "corrupted backup");
    const temporary = path.join(value.server, "junban.db.explicit-recovery.rollback.tmp");
    await writeFile(temporary, "partial rollback", { mode: 0o600 });
    await writeFile(path.join(archive, "junban.db"), "tampered archive source");

    await expect(resolvePendingDesktopExplicitRecovery(options(value))).rejects.toThrow(
      "DESKTOP_RECOVERY_ARCHIVE_INVALID",
    );
    expect(await readFile(temporary, "utf8")).toBe("partial rollback");
  });

  it("restores the complete archived generation if the authorized backup becomes unverifiable", async () => {
    const value = await fixture();
    await expect(
      restoreDesktopPreCutoverBackup({
        ...options(value),
        onBoundary: (boundary) => {
          if (boundary === "database-published") throw new Error("CRASH:database-published");
        },
      }),
    ).rejects.toThrow("CRASH:database-published");
    await pinLiteralProtocolOneMarkers(value);
    await writeFile(value.backup, "corrupted backup");

    await expect(resolvePendingDesktopExplicitRecovery(options(value))).resolves.toBe(
      "rolled-back",
    );
    for (const [name, bytes] of value.current) {
      expect(await readFile(path.join(value.server, name))).toEqual(bytes);
    }
    await expect(readFile(path.join(value.server, "explicit-recovery.json"))).rejects.toMatchObject(
      {
        code: "ENOENT",
      },
    );
  });

  it("fails closed without mutation for malformed interrupted-transition evidence", async () => {
    const value = await fixture();
    const marker = path.join(value.server, "explicit-recovery.json");
    await writeFile(marker, "{partial", { mode: 0o600 });

    await expect(resolvePendingDesktopExplicitRecovery(options(value))).rejects.toThrow(
      "DESKTOP_RECOVERY_TRANSITION_INVALID",
    );
    for (const [name, bytes] of value.current) {
      expect(await readFile(path.join(value.server, name))).toEqual(bytes);
    }
    expect(await readFile(marker, "utf8")).toBe("{partial");
  });

  it("exits cleanly on pre-admission recovery EOF without owner or database mutation", async () => {
    const value = await fixture();
    const protectedPaths = [
      value.backup,
      path.join(value.server, "storage-authority.json"),
      ...["junban.db", "junban.db-wal", "junban.db-shm"].map((name) =>
        path.join(value.server, name),
      ),
    ];
    const before = new Map<string, string>();
    for (const filePath of protectedPaths) before.set(filePath, await sha256(filePath));
    const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
      cwd: process.cwd(),
      env: recoveryEnvironment(value),
      stdio: ["pipe", "pipe", "pipe"],
    });
    children.add(child);
    let stdout = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => (stdout += String(chunk)));
    child.stdin?.end();

    expect(await waitForExit(child)).toBe(0);
    children.delete(child);
    expect(stdout).toBe("");
    for (const filePath of protectedPaths)
      expect(await sha256(filePath)).toBe(before.get(filePath));
    for (const name of ["owner.lock", "owner.lock.sqlite", "explicit-recovery.json"]) {
      await expect(readFile(path.join(value.server, name))).rejects.toMatchObject({
        code: "ENOENT",
      });
    }
  }, 20_000);

  it("runs as an exact bounded one-shot protocol without starting the HTTP service graph", async () => {
    const value = await fixture();
    const child = spawnRecovery(value);
    const message = await waitForLine(child);
    expect(message).toEqual({
      kind: "recovery-complete",
      protocol: DESKTOP_SERVER_PROTOCOL_VERSION,
      buildVersion: SOURCE_BUILD_VERSION,
    });
    expect(await waitForExit(child)).toBe(0);
    children.delete(child);
    await assertCompleted(value);
  }, 20_000);

  it("resolves a pending transition under the normal startup guard before opening live services", async () => {
    const value = await fixture();
    await expect(
      restoreDesktopPreCutoverBackup({
        ...options(value),
        onBoundary: (boundary) => {
          if (boundary === "database-published") throw new Error("CRASH:database-published");
        },
      }),
    ).rejects.toThrow("CRASH:database-published");

    const env = recoveryEnvironment(value);
    delete env[DESKTOP_SERVER_ENV.operation];
    env.API_HOST = "0.0.0.0";
    env.API_TOKEN = "";
    const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
      cwd: process.cwd(),
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    children.add(child);
    child.stdin?.write(DESKTOP_SERVER_ADMIT_FRAME);
    expect(await waitForLine(child)).toMatchObject({ kind: "error", code: "STARTUP_FAILED" });
    expect(await waitForExit(child)).toBe(1);
    children.delete(child);
    await assertCompleted(value);
  }, 20_000);

  it("returns OWNER_ACTIVE with byte-for-byte zero database mutation under a real competing owner", async () => {
    const value = await fixture();
    const owner = await spawnCompetingOwner(path.join(value.server, "owner.lock"));
    const protectedPaths = [
      value.backup,
      path.join(value.server, "storage-authority.json"),
      ...["junban.db", "junban.db-wal", "junban.db-shm"].map((name) =>
        path.join(value.server, name),
      ),
    ];
    const before = new Map<string, string>();
    for (const filePath of protectedPaths) before.set(filePath, await sha256(filePath));

    const contender = spawnRecovery(value);
    expect(await waitForLine(contender)).toEqual({
      kind: "error",
      protocol: DESKTOP_SERVER_PROTOCOL_VERSION,
      buildVersion: SOURCE_BUILD_VERSION,
      code: "OWNER_ACTIVE",
    });
    expect(await waitForExit(contender)).toBe(1);
    children.delete(contender);

    for (const filePath of protectedPaths)
      expect(await sha256(filePath)).toBe(before.get(filePath));
    await expect(readFile(path.join(value.server, "explicit-recovery.json"))).rejects.toMatchObject(
      {
        code: "ENOENT",
      },
    );
    await expect(
      readdir(path.join(value.legacy, "backups", "desktop-authority-v1", "explicit-recovery")),
    ).rejects.toMatchObject({ code: "ENOENT" });

    owner.stdin?.end();
    expect(await waitForExit(owner)).toBe(0);
    children.delete(owner);
  }, 20_000);
});
