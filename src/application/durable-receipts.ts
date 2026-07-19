import { ConflictError, PostCommitDurabilityError } from "../core/errors.js";
import type { IStorage, OperationReceiptRow } from "../storage/interface.js";
import {
  OPERATION_RECEIPT_MAX_PHYSICAL_TOTAL_BYTES,
  OPERATION_RECEIPT_MAX_RESULT_BYTES,
  OPERATION_RECEIPT_MAX_ROWS,
  OPERATION_RECEIPT_MAX_TOTAL_BYTES,
  OPERATION_RECEIPT_MAX_UNRESOLVED_AGE_MS,
  OPERATION_RECEIPT_MAX_UNRESOLVED_ROWS,
  operationReceiptCollectionStorageBytes,
  operationReceiptLogicalStorageBytes,
  operationReceiptStorageBytes,
} from "../storage/operation-receipt-retention.js";
import { OPERATION_IDENTITY_MAX_FUTURE_SKEW_MS, parseOperationIdentity } from "../utils/ids.js";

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
  | { kind: "persistence-pending"; value: T }
  | { kind: "error"; error: unknown };

type AdmissionInspection<T> = Admission<T> | { kind: "admit-without-preflight" };

export interface DurableReceiptExecutionOptions {
  /** Conservative result validation performed before any mutating admission work. */
  preflight?: () => void | Promise<void>;
  /** Test-only deterministic clock injection. */
  now?: () => Date;
}

const activeClaims = new WeakMap<object, Set<string>>();

function receiptKey(operation: string, identity: string): string {
  return `${operation}\u0000${identity}`;
}

function activeClaimsFor(storage: IStorage): Set<string> {
  let active = activeClaims.get(storage as object);
  if (!active) {
    active = new Set();
    activeClaims.set(storage as object, active);
  }
  return active;
}

function receiptErrorCode(error: unknown): string | undefined {
  return error !== null && typeof error === "object" && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function isCommittedPersistenceFailure(
  error: unknown,
): error is PostCommitDurabilityError & { hasCommittedValue: boolean } {
  return (
    error instanceof Error &&
    "committed" in error &&
    (error as { committed?: unknown }).committed === true &&
    "retryable" in error &&
    (error as { retryable?: unknown }).retryable === true
  );
}

function hasExactCommittedValue(error: unknown): error is Error & {
  hasCommittedValue: true;
  committedValue: unknown;
  retryDurability?: () => Promise<void>;
} {
  return (
    isCommittedPersistenceFailure(error) &&
    "hasCommittedValue" in error &&
    (error as { hasCommittedValue?: unknown }).hasCommittedValue === true &&
    "committedValue" in error
  );
}

function isDefinitiveNonRetryableFailure(error: unknown): boolean {
  if (["VALIDATION_ERROR", "NOT_FOUND", "CONFLICT"].includes(receiptErrorCode(error) ?? "")) {
    return true;
  }
  return (
    error !== null &&
    typeof error === "object" &&
    "committed" in error &&
    (error as { committed?: unknown }).committed === false &&
    "retryable" in error &&
    (error as { retryable?: unknown }).retryable === false
  );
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
      false,
      false,
    );
  }
  return { resultJson, resultBytes };
}

/** Validate a concrete conservative result candidate before domain dispatch. */
export function assertDurableReceiptResultFits(value: unknown): void {
  serializeResult(value);
}

