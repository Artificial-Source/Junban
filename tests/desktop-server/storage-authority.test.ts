import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DESKTOP_DURABLE_MARKER_PROTOCOL_VERSION,
  prepareDesktopStorageAuthority,
  type DesktopStorageAuthorityBoundary,
} from "../../src/desktop-server/storage-authority.js";
import { DESKTOP_SERVER_PROTOCOL_VERSION } from "../../src/desktop-server/protocol.js";

const BUILD_VERSION = "1.0.19";
const CURRENT_APP_VERSION = JSON.parse(
  readFileSync(path.join(process.cwd(), "package.json"), "utf8"),
).version;
// Windows GitHub runners can stall filesystem-heavy cutover cases near Vitest's
// default 5s bound; keep the POSIX budget unchanged and bound only win32 variance.
const DESKTOP_STORAGE_AUTHORITY_CUTOVER_TEST_TIMEOUT_MS =
  process.platform === "win32" ? 15_000 : 5_000;
const roots: string[] = [];

async function fixture(): Promise<{ root: string; legacy: string; server: string }> {
  const root = await mkdtemp(path.join(os.homedir(), ".junban-authority-test-"));
  roots.push(root);
  const legacy = path.join(root, "ASF Junban");
  const server = path.join(legacy, "server");
  await mkdir(legacy, { recursive: true });
  return { root, legacy, server };
}

function createRichLegacyDatabase(filePath: string): void {
  const database = new Database(filePath);
  database.exec(`
    CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT);
    CREATE TABLE task_relations (source_id TEXT NOT NULL, target_id TEXT NOT NULL, type TEXT NOT NULL);
    CREATE TABLE plugin_settings (plugin_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL);
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE operation_receipts (operation TEXT NOT NULL, identity TEXT NOT NULL, result_json TEXT NOT NULL);
  `);
  database
    .prepare("INSERT INTO tasks VALUES (?, ?, ?)")
    .run("task-1", "Preserved task", "Rich relational data");
  database.prepare("INSERT INTO tasks VALUES (?, ?, ?)").run("task-2", "Related task", null);
  database.prepare("INSERT INTO task_relations VALUES (?, ?, ?)").run("task-1", "task-2", "blocks");
  database
    .prepare("INSERT INTO plugin_settings VALUES (?, ?, ?)")
    .run("timeblocking", "duration", "45");
  database.prepare("INSERT INTO app_settings VALUES (?, ?)").run("font_size", "18");
  database
    .prepare("INSERT INTO operation_receipts VALUES (?, ?, ?)")
    .run("task-create", "identity-1", '{"id":"task-1"}');
  database.close();
}

async function sha256(data: Uint8Array): Promise<string> {
  return createHash("sha256").update(data).digest("hex");
}

