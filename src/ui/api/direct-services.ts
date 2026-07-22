import type { WebAppServices } from "../../bootstrap-web.js";
import type { ApplicationShutdownAction } from "../../application-lifecycle.js";
import { ConflictError, PostCommitDurabilityError } from "../../core/errors.js";
import {
  applicationMutationOptionsFromIdempotencyKey,
  ApplicationOperationError,
  createApplicationOperations,
  normalizeOperationError,
  type ApplicationMutationGateway,
  type ApplicationMutationOptions,
  type ApplicationMutationOutcome,
  type ApplicationMutationRequest,
  type ApplicationOperations,
} from "../../application/operations.js";
import { recordDiagnostic } from "../../utils/diagnostics.js";
import { generateOperationIdentity } from "../../utils/ids.js";

export type WebServices = WebAppServices;

const DIRECT_MUTATION_CACHE_LIMIT = 512;

interface DirectMutationRecord {
  fingerprint: string;
  value: unknown;
  revision: number;
  persistenceError?: unknown;
  persisted: boolean;
  /** A failed caller still needs one durable replay of its retained value. */
  replayRequired: boolean;
  /** Whether a successful caller can later present this identity again. */
  identityRetained: boolean;
}

export interface DirectDurabilityFailureDetail {
  message: string;
  retry: () => Promise<void>;
}

let disposal: Promise<void> | null = null;
const mutationGateways = new WeakMap<WebServices, ApplicationMutationGateway>();

/** Internal bypass reserved for complete-backup replay and renderer shutdown/reload. */
export async function getPrivilegedServices(): Promise<WebServices> {
  if (disposal) await disposal;
  const { bootstrapWeb } = await import("../../bootstrap-web.js");
  return bootstrapWeb();
}

