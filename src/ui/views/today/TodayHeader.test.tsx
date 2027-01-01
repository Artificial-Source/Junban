import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { TodayHeader } from "./TodayHeader";
import { TodayFrog } from "../../components/EatTheFrog";

let revision = 1;
const temporal = vi.fn();
vi.mock("../../context/WorkspaceContext", () => ({ useWorkspace: () => ({ revision }) }));
vi.mock("../../api/client", () => ({ getTemporalSettings: () => temporal() }));

describe("TodayHeader Phase 3 planning openers", () => {
  it("renders Plan My Day / End of Day / Weekly Review with large-desktop classes", () => {
    const markup = renderToStaticMarkup(
      <TodayHeader
        totalCount={3}
        todayCompletedCount={1}
        ringTotal={2}
        onPlanMyDay={() => undefined}
        onEndOfDay={() => undefined}
        onWeeklyReview={() => undefined}
      />,
    );
    expect(markup).toContain("Today");
    expect(markup).toContain("Plan My Day");
    expect(markup).toContain("End of Day");
    expect(markup).toContain("Weekly Review");
    // Openers are large-desktop only (`lg:` / ≥900px).
    expect(markup).toContain("lg:inline-flex");
    expect(markup).toContain("hidden");
  });

  it("omits openers when handlers are not provided", () => {
    const markup = renderToStaticMarkup(
      <TodayHeader totalCount={3} todayCompletedCount={1} ringTotal={2} />,
    );
    expect(markup).not.toContain("Plan My Day");
    expect(markup).not.toContain("End of Day");
  });

  it("only offers a Task Jar when a selection handler is available", () => {
    const props = { totalCount: 0, todayCompletedCount: 0, ringTotal: 0 };
    expect(renderToStaticMarkup(<TodayHeader {...props} />)).not.toContain("Pick a random task");
    expect(renderToStaticMarkup(<TodayHeader {...props} onSelectTask={() => {}} />)).toContain(
      "Pick a random task",
    );
  });
});

describe("Today frog", () => {
  let root: Root;
  let host: HTMLDivElement;
  const loadTask = vi.fn();
  const onSelectTask = vi.fn();
  const onToggleTask = vi.fn();
  const render = (morningOnly: boolean) =>
    act(async () => {
      root.render(<TodayFrog {...{ morningOnly, loadTask, onSelectTask, onToggleTask }} />);
    });
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-13T06:14:59Z")); // 11:59:59 in Kathmandu
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    revision = 1;
    temporal.mockReset().mockResolvedValue({ time_zone: "Asia/Kathmandu" });
    loadTask
      .mockReset()
      .mockResolvedValue({ revision, task: { id: "today", title: "Book the repair" } });
    onSelectTask.mockReset();
    onToggleTask.mockReset();
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("hides at profile noon and draws again at profile midnight without a write", async () => {
    await render(true);
    expect(host.textContent).toContain("Book the repair");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(host.textContent).toBe("");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12 * 3_600_000);
    });
    expect(host.textContent).toContain("Book the repair");
    expect(loadTask).toHaveBeenCalledTimes(2);
  });

  it("never reads or flashes a morning-only frog when the profile is already past noon", async () => {
    vi.setSystemTime(new Date("2026-07-13T07:00:00Z"));
    await render(true);
    expect(host.textContent).toBe("");
    expect(loadTask).not.toHaveBeenCalled();
    await render(false);
    expect(host.textContent).toContain("Book the repair");
  });

  it("opens the chosen task; Done celebrates only a confirmed completion", async () => {
    await render(false);
    act(() => host.querySelector<HTMLButtonElement>('[aria-label^="Eat the frog:"]')!.click());
    expect(onSelectTask).toHaveBeenCalledWith("today");
    const done = host.querySelector<HTMLButtonElement>('[aria-label="Complete frog task"]')!;
    onToggleTask.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await act(async () => done.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("could not be completed");
    expect(host.textContent).not.toContain("Frog eaten!");
    await act(async () => done.click());
    expect(onToggleTask).toHaveBeenCalledTimes(2);
    expect(onToggleTask).toHaveBeenNthCalledWith(1, "today", "pending");
    expect(onToggleTask).toHaveBeenNthCalledWith(2, "today", "pending");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Frog eaten!");
  });

  it("never replaces a newer Today pick with an older response", async () => {
    let finish!: (result: unknown) => void;
    loadTask.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await render(false);
    revision++;
    loadTask.mockResolvedValue({ revision, task: { id: "new", title: "Call the plumber" } });
    await render(false);
    await act(async () => finish({ revision: 1, task: { id: "old", title: "Old pick" } }));
    expect(host.textContent).toContain("Call the plumber");
    expect(host.textContent).not.toContain("Old pick");
  });
});
