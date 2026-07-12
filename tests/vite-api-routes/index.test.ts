import { describe, expect, it, vi } from "vitest";
import { registerRoutes } from "../../vite-api-routes/index.js";

describe("Vite API route registration", () => {
  it("registers the complete route stack without resolving application services", () => {
    const use = vi.fn();
    const getServices = vi.fn();

    registerRoutes({ middlewares: { use } } as never, getServices);

    expect(use.mock.calls.length).toBeGreaterThan(0);
    expect(use.mock.calls.every(([handler]) => typeof handler === "function")).toBe(true);
    expect(getServices).not.toHaveBeenCalled();
  });
});
