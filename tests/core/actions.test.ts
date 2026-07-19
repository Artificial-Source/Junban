import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createBulkCompleteAction,
  createBulkDeleteAction,
  createBulkUpdateAction,
  createCompleteAction,
  createDeleteAction,
  createUpdateAction,
} from "../../src/core/actions.js";
import type {
  TaskCompletionDelta,
  TaskCompletionReceipt,
  TaskDeleteDelta,
  TaskDeleteReceipt,
  TaskUpdateDelta,
  TaskUpdateReceipt,
} from "../../src/core/tasks.js";
import type { Task } from "../../src/core/types.js";
import { parseOperationIdentity } from "../../src/utils/ids.js";

function task(id: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    title: id,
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
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const completed = (value: Task): Task => ({
  ...value,
  status: "completed",
  completedAt: "2026-01-02T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
});

function completionDelta(values: Task[]): TaskCompletionDelta {
  return {
    changedTasks: values.map((value) => ({
      id: value.id,
      before: {
        status: value.status,
        completedAt: value.completedAt,
        updatedAt: value.updatedAt,
      },
      after: {
        status: completed(value).status,
        completedAt: completed(value).completedAt,
        updatedAt: completed(value).updatedAt,
      },
    })),
    createdOccurrences: [],
    reminderOccurrences: [],
  };
}

function completionReceipt(value: Task, delta: TaskCompletionDelta): TaskCompletionReceipt {
  return { ...completed(value), completionDelta: delta };
}

function updateDelta(before: Task, after: Task): TaskUpdateDelta {
  return { changedTasks: [{ id: before.id, before, after }], reminderOccurrences: [] };
}

function updateReceipt(before: Task, after: Task): TaskUpdateReceipt {
  return { ...after, updateDelta: updateDelta(before, after) };
}

function deleteDelta(tasks: Task[], relations: TaskDeleteDelta["relations"] = []): TaskDeleteDelta {
  return {
    taskRows: tasks.map(({ tags: _tags, children: _children, ...row }) => ({
      ...row,
      recurrenceSourceId: row.recurrenceSourceId ?? null,
      creationIdentity: null,
      creationFingerprint: null,
    })),
    tags: [...new Map(tasks.flatMap((value) => value.tags).map((tag) => [tag.id, tag])).values()],
    taskTags: tasks.flatMap((value) =>
      value.tags.map((tag) => ({ taskId: value.id, tagId: tag.id })),
    ),
    comments: [],
    activity: [],
    relations,
    reminderOccurrences: [],
  };
}

function occurrence(sourceId: string, value: Task) {
  const delta = deleteDelta([value]);
  return {
    id: value.id,
    sourceId,
    snapshot: {
      task: delta.taskRows[0],
      tags: delta.tags,
      taskTags: delta.taskTags,
      comments: [],
      activity: [],
      relations: [],
      reminderOccurrences: [],
    },
  };
}

function api() {
  return {
    completeTask: vi.fn(),
    deleteTask: vi.fn(),
    updateTask: vi.fn(),
    restoreTask: vi.fn().mockResolvedValue(undefined),
    addTaskRelation: vi.fn().mockResolvedValue(undefined),
    completeManyTasks: vi.fn(),
    undoTaskCompletion: vi.fn().mockResolvedValue(undefined),
    undoTaskUpdate: vi.fn().mockResolvedValue(undefined),
    undoTaskDelete: vi.fn().mockResolvedValue(undefined),
    deleteManyTasks: vi.fn(),
    updateManyTasks: vi.fn(),
    refreshTasks: vi.fn().mockResolvedValue(undefined),
  };
}

describe("receipt-owned task actions", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("uses the exact completion transaction delta, including generated occurrences", async () => {
    const root = task("root");
    const child = task("child", { parentId: root.id });
    const delta = completionDelta([root, child]);
    delta.createdOccurrences.push(
      occurrence(child.id, task("next-child", { recurrenceSourceId: child.id })),
    );
    const service = api();
    service.completeTask.mockResolvedValue(completionReceipt(root, delta));
    const action = createCompleteAction(service, root);

    await action.execute();
    await action.undo();

    expect(service.undoTaskCompletion).toHaveBeenCalledWith(
      delta,
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(
      parseOperationIdentity(service.undoTaskCompletion.mock.calls[0][1].idempotencyKey),
    ).not.toBeNull();
  });

  it("retains the exact completion-undo identity across an uncertain retry", async () => {
    const root = task("root");
    const delta = completionDelta([root]);
    const service = api();
    service.completeTask.mockResolvedValue(completionReceipt(root, delta));
    service.undoTaskCompletion
      .mockRejectedValueOnce(new Error("lost undo response"))
      .mockResolvedValueOnce(undefined);
    const action = createCompleteAction(service, root);

    await action.execute();
    await expect(action.undo()).rejects.toThrow("lost undo response");
    await action.undo();

    expect(service.undoTaskCompletion).toHaveBeenCalledTimes(2);
    expect(service.undoTaskCompletion.mock.calls[0][0]).toBe(delta);
    expect(service.undoTaskCompletion.mock.calls[1][0]).toBe(delta);
    expect(service.undoTaskCompletion.mock.calls[1][1].idempotencyKey).toBe(
      service.undoTaskCompletion.mock.calls[0][1].idempotencyKey,
    );
  });

  it("releases an exact completion delta when history discards the action", async () => {
    const root = task("root");
    const delta = completionDelta([root]);
    const service = api();
    service.completeTask.mockResolvedValue(completionReceipt(root, delta));
    const action = createCompleteAction(service, root);

    await action.execute();
    action.discard?.();

    await expect(action.undo()).rejects.toThrow("no committed transaction receipt");
    expect(service.undoTaskCompletion).not.toHaveBeenCalled();
  });

  it("deduplicates overlapping bulk roots by trusting one shared receipt", async () => {
    const root = task("root");
    const child = task("child", { parentId: root.id });
    const delta = completionDelta([root, child]);
    const service = api();
    service.completeManyTasks.mockResolvedValue({
      results: [completed(root), completed(child)],
      completionDelta: delta,
    });
    const action = createBulkCompleteAction(service, [root, child]);

    await action.execute();
    await action.undo();

    expect(service.undoTaskCompletion).toHaveBeenCalledOnce();
    expect(service.undoTaskCompletion.mock.calls[0][0]).toEqual(delta);
  });

  it("restores only tasks and relations owned by the delete receipt", async () => {
    const root = task("root");
    const child = task("child", { parentId: root.id });
    const receipt: TaskDeleteReceipt = {
      tasks: [root, child],
      deleteDelta: deleteDelta(
        [root, child],
        [{ taskId: child.id, relatedTaskId: "outside", type: "blocks" }],
      ),
    };
    const service = api();
    service.deleteTask.mockResolvedValue(receipt);
    const action = createDeleteAction(service, root);

    await action.execute();
    await action.undo();

    expect(service.undoTaskDelete).toHaveBeenCalledWith(
      receipt.deleteDelta,
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(service.restoreTask).not.toHaveBeenCalled();
    expect(service.addTaskRelation).not.toHaveBeenCalled();
  });

  it("resumes partial task restoration without repeating successful leaves", async () => {
    const first = task("first");
    const second = task("second");
    const service = api();
    const delta = deleteDelta([first, second]);
    service.deleteManyTasks.mockResolvedValue({ results: [first, second], deleteDelta: delta });
    service.undoTaskDelete
      .mockRejectedValueOnce(new Error("lost response"))
      .mockResolvedValueOnce(undefined);
    const action = createBulkDeleteAction(service, [first, second]);

    await action.execute();
    await expect(action.undo()).rejects.toThrow("lost response");
    await action.undo();

    expect(service.undoTaskDelete).toHaveBeenCalledTimes(2);
    expect(service.undoTaskDelete.mock.calls[0][0]).toBe(delta);
    expect(service.undoTaskDelete.mock.calls[0][1].idempotencyKey).toBe(
      service.undoTaskDelete.mock.calls[1][1].idempotencyKey,
    );
  });

  it("resumes partial relation restoration with stable leaf identities", async () => {
    const deleted = task("deleted");
    const receipt: TaskDeleteReceipt = {
      tasks: [deleted],
      deleteDelta: deleteDelta(
        [deleted],
        [
          { taskId: deleted.id, relatedTaskId: "one", type: "blocks" },
          { taskId: "two", relatedTaskId: deleted.id, type: "blocks" },
        ],
      ),
    };
    const service = api();
    service.deleteTask.mockResolvedValue(receipt);
    service.undoTaskDelete
      .mockRejectedValueOnce(new Error("lost relation response"))
      .mockResolvedValueOnce(undefined);
    const action = createDeleteAction(service, deleted);

    await action.execute();
    await expect(action.undo()).rejects.toThrow("lost relation response");
    await action.undo();

    expect(service.undoTaskDelete).toHaveBeenCalledTimes(2);
    expect(service.undoTaskDelete.mock.calls[0][0]).toBe(receipt.deleteDelta);
    expect(service.undoTaskDelete.mock.calls[0][1].idempotencyKey).toBe(
      service.undoTaskDelete.mock.calls[1][1].idempotencyKey,
    );
  });

  it("treats a concurrent no-op delete receipt as owning nothing", async () => {
    const value = task("already-deleted");
    const service = api();
    const delta = deleteDelta([]);
    service.deleteTask.mockResolvedValue({ tasks: [], deleteDelta: delta });
    const action = createDeleteAction(service, value);

    await action.execute();
    await action.undo();

    expect(service.undoTaskDelete).toHaveBeenCalledWith(
      delta,
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(service.restoreTask).not.toHaveBeenCalled();
    expect(service.addTaskRelation).not.toHaveBeenCalled();
  });

  it("does not manufacture ownership from constructor snapshots or reads", async () => {
    const value = task("task");
    const service = api();
    const completion = createCompleteAction(service, value);
    const deletion = createDeleteAction(service, value);
    const update = createUpdateAction(service, value.id, { priority: null }, { priority: 1 });

    await expect(completion.undo()).rejects.toThrow("no committed transaction receipt");
    await expect(deletion.undo()).rejects.toThrow("no committed transaction receipt");
    await expect(update.undo()).rejects.toThrow("no committed transaction receipt");
    expect(service.restoreTask).not.toHaveBeenCalled();
  });

  it("uses the exact single-update receipt for undo", async () => {
    const before = task("task");
    const after = { ...before, priority: 1, updatedAt: "2026-01-03T00:00:00.000Z" };
    const delta = updateDelta(before, after);
    const service = api();
    service.updateTask.mockResolvedValue(updateReceipt(before, after));
    const action = createUpdateAction(service, before.id, { priority: null }, { priority: 1 });

    await action.execute();
    await action.undo();

    expect(service.undoTaskUpdate.mock.calls[0][0]).toEqual(delta);
  });

  it("uses the shared bulk-update receipt rather than stale per-task reads", async () => {
    const first = task("first");
    const second = task("second");
    const firstAfter = { ...first, projectId: "p1", updatedAt: "2026-01-03T00:00:00.000Z" };
    const secondAfter = { ...second, projectId: "p1", updatedAt: "2026-01-03T00:00:00.000Z" };
    const delta: TaskUpdateDelta = {
      changedTasks: [
        { id: first.id, before: first, after: firstAfter },
        { id: second.id, before: second, after: secondAfter },
      ],
      reminderOccurrences: [],
    };
    const service = api();
    service.updateManyTasks.mockResolvedValue({
      results: [firstAfter, secondAfter],
      updateDelta: delta,
    });
    const action = createBulkUpdateAction(service, [first, second], { projectId: "p1" });

    await action.execute();
    await action.undo();

    expect(service.undoTaskUpdate).toHaveBeenCalledWith(
      delta,
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });

  it("retains a generated structured identity across uncertain retries", async () => {
    const before = task("task");
    const after = { ...before, priority: 1 };
    const service = api();
    service.updateTask
      .mockRejectedValueOnce(new Error("lost response"))
      .mockResolvedValueOnce(updateReceipt(before, after));
    const action = createUpdateAction(service, before.id, {}, { priority: 1 });

    await expect(action.execute()).rejects.toThrow("lost response");
    await action.execute();

    const firstIdentity = service.updateTask.mock.calls[0][2].idempotencyKey;
    expect(service.updateTask.mock.calls[1][2].idempotencyKey).toBe(firstIdentity);
    expect(parseOperationIdentity(firstIdentity)).not.toBeNull();
  });
});
