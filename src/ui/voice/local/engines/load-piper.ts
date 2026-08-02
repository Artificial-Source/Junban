/**
 * Dynamic-only Piper engine loader.
 *
 * Never calls the package download() path. Verified bytes are written into the
 * OPFS keys the patched @mintplex-labs/piper-tts-web package reads, and all
 * wasm/ORT assets are same-origin.
 */

import { getLocalVoicePackage } from "../manifest.ts";
import { loadPiperRuntimeAssets } from "../same-origin-assets.ts";
import { fetchVerifiedPackage } from "../verify-fetch.ts";

export const PIPER_PACKAGE_ID = "piper-en_US-hfc_female-medium";
export const PIPER_VOICE_ID = "en_US-hfc_female-medium";

/** Must match the patched package HF_BASE + PATH_MAP filename keys. */
const PIPER_OPFS_URL_ROOT =
  "https://huggingface.co/rhasspy/piper-voices/resolve/junban-blocked/en/en_US/hfc_female/medium";

export type PiperLoadOptions = {
  signal?: AbortSignal;
};

export type PiperEngineHandle = {
  readonly packageId: string;
  readonly voiceId: string;
  readonly revision: string;
  readonly wasmPaths: {
    onnxWasm: string;
    piperData: string;
    piperWasm: string;
  };
  dispose: () => void;
};

async function writePiperOpfs(fileName: string, bytes: ArrayBuffer): Promise<void> {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle("piper", { create: true });
  const handle = await dir.getFileHandle(fileName, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(bytes);
  } finally {
    await writable.close();
  }
}

/**
 * Seed OPFS using the same final path segment keys the patched package stores.
 * The package refuses network fallback when these entries are missing.
 */
export async function seedPiperVerifiedOpfs(options: PiperLoadOptions = {}): Promise<void> {
  const verified = await fetchVerifiedPackage(PIPER_PACKAGE_ID, {
    signal: options.signal,
  });
  for (const file of verified) {
    const baseName = file.filePath.split("/").at(-1);
    if (!baseName || baseName === "MODEL_CARD") continue;
    await writePiperOpfs(baseName, file.bytes);
  }
}

export async function loadPiperEngine(options: PiperLoadOptions = {}): Promise<PiperEngineHandle> {
  const pkg = getLocalVoicePackage(PIPER_PACKAGE_ID);
  const assets = await loadPiperRuntimeAssets();
  await seedPiperVerifiedOpfs(options);

  // Import only after OPFS is seeded and wasm paths are known.
  await import("@mintplex-labs/piper-tts-web");

  return {
    packageId: pkg.id,
    voiceId: PIPER_VOICE_ID,
    revision: pkg.revision,
    wasmPaths: {
      onnxWasm: assets.onnxWasmBaseUrl,
      piperData: assets.piperDataUrl,
      piperWasm: assets.piperWasmUrl,
    },
    dispose: () => {
      // Session lifetime is owned by later waves.
    },
  };
}

export async function importPiperPackage(): Promise<typeof import("@mintplex-labs/piper-tts-web")> {
  return import("@mintplex-labs/piper-tts-web");
}

/** Expose the OPFS URL root for tests that assert the blocked revision path. */
export function piperOpfsUrlRootForTests(): string {
  return PIPER_OPFS_URL_ROOT;
}
