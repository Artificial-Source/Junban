import { describe, it, expect, vi } from "vitest";
import { UndoManager, type UndoableAction } from "../../src/core/undo.js";

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createAction(desc: string, log: string[]): UndoableAction {
  return {
    description: desc,
    execute: vi.fn(async () => {
      log.push(`exec:${desc}`);
    }),
    undo: vi.fn(async () => {
      log.push(`undo:${desc}`);
    }),
  };
}

describe("UndoManager", () => {
  it("performs an action", async () => {
    const mgr = new UndoManager();
    const log: string[] = [];
    const action = createAction("a", log);

    await mgr.perform(action);
    expect(log).toEqual(["exec:a"]);
    expect(mgr.canUndo()).toBe(true);
    expect(mgr.canRedo()).toBe(false);
  });

  it("single-flights concurrent performs of the same action instance", async () => {
    const mgr = new UndoManager();
    const executeGate = createDeferred<void>();
    const action: UndoableAction = {
      description: "single flight",
      execute: vi.fn(() => executeGate.promise),
      undo: vi.fn().mockResolvedValue(undefined),
    };

    const first = mgr.perform(action);
    const second = mgr.perform(action);

    expect(second).toBe(first);
    await vi.waitFor(() => expect(action.execute).toHaveBeenCalledTimes(1));
    executeGate.resolve();
    await Promise.all([first, second]);

    expect(action.execute).toHaveBeenCalledTimes(1);
    expect(await mgr.undo()).toBe(action);
    expect(await mgr.undo()).toBeNull();
  });

  it("allows a failed single-flight action to be retried after it settles", async () => {
    const mgr = new UndoManager();
    const action: UndoableAction = {
      description: "retry",
      execute: vi
        .fn<UndoableAction["execute"]>()
        .mockRejectedValueOnce(new Error("outcome unknown"))
        .mockResolvedValueOnce(undefined),
      undo: vi.fn().mockResolvedValue(undefined),
    };

    const first = mgr.perform(action);
    const joined = mgr.perform(action);
    await expect(first).rejects.toThrow("outcome unknown");
    await expect(joined).rejects.toThrow("outcome unknown");
    await mgr.perform(action);

    expect(action.execute).toHaveBeenCalledTimes(2);
    expect(mgr.canUndo()).toBe(true);
  });

  it("undoes and redoes an action", async () => {
    const mgr = new UndoManager();
    const log: string[] = [];
    const action = createAction("a", log);

    await mgr.perform(action);
    const undone = await mgr.undo();

    expect(undone).toBe(action);
    expect(log).toEqual(["exec:a", "undo:a"]);
    expect(mgr.canUndo()).toBe(false);
    expect(mgr.canRedo()).toBe(true);

    const redone = await mgr.redo();
    expect(redone).toBe(action);
    expect(log).toEqual(["exec:a", "undo:a", "exec:a"]);
  });

  it("binds guarded redo to the exact stack entry token", async () => {
    const mgr = new UndoManager();
    const log: string[] = [];
    const actionA = createAction("a", log);
    const actionB = createAction("b", log);
    await mgr.perform(actionA);
    await mgr.perform(actionB);

    const undoneB = await mgr.undoWithToken();
    const undoneA = await mgr.undoWithToken();

    expect(undoneB?.action).toBe(actionB);
    expect(undoneA?.action).toBe(actionA);
    expect(mgr.peekRedo()?.token).toBe(undoneA?.token);
    expect(await mgr.redoWithToken(undoneB!.token)).toBeNull();
    expect(log).toEqual(["exec:a", "exec:b", "undo:b", "undo:a"]);

    const redoneA = await mgr.redoWithToken(undoneA!.token);
    expect(redoneA?.action).toBe(actionA);
    expect(log).toEqual(["exec:a", "exec:b", "undo:b", "undo:a", "exec:a"]);
  });

  it("returns null when nothing to undo/redo", async () => {
    const mgr = new UndoManager();
    expect(await mgr.undo()).toBeNull();
    expect(await mgr.redo()).toBeNull();
  });

  it("clears redo stack on new perform", async () => {
    const mgr = new UndoManager();
    const log: string[] = [];

    await mgr.perform(createAction("a", log));
    await mgr.undo();
    expect(mgr.canRedo()).toBe(true);

    await mgr.perform(createAction("b", log));
    expect(mgr.canRedo()).toBe(false);
  });

  it("undoes an exact older action without undoing unrelated newer history", async () => {
    const mgr = new UndoManager();
    const log: string[] = [];
    const completion = createAction("completion", log);
    const unrelated = createAction("unrelated", log);

    await mgr.perform(completion);
    await mgr.perform(unrelated);

    const reversed = await mgr.undoAction(completion);

    expect(reversed?.action).toBe(completion);
    expect(log).toEqual(["exec:completion", "exec:unrelated", "undo:completion"]);
    expect(mgr.canUndo()).toBe(true);
    expect(mgr.peekRedo()).toBe(reversed);

    expect(await mgr.undo()).toBe(unrelated);
    expect(await mgr.redo()).toBe(unrelated);
    expect(await mgr.redo()).toBe(completion);
    expect(log).toEqual([
      "exec:completion",
      "exec:unrelated",
      "undo:completion",
      "undo:unrelated",
      "exec:unrelated",
      "exec:completion",
    ]);
  });

  it("does not disturb history when an exact action is unavailable or its undo fails", async () => {
    const mgr = new UndoManager();
    const unavailable = createAction("unavailable", []);
    let shouldFail = true;
    const retained: UndoableAction = {
      description: "retained",
      execute: vi.fn().mockResolvedValue(undefined),
      undo: vi.fn(async () => {
        if (shouldFail) throw new Error("exact undo failed");
      }),
    };
    await mgr.perform(retained);

    expect(await mgr.undoAction(unavailable)).toBeNull();
    await expect(mgr.undoAction(retained)).rejects.toThrow("exact undo failed");
    expect(mgr.canUndo()).toBe(true);
    expect(mgr.canRedo()).toBe(false);

    shouldFail = false;
    expect((await mgr.undoAction(retained))?.action).toBe(retained);
  });

  it("respects max stack depth (50)", async () => {
    const mgr = new UndoManager();
    const log: string[] = [];

    for (let i = 0; i < 60; i++) {
      await mgr.perform(createAction(`${i}`, log));
    }

    // Should only be able to undo 50 times
    let count = 0;
    while (mgr.canUndo()) {
      await mgr.undo();
      count++;
    }
    expect(count).toBe(50);
  });

  it("discards action-owned state on history eviction but not undo/redo movement", async () => {
    const mgr = new UndoManager();
    const retained: UndoableAction = {
      ...createAction("retained", []),
      discard: vi.fn(),
    };

    await mgr.perform(retained);
    const undone = await mgr.undoWithToken();
    expect(retained.discard).not.toHaveBeenCalled();
    await mgr.redoWithToken(undone!.token);
    expect(retained.discard).not.toHaveBeenCalled();

    for (let index = 0; index < 50; index += 1) {
      await mgr.perform(createAction(`new-${index}`, []));
    }

    expect(retained.discard).toHaveBeenCalledTimes(1);
  });

  it("discards invalidated redo actions when a new action is performed", async () => {
    const mgr = new UndoManager();
    const discarded: UndoableAction = {
      ...createAction("discarded redo", []),
      discard: vi.fn(),
    };

    await mgr.perform(discarded);
    await mgr.undo();
    await mgr.perform(createAction("new action", []));

    expect(discarded.discard).toHaveBeenCalledTimes(1);
  });

  it("does not discard an action while another history entry still retains it", async () => {
    const mgr = new UndoManager();
    const shared: UndoableAction = {
      ...createAction("shared", []),
      discard: vi.fn(),
    };

    await mgr.perform(shared);
    await mgr.perform(shared);
    for (let index = 0; index < 49; index += 1) {
      await mgr.perform(createAction(`other-${index}`, []));
    }
    expect(shared.discard).not.toHaveBeenCalled();

    await mgr.perform(createAction("evict-final-shared-entry", []));
    expect(shared.discard).toHaveBeenCalledTimes(1);
  });

  it("notifies subscribers", async () => {
    const mgr = new UndoManager();
    const listener = vi.fn();
    mgr.subscribe(listener);

    await mgr.perform(createAction("a", []));
    expect(listener).toHaveBeenCalledTimes(1);

    await mgr.undo();
    expect(listener).toHaveBeenCalledTimes(2);

    await mgr.redo();
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("allows unsubscribe", async () => {
    const mgr = new UndoManager();
    const listener = vi.fn();
    const unsub = mgr.subscribe(listener);

    await mgr.perform(createAction("a", []));
    expect(listener).toHaveBeenCalledTimes(1);

    unsub();
    await mgr.perform(createAction("b", []));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("serializes overlapping perform and undo calls", async () => {
    const mgr = new UndoManager();
    const log: string[] = [];
    const executeGate = createDeferred<void>();

    const action: UndoableAction = {
      description: "a",
      execute: vi.fn(async () => {
        log.push("exec:start");
        await executeGate.promise;
        log.push("exec:end");
      }),
      undo: vi.fn(async () => {
        log.push("undo:a");
      }),
    };

    const performPromise = mgr.perform(action);
    const undoPromise = mgr.undo();

    executeGate.resolve();
    await performPromise;
    const undone = await undoPromise;

    expect(undone).toBe(action);
    expect(log).toEqual(["exec:start", "exec:end", "undo:a"]);
    expect(mgr.canUndo()).toBe(false);
    expect(mgr.canRedo()).toBe(true);
  });

  it("serializes overlapping undo and redo calls", async () => {
    const mgr = new UndoManager();
    const log: string[] = [];
    const undoGate = createDeferred<void>();

    const actionA = createAction("a", log);
    const actionB: UndoableAction = {
      description: "b",
      execute: vi.fn(async () => {
        log.push("exec:b");
      }),
      undo: vi.fn(async () => {
        log.push("undo:b:start");
        await undoGate.promise;
        log.push("undo:b:end");
      }),
    };

    await mgr.perform(actionA);
    await mgr.perform(actionB);

    const undoPromise = mgr.undo();
    const redoPromise = mgr.redo();

    undoGate.resolve();

    const undone = await undoPromise;
    const redone = await redoPromise;

    expect(undone).toBe(actionB);
    expect(redone).toBe(actionB);
    expect(log).toEqual(["exec:a", "exec:b", "undo:b:start", "undo:b:end", "exec:b"]);
    expect(mgr.canUndo()).toBe(true);
    expect(mgr.canRedo()).toBe(false);
  });

  it("serializes overlapping perform calls", async () => {
    const mgr = new UndoManager();
    const log: string[] = [];
    const executeGate = createDeferred<void>();

    const actionA: UndoableAction = {
      description: "a",
      execute: vi.fn(async () => {
        log.push("exec:a:start");
        await executeGate.promise;
        log.push("exec:a:end");
      }),
      undo: vi.fn(async () => {
        log.push("undo:a");
      }),
    };
    const actionB: UndoableAction = {
      description: "b",
      execute: vi.fn(async () => {
        log.push("exec:b");
      }),
      undo: vi.fn(async () => {
        log.push("undo:b");
      }),
    };

    const performA = mgr.perform(actionA);
    const performB = mgr.perform(actionB);

    executeGate.resolve();
    await performA;
    await performB;

    expect(log).toEqual(["exec:a:start", "exec:a:end", "exec:b"]);

    await mgr.undo();
    await mgr.undo();
    expect(log).toEqual(["exec:a:start", "exec:a:end", "exec:b", "undo:b", "undo:a"]);
  });

  it("retains the exact undo entry and flags when undo fails", async () => {
    const mgr = new UndoManager();
    let shouldFail = true;
    const action: UndoableAction = {
      description: "recoverable undo",
      execute: vi.fn().mockResolvedValue(undefined),
      undo: vi.fn(async () => {
        if (shouldFail) throw new Error("undo failed");
      }),
    };
    await mgr.perform(action);

    await expect(mgr.undoWithToken()).rejects.toThrow("undo failed");
    expect(mgr.canUndo()).toBe(true);
    expect(mgr.canRedo()).toBe(false);

    shouldFail = false;
    const retained = await mgr.undoWithToken();
    expect(retained?.action).toBe(action);
    expect(mgr.peekRedo()).toBe(retained);
    expect(mgr.canUndo()).toBe(false);
    expect(mgr.canRedo()).toBe(true);
  });

  it("retains the exact redo entry and flags when redo fails", async () => {
    const mgr = new UndoManager();
    let execution = 0;
    const action: UndoableAction = {
      description: "recoverable redo",
      execute: vi.fn(async () => {
        execution += 1;
        if (execution === 2) throw new Error("redo failed");
      }),
      undo: vi.fn().mockResolvedValue(undefined),
    };
    await mgr.perform(action);
    const undone = await mgr.undoWithToken();

    await expect(mgr.redoWithToken(undone!.token)).rejects.toThrow("redo failed");
    expect(mgr.peekRedo()).toBe(undone);
    expect(mgr.canUndo()).toBe(false);
    expect(mgr.canRedo()).toBe(true);
  });

  it("continues processing queued operations after a failure", async () => {
    const mgr = new UndoManager();
    const log: string[] = [];
    const failGate = createDeferred<void>();
    const error = new Error("execute failed");

    const failingAction: UndoableAction = {
      description: "fail",
      execute: vi.fn(async () => {
        log.push("exec:fail:start");
        await failGate.promise;
        log.push("exec:fail:error");
        throw error;
      }),
      undo: vi.fn(async () => {
        log.push("undo:fail");
      }),
    };

    const succeedingAction = createAction("ok", log);

    const failingPerform = mgr.perform(failingAction);
    const succeedingPerform = mgr.perform(succeedingAction);

    failGate.resolve();

    await expect(failingPerform).rejects.toThrow("execute failed");
    await succeedingPerform;

    expect(log).toEqual(["exec:fail:start", "exec:fail:error", "exec:ok"]);
    expect(mgr.canUndo()).toBe(true);
    expect(mgr.canRedo()).toBe(false);

    const undone = await mgr.undo();
    expect(undone).toBe(succeedingAction);
    expect(mgr.canRedo()).toBe(true);
  });
});
