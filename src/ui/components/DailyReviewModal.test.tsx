/**
 * End of Day: carry-over mutations use server as_of_date for "tomorrow".
 */
import { act, createElement, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const getEndOfDayPlan = vi.fn();
const patchTask = vi.fn();

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return {
    ...actual,
    getEndOfDayPlan: (...args: unknown[]) => getEndOfDayPlan(...args),
    ApiError: actual.ApiError,
  };
});

vi.mock("../hooks/useTaskMutations", () => ({
  useTaskMutations: () => ({
    patchTask: (...args: unknown[]) => patchTask(...args),
  }),
}));

import { DailyReviewModal } from "./DailyReviewModal";

function Host({ onClose = () => undefined }: { onClose?: () => void }): ReactElement {
  const [open, setOpen] = useState(true);
  return createElement(DailyReviewModal, {
    open,
    onClose: () => {
      setOpen(false);
      onClose();
    },
  });
}

describe("DailyReviewModal", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    getEndOfDayPlan.mockReset();
    patchTask.mockReset();
    getEndOfDayPlan.mockResolvedValue({
      // Browser would say 2026-07-23; server classification day is the prior civil day.
      as_of_date: "2026-07-22",
      capacity_minutes: 480,
      completion_rate_percent: 50,
      revision: 1,
      win_task_ids: [],
      win_tasks: [],
      carry_over_task_ids: ["c1"],
      carry_over_tasks: [
        {
          id: "c1",
          title: "Carry me",
          description: "",
          status: "pending",
          project_id: null,
          tag_ids: [],
          someday: false,
          revision: 1,
          sort_order: 0,
          created_at: "2026-07-01T00:00:00Z",
          updated_at: "2026-07-01T00:00:00Z",
          due_date: "2026-07-22",
        },
      ],
      tomorrow_task_ids: [],
      tomorrow_tasks: [],
      tomorrow_estimated_minutes: 0,
    });
    patchTask.mockResolvedValue({ event: { revision: 2 } });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function renderOpen() {
    await act(async () => {
      root.render(createElement(Host));
    });
    await act(async () => {
      await Promise.resolve();
    });
  }

  it("moves carry-over tasks to server tomorrow, not browser tomorrow", async () => {
    await renderOpen();

    // Advance from Today's Wins to Carried Over.
    const next = Array.from(document.querySelectorAll("button")).find(
      (b) => b.textContent === "Next",
    );
    expect(next).toBeTruthy();
    await act(async () => {
      next!.click();
    });
    expect(document.body.textContent).toContain("Carried Over");

    const move = Array.from(document.querySelectorAll("button")).find(
      (b) => b.textContent === "Move to Tomorrow",
    );
    expect(move).toBeTruthy();
    await act(async () => {
      move!.click();
      await Promise.resolve();
    });

    expect(patchTask).toHaveBeenCalledWith("c1", { due_date: "2026-07-23" }, "Move to tomorrow");
  });
});
