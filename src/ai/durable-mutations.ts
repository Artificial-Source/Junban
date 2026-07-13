import { PostCommitDurabilityError, ValidationError } from "../core/errors.js";

export interface DurableMutationOptions {
  /** Flushes direct-runtime state. Node-backed stores can omit this boundary. */
  postCommit?: () => Promise<void>;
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
  outcome: T;
  invalidate: () => void;
  persisted: boolean;
  published: boolean;
  failureHandled: boolean;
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

/**
 * Serializes one service's mutations and retains every committed result until
 * the caller that initiated that logical request observes a successful return.
 *
 * A whole-image flush performed by request B may settle request A. A's result
 * remains in `records`, however, so retrying A returns that exact result and
 * cannot repeat its write or invalidation.
 */
export class DurableMutationCoordinator {
  private readonly records = new Map<string, MutationRecord<unknown>>();
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly options: DurableMutationOptions = {}) {}

  run<T>(
    key: string,
    mutate: () => DurableMutationResult<T> | Promise<DurableMutationResult<T>>,
    invalidate: (outcome: T) => void,
  ): Promise<T> {
    return this.serialize(async () => {
      const retained = this.records.get(key) as MutationRecord<T> | undefined;
      if (retained) {
        if (!retained.persisted) await this.flushAndInvalidate();
        // This successful return is the originating caller's acknowledgement.
        this.records.delete(key);
        return retained.outcome;
      }

      const result = await mutate();
      if (result.changed) {
        const record: MutationRecord<T> = {
          outcome: result.outcome,
          invalidate: () => invalidate(result.outcome),
          persisted: false,
          published: false,
          failureHandled: false,
        };
        this.records.set(key, record);
        try {
          await this.flushAndInvalidate();
        } catch (error) {
          if (!record.failureHandled) {
            record.failureHandled = true;
            if (result.onPersistenceFailure?.(error) === "discard") {
              this.records.delete(key);
            }
          }
          throw error;
        }
        // The request that performed the write observed success immediately.
        this.records.delete(key);
      } else if (this.hasUnpersistedRecords()) {
        // A no-op request can still settle an earlier whole-image write, but it
        // must not acknowledge or evict that earlier request's retained result.
        await this.flushAndInvalidate();
      }
      return result.outcome;
    });
  }

  /** Flush retained writes without acknowledging any caller outcome. */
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

  private hasUnpersistedRecords(): boolean {
    for (const record of this.records.values()) {
      if (!record.persisted) return true;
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
      if (record.persisted) continue;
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
