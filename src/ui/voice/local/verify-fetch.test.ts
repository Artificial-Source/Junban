import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOCAL_VOICE_MANIFEST } from "./manifest.ts";
import type { LocalVoiceManifest } from "./types.ts";
import {
  LocalVoiceVerifyError,
  clearVerifiedPackageCache,
  fetchVerifiedFile,
  reverifyCachedPackage,
  sha256Hex,
} from "./verify-fetch.ts";

type CacheStore = Map<string, Response>;

function mutableManifest(): LocalVoiceManifest {
  return JSON.parse(JSON.stringify(LOCAL_VOICE_MANIFEST)) as LocalVoiceManifest;
}

function installMemoryCaches() {
  const buckets = new Map<string, CacheStore>();

  const makeCache = (store: CacheStore): Cache =>
    ({
      async match(request: RequestInfo) {
        const key = typeof request === "string" ? request : request.url;
        const hit = store.get(key);
        return hit ? hit.clone() : undefined;
      },
      async put(request: RequestInfo, response: Response) {
        const key = typeof request === "string" ? request : request.url;
        store.set(key, response.clone());
      },
      async delete(request: RequestInfo) {
        const key = typeof request === "string" ? request : request.url;
        return store.delete(key);
      },
      async keys() {
        return [...store.keys()].map((url) => new Request(url));
      },
      async add() {
        throw new Error("not implemented");
      },
      async addAll() {
        throw new Error("not implemented");
      },
      async matchAll() {
        return [];
      },
    }) as unknown as Cache;

  const cachesShim: CacheStorage = {
    async open(name: string) {
      let store = buckets.get(name);
      if (!store) {
        store = new Map();
        buckets.set(name, store);
      }
      return makeCache(store);
    },
    async delete(name: string) {
      return buckets.delete(name);
    },
    async has(name: string) {
      return buckets.has(name);
    },
    async keys() {
      return [...buckets.keys()];
    },
    async match() {
      return undefined;
    },
  };

  vi.stubGlobal("caches", cachesShim);
  return buckets;
}

function bytesResponse(data: Uint8Array, init?: ResponseInit): Response {
  const body = Uint8Array.from(data);
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(data.byteLength),
      ...(init?.headers ?? {}),
    },
    ...init,
  });
}

