import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Task } from "../../../src/core/types.js";

vi.mock("lucide-react", () => ({
  Clock: (props: any) => <svg {...props} />,
  Circle: (props: any) => <svg {...props} />,
  CheckCircle2: (props: any) => <svg {...props} />,
  XCircle: (props: any) => <svg {...props} />,
}));

vi.mock("../../../src/ui/context/SettingsContext.js", () => ({
  useGeneralSettings: () => ({ settings: { eat_the_frog_enabled: "true" } }),
}));

import { DurationSection } from "../../../src/ui/components/task-metadata/DurationSection.js";
import { PriorityDreadSection } from "../../../src/ui/components/task-metadata/PriorityDreadSection.js";
import { StatusSection } from "../../../src/ui/components/task-metadata/StatusSection.js";

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: "t1",
    title: "Task",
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
    estimatedMinutes: 30,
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

const rejected = {
  state: "failed" as const,
  operation: "tasks.update" as const,
  committed: false as const,
  message: "Metadata rejected",
  retryable: true,
};

describe("task metadata mutation outcomes", () => {
  it("retains a rejected duration draft and restores focus", async () => {
    const onUpdate = vi.fn().mockResolvedValue(rejected);
    render(<DurationSection task={task()} onUpdate={onUpdate} />);
    const input = screen.getAllByRole("spinbutton")[0];
    fireEvent.change(input, { target: { value: "45" } });
    fireEvent.blur(input);

    expect(await screen.findByRole("alert")).toHaveTextContent("Metadata rejected");
    expect(input).toHaveValue(45);
    await waitFor(() => expect(input).toHaveFocus());
  });

  it("reports a rejected status update without changing the authoritative control", async () => {
    const onUpdate = vi.fn().mockResolvedValue(rejected);
    render(<StatusSection task={task()} onUpdate={onUpdate} />);
    fireEvent.click(screen.getByRole("button", { name: "Completed" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Metadata rejected");
    expect(onUpdate).toHaveBeenCalledWith("t1", expect.objectContaining({ status: "completed" }));
  });

  it("reports a rejected priority update and re-enables the controls", async () => {
    const onUpdate = vi.fn().mockResolvedValue(rejected);
    render(<PriorityDreadSection task={task()} onUpdate={onUpdate} />);
    const priority = screen.getByRole("button", { name: "P1" });
    fireEvent.click(priority);

    expect(await screen.findByRole("alert")).toHaveTextContent("Metadata rejected");
    await waitFor(() => expect(priority).not.toBeDisabled());
  });
});
