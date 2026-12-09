import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { TaskDto } from "../api/client";
import { OverdueSection } from "./OverdueSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const bulkTasks = vi.fn();
vi.mock("../hooks/useTaskMutations", () => ({
  useTaskMutations: () => ({ bulkTasks }),
}));

function overdue(id: string, due_date: string): TaskDto {
  return {
    id,
    title: `Task ${id}`,
    description: "",
    status: "pending",
    someday: false,
    tag_ids: [],
    sort_order: 0,
    revision: 1,
    created_at: "2026-07-01T00:00:00Z",
    updated_at: "2026-07-01T00:00:00Z",
    due_date,
  };
}

it("moves every overdue task to the list's day in one request, however often it is pressed", async () => {
  let settle!: (receipt: null) => void;
  bulkTasks.mockReturnValue(new Promise<null>((resolve) => (settle = resolve)));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        <OverdueSection
          tasks={[overdue("a", "2026-07-20"), overdue("b", "2026-07-22")]}
          today="2026-07-24"
          onToggleTask={async () => true}
          onSelectTask={() => {}}
          selectedTaskId={null}
        />,
      ),
    );
    const moveAll = Array.from(host.querySelectorAll("button")).find(
      (button) => button.textContent === "Move all to today",
    )!;
    act(() => {
      moveAll.click();
      moveAll.click();
    });
    expect(bulkTasks.mock.calls).toEqual([
      [
        {
          task_ids: ["a", "b"],
          action: { type: "schedule", schedule: { due_date: "2026-07-24" } },
        },
        "Move overdue tasks to today",
      ],
    ]);

    // A later press is a new request once the first has settled.
    await act(async () => settle(null));
    act(() => moveAll.click());
    expect(bulkTasks).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
