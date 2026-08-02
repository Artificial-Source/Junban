/**
 * Dynamic-only Whisper engine loader.
 *
 * Static importers of this module must not exist outside the local-voice
 * boundary. The @huggingface/transformers package is imported only inside
 * functions so ordinary application module evaluation stays free of engine code.
 */

import { getLocalVoicePackage } from "../manifest.ts";
import { loadWhisperRuntimeAssets } from "../same-origin-assets.ts";
import { fetchVerifiedPackage } from "../verify-fetch.ts";

export const WHISPER_PACKAGE_ID = "whisper-tiny.en-q4";

export type WhisperLoadOptions = {
  signal?: AbortSignal;
  onProgress?: (loadedFiles: number, totalFiles: number) => void;
};

export type WhisperEngineHandle = {
  readonly packageId: string;
  readonly modelId: string;
  readonly revision: string;
  /** Dispose retained engine state. Does not delete verified model cache. */
  dispose: () => void;
};

/**
 * Ensure Whisper model bytes are verified/cached and the engine module can load
 * with same-origin ORT assets. Full inference wiring arrives in a later wave.
 */
export async function loadWhisperEngine(
  options: WhisperLoadOptions = {},
): Promise<WhisperEngineHandle> {
  const pkg = getLocalVoicePackage(WHISPER_PACKAGE_ID);
  const assets = await loadWhisperRuntimeAssets();

  let completed = 0;
  await fetchVerifiedPackage(WHISPER_PACKAGE_ID, {
    signal: options.signal,
    onProgress: () => {
      // progress is per-byte; expose coarse file completions via verified package loop below
    },
  });
  // Re-fetch is cache-hit only; count files for callers that show install UI later.
  completed = pkg.files.length;
  options.onProgress?.(completed, pkg.files.length);

  const transformers = await import("@huggingface/transformers");
  transformers.env.allowRemoteModels = true;
  transformers.env.useBrowserCache = false;
  const onnxWasm = transformers.env.backends.onnx?.wasm;
  if (!onnxWasm) {
    throw new Error("transformers ONNX wasm backend is unavailable");
  }
  onnxWasm.wasmPaths = assets.ortWasmBaseUrl;

  return {
    packageId: pkg.id,
    modelId: pkg.repo,
    revision: pkg.revision,
    dispose: () => {
      // Pipeline instances are created by later waves; nothing retained yet.
    },
  };
}

/** Worker entry helper used by the dedicated whisper worker. */
export async function importWhisperPackage(): Promise<typeof import("@huggingface/transformers")> {
  return import("@huggingface/transformers");
}
