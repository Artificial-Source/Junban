import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createStorage() {
  return {
    getPluginPermissions: vi.fn(() => null),
    setAppSetting: vi.fn(),
  } as any;
}

async function createRuntime(options?: {
  saveDbFile?: (data: Uint8Array) => Promise<void>;
  image?: () => number;
}) {
  const closes: Array<ReturnType<typeof vi.fn>> = [];
  const createWebDb = vi.fn(async () => {
    const close = vi.fn();
    closes.push(close);
    return {
      db: {},
      sqlite: {
        export: vi.fn(() => Uint8Array.of(options?.image?.() ?? 1)),
        close,
        getRowsModified: vi.fn(() => 0),
      },
    };
  });
  const saveDbFile = vi.fn(options?.saveDbFile ?? (async () => undefined));

  vi.doMock("../../../src/db/client-web.js", () => ({ createWebDb }));
  vi.doMock("../../../src/db/migrate-web.js", () => ({
    hasPendingWebMigrations: vi.fn(() => false),
    runWebMigrations: vi.fn(() => false),
  }));
  vi.doMock("../../../src/db/persistence.js", () => ({
    loadDbFile: vi.fn(async () => null),
    saveDbFile,
    saveDbMigrationBackup: vi.fn(async () => undefined),
  }));
  vi.doMock("../../../src/storage/sqlite-backend.js", () => ({
    SQLiteBackend: vi.fn(function SQLiteBackend() {
      return createStorage();
    }),
  }));
  vi.doMock("../../../src/utils/tauri.js", () => ({ isTauri: vi.fn(() => false) }));
  vi.doMock("../../../src/plugins/builtin/registry.js", () => ({
    BUILTIN_MANIFESTS: [],
    BUILTIN_PLUGIN_LOADERS: {},
  }));

  const directServices = await import("../../../src/ui/api/direct-services.js");
  const services = await directServices.getServices();
  return { ...directServices, services, saveDbFile, createWebDb, firstClose: closes[0] };
}

describe("bootstrapWeb persistence coordination", () => {
  let disposeCurrent: (() => Promise<void>) | undefined;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
  });

  afterEach(async () => {
    await disposeCurrent?.();
    disposeCurrent = undefined;
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.doUnmock("../../../src/db/client-web.js");
    vi.doUnmock("../../../src/db/migrate-web.js");
    vi.doUnmock("../../../src/db/persistence.js");
    vi.doUnmock("../../../src/storage/sqlite-backend.js");
    vi.doUnmock("../../../src/utils/tauri.js");
    vi.doUnmock("../../../src/plugins/builtin/registry.js");
  });

  it("backs up first and aborts startup without persisting an injected web migration failure", async () => {
    const existingData = Uint8Array.of(1, 2, 3);
    const close = vi.fn();
    const saveDbFile = vi.fn(async () => undefined);
    const saveDbMigrationBackup = vi.fn(async () => undefined);
    vi.doMock("../../../src/db/client-web.js", () => ({
      createWebDb: vi.fn(async () => ({
        db: {},
        sqlite: {
          close,
          export: vi.fn(() => Uint8Array.of(4, 5, 6)),
          getRowsModified: vi.fn(() => 0),
        },
      })),
    }));
    vi.doMock("../../../src/db/migrate-web.js", () => ({
      hasPendingWebMigrations: vi.fn(() => true),
      runWebMigrations: vi.fn(() => {
        throw new Error("injected web migration failure");
      }),
    }));
    vi.doMock("../../../src/db/persistence.js", () => ({
      loadDbFile: vi.fn(async () => existingData),
      saveDbFile,
      saveDbMigrationBackup,
    }));
    vi.doMock("../../../src/storage/sqlite-backend.js", () => ({ SQLiteBackend: vi.fn() }));
    vi.doMock("../../../src/utils/tauri.js", () => ({ isTauri: vi.fn(() => true) }));
    vi.doMock("../../../src/plugins/builtin/registry.js", () => ({
      BUILTIN_MANIFESTS: [],
      BUILTIN_PLUGIN_LOADERS: {},
    }));

    const { getServices } = await import("../../../src/ui/api/direct-services.js");
    await expect(getServices()).rejects.toThrow("injected web migration failure");

    expect(saveDbMigrationBackup).toHaveBeenCalledWith(existingData);
    expect(saveDbFile).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("serializes an overlapping autosave and flush, then writes the latest image", async () => {
    const firstWrite = deferred<void>();
    let image = 1;
    let activeWrites = 0;
    let maximumActiveWrites = 0;
    const write = vi.fn(async () => {
      activeWrites += 1;
      maximumActiveWrites = Math.max(maximumActiveWrites, activeWrites);
      try {
        if (write.mock.calls.length === 1) await firstWrite.promise;
      } finally {
        activeWrites -= 1;
      }
    });
    const runtime = await createRuntime({ saveDbFile: write, image: () => image });
    disposeCurrent = runtime.disposeServices;

    runtime.services.storage.setAppSetting("revision", String(Date.now()));
    await vi.advanceTimersByTimeAsync(500);
    expect(runtime.saveDbFile).toHaveBeenCalledTimes(1);
    expect(runtime.saveDbFile).toHaveBeenNthCalledWith(1, Uint8Array.of(1));

    image = 2;
    runtime.services.storage.setAppSetting("revision", String(Date.now()));
    const flushing = runtime.services.flush();
    await Promise.resolve();
    expect(runtime.saveDbFile).toHaveBeenCalledTimes(1);

    firstWrite.resolve();
    await flushing;

    expect(runtime.saveDbFile).toHaveBeenCalledTimes(2);
    expect(runtime.saveDbFile).toHaveBeenNthCalledWith(2, Uint8Array.of(2));
    expect(maximumActiveWrites).toBe(1);
  });

  it("keeps a failed write dirty and re-arms the retry timer", async () => {
    const writeError = new Error("AppData write failed");
    const runtime = await createRuntime({
      saveDbFile: vi
        .fn<(data: Uint8Array) => Promise<void>>()
        .mockRejectedValueOnce(writeError)
        .mockResolvedValueOnce(undefined),
    });
    disposeCurrent = runtime.disposeServices;

    runtime.services.storage.setAppSetting("revision", String(Date.now()));
    await vi.advanceTimersByTimeAsync(500);
    expect(runtime.saveDbFile).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(499);
    expect(runtime.saveDbFile).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(runtime.saveDbFile).toHaveBeenCalledTimes(2);
  });

  it("blocks getServices during disposal and closes only after an in-flight write", async () => {
    const inFlightWrite = deferred<void>();
    const runtime = await createRuntime({ saveDbFile: async () => inFlightWrite.promise });
    disposeCurrent = runtime.disposeServices;

    runtime.services.storage.setAppSetting("revision", String(Date.now()));
    await vi.advanceTimersByTimeAsync(500);
    expect(runtime.saveDbFile).toHaveBeenCalledTimes(1);

    const disposing = runtime.disposeServices();
    const recreating = runtime.getServices();
    let recreated = false;
    void recreating.then(() => {
      recreated = true;
    });
    await Promise.resolve();

    expect(recreated).toBe(false);
    expect(runtime.createWebDb).toHaveBeenCalledTimes(1);
    expect(runtime.firstClose).not.toHaveBeenCalled();

    inFlightWrite.resolve();
    await disposing;
    expect(runtime.firstClose).toHaveBeenCalledTimes(1);

    const next = await recreating;
    expect(next).not.toBe(runtime.services);
    expect(runtime.createWebDb).toHaveBeenCalledTimes(2);
  });
});
