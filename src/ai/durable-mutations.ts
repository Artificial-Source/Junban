import { ConflictError, PostCommitDurabilityError, ValidationError } from "../core/errors.js";

const DEFAULT_AI_MUTATION_RETENTION_LIMIT = 512;

export interface DurableMutationOptions {
  /** Flushes direct-runtime state. Node-backed stores can omit this boundary. */
  postCommit?: () => Promise<void>;
  /** Maximum number of completed request identities retained for replay/conflict detection. */
  retentionLimit?: number;
}

export interface AiMutationOptions {
  /** Stable identity reused only when retrying the same logical request. */
  requestId?: string;
}

export interface DurableMutationResult<T> {
  outcome: T;
  changed: boolean;
  /**
   * Optional rollback/finalization hook for a failed persistence boundary.
   * Returning `discard` means the in-memory mutation was fully rolled back and
   * can safely execute again on retry.
   */
  onPersistenceFailure?: (error: unknown) => void | "discard";
}

interface MutationRecord<T> {
  fingerprint: string;
  outcome?: T;
  outcomeReady: boolean;
  invalidate: () => void;
  persisted: boolean;
  published: boolean;
  failureHandled: boolean;
  execution?: Promise<T>;
}

/** Validate and resolve a bounded identity for a logical AI request. */
export function aiRequestIdentity(
  fallbackIdentity: string,
  options: AiMutationOptions = {},
): string {
  const requestId = options.requestId?.trim();
  if (!requestId) return fallbackIdentity;
  if (
    requestId.length > 200 ||
    Array.from(requestId).some((character) => {
      const code = character.charCodeAt(0);
      return code <= 31 || code === 127;
    })
  ) {
    throw new ValidationError("Invalid AI request identity");
  }
  return requestId;
}

/** Build a service-local key while preserving a caller-supplied request identity. */
export function aiMutationKey(
  operation: string,
  fallbackIdentity: string,
  options: AiMutationOptions = {},
): string {
  return `${operation}:${aiRequestIdentity(fallbackIdentity, options)}`;
}

/** Stable payload representation used to reject identity reuse across different requests. */
export function aiPayloadFingerprint(payload: unknown): string {
  return JSON.stringify(payload);
}

/**
 * Serializes one service's mutations and retains bounded committed outcomes.
 * Concurrent callers with the same identity/fingerprint join one execution;
 * reusing an identity with a different payload fails before mutation work starts.
 *
 * A whole-image flush performed by request B may settle request A. A's exact
 * result remains replayable until deterministic least-recently-used eviction,
 * so a retry cannot repeat its write or invalidation.
 */
