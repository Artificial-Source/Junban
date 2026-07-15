import { afterEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as schema from "../../src/db/schema.js";
import { executeWithDurableReceipt } from "../../src/application/durable-receipts.js";
import { createApplicationOperations } from "../../src/application/operations.js";
import { TaskService } from "../../src/core/tasks.js";
import { TagService } from "../../src/core/tags.js";
import { EventBus } from "../../src/core/event-bus.js";
import { importTasksWithRollback } from "../../src/core/import-execution.js";
import { SQLiteBackend } from "../../src/storage/sqlite-backend.js";
import { MarkdownBackend } from "../../src/storage/markdown-backend.js";
import {
  reminderOccurrenceId,
  type IStorage,
  type ReminderOccurrenceRow,
} from "../../src/storage/interface.js";
import { generateOperationIdentity, getNextOccurrenceId } from "../../src/utils/ids.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsFolder = path.resolve(__dirname, "../../src/db/migrations");
const cleanups: Array<() => void> = [];

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function createHarness(kind: "sqlite" | "markdown"): {
  storage: IStorage;
  taskService: TaskService;
  eventBus: EventBus;
  basePath?: string;
} {
  let storage: IStorage;
  let basePath: string | undefined;
  if (kind === "sqlite") {
    const sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    const db = drizzle(sqlite, { schema });
    migrate(db, { migrationsFolder });
    storage = new SQLiteBackend(db);
    cleanups.push(() => sqlite.close());
  } else {
    basePath = fs.mkdtempSync(path.join(os.tmpdir(), "junban-atomic-md-"));
    const backend = new MarkdownBackend(basePath);
    backend.initialize();
    storage = backend;
    cleanups.push(() => fs.rmSync(basePath, { recursive: true, force: true }));
  }

  const eventBus = new EventBus();
  const taskService = new TaskService(storage, new TagService(storage), eventBus);
  return { storage, taskService, eventBus, basePath };
}

const backends = ["sqlite", "markdown"] as const;

describe.each(backends)("%s composite write guarantees", (kind) => {
  it("replays task creation from durable identity across service recreation", async () => {
    const { storage, taskService, basePath } = createHarness(kind);
    const input = { title: "Durable create", priority: 2 };
    const identity = {
      identity: "tasks.create\u0000create-action-1",
      fingerprint: "create-fingerprint-1",
    };

    const first = await taskService.create(input, identity);
    let recreatedStorage = storage;
    if (kind === "markdown") {
      const recreatedBackend = new MarkdownBackend(basePath!);
      recreatedBackend.initialize();
      recreatedStorage = recreatedBackend;
    }
    const recreated = new TaskService(
      recreatedStorage,
      new TagService(recreatedStorage),
      new EventBus(),
    );
    const replay = await recreated.create(input, identity);

    expect(replay.id).toBe(first.id);
    expect(await recreated.list()).toHaveLength(1);
    await expect(
      recreated.create(
        { ...input, title: "Changed create" },
        { ...identity, fingerprint: "changed-fingerprint" },
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("replays imports from durable identity across execution recreation", async () => {
    const { storage, basePath } = createHarness(kind);
    const imported = [
      {
        title: "Durable imported task",
        description: null,
        status: "pending" as const,
        priority: null,
        dueDate: null,
        dueTime: false,
        projectName: "Shared",
        tagNames: [],
        recurrence: null,
      },
    ];
    const options = {
      identity: "tasks.import\u0000import-action-1",
      fingerprint: "import-fingerprint-1",
    };

    const first = await importTasksWithRollback({ storage }, imported, options);
    let recreatedStorage = storage;
    if (kind === "markdown") {
      const recreatedBackend = new MarkdownBackend(basePath!);
      recreatedBackend.initialize();
      recreatedStorage = recreatedBackend;
    }
    const recreated = new TaskService(
      recreatedStorage,
      new TagService(recreatedStorage),
      new EventBus(),
    );
    const replay = await importTasksWithRollback({ storage: recreatedStorage }, imported, options);

    expect(replay).toEqual(first);
    expect(await recreated.list()).toHaveLength(1);
    await expect(
      importTasksWithRollback(
        { storage: recreatedStorage },
        [{ ...imported[0], title: "Changed payload" }],
        {
          ...options,
          fingerprint: "changed-fingerprint",
        },
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("undoes only completion-owned tree changes and recurrence occurrences", async () => {
    const { storage, taskService } = createHarness(kind);
    const parent = await taskService.create({
      title: "Recurring parent",
      recurrence: "daily",
      dueDate: "2026-07-14",
    });
    const pendingChild = await taskService.create({
      title: "Recurring child",
      parentId: parent.id,
      recurrence: "daily",
      dueDate: "2026-07-14",
    });
    const completedChild = await taskService.create({
      title: "Already complete",
      parentId: parent.id,
    });
    await taskService.update(completedChild.id, {
      status: "completed",
      completedAt: "2026-07-13T00:00:00.000Z",
    });
    const parentNextId = getNextOccurrenceId(parent.id);
    storage.insertTask({
      ...storage.getTask(parent.id)[0],
      id: parentNextId,
      title: "Pre-existing parent occurrence",
      status: "pending",
      completedAt: null,
      recurrenceSourceId: parent.id,
      creationIdentity: null,
      creationFingerprint: null,
      parentId: null,
      createdAt: "2026-07-13T00:00:00.000Z",
      updatedAt: "2026-07-13T00:00:00.000Z",
    });

    const receipt = await taskService.complete(parent.id);
    const childNextId = getNextOccurrenceId(pendingChild.id);
    expect(await taskService.get(childNextId)).not.toBeNull();
    expect(receipt.completionDelta.changedTasks.map((entry) => entry.id)).toEqual(
      expect.arrayContaining([parent.id, pendingChild.id]),
    );

    await taskService.undoCompletion(receipt.completionDelta);

    expect(await taskService.get(parent.id)).toMatchObject({ status: "pending" });
    expect(await taskService.get(pendingChild.id)).toMatchObject({ status: "pending" });
    expect(await taskService.get(completedChild.id)).toMatchObject({ status: "completed" });
    expect(await taskService.get(parentNextId)).not.toBeNull();
    expect(await taskService.get(childNextId)).toBeNull();
  }, 15_000);

  it("uses iterative exit order, reconciles reminders once, and validates the exact undo result", async () => {
    const { storage, taskService } = createHarness(kind);
    const parent = await taskService.create({
      title: "Recurring parent",
      description: "parent body",
      recurrence: "daily",
      dueDate: "2099-07-14T09:00:00.000Z",
      remindAt: "2099-07-14T08:30:00.000Z",
    });
    const child = await taskService.create({
      title: "Recurring child",
      description: "child body",
      parentId: parent.id,
      recurrence: "daily",
      dueDate: "2099-07-14T09:00:00.000Z",
      remindAt: "2099-07-14T08:30:00.000Z",
    });
    const reconcile = vi.spyOn(storage, "reconcileReminderOccurrences");
    let exactUndoResult: Array<{ id: string; status: string }> = [];

    const receipt = await taskService.complete(parent.id, {}, (_candidate, undoResult) => {
      exactUndoResult = undoResult.map((task) => ({ id: task.id, status: task.status }));
    });

    expect(receipt.completionDelta.changedTasks.map((entry) => entry.id)).toEqual([
      child.id,
      parent.id,
    ]);
    expect(receipt.completionDelta.createdOccurrences.map((entry) => entry.sourceId)).toEqual([
      child.id,
      parent.id,
    ]);
    expect(exactUndoResult).toEqual([
      { id: child.id, status: "pending" },
      { id: parent.id, status: "pending" },
    ]);
    expect(reconcile).toHaveBeenCalledTimes(1);

    await taskService.undoCompletion(receipt.completionDelta);
    expect(await taskService.get(child.id)).toMatchObject({ status: "pending" });
    expect(await taskService.get(parent.id)).toMatchObject({ status: "pending" });
  });

  it("batches recurring-cascade ownership scans once per outer transaction", async () => {
    const { storage, taskService } = createHarness(kind);
    const root = await taskService.create({
      title: "Recurring scan root",
      recurrence: "daily",
      dueDate: "2099-07-14T09:00:00.000Z",
      remindAt: "2099-07-14T08:30:00.000Z",
      tags: ["batched"],
    });
    const sources = [root];
    for (let index = 1; index < 32; index += 1) {
      sources.push(
        await taskService.create({
          title: `Recurring scan child ${index}`,
          parentId: root.id,
          recurrence: "daily",
          dueDate: "2099-07-14T09:00:00.000Z",
          remindAt: "2099-07-14T08:30:00.000Z",
          tags: ["batched"],
        }),
      );
    }
    for (let index = 1; index < sources.length; index += 1) {
      storage.insertTaskRelation({
        taskId: sources[index - 1]!.id,
        relatedTaskId: sources[index]!.id,
        type: "blocks",
      });
    }
    storage.insertTaskComment({
      id: `comment-${root.id}`,
      taskId: root.id,
      content: "Source metadata remains exact",
      createdAt: "2026-07-14T10:00:00.000Z",
      updatedAt: "2026-07-14T10:00:00.000Z",
    });
    storage.insertTaskActivity({
      id: `activity-${root.id}`,
      taskId: root.id,
      action: "created",
      field: null,
      oldValue: null,
      newValue: null,
      createdAt: "2026-07-14T10:00:00.000Z",
    });

    const scans = {
      tasks: vi.spyOn(storage, "listTasks"),
      children: vi.spyOn(storage, "listTasksByParent"),
      recurrenceOwners: vi.spyOn(storage, "getTaskByRecurrenceSourceId"),
      reminders: vi.spyOn(storage, "listReminderOccurrencesByTaskIds"),
      reminderDiagnostics: vi.spyOn(storage, "getReminderDeliveryDiagnostics"),
      relations: vi.spyOn(storage, "getTaskRelationsByTaskIds"),
      singleRelations: vi.spyOn(storage, "getTaskRelations"),
      comments: vi.spyOn(storage, "listTaskCommentsByTaskIds"),
      singleComments: vi.spyOn(storage, "listTaskComments"),
      activity: vi.spyOn(storage, "listTaskActivityByTaskIds"),
      singleActivity: vi.spyOn(storage, "listTaskActivity"),
      reconciliations: vi.spyOn(storage, "reconcileReminderOccurrences"),
    };

    const receipt = await taskService.complete(root.id);
    expect(receipt.completionDelta.changedTasks).toHaveLength(32);
    expect(receipt.completionDelta.createdOccurrences).toHaveLength(32);
    expect(scans.tasks).toHaveBeenCalledTimes(1);
    expect(scans.reminders).toHaveBeenCalledTimes(2);
    expect(scans.relations).not.toHaveBeenCalled();
    expect(scans.comments).not.toHaveBeenCalled();
    expect(scans.activity).not.toHaveBeenCalled();
    expect(scans.recurrenceOwners).toHaveBeenCalledTimes(32);
    expect(scans.reconciliations).toHaveBeenCalledTimes(1);

    const restored = await taskService.undoCompletion(receipt.completionDelta);
    expect(restored).toHaveLength(32);
    expect(restored.every((task) => task.status === "pending")).toBe(true);
    expect(scans.tasks).toHaveBeenCalledTimes(2);
    expect(scans.reminders).toHaveBeenCalledTimes(3);
    expect(scans.relations).toHaveBeenCalledTimes(1);
    expect(scans.comments).toHaveBeenCalledTimes(1);
    expect(scans.activity).toHaveBeenCalledTimes(1);
    expect(scans.reconciliations).toHaveBeenCalledTimes(2);
    expect(scans.children).not.toHaveBeenCalled();
    // Completion performs one indexed uniqueness check per generated row; undo
    // resolves all recurrence owners from its single authoritative task map.
    expect(scans.recurrenceOwners).toHaveBeenCalledTimes(32);
    expect(scans.reminderDiagnostics).not.toHaveBeenCalled();
    expect(scans.singleRelations).not.toHaveBeenCalled();
    expect(scans.singleComments).not.toHaveBeenCalled();
    expect(scans.singleActivity).not.toHaveBeenCalled();
    expect(storage.listTaskRelations()).toHaveLength(31);
    expect(storage.listTaskComments(root.id)).toHaveLength(1);
    expect(storage.listTaskActivity(root.id)).toHaveLength(1);
  }, 30_000);

  it("rolls back completion when the exact eventual undo result validator rejects", async () => {
    const { storage, taskService, eventBus } = createHarness(kind);
    const parent = await taskService.create({ title: "Undo-size parent", description: "parent" });
    const child = await taskService.create({
      title: "Undo-size child",
      description: "child",
      parentId: parent.id,
    });
    const completed = vi.fn();
    eventBus.on("task:complete", completed);

    await expect(
      taskService.complete(parent.id, {}, (_receipt, eventualUndoResult) => {
        expect(eventualUndoResult.map((task) => task.id)).toEqual([child.id, parent.id]);
        throw new Error("eventual keyed undo is too large");
      }),
    ).rejects.toThrow("eventual keyed undo is too large");

    expect(await taskService.get(parent.id)).toMatchObject({ status: "pending" });
    expect(await taskService.get(child.id)).toMatchObject({ status: "pending" });
    expect(storage.getTaskByRecurrenceSourceId(parent.id)).toEqual([]);
    expect(completed).not.toHaveBeenCalled();
  });

  it("restores only the exact update-owned state and makes undo idempotent", async () => {
    const { taskService } = createHarness(kind);
    const original = await taskService.create({
      title: "Original",
      priority: 3,
      tags: ["before"],
    });
    const updated = await taskService.update(original.id, {
      title: "Updated",
      priority: 1,
      tags: ["after"],
    });

    await taskService.undoUpdate(updated.updateDelta);
    expect(await taskService.get(original.id)).toMatchObject({
      title: "Original",
      priority: 3,
      tags: [expect.objectContaining({ name: "before" })],
    });
    await taskService.undoUpdate(updated.updateDelta);
    expect(await taskService.get(original.id)).toMatchObject({ title: "Original", priority: 3 });
  });

  it.each(["pending" as const, "claimed" as const, "cancelled" as const, "delivered" as const])(
    "restores exact $status reminder authority after update undo",
    async (status) => {
      const { storage, taskService } = createHarness(kind);
      const originalRemindAt = "2099-11-01T08:30:00.000Z";
      const updatedRemindAt = "2099-11-02T08:30:00.000Z";
      const task = await taskService.create({
        title: `Update reminder ${status}`,
        remindAt: originalRemindAt,
      });
      const materialized = storage.listReminderOccurrencesByTaskIds([task.id])[0]!;
      const before: ReminderOccurrenceRow = {
        ...materialized,
        status,
        claimOwner: status === "claimed" ? "update-owner" : null,
        claimExpiresAt: status === "claimed" ? "2099-11-01T09:00:00.000Z" : null,
        attempts: 7,
        nextAttemptAt: "2099-11-01T08:45:00.000Z",
        deliveredAt: status === "delivered" ? "2099-11-01T08:31:00.000Z" : null,
        deliveredChannel: status === "delivered" ? "native" : null,
        lastError: status === "delivered" ? null : "preserve update retry audit",
        createdAt: "2099-10-31T07:00:00.000Z",
        updatedAt: "2099-11-01T08:00:00.000Z",
      };
      storage.deleteReminderOccurrence(before.id);
      storage.insertReminderOccurrence(before);

      const receipt = await taskService.update(task.id, { remindAt: updatedRemindAt });
      const updatedOccurrenceId = reminderOccurrenceId(task.id, updatedRemindAt);
      expect(receipt.updateDelta.reminderOccurrences).toEqual(
        expect.arrayContaining([
          { before, after: storage.getReminderOccurrence(before.id) ?? null },
          {
            before: null,
            after: storage.getReminderOccurrence(updatedOccurrenceId) ?? null,
          },
        ]),
      );

      await taskService.undoUpdate(receipt.updateDelta);
      await taskService.undoUpdate(receipt.updateDelta);

      expect(await taskService.get(task.id)).toMatchObject({ remindAt: originalRemindAt });
      expect(storage.getReminderOccurrence(before.id)).toEqual(before);
      expect(storage.getReminderOccurrence(updatedOccurrenceId)).toBeUndefined();
      if (status === "delivered") {
        expect(
          storage.completeReminderOccurrence(
            before.id,
            "duplicate-owner",
            "2099-11-01T08:35:00.000Z",
            "native",
          ),
        ).toEqual({ changes: 0, occurrence: before });
      }
    },
    30_000,
  );

  it("rejects an omitted update reminder delta before reconciliation or task reset", async () => {
    const { storage, taskService } = createHarness(kind);
    const task = await taskService.create({
      title: "Update omission guard",
      remindAt: "2099-11-10T08:30:00.000Z",
    });
    const receipt = await taskService.update(task.id, { title: "Updated omission guard" });
    const after = storage.listReminderOccurrencesByTaskIds([task.id]);
    const reconcile = vi.spyOn(storage, "reconcileReminderOccurrences");
    const { reminderOccurrences: _reminderOccurrences, ...omitted } = receipt.updateDelta;

    await expect(taskService.undoUpdate(omitted as never)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(reconcile).not.toHaveBeenCalled();
    expect(await taskService.get(task.id)).toMatchObject({ title: "Updated omission guard" });
    expect(storage.listReminderOccurrencesByTaskIds([task.id])).toEqual(after);
  }, 30_000);

  it("rejects update undo after reminder delivery without partially restoring or redelivering", async () => {
    const { storage, taskService } = createHarness(kind);
    const task = await taskService.create({
      title: "Update reminder delivery conflict",
      remindAt: "2099-12-01T08:30:00.000Z",
    });
    const receipt = await taskService.update(task.id, {
      remindAt: "2099-12-02T08:30:00.000Z",
    });
    const created = receipt.updateDelta.reminderOccurrences.find(
      (transition) => transition.before === null,
    )!.after!;
    const delivered: ReminderOccurrenceRow = {
      ...created,
      status: "delivered",
      attempts: 1,
      deliveredAt: "2099-12-02T08:31:00.000Z",
      deliveredChannel: "native",
      updatedAt: "2099-12-02T08:31:00.000Z",
    };
    storage.deleteReminderOccurrence(created.id);
    storage.insertReminderOccurrence(delivered);

    await expect(taskService.undoUpdate(receipt.updateDelta)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(await taskService.get(task.id)).toMatchObject({
      remindAt: "2099-12-02T08:30:00.000Z",
    });
    expect(storage.getReminderOccurrence(delivered.id)).toEqual(delivered);
    expect(
      storage.completeReminderOccurrence(
        delivered.id,
        "duplicate-owner",
        "2099-12-02T08:35:00.000Z",
        "native",
      ),
    ).toEqual({ changes: 0, occurrence: delivered });
  }, 30_000);

  it("durably replays the same exact bulk-update reminder delta without redispatch", async () => {
    const { storage, taskService } = createHarness(kind);
    const tasks = await Promise.all([
      taskService.create({
        title: "Bulk update reminder one",
        remindAt: "2099-12-03T08:00:00.000Z",
      }),
      taskService.create({
        title: "Bulk update reminder two",
        remindAt: "2099-12-03T09:00:00.000Z",
      }),
    ]);
    const identity = generateOperationIdentity();
    const fingerprint = "b".repeat(64);
    const input = { priority: 1 as const };

    const first = await executeWithDurableReceipt(
      storage,
      "tasks.bulkUpdate",
      identity,
      fingerprint,
      () =>
        taskService.updateMany(
          tasks.map((task) => task.id),
          input,
        ),
    );
    const dispatch = vi.fn();
    const replay = await executeWithDurableReceipt(
      storage,
      "tasks.bulkUpdate",
      identity,
      fingerprint,
      dispatch,
    );

    expect(replay).toEqual(first);
    expect(replay[0]!.updateDelta).toEqual(replay[1]!.updateDelta);
    expect(replay[0]!.updateDelta.reminderOccurrences).toHaveLength(2);
    expect(dispatch).not.toHaveBeenCalled();
    await taskService.undoUpdate(replay[0]!.updateDelta);
    for (const task of tasks) {
      expect(storage.listReminderOccurrencesByTaskIds([task.id])).toHaveLength(1);
    }
  }, 30_000);

  it("emits empty fixed-clock deltas and no events for single and bulk no-op updates", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-14T12:00:00.000Z"));
    const { storage, taskService, eventBus } = createHarness(kind);
    const remindAt = "2099-07-14T08:30:00.000Z";
    const existing = await taskService.create({ title: "Unchanged", remindAt });
    const updated = vi.fn();
    eventBus.on("task:update", updated);

    const single = await taskService.update(existing.id, {
      title: existing.title,
      remindAt,
    });
    const [bulk] = await taskService.updateMany([existing.id], { priority: existing.priority });

    expect(single.updateDelta).toEqual({ changedTasks: [], reminderOccurrences: [] });
    expect(bulk!.updateDelta).toEqual({ changedTasks: [], reminderOccurrences: [] });
    await expect(taskService.undoUpdate(single.updateDelta)).resolves.toEqual([]);
    await expect(taskService.undoUpdate(bulk!.updateDelta)).resolves.toEqual([]);
    expect(updated).not.toHaveBeenCalled();

    const occurrence = storage.listReminderOccurrencesByTaskIds([existing.id])[0]!;
    storage.deleteReminderOccurrence(occurrence.id);
    const reminderOnly = await taskService.update(existing.id, { remindAt });
    expect(reminderOnly.updateDelta.changedTasks).toEqual([
      {
        id: existing.id,
        before: expect.objectContaining({ id: existing.id, updatedAt: existing.updatedAt }),
        after: expect.objectContaining({ id: existing.id, updatedAt: existing.updatedAt }),
      },
    ]);
    expect(reminderOnly.updateDelta.changedTasks[0]!.before).toEqual(
      reminderOnly.updateDelta.changedTasks[0]!.after,
    );
    expect(reminderOnly.updateDelta.reminderOccurrences).toEqual([
      { before: null, after: expect.objectContaining({ id: occurrence.id }) },
    ]);
    await expect(taskService.undoUpdate(reminderOnly.updateDelta)).resolves.toEqual([
      reminderOnly.updateDelta.changedTasks[0]!.before,
    ]);
    expect(storage.getReminderOccurrence(occurrence.id)).toBeUndefined();
  });

  it("does not claim undo ownership for a no-op bulk update", async () => {
    const { taskService } = createHarness(kind);
    const existing = await taskService.create({ title: "Unchanged" });

    const [receipt] = await taskService.updateMany([existing.id], {});

    expect(receipt.updateDelta).toEqual({ changedTasks: [], reminderOccurrences: [] });
  });

  it("rejects update undo after a concurrent edit without partially restoring the batch", async () => {
    const { taskService } = createHarness(kind);
    const first = await taskService.create({ title: "First", priority: 3 });
    const second = await taskService.create({ title: "Second", priority: 3 });
    const receipts = await taskService.updateMany([first.id, second.id], { priority: 1 });
    await taskService.update(second.id, { title: "Concurrent edit" });

    await expect(taskService.undoUpdate(receipts[0].updateDelta)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(await taskService.get(first.id)).toMatchObject({ priority: 1 });
    expect(await taskService.get(second.id)).toMatchObject({
      title: "Concurrent edit",
      priority: 1,
    });
  });

  it("completes a batch with recurrences and cascades in one committed transaction", async () => {
    const { storage, taskService, eventBus } = createHarness(kind);
    const recurringParent = await taskService.create({
      title: "Recurring parent",
      recurrence: "daily",
      dueDate: "2026-07-12T09:00:00.000Z",
    });
    const child = await taskService.create({ title: "Child", parentId: recurringParent.id });
    const other = await taskService.create({ title: "Other" });
    const createdIds: string[] = [];
    const completedIds: string[] = [];
    eventBus.on("task:create", (task) => createdIds.push(task.id));
    eventBus.on("task:complete", (task) => completedIds.push(task.id));
    const originalTransaction = storage.runInTransaction.bind(storage);
    let transactionOpen = false;
    vi.spyOn(storage, "runInTransaction").mockImplementation((operation) => {
      transactionOpen = true;
      try {
        return originalTransaction(operation);
      } finally {
        transactionOpen = false;
      }
    });
    const eventTransactionStates: boolean[] = [];
    eventBus.on("task:create", () => eventTransactionStates.push(transactionOpen));
    eventBus.on("task:complete", () => eventTransactionStates.push(transactionOpen));

    const results = await taskService.completeMany([other.id, recurringParent.id, child.id]);

    expect(results.map((task) => task.id)).toEqual([other.id, recurringParent.id, child.id]);
    expect(results.every((task) => task.status === "completed")).toBe(true);
    expect(storage.getTask(child.id)[0].status).toBe("completed");
    expect(storage.getTaskByRecurrenceSourceId(recurringParent.id)).toHaveLength(1);
    expect(createdIds).toEqual([expect.any(String)]);
    expect(completedIds.sort()).toEqual([other.id, recurringParent.id, child.id].sort());
    expect(eventTransactionStates.every((wasOpen) => !wasOpen)).toBe(true);
    expect(storage.runInTransaction).toHaveBeenCalledTimes(1);
  });

  it("preserves duplicate positions while completing and emitting each task once", async () => {
    const { taskService, eventBus } = createHarness(kind);
    const first = await taskService.create({ title: "First" });
    const second = await taskService.create({ title: "Second" });
    const completedIds: string[] = [];
    eventBus.on("task:complete", (task) => completedIds.push(task.id));

    const requestedIds = [second.id, first.id, second.id];
    const results = await taskService.completeMany(requestedIds);

    expect(results.map((task) => task.id)).toEqual(requestedIds);
    expect(results.every((task) => task.status === "completed")).toBe(true);
    expect(completedIds.sort()).toEqual([first.id, second.id].sort());
  });

  it("rolls back all batch recurrence and cascade writes when a later item fails", async () => {
    const { storage, taskService, eventBus, basePath } = createHarness(kind);
    const recurringParent = await taskService.create({
      title: "Recurring parent",
      recurrence: "daily",
      dueDate: "2026-07-12T09:00:00.000Z",
    });
    const child = await taskService.create({ title: "Child", parentId: recurringParent.id });
    const later = await taskService.create({ title: "Injected failure" });
    const originalUpdate = storage.updateTask.bind(storage);
    const updateSpy = vi.spyOn(storage, "updateTask").mockImplementation((id, changes) => {
      if (id === later.id) throw new Error("injected later batch failure");
      return originalUpdate(id, changes);
    });
    const created = vi.fn();
    const completed = vi.fn();
    eventBus.on("task:create", created);
    eventBus.on("task:complete", completed);

    await expect(taskService.completeMany([recurringParent.id, later.id])).rejects.toThrow(
      "injected later batch failure",
    );

    expect(storage.getTask(recurringParent.id)[0].status).toBe("pending");
    expect(storage.getTask(child.id)[0].status).toBe("pending");
    expect(storage.getTask(later.id)[0].status).toBe("pending");
    expect(storage.getTaskByRecurrenceSourceId(recurringParent.id)).toHaveLength(0);
    expect(created).not.toHaveBeenCalled();
    expect(completed).not.toHaveBeenCalled();

    if (basePath) {
      const reloaded = new MarkdownBackend(basePath);
      reloaded.initialize();
      expect(reloaded.getTask(recurringParent.id)[0].status).toBe("pending");
      expect(reloaded.getTask(child.id)[0].status).toBe("pending");
      expect(reloaded.getTask(later.id)[0].status).toBe("pending");
      expect(reloaded.getTaskByRecurrenceSourceId(recurringParent.id)).toHaveLength(0);
    }

    updateSpy.mockRestore();
    const retried = await taskService.completeMany([recurringParent.id, later.id]);
    expect(retried.map((task) => task.id)).toEqual([recurringParent.id, later.id]);
  });

  it("makes concurrent batch retries idempotent without changing return order", async () => {
    const { storage, taskService, eventBus } = createHarness(kind);
    const recurring = await taskService.create({
      title: "Daily batch item",
      recurrence: "daily",
      dueDate: "2026-07-12T09:00:00.000Z",
    });
    const other = await taskService.create({ title: "Other batch item" });
    const created = vi.fn();
    const completed = vi.fn();
    eventBus.on("task:create", created);
    eventBus.on("task:complete", completed);
    const requestedIds = [other.id, recurring.id, other.id];

    const concurrentResults = await Promise.all([
      taskService.completeMany(requestedIds),
      taskService.completeMany(requestedIds),
      taskService.completeMany(requestedIds),
    ]);
    const retried = await taskService.completeMany(requestedIds);

    for (const result of [...concurrentResults, retried]) {
      expect(result.map((task) => task.id)).toEqual(requestedIds);
      expect(result.every((task) => task.status === "completed")).toBe(true);
    }
    expect(storage.getTaskByRecurrenceSourceId(recurring.id)).toHaveLength(1);
    expect(created).toHaveBeenCalledTimes(1);
    expect(completed).toHaveBeenCalledTimes(2);
  });

  it("creates exactly one next occurrence across concurrent calls and retries", async () => {
    const { storage, taskService, eventBus } = createHarness(kind);
    const recurring = await taskService.create({
      title: "Daily",
      recurrence: "daily",
      dueDate: "2026-07-12T09:00:00.000Z",
      tags: ["routine"],
    });
    const created = vi.fn();
    const completed = vi.fn();
    eventBus.on("task:create", created);
    eventBus.on("task:complete", completed);

    const results = await Promise.all([
      taskService.complete(recurring.id),
      taskService.complete(recurring.id),
      taskService.complete(recurring.id),
    ]);
    await taskService.complete(recurring.id);

    expect(results.every((task) => task.status === "completed")).toBe(true);
    const occurrences = storage
      .listTasks()
      .filter((task) => task.recurrenceSourceId === recurring.id);
    expect(occurrences).toHaveLength(1);
    expect(occurrences[0]).toMatchObject({ status: "pending", recurrence: "daily" });
    expect(created).toHaveBeenCalledTimes(1);
    expect(completed).toHaveBeenCalledTimes(1);
    expect(() =>
      storage.insertTask({
        ...occurrences[0],
        id: "duplicate-generated-occurrence",
        title: "Duplicate must be rejected",
      }),
    ).toThrow(/unique|already exists/i);
  });

  it("rolls back completion, cascade, and recurrence when a generated write fails", async () => {
    const { storage, taskService, eventBus } = createHarness(kind);
    const parent = await taskService.create({
      title: "Recurring parent",
      recurrence: "daily",
      dueDate: "2026-07-12T09:00:00.000Z",
    });
    const child = await taskService.create({ title: "Child", parentId: parent.id });
    const originalInsert = storage.insertTask.bind(storage);
    vi.spyOn(storage, "insertTask").mockImplementation((task) => {
      if (task.recurrenceSourceId) throw new Error("injected occurrence failure");
      return originalInsert(task);
    });
    const created = vi.fn();
    const completed = vi.fn();
    eventBus.on("task:create", created);
    eventBus.on("task:complete", completed);

    await expect(taskService.complete(parent.id)).rejects.toThrow("injected occurrence failure");

    expect(storage.getTask(parent.id)[0].status).toBe("pending");
    expect(storage.getTask(child.id)[0].status).toBe("pending");
    expect(storage.getTaskByRecurrenceSourceId(parent.id)).toHaveLength(0);
    expect(created).not.toHaveBeenCalled();
    expect(completed).not.toHaveBeenCalled();
  });

  it("rolls back failed imports and permits a deterministic clean retry", async () => {
    const { storage, eventBus, basePath } = createHarness(kind);
    const originalInsert = storage.insertTask.bind(storage);
    let taskWrites = 0;
    const insertSpy = vi.spyOn(storage, "insertTask").mockImplementation((task) => {
      taskWrites += 1;
      if (taskWrites === 2) throw new Error("injected import failure");
      return originalInsert(task);
    });
    const created = vi.fn();
    eventBus.on("task:create", created);
    const imported = [
      {
        title: "One",
        description: null,
        status: "pending" as const,
        priority: null,
        dueDate: null,
        dueTime: false,
        projectName: "Imported",
        tagNames: ["batch"],
        recurrence: null,
      },
      {
        title: "Two",
        description: null,
        status: "completed" as const,
        priority: null,
        dueDate: null,
        dueTime: false,
        projectName: "Imported",
        tagNames: ["batch"],
        recurrence: null,
      },
    ];

    const failed = await importTasksWithRollback({ storage, eventBus }, imported);
    expect(failed.imported).toBe(0);
    expect(storage.listTasks()).toHaveLength(0);
    expect(storage.listProjects()).toHaveLength(0);
    expect(storage.listTags()).toHaveLength(0);
    expect(created).not.toHaveBeenCalled();
    if (basePath && process.platform !== "win32") {
      expect(fs.statSync(path.join(basePath, "projects")).mode & 0o777).toBe(0o700);
    }

    insertSpy.mockRestore();
    const retried = await importTasksWithRollback({ storage, eventBus }, imported);
    expect(retried).toEqual({ imported: 2, errors: [] });
    expect(storage.listTasks()).toHaveLength(2);
    expect(storage.listProjects()).toHaveLength(1);
    expect(storage.listTags()).toHaveLength(1);
    expect(created).toHaveBeenCalledTimes(2);
  });

  it("rolls back restore rows and tags and suppresses its event on failure", async () => {
    const { storage, taskService, eventBus } = createHarness(kind);
    const snapshot = await taskService.create({ title: "Restore snapshot" });
    await taskService.delete(snapshot.id);
    const originalInsertJoin = storage.insertTaskTag.bind(storage);
    vi.spyOn(storage, "insertTaskTag").mockImplementation((taskId, tagId) => {
      if (taskId === snapshot.id) throw new Error("injected restore failure");
      return originalInsertJoin(taskId, tagId);
    });
    const created = vi.fn();
    eventBus.on("task:create", created);

    await expect(
      taskService.restoreTask({
        ...snapshot,
        tags: [{ id: "snapshot-tag", name: "restore-tag", color: "#6b7280" }],
      }),
    ).rejects.toThrow("injected restore failure");

    expect(storage.getTask(snapshot.id)).toHaveLength(0);
    expect(storage.getTagByName("restore-tag")).toHaveLength(0);
    expect(created).not.toHaveBeenCalled();
  });

  it("rejects completion undo when a generated occurrence dependency diverges", async () => {
    const { storage, taskService } = createHarness(kind);
    const parent = await taskService.create({
      title: "Recurring parent with owned snapshot",
      recurrence: "daily",
      dueDate: "2026-07-14T09:00:00.000Z",
      remindAt: "2026-07-14T08:30:00.000Z",
      tags: ["owned"],
    });
    const child = await taskService.create({ title: "Completion child", parentId: parent.id });
    const receipt = await taskService.complete(parent.id);
    const occurrence = receipt.completionDelta.createdOccurrences[0];

    expect(occurrence.snapshot.task).toMatchObject({
      id: occurrence.id,
      recurrenceSourceId: parent.id,
      status: "pending",
    });
    expect(occurrence.snapshot.tags).toEqual([
      expect.objectContaining({ id: expect.any(String), name: "owned" }),
    ]);
    expect(occurrence.snapshot.taskTags).toHaveLength(1);
    expect(occurrence.snapshot.reminderOccurrences).toHaveLength(1);

    storage.insertTaskComment({
      id: "concurrent-occurrence-comment",
      taskId: occurrence.id,
      content: "Concurrent dependent edit",
      createdAt: "2026-07-14T10:00:00.000Z",
      updatedAt: "2026-07-14T10:00:00.000Z",
    });

    await expect(taskService.undoCompletion(receipt.completionDelta)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(await taskService.get(parent.id)).toMatchObject({ status: "completed" });
    expect(await taskService.get(child.id)).toMatchObject({ status: "completed" });
    expect(await taskService.get(occurrence.id)).not.toBeNull();
    expect(storage.listTaskComments(occurrence.id)).toHaveLength(1);

    storage.deleteTaskComment("concurrent-occurrence-comment");
    await taskService.undoCompletion(receipt.completionDelta);
    expect(await taskService.get(occurrence.id)).toBeNull();
    expect(
      storage.getReminderOccurrence(occurrence.snapshot.reminderOccurrences[0].after!.id),
    ).toBeUndefined();
  });

  it("rejects generated-occurrence child hierarchies without deleting their tags or sidecars", async () => {
    const { storage, taskService } = createHarness(kind);
    const source = await taskService.create({
      title: "Recurring source with later dependents",
      recurrence: "daily",
      dueDate: "2099-07-14T09:00:00.000Z",
    });
    const receipt = await taskService.complete(source.id);
    const occurrence = receipt.completionDelta.createdOccurrences[0]!;
    const child = await taskService.create({
      title: "Generated occurrence child",
      parentId: occurrence.id,
      tags: ["dependent"],
    });
    const grandchild = await taskService.create({
      title: "Generated occurrence grandchild",
      parentId: child.id,
      tags: ["deep-dependent"],
    });
    storage.insertTaskComment({
      id: "generated-child-comment",
      taskId: child.id,
      content: "preserve child sidecar",
      createdAt: "2026-07-14T10:00:00.000Z",
      updatedAt: "2026-07-14T10:00:00.000Z",
    });
    storage.insertTaskActivity({
      id: "generated-grandchild-activity",
      taskId: grandchild.id,
      action: "created",
      field: null,
      oldValue: null,
      newValue: null,
      createdAt: "2026-07-14T10:00:00.000Z",
    });

    await expect(taskService.undoCompletion(receipt.completionDelta)).rejects.toMatchObject({
      code: "CONFLICT",
    });

    expect(await taskService.get(source.id)).toMatchObject({ status: "completed" });
    expect(await taskService.get(occurrence.id)).not.toBeNull();
    expect(await taskService.get(child.id)).toMatchObject({
      parentId: occurrence.id,
      tags: [expect.objectContaining({ name: "dependent" })],
    });
    expect(await taskService.get(grandchild.id)).toMatchObject({
      parentId: child.id,
      tags: [expect.objectContaining({ name: "deep-dependent" })],
    });
    expect(storage.getTaskComment("generated-child-comment")?.content).toBe(
      "preserve child sidecar",
    );
    expect(storage.getTaskActivity("generated-grandchild-activity")?.taskId).toBe(grandchild.id);
  });

  it("removes an execution-created reminder after its generated task was independently removed", async () => {
    const { storage, taskService } = createHarness(kind);
    const source = await taskService.create({
      title: "Recurring source with reminder",
      recurrence: "daily",
      dueDate: "2099-07-14T09:00:00.000Z",
      remindAt: "2099-07-14T08:30:00.000Z",
    });
    const receipt = await taskService.complete(source.id);
    const occurrence = receipt.completionDelta.createdOccurrences[0];
    storage.deleteTask(occurrence.id);

    await expect(taskService.undoCompletion(receipt.completionDelta)).resolves.toEqual([
      expect.objectContaining({ id: source.id, status: "pending" }),
    ]);
    expect(await taskService.get(source.id)).toMatchObject({ status: "pending" });
    expect(
      storage.getReminderOccurrence(occurrence.snapshot.reminderOccurrences[0].after!.id),
    ).toBeUndefined();
  });

  it.each([
    { status: "pending" as const },
    { status: "claimed" as const },
    { status: "cancelled" as const },
    { status: "delivered" as const },
  ])(
    "restores exact pre-existing $status audit at a generated recurrence ID",
    async ({ status }) => {
      const { storage, taskService } = createHarness(kind);
      const source = await taskService.create({
        title: `Recurring source with ${status} generated audit`,
        recurrence: "daily",
        dueDate: "2099-07-14T09:00:00.000Z",
        remindAt: "2099-07-14T08:30:00.000Z",
      });
      const generatedTaskId = getNextOccurrenceId(source.id);
      const scheduledAt = "2099-07-15T08:30:00.000Z";
      const before: ReminderOccurrenceRow = {
        id: reminderOccurrenceId(generatedTaskId, scheduledAt),
        taskId: generatedTaskId,
        scheduledAt,
        status,
        claimOwner: status === "claimed" ? "prior-owner" : null,
        claimExpiresAt: status === "claimed" ? "2099-07-15T09:00:00.000Z" : null,
        attempts: 4,
        nextAttemptAt: "2099-07-15T08:45:00.000Z",
        deliveredAt: status === "delivered" ? "2099-07-15T08:31:00.000Z" : null,
        deliveredChannel: status === "delivered" ? "native" : null,
        lastError: status === "delivered" ? null : "preserve prior retry audit",
        createdAt: "2099-07-14T07:00:00.000Z",
        updatedAt: "2099-07-14T08:00:00.000Z",
      };
      storage.insertReminderOccurrence(before);

      const receipt = await taskService.complete(source.id);
      const occurrence = receipt.completionDelta.createdOccurrences[0]!;
      const transition = occurrence.snapshot.reminderOccurrences.find(
        (candidate) => (candidate.after?.id ?? candidate.before?.id) === before.id,
      );
      expect(transition?.before).toEqual(before);
      expect(transition?.after).toEqual(storage.getReminderOccurrence(before.id));
      if (status === "cancelled") {
        expect(transition?.after).toMatchObject({
          status: "pending",
          attempts: 0,
          lastError: null,
        });
      } else {
        expect(transition?.after).toEqual(before);
      }

      await taskService.undoCompletion(receipt.completionDelta);
      await taskService.undoCompletion(receipt.completionDelta);

      expect(await taskService.get(generatedTaskId)).toBeNull();
      expect(storage.getReminderOccurrence(before.id)).toEqual(before);
      if (status === "delivered") {
        expect(
          storage.completeReminderOccurrence(
            before.id,
            "duplicate-owner",
            "2099-07-15T08:35:00.000Z",
            "native",
          ),
        ).toEqual({ changes: 0, occurrence: before });
      }
    },
  );

  it("restores exact claimed source reminder state after completion reconciliation", async () => {
    const { storage, taskService } = createHarness(kind);
    const source = await taskService.create({
      title: "Recurring source with claimed reminder",
      recurrence: "daily",
      dueDate: "2099-07-14T09:00:00.000Z",
      remindAt: "2099-07-14T08:30:00.000Z",
    });
    const materialized = storage.listReminderOccurrencesByTaskIds([source.id])[0]!;
    const before: ReminderOccurrenceRow = {
      ...materialized,
      status: "claimed",
      claimOwner: "source-owner",
      claimExpiresAt: "2099-07-14T09:00:00.000Z",
      attempts: 7,
      nextAttemptAt: "2099-07-14T08:40:00.000Z",
      lastError: "source retry audit",
      updatedAt: "2099-07-14T08:00:00.000Z",
    };
    storage.deleteReminderOccurrence(before.id);
    storage.insertReminderOccurrence(before);

    const receipt = await taskService.complete(source.id);
    expect(receipt.completionDelta.reminderOccurrences).toEqual([
      { before, after: storage.getReminderOccurrence(before.id) },
    ]);
    expect(storage.getReminderOccurrence(before.id)).toMatchObject({
      status: "cancelled",
      claimOwner: null,
      claimExpiresAt: null,
      attempts: 7,
      nextAttemptAt: before.nextAttemptAt,
      lastError: before.lastError,
    });

    await taskService.undoCompletion(receipt.completionDelta);
    expect(storage.getReminderOccurrence(before.id)).toEqual(before);
  });

  it("rejects an omitted completion reminder delta before reconciliation or state reset", async () => {
    const { storage, taskService } = createHarness(kind);
    const source = await taskService.create({
      title: "Completion omission guard",
      remindAt: "2099-07-20T08:30:00.000Z",
    });
    const receipt = await taskService.complete(source.id);
    const after = storage.listReminderOccurrencesByTaskIds([source.id]);
    const reconcile = vi.spyOn(storage, "reconcileReminderOccurrences");
    const { reminderOccurrences: _reminderOccurrences, ...omitted } = receipt.completionDelta;

    await expect(taskService.undoCompletion(omitted as never)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(reconcile).not.toHaveBeenCalled();
    expect(await taskService.get(source.id)).toMatchObject({ status: "completed" });
    expect(storage.listReminderOccurrencesByTaskIds([source.id])).toEqual(after);
  }, 30_000);

  it("restores unchanged cancelled and delivered reminder audit for a source and descendant", async () => {
    const { storage, taskService } = createHarness(kind);
    const source = await taskService.create({
      title: "Reminder audit source",
      dueDate: "2099-07-14T09:00:00.000Z",
      remindAt: "2099-07-14T08:30:00.000Z",
    });
    const descendant = await taskService.create({
      title: "Reminder audit descendant",
      parentId: source.id,
      dueDate: "2099-07-14T10:00:00.000Z",
      remindAt: "2099-07-14T09:30:00.000Z",
    });
    const sourceMaterialized = storage.listReminderOccurrencesByTaskIds([source.id])[0]!;
    const descendantMaterialized = storage.listReminderOccurrencesByTaskIds([descendant.id])[0]!;
    const cancelled: ReminderOccurrenceRow = {
      ...sourceMaterialized,
      status: "cancelled",
      attempts: 7,
      nextAttemptAt: "2099-07-14T08:45:00.000Z",
      lastError: "preserve cancelled retry audit",
      updatedAt: "2099-07-14T08:00:00.000Z",
    };
    const delivered: ReminderOccurrenceRow = {
      ...descendantMaterialized,
      status: "delivered",
      attempts: 3,
      nextAttemptAt: "2099-07-14T09:35:00.000Z",
      deliveredAt: "2099-07-14T09:31:00.000Z",
      deliveredChannel: "native",
      lastError: null,
      updatedAt: "2099-07-14T09:31:00.000Z",
    };
    for (const row of [cancelled, delivered]) {
      storage.deleteReminderOccurrence(row.id);
      storage.insertReminderOccurrence(row);
    }

    const receipt = await taskService.complete(source.id);
    expect(receipt.completionDelta.reminderOccurrences).toHaveLength(2);
    expect(receipt.completionDelta.reminderOccurrences).toEqual(
      expect.arrayContaining([
        { before: cancelled, after: cancelled },
        { before: delivered, after: delivered },
      ]),
    );

    await taskService.undoCompletion(receipt.completionDelta);
    await taskService.undoCompletion(receipt.completionDelta);

    expect(storage.getReminderOccurrence(cancelled.id)).toEqual(cancelled);
    expect(storage.getReminderOccurrence(delivered.id)).toEqual(delivered);
    expect(
      storage.completeReminderOccurrence(
        delivered.id,
        "duplicate-owner",
        "2099-07-14T09:40:00.000Z",
        "native",
      ),
    ).toEqual({ changes: 0, occurrence: delivered });
  });

  it("restores unchanged cancelled reminder audit from one shared bulk completion delta", async () => {
    const { storage, taskService } = createHarness(kind);
    const sources = await Promise.all([
      taskService.create({
        title: "Bulk reminder audit one",
        remindAt: "2099-08-01T08:00:00.000Z",
      }),
      taskService.create({
        title: "Bulk reminder audit two",
        remindAt: "2099-08-01T09:00:00.000Z",
      }),
    ]);
    const cancelledRows = storage
      .listReminderOccurrencesByTaskIds(sources.map((task) => task.id))
      .map(
        (row, index): ReminderOccurrenceRow => ({
          ...row,
          status: "cancelled",
          attempts: index + 4,
          nextAttemptAt: `2099-08-01T${index === 0 ? "08:15" : "09:15"}:00.000Z`,
          lastError: `bulk retry audit ${index}`,
          updatedAt: `2099-08-01T0${index + 6}:00:00.000Z`,
        }),
      );
    for (const row of cancelledRows) {
      storage.deleteReminderOccurrence(row.id);
      storage.insertReminderOccurrence(row);
    }

    const receipts = await taskService.completeMany(sources.map((task) => task.id));
    expect(receipts).toHaveLength(2);
    expect(receipts[0]!.completionDelta).toBe(receipts[1]!.completionDelta);
    expect(receipts[0]!.completionDelta.reminderOccurrences).toEqual(
      expect.arrayContaining(cancelledRows.map((row) => ({ before: row, after: row }))),
    );

    await taskService.undoCompletion(receipts[0]!.completionDelta);
    for (const row of cancelledRows) {
      expect(storage.getReminderOccurrence(row.id)).toEqual(row);
    }
  });

  it("durably replays exact unchanged reminder transitions without redispatch", async () => {
    const { storage, taskService } = createHarness(kind);
    const source = await taskService.create({
      title: "Durable reminder transition replay",
      remindAt: "2099-09-01T08:00:00.000Z",
    });
    const materialized = storage.listReminderOccurrencesByTaskIds([source.id])[0]!;
    const cancelled: ReminderOccurrenceRow = {
      ...materialized,
      status: "cancelled",
      attempts: 6,
      nextAttemptAt: "2099-09-01T08:20:00.000Z",
      lastError: "durable retry audit",
      updatedAt: "2099-09-01T07:00:00.000Z",
    };
    storage.deleteReminderOccurrence(cancelled.id);
    storage.insertReminderOccurrence(cancelled);
    const identity = generateOperationIdentity();
    const fingerprint = "a".repeat(64);

    const receipt = await executeWithDurableReceipt(
      storage,
      "tasks.complete",
      identity,
      fingerprint,
      () => taskService.complete(source.id),
    );
    const replayDispatch = vi.fn();
    const replay = await executeWithDurableReceipt(
      storage,
      "tasks.complete",
      identity,
      fingerprint,
      replayDispatch,
    );

    expect(replay).toEqual(receipt);
    expect(replay.completionDelta.reminderOccurrences).toEqual([
      { before: cancelled, after: cancelled },
    ]);
    expect(replayDispatch).not.toHaveBeenCalled();
    await taskService.undoCompletion(replay.completionDelta);
    expect(storage.getReminderOccurrence(cancelled.id)).toEqual(cancelled);
  });

  it.each([
    {
      status: "cancelled" as const,
      mutate: (row: ReminderOccurrenceRow): ReminderOccurrenceRow => ({
        ...row,
        attempts: row.attempts + 1,
        nextAttemptAt: "2099-10-01T08:25:00.000Z",
        lastError: "concurrent cancelled edit",
        updatedAt: "2099-10-01T08:05:00.000Z",
      }),
    },
    {
      status: "delivered" as const,
      mutate: (row: ReminderOccurrenceRow): ReminderOccurrenceRow => ({
        ...row,
        deliveredAt: "2099-10-01T08:35:00.000Z",
        deliveredChannel: "concurrent-channel",
        updatedAt: "2099-10-01T08:35:00.000Z",
      }),
    },
  ])("conflicts on an exact $status source reminder audit edit", async ({ status, mutate }) => {
    const { storage, taskService } = createHarness(kind);
    const source = await taskService.create({
      title: `Exact ${status} reminder conflict`,
      remindAt: "2099-10-01T08:30:00.000Z",
    });
    const materialized = storage.listReminderOccurrencesByTaskIds([source.id])[0]!;
    const before: ReminderOccurrenceRow = {
      ...materialized,
      status,
      attempts: 5,
      nextAttemptAt: "2099-10-01T08:40:00.000Z",
      deliveredAt: status === "delivered" ? "2099-10-01T08:31:00.000Z" : null,
      deliveredChannel: status === "delivered" ? "native" : null,
      lastError: status === "cancelled" ? "prior retry audit" : null,
      updatedAt: "2099-10-01T08:00:00.000Z",
    };
    storage.deleteReminderOccurrence(before.id);
    storage.insertReminderOccurrence(before);

    const receipt = await taskService.complete(source.id);
    expect(receipt.completionDelta.reminderOccurrences).toEqual([{ before, after: before }]);
    const concurrent = mutate(before);
    storage.deleteReminderOccurrence(concurrent.id);
    storage.insertReminderOccurrence(concurrent);

    await expect(taskService.undoCompletion(receipt.completionDelta)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(await taskService.get(source.id)).toMatchObject({ status: "completed" });
    expect(storage.getReminderOccurrence(concurrent.id)).toEqual(concurrent);
  });

  it("rejects a generated reminder edit without partially undoing completion", async () => {
    const { storage, taskService } = createHarness(kind);
    const source = await taskService.create({
      title: "Recurring source with edited generated reminder",
      recurrence: "daily",
      dueDate: "2099-07-14T09:00:00.000Z",
      remindAt: "2099-07-14T08:30:00.000Z",
    });
    const receipt = await taskService.complete(source.id);
    const transition =
      receipt.completionDelta.createdOccurrences[0]!.snapshot.reminderOccurrences[0]!;
    const after = transition.after!;
    storage.deleteReminderOccurrence(after.id);
    storage.insertReminderOccurrence({ ...after, lastError: "concurrent reminder edit" });

    await expect(taskService.undoCompletion(receipt.completionDelta)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(await taskService.get(source.id)).toMatchObject({ status: "completed" });
    expect(await taskService.get(getNextOccurrenceId(source.id))).not.toBeNull();

    storage.deleteReminderOccurrence(after.id);
    storage.insertReminderOccurrence(after);
    await taskService.undoCompletion(receipt.completionDelta);
  });

  it("treats an already-absent generated occurrence as idempotent completion undo", async () => {
    const { storage, taskService } = createHarness(kind);
    const source = await taskService.create({
      title: "Recurring source",
      recurrence: "daily",
      dueDate: "2026-07-14T09:00:00.000Z",
    });
    const receipt = await taskService.complete(source.id);
    const occurrence = receipt.completionDelta.createdOccurrences[0];
    storage.deleteTask(occurrence.id);

    await taskService.undoCompletion(receipt.completionDelta);
    await taskService.undoCompletion(receipt.completionDelta);

    expect(await taskService.get(source.id)).toMatchObject({ status: "pending" });
    expect(await taskService.get(occurrence.id)).toBeNull();
  });

  it("conflicts when an absent generated occurrence identity has a replacement owner", async () => {
    const { storage, taskService } = createHarness(kind);
    const source = await taskService.create({
      title: "Recurring source with replacement",
      recurrence: "daily",
      dueDate: "2026-07-14T09:00:00.000Z",
      tags: ["replacement-tag"],
    });
    const receipt = await taskService.complete(source.id);
    const occurrence = receipt.completionDelta.createdOccurrences[0];
    const replacementId = `replacement-${occurrence.id}`;
    storage.deleteTask(occurrence.id);
    storage.insertTask({
      ...occurrence.snapshot.task,
      id: replacementId,
      title: "Replacement recurrence owner",
      remindAt: "2026-07-15T08:00:00.000Z",
      createdAt: "2026-07-14T10:00:00.000Z",
      updatedAt: "2026-07-14T10:00:00.000Z",
    });
    storage.insertTask({
      ...occurrence.snapshot.task,
      id: `peer-${replacementId}`,
      title: "Replacement relation peer",
      recurrenceSourceId: null,
      createdAt: "2026-07-14T10:00:00.000Z",
      updatedAt: "2026-07-14T10:00:00.000Z",
    });
    const tag = occurrence.snapshot.tags[0];
    storage.insertTaskTag(replacementId, tag.id);
    storage.insertTaskComment({
      id: `comment-${replacementId}`,
      taskId: replacementId,
      content: "Replacement comment",
      createdAt: "2026-07-14T10:00:00.000Z",
      updatedAt: "2026-07-14T10:00:00.000Z",
    });
    storage.insertTaskActivity({
      id: `activity-${replacementId}`,
      taskId: replacementId,
      action: "created",
      field: null,
      oldValue: null,
      newValue: null,
      createdAt: "2026-07-14T10:00:00.000Z",
    });
    storage.insertTaskRelation({
      taskId: replacementId,
      relatedTaskId: `peer-${replacementId}`,
      type: "blocks",
    });
    storage.reconcileReminderOccurrences("2026-07-14T10:00:00.000Z");
    const reminder = storage
      .getReminderDeliveryDiagnostics("2026-07-14T10:00:00.000Z")
      .occurrences.find((candidate) => candidate.taskId === replacementId);
    expect(reminder).toBeDefined();

    for (let replay = 0; replay < 2; replay += 1) {
      await expect(taskService.undoCompletion(receipt.completionDelta)).rejects.toMatchObject({
        code: "CONFLICT",
      });
    }

    expect(await taskService.get(source.id)).toMatchObject({ status: "completed" });
    expect(storage.getTaskByRecurrenceSourceId(source.id)).toMatchObject([
      { id: replacementId, title: "Replacement recurrence owner" },
    ]);
    expect(storage.getTaskTags(replacementId)[0]).toMatchObject({
      task_tags: { taskId: replacementId, tagId: tag.id },
    });
    expect(storage.getTaskComment(`comment-${replacementId}`)?.content).toBe("Replacement comment");
    expect(storage.getTaskActivity(`activity-${replacementId}`)?.taskId).toBe(replacementId);
    expect(storage.getTaskRelations(replacementId)).toEqual([
      { taskId: replacementId, relatedTaskId: `peer-${replacementId}`, type: "blocks" },
    ]);
    expect(storage.getReminderOccurrence(reminder!.id)).toEqual(reminder);
  });

  it.skipIf(kind !== "sqlite")(
    "deletes and restores a hierarchy deeper than SQLite trigger recursion",
    async () => {
      const { storage, taskService } = createHarness(kind);
      const root = await taskService.create({ title: "Deep SQLite root" });
      const rootRow = storage.getTask(root.id)[0];
      const count = 1_200;
      storage.runInTransaction(() => {
        for (let index = 1; index < count; index += 1) {
          storage.insertTask({
            ...rootRow,
            id: `deep-sqlite-${index}`,
            title: `Deep SQLite ${index}`,
            parentId: index === 1 ? root.id : `deep-sqlite-${index - 1}`,
            sortOrder: index,
          });
        }
      });

      const receipt = await taskService.delete(root.id);
      expect(receipt.deleteDelta.taskRows).toHaveLength(count);
      expect(storage.listTasks()).toEqual([]);

      await taskService.undoDelete(receipt.deleteDelta);
      expect(storage.listTasks()).toHaveLength(count);
      expect(storage.getTask(`deep-sqlite-${count - 1}`)[0].parentId).toBe(
        `deep-sqlite-${count - 2}`,
      );
    },
    30_000,
  );

  it("captures and atomically restores the complete delete-owned task tree", async () => {
    const { storage, taskService } = createHarness(kind);
    const root = await taskService.create({
      title: "Delete root",
      tags: ["root-tag"],
      remindAt: "2099-07-14T08:30:00.000Z",
    });
    const child = await taskService.create({
      title: "Delete child",
      parentId: root.id,
      tags: ["child-tag"],
    });
    const outside = await taskService.create({ title: "Outside" });
    const comments = [
      {
        id: "delete-comment-1",
        taskId: root.id,
        content: "First",
        createdAt: "2026-07-14T01:00:00.000Z",
        updatedAt: "2026-07-14T01:01:00.000Z",
      },
      {
        id: "delete-comment-2",
        taskId: root.id,
        content: "Second",
        createdAt: "2026-07-14T02:00:00.000Z",
        updatedAt: "2026-07-14T02:01:00.000Z",
      },
    ];
    for (const comment of comments) storage.insertTaskComment(comment);
    const activities = [
      {
        id: "delete-activity-1",
        taskId: child.id,
        action: "created",
        field: null,
        oldValue: null,
        newValue: null,
        createdAt: "2026-07-14T03:00:00.000Z",
      },
      {
        id: "delete-activity-2",
        taskId: child.id,
        action: "updated",
        field: "title",
        oldValue: "Before",
        newValue: "Delete child",
        createdAt: "2026-07-14T04:00:00.000Z",
      },
    ];
    for (const activity of activities) storage.insertTaskActivity(activity);
    await taskService.addRelation(child.id, outside.id);

    const reminderBefore = storage.getReminderDeliveryDiagnostics("2026-07-14T00:00:00.000Z")
      .occurrences[0];
    const receipt = await taskService.delete(root.id);

    expect(receipt.tasks.map((task) => task.id)).toEqual([root.id, child.id]);
    expect(receipt.deleteDelta.taskRows.map((task) => task.id)).toEqual([root.id, child.id]);
    expect(receipt.deleteDelta.comments).toEqual(comments);
    expect(receipt.deleteDelta.activity).toEqual(activities);
    expect(receipt.deleteDelta.taskTags).toHaveLength(2);
    expect(receipt.deleteDelta.tags.map((tag) => tag.name).sort()).toEqual([
      "child-tag",
      "root-tag",
    ]);
    expect(receipt.deleteDelta.relations).toEqual([
      { taskId: child.id, relatedTaskId: outside.id, type: "blocks" },
    ]);
    expect(receipt.deleteDelta.reminderOccurrences).toEqual([
      {
        before: reminderBefore,
        after: { ...reminderBefore, status: "cancelled", updatedAt: expect.any(String) },
      },
    ]);
    const reminderAfter = receipt.deleteDelta.reminderOccurrences[0].after;
    expect(storage.getReminderOccurrence(reminderBefore.id)).toEqual(reminderAfter);
    storage.deleteReminderOccurrence(reminderBefore.id);
    storage.insertReminderOccurrence({ ...reminderAfter, lastError: "concurrent edit" });
    await expect(taskService.undoDelete(receipt.deleteDelta)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(storage.getTask(root.id)).toEqual([]);
    storage.deleteReminderOccurrence(reminderBefore.id);
    storage.insertReminderOccurrence(reminderAfter);
    expect(storage.getTask(root.id)).toEqual([]);
    expect(storage.listTaskComments(root.id)).toEqual([]);
    expect(storage.listTaskActivity(child.id)).toEqual([]);

    await taskService.undoDelete(receipt.deleteDelta);
    await taskService.undoDelete(receipt.deleteDelta);

    expect(storage.getTask(root.id)[0]).toEqual(receipt.deleteDelta.taskRows[0]);
    expect(storage.getTask(child.id)[0]).toEqual(receipt.deleteDelta.taskRows[1]);
    expect(storage.listTaskComments(root.id)).toEqual(comments);
    expect(storage.listTaskActivity(child.id)).toEqual(activities);
    expect(storage.getTaskRelations(child.id)).toEqual(receipt.deleteDelta.relations);
    expect(storage.getTaskTags(root.id)[0].task_tags).toEqual(
      receipt.deleteDelta.taskTags.find((join) => join.taskId === root.id),
    );
    expect(storage.getReminderOccurrence(reminderBefore.id)).toEqual(reminderBefore);
  }, 15_000);

  it("rejects expected dependent identities occupied by an unrelated task", async () => {
    const { storage, taskService } = createHarness(kind);
    const root = await taskService.create({
      title: "Delete identity owner",
      remindAt: "2099-07-14T08:30:00.000Z",
    });
    storage.insertTaskComment({
      id: "reoccupied-comment",
      taskId: root.id,
      content: "Owned comment",
      createdAt: "2026-07-14T01:00:00.000Z",
      updatedAt: "2026-07-14T01:00:00.000Z",
    });
    storage.insertTaskActivity({
      id: "reoccupied-activity",
      taskId: root.id,
      action: "created",
      field: null,
      oldValue: null,
      newValue: null,
      createdAt: "2026-07-14T01:00:00.000Z",
    });
    const receipt = await taskService.delete(root.id);
    const outside = await taskService.create({ title: "Unrelated identity owner" });
    storage.insertTaskComment({
      ...receipt.deleteDelta.comments[0],
      taskId: outside.id,
    });
    storage.insertTaskActivity({
      ...receipt.deleteDelta.activity[0],
      taskId: outside.id,
    });
    const reminder = receipt.deleteDelta.reminderOccurrences[0];

    await expect(taskService.undoDelete(receipt.deleteDelta)).rejects.toMatchObject({
      code: "CONFLICT",
    });

    expect(storage.getTask(root.id)).toEqual([]);
    expect(storage.getTaskComment("reoccupied-comment")?.taskId).toBe(outside.id);
    expect(storage.getTaskActivity("reoccupied-activity")?.taskId).toBe(outside.id);
    expect(storage.getReminderOccurrence(reminder.before.id)).toEqual(reminder.after);
  });

  it("rolls back a delete undo conflict and later resumes matching partial state", async () => {
    const { storage, taskService } = createHarness(kind);
    const root = await taskService.create({ title: "Partially restored root" });
    const child = await taskService.create({
      title: "Partially restored child",
      parentId: root.id,
    });
    storage.insertTaskComment({
      id: "owned-comment",
      taskId: root.id,
      content: "Owned",
      createdAt: "2026-07-14T01:00:00.000Z",
      updatedAt: "2026-07-14T01:00:00.000Z",
    });
    const receipt = await taskService.delete(root.id);

    storage.insertTaskWithId(receipt.deleteDelta.taskRows[0]);
    storage.insertTaskComment(receipt.deleteDelta.comments[0]);
    storage.insertTaskComment({
      id: "concurrent-comment",
      taskId: root.id,
      content: "Not delete-owned",
      createdAt: "2026-07-14T02:00:00.000Z",
      updatedAt: "2026-07-14T02:00:00.000Z",
    });

    await expect(taskService.undoDelete(receipt.deleteDelta)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(storage.getTask(child.id)).toEqual([]);
    expect(storage.listTaskComments(root.id).map((comment) => comment.id)).toEqual([
      "owned-comment",
      "concurrent-comment",
    ]);

    storage.deleteTaskComment("concurrent-comment");
    await taskService.undoDelete(receipt.deleteDelta);
    expect(storage.getTask(child.id)).toHaveLength(1);
    expect(storage.listTaskComments(root.id)).toEqual(receipt.deleteDelta.comments);
  });

  it("round-trips legacy persisted tag cardinality, names, and identities through every receipt", async () => {
    const { storage, taskService, eventBus } = createHarness(kind);
    const source = await taskService.create({
      title: "Legacy tagged recurrence",
      recurrence: "daily",
      dueDate: "2099-07-14T09:00:00.000Z",
    });
    const tags = Array.from({ length: 101 }, (_, index) => ({
      id: `legacy-tag-${String(index).padStart(3, "0")}`,
      name: index === 0 ? "l".repeat(101) : `legacy-${String(index).padStart(3, "0")}`,
      color: `#${String(index).padStart(6, "0")}`,
    }));
    storage.runInTransaction(() => {
      for (const tag of tags) storage.insertTag(tag);
      storage.insertManyTaskTags(tags.map((tag) => ({ taskId: source.id, tagId: tag.id })));
    });
    const expectedTags = [...tags].sort((left, right) => left.id.localeCompare(right.id));
    const taskTags = async (id: string) =>
      [...(await taskService.get(id))!.tags].sort((left, right) => left.id.localeCompare(right.id));
    const operations = createApplicationOperations({ taskService, storage, eventBus } as never);

    const update = await operations.tasks.update(
      source.id,
      { title: "Legacy tags updated" },
      { idempotencyKey: generateOperationIdentity() },
    );
    expect(update.updateDelta.changedTasks[0]!.before.tags).toHaveLength(101);
    await operations.tasks.undoUpdate(
      { delta: update.updateDelta },
      { idempotencyKey: generateOperationIdentity() },
    );
    expect(await taskTags(source.id)).toEqual(expectedTags);

    const completion = await operations.tasks.complete(source.id, {
      idempotencyKey: generateOperationIdentity(),
    });
    const occurrence = completion.completionDelta.createdOccurrences[0]!;
    expect(occurrence.snapshot.tags).toHaveLength(101);
    expect(await taskTags(occurrence.id)).toEqual(expectedTags);
    await operations.tasks.undoCompletion(
      { delta: completion.completionDelta },
      { idempotencyKey: generateOperationIdentity() },
    );
    expect(await taskService.get(occurrence.id)).toBeNull();
    expect(await taskTags(source.id)).toEqual(expectedTags);

    const deletion = await operations.tasks.delete(source.id, {
      idempotencyKey: generateOperationIdentity(),
    });
    expect(deletion.deleteDelta.tags).toHaveLength(101);
    expect(deletion.deleteDelta.taskTags).toHaveLength(101);
    const undoIdentity = generateOperationIdentity();
    const restored = await operations.tasks.undoDelete(
      { delta: deletion.deleteDelta },
      { idempotencyKey: undoIdentity },
    );
    const replay = await operations.tasks.undoDelete(
      { delta: deletion.deleteDelta },
      { idempotencyKey: undoIdentity },
    );
    expect(replay).toEqual(restored);
    expect(await taskTags(source.id)).toEqual(expectedTags);
  }, 30_000);

  it.each([2, 5])(
    "round-trips and durably replays a %i-task cyclic hierarchy delete undo",
    async (count) => {
      const { storage, taskService, eventBus } = createHarness(kind);
      const cycle = [];
      for (let index = 0; index < count; index += 1) {
        cycle.push(await taskService.create({ title: `Cycle ${count}-${index}` }));
      }
      for (let index = 0; index < cycle.length; index += 1) {
        await taskService.update(cycle[index]!.id, {
          parentId: cycle[(index + 1) % cycle.length]!.id,
        });
      }
      const expectedParents = new Map(
        cycle.map((task, index) => [task.id, cycle[(index + 1) % cycle.length]!.id]),
      );
      const operations = createApplicationOperations({ taskService, storage, eventBus } as never);
      const deletion = await operations.tasks.delete(cycle[0]!.id, {
        idempotencyKey: generateOperationIdentity(),
      });
      expect(deletion.deleteDelta.taskRows).toHaveLength(count);
      expect(storage.listTasks()).toEqual([]);

      const undoDispatch = vi.spyOn(taskService, "undoDelete");
      const undoIdentity = generateOperationIdentity();
      const restored = await operations.tasks.undoDelete(
        { delta: deletion.deleteDelta },
        { idempotencyKey: undoIdentity },
      );
      const replay = await operations.tasks.undoDelete(
        { delta: deletion.deleteDelta },
        { idempotencyKey: undoIdentity },
      );

      expect(replay).toEqual(restored);
      expect(undoDispatch).toHaveBeenCalledOnce();
      expect(new Map(storage.listTasks().map((task) => [task.id, task.parentId]))).toEqual(
        expectedParents,
      );
    },
  );

  it("rejects a divergent cyclic delete restore without publishing missing cycle files", async () => {
    const { storage, taskService, eventBus, basePath } = createHarness(kind);
    const first = await taskService.create({ title: "Divergent cycle first" });
    const second = await taskService.create({ title: "Divergent cycle second" });
    const third = await taskService.create({ title: "Divergent cycle third" });
    await taskService.update(first.id, { parentId: second.id });
    await taskService.update(second.id, { parentId: third.id });
    await taskService.update(third.id, { parentId: first.id });
    const operations = createApplicationOperations({ taskService, storage, eventBus } as never);
    const deletion = await operations.tasks.delete(first.id, {
      idempotencyKey: generateOperationIdentity(),
    });
    storage.insertTaskWithId({
      ...deletion.deleteDelta.taskRows[0]!,
      title: "Diverged while deleted",
      parentId: null,
    });
    const created = vi.fn();
    eventBus.on("task:create", created);

    await expect(
      operations.tasks.undoDelete(
        { delta: deletion.deleteDelta },
        { idempotencyKey: generateOperationIdentity() },
      ),
    ).rejects.toMatchObject({ code: "CONFLICT", committed: false });

    expect(storage.listTasks()).toEqual([
      expect.objectContaining({
        id: deletion.deleteDelta.taskRows[0]!.id,
        title: "Diverged while deleted",
        parentId: null,
      }),
    ]);
    expect(created).not.toHaveBeenCalled();
    expect(
      storage.listOperationReceipts().filter((receipt) => receipt.operation === "tasks.undoDelete"),
    ).toEqual([]);
    if (basePath) {
      const taskFiles = fs
        .readdirSync(path.join(basePath, "inbox"))
        .filter((entry) => entry.endsWith(".md"));
      expect(taskFiles).toHaveLength(1);
    }
  });

  it("round-trips a self-produced completion receipt with a legacy updatedAt string", async () => {
    const { storage, taskService, eventBus } = createHarness(kind);
    const timestamp = "2026-07-14T12:00:00.000Z";
    const operations = createApplicationOperations({ taskService, storage, eventBus } as never);
    const restored = await operations.tasks.restore({
      id: "legacy-updated-at-task",
      title: "Legacy timestamp",
      description: null,
      status: "pending",
      priority: null,
      dueDate: null,
      dueTime: false,
      completedAt: null,
      projectId: null,
      recurrence: null,
      recurrenceSourceId: null,
      parentId: null,
      remindAt: null,
      estimatedMinutes: null,
      actualMinutes: null,
      deadline: null,
      isSomeday: false,
      sectionId: null,
      dreadLevel: null,
      tags: [],
      sortOrder: 0,
      createdAt: timestamp,
      updatedAt: "legacy-updated-at",
    });

    const receipt = await operations.tasks.complete(restored.id);
    expect(receipt.completionDelta.changedTasks[0]?.before.updatedAt).toBe("legacy-updated-at");
    await expect(
      operations.tasks.undoCompletion({ delta: receipt.completionDelta }),
    ).resolves.toEqual([
      expect.objectContaining({ id: restored.id, updatedAt: "legacy-updated-at" }),
    ]);
    expect(await taskService.get(restored.id)).toMatchObject({
      status: "pending",
      updatedAt: "legacy-updated-at",
    });
  });

  it("rejects a 15,001-task in-transaction delete candidate without writes, events, or a pending receipt", async () => {
    const { storage, taskService, eventBus } = createHarness(kind);
    const root = await taskService.create({ title: "Task-row boundary" });
    const rootRow = storage.getTask(root.id)[0]!;
    const oversizedRows = [
      rootRow,
      ...Array.from({ length: 15_000 }, (_, index) => ({
        ...rootRow,
        id: `over-limit-delete-${index}`,
        title: `Over limit ${index}`,
        parentId: root.id,
        sortOrder: index + 1,
      })),
    ];
    vi.spyOn(storage, "listTasks")
      .mockReturnValueOnce([rootRow])
      .mockReturnValueOnce(oversizedRows);
    const deleted = vi.fn();
    eventBus.on("task:delete", deleted);
    const operations = createApplicationOperations({ taskService, storage, eventBus } as never);

    await expect(
      operations.tasks.delete(root.id, { idempotencyKey: generateOperationIdentity() }),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      committed: false,
      retryable: false,
      details: { fieldErrors: { taskRows: expect.any(Array) } },
    });

    expect(await taskService.get(root.id)).toMatchObject({ title: "Task-row boundary" });
    expect(deleted).not.toHaveBeenCalled();
    expect(storage.listOperationReceipts()).toEqual([]);
  }, 30_000);

  it("rejects an in-transaction over-limit delete sidecar without writes, events, or a pending receipt", async () => {
    const { storage, taskService, eventBus } = createHarness(kind);
    const timestamp = "2026-07-14T12:00:00.000Z";
    const root = await taskService.restoreTask({
      id: "r",
      title: "Sidecar boundary",
      description: null,
      status: "pending",
      priority: null,
      dueDate: null,
      dueTime: false,
      completedAt: null,
      projectId: null,
      recurrence: null,
      recurrenceSourceId: null,
      parentId: null,
      remindAt: null,
      estimatedMinutes: null,
      actualMinutes: null,
      deadline: null,
      isSomeday: false,
      sectionId: null,
      dreadLevel: null,
      tags: [],
      sortOrder: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const oversizedRelations = Array(500_001).fill({
      taskId: root.id,
      relatedTaskId: root.id,
      type: "blocks" as const,
    });
    vi.spyOn(storage, "getTaskRelationsByTaskIds")
      .mockReturnValueOnce([])
      .mockReturnValueOnce(oversizedRelations);
    const deleted = vi.fn();
    eventBus.on("task:delete", deleted);
    const operations = createApplicationOperations({ taskService, storage, eventBus } as never);

    await expect(
      operations.tasks.delete(root.id, { idempotencyKey: generateOperationIdentity() }),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      committed: false,
      retryable: false,
    });

    expect(await taskService.get(root.id)).toMatchObject({ title: "Sidecar boundary" });
    expect(deleted).not.toHaveBeenCalled();
    expect(storage.listOperationReceipts()).toEqual([]);
  }, 30_000);

  it("recaptures delete ownership in-transaction instead of committing a stale preview", async () => {
    const { storage, taskService, eventBus } = createHarness(kind);
    const root = await taskService.create({ title: "Recaptured delete root" });
    const originalPreview = taskService.previewDelete.bind(taskService);
    let injected = false;
    vi.spyOn(taskService, "previewDelete").mockImplementation(async (ids) => {
      const preview = await originalPreview(ids);
      if (!injected) {
        injected = true;
        storage.insertTaskComment({
          id: "post-preview-comment",
          taskId: root.id,
          content: "Committed after preflight preview",
          createdAt: "2026-07-14T05:00:00.000Z",
          updatedAt: "2026-07-14T05:00:00.000Z",
        });
      }
      return preview;
    });
    const operations = createApplicationOperations({ taskService, storage, eventBus } as never);

    const receipt = await operations.tasks.delete(root.id, {
      idempotencyKey: generateOperationIdentity(),
    });

    expect(receipt.deleteDelta.comments).toEqual([
      expect.objectContaining({ id: "post-preview-comment", taskId: root.id }),
    ]);
    await taskService.undoDelete(receipt.deleteDelta);
    expect(storage.getTaskComment("post-preview-comment")?.content).toBe(
      "Committed after preflight preview",
    );
  });

  it("runs exact delete receipt validation before any domain deletion", async () => {
    const { storage, taskService } = createHarness(kind);
    const root = await taskService.create({ title: "Preflight root" });
    const child = await taskService.create({ title: "Preflight child", parentId: root.id });

    await expect(
      taskService.delete(root.id, () => {
        throw new Error("receipt too large");
      }),
    ).rejects.toThrow("receipt too large");

    expect(storage.getTask(root.id)).toHaveLength(1);
    expect(storage.getTask(child.id)).toHaveLength(1);
  });

  it("validates compact update and completion candidates inside their transactions", async () => {
    const { storage, taskService } = createHarness(kind);
    const singleUpdate = await taskService.create({ title: "Single update", tags: ["old"] });
    await expect(
      taskService.update(singleUpdate.id, { title: "Changed", tags: ["single-new"] }, () => {
        throw new Error("single update receipt too large");
      }),
    ).rejects.toThrow("single update receipt too large");
    expect(await taskService.get(singleUpdate.id)).toMatchObject({
      title: "Single update",
      tags: [{ name: "old" }],
    });
    expect(storage.getTagByName("single-new")).toEqual([]);

    const updated = await taskService.create({ title: "Update candidate", tags: ["old"] });
    await expect(
      taskService.updateMany([updated.id], { title: "Changed", tags: ["new"] }, () => {
        throw new Error("update receipt too large");
      }),
    ).rejects.toThrow("update receipt too large");
    expect(await taskService.get(updated.id)).toMatchObject({
      title: "Update candidate",
      tags: [{ name: "old" }],
    });
    expect(storage.getTagByName("new")).toEqual([]);

    const singleRecurring = await taskService.create({
      title: "Single completion candidate",
      recurrence: "daily",
      dueDate: "2099-01-01T00:00:00.000Z",
    });
    await expect(
      taskService.complete(singleRecurring.id, {}, () => {
        throw new Error("single completion receipt too large");
      }),
    ).rejects.toThrow("single completion receipt too large");
    expect(await taskService.get(singleRecurring.id)).toMatchObject({ status: "pending" });
    expect(storage.getTaskByRecurrenceSourceId(singleRecurring.id)).toEqual([]);

    const recurring = await taskService.create({
      title: "Completion candidate",
      recurrence: "daily",
      dueDate: "2099-01-01T00:00:00.000Z",
    });
    await expect(
      taskService.completeMany([recurring.id], () => {
        throw new Error("completion receipt too large");
      }),
    ).rejects.toThrow("completion receipt too large");
    expect(await taskService.get(recurring.id)).toMatchObject({ status: "pending" });
    expect(storage.getTaskByRecurrenceSourceId(recurring.id)).toEqual([]);
  });

  it("keeps unrelated state intact when undoing an empty delete delta", async () => {
    const { taskService } = createHarness(kind);
    const empty = await taskService.delete("already-absent");
    const unrelated = await taskService.create({ title: "Unrelated" });

    await taskService.undoDelete(empty.deleteDelta);

    expect(await taskService.get(unrelated.id)).toMatchObject({ title: "Unrelated" });
  });

  it("rolls back reorder loops and suppresses its event on failure", async () => {
    const { storage, taskService, eventBus } = createHarness(kind);
    const first = await taskService.create({ title: "First" });
    const second = await taskService.create({ title: "Second" });
    const originalUpdate = storage.updateTask.bind(storage);
    let updates = 0;
    vi.spyOn(storage, "updateTask").mockImplementation((id, changes) => {
      updates += 1;
      if (updates === 2) throw new Error("injected reorder failure");
      return originalUpdate(id, changes);
    });
    const reordered = vi.fn();
    eventBus.on("task:reorder", reordered);

    await expect(taskService.reorder([second.id, first.id])).rejects.toThrow(
      "injected reorder failure",
    );

    expect(storage.getTask(first.id)[0].sortOrder).toBe(0);
    expect(storage.getTask(second.id)[0].sortOrder).toBe(0);
    expect(reordered).not.toHaveBeenCalled();
  });
});

it("preserves stale Markdown rename/update edits during recurring completion", async () => {
  const first = createHarness("markdown");
  const source = await first.taskService.create({
    title: "Cross-process recurrence",
    recurrence: "daily",
    dueDate: "2026-07-12T09:00:00.000Z",
  });
  const secondStorage = new MarkdownBackend(first.basePath!);
  secondStorage.initialize();
  const secondEvents = new EventBus();
  const secondService = new TaskService(secondStorage, new TagService(secondStorage), secondEvents);
  const firstCreated = vi.fn();
  const firstCompleted = vi.fn();
  const secondCreated = vi.fn();
  const secondCompleted = vi.fn();
  first.eventBus.on("task:create", firstCreated);
  first.eventBus.on("task:complete", firstCompleted);
  secondEvents.on("task:create", secondCreated);
  secondEvents.on("task:complete", secondCompleted);

  await first.taskService.update(source.id, { title: "Renamed recurrence" });
  const updatedByStaleBackend = await secondService.update(source.id, { priority: 3 });
  const firstResult = await first.taskService.complete(source.id);
  const staleResult = await secondService.complete(source.id);

  const reloaded = new MarkdownBackend(first.basePath!);
  reloaded.initialize();
  expect(updatedByStaleBackend).toMatchObject({ title: "Renamed recurrence", priority: 3 });
  expect(firstResult).toMatchObject({
    title: "Renamed recurrence",
    priority: 3,
    status: "completed",
  });
  expect(staleResult).toMatchObject({
    title: "Renamed recurrence",
    priority: 3,
    status: "completed",
  });
  expect(reloaded.getTask(source.id)).toEqual([
    expect.objectContaining({ title: "Renamed recurrence", priority: 3, status: "completed" }),
  ]);
  expect(reloaded.getTaskByRecurrenceSourceId(source.id)).toEqual([
    expect.objectContaining({
      id: expect.any(String),
      title: "Renamed recurrence",
      priority: 3,
      status: "pending",
    }),
  ]);
  expect(reloaded.listTasks().filter((task) => task.recurrenceSourceId === source.id)).toHaveLength(
    1,
  );
  expect(
    fs.readdirSync(path.join(first.basePath!, "inbox")).filter((name) => name.endsWith(".md")),
  ).toHaveLength(2);
  expect(firstCreated).toHaveBeenCalledTimes(1);
  expect(firstCompleted).toHaveBeenCalledTimes(1);
  expect(secondCreated).not.toHaveBeenCalled();
  expect(secondCompleted).not.toHaveBeenCalled();
});