describe("local voice verify-fetch", () => {
  const baseFile = LOCAL_VOICE_MANIFEST.packages[0]!.files.find(
    (entry) => entry.path === "preprocessor_config.json",
  )!;

  beforeEach(() => {
    installMemoryCaches();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("accepts a matching streaming response and re-verifies the cache", async () => {
    const payload = new TextEncoder().encode('{"ok":true}');
    const sha = await sha256Hex(payload.buffer);
    const fixtureManifest = mutableManifest() as LocalVoiceManifest & {
      packages: Array<{ id: string; cacheKey: string; files: Array<Record<string, unknown>> }>;
    };
    const fixturePkg = fixtureManifest.packages[0]!;
    const fixtureFile = {
      ...baseFile,
      bytes: payload.byteLength,
      sha256: sha,
    };
    fixturePkg.files = [fixtureFile];

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      expect(url).toBe(fixtureFile.url);
      expect(url).not.toContain("?");
      expect(url).not.toContain("token");
      expect(init?.credentials).toBe("omit");
      expect(init?.redirect).toBe("error");
      return bytesResponse(payload);
    });

    const first = await fetchVerifiedFile(fixturePkg.id, fixtureFile.path, {
      manifest: fixtureManifest,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(first.sha256).toBe(sha);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const second = await fetchVerifiedFile(fixturePkg.id, fixtureFile.path, {
      manifest: fixtureManifest,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(second.sha256).toBe(sha);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    await expect(reverifyCachedPackage(fixturePkg.id, fixtureManifest)).resolves.toBe(true);
  });

  it("rejects wrong host, size, and hash", async () => {
    const payload = new Uint8Array([1, 2, 3, 4]);
    const sha = await sha256Hex(payload.buffer);
    const base = mutableManifest() as LocalVoiceManifest & {
      packages: Array<{ id: string; files: Array<Record<string, unknown>> }>;
    };
    const basePkg = base.packages[0]!;
    const goodFile = {
      ...baseFile,
      bytes: payload.byteLength,
      sha256: sha,
    };
    basePkg.files = [goodFile];

    const draftHost = mutableManifest() as LocalVoiceManifest & {
      packages: Array<{ id: string; files: Array<Record<string, unknown>> }>;
    };
    draftHost.packages[0]!.files = [
      {
        ...goodFile,
        url: String(goodFile.url).replace("huggingface.co", "evil.example"),
      },
    ];
    await expect(
      fetchVerifiedFile(draftHost.packages[0]!.id, baseFile.path, {
        manifest: draftHost,
      }),
    ).rejects.toThrow();

    const wrongSize = await fetchVerifiedFile(basePkg.id, baseFile.path, {
      manifest: base,
      preferCache: false,
      fetchImpl: (async () => bytesResponse(new Uint8Array([1, 2]))) as typeof fetch,
    }).catch((error: unknown) => error);
    expect(wrongSize).toBeInstanceOf(LocalVoiceVerifyError);
    expect((wrongSize as LocalVoiceVerifyError).code).toBe("size");

    const wrongHash = await fetchVerifiedFile(basePkg.id, baseFile.path, {
      manifest: base,
      preferCache: false,
      fetchImpl: (async () => bytesResponse(new Uint8Array([9, 9, 9, 9]))) as typeof fetch,
    }).catch((error: unknown) => error);
    expect(wrongHash).toBeInstanceOf(LocalVoiceVerifyError);
    expect((wrongHash as LocalVoiceVerifyError).code).toBe("hash");
  });

  it("rejects cached bytes that fail re-verification and refetches", async () => {
    const good = new Uint8Array([7, 7, 7]);
    const bad = new Uint8Array([8, 8, 8]);
    const sha = await sha256Hex(good.buffer);
    const fixtureManifest = mutableManifest() as LocalVoiceManifest & {
      packages: Array<{ id: string; cacheKey: string; files: Array<Record<string, unknown>> }>;
    };
    const fixturePkg = fixtureManifest.packages[0]!;
    const fixtureFile = {
      ...baseFile,
      bytes: good.byteLength,
      sha256: sha,
    };
    fixturePkg.files = [fixtureFile];

    const cache = await caches.open(fixturePkg.cacheKey);
    await cache.put(new Request(fixtureFile.url, { credentials: "omit" }), bytesResponse(bad));

    const fetchImpl = vi.fn(async () => bytesResponse(good));
    const verified = await fetchVerifiedFile(fixturePkg.id, fixtureFile.path, {
      manifest: fixtureManifest,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(verified.sha256).toBe(sha);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("aborts cleanup without writing cache", async () => {
    const payload = Uint8Array.from({ length: 64 }, (_, i) => i);
    const sha = await sha256Hex(payload.buffer);
    const fixtureManifest = mutableManifest() as LocalVoiceManifest & {
      packages: Array<{ id: string; cacheKey: string; files: Array<Record<string, unknown>> }>;
    };
    const fixturePkg = fixtureManifest.packages[0]!;
    const fixtureFile = {
      ...baseFile,
      bytes: payload.byteLength,
      sha256: sha,
    };
    fixturePkg.files = [fixtureFile];

    const controller = new AbortController();
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      controller.abort();
      const stream = new ReadableStream<Uint8Array>({
        start(streamController) {
          streamController.enqueue(payload.subarray(0, 8));
          init?.signal?.addEventListener("abort", () => {
            streamController.error(new DOMException("Aborted", "AbortError"));
          });
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Length": String(payload.byteLength) },
      });
    });

    await expect(
      fetchVerifiedFile(fixturePkg.id, fixtureFile.path, {
        manifest: fixtureManifest,
        fetchImpl: fetchImpl as unknown as typeof fetch,
        signal: controller.signal,
        preferCache: false,
      }),
    ).rejects.toMatchObject({ code: "aborted" });

    const cache = await caches.open(fixturePkg.cacheKey);
    await expect(cache.match(fixtureFile.url)).resolves.toBeUndefined();
    await clearVerifiedPackageCache(fixturePkg.id, fixtureManifest);
  });

  it("never attaches credentials or query secrets on model requests", async () => {
    const payload = new Uint8Array([1]);
    const sha = await sha256Hex(payload.buffer);
    const fixtureManifest = mutableManifest() as LocalVoiceManifest & {
      packages: Array<{ id: string; files: Array<Record<string, unknown>> }>;
    };
    const fixturePkg = fixtureManifest.packages[0]!;
    const fixtureFile = {
      ...baseFile,
      bytes: 1,
      sha256: sha,
    };
    fixturePkg.files = [fixtureFile];

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      expect(url).toBe(fixtureFile.url);
      expect(url.includes("?")).toBe(false);
      expect(init?.credentials).toBe("omit");
      expect(JSON.stringify(init?.headers ?? {})).not.toMatch(/authorization/i);
      return bytesResponse(payload);
    });

    await fetchVerifiedFile(fixturePkg.id, fixtureFile.path, {
      manifest: fixtureManifest,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      preferCache: false,
    });
  });
});
