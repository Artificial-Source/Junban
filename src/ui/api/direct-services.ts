import type { WebAppServices } from "../../bootstrap-web.js";

export type WebServices = WebAppServices;

let disposal: Promise<void> | null = null;

export async function getServices(): Promise<WebServices> {
  if (disposal) await disposal;
  const { bootstrapWeb } = await import("../../bootstrap-web.js");
  return bootstrapWeb();
}

/**
 * Dispose the cached in-process graph and allow a clean bootstrap on the next
 * `getServices()` call. This does not flush dirty state or claim desktop quit
 * durability; call `WebServices.flush()` first at an explicit persistence
 * boundary.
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
