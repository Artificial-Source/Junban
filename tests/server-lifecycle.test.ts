import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppServices } from "../src/bootstrap.js";
import {
  createServerProcessLifecycle,
  FINAL_SHUTDOWN_TIMEOUT_MS,
  REQUEST_DRAIN_TIMEOUT_MS,
  RUNTIME_DISPOSAL_TIMEOUT_MS,
  type ProcessLifecycleTarget,
} from "../src/server-lifecycle.js";
import { createServerRuntime } from "../src/server-runtime.js";
import type { Logger } from "../src/utils/logger.js";

class FakeProcessTarget implements ProcessLifecycleTarget {
  readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  readonly exit = vi.fn((_code: number) => undefined);

  on(event: string, listener: (...args: unknown[]) => void): void {
    const listeners = this.listeners.get(event) ?? new Set();
    listeners.add(listener);
    this.listeners.set(event, listeners);
  }

  off(event: string, listener: (...args: unknown[]) => void): void {
    this.listeners.get(event)?.delete(listener);
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }

  listenerCount(event: string): number {
    return this.listeners.get(event)?.size ?? 0;
  }
}

function createLogger(): Logger {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("server runtime AI drain", () => {
  it("drains accepted AI background writes before plugin and event teardown", async () => {
    const gate = deferred<void>();
    const order: string[] = [];
    const runtime = createServerRuntime({
      aiBackgroundWork: {
        quiesce: vi.fn(() => order.push("ai-quiesce")),
        drain: vi.fn(async () => {
          await gate.promise;
          order.push("ai-drain");
        }),
      },
      pluginLoader: {
        prepareShutdown: vi.fn(async () => {
          order.push("plugin-prepare");
        }),
        dispose: vi.fn(async () => {
          order.push("plugin-dispose");
        }),
      },
      eventBus: {
        clear: vi.fn(() => order.push("events-clear")),
      },
      closeStorage: vi.fn(() => order.push("storage-close")),
    } as unknown as AppServices);

    const disposal = runtime.dispose();
    await Promise.resolve();
    expect(order).toEqual(["ai-quiesce"]);
    gate.resolve();
    await disposal;
    expect(order).toEqual([
      "ai-quiesce",
      "ai-drain",
      "plugin-prepare",
      "plugin-dispose",
      "events-clear",
      "storage-close",
    ]);
  });
});

describe("server process lifecycle", () => {
  it("allows runtime disposal longer than five seconds but within plugin unload timeout", async () => {
    vi.useFakeTimers();
    const processTarget = new FakeProcessTarget();
    const logger = createLogger();
    const unloadPlugin = vi.fn(
      () => new Promise<void>((resolve) => setTimeout(resolve, REQUEST_DRAIN_TIMEOUT_MS + 1_000)),
    );
    const clearEvents = vi.fn();
    const runtime = createServerRuntime({
      pluginLoader: { prepareShutdown: unloadPlugin, dispose: vi.fn(async () => undefined) },
      eventBus: { clear: clearEvents },
    } as unknown as AppServices);
    const lifecycle = createServerProcessLifecycle({
      server: { close: (callback) => callback() },
      disposeRuntime: runtime.dispose,
      logger,
      processTarget,
    });

    const shutdown = lifecycle.shutdown("SIGTERM");
    await vi.advanceTimersByTimeAsync(REQUEST_DRAIN_TIMEOUT_MS + 1_000);
    await shutdown;

    expect(REQUEST_DRAIN_TIMEOUT_MS + 1_000).toBeLessThan(RUNTIME_DISPOSAL_TIMEOUT_MS);
    expect(FINAL_SHUTDOWN_TIMEOUT_MS).toBeGreaterThan(RUNTIME_DISPOSAL_TIMEOUT_MS);
    expect(unloadPlugin).toHaveBeenCalledTimes(1);
    expect(clearEvents).toHaveBeenCalledTimes(1);
    expect(processTarget.exit).toHaveBeenCalledOnce();
    expect(processTarget.exit).toHaveBeenCalledWith(0);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("joins repeated and cross-signal shutdown requests", async () => {
    const processTarget = new FakeProcessTarget();
    const logger = createLogger();
    let finishDrain = (_error?: Error) => undefined;
    const close = vi.fn((callback: (error?: Error) => void) => {
      finishDrain = callback;
    });
    const disposeRuntime = vi.fn(async () => undefined);
    const lifecycle = createServerProcessLifecycle({
      server: { close },
      disposeRuntime,
      logger,
      processTarget,
    });

    const first = lifecycle.shutdown("SIGTERM");
    const joined = lifecycle.shutdown("SIGINT");
    expect(joined).toBe(first);
    expect(close).toHaveBeenCalledTimes(1);

    finishDrain();
    await first;

    expect(disposeRuntime).toHaveBeenCalledTimes(1);
    expect(processTarget.exit).toHaveBeenCalledOnce();
    expect(logger.info).toHaveBeenCalledWith(
      "SIGINT received; joining shutdown already in progress",
    );
  });

  it("honors a requested failure exit after graceful sidecar control drainage", async () => {
    const processTarget = new FakeProcessTarget();
    const disposeRuntime = vi.fn(async () => undefined);
    const lifecycle = createServerProcessLifecycle({
      server: { close: (callback) => callback() },
      disposeRuntime,
      logger: createLogger(),
      processTarget,
    });

    await lifecycle.shutdown("CONTROL_INVALID", 1);

    expect(disposeRuntime).toHaveBeenCalledOnce();
    expect(processTarget.exit).toHaveBeenCalledOnce();
    expect(processTarget.exit).toHaveBeenCalledWith(1);
  });

  it("installs idempotently and removes only its own process handlers", () => {
    const processTarget = new FakeProcessTarget();
    const externalSignalHandler = vi.fn();
    processTarget.on("SIGTERM", externalSignalHandler);
    const lifecycle = createServerProcessLifecycle({
      server: { close: vi.fn() },
      disposeRuntime: vi.fn(async () => undefined),
      logger: createLogger(),
      processTarget,
    });

    lifecycle.install();
    lifecycle.install();
    expect(processTarget.listenerCount("SIGTERM")).toBe(2);
    expect(processTarget.listenerCount("SIGINT")).toBe(1);
    expect(processTarget.listenerCount("uncaughtException")).toBe(1);
    expect(processTarget.listenerCount("unhandledRejection")).toBe(1);

    lifecycle.disposeHandlers();
    lifecycle.disposeHandlers();
    expect(processTarget.listenerCount("SIGTERM")).toBe(1);
    expect(processTarget.listeners.get("SIGTERM")).toContain(externalSignalHandler);
    expect(processTarget.listenerCount("SIGINT")).toBe(0);
    expect(processTarget.listenerCount("uncaughtException")).toBe(0);
    expect(processTarget.listenerCount("unhandledRejection")).toBe(0);
  });

  it("bounds request drain, skips runtime disposal, and logs forced termination", async () => {
    vi.useFakeTimers();
    const processTarget = new FakeProcessTarget();
    const logger = createLogger();
    const disposeRuntime = vi.fn(async () => undefined);
    const lifecycle = createServerProcessLifecycle({
      server: { close: vi.fn() },
      disposeRuntime,
      logger,
      processTarget,
    });

    const shutdown = lifecycle.shutdown("SIGTERM");
    await vi.advanceTimersByTimeAsync(REQUEST_DRAIN_TIMEOUT_MS);
    await shutdown;

    expect(disposeRuntime).not.toHaveBeenCalled();
    expect(processTarget.exit).toHaveBeenCalledWith(1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("request-drain timed out"),
      expect.objectContaining({ phase: "request-drain", timeoutMs: REQUEST_DRAIN_TIMEOUT_MS }),
    );
    expect(logger.error).toHaveBeenCalledWith(
      "Request drain was not confirmed; forcing termination without disposing the shared runtime",
      expect.objectContaining({ phase: "request-drain" }),
    );
  });

  it("keeps plugin and event services alive while a slow active handler outlives drain", async () => {
    vi.useFakeTimers();
    const processTarget = new FakeProcessTarget();
    const logger = createLogger();
    const handlerGate = deferred<void>();
    const preparePlugins = vi.fn(async () => undefined);
    const disposePlugins = vi.fn(async () => undefined);
    const clearEvents = vi.fn();
    const runtime = createServerRuntime({
      pluginLoader: { prepareShutdown: preparePlugins, dispose: disposePlugins },
      eventBus: { clear: clearEvents },
    } as unknown as AppServices);

    let activeRequests = 0;
    let drained: ((error?: Error) => void) | undefined;
    const server = {
      close: vi.fn((callback: (error?: Error) => void) => {
        if (activeRequests === 0) callback();
        else drained = callback;
      }),
    };
    const serviceProbe = (): boolean =>
      preparePlugins.mock.calls.length === 0 && clearEvents.mock.calls.length === 0;
    const slowHandler = (async () => {
      activeRequests += 1;
      const servicesAvailableAtStart = serviceProbe();
      await handlerGate.promise;
      const servicesAvailableBeforeDrain = serviceProbe();
      activeRequests -= 1;
      drained?.();
      return { servicesAvailableAtStart, servicesAvailableBeforeDrain };
    })();

    const lifecycle = createServerProcessLifecycle({
      server,
      disposeRuntime: runtime.dispose,
      logger,
      processTarget,
    });
    const shutdown = lifecycle.shutdown("SIGTERM");

    await vi.advanceTimersByTimeAsync(REQUEST_DRAIN_TIMEOUT_MS);
    await shutdown;

    expect(activeRequests).toBe(1);
    expect(preparePlugins).not.toHaveBeenCalled();
    expect(disposePlugins).not.toHaveBeenCalled();
    expect(clearEvents).not.toHaveBeenCalled();
    expect(processTarget.exit).toHaveBeenCalledWith(1);

    handlerGate.resolve();
    await expect(slowHandler).resolves.toEqual({
      servicesAvailableAtStart: true,
      servicesAvailableBeforeDrain: true,
    });
    expect(activeRequests).toBe(0);
    expect(preparePlugins).not.toHaveBeenCalled();
    expect(clearEvents).not.toHaveBeenCalled();
  });
});
