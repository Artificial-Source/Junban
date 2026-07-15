import { describe, expect, it, vi } from "vitest";
import { createApplicationOperations } from "../src/application/operations.js";
import { OPERATION_RECEIPT_MAX_RESULT_BYTES } from "../src/storage/operation-receipt-retention.js";
import type { Task } from "../src/core/types.js";
import {
  TASK_DELETE_SIDECAR_MAX_COUNT,
  TASK_DELETE_TASK_TAG_MAX_COUNT,
  type TaskCompletionDelta,
  type TaskCompletionReceipt,
  type TaskDeleteDelta,
  type TaskUpdateDelta,
  type TaskUpdateReceipt,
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
    reminderOccurrences: [],
  };
  const updateDelta: TaskUpdateDelta = {
    changedTasks: tasks.map((task) => ({
      id: task.id,
      before: task,
      after: { ...task, description: "n".repeat(10_000) },
    })),
    reminderOccurrences: [],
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
    complete: vi.fn(async (_id, _options, validate) => {
      const receipt = completionReceipts[0]!;
      validate?.(receipt, tasks);
      return receipt;
    }),
    completeMany: vi.fn(async (_ids, validate) => {
      validate?.(completionReceipts, tasks);
      return completionReceipts;
    }),
    updateMany: vi.fn(async () => updateReceipts),
    delete: vi.fn(async (_id, validate) => {
      validate?.(deleteReceipt);
      return deleteReceipt;
    }),
    deleteMany: vi.fn(async (_ids, validate) => {
      validate?.(deleteReceipt);
      return deleteReceipt;
    }),
    undoCompletion: vi.fn(async (_delta, validateResult) => {
      validateResult?.(tasks);
      return tasks;
    }),
    previewUndoUpdate: vi.fn(async (delta: TaskUpdateDelta) => [
      ...new Map(delta.changedTasks.map((entry) => [entry.id, entry.before])).values(),
    ]),
    undoUpdate: vi.fn(async () => tasks),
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
  it("rejects 500 duplicate IDs before gateway or bulk service dispatch", async () => {
    const runtime = servicesWithTasks([maximalTask(1)]);
    const gateway = { execute: vi.fn() };
    const operations = createApplicationOperations(runtime.services, {
      mutationGateway: gateway as never,
    });
    const ids = Array.from({ length: 500 }, () => "task-1");
    const tags = Array.from(
      { length: 100 },
      (_, index) => `${String(index).padStart(3, "0")}-${"t".repeat(96)}`,
    );

    for (const call of [
      () => operations.tasks.bulkComplete({ ids }, { idempotencyKey: generateOperationIdentity() }),
      () =>
        operations.tasks.bulkUpdate(
          { ids, changes: { tags } },
          { idempotencyKey: generateOperationIdentity() },
        ),
      () => operations.tasks.bulkDelete({ ids }, { idempotencyKey: generateOperationIdentity() }),
    ]) {
      await expect(call()).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        committed: false,
        retryable: false,
      });
    }

    expect(gateway.execute).not.toHaveBeenCalled();
    expect(runtime.taskService.completeMany).not.toHaveBeenCalled();
    expect(runtime.taskService.updateMany).not.toHaveBeenCalled();
    expect(runtime.taskService.deleteMany).not.toHaveBeenCalled();
  });

  it("rejects a 540,000-tag import aggregate before mutation admission", async () => {
    const runtime = servicesWithTasks([]);
    const gateway = { execute: vi.fn() };
    const operations = createApplicationOperations(runtime.services, {
      mutationGateway: gateway as never,
    });
    const tasks = Array.from({ length: 10_000 }, (_, taskIndex) => ({
      title: `Task ${taskIndex}`,
      description: null,
      status: "pending" as const,
      priority: null,
      dueDate: null,
      dueTime: false,
      projectName: null,
      tagNames: Array.from({ length: 54 }, (_, tagIndex) => `tag-${taskIndex}-${tagIndex}`),
      recurrence: null,
    }));

    await expect(
      operations.tasks.import({ tasks }, { idempotencyKey: generateOperationIdentity() }),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      committed: false,
      retryable: false,
    });
    expect(gateway.execute).not.toHaveBeenCalled();
    expect(runtime.storage.listOperationReceipts()).toEqual([]);
  });

  it("rejects a legal 4,000-task completion whose exact keyed undo exceeds 32 MiB", async () => {
    const tasks = Array.from({ length: 4_000 }, (_, index) => ({
      ...maximalTask(index),
      parentId: index === 0 ? null : "task-0000",
    }));
    const runtime = servicesWithTasks(tasks);
    const operations = createApplicationOperations(runtime.services);

    await expect(
      operations.tasks.complete(tasks[0]!.id, {
        idempotencyKey: generateOperationIdentity(),
      }),
    ).rejects.toMatchObject({
      code: "IDEMPOTENCY_CAPACITY_EXCEEDED",
      committed: false,
      retryable: false,
    });
    expect(runtime.taskService.complete).not.toHaveBeenCalled();
    expect(runtime.storage.listOperationReceipts()).toEqual([]);
  });

  it("clears the admitted receipt when the in-transaction exact undo check rejects", async () => {
    const root = maximalTask(0);
    const eventualUndoResult = Array.from({ length: 4_000 }, (_, index) => maximalTask(index));
    const receipt: TaskCompletionReceipt = {
      ...root,
      status: "completed",
      completedAt: root.updatedAt,
      completionDelta: {
        changedTasks: [
          {
            id: root.id,
            before: {
              status: root.status,
              completedAt: root.completedAt,
              updatedAt: root.updatedAt,
            },
            after: {
              status: "completed",
              completedAt: root.updatedAt,
              updatedAt: root.updatedAt,
            },
          },
        ],
        createdOccurrences: [],
        reminderOccurrences: [],
      },
    };
    const taskService = {
      // Simulate state growth between conservative preflight and the exact
      // validator that TaskService invokes under its completion transaction.
      list: vi.fn(async () => [root]),
      complete: vi.fn(async (_id, _options, validate) => {
        validate?.(receipt, eventualUndoResult);
        return receipt;
      }),
    };
    const storage = createReceiptStorage();
    const operations = createApplicationOperations({ taskService, storage } as never);

    await expect(
      operations.tasks.complete(root.id, { idempotencyKey: generateOperationIdentity() }),
    ).rejects.toMatchObject({
      code: "IDEMPOTENCY_CAPACITY_EXCEEDED",
      committed: false,
      retryable: false,
    });
    expect(taskService.complete).toHaveBeenCalledOnce();
    expect(storage.listOperationReceipts()).toEqual([]);
  });

  it("does not charge completed descendant bodies to a no-op completion undo", async () => {
    const tasks = Array.from({ length: 4_000 }, (_, index) => ({
      ...maximalTask(index),
      status: "completed" as const,
      completedAt: "2026-07-14T12:00:00.000Z",
      parentId: index === 0 ? null : "task-0000",
    }));
    const receipt: TaskCompletionReceipt = {
      ...tasks[0]!,
      completionDelta: { changedTasks: [], createdOccurrences: [], reminderOccurrences: [] },
    };
    const taskService = {
      list: vi.fn(async () => tasks),
      complete: vi.fn(async (_id, _options, validate) => {
        validate?.(receipt, []);
        return receipt;
      }),
    };
    const storage = createReceiptStorage();
    const operations = createApplicationOperations({ taskService, storage } as never);

    await expect(
      operations.tasks.complete(tasks[0]!.id, {
        idempotencyKey: generateOperationIdentity(),
      }),
    ).resolves.toEqual(receipt);
    expect(taskService.complete).toHaveBeenCalledOnce();
    expect(storage.listOperationReceipts()[0]).toMatchObject({ state: "committed" });
  });

  it("rejects a 15,001-task descendant cascade before domain dispatch", async () => {
    const tasks = Array.from({ length: 15_001 }, (_, index) => ({
      ...maximalTask(index),
      title: `Task ${index}`,
      description: null,
      recurrence: null,
      parentId: index === 0 ? null : `task-${String(index - 1).padStart(4, "0")}`,
      tags: [],
    }));
    const taskService = {
      list: vi.fn(async () => tasks),
      completeMany: vi.fn(),
    };
    const storage = createReceiptStorage();
    const operations = createApplicationOperations({ taskService, storage } as never);

    await expect(
      operations.tasks.bulkComplete(
        { ids: [tasks[0]!.id] },
        { idempotencyKey: generateOperationIdentity() },
      ),
    ).rejects.toMatchObject({
      code: "IDEMPOTENCY_CAPACITY_EXCEEDED",
      committed: false,
      retryable: false,
    });
    expect(taskService.completeMany).not.toHaveBeenCalled();
    expect(storage.listOperationReceipts()).toEqual([]);
  });

  it("admits and keys the exact 15,000-task completion boundary", async () => {
    const base = { ...maximalTask(0), title: "Cascade", description: null };
    const tasks = Array.from({ length: 15_000 }, (_, index) => ({
      ...base,
      id: `accepted-cascade-${index}`,
      parentId: index === 0 ? null : `accepted-cascade-${index - 1}`,
      sortOrder: index,
    }));
    const runtime = servicesWithTasks(tasks);
    const operations = createApplicationOperations(runtime.services);

    const result = await operations.tasks.complete(tasks[0]!.id, {
      idempotencyKey: generateOperationIdentity(),
    });

    expect(result.completionDelta.changedTasks).toHaveLength(15_000);
    expect(runtime.taskService.complete).toHaveBeenCalledOnce();
    expect(runtime.storage.listOperationReceipts()[0]).toMatchObject({ state: "committed" });
  }, 30_000);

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
  }, 15_000);

  it("round-trips the supported 15,000-row completion and delete cascades through application validation", async () => {
    const base = { ...maximalTask(0), title: "Cascade", description: null };
    const tasks = Array.from({ length: 15_000 }, (_, index) => ({
      ...base,
      id: `cascade-${index}`,
      sortOrder: index,
    }));
    const runtime = servicesWithTasks(tasks);
    const operations = createApplicationOperations(runtime.services);
    const completionDelta: TaskCompletionDelta = {
      changedTasks: tasks.map((task) => ({
        id: task.id,
        before: {
          status: task.status,
          completedAt: task.completedAt,
          updatedAt: task.updatedAt,
        },
        after: {
          status: "completed",
          completedAt: task.updatedAt,
          updatedAt: task.updatedAt,
        },
      })),
      createdOccurrences: [],
      reminderOccurrences: [],
    };
    const deleteDelta = deleteDeltaForTasks(tasks);

    await expect(operations.tasks.undoCompletion({ delta: completionDelta })).resolves.toHaveLength(
      15_000,
    );
    await expect(operations.tasks.undoDelete({ delta: deleteDelta })).resolves.toHaveLength(15_000);
    expect(runtime.taskService.undoCompletion).toHaveBeenCalledWith(
      completionDelta,
      expect.any(Function),
    );
    expect(runtime.taskService.undoDelete).toHaveBeenCalledWith(deleteDelta);
  }, 30_000);

  it("accepts the supported 15,000-entry update delta boundary", async () => {
    const before = {
      ...maximalTask(0),
      id: "update-boundary",
      title: "u",
      description: null,
      projectId: null,
      remindAt: null,
      deadline: null,
      sectionId: null,
      tags: [],
    };
    const tasks = Array.from({ length: 15_000 }, (_, index) => ({
      ...before,
      id: `u${index}`,
      sortOrder: index,
    }));
    const delta: TaskUpdateDelta = {
      changedTasks: tasks.map((task) => ({
        id: task.id,
        before: task,
        after: { ...task, updatedAt: "2026-07-13T12:00:00.001Z" },
      })),
      reminderOccurrences: [],
    };
    const runtime = servicesWithTasks(tasks);
    const operations = createApplicationOperations(runtime.services);

    await expect(operations.tasks.undoUpdate({ delta })).resolves.toHaveLength(15_000);
    expect(runtime.taskService.undoUpdate).toHaveBeenCalledWith(delta);
  }, 30_000);

  it.each([
    ["tags", TASK_DELETE_SIDECAR_MAX_COUNT, { id: "g", name: "g", color: "#000" }],
    ["taskTags", TASK_DELETE_TASK_TAG_MAX_COUNT, { taskId: "task-0001", tagId: "g" }],
    [
      "comments",
      TASK_DELETE_SIDECAR_MAX_COUNT,
      {
        id: "c",
        taskId: "task-0001",
        content: "c",
        createdAt: "legacy-created",
        updatedAt: "legacy-updated",
      },
    ],
    [
      "activity",
      TASK_DELETE_SIDECAR_MAX_COUNT,
      {
        id: "a",
        taskId: "task-0001",
        action: "created",
        field: null,
        oldValue: null,
        newValue: null,
        createdAt: "legacy-created",
      },
    ],
    [
      "relations",
      TASK_DELETE_SIDECAR_MAX_COUNT,
      { taskId: "task-0001", relatedTaskId: "task-0001", type: "blocks" },
    ],
    [
      "reminderOccurrences",
      TASK_DELETE_SIDECAR_MAX_COUNT,
      {
        before: {
          id: "task-0001@2026-07-13T12:00:00.000Z",
          taskId: "task-0001",
          scheduledAt: "2026-07-13T12:00:00.000Z",
          status: "pending",
          claimOwner: null,
          claimExpiresAt: null,
          attempts: 0,
          nextAttemptAt: "2026-07-13T12:00:00.000Z",
          deliveredAt: null,
          deliveredChannel: null,
          lastError: null,
          createdAt: "2026-07-13T12:00:00.000Z",
          updatedAt: "2026-07-13T12:00:00.000Z",
        },
        after: {
          id: "task-0001@2026-07-13T12:00:00.000Z",
          taskId: "task-0001",
          scheduledAt: "2026-07-13T12:00:00.000Z",
          status: "cancelled",
          claimOwner: null,
          claimExpiresAt: null,
          attempts: 0,
          nextAttemptAt: "2026-07-13T12:00:00.000Z",
          deliveredAt: null,
          deliveredChannel: null,
          lastError: null,
          createdAt: "2026-07-13T12:00:00.000Z",
          updatedAt: "2026-07-13T12:01:00.000Z",
        },
      },
    ],
  ] as const)(
    "rejects an over-limit %s delete sidecar before dispatch",
    async (field, maximum, row) => {
      const task = maximalTask(1);
      const delta = deleteDeltaForTasks([task]);
      Object.assign(delta, { [field]: Array(maximum + 1).fill(row) });
      const receipt = { tasks: [task], deleteDelta: delta };
      const runtime = servicesWithTasks([task]);
      runtime.taskService.previewDelete.mockResolvedValue(receipt);
      const operations = createApplicationOperations(runtime.services);

      await expect(
        operations.tasks.delete(task.id, { idempotencyKey: generateOperationIdentity() }),
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        committed: false,
        retryable: false,
      });
      expect(runtime.taskService.delete).not.toHaveBeenCalled();
      expect(runtime.storage.listOperationReceipts()).toEqual([]);
    },
  );

  it("round-trips a delete receipt with more than 100,000 supported tag joins", async () => {
    const base = {
      ...maximalTask(0),
      title: "t",
      description: null,
      projectId: null,
      remindAt: null,
      deadline: null,
      sectionId: null,
    };
    const tags = Array.from({ length: 100 }, (_, index) => ({
      id: `g${index}`,
      name: `g${index}`,
      color: "#000",
    }));
    const tasks = Array.from({ length: 1_001 }, (_, index) => ({
      ...base,
      id: `t${index}`,
      tags,
      sortOrder: index,
    }));
    const deleteDelta = deleteDeltaForTasks(tasks);
    deleteDelta.tags = tags;
    deleteDelta.taskTags = tasks.flatMap((task) =>
      tags.map((tag) => ({ taskId: task.id, tagId: tag.id })),
    );
    const receipt = { tasks, deleteDelta };
    const runtime = servicesWithTasks(tasks);
    runtime.taskService.previewDelete.mockResolvedValue(receipt);
    runtime.taskService.deleteMany.mockImplementation(async (_ids, validate) => {
      validate?.(receipt);
      return receipt;
    });
    runtime.taskService.previewUndoDelete.mockResolvedValue(tasks);
    runtime.taskService.undoDelete.mockResolvedValue(tasks);
    const operations = createApplicationOperations(runtime.services);

    expect(deleteDelta.taskTags.length).toBeGreaterThan(100_000);
    expect(bytes({ results: tasks, deleteDelta })).toBeLessThan(OPERATION_RECEIPT_MAX_RESULT_BYTES);
    const deleted = await operations.tasks.bulkDelete(
      { ids: [tasks[0]!.id] },
      { idempotencyKey: generateOperationIdentity() },
    );
    const restored = await operations.tasks.undoDelete(
      { delta: deleted.deleteDelta },
      { idempotencyKey: generateOperationIdentity() },
    );

    expect(deleted.deleteDelta.taskTags).toHaveLength(100_100);
    expect(restored).toEqual(tasks);
    expect(runtime.taskService.deleteMany).toHaveBeenCalledOnce();
    expect(runtime.taskService.undoDelete).toHaveBeenCalledOnce();
  }, 30_000);

  it("sizes update undo from the exact deduplicated before-task result", async () => {
    const beforeTasks = Array.from({ length: 500 }, (_, index) => ({
      ...maximalTask(index),
      description: "b".repeat(10_000),
    }));
    const delta: TaskUpdateDelta = {
      changedTasks: beforeTasks.map((before) => ({
        id: before.id,
        before,
        after: {
          ...before,
          description: "a".repeat(38_000),
          updatedAt: "2026-07-13T12:01:00.000Z",
        },
      })),
      reminderOccurrences: [],
    };
    const runtime = servicesWithTasks(beforeTasks);
    const operations = createApplicationOperations(runtime.services);
    const receiptBytes = bytes({ delta });

    expect(receiptBytes).toBeGreaterThan(23 * 1024 * 1024);
    expect(receiptBytes).toBeLessThan(25 * 1024 * 1024);
    await expect(
      operations.tasks.undoUpdate({ delta }, { idempotencyKey: generateOperationIdentity() }),
    ).resolves.toEqual(beforeTasks);
    expect(runtime.taskService.previewUndoUpdate).toHaveBeenCalledWith(delta);
    expect(runtime.taskService.undoUpdate).toHaveBeenCalledWith(delta);
    expect(runtime.storage.listOperationReceipts()[0]).toMatchObject({ state: "committed" });
  }, 30_000);

  it("rejects update undo when its exact before-task result exceeds replay capacity", async () => {
    const before = {
      ...maximalTask(1),
      description: "b".repeat(OPERATION_RECEIPT_MAX_RESULT_BYTES),
    };
    const delta: TaskUpdateDelta = {
      changedTasks: [
        {
          id: before.id,
          before,
          after: { ...before, updatedAt: "2026-07-13T12:01:00.000Z" },
        },
      ],
      reminderOccurrences: [],
    };
    const runtime = servicesWithTasks([before]);
    const operations = createApplicationOperations(runtime.services);

    await expect(
      operations.tasks.undoUpdate({ delta }, { idempotencyKey: generateOperationIdentity() }),
    ).rejects.toMatchObject({
      code: "IDEMPOTENCY_CAPACITY_EXCEEDED",
      committed: false,
      retryable: false,
    });
    expect(runtime.taskService.undoUpdate).not.toHaveBeenCalled();
    expect(runtime.storage.listOperationReceipts()).toEqual([]);
  }, 30_000);

  it("accepts completion undo state produced from an arbitrary restored updatedAt string", async () => {
    const task = { ...maximalTask(1), updatedAt: "legacy-updated-at" };
    const delta: TaskCompletionDelta = {
      changedTasks: [
        {
          id: task.id,
          before: {
            status: task.status,
            completedAt: task.completedAt,
            updatedAt: task.updatedAt,
          },
          after: {
            status: "completed",
            completedAt: "2026-07-13T12:01:00.000Z",
            updatedAt: "2026-07-13T12:01:00.000Z",
          },
        },
      ],
      createdOccurrences: [],
      reminderOccurrences: [],
    };
    const runtime = servicesWithTasks([task]);

    await expect(
      createApplicationOperations(runtime.services).tasks.undoCompletion({ delta }),
    ).resolves.toEqual([task]);
    expect(runtime.taskService.undoCompletion).toHaveBeenCalledWith(delta, expect.any(Function));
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

  it("durably replays the exact update reminder delta without redispatch", async () => {
    const beforeTask = { ...maximalTask(1), title: "Before update", description: null };
    const afterTask = {
      ...beforeTask,
      title: "After update",
      updatedAt: "2026-07-13T12:01:00.000Z",
    };
    const reminder = {
      id: `${beforeTask.id}@2026-07-13T12:00:00.000Z`,
      taskId: beforeTask.id,
      scheduledAt: "2026-07-13T12:00:00.000Z",
      status: "claimed" as const,
      claimOwner: "durable-owner",
      claimExpiresAt: "2026-07-13T12:02:00.000Z",
      attempts: 4,
      nextAttemptAt: "2026-07-13T12:00:00.000Z",
      deliveredAt: null,
      deliveredChannel: null,
      lastError: "preserved retry",
      createdAt: "2026-07-13T11:00:00.000Z",
      updatedAt: "2026-07-13T11:59:00.000Z",
    };
    const receipt: TaskUpdateReceipt = {
      ...afterTask,
      updateDelta: {
        changedTasks: [{ id: beforeTask.id, before: beforeTask, after: afterTask }],
        reminderOccurrences: [{ before: reminder, after: reminder }],
      },
    };
    const taskService = {
      list: vi.fn(async () => [beforeTask]),
      update: vi.fn(async (_id, _changes, validate) => {
        validate?.(receipt);
        return receipt;
      }),
    };
    const storage = Object.assign(createReceiptStorage(), {
      listReminderOccurrencesByTaskIds: vi.fn(() => [reminder]),
    });
    const operations = createApplicationOperations({ taskService, storage } as never);
    const identity = generateOperationIdentity();

    const first = await operations.tasks.update(
      beforeTask.id,
      { title: afterTask.title },
      { idempotencyKey: identity },
    );
    const replay = await operations.tasks.update(
      beforeTask.id,
      { title: afterTask.title },
      { idempotencyKey: identity },
    );

    expect(first).toEqual(receipt);
    expect(replay).toEqual(receipt);
    expect(replay.updateDelta.reminderOccurrences).toEqual([{ before: reminder, after: reminder }]);
    expect(taskService.update).toHaveBeenCalledOnce();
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
