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

vi.mock("../../../src/ui/components/TaskInput.js", () => ({
  TaskInput: ({
    onSubmit,
    placeholder,
    value,
    onValueChange,
    disabled,
    inputAriaDescribedBy,
  }: {
    onSubmit: (value: unknown, submittedValue: string) => void;
    placeholder?: string;
    value: string;
    onValueChange: (value: string) => void;
    disabled?: boolean;
    inputAriaDescribedBy?: string;
  }) => (
    <input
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
  ),
}));

function currentRequest(index = mocks.emitTo.mock.calls.length - 1): QuickCaptureRequestPayload {
  return mocks.emitTo.mock.calls[index]![2] as QuickCaptureRequestPayload;
}

function acknowledge(index: number, ack: QuickCaptureAckPayload): void {
  act(() => {
    mocks.listeners[index]?.({ payload: ack });
  });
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

  it("retains the draft and stable request ID after a retryable failed ack", async () => {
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

  it("does not blur-hide while unresolved or after an error", async () => {
    render(<QuickCapture />);
    await submitDraft();
    const request = currentRequest();

    fireEvent.blur(window);
    expect(mocks.hide).not.toHaveBeenCalled();
    acknowledge(0, {
      requestId: request.requestId,
      state: "failed",
      commitState: "unknown",
      message: "Confirmation unavailable.",
      retryable: true,
    });
    fireEvent.blur(window);
    expect(mocks.hide).not.toHaveBeenCalled();
  });

  it("keeps known-applied persistence-pending captures visible and disables resubmit", async () => {
    render(<QuickCapture />);
    const input = await submitDraft();
    const request = currentRequest();

    acknowledge(0, {
      requestId: request.requestId,
      state: "committed-persistence-pending",
      message:
        "Task added, but saving is still finishing in the main app. Keep the main app open so Junban can recover it there. Do not submit it again.",
      retryable: false,
    });

    expect(screen.getByRole("alert")).toHaveTextContent("main app");
    expect(screen.getByRole("alert")).toHaveTextContent("Do not submit");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(input.value).toBe("Buy milk");
    expect(input.disabled).toBe(true);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(mocks.emitTo).toHaveBeenCalledTimes(1);
    expect(mocks.hide).not.toHaveBeenCalled();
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
