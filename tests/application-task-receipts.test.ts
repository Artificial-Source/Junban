import { describe, expect, it, vi } from "vitest";
import { createApplicationOperations } from "../src/application/operations.js";
import { OPERATION_RECEIPT_MAX_RESULT_BYTES } from "../src/storage/operation-receipt-retention.js";
import type { Task } from "../src/core/types.js";
import type {
  TaskCompletionDelta,
  TaskCompletionReceipt,
  TaskDeleteDelta,
  TaskUpdateDelta,
  TaskUpdateReceipt,
} from "../src/core/tasks.js";
import { generateOperationIdentity } from "../src/utils/ids.js";
import { createReceiptStorage } from "./helpers/receipt-storage.js";

function maximalTask(index: number): Task {
  const timestamp = "2026-07-13T12:00:00.000Z";
  return {
    id: `task-${String(index).padStart(4, "0")}`,
    title: "t".repeat(500),
    description: "d".repeat(10_000),
    status: "pending",
    priority: 4,
    dueDate: "2026-12-31",
    dueTime: true,
    completedAt: null,
    projectId: "project-1",
    recurrence: null,
    recurrenceSourceId: null,
    parentId: null,
    remindAt: timestamp,
    estimatedMinutes: 1,
    actualMinutes: 0,
    deadline: timestamp,
    isSomeday: false,
    sectionId: "section-1",
    dreadLevel: 5,
    tags: [],
    sortOrder: index,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function deleteDeltaForTasks(tasks: Task[]): TaskDeleteDelta {
  return {
    taskRows: tasks.map(({ tags: _tags, children: _children, ...row }) => ({
      ...row,
      recurrenceSourceId: row.recurrenceSourceId ?? null,
      creationIdentity: null,
      creationFingerprint: null,
    })),
    tags: [],
    taskTags: [],
    comments: [],
    activity: [],
    relations: [],
    reminderOccurrences: [],
  };
}

function servicesWithTasks(tasks: Task[]) {
  const completionDelta: TaskCompletionDelta = {
    changedTasks: tasks.map((task) => ({
      id: task.id,
      before: { status: task.status, completedAt: task.completedAt, updatedAt: task.updatedAt },
      after: {
        status: "completed",
        completedAt: task.updatedAt,
        updatedAt: task.updatedAt,
      },
    })),
    createdOccurrences: [],
  };
  const updateDelta: TaskUpdateDelta = {
    changedTasks: tasks.map((task) => ({
      id: task.id,
      before: task,
      after: { ...task, description: "n".repeat(10_000) },
    })),
  };
  const completionReceipts: TaskCompletionReceipt[] = tasks.map((task) => ({
    ...task,
    status: "completed",
    completedAt: task.updatedAt,
    completionDelta,
  }));
  const updateReceipts: TaskUpdateReceipt[] = tasks.map((task) => ({
    ...task,
    description: "n".repeat(10_000),
    updateDelta,
  }));
  const deleteReceipt = { tasks, deleteDelta: deleteDeltaForTasks(tasks) };
  const taskService = {
    list: vi.fn(async () => tasks),
    listAllRelations: vi.fn(async () => []),
    previewDelete: vi.fn(async () => deleteReceipt),
    completeMany: vi.fn(async () => completionReceipts),
    updateMany: vi.fn(async () => updateReceipts),
    deleteMany: vi.fn(async (_ids, validate) => {
      validate?.(deleteReceipt);
      return deleteReceipt;
    }),
    previewUndoDelete: vi.fn(async () => tasks),
    undoDelete: vi.fn(async () => tasks),
  };
  const storage = createReceiptStorage();
  return {
    taskService,
    storage,
    services: {
      taskService,
      storage,
      eventBus: { emit: vi.fn() },
    } as never,
  };
}

function bytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

describe("compact bulk task receipt contract", () => {
  it("keeps legal 500-task max-field complete/update/delete envelopes under replay budget", async () => {
    const tasks = Array.from({ length: 500 }, (_, index) => maximalTask(index));

    const completeRuntime = servicesWithTasks(tasks);
    const complete = await createApplicationOperations(completeRuntime.services).tasks.bulkComplete(
      { ids: tasks.map((task) => task.id) },
      { idempotencyKey: generateOperationIdentity() },
    );
    expect(complete.results).toHaveLength(500);
    expect(complete.completionDelta.changedTasks).toHaveLength(500);
    expect(complete.results[0]).not.toHaveProperty("completionDelta");
    expect(bytes(complete)).toBeLessThan(OPERATION_RECEIPT_MAX_RESULT_BYTES);
    expect(completeRuntime.storage.listOperationReceipts()[0]?.resultBytes).toBeLessThan(
      OPERATION_RECEIPT_MAX_RESULT_BYTES,
    );

    const updateRuntime = servicesWithTasks(tasks);
    const update = await createApplicationOperations(updateRuntime.services).tasks.bulkUpdate(
      { ids: tasks.map((task) => task.id), changes: { description: "n".repeat(10_000) } },
      { idempotencyKey: generateOperationIdentity() },
    );
    expect(update.results).toHaveLength(500);
    expect(update.updateDelta.changedTasks).toHaveLength(500);
    expect(update.results[0]).not.toHaveProperty("updateDelta");
    expect(bytes(update)).toBeLessThan(OPERATION_RECEIPT_MAX_RESULT_BYTES);
    expect(updateRuntime.storage.listOperationReceipts()[0]?.resultBytes).toBeLessThan(
      OPERATION_RECEIPT_MAX_RESULT_BYTES,
    );

    const deleteRuntime = servicesWithTasks(tasks);
    const deleted = await createApplicationOperations(deleteRuntime.services).tasks.bulkDelete(
      { ids: tasks.map((task) => task.id) },
      { idempotencyKey: generateOperationIdentity() },
    );
    expect(deleted).toEqual({ results: tasks, deleteDelta: deleteDeltaForTasks(tasks) });
    expect(bytes(deleted)).toBeLessThan(OPERATION_RECEIPT_MAX_RESULT_BYTES);
    expect(deleteRuntime.storage.listOperationReceipts()[0]?.resultBytes).toBeLessThan(
      OPERATION_RECEIPT_MAX_RESULT_BYTES,
    );
  });

  it("admits a sidecar-heavy delete undo when its exact replay result fits", async () => {
    const task = maximalTask(1);
    const runtime = servicesWithTasks([task]);
    const delta = deleteDeltaForTasks([task]);
    delta.comments.push({
      id: "large-comment",
      taskId: task.id,
      content: "x".repeat(11 * 1024 * 1024),
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    });

    await expect(
      createApplicationOperations(runtime.services).tasks.undoDelete(
        { delta },
        { idempotencyKey: generateOperationIdentity() },
      ),
    ).resolves.toEqual([task]);
    expect(runtime.taskService.previewUndoDelete).toHaveBeenCalledOnce();
    expect(runtime.taskService.undoDelete).toHaveBeenCalledOnce();
  });

  it("rejects future oversized delete cascade growth before domain commit", async () => {
    const oversized = { ...maximalTask(1), description: "x".repeat(33 * 1024 * 1024) };
    const runtime = servicesWithTasks([oversized]);
    const operations = createApplicationOperations(runtime.services);

    await expect(
      operations.tasks.bulkDelete(
        { ids: [oversized.id] },
        { idempotencyKey: generateOperationIdentity() },
      ),
    ).rejects.toMatchObject({
      code: "IDEMPOTENCY_CAPACITY_EXCEEDED",
      committed: false,
      retryable: false,
    });
    expect(runtime.taskService.deleteMany).not.toHaveBeenCalled();
  });
});
