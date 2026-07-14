import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Task } from "../../../src/core/types.js";

vi.mock("lucide-react", () => ({
  Zap: (props: any) => <svg {...props} />,
}));

vi.mock("../../../src/ui/components/TaskList.js", () => ({
  TaskList: ({
    tasks,
    onToggle,
  }: {
    tasks: Task[];
    onToggle: (id: string) => Promise<unknown>;
  }) => <button onClick={() => void onToggle(tasks[0].id)}>Complete quick win</button>,
}));

import { DopamineMenu } from "../../../src/ui/views/DopamineMenu.js";

const task = {
  id: "t1",
  title: "Quick win",
  status: "pending",
  priority: 3,
  estimatedMinutes: 5,
  dueDate: null,
  dueTime: false,
  projectId: null,
  parentId: null,
  tags: [],
  sortOrder: 0,
  recurrence: null,
  description: null,
  completedAt: null,
  actualMinutes: null,
  deadline: null,
  isSomeday: false,
  sectionId: null,
  dreadLevel: null,
  remindAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} as Task;

function renderMenu(onToggleTask: ReturnType<typeof vi.fn>) {
  return render(
    <DopamineMenu
      tasks={[task]}
      onToggleTask={onToggleTask}
      onSelectTask={vi.fn()}
      selectedTaskId={null}
    />,
  );
}

describe("DopamineMenu mutation outcomes", () => {
  it("does not launch confetti for a rejected completion", async () => {
    const view = renderMenu(
      vi.fn().mockResolvedValue({
        state: "failed",
        operation: "tasks.complete",
        committed: false,
        message: "Quick win rejected",
        retryable: true,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Complete quick win" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Quick win rejected");
    expect(view.container.querySelector(".animate-confetti-burst")).not.toBeInTheDocument();
  });

  it("launches confetti after an applied persistence-pending completion", async () => {
    const onToggleTask = vi.fn().mockResolvedValue({
      state: "committed-persistence-pending",
      operation: "tasks.complete",
      committed: true,
      durablyAcknowledged: false,
      message: "Recovery pending",
      retryable: true,
    });
    const view = renderMenu(onToggleTask);
    fireEvent.click(screen.getByRole("button", { name: "Complete quick win" }));

    await waitFor(() =>
      expect(view.container.querySelectorAll(".animate-confetti-burst")).toHaveLength(24),
    );
    expect(onToggleTask).toHaveBeenCalledTimes(1);
  });
});
