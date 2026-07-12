export type PluginLifecycleState =
  | "inactive"
  | "loading"
  | "active"
  | "unloading"
  | "failed"
  | "removed"
  | "disposed";

interface LifecycleEntry {
  state: PluginLifecycleState;
  tail: Promise<void>;
  pendingCount: number;
  lastRequest?: { key: string; promise: Promise<unknown> };
}

export interface LifecycleTransition<T> {
  /** Contiguous duplicate requests with the same key join the same promise. */
  key: string;
  transitionState: PluginLifecycleState;
  run: () => Promise<T>;
  successState: PluginLifecycleState | ((result: T) => PluginLifecycleState);
  failureState?: PluginLifecycleState;
  /** Runs synchronously only when a new request is accepted, never when it joins. */
  onEnqueue?: () => void;
}

function createEntry(state: PluginLifecycleState = "inactive"): LifecycleEntry {
  return {
    state,
    tail: Promise.resolve(),
    pendingCount: 0,
  };
}

/**
 * Serializes lifecycle mutations per plugin while allowing unrelated plugins
 * to transition independently. Identical contiguous retries share their exact
 * result or error; an intervening request establishes a new ordering boundary.
 */
export class PluginLifecycleCoordinator {
  private entries = new Map<string, LifecycleEntry>();
  private closed = false;

  register(pluginId: string): void {
    const existing = this.entries.get(pluginId);
    if (!existing) {
      this.entries.set(pluginId, createEntry());
      return;
    }

    if (existing.state === "removed") existing.state = "inactive";
  }

  getState(pluginId: string): PluginLifecycleState {
    return this.entries.get(pluginId)?.state ?? "inactive";
  }

  hasPending(pluginId: string): boolean {
    return (this.entries.get(pluginId)?.pendingCount ?? 0) > 0;
  }

  transition<T>(pluginId: string, transition: LifecycleTransition<T>): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error("Plugin lifecycle coordinator is disposed"));
    }

    let entry = this.entries.get(pluginId);
    if (!entry) {
      entry = createEntry();
      this.entries.set(pluginId, entry);
    }

    const joined = entry.lastRequest;
    if (joined?.key === transition.key) {
      return joined.promise as Promise<T>;
    }

    transition.onEnqueue?.();

    const operation = entry.tail.then(async () => {
      if (this.closed) {
        throw new Error("Plugin lifecycle coordinator is disposed");
      }
      if (entry.state === "removed") {
        throw new Error(`Plugin "${pluginId}" has been removed`);
      }

      entry.state = transition.transitionState;
      try {
        const result = await transition.run();
        entry.state =
          typeof transition.successState === "function"
            ? transition.successState(result)
            : transition.successState;
        return result;
      } catch (error) {
        entry.state = transition.failureState ?? "failed";
        throw error;
      }
    });

    entry.pendingCount += 1;
    entry.lastRequest = { key: transition.key, promise: operation };
    entry.tail = operation.then(
      () => undefined,
      () => undefined,
    );
    void operation.then(
      () => this.finish(entry, operation),
      () => this.finish(entry, operation),
    );

    return operation;
  }

  private finish(entry: LifecycleEntry, operation: Promise<unknown>): void {
    entry.pendingCount -= 1;
    if (entry.lastRequest?.promise === operation) entry.lastRequest = undefined;
  }

  markRemoved(pluginId: string): void {
    const entry = this.entries.get(pluginId);
    if (!entry) {
      this.entries.set(pluginId, createEntry("removed"));
      return;
    }
    entry.state = "removed";
  }

  async drain(): Promise<void> {
    await Promise.all(Array.from(this.entries.values(), (entry) => entry.tail));
  }

  close(): void {
    this.closed = true;
    for (const entry of this.entries.values()) entry.state = "disposed";
  }
}
