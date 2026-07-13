import { describe, expect, it, vi } from "vitest";
import { createViteServicesLoader } from "../vite-api-plugin.js";

describe("Vite API service bootstrap", () => {
  it("shares one first flight and retries cleanly after its rejection", async () => {
    const bootstrapError = new Error("migration failed");
    const runtime = { runtime: "only-successful-runtime" };
    const bootstrap = vi
      .fn()
      .mockImplementationOnce(() => {
        throw bootstrapError;
      })
      .mockReturnValue(runtime);
    const server = {
      ssrLoadModule: vi.fn(async () => ({ bootstrap })),
    };
    const getServices = createViteServicesLoader(server as never, {} as never);

    const first = getServices();
    const concurrent = getServices();
    expect(concurrent).toBe(first);
    await expect(first).rejects.toBe(bootstrapError);
    await expect(concurrent).rejects.toBe(bootstrapError);
    expect(server.ssrLoadModule).toHaveBeenCalledOnce();
    expect(bootstrap).toHaveBeenCalledOnce();

    const retry = getServices();
    const concurrentRetry = getServices();
    expect(concurrentRetry).toBe(retry);
    await expect(retry).resolves.toBe(runtime);
    await expect(concurrentRetry).resolves.toBe(runtime);
    await expect(getServices()).resolves.toBe(runtime);
    expect(server.ssrLoadModule).toHaveBeenCalledTimes(2);
    expect(bootstrap).toHaveBeenCalledTimes(2);
  });
});
