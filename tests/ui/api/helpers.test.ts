import { afterEach, describe, it, expect, vi } from "vitest";

vi.mock("../../../src/utils/tauri.js", () => ({
  isTauri: () => false,
}));

import { apiFetch, buildApiUrl, normalizeApiBase } from "../../../src/ui/api/helpers.js";

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("buildApiUrl", () => {
  it("builds relative API URLs with query params", () => {
    expect(
      buildApiUrl("/tasks", {
        search: "buy milk",
        status: "pending",
      }),
    ).toBe("/api/tasks?search=buy+milk&status=pending");
  });

  it("omits undefined params", () => {
    expect(
      buildApiUrl("/stats/daily", {
        startDate: "2026-04-01",
        endDate: undefined,
      }),
    ).toBe("/api/stats/daily?startDate=2026-04-01");
  });
});

describe("normalizeApiBase", () => {
  it("adds /api only for root server URLs", () => {
    expect(normalizeApiBase("http://server.local:4822")).toBe("http://server.local:4822/api");
    expect(normalizeApiBase("http://server.local:4822/")).toBe("http://server.local:4822/api");
  });

  it("preserves existing non-root paths", () => {
    expect(normalizeApiBase("https://example.com/api")).toBe("https://example.com/api");
    expect(normalizeApiBase("https://example.com/api/v2/")).toBe("https://example.com/api/v2");
    expect(normalizeApiBase("https://example.com/custom/")).toBe("https://example.com/custom");
  });

  it("removes query and hash from valid URLs", () => {
    expect(normalizeApiBase("https://example.com/?token=abc#section")).toBe(
      "https://example.com/api",
    );
  });

  it("returns trimmed invalid URLs unchanged", () => {
    expect(normalizeApiBase("  not a url  ")).toBe("not a url");
  });
});

describe("apiFetch", () => {
  it("attaches the configured token to requests under BASE", async () => {
    localStorage.setItem("junban.remoteApiToken", "secret-token");
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await apiFetch("/api/tasks");

    const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(headers.get("Authorization")).toBe("Bearer secret-token");
  });

  it("does not attach the configured token to unrelated URLs", async () => {
    localStorage.setItem("junban.remoteApiToken", "secret-token");
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await apiFetch("https://example.com/api/tasks");

    const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(headers.get("Authorization")).toBeNull();
  });

  it("keeps an explicit Authorization header", async () => {
    localStorage.setItem("junban.remoteApiToken", "secret-token");
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await apiFetch("/api/tasks", { headers: { Authorization: "Bearer provided" } });

    const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(headers.get("Authorization")).toBe("Bearer provided");
  });
});
