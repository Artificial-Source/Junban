import type { WebAppServices } from "../../bootstrap-web.js";

export type WebServices = WebAppServices;

let services: WebServices | null = null;
let pending: Promise<WebServices> | null = null;

export async function getServices(): Promise<WebServices> {
  if (services) return services;
  if (pending) return pending;

  pending = (async () => {
    try {
      const { bootstrapWeb } = await import("../../bootstrap-web.js");
      services = await bootstrapWeb();
      return services;
    } finally {
      pending = null;
    }
  })();

  return pending;
}

/**
 * Dispose the cached in-process graph and allow a clean bootstrap on the next
 * `getServices()` call. Integration tests should flush the current services
 * before calling this when they need to characterize persistence across runs.
 */
export async function disposeServices(): Promise<void> {
  const inFlight = pending;
  if (inFlight) await inFlight;
  services = null;
  pending = null;

  const { disposeWeb } = await import("../../bootstrap-web.js");
  await disposeWeb();
}
