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
import m0010 from "./migrations/0010_equal_the_call.sql?raw";
import m0011 from "./migrations/0011_recurring_occurrence_identity.sql?raw";
import m0012 from "./migrations/0012_durable_reminder_delivery.sql?raw";
import m0013 from "./migrations/0013_reminder_retention_indexes.sql?raw";
import m0014 from "./migrations/0014_task_creation_identity.sql?raw";
import m0015 from "./migrations/0015_operation_receipts.sql?raw";
import m0016 from "./migrations/0016_receipt_reservations.sql?raw";
import m0017 from "./migrations/0017_retryable_receipt_reservations.sql?raw";
import m0018 from "./migrations/0018_receipt_physical_accounting.sql?raw";
import type { Database } from "sql.js";
import { assertSqliteForeignKeys, assertSqliteHealth } from "./sqlite-health.js";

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
  {
    id: "0010_equal_the_call",
    sql: m0010,
    isApplied: (sqlite) =>
      indexExists(sqlite, "projects_name_unique") &&
      indexExists(sqlite, "idx_chat_messages_session_id") &&
      indexExists(sqlite, "idx_task_tags_tag_id") &&
      indexExists(sqlite, "idx_task_relations_related_task_id") &&
      indexExists(sqlite, "idx_task_templates_project_id") &&
      indexExists(sqlite, "idx_sections_project_id") &&
      indexExists(sqlite, "idx_task_activity_task_id") &&
      indexExists(sqlite, "idx_task_comments_task_id") &&
      indexExists(sqlite, "idx_tasks_status") &&
      indexExists(sqlite, "idx_tasks_project_id") &&
      indexExists(sqlite, "idx_tasks_section_id") &&
      indexExists(sqlite, "idx_tasks_parent_id") &&
      indexExists(sqlite, "idx_tasks_remind_at") &&
      indexExists(sqlite, "idx_tasks_due_date") &&
      foreignKeyOnDelete(sqlite, "projects", "parent_id") === "SET NULL" &&
      foreignKeyOnDelete(sqlite, "tasks", "section_id") === "SET NULL",
  },
  {
    id: "0011_recurring_occurrence_identity",
    sql: m0011,
    isApplied: (sqlite) =>
      columnExists(sqlite, "tasks", "recurrence_source_id") &&
      indexExists(sqlite, "idx_tasks_recurrence_source_id"),
  },
  {
    id: "0012_durable_reminder_delivery",
    sql: m0012,
    isApplied: (sqlite) =>
      tableExists(sqlite, "reminder_occurrences") &&
      tableExists(sqlite, "reminder_delivery_lease") &&
      indexExists(sqlite, "idx_reminder_occurrences_task_scheduled") &&
      indexExists(sqlite, "idx_reminder_occurrences_due") &&
      indexExists(sqlite, "idx_reminder_occurrences_claim_expiry") &&
      indexExists(sqlite, "idx_reminder_occurrences_task_status"),
  },
  {
    id: "0013_reminder_retention_indexes",
    sql: m0013,
    isApplied: (sqlite) =>
      indexExists(sqlite, "idx_reminder_occurrences_owner_claim") &&
      indexExists(sqlite, "idx_reminder_occurrences_terminal_updated"),
  },
  {
    id: "0014_task_creation_identity",
    sql: m0014,
    isApplied: (sqlite) =>
      columnExists(sqlite, "tasks", "creation_identity") &&
      columnExists(sqlite, "tasks", "creation_fingerprint") &&
      indexExists(sqlite, "idx_tasks_creation_identity"),
  },
  {
    id: "0015_operation_receipts",
    sql: m0015,
    isApplied: (sqlite) =>
      tableExists(sqlite, "operation_receipts") &&
      tableExists(sqlite, "operation_receipt_authority") &&
      indexExists(sqlite, "idx_operation_receipts_retention"),
  },
  {
    id: "0016_receipt_reservations",
    sql: m0016,
    isApplied: (sqlite) => columnExists(sqlite, "operation_receipts", "reserved_result_bytes"),
  },
  {
    id: "0017_retryable_receipt_reservations",
    sql: m0017,
    isApplied: (sqlite) => operationReceiptsUseIdleRetryableReservations(sqlite),
  },
  {
    id: "0018_receipt_physical_accounting",
    sql: m0018,
    // This is a bounded data correction with no schema marker. An unrecorded
    // legacy web database must run it exactly once under the migration journal.
    isApplied: () => false,
  },
];

