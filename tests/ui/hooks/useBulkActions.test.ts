import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

const mockPlaySound = vi.fn();
const mockListTaskRelations = vi.fn().mockResolvedValue([]);
const mockAddTaskRelation = vi.fn().mockResolvedValue(undefined);
const mockBulkUpdateDelta = {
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

const acknowledged = (value: unknown = undefined) => ({
  state: "durably-acknowledged" as const,
  operation: "tasks.bulkUpdate" as const,
  committed: true as const,
  durablyAcknowledged: true as const,
  value,
});
const failed = {
  state: "failed" as const,
  operation: "tasks.bulkUpdate" as const,
  committed: undefined,
  message: "bulk mutation failed",
  retryable: false,
};

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

// Undo manager mock — tracks perform calls and executes the action
const mockPerform = vi.fn().mockImplementation(async (action: any) => {
  await action.execute();
});
const mockUndoManager = { perform: mockPerform };

const mockTaskContext = {
  state: {
    tasks: [
      {
        id: "t1",
        title: "Task 1",
        status: "pending",
        priority: null,
        dueDate: null,
        dueTime: false,
        completedAt: null,
        projectId: "p1",
        recurrence: null,
        description: null,
        tags: [{ id: "tag1", name: "work", color: "#f00" }],
      },
      {
        id: "t2",
        title: "Task 2",
        status: "pending",
        priority: null,
        dueDate: null,
        dueTime: false,
        completedAt: null,
        projectId: null,
        recurrence: null,
        description: null,
        tags: [{ id: "tag2", name: "home", color: "#0f0" }],
      },
    ],
  },
  completeTask: vi.fn().mockResolvedValue(acknowledged({ id: "completed" })),
  deleteTask: vi.fn().mockResolvedValue(acknowledged()),
  createTask: vi.fn().mockResolvedValue(acknowledged({ id: "created" })),
  restoreTask: vi.fn().mockResolvedValue(acknowledged({ id: "restored" })),
  completeManyTasks: vi.fn().mockResolvedValue(
    acknowledged({
      results: [],
      completionDelta: { changedTasks: [], createdOccurrences: [], reminderOccurrences: [] },
    }),
  ),
  deleteManyTasks: vi
    .fn()
    .mockResolvedValue(acknowledged({ results: [{ id: "t1" }], deleteDelta: mockDeleteDelta })),
  undoTaskDelete: vi.fn().mockResolvedValue(acknowledged([])),
  updateManyTasks: vi
    .fn()
    .mockResolvedValue(acknowledged({ results: [{ id: "t1" }], updateDelta: mockBulkUpdateDelta })),
  undoTaskUpdate: vi.fn().mockResolvedValue(acknowledged([])),
  updateTask: vi.fn().mockResolvedValue(acknowledged({ id: "updated" })),
  refreshTasks: vi.fn().mockResolvedValue({ state: "loaded", tasks: [] }),
};

vi.mock("../../../src/ui/context/TaskContext.js", () => ({
  useTaskContext: () => mockTaskContext,
}));

vi.mock("../../../src/ui/context/UndoContext.js", () => ({
  useUndoContext: () => ({
    undoManager: mockUndoManager,
  }),
}));

vi.mock("../../../src/ui/hooks/useSoundEffect.js", () => ({
  useSoundEffect: () => mockPlaySound,
}));

vi.mock("../../../src/ui/api/tasks.js", () => ({
  listTaskRelations: (...args: any[]) => mockListTaskRelations(...args),
  addTaskRelation: (...args: any[]) => mockAddTaskRelation(...args),
}));

import { useBulkActions } from "../../../src/ui/hooks/useBulkActions.js";

describe("useBulkActions", () => {
  let clearSelection: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockTaskContext.completeTask.mockResolvedValue(acknowledged({ id: "completed" }));
    mockTaskContext.deleteTask.mockResolvedValue(acknowledged());
    mockTaskContext.createTask.mockResolvedValue(acknowledged({ id: "created" }));
    mockTaskContext.restoreTask.mockResolvedValue(acknowledged({ id: "restored" }));
    mockTaskContext.completeManyTasks.mockResolvedValue(
      acknowledged({
        results: [],
        completionDelta: { changedTasks: [], createdOccurrences: [], reminderOccurrences: [] },
      }),
    );
    mockTaskContext.deleteManyTasks.mockResolvedValue(
      acknowledged({ results: [{ id: "t1" }], deleteDelta: mockDeleteDelta }),
    );
    mockTaskContext.undoTaskDelete.mockResolvedValue(acknowledged([]));
    mockTaskContext.updateManyTasks.mockResolvedValue(
      acknowledged({ results: [{ id: "t1" }], updateDelta: mockBulkUpdateDelta }),
    );
    mockTaskContext.undoTaskUpdate.mockResolvedValue(acknowledged([]));
    mockTaskContext.updateTask.mockResolvedValue(acknowledged({ id: "updated" }));
    clearSelection = vi.fn();
  });

  it("handleBulkComplete pushes bulk complete action via undo manager", async () => {
    const selected = new Set(["t1", "t2"]);
    const { result } = renderHook(() => useBulkActions(selected, clearSelection));

    await act(async () => {
      await result.current.handleBulkComplete();
    });

    expect(mockPerform).toHaveBeenCalledTimes(1);
    const action = mockPerform.mock.calls[0][0];
    expect(action.description).toBe("Complete 2 tasks");
    expect(mockTaskContext.completeManyTasks).toHaveBeenCalledWith(
      ["t1", "t2"],
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(mockPlaySound).toHaveBeenCalledWith("complete");
    expect(clearSelection).toHaveBeenCalled();
  });

  it.each(["complete", "delete", "move", "tag"] as const)(
    "keeps app-owned pending state for delayed bulk %s until its exact settlement",
    async (kind) => {
      const operation = deferred<any>();
      if (kind === "complete") mockTaskContext.completeManyTasks.mockReturnValue(operation.promise);
      else if (kind === "delete")
        mockTaskContext.deleteManyTasks.mockReturnValue(operation.promise);
      else if (kind === "move") mockTaskContext.updateManyTasks.mockReturnValue(operation.promise);
      else mockTaskContext.updateTask.mockReturnValue(operation.promise);

      const { result } = renderHook(() => useBulkActions(new Set(["t1"]), clearSelection));
      let pending!: Promise<unknown>;
      act(() => {
        pending =
          kind === "complete"
            ? result.current.handleBulkComplete()
            : kind === "delete"
              ? result.current.handleBulkDelete()
              : kind === "move"
                ? result.current.handleBulkMoveToProject("p2")
                : result.current.handleBulkAddTag("urgent");
      });

      expect(result.current.bulkMutationPending).toBe(true);
      expect(result.current.isBulkMutationPending()).toBe(true);
      expect(clearSelection).not.toHaveBeenCalled();

      await act(async () => {
        operation.resolve(
          kind === "complete"
            ? acknowledged({
                results: [],
                completionDelta: {
                  changedTasks: [],
                  createdOccurrences: [],
                  reminderOccurrences: [],
                },
              })
            : kind === "delete"
              ? acknowledged({ results: [], deleteDelta: mockDeleteDelta })
              : kind === "move"
                ? acknowledged({ results: [], updateDelta: mockBulkUpdateDelta })
                : acknowledged({ id: "t1" }),
        );
        await pending;
      });

      expect(result.current.bulkMutationPending).toBe(false);
      expect(result.current.isBulkMutationPending()).toBe(false);
      expect(result.current.bulkActionRecovery).toBeNull();
      expect(clearSelection).toHaveBeenCalledOnce();
    },
  );

  it("keeps selection and suppresses feedback when bulk completion fails", async () => {
    mockTaskContext.completeManyTasks.mockResolvedValueOnce({
      ...failed,
      operation: "tasks.bulkComplete",
    });
    const { result } = renderHook(() => useBulkActions(new Set(["t1"]), clearSelection));

    let outcome: Awaited<ReturnType<typeof result.current.handleBulkComplete>> | undefined;
    await act(async () => {
      outcome = await result.current.handleBulkComplete();
    });

    expect(outcome).toMatchObject({ state: "failed", message: "bulk mutation failed" });
    expect(clearSelection).not.toHaveBeenCalled();
    expect(mockPlaySound).not.toHaveBeenCalled();
  });

  it("retains a bulk completion identity across an uncertain retry", async () => {
    mockTaskContext.completeManyTasks
      .mockResolvedValueOnce({ ...failed, committed: undefined, message: "unknown" })
      .mockResolvedValueOnce(
        acknowledged({
          results: [],
          completionDelta: { changedTasks: [], createdOccurrences: [], reminderOccurrences: [] },
        }),
      );
    const selected = new Set(["t1", "t2"]);
    const { result } = renderHook(() => useBulkActions(selected, clearSelection));

    await act(async () => {
      await result.current.handleBulkComplete();
      await result.current.handleBulkComplete();
    });

    const calls = mockTaskContext.completeManyTasks.mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][1].idempotencyKey).toBe(calls[1][1].idempotencyKey);
  });

  it("owns a delayed failure after the initiating consumer disappears and retries the exact action", async () => {
    const firstAttempt = deferred<any>();
    const retryAttempt = deferred<any>();
    mockTaskContext.completeManyTasks
      .mockReturnValueOnce(firstAttempt.promise)
      .mockReturnValueOnce(retryAttempt.promise);
    const selected = new Set(["t1"]);
    const { result, rerender } = renderHook(() => useBulkActions(selected, clearSelection));

    let pending!: Promise<unknown>;
    act(() => {
      pending = result.current.handleBulkComplete();
    });
    expect(result.current.bulkMutationPending).toBe(true);
    expect(result.current.isBulkMutationPending()).toBe(true);

    // The hook is the app-lifetime owner; a transient action-bar consumer can
    // unmount/remount without changing the exact pending attempt.
    rerender();
    expect(result.current.bulkMutationPending).toBe(true);

    await act(async () => {
      firstAttempt.resolve({
        ...failed,
        operation: "tasks.bulkComplete",
        message: "late bulk failure",
      });
      await pending;
    });

    expect(result.current.bulkMutationPending).toBe(false);
    expect(result.current.bulkActionRecovery).toMatchObject({
      message: "late bulk failure",
      actionLabel: "Retry complete",
      focusCanRemainOnSelectedTasks: false,
    });
    expect(clearSelection).not.toHaveBeenCalled();

    let retrying!: Promise<void>;
    act(() => {
      retrying = result.current.retryBulkAction();
    });
    expect(result.current.bulkMutationPending).toBe(true);
    expect(result.current.bulkActionRecovery).toMatchObject({
      message: "late bulk failure",
      actionLabel: "Retry complete",
      focusCanRemainOnSelectedTasks: false,
    });
    await act(async () => {
      retryAttempt.resolve(
        acknowledged({
          results: [],
          completionDelta: { changedTasks: [], createdOccurrences: [], reminderOccurrences: [] },
        }),
      );
      await retrying;
    });

    const calls = mockTaskContext.completeManyTasks.mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][1].idempotencyKey).toBe(calls[1][1].idempotencyKey);
    expect(clearSelection).toHaveBeenCalledOnce();
    expect(result.current.bulkActionRecovery).toBeNull();
    expect(result.current.bulkMutationPending).toBe(false);
  });

  it("accepts a known committed-pending bulk completion without reissuing it", async () => {
    mockTaskContext.completeManyTasks.mockResolvedValueOnce({
      state: "committed-persistence-pending",
      operation: "tasks.bulkComplete",
      committed: true,
      durablyAcknowledged: false,
      value: {
        results: [{ id: "t1" }],
        completionDelta: { changedTasks: [], createdOccurrences: [], reminderOccurrences: [] },
      },
      message: "save pending",
      retryable: true,
    });
    const { result } = renderHook(() => useBulkActions(new Set(["t1"]), clearSelection));

    await act(async () => {
      await result.current.handleBulkComplete();
    });

    expect(mockTaskContext.completeManyTasks).toHaveBeenCalledTimes(1);
    expect(clearSelection).toHaveBeenCalledOnce();
    expect(mockPlaySound).toHaveBeenCalledWith("complete");
    expect(result.current.bulkActionRecovery).toBeNull();

    await act(async () => result.current.retryBulkAction());
    expect(mockTaskContext.completeManyTasks).toHaveBeenCalledTimes(1);
    expect(clearSelection).toHaveBeenCalledOnce();
  });

  it("handleBulkDelete pushes bulk delete action via undo manager", async () => {
    const selected = new Set(["t1"]);
    const { result } = renderHook(() => useBulkActions(selected, clearSelection));

    await act(async () => {
      await result.current.handleBulkDelete();
    });

    expect(mockPerform).toHaveBeenCalledTimes(1);
    const action = mockPerform.mock.calls[0][0];
    expect(action.description).toBe("Delete 1 tasks");
    expect(mockTaskContext.deleteManyTasks).toHaveBeenCalledWith(
      ["t1"],
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(mockPlaySound).toHaveBeenCalledWith("delete");
    expect(clearSelection).toHaveBeenCalled();
  });

  it("bulk delete undo uses only the shared exact operation delta", async () => {
    const { result } = renderHook(() => useBulkActions(new Set(["t1"]), clearSelection));

    await act(async () => {
      await result.current.handleBulkDelete();
    });
    const action = mockPerform.mock.calls[0][0];
    await act(async () => {
      await action.undo();
    });

    expect(mockTaskContext.undoTaskDelete).toHaveBeenCalledWith(
      mockDeleteDelta,
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(mockTaskContext.restoreTask).not.toHaveBeenCalled();
  });

  it("handleBulkMoveToProject pushes bulk update action via undo manager", async () => {
    const selected = new Set(["t1", "t2"]);
    const { result } = renderHook(() => useBulkActions(selected, clearSelection));

    await act(async () => {
      await result.current.handleBulkMoveToProject("p2");
    });

    expect(mockPerform).toHaveBeenCalledTimes(1);
    const action = mockPerform.mock.calls[0][0];
    expect(action.description).toBe("Update 2 tasks");
    expect(mockTaskContext.updateManyTasks).toHaveBeenCalledWith(
      ["t1", "t2"],
      { projectId: "p2" },
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(clearSelection).toHaveBeenCalled();
  });

  it("handleBulkMoveToProject supports null (move to inbox)", async () => {
    const selected = new Set(["t1"]);
    const { result } = renderHook(() => useBulkActions(selected, clearSelection));

    await act(async () => {
      await result.current.handleBulkMoveToProject(null);
    });

    expect(mockTaskContext.updateManyTasks).toHaveBeenCalledWith(
      ["t1"],
      { projectId: null },
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });

  it("handleBulkMoveToProject undo restores original projectId", async () => {
    const selected = new Set(["t1"]);
    const { result } = renderHook(() => useBulkActions(selected, clearSelection));

    await act(async () => {
      await result.current.handleBulkMoveToProject("p2");
    });

    const action = mockPerform.mock.calls[0][0];
    await action.undo();
    expect(mockTaskContext.undoTaskUpdate).toHaveBeenCalledWith(
      mockBulkUpdateDelta,
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });

  it("handleBulkAddTag appends tag without duplicates", async () => {
    const selected = new Set(["t1", "t2"]);
    const { result } = renderHook(() => useBulkActions(selected, clearSelection));

    await act(async () => {
      await result.current.handleBulkAddTag("urgent");
    });

    // t1 has ["work"], so should get ["work", "urgent"]
    expect(mockTaskContext.updateTask).toHaveBeenCalledWith(
      "t1",
      { tags: ["work", "urgent"] },
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    // t2 has ["home"], so should get ["home", "urgent"]
    expect(mockTaskContext.updateTask).toHaveBeenCalledWith(
      "t2",
      { tags: ["home", "urgent"] },
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(clearSelection).toHaveBeenCalled();
  });

  it("handleBulkAddTag skips tasks that already have the tag", async () => {
    const selected = new Set(["t1"]);
    const { result } = renderHook(() => useBulkActions(selected, clearSelection));

    await act(async () => {
      await result.current.handleBulkAddTag("work"); // t1 already has "work"
    });

    expect(mockTaskContext.updateTask).not.toHaveBeenCalled();
    expect(clearSelection).toHaveBeenCalled();
  });
});
