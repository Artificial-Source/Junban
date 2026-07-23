import { afterEach, describe, expect, it, vi } from "vitest";

const desktopRuntime = vi.hoisted(() => ({
  protocol: 1 as const,
  buildVersion: "1.0.19",
  port: 4822,
  apiBase: "http://127.0.0.1:4822/api",
  apiToken: "b".repeat(64),
  logLocation: "AppData/desktop-runtime/logs/sidecar.log",
}));

vi.mock("../../../src/utils/tauri.js", () => ({
  isTauri: () => true,
}));
vi.mock("../../../src/ui/desktop-runtime-config.js", () => ({
  getDesktopRuntimeConfig: () => desktopRuntime,
}));

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("packaged desktop sidecar transport", () => {
  it("uses the in-memory loopback config and bearer token without direct bootstrap or persistence", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const helpers = await import("../../../src/ui/api/helpers.js");
    expect(helpers.useDirectServices()).toBe(false);
    expect(helpers.BASE).toBe("http://127.0.0.1:4822/api");
    await helpers.apiFetch(helpers.buildApiUrl("/tasks"));

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:4822/api/tasks");
    expect(new Headers(init.headers).get("Authorization")).toBe(`Bearer ${"b".repeat(64)}`);
    expect(localStorage.getItem("junban.remoteApiToken")).toBeNull();
  });
});
