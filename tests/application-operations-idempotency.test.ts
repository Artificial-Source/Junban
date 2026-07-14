import { describe, expect, it, vi } from "vitest";
import { createApplicationMutationReplayGateway } from "../src/application/operations.js";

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

    await expect(gateway.execute(request("first", "one", expiredProbe))).resolves.toMatchObject({
      state: "pre-commit-failure",
      error: expect.objectContaining({ code: "IDEMPOTENCY_OUTCOME_EXPIRED" }),
    });
    expect(expiredProbe).not.toHaveBeenCalled();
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
