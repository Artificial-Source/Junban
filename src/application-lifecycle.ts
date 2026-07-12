import { recordDiagnostic } from "./utils/diagnostics.js";
import { createLogger } from "./utils/logger.js";
import { isTauri } from "./utils/tauri.js";

const logger = createLogger("application-lifecycle");
const NATIVE_SHUTDOWN_EVENT = "junban://shutdown-requested";
const DEFAULT_FLUSH_TIMEOUT_MS = 8_000;
const DEFAULT_FLUSH_ATTEMPTS = 3;

export type ApplicationShutdownAction = "quit" | "restart";

type Unlisten = () => void;

export interface ApplicationLifecycleOptions {
  write: () => Promise<void>;
  debounceMs?: number;
  flushTimeoutMs?: number;
  flushAttempts?: number;
  tauri?: boolean;
  listenForNativeShutdown?: (
    handler: (action: ApplicationShutdownAction) => void,
  ) => Promise<Unlisten>;
  completeNativeShutdown?: (action: ApplicationShutdownAction) => Promise<void>;
  cancelNativeShutdown?: () => Promise<void>;
}

export interface ApplicationLifecycleOwner {
  start: () => Promise<void>;
  markDirty: () => void;
  flush: () => Promise<void>;
  dispose: () => Promise<void>;
  requestShutdown: (action: ApplicationShutdownAction) => Promise<void>;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function reportLifecycleFailure(message: string, error: unknown): void {
  const detail = asError(error).message;
  logger.error(message, { error: detail });
  recordDiagnostic("storage", message, { error: detail }, "error");

  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("junban:lifecycle-error", {
        detail: `${message}: ${detail}. Junban is still running; your unsaved data has not been discarded.`,
      }),
    );
  }
}

async function createDefaultNativeBridge(): Promise<
  Pick<
    Required<ApplicationLifecycleOptions>,
    "listenForNativeShutdown" | "completeNativeShutdown" | "cancelNativeShutdown"
  >
> {
  const [{ listen }, { invoke }] = await Promise.all([
    import("@tauri-apps/api/event"),
    import("@tauri-apps/api/core"),
  ]);

  return {
    listenForNativeShutdown: async (handler) => {
      const unlisten = await listen<{ action: ApplicationShutdownAction }>(
        NATIVE_SHUTDOWN_EVENT,
        (event) => {
          handler(event.payload.action);
        },
      );
      // Re-emit a native request that arrived during renderer bootstrap.
      await invoke("renderer_ready_for_shutdown");
      return unlisten;
    },
    completeNativeShutdown: (action) => invoke("complete_shutdown", { action }),
    cancelNativeShutdown: () => invoke("cancel_shutdown"),
  };
}

