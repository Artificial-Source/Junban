#!/usr/bin/env node
/**
 * Fail-closed source + built-asset checker for local browser voice.
 *
 * Scopes:
 * - Production src boundary: no static engine imports; no package CDN defaults.
 * - Built dist: walk the Vite build manifest static import closure from each
 *   initial entry and keep engine/model code out of that closure.
 * - All shipped JS chunks and index.html: reject package CDN defaults, mutable
 *   model roots, cross-origin workers, and Node-only module imports.
 * - Built dist: require both engine-specific hashed ORT asset pairs.
 *
 * Does not scan node_modules package sources.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Patterns that must never appear in shipped browser JS. */
const SHIPPED_FORBIDDEN = ["cdn.jsdelivr.net", "cdnjs.cloudflare.com"];

const ONNX_NODE_IMPORT = /\b(?:from\s*|(?:import|require)\s*\()\s*["'`]onnxruntime-node["'`]/;
const ONNX_NODE_SUBPATH = /["']onnxruntime-node\/[^"']+["']/;
const SHARP_IMPORT = /(?:from\s+|require\(\s*)["']sharp["']/;
const SHARP_LITERAL = /["']sharp["']/;
const MUTABLE_REMOTE_URL = /https?:\/\/[^"'`\s]+\/resolve\/(?:main|master|latest)\//;

const CROSS_ORIGIN_WORKER = /new\s+Worker\s*\(\s*[`'"]https?:\/\//;

const ENGINE_PACKAGE_NAMES = ["@huggingface/transformers", "@ricky0123/vad-web"];

const BOUNDARY_SOURCE_FILES = [
  "src/ui/voice/local/index.ts",
  "src/ui/voice/local/manifest.ts",
  "src/ui/voice/local/verify-fetch.ts",
  "src/ui/voice/local/types.ts",
  "src/ui/voice/local/worker-host.ts",
  "src/ui/voice/local/worker-client.ts",
  "src/ui/voice/local/protocol.ts",
  "src/ui/voice/local/engine-status.ts",
  "src/ui/voice/local/workers/worker-runtime.ts",
  "src/ui/voice/local/redirect-policy.ts",
  "src/ui/voice/local/opfs-store.ts",
  "src/ui/voice/local/download-gate.ts",
  "src/ui/voice/local/sha256.ts",
  "src/ui/voice/local/verified-model-cache.ts",
];

const WASM_SENTINEL = "/__junban_local_voice_wasm_unconfigured__/";

const ENGINE_MARKERS = [
  ...ENGINE_PACKAGE_NAMES,
  "whisper-tiny.en",
  "Kokoro-82M",
  "silero_vad",
  "cmudict-en-us",
  "ort-wasm-simd-threaded",
  "junban-local-voice",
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
    if (entry.isDirectory()) walk(full, visit);
  }
}

function rel(full) {
  return path.relative(root, full);
}

function read(full) {
  return fs.readFileSync(full, "utf8");
}

function checkShippedCode(errors, label, text, sharpPattern) {
  for (const needle of SHIPPED_FORBIDDEN) {
    if (text.includes(needle)) {
      errors.push(`${label}: forbidden substring "${needle}"`);
    }
  }
  if (ONNX_NODE_IMPORT.test(text) || ONNX_NODE_SUBPATH.test(text)) {
    errors.push(`${label}: forbidden module "onnxruntime-node"`);
  }
  if (sharpPattern.test(text)) {
    errors.push(`${label}: forbidden module "sharp"`);
  }
  const mutableUrl = MUTABLE_REMOTE_URL.exec(text);
  if (mutableUrl) {
    errors.push(`${label}: mutable remote model URL (${mutableUrl[0]})`);
  }
  if (CROSS_ORIGIN_WORKER.test(text)) {
    errors.push(`${label}: cross-origin Worker constructor`);
  }
}

function checkEngineMarkers(errors, label, text) {
  for (const marker of ENGINE_MARKERS) {
    if (text.includes(marker)) {
      errors.push(`${label}: initial static graph must not contain "${marker}"`);
    }
  }
  if (text.includes(WASM_SENTINEL)) {
    errors.push(`${label}: initial static graph must not contain wasm sentinel`);
  }
}

function checkSources(errors) {
  // Public boundary source must not statically import engines or CDN defaults.
  for (const relPath of BOUNDARY_SOURCE_FILES) {
    const full = path.join(root, relPath);
    if (!fs.existsSync(full)) {
      errors.push(`missing boundary source ${relPath}`);
      continue;
    }
    const text = read(full);
    for (const needle of SHIPPED_FORBIDDEN) {
      if (text.includes(needle)) {
        errors.push(`${relPath}: forbidden CDN host`);
      }
    }
    for (const pkg of ENGINE_PACKAGE_NAMES) {
      const staticFrom = new RegExp(
        `from\\s+["']${pkg.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\$&")}["']`,
      );
      if (staticFrom.test(text)) {
        errors.push(`${relPath}: static import of ${pkg}`);
      }
    }
  }

  // Production src (excluding tests) must not embed package CDN defaults.
  walk(path.join(root, "src"), (full, entry) => {
    if (!entry.isFile()) return;
    if (!/\.([cm]?[jt]sx?)$/.test(entry.name)) return;
    if (/\.test\.[cm]?[jt]sx?$/.test(entry.name)) return;
    if (entry.name === "opfs-mock.ts") return;
    const text = read(full);
    for (const needle of SHIPPED_FORBIDDEN) {
      if (text.includes(needle)) {
        errors.push(`${rel(full)}: forbidden CDN host in production source`);
      }
    }
  });

  const pkg = JSON.parse(read(path.join(root, "package.json")));
  const deps = pkg.dependencies ?? {};
  const expected = {
    "@huggingface/transformers": "4.3.2",
    "@ricky0123/vad-web": "0.0.31",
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
}

/** @param {string} distDir */
export function checkBuiltAssets(distDir) {
  if (!fs.statSync(distDir, { throwIfNoEntry: false })?.isDirectory()) {
    return ["dist/ is required but missing; run pnpm build first"];
  }

  const errors = [];
  const initialFiles = new Set();
  const indexHtmlPath = path.join(distDir, "index.html");
  if (!fs.existsSync(indexHtmlPath)) {
    errors.push("dist/index.html missing after build");
  } else {
    const html = read(indexHtmlPath);
    checkShippedCode(errors, "dist/index.html", html, SHARP_IMPORT);
    checkEngineMarkers(errors, "dist/index.html", html);
    for (const [, , src] of html.matchAll(/<script\b[^>]*\s+src\s*=\s*(["'])([^"']+)\1/gi)) {
      initialFiles.add(path.join(distDir, src.replace(/^\//, "")));
    }
    if (!initialFiles.size) errors.push("dist/index.html: missing entry script src");
  }

  const manifestPath = path.join(distDir, ".vite", "manifest.json");
  const resolvedManifest = fs.existsSync(manifestPath)
    ? manifestPath
    : path.join(distDir, "manifest.json");
  if (!fs.existsSync(resolvedManifest)) {
    errors.push("dist Vite manifest missing; enable build.manifest and rebuild");
  } else {
    const manifest = JSON.parse(read(resolvedManifest));
    const visited = new Set();

    function addClosure(key) {
      if (visited.has(key)) return;
      visited.add(key);
      const entry = manifest[key];
      if (!entry?.file) {
        errors.push(`dist Vite manifest: missing initial chunk ${key}`);
        return;
      }
      if (/\.m?js$/.test(entry.file)) initialFiles.add(path.join(distDir, entry.file));
      // Follow static imports only; dynamic imports may contain the voice engines.
      for (const dep of entry.imports ?? []) addClosure(dep);
    }

    for (const [key, entry] of Object.entries(manifest)) {
      if (
        entry.isEntry ||
        (entry.isDynamicEntry === false && entry.src?.endsWith("index.html")) ||
        initialFiles.has(path.join(distDir, entry.file))
      ) {
        addClosure(key);
      }
    }
  }

  const ort = { mjs: new Set(), wasm: new Set() };
  const labelFor = (file) => `dist/${path.relative(distDir, file)}`;
  walk(distDir, (full, entry) => {
    if (!entry.isFile()) return;
    const ortAsset = entry.name.match(/^ort-wasm-simd-threaded-[A-Za-z0-9_-]+\.(mjs|wasm)$/);
    if (ortAsset) ort[ortAsset[1]].add(entry.name);
    if (!/\.m?js$/.test(entry.name)) return;

    const label = labelFor(full);
    const text = read(full);
    checkShippedCode(errors, label, text, SHARP_LITERAL);
    if (initialFiles.delete(full)) checkEngineMarkers(errors, label, text);
  });

  for (const file of initialFiles) {
    errors.push(`${labelFor(file)}: missing initial script file`);
  }
  // VAD and Transformers use distinct ORT builds; each needs its own glue and WASM.
  for (const [ext, names] of Object.entries(ort)) {
    if (names.size < 2) {
      errors.push(
        `dist/: expected both engine-specific hashed ORT .${ext} assets, found ${names.size}`,
      );
    }
  }
  return errors;
}

function main() {
  const errors = [];
  checkSources(errors);
  errors.push(...checkBuiltAssets(path.join(root, "dist")));

  if (errors.length > 0) {
    console.error("Local voice asset check failed:\n");
    for (const error of errors) {
      console.error(`  ${error}`);
    }
    process.exit(1);
  }
  console.log("Local voice asset check passed.");
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
