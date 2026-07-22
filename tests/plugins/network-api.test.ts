import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createPluginAPI } from "../../src/plugins/api.js";
import { createTestServices } from "../integration/helpers.js";
import { PluginSettingsManager } from "../../src/plugins/settings.js";
import { CommandRegistry } from "../../src/plugins/command-registry.js";
import { UIRegistry } from "../../src/plugins/ui-registry.js";
import type { Permission } from "../../src/plugins/types.js";

function createAPI(
  permissions: Permission[],
  networkFetch: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue(new Response("ok")),
) {
  const { taskService, projectService, tagService, eventBus, storage } = createTestServices();
  return createPluginAPI({
    pluginId: "test-network",
    permissions,
    taskService,
    projectService,
    tagService,
    eventBus,
    settingsManager: new PluginSettingsManager(storage),
    commandRegistry: new CommandRegistry(),
    uiRegistry: new UIRegistry(),
    settingDefinitions: [],
    networkFetch,
  });
}

describe("Plugin Network API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should throw without network permission", () => {
    const api = createAPI(["task:read"]);
    expect(() => api.network.fetch("http://example.com")).toThrow(/requires the "network" permission/);
  });

  it("should be defined with network permission", () => {
    const api = createAPI(["network"]);
    expect(api.network).toBeDefined();
    expect(api.network.fetch).toBeTypeOf("function");
  });

  it("should call the DNS-pinning network fetcher with provided url and options", async () => {
    const mockResponse = new Response("ok", { status: 200 });
    const networkFetch = vi.fn().mockResolvedValue(mockResponse);

    const api = createAPI(["network"], networkFetch);
    const result = await api.network.fetch("https://example.com/api", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "value" }),
    });

    expect(result).toBe(mockResponse);
    expect(networkFetch).toHaveBeenCalledWith(
      "https://example.com/api",
      { context: 'network.fetch() for plugin "test-network"' },
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "value" }),
      },
    );
  });

  it("should log fetch requests", async () => {
    const logSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const networkFetch = vi.fn().mockResolvedValue(new Response("ok"));

    const api = createAPI(["network"], networkFetch);
    await api.network.fetch("https://example.com/data");

    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("Plugin fetch request"));

    logSpy.mockRestore();
  });

  it("sanitizes credential-bearing request URLs in logs without changing the request", async () => {
    const logSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const networkFetch = vi.fn().mockResolvedValue(new Response("ok"));
    const rawUrl = "https://user:pass@example.com/private?token=secret#account";

    const api = createAPI(["network"], networkFetch);
    await api.network.fetch(rawUrl);

    const logs = logSpy.mock.calls.flat().join("\n");
    expect(logs).toContain('"url":"https://example.com/private"');
    expect(logs).not.toContain("user");
    expect(logs).not.toContain("pass");
    expect(logs).not.toContain("token=secret");
    expect(logs).not.toContain("account");
    expect(networkFetch).toHaveBeenCalledWith(
      rawUrl,
      { context: 'network.fetch() for plugin "test-network"' },
      undefined,
    );
  });

  it("should pass through fetch errors", async () => {
    const networkFetch = vi.fn().mockRejectedValue(new Error("Network error"));

    const api = createAPI(["network"], networkFetch);
    await expect(api.network.fetch("https://unreachable.test")).rejects.toThrow("Network error");
  });

  it("blocks localhost targets even with network permission", async () => {
    const networkFetch = vi.fn().mockRejectedValue(
      new Error(
        'Blocked network.fetch() for plugin "test-network": host "localhost" is not allowed (local hostnames are not allowed)',
      ),
    );

    const api = createAPI(["network"], networkFetch);
    await expect(api.network.fetch("http://localhost:8080/health")).rejects.toThrow(
      /Blocked network\.fetch\(\) for plugin "test-network"/,
    );
    expect(networkFetch).toHaveBeenCalledOnce();
  });

  it("blocks IPv4-mapped IPv6 loopback targets", async () => {
    const networkFetch = vi.fn().mockRejectedValue(
      new Error(
        'Blocked network.fetch() for plugin "test-network": host "::ffff:7f00:1" is not allowed (local/private IPv6 ranges are not allowed)',
      ),
    );

    const api = createAPI(["network"], networkFetch);
    await expect(api.network.fetch("http://[::ffff:7f00:1]/health")).rejects.toThrow(
      /local\/private IPv6 ranges are not allowed/,
    );
    expect(networkFetch).toHaveBeenCalledOnce();
  });

  it("blocks non-http schemes", async () => {
    const networkFetch = vi.fn().mockRejectedValue(
      new Error(
        'Blocked network.fetch() for plugin "test-network": URL scheme "file:" is not allowed (http/https only)',
      ),
    );

    const api = createAPI(["network"], networkFetch);
    await expect(api.network.fetch("file:///etc/passwd")).rejects.toThrow(
      /scheme "file:" is not allowed/,
    );
    expect(networkFetch).toHaveBeenCalledOnce();
  });

  it("blocks redirect responses to prevent SSRF bypass", async () => {
    const networkFetch = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: "http://localhost:8080/internal" },
      }),
    );

    const api = createAPI(["network"], networkFetch);
    await expect(api.network.fetch("https://example.com/redirect")).rejects.toThrow(
      /redirects are not allowed/,
    );
  });

  it("should default to GET method in logs", async () => {
    const logSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const networkFetch = vi.fn().mockResolvedValue(new Response("ok"));

    const api = createAPI(["network"], networkFetch);
    await api.network.fetch("https://example.com");

    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('"method":"GET"'));

    logSpy.mockRestore();
  });
});
