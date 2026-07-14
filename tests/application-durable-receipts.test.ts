import { describe, expect, it, vi } from "vitest";
import {
  assertDurableReceiptResultFits,
  executeWithDurableReceipt,
} from "../src/application/durable-receipts.js";
import { PostCommitDurabilityError, ValidationError } from "../src/core/errors.js";
import {
  OPERATION_RECEIPT_MAX_RESULT_BYTES,
  OPERATION_RECEIPT_MAX_ROWS,
  OPERATION_RECEIPT_MAX_UNRESOLVED_AGE_MS,
  operationReceiptCollectionStorageBytes,
  operationReceiptStorageBytes,
} from "../src/storage/operation-receipt-retention.js";
import type { OperationReceiptRow } from "../src/storage/interface.js";
import { createReceiptStorage } from "./helpers/receipt-storage.js";

const fingerprint = "a".repeat(64);

function identity(issuedAt: number): string {
  return `junban-1.${issuedAt.toString(36)}.${String(issuedAt).padStart(21, "0").slice(-21)}`;
}

function committedResult(value: unknown): string {
  return JSON.stringify({ version: 1, hasValue: value !== undefined, value });
}

function receipt(
  issuedAt: number,
  state: OperationReceiptRow["state"],
  updatedAt = new Date().toISOString(),
): OperationReceiptRow {
  const resultJson =
    state === "committed" || state === "persistence-pending" ? committedResult(issuedAt) : null;
  return {
    operation: "tasks.update",
    identity: identity(issuedAt),
    identityVersion: 1,
    issuedAt,
    fingerprint,
    state,
    resultJson,
    resultBytes: resultJson ? new TextEncoder().encode(resultJson).byteLength : 0,
    reservedResultBytes: state === "pending" ? OPERATION_RECEIPT_MAX_RESULT_BYTES : 0,
    createdAt: updatedAt,
    updatedAt,
  };
}

