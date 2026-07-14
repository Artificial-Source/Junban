import { afterEach, describe, it, expect, vi } from "vitest";

vi.mock("../../../src/utils/tauri.js", () => ({
  isTauri: () => false,
}));

import {
  ApiError,
  apiFetch,
  buildApiUrl,
  getEffectiveRemoteApiConfig,
  handleResponse,
  handleVoidResponse,
  normalizeApiBase,
} from "../../../src/ui/api/helpers.js";

afterEach(() => {
  localStorage.clear();
  vi.unstubAllEnvs();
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

describe("effective remote API configuration", () => {
  it("reports an environment URL as authoritative over a persisted URL", () => {
    vi.stubEnv("VITE_API_URL", "https://managed.example.com/");
    localStorage.setItem("junban.remoteApiUrl", "https://stored.example.com/api");
    localStorage.setItem("junban.remoteApiToken", "runtime-token");

    expect(getEffectiveRemoteApiConfig()).toEqual({
      url: "https://managed.example.com/api",
      token: "runtime-token",
      urlSource: "environment",
    });
  });

  it("reports persisted and local URL sources honestly", () => {
    localStorage.setItem("junban.remoteApiUrl", "https://stored.example.com/api");
    expect(getEffectiveRemoteApiConfig()).toMatchObject({
      url: "https://stored.example.com/api",
      urlSource: "stored",
    });

    localStorage.removeItem("junban.remoteApiUrl");
    expect(getEffectiveRemoteApiConfig()).toMatchObject({ url: "", urlSource: "local" });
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

  it("does not attempt network-derived credential bootstrap after a 401", async () => {
    const unauthorized = new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
    const fetchMock = vi.fn().mockResolvedValue(unauthorized);
    vi.stubGlobal("fetch", fetchMock);

    await expect(apiFetch("/api/tasks")).resolves.toBe(unauthorized);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/tasks");
  });
});

describe("response helpers", () => {
  it("throws ApiError with status, details, and headers", async () => {
    const details = { fieldErrors: { title: ["Required"] } };
    const response = new Response(JSON.stringify({ error: "Validation failed", details }), {
      status: 400,
      headers: { "Retry-After": "10" },
    });

    try {
      await handleResponse(response);
      throw new Error("Expected handleResponse to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({
        message: "Validation failed",
        status: 400,
        details,
      });
      expect((error as ApiError).headers.get("Retry-After")).toBe("10");
    }
  });

  it("preserves canonical committed and retryable metadata", async () => {
    const response = new Response(
      JSON.stringify({
        error: "Save pending",
        code: "POST_COMMIT_DURABILITY_FAILED",
        committed: true,
        retryable: true,
      }),
      { status: 503 },
    );

    await expect(handleResponse(response)).rejects.toMatchObject({
      name: "ApiError",
      code: "POST_COMMIT_DURABILITY_FAILED",
      committed: true,
      retryable: true,
    });
  });

  it("preserves an explicitly exact void committed value without an undefined JSON cast", async () => {
    const response = new Response(
      JSON.stringify({
        error: "Save pending",
        code: "POST_COMMIT_DURABILITY_FAILED",
        committed: true,
        retryable: true,
        hasCommittedValue: true,
      }),
      { status: 503 },
    );

    try {
      await handleVoidResponse(response);
      throw new Error("Expected handleVoidResponse to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).hasCommittedValue).toBe(true);
      expect((error as ApiError).committedValue).toBeUndefined();
    }
  });

  it("throws ApiError for void responses without JSON bodies", async () => {
    const response = new Response("not-json", { status: 503 });

    try {
      await handleVoidResponse(response);
      throw new Error("Expected handleVoidResponse to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ message: "HTTP 503", status: 503 });
    }
  });
});
