import { StrictMode, type ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../../src/core/types.js";
import type { TaskMutationOutcome } from "../../../src/ui/task-mutations.js";
import {
  QUICK_CAPTURE_ACK_EVENT,
  QUICK_CAPTURE_REQUEST_EVENT,
  type QuickCaptureRequestPayload,
} from "../../../src/ui/quick-capture-protocol.js";
import { useQuickCaptureReceiver } from "../../../src/ui/hooks/useQuickCaptureReceiver.js";

interface MockEvent {
  payload: unknown;
}

type MockListener = (event: MockEvent) => void;

const mocks = vi.hoisted(() => ({
  isTauri: vi.fn(() => true),
  emitTo: vi.fn().mockResolvedValue(undefined),
  listen: vi.fn(),
  listeners: [] as MockListener[],
  unlisteners: [] as ReturnType<typeof vi.fn>[],
}));

vi.mock("../../../src/utils/tauri.js", () => ({
  isTauri: () => mocks.isTauri(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  emitTo: (...args: unknown[]) => mocks.emitTo(...args),
  listen: (...args: unknown[]) => mocks.listen(...args),
}));

const task = { id: "task-1", title: "Created" } as Task;
const durable: TaskMutationOutcome<Task> = {
  state: "durably-acknowledged",
  operation: "tasks.create",
  committed: true,
  durablyAcknowledged: true,
  value: task,
};

function request(
  overrides: Partial<QuickCaptureRequestPayload["task"]> = {},
): QuickCaptureRequestPayload {
  return {
    requestId: "junban-1.1.123456789012345678901",
    task: {
      title: "Buy milk",
      priority: null,
      tags: [],
      project: null,
      dueDate: "2026-07-14T10:30:00.000Z",
      dueTime: true,
      recurrence: null,
      estimatedMinutes: null,
      deadline: null,
      isSomeday: false,
      dreadLevel: null,
      ...overrides,
    },
  };
}

async function waitForListener(index = 0): Promise<MockListener> {
  await waitFor(() => expect(mocks.listeners[index]).toBeDefined());
  return mocks.listeners[index]!;
}

function deliver(listener: MockListener, payload: unknown): void {
  act(() => listener({ payload }));
}

describe("useQuickCaptureReceiver", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listeners.length = 0;
    mocks.unlisteners.length = 0;
    mocks.isTauri.mockReturnValue(true);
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

  it("validates, awaits a durable mutation outcome, and emits a targeted correlated ack", async () => {
    const createTask = vi.fn().mockResolvedValue(durable);
    renderHook(() => useQuickCaptureReceiver(createTask));
    const listener = await waitForListener();
    const payload = request();

    expect(mocks.listen).toHaveBeenCalledWith(QUICK_CAPTURE_REQUEST_EVENT, expect.any(Function), {
      target: { kind: "WebviewWindow", label: "main" },
    });
    deliver(listener, payload);

    await waitFor(() => expect(mocks.emitTo).toHaveBeenCalledTimes(1));
    expect(createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Buy milk",
        dueDate: new Date("2026-07-14T10:30:00.000Z"),
      }),
      { idempotencyKey: payload.requestId },
    );
    expect(mocks.emitTo).toHaveBeenCalledWith("quick-capture", QUICK_CAPTURE_ACK_EVENT, {
      requestId: payload.requestId,
      state: "durably-acknowledged",
    });
  });

  it("honors terminal unknown metadata without exposing task or internal error content", async () => {
    const createTask = vi.fn().mockResolvedValue({
      state: "failed",
      operation: "tasks.create",
      committed: undefined,
      code: "NETWORK_ERROR",
      message: "secret task content and /private/storage/path",
      retryable: false,
    } satisfies TaskMutationOutcome<Task>);
    renderHook(() => useQuickCaptureReceiver(createTask));
    const listener = await waitForListener();

    deliver(listener, request({ title: "Sensitive title" }));

    await waitFor(() => expect(mocks.emitTo).toHaveBeenCalledTimes(1));
    const ack = mocks.emitTo.mock.calls[0]![2];
    expect(ack).toEqual({
      requestId: "junban-1.1.123456789012345678901",
      state: "failed",
      commitState: "unknown",
      message:
        "Junban can no longer safely verify this capture identity. Check the main app before beginning a different capture; do not submit this task again.",
      retryable: false,
    });
    expect(JSON.stringify(ack)).not.toContain("Sensitive title");
    expect(JSON.stringify(ack)).not.toContain("private/storage");
  });

  it("offers same-key replay when an unknown outcome explicitly guarantees it is retryable", async () => {
    const createTask = vi.fn().mockResolvedValue({
      state: "failed",
      operation: "tasks.create",
      committed: undefined,
      code: "NETWORK_ERROR",
      message: "transport details",
      retryable: true,
    } satisfies TaskMutationOutcome<Task>);
    renderHook(() => useQuickCaptureReceiver(createTask));
    const listener = await waitForListener();

    deliver(listener, request());

    await waitFor(() => expect(mocks.emitTo).toHaveBeenCalledTimes(1));
    expect(mocks.emitTo.mock.calls[0]![2]).toEqual({
      requestId: "junban-1.1.123456789012345678901",
      state: "failed",
      commitState: "unknown",
      message:
        "Junban could not confirm whether the task was added. Retry to safely check the same submission.",
      retryable: true,
    });
  });

  it("maps known applied persistence-pending outcomes to a replay-only check ack", async () => {
    const createTask = vi.fn().mockResolvedValue({
      state: "committed-persistence-pending",
      operation: "tasks.create",
      committed: true,
      durablyAcknowledged: false,
      code: "POST_COMMIT_DURABILITY_FAILED",
      message: "disk details",
      retryable: true,
    } satisfies TaskMutationOutcome<Task>);
    renderHook(() => useQuickCaptureReceiver(createTask));
    const listener = await waitForListener();

    deliver(listener, request());

    await waitFor(() => expect(mocks.emitTo).toHaveBeenCalledTimes(1));
    expect(mocks.emitTo.mock.calls[0]![2]).toEqual({
      requestId: "junban-1.1.123456789012345678901",
      state: "committed-persistence-pending",
      message:
        "Task added, but saving is still pending. Check save with this exact submission, or close and use Retry save in the main app. Do not submit it again.",
      retryable: false,
    });
  });

  it("returns a durable replay for the same pending request without another domain create", async () => {
    const domainCreate = vi.fn(() => task);
    const retained = new Map<string, Task>();
    let persistencePending = true;
    const createTask = vi.fn(
      async (
        _input: unknown,
        mutation: { idempotencyKey?: string },
      ): Promise<TaskMutationOutcome<Task>> => {
        const key = mutation.idempotencyKey!;
        let created = retained.get(key);
        if (!created) {
          created = domainCreate();
          retained.set(key, created);
        }
        if (persistencePending) {
          persistencePending = false;
          return {
            state: "committed-persistence-pending",
            operation: "tasks.create",
            committed: true,
            durablyAcknowledged: false,
            code: "POST_COMMIT_DURABILITY_FAILED",
            message: "disk details",
            retryable: true,
          };
        }
        return { ...durable, value: created };
      },
    );
    renderHook(() => useQuickCaptureReceiver(createTask));
    const listener = await waitForListener();
    const payload = request();

    deliver(listener, payload);
    await waitFor(() => expect(mocks.emitTo).toHaveBeenCalledTimes(1));
    deliver(listener, payload);
    await waitFor(() => expect(mocks.emitTo).toHaveBeenCalledTimes(2));

    expect(createTask).toHaveBeenCalledTimes(2);
    expect(createTask.mock.calls[0]).toEqual(createTask.mock.calls[1]);
    expect(domainCreate).toHaveBeenCalledTimes(1);
    expect(mocks.emitTo.mock.calls[1]![2]).toEqual({
      requestId: payload.requestId,
      state: "durably-acknowledged",
    });
  });

  it("honors a terminal unknown outcome instead of claiming same-key replay is safe", async () => {
    const createTask = vi.fn().mockResolvedValue({
      state: "failed",
      operation: "tasks.create",
      committed: undefined,
      code: "IDEMPOTENCY_KEY_UNVERIFIABLE",
      message: "internal retention details",
      retryable: false,
    } satisfies TaskMutationOutcome<Task>);
    renderHook(() => useQuickCaptureReceiver(createTask));
    const listener = await waitForListener();

    deliver(listener, request());

    await waitFor(() => expect(mocks.emitTo).toHaveBeenCalledTimes(1));
    expect(mocks.emitTo.mock.calls[0]![2]).toEqual({
      requestId: "junban-1.1.123456789012345678901",
      state: "failed",
      commitState: "unknown",
      message:
        "Junban can no longer safely verify this capture identity. Check the main app before beginning a different capture; do not submit this task again.",
      retryable: false,
    });
  });

  it("treats an unexpected receiver failure as unverifiable rather than replay-safe", async () => {
    const createTask = vi.fn().mockRejectedValue(new Error("unexpected adapter failure"));
    renderHook(() => useQuickCaptureReceiver(createTask));
    const listener = await waitForListener();

    deliver(listener, request());

    await waitFor(() => expect(mocks.emitTo).toHaveBeenCalledTimes(1));
    expect(mocks.emitTo.mock.calls[0]![2]).toMatchObject({
      requestId: "junban-1.1.123456789012345678901",
      state: "failed",
      commitState: "unknown",
      retryable: false,
    });
  });

  it("rejects malformed requests before mutation and acks only a valid correlation ID", async () => {
    const createTask = vi.fn().mockResolvedValue(durable);
    renderHook(() => useQuickCaptureReceiver(createTask));
    const listener = await waitForListener();

    deliver(listener, { ...request(), unexpected: true });

    await waitFor(() => expect(mocks.emitTo).toHaveBeenCalledTimes(1));
    expect(createTask).not.toHaveBeenCalled();
    expect(mocks.emitTo.mock.calls[0]![2]).toEqual({
      requestId: "junban-1.1.123456789012345678901",
      state: "failed",
      commitState: "not-applied",
      message: "Junban could not use this capture request. Edit the draft and submit it again.",
      retryable: false,
    });

    deliver(listener, { requestId: "bad id", task: null });
    await act(async () => Promise.resolve());
    expect(mocks.emitTo).toHaveBeenCalledTimes(1);
  });

  it("passes duplicate requests through one stable application key so the mutation layer can join", async () => {
    const domainCreate = vi.fn().mockResolvedValue(durable);
    const retained = new Map<string, Promise<TaskMutationOutcome<Task>>>();
    const createTask = vi.fn((_input: unknown, mutation: { idempotencyKey?: string }) => {
      const key = mutation.idempotencyKey!;
      const existing = retained.get(key);
      if (existing) return existing;
      const pending = domainCreate();
      retained.set(key, pending);
      return pending;
    });
    renderHook(() => useQuickCaptureReceiver(createTask));
    const listener = await waitForListener();
    const payload = request();

    deliver(listener, payload);
    deliver(listener, payload);

    await waitFor(() => expect(mocks.emitTo).toHaveBeenCalledTimes(2));
    expect(createTask).toHaveBeenCalledTimes(2);
    expect(domainCreate).toHaveBeenCalledTimes(1);
    expect(createTask.mock.calls.map((call) => call[1])).toEqual([
      { idempotencyKey: payload.requestId },
      { idempotencyKey: payload.requestId },
    ]);
  });

  it("surfaces changed-payload reuse of the same ID as a non-retryable conflict", async () => {
    let originalTitle: string | null = null;
    const domainCreate = vi.fn().mockResolvedValue(durable);
    const createTask = vi.fn(async (input: { title: string }) => {
      if (originalTitle === null) {
        originalTitle = input.title;
        return domainCreate();
      }
      if (input.title !== originalTitle) {
        return {
          state: "failed",
          operation: "tasks.create",
          committed: false,
          code: "CONFLICT",
          message: "payload fingerprint mismatch: never expose this",
          retryable: false,
        } satisfies TaskMutationOutcome<Task>;
      }
      return durable;
    });
    renderHook(() => useQuickCaptureReceiver(createTask));
    const listener = await waitForListener();

    deliver(listener, request({ title: "Original" }));
    await waitFor(() => expect(mocks.emitTo).toHaveBeenCalledTimes(1));
    deliver(listener, request({ title: "Changed" }));

    await waitFor(() => expect(mocks.emitTo).toHaveBeenCalledTimes(2));
    expect(domainCreate).toHaveBeenCalledTimes(1);
    const conflictAck = mocks.emitTo.mock.calls[1]![2];
    expect(conflictAck).toEqual({
      requestId: "junban-1.1.123456789012345678901",
      state: "failed",
      commitState: "not-applied",
      message:
        "This capture no longer matches its original submission. Edit the draft and submit it again.",
      retryable: false,
    });
    expect(JSON.stringify(conflictAck)).not.toContain("fingerprint");
    expect(JSON.stringify(conflictAck)).not.toContain("Changed");
  });

  it("ignores a listener callback delivered after receiver cleanup", async () => {
    const createTask = vi.fn().mockResolvedValue(durable);
    const view = renderHook(() => useQuickCaptureReceiver(createTask));
    const listener = await waitForListener();

    view.unmount();
    deliver(listener, request());
    await act(async () => Promise.resolve());

    expect(createTask).not.toHaveBeenCalled();
    expect(mocks.emitTo).not.toHaveBeenCalled();
    expect(mocks.unlisteners[0]).toHaveBeenCalledTimes(1);
  });

  it("unlistens registrations that resolve after StrictMode cleanup and the active listener on unmount", async () => {
    const resolvers: Array<(unlisten: () => void) => void> = [];
    mocks.listen.mockImplementation(
      () =>
        new Promise<() => void>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const firstUnlisten = vi.fn();
    const secondUnlisten = vi.fn();
    const wrapper = ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>;

    const firstHandler = vi.fn();
    const secondHandler = vi.fn();
    const view = renderHook(({ handler }) => useQuickCaptureReceiver(handler), {
      wrapper,
      initialProps: { handler: firstHandler },
    });
    await waitFor(() => expect(resolvers).toHaveLength(1));
    view.rerender({ handler: secondHandler });
    await waitFor(() => expect(resolvers).toHaveLength(2));
    await act(async () => {
      resolvers[0]!(firstUnlisten);
      resolvers[1]!(secondUnlisten);
      await Promise.resolve();
    });

    expect(firstUnlisten).toHaveBeenCalledTimes(1);
    expect(secondUnlisten).not.toHaveBeenCalled();
    view.unmount();
    expect(secondUnlisten).toHaveBeenCalledTimes(1);
  });

  it("degrades gracefully when event registration or targeted ack emission is unavailable", async () => {
    mocks.listen.mockRejectedValueOnce(new Error("event API unavailable"));
    expect(() => renderHook(() => useQuickCaptureReceiver(vi.fn()))).not.toThrow();
    await act(async () => Promise.resolve());

    mocks.emitTo.mockRejectedValueOnce(new Error("capture window gone"));
    const createTask = vi.fn().mockResolvedValue(durable);
    renderHook(() => useQuickCaptureReceiver(createTask));
    const listener = await waitForListener();
    deliver(listener, request());
    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));
  });
});