describe("durable application mutation receipts", () => {
  it("counts finalized Markdown row encoding and separators exactly", () => {
    const resultJson = committedResult('quote " slash \\ control \n \u0001 割 \ud800');
    const row: OperationReceiptRow = {
      ...receipt(1, "committed"),
      resultJson,
      resultBytes: Buffer.byteLength(resultJson),
    };
    const persisted = {
      operation: row.operation,
      identity: row.identity,
      identityVersion: row.identityVersion,
      issuedAt: row.issuedAt,
      fingerprint: row.fingerprint,
      state: row.state,
      resultJson: row.resultJson,
      resultBytes: row.resultBytes,
      reservedResultBytes: row.reservedResultBytes,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
    const encodedRowBytes = Buffer.byteLength(JSON.stringify(persisted));

    expect(operationReceiptStorageBytes(row)).toBe(encodedRowBytes);
    expect(operationReceiptCollectionStorageBytes([row, row])).toBe(encodedRowBytes * 2 + 1);
  });

  it("replays the exact serialized result after gateway recreation without dispatch", async () => {
    const storage = createReceiptStorage();
    const operationIdentity = identity(1);
    const value = {
      results: [{ id: "task-1", status: "completed" }],
      completionDelta: {
        changedTasks: [{ id: "task-1" }],
        createdOccurrences: [],
        reminderOccurrences: [],
      },
    };
    const execute = vi.fn(async () => value);

    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.bulkComplete",
        operationIdentity,
        fingerprint,
        execute,
      ),
    ).resolves.toEqual(value);

    // A new application gateway still consults the same persisted receipt.
    const replayDispatch = vi.fn(async () => ({ must: "not run" }));
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.bulkComplete",
        operationIdentity,
        fingerprint,
        replayDispatch,
      ),
    ).resolves.toEqual(value);
    expect(execute).toHaveBeenCalledOnce();
    expect(replayDispatch).not.toHaveBeenCalled();
  });

  it("resolves exact sparse exceptions before the persisted pruning cutoff", async () => {
    const storage = createReceiptStorage();
    const live = receipt(10, "pending");
    const exact = receipt(11, "committed");
    storage.insertOperationReceipt(live);
    storage.insertOperationReceipt(exact);
    storage.setOperationReceiptAuthority({
      scope: "task-mutations",
      prunedThroughIssuedAt: 100,
      updatedAt: new Date().toISOString(),
    });

    const exactDispatch = vi.fn(async () => "must not execute");
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        exact.identity,
        fingerprint,
        exactDispatch,
      ),
    ).resolves.toBe(11);
    expect(exactDispatch).not.toHaveBeenCalled();

    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        live.identity,
        fingerprint,
        vi.fn(),
      ),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_OUTCOME_UNVERIFIABLE" });
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        identity(99),
        fingerprint,
        vi.fn(),
      ),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_OUTCOME_EXPIRED" });
  });

  it("rejects changed payloads and malformed legacy identities before dispatch", async () => {
    const storage = createReceiptStorage();
    const operationIdentity = identity(102);
    await executeWithDurableReceipt(
      storage as never,
      "tasks.create",
      operationIdentity,
      fingerprint,
      async () => ({ id: "task-1" }),
    );
    const changed = vi.fn(async () => ({ id: "task-2" }));
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.create",
        operationIdentity,
        "b".repeat(64),
        changed,
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const legacy = vi.fn(async () => ({ id: "legacy" }));
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.create",
        "legacy-key",
        fingerprint,
        legacy,
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", committed: false });
    expect(changed).not.toHaveBeenCalled();
    expect(legacy).not.toHaveBeenCalled();
  });

  it("allows exactly five minutes of future clock skew and rejects any more", async () => {
    const now = new Date("2026-07-14T12:00:00.000Z");
    const nowMs = now.getTime();
    const storage = createReceiptStorage();
    const accepted = vi.fn(async () => "accepted");

    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        identity(nowMs + 5 * 60_000),
        fingerprint,
        accepted,
        { now: () => now },
      ),
    ).resolves.toBe("accepted");

    const rejected = vi.fn(async () => "rejected");
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        identity(nowMs + 5 * 60_000 + 1),
        fingerprint,
        rejected,
        { now: () => now },
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      committed: false,
      retryable: false,
    });
    expect(accepted).toHaveBeenCalledOnce();
    expect(rejected).not.toHaveBeenCalled();
  });

  it("removes definitive failures and leaves retryable identities idle without byte authority", async () => {
    const storage = createReceiptStorage();
    const validationIdentity = identity(103);
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        validationIdentity,
        fingerprint,
        async () => {
          throw new ValidationError("invalid");
        },
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(storage.getOperationReceipt("tasks.update", validationIdentity)).toBeUndefined();

    const retryIdentity = identity(104);
    const retryable = Object.assign(new Error("busy"), {
      code: "IDEMPOTENCY_CAPACITY_EXCEEDED",
      committed: false as const,
      retryable: true as const,
    });
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        retryIdentity,
        fingerprint,
        async () => {
          throw retryable;
        },
      ),
    ).rejects.toBe(retryable);
    expect(storage.getOperationReceipt("tasks.update", retryIdentity)).toMatchObject({
      state: "retryable",
      reservedResultBytes: 0,
    });
    const later = vi.fn(async () => "unrelated");
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        identity(106),
        fingerprint,
        later,
      ),
    ).resolves.toBe("unrelated");
    expect(later).toHaveBeenCalledOnce();

    const retryDispatch = vi.fn(async () => {
      expect(storage.getOperationReceipt("tasks.update", retryIdentity)).toMatchObject({
        state: "pending",
        reservedResultBytes: OPERATION_RECEIPT_MAX_RESULT_BYTES,
      });
      return "retried";
    });
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        retryIdentity,
        fingerprint,
        retryDispatch,
      ),
    ).resolves.toBe("retried");
    expect(retryDispatch).toHaveBeenCalledOnce();
  });

  it("keeps unknown possibly-committed work and never dispatches it again while live", async () => {
    const storage = createReceiptStorage();
    const operationIdentity = identity(105);
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.delete",
        operationIdentity,
        fingerprint,
        async () => {
          throw new Error("connection lost during commit");
        },
      ),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_OUTCOME_UNVERIFIABLE" });
    expect(storage.getOperationReceipt("tasks.delete", operationIdentity)).toMatchObject({
      state: "pending",
      reservedResultBytes: OPERATION_RECEIPT_MAX_RESULT_BYTES,
    });
    const replay = vi.fn(async () => "must not execute");
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.delete",
        operationIdentity,
        fingerprint,
        replay,
      ),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_OUTCOME_UNVERIFIABLE" });
    expect(replay).not.toHaveBeenCalled();
  });

  it("prunes committed generations past a recent sparse pending exception", async () => {
    const now = new Date("2026-07-13T12:00:00.000Z");
    const storage = createReceiptStorage();
    storage.insertOperationReceipt(receipt(1, "pending", now.toISOString()));
    for (let issuedAt = 2; issuedAt <= OPERATION_RECEIPT_MAX_ROWS; issuedAt += 1) {
      storage.insertOperationReceipt(receipt(issuedAt, "committed", now.toISOString()));
    }

    const dispatch = vi.fn(async () => "must not execute");
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        identity(OPERATION_RECEIPT_MAX_ROWS + 1),
        fingerprint,
        dispatch,
        { now: () => now },
      ),
    ).rejects.toMatchObject({
      code: "IDEMPOTENCY_CAPACITY_EXCEEDED",
      committed: false,
      retryable: true,
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(storage.listOperationReceipts()).toEqual([
      expect.objectContaining({ identity: identity(1), state: "pending" }),
    ]);
    expect(storage.getOperationReceiptAuthority().prunedThroughIssuedAt).toBe(
      OPERATION_RECEIPT_MAX_ROWS,
    );
  });

  it("replays a sparse pending exception that commits after the cutoff advances", async () => {
    const now = new Date("2026-07-13T12:00:00.000Z");
    const storage = createReceiptStorage();
    let finish!: (value: { id: string }) => void;
    const active = executeWithDurableReceipt(
      storage as never,
      "tasks.update",
      identity(1),
      fingerprint,
      () => new Promise<{ id: string }>((resolve) => (finish = resolve)),
      { now: () => now },
    );
    await vi.waitFor(() =>
      expect(storage.getOperationReceipt("tasks.update", identity(1))).toMatchObject({
        state: "pending",
      }),
    );
    for (let issuedAt = 2; issuedAt <= OPERATION_RECEIPT_MAX_ROWS; issuedAt += 1) {
      storage.insertOperationReceipt(receipt(issuedAt, "committed", now.toISOString()));
    }
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        identity(OPERATION_RECEIPT_MAX_ROWS + 1),
        fingerprint,
        vi.fn(),
        { now: () => now },
      ),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CAPACITY_EXCEEDED" });
    expect(storage.getOperationReceiptAuthority().prunedThroughIssuedAt).toBe(
      OPERATION_RECEIPT_MAX_ROWS,
    );

    finish({ id: "late-commit" });
    await expect(active).resolves.toEqual({ id: "late-commit" });
    expect(storage.getOperationReceipt("tasks.update", identity(1))).toMatchObject({
      state: "committed",
    });

    const recreated = createReceiptStorage();
    for (const row of storage.listOperationReceipts()) recreated.insertOperationReceipt(row);
    recreated.setOperationReceiptAuthority(storage.getOperationReceiptAuthority());
    const domain = vi.fn();
    await expect(
      executeWithDurableReceipt(
        recreated as never,
        "tasks.update",
        identity(1),
        fingerprint,
        domain,
        { now: () => now },
      ),
    ).resolves.toEqual({ id: "late-commit" });
    expect(domain).not.toHaveBeenCalled();
  });

  it("expires stale sparse exceptions, persists authority, and cannot stall forever", async () => {
    const now = new Date("2026-07-13T12:00:00.000Z");
    const staleAt = new Date(now.getTime() - OPERATION_RECEIPT_MAX_UNRESOLVED_AGE_MS - 1);
    const storage = createReceiptStorage();
    storage.insertOperationReceipt(receipt(600, "pending", staleAt.toISOString()));

    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        identity(601),
        fingerprint,
        async () => "new",
        { now: () => now },
      ),
    ).resolves.toBe("new");
    expect(storage.getOperationReceipt("tasks.update", identity(600))).toBeUndefined();
    expect(storage.getOperationReceiptAuthority().prunedThroughIssuedAt).toBe(600);

    // Recreate an independent runtime from the persisted rows and cutoff.
    const recreated = createReceiptStorage();
    for (const row of storage.listOperationReceipts()) recreated.insertOperationReceipt(row);
    recreated.setOperationReceiptAuthority(storage.getOperationReceiptAuthority());
    const staleDispatch = vi.fn(async () => "must not execute");
    await expect(
      executeWithDurableReceipt(
        recreated as never,
        "tasks.update",
        identity(600),
        fingerprint,
        staleDispatch,
        { now: () => now },
      ),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_OUTCOME_EXPIRED" });
    expect(staleDispatch).not.toHaveBeenCalled();
  });

  it("reserves worst-case bytes before concurrent dispatch and finalizes within reservation", async () => {
    const storage = createReceiptStorage();
    let finishFirst!: (value: { id: string }) => void;
    const firstDispatch = vi.fn(
      () => new Promise<{ id: string }>((resolve) => (finishFirst = resolve)),
    );
    const first = executeWithDurableReceipt(
      storage as never,
      "tasks.update",
      identity(700),
      fingerprint,
      firstDispatch,
    );
    await vi.waitFor(() => expect(firstDispatch).toHaveBeenCalledOnce());
    expect(storage.getOperationReceipt("tasks.update", identity(700))).toMatchObject({
      state: "pending",
      reservedResultBytes: OPERATION_RECEIPT_MAX_RESULT_BYTES,
    });

    const laterDispatch = vi.fn(async () => ({ id: "later" }));
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        identity(701),
        fingerprint,
        laterDispatch,
      ),
    ).rejects.toMatchObject({
      code: "IDEMPOTENCY_CAPACITY_EXCEEDED",
      committed: false,
      retryable: true,
    });
    expect(laterDispatch).not.toHaveBeenCalled();

    finishFirst({ id: "first" });
    await expect(first).resolves.toEqual({ id: "first" });
    expect(storage.getOperationReceipt("tasks.update", identity(700))).toMatchObject({
      state: "committed",
      reservedResultBytes: 0,
    });
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        identity(701),
        fingerprint,
        laterDispatch,
      ),
    ).resolves.toEqual({ id: "later" });
    expect(laterDispatch).toHaveBeenCalledOnce();
  });

  it("retains exact persistence-pending outcomes and makes retry terminal", async () => {
    const storage = createReceiptStorage();
    const committedValue = { id: "committed-task", delta: { changedTasks: [] } };
    const retryPersistence = vi.fn(async () => undefined);
    let error: unknown;
    try {
      await executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        identity(9_000),
        fingerprint,
        async () => {
          throw new PostCommitDurabilityError(
            new Error("durability unavailable"),
            retryPersistence,
            committedValue,
          );
        },
      );
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(PostCommitDurabilityError);
    expect(storage.getOperationReceipt("tasks.update", identity(9_000))).toMatchObject({
      state: "persistence-pending",
      reservedResultBytes: 0,
    });
    await (error as PostCommitDurabilityError).retryDurability?.();
    expect(retryPersistence).toHaveBeenCalledOnce();
    expect(storage.getOperationReceipt("tasks.update", identity(9_000))).toMatchObject({
      state: "committed",
    });
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        identity(9_000),
        fingerprint,
        async () => {
          throw new Error("must not execute");
        },
      ),
    ).resolves.toEqual(committedValue);
  });

  it("leaves receipt authority byte-identical when an unexpected preflight fails", async () => {
    const storage = createReceiptStorage();
    storage.insertOperationReceipt(receipt(9_499, "committed"));
    storage.setOperationReceiptAuthority({
      scope: "task-mutations",
      prunedThroughIssuedAt: 9_000,
      updatedAt: "2026-07-14T09:00:00.000Z",
    });
    const operationIdentity = identity(9_500);
    const dispatch = vi.fn(async () => "must not execute");
    const receiptsBefore = storage.listOperationReceipts();
    const authorityBefore = storage.getOperationReceiptAuthority();

    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        operationIdentity,
        fingerprint,
        dispatch,
        { preflight: () => Promise.reject(new Error("preview unavailable")) },
      ),
    ).rejects.toMatchObject({ code: "INTERNAL_ERROR", committed: false, retryable: false });
    expect(dispatch).not.toHaveBeenCalled();
    expect(storage.listOperationReceipts()).toEqual(receiptsBefore);
    expect(storage.getOperationReceiptAuthority()).toEqual(authorityBefore);

    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        operationIdentity,
        fingerprint,
        async () => "safe retry",
      ),
    ).resolves.toBe("safe retry");
  });

  it("does not mutate an idle retryable receipt when its redispatch preflight rejects", async () => {
    const storage = createReceiptStorage();
    const retryable = receipt(9_550, "retryable", "2026-07-14T09:30:00.000Z");
    storage.insertOperationReceipt(retryable);
    const authorityBefore = storage.getOperationReceiptAuthority();
    const rejected = Object.assign(new ValidationError("retry preview rejected"), {
      committed: false as const,
      retryable: false as const,
    });
    const dispatch = vi.fn();

    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        retryable.identity,
        fingerprint,
        dispatch,
        { preflight: () => Promise.reject(rejected) },
      ),
    ).rejects.toBe(rejected);
    expect(dispatch).not.toHaveBeenCalled();
    expect(storage.getOperationReceipt("tasks.update", retryable.identity)).toEqual(retryable);
    expect(storage.getOperationReceiptAuthority()).toEqual(authorityBefore);
  });

  it("rechecks admission after preflight loses a cross-process race", async () => {
    const storage = createReceiptStorage();
    const operationIdentity = identity(9_600);
    const dispatch = vi.fn(async () => "must not execute");
    const preflight = vi.fn(() => {
      storage.insertOperationReceipt(receipt(9_600, "committed"));
    });

    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        operationIdentity,
        fingerprint,
        dispatch,
        { preflight },
      ),
    ).resolves.toBe(9_600);
    expect(preflight).toHaveBeenCalledOnce();
    expect(dispatch).not.toHaveBeenCalled();

    const replayPreflight = vi.fn();
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        operationIdentity,
        fingerprint,
        dispatch,
        { preflight: replayPreflight },
      ),
    ).resolves.toBe(9_600);
    expect(replayPreflight).not.toHaveBeenCalled();
  });

  it("preserves two near-capacity exact outcomes when a 15,001-change preflight rejects", async () => {
    const storage = createReceiptStorage();
    const payload = "x".repeat(20 * 1024 * 1024);
    for (const issuedAt of [9_700, 9_701]) {
      await executeWithDurableReceipt(
        storage as never,
        "tasks.complete",
        identity(issuedAt),
        fingerprint,
        async () => ({ payload }),
      );
    }
    const receiptsBefore = storage.listOperationReceipts();
    const authorityBefore = storage.getOperationReceiptAuthority();
    const rejected = Object.assign(
      new ValidationError("Completion may change at most 15,000 tasks"),
      {
        committed: false as const,
        retryable: false as const,
        details: { maximum: 15_000, actual: 15_001 },
      },
    );
    const dispatch = vi.fn();

    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.complete",
        identity(9_702),
        fingerprint,
        dispatch,
        { preflight: () => Promise.reject(rejected) },
      ),
    ).rejects.toBe(rejected);
    expect(dispatch).not.toHaveBeenCalled();
    expect(storage.listOperationReceipts()).toEqual(receiptsBefore);
    expect(storage.getOperationReceiptAuthority()).toEqual(authorityBefore);
  }, 30_000);

  it("rejects an oversized exact result in preflight before domain commit", async () => {
    const storage = createReceiptStorage();
    const dispatch = vi.fn(async () => ({ must: "not commit" }));
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.import",
        identity(10_000),
        fingerprint,
        dispatch,
        {
          preflight: () =>
            assertDurableReceiptResultFits({
              payload: "x".repeat(OPERATION_RECEIPT_MAX_RESULT_BYTES + 1),
            }),
        },
      ),
    ).rejects.toMatchObject({
      code: "IDEMPOTENCY_CAPACITY_EXCEEDED",
      committed: false,
      retryable: false,
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(storage.getOperationReceipt("tasks.import", identity(10_000))).toBeUndefined();
  });
});
