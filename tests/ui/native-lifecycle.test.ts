import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  direct: false,
  handler: null as ((event: { payload: unknown }) => void) | null,
  getServices: vi.fn(),
  listen: vi.fn(async (_event: string, handler: (event: { payload: unknown }) => void) => {
    state.handler = handler;
    return () => {
      state.handler = null;
    };
  }),
  invoke: vi.fn(async () => undefined),
}));

vi.mock("../../src/utils/tauri.js", () => ({ isTauri: () => true }));
vi.mock("../../src/ui/api/helpers.js", () => ({
  useDirectServices: () => state.direct,
}));
vi.mock("../../src/ui/api/direct-services.js", () => ({
  getPrivilegedServices: () => state.getServices(),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: state.listen }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: state.invoke }));
vi.mock("../../src/utils/diagnostics.js", () => ({ recordDiagnostic: vi.fn() }));

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
}

describe("renderer native lifecycle shell", () => {
  beforeEach(() => {
    vi.resetModules();
    window.history.replaceState(null, "", "/");
    state.direct = false;
    state.handler = null;
    state.getServices.mockReset();
    state.listen.mockClear();
    state.invoke.mockReset();
    state.invoke.mockResolvedValue(undefined);
  });

  it("does not install or handle shutdown events in the quick-capture renderer", async () => {
    window.history.replaceState(null, "", "/quick-capture");
    const { installNativeLifecycle, isMainApplicationRenderer, requestNativeApplicationShutdown } =
      await import("../../src/ui/native-lifecycle.js");

    expect(isMainApplicationRenderer()).toBe(false);
    await installNativeLifecycle();
    await expect(requestNativeApplicationShutdown("quit")).rejects.toThrow("main renderer");

    expect(state.listen).not.toHaveBeenCalled();
    expect(state.invoke).not.toHaveBeenCalled();
    expect(state.handler).toBeNull();
  });

  it("joins repeated early installation behind one native listener", async () => {
    const { installNativeLifecycleEarly } = await import("../../src/ui/native-lifecycle.js");

    await Promise.all([installNativeLifecycleEarly(), installNativeLifecycleEarly()]);

    expect(state.listen).toHaveBeenCalledTimes(1);
    expect(state.invoke).toHaveBeenCalledTimes(1);
    expect(state.invoke).toHaveBeenLastCalledWith("renderer_ready_for_shutdown");
  });

  it("retains one listener when native readiness acknowledgement is ambiguous and retries it", async () => {
    const unlisten = vi.fn(() => {
      state.handler = null;
    });
    state.listen.mockImplementationOnce(
      async (_event: string, handler: (event: { payload: unknown }) => void) => {
        state.handler = handler;
        return unlisten;
      },
    );
    state.invoke.mockRejectedValueOnce(new Error("readiness unavailable"));
    const { installNativeLifecycle } = await import("../../src/ui/native-lifecycle.js");

    await expect(installNativeLifecycle()).rejects.toThrow("readiness unavailable");

    // The readiness command may have reached native code while its response
    // was lost, so this installed listener remains usable for a native event.
    expect(unlisten).not.toHaveBeenCalled();
    expect(state.handler).not.toBeNull();

    state.invoke.mockResolvedValue(undefined);
    await installNativeLifecycle();
    expect(state.listen).toHaveBeenCalledTimes(1);
    expect(state.invoke).toHaveBeenCalledTimes(2);
    expect(state.invoke).toHaveBeenLastCalledWith("renderer_ready_for_shutdown");
  });

  it("handles the typed native object payload and waits for fetch-mode teardown", async () => {
    const gate = deferred<void>();
    const { installNativeLifecycle, RENDERER_SHUTDOWN_PREPARATION_EVENT } =
      await import("../../src/ui/native-lifecycle.js");
    window.addEventListener(
      RENDERER_SHUTDOWN_PREPARATION_EVENT,
      ((event: CustomEvent<{ action: string; waitUntil(promise: Promise<void>): void }>) => {
        expect(event.detail.action).toBe("quit");
        event.detail.waitUntil(gate.promise);
      }) as EventListener,
      { once: true },
    );

    await installNativeLifecycle();
    expect(state.invoke).toHaveBeenCalledWith("renderer_ready_for_shutdown");
    state.handler?.({ payload: { action: "quit" } });
    await flushMicrotasks();
    expect(state.invoke).not.toHaveBeenCalledWith("complete_shutdown", { action: "quit" });

    gate.resolve();
    await flushMicrotasks();
    expect(state.invoke).toHaveBeenCalledWith("complete_shutdown", { action: "quit" });
  });

  it("joins renderer preparation before direct runtime quiescence and acknowledges once", async () => {
    state.direct = true;
    const rendererGate = deferred<void>();
    const runtimeGate = deferred<void>();
    const order: string[] = [];
    const services = {
      prepareShutdown: vi.fn(async () => {
        order.push("runtime-prepare");
        await runtimeGate.promise;
      }),
      cancelShutdownPreparation: vi.fn(),
    };
    state.getServices.mockResolvedValue(services);
    const { installNativeLifecycle, RENDERER_SHUTDOWN_PREPARATION_EVENT } =
      await import("../../src/ui/native-lifecycle.js");
    window.addEventListener(
      RENDERER_SHUTDOWN_PREPARATION_EVENT,
      ((event: CustomEvent<{ waitUntil(promise: Promise<void>): void }>) => {
        order.push("renderer-prepare");
        event.detail.waitUntil(rendererGate.promise);
      }) as EventListener,
      { once: true },
    );
    await installNativeLifecycle();

    state.handler?.({ payload: { action: "restart" } });
    state.handler?.({ payload: { action: "restart" } });
    await vi.waitFor(() => expect(order).toEqual(["renderer-prepare"]));
    expect(services.prepareShutdown).not.toHaveBeenCalled();

    rendererGate.resolve();
    await vi.waitFor(() => expect(services.prepareShutdown).toHaveBeenCalledTimes(1));
    expect(order).toEqual(["renderer-prepare", "runtime-prepare"]);
    runtimeGate.resolve();
    await vi.waitFor(() =>
      expect(state.invoke).toHaveBeenCalledWith("complete_shutdown", { action: "restart" }),
    );
    expect(state.invoke).toHaveBeenCalledTimes(2); // renderer-ready + one completion
  });

  it("restores the direct runtime before dispatching and joining renderer cancellation", async () => {
    state.direct = true;
    const cancellationGate = deferred<void>();
    const order: string[] = [];
    const services = {
      prepareShutdown: vi.fn(async () => undefined),
      cancelShutdownPreparation: vi.fn(async () => {
        order.push("runtime-restored");
      }),
    };
    state.getServices.mockResolvedValue(services);
    state.invoke.mockImplementation(async (command: string) => {
      if (command === "complete_shutdown") throw new Error("native completion failed");
    });
    const { installNativeLifecycle, RENDERER_SHUTDOWN_CANCELLATION_EVENT } =
      await import("../../src/ui/native-lifecycle.js");
    window.addEventListener(
      RENDERER_SHUTDOWN_CANCELLATION_EVENT,
      ((event: CustomEvent<{ action: string; waitUntil(promise: Promise<void>): void }>) => {
        expect(event.detail.action).toBe("restart");
        order.push("renderer-cancel");
        event.detail.waitUntil(cancellationGate.promise);
      }) as EventListener,
      { once: true },
    );
    await installNativeLifecycle();

    state.handler?.({ payload: { action: "restart" } });
    await vi.waitFor(() => expect(order).toEqual(["runtime-restored", "renderer-cancel"]));
    expect(state.invoke).not.toHaveBeenCalledWith("cancel_shutdown");

    cancellationGate.resolve();
    await vi.waitFor(() => expect(state.invoke).toHaveBeenCalledWith("cancel_shutdown"));
  });

  it("cancels native shutdown when a renderer owner release remains ambiguous", async () => {
    const cancellations: string[] = [];
    const {
      installNativeLifecycle,
      RENDERER_SHUTDOWN_PREPARATION_EVENT,
      RENDERER_SHUTDOWN_CANCELLATION_EVENT,
    } = await import("../../src/ui/native-lifecycle.js");
    window.addEventListener(
      RENDERER_SHUTDOWN_PREPARATION_EVENT,
      ((event: CustomEvent<{ waitUntil(promise: Promise<void>): void }>) => {
        event.detail.waitUntil(Promise.reject(new Error("release outcome ambiguous")));
      }) as EventListener,
      { once: true },
    );
    window.addEventListener(
      RENDERER_SHUTDOWN_CANCELLATION_EVENT,
      ((event: CustomEvent<{ action: string; waitUntil(promise: Promise<void>): void }>) => {
        cancellations.push(event.detail.action);
        event.detail.waitUntil(Promise.resolve());
      }) as EventListener,
      { once: true },
    );
    await installNativeLifecycle();

    state.handler?.({ payload: { action: "restart" } });
    await vi.waitFor(() => expect(state.invoke).toHaveBeenCalledWith("cancel_shutdown"));

    expect(cancellations).toEqual(["restart"]);
    expect(state.invoke).not.toHaveBeenCalledWith("complete_shutdown", { action: "restart" });
  });

  it("cancels visibly when direct runtime bootstrap fails instead of stranding quit", async () => {
    state.direct = true;
    state.getServices.mockRejectedValue(new Error("database unavailable"));
    const errors: string[] = [];
    window.addEventListener(
      "junban:lifecycle-error",
      ((event: CustomEvent<string>) => errors.push(event.detail)) as EventListener,
      { once: true },
    );
    const { installNativeLifecycle } = await import("../../src/ui/native-lifecycle.js");
    await installNativeLifecycle();

    state.handler?.({ payload: { action: "quit" } });
    await vi.waitFor(() => expect(state.invoke).toHaveBeenCalledWith("cancel_shutdown"));

    expect(state.invoke).not.toHaveBeenCalledWith("complete_shutdown", { action: "quit" });
    expect(errors.join("\n")).toContain("database unavailable");
  });

  it("rejects malformed native payloads and cancels the pending request", async () => {
    const { installNativeLifecycle } = await import("../../src/ui/native-lifecycle.js");
    await installNativeLifecycle();

    state.handler?.({ payload: "quit" });
    await flushMicrotasks();

    expect(state.invoke).toHaveBeenCalledWith("cancel_shutdown");
    expect(state.invoke).not.toHaveBeenCalledWith("complete_shutdown", expect.anything());
  });
});
