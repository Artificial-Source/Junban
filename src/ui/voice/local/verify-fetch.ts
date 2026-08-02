/**
 * Streaming fetch + Cache API verification for local voice model files.
 *
 * Bytes are admitted only when scheme/host/path/size/hash match the checked
 * manifest entry. The cache is written only after verification and is
 * re-verified on every read.
 */

import { getLocalVoicePackage } from "./manifest.ts";
import type {
  LocalVoiceFileEntry,
  LocalVoiceManifest,
  LocalVoicePackage,
  VerifyProgress,
  VerifiedBytes,
} from "./types.ts";
import { LOCAL_VOICE_MANIFEST } from "./manifest.ts";

const HEX = "0123456789abcdef";

export class LocalVoiceVerifyError extends Error {
  readonly code:
    "url" | "http" | "size" | "hash" | "scheme" | "host" | "path" | "aborted" | "cache";

  constructor(code: LocalVoiceVerifyError["code"], message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "LocalVoiceVerifyError";
    this.code = code;
  }
}

function toHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    const value = bytes[i]!;
    out += HEX[(value >>> 4) & 0xf];
    out += HEX[value & 0xf];
  }
  return out;
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return toHex(digest);
}

function assertEntryUrl(entry: LocalVoiceFileEntry, pkg: LocalVoicePackage): URL {
  let parsed: URL;
  try {
    parsed = new URL(entry.url);
  } catch (cause) {
    throw new LocalVoiceVerifyError("url", `Invalid model URL for ${entry.path}`, { cause });
  }
  if (parsed.protocol !== "https:") {
    throw new LocalVoiceVerifyError("scheme", `Refusing non-HTTPS model URL for ${entry.path}`);
  }
  if (parsed.username || parsed.password) {
    throw new LocalVoiceVerifyError("url", `Refusing credentialed model URL for ${entry.path}`);
  }
  if (parsed.search || parsed.hash) {
    throw new LocalVoiceVerifyError(
      "url",
      `Refusing model URL with query/fragment for ${entry.path}`,
    );
  }
  if (parsed.hostname !== "huggingface.co") {
    throw new LocalVoiceVerifyError(
      "host",
      `Refusing model host ${parsed.hostname} for ${entry.path}`,
    );
  }
  const expectedPath = `/${pkg.repo}/resolve/${pkg.revision}/${entry.path}`;
  if (parsed.pathname !== expectedPath) {
    throw new LocalVoiceVerifyError(
      "path",
      `Refusing model path ${parsed.pathname}; expected ${expectedPath}`,
    );
  }
  const mutableRoot = `resolve/${"main"}`;
  if (entry.url.includes(mutableRoot) || pkg.revision === "main") {
    throw new LocalVoiceVerifyError("path", `Refusing mutable ${mutableRoot} model URL`);
  }
  return parsed;
}

async function readAndHashStream(
  response: Response,
  entry: LocalVoiceFileEntry,
  signal: AbortSignal | undefined,
  onChunk?: (loaded: number) => void,
): Promise<ArrayBuffer> {
  if (!response.body) {
    throw new LocalVoiceVerifyError("http", `Empty body for ${entry.path}`);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  try {
    while (true) {
      if (signal?.aborted) {
        throw new LocalVoiceVerifyError("aborted", `Download aborted for ${entry.path}`);
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      loaded += value.byteLength;
      if (loaded > entry.bytes) {
        throw new LocalVoiceVerifyError(
          "size",
          `Response exceeded expected size for ${entry.path}: ${loaded} > ${entry.bytes}`,
        );
      }
      chunks.push(value);
      onChunk?.(loaded);
    }
  } catch (error) {
    if (error instanceof LocalVoiceVerifyError) throw error;
    if (signal?.aborted) {
      throw new LocalVoiceVerifyError("aborted", `Download aborted for ${entry.path}`, {
        cause: error,
      });
    }
    throw error;
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore cancel races after abort
    }
  }

  if (loaded !== entry.bytes) {
    throw new LocalVoiceVerifyError(
      "size",
      `Response size mismatch for ${entry.path}: ${loaded} !== ${entry.bytes}`,
    );
  }

  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const buffer = bytes.buffer;
  const hash = await sha256Hex(buffer);
  if (hash !== entry.sha256) {
    throw new LocalVoiceVerifyError(
      "hash",
      `SHA-256 mismatch for ${entry.path}: got ${hash}, expected ${entry.sha256}`,
    );
  }
  return buffer;
}

async function openPackageCache(pkg: LocalVoicePackage): Promise<Cache> {
  if (typeof caches === "undefined") {
    throw new LocalVoiceVerifyError("cache", "Cache API is unavailable");
  }
  return caches.open(pkg.cacheKey);
}

function cacheRequest(entry: LocalVoiceFileEntry): Request {
  // Omit credentials explicitly; never accept cookies for model origins.
  return new Request(entry.url, {
    method: "GET",
    credentials: "omit",
    cache: "no-store",
  });
}

async function verifyCachedResponse(
  response: Response,
  entry: LocalVoiceFileEntry,
  pkg: LocalVoicePackage,
): Promise<ArrayBuffer> {
  assertEntryUrl(entry, pkg);
  if (!response.ok) {
    throw new LocalVoiceVerifyError("cache", `Cached response not OK for ${entry.path}`);
  }
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength !== entry.bytes) {
    throw new LocalVoiceVerifyError(
      "size",
      `Cached size mismatch for ${entry.path}: ${buffer.byteLength} !== ${entry.bytes}`,
    );
  }
  const hash = await sha256Hex(buffer);
  if (hash !== entry.sha256) {
    throw new LocalVoiceVerifyError(
      "hash",
      `Cached SHA-256 mismatch for ${entry.path}: got ${hash}, expected ${entry.sha256}`,
    );
  }
  return buffer;
}