export function createApplicationLifecycle(
  options: ApplicationLifecycleOptions,
): ApplicationLifecycleOwner {
  const debounceMs = options.debounceMs ?? 500;
  const flushTimeoutMs = options.flushTimeoutMs ?? DEFAULT_FLUSH_TIMEOUT_MS;
  const flushAttempts = options.flushAttempts ?? DEFAULT_FLUSH_ATTEMPTS;
  const tauri = options.tauri ?? isTauri();

  let dirtyRevision = 0;
  let persistedRevision = 0;
  let stopped = false;
  let disposing = false;
  let quiescing = false;
  let started: Promise<void> | null = null;
  let disposePending: Promise<void> | null = null;
  let shutdownPending: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writeTail: Promise<void> = Promise.resolve();
  let unlistenNative: Unlisten | undefined;
  let nativeBridge: Pick<
    Required<ApplicationLifecycleOptions>,
    "listenForNativeShutdown" | "completeNativeShutdown" | "cancelNativeShutdown"
  > | null = null;

  const cancelTimer = (): void => {
    if (timer) clearTimeout(timer);
    timer = undefined;
  };

  const enqueueWrite = (): Promise<void> => {
    const operation = writeTail.then(async () => {
      if (persistedRevision >= dirtyRevision) return;
      const revision = dirtyRevision;
      await options.write();
      persistedRevision = Math.max(persistedRevision, revision);
    });
    writeTail = operation.catch(() => undefined);
    return operation;
  };

  const armTimer = (reset = false): void => {
    if (stopped || disposing) return;
    if (reset) cancelTimer();
    timer ??= setTimeout(() => {
      timer = undefined;
      void enqueueWrite().catch((error: unknown) => {
        reportLifecycleFailure("Failed to save the database; a retry is scheduled", error);
        armTimer();
      });
    }, debounceMs);
  };

  const flushWithRetry = async (): Promise<void> => {
    cancelTimer();
    let failures = 0;

    while (persistedRevision < dirtyRevision) {
      try {
        await enqueueWrite();
      } catch (error) {
        failures += 1;
        if (failures >= flushAttempts) {
          armTimer();
          throw asError(error);
        }
      }
    }
  };

  const flush = async (): Promise<void> => {
    if (stopped) throw new Error("Cannot flush a disposed application runtime");

    let timeout: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(
        () => reject(new Error(`Database flush timed out after ${flushTimeoutMs}ms`)),
        flushTimeoutMs,
      );
    });

    try {
      await Promise.race([flushWithRetry(), timeoutPromise]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  };

  const requestShutdown = (action: ApplicationShutdownAction): Promise<void> => {
    if (shutdownPending) return shutdownPending;

    quiescing = true;
    shutdownPending = (async () => {
      try {
        await flush();
        if (!nativeBridge) {
          throw new Error("Native shutdown bridge is not available");
        }
        await nativeBridge.completeNativeShutdown(action);
      } catch (error) {
        quiescing = false;
        armTimer();
        reportLifecycleFailure(
          action === "restart"
            ? "Junban could not safely restart because data could not be saved"
            : "Junban could not safely quit because data could not be saved",
          error,
        );
        await nativeBridge?.cancelNativeShutdown().catch((cancelError: unknown) => {
          logger.error("Failed to cancel native shutdown request", { error: String(cancelError) });
        });
        throw error;
      }
    })().finally(() => {
      shutdownPending = null;
    });

    return shutdownPending;
  };

  const start = (): Promise<void> => {
    if (started) return started;
    if (stopped) return Promise.reject(new Error("Cannot start a disposed application runtime"));

    started = (async () => {
      if (typeof window !== "undefined" && typeof document !== "undefined") {
        const bestEffortFlush = (): void => {
          void flush().catch((error: unknown) => {
            logger.error("Best-effort browser lifecycle flush did not complete", {
              error: String(error),
            });
          });
        };
        const handleVisibilityChange = (): void => {
          if (document.visibilityState === "hidden") bestEffortFlush();
        };
        window.addEventListener("beforeunload", bestEffortFlush);
        document.addEventListener("visibilitychange", handleVisibilityChange);
        unlistenBrowser = () => {
          window.removeEventListener("beforeunload", bestEffortFlush);
          document.removeEventListener("visibilitychange", handleVisibilityChange);
        };
      }

      if (tauri) {
        nativeBridge = options.listenForNativeShutdown
          ? {
              listenForNativeShutdown: options.listenForNativeShutdown,
              completeNativeShutdown:
                options.completeNativeShutdown ??
                (() => Promise.reject(new Error("Native shutdown completion is unavailable"))),
              cancelNativeShutdown: options.cancelNativeShutdown ?? (() => Promise.resolve()),
            }
          : await createDefaultNativeBridge();
        unlistenNative = await nativeBridge.listenForNativeShutdown((action) => {
          void requestShutdown(action).catch(() => undefined);
        });
      }
    })();
    return started;
  };

  let unlistenBrowser: Unlisten | undefined;

  const dispose = (): Promise<void> => {
    if (disposePending) return disposePending;
    if (stopped) return Promise.resolve();

    disposing = true;
    quiescing = true;
    disposePending = (async () => {
      try {
        await flush();
        stopped = true;
        cancelTimer();
        unlistenBrowser?.();
        unlistenNative?.();
        await writeTail;
      } catch (error) {
        disposing = false;
        quiescing = false;
        disposePending = null;
        armTimer();
        reportLifecycleFailure("Application runtime disposal was blocked by unsaved data", error);
        throw error;
      }
    })();
    return disposePending;
  };

  return {
    start,
    markDirty: () => {
      if (stopped || quiescing) {
        throw new Error("The application runtime is shutting down and cannot accept mutations");
      }
      dirtyRevision += 1;
      armTimer(true);
    },
    flush,
    dispose,
    requestShutdown,
  };
}