export const webMigrationIds = migrations.map(({ id }) => id);

export function hasPendingWebMigrations(sqlite: Database): boolean {
  if (!tableExists(sqlite, JOURNAL_TABLE)) return true;
  return migrations.some((migration) => !migrationRecorded(sqlite, migration.id));
}

export interface WebMigrationOptions {
  beforeMigration?: (migrationId: string) => void;
}

export function runWebMigrations(sqlite: Database, options: WebMigrationOptions = {}): boolean {
  ensureMigrationJournal(sqlite);
  sqlite.run("PRAGMA foreign_keys=ON");
  let changed = false;

  for (const migration of migrations) {
    if (migrationRecorded(sqlite, migration.id)) continue;
    if (migration.isApplied(sqlite)) {
      assertSqliteHealth(sqlite);
      recordMigration(sqlite, migration.id);
      changed = true;
      continue;
    }

    options.beforeMigration?.(migration.id);
    runMigration(sqlite, migration);
    recordMigration(sqlite, migration.id);
    changed = true;
  }

  sqlite.run("PRAGMA foreign_keys=ON");
  assertSqliteHealth(sqlite);
  return changed;
}

function runMigration(sqlite: Database, migration: Migration): void {
  const statements = migration.sql
    .split("--> statement-breakpoint")
    .map((stmt) => stmt.trim())
    .filter(Boolean);
  const togglesForeignKeys = statements.some(isForeignKeysPragma);

  if (togglesForeignKeys) sqlite.run("PRAGMA foreign_keys=OFF");

  let transactionStarted = false;
  try {
    sqlite.run("BEGIN");
    transactionStarted = true;

    for (const statement of statements) {
      if (isForeignKeysPragma(statement)) continue;
      runStatement(sqlite, statement);
    }

    sqlite.run("COMMIT");
    transactionStarted = false;
  } catch (err) {
    if (transactionStarted) {
      try {
        sqlite.run("ROLLBACK");
      } catch {
        // Preserve the original migration failure.
      }
    }
    throw err;
  } finally {
    if (togglesForeignKeys) sqlite.run("PRAGMA foreign_keys=ON");
  }

  assertSqliteHealth(sqlite);
}

function runStatement(sqlite: Database, statement: string): void {
  try {
    if (isForeignKeyCheckPragma(statement)) {
      assertSqliteForeignKeys(sqlite);
      return;
    }
    sqlite.run(statement);
  } catch (err) {
    if (isAlreadyAppliedDdl(sqlite, statement, err)) return;
    throw err;
  }
}

function isForeignKeysPragma(statement: string): boolean {
  return /^PRAGMA\s+foreign_keys\s*=\s*(?:ON|OFF)\s*;?$/i.test(statement);
}

function isForeignKeyCheckPragma(statement: string): boolean {
  return /^PRAGMA\s+foreign_key_check\s*;?$/i.test(statement);
}

