import { recordDiagnostic } from "./utils/diagnostics.js";
import { createLogger } from "./utils/logger.js";
import { isTauri } from "./utils/tauri.js";

const logger = createLogger("application-lifecycle");
const NATIVE_SHUTDOWN_EVENT = "junban://shutdown-requested";
const DEFAULT_FLUSH_TIMEOUT_MS = 8_000;
const DEFAULT_FLUSH_ATTEMPTS = 3;

export type ApplicationShutdownAction = "quit" | "restart";

/** Payload emitted by the native shell for tray/OS shutdown requests. */
export interface ApplicationShutdownRequestPayload {
  action: ApplicationShutdownAction;
}

type Unlisten = () => void;

type NativeShutdownBridge = Pick<
  Required<ApplicationLifecycleOptions>,
  "listenForNativeShutdown" | "completeNativeShutdown" | "cancelNativeShutdown"
> & {
  /** Confirms native delivery only after the listener is installed. */
  confirmRendererReady?: () => Promise<void>;
  /** Keep the installed listener through an ambiguous readiness invocation. */
  retainListenerOnReadinessFailure?: boolean;
};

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
  /** Reversible shell/runtime teardown that must finish before the final flush. */
  prepareShutdown?: (action: ApplicationShutdownAction) => Promise<void>;
  /** Restores mutation/transition acceptance when preparation or acknowledgment fails. */
  cancelShutdownPreparation?: (action: ApplicationShutdownAction) => void | Promise<void>;
}

export interface ApplicationMutationReservation {
  /** Classify the reserved operation as dirty after it succeeds. */
  markDirty: () => void;
}

export interface ApplicationPluginLifecycleMutationCapability {
  /** Reserve one host-authorized plugin storage/settings mutation while quiesced. */
  reserveMutation: () => ApplicationMutationReservation;
}

