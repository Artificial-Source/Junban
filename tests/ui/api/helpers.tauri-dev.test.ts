import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/utils/tauri.js", () => ({
  isTauri: () => true,
}));

beforeAll(() => {
  vi.stubEnv("VITE_TAURI_DEV", " TrUe ");
  vi.stubEnv("VITE_USE_BACKEND", " TRUE ");
});

afterAll(() => {
  vi.unstubAllEnvs();
});

describe("Tauri development transport contract", () => {
  it("uses the dev HTTP backend instead of packaged AppData direct services", async () => {
    const { BASE, supportsRemoteApiConfiguration, useDirectServices } =
      await import("../../../src/ui/api/helpers.js");

    expect(supportsRemoteApiConfiguration()).toBe(true);
    expect(useDirectServices()).toBe(false);
    expect(BASE).toBe("/api");
  });
});