export class DurableMutationCoordinator {
  private readonly records = new Map<string, MutationRecord<unknown>>();
  private readonly retentionLimit: number;
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly options: DurableMutationOptions = {}) {
    const retentionLimit = options.retentionLimit ?? DEFAULT_AI_MUTATION_RETENTION_LIMIT;
    if (!Number.isSafeInteger(retentionLimit) || retentionLimit < 1) {
      throw new RangeError("AI mutation retention limit must be a positive safe integer");
    }
    this.retentionLimit = retentionLimit;
  }

  run<T>(
    key: string,
    fingerprint: string,
    mutate: () => DurableMutationResult<T> | Promise<DurableMutationResult<T>>,
    invalidate: (outcome: T) => void,
    onReserved?: () => void,
  ): Promise<T> {
    const retained = this.records.get(key) as MutationRecord<T> | undefined;
    if (retained) {
      try {
        this.assertMatchingFingerprint(retained, fingerprint);
      } catch (error) {
        return Promise.reject(error);
      }
      this.touch(key, retained);
      if (retained.execution) return retained.execution;

      const replay = this.serialize(async () => {
        if (!retained.outcomeReady) {
          throw new Error("AI mutation identity is reserved without an outcome");
        }
        if (!retained.persisted) await this.flushAndInvalidate();
        return retained.outcome as T;
      });
      retained.execution = replay;
      void replay
        .finally(() => {
          if (retained.execution === replay) retained.execution = undefined;
          this.trim();
        })
        .catch(() => undefined);
      return replay;
    }

    if (!this.reserveRecordSlot()) {
      return Promise.reject(
        new ConflictError("AI mutation retry cache is busy; retry after active mutations complete"),
      );
    }

    // Install the fingerprinted placeholder synchronously. No validation,
    // encryption, provider, tool, or storage mutation work can start first.
    const record: MutationRecord<T> = {
      fingerprint,
      outcomeReady: false,
      invalidate: () => undefined,
      persisted: false,
      published: false,
      failureHandled: false,
    };
    this.records.set(key, record as MutationRecord<unknown>);
    try {
      onReserved?.();
    } catch (error) {
      if (this.records.get(key) === record) this.records.delete(key);
      return Promise.reject(error);
    }

    const execution = this.serialize(async () => {
      let result: DurableMutationResult<T>;
      try {
        result = await mutate();
      } catch (error) {
        if (this.records.get(key) === record) this.records.delete(key);
        throw error;
      }

      record.outcome = result.outcome;
      record.outcomeReady = true;
      record.invalidate = () => invalidate(result.outcome);
      record.persisted = !result.changed;

      if (result.changed) {
        try {
          await this.flushAndInvalidate();
        } catch (error) {
          if (!record.failureHandled) {
            record.failureHandled = true;
            if (result.onPersistenceFailure?.(error) === "discard") {
              if (this.records.get(key) === record) this.records.delete(key);
            }
          }
          throw error;
        }
      } else if (this.hasUnpersistedRecords()) {
        // A no-op request can still settle an earlier whole-image write, but it
        // must not evict or replace that earlier request's retained outcome.
        await this.flushAndInvalidate();
      }
      return result.outcome;
    });
    record.execution = execution;
    void execution
      .finally(() => {
        if (record.execution === execution) record.execution = undefined;
        this.trim();
      })
      .catch(() => undefined);
    return execution;
  }

  /** Flush retained writes without acknowledging or evicting caller outcomes. */
  retryPending(): Promise<void> {
    return this.serialize(() => this.flushAndInvalidate());
  }

  /** Serialize custom work after retrying any earlier retained commit. */
  exclusive<T>(operation: () => Promise<T>): Promise<T> {
    return this.serialize(async () => {
      if (this.hasUnpersistedRecords()) await this.flushAndInvalidate();
      return operation();
    });
  }

  private assertMatchingFingerprint(record: MutationRecord<unknown>, fingerprint: string): void {
    if (record.fingerprint !== fingerprint) {
      throw new ConflictError("AI request identity was reused with a different payload");
    }
  }

  private touch(key: string, record: MutationRecord<unknown>): void {
    this.records.delete(key);
    this.records.set(key, record);
  }

  private reserveRecordSlot(): boolean {
    if (this.records.size < this.retentionLimit) return true;
    return this.evictOldestSettled();
  }

  private evictOldestSettled(): boolean {
    for (const [key, record] of this.records) {
      if (record.execution || !record.outcomeReady || !record.persisted) continue;
      this.records.delete(key);
      return true;
    }
    return false;
  }

  private trim(): void {
    while (this.records.size > this.retentionLimit && this.evictOldestSettled()) {
      // Keep evicting deterministic oldest completed records.
    }
  }

  private hasUnpersistedRecords(): boolean {
    for (const record of this.records.values()) {
      if (record.outcomeReady && !record.persisted) return true;
    }
    return false;
  }

  private async flushAndInvalidate(): Promise<void> {
    if (!this.hasUnpersistedRecords()) return;
    try {
      await this.options.postCommit?.();
    } catch (cause) {
      throw new PostCommitDurabilityError(cause, () => this.retryPending());
    }

    for (const record of this.records.values()) {
      if (!record.outcomeReady || record.persisted) continue;
      record.persisted = true;
      if (!record.published) {
        record.published = true;
        record.invalidate();
      }
    }
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const current = this.tail.then(operation);
    this.tail = current.then(
      () => undefined,
      () => undefined,
    );
    return current;
  }
}