function isAlreadyAppliedDdl(sqlite: Database, statement: string, err: unknown): boolean {
  const message = getErrorMessage(err);
  if (!/(already exists|duplicate column name)/i.test(message)) return false;

  const createdTable = parseCreatedTable(statement);
  if (createdTable) return /already exists/i.test(message) || tableExists(sqlite, createdTable);

  const createdIndex = parseCreatedIndex(statement) ?? parseExistingIndexFromError(message);
  if (createdIndex) return /already exists/i.test(message) || indexExists(sqlite, createdIndex);

  const addedColumn = parseAddedColumn(statement);
  if (addedColumn) return columnExists(sqlite, addedColumn.tableName, addedColumn.columnName);

  return false;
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
  return hasRows(sqlite, `SELECT 1 FROM ${JOURNAL_TABLE} WHERE id = ${quoteString(id)} LIMIT 1`);
}

function recordMigration(sqlite: Database, id: string): void {
  sqlite.run(
    `INSERT OR IGNORE INTO ${JOURNAL_TABLE} (id, applied_at) VALUES (${quoteString(id)}, ${quoteString(new Date().toISOString())})`,
  );
}

function tableExists(sqlite: Database, tableName: string): boolean {
  return hasRows(
    sqlite,
    `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ${quoteString(tableName)} LIMIT 1`,
  );
}

function operationReceiptsUseIdleRetryableReservations(sqlite: Database): boolean {
  const result = sqlite.exec(
    `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'operation_receipts' LIMIT 1`,
  );
  const sql = result[0]?.values[0]?.[0];
  if (typeof sql !== "string") return false;
  const normalized = sql.toLowerCase().replaceAll(/["`[\]\s]/g, "");
  return normalized.includes("state='retryable'") && normalized.includes("reserved_result_bytes=0");
}

function indexExists(sqlite: Database, indexName: string): boolean {
  return hasRows(
    sqlite,
    `SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ${quoteString(indexName)} LIMIT 1`,
  );
}

function columnExists(sqlite: Database, tableName: string, columnName: string): boolean {
  const result = sqlite.exec(`PRAGMA table_info(${quoteIdentifier(tableName)})`);
  const rows = result[0]?.values ?? [];
  return rows.some((row) => row[1] === columnName);
}

function foreignKeyOnDelete(
  sqlite: Database,
  tableName: string,
  columnName: string,
): string | undefined {
  const result = sqlite.exec(`PRAGMA foreign_key_list(${quoteIdentifier(tableName)})`);
  const rows = result[0]?.values ?? [];
  const row = rows.find((entry) => entry[3] === columnName);
  return typeof row?.[6] === "string" ? row[6] : undefined;
}

function hasRows(sqlite: Database, sql: string): boolean {
  const result = sqlite.exec(sql);
  return (result[0]?.values.length ?? 0) > 0;
}

function parseCreatedTable(statement: string): string | null {
  return parseIdentifier(statement, /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?/i);
}

function parseCreatedIndex(statement: string): string | null {
  return parseIdentifier(statement, /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?/i);
}

function parseExistingIndexFromError(message: string): string | null {
  const match = message.match(/index\s+[`"]?([^`"\s]+)[`"]?\s+already exists/i);
  return match?.[1] ?? null;
}

function parseAddedColumn(statement: string): { tableName: string; columnName: string } | null {
  const tableName = parseIdentifier(statement, /^ALTER\s+TABLE\s+/i);
  if (!tableName) return null;

  const addIndex = statement.search(/\sADD\s+(?:COLUMN\s+)?/i);
  if (addIndex === -1) return null;

  const columnName = parseIdentifier(statement.slice(addIndex).trim(), /^ADD\s+(?:COLUMN\s+)?/i);
  if (!columnName) return null;

  return { tableName, columnName };
}

function parseIdentifier(statement: string, prefix: RegExp): string | null {
  const rest = statement.replace(prefix, "").trimStart();
  if (!rest) return null;

  const quoted = rest.match(/^[`"[]([^`"\]]+)[`"\]]/);
  if (quoted) return quoted[1] ?? null;

  const unquoted = rest.match(/^([A-Za-z_][A-Za-z0-9_]*)/);
  return unquoted?.[1] ?? null;
}

function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

function quoteString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}
