import { describe, it, expect, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConfirmDialog } from "../../src/ui/components/ConfirmDialog.js";
import { FocusMode } from "../../src/ui/components/FocusMode.js";
import { Toast } from "../../src/ui/components/Toast.js";
import { RecoveryNoticeProvider } from "../../src/ui/context/RecoveryNoticeContext.js";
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

  it("keeps Escape, N, and P available while Focus Mode buttons have actual focus", async () => {
    const user = userEvent.setup();
    const onComplete = vi.fn();
    const onClose = vi.fn();
    const tasks = [
      makeTask({ id: "t1", title: "First" }),
      makeTask({ id: "t2", title: "Second" }),
      makeTask({ id: "t3", title: "Third" }),
    ];
    render(<FocusMode tasks={tasks} onComplete={onComplete} onClose={onClose} />);

    const exit = screen.getByRole("button", { name: "Exit focus mode" });
    exit.focus();
    await user.keyboard("n");
    expect(screen.getByText("Second")).toBeInTheDocument();

    const complete = screen.getByRole("button", { name: "Complete" });
    complete.focus();
    await user.keyboard("p");
    expect(screen.getByText("First")).toBeInTheDocument();

    const skip = screen.getByRole("button", { name: "Skip to next task" });
    skip.focus();
    await user.keyboard("n");
    expect(screen.getByText("Second")).toBeInTheDocument();

    const previous = screen.getByRole("button", { name: "Previous task" });
    previous.focus();
    await user.keyboard("p");
    expect(screen.getByText("First")).toBeInTheDocument();

    skip.focus();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("leaves Space activation on Exit, Complete, Previous, and Skip to the native buttons", async () => {
    const user = userEvent.setup();
    const first = makeTask({ id: "t1", title: "First" });
    const tasks = [first, makeTask({ id: "t2", title: "Second" })];
    const onComplete = vi.fn().mockResolvedValue({
      state: "durably-acknowledged",
      operation: "tasks.complete",
      committed: true,
      durablyAcknowledged: true,
      value: first,
    });
    const onClose = vi.fn();
    render(<FocusMode tasks={tasks} onComplete={onComplete} onClose={onClose} />);

    const complete = screen.getByRole("button", { name: "Complete" });
    let completeKeydownDefaultPrevented: boolean | undefined;
    const observeCompleteKeydown = (event: KeyboardEvent) => {
      if (event.key === " " && event.target === complete) {
        completeKeydownDefaultPrevented = event.defaultPrevented;
      }
    };
    document.addEventListener("keydown", observeCompleteKeydown);
    complete.focus();
    await user.keyboard(" ");
    document.removeEventListener("keydown", observeCompleteKeydown);
    expect(completeKeydownDefaultPrevented).toBe(false);
    expect(onComplete).toHaveBeenCalledWith("t1");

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
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("lets a real portaled Toast action own Space without completing the focused task", async () => {
    const user = userEvent.setup();
    const onComplete = vi.fn();
    const onToastAction = vi.fn();
    render(
      <RecoveryNoticeProvider>
        <FocusMode tasks={[makeTask()]} onComplete={onComplete} onClose={vi.fn()} />
        <Toast
          id="focus-toast"
          message="Undone: task update"
          actionLabel="Redo"
          onAction={onToastAction}
          onDismiss={vi.fn()}
        />
      </RecoveryNoticeProvider>,
    );

    const focusMode = screen.getByRole("dialog", { name: "Focus mode" });
    const toastAction = screen.getByRole("button", { name: "Redo" });
    await waitFor(() => expect(focusMode).toContainElement(screen.getByRole("alert")));

    toastAction.focus();
    await user.keyboard(" ");

    expect(onToastAction).toHaveBeenCalledTimes(1);
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("does not claim shortcuts owned by a topmost nested modal", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onCancel = vi.fn();
    const tasks = [makeTask({ id: "t1", title: "First" }), makeTask({ id: "t2", title: "Second" })];
    render(
      <>
        <FocusMode tasks={tasks} onComplete={vi.fn()} onClose={onClose} />
        <ConfirmDialog
          open
          title="Nested confirmation"
          message="Keep Focus Mode behind this dialog."
          onConfirm={vi.fn()}
          onCancel={onCancel}
        />
      </>,
    );

    const nestedAction = screen.getByRole("button", { name: "Delete" });
    expect(nestedAction).toHaveFocus();
    await user.keyboard("np{Escape}");

    expect(screen.getByText("First")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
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

  it("ignores modified, repeated, and composing Space but preserves a real noninteractive origin", async () => {
    const user = userEvent.setup();
    const onComplete = vi.fn();
    render(<FocusMode tasks={[makeTask()]} onComplete={onComplete} onClose={vi.fn()} />);

    const canvas = document.createElement("canvas");
    canvas.tabIndex = -1;
    screen.getByRole("dialog", { name: "Focus mode" }).appendChild(canvas);
    canvas.focus();
    expect(canvas).toHaveFocus();

    for (const event of [
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
      { shiftKey: true },
      { repeat: true },
      { isComposing: true },
    ]) {
      fireEvent.keyDown(canvas, { key: " ", ...event });
    }
    expect(onComplete).not.toHaveBeenCalled();

    await user.keyboard(" ");
    expect(onComplete).toHaveBeenCalledTimes(1);
    canvas.remove();
  });

  it("respects canceled and composing shortcuts from an actual focused Focus Mode control", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const tasks = [makeTask({ id: "t1", title: "First" }), makeTask({ id: "t2", title: "Second" })];
    render(<FocusMode tasks={tasks} onComplete={vi.fn()} onClose={onClose} />);

    const exit = screen.getByRole("button", { name: "Exit focus mode" });
    exit.focus();
    exit.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
    await user.keyboard("n");
    fireEvent.keyDown(exit, { key: "n", isComposing: true });
    fireEvent.keyDown(exit, { key: "n", repeat: true });
    fireEvent.keyDown(exit, { key: "Escape", ctrlKey: true });

    expect(screen.getByText("First")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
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

  it("keeps deferred completion focus in the exact topmost trap while controls disable", async () => {
    const user = userEvent.setup();
    let resolveCompletion!: (outcome: TaskMutationOutcome<Task>) => void;
    const completion = new Promise<TaskMutationOutcome<Task>>((resolve) => {
      resolveCompletion = resolve;
    });
    const onComplete = vi.fn(() => completion);
    const tasks = [makeTask(), makeTask({ id: "t2", title: "Second" })];
    const nestedProps = {
      title: "Deferred nested confirmation",
      message: "This trap must retain focus.",
      onConfirm: vi.fn(),
      onCancel: vi.fn(),
    };
    const { rerender } = render(
      <>
        <FocusMode tasks={tasks} onComplete={onComplete} onClose={vi.fn()} />
        <ConfirmDialog open={false} {...nestedProps} />
      </>,
    );

    await user.click(screen.getByRole("button", { name: "Complete" }));
    const focusMode = screen.getByRole("dialog", { name: "Focus mode" });
    expect(focusMode).toHaveAttribute("aria-busy", "true");
    expect(focusMode).toHaveFocus();

    await user.tab();
    expect(focusMode).toHaveFocus();
    await user.tab({ shift: true });
    expect(focusMode).toHaveFocus();

    rerender(
      <>
        <FocusMode tasks={tasks} onComplete={onComplete} onClose={vi.fn()} />
        <ConfirmDialog open {...nestedProps} />
      </>,
    );
    const nested = screen.getByRole("dialog", { name: "Deferred nested confirmation" });
    const confirm = screen.getByRole("button", { name: "Delete" });
    expect(confirm).toHaveFocus();

    await user.tab();
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveFocus();
    expect(focusMode).not.toHaveFocus();

    await act(async () =>
      resolveCompletion({
        state: "durably-acknowledged",
        operation: "tasks.complete",
        committed: true,
        durablyAcknowledged: true,
        value: tasks[0],
      }),
    );
    expect(nested).toContainElement(document.activeElement as HTMLElement);
    expect(cancel).toHaveFocus();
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

  it("exposes completed and pending sub-task state as text to assistive technology", () => {
    const tasks = [
      makeTask({
        children: [
          makeTask({ id: "done", title: "Finished child", status: "completed" }),
          makeTask({ id: "todo", title: "Waiting child", status: "pending" }),
        ],
      }),
    ];
    render(<FocusMode tasks={tasks} onComplete={vi.fn()} onClose={vi.fn()} />);

    const list = screen.getByRole("list", { name: "Sub-tasks" });
    expect(list).toBeInTheDocument();
    expect(screen.getByText("Completed sub-task:")).toHaveClass("sr-only");
    expect(screen.getByText("Pending sub-task:")).toHaveClass("sr-only");
    expect(screen.getByText("Finished child").closest("li")).toHaveTextContent(
      "Completed sub-task: Finished child",
    );
    expect(screen.getByText("Waiting child").closest("li")).toHaveTextContent(
      "Pending sub-task: Waiting child",
    );
  });

  it("uses a viewport-clamped scroll surface and stacks its actions on narrow layouts", () => {
    render(<FocusMode tasks={[makeTask()]} onComplete={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByRole("dialog", { name: "Focus mode" })).toHaveClass(
      "h-dvh",
      "max-h-dvh",
      "max-w-[100vw]",
      "overflow-y-auto",
    );
    const previous = screen.getByRole("button", { name: "Previous task" });
    const footer = previous.parentElement;
    expect(footer).toHaveClass("flex-col", "sm:flex-row");
    for (const action of [
      previous,
      screen.getByRole("button", { name: "Complete" }),
      screen.getByRole("button", { name: "Skip to next task" }),
    ]) {
      expect(action).toHaveClass("w-full", "sm:w-auto");
    }
  });

  it("shows keyboard hints", () => {
    const tasks = [makeTask()];
    render(<FocusMode tasks={tasks} onComplete={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText("Space")).toBeDefined();
    expect(screen.getByText("Esc")).toBeDefined();
  });
});
