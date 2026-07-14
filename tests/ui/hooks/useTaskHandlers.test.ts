import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

const mockCreateTask = vi.fn();
const mockUpdateTask = vi.fn();
const mockCompleteTask = vi.fn();
const mockDeleteTask = vi.fn();
const mockRestoreTask = vi.fn();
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

// Undo manager mock — tracks perform calls
const mockPerform = vi.fn().mockImplementation(async (action: any) => {
  await action.execute();
});
const mockUndoManager = { perform: mockPerform };

vi.mock("../../../src/ui/context/TaskContext.js", () => ({
  useTaskContext: () => ({
    state: {
      tasks: [
        {
          id: "t1",
          title: "Task 1",
          status: "pending",
          priority: 2,
          dueDate: "2026-03-01T00:00:00.000Z",
          dueTime: false,
          completedAt: null,
          projectId: null,
          recurrence: null,
          description: null,
          tags: [{ id: "tag1", name: "work", color: "#f00" }],
        },
        {
          id: "t2",
          title: "Task 2",
          status: "completed",
          priority: null,
          dueDate: null,
          dueTime: false,
          completedAt: "2026-02-28T10:00:00.000Z",
          projectId: "p1",
          recurrence: null,
          description: null,
          tags: [],
        },
      ],
    },
    createTask: (...args: any[]) => mockCreateTask(...args),
    updateTask: (...args: any[]) => mockUpdateTask(...args),
    completeTask: (...args: any[]) => mockCompleteTask(...args),
    deleteTask: (...args: any[]) => mockDeleteTask(...args),
    restoreTask: (...args: any[]) => mockRestoreTask(...args),
    undoTaskCompletion: vi.fn().mockResolvedValue(acknowledged([])),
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
    mockCreateTask.mockResolvedValue(acknowledged({ id: "created" }));
    mockUpdateTask.mockResolvedValue(acknowledged({ id: "updated", updateDelta: mockUpdateDelta }));
    mockUndoTaskUpdate.mockResolvedValue(acknowledged([]));
    mockCompleteTask.mockResolvedValue(acknowledged({ id: "completed" }));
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

  it("handleToggleTask uncompletes a completed task via undo manager", async () => {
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
