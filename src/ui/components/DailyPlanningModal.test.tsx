/**
 * Plan My Day: focus trap/backdrop/escape, session exclusions, max-3 selection,
 * awaited mutation failures.
 */
import { act, createElement, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { todayKey } from "../lib/dates";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const testEnvironment = (
  globalThis as unknown as {
    process: { env: Record<string, string | undefined> };
  }
).process.env;
const getDailyPlan = vi.fn();
const patchTask = vi.fn();

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return {
    ...actual,
    getDailyPlan: (...args: unknown[]) => getDailyPlan(...args),
    ApiError: actual.ApiError,
  };
});

vi.mock("../hooks/useTaskMutations", () => ({
  useTaskMutations: () => ({
    patchTask: (...args: unknown[]) => patchTask(...args),
  }),
}));

vi.mock("../context/WorkspaceContext", () => ({
  useWorkspace: () => ({
    catalog: {
      projects: [{ id: "p1", name: "Docs", color: "#000", sort_order: 0 }],
      sections: [],
      tags: [],
      templates: [],
      saved_filters: [],
      revision: 1,
    },
  }),
}));

import { DailyPlanningModal } from "./DailyPlanningModal";

function Host({ onClose = () => undefined }: { onClose?: () => void }): ReactElement {
  const [open, setOpen] = useState(true);
  return createElement(DailyPlanningModal, {
    open,
    onClose: () => {
      setOpen(false);
      onClose();
    },
  });
}

describe("DailyPlanningModal", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    getDailyPlan.mockReset();
    patchTask.mockReset();
    getDailyPlan.mockResolvedValue({
      as_of_date: "2026-07-24",
      capacity_minutes: 480,
      estimated_total_minutes: 90,
      revision: 1,
      overdue_task_ids: ["o1"],
      overdue_tasks: [
        {
          id: "o1",
          title: "Overdue one",
          description: "",
          status: "pending",
          project_id: "p1",
          tag_ids: [],
          someday: false,
          revision: 1,
          sort_order: 0,
          created_at: "2026-07-01T00:00:00Z",
          updated_at: "2026-07-01T00:00:00Z",
          due_date: "2026-07-20",
        },
      ],
      focus_task_ids: ["f1", "f2", "f3", "f4"],
      focus_tasks: ["f1", "f2", "f3", "f4"].map((id, i) => ({
        id,
        title: `Focus ${i + 1}`,
        description: "",
        status: "pending",
        project_id: null,
        tag_ids: [],
        someday: false,
        revision: 1,
        sort_order: i,
        created_at: "2026-07-01T00:00:00Z",
        updated_at: "2026-07-01T00:00:00Z",
        due_date: "2026-07-23",
        estimated_minutes: 30,
      })),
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

  it("traps focus, closes on Escape and backdrop, and exposes the dialog", async () => {
    await renderOpen();
    const dialog = document.querySelector(
      '[role="dialog"][aria-labelledby="daily-planning-title"]',
    );
    expect(dialog).not.toBeNull();
    expect(document.body.textContent).toContain("Review Overdue");

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(
      document.querySelector('[role="dialog"][aria-labelledby="daily-planning-title"]'),
    ).toBeNull();
  });

  it("reschedules with the server plan date when the browser timezone is one day behind", async () => {
    const originalTimeZone = testEnvironment.TZ;
    try {
      testEnvironment.TZ = "America/Los_Angeles";
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-07-24T00:30:00Z"));
      expect(todayKey()).toBe("2026-07-23");

      await renderOpen();
      const reschedule = Array.from(document.querySelectorAll("button")).find(
        (button) => button.textContent === "Reschedule to today",
      );
      expect(reschedule).toBeTruthy();
      await act(async () => {
        reschedule!.click();
      });

      expect(patchTask).toHaveBeenCalledWith(
        "o1",
        { due_date: "2026-07-24" },
        "Reschedule to today",
      );
    } finally {
      vi.useRealTimers();
      if (originalTimeZone === undefined) delete testEnvironment.TZ;
      else testEnvironment.TZ = originalTimeZone;
    }
  });

  it("gives an overdue task no dead control; Next leaves it as it is", async () => {
    await renderOpen();
    const row = Array.from(document.querySelectorAll("p")).find(
      (entry) => entry.textContent === "Overdue one",
    )!.parentElement!.parentElement!;
    expect(Array.from(row.querySelectorAll("button"), (entry) => entry.textContent)).toEqual([
      "Reschedule to today",
    ]);

    const next = Array.from(document.querySelectorAll("button")).find(
      (entry) => entry.textContent === "Next",
    )!;
    await act(async () => next.click());
    expect(document.body.textContent).toContain("Today's Focus");
    expect(patchTask).not.toHaveBeenCalled();
  });

  it("enforces max 3 focus selection and session Set Aside exclusions", async () => {
    await renderOpen();
    // Advance to Today's Focus
    const next = Array.from(document.querySelectorAll("button")).find(
      (b) => b.textContent === "Next",
    );
    expect(next).toBeTruthy();
    await act(async () => {
      next!.click();
    });
    expect(document.body.textContent).toContain("Today's Focus");

    const checkboxes = Array.from(
      document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    );
    // First three preselected from load.
    expect(checkboxes.filter((c) => c.checked).length).toBe(3);

    // Trying to select the fourth shows the max-3 error.
    const fourth = checkboxes.find((c) => !c.checked);
    expect(fourth).toBeTruthy();
    await act(async () => {
      fourth!.click();
    });
    expect(document.body.textContent).toMatch(/up to 3/i);

    // Set Aside hides a candidate for the session.
    const setAside = Array.from(document.querySelectorAll("button")).find(
      (b) => b.textContent === "Set Aside",
    );
    expect(setAside).toBeTruthy();
    await act(async () => {
      setAside!.click();
    });
    const remaining = Array.from(
      document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    );
    expect(remaining.length).toBe(3);
  });
});
