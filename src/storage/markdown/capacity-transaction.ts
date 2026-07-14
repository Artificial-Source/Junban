import path from "node:path";
import { assertMarkdownCapacity, isMarkdownCapacityExemptPath } from "./capacity.js";
import type { MarkdownTransaction } from "./recovery.js";

function capacityPathKey(transaction: MarkdownTransaction, filePath: string): string {
  const resolved = path.resolve(filePath);
  return transaction.capacity?.caseInsensitivePaths ? resolved.toLowerCase() : resolved;
}

/** Install the recognized write-set only after the canonical vault lock and refresh are held. */
export function initializeMarkdownTransactionCapacity(
  transaction: MarkdownTransaction,
  recognizedPaths: Iterable<string>,
  ceiling: number,
  caseInsensitivePaths: boolean,
): void {
  transaction.capacity = {
    ceiling,
    caseInsensitivePaths,
    recognizedPaths: new Set(
      Array.from(recognizedPaths)
        .filter((filePath) => !isMarkdownCapacityExemptPath(filePath))
        .map((filePath) => {
          const resolved = path.resolve(filePath);
          return caseInsensitivePaths ? resolved.toLowerCase() : resolved;
        }),
    ),
  };
}

export function markdownTransactionRecognizedFiles(
  transaction: MarkdownTransaction | undefined,
): number | undefined {
  return transaction?.capacity?.recognizedPaths.size;
}

/**
 * Reserve an absent recognized destination before any vault directory, journal,
 * temporary file, or final file is written for it.
 */
export function reserveMarkdownRecognizedPath(
  transaction: MarkdownTransaction | undefined,
  filePath: string,
): void {
  const capacity = transaction?.capacity;
  if (!transaction || !capacity || isMarkdownCapacityExemptPath(filePath)) return;
  const key = capacityPathKey(transaction, filePath);
  if (capacity.recognizedPaths.has(key)) return;
  assertMarkdownCapacity(capacity.recognizedPaths.size, capacity.ceiling, 1);
  capacity.recognizedPaths.add(key);
}

/** Release a recognized path only after its durable vault deletion succeeds. */
export function releaseMarkdownRecognizedPath(
  transaction: MarkdownTransaction | undefined,
  filePath: string,
): void {
  const capacity = transaction?.capacity;
  if (!transaction || !capacity) return;
  capacity.recognizedPaths.delete(capacityPathKey(transaction, filePath));
}

/**
 * Reserve a one-for-one canonical path replacement before its destination is
 * published. This permits record renames at or above the ceiling without
 * granting a slot to unrelated creation.
 */
export function reserveMarkdownRecognizedPathReplacement(
  transaction: MarkdownTransaction | undefined,
  sourcePath: string,
  destinationPath: string,
): void {
  const capacity = transaction?.capacity;
  if (!transaction || !capacity) return;
  if (isMarkdownCapacityExemptPath(destinationPath)) {
    if (!isMarkdownCapacityExemptPath(sourcePath)) {
      capacity.recognizedPaths.delete(capacityPathKey(transaction, sourcePath));
    }
    return;
  }
  if (isMarkdownCapacityExemptPath(sourcePath)) {
    reserveMarkdownRecognizedPath(transaction, destinationPath);
    return;
  }
  const sourceKey = capacityPathKey(transaction, sourcePath);
  const destinationKey = capacityPathKey(transaction, destinationPath);
  if (sourceKey === destinationKey || capacity.recognizedPaths.has(destinationKey)) return;
  if (!capacity.recognizedPaths.has(sourceKey)) {
    reserveMarkdownRecognizedPath(transaction, destinationPath);
    return;
  }
  capacity.recognizedPaths.delete(sourceKey);
  capacity.recognizedPaths.add(destinationKey);
}
