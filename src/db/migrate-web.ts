import m0000 from "./migrations/0000_cool_spencer_smythe.sql?raw";
import m0001 from "./migrations/0001_cool_rictor.sql?raw";
import m0002 from "./migrations/0002_add_parent_id.sql?raw";
import m0003 from "./migrations/0003_add_task_templates.sql?raw";
import m0004 from "./migrations/0004_silky_karnak.sql?raw";
import m0005 from "./migrations/0005_aberrant_blur.sql?raw";
import m0006 from "./migrations/0006_solid_mephisto.sql?raw";
import m0007 from "./migrations/0007_cold_living_mummy.sql?raw";
import m0008 from "./migrations/0008_sparkling_micromacro.sql?raw";
import m0009 from "./migrations/0009_damp_retro_girl.sql?raw";
import type { Database } from "sql.js";

type Migration = {
  id: string;
  sql: string;
  isApplied: (sqlite: Database) => boolean;
};

const JOURNAL_TABLE = "__junban_web_migrations";

const migrations: Migration[] = [
  {
    id: "0000_cool_spencer_smythe",
    sql: m0000,
    isApplied: (sqlite) =>
      tableExists(sqlite, "tasks") &&
      tableExists(sqlite, "projects") &&
      tableExists(sqlite, "tags") &&
      tableExists(sqlite, "task_tags") &&
      tableExists(sqlite, "app_settings") &&
      tableExists(sqlite, "plugin_settings"),
  },
  {
    id: "0001_cool_rictor",
    sql: m0001,
    isApplied: (sqlite) => tableExists(sqlite, "chat_messages"),
  },
  {
    id: "0002_add_parent_id",
    sql: m0002,
    isApplied: (sqlite) => columnExists(sqlite, "tasks", "parent_id"),
  },
  {
    id: "0003_add_task_templates",
    sql: m0003,
    isApplied: (sqlite) => tableExists(sqlite, "task_templates"),
  },
  {
    id: "0004_silky_karnak",
    sql: m0004,
    isApplied: (sqlite) => columnExists(sqlite, "tasks", "remind_at"),
  },
  {
    id: "0005_aberrant_blur",
    sql: m0005,
    isApplied: (sqlite) =>
      columnExists(sqlite, "projects", "parent_id") &&
      columnExists(sqlite, "projects", "is_favorite") &&
      columnExists(sqlite, "projects", "view_style"),
  },
  {
    id: "0006_solid_mephisto",
    sql: m0006,
    isApplied: (sqlite) =>
      tableExists(sqlite, "daily_stats") &&
      tableExists(sqlite, "sections") &&
      tableExists(sqlite, "task_activity") &&
      tableExists(sqlite, "task_comments") &&
      columnExists(sqlite, "tasks", "estimated_minutes") &&
      columnExists(sqlite, "tasks", "deadline") &&
      columnExists(sqlite, "tasks", "is_someday") &&
      columnExists(sqlite, "tasks", "section_id"),
  },
  {
    id: "0007_cold_living_mummy",
    sql: m0007,
    isApplied: (sqlite) =>
      tableExists(sqlite, "task_relations") && columnExists(sqlite, "tasks", "actual_minutes"),
  },
  {
    id: "0008_sparkling_micromacro",
    sql: m0008,
    isApplied: (sqlite) => tableExists(sqlite, "ai_memories"),
  },
  {
    id: "0009_damp_retro_girl",
    sql: m0009,
    isApplied: (sqlite) => columnExists(sqlite, "tasks", "dread_level"),
  },
];

export function runWebMigrations(sqlite: Database): void {
  ensureMigrationJournal(sqlite);

  for (const migration of migrations) {
    if (migrationRecorded(sqlite, migration.id)) continue;
    if (migration.isApplied(sqlite)) {
      recordMigration(sqlite, migration.id);
      continue;
    }

    for (const stmt of migration.sql.split("--> statement-breakpoint")) {
      const trimmed = stmt.trim();
      if (trimmed) sqlite.run(trimmed);
    }
    recordMigration(sqlite, migration.id);
  }
}

function ensureMigrationJournal(sqlite: Database): void {
  sqlite.run(
    `CREATE TABLE IF NOT EXISTS ${JOURNAL_TABLE} (` +
      "id text PRIMARY KEY NOT NULL, " +
      "applied_at text NOT NULL" +
      ")",
  );
}

function migrationRecorded(sqlite: Database, id: string): boolean {
  return hasRows(sqlite, `SELECT 1 FROM ${JOURNAL_TABLE} WHERE id = ? LIMIT 1`, [id]);
}

function recordMigration(sqlite: Database, id: string): void {
  sqlite.run(`INSERT OR IGNORE INTO ${JOURNAL_TABLE} (id, applied_at) VALUES (?, ?)`, [
    id,
    new Date().toISOString(),
  ]);
}

function tableExists(sqlite: Database, tableName: string): boolean {
  return hasRows(sqlite, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1", [
    tableName,
  ]);
}

function columnExists(sqlite: Database, tableName: string, columnName: string): boolean {
  const result = sqlite.exec(`PRAGMA table_info(${quoteIdentifier(tableName)})`);
  const rows = result[0]?.values ?? [];
  return rows.some((row) => row[1] === columnName);
}

function hasRows(sqlite: Database, sql: string, params: string[]): boolean {
  const result = sqlite.exec(sql, params);
  return (result[0]?.values.length ?? 0) > 0;
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}
