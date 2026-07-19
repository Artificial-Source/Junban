import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { UndoManager, type UndoableAction } from "../../../src/core/undo.js";

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const mockCreateTask = vi.fn();
const mockUpdateTask = vi.fn();
const mockCompleteTask = vi.fn();
const mockDeleteTask = vi.fn();
const mockRestoreTask = vi.fn();
const mockUndoTaskCompletion = vi.fn();
const mockUndoTaskUpdate = vi.fn();
const mockUndoTaskDelete = vi.fn();
const mockRefreshTasks = vi.fn();
const mockUpdateDelta = {
  changedTasks: [{ id: "t1", before: { id: "before" }, after: { id: "after" } }],
};
const mockDeleteDelta = {
  taskRows: [],
  tags: [],
  taskTags: [],
  comments: [],
  activity: [],
  relations: [],
  reminderOccurrences: [],
};
const mockPlaySound = vi.fn();
const mockIndentTask = vi.fn();
const mockOutdentTask = vi.fn();
const mockReorderTasks = vi.fn();
const mockListTaskRelations = vi.fn().mockResolvedValue([]);
const mockAddTaskRelation = vi.fn();

const pendingTask = {
  id: "t1",
  title: "Task 1",
  status: "pending",
  priority: 2,
  dueDate: "2026-03-01T00:00:00.000Z",
  dueTime: false,
  completedAt: null,
  projectId: null,
  recurrence: null,
  recurrenceSourceId: null,
  description: null,
  tags: [{ id: "tag1", name: "work", color: "#f00" }],
  updatedAt: "2026-02-28T09:00:00.000Z",
};
const completedTask = {
  ...pendingTask,
  status: "completed",
  completedAt: "2026-02-28T10:00:00.000Z",
  updatedAt: "2026-02-28T10:00:00.000Z",
};
const externallyCompletedTask = {
  id: "t2",
  title: "Task 2",
  status: "completed",
  priority: null,
  dueDate: null,
  dueTime: false,
  completedAt: "2026-02-28T10:00:00.000Z",
  projectId: "p1",
  recurrence: null,
  recurrenceSourceId: null,
  description: null,
  tags: [],
  updatedAt: "2026-02-28T10:00:00.000Z",
};
let mockTasks: any[] = [pendingTask, externallyCompletedTask];

function completionDelta(createdOccurrences: unknown[] = []) {
  return {
    changedTasks: [
      {
        id: pendingTask.id,
        before: {
          status: pendingTask.status,
          completedAt: pendingTask.completedAt,
          updatedAt: pendingTask.updatedAt,
        },
        after: {
          status: completedTask.status,
          completedAt: completedTask.completedAt,
          updatedAt: completedTask.updatedAt,
        },
      },
    ],
    createdOccurrences,
    reminderOccurrences: [],
  };
}

const acknowledged = (value: unknown = undefined) => ({
  state: "durably-acknowledged" as const,
  operation: "tasks.update" as const,
  committed: true as const,
  durablyAcknowledged: true as const,
  value,
});
const failed = {
  state: "failed" as const,
  operation: "tasks.update" as const,
  committed: undefined,
  message: "mutation failed",
  retryable: false,
};

// The hook tests exercise the real history lifecycle; spies only expose calls.
let mockUndoManager: UndoManager;
let mockPerform: ReturnType<typeof vi.spyOn>;
let mockUndoAction: ReturnType<typeof vi.spyOn>;

vi.mock("../../../src/ui/context/TaskContext.js", () => ({
  useTaskContext: () => ({
    state: { tasks: mockTasks },
    createTask: (...args: any[]) => mockCreateTask(...args),
    updateTask: (...args: any[]) => mockUpdateTask(...args),
    completeTask: (...args: any[]) => mockCompleteTask(...args),
    deleteTask: (...args: any[]) => mockDeleteTask(...args),
    restoreTask: (...args: any[]) => mockRestoreTask(...args),
    undoTaskCompletion: (...args: any[]) => mockUndoTaskCompletion(...args),
    undoTaskUpdate: (...args: any[]) => mockUndoTaskUpdate(...args),
    undoTaskDelete: (...args: any[]) => mockUndoTaskDelete(...args),
    indentTask: (...args: any[]) => mockIndentTask(...args),
    outdentTask: (...args: any[]) => mockOutdentTask(...args),
    reorderTasks: (...args: any[]) => mockReorderTasks(...args),
    refreshTasks: (...args: any[]) => mockRefreshTasks(...args),
  }),
}));

