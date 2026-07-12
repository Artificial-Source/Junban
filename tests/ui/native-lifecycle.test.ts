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
  getServices: () => state.getServices(),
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
    state.direct = false;
    state.handler = null;
    state.getServices.mockReset();
    state.listen.mockClear();
    state.invoke.mockReset();
    state.invoke.mockResolvedValue(undefined);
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

  it("delegates production preparation, joins repeats, and acknowledges once", async () => {
    state.direct = true;
    const gate = deferred<void>();
    const services = {
      prepareShutdown: vi.fn(() => gate.promise),
      cancelShutdownPreparation: vi.fn(),
    };
    state.getServices.mockResolvedValue(services);
    const { installNativeLifecycle } = await import("../../src/ui/native-lifecycle.js");
    await installNativeLifecycle();

    state.handler?.({ payload: { action: "restart" } });
    state.handler?.({ payload: { action: "restart" } });
    await vi.waitFor(() => expect(services.prepareShutdown).toHaveBeenCalledTimes(1));

    gate.resolve();
    await vi.waitFor(() =>
      expect(state.invoke).toHaveBeenCalledWith("complete_shutdown", { action: "restart" }),
    );
    expect(state.invoke).toHaveBeenCalledTimes(2); // renderer-ready + one completion
    expect(state.invoke).toHaveBeenCalledWith("complete_shutdown", { action: "restart" });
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
