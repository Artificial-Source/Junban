import { describe, expect, it, vi } from "vitest";
import { PostCommitDurabilityError } from "../../../src/core/errors.js";
import {
  createDirectApplicationOperations,
  executeDirectMutation,
  executeDirectOperationMutation,
  type DirectDurabilityFailureDetail,
} from "../../../src/ui/api/direct-services.js";

describe("direct mutation durability feedback", () => {
  it("generates and retains one identity for a public direct mutation retry", async () => {
    const bootstrapModule = await import("../../../src/bootstrap-web.js");
    const bootstrapSpy = vi.spyOn(bootstrapModule, "bootstrapWeb").mockResolvedValue({
      flush: vi.fn().mockResolvedValue(undefined),
    } as never);
    const operation = vi
      .fn()
      .mockRejectedValueOnce(new PostCommitDurabilityError(new Error("disk full")))
      .mockResolvedValueOnce("retained");
    let detail: DirectDurabilityFailureDetail | undefined;
    const listener = (event: Event) => {
      detail = (event as CustomEvent<DirectDurabilityFailureDetail>).detail;
    };
    window.addEventListener("junban:lifecycle-error", listener);

    try {
      await expect(executeDirectOperationMutation(operation)).rejects.toBeInstanceOf(
        PostCommitDurabilityError,
      );
      await expect(detail?.retry()).resolves.toBeUndefined();
      expect(operation).toHaveBeenCalledTimes(2);
      const firstMutation = operation.mock.calls[0][1];
      const retriedMutation = operation.mock.calls[1][1];
      expect(firstMutation.idempotencyKey).toEqual(expect.any(String));
      expect(retriedMutation).toBe(firstMutation);
    } finally {
      bootstrapSpy.mockRestore();
      window.removeEventListener("junban:lifecycle-error", listener);
    }
  });

  it("retains a public operation identity through lifecycle retry without duplicate work", async () => {
    const flush = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValue(undefined);
    const create = vi.fn(async () => ({ id: "task-1", title: "Retained" }));
    const services = {
      taskService: { create },
      flush,
    };
    const operations = createDirectApplicationOperations(services as never);
    const mutation = { idempotencyKey: "public-create-1" };
    const operation = () => operations.tasks.create({ title: "Retained" }, mutation);
    let detail: DirectDurabilityFailureDetail | undefined;
    const listener = (event: Event) => {
      detail = (event as CustomEvent<DirectDurabilityFailureDetail>).detail;
    };
    window.addEventListener("junban:lifecycle-error", listener);

    try {
      await expect(executeDirectMutation(operation)).rejects.toMatchObject({
        committed: true,
        retryable: true,
      });
      await expect(detail?.retry()).resolves.toBeUndefined();
      expect(create).toHaveBeenCalledOnce();
      expect(flush).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener("junban:lifecycle-error", listener);
    }
  });

  it("rejects false success and gives the lifecycle UI a safe retry action", async () => {
    const operation = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new PostCommitDurabilityError(new Error("disk full")))
      .mockResolvedValueOnce("committed");
    let detail: DirectDurabilityFailureDetail | undefined;
    const listener = (event: Event) => {
      detail = (event as CustomEvent<DirectDurabilityFailureDetail>).detail;
    };
    window.addEventListener("junban:lifecycle-error", listener);

    try {
      await expect(executeDirectMutation(operation)).rejects.toMatchObject({
        committed: true,
        retryable: true,
      });
      expect(detail?.message).toContain("could not save it to disk");
      expect(detail?.message).toContain("retrying will not duplicate");

      await expect(detail?.retry()).resolves.toBeUndefined();
      expect(operation).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener("junban:lifecycle-error", listener);
    }
  });

  it("uses the service-owned retry and re-enters to acknowledge its retained result", async () => {
    const retryDurability = vi.fn().mockResolvedValue(undefined);
    const operation = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new PostCommitDurabilityError(new Error("disk full"), retryDurability))
      .mockResolvedValueOnce("retained result");
    let detail: DirectDurabilityFailureDetail | undefined;
    const listener = (event: Event) => {
      detail = (event as CustomEvent<DirectDurabilityFailureDetail>).detail;
    };
    window.addEventListener("junban:lifecycle-error", listener);

    try {
      await expect(executeDirectMutation(operation)).rejects.toBeInstanceOf(
        PostCommitDurabilityError,
      );
      await detail?.retry();
      expect(retryDurability).toHaveBeenCalledTimes(1);
      expect(operation).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener("junban:lifecycle-error", listener);
    }
  });
});
