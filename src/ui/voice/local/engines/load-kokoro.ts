/**
 * Dynamic-only Kokoro engine loader.
 * kokoro-js is imported only inside functions.
 */

import { getLocalVoicePackage } from "../manifest.ts";
import { loadKokoroRuntimeAssets } from "../same-origin-assets.ts";
import { fetchVerifiedFile, fetchVerifiedPackage } from "../verify-fetch.ts";

export const KOKORO_PACKAGE_ID = "kokoro-82m-v1-q8";

export type KokoroLoadOptions = {
  signal?: AbortSignal;
};

export type KokoroEngineHandle = {
  readonly packageId: string;
  readonly modelId: string;
  readonly revision: string;
  dispose: () => void;
};

/**
 * Verify/cache Kokoro weights and prepare the engine module with same-origin ORT.
 * Voice style bytes are also seeded into the Cache API key the patched package reads.
 */
export async function loadKokoroEngine(
  options: KokoroLoadOptions = {},
): Promise<KokoroEngineHandle> {
  const pkg = getLocalVoicePackage(KOKORO_PACKAGE_ID);
  const assets = await loadKokoroRuntimeAssets();
  await fetchVerifiedPackage(KOKORO_PACKAGE_ID, { signal: options.signal });

  // Seed the voice style cache entry expected by kokoro-js after the Junban patch.
  const voice = await fetchVerifiedFile(KOKORO_PACKAGE_ID, "voices/af_heart.bin", {
    signal: options.signal,
  });
  if (typeof caches !== "undefined") {
    const cache = await caches.open("kokoro-voices");
    const patchedVoiceUrl = `https://huggingface.co/${pkg.repo}/resolve/junban-blocked/voices/af_heart.bin`;
    await cache.put(
      new Request(patchedVoiceUrl, { credentials: "omit" }),
      new Response(voice.bytes.slice(0), {
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(voice.bytes.byteLength),
        },
      }),
    );
  }

  const kokoro = await import("kokoro-js");
  // Prefer the web build's env bridge when present.
  if (kokoro.env && typeof kokoro.env === "object") {
    const env = kokoro.env as { wasmPaths?: string };
    env.wasmPaths = assets.ortWasmBaseUrl;
  }

  return {
    packageId: pkg.id,
    modelId: pkg.repo,
    revision: pkg.revision,
    dispose: () => {
      // Model instances are owned by later waves.
    },
  };
}

export async function importKokoroPackage(): Promise<typeof import("kokoro-js")> {
  return import("kokoro-js");
}
