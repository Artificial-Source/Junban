import type { WebAppServices } from "../../bootstrap-web.js";
import type { ApplicationShutdownAction } from "../../application-lifecycle.js";
import { PostCommitDurabilityError } from "../../core/errors.js";
import {
  createApplicationOperations,
  normalizeOperationError,
  type ApplicationMutationGateway,
  type ApplicationMutationOutcome,
  type ApplicationMutationRequest,
  type ApplicationOperations,
} from "../../application/operations.js";
import { recordDiagnostic } from "../../utils/diagnostics.js";

export type WebServices = WebAppServices;

const DIRECT_MUTATION_CACHE_LIMIT = 512;

interface DirectMutationRecord {
  value: unknown;
  persistenceError?: unknown;
  persisted: boolean;
}

export interface DirectDurabilityFailureDetail {
  message: string;
  retry: () => Promise<void>;
}

let disposal: Promise<void> | null = null;
const mutationGateways = new WeakMap<WebServices, ApplicationMutationGateway>();

export async function getServices(): Promise<WebServices> {
  if (disposal) await disposal;
  const { bootstrapWeb } = await import("../../bootstrap-web.js");
  return bootstrapWeb();
}

function mutationKey(request: Pick<ApplicationMutationRequest<unknown>, "identity" | "operation">) {
  return `${request.operation}\u0000${request.identity}`;
}

/**
 * Keep an in-memory commit result until persistence is acknowledged. A caller
 * retry with the same identity joins an in-flight command or retries only the
 * flush; it never re-runs the mutation or emits its events twice.
 */
export function createDirectMutationGateway(
  flush: () => Promise<void>,
  cacheLimit = DIRECT_MUTATION_CACHE_LIMIT,
): ApplicationMutationGateway {
  const records = new Map<string, DirectMutationRecord>();
  const inFlight = new Map<string, Promise<ApplicationMutationOutcome<unknown>>>();

  const touch = (key: string, record: DirectMutationRecord): void => {
    records.delete(key);
    records.set(key, record);
  };

  const trim = (): void => {
    if (records.size <= cacheLimit) return;
    for (const [key, record] of records) {
      if (!record.persisted) continue;
      records.delete(key);
      if (records.size <= cacheLimit) return;
    }
  };

  const retryPersistence = async <T>(
    identity: string,
    record: DirectMutationRecord,
  ): Promise<ApplicationMutationOutcome<T>> => {
    if (!record.persisted) {
      try {
        await flush();
        record.persisted = true;
        record.persistenceError = undefined;
      } catch (persistenceError) {
        record.persistenceError = persistenceError;
      }
    }

    if (record.persisted) {
      return { state: "committed", identity, value: record.value as T };
    }
    return {
      state: "committed-persistence-pending",
      identity,
      value: record.value as T,
      persistenceError: record.persistenceError,
    };
  };

  return {
    async execute<T>(
      request: ApplicationMutationRequest<T>,
    ): Promise<ApplicationMutationOutcome<T>> {
      const key = mutationKey(request);
      const pending = inFlight.get(key);
      if (pending) return pending as Promise<ApplicationMutationOutcome<T>>;

      const committed = records.get(key);
      if (committed) {
        touch(key, committed);
        return retryPersistence<T>(request.identity, committed);
      }

      const execution = (async (): Promise<ApplicationMutationOutcome<T>> => {
        let value: T;
        try {
          value = await request.execute();
        } catch (error) {
          return { state: "pre-commit-failure", identity: request.identity, error };
        }

        // Record the committed value before crossing the fallible persistence boundary.
        const record: DirectMutationRecord = { value, persisted: false };
        records.set(key, record);
        trim();
        return retryPersistence<T>(request.identity, record);
      })();

      inFlight.set(key, execution as Promise<ApplicationMutationOutcome<unknown>>);
      try {
        return await execution;
      } finally {
        inFlight.delete(key);
      }
    },
  };
}

function getMutationGateway(services: WebServices): ApplicationMutationGateway {
  let gateway = mutationGateways.get(services);
  if (!gateway) {
    gateway = createDirectMutationGateway(services.flush);
    mutationGateways.set(services, gateway);
  }
  return gateway;
}

function reportPersistencePending(outcome: ApplicationMutationOutcome<unknown>): void {
  if (outcome.state !== "committed-persistence-pending") return;
  recordDiagnostic(
    "storage",
    "A mutation committed in memory but database persistence is pending; automatic retry remains active",
    { state: outcome.state },
    "warn",
  );
}

/** Build the direct adapter around one runtime-scoped, idempotent mutation gateway. */
export function createDirectApplicationOperations(services: WebServices): ApplicationOperations {
  return createApplicationOperations(services, {
    mutationGateway: getMutationGateway(services),
    onMutationOutcome: reportPersistencePending,
  });
}

/** Shared application operations with a durable direct-runtime commit boundary. */
export async function getOperations(): Promise<ApplicationOperations> {
  try {
    return createDirectApplicationOperations(await getServices());
  } catch (error) {
    throw normalizeOperationError(error);
  }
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
          if (error.retryDurability) await error.retryDurability();
          // Re-enter with the same closure/identity so the service returns and
          // acknowledges its retained one-shot result without reapplying it.
          await operation();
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
