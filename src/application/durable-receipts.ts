import { ConflictError, PostCommitDurabilityError } from "../core/errors.js";
import type { IStorage, OperationReceiptRow } from "../storage/interface.js";
import {
  OPERATION_RECEIPT_MAX_RESULT_BYTES,
  OPERATION_RECEIPT_MAX_ROWS,
  OPERATION_RECEIPT_MAX_TOTAL_BYTES,
  operationReceiptStorageBytes,
} from "../storage/operation-receipt-retention.js";
import { parseOperationIdentity } from "../utils/ids.js";

const MAX_IDENTITY_CLOCK_SKEW_MS = 5 * 60_000;
const RESULT_ENVELOPE_VERSION = 1;

class DurableReceiptBoundaryError extends Error {
  constructor(
    readonly code:
      | "VALIDATION_ERROR"
      | "IDEMPOTENCY_OUTCOME_EXPIRED"
      | "IDEMPOTENCY_OUTCOME_UNVERIFIABLE"
      | "IDEMPOTENCY_CAPACITY_EXCEEDED"
      | "INTERNAL_ERROR",
    message: string,
    readonly committed?: false,
    readonly retryable?: boolean,
  ) {
    super(message);
    this.name = "DurableReceiptBoundaryError";
  }
}

interface ReplayEnvelope {
  version: typeof RESULT_ENVELOPE_VERSION;
  hasValue: boolean;
  value?: unknown;
}

type Admission<T> =
  | { kind: "execute" }
  | { kind: "replay"; value: T }
  | { kind: "persistence-pending"; value: T };

