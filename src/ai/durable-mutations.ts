export interface DurableMutationOptions {
  /** Flushes direct-runtime state. Node-backed stores can omit this boundary. */
  postCommit?: () => Promise<void>;
}

interface PendingMutation<T> {
  outcome: T;
  invalidate: () => void;
}

/**
 * Serializes one service's mutations and retains post-commit invalidations when
 * a direct-runtime flush fails. Repeating the same operation key retries only
 * the durability boundary, so writes and invalidations are not duplicated.
 */
export class DurableMutationCoordinator {
  private readonly pending = new Map<string, PendingMutation<unknown>>();
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly options: DurableMutationOptions = {}) {}

  run<T>(
    key: string,
    mutate: () => { outcome: T; changed: boolean },
    invalidate: (outcome: T) => void,
  ): Promise<T> {
    return this.serialize(async () => {
      const retry = this.pending.get(key) as PendingMutation<T> | undefined;
      if (retry) {
        await this.flushAndInvalidate();
        return retry.outcome;
      }

      const result = mutate();
      if (result.changed) {
        this.pending.set(key, {
          outcome: result.outcome,
          invalidate: () => invalidate(result.outcome),
        });
      }
      if (this.pending.size > 0) await this.flushAndInvalidate();
      return result.outcome;
    });
  }

  /** Flush and publish any mutations retained after an earlier flush failure. */
  retryPending(): Promise<void> {
    return this.serialize(() => this.flushAndInvalidate());
  }

  /** Serialize a custom mutation after any earlier retained commit is retried. */
  exclusive<T>(operation: () => Promise<T>): Promise<T> {
    return this.serialize(async () => {
      await this.flushAndInvalidate();
      return operation();
    });
  }

  private async flushAndInvalidate(): Promise<void> {
    if (this.pending.size === 0) return;
    await this.options.postCommit?.();
    const committed = [...this.pending.values()];
    this.pending.clear();
    for (const mutation of committed) mutation.invalidate();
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
