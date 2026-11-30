import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { TaskDto } from "../api/types";
import { RecurrencePreview } from "./RecurrencePreview";

const preview = vi.fn();
vi.mock("../api/client", () => ({
  previewTaskRecurrence: (...args: unknown[]) => preview(...args),
}));
vi.mock("../lib/dateTimePreferences", () => ({ getConfirmedTimeFormat: () => "h24" }));

const actEnvironment: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } = globalThis;
actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;

const task: TaskDto = {
  id: "task-1",
  title: "Water plants",
  description: "",
  status: "pending",
  revision: 3,
  tag_ids: [],
  sort_order: 0,
  someday: false,
  created_at: "2026-02-01T00:00:00Z",
  updated_at: "2026-02-01T00:00:00Z",
};
const time = { time: "02:30:00", time_zone: "America/New_York" };

it("shows the resolved time in the schedule's zone and removes stale dates on refusal", async () => {
  vi.useFakeTimers();
  const node = document.createElement("div");
  const root = createRoot(node);
  document.body.append(node);
  const springGap = {
    base_revision: 3,
    as_of_date: "2026-03-04",
    occurrences: [{ due_date: "2026-03-08", due_instant: "2026-03-08T07:30:00Z", due_time: time }],
  };
  preview
    .mockResolvedValueOnce(springGap)
    .mockRejectedValueOnce(new Error("stale task"))
    .mockResolvedValueOnce({
      ...springGap,
      occurrences: [
        { due_date: "2026-03-09", due_instant: "2026-03-09T06:30:00Z", due_time: time },
      ],
    });
  try {
    act(() =>
      root.render(<RecurrencePreview task={task} rule="weekly" date="2026-03-01" time={time} />),
    );
    expect(node.textContent).toBe("");
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(node.textContent).toMatch(/Mar 8, 03:30/);
    act(() =>
      root.render(<RecurrencePreview task={task} rule="weekly" date="2026-03-02" time={time} />),
    );
    expect(node.querySelector('[aria-busy="true"]')?.textContent).toMatch(/Mar 8, 03:30/);
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(node.textContent).not.toContain("Mar 8");
    expect(node.textContent).toContain("Couldn’t check the next dates.");
    act(() => node.querySelector("button")!.click());
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(node.textContent).toMatch(/Mar 9, 02:30/);
    expect(preview.mock.calls.map((call) => call[1].due_date)).toEqual([
      "2026-03-01",
      "2026-03-02",
      "2026-03-02",
    ]);
  } finally {
    act(() => root.unmount());
    node.remove();
    vi.useRealTimers();
  }
});
