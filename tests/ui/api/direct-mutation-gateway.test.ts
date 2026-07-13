import { describe, expect, it, vi } from "vitest";
import {
  applicationMutationFingerprint,
  type ApplicationMutationOutcome,
  type ApplicationMutationRequest,
} from "../../../src/application/operations.js";
import { createDirectMutationGateway } from "../../../src/ui/api/direct-services.js";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function mutationRequest(
  identity: string,
  execute: ApplicationMutationRequest<string>["execute"],
  identityRetained = true,
  fingerprint = identity,
): ApplicationMutationRequest<string> {
  return {
    identity,
    operation: "tasks.create",
    fingerprint,
    execute,
    identityRetained,
  } as ApplicationMutationRequest<string>;
}

async function expectCommitted(
  outcome: Promise<ApplicationMutationOutcome<string>>,
  value: string,
): Promise<void> {
  await expect(outcome).resolves.toEqual({ state: "committed", identity: value, value });
}

describe("direct mutation gateway retention", () => {
  it("hashes stable canonical payloads without retaining their contents", async () => {
    const first = await applicationMutationFingerprint({
      title: "private task title",
      nested: { z: true, a: undefined },
    });
    const reordered = await applicationMutationFingerprint({
      nested: { a: undefined, z: true },
      title: "private task title",
    });

    expect(first).toBe(reordered);
    expect(first).toMatch(/^[a-f\d]{64}$/);
    expect(first).not.toContain("private task title");
  });

  it("rejects changed payloads before joining or replaying one identity", async () => {
    const operationGate = deferred<void>();
    const flush = vi.fn(async () => undefined);
    const gateway = createDirectMutationGateway(flush, 4);
    const original = vi.fn(async () => {
      await operationGate.promise;
      return "original";
    });
    const changed = vi.fn(async () => "changed");

    const first = gateway.execute(mutationRequest("same-id", original, true, "payload-a"));
    await vi.waitFor(() => expect(original).toHaveBeenCalledOnce());
    await expect(
      gateway.execute(mutationRequest("same-id", changed, true, "payload-b")),
    ).resolves.toMatchObject({
      state: "pre-commit-failure",
      error: expect.objectContaining({ code: "CONFLICT" }),
    });

    operationGate.resolve();
    await expect(first).resolves.toEqual({
      state: "committed",
      identity: "same-id",
      value: "original",
    });
    await expect(
      gateway.execute(mutationRequest("same-id", changed, true, "payload-b")),
    ).resolves.toMatchObject({
      state: "pre-commit-failure",
      error: expect.objectContaining({ code: "CONFLICT" }),
    });
    await expect(
      gateway.execute(mutationRequest("same-id", changed, true, "payload-a")),
    ).resolves.toEqual({ state: "committed", identity: "same-id", value: "original" });
    expect(original).toHaveBeenCalledOnce();
    expect(changed).not.toHaveBeenCalled();
    expect(flush).toHaveBeenCalledOnce();
  });

  it("acknowledges older failed revisions after a successful whole-image flush", async () => {
    let persistenceAvailable = false;
    const flush = vi.fn(async () => {
      if (!persistenceAvailable) throw new Error("disk unavailable");
    });
    const gateway = createDirectMutationGateway(flush, 8);
    const operations = Array.from({ length: 6 }, () => vi.fn<() => Promise<string>>());

    for (const [index, operation] of operations.entries()) {
      operation.mockResolvedValue(`mutation-${index}`);
      await expect(
        gateway.execute(mutationRequest(`mutation-${index}`, operation)),
      ).resolves.toMatchObject({
        state: "committed-persistence-pending",
        identity: `mutation-${index}`,
        value: `mutation-${index}`,
      });
    }

    persistenceAvailable = true;
    const newestOperation = vi.fn(async () => "mutation-6");
    await expectCommitted(
      gateway.execute(mutationRequest("mutation-6", newestOperation)),
      "mutation-6",
    );

    const flushesAfterAcknowledgement = flush.mock.calls.length;
    const duplicate = vi.fn(async () => "duplicate");
    await expectCommitted(gateway.execute(mutationRequest("mutation-5", duplicate)), "mutation-5");
    expect(flush).toHaveBeenCalledTimes(flushesAfterAcknowledgement);
    expect(duplicate).not.toHaveBeenCalled();
  });

  it("bounds pending retention without evicting a committed outcome", async () => {
    let persistenceAvailable = false;
    const flush = vi.fn(async () => {
      if (!persistenceAvailable) throw new Error("disk unavailable");
    });
    const gateway = createDirectMutationGateway(flush, 2);
    const first = vi.fn(async () => "first");
    const second = vi.fn(async () => "second");
    const blocked = vi.fn(async () => "blocked");

    await expect(gateway.execute(mutationRequest("first", first))).resolves.toMatchObject({
      state: "committed-persistence-pending",
    });
    await expect(gateway.execute(mutationRequest("second", second))).resolves.toMatchObject({
      state: "committed-persistence-pending",
    });
    await expect(gateway.execute(mutationRequest("blocked", blocked))).resolves.toMatchObject({
      state: "pre-commit-failure",
      error: expect.objectContaining({ message: "disk unavailable" }),
    });
    expect(blocked).not.toHaveBeenCalled();

    persistenceAvailable = true;
    await expect(gateway.execute(mutationRequest("blocked", blocked))).resolves.toMatchObject({
      state: "pre-commit-failure",
      error: expect.objectContaining({ message: expect.stringContaining("retry cache is busy") }),
    });
    expect(blocked).not.toHaveBeenCalled();

    const duplicateFirst = vi.fn(async () => "duplicate-first");
    await expectCommitted(gateway.execute(mutationRequest("first", duplicateFirst)), "first");
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
    expect(duplicateFirst).not.toHaveBeenCalled();

    await expectCommitted(gateway.execute(mutationRequest("blocked", blocked)), "blocked");
    expect(blocked).toHaveBeenCalledOnce();
  });

  it("recovers after generated-identity attempts exceed the limit during an outage", async () => {
    let persistenceAvailable = false;
    const flush = vi.fn(async () => {
      if (!persistenceAvailable) throw new Error("disk unavailable");
    });
    const gateway = createDirectMutationGateway(flush, 3);
    const operations = Array.from({ length: 10 }, (_, index) =>
      vi.fn(async () => `generated-${index}`),
    );
    const events = vi.fn();

    for (let index = 0; index < 3; index += 1) {
      await expect(
        gateway.execute(
          mutationRequest(
            `generated-${index}`,
            async () => {
              events(index);
              return operations[index]();
            },
            false,
          ),
        ),
      ).resolves.toMatchObject({ state: "committed-persistence-pending" });
    }

    for (let index = 3; index < operations.length; index += 1) {
      await expect(
        gateway.execute(
          mutationRequest(
            `generated-${index}`,
            async () => {
              events(index);
              return operations[index]();
            },
            false,
          ),
        ),
      ).resolves.toMatchObject({ state: "pre-commit-failure" });
      expect(operations[index]).not.toHaveBeenCalled();
    }

    persistenceAvailable = true;
    for (let index = 3; index < operations.length; index += 1) {
      await expectCommitted(
        gateway.execute(
          mutationRequest(
            `generated-${index}`,
            async () => {
              events(index);
              return operations[index]();
            },
            false,
          ),
        ),
        `generated-${index}`,
      );
    }

    for (const operation of operations) expect(operation).toHaveBeenCalledOnce();
    expect(events).toHaveBeenCalledTimes(operations.length);
    expect(new Set(events.mock.calls.map(([index]) => index)).size).toBe(operations.length);
  });

  it("keeps thousands of interleaved fail, success, and retry outcomes duplicate-free", async () => {
    let persistenceAvailable = false;
    const flush = vi.fn(async () => {
      if (!persistenceAvailable) throw new Error("intermittent disk failure");
    });
    const gateway = createDirectMutationGateway(flush, 32);
    const operation = vi.fn(async (value: string) => value);
    const event = vi.fn();
    const duplicate = vi.fn(async () => "duplicate");
    const cycles = 1_000;

    for (let index = 0; index < cycles; index += 1) {
      const failedIdentity = `failed-${index}`;
      persistenceAvailable = false;
      await expect(
        gateway.execute(
          mutationRequest(failedIdentity, async () => {
            event(failedIdentity);
            return operation(failedIdentity);
          }),
        ),
      ).resolves.toMatchObject({
        state: "committed-persistence-pending",
        identity: failedIdentity,
        value: failedIdentity,
      });

      const successfulIdentity = `successful-${index}`;
      persistenceAvailable = true;
      await expectCommitted(
        gateway.execute(
          mutationRequest(successfulIdentity, async () => {
            event(successfulIdentity);
            return operation(successfulIdentity);
          }),
        ),
        successfulIdentity,
      );

      const flushesAfterAcknowledgement = flush.mock.calls.length;
      await expectCommitted(
        gateway.execute(mutationRequest(failedIdentity, duplicate)),
        failedIdentity,
      );
      expect(flush).toHaveBeenCalledTimes(flushesAfterAcknowledgement);
    }

    expect(operation).toHaveBeenCalledTimes(cycles * 2);
    expect(event).toHaveBeenCalledTimes(cycles * 2);
    expect(duplicate).not.toHaveBeenCalled();
    expect(flush).toHaveBeenCalledTimes(cycles * 2);
  });

  it("uses deterministic LRU eviction only for acknowledged inactive outcomes", async () => {
    const flush = vi.fn(async () => undefined);
    const gateway = createDirectMutationGateway(flush, 3);
    const original = new Map<string, ReturnType<typeof vi.fn>>();

    for (const identity of ["a", "b", "c"]) {
      const operation = vi.fn(async () => identity);
      original.set(identity, operation);
      await expectCommitted(gateway.execute(mutationRequest(identity, operation)), identity);
    }

    const replayA = vi.fn(async () => "duplicate-a");
    await expectCommitted(gateway.execute(mutationRequest("a", replayA)), "a");
    expect(replayA).not.toHaveBeenCalled();

    const operationD = vi.fn(async () => "d");
    await expectCommitted(gateway.execute(mutationRequest("d", operationD)), "d");

    for (const identity of ["c", "a", "d"]) {
      const duplicate = vi.fn(async () => `duplicate-${identity}`);
      await expectCommitted(gateway.execute(mutationRequest(identity, duplicate)), identity);
      expect(duplicate).not.toHaveBeenCalled();
    }

    const evictedProbe = vi.fn(async () => {
      throw new Error("b was evicted");
    });
    await expect(gateway.execute(mutationRequest("b", evictedProbe))).resolves.toMatchObject({
      state: "pre-commit-failure",
      error: expect.objectContaining({ message: "b was evicted" }),
    });
    expect(evictedProbe).toHaveBeenCalledOnce();
    for (const operation of original.values()) expect(operation).toHaveBeenCalledOnce();
  });

  it("joins concurrent retries and does not evict their retained outcome", async () => {
    const retryFlush = deferred<void>();
    let flushAttempt = 0;
    const flush = vi.fn(async () => {
      flushAttempt += 1;
      if (flushAttempt === 1) throw new Error("initial persistence failure");
      if (flushAttempt === 2) await retryFlush.promise;
    });
    const gateway = createDirectMutationGateway(flush, 1);
    const alphaOperation = vi.fn(async () => "alpha");

    await expect(gateway.execute(mutationRequest("alpha", alphaOperation))).resolves.toMatchObject({
      state: "committed-persistence-pending",
    });

    const duplicateAlpha = vi.fn(async () => "duplicate-alpha");
    const firstRetry = gateway.execute(mutationRequest("alpha", duplicateAlpha));
    const joinedRetry = gateway.execute(mutationRequest("alpha", duplicateAlpha));
    await vi.waitFor(() => expect(flush).toHaveBeenCalledTimes(2));

    const betaOperation = vi.fn(async () => "beta");
    await expect(gateway.execute(mutationRequest("beta", betaOperation))).resolves.toMatchObject({
      state: "pre-commit-failure",
      error: expect.objectContaining({ message: expect.stringContaining("retry cache is busy") }),
    });
    expect(betaOperation).not.toHaveBeenCalled();

    retryFlush.resolve();
    await expectCommitted(firstRetry, "alpha");
    await expectCommitted(joinedRetry, "alpha");

    const replayAlpha = vi.fn(async () => "duplicate-alpha");
    await expectCommitted(gateway.execute(mutationRequest("alpha", replayAlpha)), "alpha");
    await expectCommitted(gateway.execute(mutationRequest("beta", betaOperation)), "beta");
    expect(alphaOperation).toHaveBeenCalledOnce();
    expect(duplicateAlpha).not.toHaveBeenCalled();
    expect(replayAlpha).not.toHaveBeenCalled();
    expect(betaOperation).toHaveBeenCalledOnce();
    expect(flush).toHaveBeenCalledTimes(4);
  });
});
