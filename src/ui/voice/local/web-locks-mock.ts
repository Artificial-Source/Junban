/**
 * Deterministic navigator.locks mock for unit tests.
 * Simulates one origin-wide exclusive lock shared by every caller (windows/workers).
 */

import { LOCAL_MODEL_DOWNLOAD_LOCK_NAME } from "./download-gate.ts";

export type MockWebLocksStats = {
  activeHolders: number;
  maxConcurrent: number;
  requestCount: number;
  /** Names requested; used to assert the frozen global lock id. */
  names: string[];
};

type LockCallback<T> = (lock: Lock | null) => T | Promise<T>;

/**
 * Install a shared exclusive-lock manager on `navigator.locks`.
 * Concurrent request() calls for the same name serialize through one queue.
 */
export function installMockWebLocks(): MockWebLocksStats {
  const stats: MockWebLocksStats = {
    activeHolders: 0,
    maxConcurrent: 0,
    requestCount: 0,
    names: [],
  };

  /** Per-lock-name tails so different names could run in parallel (production uses one). */
  const tails = new Map<string, Promise<unknown>>();

  const locks: LockManager = {
    request: ((
      name: string,
      optionsOrCallback: LockOptions | LockCallback<unknown>,
      maybeCallback?: LockCallback<unknown>,
    ) => {
      const callback: LockCallback<unknown> =
        typeof optionsOrCallback === "function"
          ? optionsOrCallback
          : (maybeCallback as LockCallback<unknown>);
      const options: LockOptions =
        typeof optionsOrCallback === "function" ? {} : (optionsOrCallback ?? {});

      stats.requestCount += 1;
      stats.names.push(name);

      if (options.ifAvailable) {
        // Not needed by production; keep a simple always-available path for completeness.
      }

      const prev = tails.get(name) ?? Promise.resolve();
      const run = prev.then(async () => {
        stats.activeHolders += 1;
        stats.maxConcurrent = Math.max(stats.maxConcurrent, stats.activeHolders);
        try {
          const lock = { name, mode: options.mode ?? "exclusive" } as Lock;
          return await callback(lock);
        } finally {
          stats.activeHolders -= 1;
        }
      });
      // Keep the queue alive regardless of success/failure.
      tails.set(
        name,
        run.then(
          () => undefined,
          () => undefined,
        ),
      );
      return run;
    }) as LockManager["request"],
    query: async () => ({ held: [], pending: [] }),
  };

  Object.defineProperty(globalThis.navigator, "locks", {
    configurable: true,
    value: locks,
  });

  return stats;
}

/** Remove locks mock (or leave undefined) so fail-closed paths can be tested. */
export function uninstallWebLocks(): void {
  Object.defineProperty(globalThis.navigator, "locks", {
    configurable: true,
    value: undefined,
  });
}

export function assertUsesGlobalDownloadLock(stats: MockWebLocksStats): void {
  if (!stats.names.every((name) => name === LOCAL_MODEL_DOWNLOAD_LOCK_NAME)) {
    throw new Error(
      `expected only ${LOCAL_MODEL_DOWNLOAD_LOCK_NAME}, got ${JSON.stringify(stats.names)}`,
    );
  }
}
