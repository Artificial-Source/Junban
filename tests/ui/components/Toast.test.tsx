import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { Toast } from "../../../src/ui/components/Toast.js";
import { RecoveryNoticeProvider } from "../../../src/ui/context/RecoveryNoticeContext.js";
import { useFocusTrap } from "../../../src/ui/hooks/useFocusTrap.js";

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
      id="toast-reminder"
      message="Reminder: Prepare agenda"
      actionLabel={onAction ? "View" : undefined}
      onAction={onAction}
      onDismiss={(id) => {
        expect(id).toBe("toast-reminder");
        onDismissed?.();
        setVisible(false);
      }}
    />
  ) : null;
}

function NestedToastHarness({ onAction }: { onAction: () => void | Promise<void> }) {
  const parentRef = useRef<HTMLDivElement>(null);
  const nestedRef = useRef<HTMLDivElement>(null);
  const [nestedOpen, setNestedOpen] = useState(false);
  const [toastVisible, setToastVisible] = useState(true);
  useFocusTrap(parentRef, true);
  useFocusTrap(nestedRef, nestedOpen);

  return (
    <RecoveryNoticeProvider>
      <div ref={parentRef} role="dialog" aria-modal="true" aria-label="Settings">
        <button type="button" data-autofocus onClick={() => setNestedOpen(true)}>
          Open Focus Mode
        </button>
        {nestedOpen && (
          <div ref={nestedRef} role="dialog" aria-modal="true" aria-label="Focus mode">
            <button type="button" data-autofocus onClick={() => setNestedOpen(false)}>
              Exit focus mode
            </button>
          </div>
        )}
        {toastVisible && (
          <Toast
            id="toast-nested"
            message="Undone: Settings action"
            actionLabel="Redo"
            onAction={onAction}
            onDismiss={() => setToastVisible(false)}
          />
        )}
      </div>
    </RecoveryNoticeProvider>
  );
}

describe("Toast", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("allows non-actionable feedback to expire", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(
      <Toast id="toast-feedback" message="Link copied" onDismiss={onDismiss} duration={1000} />,
    );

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
        id="toast-undo"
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
    expect(screen.getByRole("button", { name: "Redo" })).toHaveClass(
      "border-surface",
      "text-surface",
    );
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

  it("keeps the exact action visible and re-enabled when it rejects, then dismisses on retry success", async () => {
    const onAction = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("Redo persistence failed"))
      .mockResolvedValueOnce(undefined);
    render(<ToastHarness onAction={onAction} />);
    const action = screen.getByRole("button", { name: "View" });

    fireEvent.click(action);
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("Redo persistence failed"),
    );

    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(action).not.toBeDisabled();
    expect(action).toHaveFocus();
    expect(onAction).toHaveBeenCalledTimes(1);

    fireEvent.click(action);
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(onAction).toHaveBeenCalledTimes(2);
  });

  it("guards a pending action and its eventual completion dismisses only its own ID", async () => {
    let resolveAction!: () => void;
    const pendingAction = new Promise<void>((resolve) => {
      resolveAction = resolve;
    });
    const onAction = vi.fn(() => pendingAction);

    function QueueHarness() {
      const [toasts, setToasts] = useState(["toast-first", "toast-second"]);
      const active = toasts[0];
      if (!active) return null;
      return (
        <Toast
          key={active}
          id={active}
          message={active === "toast-first" ? "First" : "Second"}
          actionLabel={active === "toast-first" ? "Run" : undefined}
          onAction={active === "toast-first" ? onAction : undefined}
          onDismiss={(id) => setToasts((current) => current.filter((toastId) => toastId !== id))}
        />
      );
    }

    render(<QueueHarness />);
    const action = screen.getByRole("button", { name: "Run" });
    fireEvent.click(action);
    fireEvent.click(action);

    expect(onAction).toHaveBeenCalledTimes(1);
    expect(action).toBeDisabled();

    const dismiss = screen.getByRole("button", { name: "Dismiss notification" });
    expect(dismiss).toBeDisabled();
    fireEvent.click(dismiss);
    expect(screen.getByRole("alert")).toHaveTextContent("First");

    await act(async () => resolveAction());
    expect(screen.getByRole("alert")).toHaveTextContent("Second");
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

  it("moves the same actionable toast into nested Settings/Focus Mode and repairs focus after dismiss", async () => {
    const user = userEvent.setup();
    render(<NestedToastHarness onAction={vi.fn()} />);

    const parent = screen.getByRole("dialog", { name: "Settings" });
    const alert = screen.getByRole("alert");
    await waitFor(() => expect(parent).toContainElement(alert));

    await user.click(screen.getByRole("button", { name: "Open Focus Mode" }));
    const focusMode = screen.getByRole("dialog", { name: "Focus mode" });
    await waitFor(() => expect(focusMode).toContainElement(alert));
    expect(screen.getAllByRole("alert")).toHaveLength(1);

    const dismiss = screen.getByRole("button", { name: "Dismiss notification" });
    dismiss.focus();
    await user.click(dismiss);

    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Exit focus mode" })).toHaveFocus();
    expect(document.body).not.toHaveFocus();
  });

  it("keeps post-success focus inside nested Focus Mode", async () => {
    const user = userEvent.setup();
    const onAction = vi.fn().mockResolvedValue(undefined);
    render(<NestedToastHarness onAction={onAction} />);

    await user.click(screen.getByRole("button", { name: "Open Focus Mode" }));
    const focusMode = screen.getByRole("dialog", { name: "Focus mode" });
    await waitFor(() => expect(focusMode).toContainElement(screen.getByRole("alert")));

    await user.click(screen.getByRole("button", { name: "Redo" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Exit focus mode" })).toHaveFocus();
    expect(document.body).not.toHaveFocus();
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
