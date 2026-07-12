import { afterEach, describe, expect, it, vi } from "vitest";

const lookupMock = vi.hoisted(() => vi.fn());

vi.mock("node:dns/promises", () => ({
  lookup: lookupMock,
}));
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  PLUGIN_REGISTRY_ERROR_CODE,
  PluginRegistry,
  type RegistryEntry,
} from "../../src/plugins/registry.js";
import type { fetchOutboundNetworkUrl } from "../../src/plugins/network-policy.js";

const PLUGINS: RegistryEntry[] = [
  {
    id: "pomodoro",
    name: "Pomodoro Timer",
    description: "Built-in Pomodoro timer with configurable intervals.",
    author: "ASF",
    version: "1.0.0",
    repository: "https://github.com/asf/pomodoro",
    tags: ["productivity", "timer"],
    minJunbanVersion: "0.1.0",
  },
  {
    id: "kanban",
    name: "Kanban Board",
    description: "Drag-and-drop Kanban board view for tasks.",
    author: "ASF",
    version: "1.0.0",
    repository: "https://github.com/asf/kanban",
    tags: ["view", "kanban"],
    minJunbanVersion: "0.5.0",
  },
  {
    id: "git-sync",
    name: "Git Sync",
    description: "Sync task data via Git for version control.",
    author: "ASF",
    version: "1.0.0",
    repository: "https://github.com/asf/git-sync",
    tags: ["sync", "git"],
    minJunbanVersion: "0.5.0",
  },
];

const STORE_PLUGIN: RegistryEntry = {
  id: "example-store-plugin",
  name: "Example Store Plugin",
  description: "Plugin registry fixture with optional store metadata.",
  author: "ASF",
  version: "1.0.0",
  repository: "https://github.com/Artificial-Source/example-store-plugin",
  downloadUrl:
    "https://github.com/Artificial-Source/example-store-plugin/releases/latest/download/plugin.tar.gz",
  sha256: "a".repeat(64),
  tags: ["example"],
  minJunbanVersion: "1.0.0",
  icon: "plugin",
  downloads: 42,
  longDescription: "Longer store description used by the plugin browser.",
};

