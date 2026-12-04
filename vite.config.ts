import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { defineConfig, type Plugin } from "vite";

const require = createRequire(import.meta.url);
const projectRoot = path.dirname(fileURLToPath(import.meta.url));

function resolveFrom(specifier: string, fromPackage: string): string {
  const parent = require.resolve(fromPackage);
  return createRequire(parent).resolve(specifier);
}

// Resolve assets from the same ORT installations as the engine imports; the
// Transformers runtime differs from the shared Piper/VAD runtime.
const ortVadWasm = resolveFrom("onnxruntime-web/ort-wasm-simd-threaded.wasm", "@ricky0123/vad-web");
const ortVadMjs = resolveFrom("onnxruntime-web/ort-wasm-simd-threaded.mjs", "@ricky0123/vad-web");
const ortVadWasmDir = path.dirname(ortVadWasm);

const transformersPackage = "@huggingface/transformers";
const transformersWeb = path.join(
  path.dirname(require.resolve(transformersPackage)),
  "transformers.web.js",
);
const transformersOrtWasm = resolveFrom(
  "onnxruntime-web/ort-wasm-simd-threaded.wasm",
  transformersPackage,
);
const transformersOrtMjs = resolveFrom(
  "onnxruntime-web/ort-wasm-simd-threaded.mjs",
  transformersPackage,
);

/**
 * Rolldown does not reliably apply string aliases when the import carries `?url`
 * for absolute binary/asset paths. Force those junban asset ids to `path?url`.
 */
function junbanBinaryAssetUrls(): Plugin {
  const assets = new Map<string, string>([
    ["@junban/ort-vad-wasm", ortVadWasm],
    ["@junban/ort-vad-mjs", ortVadMjs],
    ["@junban/ort-transformers-wasm", transformersOrtWasm],
    ["@junban/ort-transformers-mjs", transformersOrtMjs],
  ]);
  return {
    name: "junban-binary-asset-urls",
    enforce: "pre",
    resolveId(id) {
      const q = id.indexOf("?");
      const bare = q === -1 ? id : id.slice(0, q);
      const target = assets.get(bare);
      if (!target) return null;
      // Always emit as a URL string — wasm binaries and ORT mjs glue, not app modules.
      return `${target}?url`;
    },
  };
}

// Keep compression off the serving path. Hashed URLs still have an identity
// representation for clients that don't advertise gzip.
function compressedWebAssets(): Plugin {
  return {
    name: "junban-compressed-web-assets",
    apply: (_, { command, mode }) => command === "build" && mode !== "qa",
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        // Walk only static entry imports, not optional voice/AI workers or lazy views.
        const startup = new Set(
          Object.values(bundle)
            .filter((file) => file.type === "chunk" && file.isEntry)
            .map((file) => file.fileName),
        );
        for (const name of startup) {
          const file = bundle[name];
          if (!file) continue;
          if (file.type === "chunk") {
            for (const dependency of file.imports) startup.add(dependency);
            for (const css of file.viteMetadata?.importedCss ?? []) startup.add(css);
          }
          if (!/\.(js|css)$/.test(name)) continue;
          const source = file.type === "chunk" ? file.code : file.source;
          if (source.length < 1024) continue;
          this.emitFile({
            type: "asset",
            fileName: `${file.fileName}.gz`,
            source: gzipSync(source),
          });
        }
      },
    },
  };
}

export const sharedViteConfig = defineConfig({
  plugins: [react(), tailwindcss(), junbanBinaryAssetUrls(), compressedWebAssets()],
  resolve: {
    alias: {
      "@junban/ort-vad-wasm": ortVadWasm,
      "@junban/ort-vad-mjs": ortVadMjs,
      "@junban/ort-vad-wasm-dir": ortVadWasmDir,
      "@junban/ort-transformers-wasm": transformersOrtWasm,
      "@junban/ort-transformers-mjs": transformersOrtMjs,
      // Always the browser build (CDN-neutralized). Avoid the Node export map.
      "@huggingface/transformers": transformersWeb,
    },
  },
  worker: {
    format: "es",
    // Worker builds use a separate pipeline; without this plugin the
    // `@junban/ort-*-wasm?url` ids fail to resolve inside engine workers.
    plugins: () => [junbanBinaryAssetUrls()],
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

export default defineConfig(({ mode }) => {
  const qa = mode === "qa";
  return {
    ...sharedViteConfig,
    root: qa ? path.join(projectRoot, "tests/harness") : projectRoot,
    publicDir: path.join(projectRoot, "public"),
    // This is a compile-time boundary, not a user-configurable env variable.
    define: { __JUNBAN_QA__: JSON.stringify(qa) },
    build: {
      ...sharedViteConfig.build,
      outDir: path.join(projectRoot, qa ? "target/qa-web" : "dist"),
      ...(qa
        ? { emptyOutDir: true }
        : {
            rolldownOptions: {
              input: {
                main: path.join(projectRoot, "index.html"),
                capture: path.join(projectRoot, "capture.html"),
              },
            },
          }),
    },
  };
});
