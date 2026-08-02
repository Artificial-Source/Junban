import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig } from "vite";
import baseConfig from "../../vite.config.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir =
  process.env.JUNBAN_VOICE_PROBE_OUT?.trim() ||
  path.resolve(here, "../../.tmp/deferred-voice-probe");

/**
 * Dedicated multi-entry build that forces every deferred local-voice artifact
 * through Vite. Output is temporary and cleaned by the asset checker.
 */
export default mergeConfig(
  baseConfig,
  defineConfig({
    root: here,
    build: {
      outDir,
      emptyOutDir: true,
      manifest: true,
      rollupOptions: {
        input: path.resolve(here, "index.html"),
      },
    },
  }),
);
