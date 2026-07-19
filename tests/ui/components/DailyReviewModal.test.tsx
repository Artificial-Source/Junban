import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Task } from "../../../src/core/types.js";

vi.mock("../../../src/utils/format-date.js", () => ({
  toDateKey: () => "2026-07-13",
}));

import { DailyReviewModal } from "../../../src/ui/components/DailyReviewModal.js";

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "t1",
    title: "Review task",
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
    estimatedMinutes: null,
    actualMinutes: null,
    deadline: null,
    isSomeday: false,
    sectionId: null,
    dreadLevel: null,
    tags: [],
    sortOrder: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("DailyReviewModal accessibility", () => {
  it("renders as a named aria-modal dialog", () => {
    render(
      <DailyReviewModal
        open
        onComplete={vi.fn()}
        tasks={[makeTask()]}
        onUpdateTask={vi.fn()}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "Today's Wins" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("aria-labelledby", "daily-review-title");
  });

  it("focuses the primary action and traps Tab inside the dialog", async () => {
    const user = userEvent.setup();
    render(
      <>
        <button>Outside</button>
        <DailyReviewModal
          open
          onComplete={vi.fn()}
          tasks={[makeTask()]}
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
      <DailyReviewModal
        open
        onComplete={onComplete}
        tasks={[makeTask()]}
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
      <DailyReviewModal
        open
        onComplete={onComplete}
        tasks={[makeTask()]}
        onUpdateTask={onUpdateTask as (id: string, updates: unknown) => Promise<unknown>}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: /Move to Tomorrow/i }));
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
        <DailyReviewModal
          open={false}
          onComplete={vi.fn()}
          tasks={[makeTask()]}
          onUpdateTask={vi.fn()}
        />
      </>,
    );

    const opener = screen.getByRole("button", { name: "Open" });
    opener.focus();

    rerender(
      <>
        <button>Open</button>
        <DailyReviewModal
          open
          onComplete={vi.fn()}
          tasks={[makeTask()]}
          onUpdateTask={vi.fn()}
        />
      </>,
    );

    expect(screen.getByRole("button", { name: "Next" })).toHaveFocus();

    rerender(
      <>
        <button>Open</button>
        <DailyReviewModal
          open={false}
          onComplete={vi.fn()}
          tasks={[makeTask()]}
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
      <DailyReviewModal
        open
        onComplete={vi.fn()}
        tasks={[makeTask()]}
        onUpdateTask={onUpdateTask as (id: string, updates: unknown) => Promise<unknown>}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: /Move to Tomorrow/i }));
    const dialog = screen.getByRole("dialog");
    await waitFor(() => expect(dialog).toHaveAttribute("aria-busy", "true"));

    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  });

  it("shows task-scoped retryable error feedback after rejection", async () => {
    const onUpdateTask = vi.fn().mockResolvedValue({
      state: "failed",
      operation: "tasks.update",
      committed: false,
      message: "Move failed",
      retryable: true,
    });
    render(
      <DailyReviewModal
        open
        onComplete={vi.fn()}
        tasks={[makeTask()]}
        onUpdateTask={onUpdateTask}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: /Move to Tomorrow/i }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Move failed");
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
      <DailyReviewModal
        open
        onComplete={vi.fn()}
        tasks={[makeTask()]}
        onUpdateTask={onUpdateTask}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: /Move to Tomorrow/i }));
    await waitFor(() => expect(screen.getByRole("dialog")).not.toHaveAttribute("aria-busy"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("rejects delayed duplicate activation while a mutation is in flight", async () => {
    const onUpdateTask = vi.fn(
      () => new Promise((resolve) => setTimeout(resolve, 200)) as Promise<unknown>,
    );
    render(
      <DailyReviewModal
        open
        onComplete={vi.fn()}
        tasks={[makeTask()]}
        onUpdateTask={onUpdateTask as (id: string, updates: unknown) => Promise<unknown>}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    const move = screen.getByRole("button", { name: /Move to Tomorrow/i });
    fireEvent.click(move);
    fireEvent.click(move);
    fireEvent.click(move);

    await waitFor(() => expect(onUpdateTask).toHaveBeenCalledTimes(1));
  });

  it("closes on backdrop click when no mutation is pending", () => {
    const onComplete = vi.fn();
    render(
      <DailyReviewModal
        open
        onComplete={onComplete}
        tasks={[makeTask()]}
        onUpdateTask={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId("daily-review-backdrop"));
    expect(onComplete).toHaveBeenCalledTimes(1);
  });
});
