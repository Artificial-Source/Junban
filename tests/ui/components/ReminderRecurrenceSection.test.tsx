import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Task } from "../../../src/core/types.js";

const settingsMock = vi.hoisted(() => ({ offset: "30" }));
vi.mock("../../../src/ui/context/SettingsContext.js", () => ({
  useGeneralSettings: () => ({
    settings: { notif_default_offset: settingsMock.offset },
  }),
}));

import { ReminderRecurrenceSection } from "../../../src/ui/components/task-metadata/ReminderRecurrenceSection.js";

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: "task-1",
    title: "Timed task",
    description: null,
    status: "pending",
    priority: null,
    dueDate: "2026-08-12T15:00:00.000Z",
    dueTime: true,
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
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("ReminderRecurrenceSection reminder editor", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-08-01T12:00:00.000Z");
    settingsMock.offset = "30";
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("defaults a new reminder from a timed due instant minus the validated setting", () => {
    const onUpdate = vi.fn();
    render(<ReminderRecurrenceSection task={task()} onUpdate={onUpdate} />);

    fireEvent.click(screen.getByRole("button", { name: "Set reminder" }));
    expect(onUpdate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenCalledWith("task-1", {
      remindAt: "2026-08-12T14:30:00.000Z",
    });
  });

  it("does not replace an existing reminder with a due-date default", () => {
    const onUpdate = vi.fn();
    render(
      <ReminderRecurrenceSection
        task={task({ remindAt: "2026-08-10T09:15:00.000Z" })}
        onUpdate={onUpdate}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Edit reminder" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    expect(onUpdate).toHaveBeenCalledWith("task-1", {
      remindAt: "2026-08-10T09:15:00.000Z",
    });
  });

  it("keeps a rejected reminder draft open with local feedback", async () => {
    const onUpdate = vi.fn().mockResolvedValue({
      state: "failed",
      operation: "tasks.update",
      committed: false,
      message: "Reminder update rejected",
      retryable: true,
    });
    render(<ReminderRecurrenceSection task={task()} onUpdate={onUpdate} />);

    fireEvent.click(screen.getByRole("button", { name: "Set reminder" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    });

    expect(screen.getByRole("alert")).toHaveTextContent("Reminder update rejected");
    expect(screen.getByRole("dialog", { name: "Choose date and time" })).toBeInTheDocument();
  });

  it("falls back to a future time when the task has no due datetime", () => {
    const onUpdate = vi.fn();
    render(
      <ReminderRecurrenceSection
        task={task({ dueDate: "2026-08-12T00:00:00.000Z", dueTime: false })}
        onUpdate={onUpdate}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Set reminder" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    const remindAt = onUpdate.mock.calls[0][1].remindAt as string;
    expect(Date.parse(remindAt)).toBeGreaterThan(Date.now());
    expect(remindAt).toBe("2026-08-01T13:00:00.000Z");
  });
});
