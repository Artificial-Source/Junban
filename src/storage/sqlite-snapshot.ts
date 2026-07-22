import { sql } from "drizzle-orm";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import * as schema from "../db/schema.js";
import type {
  CompleteBackupRestoreCategory,
  CompleteBackupSnapshotRestoreOptions,
} from "./interface.js";
import {
  assertMigrationIntegrity,
  pluginIdFromPermissionSettingKey,
  pluginPermissionSettingKey,
  type StorageMigrationSnapshot,
} from "./storage-snapshot.js";

export type SQLiteSnapshotDatabase = BaseSQLiteDatabase<"sync", unknown, typeof schema>;

function insertRows<T>(
  category: CompleteBackupRestoreCategory,
  rows: readonly T[],
  insert: (row: T) => void,
  options: CompleteBackupSnapshotRestoreOptions,
): void {
  let restored = 0;
  for (const row of rows) {
    insert(row);
    restored += 1;
    options.onRecordRestored?.(category, restored);
  }
}

/** Copy one already-validated snapshot inside the caller's real SQLite transaction. */
export function copyStorageSnapshot(
  db: SQLiteSnapshotDatabase,
  snapshot: StorageMigrationSnapshot,
  options: CompleteBackupSnapshotRestoreOptions & { pluginPermissionTimestamp?: string } = {},
): void {
  assertMigrationIntegrity(snapshot);
  db.run(sql`PRAGMA defer_foreign_keys = ON`);
  insertRows(
    "projects",
    snapshot.projects,
    (row) => void db.insert(schema.projects).values(row).run(),
    options,
  );
  insertRows(
    "tags",
    snapshot.tags,
    (row) => void db.insert(schema.tags).values(row).run(),
    options,
  );
  insertRows(
    "sections",
    snapshot.sections,
    (row) => void db.insert(schema.sections).values(row).run(),
    options,
  );
  insertRows(
    "tasks",
    snapshot.tasks,
    (row) => void db.insert(schema.tasks).values(row).run(),
    options,
  );
  insertRows(
    "taskTags",
    snapshot.taskTags,
    (row) => void db.insert(schema.taskTags).values(row).run(),
    options,
  );
  insertRows(
    "pluginSettings",
    snapshot.pluginSettings,
    (row) => void db.insert(schema.pluginSettings).values(row).run(),
    options,
  );
  insertRows(
    "appSettings",
    snapshot.appSettings,
    (row) => void db.insert(schema.appSettings).values(row).run(),
    options,
  );
  const permissionTimestamp = options.pluginPermissionTimestamp;
  if (snapshot.pluginPermissions.length > 0 && !permissionTimestamp) {
    throw new Error("Snapshot copy requires a plugin-permission timestamp");
  }
  insertRows(
    "pluginPermissions",
    snapshot.pluginPermissions,
    (row) =>
      void db
        .insert(schema.appSettings)
        .values({
          key: pluginPermissionSettingKey(row.pluginId),
          value: JSON.stringify(row.permissions),
          updatedAt: permissionTimestamp!,
        })
        .run(),
    options,
  );
  insertRows(
    "chatMessages",
    snapshot.chatMessages,
    (row) =>
      void db
        .insert(schema.chatMessages)
        .values({ ...row, role: row.role as "system" | "user" | "assistant" | "tool" })
        .run(),
    options,
  );
  insertRows(
    "templates",
    snapshot.templates,
    (row) => void db.insert(schema.taskTemplates).values(row).run(),
    options,
  );
  insertRows(
    "taskComments",
    snapshot.taskComments,
    (row) => void db.insert(schema.taskComments).values(row).run(),
    options,
  );
  insertRows(
    "taskActivity",
    snapshot.taskActivity,
    (row) => void db.insert(schema.taskActivity).values(row).run(),
    options,
  );
  insertRows(
    "taskRelations",
    snapshot.taskRelations,
    (row) => void db.insert(schema.taskRelations).values(row).run(),
    options,
  );
  insertRows(
    "dailyStats",
    snapshot.dailyStats,
    (row) => void db.insert(schema.dailyStats).values(row).run(),
    options,
  );
  insertRows(
    "aiMemories",
    snapshot.aiMemories,
    (row) => void db.insert(schema.aiMemories).values(row).run(),
    options,
  );
  insertRows(
    "reminderOccurrences",
    snapshot.reminderOccurrences,
    (row) => void db.insert(schema.reminderOccurrences).values(row).run(),
    options,
  );
  if (snapshot.reminderDeliveryLease) {
    db.insert(schema.reminderDeliveryLease).values(snapshot.reminderDeliveryLease).run();
    options.onRecordRestored?.("reminderDeliveryLease", 1);
  }
  insertRows(
    "operationReceipts",
    snapshot.operationReceipts,
    (row) => void db.insert(schema.operationReceipts).values(row).run(),
    options,
  );
  db.insert(schema.operationReceiptAuthority).values(snapshot.operationReceiptAuthority).run();
  options.onRecordRestored?.("operationReceiptAuthority", 1);
}

/** Read every record category from one caller-owned consistent SQLite view. */
export function readStorageSnapshot(db: SQLiteSnapshotDatabase): StorageMigrationSnapshot {
  const appSettings = db.select().from(schema.appSettings).all();
  const ordinarySettings: typeof appSettings = [];
  const pluginPermissions: StorageMigrationSnapshot["pluginPermissions"] = [];
  for (const setting of appSettings) {
    const pluginId = pluginIdFromPermissionSettingKey(setting.key);
    if (pluginId === undefined) {
      ordinarySettings.push(setting);
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(setting.value);
    } catch {
      throw new Error("Stored plugin permissions are not valid JSON");
    }
    if (!Array.isArray(parsed) || !parsed.every((permission) => typeof permission === "string")) {
      throw new Error("Stored plugin permissions are not a string array");
    }
    pluginPermissions.push({ pluginId, permissions: parsed });
  }

  return {
    tasks: db
      .select()
      .from(schema.tasks)
      .all()
      .map((row) => ({ ...row, dueTime: row.dueTime ?? false })),
    projects: db.select().from(schema.projects).all(),
    tags: db.select().from(schema.tags).all(),
    taskTags: db.select().from(schema.taskTags).all(),
    pluginSettings: db.select().from(schema.pluginSettings).all(),
    appSettings: ordinarySettings,
    chatMessages: db.select().from(schema.chatMessages).all(),
    pluginPermissions,
    templates: db
      .select()
      .from(schema.taskTemplates)
      .all()
      .map((row) => ({ ...row, sortOrder: row.sortOrder ?? 0 })),
    sections: db.select().from(schema.sections).all(),
    taskComments: db.select().from(schema.taskComments).all(),
    taskActivity: db.select().from(schema.taskActivity).all(),
    taskRelations: db.select().from(schema.taskRelations).all(),
    dailyStats: db.select().from(schema.dailyStats).all(),
    aiMemories: db.select().from(schema.aiMemories).all(),
    reminderOccurrences: db.select().from(schema.reminderOccurrences).all(),
    reminderDeliveryLease: db.select().from(schema.reminderDeliveryLease).all()[0] ?? null,
    operationReceipts: db.select().from(schema.operationReceipts).all(),
    operationReceiptAuthority: db.select().from(schema.operationReceiptAuthority).all()[0] ?? {
      scope: "task-mutations",
      prunedThroughIssuedAt: 0,
      updatedAt: new Date(0).toISOString(),
    },
    emptyChatSessions: [],
  };
}
