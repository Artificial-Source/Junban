import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createCompleteAction,
  createDeleteAction,
  createUpdateAction,
  createBulkCompleteAction,
  createBulkDeleteAction,
  createBulkUpdateAction,
} from "../../src/core/actions.js";
import { makeTask } from "../ui/helpers/mock-api.js";
import { getNextOccurrenceId } from "../../src/utils/ids.js";

function createMockActionAPI() {
  return {
    completeTask: vi.fn().mockResolvedValue(undefined),
    deleteTask: vi.fn().mockResolvedValue(undefined),
    updateTask: vi.fn().mockResolvedValue(undefined),
    createTask: vi.fn().mockResolvedValue(undefined),
    restoreTask: vi.fn().mockResolvedValue(undefined),
    listTasks: vi.fn().mockResolvedValue([]),
    undoTaskCompletion: vi.fn().mockResolvedValue([]),
    listTaskRelations: vi.fn().mockResolvedValue([]),
    addTaskRelation: vi.fn().mockResolvedValue(undefined),
    completeManyTasks: vi.fn().mockResolvedValue(undefined),
    deleteManyTasks: vi.fn().mockResolvedValue(undefined),
    updateManyTasks: vi.fn().mockResolvedValue([]),
    refreshTasks: vi.fn().mockResolvedValue(undefined),
  };
}

