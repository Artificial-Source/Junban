import {
  createApplicationLifecycle,
  type ApplicationLifecycleOwner,
  type ApplicationShutdownAction,
} from "../application-lifecycle.js";
import { createLogger } from "../utils/logger.js";
import { isTauri } from "../utils/tauri.js";

const logger = createLogger("native-lifecycle");

export const RENDERER_SHUTDOWN_PREPARATION_EVENT = "junban:prepare-shutdown";
export const RENDERER_SHUTDOWN_CANCELLATION_EVENT = "junban:cancel-shutdown-preparation";

export interface RendererShutdownPreparationDetail {
  action: ApplicationShutdownAction;
  waitUntil(promise: Promise<unknown>): void;
}

let shellLifecycle: ApplicationLifecycleOwner | null = null;
let preparedDirectRuntime: {
  cancelShutdownPreparation: () => Promise<void>;
} | null = null;

async function dispatchRendererLifecycleJoin(
  eventName: string,
  action: ApplicationShutdownAction,
): Promise<void> {
  const pending: Promise<unknown>[] = [];
  const detail: RendererShutdownPreparationDetail = {
    action,
    waitUntil: (promise) => pending.push(Promise.resolve(promise)),
  };
  window.dispatchEvent(
    new CustomEvent<RendererShutdownPreparationDetail>(eventName, {
      detail,
    }),
  );
  await Promise.all(pending);
}

async function prepareRendererShutdown(action: ApplicationShutdownAction): Promise<void> {
  // This module is loaded before packaged runtime admission. Keep API/direct
  // service imports behind shutdown handling so recovery remains storage-free.
  const { useDirectServices } = await import("./api/helpers.js");
  if (useDirectServices()) {
    const { getPrivilegedServices } = await import("./api/direct-services.js");
    const services = await getPrivilegedServices();
    // Retain the runtime before any joined preparation so failure can restore
    // both the runtime and renderer-local owners during native cancellation.
    preparedDirectRuntime = services;
    // Renderer-local workers must drain and release while direct storage still
    // accepts writes. Runtime quiescence and its final flush happen afterward.
    await dispatchRendererLifecycleJoin(RENDERER_SHUTDOWN_PREPARATION_EVENT, action);
    await services.prepareShutdown(action);
    return;
  }

  // Fetch-mode Tauri owns no database/plugin graph in this renderer, but local
  // resources still join the exact same explicit teardown boundary.
  await dispatchRendererLifecycleJoin(RENDERER_SHUTDOWN_PREPARATION_EVENT, action);
}

async function cancelRendererShutdownPreparation(action: ApplicationShutdownAction): Promise<void> {
  const runtime = preparedDirectRuntime;
  // Direct storage must accept mutations again before renderer-local owners
  // reacquire their leases. Fetch mode has no local runtime to restore.
  await runtime?.cancelShutdownPreparation();
  await dispatchRendererLifecycleJoin(RENDERER_SHUTDOWN_CANCELLATION_EVENT, action);
  // Retain the runtime after a failed restoration/cancellation join so the next
  // cancellation attempt can retry the same active-plugin snapshot.
  if (preparedDirectRuntime === runtime) preparedDirectRuntime = null;
}

export function isMainApplicationRenderer(
  pathname = typeof window === "undefined" ? "/" : window.location.pathname,
): boolean {
  return pathname !== "/quick-capture";
}

function getShellLifecycle(): ApplicationLifecycleOwner {
  shellLifecycle ??= createApplicationLifecycle({
    write: async () => undefined,
    tauri: isTauri(),
    prepareShutdown: prepareRendererShutdown,
    cancelShutdownPreparation: cancelRendererShutdownPreparation,
  });
  return shellLifecycle;
}

/** Install the native listener only in the main application renderer. */
export function installNativeLifecycle(): Promise<void> {
  if (!isTauri() || !isMainApplicationRenderer()) return Promise.resolve();
  return getShellLifecycle().start();
}

/** Route explicit updater/tray requests through the same joined shell contract. */
export async function requestNativeApplicationShutdown(
  action: ApplicationShutdownAction,
): Promise<void> {
  if (!isTauri() || !isMainApplicationRenderer()) {
    throw new Error("Native application shutdown is available only in the main renderer");
  }
  const lifecycle = getShellLifecycle();
  await lifecycle.start();
  await lifecycle.requestShutdown(action);
}

/**
 * Start the storage-free bridge before packaged admission.
 *
 * A failed native readiness invoke is ambiguous: native may have accepted it
 * while the response was lost. The lifecycle retains its listener, but callers
 * must treat this promise as rejected until a later positive acknowledgement.
 */
export async function installNativeLifecycleEarly(): Promise<void> {
  try {
    await installNativeLifecycle();
  } catch (error) {
    logger.error("Failed to install native shutdown lifecycle", { error: String(error) });
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("junban:lifecycle-error", {
          detail: `Junban could not confirm the native shutdown bridge: ${
            error instanceof Error ? error.message : String(error)
          }. Desktop storage startup remains blocked until retry succeeds.`,
        }),
      );
    }
    throw error;
  }
}
