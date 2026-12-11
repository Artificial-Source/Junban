import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { GUIDANCE_DURATION_MS, MAX_TOASTS, ToastContainer, useToasts } from "./Toast";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("resumes the exact remaining time only once hover and focus both leave", () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onDismiss = vi.fn();
  try {
    act(() => {
      root.render(
        <ToastContainer
          toasts={[
            {
              id: "timed",
              count: 1,
              kind: "success",
              message: "Task added",
              undoOperationId: "receipt",
            },
            { id: "untimed", count: 1, kind: "info", message: "Review the list", durationMs: null },
          ]}
          onDismiss={onDismiss}
          onUndo={() => {}}
        />,
      );
    });
    const undo = host.querySelector("button")!;
    const toast = undo.parentElement!;
    act(() => vi.advanceTimersByTime(1200));
    act(() => toast.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    act(() => vi.advanceTimersByTime(3000));
    act(() => undo.focus());
    act(() => toast.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })));
    act(() => vi.advanceTimersByTime(3000));
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => undo.blur());
    act(() => vi.advanceTimersByTime(6799));
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onDismiss.mock.calls).toEqual([["timed"]]);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
  }
});

it("keeps Undo twice as long as a plain toast, and an error until it is dismissed", () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onDismiss = vi.fn();
  try {
    act(() => {
      root.render(
        <ToastContainer
          toasts={[
            { id: "plain", count: 1, kind: "info", message: "Task reopened" },
            {
              id: "undoable",
              count: 1,
              kind: "success",
              message: "Task completed",
              undoOperationId: "op",
            },
            { id: "failed", count: 1, kind: "error", message: "Complete task: Couldn’t save" },
          ]}
          onDismiss={onDismiss}
          onUndo={() => {}}
        />,
      );
    });
    act(() => vi.advanceTimersByTime(4000));
    expect(onDismiss.mock.calls).toEqual([["plain"]]);
    act(() => vi.advanceTimersByTime(3999));
    expect(onDismiss.mock.calls).toEqual([["plain"]]);
    act(() => vi.advanceTimersByTime(1));
    expect(onDismiss.mock.calls).toEqual([["plain"], ["undoable"]]);
    act(() => vi.advanceTimersByTime(600_000));
    expect(onDismiss).toHaveBeenCalledTimes(2);
    const dismissButtons = host.querySelectorAll<HTMLElement>(
      'button[aria-label="Dismiss notification"]',
    );
    act(() => dismissButtons[2].click());
    expect(onDismiss).toHaveBeenLastCalledWith("failed");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
  }
});

function mountToasts() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const api = {} as ReturnType<typeof useToasts>;
  function Probe() {
    Object.assign(api, useToasts());
    return <ToastContainer toasts={api.toasts} onDismiss={api.dismiss} />;
  }
  act(() => root.render(<Probe />));
  return {
    host,
    api,
    unmount() {
      act(() => root.unmount());
      host.remove();
    },
  };
}

it("refreshes an identical toast instead of stacking another", () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  const { host, api, unmount } = mountToasts();
  try {
    let first = "";
    act(() => {
      first = api.show("error", "Couldn’t save", { durationMs: 5000 });
    });
    act(() => vi.advanceTimersByTime(4000));
    let again = "";
    act(() => {
      again = api.show("error", "Couldn’t save", { durationMs: 5000 });
    });
    expect(again).toBe(first);
    expect(api.toasts).toHaveLength(1);
    expect(api.toasts[0]!.count).toBe(2);
    expect(host.textContent).toContain("×2");
    // The repeat restarted the clock rather than letting the first one expire.
    act(() => vi.advanceTimersByTime(4000));
    expect(api.toasts).toHaveLength(1);
    act(() => vi.advanceTimersByTime(1000));
    expect(api.toasts).toHaveLength(0);

    // Different text, kind or undo target is a different toast.
    act(() => {
      api.show("info", "Task completed", { undoOperationId: "a" });
      api.show("info", "Task completed", { undoOperationId: "b" });
      api.show("success", "Task completed", { undoOperationId: "b" });
    });
    expect(api.toasts).toHaveLength(3);
  } finally {
    unmount();
    vi.useRealTimers();
  }
});

it("shows at most three toasts and drops the oldest first", () => {
  const { host, api, unmount } = mountToasts();
  try {
    act(() => {
      for (const n of [1, 2, 3, 4, 5]) api.show("error", `Failure ${n}`);
    });
    expect(MAX_TOASTS).toBe(3);
    expect(api.toasts.map((toast) => toast.message)).toEqual([
      "Failure 3",
      "Failure 4",
      "Failure 5",
    ]);
    expect(host.querySelectorAll('button[aria-label="Dismiss notification"]')).toHaveLength(3);
    // A repeat of a visible one does not push another out.
    act(() => {
      api.show("error", "Failure 3");
    });
    expect(api.toasts.map((toast) => toast.message)).toEqual([
      "Failure 3",
      "Failure 4",
      "Failure 5",
    ]);
  } finally {
    unmount();
  }
});

it("lets guidance dismiss itself while a real error stays", () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  const { api, unmount } = mountToasts();
  try {
    act(() => {
      api.show("error", "Wait for the workspace to connect, then choose a due date.", {
        durationMs: GUIDANCE_DURATION_MS,
      });
      api.show("error", "Complete task: Not saved.");
    });
    act(() => vi.advanceTimersByTime(GUIDANCE_DURATION_MS));
    expect(api.toasts.map((toast) => toast.message)).toEqual(["Complete task: Not saved."]);
    act(() => vi.advanceTimersByTime(600_000));
    expect(api.toasts).toHaveLength(1);
  } finally {
    unmount();
    vi.useRealTimers();
  }
});
