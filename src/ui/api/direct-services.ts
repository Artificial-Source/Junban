import type { WebAppServices } from "../../bootstrap-web.js";
import type { ApplicationShutdownAction } from "../../application-lifecycle.js";

export type WebServices = WebAppServices;

let disposal: Promise<void> | null = null;

export async function getServices(): Promise<WebServices> {
  if (disposal) await disposal;
  const { bootstrapWeb } = await import("../../bootstrap-web.js");
  return bootstrapWeb();
}

/**
 * Dispose the cached in-process graph after durably flushing every mutation.
 * Concurrent disposal calls join the same persistence boundary, and a failed
 * flush leaves the runtime available rather than discarding dirty state.
 */
export function disposeServices(): Promise<void> {
  if (disposal) return disposal;

  disposal = import("../../bootstrap-web.js")
    .then(({ disposeServices: disposeWebServices }) => disposeWebServices())
    .finally(() => {
      disposal = null;
    });
  return disposal;
}

export async function requestApplicationShutdown(action: ApplicationShutdownAction): Promise<void> {
  const { requestNativeApplicationShutdown } = await import("../native-lifecycle.js");
  await requestNativeApplicationShutdown(action);
}
