import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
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
  generation: number;
  message: string;
  retry?: () => Promise<void>;
}

type PersistenceFailureInput = Omit<PersistenceFailure, "generation">;

const ApplicationLifecycleContext = createContext<ApplicationLifecycleContextValue | null>(null);

export function ApplicationLifecycleProvider({ children }: { children: ReactNode }) {
  const [persistenceFailure, setPersistenceFailure] = useState<PersistenceFailure | null>(null);
  const [retryingGenerations, setRetryingGenerations] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  const persistenceFailureRef = useRef<PersistenceFailure | null>(null);
  const nextFailureGenerationRef = useRef(0);
  const retryingGenerationsRef = useRef<ReadonlySet<number>>(new Set());
  const focusTransferGenerationRef = useRef<number | null>(null);
  const persistenceNoticeRef = useRef<HTMLDivElement>(null);
  const persistenceError = persistenceFailure?.message ?? null;
  const retryingPersistence =
    persistenceFailure !== null && retryingGenerations.has(persistenceFailure.generation);
  const directServices = useDirectServices();

  const reportPersistenceFailure = useCallback((input: PersistenceFailureInput) => {
    const previous = persistenceFailureRef.current;
    const previousNotice = persistenceNoticeRef.current;
    const focusedPreviousNotice =
      previous !== null &&
      previousNotice?.dataset.lifecycleFailureGeneration === String(previous.generation) &&
      previousNotice.contains(document.activeElement);
    const next: PersistenceFailure = {
      ...input,
      generation: ++nextFailureGenerationRef.current,
    };

    // A focused notice may already have queued a transfer to `previous`
    // without React committing that intermediate generation. Carry that
    // intent forward so A -> B -> C replacements in one batch focus C.
    if (focusedPreviousNotice || focusTransferGenerationRef.current === previous?.generation) {
      focusTransferGenerationRef.current = next.generation;
    }
    persistenceFailureRef.current = next;
    setPersistenceFailure(next);
  }, []);

  const clearPersistenceFailure = useCallback((generation: number): boolean => {
    const current = persistenceFailureRef.current;
    if (!current || current.generation !== generation) return false;

    const notice = persistenceNoticeRef.current;
    // React may still be rendering the previous generation when a synchronous
    // replacement is acknowledged before commit. Focus ownership belongs to
    // the rendered notice being removed, while state admission remains exact
    // to the current logical generation.
    const focusedRenderedNotice = notice?.contains(document.activeElement) ?? false;
    persistenceFailureRef.current = null;
    setPersistenceFailure((rendered) => (rendered?.generation === generation ? null : rendered));
    if (focusTransferGenerationRef.current === generation) {
      focusTransferGenerationRef.current = null;
    }
    if (focusedRenderedNotice) focusAfterRecoveryNoticeRemoval();
    return true;
  }, []);

  useLayoutEffect(() => {
    const requestedGeneration = focusTransferGenerationRef.current;
    if (requestedGeneration === null || persistenceFailure?.generation !== requestedGeneration) {
      return;
    }

    const notice = persistenceNoticeRef.current;
    if (notice?.dataset.lifecycleFailureGeneration !== String(requestedGeneration)) return;
    focusTransferGenerationRef.current = null;
    const target = notice.querySelector<HTMLButtonElement>(
      "[data-lifecycle-persistence-retry]:not([disabled]), button:not([disabled])",
    );
    target?.focus({ preventScroll: true });
  }, [persistenceFailure]);

  useEffect(() => {
    const handleLifecycleError = (event: Event): void => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (typeof detail === "string") {
        reportPersistenceFailure({ message: detail });
        return;
      }
      if (detail && typeof detail === "object" && "message" in detail) {
        const message = (detail as { message?: unknown }).message;
        const retry = (detail as { retry?: unknown }).retry;
        reportPersistenceFailure({
          message: typeof message === "string" ? message : "Junban could not save your data.",
          ...(typeof retry === "function" ? { retry: retry as () => Promise<void> } : {}),
        });
        return;
      }
      reportPersistenceFailure({ message: "Junban could not save your data." });
    };
    const handleLifecycleRecovered = (): void => {
      // An exact Retry save owns its own settlement. Its underlying direct
      // operation may emit this unscoped event before the promise resolves, so
      // only an event outside all explicit retries may acknowledge the current
      // retryable failure.
      if (retryingGenerationsRef.current.size > 0) return;
      const current = persistenceFailureRef.current;
      if (current?.retry) clearPersistenceFailure(current.generation);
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
      reportPersistenceFailure({
        message: directServices
          ? `Junban could not start the native lifecycle or local persistence: ${error instanceof Error ? error.message : String(error)}`
          : `Junban could not start the native lifecycle: ${error instanceof Error ? error.message : String(error)}`,
      });
    });

    return () => {
      window.removeEventListener("junban:lifecycle-error", handleLifecycleError);
      window.removeEventListener("junban:lifecycle-recovered", handleLifecycleRecovered);
    };
  }, [clearPersistenceFailure, directServices, reportPersistenceFailure]);

  const flush = useCallback(async () => {
    if (!directServices) return;
    const services = await getServices();
    await services.flush();
  }, [directServices]);
  const quit = useCallback(() => requestApplicationShutdown("quit"), []);
  const restart = useCallback(() => requestApplicationShutdown("restart"), []);
  const clearPersistenceError = useCallback(() => {
    const current = persistenceFailureRef.current;
    if (!current || retryingGenerationsRef.current.has(current.generation)) return;
    clearPersistenceFailure(current.generation);
  }, [clearPersistenceFailure]);
  const retryPersistence = useCallback(
    async (failure: PersistenceFailure) => {
      if (
        !failure.retry ||
        persistenceFailureRef.current?.generation !== failure.generation ||
        retryingGenerationsRef.current.has(failure.generation)
      ) {
        return;
      }

      const active = new Set(retryingGenerationsRef.current);
      active.add(failure.generation);
      retryingGenerationsRef.current = active;
      setRetryingGenerations(active);
      try {
        await failure.retry();
        clearPersistenceFailure(failure.generation);
      } catch (error) {
        const current = persistenceFailureRef.current;
        if (current?.generation === failure.generation) {
          const updated: PersistenceFailure = {
            ...current,
            message:
              error instanceof Error ? error.message : "Junban still could not save your data.",
          };
          persistenceFailureRef.current = updated;
          setPersistenceFailure((rendered) =>
            rendered?.generation === failure.generation ? updated : rendered,
          );
        }
      } finally {
        const remaining = new Set(retryingGenerationsRef.current);
        remaining.delete(failure.generation);
        retryingGenerationsRef.current = remaining;
        setRetryingGenerations(remaining);
      }
    },
    [clearPersistenceFailure],
  );

  const value = useMemo(
    () => ({ flush, quit, restart, persistenceError, clearPersistenceError }),
    [flush, quit, restart, persistenceError, clearPersistenceError],
  );

  return (
    <ApplicationLifecycleContext.Provider value={value}>
      {persistenceFailure && (
        <RecoveryNoticePortal>
          <div
            key={persistenceFailure.generation}
            ref={persistenceNoticeRef}
            data-lifecycle-failure-generation={persistenceFailure.generation}
            role="alert"
            className="pointer-events-auto flex items-start justify-between gap-4 rounded-xl border border-red-400/60 bg-red-950 px-4 py-3 text-sm text-red-50 shadow-xl"
          >
            <span>{persistenceError}</span>
            <span className="flex shrink-0 gap-2">
              {persistenceFailure.retry && (
                <button
                  type="button"
                  data-lifecycle-persistence-retry
                  className="rounded bg-white/10 px-2 py-1 font-medium hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-60"
                  onClick={() => void retryPersistence(persistenceFailure)}
                  disabled={retryingPersistence}
                  aria-busy={retryingPersistence || undefined}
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
