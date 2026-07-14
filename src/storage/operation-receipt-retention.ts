import type { OperationReceiptRow } from "./interface.js";

/** Durable replay metadata remains deliberately bounded in every backend. */
export const OPERATION_RECEIPT_MAX_ROWS = 512;
export const OPERATION_RECEIPT_MAX_RESULT_BYTES = 32 * 1024 * 1024;
export const OPERATION_RECEIPT_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
/** Unresolved sparse exceptions cannot block bounded chronological pruning forever. */
export const OPERATION_RECEIPT_MAX_UNRESOLVED_ROWS = 64;
export const OPERATION_RECEIPT_MAX_UNRESOLVED_AGE_MS = 24 * 60 * 60 * 1000;
export const MARKDOWN_OPERATION_RECEIPT_AGGREGATE_MAX_BYTES =
  OPERATION_RECEIPT_MAX_TOTAL_BYTES + 2 * 1024 * 1024;

const utf8Length = (value: string): number => new TextEncoder().encode(value).byteLength;

export function operationReceiptStorageBytes(receipt: OperationReceiptRow): number {
  return (
    Math.max(receipt.resultBytes, receipt.reservedResultBytes ?? 0) +
    utf8Length(receipt.operation) +
    utf8Length(receipt.identity) +
    utf8Length(receipt.fingerprint) +
    utf8Length(receipt.createdAt) +
    utf8Length(receipt.updatedAt) +
    128
  );
}
