import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import initSqlJs, { type Database } from "sql.js";
import { beforeAll, describe, expect, it } from "vitest";
import {
  hasPendingWebMigrations,
  runWebMigrations,
  webMigrationIds,
} from "../../src/db/migrate-web.js";

let SQL: Awaited<ReturnType<typeof initSqlJs>>;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsFolder = path.resolve(__dirname, "../../src/db/migrations");

beforeAll(async () => {
  SQL = await initSqlJs({
    locateFile: (file) => path.join(process.cwd(), "node_modules/sql.js/dist", file),
  });
});

function createDb(): Database {
  return new SQL.Database();
}

function tableExists(sqlite: Database, tableName: string): boolean {
  const result = sqlite.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", [
    tableName,
  ]);
  return (result[0]?.values.length ?? 0) > 0;
}

function columnExists(sqlite: Database, tableName: string, columnName: string): boolean {
  const result = sqlite.exec(`PRAGMA table_info("${tableName}")`);
  return (result[0]?.values ?? []).some((row) => row[1] === columnName);
}

function indexExists(sqlite: Database, indexName: string): boolean {
  const result = sqlite.exec("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?", [
    indexName,
  ]);
  return (result[0]?.values.length ?? 0) > 0;
}

function foreignKeyOnDelete(
  sqlite: Database,
  tableName: string,
  columnName: string,
): string | undefined {
  const result = sqlite.exec(`PRAGMA foreign_key_list("${tableName}")`);
  const row = (result[0]?.values ?? []).find((entry) => entry[3] === columnName);
  return typeof row?.[6] === "string" ? row[6] : undefined;
}

function recordedMigrations(sqlite: Database): string[] {
  const result = sqlite.exec("SELECT id FROM __junban_web_migrations ORDER BY id");
  return (result[0]?.values ?? []).map((row) => String(row[0]));
}

function sqlMigrationIds(): string[] {
  return fs
    .readdirSync(migrationsFolder)
    .filter((entry) => entry.endsWith(".sql"))
    .map((entry) => entry.replace(/\.sql$/, ""))
    .sort();
}

