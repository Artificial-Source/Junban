import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { Toast } from "../../../src/ui/components/Toast.js";
import { UndoProvider, useUndoContext } from "../../../src/ui/context/UndoContext.js";

function QueuedToastConsumer({ onAction }: { onAction: (message: string) => void }) {
  const { toast, dismissToast, setToastActionPending, showToast } = useUndoContext();
  return (
    <>
      <button
        type="button"
        onClick={() => {
          showToast("First reminder", {
            label: "View first",
            onClick: () => onAction("first"),
          });
          showToast("Second reminder", {
            label: "View second",
            onClick: () => onAction("second"),
          });
        }}
      >
        Queue reminders
      </button>
      {toast && (
        <Toast
          key={toast.id}
          id={toast.id}
          message={toast.message}
          actionLabel={toast.actionLabel}
          onAction={toast.onAction}
          onDismiss={dismissToast}
          onActionPendingChange={setToastActionPending}
          returnFocusTarget={toast.returnFocusTarget}
        />
      )}
    </>
  );
}

function PendingToastConsumer({ action }: { action: () => Promise<void> }) {
  const { toast, dismissToast, setToastActionPending, showToast } = useUndoContext();
  return (
    <>
      <button
        type="button"
        onClick={() => showToast("Pending action", { label: "Run", onClick: action })}
      >
        Show pending action
      </button>
      <button type="button" onClick={() => toast && dismissToast(toast.id)}>
        External dismiss
      </button>
      {toast && (
        <Toast
          id={toast.id}
          message={toast.message}
          actionLabel={toast.actionLabel}
          onAction={toast.onAction}
          onDismiss={dismissToast}
          onActionPendingChange={setToastActionPending}
        />
      )}
    </>
  );
}

function TestConsumer({ actionLog = [] }: { actionLog?: string[] }) {
  const { undoManager, undo, redo, canUndo, canRedo, toast, dismissToast, showToast } =
    useUndoContext();
  const [operationError, setOperationError] = useState<string | null>(null);
  return (
    <div>
      <span data-testid="operation-error">{operationError ?? "none"}</span>
      <span data-testid="can-undo">{String(canUndo)}</span>
      <span data-testid="can-redo">{String(canRedo)}</span>
      <span data-testid="toast">{toast ? JSON.stringify(toast) : "null"}</span>
      <span data-testid="toast-id">{toast?.id ?? "none"}</span>
      <span data-testid="toast-message">{toast?.message ?? "none"}</span>
      <span data-testid="toast-action-label">{toast?.actionLabel ?? "none"}</span>
      <button data-testid="undo" onClick={() => undo()}>
        Undo
      </button>
      <button data-testid="redo" onClick={() => redo()}>
        Redo
      </button>
      <button
        data-testid="safe-undo"
        onClick={() => void undo().catch((error: Error) => setOperationError(error.message))}
      >
        Safe undo
      </button>
      <button data-testid="dismiss" onClick={() => toast && dismissToast(toast.id)}>
        Dismiss
      </button>
      <button data-testid="toast-action" onClick={() => toast?.onAction?.()}>
        Toast action
      </button>
      <button
        data-testid="safe-toast-action"
        onClick={() =>
          void Promise.resolve(toast?.onAction?.()).catch((error: Error) =>
            setOperationError(error.message),
          )
        }
      >
        Safe toast action
      </button>
      <button
        data-testid="show-toast"
        onClick={() => showToast("Custom message", { label: "Do it", onClick: () => {} })}
      >
        Show Toast
      </button>
      <button
        data-testid="show-batched-toasts"
        onClick={() => {
          showToast("First reminder", { label: "View", onClick: () => {} });
          showToast("Second reminder", { label: "View", onClick: () => {} });
        }}
      >
        Show Batched Toasts
      </button>
      <button
        data-testid="perform"
        onClick={async () => {
          await undoManager.perform({
            description: "Delete task",
            execute: vi.fn().mockResolvedValue(undefined),
            undo: vi.fn().mockResolvedValue(undefined),
          });
        }}
      >
        Perform
      </button>
      <button
        data-testid="perform-failing-undo"
        onClick={async () => {
          await undoManager.perform({
            description: "Failing undo",
            execute: vi.fn().mockResolvedValue(undefined),
            undo: vi.fn().mockRejectedValue(new Error("undo rejected")),
          });
        }}
      >
        Perform failing undo
      </button>
      <button
        data-testid="perform-failing-redo"
        onClick={async () => {
          const execute = vi
            .fn<() => Promise<void>>()
            .mockResolvedValueOnce(undefined)
            .mockRejectedValueOnce(new Error("redo rejected"));
          await undoManager.perform({
            description: "Failing redo",
            execute,
            undo: vi.fn().mockResolvedValue(undefined),
          });
        }}
      >
        Perform failing redo
      </button>
      <button
        data-testid="perform-action-a"
        onClick={async () => {
          await undoManager.perform({
            description: "Create task A",
            execute: vi.fn(async () => {
              actionLog.push("execute:A");
            }),
            undo: vi.fn(async () => {
              actionLog.push("undo:A");
            }),
          });
        }}
      >
        Perform A
      </button>
      <button
        data-testid="perform-action-b"
        onClick={async () => {
          await undoManager.perform({
            description: "Create task B",
            execute: vi.fn(async () => {
              actionLog.push("execute:B");
            }),
            undo: vi.fn(async () => {
              actionLog.push("undo:B");
            }),
          });
        }}
      >
        Perform B
      </button>
    </div>
  );
}

