import type { WebAppServices } from "../../bootstrap-web.js";
import type { ApplicationShutdownAction } from "../../application-lifecycle.js";
import { PostCommitDurabilityError } from "../../core/errors.js";
import {
  createApplicationOperations,
  type ApplicationOperations,
} from "../../application/operations.js";

export type WebServices = WebAppServices;

export interface DirectDurabilityFailureDetail {
  message: string;
  retry: () => Promise<void>;
}

let disposal: Promise<void> | null = null;

export async function getServices(): Promise<WebServices> {
  if (disposal) await disposal;
  const { bootstrapWeb } = await import("../../bootstrap-web.js");
  return bootstrapWeb();
}

/** Build the direct adapter; mutations resolve only after the runtime flush commits. */
export function createDirectApplicationOperations(services: WebServices): ApplicationOperations {
  return createApplicationOperations(services, { postCommit: services.flush });
}

/** Shared application operations with a durable direct-runtime commit boundary. */
export async function getOperations(): Promise<ApplicationOperations> {
  return createDirectApplicationOperations(await getServices());
}

/** Report a committed-but-pending direct mutation and retain a safe retry action. */
export async function executeDirectMutation<T>(operation: () => Promise<T>): Promise<T> {
  try {
    const result = await operation();
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("junban:lifecycle-recovered"));
    }
    return result;
  } catch (error) {
    if (error instanceof PostCommitDurabilityError && typeof window !== "undefined") {
      const detail: DirectDurabilityFailureDetail = {
        message: error.message,
        retry: async () => {
          if (error.retryDurability) {
            await error.retryDurability();
          } else {
            await operation();
          }
          window.dispatchEvent(new CustomEvent("junban:lifecycle-recovered"));
        },
      };
      window.dispatchEvent(new CustomEvent("junban:lifecycle-error", { detail }));
    }
    throw error;
  }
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
