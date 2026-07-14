import { StorageError } from "../../core/errors.js";
import type {
  MutationResult,
  OperationReceiptAuthorityRow,
  OperationReceiptRow,
} from "../interface.js";
import { persistOperationReceipts } from "./persistence.js";
import type { MarkdownIndexes } from "./types.js";
import { NOOP, OK } from "./types.js";

export function operationReceiptKey(operation: string, identity: string): string {
  return `${operation}\u0000${identity}`;
}

export function listOperationReceipts(idx: MarkdownIndexes): OperationReceiptRow[] {
  return Array.from(idx.operationReceiptIndex.values(), (receipt) => ({ ...receipt })).sort(
    (left, right) =>
      left.issuedAt - right.issuedAt ||
      left.operation.localeCompare(right.operation) ||
      left.identity.localeCompare(right.identity),
  );
}

export function getOperationReceipt(
  idx: MarkdownIndexes,
  operation: string,
  identity: string,
): OperationReceiptRow | undefined {
  const receipt = idx.operationReceiptIndex.get(operationReceiptKey(operation, identity));
  return receipt ? { ...receipt } : undefined;
}

export function insertOperationReceipt(
  idx: MarkdownIndexes,
  receipt: OperationReceiptRow,
): MutationResult {
  const key = operationReceiptKey(receipt.operation, receipt.identity);
  if (idx.operationReceiptIndex.has(key)) {
    throw new StorageError(
      `Operation receipt "${receipt.operation}" / "${receipt.identity}" already exists`,
    );
  }
  idx.operationReceiptIndex.set(key, { ...receipt });
  persistOperationReceipts(idx);
  return OK;
}

export function updateOperationReceipt(
  idx: MarkdownIndexes,
  operation: string,
  identity: string,
  data: Partial<OperationReceiptRow>,
): MutationResult {
  const key = operationReceiptKey(operation, identity);
  const existing = idx.operationReceiptIndex.get(key);
  if (!existing) return NOOP;
  if (
    (data.operation !== undefined && data.operation !== operation) ||
    (data.identity !== undefined && data.identity !== identity)
  ) {
    throw new StorageError("Operation receipt identity cannot be changed");
  }
  idx.operationReceiptIndex.set(key, { ...existing, ...data, operation, identity });
  persistOperationReceipts(idx);
  return OK;
}

export function deleteOperationReceipt(
  idx: MarkdownIndexes,
  operation: string,
  identity: string,
): MutationResult {
  if (!idx.operationReceiptIndex.delete(operationReceiptKey(operation, identity))) return NOOP;
  persistOperationReceipts(idx);
  return OK;
}

export function deleteOperationReceipts(
  idx: MarkdownIndexes,
  identities: Array<{ operation: string; identity: string }>,
): MutationResult {
  let changes = 0;
  for (const identity of identities) {
    if (
      idx.operationReceiptIndex.delete(operationReceiptKey(identity.operation, identity.identity))
    ) {
      changes += 1;
    }
  }
  if (changes > 0) persistOperationReceipts(idx);
  return { changes };
}

export function getOperationReceiptAuthority(idx: MarkdownIndexes): OperationReceiptAuthorityRow {
  return { ...idx.operationReceiptAuthority };
}

export function setOperationReceiptAuthority(
  idx: MarkdownIndexes,
  authority: OperationReceiptAuthorityRow,
): void {
  if (
    authority.scope !== "task-mutations" ||
    !Number.isSafeInteger(authority.prunedThroughIssuedAt) ||
    authority.prunedThroughIssuedAt < idx.operationReceiptAuthority.prunedThroughIssuedAt
  ) {
    throw new StorageError("Operation receipt authority is invalid or moved backwards");
  }
  if (
    [...idx.operationReceiptIndex.values()].some(
      (receipt) => receipt.issuedAt <= authority.prunedThroughIssuedAt,
    )
  ) {
    throw new StorageError("Operation receipt authority would invalidate a retained receipt");
  }
  idx.operationReceiptAuthority = { ...authority };
  persistOperationReceipts(idx);
}
