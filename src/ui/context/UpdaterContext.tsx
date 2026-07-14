import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { getErrorMessage, recordError } from "../errors/error-log.js";
import { sanitizeUrlsInTextForLogging } from "../../utils/url-sanitizer.js";
import { useApplicationLifecycle } from "./ApplicationLifecycleContext.js";

export type UpdaterStatus =
  | "idle"
  | "checking"
  | "available"
  | "installing"
  | "restarting"
  | "installed-awaiting-restart"
  | "up-to-date"
  | "error";

interface UpdateDownloadEvent {
  event: "Started" | "Progress" | "Finished";
  data?: {
    contentLength?: number | null;
    chunkLength?: number;
  };
}

interface PendingUpdate {
  version: string;
  body?: string | null;
  downloadAndInstall(onEvent?: (event: UpdateDownloadEvent) => void): Promise<void>;
}

interface UpdaterState {
  status: UpdaterStatus;
  update: PendingUpdate | null;
  error: string | null;
  progress: string | null;
}

interface UpdaterContextValue extends UpdaterState {
  checkForUpdate: () => Promise<void>;
  installAndRestart: () => Promise<void>;
  restartInstalledUpdate: () => Promise<void>;
}

const INITIAL_STATE: UpdaterState = {
  status: "idle",
  update: null,
  error: null,
  progress: null,
};

const UpdaterContext = createContext<UpdaterContextValue | null>(null);

function safeUpdaterError(error: unknown): string {
  return sanitizeUrlsInTextForLogging(getErrorMessage(error));
}

/**
 * Owns updater operations for the application lifetime. AboutTab is only a
 * view over this state, so closing Settings cannot lose an install or the
 * restart-only recovery state after installation has applied.
 */
export function UpdaterProvider({ children }: { children: ReactNode }) {
  const { restart } = useApplicationLifecycle();
  const [state, setState] = useState<UpdaterState>(INITIAL_STATE);
  const stateRef = useRef(state);
  const activeOperationRef = useRef<Promise<void> | null>(null);

  const updateState = useCallback((updater: (current: UpdaterState) => UpdaterState) => {
    setState((current) => {
      const next = updater(current);
      stateRef.current = next;
      return next;
    });
  }, []);

  const runExclusive = useCallback((operation: () => Promise<void>): Promise<void> => {
    if (activeOperationRef.current) return activeOperationRef.current;
    const active = operation().finally(() => {
      if (activeOperationRef.current === active) activeOperationRef.current = null;
    });
    activeOperationRef.current = active;
    return active;
  }, []);

  const checkForUpdate = useCallback(() => {
    if (
      activeOperationRef.current ||
      stateRef.current.status === "available" ||
      stateRef.current.status === "installing" ||
      stateRef.current.status === "installed-awaiting-restart" ||
      stateRef.current.status === "restarting"
    ) {
      return activeOperationRef.current ?? Promise.resolve();
    }

    return runExclusive(async () => {
      updateState((current) => ({
        ...current,
        status: "checking",
        update: null,
        error: null,
        progress: null,
      }));
      try {
        const { check } = await import("@tauri-apps/plugin-updater");
        const update = (await check()) as PendingUpdate | null;
        updateState((current) => ({
          ...current,
          status: update ? "available" : "up-to-date",
          update,
        }));
      } catch (error) {
        recordError("updater.check", error);
        updateState((current) => ({
          ...current,
          status: "error",
          error: `Update check failed: ${safeUpdaterError(error)}`,
        }));
      }
    });
  }, [runExclusive, updateState]);

  const restartInstalledUpdate = useCallback(() => {
    if (activeOperationRef.current) return activeOperationRef.current;
    const pendingUpdate = stateRef.current.update;
    if (!pendingUpdate || stateRef.current.status !== "installed-awaiting-restart") {
      return Promise.resolve();
    }

    return runExclusive(async () => {
      updateState((current) => ({
        ...current,
        status: "restarting",
        error: null,
        progress: "Update installed. Restarting Junban...",
      }));
      try {
        await restart();
      } catch (error) {
        recordError("updater.relaunch", error, { targetVersion: pendingUpdate.version });
        updateState((current) => ({
          ...current,
          status: "installed-awaiting-restart",
          error: `Update installed, but restart failed: ${safeUpdaterError(error)}`,
          progress: null,
        }));
      }
    });
  }, [restart, runExclusive, updateState]);

  const installAndRestart = useCallback(() => {
    if (activeOperationRef.current) return activeOperationRef.current;
    const pendingUpdate = stateRef.current.update;
    if (!pendingUpdate || stateRef.current.status !== "available") return Promise.resolve();

    return runExclusive(async () => {
      let downloadedBytes = 0;
      let totalBytes: number | null = null;
      updateState((current) => ({
        ...current,
        status: "installing",
        error: null,
        progress: "Preparing update...",
      }));

      try {
        await pendingUpdate.downloadAndInstall((event) => {
          if (event.event === "Started") {
            totalBytes = event.data?.contentLength ?? null;
            updateState((current) => ({ ...current, progress: "Downloading update..." }));
          } else if (event.event === "Progress") {
            downloadedBytes += event.data?.chunkLength ?? 0;
            const progress =
              totalBytes && totalBytes > 0
                ? `Downloading update... ${Math.min(
                    100,
                    Math.round((downloadedBytes / totalBytes) * 100),
                  )}%`
                : "Downloading update...";
            updateState((current) => ({ ...current, progress }));
          } else if (event.event === "Finished") {
            updateState((current) => ({ ...current, progress: "Installing update..." }));
          }
        });
      } catch (error) {
        recordError("updater.install", error, {
          targetVersion: pendingUpdate.version,
          downloadedBytes,
          totalBytes,
        });
        updateState((current) => ({
          ...current,
          status: "available",
          error: `Update install failed: ${safeUpdaterError(error)}`,
          progress: null,
        }));
        return;
      }

      // Installation has applied. From this point onward only restart may be
      // retried; the installer is never exposed again for this update object.
      updateState((current) => ({
        ...current,
        status: "restarting",
        error: null,
        progress: "Update installed. Restarting Junban...",
      }));
      try {
        await restart();
      } catch (error) {
        recordError("updater.relaunch", error, { targetVersion: pendingUpdate.version });
        updateState((current) => ({
          ...current,
          status: "installed-awaiting-restart",
          error: `Update installed, but restart failed: ${safeUpdaterError(error)}`,
          progress: null,
        }));
      }
    });
  }, [restart, runExclusive, updateState]);

  const value = useMemo(
    () => ({ ...state, checkForUpdate, installAndRestart, restartInstalledUpdate }),
    [state, checkForUpdate, installAndRestart, restartInstalledUpdate],
  );

  return <UpdaterContext.Provider value={value}>{children}</UpdaterContext.Provider>;
}

export function useUpdater(): UpdaterContextValue {
  const context = useContext(UpdaterContext);
  if (!context) throw new Error("useUpdater must be used within UpdaterProvider");
  return context;
}
