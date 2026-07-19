import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Task } from "../../../src/core/types.js";

vi.mock("../../../src/utils/format-date.js", () => ({
  toDateKey: () => "2026-07-13",
}));

vi.mock("../../../src/ui/context/SettingsContext.js", () => ({
  useGeneralSettings: () => ({ settings: { daily_capacity_minutes: "480" } }),
}));

import { DailyPlanningModal } from "../../../src/ui/components/DailyPlanningModal.js";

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
    await waitFor(() =>
      expect(screen.getByRole("dialog")).toHaveAttribute("aria-busy", "true"),
    );

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onComplete).not.toHaveBeenCalled();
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
});
