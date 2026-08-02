/**
 * Origin-wide single-flight gate for local voice model downloads.
 *
 * Exactly one verified model download may run at a time across windows and
 * workers of this origin. The gate is the Web Locks API — module-local queues
 * cannot coordinate across realms. When locks are unavailable, local-model
 * loading fails closed rather than allowing concurrent downloads.
 */

export const LOCAL_MODEL_DOWNLOAD_LOCK_NAME = "junban-local-model-download";

export class LocalModelDownloadLockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LocalModelDownloadLockError";
  }
}

/**
 * Run `task` while holding the origin-wide exclusive local-model download lock.
 * The task should recheck OPFS only after this function has acquired the lock.
 */
export function withModelDownloadLock<T>(task: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks;
  if (!locks || typeof locks.request !== "function") {
    return Promise.reject(
      new LocalModelDownloadLockError(
        "Web Locks API is unavailable; local model loading requires origin-wide download serialization. Use a browser that supports navigator.locks.",
      ),
    );
  }

  // Non-reentrant: callers must not nest withModelDownloadLock while already
  // holding the same lock on this stack (package loops take one file at a time).
  return locks.request(LOCAL_MODEL_DOWNLOAD_LOCK_NAME, { mode: "exclusive" }, () => task());
}

/**
 * Test-only hook retained for call-site compatibility. Web Locks carry no
 * module-local queue state; tests install a mock `navigator.locks` instead.
 */
export function resetModelDownloadLockForTests(): void {
  // no module-local state
}