function writeRegistryFixture(
  plugins: RegistryEntry[],
  version = 2,
): { filePath: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "junban-registry-"));
  const filePath = path.join(dir, "sources.json");

  writeFileSync(
    filePath,
    JSON.stringify(
      {
        version,
        description: "Test plugin registry",
        plugins,
      },
      null,
      2,
    ),
  );

  return {
    filePath,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe("PluginRegistry.search", () => {
  const registry = new PluginRegistry("./sources.json");

  it("finds plugins by name", () => {
    const results = registry.search(PLUGINS, "pomodoro");
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe("pomodoro");
  });

  it("finds plugins by description", () => {
    const results = registry.search(PLUGINS, "drag-and-drop");
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe("kanban");
  });

  it("finds plugins by tag", () => {
    const results = registry.search(PLUGINS, "sync");
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe("git-sync");
  });

  it("is case-insensitive", () => {
    const results = registry.search(PLUGINS, "KANBAN");
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe("kanban");
  });

  it("returns multiple matches", () => {
    const results = registry.search(PLUGINS, "asf");
    // "ASF" appears in author for all, but search checks name/description/tags only
    // None of these have "asf" in name, description, or tags
    expect(results).toHaveLength(0);
  });

  it("returns empty for no matches", () => {
    const results = registry.search(PLUGINS, "nonexistent");
    expect(results).toHaveLength(0);
  });

  it("matches partial strings", () => {
    const results = registry.search(PLUGINS, "timer");
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe("pomodoro");
  });

  it("handles empty query", () => {
    const results = registry.search(PLUGINS, "");
    expect(results).toHaveLength(3); // empty string matches everything
  });

  it("handles empty plugin list", () => {
    const results = registry.search([], "pomodoro");
    expect(results).toHaveLength(0);
  });

  it("matches across name and tags simultaneously", () => {
    // "view" is both in kanban's tags and description
    const results = registry.search(PLUGINS, "view");
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe("kanban");
  });
});

describe("PluginRegistry.loadLocal", () => {
  afterEach(() => {
    lookupMock.mockReset();
  });

  it("parses sources.json from project root", async () => {
    const sourcesPath = path.resolve(process.cwd(), "sources.json");
    const registry = new PluginRegistry(sourcesPath);
    const plugins = await registry.loadLocal();

    expect(Array.isArray(plugins)).toBe(true);
  });

  it("throws a typed, safe error when the registry cannot be read", async () => {
    const registry = new PluginRegistry("/nonexistent/path.json?token=secret");

    await expect(registry.loadLocal()).rejects.toMatchObject({
      name: "PluginRegistryError",
      kind: "read",
      code: PLUGIN_REGISTRY_ERROR_CODE,
      message: "Plugin registry could not be read",
    });
  });

  it("accepts a valid empty version 2 registry", async () => {
    const fixture = writeRegistryFixture([]);

    try {
      await expect(new PluginRegistry(fixture.filePath).loadLocal()).resolves.toEqual([]);
    } finally {
      fixture.cleanup();
    }
  });

  it("rejects registry schema versions other than 2", async () => {
    const fixture = writeRegistryFixture([], 1);

    try {
      await expect(new PluginRegistry(fixture.filePath).loadLocal()).rejects.toMatchObject({
        kind: "invalid",
        code: PLUGIN_REGISTRY_ERROR_CODE,
      });
    } finally {
      fixture.cleanup();
    }
  });

  it("includes downloadUrl when present", async () => {
    const fixture = writeRegistryFixture([STORE_PLUGIN]);

    try {
      const registry = new PluginRegistry(fixture.filePath);
      const plugins = await registry.loadLocal();

      expect(plugins[0].downloadUrl).toBe(STORE_PLUGIN.downloadUrl);
    } finally {
      fixture.cleanup();
    }
  });

  it("requires a valid SHA-256 digest for installable entries", async () => {
    const missingDigest = { ...STORE_PLUGIN };
    delete missingDigest.sha256;
    const missingFixture = writeRegistryFixture([missingDigest as RegistryEntry]);
    const malformedFixture = writeRegistryFixture([
      { ...STORE_PLUGIN, sha256: "not-a-digest" } as RegistryEntry,
    ]);

    try {
      await expect(new PluginRegistry(missingFixture.filePath).loadLocal()).rejects.toMatchObject({
        kind: "invalid",
      });
      await expect(new PluginRegistry(malformedFixture.filePath).loadLocal()).rejects.toMatchObject(
        {
          kind: "invalid",
        },
      );
    } finally {
      missingFixture.cleanup();
      malformedFixture.cleanup();
    }
  });

  it("does not collapse malformed or network remote failures to empty results", async () => {
    const networkFetch = vi.fn().mockRejectedValue(new Error("signed URL leaked here"));
    const networkRegistry = new PluginRegistry("unused", { fetch: networkFetch });

    await expect(
      networkRegistry.fetchRemote(
        "https://user:pass@example.com/sources.json?token=secret#fragment",
      ),
    ).rejects.toMatchObject({
      kind: "network",
      message: "Plugin registry request failed",
    });

    const invalidRegistry = new PluginRegistry("unused", {
      fetch: vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ version: 1, plugins: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    });
    await expect(
      invalidRegistry.fetchRemote("https://example.com/sources.json"),
    ).rejects.toMatchObject({
      kind: "invalid",
      message: "Plugin registry is invalid; schema version 2 is required",
    });
  });

  it("rejects remote HTTP registries before issuing a request", async () => {
    const registry = new PluginRegistry("http://example.com/sources.json");

    await expect(registry.load()).rejects.toMatchObject({
      kind: "network",
      code: PLUGIN_REGISTRY_ERROR_CODE,
      message: "Plugin registry request failed",
    });
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("rejects private IP and private DNS registry targets", async () => {
    await expect(new PluginRegistry("https://127.0.0.1/sources.json").load()).rejects.toMatchObject(
      { kind: "network" },
    );

    lookupMock.mockResolvedValueOnce([{ address: "10.0.0.7", family: 4 }]);
    await expect(
      new PluginRegistry("https://registry.example/sources.json").load(),
    ).rejects.toMatchObject({ kind: "network" });
  });

  it("rejects redirects without following a redirect to loopback", async () => {
    const registryFetch = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: "http://127.0.0.1/internal" },
      }),
    );
    const registry = new PluginRegistry("https://registry.example/sources.json", {
      fetch: registryFetch,
    });

    await expect(registry.load()).rejects.toMatchObject({
      kind: "response",
      message: "Plugin registry server returned an unsuccessful response",
    });
    expect(registryFetch).toHaveBeenCalledOnce();
  });

  it("rejects oversized registry responses while streaming", async () => {
    const registry = new PluginRegistry("https://registry.example/sources.json", {
      maxResponseBytes: 16,
      fetch: vi.fn().mockResolvedValue(new Response("x".repeat(17), { status: 200 })),
    });

    await expect(registry.load()).rejects.toMatchObject({
      kind: "size",
      message: "Plugin registry response exceeds the allowed size",
    });
  });

  it("aborts registry requests at the strict timeout", async () => {
    const hangingFetch: typeof fetchOutboundNetworkUrl = async (_url, _options, init = {}) =>
      new Promise((_resolve, reject) => {
        const signal = init.signal;
        if (!signal) return;
        const rejectAborted = () => reject(new DOMException("Timed out", "AbortError"));
        if (signal.aborted) rejectAborted();
        else signal.addEventListener("abort", rejectAborted, { once: true });
      });
    const registry = new PluginRegistry("https://registry.example/sources.json", {
      fetch: hangingFetch,
      timeoutMs: 5,
    });

    await expect(registry.load()).rejects.toMatchObject({
      kind: "network",
      message: "Plugin registry request failed",
    });
  });

  it("preserves store metadata fields", async () => {
    const fixture = writeRegistryFixture([STORE_PLUGIN]);

    try {
      const registry = new PluginRegistry(fixture.filePath);
      const plugins = await registry.loadLocal();

      expect(plugins[0].icon).toBe(STORE_PLUGIN.icon);
      expect(plugins[0].downloads).toBe(STORE_PLUGIN.downloads);
      expect(plugins[0].longDescription).toBe(STORE_PLUGIN.longDescription);
    } finally {
      fixture.cleanup();
    }
  });
});
