import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { describe, expect, it, vi } from "vitest";
import * as schema from "../../src/db/schema.js";
import { runMigrations } from "../../src/db/migrate.js";
import {
  acquireNodeLiveConnectionLease,
  createNodeMigrationBackup,
  getNodeMigrationBackupDirectory,
  getNodeRestoreLockPath,
  getNodeRestoreMarkerPath,
  inspectNodeLiveConnectionLeases,
  listNodeMigrationBackups,
  NODE_MIGRATION_BACKUP_RETENTION,
  recoverInterruptedNodeRestore,
  restoreNodeMigrationBackup,
  withNodeRestoreLock,
  type NodeRestorePhase,
} from "../../src/db/migration-backup.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsFolder = path.resolve(__dirname, "../../src/db/migrations");

function foreignKeyOnDelete(sqlite: Database.Database, tableName: string, columnName: string) {
  const rows = sqlite.prepare(`PRAGMA foreign_key_list(${tableName})`).all() as Array<{
    from: string;
    on_delete: string;
  }>;
  return rows.find((row) => row.from === columnName)?.on_delete;
}

function readOwnedRestoreLock(dbPath: string): Record<string, unknown> {
  let marker: Record<string, unknown> | undefined;
  withNodeRestoreLock(
    dbPath,
    "startup",
    () => {
      marker = JSON.parse(fs.readFileSync(getNodeRestoreLockPath(dbPath), "utf8")) as Record<
        string,
        unknown
      >;
    },
    { waitMs: 0 },
  );
  if (!marker) throw new Error("Restore lock was not captured");
  return marker;
}

function writeRestoreLock(dbPath: string, marker: Record<string, unknown>): void {
  fs.writeFileSync(getNodeRestoreLockPath(dbPath), `${JSON.stringify(marker)}\n`, { mode: 0o600 });
}

function indexExists(sqlite: Database.Database, indexName: string): boolean {
  const row = sqlite
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?")
    .get(indexName);
  return Boolean(row);
}

interface MigrationJournal {
  entries: Array<{ idx: number; tag: string; when: number }>;
}

function canonicalJournal(): MigrationJournal {
  return JSON.parse(
    fs.readFileSync(path.join(migrationsFolder, "meta", "_journal.json"), "utf8"),
  ) as MigrationJournal;
}

function copyMigrationsThrough(lastIndex: number): string {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-migrations-"));
  fs.mkdirSync(path.join(tempDir, "meta"), { recursive: true });
  for (const entry of fs.readdirSync(migrationsFolder)) {
    const match = entry.match(/^(\d{4})_.*\.sql$/);
    if (!match || Number(match[1]) > lastIndex) continue;
    fs.copyFileSync(path.join(migrationsFolder, entry), path.join(tempDir, entry));
  }
  for (const entry of fs.readdirSync(path.join(migrationsFolder, "meta"))) {
    if (entry === "_journal.json") {
      const journal = canonicalJournal();
      journal.entries = journal.entries.filter((migration) => migration.idx <= lastIndex);
      fs.writeFileSync(path.join(tempDir, "meta", entry), JSON.stringify(journal, null, 2));
      continue;
    }
    const match = entry.match(/^(\d{4})_snapshot\.json$/);
    if (match && Number(match[1]) <= lastIndex) {
      fs.copyFileSync(
        path.join(migrationsFolder, "meta", entry),
        path.join(tempDir, "meta", entry),
      );
    }
  }
  return tempDir;
}

function copyMigrationsThrough0009(): string {
  return copyMigrationsThrough(9);
}

function createLegacyWebDatabase(sqlite: Database.Database, migrationCount: number): void {
  const journal = canonicalJournal();
  if (migrationCount < 1 || migrationCount > journal.entries.length) {
    throw new Error("Legacy fixture migration count is out of range");
  }
  const temporaryMigrations =
    migrationCount === journal.entries.length ? null : copyMigrationsThrough(migrationCount - 1);
  try {
    migrate(drizzle(sqlite, { schema }), {
      migrationsFolder: temporaryMigrations ?? migrationsFolder,
    });
  } finally {
    if (temporaryMigrations) {
      fs.rmSync(temporaryMigrations, { recursive: true, force: true });
    }
  }
  sqlite.exec(`
    DROP TABLE __drizzle_migrations;
    CREATE TABLE __junban_web_migrations (
      id text PRIMARY KEY NOT NULL,
      applied_at text NOT NULL
    );
  `);
  const insert = sqlite.prepare(
    "INSERT INTO __junban_web_migrations (id, applied_at) VALUES (?, ?)",
  );
  for (const migration of journal.entries.slice(0, migrationCount)) {
    insert.run(migration.tag, new Date(migration.when).toISOString());
  }
}

function drizzleJournal(sqlite: Database.Database): Array<{ hash: string; createdAt: number }> {
  return sqlite
    .prepare("SELECT hash, created_at AS createdAt FROM __drizzle_migrations ORDER BY created_at")
    .all() as Array<{ hash: string; createdAt: number }>;
}