/** Validate a conservative byte estimate before domain dispatch. */
export function assertDurableReceiptResultByteEstimate(estimatedBytes: number): void {
  if (!Number.isSafeInteger(estimatedBytes) || estimatedBytes < 0) {
    throw new DurableReceiptBoundaryError(
      "INTERNAL_ERROR",
      "The exact mutation receipt estimate is invalid",
      false,
      false,
    );
  }
  if (estimatedBytes > OPERATION_RECEIPT_MAX_RESULT_BYTES) {
    throw new DurableReceiptBoundaryError(
      "IDEMPOTENCY_CAPACITY_EXCEEDED",
      "The exact mutation receipt cannot fit in bounded replay storage",
      false,
      false,
    );
  }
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

function isUnresolved(receipt: OperationReceiptRow): boolean {
  return (
    receipt.state === "pending" ||
    receipt.state === "retryable" ||
    receipt.state === "persistence-pending"
  );
}

function isStaleUnresolved(receipt: OperationReceiptRow, now: Date): boolean {
  const updatedAt = Date.parse(receipt.updatedAt);
  return (
    !Number.isFinite(updatedAt) ||
    updatedAt > now.getTime() + OPERATION_IDENTITY_MAX_FUTURE_SKEW_MS ||
    now.getTime() - updatedAt >= OPERATION_RECEIPT_MAX_UNRESOLVED_AGE_MS
  );
}

function expiredError(message: string): DurableReceiptBoundaryError {
  return new DurableReceiptBoundaryError("IDEMPOTENCY_OUTCOME_EXPIRED", message);
}

interface CapacityPlan {
  deleted: Array<{ operation: string; identity: string }>;
  prunedThroughIssuedAt: number;
  fits: boolean;
}

/**
 * Plan bounded retention without treating a sparse unresolved row as a
 * chronological barrier. Exact retained exceptions remain valid because
 * admission always checks them before consulting the cutoff.
 */
function planCapacity(
  receipts: OperationReceiptRow[],
  authorityCutoff: number,
  replacement: OperationReceiptRow,
  replacedKey: string | undefined,
  active: ReadonlySet<string>,
  now: Date,
): CapacityPlan {
  const deletedKeys = new Set<string>();
  let prunedThroughIssuedAt = authorityCutoff;
  const retainedReceipts = receipts.filter(
    (receipt) => receiptKey(receipt.operation, receipt.identity) !== replacedKey,
  );
  let remainingRows = retainedReceipts.length;
  let totalLogicalBytes = retainedReceipts.reduce(
    (sum, receipt) => sum + operationReceiptLogicalStorageBytes(receipt),
    0,
  );
  let totalPhysicalBytes = operationReceiptCollectionStorageBytes(retainedReceipts);

  const remove = (receipt: OperationReceiptRow): void => {
    const key = receiptKey(receipt.operation, receipt.identity);
    if (key === replacedKey || deletedKeys.has(key)) return;
    deletedKeys.add(key);
    totalLogicalBytes -= operationReceiptLogicalStorageBytes(receipt);
    totalPhysicalBytes -= operationReceiptStorageBytes(receipt) + (remainingRows > 1 ? 1 : 0);
    remainingRows -= 1;
    prunedThroughIssuedAt = Math.max(prunedThroughIssuedAt, receipt.issuedAt);
  };

  // Bound sparse unresolved exceptions independently from chronological rows.
  const unresolved = receipts
    .filter((receipt) => {
      const key = receiptKey(receipt.operation, receipt.identity);
      return key !== replacedKey && isUnresolved(receipt) && !active.has(key);
    })
    .sort(
      (left, right) =>
        Date.parse(left.updatedAt) - Date.parse(right.updatedAt) || left.issuedAt - right.issuedAt,
    );
  for (const receipt of unresolved) {
    if (isStaleUnresolved(receipt, now)) remove(receipt);
  }
  const retainedUnresolved = unresolved.filter(
    (receipt) => !deletedKeys.has(receiptKey(receipt.operation, receipt.identity)),
  );
  while (retainedUnresolved.length > OPERATION_RECEIPT_MAX_UNRESOLVED_ROWS) {
    remove(retainedUnresolved.shift()!);
  }

  const replacementLogicalBytes = operationReceiptLogicalStorageBytes(replacement);
  const replacementPhysicalBytes = operationReceiptStorageBytes(replacement);
  const hasCapacity = (): boolean =>
    remainingRows + 1 <= OPERATION_RECEIPT_MAX_ROWS &&
    totalLogicalBytes + replacementLogicalBytes <= OPERATION_RECEIPT_MAX_TOTAL_BYTES &&
    totalPhysicalBytes + replacementPhysicalBytes + (remainingRows > 0 ? 1 : 0) <=
      OPERATION_RECEIPT_MAX_PHYSICAL_TOTAL_BYTES;

  // Continue chronologically past retained sparse exceptions. Recent unresolved
  // rows and truly active claims stay live; committed/retryable rows around them
  // can still advance the persisted cutoff.
  const chronological = [...receipts].sort(
    (left, right) =>
      left.issuedAt - right.issuedAt ||
      left.operation.localeCompare(right.operation) ||
      left.identity.localeCompare(right.identity),
  );
  for (const receipt of chronological) {
    if (hasCapacity()) break;
    const key = receiptKey(receipt.operation, receipt.identity);
    if (key === replacedKey || deletedKeys.has(key)) continue;
    if (isUnresolved(receipt)) continue;
    remove(receipt);
  }

  return {
    deleted: receipts
      .filter((receipt) => deletedKeys.has(receiptKey(receipt.operation, receipt.identity)))
      .map((receipt) => ({ operation: receipt.operation, identity: receipt.identity })),
    prunedThroughIssuedAt,
    fits: hasCapacity(),
  };
}

function applyCapacityPlan(
  storage: IStorage,
  plan: CapacityPlan,
  authorityCutoff: number,
  now: Date,
): void {
  if (plan.deleted.length > 0) storage.deleteOperationReceipts(plan.deleted);
  if (plan.prunedThroughIssuedAt > authorityCutoff) {
    storage.setOperationReceiptAuthority({
      scope: "task-mutations",
      prunedThroughIssuedAt: plan.prunedThroughIssuedAt,
      updatedAt: now.toISOString(),
    });
  }
}

function validateAdmissionMetadata(identity: string, fingerprint: string, now: Date) {
  const structured = parseOperationIdentity(identity);
  if (!structured || structured.issuedAt > now.getTime() + OPERATION_IDENTITY_MAX_FUTURE_SKEW_MS) {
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
  return structured;
}

/**
 * Resolve terminal authority without changing receipts or the pruning cutoff.
 * Only a genuinely new or idle-retryable identity reaches execution preflight.
 */
function inspectAdmission<T>(
  storage: IStorage,
  operation: string,
  identity: string,
  fingerprint: string,
  now: Date,
  active: ReadonlySet<string>,
): AdmissionInspection<T> {
  const structured = validateAdmissionMetadata(identity, fingerprint, now);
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
        if (
          !active.has(receiptKey(existing.operation, existing.identity)) &&
          isStaleUnresolved(existing, now)
        ) {
          return { kind: "admit-without-preflight" };
        }
        return {
          kind: "error",
          error: new DurableReceiptBoundaryError(
            "IDEMPOTENCY_OUTCOME_UNVERIFIABLE",
            "This mutation may already have committed; its exact outcome is not verifiable",
          ),
        };
      }
      return { kind: "execute" };
    }

    const authority = storage.getOperationReceiptAuthority();
    return structured.issuedAt <= authority.prunedThroughIssuedAt
      ? {
          kind: "error",
          error: expiredError(
            "The retained idempotency outcome has expired; use a new identity only for a new action",
          ),
        }
      : { kind: "execute" };
  });
}

