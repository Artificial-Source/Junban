import { createLogger } from "../utils/logger.js";

const logger = createLogger("ai-background-work");

/**
 * Tracks accepted AI work that may write after its initiating request returns.
 * Shutdown quiesces registration synchronously, then drains every accepted job.
 */
export class AiBackgroundWorkTracker {
  private readonly pending = new Map<string, Set<Promise<void>>>();
  private readonly blockedScopes = new Set<string>();
  private accepting = true;

  track(scope: string, operation: () => void | Promise<void>): Promise<void> {
    if (!this.accepting) {
      throw new Error("The AI runtime is preparing to shut down");
    }
    if (this.blockedScopes.has(scope)) {
      throw new Error(`AI background work is blocked for chat session "${scope}"`);
    }

    const work = Promise.resolve().then(operation);
    const scoped = this.pending.get(scope) ?? new Set<Promise<void>>();
    scoped.add(work);
    this.pending.set(scope, scoped);
    void work
      .catch((error: unknown) => {
        logger.warn("AI background work failed", {
          scope,
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        scoped.delete(work);
        if (scoped.size === 0) this.pending.delete(scope);
      });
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
