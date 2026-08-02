/**
 * Fail-closed model cache mediation for Transformers.js / Kokoro.
 *
 * This is a loader/cache boundary only — it does not download models and does
 * not run inference. It serves only bytes that already passed Junban's
 * manifest + OPFS verification. Remote network fallback is never performed.
 */

import { getLocalVoicePackage, LOCAL_VOICE_MANIFEST } from "./manifest.ts";
import { openVerifiedFile } from "./opfs-store.ts";
import type { LocalVoiceManifest, LocalVoicePackage } from "./types.ts";

/** Same-origin Cache API key prefix used by the patched kokoro-js voice loader. */
export const KOKORO_VERIFIED_VOICE_CACHE_PREFIX = "/__junban_verified_kokoro__/";

export type VerifiedCacheLookup = {
  packageId: string;
  filePath: string;
};

/** Build the synthetic same-origin cache URL for a Kokoro voice file path. */
export function kokoroVerifiedVoiceCacheUrl(filePath: string): string {
  const normalized = filePath.replace(/^\/+/, "");
  return `${KOKORO_VERIFIED_VOICE_CACHE_PREFIX}${normalized}`;
}

function pathnameOf(requestUrl: string): string | null {
  try {
    // Relative synthetic keys resolve against a dummy base.
    return new URL(requestUrl, "https://junban.local").pathname;
  } catch {
    return null;
  }
}

function matchKokoroVoicePath(pkg: LocalVoicePackage, requestUrl: string): string | null {
  if (pkg.engine !== "kokoro") return null;
  const pathname = pathnameOf(requestUrl);
  if (!pathname || !pathname.startsWith(KOKORO_VERIFIED_VOICE_CACHE_PREFIX)) {
    return null;
  }
  const rest = pathname.slice(KOKORO_VERIFIED_VOICE_CACHE_PREFIX.length);
  if (pkg.files.some((file) => file.path === rest)) return rest;
  return null;
}

/**
 * Map a request URL to a verified package file when the URL matches a
 * committed manifest entry (or the Junban verified Kokoro voice cache key).
 */
export function matchManifestUrl(
  requestUrl: string,
  manifest: LocalVoiceManifest = LOCAL_VOICE_MANIFEST,
): VerifiedCacheLookup | null {
  for (const pkg of manifest.packages) {
    for (const file of pkg.files) {
      if (file.url === requestUrl) {
        return { packageId: pkg.id, filePath: file.path };
      }
    }
    const kokoroPath = matchKokoroVoicePath(pkg, requestUrl);
    if (kokoroPath) {
      return { packageId: pkg.id, filePath: kokoroPath };
    }
  }
  return null;
}

/**
 * Build a Transformers.js-compatible custom cache that only returns verified
 * OPFS objects. put() is rejected so engines cannot silently cache unverified
 * network bytes through this mediator.
 */
export function createVerifiedTransformersCache(
  packageId: string,
  manifest: LocalVoiceManifest = LOCAL_VOICE_MANIFEST,
): {
  match: (request: RequestInfo | URL) => Promise<Response | undefined>;
  put: (request: RequestInfo | URL, response: Response) => Promise<void>;
} {
  const pkg = getLocalVoicePackage(packageId, manifest);
  return {
    async match(request) {
      const url =
        typeof request === "string" ? request : request instanceof URL ? request.href : request.url;
      const hit = matchPackageFileUrl(pkg, url);
      if (!hit) return undefined;
      const file = await openVerifiedFile(packageId, hit);
      if (!file) return undefined;
      // Response(Blob/File) streams when the runtime supports it; avoids manual full copies.
      return new Response(file, {
        status: 200,
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(file.size),
          "X-Junban-Verified": "1",
        },
      });
    },
    async put() {
      throw new Error(
        "Junban verified model cache refuses put(); only ensureVerifiedFile may admit bytes",
      );
    },
  };
}

function matchPackageFileUrl(pkg: LocalVoicePackage, url: string): string | null {
  for (const file of pkg.files) {
    if (file.url === url) return file.path;
  }
  return matchKokoroVoicePath(pkg, url);
}