function receiptErrorCode(error: unknown): string | undefined {
  return error !== null && typeof error === "object" && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function isCommittedPersistenceFailure(
  error: unknown,
): error is PostCommitDurabilityError & { committedValue?: unknown } {
  return (
    error instanceof Error &&
    "committed" in error &&
    (error as { committed?: unknown }).committed === true &&
    "retryable" in error &&
    (error as { retryable?: unknown }).retryable === true
  );
}

function isDefinitiveNonRetryableFailure(error: unknown): boolean {
  return ["VALIDATION_ERROR", "NOT_FOUND", "CONFLICT"].includes(receiptErrorCode(error) ?? "");
}

function isRetryablePreCommitFailure(error: unknown): boolean {
  if (receiptErrorCode(error) === "MARKDOWN_VAULT_CAPACITY_EXCEEDED") return true;
  return (
    error !== null &&
    typeof error === "object" &&
    "committed" in error &&
    (error as { committed?: unknown }).committed === false &&
    "retryable" in error &&
    (error as { retryable?: unknown }).retryable === true
  );
}

function serializeResult(value: unknown): { resultJson: string; resultBytes: number } {
  const envelope: ReplayEnvelope = {
    version: RESULT_ENVELOPE_VERSION,
    hasValue: value !== undefined,
    ...(value === undefined ? {} : { value }),
  };
  let resultJson: string;
  try {
    resultJson = JSON.stringify(envelope);
  } catch (error) {
    throw new DurableReceiptBoundaryError(
      "INTERNAL_ERROR",
      `Committed mutation result is not serializable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const resultBytes = new TextEncoder().encode(resultJson).byteLength;
  if (resultBytes > OPERATION_RECEIPT_MAX_RESULT_BYTES) {
    throw new DurableReceiptBoundaryError(
      "IDEMPOTENCY_CAPACITY_EXCEEDED",
      "The exact mutation receipt exceeds the bounded replay capacity",
      undefined,
      false,
    );
  }
  return { resultJson, resultBytes };
}

function deserializeResult<T>(receipt: OperationReceiptRow): T {
  if (
    (receipt.state !== "committed" && receipt.state !== "persistence-pending") ||
    receipt.resultJson === null
  ) {
    throw new DurableReceiptBoundaryError(
      "IDEMPOTENCY_OUTCOME_UNVERIFIABLE",
      "The mutation identity may have committed, but its exact outcome is not verifiable",
    );
  }
  if (new TextEncoder().encode(receipt.resultJson).byteLength !== receipt.resultBytes) {
    throw new DurableReceiptBoundaryError(
      "IDEMPOTENCY_OUTCOME_UNVERIFIABLE",
      "The retained mutation outcome length cannot be verified",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(receipt.resultJson);
  } catch {
    throw new DurableReceiptBoundaryError(
      "IDEMPOTENCY_OUTCOME_UNVERIFIABLE",
      "The retained mutation outcome cannot be verified",
    );
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    (parsed as Partial<ReplayEnvelope>).version !== RESULT_ENVELOPE_VERSION ||
    typeof (parsed as Partial<ReplayEnvelope>).hasValue !== "boolean"
  ) {
    throw new DurableReceiptBoundaryError(
      "IDEMPOTENCY_OUTCOME_UNVERIFIABLE",
      "The retained mutation outcome has an unsupported format",
    );
  }
  const envelope = parsed as ReplayEnvelope;
  return (envelope.hasValue ? envelope.value : undefined) as T;
}

function admission<T>(
  storage: IStorage,
  operation: string,
  identity: string,
  fingerprint: string,
  now: Date,
): Admission<T> {
  const structured = parseOperationIdentity(identity);
  if (!structured || structured.issuedAt > now.getTime() + MAX_IDENTITY_CLOCK_SKEW_MS) {
    throw new DurableReceiptBoundaryError(
      "VALIDATION_ERROR",
      "Idempotency-Key must be a valid Junban versioned operation identity",
      false,
      false,
    );
  }
  if (!/^[a-f\d]{64}$/.test(fingerprint)) {
    throw new DurableReceiptBoundaryError(
      "VALIDATION_ERROR",
      "Mutation fingerprint must use the canonical SHA-256 format",
      false,
      false,
    );
  }

  return storage.runInTransaction(() => {
    const existing = storage.getOperationReceipt(operation, identity);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new ConflictError(
          "Application mutation identity was reused with a different payload",
        );
      }
      if (existing.state === "committed") {
        return { kind: "replay", value: deserializeResult<T>(existing) };
      }
      if (existing.state === "persistence-pending") {
        return { kind: "persistence-pending", value: deserializeResult<T>(existing) };
      }
      if (existing.state === "pending") {
        throw new DurableReceiptBoundaryError(
          "IDEMPOTENCY_OUTCOME_UNVERIFIABLE",
          "This mutation may already have committed; its exact outcome is not verifiable",
        );
      }
      storage.updateOperationReceipt(operation, identity, {
        state: "pending",
        updatedAt: now.toISOString(),
      });
      return { kind: "execute" };
    }

    const authority = storage.getOperationReceiptAuthority();
    if (structured.issuedAt <= authority.prunedThroughIssuedAt) {
      throw new DurableReceiptBoundaryError(
        "IDEMPOTENCY_OUTCOME_EXPIRED",
        "The retained idempotency outcome has expired; use a new identity only for a new action",
      );
    }

    const pendingReceipt: OperationReceiptRow = {
      operation,
      identity,
      identityVersion: structured.version,
      issuedAt: structured.issuedAt,
      fingerprint,
      state: "pending",
      resultJson: null,
      resultBytes: 0,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    const reservedReceiptBytes =
      operationReceiptStorageBytes(pendingReceipt) + OPERATION_RECEIPT_MAX_RESULT_BYTES;
    const receipts = storage.listOperationReceipts();
    let totalBytes = receipts.reduce(
      (sum, receipt) => sum + operationReceiptStorageBytes(receipt),
      0,
    );
    let remainingRows = receipts.length;
    let prunedThrough = authority.prunedThroughIssuedAt;
    const prunedReceipts: Array<{ operation: string; identity: string }> = [];
    for (let index = 0; index < receipts.length; ) {
      if (
        remainingRows < OPERATION_RECEIPT_MAX_ROWS &&
        totalBytes + reservedReceiptBytes <= OPERATION_RECEIPT_MAX_TOTAL_BYTES
      ) {
        break;
      }
      // The cutoff is a chronological frontier. Equal issuance timestamps are
      // one authority generation and must be retained or retired together.
      const issuedAt = receipts[index].issuedAt;
      const generation: OperationReceiptRow[] = [];
      while (index < receipts.length && receipts[index].issuedAt === issuedAt) {
        generation.push(receipts[index]);
        index += 1;
      }
      // A possible commit with unresolved persistence blocks the frontier. A
      // retryable pre-commit result is safe to retire: an old retry then fails
      // expired rather than executing.
      if (
        generation.some(
          (receipt) => receipt.state === "pending" || receipt.state === "persistence-pending",
        )
      ) {
        break;
      }
      for (const receipt of generation) {
        prunedReceipts.push({ operation: receipt.operation, identity: receipt.identity });
        remainingRows -= 1;
        totalBytes -= operationReceiptStorageBytes(receipt);
      }
      prunedThrough = issuedAt;
    }

    if (
      remainingRows >= OPERATION_RECEIPT_MAX_ROWS ||
      totalBytes + reservedReceiptBytes > OPERATION_RECEIPT_MAX_TOTAL_BYTES
    ) {
      throw new DurableReceiptBoundaryError(
        "IDEMPOTENCY_CAPACITY_EXCEEDED",
        "The durable idempotency receipt store is at capacity; retry this same identity later",
        false,
        true,
      );
    }
    if (structured.issuedAt <= prunedThrough) {
      throw new DurableReceiptBoundaryError(
        "IDEMPOTENCY_OUTCOME_EXPIRED",
        "The idempotency identity is older than retained replay authority",
      );
    }
    if (prunedReceipts.length > 0) {
      storage.deleteOperationReceipts(prunedReceipts);
    }
    if (prunedThrough > authority.prunedThroughIssuedAt) {
      storage.setOperationReceiptAuthority({
        scope: "task-mutations",
        prunedThroughIssuedAt: prunedThrough,
        updatedAt: now.toISOString(),
      });
    }

    storage.insertOperationReceipt(pendingReceipt);
    return { kind: "execute" };
  });
}

/**
 * Execute one retained task mutation behind durable, bounded replay authority.
 * A pending claim is written before dispatch, so a crash can become
 * unverifiable but can never silently execute the identity a second time.
 */
export async function executeWithDurableReceipt<T>(
  storage: IStorage,
  operation: string,
  identity: string,
  fingerprint: string,
  execute: () => Promise<T>,
): Promise<T> {
  const admitted = admission<T>(storage, operation, identity, fingerprint, new Date());
  if (admitted.kind === "replay") return admitted.value;
  if (admitted.kind === "persistence-pending") {
    throw new PostCommitDurabilityError(
      new DurableReceiptBoundaryError(
        "IDEMPOTENCY_OUTCOME_UNVERIFIABLE",
        "The exact committed outcome is retained, but persistence is still pending",
      ),
      undefined,
      admitted.value,
    );
  }

  let value: T;
  let committedPersistenceFailure:
    | (PostCommitDurabilityError & { committedValue?: unknown })
    | null = null;
  try {
    value = await execute();
  } catch (error) {
    if (isCommittedPersistenceFailure(error)) {
      value = error.committedValue as T;
      committedPersistenceFailure = error;
    } else {
      const now = new Date().toISOString();
      if (isDefinitiveNonRetryableFailure(error)) {
        storage.runInTransaction(() => {
          const current = storage.getOperationReceipt(operation, identity);
          if (current?.state === "pending" && current.fingerprint === fingerprint) {
            storage.deleteOperationReceipt(operation, identity);
          }
        });
        throw error;
      }

      if (isRetryablePreCommitFailure(error)) {
        storage.runInTransaction(() => {
          const current = storage.getOperationReceipt(operation, identity);
          if (current?.state === "pending" && current.fingerprint === fingerprint) {
            storage.updateOperationReceipt(operation, identity, {
              state: "retryable",
              updatedAt: now,
            });
          }
        });
        throw error;
      }

      // Unknown failures may have crossed the commit boundary. Keep the pending
      // identity as fail-closed authority; replay must never dispatch it again.
      throw new DurableReceiptBoundaryError(
        "IDEMPOTENCY_OUTCOME_UNVERIFIABLE",
        "This mutation may have committed, but its exact outcome is not verifiable",
      );
    }
  }

  let serialized: ReturnType<typeof serializeResult>;
  try {
    serialized = serializeResult(value);
  } catch (error) {
    // Dispatch already returned a committed value. An unretainable exact result
    // is a committed persistence failure, never a pre-commit rejection.
    throw new PostCommitDurabilityError(error, undefined, value);
  }
  const setReceiptState = async (state: "persistence-pending" | "committed"): Promise<void> => {
    storage.runInTransaction(() => {
      const current = storage.getOperationReceipt(operation, identity);
      if (!current || current.fingerprint !== fingerprint) {
        throw new DurableReceiptBoundaryError(
          "IDEMPOTENCY_OUTCOME_UNVERIFIABLE",
          "The committed mutation lost its durable receipt authority",
        );
      }
      if (current.state === state) return;
      const otherBytes = storage
        .listOperationReceipts()
        .filter((receipt) => receipt.operation !== operation || receipt.identity !== identity)
        .reduce((sum, receipt) => sum + operationReceiptStorageBytes(receipt), 0);
      const committedReceipt: OperationReceiptRow = {
        ...current,
        state,
        resultJson: serialized.resultJson,
        resultBytes: serialized.resultBytes,
      };
      if (
        otherBytes + operationReceiptStorageBytes(committedReceipt) >
        OPERATION_RECEIPT_MAX_TOTAL_BYTES
      ) {
        throw new DurableReceiptBoundaryError(
          "IDEMPOTENCY_CAPACITY_EXCEEDED",
          "The exact committed result cannot fit in bounded receipt storage",
        );
      }
      storage.updateOperationReceipt(operation, identity, {
        state,
        resultJson: serialized.resultJson,
        resultBytes: serialized.resultBytes,
        updatedAt: new Date().toISOString(),
      });
    });
  };

  if (committedPersistenceFailure) {
    try {
      await setReceiptState("persistence-pending");
    } catch (error) {
      throw new PostCommitDurabilityError(error, undefined, value);
    }
    const originalRetry = committedPersistenceFailure.retryDurability;
    if (originalRetry) {
      const retryDurability = async (): Promise<void> => {
        await originalRetry();
        await setReceiptState("committed");
      };
      Object.defineProperty(committedPersistenceFailure, "retryDurability", {
        value: retryDurability,
        writable: false,
        configurable: true,
      });
    }
    if (!("committedValue" in committedPersistenceFailure)) {
      Object.defineProperty(committedPersistenceFailure, "committedValue", {
        value,
        writable: false,
        configurable: true,
        enumerable: false,
      });
    }
    throw committedPersistenceFailure;
  }

  const commitReceipt = (): Promise<void> => setReceiptState("committed");
  try {
    await commitReceipt();
  } catch (error) {
    throw new PostCommitDurabilityError(error, commitReceipt, value);
  }
  return value;
}
