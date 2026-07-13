import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/utils/diagnostics.js", () => ({ recordDiagnostic: vi.fn() }));

import { createApplicationLifecycle } from "../src/application-lifecycle.js";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

describe("application lifecycle persistence owner", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("serializes writes and flushes mutations made during an older write", async () => {
    const firstWrite = deferred<void>();
    const write = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(() => firstWrite.promise)
      .mockResolvedValue(undefined);
    const lifecycle = createApplicationLifecycle({ write, tauri: false, debounceMs: 10 });
    await lifecycle.start();

    lifecycle.markDirty();
    await vi.advanceTimersByTimeAsync(10);
    expect(write).toHaveBeenCalledTimes(1);

    lifecycle.markDirty();
    const flushing = lifecycle.flush();
    await Promise.resolve();
    expect(write).toHaveBeenCalledTimes(1);

    firstWrite.resolve();
    await flushing;
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("retries a bounded number of times and fails closed without native completion", async () => {
    const write = vi.fn<() => Promise<void>>().mockRejectedValue(new Error("disk full"));
    const complete = vi.fn(async () => undefined);
    const cancel = vi.fn(async () => undefined);
    const cancelPreparation = vi.fn();
    const lifecycle = createApplicationLifecycle({
      write,
      tauri: true,
      flushAttempts: 3,
      listenForNativeShutdown: vi.fn(async () => () => undefined),
      completeNativeShutdown: complete,
      cancelNativeShutdown: cancel,
      cancelShutdownPreparation: cancelPreparation,
    });
    await lifecycle.start();
    lifecycle.markDirty();

    await expect(lifecycle.requestShutdown("quit")).rejects.toThrow("disk full");
    expect(write).toHaveBeenCalledTimes(3);
    expect(complete).not.toHaveBeenCalled();
    expect(cancelPreparation).toHaveBeenCalledWith("quit");
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("joins repeated shutdown requests behind one flush and acknowledgment", async () => {
    const pendingWrite = deferred<void>();
    const complete = vi.fn(async () => undefined);
    const lifecycle = createApplicationLifecycle({
      write: vi.fn(() => pendingWrite.promise),
      tauri: true,
      listenForNativeShutdown: vi.fn(async () => () => undefined),
      completeNativeShutdown: complete,
      cancelNativeShutdown: vi.fn(async () => undefined),
    });
    await lifecycle.start();
    lifecycle.markDirty();

    const first = lifecycle.requestShutdown("quit");
    const repeated = lifecycle.requestShutdown("quit");
    expect(repeated).toBe(first);
    expect(() => lifecycle.markDirty()).toThrow("shutting down");

    pendingWrite.resolve();
    await Promise.all([first, repeated]);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledWith("quit");
  });

  it("joins shell preparation before the final flush and native acknowledgment", async () => {
    const order: string[] = [];
    const prepareGate = deferred<void>();
    const cancelPreparation = vi.fn(() => order.push("resume"));
    const complete = vi.fn(async () => {
      order.push("acknowledge");
    });
    const lifecycle = createApplicationLifecycle({
      write: vi.fn(async () => {
        order.push("flush");
      }),
      tauri: true,
      listenForNativeShutdown: vi.fn(async () => () => undefined),
      completeNativeShutdown: complete,
      cancelNativeShutdown: vi.fn(async () => undefined),
      prepareShutdown: vi.fn(async () => {
        order.push("prepare");
        await prepareGate.promise;
      }),
      cancelShutdownPreparation: cancelPreparation,
    });
    await lifecycle.start();
    lifecycle.markDirty();

    const first = lifecycle.requestShutdown("quit");
    const repeated = lifecycle.requestShutdown("restart");
    expect(repeated).toBe(first);
    expect(order).toEqual(["prepare"]);
    prepareGate.resolve();
    await first;
    expect(order).toEqual(["prepare", "flush", "acknowledge"]);
    expect(complete).toHaveBeenCalledWith("quit");
    expect(cancelPreparation).not.toHaveBeenCalled();
  });

  it("allows only scoped unload writes while quiesced", async () => {
    const write = vi.fn(async () => undefined);
    const lifecycle = createApplicationLifecycle({ write, tauri: false });
    await lifecycle.start();
    lifecycle.quiesce();

    expect(() => lifecycle.reserveMutation()).toThrow("shutting down");
    lifecycle.cleanupMutations.reserveMutation().markDirty();
    await lifecycle.flush();
    expect(write).toHaveBeenCalledTimes(1);

    lifecycle.resume();
    expect(() => lifecycle.reserveMutation()).not.toThrow();
  });

  it("lets a pre-quiescence reservation classify success without reopening writes", async () => {
    const write = vi.fn(async () => undefined);
    const lifecycle = createApplicationLifecycle({ write, tauri: false });
    await lifecycle.start();

    const accepted = lifecycle.reserveMutation();
    lifecycle.quiesce();
    expect(() => lifecycle.reserveMutation()).toThrow("shutting down");
    accepted.markDirty();
    accepted.markDirty();

    await lifecycle.flush();
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("restores preparation before canceling a failed native command", async () => {
    const restoreGate = deferred<void>();
    const order: string[] = [];
    const lifecycle = createApplicationLifecycle({
      write: vi.fn(async () => undefined),
      tauri: true,
      listenForNativeShutdown: vi.fn(async () => () => undefined),
      completeNativeShutdown: vi.fn(async () => {
        order.push("complete");
        throw new Error("native command failed");
      }),
      cancelShutdownPreparation: vi.fn(async () => {
        order.push("restore");
        await restoreGate.promise;
        order.push("restored");
      }),
      cancelNativeShutdown: vi.fn(async () => {
        order.push("cancel-native");
      }),
    });
    await lifecycle.start();

    const first = lifecycle.requestShutdown("quit");
    const repeated = lifecycle.requestShutdown("quit");
    expect(repeated).toBe(first);
    await flushMicrotasks();
    expect(order).toEqual(["complete", "restore"]);

    restoreGate.resolve();
    await expect(first).rejects.toThrow("native command failed");
    expect(order).toEqual(["complete", "restore", "restored", "cancel-native"]);
    expect(() => lifecycle.reserveMutation()).not.toThrow();
  });

  it("remains quiesced after failed restoration and resumes only after a retry succeeds", async () => {
    const cancelPreparation = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("restoration failed"))
      .mockResolvedValue(undefined);
    const lifecycle = createApplicationLifecycle({
      write: vi.fn(async () => undefined),
      tauri: true,
      listenForNativeShutdown: vi.fn(async () => () => undefined),
      completeNativeShutdown: vi.fn(async () => {
        throw new Error("native command failed");
      }),
      cancelShutdownPreparation: cancelPreparation,
      cancelNativeShutdown: vi.fn(async () => undefined),
    });
    await lifecycle.start();

    await expect(lifecycle.requestShutdown("quit")).rejects.toThrow("partially restored");
    expect(() => lifecycle.reserveMutation()).toThrow("shutting down");

    await expect(lifecycle.requestShutdown("quit")).rejects.toThrow("native command failed");
    expect(cancelPreparation).toHaveBeenCalledTimes(2);
    expect(() => lifecycle.reserveMutation()).not.toThrow();
  });

  it("times out a hung flush and cancels the native shutdown", async () => {
    const cancel = vi.fn(async () => undefined);
    const lifecycle = createApplicationLifecycle({
      write: vi.fn(() => new Promise<void>(() => undefined)),
      tauri: true,
      flushTimeoutMs: 100,
      listenForNativeShutdown: vi.fn(async () => () => undefined),
      completeNativeShutdown: vi.fn(async () => undefined),
      cancelNativeShutdown: cancel,
    });
    await lifecycle.start();
    lifecycle.markDirty();

    const shutdown = lifecycle.requestShutdown("restart");
    const assertion = expect(shutdown).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(100);
    await assertion;
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("keeps failed disposal dirty and resumes background retry", async () => {
    const write = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("locked"))
      .mockRejectedValueOnce(new Error("locked"))
      .mockRejectedValueOnce(new Error("locked"))
      .mockResolvedValue(undefined);
    const lifecycle = createApplicationLifecycle({ write, tauri: false, debounceMs: 25 });
    await lifecycle.start();
    lifecycle.markDirty();

    await expect(lifecycle.dispose()).rejects.toThrow("locked");
    expect(write).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(25);
    expect(write).toHaveBeenCalledTimes(4);
    await lifecycle.dispose();
  });

  it("flushes dirty state before disposal completes", async () => {
    const write = vi.fn(async () => undefined);
    const lifecycle = createApplicationLifecycle({ write, tauri: false });
    await lifecycle.start();
    lifecycle.markDirty();

    await lifecycle.dispose();
    expect(write).toHaveBeenCalledTimes(1);
    await expect(lifecycle.flush()).rejects.toThrow("disposed");
  });
});
