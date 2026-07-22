import { beforeEach, describe, expect, it, vi } from "vitest";

describe("ui/api/direct-services retry behavior", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("clears pending after bootstrap failure so next call can retry", async () => {
    const initError = new Error("init failed");
    const services = {
      marker: "ok",
      completeBackupRuntime: { assertRequestAvailable: vi.fn() },
    };

    const bootstrapModule = await import("../../../src/bootstrap-web.js");
    const bootstrapSpy = vi
      .spyOn(bootstrapModule, "bootstrapWeb")
      .mockRejectedValueOnce(initError)
      .mockResolvedValueOnce(services as never);

    const { getServices } = await import("../../../src/ui/api/direct-services.js");

    await expect(getServices()).rejects.toThrow("init failed");
    await expect(getServices()).resolves.toEqual(services);
    expect(bootstrapSpy).toHaveBeenCalledTimes(2);
  }, 10_000);

  it("blocks normal direct-service resolution while privileged lifecycle access remains available", async () => {
    const blocked = new Error("restart required");
    const services = {
      completeBackupRuntime: {
        assertRequestAvailable: vi.fn(() => {
          throw blocked;
        }),
      },
    };
    const bootstrapModule = await import("../../../src/bootstrap-web.js");
    vi.spyOn(bootstrapModule, "bootstrapWeb").mockResolvedValue(services as never);

    const { getPrivilegedServices, getServices } =
      await import("../../../src/ui/api/direct-services.js");

    await expect(getServices()).rejects.toBe(blocked);
    await expect(getPrivilegedServices()).resolves.toBe(services);
  });

  it("normalizes direct-adapter bootstrap failures without preventing retry", async () => {
    const services = {
      marker: "ok",
      completeBackupRuntime: { assertRequestAvailable: vi.fn() },
    };
    const bootstrapModule = await import("../../../src/bootstrap-web.js");
    const bootstrapSpy = vi
      .spyOn(bootstrapModule, "bootstrapWeb")
      .mockRejectedValueOnce(new SyntaxError("corrupt startup JSON"))
      .mockResolvedValueOnce(services as never);

    const { getOperations } = await import("../../../src/ui/api/direct-services.js");

    await expect(getOperations()).rejects.toMatchObject({
      code: "INTERNAL_ERROR",
      message: "Internal server error",
    });
    await expect(getOperations()).resolves.toBeDefined();
    expect(bootstrapSpy).toHaveBeenCalledTimes(2);
  }, 10_000);
});
