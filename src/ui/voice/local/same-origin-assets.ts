/**
 * Same-origin URL helpers for Whisper / Transformers ORT support assets.
 *
 * These imports are only reachable from dynamic engine loaders so ordinary
 * application startup does not fetch them.
 *
 * ORT 1.22+ accepts wasmPaths as either a directory prefix string or
 * `{ mjs, wasm }` absolute URLs. Vite content-hashes filenames, so the
 * object form must point at the emitted assets.
 */

/** onnxruntime-web wasmPaths object form (hashed same-origin URLs). */
export type OrtWasmPaths = {
  readonly mjs: string;
  readonly wasm: string;
};

export type WhisperRuntimeAssets = {
  /** @deprecated Prefer ortWasmPaths — directory prefixes break under hashed builds. */
  ortWasmBaseUrl: string;
  ortWasmPaths: OrtWasmPaths;
};

function directoryOfAssetUrl(assetUrl: string): string {
  return assetUrl.replace(/[^/]+$/, "");
}

/** Resolve Whisper/transformers ORT assets shipped beside the package. */
export async function loadWhisperRuntimeAssets(): Promise<WhisperRuntimeAssets> {
  const [{ default: wasmUrl }, { default: mjsUrl }] = await Promise.all([
    import("@junban/ort-transformers-wasm?url"),
    import("@junban/ort-transformers-mjs?url"),
  ]);
  return {
    ortWasmBaseUrl: directoryOfAssetUrl(wasmUrl),
    ortWasmPaths: { mjs: mjsUrl, wasm: wasmUrl },
  };
}
