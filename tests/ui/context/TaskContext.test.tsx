import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act, waitFor } from "@testing-library/react";
import { useState } from "react";

const taskApiMocks = vi.hoisted(() => ({
  listTasks: vi.fn().mockResolvedValue([]),
  createTask: vi.fn().mockResolvedValue({
    id: "task-1",
    title: "New task",
    status: "pending",
    priority: "none",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  }),
  updateTask: vi.fn().mockResolvedValue({
    id: "task-1",
    title: "Updated task",
    status: "pending",
    priority: "high",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  }),
  completeTask: vi.fn().mockResolvedValue({
    id: "task-1",
    title: "Done task",
    status: "completed",
    priority: "none",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  }),
  deleteTask: vi.fn().mockResolvedValue({
    tasks: [{ id: "task-1" }],
    deleteDelta: {
      taskRows: [],
      tags: [],
      taskTags: [],
      comments: [],
      activity: [],
      relations: [],
      reminderOccurrences: [],
    },
  }),
  completeManyTasks: vi.fn().mockResolvedValue([]),
  undoTaskDelete: vi.fn().mockResolvedValue([]),
  deleteManyTasks: vi.fn().mockResolvedValue({
    results: [],
    deleteDelta: {
      taskRows: [],
      tags: [],
      taskTags: [],
      comments: [],
      activity: [],
      relations: [],
      reminderOccurrences: [],
    },
  }),
  updateManyTasks: vi.fn().mockResolvedValue([]),
  restoreTask: vi.fn().mockResolvedValue({
    id: "task-1",
    title: "Restored task",
    status: "pending",
    priority: "none",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  }),
}));

vi.mock("../../../src/ui/api/tasks.js", () => taskApiMocks);
import { TaskProvider, useTaskContext } from "../../../src/ui/context/TaskContext.js";

function TestConsumer() {
  const { state, createTask, updateTask, completeTask, deleteTask, refreshTasks } =
    useTaskContext();
  const [lastOutcome, setLastOutcome] = useState<unknown>(null);
  return (
    <div>
      <span data-testid="has-loaded">{String(state.hasLoaded)}</span>
      <span data-testid="loading">{String(state.loading)}</span>
      <span data-testid="load-error">{state.loadError ?? "null"}</span>
      <span data-testid="refresh-error">{state.refreshError ?? "null"}</span>
      <span data-testid="outcome">{JSON.stringify(lastOutcome)}</span>
      <span data-testid="task-count">{state.tasks.length}</span>
      <span data-testid="tasks">{JSON.stringify(state.tasks)}</span>
      <button
        data-testid="create"
        onClick={async () => setLastOutcome(await createTask({ title: "New task" }))}
      >
        Create
      </button>
      <button
        data-testid="update"
        onClick={async () => setLastOutcome(await updateTask("task-1", { priority: "high" }))}
      >
        Update
      </button>
      <button
        data-testid="complete"
        onClick={async () => setLastOutcome(await completeTask("task-1"))}
      >
        Complete
      </button>
      <button data-testid="delete" onClick={async () => setLastOutcome(await deleteTask("task-1"))}>
        Delete
      </button>
      <button data-testid="refresh" onClick={async () => setLastOutcome(await refreshTasks())}>
        Refresh
      </button>
    </div>
  );
}

