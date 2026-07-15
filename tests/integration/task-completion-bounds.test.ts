import { afterEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as schema from "../../src/db/schema.js";
import { createApplicationOperations } from "../../src/application/operations.js";
import { EventBus } from "../../src/core/event-bus.js";
import { TASK_CASCADE_RECEIPT_MAX_COUNT, TaskService } from "../../src/core/tasks.js";
import { TagService } from "../../src/core/tags.js";
import type { TaskRow } from "../../src/storage/interface.js";
import { MarkdownBackend } from "../../src/storage/markdown-backend.js";
import { serializeTaskFile, taskFilename } from "../../src/storage/markdown-utils.js";
import { SQLiteBackend } from "../../src/storage/sqlite-backend.js";
import { generateOperationIdentity } from "../../src/utils/ids.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsFolder = path.resolve(__dirname, "../../src/db/migrations");
const cleanups: Array<() => void> = [];
const NOW = "2026-07-14T12:00:00.000Z";

function hierarchyTask(index: number): TaskRow {
  const id = `completion-bound-${String(index).padStart(5, "0")}`;
  return {
    id,
    title: `Completion bound ${index}`,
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
    parentId: index === 0 ? null : "completion-bound-00000",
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

afterEach(() => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

describe("completion cascade receipt bounds", () => {
  it("completes one task in a 32,768-row SQLite population without oversized ID queries", async () => {
    const sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    cleanups.push(() => sqlite.close());
    const db = drizzle(sqlite, { schema });
    migrate(db, { migrationsFolder });
    const storage = new SQLiteBackend(db);
    const population = 32_768;
    storage.runInTransaction(() => {
      for (let index = 0; index < population; index += 1) {
        storage.insertTask({
          ...hierarchyTask(index),
          parentId: null,
        });
      }
      storage.insertTag({ id: "large-population-tag", name: "large", color: "#6b7280" });
      storage.insertTaskTag("completion-bound-32767", "large-population-tag");
      storage.insertTaskComment({
        id: "large-population-comment",
        taskId: "completion-bound-32767",
        content: "chunked",
        createdAt: NOW,
        updatedAt: NOW,
      });
      storage.insertTaskActivity({
        id: "large-population-activity",
        taskId: "completion-bound-32767",
        action: "created",
        field: null,
        oldValue: null,
        newValue: null,
        createdAt: NOW,
      });
      storage.insertTaskRelation({
        taskId: "completion-bound-32766",
        relatedTaskId: "completion-bound-32767",
        type: "blocks",
      });
      storage.insertReminderOccurrence({
        id: "completion-bound-32767@2099-07-14T08:30:00.000Z",
        taskId: "completion-bound-32767",
        scheduledAt: "2099-07-14T08:30:00.000Z",
        status: "pending",
        claimOwner: null,
        claimExpiresAt: null,
        attempts: 0,
        nextAttemptAt: "2099-07-14T08:30:00.000Z",
        deliveredAt: null,
        deliveredChannel: null,
        lastError: null,
        createdAt: NOW,
        updatedAt: NOW,
      });
    });
    const allIds = storage.listTasks().map((task) => task.id);
    expect(storage.getTaskTagsByTaskIds(allIds)).toHaveLength(1);
    expect(storage.listTaskCommentsByTaskIds(allIds)).toHaveLength(1);
    expect(storage.listTaskActivityByTaskIds(allIds)).toHaveLength(1);
    expect(storage.getTaskRelationsByTaskIds(allIds)).toHaveLength(1);
    expect(storage.listReminderOccurrencesByTaskIds(allIds)).toHaveLength(1);
    const taskService = new TaskService(storage, new TagService(storage));
    const childLookups = vi.spyOn(storage, "listTasksByParent");
    const updates = vi.spyOn(storage, "updateTask");

    const receipt = await taskService.complete("completion-bound-00000");

    expect(receipt.completionDelta.changedTasks).toHaveLength(1);
    expect(receipt.completionDelta.changedTasks[0].id).toBe("completion-bound-00000");
    expect(storage.listTasks()).toHaveLength(population);
    expect(storage.getTask("completion-bound-00000")[0].status).toBe("completed");
    expect(updates).toHaveBeenCalledOnce();
    expect(childLookups).not.toHaveBeenCalled();
  }, 60_000);

  it("rejects 15,001 SQLite changes before the first task write or event", async () => {
    const sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    cleanups.push(() => sqlite.close());
    const db = drizzle(sqlite, { schema });
    migrate(db, { migrationsFolder });
    const storage = new SQLiteBackend(db);
    storage.runInTransaction(() => {
      for (let index = 0; index <= TASK_CASCADE_RECEIPT_MAX_COUNT; index += 1) {
        storage.insertTask(hierarchyTask(index));
      }
    });
    const eventBus = new EventBus();
    const completed = vi.fn();
    eventBus.on("task:complete", completed);
    const taskService = new TaskService(storage, new TagService(storage), eventBus);
    const update = vi.spyOn(storage, "updateTask");
    const reconcile = vi.spyOn(storage, "reconcileReminderOccurrences");

    await expect(taskService.complete("completion-bound-00000")).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      committed: false,
      retryable: false,
      details: {
        maximum: TASK_CASCADE_RECEIPT_MAX_COUNT,
        actual: TASK_CASCADE_RECEIPT_MAX_COUNT + 1,
      },
    });

    expect(update).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
    expect(completed).not.toHaveBeenCalled();
    expect(storage.listTasks().every((task) => task.status === "pending")).toBe(true);
  }, 60_000);

  it("rejects a completion-undo result that grows past 32 MiB after preflight, then replays a normal undo", async () => {
    const sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    cleanups.push(() => sqlite.close());
    const db = drizzle(sqlite, { schema });
    migrate(db, { migrationsFolder });
    const storage = new SQLiteBackend(db);
    const taskCount = 4_000;
    const smallDescription = "s".repeat(1_200);
    const largeDescription = "l".repeat(10_000);
    const rows = Array.from({ length: taskCount }, (_, index) => ({
      ...hierarchyTask(index),
      description: smallDescription,
    }));
    storage.insertManyTasksWithIds(rows);

    const eventBus = new EventBus();
    const uncompleted = vi.fn();
    const deleted = vi.fn();
    eventBus.on("task:uncomplete", uncompleted);
    eventBus.on("task:delete", deleted);
    const taskService = new TaskService(storage, new TagService(storage), eventBus);
    const completion = await taskService.complete(rows[0]!.id);
    const operations = createApplicationOperations({ taskService, storage, eventBus } as never);
    const smallBytes = new TextEncoder().encode(
      JSON.stringify(await taskService.list()),
    ).byteLength;
    expect(smallBytes).toBeGreaterThan(5 * 1024 * 1024);
    expect(smallBytes).toBeLessThan(8 * 1024 * 1024);

    const originalUndo = taskService.undoCompletion.bind(taskService);
    let growAfterPreflight = true;
    const undoDispatch = vi
      .spyOn(taskService, "undoCompletion")
      .mockImplementation((delta, validateResult) => {
        if (growAfterPreflight) {
          growAfterPreflight = false;
          storage.updateManyTasks(
            rows.map((row) => row.id),
            { description: largeDescription },
          );
        }
        return originalUndo(delta, validateResult);
      });
    const taskUpdates = vi.spyOn(storage, "updateTask");
    const taskDeletes = vi.spyOn(storage, "deleteManyTasks");
    const reconcile = vi.spyOn(storage, "reconcileReminderOccurrences");
    const rejectedIdentity = generateOperationIdentity();

    await expect(
      operations.tasks.undoCompletion(
        { delta: completion.completionDelta },
        { idempotencyKey: rejectedIdentity },
      ),
    ).rejects.toMatchObject({
      code: "IDEMPOTENCY_CAPACITY_EXCEEDED",
      committed: false,
      retryable: false,
    });

    const largeBytes = new TextEncoder().encode(
      JSON.stringify(await taskService.list()),
    ).byteLength;
    expect(largeBytes).toBeGreaterThan(32 * 1024 * 1024);
    expect(storage.listTasks().every((task) => task.status === "completed")).toBe(true);
    expect(storage.listOperationReceipts()).toEqual([]);
    expect(taskUpdates).not.toHaveBeenCalled();
    expect(taskDeletes).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
    expect(uncompleted).not.toHaveBeenCalled();
    expect(deleted).not.toHaveBeenCalled();

    storage.updateManyTasks(
      rows.map((row) => row.id),
      { description: smallDescription },
    );
    const undoIdentity = generateOperationIdentity();
    const restored = await operations.tasks.undoCompletion(
      { delta: completion.completionDelta },
      { idempotencyKey: undoIdentity },
    );
    const dispatchesAfterCommit = undoDispatch.mock.calls.length;
    const replay = await operations.tasks.undoCompletion(
      { delta: completion.completionDelta },
      { idempotencyKey: undoIdentity },
    );

    expect(restored).toHaveLength(taskCount);
    expect(replay).toEqual(restored);
    expect(undoDispatch).toHaveBeenCalledTimes(dispatchesAfterCommit);
    expect(storage.listTasks().every((task) => task.status === "pending")).toBe(true);
    expect(storage.listOperationReceipts()).toEqual([
      expect.objectContaining({ operation: "tasks.undoCompletion", state: "committed" }),
    ]);
  }, 60_000);

  it("rejects an existing over-limit Markdown hierarchy before dispatch and clears admission", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "junban-completion-bound-md-"));
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const inbox = path.join(root, "inbox");
    fs.mkdirSync(inbox, { recursive: true });
    for (let index = 0; index <= TASK_CASCADE_RECEIPT_MAX_COUNT; index += 1) {
      const task = hierarchyTask(index);
      fs.writeFileSync(
        path.join(inbox, taskFilename(task.title, task.id)),
        serializeTaskFile(task, task.title, task.description, []),
      );
    }
    const storage = new MarkdownBackend(root);
    storage.initialize();
    expect(storage.getCapacityInfo()).toMatchObject({
      recognizedFiles: TASK_CASCADE_RECEIPT_MAX_COUNT + 1,
      overLimit: true,
    });
    const eventBus = new EventBus();
    const completed = vi.fn();
    eventBus.on("task:complete", completed);
    const taskService = new TaskService(storage, new TagService(storage), eventBus);
    const complete = vi.spyOn(taskService, "complete");
    const update = vi.spyOn(storage, "updateTask");
    const reconcile = vi.spyOn(storage, "reconcileReminderOccurrences");
    const operations = createApplicationOperations({ taskService, storage, eventBus } as never);

    await expect(
      operations.tasks.complete("completion-bound-00000", {
        idempotencyKey: generateOperationIdentity(),
      }),
    ).rejects.toMatchObject({
      code: "IDEMPOTENCY_CAPACITY_EXCEEDED",
      committed: false,
      retryable: false,
      details: {
        maximum: TASK_CASCADE_RECEIPT_MAX_COUNT,
        actual: TASK_CASCADE_RECEIPT_MAX_COUNT + 1,
      },
    });

    expect(complete).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
    expect(completed).not.toHaveBeenCalled();
    expect(storage.listOperationReceipts()).toEqual([]);
    expect(storage.listTasks().every((task) => task.status === "pending")).toBe(true);
  }, 60_000);
});
