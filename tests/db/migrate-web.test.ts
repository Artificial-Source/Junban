import path from "node:path";
import initSqlJs, { type Database } from "sql.js";
import { beforeAll, describe, expect, it } from "vitest";
import { runWebMigrations } from "../../src/db/migrate-web.js";

let SQL: Awaited<ReturnType<typeof initSqlJs>>;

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

function recordedMigrations(sqlite: Database): string[] {
  const result = sqlite.exec("SELECT id FROM __junban_web_migrations ORDER BY id");
  return (result[0]?.values ?? []).map((row) => String(row[0]));
}

describe("runWebMigrations", () => {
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
      expect(recordedMigrations(sqlite)).toHaveLength(10);
    } finally {
      sqlite.close();
    }
  });

  it("can run repeatedly without reapplying migrations", () => {
    const sqlite = createDb();
    try {
      expect(runWebMigrations(sqlite)).toBe(true);
      expect(runWebMigrations(sqlite)).toBe(false);

      expect(recordedMigrations(sqlite)).toHaveLength(10);
    } finally {
      sqlite.close();
    }
  });

  it("records already-applied legacy schemas without rerunning DDL", () => {
    const sqlite = createDb();
    try {
      runWebMigrations(sqlite);
      sqlite.run("DROP TABLE __junban_web_migrations");

      expect(runWebMigrations(sqlite)).toBe(true);
      expect(recordedMigrations(sqlite)).toHaveLength(10);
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
      expect(recordedMigrations(sqlite)).toHaveLength(10);
    } finally {
      sqlite.close();
    }
  });
});
