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
  it("uses only the local dev HTTP backend and disables arbitrary endpoints", async () => {
    localStorage.setItem("junban.remoteApiUrl", "https://remote.example.com/api");
    localStorage.setItem("junban.remoteApiToken", "local-token");
    const {
      BASE,
      getRemoteApiConfig,
      setRemoteApiConfig,
      supportsLocalDevApiCredentials,
      supportsRemoteApiConfiguration,
      useDirectServices,
    } = await import("../../../src/ui/api/helpers.js");

    expect(supportsRemoteApiConfiguration()).toBe(false);
    expect(supportsLocalDevApiCredentials()).toBe(true);
    expect(getRemoteApiConfig()).toEqual({ url: "", token: "local-token" });
    expect(useDirectServices()).toBe(false);
    expect(BASE).toBe("/api");

    setRemoteApiConfig({ url: "https://other.example.com/api", token: "new-local-token" });
    expect(localStorage.getItem("junban.remoteApiUrl")).toBeNull();
    expect(getRemoteApiConfig()).toEqual({ url: "", token: "new-local-token" });
  });
});
