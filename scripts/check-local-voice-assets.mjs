#!/usr/bin/env node
/**
 * Fail-closed source + built-asset checker for Phase 6 local browser voice.
 *
 * Rejects mutable model roots, package CDN defaults, cross-origin workers,
 * and Node-only ORT/image packages in shipped runtime chunks. Also verifies
 * the public local-voice boundary does not statically import engine packages
 * and that the Vite initial graph stays free of local engine/model code.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const errors = [];

const FORBIDDEN_SUBSTRINGS = [
  "cdn.jsdelivr.net",
  "cdnjs.cloudflare.com",
  "resolve/main",
  "onnxruntime-node",
];

// Quoted module forms only — avoids false positives on comments like "toSharp".
const FORBIDDEN_MODULE_PATTERNS = [
  /["']sharp["']/,
  /["']onnxruntime-node["']/,
  /from\s+["']sharp["']/,
  /require\(\s*["']sharp["']\s*\)/,
];

const CROSS_ORIGIN_WORKER = /new\s+Worker\s*\(\s*[`'"]https?:\/\//;

const ENGINE_PACKAGE_NAMES = [
  "@huggingface/transformers",
  "@ricky0123/vad-web",
  "kokoro-js",
  "@mintplex-labs/piper-tts-web",
  "@diffusionstudio/piper-wasm",
];

const BOUNDARY_SOURCE_FILES = [
  "src/ui/voice/local/index.ts",
  "src/ui/voice/local/manifest.ts",
  "src/ui/voice/local/verify-fetch.ts",
  "src/ui/voice/local/types.ts",
  "src/ui/voice/local/worker-host.ts",
];

const ENGINE_MARKERS = [
  ...ENGINE_PACKAGE_NAMES,
  "whisper-tiny.en",
  "Kokoro-82M",
  "piper-tts-web",
  "silero_vad",
  "ort-wasm-simd-threaded",
  "piper_phonemize",
];

/**
 * @param {string} dir
 * @param {(full: string, entry: fs.Dirent) => void} visit
 */
function walk(dir, visit) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    visit(full, entry);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "target") continue;
      walk(full, visit);
    }
  }
}

function rel(full) {
  return path.relative(root, full);
}

function read(full) {
  return fs.readFileSync(full, "utf8");
}

function checkText(label, text, { allowEngineMarkers = true } = {}) {
  for (const needle of FORBIDDEN_SUBSTRINGS) {
    if (text.includes(needle)) {
      errors.push(`${label}: forbidden substring "${needle}"`);
    }
  }
  for (const pattern of FORBIDDEN_MODULE_PATTERNS) {
    if (pattern.test(text)) {
      errors.push(`${label}: forbidden module pattern ${pattern}`);
    }
  }
  if (CROSS_ORIGIN_WORKER.test(text)) {
    errors.push(`${label}: cross-origin Worker constructor`);
  }
  if (!allowEngineMarkers) {
    for (const marker of ENGINE_MARKERS) {
      if (text.includes(marker)) {
        errors.push(`${label}: initial/runtime entry must not contain "${marker}"`);
      }
    }
  }
}

// 1) Public boundary source must not statically import engines.
for (const relPath of BOUNDARY_SOURCE_FILES) {
  const full = path.join(root, relPath);
  if (!fs.existsSync(full)) {
    errors.push(`missing boundary source ${relPath}`);
    continue;
  }
  const text = read(full);
  checkText(relPath, text, { allowEngineMarkers: true });
  for (const pkg of ENGINE_PACKAGE_NAMES) {
    const staticFrom = new RegExp(
      `from\\s+["']${pkg.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\$&")}["']`,
    );
    if (staticFrom.test(text)) {
      errors.push(`${relPath}: static import of ${pkg}`);
    }
  }
}

// 2) Production source under src/ may not embed package CDN defaults or
// mutable model roots. Tests may mention the forbidden tokens while asserting rejection.
walk(path.join(root, "src"), (full, entry) => {
  if (!entry.isFile()) return;
  if (!/\.([cm]?[jt]sx?|json|css|html)$/.test(entry.name)) return;
  if (/\.test\.[cm]?[jt]sx?$/.test(entry.name)) return;
  checkText(rel(full), read(full), { allowEngineMarkers: true });
});

// 3) package.json must pin the four engine packages exactly and must not
//    directly depend on onnxruntime-web.
const pkg = JSON.parse(read(path.join(root, "package.json")));
const deps = pkg.dependencies ?? {};
const expected = {
  "@huggingface/transformers": "3.8.1",
  "@ricky0123/vad-web": "0.0.30",
  "kokoro-js": "1.2.1",
  "@mintplex-labs/piper-tts-web": "1.0.4",
};
for (const [name, version] of Object.entries(expected)) {
  if (deps[name] !== version) {
    errors.push(`package.json: expected ${name}@${version}, found ${deps[name] ?? "(missing)"}`);
  }
}
if (Object.prototype.hasOwnProperty.call(deps, "onnxruntime-web")) {
  errors.push("package.json: direct onnxruntime-web dependency is forbidden");
}
if (Object.prototype.hasOwnProperty.call(deps, "onnxruntime-node")) {
  errors.push("package.json: onnxruntime-node must not be a direct dependency");
}
if (Object.prototype.hasOwnProperty.call(deps, "sharp")) {
  errors.push("package.json: sharp must not be a direct dependency");
}

// 4) Built assets, when present, must stay clean.
const distDir = path.join(root, "dist");
if (fs.existsSync(distDir)) {
  /** @type {string[]} */
  const jsAssets = [];
  walk(distDir, (full, entry) => {
    if (!entry.isFile()) return;
    if (!/\.([cm]?js|mjs|css|html|map)$/.test(entry.name)) return;
    const text = read(full);
    const relative = rel(full);
    // Source maps may quote original paths; still forbid CDN/mutable model roots.
    checkText(relative, text, { allowEngineMarkers: true });
    if (/\.([cm]?js|mjs)$/.test(entry.name)) {
      jsAssets.push(full);
    }
  });

  // Initial entry chunks: index.html script tags and their immediate imports
  // must not contain local engine/model code.
  const indexHtmlPath = path.join(distDir, "index.html");
  if (fs.existsSync(indexHtmlPath)) {
    const indexHtml = read(indexHtmlPath);
    checkText("dist/index.html", indexHtml, { allowEngineMarkers: false });
    const scriptSrcs = [...indexHtml.matchAll(/<script[^>]+src=["']([^"']+)["']/g)].map(
      (match) => match[1],
    );
    for (const src of scriptSrcs) {
      const assetPath = path.join(distDir, src.replace(/^\//, ""));
      if (!fs.existsSync(assetPath)) {
        errors.push(`dist/index.html references missing script ${src}`);
        continue;
      }
      checkText(rel(assetPath), read(assetPath), { allowEngineMarkers: false });
    }
  } else {
    errors.push("dist/index.html missing after build");
  }

  // Any shipped chunk still must not reintroduce Piper CDN defaults.
  for (const full of jsAssets) {
    const text = read(full);
    if (text.includes("diffusionstudio/piper-voices/resolve/main")) {
      errors.push(`${rel(full)}: piper mutable resolve/main URL`);
    }
  }
} else if (process.argv.includes("--require-dist")) {
  errors.push("dist/ is required but missing; run pnpm build first");
}

if (errors.length > 0) {
  console.error("Local voice asset check failed:\n");
  for (const error of errors) {
    console.error(`  ${error}`);
  }
  process.exit(1);
}

console.log("Local voice asset check passed.");