vi.mock("../../../src/ui/context/UndoContext.js", () => ({
  useUndoContext: () => ({
    undoManager: mockUndoManager,
  }),
}));

vi.mock("../../../src/ui/hooks/useSoundEffect.js", () => ({
  useSoundEffect:
    () =>
    (...args: any[]) =>
      mockPlaySound(...args),
}));

vi.mock("../../../src/ui/api/tasks.js", () => ({
  listTaskRelations: (...args: any[]) => mockListTaskRelations(...args),
  addTaskRelation: (...args: any[]) => mockAddTaskRelation(...args),
  indentTask: (...args: any[]) => mockIndentTask(...args),
  outdentTask: (...args: any[]) => mockOutdentTask(...args),
  reorderTasks: (...args: any[]) => mockReorderTasks(...args),
}));

import { useTaskHandlers } from "../../../src/ui/hooks/useTaskHandlers.js";

describe("useTaskHandlers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const mock of [
      mockCreateTask,
      mockUpdateTask,
      mockCompleteTask,
      mockDeleteTask,
      mockRestoreTask,
      mockUndoTaskCompletion,
      mockUndoTaskUpdate,
      mockUndoTaskDelete,
      mockRefreshTasks,
      mockPlaySound,
      mockIndentTask,
      mockOutdentTask,
      mockReorderTasks,
    ]) {
      mock.mockReset();
    }
    mockUndoManager = new UndoManager();
    mockPerform = vi.spyOn(mockUndoManager, "perform");
    mockUndoAction = vi.spyOn(mockUndoManager, "undoAction");
    mockTasks = [pendingTask, externallyCompletedTask];
    mockCreateTask.mockResolvedValue(acknowledged({ id: "created" }));
    mockUpdateTask.mockResolvedValue(acknowledged({ id: "updated", updateDelta: mockUpdateDelta }));
    mockUndoTaskCompletion.mockResolvedValue(acknowledged([pendingTask]));
    mockUndoTaskUpdate.mockResolvedValue(acknowledged([]));
    mockCompleteTask.mockResolvedValue(
      acknowledged({ ...completedTask, completionDelta: completionDelta() }),
    );
    mockDeleteTask.mockResolvedValue(
      acknowledged({ tasks: [{ id: "t1" }], deleteDelta: mockDeleteDelta }),
    );
    mockUndoTaskDelete.mockResolvedValue(acknowledged([]));
    mockRestoreTask.mockResolvedValue(acknowledged({ id: "restored" }));
    mockIndentTask.mockResolvedValue(acknowledged({ id: "indented" }));
    mockOutdentTask.mockResolvedValue(acknowledged({ id: "outdented" }));
    mockReorderTasks.mockResolvedValue(acknowledged());
    mockRefreshTasks.mockResolvedValue({ state: "loaded", tasks: [] });
  });

  it("handleCreateTask calls createTask with parsed input and plays sound", async () => {
    const { result } = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await result.current.handleCreateTask({
        title: "Buy milk",
        priority: 1,
        tags: ["groceries"],
        project: null,
        dueDate: new Date("2026-03-01"),
        dueTime: false,
      });
    });

    expect(mockCreateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Buy milk",
        priority: 1,
        tags: ["groceries"],
        projectId: null,
      }),
    );
    expect(mockPlaySound).toHaveBeenCalledWith("create");
  });

  it("handleCreateTask forwards a retained application mutation key and returns its typed outcome", async () => {
    const expected = acknowledged({ id: "quick-captured" });
    mockCreateTask.mockResolvedValueOnce(expected);
    const { result } = renderHook(() => useTaskHandlers(null));
    let outcome: unknown;

    await act(async () => {
      outcome = await result.current.handleCreateTask(
        {
          title: "Quick capture",
          priority: null,
          tags: [],
          project: null,
          dueDate: null,
          dueTime: false,
        },
        { idempotencyKey: "quick_capture_request_1" },
      );
    });

    expect(mockCreateTask).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Quick capture" }),
      { idempotencyKey: "quick_capture_request_1" },
    );
    expect(outcome).toBe(expected);
    expect(mockPlaySound).toHaveBeenCalledWith("create");
  });

  it("pins transformed create input across same-key replay when app selection changes", async () => {
    const view = renderHook(({ selectedProjectId }) => useTaskHandlers(selectedProjectId), {
      initialProps: { selectedProjectId: "p1" as string | null },
    });
    const parsed = {
      title: "Pinned capture",
      priority: null,
      tags: [],
      project: null,
      dueDate: null,
      dueTime: false,
    };
    const mutation = { idempotencyKey: "quick_capture_pinned" };

    await act(async () => {
      await view.result.current.handleCreateTask(parsed, mutation);
    });
    view.rerender({ selectedProjectId: "p2" });
    await act(async () => {
      await view.result.current.handleCreateTask(parsed, mutation);
    });

    expect(mockCreateTask).toHaveBeenCalledTimes(2);
    expect(mockCreateTask.mock.calls[0]![0]).toEqual(expect.objectContaining({ projectId: "p1" }));
    expect(mockCreateTask.mock.calls[1]![0]).toEqual(expect.objectContaining({ projectId: "p1" }));
  });

  it("rejects changed parsed input under the same retained create key before task API work", async () => {
    const { result } = renderHook(() => useTaskHandlers(null));
    const mutation = { idempotencyKey: "quick_capture_conflict" };
    let conflict: unknown;

    await act(async () => {
      await result.current.handleCreateTask(
        {
          title: "Original capture",
          priority: null,
          tags: [],
          project: null,
          dueDate: null,
          dueTime: false,
        },
        mutation,
      );
      conflict = await result.current.handleCreateTask(
        {
          title: "Changed capture",
          priority: null,
          tags: [],
          project: null,
          dueDate: null,
          dueTime: false,
        },
        mutation,
      );
    });

    expect(mockCreateTask).toHaveBeenCalledTimes(1);
    expect(conflict).toEqual(
      expect.objectContaining({ state: "failed", code: "CONFLICT", committed: false }),
    );
  });

  it("handleCreateTask matches project name to projectId", async () => {
    const projects = [
      { id: "p1", name: "Work" },
      { id: "p2", name: "Personal" },
    ];
    const { result } = renderHook(() => useTaskHandlers(null, projects));

    await act(async () => {
      await result.current.handleCreateTask({
        title: "Finish report",
        priority: null,
        tags: [],
        project: "work",
        dueDate: null,
        dueTime: false,
      });
    });

    expect(mockCreateTask).toHaveBeenCalledWith(expect.objectContaining({ projectId: "p1" }));
  });

  it("handleCreateTask does not create task for empty title", async () => {
    const { result } = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await result.current.handleCreateTask({
        title: "   ",
        priority: null,
        tags: [],
        project: null,
        dueDate: null,
        dueTime: false,
      });
    });

    expect(mockCreateTask).not.toHaveBeenCalled();
  });

  it("handleToggleTask completes a pending task via undo manager and plays sound", async () => {
    const { result } = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await result.current.handleToggleTask("t1");
    });

    expect(mockPerform).toHaveBeenCalledTimes(1);
    expect(mockCompleteTask).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(mockPlaySound).toHaveBeenCalledWith("complete");
  });

  it("does not play completion feedback when the mutation outcome fails", async () => {
    mockCompleteTask.mockResolvedValueOnce(failed);
    const { result } = renderHook(() => useTaskHandlers(null));

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.handleToggleTask("t1");
    });

    expect(outcome).toMatchObject({ state: "failed", message: "mutation failed" });
    expect(mockPlaySound).not.toHaveBeenCalledWith("complete");
  });

  it("treats committed-persistence-pending completion as applied without retrying it", async () => {
    mockCompleteTask.mockResolvedValueOnce({
      state: "committed-persistence-pending",
      operation: "tasks.complete",
      committed: true,
      durablyAcknowledged: false,
      value: { ...completedTask, completionDelta: completionDelta() },
      code: "POST_COMMIT_DURABILITY_FAILED",
      message: "save pending",
      retryable: true,
    });
    const { result } = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await result.current.handleToggleTask("t1");
    });

    expect(mockCompleteTask).toHaveBeenCalledTimes(1);
    expect(mockPerform).toHaveBeenCalledTimes(1);
    expect(mockPlaySound).toHaveBeenCalledWith("complete");
  });

  it("single-flights concurrent completion calls without replacing the exact delta", async () => {
    const delta = completionDelta([
      {
        id: "next-t1",
        sourceId: "t1",
        snapshot: { reminderOccurrences: [] },
      },
    ]);
    const completion = createDeferred<ReturnType<typeof acknowledged>>();
    mockCompleteTask.mockReturnValue(completion.promise);
    const view = renderHook(() => useTaskHandlers(null));
    let first!: Promise<unknown>;
    let second!: Promise<unknown>;

    await act(async () => {
      first = view.result.current.handleToggleTask("t1");
      second = view.result.current.handleToggleTask("t1");
      await vi.waitFor(() => expect(mockCompleteTask).toHaveBeenCalledTimes(1));
      completion.resolve(
        acknowledged({ ...completedTask, recurrence: "daily", completionDelta: delta }),
      );
      await Promise.all([first, second]);
    });

    expect(mockPerform).toHaveBeenCalledTimes(1);
    expect(mockCompleteTask).toHaveBeenCalledTimes(1);
    mockTasks = [{ ...completedTask, recurrence: "daily" }, externallyCompletedTask];
    view.rerender();
    await act(async () => {
      await view.result.current.handleToggleTask("t1");
    });

    expect(mockUndoTaskCompletion).toHaveBeenCalledWith(
      delta,
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(mockUpdateTask).not.toHaveBeenCalled();
  });

  it("retains completion identity across a retryable pre-commit rejection", async () => {
    const delta = completionDelta();
    mockCompleteTask
      .mockResolvedValueOnce({
        state: "failed",
        operation: "tasks.complete",
        committed: false,
        code: "CAPACITY_EXCEEDED",
        message: "try again",
        retryable: true,
      })
      .mockResolvedValueOnce(acknowledged({ ...completedTask, completionDelta: delta }));
    const view = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await view.result.current.handleToggleTask("t1");
      await view.result.current.handleToggleTask("t1");
    });

    expect(mockCompleteTask).toHaveBeenCalledTimes(2);
    expect(mockCompleteTask.mock.calls[1][1].idempotencyKey).toBe(
      mockCompleteTask.mock.calls[0][1].idempotencyKey,
    );
    expect(mockUndoManager.canUndo()).toBe(true);
  });

  it("replays an ambiguous completion identity before exact reversal", async () => {
    const delta = completionDelta([
      {
        id: "next-t1",
        sourceId: "t1",
        snapshot: { reminderOccurrences: [] },
      },
    ]);
    mockCompleteTask
      .mockResolvedValueOnce({
        state: "failed",
        operation: "tasks.complete",
        committed: undefined,
        message: "completion outcome unknown",
        retryable: true,
      })
      .mockResolvedValueOnce(
        acknowledged({ ...completedTask, recurrence: "daily", completionDelta: delta }),
      );
    const view = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await view.result.current.handleToggleTask("t1");
    });
    mockTasks = [{ ...completedTask, recurrence: "daily" }, externallyCompletedTask];
    view.rerender();
    await act(async () => {
      await view.result.current.handleToggleTask("t1");
    });

    expect(mockCompleteTask).toHaveBeenCalledTimes(2);
    expect(mockCompleteTask.mock.calls[1][1].idempotencyKey).toBe(
      mockCompleteTask.mock.calls[0][1].idempotencyKey,
    );
    expect(mockUndoTaskCompletion).toHaveBeenCalledWith(
      delta,
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(mockUpdateTask).not.toHaveBeenCalled();
    expect(mockUndoManager.peekRedo()?.action.description).toBe('Complete "Task 1"');
  });

  it("fails closed when ambiguous completion replay is terminally unavailable", async () => {
    mockCompleteTask
      .mockResolvedValueOnce({
        state: "failed",
        operation: "tasks.complete",
        committed: undefined,
        message: "completion outcome unknown",
        retryable: true,
      })
      .mockResolvedValueOnce({
        state: "failed",
        operation: "tasks.complete",
        committed: false,
        code: "IDEMPOTENCY_OUTCOME_EXPIRED",
        message: "completion receipt expired",
        retryable: false,
      });
    const view = renderHook(() => useTaskHandlers(null));
    let outcome: unknown;

    await act(async () => {
      await view.result.current.handleToggleTask("t1");
    });
    mockTasks = [{ ...completedTask, recurrence: "daily" }, externallyCompletedTask];
    view.rerender();
    await act(async () => {
      outcome = await view.result.current.handleToggleTask("t1");
    });

    expect(outcome).toMatchObject({
      state: "failed",
      code: "IDEMPOTENCY_OUTCOME_EXPIRED",
      committed: false,
    });
    expect(mockCompleteTask.mock.calls[1][1].idempotencyKey).toBe(
      mockCompleteTask.mock.calls[0][1].idempotencyKey,
    );
    expect(mockUndoTaskCompletion).not.toHaveBeenCalled();
    expect(mockUpdateTask).not.toHaveBeenCalled();
  });

  it("uses the exact recurring completion receipt despite unrelated newer actions", async () => {
    const occurrence = {
      id: "next-t1",
      sourceId: "t1",
      snapshot: {
        task: { id: "next-t1", recurrenceSourceId: "t1" },
        tags: [],
        taskTags: [],
        comments: [],
        activity: [],
        relations: [],
        reminderOccurrences: [],
      },
    };
    const delta = completionDelta([occurrence]);
    mockTasks = [{ ...pendingTask, recurrence: "daily" }, externallyCompletedTask];
    mockCompleteTask.mockResolvedValueOnce(
      acknowledged({ ...completedTask, recurrence: "daily", completionDelta: delta }),
    );
    const view = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await view.result.current.handleToggleTask("t1");
    });
    const completionAction = mockPerform.mock.calls[0][0];
    mockTasks = [
      { ...completedTask, recurrence: "daily" },
      { ...pendingTask, id: "next-t1", recurrence: "daily", recurrenceSourceId: "t1" },
      externallyCompletedTask,
    ];
    view.rerender();

    await act(async () => {
      await view.result.current.handleUpdateTask("t2", { priority: 1 });
      await view.result.current.handleToggleTask("t1");
    });

    expect(mockUndoAction).toHaveBeenCalledWith(completionAction);
    expect(mockUndoTaskCompletion).toHaveBeenCalledWith(
      delta,
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(mockUpdateTask).not.toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({ status: "pending" }),
      expect.anything(),
    );
    expect(mockUndoManager.peekRedo()?.action).toBe(completionAction);
    expect((await mockUndoManager.undo())?.description).toBe("Update task");
  });

  it("retains the exact undo identity across an uncertain immediate-reversal retry", async () => {
    const delta = completionDelta([
      {
        id: "next-t1",
        sourceId: "t1",
        snapshot: { reminderOccurrences: [] },
      },
    ]);
    mockCompleteTask.mockResolvedValueOnce(
      acknowledged({ ...completedTask, recurrence: "daily", completionDelta: delta }),
    );
    mockUndoTaskCompletion
      .mockResolvedValueOnce({
        state: "failed",
        operation: "tasks.undoCompletion",
        committed: undefined,
        message: "outcome unknown",
        retryable: true,
      })
      .mockResolvedValueOnce(acknowledged([pendingTask]));
    const view = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await view.result.current.handleToggleTask("t1");
    });
    mockTasks = [completedTask, externallyCompletedTask];
    view.rerender();

    await act(async () => {
      await view.result.current.handleToggleTask("t1");
      await view.result.current.handleToggleTask("t1");
    });

    expect(mockUndoTaskCompletion).toHaveBeenCalledTimes(2);
    expect(mockUndoTaskCompletion.mock.calls[0][0]).toBe(delta);
    expect(mockUndoTaskCompletion.mock.calls[1][0]).toBe(delta);
    expect(mockUndoTaskCompletion.mock.calls[1][1].idempotencyKey).toBe(
      mockUndoTaskCompletion.mock.calls[0][1].idempotencyKey,
    );
    expect(mockUpdateTask).not.toHaveBeenCalled();
  });

  it("surfaces generated-occurrence conflicts without falling back to a row update", async () => {
    const delta = completionDelta([
      {
        id: "next-t1",
        sourceId: "t1",
        snapshot: { reminderOccurrences: [] },
      },
    ]);
    mockCompleteTask.mockResolvedValueOnce(
      acknowledged({ ...completedTask, recurrence: "daily", completionDelta: delta }),
    );
    mockUndoTaskCompletion.mockResolvedValueOnce({
      state: "failed",
      operation: "tasks.undoCompletion",
      committed: false,
      code: "CONFLICT",
      message: "Generated occurrence changed since completion",
      retryable: false,
    });
    const view = renderHook(() => useTaskHandlers(null));
    let outcome: unknown;

    await act(async () => {
      await view.result.current.handleToggleTask("t1");
    });
    mockTasks = [completedTask, externallyCompletedTask];
    view.rerender();
    await act(async () => {
      outcome = await view.result.current.handleToggleTask("t1");
    });

    expect(outcome).toMatchObject({ state: "failed", code: "CONFLICT" });
    expect(mockUndoTaskCompletion).toHaveBeenCalledWith(
      delta,
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(mockUpdateTask).not.toHaveBeenCalled();
    expect(mockUndoManager.peekRedo()).toBeNull();
    expect(mockUndoManager.canUndo()).toBe(true);
  });

  it("addresses a completion action by every cascaded task row it changed", async () => {
    const childPending = {
      ...pendingTask,
      id: "child",
      title: "Child",
      parentId: "t1",
      updatedAt: "2026-02-28T09:05:00.000Z",
    };
    const childCompleted = {
      ...childPending,
      status: "completed",
      completedAt: "2026-02-28T10:00:01.000Z",
      updatedAt: "2026-02-28T10:00:01.000Z",
    };
    const delta = completionDelta();
    delta.changedTasks.push({
      id: childPending.id,
      before: {
        status: childPending.status,
        completedAt: childPending.completedAt,
        updatedAt: childPending.updatedAt,
      },
      after: {
        status: childCompleted.status,
        completedAt: childCompleted.completedAt,
        updatedAt: childCompleted.updatedAt,
      },
    });
    mockTasks = [pendingTask, childPending, externallyCompletedTask];
    mockCompleteTask.mockResolvedValueOnce(
      acknowledged({ ...completedTask, completionDelta: delta }),
    );
    mockUndoTaskCompletion.mockResolvedValueOnce(acknowledged([pendingTask, childPending]));
    const view = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await view.result.current.handleToggleTask("t1");
    });
    mockTasks = [completedTask, childCompleted, externallyCompletedTask];
    view.rerender();
    await act(async () => {
      await view.result.current.handleToggleTask("child");
    });

    expect(mockUndoTaskCompletion).toHaveBeenCalledWith(
      delta,
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(mockUpdateTask).not.toHaveBeenCalled();
  });

  it("preserves committed-persistence-pending exact undo as an applied outcome", async () => {
    const delta = completionDelta();
    mockCompleteTask.mockResolvedValueOnce(
      acknowledged({ ...completedTask, completionDelta: delta }),
    );
    mockUndoTaskCompletion.mockResolvedValueOnce({
      state: "committed-persistence-pending",
      operation: "tasks.undoCompletion",
      committed: true,
      durablyAcknowledged: false,
      value: [pendingTask],
      code: "POST_COMMIT_DURABILITY_FAILED",
      message: "save pending",
      retryable: true,
    });
    const view = renderHook(() => useTaskHandlers(null));
    let outcome: unknown;

    await act(async () => {
      await view.result.current.handleToggleTask("t1");
    });
    mockTasks = [completedTask, externallyCompletedTask];
    view.rerender();
    await act(async () => {
      outcome = await view.result.current.handleToggleTask("t1");
    });

    expect(outcome).toMatchObject({
      state: "committed-persistence-pending",
      operation: "tasks.undoCompletion",
      committed: true,
      value: pendingTask,
    });
    expect(mockUndoManager.peekRedo()).not.toBeNull();
    expect(mockUpdateTask).not.toHaveBeenCalled();
  });

  it("uses exact completion undo for immediate non-recurring reversal", async () => {
    const delta = completionDelta();
    mockCompleteTask.mockResolvedValueOnce(
      acknowledged({ ...completedTask, completionDelta: delta }),
    );
    const view = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await view.result.current.handleToggleTask("t1");
    });
    mockTasks = [completedTask, externallyCompletedTask];
    view.rerender();
    await act(async () => {
      await view.result.current.handleToggleTask("t1");
    });

    expect(mockUndoTaskCompletion).toHaveBeenCalledWith(
      delta,
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(mockUpdateTask).not.toHaveBeenCalled();
  });

  it("releases evicted completion authority with the real 50-entry history bound", async () => {
    const delta = completionDelta([
      {
        id: "next-t1",
        sourceId: "t1",
        snapshot: { reminderOccurrences: [] },
      },
    ]);
    mockCompleteTask.mockResolvedValueOnce(
      acknowledged({ ...completedTask, recurrence: "daily", completionDelta: delta }),
    );
    const view = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await view.result.current.handleToggleTask("t1");
      for (let index = 0; index < 50; index += 1) {
        const unrelated: UndoableAction = {
          description: `unrelated-${index}`,
          execute: vi.fn().mockResolvedValue(undefined),
          undo: vi.fn().mockResolvedValue(undefined),
        };
        await mockUndoManager.perform(unrelated);
      }
    });

    mockTasks = [{ ...completedTask, recurrence: "daily" }, externallyCompletedTask];
    view.rerender();
    mockUndoAction.mockClear();
    await act(async () => {
      await view.result.current.handleToggleTask("t1");
    });

    expect(mockUndoAction).not.toHaveBeenCalled();
    expect(mockUndoTaskCompletion).not.toHaveBeenCalled();
    expect(mockUpdateTask).toHaveBeenCalledWith(
      "t1",
      { status: "pending", completedAt: null },
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });

  it("falls back to a source-only update after reload discards UI-owned authority", async () => {
    const delta = completionDelta([
      {
        id: "next-t1",
        sourceId: "t1",
        snapshot: { reminderOccurrences: [] },
      },
    ]);
    mockCompleteTask.mockResolvedValueOnce(
      acknowledged({ ...completedTask, recurrence: "daily", completionDelta: delta }),
    );
    const beforeReload = renderHook(() => useTaskHandlers(null));
    await act(async () => {
      await beforeReload.result.current.handleToggleTask("t1");
    });
    beforeReload.unmount();

    mockUndoManager = new UndoManager();
    mockPerform = vi.spyOn(mockUndoManager, "perform");
    mockUndoAction = vi.spyOn(mockUndoManager, "undoAction");
    mockTasks = [
      { ...completedTask, recurrence: "daily" },
      { ...pendingTask, id: "next-t1", recurrence: "daily", recurrenceSourceId: "t1" },
    ];
    const afterReload = renderHook(() => useTaskHandlers(null));
    await act(async () => {
      await afterReload.result.current.handleToggleTask("t1");
    });

    expect(mockUpdateTask).toHaveBeenCalledWith(
      "t1",
      { status: "pending", completedAt: null },
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(mockUndoTaskCompletion).not.toHaveBeenCalled();
  });

  it("safely reopens only an externally completed source row without exact authority", async () => {
    const { result } = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await result.current.handleToggleTask("t2");
    });

    expect(mockPerform).toHaveBeenCalledTimes(1);
    expect(mockUpdateTask).toHaveBeenCalledWith(
      "t2",
      { status: "pending", completedAt: null },
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(mockUndoTaskCompletion).not.toHaveBeenCalled();
    expect(mockPlaySound).not.toHaveBeenCalledWith("complete");
  });

  it("handleToggleTask complete action has correct description", async () => {
    const { result } = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await result.current.handleToggleTask("t1");
    });

    const action = mockPerform.mock.calls[0][0];
    expect(action.description).toBe('Complete "Task 1"');
  });

  it("handleDeleteTask snapshots task and pushes delete action via undo manager", async () => {
    const { result } = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await result.current.handleDeleteTask("t1");
    });

    expect(mockPerform).toHaveBeenCalledTimes(1);
    const action = mockPerform.mock.calls[0][0];
    expect(action.description).toBe('Delete "Task 1"');
    expect(mockPlaySound).toHaveBeenCalledWith("delete");
  });

  it("undoes deletion with only the operation-returned exact delta", async () => {
    const { result } = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await result.current.handleDeleteTask("t1");
    });
    const action = mockPerform.mock.calls[0][0];
    await act(async () => {
      await action.undo();
    });

    expect(mockUndoTaskDelete).toHaveBeenCalledWith(
      mockDeleteDelta,
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(mockRestoreTask).not.toHaveBeenCalled();
  });

  it("keeps task selection and suppresses delete feedback when deletion fails", async () => {
    mockDeleteTask.mockResolvedValueOnce({ ...failed, operation: "tasks.delete" });
    const { result } = renderHook(() => useTaskHandlers(null));
    act(() => result.current.handleSelectTask("t1"));

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.handleDeleteTask("t1");
    });

    expect(outcome).toMatchObject({ state: "failed", message: "mutation failed" });
    expect(result.current.selectedTaskId).toBe("t1");
    expect(mockPlaySound).not.toHaveBeenCalledWith("delete");
  });

  it("retains an update identity across an uncertain handler retry", async () => {
    mockUpdateTask
      .mockResolvedValueOnce({ ...failed, committed: undefined, message: "outcome unknown" })
      .mockResolvedValueOnce(acknowledged({ id: "t1", priority: 1 }));
    const { result } = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await result.current.handleUpdateTask("t1", { priority: 1 });
      await result.current.handleUpdateTask("t1", { priority: 1 });
    });

    expect(mockUpdateTask).toHaveBeenCalledTimes(2);
    expect(mockUpdateTask.mock.calls[0][2].idempotencyKey).toBe(
      mockUpdateTask.mock.calls[1][2].idempotencyKey,
    );
  });

  it("handleUpdateTask captures old fields and pushes update action via undo manager", async () => {
    const { result } = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await result.current.handleUpdateTask("t1", { priority: 1 });
    });

    expect(mockPerform).toHaveBeenCalledTimes(1);
    expect(mockUpdateTask).toHaveBeenCalledWith(
      "t1",
      { priority: 1 },
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );

    const action = mockPerform.mock.calls[0][0];
    await action.undo();
    expect(mockUndoTaskUpdate).toHaveBeenCalledWith(
      mockUpdateDelta,
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });

  it("handleUpdateTask snapshots tags as string array for undo", async () => {
    const { result } = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await result.current.handleUpdateTask("t1", { tags: ["urgent"] });
    });

    const action = mockPerform.mock.calls[0][0];
    await action.undo();
    expect(mockUndoTaskUpdate).toHaveBeenCalledWith(
      mockUpdateDelta,
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });

  it("handleUpdateDueDate sets due date via undo manager with old date snapshot", async () => {
    const { result } = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await result.current.handleUpdateDueDate("t1", "2026-04-01");
    });

    expect(mockPerform).toHaveBeenCalledTimes(1);
    expect(mockUpdateTask).toHaveBeenCalledWith(
      "t1",
      { dueDate: expect.any(String), dueTime: false },
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );

    const action = mockPerform.mock.calls[0][0];
    await action.undo();
    expect(mockUndoTaskUpdate).toHaveBeenCalledWith(
      mockUpdateDelta,
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });

  it("handleUpdateDueDate clears due date when null", async () => {
    const { result } = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await result.current.handleUpdateDueDate("t1", null);
    });

    expect(mockUpdateTask).toHaveBeenCalledWith(
      "t1",
      { dueDate: null, dueTime: false },
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });

  it("handleAddSubtask creates subtask with parentId", async () => {
    const { result } = renderHook(() => useTaskHandlers("proj-1"));

    await act(async () => {
      await result.current.handleAddSubtask("t1", "Sub task");
    });

    expect(mockCreateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Sub task",
        parentId: "t1",
        projectId: "proj-1",
      }),
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });

  it("handleIndent calls api.indentTask", async () => {
    const { result } = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await result.current.handleIndent("t1");
    });

    expect(mockIndentTask).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });

  it("handleOutdent calls api.outdentTask", async () => {
    const { result } = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await result.current.handleOutdent("t1");
    });

    expect(mockOutdentTask).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });

  it("surfaces indent, outdent, and reorder outcomes from TaskContext", async () => {
    const { result } = renderHook(() => useTaskHandlers(null));
    mockIndentTask.mockResolvedValueOnce({ ...failed, message: "indent failed" });
    mockOutdentTask.mockResolvedValueOnce({ ...failed, message: "outdent failed" });
    mockReorderTasks.mockResolvedValueOnce({ ...failed, message: "reorder failed" });

    const indent = await result.current.handleIndent("t1");
    const outdent = await result.current.handleOutdent("t1");
    const reorder = await result.current.handleReorder(["t1"]);

    expect(indent).toMatchObject({ state: "failed", message: "indent failed" });
    expect(outdent).toMatchObject({ state: "failed", message: "outdent failed" });
    expect(reorder).toMatchObject({ state: "failed", message: "reorder failed" });
    expect(mockRefreshTasks).not.toHaveBeenCalled();
  });

  it("handleReorder calls api.reorderTasks", async () => {
    const { result } = renderHook(() => useTaskHandlers(null));

    await act(async () => {
      await result.current.handleReorder(["t2", "t1"]);
    });

    expect(mockReorderTasks).toHaveBeenCalledWith(
      ["t2", "t1"],
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });

  it("handleSelectTask sets selectedTaskId", () => {
    const { result } = renderHook(() => useTaskHandlers(null));

    act(() => {
      result.current.handleSelectTask("t1");
    });

    expect(result.current.selectedTaskId).toBe("t1");
    expect(result.current.selectedTask).toEqual(expect.objectContaining({ id: "t1" }));
  });

  it("handleCloseDetail clears selectedTaskId", () => {
    const { result } = renderHook(() => useTaskHandlers(null));

    act(() => {
      result.current.handleSelectTask("t1");
    });
    expect(result.current.selectedTaskId).toBe("t1");

    act(() => {
      result.current.handleCloseDetail();
    });
    expect(result.current.selectedTaskId).toBeNull();
  });
});
