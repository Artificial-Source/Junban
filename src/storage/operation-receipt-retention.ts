import type { OperationReceiptRow } from "./interface.js";

const MEBIBYTE = 1024 * 1024;

/** Durable replay metadata remains deliberately bounded in every backend. */
export const OPERATION_RECEIPT_MAX_ROWS = 512;
export const OPERATION_RECEIPT_MAX_RESULT_BYTES = 32 * MEBIBYTE;
/** Logical result/reservation authority retained from the original receipt contract. */
export const OPERATION_RECEIPT_MAX_TOTAL_BYTES = 64 * MEBIBYTE;
/**
 * Canonical physical authority uses the Markdown JSON representation so every
 * backend makes the same admission decision. It leaves one MiB for the fixed
 * aggregate envelope below the documented 130 MiB on-disk hard ceiling.
 */
export const OPERATION_RECEIPT_MAX_PHYSICAL_TOTAL_BYTES = 129 * MEBIBYTE;
export const MARKDOWN_OPERATION_RECEIPT_AGGREGATE_MAX_BYTES = 130 * MEBIBYTE;
/** Unresolved sparse exceptions cannot block bounded chronological pruning forever. */
export const OPERATION_RECEIPT_MAX_UNRESOLVED_ROWS = 64;
export const OPERATION_RECEIPT_MAX_UNRESOLVED_AGE_MS = 24 * 60 * 60 * 1000;

const utf8Length = (value: string): number => new TextEncoder().encode(value).byteLength;

/** Existing logical accounting: exact result bytes are counted once. */
export function operationReceiptLogicalStorageBytes(receipt: OperationReceiptRow): number {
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

function persistedReceipt(receipt: OperationReceiptRow, resultJson: string | null) {
  return {
    operation: receipt.operation,
    identity: receipt.identity,
    identityVersion: receipt.identityVersion,
    issuedAt: receipt.issuedAt,
    fingerprint: receipt.fingerprint,
    state: receipt.state,
    resultJson,
    resultBytes: receipt.resultBytes,
    reservedResultBytes: receipt.reservedResultBytes,
    createdAt: receipt.createdAt,
    updatedAt: receipt.updatedAt,
  };
}

/** Exact UTF-8 bytes emitted by JSON.stringify for one string, without allocating its escape copy. */
function persistedJsonStringBytes(value: string): number {
  let bytes = 2; // surrounding quotes
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0x22 || code === 0x5c) {
      bytes += 2;
    } else if (code <= 0x1f) {
      bytes +=
        code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d ? 2 : 6;
    } else if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const low = value.charCodeAt(index + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 6;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      bytes += 6;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Physical bytes reserved by one row in `_operation_receipts.json`. Finalized
 * rows use their exact nested JSON escaping; collection accounting adds the
 * exact inter-row separators separately.
 * Pending rows conservatively reserve twice the maximum compact result JSON
 * plus a bounded state/number transition allowance; compact JSON.stringify
 * output cannot expand by more than 2x when encoded as an outer JSON string.
 */
export function operationReceiptStorageBytes(receipt: OperationReceiptRow): number {
  if (receipt.resultJson !== null) {
    const withEmptyResult = JSON.stringify(persistedReceipt(receipt, ""));
    return utf8Length(withEmptyResult) - 2 + persistedJsonStringBytes(receipt.resultJson);
  }

  const persistedBytes = utf8Length(JSON.stringify(persistedReceipt(receipt, null)));
  if (receipt.state !== "pending") return persistedBytes;
  return persistedBytes + receipt.reservedResultBytes * 2 + 64;
}

/** Exact row bytes and JSON array separators, excluding the fixed aggregate envelope. */
export function operationReceiptCollectionStorageBytes(
  receipts: readonly OperationReceiptRow[],
): number {
  return (
    receipts.reduce((total, receipt) => total + operationReceiptStorageBytes(receipt), 0) +
    Math.max(0, receipts.length - 1)
  );
}
