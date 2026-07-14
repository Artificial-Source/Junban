import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../../src/core/types.js";

vi.mock("lucide-react", () => ({
  X: (props: any) => <svg data-testid="x-icon" {...props} />,
  Link: (props: any) => <svg data-testid="link-icon" {...props} />,
}));

vi.mock("../../../src/ui/api/tasks.js", () => ({
  addTaskRelation: vi.fn(),
  removeTaskRelation: vi.fn(),
}));

import * as taskApi from "../../../src/ui/api/tasks.js";
import {
  TaskRelations,
  type TaskRelationsLoadState,
} from "../../../src/ui/components/task-detail/TaskRelations.js";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "task-1",
    title: "Primary task",
    description: null,
    status: "pending",
    priority: null,
    dueDate: null,
    dueTime: false,
    completedAt: null,
    projectId: null,
    recurrence: null,
    parentId: null,
    remindAt: null,
    tags: [],
    sortOrder: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function Harness({
  task = makeTask(),
  candidate = makeTask({ id: "task-2", title: "Related task" }),
  initialBlocks = [],
  initialBlockedBy = [],
  loadState = { status: "ready", scopeId: task.id, hasData: true, error: null },
  onRetryLoad = vi.fn(),
  onMutationPendingChange = vi.fn(),
}: {
  task?: Task;
  candidate?: Task;
  initialBlocks?: Task[];
  initialBlockedBy?: Task[];
  loadState?: TaskRelationsLoadState;
  onRetryLoad?: () => void;
  onMutationPendingChange?: (pending: boolean) => void;
}) {
  const [blocks, setBlocks] = useState(initialBlocks);
  const [blockedBy, setBlockedBy] = useState(initialBlockedBy);
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  return (
    <TaskRelations
      task={task}
      allTasks={[task, candidate]}
      relBlocks={blocks}
      setRelBlocks={setBlocks}
      relBlockedBy={blockedBy}
      setRelBlockedBy={setBlockedBy}
      loadState={loadState}
      onRetryLoad={onRetryLoad}
      relSearch={search}
      setRelSearch={setSearch}
      relSearchOpen={searchOpen}
      setRelSearchOpen={setSearchOpen}
      onMutationPendingChange={onMutationPendingChange}
    />
  );
}

describe("TaskRelations", () => {
  beforeEach(() => vi.clearAllMocks());

  it("awaits add, rejects repeat activation, reports failure, and focuses the exact retry", async () => {
    const save = deferred<void>();
    vi.mocked(taskApi.addTaskRelation).mockReturnValue(save.promise);
    const pendingChange = vi.fn();
    const { rerender } = render(<Harness onMutationPendingChange={pendingChange} />);

    fireEvent.click(screen.getByRole("button", { name: "Add relation" }));
    fireEvent.change(screen.getByLabelText("Search tasks to link"), {
      target: { value: "Related" },
    });
    const add = screen.getByRole("button", { name: "Add blocks relation to Related task" });
    fireEvent.click(add);
    fireEvent.click(add);

    expect(taskApi.addTaskRelation).toHaveBeenCalledTimes(1);
    expect(add).toBeDisabled();
    expect(add).toHaveAttribute("aria-busy", "true");
    expect(pendingChange).toHaveBeenCalledWith(true);

    await act(async () => save.reject(new Error("Cycle rejected")));

    expect(screen.getByRole("alert")).toHaveTextContent("Cycle rejected");
    expect(add).not.toBeDisabled();
    await waitFor(() => expect(add).toHaveFocus());
    expect(pendingChange).toHaveBeenLastCalledWith(false);

    rerender(<Harness task={makeTask({ priority: 1 })} onMutationPendingChange={pendingChange} />);
    expect(screen.getByLabelText("Search tasks to link")).toHaveValue("Related");
    expect(screen.getByRole("alert")).toHaveTextContent("Cycle rejected");
  });

  it("awaits remove and retains the relation with local retry focus on failure", async () => {
    vi.mocked(taskApi.removeTaskRelation).mockRejectedValue(new Error("Remove rejected"));
    const related = makeTask({ id: "task-2", title: "Related task" });
    render(<Harness initialBlocks={[related]} />);
    const remove = screen.getByRole("button", {
      name: "Remove blocks relation to Related task",
    });

    fireEvent.click(remove);

    expect(await screen.findByRole("alert")).toHaveTextContent("Remove rejected");
    expect(screen.getByText("Related task")).toBeInTheDocument();
    await waitFor(() => expect(remove).toHaveFocus());
  });

  it("retains last-known scoped data on refresh error and exposes Retry", () => {
    const related = makeTask({ id: "task-2", title: "Known relation" });
    const retry = vi.fn();
    render(
      <Harness
        initialBlocks={[related]}
        loadState={{ status: "error", scopeId: "task-1", hasData: true, error: "offline" }}
        onRetryLoad={retry}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("Showing the last known relations");
    expect(screen.getByText("Known relation")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry relations" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
