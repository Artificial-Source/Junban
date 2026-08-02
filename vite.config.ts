import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { createRequire } from "node:module";
import path from "node:path";
import { defineConfig } from "vite";

const require = createRequire(import.meta.url);

function resolveFrom(specifier: string, fromPackage: string): string {
  const parent = require.resolve(fromPackage);
  return createRequire(parent).resolve(specifier);
}

// Transitive ORT assets stay unpinned in package.json; Vite only needs absolute
// paths so dynamic voice loaders can emit same-origin URLs.
const ortVadWasm = resolveFrom("onnxruntime-web/ort-wasm-simd-threaded.wasm", "@ricky0123/vad-web");
const ortVadWasmDir = path.dirname(ortVadWasm);

const transformersRoot = path.dirname(
  // package.json is not exported; resolve the package entry then climb to root.
  path.dirname(require.resolve("@huggingface/transformers")),
);
// In Node, the package entry is the .node.cjs build under dist/. Climb one more
// level when needed so we land on the package root that contains dist/*.wasm.
const transformersPackageRoot = transformersRoot.endsWith(`${path.sep}dist`)
  ? path.dirname(transformersRoot)
  : transformersRoot;
const transformersOrtWasm = path.join(
  transformersPackageRoot,
  "dist",
  "ort-wasm-simd-threaded.jsep.wasm",
);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      // Browser-local voice loaders import these aliases only from dynamic paths.
      "@junban/ort-vad-wasm": ortVadWasm,
      "@junban/ort-vad-wasm-dir": ortVadWasmDir,
      "@junban/ort-transformers-wasm": transformersOrtWasm,
    },
  },
  worker: {
    format: "es",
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
