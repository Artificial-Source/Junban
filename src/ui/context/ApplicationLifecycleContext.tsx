import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { getServices, requestApplicationShutdown } from "../api/direct-services.js";
import { useDirectServices } from "../api/helpers.js";
import { installNativeLifecycle } from "../native-lifecycle.js";

interface ApplicationLifecycleContextValue {
  flush: () => Promise<void>;
  quit: () => Promise<void>;
  restart: () => Promise<void>;
  persistenceError: string | null;
  clearPersistenceError: () => void;
}

const ApplicationLifecycleContext = createContext<ApplicationLifecycleContextValue | null>(null);

export function ApplicationLifecycleProvider({ children }: { children: ReactNode }) {
  const [persistenceError, setPersistenceError] = useState<string | null>(null);
  const directServices = useDirectServices();

  useEffect(() => {
    const handleLifecycleError = (event: Event): void => {
      const detail = (event as CustomEvent<unknown>).detail;
      setPersistenceError(typeof detail === "string" ? detail : "Junban could not save your data.");
    };
    window.addEventListener("junban:lifecycle-error", handleLifecycleError);

    // The native bridge belongs to the shell and is installed in every Tauri
    // transport. Only after that listener exists do packaged builds eagerly
    // create the direct persistence/plugin runtime.
    void (async () => {
      await installNativeLifecycle();
      if (directServices) await getServices();
    })().catch((error: unknown) => {
      setPersistenceError(
        directServices
          ? `Junban could not start the native lifecycle or local persistence: ${error instanceof Error ? error.message : String(error)}`
          : `Junban could not start the native lifecycle: ${error instanceof Error ? error.message : String(error)}`,
      );
    });

    return () => window.removeEventListener("junban:lifecycle-error", handleLifecycleError);
  }, [directServices]);

  const flush = useCallback(async () => {
    if (!directServices) return;
    const services = await getServices();
    await services.flush();
  }, [directServices]);
  const quit = useCallback(() => requestApplicationShutdown("quit"), []);
  const restart = useCallback(() => requestApplicationShutdown("restart"), []);
  const clearPersistenceError = useCallback(() => setPersistenceError(null), []);

  const value = useMemo(
    () => ({ flush, quit, restart, persistenceError, clearPersistenceError }),
    [flush, quit, restart, persistenceError, clearPersistenceError],
  );

  return (
    <ApplicationLifecycleContext.Provider value={value}>
      {persistenceError && (
        <div
          role="alert"
          className="fixed inset-x-4 top-4 z-[100] mx-auto flex max-w-3xl items-start justify-between gap-4 rounded-xl border border-red-400/60 bg-red-950 px-4 py-3 text-sm text-red-50 shadow-xl"
        >
          <span>{persistenceError}</span>
          <button
            type="button"
            className="shrink-0 rounded px-2 py-1 font-medium hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2"
            onClick={clearPersistenceError}
          >
            Dismiss
          </button>
        </div>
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