async function writeSaveMarker(
  legacy: string,
  staged: Uint8Array,
  hadFinal: boolean,
): Promise<void> {
  await writeFile(
    path.join(legacy, "junban.db.save-in-progress.json"),
    JSON.stringify({
      version: 1,
      stagedSha256: await sha256(staged),
      stagedSize: staged.byteLength,
      hadFinal,
    }),
  );
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe(
  "desktop storage authority cutover",
  { timeout: DESKTOP_STORAGE_AUTHORITY_CUTOVER_TEST_TIMEOUT_MS },
  () => {
    it("migrates the exact legacy image and preserves rich relational and receipt state", async () => {
      const { legacy, server } = await fixture();
      createRichLegacyDatabase(path.join(legacy, "junban.db"));

      const result = await prepareDesktopStorageAuthority({
        legacyDirectory: legacy,
        serverDirectory: server,
        buildVersion: BUILD_VERSION,
      });

      expect(result.status).toBe("migrated");
      const migrated = new Database(result.databasePath, { readonly: true });
      expect(migrated.prepare("SELECT * FROM tasks ORDER BY id").all()).toEqual([
        { id: "task-1", title: "Preserved task", description: "Rich relational data" },
        { id: "task-2", title: "Related task", description: null },
      ]);
      expect(migrated.prepare("SELECT * FROM task_relations").get()).toEqual({
        source_id: "task-1",
        target_id: "task-2",
        type: "blocks",
      });
      expect(migrated.prepare("SELECT * FROM plugin_settings").get()).toEqual({
        plugin_id: "timeblocking",
        key: "duration",
        value: "45",
      });
      expect(migrated.prepare("SELECT * FROM app_settings").get()).toEqual({
        key: "font_size",
        value: "18",
      });
      expect(migrated.prepare("SELECT * FROM operation_receipts").get()).toEqual({
        operation: "task-create",
        identity: "identity-1",
        result_json: '{"id":"task-1"}',
      });
      migrated.close();

      const backup = new Database(result.backupPath!, { readonly: true });
      expect(backup.prepare("SELECT title FROM tasks WHERE id = ?").pluck().get("task-1")).toBe(
        "Preserved task",
      );
      backup.close();

      await expect(readFile(path.join(legacy, "junban.db"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      const guard = await readFile(path.join(legacy, "junban.db.tmp"));
      expect(guard.toString()).toContain("DO NOT OPEN AS SQLITE");
      const legacyMarker = JSON.parse(
        await readFile(path.join(legacy, "junban.db.save-in-progress.json"), "utf8"),
      ) as { version: number; stagedSha256: string; stagedSize: number; hadFinal: boolean };
      expect(legacyMarker).toEqual({
        version: 1,
        stagedSha256: "0".repeat(64),
        stagedSize: 0,
        hadFinal: false,
      });
      expect(await sha256(guard)).not.toBe(legacyMarker.stagedSha256);
      const guardedDatabase = new Database(path.join(legacy, "junban.db.tmp"), { readonly: true });
      expect(() => guardedDatabase.pragma("quick_check", { simple: true })).toThrow();
      guardedDatabase.close();
    });

    it("opens literal protocol-1 authority with data intact under wire protocol 2 without rewriting it", async () => {
      const { legacy, server } = await fixture();
      createRichLegacyDatabase(path.join(legacy, "junban.db"));
      await prepareDesktopStorageAuthority({
        legacyDirectory: legacy,
        serverDirectory: server,
        buildVersion: BUILD_VERSION,
      });
      expect(DESKTOP_SERVER_PROTOCOL_VERSION).toBe(2);
      expect(DESKTOP_DURABLE_MARKER_PROTOCOL_VERSION).toBe(1);

      const markerPath = path.join(server, "storage-authority.json");
      const generated = JSON.parse(await readFile(markerPath, "utf8")) as Record<string, unknown>;
      const literalProtocolOneFixture = Buffer.from(
        `${JSON.stringify({ ...generated, protocol: 1 })}\n`,
      );
      await writeFile(markerPath, literalProtocolOneFixture, { mode: 0o600 });
      const databaseBefore = await readFile(path.join(server, "junban.db"));

      await expect(
        prepareDesktopStorageAuthority({
          legacyDirectory: legacy,
          serverDirectory: server,
          buildVersion: CURRENT_APP_VERSION,
        }),
      ).resolves.toMatchObject({ status: "existing" });

      expect(await readFile(markerPath)).toEqual(literalProtocolOneFixture);
      expect(await readFile(path.join(server, "junban.db"))).toEqual(databaseBefore);
      const database = new Database(path.join(server, "junban.db"), { readonly: true });
      expect(database.prepare("SELECT title FROM tasks WHERE id = 'task-1'").pluck().get()).toBe(
        "Preserved task",
      );
      database.close();
    });

    it("prefers only a marker-matched current-generation temp over an ordinary backup", async () => {
      const { legacy, server } = await fixture();
      const temp = path.join(legacy, "junban.db.tmp");
      const backup = path.join(legacy, "junban.db.bak");
      createRichLegacyDatabase(temp);
      const staged = await readFile(temp);
      createRichLegacyDatabase(backup);
      const backupDb = new Database(backup);
      backupDb.prepare("UPDATE tasks SET title = 'Prior generation' WHERE id = 'task-1'").run();
      backupDb.close();
      await writeSaveMarker(legacy, staged, true);

      await prepareDesktopStorageAuthority({
        legacyDirectory: legacy,
        serverDirectory: server,
        buildVersion: BUILD_VERSION,
      });

      const migrated = new Database(path.join(server, "junban.db"), { readonly: true });
      expect(migrated.prepare("SELECT title FROM tasks WHERE id = 'task-1'").pluck().get()).toBe(
        "Preserved task",
      );
      migrated.close();
    });

    it("quarantines an invalid final only when a marked eligible temp exists", async () => {
      const { legacy, server } = await fixture();
      await writeFile(path.join(legacy, "junban.db"), "invalid final");
      createRichLegacyDatabase(path.join(legacy, "junban.db.tmp"));
      const staged = await readFile(path.join(legacy, "junban.db.tmp"));
      await writeSaveMarker(legacy, staged, true);

      await prepareDesktopStorageAuthority({
        legacyDirectory: legacy,
        serverDirectory: server,
        buildVersion: BUILD_VERSION,
      });

      expect(await readFile(path.join(legacy, "junban.db.corrupt"), "utf8")).toBe("invalid final");
    });

    it("fails closed before publication when legacy WAL sidecars make ownership ambiguous", async () => {
      const { legacy, server } = await fixture();
      createRichLegacyDatabase(path.join(legacy, "junban.db"));
      await writeFile(path.join(legacy, "junban.db-wal"), "untrusted wal");

      await expect(
        prepareDesktopStorageAuthority({
          legacyDirectory: legacy,
          serverDirectory: server,
          buildVersion: BUILD_VERSION,
        }),
      ).rejects.toThrow("LEGACY_DATABASE_WAL_RECOVERY_REQUIRED");
      await expect(readFile(path.join(server, "storage-authority.json"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(readFile(path.join(server, "junban.db"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    });

    it("fails closed for tampered candidates and corrupt authority markers", async () => {
      const first = await fixture();
      await writeFile(path.join(first.legacy, "junban.db"), "not sqlite");
      await expect(
        prepareDesktopStorageAuthority({
          legacyDirectory: first.legacy,
          serverDirectory: first.server,
          buildVersion: BUILD_VERSION,
        }),
      ).rejects.toThrow("LEGACY_DATABASE_RECOVERY_REQUIRED");
      await expect(readFile(path.join(first.server, "junban.db"))).rejects.toMatchObject({
        code: "ENOENT",
      });

      const second = await fixture();
      await mkdir(second.server, { recursive: true });
      await writeFile(path.join(second.server, "storage-authority.json"), "{bad json");
      await expect(
        prepareDesktopStorageAuthority({
          legacyDirectory: second.legacy,
          serverDirectory: second.server,
          buildVersion: BUILD_VERSION,
        }),
      ).rejects.toThrow("DESKTOP_STORAGE_AUTHORITY_INVALID");

      const third = await fixture();
      await mkdir(third.server, { recursive: true });
      await writeFile(
        path.join(third.server, "storage-authority.json"),
        `${JSON.stringify({
          format: "junban-desktop-storage-authority",
          version: 1,
          protocol: 1,
          createdByBuildVersion: BUILD_VERSION,
          source: "legacy-final",
          sourceSha256: "a".repeat(64),
          backup: null,
        })}\n`,
      );
      await expect(
        prepareDesktopStorageAuthority({
          legacyDirectory: third.legacy,
          serverDirectory: third.server,
          buildVersion: BUILD_VERSION,
        }),
      ).rejects.toThrow("DESKTOP_STORAGE_AUTHORITY_INVALID");
    });

    it("finishes only an exact leftover final-authority publication", async () => {
      const { legacy, server } = await fixture();
      createRichLegacyDatabase(path.join(legacy, "junban.db"));
      await prepareDesktopStorageAuthority({
        legacyDirectory: legacy,
        serverDirectory: server,
        buildVersion: BUILD_VERSION,
      });
      const marker = await readFile(path.join(server, "storage-authority.json"));
      await writeFile(path.join(server, "storage-authority.json.tmp"), marker);
      await expect(
        prepareDesktopStorageAuthority({
          legacyDirectory: legacy,
          serverDirectory: server,
          buildVersion: "1.0.20",
        }),
      ).resolves.toMatchObject({ status: "existing" });
      await expect(readFile(path.join(server, "storage-authority.json.tmp"))).rejects.toMatchObject(
        {
          code: "ENOENT",
        },
      );

      await writeFile(path.join(server, "storage-authority.json.tmp"), "tampered transition");
      await expect(
        prepareDesktopStorageAuthority({
          legacyDirectory: legacy,
          serverDirectory: server,
          buildVersion: "1.0.20",
        }),
      ).rejects.toThrow("DESKTOP_STORAGE_AUTHORITY_TRANSITION_INVALID");
      expect(await readFile(path.join(server, "storage-authority.json.tmp"), "utf8")).toBe(
        "tampered transition",
      );
    });

    it("accepts an exact intact guard without rewriting it or retained evidence", async () => {
      const { legacy, server } = await fixture();
      createRichLegacyDatabase(path.join(legacy, "junban.db"));
      await writeFile(path.join(legacy, "junban.db.corrupt"), "retained corrupt evidence");
      await prepareDesktopStorageAuthority({
        legacyDirectory: legacy,
        serverDirectory: server,
        buildVersion: BUILD_VERSION,
      });
      const guardBefore = await readFile(path.join(legacy, "junban.db.tmp"));
      const markerBefore = await readFile(path.join(legacy, "junban.db.save-in-progress.json"));
      const backupBefore = await readFile(
        path.join(legacy, "backups", "desktop-authority-v1", "junban.db.pre-cutover.db"),
      );

      await expect(
        prepareDesktopStorageAuthority({
          legacyDirectory: legacy,
          serverDirectory: server,
          buildVersion: "1.0.20",
        }),
      ).resolves.toMatchObject({ status: "existing" });

      expect(await readFile(path.join(legacy, "junban.db.tmp"))).toEqual(guardBefore);
      expect(await readFile(path.join(legacy, "junban.db.save-in-progress.json"))).toEqual(
        markerBefore,
      );
      expect(
        await readFile(
          path.join(legacy, "backups", "desktop-authority-v1", "junban.db.pre-cutover.db"),
        ),
      ).toEqual(backupBefore);
      expect(await readFile(path.join(legacy, "junban.db.corrupt"), "utf8")).toBe(
        "retained corrupt evidence",
      );
    });

    it("recreates a missing guard only when the whole legacy write namespace is clean", async () => {
      const { legacy, server } = await fixture();
      createRichLegacyDatabase(path.join(legacy, "junban.db"));
      await prepareDesktopStorageAuthority({
        legacyDirectory: legacy,
        serverDirectory: server,
        buildVersion: BUILD_VERSION,
      });
      await rm(path.join(legacy, "junban.db.tmp"));
      await rm(path.join(legacy, "junban.db.save-in-progress.json"));

      await expect(
        prepareDesktopStorageAuthority({
          legacyDirectory: legacy,
          serverDirectory: server,
          buildVersion: "1.0.20",
        }),
      ).resolves.toMatchObject({ status: "existing" });
      expect(await readFile(path.join(legacy, "junban.db.tmp"), "utf8")).toContain(
        "DO NOT OPEN AS SQLITE",
      );
      expect(
        JSON.parse(await readFile(path.join(legacy, "junban.db.save-in-progress.json"), "utf8")),
      ).toEqual({
        version: 1,
        stagedSha256: "0".repeat(64),
        stagedSize: 0,
        hadFinal: false,
      });
    });

    it("fails closed without changing a tampered or mixed existing-authority guard", async () => {
      const { legacy, server } = await fixture();
      createRichLegacyDatabase(path.join(legacy, "junban.db"));
      await prepareDesktopStorageAuthority({
        legacyDirectory: legacy,
        serverDirectory: server,
        buildVersion: BUILD_VERSION,
      });
      await writeFile(path.join(legacy, "junban.db.tmp"), "tampered guard");
      await writeFile(path.join(legacy, "junban.db.bak"), "downgrade backup evidence");
      const markerBefore = await readFile(path.join(legacy, "junban.db.save-in-progress.json"));

      await expect(
        prepareDesktopStorageAuthority({
          legacyDirectory: legacy,
          serverDirectory: server,
          buildVersion: "1.0.20",
        }),
      ).rejects.toThrow("LEGACY_DOWNGRADE_ARTIFACTS_PRESENT");
      expect(await readFile(path.join(legacy, "junban.db.tmp"), "utf8")).toBe("tampered guard");
      expect(await readFile(path.join(legacy, "junban.db.bak"), "utf8")).toBe(
        "downgrade backup evidence",
      );
      expect(await readFile(path.join(legacy, "junban.db.save-in-progress.json"))).toEqual(
        markerBefore,
      );

      const markerTamper = await fixture();
      createRichLegacyDatabase(path.join(markerTamper.legacy, "junban.db"));
      await prepareDesktopStorageAuthority({
        legacyDirectory: markerTamper.legacy,
        serverDirectory: markerTamper.server,
        buildVersion: BUILD_VERSION,
      });
      const semanticMarker = JSON.parse(
        await readFile(path.join(markerTamper.legacy, "junban.db.save-in-progress.json"), "utf8"),
      );
      const reformattedMarker = `${JSON.stringify(semanticMarker, null, 2)}\n`;
      await writeFile(
        path.join(markerTamper.legacy, "junban.db.save-in-progress.json"),
        reformattedMarker,
      );
      await expect(
        prepareDesktopStorageAuthority({
          legacyDirectory: markerTamper.legacy,
          serverDirectory: markerTamper.server,
          buildVersion: "1.0.20",
        }),
      ).rejects.toThrow("LEGACY_DOWNGRADE_ARTIFACTS_PRESENT");
      expect(
        await readFile(path.join(markerTamper.legacy, "junban.db.save-in-progress.json"), "utf8"),
      ).toBe(reformattedMarker);
    });

    it("commits fresh-install authority with a durable pristine database and reruns idempotently", async () => {
      const { legacy, server } = await fixture();
      const first = await prepareDesktopStorageAuthority({
        legacyDirectory: legacy,
        serverDirectory: server,
        buildVersion: BUILD_VERSION,
      });
      expect(first).toMatchObject({ status: "fresh", backupPath: null });
      const pristine = new Database(path.join(server, "junban.db"), { readonly: true });
      expect(
        pristine
          .prepare("SELECT COUNT(*) FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")
          .pluck()
          .get(),
      ).toBe(0);
      pristine.close();

      createRichLegacyDatabase(path.join(server, "junban.db"));
      const second = await prepareDesktopStorageAuthority({
        legacyDirectory: legacy,
        serverDirectory: server,
        buildVersion: "1.0.20",
      });
      expect(second).toMatchObject({ status: "existing", backupPath: null });
    });

    it("resumes a fresh install after each database and authority publication boundary", async () => {
      const boundaries: DesktopStorageAuthorityBoundary[] = [
        "server-temp-synced",
        "server-database-published",
        "authority-temp-synced",
        "authority-published",
      ];

      for (const boundary of boundaries) {
        const { legacy, server } = await fixture();
        await expect(
          prepareDesktopStorageAuthority({
            legacyDirectory: legacy,
            serverDirectory: server,
            buildVersion: BUILD_VERSION,
            onBoundary: (current) => {
              if (current === boundary) throw new Error(`CRASH:${boundary}`);
            },
          }),
          boundary,
        ).rejects.toThrow(`CRASH:${boundary}`);

        await expect(
          prepareDesktopStorageAuthority({
            legacyDirectory: legacy,
            serverDirectory: server,
            buildVersion: BUILD_VERSION,
          }),
          boundary,
        ).resolves.toMatchObject({ databasePath: path.join(server, "junban.db") });
        const database = new Database(path.join(server, "junban.db"), { readonly: true });
        expect(database.pragma("quick_check", { simple: true })).toBe("ok");
        database.close();
      }
    });

    it("reuses matching published databases and rejects mismatches without replacing them", async () => {
      for (const boundary of ["backup-published", "server-database-published"] as const) {
        const matching = await fixture();
        createRichLegacyDatabase(path.join(matching.legacy, "junban.db"));
        await expect(
          prepareDesktopStorageAuthority({
            legacyDirectory: matching.legacy,
            serverDirectory: matching.server,
            buildVersion: BUILD_VERSION,
            onBoundary: (current) => {
              if (current === boundary) throw new Error(`CRASH:${boundary}`);
            },
          }),
        ).rejects.toThrow(`CRASH:${boundary}`);
        await expect(
          prepareDesktopStorageAuthority({
            legacyDirectory: matching.legacy,
            serverDirectory: matching.server,
            buildVersion: BUILD_VERSION,
          }),
        ).resolves.toMatchObject({ status: "migrated" });

        const conflicting = await fixture();
        createRichLegacyDatabase(path.join(conflicting.legacy, "junban.db"));
        await expect(
          prepareDesktopStorageAuthority({
            legacyDirectory: conflicting.legacy,
            serverDirectory: conflicting.server,
            buildVersion: BUILD_VERSION,
            onBoundary: (current) => {
              if (current === boundary) throw new Error(`CRASH:${boundary}`);
            },
          }),
        ).rejects.toThrow(`CRASH:${boundary}`);
        const published =
          boundary === "backup-published"
            ? path.join(
                conflicting.legacy,
                "backups",
                "desktop-authority-v1",
                "junban.db.pre-cutover.db",
              )
            : path.join(conflicting.server, "junban.db");
        const changed = new Database(published);
        changed
          .prepare("UPDATE tasks SET title = 'conflicting publication' WHERE id = 'task-1'")
          .run();
        changed.close();
        const conflictingBytes = await readFile(published);

        await expect(
          prepareDesktopStorageAuthority({
            legacyDirectory: conflicting.legacy,
            serverDirectory: conflicting.server,
            buildVersion: BUILD_VERSION,
          }),
        ).rejects.toThrow(
          boundary === "backup-published"
            ? "DESKTOP_STORAGE_BACKUP_CONFLICT"
            : "DESKTOP_STORAGE_DATABASE_CONFLICT",
        );
        expect(await readFile(published)).toEqual(conflictingBytes);
      }
    });

    it("reruns safely after every durable publication boundary", async () => {
      const boundaries: DesktopStorageAuthorityBoundary[] = [
        "backup-temp-synced",
        "backup-published",
        "server-temp-synced",
        "server-database-published",
        "authority-temp-synced",
        "authority-published",
        "legacy-guard-temp-synced",
        "legacy-guard-marker-published",
        "legacy-final-removed",
      ];

      for (const boundary of boundaries) {
        const { legacy, server } = await fixture();
        createRichLegacyDatabase(path.join(legacy, "junban.db"));
        await expect(
          prepareDesktopStorageAuthority({
            legacyDirectory: legacy,
            serverDirectory: server,
            buildVersion: BUILD_VERSION,
            onBoundary: (current) => {
              if (current === boundary) throw new Error(`CRASH:${boundary}`);
            },
          }),
          boundary,
        ).rejects.toThrow(`CRASH:${boundary}`);

        await expect(
          prepareDesktopStorageAuthority({
            legacyDirectory: legacy,
            serverDirectory: server,
            buildVersion: BUILD_VERSION,
          }),
          boundary,
        ).resolves.toMatchObject({ databasePath: path.join(server, "junban.db") });
        const database = new Database(path.join(server, "junban.db"), { readonly: true });
        expect(database.prepare("SELECT title FROM tasks WHERE id = 'task-1'").pluck().get()).toBe(
          "Preserved task",
        );
        database.close();
      }
    });

    it("never automatically rolls a damaged authoritative database back to its valid backup", async () => {
      const { legacy, server } = await fixture();
      createRichLegacyDatabase(path.join(legacy, "junban.db"));
      await prepareDesktopStorageAuthority({
        legacyDirectory: legacy,
        serverDirectory: server,
        buildVersion: BUILD_VERSION,
      });
      const retainedBackup = await readFile(
        path.join(legacy, "backups", "desktop-authority-v1", "junban.db.pre-cutover.db"),
      );
      await writeFile(path.join(server, "junban.db"), "damaged authoritative database");

      await expect(
        prepareDesktopStorageAuthority({
          legacyDirectory: legacy,
          serverDirectory: server,
          buildVersion: "1.0.20",
        }),
      ).rejects.toThrow("DESKTOP_STORAGE_DATABASE_MISSING");
      expect(await readFile(path.join(server, "junban.db"), "utf8")).toBe(
        "damaged authoritative database",
      );
      expect(
        await readFile(
          path.join(legacy, "backups", "desktop-authority-v1", "junban.db.pre-cutover.db"),
        ),
      ).toEqual(retainedBackup);
    });

    it("preserves every artifact from an attempted old-version write and fails closed", async () => {
      const { legacy, server } = await fixture();
      createRichLegacyDatabase(path.join(legacy, "junban.db"));
      await prepareDesktopStorageAuthority({
        legacyDirectory: legacy,
        serverDirectory: server,
        buildVersion: BUILD_VERSION,
      });

      createRichLegacyDatabase(path.join(legacy, "junban.db"));
      await rm(path.join(legacy, "junban.db.tmp"));
      createRichLegacyDatabase(path.join(legacy, "junban.db.tmp"));
      const attemptedTemp = await readFile(path.join(legacy, "junban.db.tmp"));
      await writeSaveMarker(legacy, attemptedTemp, true);
      await writeFile(path.join(legacy, "junban.db.bak"), attemptedTemp);
      await writeFile(path.join(legacy, "junban.db.save-in-progress.json.tmp"), "old marker temp");
      const evidence = new Map<string, Buffer>();
      for (const name of [
        "junban.db",
        "junban.db.tmp",
        "junban.db.bak",
        "junban.db.save-in-progress.json",
        "junban.db.save-in-progress.json.tmp",
      ]) {
        evidence.set(name, await readFile(path.join(legacy, name)));
      }

      await expect(
        prepareDesktopStorageAuthority({
          legacyDirectory: legacy,
          serverDirectory: server,
          buildVersion: "1.0.20",
        }),
      ).rejects.toThrow("LEGACY_DOWNGRADE_ARTIFACTS_PRESENT");
      for (const [name, bytes] of evidence) {
        expect(await readFile(path.join(legacy, name))).toEqual(bytes);
      }
    });
  },
);
