import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { viteStaticCopy } from "vite-plugin-static-copy";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { apiPlugin } from "./vite-api-plugin.js";
import { isLoopbackAddress } from "./src/config/api-exposure.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// When VITE_USE_BACKEND=true (e.g. `pnpm dev:full`), the standalone Hono API
// server is running separately on port 4822. In that mode we skip the inline
// apiPlugin and proxy /api requests to it instead.
const useBackend = process.env.VITE_USE_BACKEND === "true";
const backendPort = process.env.API_PORT ?? "4822";
const backendHost =
  process.env.API_HOST && process.env.API_HOST !== "0.0.0.0" ? process.env.API_HOST : "localhost";
const backendTargetHost = backendHost.includes(":") ? `[${backendHost}]` : backendHost;
const backendTarget = `http://${backendTargetHost}:${backendPort}`;

function rejectNonLoopbackUnauthenticatedApiProxy(
  req: { socket?: { remoteAddress?: string } },
  res: {
    writeHead: (statusCode: number, headers?: Record<string, string>) => void;
    end: (body?: string) => void;
  },
): false | undefined {
  if (process.env.API_TOKEN || isLoopbackAddress(req.socket?.remoteAddress)) return undefined;

  res.writeHead(403, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "API_TOKEN is required for non-loopback dev API access" }));
  return false;
}

const NON_CRITICAL_MODULEPRELOAD_MARKERS = [
  "ai-vendors",
  "ai-adapters",
  "animations",
  "dnd-kit",
  "virtualizer",
  "markdown",
  "ai-chat",
  "aichat",
  "pluginview",
  "project",
  "completed",
  "cancelled",
  "someday",
  "stats",
  "matrix",
  "calendar",
  "filterslabels",
  "filterview",
  "taskpage",
  "dopaminemenu",
];

function isNonCriticalModulePreload(dep: string): boolean {
  const fileName = dep.split("/").pop()?.toLowerCase() ?? dep.toLowerCase();
  return NON_CRITICAL_MODULEPRELOAD_MARKERS.some(
    (marker) =>
      fileName.includes(`${marker}-`) ||
      fileName.startsWith(`${marker}.`) ||
      fileName === `${marker}.js`,
  );
}

export default defineConfig(({ command }) => ({
  plugins: [
    tailwindcss(),
    react(),
    ...(command === "serve" && !useBackend ? [apiPlugin()] : []),
    viteStaticCopy({
      targets: [
        {
          src: "node_modules/@ricky0123/vad-web/dist/vad.worklet.bundle.min.js",
          dest: "",
          rename: { stripBase: true },
        },
        {
          src: "node_modules/@ricky0123/vad-web/dist/*.onnx",
          dest: "",
          rename: { stripBase: true },
        },
        {
          src: "node_modules/onnxruntime-web/dist/*.wasm",
          dest: "",
          rename: { stripBase: true },
        },
      ],
    }),
  ],
  server: {
    ...(useBackend
      ? {
          proxy: {
            "/api": {
              target: backendTarget,
              changeOrigin: true,
              bypass: rejectNonLoopbackUnauthenticatedApiProxy,
            },
          },
        }
      : {}),
    watch: {
      ignored: ["**/src-tauri/target/**"],
    },
  },
  resolve: {
    alias: {
      "@": "/src",
      // kokoro-js default entry imports Node.js-only modules (path, fs/promises).
      // Point to the self-contained web build for browser/worker compatibility.
      "kokoro-js": path.resolve(__dirname, "node_modules/kokoro-js/dist/kokoro.web.js"),
    },
  },
  worker: {
    format: "es",
  },
  build: {
    target: "es2022",
    modulePreload: {
      resolveDependencies: (_filename, deps, { hostType }) => {
        if (hostType !== "html") {
          return deps;
        }

        return deps.filter((dep) => !isNonCriticalModulePreload(dep));
      },
    },
    rollupOptions: {
      external: ["better-sqlite3"],
      output: {
        manualChunks(id) {
          if (id.includes("node_modules")) {
            if (
              id.includes("/react/") ||
              id.includes("/react-dom/") ||
              id.includes("/scheduler/")
            ) {
              return "vendor-react";
            }
            if (id.includes("framer-motion")) {
              return "animations";
            }
            if (id.includes("@dnd-kit")) {
              return "dnd-kit";
            }
            if (id.includes("@tanstack/react-virtual")) {
              return "virtualizer";
            }
            if (id.includes("react-markdown") || id.includes("remark-gfm")) {
              return "markdown";
            }
            if (id.includes("@anthropic-ai/sdk") || id.includes("/openai/")) {
              return "ai-vendors";
            }
            if (id.includes("chrono-node")) {
              return "date-parser";
            }
            if (id.includes("/yaml/")) {
              return "yaml-parser";
            }
            if (
              id.includes("sql.js") ||
              id.includes("drizzle-orm/sql-js") ||
              id.includes("drizzle-orm/sqlite-core")
            ) {
              return "web-db";
            }
            if (id.includes("@tauri-apps/")) {
              return "tauri-runtime";
            }
            if (id.includes("lucide-react")) {
              return "icons";
            }
          }

          if (id.includes("/src/ai/tools/")) {
            return "ai-tools";
          }

          if (id.includes("/src/utils/logger.")) {
            return "app-utils";
          }

          if (id.includes("/src/ai/provider/adapters/")) {
            return "ai-adapters";
          }

          return undefined;
        },
      },
    },
  },
  optimizeDeps: {
    exclude: ["sql.js", "@mintplex-labs/piper-tts-web", "onnxruntime-web"],
    // esbuild 0.28 cannot transform dependency destructuring for Vite's
    // default Safari 14 target. Preserve every default target while moving
    // only Safari to the first compatible point release (14.1).
    esbuildOptions: {
      target: ["chrome87", "edge88", "es2020", "firefox78", "safari14.1"],
    },
  },
}));
