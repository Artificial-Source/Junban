/**
 * @vitest-environment node
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkBuiltAssets } from "../../scripts/check-local-voice-assets.mjs";

describe("local voice production asset gate", () => {
  let dist: string;
  const entry = "assets/index-build.js";
  const startup = "assets/startup-build.js";
  const lazy = "assets/voice-build.mjs";

  function writeAsset(file: string, text: string) {
    const full = path.join(dist, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  }

  beforeEach(() => {
    dist = mkdtempSync(path.join(tmpdir(), "junban-voice-assets-"));
    writeAsset("index.html", `<script type="module" src="/${entry}"></script>`);
    writeAsset(
      ".vite/manifest.json",
      JSON.stringify({
        "index.html": {
          file: entry,
          isEntry: true,
          imports: ["startup.ts"],
          dynamicImports: ["voice.ts"],
        },
        "startup.ts": { file: startup },
        "voice.ts": { file: lazy, isDynamicEntry: true },
      }),
    );
    writeAsset(entry, 'import "./startup-build.js"; void import("./voice-build.mjs");');
    writeAsset(startup, "export {};");
    // Engine markers and pinned model URLs are allowed in deferred chunks.
    writeAsset(
      lazy,
      'export const model = "https://models.example/v1/resolve/abc123/whisper-tiny.en";',
    );
    for (const engine of ["vad", "transformers"]) {
      writeAsset(`assets/ort-wasm-simd-threaded-${engine}.mjs`, "export {};");
      writeAsset(`assets/ort-wasm-simd-threaded-${engine}.wasm`, "\0asm");
    }
  });

  afterEach(() => {
    rmSync(dist, { recursive: true, force: true });
  });

  it("accepts a build with deferred engines and both ORT asset pairs", () => {
    expect(checkBuiltAssets(dist)).toEqual([]);
  });

  it("requires production build output", () => {
    rmSync(dist, { recursive: true });
    expect(checkBuiltAssets(dist)).toContain("dist/ is required but missing; run pnpm build first");
  });

  it.each([
    ['fetch("https://cdn.jsdelivr.net/model.onnx");', "forbidden substring"],
    ['fetch("https://models.example/v1/resolve/main/model.onnx");', "mutable remote model URL"],
    ['fetch("https://models.example/v1/resolve/master/model.onnx");', "mutable remote model URL"],
    ['fetch("https://models.example/v1/resolve/latest/model.onnx");', "mutable remote model URL"],
    ['void import("onnxruntime-node");', "forbidden module"],
    ['export const moduleName = "sharp";', "forbidden module"],
    ['new Worker("https://workers.example/voice.js");', "cross-origin Worker"],
  ])("rejects %s in a deferred chunk", (snippet, diagnostic) => {
    writeAsset(lazy, snippet);
    expect(checkBuiltAssets(dist)).toEqual([
      expect.stringContaining(`voice-build.mjs: ${diagnostic}`),
    ]);
  });

  it("checks inline HTML for mutable remote model URLs", () => {
    writeAsset(
      "index.html",
      `<script type="module" src="/${entry}"></script>
<script>fetch("https://models.example/v1/resolve/latest/model.onnx")</script>`,
    );
    expect(checkBuiltAssets(dist)).toEqual([
      expect.stringContaining("index.html: mutable remote model URL"),
    ]);
  });

  it("rejects engine markers in a static dependency of the entry", () => {
    writeAsset(startup, 'export const model = "silero_vad";');
    expect(checkBuiltAssets(dist)).toEqual([
      expect.stringContaining(
        'startup-build.js: initial static graph must not contain "silero_vad"',
      ),
    ]);
  });

  it("requires an entry script reference in the HTML", () => {
    writeAsset("index.html", "<html><script>void 0;</script></html>");
    expect(checkBuiltAssets(dist)).toEqual(["dist/index.html: missing entry script src"]);
  });

  it("requires the exact entry script named in the HTML", () => {
    writeAsset("index.html", '<script type="module" src="/other/index-build.js"></script>');
    expect(checkBuiltAssets(dist)).toEqual([
      expect.stringContaining("index-build.js: missing initial script file"),
    ]);
  });

  it.each(["mjs", "wasm"])("rejects an omitted engine-specific ORT %s artifact", (ext) => {
    rmSync(path.join(dist, `assets/ort-wasm-simd-threaded-vad.${ext}`));
    expect(checkBuiltAssets(dist)).toEqual([
      expect.stringContaining(`expected both engine-specific hashed ORT .${ext} assets`),
    ]);
  });
});
