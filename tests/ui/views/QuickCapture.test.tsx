import { useEffect, useRef } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  QUICK_CAPTURE_ACK_EVENT,
  QUICK_CAPTURE_REQUEST_EVENT,
  type QuickCaptureAckPayload,
  type QuickCaptureRequestPayload,
} from "../../../src/ui/quick-capture-protocol.js";
import { QuickCapture, QUICK_CAPTURE_ACK_TIMEOUT_MS } from "../../../src/ui/views/QuickCapture.js";

interface MockEvent {
  payload: unknown;
}

type MockListener = (event: MockEvent) => void;

const mocks = vi.hoisted(() => ({
  isTauri: vi.fn(() => true),
  hide: vi.fn().mockResolvedValue(undefined),
  emitTo: vi.fn().mockResolvedValue(undefined),
  listen: vi.fn(),
  listeners: [] as MockListener[],
  unlisteners: [] as ReturnType<typeof vi.fn>[],
}));

vi.mock("../../../src/utils/tauri.js", () => ({
  isTauri: () => mocks.isTauri(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ hide: mocks.hide }),
}));

vi.mock("@tauri-apps/api/event", () => ({
  emitTo: (...args: unknown[]) => mocks.emitTo(...args),
  listen: (...args: unknown[]) => mocks.listen(...args),
}));

vi.mock("../../../src/ui/components/TaskInputCore.js", () => ({
  TaskInputCore: ({
    onSubmit,
    placeholder,
    autoFocusTrigger,
    value,
    onValueChange,
    disabled,
    inputAriaDescribedBy,
  }: {
    onSubmit: (value: unknown, submittedValue: string) => void;
    placeholder?: string;
    autoFocusTrigger?: number;
    value: string;
    onValueChange: (value: string) => void;
    disabled?: boolean;
    inputAriaDescribedBy?: string;
  }) => {
    const inputRef = useRef<HTMLInputElement>(null);
    useEffect(() => {
      if (autoFocusTrigger) inputRef.current?.focus();
    }, [autoFocusTrigger]);

    return (
      <input
        ref={inputRef}
        data-testid="task-input"
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        aria-describedby={inputAriaDescribedBy}
        onChange={(event) => onValueChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          onSubmit(
            {
              title: value || "test task",
              priority: null,
              tags: [],
              project: null,
              dueDate: null,
              dueTime: false,
              recurrence: null,
              estimatedMinutes: null,
              deadline: null,
              isSomeday: false,
              dreadLevel: null,
            },
            value,
          );
        }}
      />
    );
  },
}));

function currentRequest(index = mocks.emitTo.mock.calls.length - 1): QuickCaptureRequestPayload {
  return mocks.emitTo.mock.calls[index]![2] as QuickCaptureRequestPayload;
}

function acknowledge(index: number, ack: QuickCaptureAckPayload): void {
  act(() => {
    mocks.listeners[index]?.({ payload: ack });
  });
}

function pendingAck(requestId: string): QuickCaptureAckPayload {
  return {
    requestId,
    state: "committed-persistence-pending",
    message:
      "Task added, but saving is still pending. Check save with this exact submission, or close and use Retry save in the main app. Do not submit it again.",
    retryable: false,
  };
}