export interface ApplicationLifecycleOwner {
  start: () => Promise<void>;
  /** Reserve an accepted mutation before any backend write begins. */
  reserveMutation: () => ApplicationMutationReservation;
  /** Reserve and immediately classify a host-owned mutation as dirty. */
  markDirty: () => void;
  flush: () => Promise<void>;
  /** Block ordinary mutations without closing the persistence resource. */
  quiesce: () => void;
  /** Resume ordinary mutations after a canceled reversible shutdown. */
  resume: () => void;
  /** Narrow capability wired only to a plugin activation's unload facet. */
  cleanupMutations: ApplicationPluginLifecycleMutationCapability;
  /** Narrow capability wired only to onLoad during snapshot restoration. */
  reactivationMutations: ApplicationPluginLifecycleMutationCapability;
  /** Narrow capability reserved by AI jobs accepted before runtime quiescence. */
  backgroundMutations: ApplicationPluginLifecycleMutationCapability;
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

export function parseApplicationShutdownRequest(
  payload: unknown,
): ApplicationShutdownRequestPayload | null {
  if (!payload || typeof payload !== "object") return null;
  const action = (payload as { action?: unknown }).action;
  return action === "quit" || action === "restart" ? { action } : null;
}

async function createDefaultNativeBridge(): Promise<NativeShutdownBridge> {
  const [{ listen }, { invoke }] = await Promise.all([
    import("@tauri-apps/api/event"),
    import("@tauri-apps/api/core"),
  ]);

  return {
    listenForNativeShutdown: async (handler) => {
      const unlisten = await listen<ApplicationShutdownRequestPayload>(
        NATIVE_SHUTDOWN_EVENT,
        (event) => {
          const payload = parseApplicationShutdownRequest(event.payload);
          if (payload) {
            handler(payload.action);
            return;
          }

          reportLifecycleFailure(
            "Junban received an invalid native shutdown request",
            new Error("Expected an object payload with action 'quit' or 'restart'"),
          );
          void invoke("cancel_shutdown").catch((error: unknown) => {
            logger.error("Failed to cancel invalid native shutdown request", {
              error: String(error),
            });
          });
        },
      );
      return unlisten;
    },
    // The listener stays installed if this invoke rejects. The command may
    // have reached native code and lost only its response, so removing that
    // listener could strand a later native shutdown request.
    confirmRendererReady: () => invoke("renderer_ready_for_shutdown"),
    retainListenerOnReadinessFailure: true,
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
  let nativeBridge: NativeShutdownBridge | null = null;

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
    if (stopped || disposing || quiescing) return;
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
        await options.prepareShutdown?.(action);
        // Preparation may unload plugins and persist their final state. This is
        // deliberately the last durability boundary before native acknowledgment.
        await flush();
        if (!nativeBridge) {
          throw new Error("Native shutdown bridge is not available");
        }
        await nativeBridge.completeNativeShutdown(action);
      } catch (error) {
        let shutdownError = asError(error);
        let restorationSucceeded = false;
        try {
          await options.cancelShutdownPreparation?.(action);
          restorationSucceeded = true;
        } catch (cancelPreparationError) {
          logger.error("Failed to restore runtime after canceled shutdown preparation", {
            error: String(cancelPreparationError),
          });
          shutdownError = new AggregateError(
            [shutdownError, asError(cancelPreparationError)],
            "Shutdown failed and the runtime was only partially restored",
          );
        }
        if (restorationSucceeded) {
          quiescing = false;
          armTimer();
        }
        reportLifecycleFailure(
          action === "restart"
            ? "Junban could not safely restart because shutdown preparation failed"
            : "Junban could not safely quit because shutdown preparation failed",
          shutdownError,
        );
        await nativeBridge?.cancelNativeShutdown().catch((cancelError: unknown) => {
          logger.error("Failed to cancel native shutdown request", { error: String(cancelError) });
        });
        throw shutdownError;
      }
    })().finally(() => {
      shutdownPending = null;
    });

    return shutdownPending;
  };

  const start = (): Promise<void> => {
    if (started) return started;
    if (stopped) return Promise.reject(new Error("Cannot start a disposed application runtime"));

    const attempt = (async () => {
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
        nativeBridge ??= options.listenForNativeShutdown
          ? {
              listenForNativeShutdown: options.listenForNativeShutdown,
              completeNativeShutdown:
                options.completeNativeShutdown ??
                (() => Promise.reject(new Error("Native shutdown completion is unavailable"))),
              cancelNativeShutdown: options.cancelNativeShutdown ?? (() => Promise.resolve()),
            }
          : await createDefaultNativeBridge();
        if (!unlistenNative) {
          unlistenNative = await nativeBridge.listenForNativeShutdown((action) => {
            void requestShutdown(action).catch(() => undefined);
          });
        }
        await nativeBridge.confirmRendererReady?.();
      }
    })();
    started = attempt;
    void attempt.catch(() => {
      if (started !== attempt) return;
      unlistenBrowser?.();
      unlistenBrowser = undefined;
      if (!nativeBridge?.retainListenerOnReadinessFailure) {
        unlistenNative?.();
        unlistenNative = undefined;
        nativeBridge = null;
      }
      started = null;
    });
    return attempt;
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

  const classifyDirty = (): void => {
    dirtyRevision += 1;
    armTimer(true);
  };

  const createReservation = (): ApplicationMutationReservation => {
    let classified = false;
    return {
      markDirty: () => {
        if (classified) return;
        classified = true;
        classifyDirty();
      },
    };
  };

  const reserveMutation = (): ApplicationMutationReservation => {
    if (stopped || quiescing) {
      throw new Error("The application runtime is shutting down and cannot accept mutations");
    }
    return createReservation();
  };

  return {
    start,
    reserveMutation,
    markDirty: () => reserveMutation().markDirty(),
    flush,
    quiesce: () => {
      if (stopped) throw new Error("Cannot quiesce a disposed application runtime");
      quiescing = true;
      cancelTimer();
    },
    resume: () => {
      if (stopped) return;
      quiescing = false;
      armTimer();
    },
    cleanupMutations: {
      reserveMutation: () => {
        if (stopped) {
          throw new Error("The application runtime is shutting down and cannot accept mutations");
        }
        return createReservation();
      },
    },
    reactivationMutations: {
      reserveMutation: () => {
        if (stopped) {
          throw new Error("The application runtime is shutting down and cannot accept mutations");
        }
        return createReservation();
      },
    },
    backgroundMutations: {
      reserveMutation: () => {
        if (stopped) {
          throw new Error("The application runtime is shutting down and cannot accept mutations");
        }
        return createReservation();
      },
    },
    dispose,
    requestShutdown,
  };
}