describe("runWebMigrations", () => {
  it("keeps web migration IDs in lockstep with SQL migration files", () => {
    expect(webMigrationIds).toEqual(sqlMigrationIds());
  });

  it("reports pending migrations before applying and none afterward", () => {
    const sqlite = createDb();
    try {
      expect(hasPendingWebMigrations(sqlite)).toBe(true);
      runWebMigrations(sqlite);
      expect(hasPendingWebMigrations(sqlite)).toBe(false);
    } finally {
      sqlite.close();
    }
  });

  it("preserves existing data on an injected migration error", () => {
    const sqlite = createDb();
    try {
      sqlite.run("CREATE TABLE operator_data (value TEXT NOT NULL)");
      sqlite.run("INSERT INTO operator_data VALUES ('preserved')");

      expect(() =>
        runWebMigrations(sqlite, {
          beforeMigration: (migrationId) => {
            if (migrationId === webMigrationIds[0]) throw new Error("injected web migration error");
          },
        }),
      ).toThrow("injected web migration error");
      expect(sqlite.exec("SELECT value FROM operator_data")[0]?.values).toEqual([["preserved"]]);
      expect(tableExists(sqlite, "tasks")).toBe(false);
    } finally {
      sqlite.close();
    }
  });

  it("migrates a fresh sql.js database to the current schema", () => {
    const sqlite = createDb();
    try {
      expect(runWebMigrations(sqlite)).toBe(true);

      expect(tableExists(sqlite, "tasks")).toBe(true);
      expect(tableExists(sqlite, "chat_messages")).toBe(true);
      expect(tableExists(sqlite, "task_templates")).toBe(true);
      expect(tableExists(sqlite, "daily_stats")).toBe(true);
      expect(tableExists(sqlite, "sections")).toBe(true);
      expect(tableExists(sqlite, "task_comments")).toBe(true);
      expect(tableExists(sqlite, "task_relations")).toBe(true);
      expect(tableExists(sqlite, "ai_memories")).toBe(true);
      expect(columnExists(sqlite, "tasks", "parent_id")).toBe(true);
      expect(columnExists(sqlite, "tasks", "remind_at")).toBe(true);
      expect(columnExists(sqlite, "tasks", "actual_minutes")).toBe(true);
      expect(columnExists(sqlite, "tasks", "dread_level")).toBe(true);
      expect(columnExists(sqlite, "tasks", "recurrence_source_id")).toBe(true);
      expect(columnExists(sqlite, "tasks", "creation_identity")).toBe(true);
      expect(columnExists(sqlite, "tasks", "creation_fingerprint")).toBe(true);
      expect(indexExists(sqlite, "idx_tasks_creation_identity")).toBe(true);
      expect(indexExists(sqlite, "idx_tasks_project_id")).toBe(true);
      expect(indexExists(sqlite, "idx_tasks_recurrence_source_id")).toBe(true);
      expect(indexExists(sqlite, "idx_chat_messages_session_id")).toBe(true);
      expect(indexExists(sqlite, "idx_task_tags_tag_id")).toBe(true);
      expect(indexExists(sqlite, "idx_task_relations_related_task_id")).toBe(true);
      expect(indexExists(sqlite, "idx_task_templates_project_id")).toBe(true);
      expect(foreignKeyOnDelete(sqlite, "projects", "parent_id")).toBe("SET NULL");
      expect(foreignKeyOnDelete(sqlite, "tasks", "section_id")).toBe("SET NULL");
      expect(recordedMigrations(sqlite)).toHaveLength(webMigrationIds.length);
    } finally {
      sqlite.close();
    }
  });

  it("can run repeatedly without reapplying migrations", () => {
    const sqlite = createDb();
    try {
      expect(runWebMigrations(sqlite)).toBe(true);
      expect(runWebMigrations(sqlite)).toBe(false);

      expect(recordedMigrations(sqlite)).toHaveLength(webMigrationIds.length);
    } finally {
      sqlite.close();
    }
  });

  it("records already-applied legacy schemas and runs the unmarked data correction", () => {
    const sqlite = createDb();
    try {
      runWebMigrations(sqlite);
      sqlite.run("DROP TABLE __junban_web_migrations");
      const rerun: string[] = [];

      expect(
        runWebMigrations(sqlite, { beforeMigration: (migrationId) => rerun.push(migrationId) }),
      ).toBe(true);
      expect(rerun).toEqual(["0018_receipt_physical_accounting"]);
      expect(recordedMigrations(sqlite)).toHaveLength(webMigrationIds.length);
    } finally {
      sqlite.close();
    }
  });

  it("does not consider 0010 applied when any declared index is missing", () => {
    const sqlite = createDb();
    try {
      runWebMigrations(sqlite);
      sqlite.run("DROP TABLE __junban_web_migrations");
      sqlite.run("DROP INDEX idx_tasks_due_date");
      sqlite.run("DROP INDEX projects_name_unique");

      expect(runWebMigrations(sqlite)).toBe(true);
      expect(indexExists(sqlite, "idx_tasks_due_date")).toBe(true);
      expect(indexExists(sqlite, "projects_name_unique")).toBe(true);
      expect(recordedMigrations(sqlite)).toContain("0010_equal_the_call");
    } finally {
      sqlite.close();
    }
  });

  it("rejects databases with foreign-key violations after web migrations", () => {
    const sqlite = createDb();
    try {
      runWebMigrations(sqlite);
      sqlite.run("PRAGMA foreign_keys = OFF");
      sqlite.run(
        "INSERT INTO tasks (id, title, status, project_id, created_at, updated_at) VALUES ('orphan', 'Orphan', 'pending', 'missing-project', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
      );
      sqlite.run("PRAGMA foreign_keys = ON");

      expect(() => runWebMigrations(sqlite)).toThrow(/foreign_key_check/);
    } finally {
      sqlite.close();
    }
  });

  it("continues a partially-applied initial migration without failing on existing tables", () => {
    const sqlite = createDb();
    try {
      sqlite.run(
        "CREATE TABLE `app_settings` (`key` text PRIMARY KEY NOT NULL, `value` text NOT NULL, `updated_at` text NOT NULL)",
      );

      expect(runWebMigrations(sqlite)).toBe(true);
      expect(tableExists(sqlite, "app_settings")).toBe(true);
      expect(tableExists(sqlite, "plugin_settings")).toBe(true);
      expect(tableExists(sqlite, "tasks")).toBe(true);
      expect(recordedMigrations(sqlite)).toHaveLength(webMigrationIds.length);
    } finally {
      sqlite.close();
    }
  });
});