async function submitDraft(draft = "Buy milk"): Promise<HTMLInputElement> {
  const input = screen.getByTestId("task-input") as HTMLInputElement;
  fireEvent.change(input, { target: { value: draft } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(mocks.emitTo).toHaveBeenCalled());
  return input;
}

describe("QuickCapture sender", () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    mocks.listeners.length = 0;
    mocks.unlisteners.length = 0;
    mocks.isTauri.mockReturnValue(true);
    mocks.hide.mockResolvedValue(undefined);
    mocks.emitTo.mockResolvedValue(undefined);
    mocks.listen.mockImplementation(
      async (_event: string, listener: MockListener): Promise<() => void> => {
        mocks.listeners.push(listener);
        const unlisten = vi.fn();
        mocks.unlisteners.push(unlisten);
        return unlisten;
      },
    );
  });

  it("registers the targeted ack listener before emitting and clears only on durable ack", async () => {
    const order: string[] = [];
    mocks.listen.mockImplementationOnce(async (_event: string, listener: MockListener) => {
      order.push("listen");
      mocks.listeners.push(listener);
      const unlisten = vi.fn();
      mocks.unlisteners.push(unlisten);
      return unlisten;
    });
    mocks.emitTo.mockImplementationOnce(async () => {
      order.push("emit");
    });

    render(<QuickCapture />);
    const input = await submitDraft();
    const request = currentRequest();

    expect(order).toEqual(["listen", "emit"]);
    expect(mocks.listen).toHaveBeenCalledWith(QUICK_CAPTURE_ACK_EVENT, expect.any(Function), {
      target: { kind: "WebviewWindow", label: "quick-capture" },
    });
    expect(mocks.emitTo).toHaveBeenCalledWith("main", QUICK_CAPTURE_REQUEST_EVENT, request);
    expect(input.value).toBe("Buy milk");
    expect(input.disabled).toBe(true);
    expect(mocks.hide).not.toHaveBeenCalled();

    acknowledge(0, { requestId: request.requestId, state: "durably-acknowledged" });

    expect(input.value).toBe("");
    await waitFor(() => expect(mocks.hide).toHaveBeenCalledTimes(1));
    expect(mocks.unlisteners[0]).toHaveBeenCalledTimes(1);
  });

  it("retains the draft, focus, and stable request ID after a contract-safe failed ack", async () => {
    render(<QuickCapture />);
    const input = await submitDraft();
    const firstRequest = currentRequest();

    acknowledge(0, {
      requestId: firstRequest.requestId,
      state: "failed",
      commitState: "not-applied",
      message: "The task was not added. Retry when you are ready.",
      retryable: true,
    });

    expect(screen.getByRole("alert")).toHaveTextContent("not added");
    expect(input.value).toBe("Buy milk");
    expect(input.disabled).toBe(false);
    await waitFor(() => expect(input).toHaveFocus());
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(mocks.emitTo).toHaveBeenCalledTimes(2));
    expect(currentRequest().requestId).toBe(firstRequest.requestId);
    expect(currentRequest()).toEqual(firstRequest);
    expect(mocks.hide).not.toHaveBeenCalled();
  });

  it("times out without discarding the draft and offers a safe retry", async () => {
    vi.useFakeTimers();
    render(<QuickCapture />);
    const input = screen.getByTestId("task-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Timed draft" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => Promise.resolve());
    expect(mocks.emitTo).toHaveBeenCalledTimes(1);

    fireEvent.blur(window);
    fireEvent.focus(window);
    expect(mocks.unlisteners[0]).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(QUICK_CAPTURE_ACK_TIMEOUT_MS);
    });

    expect(screen.getByRole("alert")).toHaveTextContent("did not confirm");
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
    expect(input.value).toBe("Timed draft");
    expect(mocks.hide).not.toHaveBeenCalled();
  });

  it("ignores a late ack from an older logical draft", async () => {
    render(<QuickCapture />);
    const input = await submitDraft("First draft");
    const firstRequest = currentRequest();
    const firstListener = mocks.listeners[0]!;

    acknowledge(0, {
      requestId: firstRequest.requestId,
      state: "failed",
      commitState: "not-applied",
      message: "Edit before resubmitting.",
      retryable: false,
    });
    fireEvent.change(input, { target: { value: "Second draft" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(mocks.emitTo).toHaveBeenCalledTimes(2));
    const secondRequest = currentRequest();
    expect(secondRequest.requestId).not.toBe(firstRequest.requestId);

    act(() =>
      firstListener({
        payload: { requestId: firstRequest.requestId, state: "durably-acknowledged" },
      }),
    );
    expect(input.value).toBe("Second draft");
    expect(mocks.hide).not.toHaveBeenCalled();

    acknowledge(1, { requestId: secondRequest.requestId, state: "durably-acknowledged" });
    await waitFor(() => expect(mocks.hide).toHaveBeenCalledTimes(1));
  });

  it("suppresses repeated Enter and concurrent submits", async () => {
    render(<QuickCapture />);
    const input = screen.getByTestId("task-input");
    fireEvent.change(input, { target: { value: "Only once" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(mocks.emitTo).toHaveBeenCalledTimes(1));
    expect(mocks.listen).toHaveBeenCalledTimes(1);
  });

  it("preserves an unresolved draft, identity, and ACK listener across hide-like blur/show", async () => {
    render(<QuickCapture />);
    const input = await submitDraft();
    const request = currentRequest();
    const listener = mocks.listeners[0];

    fireEvent.blur(window);
    fireEvent.focus(window);

    expect(mocks.hide).not.toHaveBeenCalled();
    expect(input).toHaveValue("Buy milk");
    expect(currentRequest()).toEqual(request);
    expect(mocks.listeners[0]).toBe(listener);
    expect(mocks.unlisteners[0]).not.toHaveBeenCalled();

    acknowledge(0, { requestId: request.requestId, state: "durably-acknowledged" });
    expect(input).toHaveValue("");
    await waitFor(() => expect(mocks.hide).toHaveBeenCalledTimes(1));
  });

  it("does not blur-hide after an error", async () => {
    render(<QuickCapture />);
    await submitDraft();
    const request = currentRequest();

    acknowledge(0, {
      requestId: request.requestId,
      state: "failed",
      commitState: "unknown",
      message: "Confirmation unavailable.",
      retryable: true,
    });
    fireEvent.blur(window);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(mocks.hide).not.toHaveBeenCalled();
  });

  it("checks a pending save with the identical request, coalesces clicks, and clears on durable replay", async () => {
    render(<QuickCapture />);
    const input = await submitDraft();
    const request = currentRequest();

    acknowledge(0, pendingAck(request.requestId));

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("main app");
    expect(alert).toHaveTextContent("Do not submit");
    const checkSave = screen.getByRole("button", { name: "Check save" });
    await waitFor(() => expect(checkSave).toHaveFocus());
    expect(input.value).toBe("Buy milk");
    expect(input.disabled).toBe(true);

    fireEvent.click(checkSave);
    fireEvent.click(checkSave);

    await waitFor(() => expect(mocks.emitTo).toHaveBeenCalledTimes(2));
    expect(currentRequest()).toEqual(request);
    expect(screen.getByRole("button", { name: "Checking save…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(mocks.emitTo).toHaveBeenCalledTimes(2);

    acknowledge(1, { requestId: request.requestId, state: "durably-acknowledged" });

    expect(input.value).toBe("");
    await waitFor(() => expect(mocks.hide).toHaveBeenCalledTimes(1));
    expect(mocks.unlisteners[1]).toHaveBeenCalledTimes(1);
  });

  it("allows explicit Close and Escape only after clearly acknowledging the applied-pending task", async () => {
    const first = render(<QuickCapture />);
    const firstInput = await submitDraft("Close pending");
    const firstRequest = currentRequest();
    acknowledge(0, pendingAck(firstRequest.requestId));

    fireEvent.blur(window);
    expect(mocks.hide).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    await waitFor(() => expect(mocks.hide).toHaveBeenCalledTimes(1));
    expect(firstInput).toHaveValue("");
    expect(screen.queryByRole("alert")).toBeNull();
    first.unmount();

    render(<QuickCapture />);
    const secondInput = await submitDraft("Escape pending");
    const secondRequest = currentRequest();
    acknowledge(1, pendingAck(secondRequest.requestId));
    expect(screen.getByRole("alert")).toHaveTextContent("Task added");

    fireEvent.keyDown(document, { key: "Escape" });

    await waitFor(() => expect(mocks.hide).toHaveBeenCalledTimes(2));
    expect(secondInput).toHaveValue("");
  });

  it("keeps applied semantics after an unverifiable retry and never falls back to a new key", async () => {
    render(<QuickCapture />);
    const input = await submitDraft("Already applied");
    const request = currentRequest();
    acknowledge(0, pendingAck(request.requestId));

    fireEvent.click(screen.getByRole("button", { name: "Check save" }));
    await waitFor(() => expect(mocks.emitTo).toHaveBeenCalledTimes(2));
    acknowledge(1, {
      requestId: request.requestId,
      state: "failed",
      commitState: "unknown",
      message: "This request identity can no longer be verified.",
      retryable: false,
    });

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("already applied");
    expect(alert).toHaveTextContent("Do not submit it again");
    expect(screen.queryByRole("button", { name: "Check save" })).toBeNull();
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
    expect(input).toBeDisabled();
    expect(mocks.emitTo).toHaveBeenCalledTimes(2);
  });

  it("retains the same applied identity when a pending save check is safely retryable", async () => {
    render(<QuickCapture />);
    await submitDraft("Pending check");
    const request = currentRequest();
    acknowledge(0, pendingAck(request.requestId));

    fireEvent.click(screen.getByRole("button", { name: "Check save" }));
    await waitFor(() => expect(mocks.emitTo).toHaveBeenCalledTimes(2));
    acknowledge(1, {
      requestId: request.requestId,
      state: "failed",
      commitState: "unknown",
      message: "Check unavailable.",
      retryable: true,
    });

    expect(screen.getByRole("alert")).toHaveTextContent("already added");
    fireEvent.click(screen.getByRole("button", { name: "Check save" }));
    await waitFor(() => expect(mocks.emitTo).toHaveBeenCalledTimes(3));
    expect(currentRequest()).toEqual(request);
  });

  it("cleans up an unresolved listener on unmount and ignores its late ack", async () => {
    const view = render(<QuickCapture />);
    await submitDraft();
    const request = currentRequest();
    const listener = mocks.listeners[0]!;

    view.unmount();
    expect(mocks.unlisteners[0]).toHaveBeenCalledTimes(1);
    act(() =>
      listener({ payload: { requestId: request.requestId, state: "durably-acknowledged" } }),
    );
    expect(mocks.hide).not.toHaveBeenCalled();
  });

  it("unlistens if async registration resolves after unmount and never emits", async () => {
    let resolveListen!: (unlisten: () => void) => void;
    const lateUnlisten = vi.fn();
    mocks.listen.mockImplementationOnce(
      () =>
        new Promise<() => void>((resolve) => {
          resolveListen = resolve;
        }),
    );

    const view = render(<QuickCapture />);
    const input = screen.getByTestId("task-input");
    fireEvent.change(input, { target: { value: "Unmounting" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(mocks.listen).toHaveBeenCalledTimes(1));
    view.unmount();

    await act(async () => resolveListen(lateUnlisten));
    expect(lateUnlisten).toHaveBeenCalledTimes(1);
    expect(mocks.emitTo).not.toHaveBeenCalled();
  });

  it("retains the draft when listener or emit APIs fail", async () => {
    mocks.listen.mockRejectedValueOnce(new Error("listener unavailable"));
    const first = render(<QuickCapture />);
    const firstInput = screen.getByTestId("task-input");
    fireEvent.change(firstInput, { target: { value: "Listener draft" } });
    fireEvent.keyDown(firstInput, { key: "Enter" });
    expect(await screen.findByRole("alert")).toHaveTextContent("could not wait");
    expect(firstInput).toHaveValue("Listener draft");
    first.unmount();

    mocks.emitTo.mockRejectedValueOnce(new Error("emit unavailable"));
    render(<QuickCapture />);
    const secondInput = screen.getByTestId("task-input");
    fireEvent.change(secondInput, { target: { value: "Emit draft" } });
    fireEvent.keyDown(secondInput, { key: "Enter" });
    expect(await screen.findByRole("alert")).toHaveTextContent("could not confirm delivery");
    expect(secondInput).toHaveValue("Emit draft");
  });

  it("fails gracefully outside Tauri without discarding the draft", async () => {
    mocks.isTauri.mockReturnValue(false);
    render(<QuickCapture />);
    const input = screen.getByTestId("task-input");
    fireEvent.change(input, { target: { value: "Browser draft" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(await screen.findByRole("alert")).toHaveTextContent("cannot reach");
    expect(input).toHaveValue("Browser draft");
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
    expect(mocks.listen).not.toHaveBeenCalled();
    expect(mocks.emitTo).not.toHaveBeenCalled();
    expect(mocks.hide).not.toHaveBeenCalled();
  });
});