describe("TaskContext", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    taskApiMocks.listTasks.mockReset().mockResolvedValue([]);
    taskApiMocks.createTask.mockReset().mockResolvedValue({
      id: "task-1",
      title: "New task",
      status: "pending",
      priority: "none",
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    });
    taskApiMocks.updateTask.mockReset().mockResolvedValue({
      id: "task-1",
      title: "Updated task",
      status: "pending",
      priority: "high",
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    });
    taskApiMocks.completeTask.mockReset().mockResolvedValue({
      id: "task-1",
      title: "Done task",
      status: "completed",
      priority: "none",
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    });
    taskApiMocks.deleteTask.mockReset().mockResolvedValue({
      tasks: [{ id: "task-1" }],
      deleteDelta: {
        taskRows: [],
        tags: [],
        taskTags: [],
        comments: [],
        activity: [],
        relations: [],
        reminderOccurrences: [],
      },
    });
  });

  it("throws when used outside provider", () => {
    // Suppress React error boundary noise
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<TestConsumer />)).toThrow(
      "useTaskContext must be used within TaskProvider",
    );
    spy.mockRestore();
  });

  it("fetches tasks on mount via refreshTasks", async () => {
    const mockTasks = [
      { id: "t1", title: "Task 1", status: "pending", priority: "none" },
      { id: "t2", title: "Task 2", status: "pending", priority: "high" },
    ];
    taskApiMocks.listTasks.mockResolvedValue(mockTasks);

    render(
      <TaskProvider>
        <TestConsumer />
      </TaskProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });

    expect(taskApiMocks.listTasks).toHaveBeenCalled();
    expect(screen.getByTestId("task-count").textContent).toBe("2");
  });

  it("sets loading state during fetch", async () => {
    let resolveFetch!: (value: any) => void;
    taskApiMocks.listTasks.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
    );

    render(
      <TaskProvider>
        <TestConsumer />
      </TaskProvider>,
    );

    await waitFor(() => {
      expect(taskApiMocks.listTasks).toHaveBeenCalled();
    });

    // Initially loading
    expect(screen.getByTestId("loading").textContent).toBe("true");
    expect(screen.getByTestId("load-error").textContent).toBe("null");

    await act(async () => {
      resolveFetch([]);
    });

    expect(screen.getByTestId("loading").textContent).toBe("false");
  });

  it("sets error state on fetch failure", async () => {
    taskApiMocks.listTasks.mockRejectedValue(new Error("Network error"));

    render(
      <TaskProvider>
        <TestConsumer />
      </TaskProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });

    expect(screen.getByTestId("has-loaded").textContent).toBe("false");
    expect(screen.getByTestId("load-error").textContent).toContain("Network error");
  });

  it("createTask calls api and adds task to state", async () => {
    render(
      <TaskProvider>
        <TestConsumer />
      </TaskProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });

    await act(async () => {
      screen.getByTestId("create").click();
    });

    expect(taskApiMocks.createTask).toHaveBeenCalledWith({ title: "New task" });
    expect(screen.getByTestId("task-count").textContent).toBe("1");
    expect(screen.getByTestId("outcome").textContent).toContain('"state":"durably-acknowledged"');
    expect(screen.getByTestId("outcome").textContent).toContain('"id":"task-1"');
  });

  it("createTask sets error on api failure", async () => {
    taskApiMocks.createTask.mockRejectedValue(new Error("Create failed"));

    render(
      <TaskProvider>
        <TestConsumer />
      </TaskProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });

    await act(async () => {
      screen.getByTestId("create").click();
    });

    expect(screen.getByTestId("load-error").textContent).toBe("null");
    expect(screen.getByTestId("refresh-error").textContent).toBe("null");
    expect(screen.getByTestId("outcome").textContent).toContain('"state":"failed"');
    expect(screen.getByTestId("outcome").textContent).toContain('"operation":"tasks.create"');
    expect(screen.getByTestId("outcome").textContent).toContain("Create failed");
  });

  it("preserves explicit pre-commit and retryable metadata", async () => {
    taskApiMocks.createTask.mockRejectedValue(
      Object.assign(new Error("transient rejection"), {
        code: "IDEMPOTENCY_CAPACITY_EXCEEDED",
        committed: false,
        retryable: true,
      }),
    );

    render(
      <TaskProvider>
        <TestConsumer />
      </TaskProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("has-loaded")).toHaveTextContent("true"));
    await act(async () => screen.getByTestId("create").click());

    expect(JSON.parse(screen.getByTestId("outcome").textContent!)).toMatchObject({
      state: "failed",
      committed: false,
      retryable: true,
      code: "IDEMPOTENCY_CAPACITY_EXCEEDED",
    });
  });

  it("returns committed-persistence-pending metadata and reconciles without reissuing", async () => {
    const pendingError = Object.assign(new Error("disk unavailable"), {
      code: "POST_COMMIT_DURABILITY_FAILED",
      committed: true,
      retryable: true,
      hasCommittedValue: true,
      committedValue: { id: "task-1", title: "Created task", status: "pending" },
    });
    taskApiMocks.createTask.mockRejectedValue(pendingError);
    taskApiMocks.listTasks.mockResolvedValue([]);

    render(
      <TaskProvider>
        <TestConsumer />
      </TaskProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("has-loaded")).toHaveTextContent("true"));
    taskApiMocks.listTasks.mockClear();

    await act(async () => {
      screen.getByTestId("create").click();
    });

    const outcome = JSON.parse(screen.getByTestId("outcome").textContent!);
    expect(outcome).toMatchObject({
      state: "committed-persistence-pending",
      operation: "tasks.create",
      committed: true,
      durablyAcknowledged: false,
      code: "POST_COMMIT_DURABILITY_FAILED",
      retryable: true,
    });
    expect(taskApiMocks.createTask).toHaveBeenCalledTimes(1);
    expect(taskApiMocks.listTasks).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("load-error")).toHaveTextContent("null");
  });

  it("updateTask calls api and updates task in state", async () => {
    const existingTask = {
      id: "task-1",
      title: "Old task",
      status: "pending",
      priority: "none",
    };
    taskApiMocks.listTasks.mockResolvedValue([existingTask]);

    render(
      <TaskProvider>
        <TestConsumer />
      </TaskProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });

    await act(async () => {
      screen.getByTestId("update").click();
    });

    expect(taskApiMocks.updateTask).toHaveBeenCalledWith("task-1", { priority: "high" });
    const tasks = JSON.parse(screen.getByTestId("tasks").textContent!);
    expect(tasks[0].title).toBe("Updated task");
  });

  it("updateTask sets error on api failure", async () => {
    taskApiMocks.updateTask.mockRejectedValue(new Error("Update failed"));

    render(
      <TaskProvider>
        <TestConsumer />
      </TaskProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });

    await act(async () => {
      screen.getByTestId("update").click();
    });

    expect(screen.getByTestId("load-error").textContent).toBe("null");
    expect(screen.getByTestId("refresh-error").textContent).toBe("null");
    expect(screen.getByTestId("outcome").textContent).toContain('"state":"failed"');
    expect(screen.getByTestId("outcome").textContent).toContain('"operation":"tasks.update"');
  });

  it("completeTask calls api and updates task in state (non-recurring)", async () => {
    const existingTask = { id: "task-1", title: "Task", status: "pending", priority: "none" };
    taskApiMocks.listTasks.mockResolvedValue([existingTask]);

    render(
      <TaskProvider>
        <TestConsumer />
      </TaskProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });
    taskApiMocks.listTasks.mockResolvedValue([
      { ...existingTask, title: "Done task", status: "completed" },
    ]);

    await act(async () => {
      screen.getByTestId("complete").click();
    });

    expect(taskApiMocks.completeTask).toHaveBeenCalledWith("task-1");
    const tasks = JSON.parse(screen.getByTestId("tasks").textContent!);
    expect(tasks[0].status).toBe("completed");
  });

  it("completeTask refreshes all tasks for recurring tasks", async () => {
    const recurringTask = {
      id: "task-1",
      title: "Recurring",
      status: "completed",
      priority: "none",
      recurrence: "daily",
    };
    taskApiMocks.completeTask.mockResolvedValue(recurringTask);
    taskApiMocks.listTasks.mockResolvedValue([
      { id: "task-1", title: "Recurring", status: "pending" },
    ]);

    render(
      <TaskProvider>
        <TestConsumer />
      </TaskProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });

    // Reset call count after initial mount fetch
    taskApiMocks.listTasks.mockClear();
    taskApiMocks.listTasks.mockResolvedValue([
      { id: "task-1", title: "Recurring (next)", status: "pending" },
    ]);

    await act(async () => {
      screen.getByTestId("complete").click();
    });

    // Should have called listTasks again (refreshTasks) because of recurrence
    expect(taskApiMocks.listTasks).toHaveBeenCalled();
  });

  it("keeps a recurring completion committed when follow-up reconciliation fails", async () => {
    const existingTask = { id: "task-1", title: "Recurring", status: "pending", priority: "none" };
    const completedTask = { ...existingTask, status: "completed", recurrence: "daily" };
    taskApiMocks.listTasks.mockResolvedValueOnce([existingTask]);
    taskApiMocks.completeTask.mockResolvedValue(completedTask);

    render(
      <TaskProvider>
        <TestConsumer />
      </TaskProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("has-loaded")).toHaveTextContent("true"));
    taskApiMocks.listTasks.mockRejectedValueOnce(new Error("reconciliation unavailable"));

    await act(async () => {
      screen.getByTestId("complete").click();
    });

    expect(screen.getByTestId("outcome")).toHaveTextContent('"state":"durably-acknowledged"');
    expect(screen.getByTestId("refresh-error")).toHaveTextContent("reconciliation unavailable");
    expect(JSON.parse(screen.getByTestId("tasks").textContent!)[0].status).toBe("completed");
  });

  it("deleteTask calls api and removes task from state", async () => {
    const existingTask = { id: "task-1", title: "Task", status: "pending", priority: "none" };
    taskApiMocks.listTasks.mockResolvedValue([existingTask]);

    render(
      <TaskProvider>
        <TestConsumer />
      </TaskProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("task-count").textContent).toBe("1");
    });

    await act(async () => {
      screen.getByTestId("delete").click();
    });

    expect(taskApiMocks.deleteTask).toHaveBeenCalledWith("task-1");
    expect(screen.getByTestId("task-count").textContent).toBe("0");
  });

  it("deleteTask sets error on api failure", async () => {
    taskApiMocks.deleteTask.mockRejectedValue(new Error("Delete failed"));

    render(
      <TaskProvider>
        <TestConsumer />
      </TaskProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });

    await act(async () => {
      screen.getByTestId("delete").click();
    });

    expect(screen.getByTestId("load-error").textContent).toBe("null");
    expect(screen.getByTestId("refresh-error").textContent).toBe("null");
    expect(screen.getByTestId("outcome").textContent).toContain('"state":"failed"');
    expect(screen.getByTestId("outcome").textContent).toContain('"operation":"tasks.delete"');
  });

  it("retains the last task snapshot when a later refresh fails", async () => {
    const existingTask = { id: "t1", title: "Retained task", status: "pending" };
    taskApiMocks.listTasks.mockResolvedValueOnce([existingTask]);

    render(
      <TaskProvider>
        <TestConsumer />
      </TaskProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("task-count")).toHaveTextContent("1"));
    taskApiMocks.listTasks.mockRejectedValueOnce(new Error("refresh offline"));

    await act(async () => {
      screen.getByTestId("refresh").click();
    });

    expect(screen.getByTestId("has-loaded")).toHaveTextContent("true");
    expect(screen.getByTestId("task-count")).toHaveTextContent("1");
    expect(screen.getByTestId("load-error")).toHaveTextContent("null");
    expect(screen.getByTestId("refresh-error")).toHaveTextContent("refresh offline");
  });

  it("applies only the latest overlapping refresh response", async () => {
    taskApiMocks.listTasks.mockResolvedValueOnce([]);
    render(
      <TaskProvider>
        <TestConsumer />
      </TaskProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("has-loaded")).toHaveTextContent("true"));

    let resolveOlder!: (tasks: unknown[]) => void;
    let resolveNewer!: (tasks: unknown[]) => void;
    taskApiMocks.listTasks
      .mockImplementationOnce(() => new Promise((resolve) => (resolveOlder = resolve)))
      .mockImplementationOnce(() => new Promise((resolve) => (resolveNewer = resolve)));

    act(() => {
      screen.getByTestId("refresh").click();
      screen.getByTestId("refresh").click();
    });
    await act(async () => {
      resolveNewer([{ id: "new", title: "Newest", status: "pending" }]);
    });
    await act(async () => {
      resolveOlder([{ id: "old", title: "Stale", status: "pending" }]);
    });

    expect(JSON.parse(screen.getByTestId("tasks").textContent!)).toEqual([
      expect.objectContaining({ id: "new" }),
    ]);
  });

  it("does not let a refresh started before a mutation overwrite the new state", async () => {
    const existing = { id: "task-1", title: "Before", status: "pending", priority: "none" };
    taskApiMocks.listTasks.mockResolvedValueOnce([existing]);
    render(
      <TaskProvider>
        <TestConsumer />
      </TaskProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("has-loaded")).toHaveTextContent("true"));

    let resolveStale!: (tasks: unknown[]) => void;
    taskApiMocks.listTasks.mockImplementationOnce(
      () => new Promise((resolve) => (resolveStale = resolve)),
    );
    act(() => screen.getByTestId("refresh").click());
    await act(async () => screen.getByTestId("update").click());
    await act(async () => resolveStale([existing]));

    expect(JSON.parse(screen.getByTestId("tasks").textContent!)[0].title).toBe("Updated task");
    expect(screen.getByTestId("refresh-error")).toHaveTextContent("null");
  });

  it("does not let a refresh started before a mutation report a stale failure", async () => {
    const existing = { id: "task-1", title: "Before", status: "pending", priority: "none" };
    taskApiMocks.listTasks.mockResolvedValueOnce([existing]);
    render(
      <TaskProvider>
        <TestConsumer />
      </TaskProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("has-loaded")).toHaveTextContent("true"));

    let rejectStale!: (error: Error) => void;
    taskApiMocks.listTasks.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (rejectStale = reject)),
    );
    act(() => screen.getByTestId("refresh").click());
    await act(async () => screen.getByTestId("update").click());
    await act(async () => rejectStale(new Error("stale refresh failed")));

    expect(JSON.parse(screen.getByTestId("tasks").textContent!)[0].title).toBe("Updated task");
    expect(screen.getByTestId("refresh-error")).toHaveTextContent("null");
    expect(screen.getByTestId("loading")).toHaveTextContent("false");
  });

  it("refreshTasks reloads tasks from api", async () => {
    taskApiMocks.listTasks.mockResolvedValue([]);

    render(
      <TaskProvider>
        <TestConsumer />
      </TaskProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });

    taskApiMocks.listTasks.mockResolvedValue([
      { id: "t1", title: "Refreshed task", status: "pending" },
    ]);

    await act(async () => {
      screen.getByTestId("refresh").click();
    });

    await waitFor(() => {
      expect(screen.getByTestId("task-count").textContent).toBe("1");
    });
  });
});
