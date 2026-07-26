import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/sql-js";
import initSqlJs from "sql.js";
import * as schema from "../../src/db/schema.js";
import { runWebMigrations } from "../../src/db/migrate-web.js";
import { captureCompleteBackup } from "../../src/storage/complete-backup.js";
import { reminderOccurrenceId } from "../../src/storage/interface.js";
import { SQLiteBackend } from "../../src/storage/sqlite-backend.js";

const NOW = "2026-07-25T12:00:00.000Z";

async function sql(): Promise<Awaited<ReturnType<typeof initSqlJs>>> {
  return initSqlJs({
    locateFile: (file) =>
      fileURLToPath(new URL(`../../node_modules/sql.js/dist/${file}`, import.meta.url)),
  });
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function seed(storage: SQLiteBackend): void {
  storage.insertProject({
    id: "legacy-project",
    name: "Legacy Project",
    color: "#123456",
    icon: "folder",
    parentId: null,
    isFavorite: true,
    viewStyle: "board",
    sortOrder: 0,
    archived: false,
    createdAt: NOW,
  });
  storage.insertTag({ id: "legacy-tag", name: "legacy", color: "#123456" });
  storage.insertSection({
    id: "legacy-section",
    projectId: "legacy-project",
    name: "Legacy section",
    sortOrder: 0,
    isCollapsed: false,
    createdAt: NOW,
  });
  storage.insertTask({
    id: "legacy-task",
    title: "Legacy runtime fixture task",
    description: "Legacy fixture description",
    status: "pending",
    priority: 2,
    dueDate: "2026-07-26",
    dueTime: false,
    completedAt: null,
    projectId: "legacy-project",
    recurrence: "FREQ=DAILY",
    recurrenceSourceId: null,
    creationIdentity: null,
    creationFingerprint: null,
    parentId: null,
    remindAt: "2026-07-26T09:00:00.000Z",
    estimatedMinutes: 25,
    actualMinutes: null,
    deadline: "2026-07-27",
    isSomeday: false,
    sectionId: "legacy-section",
    dreadLevel: 1,
    sortOrder: 0,
    createdAt: NOW,
    updatedAt: NOW,
  });
  storage.insertTaskTag("legacy-task", "legacy-tag");
  storage.insertTaskRelation({
    taskId: "legacy-task",
    relatedTaskId: "legacy-task",
    type: "blocks",
  });
  storage.insertReminderOccurrence({
    id: reminderOccurrenceId("legacy-task", "2026-07-26T09:00:00.000Z"),
    taskId: "legacy-task",
    scheduledAt: "2026-07-26T09:00:00.000Z",
    status: "pending",
    claimOwner: null,
    claimExpiresAt: null,
    attempts: 0,
    nextAttemptAt: "2026-07-26T09:00:00.000Z",
    deliveredAt: null,
    deliveredChannel: null,
    lastError: null,
    createdAt: NOW,
    updatedAt: NOW,
  });
  storage.setAppSetting("theme", "dark");
  storage.insertOperationReceipt({
    operation: "tasks.create",
    identity: "junban-1.1.123456789012345678901",
    identityVersion: 1,
    issuedAt: 1,
    fingerprint: "a".repeat(64),
    state: "committed",
    resultJson: '{"version":1,"hasValue":true,"value":{"id":"legacy-task"}}',
    resultBytes: 58,
    reservedResultBytes: 0,
    createdAt: NOW,
    updatedAt: NOW,
  });
  storage.setOperationReceiptAuthority({
    scope: "task-mutations",
    prunedThroughIssuedAt: 1,
    updatedAt: NOW,
  });
}

async function inventoryFor(
  database: Uint8Array,
): Promise<{ checksum: string; inventory: unknown }> {
  const SQL = await sql();
  const sqlite = new SQL.Database(database);
  try {
    const storage = new SQLiteBackend(drizzle(sqlite, { schema }), {
      getRowsModified: () => sqlite.getRowsModified(),
    });
    const backup = await captureCompleteBackup(storage, { createdAt: NOW });
    return { checksum: backup.checksum, inventory: backup.inventory };
  } finally {
    sqlite.close();
  }
}

/** Creates a real sql.js-exported image through the historical web migration path. */
export async function createLegacySqlJsImage(filePath: string): Promise<{
  checksum: string;
  inventory: unknown;
}> {
  const SQL = await sql();
  const sqlite = new SQL.Database();
  try {
    runWebMigrations(sqlite);
    const storage = new SQLiteBackend(drizzle(sqlite, { schema }), {
      getRowsModified: () => sqlite.getRowsModified(),
    });
    seed(storage);
    const bytes = Uint8Array.from(sqlite.export());
    await writeFile(filePath, bytes, { mode: 0o600 });
    return inventoryFor(bytes);
  } finally {
    sqlite.close();
  }
}

export async function sqlJsImageInventory(filePath: string): Promise<{
  checksum: string;
  inventory: unknown;
}> {
  return inventoryFor(await readFile(filePath));
}

export function checksumBytes(bytes: Uint8Array): string {
  return sha256(bytes);
}