function admission<T>(
  storage: IStorage,
  operation: string,
  identity: string,
  fingerprint: string,
  now: Date,
  active: ReadonlySet<string>,
): Admission<T> {
  const structured = validateAdmissionMetadata(identity, fingerprint, now);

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
      if (
        isUnresolved(existing) &&
        !active.has(receiptKey(existing.operation, existing.identity)) &&
        isStaleUnresolved(existing, now)
      ) {
        storage.deleteOperationReceipt(operation, identity);
        const authority = storage.getOperationReceiptAuthority();
        if (existing.issuedAt > authority.prunedThroughIssuedAt) {
          storage.setOperationReceiptAuthority({
            scope: "task-mutations",
            prunedThroughIssuedAt: existing.issuedAt,
            updatedAt: now.toISOString(),
          });
        }
        return {
          kind: "error",
          error: expiredError(
            "The unresolved idempotency outcome exceeded bounded retention and expired",
          ),
        };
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

      // Retryable pre-commit work must reacquire a full result reservation before
      // it can dispatch again. Legacy rows with no reservation are upgraded here.
      const pendingReceipt: OperationReceiptRow = {
        ...existing,
        state: "pending",
        resultJson: null,
        resultBytes: 0,
        reservedResultBytes: OPERATION_RECEIPT_MAX_RESULT_BYTES,
        updatedAt: now.toISOString(),
      };
      const authority = storage.getOperationReceiptAuthority();
      const receipts = storage.listOperationReceipts();
      const plan = planCapacity(
        receipts,
        authority.prunedThroughIssuedAt,
        pendingReceipt,
        receiptKey(operation, identity),
        active,
        now,
      );
      applyCapacityPlan(storage, plan, authority.prunedThroughIssuedAt, now);
      if (!plan.fits) {
        return {
          kind: "error",
          error: new DurableReceiptBoundaryError(
            "IDEMPOTENCY_CAPACITY_EXCEEDED",
            "The durable idempotency receipt store is at capacity; retry this same identity later",
            false,
            true,
          ),
        };
      }
      storage.updateOperationReceipt(operation, identity, pendingReceipt);
      return { kind: "execute" };
    }

    const authority = storage.getOperationReceiptAuthority();
    if (structured.issuedAt <= authority.prunedThroughIssuedAt) {
      return {
        kind: "error",
        error: expiredError(
          "The retained idempotency outcome has expired; use a new identity only for a new action",
        ),
      };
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
      reservedResultBytes: OPERATION_RECEIPT_MAX_RESULT_BYTES,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    const receipts = storage.listOperationReceipts();
    const plan = planCapacity(
      receipts,
      authority.prunedThroughIssuedAt,
      pendingReceipt,
      undefined,
      active,
      now,
    );
    applyCapacityPlan(storage, plan, authority.prunedThroughIssuedAt, now);
    if (structured.issuedAt <= plan.prunedThroughIssuedAt) {
      return {
        kind: "error",
        error: expiredError("The idempotency identity is older than retained replay authority"),
      };
    }
    if (!plan.fits) {
      return {
        kind: "error",
        error: new DurableReceiptBoundaryError(
          "IDEMPOTENCY_CAPACITY_EXCEEDED",
          "The durable idempotency receipt store is at capacity; retry this same identity later",
          false,
          true,
        ),
      };
    }

    storage.insertOperationReceipt(pendingReceipt);
    return { kind: "execute" };
  });
}

