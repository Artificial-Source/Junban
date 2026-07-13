import { createLogger } from "../utils/logger.js";

const logger = createLogger("ai-background-work");

export interface AiWorkReservation {
  /** Associate accepted work with its eventual chat session for scoped deletion drains. */
  bindScope(scope: string): void;
  /** Complete the accepted work only after its final write/persistence boundary. */
  complete(): void;
}

/**
 * Tracks accepted AI work that may write after its initiating request returns.
 * Shutdown quiesces registration synchronously, then drains every accepted job.
 */
export class AiBackgroundWorkTracker {
  private readonly pending = new Map<string, Set<Promise<void>>>();
  private readonly blockedScopes = new Set<string>();
  private accepting = true;
  private reservationSequence = 0;

  /**
   * Reserve foreground/background lifecycle acceptance before asynchronous work
   * starts. The reservation remains drain-visible while it is rebound to the
   * concrete session scope and until its owner explicitly completes it.
   */
  reserve(initialScope?: string): AiWorkReservation {
    if (!this.accepting) {
      throw new Error("The AI runtime is preparing to shut down");
    }
    if (initialScope && this.blockedScopes.has(initialScope)) {
      throw new Error(`AI background work is blocked for chat session "${initialScope}"`);
    }

    let resolveWork!: () => void;
    const work = new Promise<void>((resolve) => {
      resolveWork = resolve;
    });
    let scope = initialScope ?? `__reservation:${++this.reservationSequence}`;
    let completed = false;

    const add = (target: string): void => {
      const scoped = this.pending.get(target) ?? new Set<Promise<void>>();
      scoped.add(work);
      this.pending.set(target, scoped);
    };
    const remove = (target: string): void => {
      const scoped = this.pending.get(target);
      scoped?.delete(work);
      if (scoped?.size === 0) this.pending.delete(target);
    };
    add(scope);

    return {
      bindScope: (nextScope) => {
        if (completed || nextScope === scope) return;
        if (this.blockedScopes.has(nextScope)) {
          throw new Error(`AI background work is blocked for chat session "${nextScope}"`);
        }
        // This synchronous move has no observable gap to drain().
        remove(scope);
        scope = nextScope;
        add(scope);
      },
      complete: () => {
        if (completed) return;
        completed = true;
        remove(scope);
        resolveWork();
      },
    };
  }

  track(scope: string, operation: () => void | Promise<void>): Promise<void> {
    const reservation = this.reserve(scope);
    const work = Promise.resolve().then(operation);
    void work
      .catch((error: unknown) => {
        logger.warn("AI background work failed", {
          scope,
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => reservation.complete());
    return work;
  }

  /** Prevent future work for one session while deletion drains prior work. */
  blockScope(scope: string): () => void {
    this.blockedScopes.add(scope);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.blockedScopes.delete(scope);
    };
  }

  /** Stop accepting runtime-wide background work before a shutdown drain. */
  quiesce(): void {
    this.accepting = false;
  }

  /** Resume registration after a canceled reversible shutdown. */
  resume(): void {
    this.accepting = true;
  }

  async drain(scope?: string): Promise<void> {
    while (true) {
      const work = scope
        ? [...(this.pending.get(scope) ?? [])]
        : [...this.pending.values()].flatMap((jobs) => [...jobs]);
      if (work.length === 0) return;
      await Promise.allSettled(work);
    }
  }

  get pendingCount(): number {
    let count = 0;
    for (const work of this.pending.values()) count += work.size;
    return count;
  }
}
