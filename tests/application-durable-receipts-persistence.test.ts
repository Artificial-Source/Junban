import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { executeWithDurableReceipt } from "../src/application/durable-receipts.js";
import { ApplicationOperationError } from "../src/application/operations.js";
import { TaskService } from "../src/core/tasks.js";
import { TagService } from "../src/core/tags.js";
import { MarkdownBackend } from "../src/storage/markdown-backend.js";
import { OPERATION_RECEIPT_MAX_RESULT_BYTES } from "../src/storage/operation-receipt-retention.js";
import { generateOperationIdentity } from "../src/utils/ids.js";

const roots: string[] = [];
const fingerprint = "a".repeat(64);

function createBackend(root: string): MarkdownBackend {
  const backend = new MarkdownBackend(root);
  backend.initialize();
  return backend;
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("persisted durable receipt authority", () => {
  it("dispatches and replays a true task deletion at the user-file ceiling", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "junban-durable-capacity-delete-"));
    roots.push(root);
    const identity = generateOperationIdentity();
    const seed = createBackend(root);
    const seedTasks = new TaskService(seed, new TagService(seed));
    const task = await seedTasks.create({ title: "Delete at capacity" });
    const first = new MarkdownBackend(root, true, { recognizedFileCeilingForTests: 1 });
    first.initialize();
    const tasks = new TaskService(first, new TagService(first));
    expect(first.getCapacityInfo().recognizedFiles).toBe(1);
    expect(fs.existsSync(path.join(root, "_operation_receipts.json"))).toBe(false);

    const result = await executeWithDurableReceipt(
      first,
      "tasks.delete",
      identity,
      fingerprint,
      () => tasks.delete(task.id),
    );

    expect(result.tasks.map((deleted) => deleted.id)).toEqual([task.id]);
    expect(first.getTask(task.id)).toEqual([]);
    expect(first.getCapacityInfo().recognizedFiles).toBe(0);
    expect(fs.existsSync(path.join(root, "_operation_receipts.json"))).toBe(true);

    const recreated = new MarkdownBackend(root, true, { recognizedFileCeilingForTests: 1 });
    recreated.initialize();
    const replayDispatch = vi.fn();
    await expect(
      executeWithDurableReceipt(recreated, "tasks.delete", identity, fingerprint, replayDispatch),
    ).resolves.toEqual(result);
    expect(replayDispatch).not.toHaveBeenCalled();
    expect(recreated.getCapacityInfo().recognizedFiles).toBe(0);
  }, 15_000);

  it("replays completed receipts after backend recreation without process-local authority", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "junban-durable-replay-"));
    roots.push(root);
    const identity = generateOperationIdentity();
    const first = createBackend(root);
    await expect(
      executeWithDurableReceipt(first, "tasks.update", identity, fingerprint, async () => ({
        id: "task-1",
        title: "Committed",
      })),
    ).resolves.toEqual({ id: "task-1", title: "Committed" });

    const recreated = createBackend(root);
    const domain = vi.fn();
    await expect(
      executeWithDurableReceipt(recreated, "tasks.update", identity, fingerprint, domain),
    ).resolves.toEqual({ id: "task-1", title: "Committed" });
    expect(domain).not.toHaveBeenCalled();
  }, 15_000);

  it("recreates an idle retryable claim without retaining byte capacity", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "junban-durable-retry-"));
    roots.push(root);
    const identity = generateOperationIdentity();
    const first = createBackend(root);
    await expect(
      executeWithDurableReceipt(first, "tasks.update", identity, fingerprint, async () => {
        throw new ApplicationOperationError("INTERNAL_ERROR", "temporary", undefined, {
          committed: false,
          retryable: true,
        });
      }),
    ).rejects.toMatchObject({ committed: false, retryable: true });
    expect(first.getOperationReceipt("tasks.update", identity)).toMatchObject({
      state: "retryable",
      reservedResultBytes: 0,
    });

    const recreated = createBackend(root);
    const retry = vi.fn(async () => ({ id: "retried" }));
    await expect(
      executeWithDurableReceipt(recreated, "tasks.update", identity, fingerprint, retry),
    ).resolves.toEqual({ id: "retried" });
    expect(retry).toHaveBeenCalledOnce();
  }, 15_000);

  it("finalizes and recreates escape-heavy multi-receipt results within physical admission", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "junban-durable-escaped-results-"));
    roots.push(root);
    const first = createBackend(root);
    const smallIdentity = generateOperationIdentity();
    const largeIdentity = generateOperationIdentity();
    const smallPayload = '"'.repeat(2 * 1024 * 1024);
    const largePayload = '"'.repeat(Math.floor((OPERATION_RECEIPT_MAX_RESULT_BYTES - 128) / 2));

    const small = await executeWithDurableReceipt(
      first,
      "tasks.update",
      smallIdentity,
      fingerprint,
      async () => ({ payload: smallPayload }),
    );
    expect(small.payload).toHaveLength(smallPayload.length);

    const large = await executeWithDurableReceipt(
      first,
      "tasks.update",
      largeIdentity,
      fingerprint,
      async () => ({ payload: largePayload }),
    );
    expect(large.payload).toHaveLength(largePayload.length);
    expect(first.getOperationReceipt("tasks.update", largeIdentity)?.resultBytes).toBeGreaterThan(
      OPERATION_RECEIPT_MAX_RESULT_BYTES - 256,
    );
    expect(fs.statSync(path.join(root, "_operation_receipts.json")).size).toBeGreaterThan(
      64 * 1024 * 1024,
    );

    const recreated = createBackend(root);
    const smallReplay = vi.fn();
    const largeReplay = vi.fn();
    const replayedSmall = await executeWithDurableReceipt(
      recreated,
      "tasks.update",
      smallIdentity,
      fingerprint,
      smallReplay,
    );
    const replayedLarge = await executeWithDurableReceipt(
      recreated,
      "tasks.update",
      largeIdentity,
      fingerprint,
      largeReplay,
    );
    expect(replayedSmall.payload).toBe(smallPayload);
    expect(replayedLarge.payload).toBe(largePayload);
    expect(smallReplay).not.toHaveBeenCalled();
    expect(largeReplay).not.toHaveBeenCalled();
  }, 60_000);

  it("replays an active sparse claim that finalizes behind the persisted cutoff", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "junban-durable-sparse-finalize-"));
    roots.push(root);
    const identity = "junban-1.1.123456789012345678901";
    const current = new Date("2026-07-13T12:00:00.000Z");
    const first = createBackend(root);
    let finish!: (value: { id: string }) => void;
    const domain = vi.fn(() => new Promise<{ id: string }>((resolve) => (finish = resolve)));
    const execution = executeWithDurableReceipt(
      first,
      "tasks.update",
      identity,
      fingerprint,
      domain,
      { now: () => current },
    );
    await vi.waitFor(() => expect(domain).toHaveBeenCalledOnce());
    first.setOperationReceiptAuthority({
      scope: "task-mutations",
      prunedThroughIssuedAt: 2,
      updatedAt: current.toISOString(),
    });
    finish({ id: "committed-behind-cutoff" });
    await expect(execution).resolves.toEqual({ id: "committed-behind-cutoff" });

    const recreated = createBackend(root);
    const replay = vi.fn();
    await expect(
      executeWithDurableReceipt(recreated, "tasks.update", identity, fingerprint, replay, {
        now: () => current,
      }),
    ).resolves.toEqual({ id: "committed-behind-cutoff" });
    expect(replay).not.toHaveBeenCalled();
  }, 15_000);

  it("persists a sparse live pending exception ahead of the cutoff, then expires it by age", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "junban-durable-sparse-"));
    roots.push(root);
    const identity = "junban-1.1.123456789012345678901";
    const current = new Date("2026-07-13T12:00:00.000Z");
    const first = createBackend(root);
    first.insertOperationReceipt({
      operation: "tasks.update",
      identity,
      identityVersion: 1,
      issuedAt: 1,
      fingerprint,
      state: "pending",
      resultJson: null,
      resultBytes: 0,
      reservedResultBytes: OPERATION_RECEIPT_MAX_RESULT_BYTES,
      createdAt: current.toISOString(),
      updatedAt: current.toISOString(),
    });
    first.setOperationReceiptAuthority({
      scope: "task-mutations",
      prunedThroughIssuedAt: 2,
      updatedAt: current.toISOString(),
    });

    const recreated = createBackend(root);
    await expect(
      executeWithDurableReceipt(recreated, "tasks.update", identity, fingerprint, vi.fn(), {
        now: () => current,
      }),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_OUTCOME_UNVERIFIABLE" });
    await expect(
      executeWithDurableReceipt(
        recreated,
        "tasks.update",
        "junban-1.2.123456789012345678902",
        fingerprint,
        vi.fn(),
        { now: () => current },
      ),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_OUTCOME_EXPIRED" });

    recreated.updateOperationReceipt("tasks.update", identity, {
      updatedAt: "2026-07-01T00:00:00.000Z",
    });
    await expect(
      executeWithDurableReceipt(recreated, "tasks.update", identity, fingerprint, vi.fn(), {
        now: () => current,
      }),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_OUTCOME_EXPIRED" });

    const afterExpiry = createBackend(root);
    expect(afterExpiry.getOperationReceipt("tasks.update", identity)).toBeUndefined();
    expect(afterExpiry.getOperationReceiptAuthority().prunedThroughIssuedAt).toBe(2);
  }, 15_000);
});
