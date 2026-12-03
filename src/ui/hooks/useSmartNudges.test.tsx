import { act, createContext, StrictMode, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastContainer, useToasts } from "../components/Toast";
import { useSmartNudges } from "./useSmartNudges";
import type { WorkspaceContextValue } from "../context/WorkspaceContext";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const getNudges = vi.fn();
vi.mock("../api/client", () => ({ getNudges: (signal: AbortSignal) => getNudges(signal) }));
let revision = 1;
let nudgesEnabled = true;
const Toasts = createContext<Pick<
  WorkspaceContextValue,
  "toasts" | "showToast" | "dismissToast"
> | null>(null);
vi.mock("../context/WorkspaceContext", () => ({
  useWorkspace: () => ({
    revision,
    settings: {
      features: { nudges_enabled: nudgesEnabled },
      planning: { nudge_rules: [{ enabled: true }] },
    },
    ...useContext(Toasts)!,
  }),
}));

function Nudges({ enabled }: { enabled: boolean }) {
  useSmartNudges({ enabled });
  return null;
}

function Shell({ enabled }: { enabled: boolean }) {
  const { toasts, show, dismiss } = useToasts();
  return (
    <Toasts value={{ toasts, showToast: show, dismissToast: dismiss }}>
      <Nudges enabled={enabled} />
      <ToastContainer toasts={toasts} onDismiss={dismiss} />
    </Toasts>
  );
}

const overdue = { kind: "overdue", task_ids: ["a", "b"], has_more: false };
const empty = { kind: "empty_today", task_ids: [], has_more: false };
let root: Root;
let container: HTMLDivElement;
const render = (enabled = true) =>
  act(() =>
    root.render(
      <StrictMode>
        <Shell enabled={enabled} />
      </StrictMode>,
    ),
  );
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

function deferredRead() {
  let resolve!: (result: unknown) => void;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("requestIdleCallback", (callback: () => void) => window.setTimeout(callback, 37));
  vi.stubGlobal("cancelIdleCallback", (id: number) => window.clearTimeout(id));
  revision = 1;
  nudgesEnabled = true;
  getNudges.mockReset().mockResolvedValue({ revision, rules: [] });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Smart Nudges", () => {
  it("waits for idle, then surfaces an unattended rule without a workspace write", async () => {
    getNudges
      .mockResolvedValueOnce({ revision, rules: [] })
      .mockResolvedValue({ revision, rules: [overdue] });
    render();
    await advance(36);
    expect(getNudges).not.toHaveBeenCalled();
    await advance(1);
    expect(getNudges).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain("overdue");
    await advance(5 * 60_000);
    expect(container.textContent).toContain("You have 2 overdue tasks");
    const dismiss = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Dismiss",
    )!;
    act(() => dismiss.click());
    await advance(5 * 60_000);
    expect(getNudges).toHaveBeenCalledTimes(3);
    expect(container.textContent).not.toContain("overdue");
  });

  it("uses the deferred timeout when the browser has no idle callback", async () => {
    vi.stubGlobal("requestIdleCallback", undefined);
    render();
    await advance(119);
    expect(getNudges).not.toHaveBeenCalled();
    await advance(1);
    expect(getNudges).toHaveBeenCalledTimes(1);
  });

  it("stays idle while disabled and cancels pending startup and refresh on disable", async () => {
    render(false);
    await advance(600_000);
    render();
    nudgesEnabled = false;
    render();
    await advance(600_000);
    expect(getNudges).not.toHaveBeenCalled();
    nudgesEnabled = true;
    getNudges.mockResolvedValue({ revision, rules: [overdue] });
    render();
    await advance(37);
    expect(container.textContent).toContain("overdue");
    nudgesEnabled = false;
    render();
    await advance(600_000);
    expect(container.textContent).not.toContain("overdue");
    expect(getNudges).toHaveBeenCalledTimes(1);
  });

  it("coalesces invalidations behind a slow read and discards superseded results", async () => {
    const first = deferredRead();
    const second = deferredRead();
    getNudges.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    render();
    await advance(600_000);
    revision++;
    render();
    await advance(37);
    revision++;
    render();
    await advance(37);
    expect(getNudges).toHaveBeenCalledTimes(1);
    expect(getNudges.mock.calls[0]![0].aborted).toBe(true);
    await act(async () => first.resolve({ revision: 1, rules: [overdue] }));
    expect(getNudges).toHaveBeenCalledTimes(2);
    expect(container.textContent).not.toContain("overdue");
    render(false);
    expect(getNudges.mock.calls[1]![0].aborted).toBe(true);
    await act(async () => second.resolve({ revision, rules: [empty] }));
    await advance(600_000);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(getNudges).toHaveBeenCalledTimes(2);
  });

  it("advances after toast expiry and cancels periodic reads on unmount", async () => {
    getNudges.mockResolvedValue({ revision, rules: [overdue, empty] });
    render();
    await advance(37);
    expect(container.textContent).toContain("overdue");
    await advance(8000);
    expect(container.textContent).not.toContain("overdue");
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    act(() => root.render(null));
    await advance(600_000);
    expect(getNudges).toHaveBeenCalledTimes(1);
  });
});