/**
 * Execute one retained task mutation behind durable, bounded replay authority.
 * A pending claim and its worst-case result reservation are written before
 * dispatch, so a crash can become unverifiable but cannot execute twice.
 */
export async function executeWithDurableReceipt<T>(
  storage: IStorage,
  operation: string,
  identity: string,
  fingerprint: string,
  execute: () => Promise<T>,
  options: DurableReceiptExecutionOptions = {},
): Promise<T> {
  const clock = options.now ?? (() => new Date());
  const active = activeClaimsFor(storage);
  const key = receiptKey(operation, identity);
  const inspected = inspectAdmission<T>(storage, operation, identity, fingerprint, clock(), active);
  if (inspected.kind === "error") throw inspected.error;
  if (inspected.kind === "replay") return inspected.value;
  if (inspected.kind === "persistence-pending") {
    throw new PostCommitDurabilityError(
      new DurableReceiptBoundaryError(
        "IDEMPOTENCY_OUTCOME_UNVERIFIABLE",
        "The exact committed outcome is retained, but persistence is still pending",
      ),
      undefined,
      inspected.value,
    );
  }

  if (inspected.kind === "execute") {
    // A rejected preview cannot evict another identity, advance replay authority,
    // or reserve bytes. Admission rechecks all authority atomically afterwards,
    // so another process winning the identity during this await is replayed or
    // failed closed rather than dispatched twice.
    try {
      await options.preflight?.();
    } catch (error) {
      if (
        error !== null &&
        typeof error === "object" &&
        "committed" in error &&
        (error as { committed?: unknown }).committed === false
      ) {
        throw error;
      }
      throw new DurableReceiptBoundaryError(
        "INTERNAL_ERROR",
        "Durable mutation preflight failed before dispatch",
        false,
        false,
      );
    }
  }

  const admitted = admission<T>(storage, operation, identity, fingerprint, clock(), active);
  if (admitted.kind === "error") throw admitted.error;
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

  active.add(key);
  try {
    let value: T;
    let committedPersistenceFailure:
      | (Error & {
          hasCommittedValue: true;
          committedValue: unknown;
          retryDurability?: () => Promise<void>;
        })
      | null = null;
    try {
      value = await execute();
    } catch (error) {
      if (hasExactCommittedValue(error)) {
        value = error.committedValue as T;
        committedPersistenceFailure = error;
      } else if (isCommittedPersistenceFailure(error)) {
        // A known commit without its exact value cannot be represented as an
        // applied TaskMutationOutcome. Keep the pending authority fail-closed.
        throw new DurableReceiptBoundaryError(
          "IDEMPOTENCY_OUTCOME_UNVERIFIABLE",
          "This mutation committed, but its exact outcome is not verifiable",
        );
      } else {
        const updatedAt = clock().toISOString();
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
                reservedResultBytes: 0,
                updatedAt,
              });
            }
          });
          throw error;
        }

        // Unknown failures may have crossed the commit boundary. Keep the pending
        // identity and its reservation as fail-closed authority.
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
      // Application task operations preflight every potentially large result.
      // This remains a fail-closed defense for custom callers or contract drift.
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
        const alreadyFinalized =
          current.resultJson === serialized.resultJson &&
          current.resultBytes === serialized.resultBytes &&
          current.reservedResultBytes === 0;
        if (current.state === state) {
          if (!alreadyFinalized) {
            throw new DurableReceiptBoundaryError(
              "IDEMPOTENCY_OUTCOME_UNVERIFIABLE",
              "The finalized durable result disagrees with the committed mutation",
            );
          }
          return;
        }
        if (!alreadyFinalized && serialized.resultBytes > current.reservedResultBytes) {
          throw new DurableReceiptBoundaryError(
            "IDEMPOTENCY_OUTCOME_UNVERIFIABLE",
            "The committed result exceeded its durable pre-dispatch reservation",
          );
        }
        const finalized: OperationReceiptRow = {
          ...current,
          state,
          resultJson: serialized.resultJson,
          resultBytes: serialized.resultBytes,
          reservedResultBytes: 0,
          updatedAt: clock().toISOString(),
        };
        if (
          !alreadyFinalized &&
          operationReceiptStorageBytes(finalized) > operationReceiptStorageBytes(current)
        ) {
          throw new DurableReceiptBoundaryError(
            "IDEMPOTENCY_OUTCOME_UNVERIFIABLE",
            "The committed result exceeded its physical pre-dispatch reservation",
          );
        }
        storage.updateOperationReceipt(operation, identity, finalized);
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
      throw committedPersistenceFailure;
    }

    const commitReceipt = (): Promise<void> => setReceiptState("committed");
    try {
      await commitReceipt();
    } catch (error) {
      throw new PostCommitDurabilityError(error, commitReceipt, value);
    }
    return value;
  } finally {
    active.delete(key);
  }
}
