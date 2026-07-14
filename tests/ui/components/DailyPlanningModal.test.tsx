import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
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
