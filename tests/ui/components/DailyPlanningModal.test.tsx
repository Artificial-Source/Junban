import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Task } from "../../../src/core/types.js";
import type { TaskMutationOutcome } from "../../../src/ui/task-mutations.js";

vi.mock("../../../src/utils/format-date.js", () => ({
  toDateKey: () => "2026-07-13",
}));

vi.mock("../../../src/ui/context/SettingsContext.js", () => ({
  useGeneralSettings: () => ({ settings: { daily_capacity_minutes: "480" } }),
}));

import { DailyPlanningModal } from "../../../src/ui/components/DailyPlanningModal.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function todayTask(): Task {
  return {
    id: "t1",
    title: "Plan me",
    description: null,
    status: "pending",
    priority: null,
    dueDate: "2026-07-13T00:00:00.000Z",
    dueTime: false,
    completedAt: null,
    projectId: null,
    recurrence: null,
    parentId: null,
    remindAt: null,
    estimatedMinutes: 15,
    actualMinutes: null,
    deadline: null,
    isSomeday: false,
    sectionId: null,
    dreadLevel: null,
    tags: [],
    sortOrder: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("DailyPlanningModal mutation outcomes", () => {
  it("does not finish or close when an estimate update is rejected", async () => {
    const onComplete = vi.fn();
    const onUpdateTask = vi.fn().mockResolvedValue({
      state: "failed",
      operation: "tasks.update",
      committed: false,
      message: "Plan update rejected",
      retryable: true,
    });
    render(
      <DailyPlanningModal
        open
        onComplete={onComplete}
        tasks={[todayTask()]}
        projects={[]}
        onUpdateTask={onUpdateTask}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "45" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Start My Day" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Plan update rejected");
    expect(onComplete).not.toHaveBeenCalled();
    expect(screen.getByText("Ready!")).toBeInTheDocument();
  });
});

describe("DailyPlanningModal accessibility", () => {
  it("renders as a named aria-modal dialog", () => {
    render(
      <DailyPlanningModal
        open
        onComplete={vi.fn()}
        tasks={[todayTask()]}
        projects={[]}
        onUpdateTask={vi.fn()}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "Review Overdue" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("aria-labelledby", "daily-planning-title");
  });

  it("renders its backdrop in the root document body", () => {
    render(
      <div className="animate-fade-in">
        <DailyPlanningModal
          open
          onComplete={vi.fn()}
          tasks={[todayTask()]}
          projects={[]}
          onUpdateTask={vi.fn()}
        />
      </div>,
    );

    expect(screen.getByTestId("daily-planning-backdrop").parentElement).toBe(document.body);
  });

  it("focuses the primary action and traps Tab inside the dialog", async () => {
    const user = userEvent.setup();
    render(
      <>
        <button>Outside</button>
        <DailyPlanningModal
          open
          onComplete={vi.fn()}
          tasks={[todayTask()]}
          projects={[]}
          onUpdateTask={vi.fn()}
        />
      </>,
    );

    const next = screen.getByRole("button", { name: "Next" });
    const skip = screen.getByRole("button", { name: "Skip" });
    expect(next).toHaveFocus();

    await user.tab();
    expect(skip).toHaveFocus();

    await user.tab();
    expect(next).toHaveFocus();

    await user.tab({ shift: true });
    expect(skip).toHaveFocus();

    await user.tab({ shift: true });
    expect(next).toHaveFocus();
  });

  it("ignores Escape and backdrop events while a nested focus trap is topmost", () => {
    const onComplete = vi.fn();
    render(
      <>
        <DailyPlanningModal
          open
          onComplete={onComplete}
          tasks={[todayTask()]}
          projects={[]}
          onUpdateTask={vi.fn()}
        />
        <div
          role="dialog"
          aria-label="Nested dialog"
          data-focus-trap-active="true"
          style={{ position: "fixed", zIndex: 60 }}
        >
          <button>Nested action</button>
        </div>
      </>,
    );

    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(screen.getByTestId("daily-planning-backdrop"));
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("closes on Escape when no mutation is pending", () => {
    const onComplete = vi.fn();
    render(
      <DailyPlanningModal
        open
        onComplete={onComplete}
        tasks={[todayTask()]}
        projects={[]}
        onUpdateTask={vi.fn()}
      />,
    );

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("does not close on Escape while a mutation is pending", async () => {
    const onComplete = vi.fn();
    const onUpdateTask = vi.fn(
      () => new Promise((resolve) => setTimeout(resolve, 1000)) as Promise<unknown>,
    );
    render(
      <DailyPlanningModal
        open
        onComplete={onComplete}
        tasks={[
          {
            ...todayTask(),
            dueDate: "2026-07-12T00:00:00.000Z",
            status: "pending",
          },
        ]}
        projects={[]}
        onUpdateTask={onUpdateTask as (id: string, updates: unknown) => Promise<unknown>}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Reschedule to today" }));
    await waitFor(() => expect(screen.getByRole("dialog")).toHaveAttribute("aria-busy", "true"));

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onComplete).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Save in progress. Wait for it to finish before closing the daily plan.",
    );
  });

  it("blocks route and unload unmounts and retains a late rejected outcome for retry", async () => {
    const pendingOutcome = deferred<TaskMutationOutcome<Task>>();
    const onUpdateTask = vi
      .fn()
      .mockImplementationOnce(() => pendingOutcome.promise)
      .mockResolvedValue({
        state: "durably-acknowledged",
        operation: "tasks.update",
        committed: true,
        value: todayTask(),
      });
    let navigationBlocker: (() => boolean) | undefined;
    const registerNavigationBlocker = vi.fn((blocker: () => boolean) => {
      navigationBlocker = blocker;
      return () => undefined;
    });
    const props = {
      onComplete: vi.fn(),
      tasks: [
        {
          ...todayTask(),
          dueDate: "2026-07-12T00:00:00.000Z",
        },
      ],
      projects: [],
      onUpdateTask,
      registerNavigationBlocker,
    };
    const { rerender } = render(<DailyPlanningModal open {...props} />);

    const reschedule = screen.getByRole("button", { name: "Reschedule to today" });
    fireEvent.click(reschedule);
    await waitFor(() => expect(screen.getByRole("dialog")).toHaveAttribute("aria-busy", "true"));

    let navigationBlocked = false;
    act(() => {
      navigationBlocked = navigationBlocker?.() ?? false;
    });
    expect(navigationBlocked).toBe(true);
    expect(screen.getByRole("alert")).toHaveTextContent("Save in progress");
    const beforeUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(beforeUnload);
    expect(beforeUnload.defaultPrevented).toBe(true);

    rerender(<DailyPlanningModal open={false} {...props} />);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    pendingOutcome.resolve({
      state: "failed",
      operation: "tasks.update",
      committed: false,
      message: "Late planning rejection",
      retryable: true,
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("Late planning rejection");
    await waitFor(() => expect(reschedule).toHaveFocus());
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    fireEvent.click(reschedule);
    await waitFor(() => expect(onUpdateTask).toHaveBeenCalledTimes(2));
  });

  it("restores focus to the trigger when closed", () => {
    const { rerender } = render(
      <>
        <button>Open</button>
        <DailyPlanningModal
          open={false}
          onComplete={vi.fn()}
          tasks={[todayTask()]}
          projects={[]}
          onUpdateTask={vi.fn()}
        />
      </>,
    );

    const opener = screen.getByRole("button", { name: "Open" });
    opener.focus();

    rerender(
      <>
        <button>Open</button>
        <DailyPlanningModal
          open
          onComplete={vi.fn()}
          tasks={[todayTask()]}
          projects={[]}
          onUpdateTask={vi.fn()}
        />
      </>,
    );

    expect(screen.getByRole("button", { name: "Next" })).toHaveFocus();

    rerender(
      <>
        <button>Open</button>
        <DailyPlanningModal
          open={false}
          onComplete={vi.fn()}
          tasks={[todayTask()]}
          projects={[]}
          onUpdateTask={vi.fn()}
        />
      </>,
    );

    expect(opener).toHaveFocus();
  });

  it("disables controls and marks aria-busy while a mutation is pending", async () => {
    const onUpdateTask = vi.fn(
      () => new Promise((resolve) => setTimeout(resolve, 1000)) as Promise<unknown>,
    );
    render(
      <DailyPlanningModal
        open
        onComplete={vi.fn()}
        tasks={[
          {
            ...todayTask(),
            dueDate: "2026-07-12T00:00:00.000Z",
            status: "pending",
          },
        ]}
        projects={[]}
        onUpdateTask={onUpdateTask as (id: string, updates: unknown) => Promise<unknown>}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Reschedule to today" }));
    const dialog = screen.getByRole("dialog");
    await waitFor(() => expect(dialog).toHaveAttribute("aria-busy", "true"));

    const skipButtons = screen.getAllByRole("button", { name: "Skip" });
    expect(skipButtons[skipButtons.length - 1]).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  });

  it("shows task-scoped retryable error feedback after rejection", async () => {
    const onUpdateTask = vi.fn().mockResolvedValue({
      state: "failed",
      operation: "tasks.update",
      committed: false,
      message: "Reschedule failed",
      retryable: true,
    });
    render(
      <DailyPlanningModal
        open
        onComplete={vi.fn()}
        tasks={[
          {
            ...todayTask(),
            dueDate: "2026-07-12T00:00:00.000Z",
            status: "pending",
          },
        ]}
        projects={[]}
        onUpdateTask={onUpdateTask}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Reschedule to today" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Reschedule failed");
  });

  it("treats committed-persistence-pending as applied", async () => {
    const onUpdateTask = vi.fn().mockResolvedValue({
      state: "committed-persistence-pending",
      operation: "tasks.update",
      committed: true,
      durablyAcknowledged: false,
      value: {},
      message: "Persisting",
      retryable: false,
    });
    render(
      <DailyPlanningModal
        open
        onComplete={vi.fn()}
        tasks={[
          {
            ...todayTask(),
            dueDate: "2026-07-12T00:00:00.000Z",
            status: "pending",
          },
        ]}
        projects={[]}
        onUpdateTask={onUpdateTask}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Reschedule to today" }));
    await waitFor(() => expect(screen.getByRole("dialog")).not.toHaveAttribute("aria-busy"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("rejects delayed duplicate activation while a mutation is in flight", async () => {
    const onUpdateTask = vi.fn(
      () => new Promise((resolve) => setTimeout(resolve, 200)) as Promise<unknown>,
    );
    render(
      <DailyPlanningModal
        open
        onComplete={vi.fn()}
        tasks={[
          {
            ...todayTask(),
            dueDate: "2026-07-12T00:00:00.000Z",
            status: "pending",
          },
        ]}
        projects={[]}
        onUpdateTask={onUpdateTask as (id: string, updates: unknown) => Promise<unknown>}
      />,
    );

    const reschedule = screen.getByRole("button", { name: "Reschedule to today" });
    fireEvent.click(reschedule);
    fireEvent.click(reschedule);
    fireEvent.click(reschedule);

    await waitFor(() => expect(onUpdateTask).toHaveBeenCalledTimes(1));
  });

  it("closes on backdrop click when no mutation is pending", () => {
    const onComplete = vi.fn();
    render(
      <DailyPlanningModal
        open
        onComplete={onComplete}
        tasks={[todayTask()]}
        projects={[]}
        onUpdateTask={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId("daily-planning-backdrop"));
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("uses a dynamic viewport scroll surface and wraps long content", () => {
    render(
      <DailyPlanningModal
        open
        onComplete={vi.fn()}
        tasks={[
          {
            ...todayTask(),
            dueDate: "2026-07-12T00:00:00.000Z",
            title: "A planning task title that must wrap safely without pushing actions away",
          },
        ]}
        projects={[]}
        onUpdateTask={vi.fn()}
      />,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog.className).toContain("max-h-[calc(100dvh-1rem)]");
    expect(dialog.className).toContain("overflow-y-auto");
    expect(dialog.className).toContain("overscroll-contain");
    expect(screen.getByText(/A planning task title that must wrap safely/).className).toContain(
      "break-words",
    );
  });

  it("gives each estimate input a task-specific accessible name", () => {
    render(
      <DailyPlanningModal
        open
        onComplete={vi.fn()}
        tasks={[todayTask()]}
        projects={[]}
        onUpdateTask={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(
      screen.getByRole("spinbutton", { name: "Estimated minutes for Plan me" }),
    ).toBeInTheDocument();
  });
});
