import { describe, expect, it, vi } from "vitest";
import {
  ApplicationOperationError,
  createApplicationMutationReplayGateway,
  createApplicationOperations,
} from "../src/application/operations.js";
import { generateOperationIdentity } from "../src/utils/ids.js";
import { PostCommitDurabilityError } from "../src/core/errors.js";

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