describe("SQLite migrations", () => {
  it("apply FK corrections and targeted indexes", () => {
    const sqlite = new Database(":memory:");
    try {
      sqlite.pragma("foreign_keys = ON");
      const db = drizzle(sqlite, { schema });
      migrate(db, { migrationsFolder });

      expect(foreignKeyOnDelete(sqlite, "projects", "parent_id")).toBe("SET NULL");
      expect(foreignKeyOnDelete(sqlite, "tasks", "section_id")).toBe("SET NULL");
      expect(indexExists(sqlite, "idx_tasks_project_id")).toBe(true);
      expect(indexExists(sqlite, "idx_tasks_section_id")).toBe(true);
      expect(indexExists(sqlite, "idx_chat_messages_session_id")).toBe(true);
      expect(indexExists(sqlite, "idx_task_tags_tag_id")).toBe(true);
      expect(indexExists(sqlite, "idx_task_relations_related_task_id")).toBe(true);
      expect(indexExists(sqlite, "idx_task_templates_project_id")).toBe(true);
      expect(indexExists(sqlite, "idx_tasks_recurrence_source_id")).toBe(true);
      expect(indexExists(sqlite, "idx_reminder_occurrences_task_scheduled")).toBe(true);
      expect(indexExists(sqlite, "idx_reminder_occurrences_due")).toBe(true);
      expect(indexExists(sqlite, "idx_reminder_occurrences_claim_expiry")).toBe(true);
      expect(indexExists(sqlite, "idx_reminder_occurrences_task_status")).toBe(true);
      expect(indexExists(sqlite, "idx_reminder_occurrences_owner_claim")).toBe(true);
      expect(indexExists(sqlite, "idx_reminder_occurrences_terminal_updated")).toBe(true);
      expect(
        sqlite
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
          .get("reminder_delivery_lease"),
      ).toEqual({ name: "reminder_delivery_lease" });
      expect(
        sqlite.prepare("SELECT recurrence_source_id FROM tasks LIMIT 1").columns()[0]?.name,
      ).toBe("recurrence_source_id");
      expect(sqlite.prepare("SELECT creation_identity FROM tasks LIMIT 1").columns()[0]?.name).toBe(
        "creation_identity",
      );
      expect(indexExists(sqlite, "idx_tasks_creation_identity")).toBe(true);
      expect(
        sqlite.prepare("SELECT reserved_result_bytes FROM operation_receipts LIMIT 1").columns()[0]
          ?.name,
      ).toBe("reserved_result_bytes");
      expect(() =>
        sqlite
          .prepare(
            `INSERT INTO operation_receipts
              (operation, identity, identity_version, issued_at, fingerprint, state,
               result_json, result_bytes, reserved_result_bytes, created_at, updated_at)
             VALUES (?, ?, 1, 1, ?, 'pending', NULL, 0, 0, ?, ?)`,
          )
          .run(
            "tasks.update",
            "junban-1.1.123456789012345678901",
            "a".repeat(64),
            "2026-07-13T12:00:00.000Z",
            "2026-07-13T12:00:00.000Z",
          ),
      ).toThrow(/CHECK constraint failed/);
    } finally {
      sqlite.close();
    }
  });

  it("hands a full valid legacy web journal to the exact Drizzle journal without replaying DDL", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-web-handoff-full-"));
    const dbPath = path.join(tempDir, "junban.db");
    const sqlite = new Database(dbPath);
    try {
      const journal = canonicalJournal();
      createLegacyWebDatabase(sqlite, journal.entries.length);
      sqlite
        .prepare(
          "INSERT INTO tasks (id, title, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run("legacy-task", "Preserved legacy task", "pending", "2026-01-01", "2026-01-01");

      const result = runMigrations(drizzle(sqlite, { schema }), { databasePath: dbPath });
      const expected = readMigrationFiles({ migrationsFolder }).map((migration) => ({
        hash: migration.hash,
        createdAt: migration.folderMillis,
      }));

      expect(result.backupPath).toBeTruthy();
      expect(drizzleJournal(sqlite)).toEqual(expected);
      expect(sqlite.prepare("SELECT title FROM tasks WHERE id = ?").get("legacy-task")).toEqual({
        title: "Preserved legacy task",
      });
      expect(listNodeMigrationBackups(dbPath)).toEqual([result.backupPath]);
    } finally {
      sqlite.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("hands off a valid web prefix and applies only the native migration suffix", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-web-handoff-prefix-"));
    const dbPath = path.join(tempDir, "junban.db");
    const sqlite = new Database(dbPath);
    try {
      createLegacyWebDatabase(sqlite, 10);
      expect(indexExists(sqlite, "idx_tasks_project_id")).toBe(false);

      runMigrations(drizzle(sqlite, { schema }), { databasePath: dbPath });

      expect(indexExists(sqlite, "idx_tasks_project_id")).toBe(true);
      expect(
        sqlite.prepare("SELECT recurrence_source_id FROM tasks LIMIT 1").columns()[0]?.name,
      ).toBe("recurrence_source_id");
      expect(drizzleJournal(sqlite)).toEqual(
        readMigrationFiles({ migrationsFolder }).map((migration) => ({
          hash: migration.hash,
          createdAt: migration.folderMillis,
        })),
      );
    } finally {
      sqlite.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("recovers an empty standard Drizzle journal from the valid web prefix after backup", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-empty-drizzle-handoff-"));
    const dbPath = path.join(tempDir, "junban.db");
    const sqlite = new Database(dbPath);
    try {
      createLegacyWebDatabase(sqlite, 10);
      sqlite.exec(`CREATE TABLE __drizzle_migrations (
        id SERIAL PRIMARY KEY,
        hash text NOT NULL,
        created_at numeric
      )`);

      const result = runMigrations(drizzle(sqlite, { schema }), { databasePath: dbPath });

      expect(result.backupPath).toBeTruthy();
      expect(drizzleJournal(sqlite)).toEqual(
        readMigrationFiles({ migrationsFolder }).map((migration) => ({
          hash: migration.hash,
          createdAt: migration.folderMillis,
        })),
      );
      expect(indexExists(sqlite, "idx_tasks_project_id")).toBe(true);
    } finally {
      sqlite.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("accepts the expected post-handoff state when Drizzle extends the older web prefix", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-web-handoff-mixed-healthy-"));
    const dbPath = path.join(tempDir, "junban.db");
    const sqlite = new Database(dbPath);
    try {
      createLegacyWebDatabase(sqlite, canonicalJournal().entries.length);
      const db = drizzle(sqlite, { schema });
      runMigrations(db, { databasePath: dbPath });
      const fullDrizzleJournal = drizzleJournal(sqlite);
      const olderWebIds = canonicalJournal()
        .entries.slice(0, 10)
        .map(({ tag }) => tag);
      sqlite
        .prepare(
          `DELETE FROM __junban_web_migrations WHERE id NOT IN (${olderWebIds.map(() => "?").join(", ")})`,
        )
        .run(...olderWebIds);

      const result = runMigrations(db, { databasePath: dbPath });

      expect(result.backupPath).toBeNull();
      expect(drizzleJournal(sqlite)).toEqual(fullDrizzleJournal);
    } finally {
      sqlite.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("rejects a malformed older web journal even when the Drizzle prefix is healthy", () => {
    const sqlite = new Database(":memory:");
    try {
      createLegacyWebDatabase(sqlite, canonicalJournal().entries.length);
      const db = drizzle(sqlite, { schema });
      runMigrations(db);
      sqlite
        .prepare("UPDATE __junban_web_migrations SET applied_at = ? WHERE id = ?")
        .run("malformed-after-handoff", "0000_cool_spencer_smythe");

      expect(() => runMigrations(db)).toThrow(/__junban_web_migrations row 1 is malformed/i);
    } finally {
      sqlite.close();
    }
  });

  it.each([
    {
      name: "unexpected schema",
      create: (sqlite: Database.Database) =>
        sqlite.exec(`CREATE TABLE __drizzle_migrations (
          id INTEGER PRIMARY KEY,
          hash text NOT NULL,
          created_at numeric
        )`),
      error: /__drizzle_migrations has an unexpected schema/i,
    },
    {
      name: "fabricated latest hash",
      create: (sqlite: Database.Database) => {
        sqlite.exec(`CREATE TABLE __drizzle_migrations (
          id SERIAL PRIMARY KEY,
          hash text NOT NULL,
          created_at numeric
        )`);
        const first = readMigrationFiles({ migrationsFolder })[0];
        sqlite
          .prepare("INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)")
          .run("f".repeat(64), first?.folderMillis);
      },
      error: /not the exact canonical hash\/created_at prefix/i,
    },
    {
      name: "gapped canonical rows",
      create: (sqlite: Database.Database) => {
        sqlite.exec(`CREATE TABLE __drizzle_migrations (
          id SERIAL PRIMARY KEY,
          hash text NOT NULL,
          created_at numeric
        )`);
        const migrations = readMigrationFiles({ migrationsFolder });
        const insert = sqlite.prepare(
          "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
        );
        insert.run(migrations[0]?.hash, migrations[0]?.folderMillis);
        insert.run(migrations[2]?.hash, migrations[2]?.folderMillis);
      },
      error: /not the exact canonical hash\/created_at prefix/i,
    },
    {
      name: "future unknown row",
      create: (sqlite: Database.Database) => {
        sqlite.exec(`CREATE TABLE __drizzle_migrations (
          id SERIAL PRIMARY KEY,
          hash text NOT NULL,
          created_at numeric
        )`);
        const migrations = readMigrationFiles({ migrationsFolder });
        const last = migrations.at(-1);
        sqlite
          .prepare("INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)")
          .run("a".repeat(64), Number(last?.folderMillis) + 1);
      },
      error: /not the exact canonical hash\/created_at prefix/i,
    },
    {
      name: "shorter nonempty mixed prefix",
      create: (sqlite: Database.Database) => {
        sqlite.exec(`CREATE TABLE __drizzle_migrations (
          id SERIAL PRIMARY KEY,
          hash text NOT NULL,
          created_at numeric
        )`);
        const first = readMigrationFiles({ migrationsFolder })[0];
        sqlite
          .prepare("INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)")
          .run(first?.hash, first?.folderMillis);
      },
      error: /conflicts with the longer __junban_web_migrations prefix/i,
    },
  ])("rejects a $name Drizzle journal before migration", ({ create, error }) => {
    const sqlite = new Database(":memory:");
    try {
      createLegacyWebDatabase(sqlite, 3);
      create(sqlite);
      const applyMigrations = vi.fn();

      expect(() => runMigrations(drizzle(sqlite, { schema }), { applyMigrations })).toThrow(error);
      expect(applyMigrations).not.toHaveBeenCalled();
      expect(() => sqlite.prepare("SELECT recurrence_source_id FROM tasks LIMIT 1")).toThrow();
    } finally {
      sqlite.close();
    }
  });

  it.each([
    {
      name: "unknown",
      change: (sqlite: Database.Database) =>
        sqlite
          .prepare("INSERT INTO __junban_web_migrations (id, applied_at) VALUES (?, ?)")
          .run("9999_unknown", "2026-01-01T00:00:00.000Z"),
      error: /unknown migration ID/i,
    },
    {
      name: "gapped",
      change: (sqlite: Database.Database) =>
        sqlite.prepare("DELETE FROM __junban_web_migrations WHERE id = ?").run("0001_cool_rictor"),
      error: /not an exact contiguous prefix/i,
    },
    {
      name: "out-of-order",
      change: (sqlite: Database.Database) => {
        sqlite
          .prepare("DELETE FROM __junban_web_migrations WHERE id = ?")
          .run("0000_cool_spencer_smythe");
        sqlite
          .prepare("INSERT INTO __junban_web_migrations (id, applied_at) VALUES (?, ?)")
          .run("0000_cool_spencer_smythe", "2026-01-01T00:00:00.000Z");
      },
      error: /not an exact contiguous prefix/i,
    },
    {
      name: "duplicate/malformed",
      change: (sqlite: Database.Database) =>
        sqlite.exec(`
          ALTER TABLE __junban_web_migrations RENAME TO old_web_migrations;
          CREATE TABLE __junban_web_migrations (id text NOT NULL, applied_at text NOT NULL);
          INSERT INTO __junban_web_migrations SELECT id, applied_at FROM old_web_migrations;
          INSERT INTO __junban_web_migrations SELECT id, applied_at FROM old_web_migrations WHERE id = '0000_cool_spencer_smythe';
          DROP TABLE old_web_migrations;
        `),
      error: /unexpected schema/i,
    },
    {
      name: "missing",
      change: (sqlite: Database.Database) => sqlite.exec("DROP TABLE __junban_web_migrations"),
      error: /populated database has neither __drizzle_migrations nor __junban_web_migrations/i,
    },
    {
      name: "malformed",
      change: (sqlite: Database.Database) =>
        sqlite.exec(
          "UPDATE __junban_web_migrations SET applied_at = 'not-a-timestamp' WHERE id = '0000_cool_spencer_smythe'",
        ),
      error: /row 1 is malformed/i,
    },
  ])(
    "rejects a $name populated legacy web journal before schema migration",
    ({ change, error }) => {
      const sqlite = new Database(":memory:");
      try {
        createLegacyWebDatabase(sqlite, 3);
        change(sqlite);
        const applyMigrations = vi.fn();

        expect(() => runMigrations(drizzle(sqlite, { schema }), { applyMigrations })).toThrow(
          error,
        );
        expect(applyMigrations).not.toHaveBeenCalled();
        expect(
          sqlite
            .prepare(
              "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'",
            )
            .get(),
        ).toBeUndefined();
        expect(sqlite.prepare("SELECT parent_id FROM tasks LIMIT 1").columns()[0]?.name).toBe(
          "parent_id",
        );
        expect(() => sqlite.prepare("SELECT recurrence_source_id FROM tasks LIMIT 1")).toThrow();
      } finally {
        sqlite.close();
      }
    },
  );

  it("rolls back an injected journal handoff failure and retains the original database bytes", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-web-handoff-rollback-"));
    const dbPath = path.join(tempDir, "junban.db");
    let sqlite = new Database(dbPath);
    createLegacyWebDatabase(sqlite, canonicalJournal().entries.length);
    sqlite.close();
    const original = fs.readFileSync(dbPath);
    sqlite = new Database(dbPath);
    try {
      expect(() =>
        runMigrations(drizzle(sqlite, { schema }), {
          databasePath: dbPath,
          beforeWebJournalHandoffEntry: (_migrationId, index) => {
            if (index === 2) throw new Error("injected handoff failure");
          },
        }),
      ).toThrow(/transactional.*injected handoff failure.*backup is retained/i);
      expect(
        sqlite
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'",
          )
          .get(),
      ).toBeUndefined();
      expect(listNodeMigrationBackups(dbPath)).toHaveLength(1);
    } finally {
      sqlite.close();
    }
    try {
      expect(fs.readFileSync(dbPath)).toEqual(original);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("creates the migration backup before beginning a web journal handoff", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-web-handoff-backup-"));
    const dbPath = path.join(tempDir, "junban.db");
    const sqlite = new Database(dbPath);
    const events: string[] = [];
    try {
      createLegacyWebDatabase(sqlite, canonicalJournal().entries.length);
      runMigrations(drizzle(sqlite, { schema }), {
        databasePath: dbPath,
        createBackup: (client, target) => {
          events.push("backup");
          return createNodeMigrationBackup(client, target);
        },
        beforeWebJournalHandoffEntry: () => events.push("handoff"),
      });
      expect(events[0]).toBe("backup");
      expect(events.slice(1)).toHaveLength(canonicalJournal().entries.length);
      expect(new Set(events.slice(1))).toEqual(new Set(["handoff"]));
    } finally {
      sqlite.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("revalidates journals under BEGIN IMMEDIATE after backup before granting handoff authority", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-web-handoff-revalidate-"));
    const dbPath = path.join(tempDir, "junban.db");
    const sqlite = new Database(dbPath);
    try {
      createLegacyWebDatabase(sqlite, 3);

      expect(() =>
        runMigrations(drizzle(sqlite, { schema }), {
          databasePath: dbPath,
          createBackup: (client, target) => {
            const backupPath = createNodeMigrationBackup(client, target);
            const interleavingWriter = new Database(target);
            try {
              interleavingWriter
                .prepare("UPDATE __junban_web_migrations SET applied_at = ? WHERE id = ?")
                .run("interleaved-invalid-timestamp", "0000_cool_spencer_smythe");
            } finally {
              interleavingWriter.close();
            }
            return backupPath;
          },
        }),
      ).toThrow(/row 1 is malformed.*pre-migration backup is retained/i);

      expect(
        sqlite
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'",
          )
          .get(),
      ).toBeUndefined();
      expect(
        sqlite
          .prepare(
            "SELECT applied_at FROM __junban_web_migrations WHERE id = '0000_cool_spencer_smythe'",
          )
          .get(),
      ).toEqual({ applied_at: "interleaved-invalid-timestamp" });
      expect(listNodeMigrationBackups(dbPath)).toHaveLength(1);
    } finally {
      sqlite.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("applies the authorized in-memory suffix even if its staged SQL file is later replaced", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-migration-snapshot-"));
    const dbPath = path.join(tempDir, "junban.db");
    const stagedMigrations = copyMigrationsThrough(canonicalJournal().entries.length - 1);
    const sqlite = new Database(dbPath);
    try {
      createLegacyWebDatabase(sqlite, 10);
      const stagedSnapshot = readMigrationFiles({ migrationsFolder: stagedMigrations });
      const replacedPath = path.join(stagedMigrations, "0010_equal_the_call.sql");

      runMigrations(drizzle(sqlite, { schema }), {
        databasePath: dbPath,
        migrationsFolder: stagedMigrations,
        createBackup: (client, target) => {
          const backupPath = createNodeMigrationBackup(client, target);
          fs.writeFileSync(replacedPath, "CREATE TABLE unauthorized_replacement (id text);\n");
          return backupPath;
        },
      });

      expect(
        sqlite
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'unauthorized_replacement'",
          )
          .get(),
      ).toBeUndefined();
      expect(indexExists(sqlite, "idx_tasks_project_id")).toBe(true);
      expect(drizzleJournal(sqlite)).toEqual(
        stagedSnapshot.map((migration) => ({
          hash: migration.hash,
          createdAt: migration.folderMillis,
        })),
      );
    } finally {
      sqlite.close();
      fs.rmSync(stagedMigrations, { recursive: true, force: true });
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("rejects migration SQL inventory not authorized by the journal before database mutation", () => {
    const stagedMigrations = copyMigrationsThrough(canonicalJournal().entries.length - 1);
    const sqlite = new Database(":memory:");
    try {
      fs.writeFileSync(path.join(stagedMigrations, "9999_unjournaled.sql"), "SELECT 1;\n");

      expect(() =>
        runMigrations(drizzle(sqlite, { schema }), { migrationsFolder: stagedMigrations }),
      ).toThrow(/inventory does not exactly match its metadata journal/i);
      expect(
        sqlite
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'",
          )
          .get(),
      ).toBeUndefined();
    } finally {
      sqlite.close();
      fs.rmSync(stagedMigrations, { recursive: true, force: true });
    }
  });

  it("is idempotent after a completed web journal handoff", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-web-handoff-idempotent-"));
    const dbPath = path.join(tempDir, "junban.db");
    const sqlite = new Database(dbPath);
    try {
      createLegacyWebDatabase(sqlite, canonicalJournal().entries.length);
      const db = drizzle(sqlite, { schema });
      runMigrations(db, { databasePath: dbPath });
      const before = drizzleJournal(sqlite);
      const createBackup = vi.fn(() => "unexpected-backup");
      const beforeWebJournalHandoffEntry = vi.fn();

      const result = runMigrations(db, {
        databasePath: dbPath,
        createBackup,
        beforeWebJournalHandoffEntry,
      });

      expect(result.backupPath).toBeNull();
      expect(createBackup).not.toHaveBeenCalled();
      expect(beforeWebJournalHandoffEntry).not.toHaveBeenCalled();
      expect(drizzleJournal(sqlite)).toEqual(before);
      expect(listNodeMigrationBackups(dbPath)).toHaveLength(1);
    } finally {
      sqlite.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("leaves empty and true Drizzle databases on the native migration path", () => {
    const empty = new Database(":memory:");
    const existing = new Database(":memory:");
    try {
      const emptyHandoff = vi.fn();
      runMigrations(drizzle(empty, { schema }), {
        beforeWebJournalHandoffEntry: emptyHandoff,
      });
      expect(emptyHandoff).not.toHaveBeenCalled();
      expect(empty.prepare("SELECT COUNT(*) AS count FROM __drizzle_migrations").get()).toEqual({
        count: canonicalJournal().entries.length,
      });
      expect(
        empty
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__junban_web_migrations'",
          )
          .get(),
      ).toBeUndefined();

      migrate(drizzle(existing, { schema }), { migrationsFolder });
      const before = drizzleJournal(existing);
      const existingHandoff = vi.fn();
      runMigrations(drizzle(existing, { schema }), {
        beforeWebJournalHandoffEntry: existingHandoff,
      });
      expect(existingHandoff).not.toHaveBeenCalled();
      expect(drizzleJournal(existing)).toEqual(before);
    } finally {
      empty.close();
      existing.close();
    }
  });

  it("upgrades persisted pending receipts to worst-case reservations", () => {
    const sqlite = new Database(":memory:");
    try {
      const executeMigration = (name: string) =>
        sqlite.exec(
          fs
            .readFileSync(path.join(migrationsFolder, name), "utf8")
            .replaceAll("--> statement-breakpoint", ""),
        );
      executeMigration("0015_operation_receipts.sql");
      const insert = sqlite.prepare(
        `INSERT INTO operation_receipts
          (operation, identity, identity_version, issued_at, fingerprint, state,
           result_json, result_bytes, created_at, updated_at)
         VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const timestamp = "2026-07-13T12:00:00.000Z";
      insert.run(
        "tasks.update",
        "junban-1.1.123456789012345678901",
        1,
        "a".repeat(64),
        "pending",
        null,
        0,
        timestamp,
        timestamp,
      );
      const resultJson = JSON.stringify({ version: 1, hasValue: true, value: "done" });
      insert.run(
        "tasks.update",
        "junban-1.2.123456789012345678902",
        2,
        "a".repeat(64),
        "committed",
        resultJson,
        Buffer.byteLength(resultJson),
        timestamp,
        timestamp,
      );

      executeMigration("0016_receipt_reservations.sql");
      expect(
        sqlite
          .prepare(
            "SELECT state, reserved_result_bytes AS reserved FROM operation_receipts ORDER BY issued_at",
          )
          .all(),
      ).toEqual([
        { state: "pending", reserved: 32 * 1024 * 1024 },
        { state: "committed", reserved: 0 },
      ]);
    } finally {
      sqlite.close();
    }
  });

  it("normalizes legacy retryable reservations and expires excess pending authority", () => {
    const sqlite = new Database(":memory:");
    try {
      const executeMigration = (name: string) =>
        sqlite.exec(
          fs
            .readFileSync(path.join(migrationsFolder, name), "utf8")
            .replaceAll("--> statement-breakpoint", ""),
        );
      executeMigration("0015_operation_receipts.sql");
      executeMigration("0016_receipt_reservations.sql");
      const recent = new Date().toISOString();
      const stale = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
      sqlite
        .prepare(
          "INSERT INTO operation_receipt_authority (scope, pruned_through_issued_at, updated_at) VALUES ('task-mutations', 0, ?)",
        )
        .run(recent);
      const insert = sqlite.prepare(
        `INSERT INTO operation_receipts
          (operation, identity, identity_version, issued_at, fingerprint, state,
           result_json, result_bytes, reserved_result_bytes, created_at, updated_at)
         VALUES ('tasks.update', ?, 1, ?, ?, ?, NULL, 0, 33554432, ?, ?)`,
      );
      insert.run("junban-1.1.123456789012345678901", 1, "a".repeat(64), "pending", recent, recent);
      insert.run("junban-1.2.123456789012345678902", 2, "a".repeat(64), "pending", recent, recent);
      insert.run(
        "junban-1.3.123456789012345678903",
        3,
        "a".repeat(64),
        "retryable",
        recent,
        recent,
      );
      insert.run("junban-1.4.123456789012345678904", 4, "a".repeat(64), "pending", stale, stale);

      executeMigration("0017_retryable_receipt_reservations.sql");
      executeMigration("0018_receipt_physical_accounting.sql");

      expect(
        sqlite
          .prepare(
            "SELECT issued_at AS issuedAt, state, reserved_result_bytes AS reserved FROM operation_receipts ORDER BY issued_at",
          )
          .all(),
      ).toEqual([
        { issuedAt: 2, state: "pending", reserved: 32 * 1024 * 1024 },
        { issuedAt: 3, state: "retryable", reserved: 0 },
      ]);
      expect(
        sqlite
          .prepare(
            "SELECT pruned_through_issued_at AS cutoff FROM operation_receipt_authority WHERE scope = 'task-mutations'",
          )
          .get(),
      ).toEqual({ cutoff: 4 });
      expect(() =>
        sqlite
          .prepare(
            `INSERT INTO operation_receipts
              (operation, identity, identity_version, issued_at, fingerprint, state,
               result_json, result_bytes, reserved_result_bytes, created_at, updated_at)
             VALUES ('tasks.update', 'junban-1.5.123456789012345678905', 1, 5, ?,
                     'retryable', NULL, 0, 33554432, ?, ?)`,
          )
          .run("a".repeat(64), recent, recent),
      ).toThrow(/CHECK constraint failed/);
    } finally {
      sqlite.close();
    }
  });

  it("counts finalized result JSON once and retains committed rows near logical capacity", () => {
    const sqlite = new Database(":memory:");
    try {
      const executeMigration = (name: string) =>
        sqlite.exec(
          fs
            .readFileSync(path.join(migrationsFolder, name), "utf8")
            .replaceAll("--> statement-breakpoint", ""),
        );
      executeMigration("0015_operation_receipts.sql");
      executeMigration("0016_receipt_reservations.sql");
      const timestamp = new Date().toISOString();
      const payload = "x".repeat(21 * 1024 * 1024 - 128);
      const resultJson = JSON.stringify({ version: 1, hasValue: true, value: payload });
      const insert = sqlite.prepare(
        `INSERT INTO operation_receipts
          (operation, identity, identity_version, issued_at, fingerprint, state,
           result_json, result_bytes, reserved_result_bytes, created_at, updated_at)
         VALUES ('tasks.update', ?, 1, ?, ?, 'committed', ?, ?, 0, ?, ?)`,
      );
      for (let issuedAt = 1; issuedAt <= 3; issuedAt += 1) {
        insert.run(
          `junban-1.${issuedAt}.12345678901234567890${issuedAt}`,
          issuedAt,
          "a".repeat(64),
          resultJson,
          Buffer.byteLength(resultJson),
          timestamp,
          timestamp,
        );
      }

      executeMigration("0017_retryable_receipt_reservations.sql");
      executeMigration("0018_receipt_physical_accounting.sql");

      expect(
        sqlite
          .prepare("SELECT issued_at AS issuedAt FROM operation_receipts ORDER BY issued_at")
          .all(),
      ).toEqual([{ issuedAt: 1 }, { issuedAt: 2 }, { issuedAt: 3 }]);
    } finally {
      sqlite.close();
    }
  }, 30_000);

  it("preserves populated child rows when applying the FK table rebuild migration", () => {
    const tempMigrations = copyMigrationsThrough0009();
    const sqlite = new Database(":memory:");
    try {
      sqlite.pragma("foreign_keys = ON");
      const db = drizzle(sqlite, { schema });
      migrate(db, { migrationsFolder: tempMigrations });

      sqlite
        .prepare(
          "INSERT INTO projects (id, name, color, parent_id, is_favorite, view_style, sort_order, archived, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run("project-1", "Project", "#3b82f6", null, 0, "list", 0, 0, "2026-01-01T00:00:00.000Z");
      sqlite
        .prepare(
          "INSERT INTO projects (id, name, color, parent_id, is_favorite, view_style, sort_order, archived, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          "project-child",
          "Child Project",
          "#3b82f6",
          "project-1",
          0,
          "list",
          0,
          0,
          "2026-01-01T00:00:00.000Z",
        );
      sqlite
        .prepare(
          "INSERT INTO sections (id, project_id, name, sort_order, is_collapsed, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run("section-1", "project-1", "Backlog", 0, 0, "2026-01-01T00:00:00.000Z");
      sqlite
        .prepare(
          "INSERT INTO tasks (id, title, status, project_id, section_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          "task-1",
          "Parent",
          "pending",
          "project-1",
          "section-1",
          "2026-01-01T00:00:00.000Z",
          "2026-01-01T00:00:00.000Z",
        );
      sqlite
        .prepare(
          "INSERT INTO tasks (id, title, status, project_id, parent_id, section_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          "task-2",
          "Child",
          "pending",
          "project-1",
          "task-1",
          "section-1",
          "2026-01-01T00:00:00.000Z",
          "2026-01-01T00:00:00.000Z",
        );
      sqlite
        .prepare("INSERT INTO tags (id, name, color) VALUES (?, ?, ?)")
        .run("tag-1", "tag", "#fff");
      sqlite
        .prepare("INSERT INTO task_tags (task_id, tag_id) VALUES (?, ?)")
        .run("task-1", "tag-1");
      sqlite
        .prepare(
          "INSERT INTO task_comments (id, task_id, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(
          "comment-1",
          "task-1",
          "comment",
          "2026-01-01T00:00:00.000Z",
          "2026-01-01T00:00:00.000Z",
        );
      sqlite
        .prepare("INSERT INTO task_activity (id, task_id, action, created_at) VALUES (?, ?, ?, ?)")
        .run("activity-1", "task-1", "created", "2026-01-01T00:00:00.000Z");
      sqlite
        .prepare("INSERT INTO task_relations (task_id, related_task_id, type) VALUES (?, ?, ?)")
        .run("task-1", "task-2", "blocks");

      runMigrations(db);

      expect(
        sqlite
          .prepare("SELECT project_id, section_id, recurrence_source_id FROM tasks WHERE id = ?")
          .get("task-1"),
      ).toMatchObject({
        project_id: "project-1",
        section_id: "section-1",
        recurrence_source_id: null,
      });
      expect(
        sqlite.prepare("SELECT parent_id FROM projects WHERE id = ?").get("project-child"),
      ).toMatchObject({
        parent_id: "project-1",
      });
      expect(sqlite.prepare("SELECT COUNT(*) AS count FROM task_tags").get()).toMatchObject({
        count: 1,
      });
      expect(sqlite.prepare("SELECT COUNT(*) AS count FROM task_comments").get()).toMatchObject({
        count: 1,
      });
      expect(sqlite.prepare("SELECT COUNT(*) AS count FROM task_activity").get()).toMatchObject({
        count: 1,
      });
      expect(sqlite.prepare("SELECT COUNT(*) AS count FROM task_relations").get()).toMatchObject({
        count: 1,
      });
    } finally {
      sqlite.close();
      fs.rmSync(tempMigrations, { recursive: true, force: true });
    }
  });

  it("retains a validated backup and leaves data unchanged on an injected migration failure", () => {
    const tempMigrations = copyMigrationsThrough0009();
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-migration-failure-"));
    const dbPath = path.join(tempDir, "junban.db");
    const sqlite = new Database(dbPath);
    try {
      sqlite.pragma("foreign_keys = ON");
      const db = drizzle(sqlite, { schema });
      migrate(db, { migrationsFolder: tempMigrations });
      sqlite
        .prepare(
          "INSERT INTO tasks (id, title, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run("preserved", "Preserved task", "pending", "2026-01-01", "2026-01-01");

      expect(() =>
        runMigrations(db, {
          databasePath: dbPath,
          applyMigrations: () => {
            throw new Error("injected migration failure");
          },
        }),
      ).toThrow(/injected migration failure.*pre-migration backup is retained/i);

      expect(sqlite.prepare("SELECT title FROM tasks WHERE id = ?").get("preserved")).toEqual({
        title: "Preserved task",
      });
      const backups = listNodeMigrationBackups(dbPath);
      expect(backups).toHaveLength(1);
      expect(path.dirname(backups[0])).toBe(getNodeMigrationBackupDirectory(dbPath));
    } finally {
      sqlite.close();
      fs.rmSync(tempMigrations, { recursive: true, force: true });
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("does not start migrations when backup creation fails", () => {
    const tempMigrations = copyMigrationsThrough0009();
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-backup-failure-"));
    const dbPath = path.join(tempDir, "junban.db");
    const sqlite = new Database(dbPath);
    try {
      const db = drizzle(sqlite, { schema });
      migrate(db, { migrationsFolder: tempMigrations });
      const applyMigrations = vi.fn();

      expect(() =>
        runMigrations(db, {
          databasePath: dbPath,
          createBackup: () => {
            throw new Error("injected backup failure");
          },
          applyMigrations,
        }),
      ).toThrow(/backup failure.*migrations were not started/i);
      expect(applyMigrations).not.toHaveBeenCalled();
    } finally {
      sqlite.close();
      fs.rmSync(tempMigrations, { recursive: true, force: true });
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("writes a private cross-platform restore owner record and removes it on release", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-restore-lock-shape-"));
    const dbPath = path.join(tempDir, "junban.db");
    try {
      withNodeRestoreLock(dbPath, "startup", () => {
        const lockPath = getNodeRestoreLockPath(dbPath);
        const marker = JSON.parse(fs.readFileSync(lockPath, "utf8")) as Record<string, unknown>;
        expect(marker).toMatchObject({
          version: 1,
          databasePath: path.resolve(dbPath),
          pid: process.pid,
          purpose: "startup",
        });
        expect(marker.ownerId).toMatch(/^[a-f0-9]{32}$/);
        expect(marker.nonce).toMatch(/^[a-f0-9]{32}$/);
        expect(Date.parse(String(marker.processStartedAt))).not.toBeNaN();
        expect(Date.parse(String(marker.startedAt))).not.toBeNaN();
        expect(marker.processStartId === null || typeof marker.processStartId === "string").toBe(
          true,
        );
        if (process.platform !== "win32") {
          expect(fs.statSync(lockPath).mode & 0o777).toBe(0o600);
        }
      });
      expect(fs.existsSync(getNodeRestoreLockPath(dbPath))).toBe(false);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("reference-counts same-process live connection clients without duplicating owner files", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-live-lease-reentrant-"));
    const dbPath = path.join(tempDir, "junban.db");
    const first = acquireNodeLiveConnectionLease(dbPath);
    const second = acquireNodeLiveConnectionLease(dbPath);
    try {
      expect(second.leasePath).toBe(first.leasePath);
      expect(second.nonce).toBe(first.nonce);
      const marker = JSON.parse(fs.readFileSync(first.leasePath, "utf8")) as Record<
        string,
        unknown
      >;
      expect(marker).toMatchObject({
        version: 1,
        kind: "better-sqlite3-live-connection",
        databasePath: path.resolve(dbPath),
        ownerId: expect.stringMatching(/^[a-f0-9]{32}$/),
        nonce: first.nonce,
        pid: process.pid,
      });
      expect(Date.parse(String(marker.processStartedAt))).not.toBeNaN();
      expect(Date.parse(String(marker.startedAt))).not.toBeNaN();
      expect(marker.processStartId === null || typeof marker.processStartId === "string").toBe(
        true,
      );
      if (process.platform !== "win32") {
        expect(fs.statSync(first.leasePath).mode & 0o777).toBe(0o600);
      }
      expect(inspectNodeLiveConnectionLeases(dbPath)).toEqual([
        expect.objectContaining({ pid: process.pid, live: true }),
      ]);

      first.release();
      expect(inspectNodeLiveConnectionLeases(dbPath)).toHaveLength(1);

      expect(() =>
        withNodeRestoreLock(dbPath, "migration", () =>
          withNodeRestoreLock(dbPath, "migration", () => "nested", { waitMs: 0 }),
        ),
      ).not.toThrow();

      second.release();
      expect(inspectNodeLiveConnectionLeases(dbPath)).toEqual([]);
    } finally {
      first.release();
      second.release();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("reclaims a stale live lease when process identity proves PID reuse", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-live-lease-pid-reuse-"));
    const dbPath = path.join(tempDir, "junban.db");
    const oldLease = acquireNodeLiveConnectionLease(dbPath);
    const marker = JSON.parse(fs.readFileSync(oldLease.leasePath, "utf8")) as Record<
      string,
      unknown
    >;
    const oldLeasePath = oldLease.leasePath;
    oldLease.release();
    fs.writeFileSync(
      oldLeasePath,
      `${JSON.stringify({
        ...marker,
        ownerId: "7".repeat(32),
        processStartedAt: "2020-01-01T00:00:00.000Z",
        processStartId: "stale-live-lease-process-start",
        startedAt: "2020-01-01T00:00:01.000Z",
      })}\n`,
      { mode: 0o600 },
    );

    const currentLease = acquireNodeLiveConnectionLease(dbPath);
    try {
      expect(currentLease.leasePath).not.toBe(oldLeasePath);
      expect(fs.existsSync(oldLeasePath)).toBe(false);
      expect(inspectNodeLiveConnectionLeases(dbPath)).toEqual([
        expect.objectContaining({ nonce: currentLease.nonce, live: true }),
      ]);
    } finally {
      currentLease.release();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("reclaims a stale PID-reuse lock by checking process start identity", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-restore-pid-reuse-"));
    const dbPath = path.join(tempDir, "junban.db");
    try {
      const marker = readOwnedRestoreLock(dbPath);
      writeRestoreLock(dbPath, {
        ...marker,
        ownerId: "1".repeat(32),
        nonce: "2".repeat(32),
        processStartedAt: "2020-01-01T00:00:00.000Z",
        processStartId: "stale-process-start-identity",
        startedAt: "2020-01-01T00:00:01.000Z",
      });

      expect(recoverInterruptedNodeRestore(dbPath, { waitMs: 0 })).toBe("none");
      expect(fs.existsSync(getNodeRestoreLockPath(dbPath))).toBe(false);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("reclaims stale locks with the Windows-compatible exclusive-copy fallback", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-restore-windows-claim-"));
    const dbPath = path.join(tempDir, "junban.db");
    const marker = readOwnedRestoreLock(dbPath);
    writeRestoreLock(dbPath, {
      ...marker,
      ownerId: "5".repeat(32),
      nonce: "6".repeat(32),
      processStartedAt: "2020-01-01T00:00:00.000Z",
      processStartId: "stale-windows-process-start",
      startedAt: "2020-01-01T00:00:01.000Z",
    });
    const link = vi.spyOn(fs, "linkSync").mockImplementation(() => {
      const error = new Error("hard links unavailable") as NodeJS.ErrnoException;
      error.code = "EPERM";
      throw error;
    });

    try {
      expect(recoverInterruptedNodeRestore(dbPath, { waitMs: 0 })).toBe("none");
      expect(fs.existsSync(getNodeRestoreLockPath(dbPath))).toBe(false);
    } finally {
      link.mockRestore();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("fails closed on a corrupt restore lock without touching the database", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-restore-lock-corrupt-"));
    const dbPath = path.join(tempDir, "junban.db");
    const sqlite = new Database(dbPath);
    try {
      sqlite.exec("CREATE TABLE data (value TEXT NOT NULL); INSERT INTO data VALUES ('live')");
    } finally {
      sqlite.close();
    }
    const original = fs.readFileSync(dbPath);
    fs.writeFileSync(getNodeRestoreLockPath(dbPath), "{not-json", { mode: 0o600 });

    try {
      expect(() => recoverInterruptedNodeRestore(dbPath, { waitMs: 0 })).toThrow(
        /restore ownership lock.*unreadable or malformed.*refusing marker recovery/i,
      );
      expect(fs.readFileSync(dbPath)).toEqual(original);
      expect(fs.existsSync(getNodeRestoreLockPath(dbPath))).toBe(true);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("blocks migrations while a live restore owner record is present", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-migration-restore-lock-"));
    const dbPath = path.join(tempDir, "junban.db");
    const sqlite = new Database(dbPath);
    try {
      const db = drizzle(sqlite, { schema });
      const marker = readOwnedRestoreLock(dbPath);
      writeRestoreLock(dbPath, {
        ...marker,
        ownerId: "3".repeat(32),
        nonce: "4".repeat(32),
        purpose: "restore",
      });

      expect(() => runMigrations(db, { databasePath: dbPath })).toThrow(
        /restore ownership lock.*live process.*refusing.*migrations/i,
      );
      expect(fs.existsSync(getNodeRestoreLockPath(dbPath))).toBe(true);
    } finally {
      sqlite.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("restores a retained backup after explicit recovery and enforces retention", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-migration-restore-"));
    const dbPath = path.join(tempDir, "junban.db");
    const sqlite = new Database(dbPath);
    let backupPath = "";
    try {
      sqlite.exec("CREATE TABLE data (value TEXT NOT NULL); INSERT INTO data VALUES ('original')");
      for (let index = 0; index < NODE_MIGRATION_BACKUP_RETENTION + 2; index += 1) {
        backupPath = createNodeMigrationBackup(sqlite, dbPath, {
          now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, index)),
        });
      }
      expect(listNodeMigrationBackups(dbPath)).toHaveLength(NODE_MIGRATION_BACKUP_RETENTION);
      sqlite.exec("UPDATE data SET value = 'damaged'");
    } finally {
      sqlite.close();
    }

    try {
      restoreNodeMigrationBackup(dbPath, backupPath);
      const restored = new Database(dbPath, { readonly: true });
      try {
        expect(restored.prepare("SELECT value FROM data").get()).toEqual({ value: "original" });
      } finally {
        restored.close();
      }
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it.each<NodeRestorePhase>(["prepared", "staged", "quarantined", "published", "validated"])(
    "recovers an injected process crash after the %s restore phase",
    (crashPhase) => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), `junban-restore-${crashPhase}-`));
      const dbPath = path.join(tempDir, "junban.db");
      const sqlite = new Database(dbPath);
      let backupPath = "";
      try {
        sqlite.exec(
          "CREATE TABLE data (value TEXT NOT NULL); INSERT INTO data VALUES ('original')",
        );
        backupPath = createNodeMigrationBackup(sqlite, dbPath);
        sqlite.exec("UPDATE data SET value = 'current'");
      } finally {
        sqlite.close();
      }
      fs.writeFileSync(`${dbPath}-wal`, `wal-${crashPhase}`);
      fs.writeFileSync(`${dbPath}-shm`, `shm-${crashPhase}`);

      try {
        expect(() =>
          restoreNodeMigrationBackup(dbPath, backupPath, {
            afterPhase: (phase) => {
              if (phase === crashPhase) throw new Error(`injected crash after ${phase}`);
            },
          }),
        ).toThrow(`injected crash after ${crashPhase}`);
        expect(fs.existsSync(getNodeRestoreMarkerPath(dbPath))).toBe(true);

        const outcome = recoverInterruptedNodeRestore(dbPath);
        const rolledBack = crashPhase === "prepared" || crashPhase === "staged";
        expect(outcome).toBe(rolledBack ? "rolled-back" : "completed");
        expect(fs.existsSync(getNodeRestoreMarkerPath(dbPath))).toBe(false);

        if (rolledBack) {
          expect(fs.readFileSync(`${dbPath}-wal`, "utf8")).toBe(`wal-${crashPhase}`);
          expect(fs.readFileSync(`${dbPath}-shm`, "utf8")).toBe(`shm-${crashPhase}`);
          fs.rmSync(`${dbPath}-wal`);
          fs.rmSync(`${dbPath}-shm`);
        } else {
          expect(fs.existsSync(`${dbPath}-wal`)).toBe(false);
          expect(fs.existsSync(`${dbPath}-shm`)).toBe(false);
        }
        const recovered = new Database(dbPath, { readonly: true });
        try {
          expect(recovered.prepare("SELECT value FROM data").get()).toEqual({
            value: rolledBack ? "current" : "original",
          });
        } finally {
          recovered.close();
        }
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    },
  );

  it("publishes a restored main image only after quarantining stale WAL/SHM sidecars", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-restore-sidecars-"));
    const dbPath = path.join(tempDir, "junban.db");
    const sqlite = new Database(dbPath);
    let backupPath = "";
    try {
      sqlite.exec("CREATE TABLE data (value TEXT NOT NULL); INSERT INTO data VALUES ('snapshot')");
      backupPath = createNodeMigrationBackup(sqlite, dbPath);
      sqlite.exec("UPDATE data SET value = 'newer'");
    } finally {
      sqlite.close();
    }
    fs.writeFileSync(`${dbPath}-wal`, "stale wal bytes");
    fs.writeFileSync(`${dbPath}-shm`, "stale shm bytes");

    try {
      restoreNodeMigrationBackup(dbPath, backupPath);
      expect(fs.existsSync(`${dbPath}-wal`)).toBe(false);
      expect(fs.existsSync(`${dbPath}-shm`)).toBe(false);
      expect(fs.existsSync(getNodeRestoreMarkerPath(dbPath))).toBe(false);
      const restored = new Database(dbPath, { readonly: true });
      try {
        expect(restored.prepare("SELECT value FROM data").get()).toEqual({ value: "snapshot" });
      } finally {
        restored.close();
      }
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("rejects an invalid restore source before changing the live database set", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-invalid-restore-"));
    const dbPath = path.join(tempDir, "junban.db");
    const backupPath = path.join(tempDir, "invalid-backup.db");
    const sqlite = new Database(dbPath);
    try {
      sqlite.exec("CREATE TABLE data (value TEXT NOT NULL); INSERT INTO data VALUES ('live')");
    } finally {
      sqlite.close();
    }
    fs.writeFileSync(`${dbPath}-wal`, "live wal");
    fs.writeFileSync(`${dbPath}-shm`, "live shm");
    fs.writeFileSync(backupPath, "not sqlite");

    try {
      expect(() => restoreNodeMigrationBackup(dbPath, backupPath)).toThrow();
      expect(fs.existsSync(getNodeRestoreMarkerPath(dbPath))).toBe(false);
      expect(fs.readFileSync(`${dbPath}-wal`, "utf8")).toBe("live wal");
      expect(fs.readFileSync(`${dbPath}-shm`, "utf8")).toBe("live shm");
      fs.rmSync(`${dbPath}-wal`);
      fs.rmSync(`${dbPath}-shm`);
      const live = new Database(dbPath, { readonly: true });
      try {
        expect(live.prepare("SELECT value FROM data").get()).toEqual({ value: "live" });
      } finally {
        live.close();
      }
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("blocks the FK rebuild migration when pre-existing foreign key violations exist", () => {
    const tempMigrations = copyMigrationsThrough0009();
    const sqlite = new Database(":memory:");
    try {
      sqlite.pragma("foreign_keys = ON");
      const db = drizzle(sqlite, { schema });
      migrate(db, { migrationsFolder: tempMigrations });

      sqlite.pragma("foreign_keys = OFF");
      sqlite
        .prepare(
          "INSERT INTO tasks (id, title, status, project_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(
          "orphan-task",
          "Orphan",
          "pending",
          "missing-project",
          "2026-01-01T00:00:00.000Z",
          "2026-01-01T00:00:00.000Z",
        );
      sqlite.pragma("foreign_keys = ON");

      expect(() => runMigrations(db)).toThrow(/blocked before applying migrations: 1 foreign key/);
      expect(indexExists(sqlite, "idx_tasks_project_id")).toBe(false);
    } finally {
      sqlite.close();
      fs.rmSync(tempMigrations, { recursive: true, force: true });
    }
  });

  it("fails closed when POSIX restore-lock directory sync fails", () => {
    if (process.platform === "win32") return;
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-restore-sync-failure-"));
    const dbPath = path.join(tempDir, "junban.db");
    const operation = vi.fn();
    const originalFsync = fs.fsyncSync;
    const syncFailure = Object.assign(new Error("injected directory sync failure"), {
      code: "EPERM",
      syscall: "fsync",
    });
    const fsync = vi.spyOn(fs, "fsyncSync").mockImplementation((descriptor) => {
      if (fs.fstatSync(descriptor).isDirectory()) throw syncFailure;
      return originalFsync(descriptor);
    });

    try {
      expect(() => withNodeRestoreLock(dbPath, "startup", operation)).toThrow(syncFailure);
      expect(operation).not.toHaveBeenCalled();
    } finally {
      fsync.mockRestore();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
