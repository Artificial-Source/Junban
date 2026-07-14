import { describe, expect, it, vi } from "vitest";
import { TaskMutationIdentity } from "../../src/ui/task-mutations.js";

describe("TaskMutationIdentity", () => {
  it("reuses ambiguous retries and rotates after success for add and remove", async () => {
    for (const operation of ["add", "remove"] as const) {
      const identity = new TaskMutationIdentity();
      const execute = vi
        .fn()
        .mockRejectedValueOnce(new Error(`${operation} response lost`))
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(undefined);

      await expect(identity.run(execute)).rejects.toThrow("response lost");
      await identity.run(execute);
      await identity.run(execute);

      expect(execute.mock.calls[1][0].idempotencyKey).toBe(execute.mock.calls[0][0].idempotencyKey);
      expect(execute.mock.calls[2][0].idempotencyKey).not.toBe(
        execute.mock.calls[0][0].idempotencyKey,
      );
    }
  });

  it("does not carry an ambiguous identity across remount/controller recreation", async () => {
    const mounted = new TaskMutationIdentity();
    const first = vi.fn().mockRejectedValue(new Error("response lost"));
    await expect(mounted.run(first)).rejects.toThrow("response lost");

    const remounted = new TaskMutationIdentity();
    const second = vi.fn().mockResolvedValue(undefined);
    await remounted.run(second);

    expect(second.mock.calls[0][0].idempotencyKey).not.toBe(first.mock.calls[0][0].idempotencyKey);
  });
});
