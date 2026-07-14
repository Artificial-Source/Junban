import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as schema from "../../src/db/schema.js";
import { createApplicationOperations } from "../../src/application/operations.js";
import { TaskService } from "../../src/core/tasks.js";
import { TagService } from "../../src/core/tags.js";
import type { TaskRow } from "../../src/storage/interface.js";
import { reminderOccurrenceId } from "../../src/storage/interface.js";
import { SQLiteBackend } from "../../src/storage/sqlite-backend.js";
import { generateOperationIdentity } from "../../src/utils/ids.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsFolder = path.resolve(__dirname, "../../src/db/migrations");
const NOW = "2026-07-14T12:00:00.000Z";
const TASK_COUNT = 15_000;

function task(index: number): TaskRow {
  const id = `delete-query-${String(index).padStart(5, "0")}`;
  return {
    id,
    title: `Delete query ${index}`,
    description: null,
    status: "pending",
    priority: null,
    dueDate: null,
    dueTime: false,
    completedAt: null,
    projectId: null,
    recurrence: null,
    recurrenceSourceId: null,
    creationIdentity: null,
    creationFingerprint: null,
    parentId: index === 0 ? null : "delete-query-00000",
    remindAt: null,
    estimatedMinutes: null,
    actualMinutes: null,
    deadline: null,
    isSomeday: false,
    sectionId: null,
    dreadLevel: null,
    sortOrder: index,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

describe("task delete query bounds", () => {
  it("bounds preview, durable delete, and exact undo statements at the 15k boundary", async () => {
    let statements = 0;
    const sqlite = new Database(":memory:", {
      verbose: () => {
        statements += 1;
      },
    });
    try {
      sqlite.pragma("foreign_keys = ON");
      const db = drizzle(sqlite, { schema });
      migrate(db, { migrationsFolder });
      const storage = new SQLiteBackend(db);
      const rows = Array.from({ length: TASK_COUNT }, (_, index) => task(index));
      const sidecarRows = rows.filter((_, index) => index % 100 === 0);
      const tags = Array.from({ length: 100 }, (_, index) => ({
        id: `q${index}`,
        name: `q${index}`,
        color: "#6b7280",
      }));
      const taggedRows = rows.slice(0, 1_001);
      const taskTags = taggedRows.flatMap((row) =>
        tags.map((tag) => ({ taskId: row.id, tagId: tag.id })),
      );
      storage.runInTransaction(() => {
        storage.insertManyTasksWithIds(rows);
        for (const tag of tags) storage.insertTag(tag);
        storage.insertManyTaskTags(taskTags);
        storage.insertManyTaskComments(
          sidecarRows.map((row) => ({
            id: `comment-${row.id}`,
            taskId: row.id,
            content: "query bound",
            createdAt: NOW,
            updatedAt: NOW,
          })),
        );
        storage.insertManyTaskActivity(
          sidecarRows.map((row) => ({
            id: `activity-${row.id}`,
            taskId: row.id,
            action: "created",
            field: null,
            oldValue: null,
            newValue: null,
            createdAt: NOW,
          })),
        );
        storage.insertManyTaskRelations(
          sidecarRows.slice(1).map((row, index) => ({
            taskId: sidecarRows[index]!.id,
            relatedTaskId: row.id,
            type: "blocks",
          })),
        );
        storage.upsertReminderOccurrences(
          sidecarRows.map((row) => ({
            id: reminderOccurrenceId(row.id, NOW),
            taskId: row.id,
            scheduledAt: NOW,
            status: "pending",
            claimOwner: null,
            claimExpiresAt: null,
            attempts: 0,
            nextAttemptAt: NOW,
            deliveredAt: null,
            deliveredChannel: null,
            lastError: null,
            createdAt: NOW,
            updatedAt: NOW,
          })),
        );
      });

      const taskService = new TaskService(storage, new TagService(storage));
      const operations = createApplicationOperations({ taskService, storage } as never);
      const rootId = rows[0]!.id;

      statements = 0;
      const preview = await taskService.previewDelete([rootId]);
      const previewStatements = statements;
      expect(preview.deleteDelta.taskRows).toHaveLength(TASK_COUNT);

      statements = 0;
      const receipt = await operations.tasks.delete(rootId, {
        idempotencyKey: generateOperationIdentity(),
      });
      const deleteStatements = statements;
      expect(receipt.deleteDelta.taskTags).toHaveLength(100_100);
      expect(receipt.deleteDelta.comments).toHaveLength(sidecarRows.length);
      expect(receipt.deleteDelta.activity).toHaveLength(sidecarRows.length);
      expect(receipt.deleteDelta.relations).toHaveLength(sidecarRows.length - 1);
      expect(receipt.deleteDelta.reminderOccurrences).toHaveLength(sidecarRows.length);
      expect(storage.listTasks()).toEqual([]);

      statements = 0;
      const restored = await operations.tasks.undoDelete(
        { delta: receipt.deleteDelta },
        { idempotencyKey: generateOperationIdentity() },
      );
      const undoStatements = statements;
      expect(restored).toHaveLength(TASK_COUNT);
      expect(storage.listTasks()).toHaveLength(TASK_COUNT);
      const taskIds = rows.map((row) => row.id);
      expect(storage.getTaskTagsByTaskIds(taskIds)).toHaveLength(100_100);
      expect(storage.listTaskCommentsByTaskIds(taskIds)).toHaveLength(sidecarRows.length);
      expect(storage.listTaskActivityByTaskIds(taskIds)).toHaveLength(sidecarRows.length);
      expect(storage.getTaskRelationsByTaskIds(taskIds)).toHaveLength(sidecarRows.length - 1);
      expect(storage.listReminderOccurrencesByTaskIds(taskIds)).toHaveLength(sidecarRows.length);

      expect(previewStatements).toBeLessThan(250);
      expect(deleteStatements).toBeLessThan(600);
      expect(undoStatements).toBeLessThan(800);
      expect(previewStatements + deleteStatements + undoStatements).toBeLessThan(1_650);
    } finally {
      sqlite.close();
    }
  }, 120_000);
});