describe("createCompleteAction", () => {
  let api: ReturnType<typeof createMockActionAPI>;

  beforeEach(() => {
    api = createMockActionAPI();
  });

  it("execute calls completeTask", async () => {
    const task = makeTask({ id: "t1", title: "Buy milk" }) as any;
    const action = createCompleteAction(api, task);
    await action.execute();
    expect(api.completeTask).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });

  it("undo restores pending status, clears completedAt, and refreshes", async () => {
    const task = makeTask({ id: "t1" }) as any;
    const action = createCompleteAction(api, task);
    await action.undo();
    expect(api.undoTaskCompletion).toHaveBeenCalledWith(
      ["t1"],
      [],
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(api.refreshTasks).toHaveBeenCalled();
  });

  it("has a descriptive description", () => {
    const task = makeTask({ title: "Buy milk" }) as any;
    const action = createCompleteAction(api, task);
    expect(action.description).toBe('Complete "Buy milk"');
  });
});

describe("createDeleteAction", () => {
  let api: ReturnType<typeof createMockActionAPI>;

  beforeEach(() => {
    api = createMockActionAPI();
  });

  it("execute calls deleteTask", async () => {
    const task = makeTask({ id: "t2" }) as any;
    const action = createDeleteAction(api, task);
    await action.execute();
    expect(api.deleteTask).toHaveBeenCalledWith(
      "t2",
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });

  it("undo restores the original task snapshot", async () => {
    const task = makeTask({
      id: "t2",
      title: "Deleted task",
      priority: 2,
      dueDate: "2026-03-01T00:00:00.000Z",
      parentId: "parent1",
      remindAt: "2026-03-01T09:00:00.000Z",
      estimatedMinutes: 30,
      actualMinutes: 15,
      deadline: "2026-03-05T00:00:00.000Z",
      isSomeday: true,
      sectionId: "sec1",
      tags: [{ id: "tag1", name: "work", color: "#f00" }],
    }) as any;
    const action = createDeleteAction(api, task);
    await action.undo();
    expect(api.restoreTask).toHaveBeenCalledWith(
      task,
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(api.refreshTasks).toHaveBeenCalled();
  });

  it("captures and restores descendants removed by a parent cascade", async () => {
    const parent = makeTask({ id: "parent" }) as any;
    const child = makeTask({ id: "child", parentId: "parent" }) as any;
    api.listTasks.mockResolvedValue([parent, child]);
    const action = createDeleteAction(api, parent);

    await action.execute();
    await action.undo();

    expect(api.restoreTask).toHaveBeenNthCalledWith(1, parent, expect.any(Object));
    expect(api.restoreTask).toHaveBeenNthCalledWith(2, child, expect.any(Object));
  });

  it("captures and restores relations for the deleted task", async () => {
    const task = makeTask({ id: "t2", title: "Deleted task" }) as any;
    api.listTaskRelations.mockResolvedValue([
      { taskId: "t2", relatedTaskId: "t3", type: "blocks" },
      { taskId: "t4", relatedTaskId: "t2", type: "blocks" },
      { taskId: "t5", relatedTaskId: "t6", type: "blocks" },
    ]);
    const action = createDeleteAction(api, task);

    await action.execute();
    await action.undo();

    expect(api.listTaskRelations).toHaveBeenCalled();
    expect(api.addTaskRelation).toHaveBeenCalledTimes(2);
    expect(api.addTaskRelation).toHaveBeenCalledWith(
      "t2",
      "t3",
      "blocks",
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(api.addTaskRelation).toHaveBeenCalledWith(
      "t4",
      "t2",
      "blocks",
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });
});

describe("createUpdateAction", () => {
  let api: ReturnType<typeof createMockActionAPI>;

  beforeEach(() => {
    api = createMockActionAPI();
  });

  it("execute applies new fields", async () => {
    const action = createUpdateAction(api, "t3", { priority: 1 }, { priority: 3 });
    await action.execute();
    expect(api.updateTask).toHaveBeenCalledWith(
      "t3",
      { priority: 3 },
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });

  it("undo restores old fields", async () => {
    const action = createUpdateAction(api, "t3", { priority: 1 }, { priority: 3 });
    await action.undo();
    expect(api.updateTask).toHaveBeenCalledWith(
      "t3",
      { priority: 1 },
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });
});

describe("createBulkCompleteAction", () => {
  let api: ReturnType<typeof createMockActionAPI>;

  beforeEach(() => {
    api = createMockActionAPI();
  });

  it("execute calls completeManyTasks with all ids", async () => {
    const tasks = [makeTask({ id: "t1" }), makeTask({ id: "t2" })] as any[];
    const action = createBulkCompleteAction(api, tasks);
    await action.execute();
    expect(api.completeManyTasks).toHaveBeenCalledWith(
      ["t1", "t2"],
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });

  it("undo restores each task to pending and clears completedAt", async () => {
    const tasks = [makeTask({ id: "t1" }), makeTask({ id: "t2" })] as any[];
    const action = createBulkCompleteAction(api, tasks);
    await action.undo();
    expect(api.undoTaskCompletion).toHaveBeenCalledWith(
      ["t1", "t2"],
      [],
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(api.refreshTasks).toHaveBeenCalled();
  });
});

describe("createBulkDeleteAction", () => {
  let api: ReturnType<typeof createMockActionAPI>;

  beforeEach(() => {
    api = createMockActionAPI();
  });

  it("execute calls deleteManyTasks", async () => {
    const tasks = [makeTask({ id: "t1" }), makeTask({ id: "t2" })] as any[];
    const action = createBulkDeleteAction(api, tasks);
    await action.execute();
    expect(api.deleteManyTasks).toHaveBeenCalledWith(
      ["t1", "t2"],
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });

  it("undo restores all tasks", async () => {
    const tasks = [
      makeTask({ id: "t1", title: "Task A" }),
      makeTask({ id: "t2", title: "Task B" }),
    ] as any[];
    const action = createBulkDeleteAction(api, tasks);
    await action.undo();
    expect(api.restoreTask).toHaveBeenCalledTimes(2);
    expect(api.restoreTask).toHaveBeenNthCalledWith(
      1,
      tasks[0],
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(api.restoreTask).toHaveBeenNthCalledWith(
      2,
      tasks[1],
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(api.refreshTasks).toHaveBeenCalled();
  });

  it("restores relations touching deleted tasks", async () => {
    const tasks = [makeTask({ id: "t1" }), makeTask({ id: "t2" })] as any[];
    api.listTaskRelations.mockResolvedValue([
      { taskId: "t1", relatedTaskId: "t3", type: "blocks" },
      { taskId: "t4", relatedTaskId: "t2", type: "blocks" },
      { taskId: "t5", relatedTaskId: "t6", type: "blocks" },
    ]);
    const action = createBulkDeleteAction(api, tasks);

    await action.execute();
    await action.undo();

    expect(api.addTaskRelation).toHaveBeenCalledTimes(2);
    expect(api.addTaskRelation).toHaveBeenCalledWith(
      "t1",
      "t3",
      "blocks",
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(api.addTaskRelation).toHaveBeenCalledWith(
      "t4",
      "t2",
      "blocks",
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });
});

describe("createBulkUpdateAction", () => {
  let api: ReturnType<typeof createMockActionAPI>;

  beforeEach(() => {
    api = createMockActionAPI();
  });

  it("execute calls updateManyTasks", async () => {
    const tasks = [makeTask({ id: "t1" }), makeTask({ id: "t2" })] as any[];
    const action = createBulkUpdateAction(api, tasks, { priority: 1 });
    await action.execute();
    expect(api.updateManyTasks).toHaveBeenCalledWith(
      ["t1", "t2"],
      { priority: 1 },
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });

  it("undo restores each task's original fields", async () => {
    const tasks = [
      makeTask({ id: "t1", priority: 2, title: "A" }),
      makeTask({ id: "t2", priority: 3, title: "B" }),
    ] as any[];
    const action = createBulkUpdateAction(api, tasks, { priority: 1 });
    await action.undo();
    expect(api.updateTask).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({ priority: 2, title: "A" }),
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(api.updateTask).toHaveBeenCalledWith(
      "t2",
      expect.objectContaining({ priority: 3, title: "B" }),
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(api.refreshTasks).toHaveBeenCalled();
  });
});

describe("retryable action correctness", () => {
  it("completion undo restores only pending descendants changed by this execution", async () => {
    const api = createMockActionAPI();
    const root = makeTask({
      id: "root",
      status: "pending",
      recurrence: "FREQ=DAILY",
      dueDate: "2026-07-14",
    }) as any;
    const pendingChild = makeTask({
      id: "pending-child",
      parentId: "root",
      status: "pending",
      recurrence: "FREQ=DAILY",
      dueDate: "2026-07-14",
    }) as any;
    const completedChild = makeTask({
      id: "completed-child",
      parentId: "root",
      status: "completed",
    }) as any;
    const existingOccurrence = makeTask({
      id: "existing-next",
      recurrenceSourceId: "root",
      dueDate: "2026-07-15",
    }) as any;
    api.listTasks.mockResolvedValue([root, pendingChild, completedChild, existingOccurrence]);

    const action = createCompleteAction(api, root);
    await action.execute();
    await action.undo();

    expect(api.undoTaskCompletion).toHaveBeenCalledWith(
      ["root", "pending-child"],
      [{ sourceId: "pending-child", id: getNextOccurrenceId("pending-child") }],
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });

  it("deduplicates overlapping roots in bulk completion undo", async () => {
    const api = createMockActionAPI();
    const root = makeTask({ id: "root" }) as any;
    const child = makeTask({ id: "child", parentId: "root" }) as any;
    api.listTasks.mockResolvedValue([root, child]);

    const action = createBulkCompleteAction(api, [root, child]);
    await action.execute();
    await action.undo();

    expect(api.undoTaskCompletion).toHaveBeenCalledWith(["root", "child"], [], expect.any(Object));
  });

  it("retains a mutation identity across an uncertain retry", async () => {
    const api = createMockActionAPI();
    api.updateTask
      .mockRejectedValueOnce(new Error("connection lost"))
      .mockResolvedValueOnce(undefined);
    const action = createUpdateAction(api, "task", { priority: 1 }, { priority: 2 });

    await expect(action.execute()).rejects.toThrow("connection lost");
    await action.execute();

    expect(api.updateTask.mock.calls[0][2].idempotencyKey).toBe(
      api.updateTask.mock.calls[1][2].idempotencyKey,
    );
  });

  it("resumes bulk delete undo at the first unfinished task", async () => {
    const api = createMockActionAPI();
    const first = makeTask({ id: "first" }) as any;
    const second = makeTask({ id: "second" }) as any;
    api.restoreTask
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("lost response"))
      .mockResolvedValueOnce(undefined);
    const action = createBulkDeleteAction(api, [first, second]);

    await expect(action.undo()).rejects.toThrow("lost response");
    await action.undo();

    expect(api.restoreTask.mock.calls.filter(([task]) => task.id === "first")).toHaveLength(1);
    const secondCalls = api.restoreTask.mock.calls.filter(([task]) => task.id === "second");
    expect(secondCalls).toHaveLength(2);
    expect(secondCalls[0][1].idempotencyKey).toBe(secondCalls[1][1].idempotencyKey);
  });

  it("resumes relation restore at the first unfinished relation", async () => {
    const api = createMockActionAPI();
    const task = makeTask({ id: "deleted" }) as any;
    api.listTaskRelations.mockResolvedValue([
      { taskId: "deleted", relatedTaskId: "one", type: "blocks" },
      { taskId: "two", relatedTaskId: "deleted", type: "blocks" },
    ]);
    api.addTaskRelation
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("lost relation response"))
      .mockResolvedValueOnce(undefined);
    const action = createDeleteAction(api, task);
    await action.execute();

    await expect(action.undo()).rejects.toThrow("lost relation response");
    await action.undo();

    expect(api.addTaskRelation.mock.calls.filter(([taskId]) => taskId === "deleted")).toHaveLength(
      1,
    );
    const retried = api.addTaskRelation.mock.calls.filter(([taskId]) => taskId === "two");
    expect(retried).toHaveLength(2);
    expect(retried[0][3].idempotencyKey).toBe(retried[1][3].idempotencyKey);
  });

  it("resumes bulk update undo without repeating successful leaves", async () => {
    const api = createMockActionAPI();
    const first = makeTask({ id: "first", priority: 1 }) as any;
    const second = makeTask({ id: "second", priority: 2 }) as any;
    api.updateTask
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("lost response"))
      .mockResolvedValueOnce(undefined);
    const action = createBulkUpdateAction(api, [first, second], { priority: 4 });

    await expect(action.undo()).rejects.toThrow("lost response");
    await action.undo();

    expect(api.updateTask.mock.calls.filter(([id]) => id === "first")).toHaveLength(1);
    const secondCalls = api.updateTask.mock.calls.filter(([id]) => id === "second");
    expect(secondCalls).toHaveLength(2);
    expect(secondCalls[0][2].idempotencyKey).toBe(secondCalls[1][2].idempotencyKey);
  });
});
