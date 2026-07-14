import { afterEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as schema from "../../src/db/schema.js";
import { TaskService } from "../../src/core/tasks.js";
import { TagService } from "../../src/core/tags.js";
import { EventBus } from "../../src/core/event-bus.js";
import { importTasksWithRollback } from "../../src/core/import-execution.js";
import { SQLiteBackend } from "../../src/storage/sqlite-backend.js";
import { MarkdownBackend } from "../../src/storage/markdown-backend.js";
import type { IStorage } from "../../src/storage/interface.js";
import { getNextOccurrenceId } from "../../src/utils/ids.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsFolder = path.resolve(__dirname, "../../src/db/migrations");
const cleanups: Array<() => void> = [];

afterEach(() => {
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

  it("does not claim undo ownership for a no-op bulk update", async () => {
    const { taskService } = createHarness(kind);
    const existing = await taskService.create({ title: "Unchanged" });

    const [receipt] = await taskService.updateMany([existing.id], {});

    expect(receipt.updateDelta.changedTasks).toEqual([]);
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

  it("rolls back reorder loops and suppresses their event on failure", async () => {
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
