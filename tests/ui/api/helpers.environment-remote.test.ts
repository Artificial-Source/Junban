import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/utils/tauri.js", () => ({
  isTauri: () => false,
}));

afterEach(() => {
  localStorage.clear();
  vi.resetModules();
  vi.unstubAllEnvs();
});

describe("environment-managed Remote Server contract", () => {
  it("uses VITE_API_URL as the effective request base over stale persisted URLs", async () => {
    vi.stubEnv("VITE_API_URL", "https://managed.example.com/");
    localStorage.setItem("junban.remoteApiUrl", "https://stored.example.com/api");

    const { BASE, buildApiUrl, getEffectiveRemoteApiConfig } =
      await import("../../../src/ui/api/helpers.js");

    expect(BASE).toBe("https://managed.example.com/api");
    expect(buildApiUrl("/tasks")).toBe("https://managed.example.com/api/tasks");
    expect(getEffectiveRemoteApiConfig().urlSource).toBe("environment");
  });
});
