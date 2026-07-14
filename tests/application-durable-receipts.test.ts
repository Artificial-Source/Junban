import { describe, expect, it, vi } from "vitest";
import { executeWithDurableReceipt } from "../src/application/durable-receipts.js";
import { PostCommitDurabilityError, ValidationError } from "../src/core/errors.js";
import {
  OPERATION_RECEIPT_MAX_RESULT_BYTES,
  OPERATION_RECEIPT_MAX_ROWS,
} from "../src/storage/operation-receipt-retention.js";
import { createReceiptStorage } from "./helpers/receipt-storage.js";

const fingerprint = "a".repeat(64);

function identity(issuedAt: number): string {
  return `junban-1.${issuedAt.toString(36)}.${String(issuedAt).padStart(21, "0").slice(-21)}`;
}

function committedResult(value: unknown): string {
  return JSON.stringify({ version: 1, hasValue: value !== undefined, value });
}

describe("durable application mutation receipts", () => {
  it("replays the exact serialized result after gateway recreation without dispatch", async () => {
    const storage = createReceiptStorage();
    const operationIdentity = identity(1);
    const receipt = {
      results: [{ id: "task-1", status: "completed" }],
      delta: { changedTasks: [{ id: "task-1", priorStatus: "pending" }] },
    };
    const execute = vi.fn(async () => receipt);

    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.bulkComplete",
        operationIdentity,
        fingerprint,
        execute,
      ),
    ).resolves.toEqual(receipt);
    const replayDispatch = vi.fn(async () => ({ must: "not run" }));
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.bulkComplete",
        operationIdentity,
        fingerprint,
        replayDispatch,
      ),
    ).resolves.toEqual(receipt);

    expect(execute).toHaveBeenCalledOnce();
    expect(replayDispatch).not.toHaveBeenCalled();
  });

  it("rejects changed payloads and malformed legacy identities before dispatch", async () => {
    const storage = createReceiptStorage();
    const operationIdentity = identity(2);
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

  it("removes definitive pre-commit failures but retains retryable identities", async () => {
    const storage = createReceiptStorage();
    const validationIdentity = identity(3);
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

    const retryIdentity = identity(4);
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
    expect(storage.getOperationReceipt("tasks.update", retryIdentity)?.state).toBe("retryable");
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        retryIdentity,
        fingerprint,
        async () => "retried",
      ),
    ).resolves.toBe("retried");
  });

  it("keeps unknown possibly-committed work and never reports or dispatches it as pre-commit", async () => {
    const storage = createReceiptStorage();
    const operationIdentity = identity(5);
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
    expect(storage.getOperationReceipt("tasks.delete", operationIdentity)?.state).toBe("pending");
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

  it("fails admission before execution when only non-evictable authority fills capacity", async () => {
    const storage = createReceiptStorage();
    for (let issuedAt = 1; issuedAt <= OPERATION_RECEIPT_MAX_ROWS; issuedAt += 1) {
      const unresolved = issuedAt === 1;
      const resultJson = unresolved ? null : committedResult(issuedAt);
      storage.insertOperationReceipt({
        operation: "tasks.update",
        identity: identity(issuedAt),
        identityVersion: 1,
        issuedAt,
        fingerprint,
        state: unresolved ? "pending" : "committed",
        resultJson,
        resultBytes: resultJson ? new TextEncoder().encode(resultJson).byteLength : 0,
        createdAt: new Date(issuedAt).toISOString(),
        updatedAt: new Date(issuedAt).toISOString(),
      });
    }
    const dispatch = vi.fn(async () => "must not execute");
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        identity(OPERATION_RECEIPT_MAX_ROWS + 1),
        fingerprint,
        dispatch,
      ),
    ).rejects.toMatchObject({
      code: "IDEMPOTENCY_CAPACITY_EXCEEDED",
      committed: false,
      retryable: true,
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(storage.listOperationReceipts()).toHaveLength(OPERATION_RECEIPT_MAX_ROWS);
    expect(storage.getOperationReceiptAuthority().prunedThroughIssuedAt).toBe(0);
  });

  it("advances pruning authority and fails closed for an evicted old identity", async () => {
    const storage = createReceiptStorage();
    for (let issuedAt = 1; issuedAt <= OPERATION_RECEIPT_MAX_ROWS; issuedAt += 1) {
      const resultJson = committedResult(issuedAt);
      storage.insertOperationReceipt({
        operation: "tasks.update",
        identity: identity(issuedAt),
        identityVersion: 1,
        issuedAt,
        fingerprint,
        state: "committed",
        resultJson,
        resultBytes: new TextEncoder().encode(resultJson).byteLength,
        createdAt: new Date(issuedAt).toISOString(),
        updatedAt: new Date(issuedAt).toISOString(),
      });
    }
    await executeWithDurableReceipt(
      storage as never,
      "tasks.update",
      identity(OPERATION_RECEIPT_MAX_ROWS + 1),
      fingerprint,
      async () => "new",
    );
    expect(storage.getOperationReceiptAuthority().prunedThroughIssuedAt).toBeGreaterThanOrEqual(1);
    const oldDispatch = vi.fn(async () => "must not execute");
    await expect(
      executeWithDurableReceipt(
        storage as never,
        "tasks.update",
        identity(1),
        fingerprint,
        oldDispatch,
      ),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_OUTCOME_EXPIRED" });
    expect(oldDispatch).not.toHaveBeenCalled();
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

  it("reports an unretainable committed result as persistence-pending with its value", async () => {
    const storage = createReceiptStorage();
    const value = { payload: "x".repeat(OPERATION_RECEIPT_MAX_RESULT_BYTES + 1) };
    let error: unknown;
    try {
      await executeWithDurableReceipt(
        storage as never,
        "tasks.import",
        identity(10_000),
        fingerprint,
        async () => value,
      );
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(PostCommitDurabilityError);
    expect(error).toMatchObject({ committed: true, retryable: true, committedValue: value });
    expect(storage.getOperationReceipt("tasks.import", identity(10_000))?.state).toBe("pending");
  });
});