describe("UndoContext", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("throws when used outside provider", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<TestConsumer />)).toThrow(
      "useUndoContext must be used within UndoProvider",
    );
    spy.mockRestore();
  });

  it("provides initial state with canUndo and canRedo as false", () => {
    render(
      <UndoProvider>
        <TestConsumer />
      </UndoProvider>,
    );

    expect(screen.getByTestId("can-undo").textContent).toBe("false");
    expect(screen.getByTestId("can-redo").textContent).toBe("false");
    expect(screen.getByTestId("toast").textContent).toBe("null");
  });

  it("canUndo becomes true after performing an action", async () => {
    render(
      <UndoProvider>
        <TestConsumer />
      </UndoProvider>,
    );

    expect(screen.getByTestId("can-undo").textContent).toBe("false");

    await act(async () => {
      screen.getByTestId("perform").click();
    });

    expect(screen.getByTestId("can-undo").textContent).toBe("true");
    expect(screen.getByTestId("can-redo").textContent).toBe("false");
  });

  it("undo executes action.undo and shows toast with description", async () => {
    render(
      <UndoProvider>
        <TestConsumer />
      </UndoProvider>,
    );

    // Perform an action first
    await act(async () => {
      screen.getByTestId("perform").click();
    });

    expect(screen.getByTestId("can-undo").textContent).toBe("true");

    // Undo it
    await act(async () => {
      screen.getByTestId("undo").click();
    });

    expect(screen.getByTestId("can-undo").textContent).toBe("false");
    expect(screen.getByTestId("can-redo").textContent).toBe("true");

    // Toast should show "Undone: Delete task"
    expect(screen.getByTestId("toast-message").textContent).toBe("Undone: Delete task");
    expect(screen.getByTestId("toast-action-label").textContent).toBe("Redo");
  });

  it("redo executes action.execute and shows toast with description", async () => {
    render(
      <UndoProvider>
        <TestConsumer />
      </UndoProvider>,
    );

    // Perform an action
    await act(async () => {
      screen.getByTestId("perform").click();
    });

    // Undo it
    await act(async () => {
      screen.getByTestId("undo").click();
    });

    expect(screen.getByTestId("can-redo").textContent).toBe("true");

    // Redo it
    await act(async () => {
      screen.getByTestId("redo").click();
    });

    expect(screen.getByTestId("can-redo").textContent).toBe("false");
    expect(screen.getByTestId("can-undo").textContent).toBe("true");

    // Redo invalidates the actionable undo toast before showing feedback.
    expect(screen.getByTestId("toast-message").textContent).toBe("Redone: Delete task");
  });

  it("undo does nothing when stack is empty", async () => {
    render(
      <UndoProvider>
        <TestConsumer />
      </UndoProvider>,
    );

    // Try to undo with nothing in the stack
    await act(async () => {
      screen.getByTestId("undo").click();
    });

    // Toast should remain null (no action to undo)
    expect(screen.getByTestId("toast").textContent).toBe("null");
    expect(screen.getByTestId("can-undo").textContent).toBe("false");
  });

  it("does not show a success toast or change flags when undo rejects", async () => {
    render(
      <UndoProvider>
        <TestConsumer />
      </UndoProvider>,
    );
    await act(async () => screen.getByTestId("perform-failing-undo").click());

    act(() => screen.getByTestId("safe-undo").click());
    await waitFor(() =>
      expect(screen.getByTestId("operation-error")).toHaveTextContent("undo rejected"),
    );

    expect(screen.getByTestId("toast")).toHaveTextContent("null");
    expect(screen.getByTestId("can-undo")).toHaveTextContent("true");
    expect(screen.getByTestId("can-redo")).toHaveTextContent("false");
  });

  it("keeps the exact redo toast and stack entry when its action rejects", async () => {
    render(
      <UndoProvider>
        <TestConsumer />
      </UndoProvider>,
    );
    await act(async () => screen.getByTestId("perform-failing-redo").click());
    await act(async () => screen.getByTestId("undo").click());

    expect(screen.getByTestId("toast-message")).toHaveTextContent("Undone: Failing redo");
    act(() => screen.getByTestId("safe-toast-action").click());
    await waitFor(() =>
      expect(screen.getByTestId("operation-error")).toHaveTextContent("redo rejected"),
    );

    expect(screen.getByTestId("toast-message")).toHaveTextContent("Undone: Failing redo");
    expect(screen.getByTestId("toast-action-label")).toHaveTextContent("Redo");
    expect(screen.getByTestId("can-redo")).toHaveTextContent("true");
    expect(screen.getByTestId("can-undo")).toHaveTextContent("false");
  });

  it("redo does nothing when redo stack is empty", async () => {
    render(
      <UndoProvider>
        <TestConsumer />
      </UndoProvider>,
    );

    // Try to redo with nothing in the stack
    await act(async () => {
      screen.getByTestId("redo").click();
    });

    expect(screen.getByTestId("toast").textContent).toBe("null");
    expect(screen.getByTestId("can-redo").textContent).toBe("false");
  });

  it("guards queue-side dismissal while the rendered action is pending", async () => {
    let resolveAction!: () => void;
    const action = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveAction = resolve;
        }),
    );
    render(
      <UndoProvider>
        <PendingToastConsumer action={action} />
      </UndoProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Show pending action" }));
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(screen.getByRole("button", { name: "Dismiss notification" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "External dismiss" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Pending action");
    expect(action).toHaveBeenCalledTimes(1);

    await act(async () => resolveAction());
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("dismissToast clears the toast", async () => {
    render(
      <UndoProvider>
        <TestConsumer />
      </UndoProvider>,
    );

    // Perform and undo to create a toast
    await act(async () => {
      screen.getByTestId("perform").click();
    });

    await act(async () => {
      screen.getByTestId("undo").click();
    });

    expect(screen.getByTestId("toast-message").textContent).not.toBe("none");

    // Dismiss the toast
    act(() => {
      screen.getByTestId("dismiss").click();
    });

    expect(screen.getByTestId("toast").textContent).toBe("null");
  });

  it("showToast displays a custom toast message with action", () => {
    render(
      <UndoProvider>
        <TestConsumer />
      </UndoProvider>,
    );

    act(() => {
      screen.getByTestId("show-toast").click();
    });

    expect(screen.getByTestId("toast-message").textContent).toBe("Custom message");
    expect(screen.getByTestId("toast-action-label").textContent).toBe("Do it");
  });

  it("keeps batched actionable toasts available and restores focus for each", async () => {
    const onAction = vi.fn();
    render(
      <UndoProvider>
        <QueuedToastConsumer onAction={onAction} />
      </UndoProvider>,
    );
    const trigger = screen.getByRole("button", { name: "Queue reminders" });
    trigger.focus();
    fireEvent.click(trigger);

    const firstAction = screen.getByRole("button", { name: "View first" });
    firstAction.focus();
    fireEvent.click(firstAction);
    await act(async () => undefined);

    expect(onAction).toHaveBeenNthCalledWith(1, "first");
    expect(screen.getByRole("button", { name: "View second" })).toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());

    const secondAction = screen.getByRole("button", { name: "View second" });
    secondAction.focus();
    fireEvent.click(secondAction);
    await act(async () => undefined);

    expect(onAction).toHaveBeenNthCalledWith(2, "second");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("queues batched reminder toasts without overwriting either delivery", () => {
    render(
      <UndoProvider>
        <TestConsumer />
      </UndoProvider>,
    );

    act(() => {
      screen.getByTestId("show-batched-toasts").click();
    });
    expect(screen.getByTestId("toast-message")).toHaveTextContent("First reminder");

    act(() => {
      screen.getByTestId("dismiss").click();
    });
    expect(screen.getByTestId("toast-message")).toHaveTextContent("Second reminder");

    act(() => {
      screen.getByTestId("dismiss").click();
    });
    expect(screen.getByTestId("toast")).toHaveTextContent("null");
  });

  it("keeps reminder FIFO order while replacing stale undo actions with exact redo tokens", async () => {
    const actionLog: string[] = [];
    render(
      <UndoProvider>
        <TestConsumer actionLog={actionLog} />
      </UndoProvider>,
    );

    act(() => screen.getByTestId("show-batched-toasts").click());
    const firstReminderId = screen.getByTestId("toast-id").textContent;
    await act(async () => screen.getByTestId("perform-action-a").click());
    await act(async () => screen.getByTestId("perform-action-b").click());
    await act(async () => screen.getByTestId("undo").click());
    await act(async () => screen.getByTestId("undo").click());

    expect(screen.getByTestId("toast-message")).toHaveTextContent("First reminder");
    act(() => screen.getByTestId("dismiss").click());
    const secondReminderId = screen.getByTestId("toast-id").textContent;
    expect(secondReminderId).not.toBe(firstReminderId);
    expect(screen.getByTestId("toast-message")).toHaveTextContent("Second reminder");

    act(() => screen.getByTestId("dismiss").click());
    expect(screen.getByTestId("toast-message")).toHaveTextContent("Undone: Create task A");
    expect(screen.getByTestId("toast-message")).not.toHaveTextContent("Create task B");

    await act(async () => {
      screen.getByTestId("toast-action").click();
      await Promise.resolve();
    });
    expect(actionLog).toEqual(["execute:A", "execute:B", "undo:B", "undo:A", "execute:A"]);
    expect(screen.getByTestId("toast-message")).toHaveTextContent("Redone: Create task A");

    await act(async () => screen.getByTestId("redo").click());
    expect(actionLog).toEqual([
      "execute:A",
      "execute:B",
      "undo:B",
      "undo:A",
      "execute:A",
      "execute:B",
    ]);
    act(() => screen.getByTestId("dismiss").click());
    expect(screen.getByTestId("toast-message")).toHaveTextContent("Redone: Create task B");
  });

  it("keeps a rapid pair of undo requests bound to the final valid redo entry", async () => {
    const actionLog: string[] = [];
    render(
      <UndoProvider>
        <TestConsumer actionLog={actionLog} />
      </UndoProvider>,
    );
    await act(async () => screen.getByTestId("perform-action-a").click());
    await act(async () => screen.getByTestId("perform-action-b").click());

    act(() => {
      screen.getByTestId("undo").click();
      screen.getByTestId("undo").click();
    });

    await waitFor(() =>
      expect(screen.getByTestId("toast-message")).toHaveTextContent("Undone: Create task A"),
    );
    expect(screen.getByTestId("can-undo")).toHaveTextContent("false");

    await act(async () => {
      screen.getByTestId("toast-action").click();
      await Promise.resolve();
    });
    expect(actionLog).toEqual(["execute:A", "execute:B", "undo:B", "undo:A", "execute:A"]);
  });

  it("multiple actions build up undo stack", async () => {
    render(
      <UndoProvider>
        <TestConsumer />
      </UndoProvider>,
    );

    // Perform two actions
    await act(async () => {
      screen.getByTestId("perform-action-a").click();
    });

    await act(async () => {
      screen.getByTestId("perform-action-b").click();
    });

    expect(screen.getByTestId("can-undo").textContent).toBe("true");

    // Undo the most recent (B)
    await act(async () => {
      screen.getByTestId("undo").click();
    });

    expect(screen.getByTestId("toast-message").textContent).toBe("Undone: Create task B");
    expect(screen.getByTestId("can-undo").textContent).toBe("true"); // A still in stack

    // Undo A replaces the stale Redo B action with the exact current redo entry.
    await act(async () => {
      screen.getByTestId("undo").click();
    });
    expect(screen.getByTestId("toast-message").textContent).toBe("Undone: Create task A");
    expect(screen.getByTestId("can-undo").textContent).toBe("false"); // stack empty
    expect(screen.getByTestId("can-redo").textContent).toBe("true"); // both in redo stack
  });

  it("performing a new action clears the redo stack", async () => {
    render(
      <UndoProvider>
        <TestConsumer />
      </UndoProvider>,
    );

    // Perform A, undo it, then perform B
    await act(async () => {
      screen.getByTestId("perform-action-a").click();
    });

    await act(async () => {
      screen.getByTestId("undo").click();
    });

    expect(screen.getByTestId("can-redo").textContent).toBe("true");

    // Performing a new action should clear redo stack
    await act(async () => {
      screen.getByTestId("perform-action-b").click();
    });

    expect(screen.getByTestId("can-redo").textContent).toBe("false");
    expect(screen.getByTestId("can-undo").textContent).toBe("true");
  });
});
