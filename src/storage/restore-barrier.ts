import type { CompleteBackupRuntimeBarrier } from "../application/complete-backup-runtime.js";
import type { IStorage } from "./interface.js";
import { STORAGE_METHOD_CLASSIFICATIONS } from "./mutation-tracked.js";

type UnknownStorageMethod = (...args: unknown[]) => unknown;

/**
 * Block stale service/plugin/chat writers after complete-backup cutover while
 * leaving the privileged backup service on the unwrapped backend.
 */
export function createCompleteBackupBarrierStorage(
  storage: IStorage,
  barrier: CompleteBackupRuntimeBarrier,
): IStorage {
  const wrappedMethods = new Map<keyof IStorage, UnknownStorageMethod>();

  return new Proxy(storage, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown;
      if (typeof value !== "function" || !Object.hasOwn(STORAGE_METHOD_CLASSIFICATIONS, property)) {
        return value;
      }

      const method = property as keyof IStorage;
      const cached = wrappedMethods.get(method);
      if (cached) return cached;
      const classification = STORAGE_METHOD_CLASSIFICATIONS[method];
      const wrapped: UnknownStorageMethod = (...args) => {
        if (classification.kind === "read") barrier.assertStorageAccessAvailable();
        else barrier.assertStorageWriteAvailable();
        return Reflect.apply(value, target, args) as unknown;
      };
      wrappedMethods.set(method, wrapped);
      return wrapped;
    },
  });
}
