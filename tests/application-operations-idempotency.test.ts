import { describe, expect, it, vi } from "vitest";
import {
  ApplicationOperationError,
  createApplicationMutationReplayGateway,
  createApplicationOperations,
} from "../src/application/operations.js";
import { generateOperationIdentity, parseOperationIdentity } from "../src/utils/ids.js";
import { PostCommitDurabilityError } from "../src/core/errors.js";
import { executeWithDurableReceipt } from "../src/application/durable-receipts.js";
import { createReceiptStorage } from "./helpers/receipt-storage.js";

function request(identity: string, fingerprint: string, execute: () => Promise<string>) {
  return { identity, operation: "tasks.update", fingerprint, execute } as const;
}

describe("application mutation replay retention", () => {
  it("replays exact retained outcomes and rejects a changed payload", async () => {
    const gateway = createApplicationMutationReplayGateway(4);
    const execute = vi.fn(async () => "applied");

    await expect(gateway.execute(request("action", "payload-a", execute))).resolves.toMatchObject({
      state: "committed",
      value: "applied",
    });
    await expect(gateway.execute(request("action", "payload-a", execute))).resolves.toMatchObject({
      state: "committed",
      value: "applied",
    });
    await expect(gateway.execute(request("action", "payload-b", execute))).resolves.toMatchObject({
      state: "pre-commit-failure",
      error: expect.objectContaining({ code: "CONFLICT" }),
    });
    expect(execute).toHaveBeenCalledOnce();
  });

  it("fails closed when an acknowledged outcome leaves bounded retention", async () => {
    const gateway = createApplicationMutationReplayGateway(1);
    await gateway.execute(
      request(
        "first",
        "one",
        vi.fn(async () => "first"),
      ),
    );
    await gateway.execute(
      request(
        "second",
        "two",
        vi.fn(async () => "second"),
      ),
    );
    const expiredProbe = vi.fn(async () => "must not execute");

    const expired = await gateway.execute(request("first", "one", expiredProbe));
    expect(expired).toMatchObject({
      state: "pre-commit-failure",
      error: expect.objectContaining({ code: "IDEMPOTENCY_OUTCOME_EXPIRED" }),
    });
    expect((expired as { error: { committed?: false } }).error.committed).toBeUndefined();
    expect(expiredProbe).not.toHaveBeenCalled();
  });

  it("never relabels an expired possibly-committed identity as committed false", async () => {
    const operations = createApplicationOperations({} as never, {
      mutationGateway: {
        execute: async (mutation) => ({
          state: "pre-commit-failure",
          identity: mutation.identity,
          error: new ApplicationOperationError("IDEMPOTENCY_OUTCOME_EXPIRED", "outcome expired"),
          retryable: false,
        }),
      },
    });

    let error: unknown;
    try {
      await operations.tasks.create(
        { title: "Never dispatched" },
        { idempotencyKey: generateOperationIdentity() },
      );
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({ code: "IDEMPOTENCY_OUTCOME_EXPIRED" });
    expect((error as { committed?: false }).committed).toBeUndefined();
  });

  it("returns an explicit capacity outcome rather than evicting in-flight work", async () => {
    let resolveFirst!: (value: string) => void;
    const gateway = createApplicationMutationReplayGateway(1);
    const first = gateway.execute(
      request("first", "one", () => new Promise((resolve) => (resolveFirst = resolve))),
    );
    await vi.waitFor(() => expect(resolveFirst).toBeTypeOf("function"));
    const blocked = vi.fn(async () => "blocked");

    await expect(gateway.execute(request("second", "two", blocked))).resolves.toMatchObject({
      state: "pre-commit-failure",
      error: expect.objectContaining({ code: "IDEMPOTENCY_CAPACITY_EXCEEDED" }),
    });
    expect(blocked).not.toHaveBeenCalled();
    resolveFirst("first");
    await expect(first).resolves.toMatchObject({ state: "committed", value: "first" });
  });

  it("never lets process-local completed replay hide durable receipt expiry", async () => {
    const gateway = createApplicationMutationReplayGateway(4);
    const storage = createReceiptStorage();
    const identity = generateOperationIdentity();
    const issuedAt = parseOperationIdentity(identity)!.issuedAt;
    const fingerprint = "a".repeat(64);
    const domain = vi.fn(async () => "applied");
    const durableRequest = () => ({
      identity,
      operation: "tasks.update",
      fingerprint,
      durableAuthority: true,
      execute: () =>
        executeWithDurableReceipt(storage as never, "tasks.update", identity, fingerprint, domain),
    });

    await expect(gateway.execute(durableRequest())).resolves.toMatchObject({
      state: "committed",
      value: "applied",
    });
    storage.deleteOperationReceipt("tasks.update", identity);
    storage.setOperationReceiptAuthority({
      scope: "task-mutations",
      prunedThroughIssuedAt: issuedAt,
      updatedAt: new Date().toISOString(),
    });

    await expect(gateway.execute(durableRequest())).resolves.toMatchObject({
      state: "pre-commit-failure",
      error: expect.objectContaining({ code: "IDEMPOTENCY_OUTCOME_EXPIRED" }),
    });
    expect(domain).toHaveBeenCalledOnce();
  });

  it("bounds active durable persistence retries without replacing durable authority", async () => {
    const gateway = createApplicationMutationReplayGateway(1);
    const firstRetry = vi.fn(async () => undefined);
    let firstCall = 0;
    const first = {
      ...request("first", "one", async () => {
        firstCall += 1;
        throw new PostCommitDurabilityError(
          new Error("first disk unavailable"),
          firstCall === 1 ? firstRetry : undefined,
          "first-applied",
        );
      }),
      durableAuthority: true,
    };
    const second = {
      ...request("second", "two", async () => {
        throw new PostCommitDurabilityError(
          new Error("second disk unavailable"),
          async () => undefined,
          "second-applied",
        );
      }),
      durableAuthority: true,
    };

    await expect(gateway.execute(first)).resolves.toMatchObject({
      state: "committed-persistence-pending",
      value: "first-applied",
    });
    await expect(gateway.execute(second)).resolves.toMatchObject({
      state: "committed-persistence-pending",
      value: "second-applied",
    });
    await expect(gateway.execute(first)).resolves.toMatchObject({
      state: "committed-persistence-pending",
      value: "first-applied",
    });
    expect(firstRetry).not.toHaveBeenCalled();
  });

  it("retries only retained persistence after a committed response failed durability", async () => {
    const gateway = createApplicationMutationReplayGateway(1);
    const retryPersistence = vi.fn(async () => undefined);
    const execute = vi.fn(async () => {
      throw new PostCommitDurabilityError(
        new Error("disk unavailable"),
        retryPersistence,
        "applied",
      );
    });

    await expect(gateway.execute(request("action", "payload", execute))).resolves.toMatchObject({
      state: "committed-persistence-pending",
      value: "applied",
    });
    await expect(gateway.execute(request("action", "payload", execute))).resolves.toMatchObject({
      state: "committed",
      value: "applied",
    });
    expect(execute).toHaveBeenCalledOnce();
    expect(retryPersistence).toHaveBeenCalledOnce();
  });

  it("does not retain a definitively pre-commit failure", async () => {
    const gateway = createApplicationMutationReplayGateway(1);
    const execute = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("validation raced"))
      .mockResolvedValueOnce("retried");

    await expect(gateway.execute(request("action", "payload", execute))).resolves.toMatchObject({
      state: "pre-commit-failure",
    });
    await expect(gateway.execute(request("action", "payload", execute))).resolves.toMatchObject({
      state: "committed",
      value: "retried",
    });
    expect(execute).toHaveBeenCalledTimes(2);
  });
});
