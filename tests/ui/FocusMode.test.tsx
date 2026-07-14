import { describe, it, expect, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FocusMode } from "../../src/ui/components/FocusMode.js";
import type { Task } from "../../src/core/types.js";
import type { TaskMutationOutcome } from "../../src/ui/task-mutations.js";

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "t1",
    title: "Test Task",
    description: null,
    status: "pending",
    priority: null,
    dueDate: null,
    dueTime: false,
    completedAt: null,
    projectId: null,
    recurrence: null,
    parentId: null,
    tags: [],
    sortOrder: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("FocusMode", () => {
  it("renders current task title", () => {
    const tasks = [makeTask({ title: "My Important Task" })];
    render(<FocusMode tasks={tasks} onComplete={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText("My Important Task")).toBeDefined();
  });

  it("focuses the exit button and restores focus when unmounted", () => {
    const opener = document.createElement("button");
    opener.textContent = "Open focus mode";
    document.body.appendChild(opener);
    opener.focus();

    const tasks = [makeTask({ title: "My Important Task" })];
    const { unmount } = render(<FocusMode tasks={tasks} onComplete={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByRole("dialog")).toHaveAttribute("aria-modal", "true");
    expect(document.activeElement).toBe(screen.getByLabelText("Exit focus mode"));

    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("shows progress indicator", () => {
    const tasks = [
      makeTask({ id: "t1", title: "Task 1" }),
      makeTask({ id: "t2", title: "Task 2" }),
      makeTask({ id: "t3", title: "Task 3" }),
    ];
    render(<FocusMode tasks={tasks} onComplete={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText("1/3")).toBeDefined();
  });

  it("shows empty state when no tasks", () => {
    render(<FocusMode tasks={[]} onComplete={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText("All done!")).toBeDefined();
  });

  it("calls onClose when Escape is pressed", () => {
    const onClose = vi.fn();
    const tasks = [makeTask()];
    render(<FocusMode tasks={tasks} onComplete={vi.fn()} onClose={onClose} />);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls onComplete when Space is pressed", () => {
    const onComplete = vi.fn();
    const tasks = [makeTask({ id: "t1" })];
    render(<FocusMode tasks={tasks} onComplete={onComplete} onClose={vi.fn()} />);

    fireEvent.keyDown(document, { key: " " });
    expect(onComplete).toHaveBeenCalledWith("t1");
  });

  it("leaves Space activation on Exit, Previous, and Skip to the native buttons", async () => {
    const user = userEvent.setup();
    const onComplete = vi.fn();
    const onClose = vi.fn();
    const tasks = [makeTask({ id: "t1", title: "First" }), makeTask({ id: "t2", title: "Second" })];
    render(<FocusMode tasks={tasks} onComplete={onComplete} onClose={onClose} />);

    const skip = screen.getByRole("button", { name: "Skip to next task" });
    skip.focus();
    await user.keyboard(" ");
    expect(screen.getByText("Second")).toBeInTheDocument();

    const previous = screen.getByRole("button", { name: "Previous task" });
    previous.focus();
    await user.keyboard(" ");
    expect(screen.getByText("First")).toBeInTheDocument();

    const exit = screen.getByRole("button", { name: "Exit focus mode" });
    exit.focus();
    await user.keyboard(" ");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("lets a portaled control own Space without completing the focused task", async () => {
    const user = userEvent.setup();
    const onComplete = vi.fn();
    const onPortalAction = vi.fn();
    render(<FocusMode tasks={[makeTask()]} onComplete={onComplete} onClose={vi.fn()} />);

    const portalControl = document.createElement("button");
    portalControl.type = "button";
    portalControl.textContent = "Retry save";
    portalControl.addEventListener("click", onPortalAction);
    document.body.appendChild(portalControl);

    portalControl.focus();
    await user.keyboard(" ");

    expect(onPortalAction).toHaveBeenCalledTimes(1);
    expect(onComplete).not.toHaveBeenCalled();
    portalControl.remove();
  });

  it("ignores Space from editable and ARIA control origins", () => {
    const onComplete = vi.fn();
    render(<FocusMode tasks={[makeTask()]} onComplete={onComplete} onClose={vi.fn()} />);

    const origins = [
      document.createElement("input"),
      document.createElement("select"),
      document.createElement("textarea"),
      Object.assign(document.createElement("a"), { href: "#target" }),
      document.createElement("div"),
      document.createElement("div"),
    ];
    origins[4].setAttribute("contenteditable", "true");
    origins[5].setAttribute("role", "switch");

    for (const origin of origins) {
      document.body.appendChild(origin);
      fireEvent.keyDown(origin, { key: " " });
      origin.remove();
    }

    expect(onComplete).not.toHaveBeenCalled();
  });

  it("ignores modified, repeated, and composing Space but preserves the canvas shortcut", () => {
    const onComplete = vi.fn();
    render(<FocusMode tasks={[makeTask()]} onComplete={onComplete} onClose={vi.fn()} />);

    for (const event of [
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
      { shiftKey: true },
      { repeat: true },
      { isComposing: true },
    ]) {
      fireEvent.keyDown(document, { key: " ", ...event });
    }
    expect(onComplete).not.toHaveBeenCalled();

    const canvas = document.createElement("canvas");
    document.body.appendChild(canvas);
    fireEvent.keyDown(canvas, { key: " " });
    expect(onComplete).toHaveBeenCalledTimes(1);
    canvas.remove();
  });

  it("blocks navigation, close, and repeat completion while saving", async () => {
    let resolveCompletion!: (outcome: TaskMutationOutcome<Task>) => void;
    const completion = new Promise<TaskMutationOutcome<Task>>((resolve) => {
      resolveCompletion = resolve;
    });
    const onComplete = vi.fn(() => completion);
    const onClose = vi.fn();
    const onPendingChange = vi.fn();
    const tasks = [
      makeTask({ id: "t1", title: "First" }),
      makeTask({ id: "t2", title: "Middle" }),
      makeTask({ id: "t3", title: "Last" }),
    ];
    render(
      <FocusMode
        tasks={tasks}
        onComplete={onComplete}
        onClose={onClose}
        onPendingChange={onPendingChange}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Skip to next task" }));
    expect(screen.getByText("Middle")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Complete" }));

    expect(screen.getByRole("dialog")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toHaveTextContent("Saving completion");
    expect(screen.getByRole("button", { name: "Previous task" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Skip to next task" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Complete" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Exit focus mode" })).toBeDisabled();

    for (const key of [" ", "n", "p", "ArrowLeft", "ArrowRight", "Escape"]) {
      fireEvent.keyDown(document, { key });
    }
    fireEvent.click(screen.getByRole("button", { name: "Complete" }));
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText("Middle")).toBeInTheDocument();

    await act(async () =>
      resolveCompletion({
        state: "failed",
        operation: "tasks.complete",
        committed: false,
        message: "Completion rejected",
        retryable: true,
      }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Completion rejected");
    expect(screen.getByText("Middle")).toBeInTheDocument();
    expect(onPendingChange).toHaveBeenNthCalledWith(1, true);
    expect(onPendingChange).toHaveBeenLastCalledWith(false);
  });

  it("does not advance after a rejected completion and restores the action focus", async () => {
    const onComplete = vi.fn().mockResolvedValue({
      state: "failed",
      operation: "tasks.complete",
      committed: false,
      message: "Completion rejected",
      retryable: true,
    });
    const tasks = [
      makeTask({ id: "t1", title: "Stay here" }),
      makeTask({ id: "t2", title: "Not yet" }),
    ];
    render(<FocusMode tasks={tasks} onComplete={onComplete} onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Complete" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Completion rejected");
    expect(screen.getByText("Stay here")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Complete" })).toHaveFocus());
  });

  it("treats committed persistence-pending as applied exactly once", async () => {
    let resolveCompletion!: (outcome: TaskMutationOutcome<Task>) => void;
    const onComplete = vi.fn(
      () =>
        new Promise<TaskMutationOutcome<Task>>((resolve) => {
          resolveCompletion = resolve;
        }),
    );
    const first = makeTask({ id: "t1", title: "Applied once" });
    const second = makeTask({ id: "t2", title: "Next task" });
    const { rerender } = render(
      <FocusMode tasks={[first, second]} onComplete={onComplete} onClose={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Complete" }));
    fireEvent.keyDown(document, { key: " " });
    expect(onComplete).toHaveBeenCalledTimes(1);

    await act(async () =>
      resolveCompletion({
        state: "committed-persistence-pending",
        operation: "tasks.complete",
        committed: true,
        retryable: true,
        message: "Applied; saving is pending",
        value: first,
      }),
    );
    rerender(<FocusMode tasks={[second]} onComplete={onComplete} onClose={vi.fn()} />);

    expect(screen.getByText("Next task")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("uses semantic contrast for the priority badge and primary completion action", () => {
    const tasks = [makeTask({ priority: 2 })];
    render(<FocusMode tasks={tasks} onComplete={vi.fn()} onClose={vi.fn()} />);

    const badge = screen.getByTestId("focus-priority");
    expect(badge).toHaveTextContent("P2");
    expect(badge).toHaveClass(
      "border-accent-action",
      "bg-surface-tertiary",
      "text-on-surface-secondary",
    );
    expect(badge.querySelector('[aria-hidden="true"]')).toHaveClass("bg-priority-2");
    expect(screen.getByRole("button", { name: "Complete" })).toHaveClass(
      "bg-accent-action",
      "text-on-accent-action",
    );
  });

  it("shows tags", () => {
    const tasks = [
      makeTask({
        tags: [
          { id: "tag1", name: "urgent", color: "#f00" },
          { id: "tag2", name: "work", color: "#0f0" },
        ],
      }),
    ];
    render(<FocusMode tasks={tasks} onComplete={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText("#urgent")).toBeDefined();
    expect(screen.getByText("#work")).toBeDefined();
  });

  it("shows keyboard hints", () => {
    const tasks = [makeTask()];
    render(<FocusMode tasks={tasks} onComplete={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText("Space")).toBeDefined();
    expect(screen.getByText("Esc")).toBeDefined();
  });
});
