import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { Toast } from "../../../src/ui/components/Toast.js";

function ToastHarness({
  onAction,
  onDismissed,
}: {
  onAction?: () => void | Promise<void>;
  onDismissed?: () => void;
}) {
  const [visible, setVisible] = useState(true);
  return visible ? (
    <Toast
      message="Reminder: Prepare agenda"
      actionLabel={onAction ? "View" : undefined}
      onAction={onAction}
      onDismiss={() => {
        onDismissed?.();
        setVisible(false);
      }}
    />
  ) : null;
}

describe("Toast", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("allows non-actionable feedback to expire", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(<Toast message="Link copied" onDismiss={onDismiss} duration={1000} />);

    act(() => vi.advanceTimersByTime(999));
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("does not auto-expire an actionable toast", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(
      <Toast
        message="Undone: Delete task"
        actionLabel="Redo"
        onAction={vi.fn()}
        onDismiss={onDismiss}
        duration={1000}
      />,
    );

    act(() => vi.advanceTimersByTime(10_000));
    expect(onDismiss).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("waits for an asynchronous action before dismissing", async () => {
    let resolveAction!: () => void;
    const action = new Promise<void>((resolve) => {
      resolveAction = resolve;
    });
    render(<ToastHarness onAction={() => action} />);

    fireEvent.click(screen.getByRole("button", { name: "View" }));
    expect(screen.getByRole("alert")).toBeInTheDocument();

    await act(async () => resolveAction());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("invokes the action before dismissing and restores the prior focus target", async () => {
    const opener = document.createElement("button");
    opener.textContent = "Task row";
    document.body.append(opener);
    opener.focus();
    const order: string[] = [];

    render(
      <ToastHarness
        onAction={() => order.push("action")}
        onDismissed={() => order.push("dismiss")}
      />,
    );

    const action = screen.getByRole("button", { name: "View" });
    action.focus();
    fireEvent.click(action);
    await act(async () => undefined);

    expect(order).toEqual(["action", "dismiss"]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await waitFor(() => expect(opener).toHaveFocus());
    opener.remove();
  });

  it("does not steal focus from a destination focused by the action", async () => {
    const opener = document.createElement("button");
    const destination = document.createElement("main");
    opener.textContent = "Task row";
    destination.tabIndex = -1;
    document.body.append(opener, destination);
    opener.focus();

    render(<ToastHarness onAction={() => destination.focus()} />);
    const action = screen.getByRole("button", { name: "View" });
    action.focus();
    fireEvent.click(action);
    await act(async () => undefined);

    expect(destination).toHaveFocus();
    opener.remove();
    destination.remove();
  });
});