export type FetchVerifiedOptions = {
  manifest?: LocalVoiceManifest;
  signal?: AbortSignal;
  onProgress?: (progress: VerifyProgress) => void;
  /** Optional fetch implementation for tests. */
  fetchImpl?: typeof fetch;
  /** Skip network when a verified cache entry exists. Default true. */
  preferCache?: boolean;
};

/**
 * Return verified bytes for one manifest file, using cache when present.
 * Network responses are streamed, size-bounded, hashed, then cached.
 */
export async function fetchVerifiedFile(
  packageId: string,
  filePath: string,
  options: FetchVerifiedOptions = {},
): Promise<VerifiedBytes> {
  const manifest = options.manifest ?? LOCAL_VOICE_MANIFEST;
  const pkg = getLocalVoicePackage(packageId, manifest);
  const entry = pkg.files.find((file) => file.path === filePath);
  if (!entry) {
    throw new LocalVoiceVerifyError("path", `Unknown file ${filePath} in package ${packageId}`);
  }
  assertEntryUrl(entry, pkg);

  const preferCache = options.preferCache !== false;
  const cache = await openPackageCache(pkg);
  const request = cacheRequest(entry);

  if (preferCache) {
    const cached = await cache.match(request);
    if (cached) {
      try {
        const bytes = await verifyCachedResponse(cached, entry, pkg);
        return {
          packageId,
          filePath: entry.path,
          url: entry.url,
          bytes,
          sha256: entry.sha256,
        };
      } catch (error) {
        // Tampered or stale cache entry: drop and refetch.
        await cache.delete(request);
        if (error instanceof LocalVoiceVerifyError && error.code === "aborted") {
          throw error;
        }
      }
    }
  }

  if (options.signal?.aborted) {
    throw new LocalVoiceVerifyError("aborted", `Download aborted for ${entry.path}`);
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(entry.url, {
      method: "GET",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal: options.signal,
      headers: {
        Accept: "application/octet-stream, application/json, text/plain, */*",
      },
    });
  } catch (error) {
    if (options.signal?.aborted) {
      throw new LocalVoiceVerifyError("aborted", `Download aborted for ${entry.path}`, {
        cause: error,
      });
    }
    throw error;
  }

  if (!response.ok) {
    throw new LocalVoiceVerifyError("http", `HTTP ${response.status} fetching ${entry.path}`);
  }

  // Content-Length, when present, must match before we stream into memory.
  const contentLength = response.headers.get("Content-Length");
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (!Number.isInteger(declared) || declared !== entry.bytes) {
      throw new LocalVoiceVerifyError(
        "size",
        `Content-Length mismatch for ${entry.path}: ${contentLength} !== ${entry.bytes}`,
      );
    }
  }

  const bytes = await readAndHashStream(response, entry, options.signal, (loaded) => {
    options.onProgress?.({
      packageId,
      filePath: entry.path,
      loaded,
      total: entry.bytes,
    });
  });

  // Write only after full verification. Re-read to ensure the stored body matches.
  const responseToCache = new Response(bytes.slice(0), {
    status: 200,
    headers: {
      "Content-Type": response.headers.get("Content-Type") ?? "application/octet-stream",
      "Content-Length": String(entry.bytes),
      "X-Junban-SHA256": entry.sha256,
    },
  });
  await cache.put(request, responseToCache);

  const stored = await cache.match(request);
  if (!stored) {
    throw new LocalVoiceVerifyError("cache", `Failed to persist cache for ${entry.path}`);
  }
  await verifyCachedResponse(stored, entry, pkg);

  return {
    packageId,
    filePath: entry.path,
    url: entry.url,
    bytes,
    sha256: entry.sha256,
  };
}

/** Download and verify every file in a package. */
export async function fetchVerifiedPackage(
  packageId: string,
  options: FetchVerifiedOptions = {},
): Promise<VerifiedBytes[]> {
  const pkg = getLocalVoicePackage(packageId, options.manifest ?? LOCAL_VOICE_MANIFEST);
  const out: VerifiedBytes[] = [];
  for (const file of pkg.files) {
    out.push(await fetchVerifiedFile(packageId, file.path, options));
  }
  return out;
}

/** Delete a package cache bucket after optional per-entry cleanup. */
export async function clearVerifiedPackageCache(
  packageId: string,
  manifest: LocalVoiceManifest = LOCAL_VOICE_MANIFEST,
): Promise<void> {
  const pkg = getLocalVoicePackage(packageId, manifest);
  if (typeof caches === "undefined") return;
  await caches.delete(pkg.cacheKey);
}

/**
 * Re-verify every cached file for a package. Missing entries return false
 * without network access; hash/size failures delete the bad entry and throw.
 */
export async function reverifyCachedPackage(
  packageId: string,
  manifest: LocalVoiceManifest = LOCAL_VOICE_MANIFEST,
): Promise<boolean> {
  const pkg = getLocalVoicePackage(packageId, manifest);
  if (typeof caches === "undefined") return false;
  const cache = await caches.open(pkg.cacheKey);
  for (const entry of pkg.files) {
    const request = cacheRequest(entry);
    const cached = await cache.match(request);
    if (!cached) return false;
    try {
      await verifyCachedResponse(cached, entry, pkg);
    } catch (error) {
      await cache.delete(request);
      throw error;
    }
  }
  return true;
}
