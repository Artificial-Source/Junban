import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { createRequire } from "node:module";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";

const require = createRequire(import.meta.url);

function resolveFrom(specifier: string, fromPackage: string): string {
  const parent = require.resolve(fromPackage);
  return createRequire(parent).resolve(specifier);
}

// Transitive ORT assets stay unpinned in package.json; Vite only needs absolute
// paths so dynamic voice loaders can emit same-origin URLs.
const ortVadWasm = resolveFrom("onnxruntime-web/ort-wasm-simd-threaded.wasm", "@ricky0123/vad-web");
const ortVadWasmDir = path.dirname(ortVadWasm);

const transformersRoot = path.dirname(path.dirname(require.resolve("@huggingface/transformers")));
const transformersPackageRoot = transformersRoot.endsWith(`${path.sep}dist`)
  ? path.dirname(transformersRoot)
  : transformersRoot;
const transformersOrtWasm = path.join(
  transformersPackageRoot,
  "dist",
  "ort-wasm-simd-threaded.jsep.wasm",
);
const transformersWeb = path.join(transformersPackageRoot, "dist", "transformers.web.js");

/**
 * Resolve Junban ORT asset aliases even when importers append `?url` and even
 * inside worker bundling (Rolldown may not strip queries before alias match).
 */
function junbanAssetAliasPlugin(): Plugin {
  const table: Record<string, string> = {
    "@junban/ort-vad-wasm": ortVadWasm,
    "@junban/ort-vad-wasm-dir": ortVadWasmDir,
    "@junban/ort-transformers-wasm": transformersOrtWasm,
    "@huggingface/transformers": transformersWeb,
  };
  return {
    name: "junban-asset-alias",
    enforce: "pre",
    resolveId(id) {
      const qIndex = id.indexOf("?");
      const bare = qIndex === -1 ? id : id.slice(0, qIndex);
      const query = qIndex === -1 ? "" : id.slice(qIndex);
      const target = table[bare];
      if (!target) return null;
      // Keep `?url` (and friends) so Vite's asset pipeline still runs.
      return target + query;
    },
  };
}

export default defineConfig({
  plugins: [junbanAssetAliasPlugin(), react(), tailwindcss()],
  resolve: {
    alias: {
      "@junban/ort-vad-wasm": ortVadWasm,
      "@junban/ort-vad-wasm-dir": ortVadWasmDir,
      "@junban/ort-transformers-wasm": transformersOrtWasm,
      // Always the browser build (CDN-neutralized). Avoid the Node export map.
      "@huggingface/transformers": transformersWeb,
    },
  },
  worker: {
    format: "es",
    // Worker bundles use a separate plugin pipeline; re-apply the alias fix.
    plugins: () => [junbanAssetAliasPlugin()],
  },
  build: {
    // Enables scripts/check-local-voice-assets.mjs to walk the static import graph.
    manifest: true,
  },
  optimizeDeps: {
    exclude: [
      "@huggingface/transformers",
      "@ricky0123/vad-web",
      "kokoro-js",
      "@mintplex-labs/piper-tts-web",
      "@diffusionstudio/piper-wasm",
    ],
  },
});
