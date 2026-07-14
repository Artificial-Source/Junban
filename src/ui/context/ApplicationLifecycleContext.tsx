import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { getServices, requestApplicationShutdown } from "../api/direct-services.js";
import { useDirectServices } from "../api/helpers.js";
import { installNativeLifecycle } from "../native-lifecycle.js";
import { focusAfterRecoveryNoticeRemoval, RecoveryNoticePortal } from "./RecoveryNoticeContext.js";

interface ApplicationLifecycleContextValue {
  flush: () => Promise<void>;
  quit: () => Promise<void>;
  restart: () => Promise<void>;
  persistenceError: string | null;
  clearPersistenceError: () => void;
}

interface PersistenceFailure {
  message: string;
  retry?: () => Promise<void>;
}

const ApplicationLifecycleContext = createContext<ApplicationLifecycleContextValue | null>(null);

export function ApplicationLifecycleProvider({ children }: { children: ReactNode }) {
  const [persistenceFailure, setPersistenceFailure] = useState<PersistenceFailure | null>(null);
  const [retryingPersistence, setRetryingPersistence] = useState(false);
  const persistenceNoticeRef = useRef<HTMLDivElement>(null);
  const persistenceError = persistenceFailure?.message ?? null;
  const directServices = useDirectServices();

  useEffect(() => {
    const handleLifecycleError = (event: Event): void => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (typeof detail === "string") {
        setPersistenceFailure({ message: detail });
        return;
      }
      if (detail && typeof detail === "object" && "message" in detail) {
        const message = (detail as { message?: unknown }).message;
        const retry = (detail as { retry?: unknown }).retry;
        setPersistenceFailure({
          message: typeof message === "string" ? message : "Junban could not save your data.",
          ...(typeof retry === "function" ? { retry: retry as () => Promise<void> } : {}),
        });
        return;
      }
      setPersistenceFailure({ message: "Junban could not save your data." });
    };
    const handleLifecycleRecovered = (): void => {
      const notice = persistenceNoticeRef.current;
      const focusedControlWillBeRemoved =
        notice?.contains(document.activeElement) === true &&
        notice.querySelector("[data-lifecycle-persistence-retry]") !== null;
      setPersistenceFailure((current) => (current?.retry ? null : current));
      if (focusedControlWillBeRemoved) focusAfterRecoveryNoticeRemoval();
    };
    window.addEventListener("junban:lifecycle-error", handleLifecycleError);
    window.addEventListener("junban:lifecycle-recovered", handleLifecycleRecovered);

    // The native bridge belongs to the shell and is installed in every Tauri
    // transport. Only after that listener exists do packaged builds eagerly
    // create the direct persistence/plugin runtime.
    void (async () => {
      await installNativeLifecycle();
      if (directServices) await getServices();
    })().catch((error: unknown) => {
      setPersistenceFailure({
        message: directServices
          ? `Junban could not start the native lifecycle or local persistence: ${error instanceof Error ? error.message : String(error)}`
          : `Junban could not start the native lifecycle: ${error instanceof Error ? error.message : String(error)}`,
      });
    });

    return () => {
      window.removeEventListener("junban:lifecycle-error", handleLifecycleError);
      window.removeEventListener("junban:lifecycle-recovered", handleLifecycleRecovered);
    };
  }, [directServices]);

  const flush = useCallback(async () => {
    if (!directServices) return;
    const services = await getServices();
    await services.flush();
  }, [directServices]);
  const quit = useCallback(() => requestApplicationShutdown("quit"), []);
  const restart = useCallback(() => requestApplicationShutdown("restart"), []);
  const clearPersistenceError = useCallback(() => {
    if (retryingPersistence) return;
    setPersistenceFailure(null);
    focusAfterRecoveryNoticeRemoval();
  }, [retryingPersistence]);
  const retryPersistence = useCallback(async () => {
    if (!persistenceFailure?.retry || retryingPersistence) return;
    setRetryingPersistence(true);
    try {
      await persistenceFailure.retry();
      setPersistenceFailure(null);
      focusAfterRecoveryNoticeRemoval();
    } catch (error) {
      setPersistenceFailure((current) =>
        current
          ? {
              ...current,
              message:
                error instanceof Error ? error.message : "Junban still could not save your data.",
            }
          : current,
      );
    } finally {
      setRetryingPersistence(false);
    }
  }, [persistenceFailure, retryingPersistence]);

  const value = useMemo(
    () => ({ flush, quit, restart, persistenceError, clearPersistenceError }),
    [flush, quit, restart, persistenceError, clearPersistenceError],
  );

  return (
    <ApplicationLifecycleContext.Provider value={value}>
      {persistenceError && (
        <RecoveryNoticePortal>
          <div
            ref={persistenceNoticeRef}
            role="alert"
            className="pointer-events-auto flex items-start justify-between gap-4 rounded-xl border border-red-400/60 bg-red-950 px-4 py-3 text-sm text-red-50 shadow-xl"
          >
            <span>{persistenceError}</span>
            <span className="flex shrink-0 gap-2">
              {persistenceFailure?.retry && (
                <button
                  type="button"
                  data-lifecycle-persistence-retry
                  className="rounded bg-white/10 px-2 py-1 font-medium hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-60"
                  onClick={() => void retryPersistence()}
                  disabled={retryingPersistence}
                >
                  {retryingPersistence ? "Retrying…" : "Retry save"}
                </button>
              )}
              <button
                type="button"
                className="rounded px-2 py-1 font-medium hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2"
                onClick={clearPersistenceError}
                disabled={retryingPersistence}
              >
                Dismiss
              </button>
            </span>
          </div>
        </RecoveryNoticePortal>
      )}
      {children}
    </ApplicationLifecycleContext.Provider>
  );
}

export function useApplicationLifecycle(): ApplicationLifecycleContextValue {
  const context = useContext(ApplicationLifecycleContext);
  if (!context) {
    throw new Error("useApplicationLifecycle must be used within ApplicationLifecycleProvider");
  }
  return context;
}