/** Resolve normal direct services only while the active runtime may serve application work. */
export async function getServices(): Promise<WebServices> {
  const services = await getPrivilegedServices();
  services.completeBackupRuntime.assertRequestAvailable();
  return services;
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
  if (!Number.isSafeInteger(cacheLimit) || cacheLimit < 1) {
    throw new RangeError("Direct mutation cache limit must be a positive safe integer");
  }

  const records = new Map<string, DirectMutationRecord>();
  const retired = new Map<string, { fingerprint: string }>();
  const inFlight = new Map<
    string,
    { fingerprint: string; execution: Promise<ApplicationMutationOutcome<unknown>> }
  >();
  let currentRevision = 0;
  let reservedRecordSlots = 0;

  const touch = (key: string, record: DirectMutationRecord): void => {
    records.delete(key);
    records.set(key, record);
  };

  const payloadConflict = <T>(
    request: ApplicationMutationRequest<T>,
  ): ApplicationMutationOutcome<T> => ({
    state: "pre-commit-failure",
    identity: request.identity,
    error: new ConflictError("Application mutation identity was reused with a different payload"),
    retryable: false,
  });

  const expiredOutcome = <T>(
    request: ApplicationMutationRequest<T>,
  ): ApplicationMutationOutcome<T> => ({
    state: "pre-commit-failure",
    identity: request.identity,
    error: new ApplicationOperationError(
      "IDEMPOTENCY_OUTCOME_EXPIRED",
      "The retained idempotency outcome is no longer available; use a new key for a new action",
    ),
    retryable: false,
  });

  const evictOldestAcknowledged = (): boolean => {
    for (const [key, record] of records) {
      if (!record.persisted || record.replayRequired || inFlight.has(key)) continue;
      records.delete(key);
      if (record.identityRetained) {
        retired.set(key, { fingerprint: record.fingerprint });
        while (retired.size > cacheLimit) retired.delete(retired.keys().next().value!);
      }
      return true;
    }
    return false;
  };

  const trim = (): void => {
    while (records.size > cacheLimit) {
      if (!evictOldestAcknowledged()) return;
    }
  };

  const reserveRecordSlot = (): boolean => {
    if (records.size + reservedRecordSlots < cacheLimit) {
      reservedRecordSlots += 1;
      return true;
    }

    // At capacity, replace the deterministic oldest acknowledged inactive
    // entry. Pending persistence and active retry outcomes are never evicted.
    if (!evictOldestAcknowledged()) return false;
    reservedRecordSlots += 1;
    return true;
  };

  const acknowledgeThrough = (revision: number): void => {
    for (const record of records.values()) {
      if (record.revision > revision) continue;
      record.persisted = true;
      record.persistenceError = undefined;
    }
    trim();
  };

  const attemptPersistence = async (record: DirectMutationRecord): Promise<void> => {
    if (record.persisted) return;

    // The lifecycle flush writes the complete sql.js image. Capture the
    // gateway revision visible before it starts so one success acknowledges
    // every retained mutation represented by that image, not just this key.
    const flushRevision = currentRevision;
    try {
      await flush();
      acknowledgeThrough(flushRevision);
    } catch (persistenceError) {
      // A newer overlapping whole-image flush may already have acknowledged
      // this record while the older attempt was failing.
      if (!record.persisted) record.persistenceError = persistenceError;
    }
  };

  const resolvePersistence = async <T>(
    request: ApplicationMutationRequest<T>,
    record: DirectMutationRecord,
  ): Promise<ApplicationMutationOutcome<T>> => {
    await attemptPersistence(record);

    if (record.persisted) {
      record.replayRequired = false;
      return { state: "committed", identity: request.identity, value: record.value as T };
    }

    // Direct gateway callers retain explicit identities by default. Shared
    // operations opt generated identities out because no caller can replay them.
    if (request.identityRetained !== false) record.replayRequired = true;
    return {
      state: "committed-persistence-pending",
      identity: request.identity,
      value: record.value as T,
      persistenceError: record.persistenceError,
      retryPersistence: async () => {
        await attemptPersistence(record);
        if (!record.persisted) throw record.persistenceError;
      },
    };
  };

  return {
    async execute<T>(
      request: ApplicationMutationRequest<T>,
    ): Promise<ApplicationMutationOutcome<T>> {
      const key = mutationKey(request);
      const pending = inFlight.get(key);
      if (pending) {
        if (pending.fingerprint !== request.fingerprint) return payloadConflict(request);
        return pending.execution as Promise<ApplicationMutationOutcome<T>>;
      }

      if (request.durableAuthority) {
        const execution = Promise.resolve().then(
          async (): Promise<ApplicationMutationOutcome<T>> => {
            let record = records.get(key);
            let reserved = false;
            if (!record) {
              if (!reserveRecordSlot()) {
                const flushRevision = currentRevision;
                try {
                  await flush();
                  acknowledgeThrough(flushRevision);
                } catch {
                  // The durable mutation remains unstarted while recovery is attempted.
                }
                if (!reserveRecordSlot()) {
                  return {
                    state: "pre-commit-failure",
                    identity: request.identity,
                    error: new ApplicationOperationError(
                      "IDEMPOTENCY_CAPACITY_EXCEEDED",
                      "The direct idempotency gateway is at capacity; retry this same request shortly",
                    ),
                    retryable: true,
                  };
                }
              }
              reserved = true;
            }

            let value: T;
            try {
              // Durable receipt lookup always precedes use of the process-local
              // active flush record, including after touch or runtime recovery.
              value = await request.execute();
            } catch (error) {
              if (reserved) reservedRecordSlots -= 1;
              if (
                error !== null &&
                typeof error === "object" &&
                "committed" in error &&
                (error as { committed?: unknown }).committed === true &&
                "hasCommittedValue" in error &&
                (error as { hasCommittedValue?: unknown }).hasCommittedValue === true &&
                "committedValue" in error
              ) {
                const exact = error as {
                  committedValue: unknown;
                  retryDurability?: () => Promise<void>;
                };
                return {
                  state: "committed-persistence-pending",
                  identity: request.identity,
                  value: exact.committedValue as T,
                  persistenceError: error,
                  retryPersistence: exact.retryDurability,
                };
              }
              return { state: "pre-commit-failure", identity: request.identity, error };
            }

            if (!record) {
              reservedRecordSlots -= 1;
              record = {
                fingerprint: request.fingerprint,
                value,
                revision: ++currentRevision,
                persisted: false,
                replayRequired: false,
                identityRetained: request.identityRetained !== false,
              };
              records.set(key, record);
            } else {
              // The durable receipt supplied the canonical exact value.
              record.value = value;
            }

            const outcome = await resolvePersistence(request, record);
            if (outcome.state === "committed") records.delete(key);
            return outcome;
          },
        );
        const active = {
          fingerprint: request.fingerprint,
          execution: execution as Promise<ApplicationMutationOutcome<unknown>>,
        };
        inFlight.set(key, active);
        try {
          return await execution;
        } finally {
          if (inFlight.get(key) === active) inFlight.delete(key);
          trim();
        }
      }

      const retained = records.get(key);
      if (retained && retained.fingerprint !== request.fingerprint) {
        return payloadConflict(request);
      }
      const retiredRecord = retired.get(key);
      if (retiredRecord) {
        if (retiredRecord.fingerprint !== request.fingerprint) return payloadConflict(request);
        return expiredOutcome(request);
      }

      // Defer execution by one microtask so the in-flight entry is installed
      // before either a new command or an acknowledged replay can settle.
      const execution = Promise.resolve().then(async (): Promise<ApplicationMutationOutcome<T>> => {
        const committed = records.get(key);
        if (committed) {
          if (committed.fingerprint !== request.fingerprint) return payloadConflict(request);
          touch(key, committed);
          return resolvePersistence(request, committed);
        }

        if (!reserveRecordSlot()) {
          // Give a saturated pending cache one whole-image recovery attempt
          // before rejecting this still-unstarted mutation. This preserves
          // every committed retry outcome without allowing unbounded growth.
          const flushRevision = currentRevision;
          try {
            await flush();
            acknowledgeThrough(flushRevision);
          } catch {
            // Admission still reports the canonical bounded-retention error;
            // the mutation has not started and no outcome was displaced.
          }
          if (!reserveRecordSlot()) {
            return {
              state: "pre-commit-failure",
              identity: request.identity,
              error: new ApplicationOperationError(
                "IDEMPOTENCY_CAPACITY_EXCEEDED",
                "The direct idempotency gateway is at capacity; retry this same request shortly",
              ),
              retryable: true,
            };
          }
        }

        let value: T;
        try {
          value = await request.execute();
        } catch (error) {
          reservedRecordSlots -= 1;
          if (
            error !== null &&
            typeof error === "object" &&
            "committed" in error &&
            (error as { committed?: unknown }).committed === true &&
            "hasCommittedValue" in error &&
            (error as { hasCommittedValue?: unknown }).hasCommittedValue === true &&
            "committedValue" in error
          ) {
            return {
              state: "committed-persistence-pending",
              identity: request.identity,
              value: (error as { committedValue: unknown }).committedValue as T,
              persistenceError: error,
              retryPersistence:
                "retryDurability" in error &&
                typeof (error as { retryDurability?: unknown }).retryDurability === "function"
                  ? (error as { retryDurability: () => Promise<void> }).retryDurability
                  : undefined,
            };
          }
          return { state: "pre-commit-failure", identity: request.identity, error };
        }

        // Exchange the reserved slot for the committed record synchronously
        // before crossing the fallible persistence boundary.
        reservedRecordSlots -= 1;
        const record: DirectMutationRecord = {
          fingerprint: request.fingerprint,
          value,
          revision: ++currentRevision,
          persisted: false,
          replayRequired: false,
          identityRetained: request.identityRetained !== false,
        };
        records.set(key, record);
        trim();
        return resolvePersistence(request, record);
      });

      const active = {
        fingerprint: request.fingerprint,
        execution: execution as Promise<ApplicationMutationOutcome<unknown>>,
      };
      inFlight.set(key, active);
      try {
        return await execution;
      } finally {
        if (inFlight.get(key) === active) inFlight.delete(key);
        trim();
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
    surfaceCommittedPersistencePending: true,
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

/**
 * Run one public shared-operation mutation with an identity retained by its
 * lifecycle retry closure. Distinct calls get distinct generated identities.
 */
export function executeDirectOperationMutation<T>(
  operation: (
    operations: ApplicationOperations,
    mutation: ApplicationMutationOptions,
  ) => Promise<T>,
  mutation: ApplicationMutationOptions = {},
): Promise<T> {
  const callerIdentity = applicationMutationOptionsFromIdempotencyKey(
    mutation.idempotencyKey,
  )?.idempotencyKey;
  const retainedMutation: ApplicationMutationOptions = {
    idempotencyKey: callerIdentity ?? generateOperationIdentity(),
    // The closure retains generated keys only while handling a pending
    // persistence acknowledgement. A successful caller cannot replay them.
    identityRetainedAfterCompletion: callerIdentity
      ? mutation.identityRetainedAfterCompletion
      : false,
  };
  return executeDirectMutation(async () => operation(await getOperations(), retainedMutation));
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
