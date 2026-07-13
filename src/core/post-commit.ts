import type { EventBus, EventMap, EventName } from "./event-bus.js";
import { PostCommitDurabilityError } from "./errors.js";

export interface PostCommitMutationOptions {
  /** Persists a transaction that has already committed to the active storage image. */
  postCommit?: () => void | Promise<void>;
  /** Receives invalidations only after the post-commit hook succeeds. */
  eventPublisher?: Pick<EventBus, "emit">;
}

type PostCommitEvent = {
  [E in EventName]: { name: E; data: EventMap[E] };
}[EventName];

interface PendingMutation<T> {
  result: T;
  publish: () => void;
}

/**
 * Serializes one service's mutations around its external durability boundary.
 *
 * A storage transaction failure is propagated unchanged. Once the transaction
 * returns, a post-commit failure retains its result and event. Repeating the
 * same mutation retries only durability and cannot apply the storage write a
 * second time.
 */
export class PostCommitMutationCoordinator {
  private readonly pending = new Map<string, PendingMutation<unknown>>();
  private readonly replayedResults = new Map<string, unknown>();
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly options: PostCommitMutationOptions = {}) {}

  execute<T>(
    retryKey: string,
    operation: () => T | Promise<T>,
    event?: (result: T) => PostCommitEvent | undefined,
  ): Promise<T> {
    const execution = this.tail.then(() => this.executeSerially(retryKey, operation, event));
    this.tail = execution.then(
      () => undefined,
      () => undefined,
    );
    return execution;
  }

  private async executeSerially<T>(
    retryKey: string,
    operation: () => T | Promise<T>,
    event?: (result: T) => PostCommitEvent | undefined,
  ): Promise<T> {
    if (this.replayedResults.has(retryKey)) {
      const result = this.replayedResults.get(retryKey) as T;
      this.replayedResults.delete(retryKey);
      return result;
    }

    const pending = this.pending.get(retryKey) as PendingMutation<T> | undefined;
    if (pending) {
      await this.finishPending(retryKey, pending);
      this.replayedResults.delete(retryKey);
      return pending.result;
    }

    // An exception here means the storage transaction did not commit. It is
    // intentionally not wrapped as a durability error or retained for replay.
    const result = await operation();
    const committed: PendingMutation<T> = {
      result,
      publish: () => {
        const committedEvent = event?.(result);
        if (committedEvent) this.publishEvent(committedEvent);
      },
    };

    try {
      await this.options.postCommit?.();
    } catch (cause) {
      this.pending.set(retryKey, committed);
      throw this.durabilityError(cause, retryKey, committed);
    }

    this.publishPending();
    committed.publish();
    return result;
  }

  private retryPending(retryKey: string, mutation: PendingMutation<unknown>): Promise<void> {
    const execution = this.tail.then(async () => {
      if (this.pending.get(retryKey) !== mutation) return;
      await this.finishPending(retryKey, mutation);
    });
    this.tail = execution.then(
      () => undefined,
      () => undefined,
    );
    return execution;
  }

  private async finishPending(retryKey: string, mutation: PendingMutation<unknown>): Promise<void> {
    try {
      await this.options.postCommit?.();
    } catch (cause) {
      throw this.durabilityError(cause, retryKey, mutation);
    }
    this.publishPending();
  }

  private durabilityError(
    cause: unknown,
    retryKey: string,
    mutation: PendingMutation<unknown>,
  ): PostCommitDurabilityError {
    return new PostCommitDurabilityError(cause, () => this.retryPending(retryKey, mutation));
  }

  private publishPending(): void {
    for (const [retryKey, mutation] of this.pending) {
      mutation.publish();
      this.rememberReplayedResult(retryKey, mutation.result);
    }
    this.pending.clear();
  }

  private publishEvent(event: PostCommitEvent): void {
    // PostCommitEvent is a discriminated union preserving each payload shape;
    // EventBus.emit has the equivalent generic contract.
    this.options.eventPublisher?.emit(event.name, event.data as never);
  }

  private rememberReplayedResult(retryKey: string, result: unknown): void {
    this.replayedResults.delete(retryKey);
    this.replayedResults.set(retryKey, result);
  }
}

export function postCommitEvent<E extends EventName>(
  name: E,
  data: EventMap[E],
): { name: E; data: EventMap[E] } {
  return { name, data };
}
