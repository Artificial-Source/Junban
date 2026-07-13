import { describe, expect, it, vi } from "vitest";
import { PostCommitDurabilityError } from "../../../src/core/errors.js";
import {
  executeDirectMutation,
  type DirectDurabilityFailureDetail,
} from "../../../src/ui/api/direct-services.js";

describe("direct mutation durability feedback", () => {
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
