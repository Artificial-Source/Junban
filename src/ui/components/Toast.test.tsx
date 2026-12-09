import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ToastContainer } from "./Toast";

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
            { id: "timed", kind: "success", message: "Task added", undoOperationId: "receipt" },
            { id: "untimed", kind: "info", message: "Review the list", durationMs: null },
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
            { id: "plain", kind: "info", message: "Task reopened" },
            { id: "undoable", kind: "success", message: "Task completed", undoOperationId: "op" },
            { id: "failed", kind: "error", message: "Complete task: Couldn’t save" },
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
