#!/usr/bin/env node
/**
 * Fail-closed source + built-asset checker for Phase 6 local browser voice.
 *
 * Scopes:
 * - Production src boundary: no static engine imports; no package CDN defaults.
 * - Built dist: walk the Vite build manifest static import closure from each
 *   initial entry and keep engine/model code out of that closure.
 * - Dedicated deferred voice probe build: force every loader/worker/package/
 *   support artifact through Vite, require an exact inventory, and reject
 *   CDN/mutable roots, Node/native imports, cross-origin workers, or missing
 *   probe chunks. Probe output is temporary and always cleaned up.
 * - All shipped JS chunks: reject package CDN defaults, mutable Piper roots,
 *   cross-origin workers, and real Node-only module imports.
 *
 * Does not scan node_modules package sources (except via the probe build).
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(__filename), "..");
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

/** Patterns that must never appear in shipped browser JS or probe output. */
export const SHIPPED_FORBIDDEN = [
  "cdn.jsdelivr.net",
  "cdnjs.cloudflare.com",
  "diffusionstudio/piper-voices/resolve/main",
  "huggingface.co/diffusionstudio/piper-voices/resolve/main",
  "resolve/main/voices",
  "resolve/junban-blocked",
];

export const SHIPPED_MODULE_PATTERNS = [
  /from\s+["']onnxruntime-node["']/,
  /require\(\s*["']onnxruntime-node["']\s*\)/,
  /from\s+["']sharp["']/,
  /require\(\s*["']sharp["']\s*\)/,
  /["']onnxruntime-node\/[^"']+["']/,
];

export const CROSS_ORIGIN_WORKER = /new\s+Worker\s*\(\s*[`'"]https?:\/\//;

export const ENGINE_PACKAGE_NAMES = [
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
  "src/ui/voice/local/redirect-policy.ts",
  "src/ui/voice/local/opfs-store.ts",
  "src/ui/voice/local/download-gate.ts",
  "src/ui/voice/local/sha256.ts",
  "src/ui/voice/local/verified-model-cache.ts",
];

export const WASM_SENTINEL = "/__junban_local_voice_wasm_unconfigured__/";

/** Markers that must never enter the production initial static closure. */
export const ENGINE_MARKERS = [
  ...ENGINE_PACKAGE_NAMES,
  "whisper-tiny.en",
  "Kokoro-82M",
  "piper-tts-web",
  "silero_vad",
  "ort-wasm-simd-threaded",
  "piper_phonemize",
  "junban-local-voice",
  "junban-deferred-voice-probe",
  "__junban_verified_kokoro__",
  "__junban_verified_piper__",
];

/**
 * Exact inventory the deferred probe build must emit (substring match across
 * all probe JS/WASM/asset paths and contents).
 */
export const PROBE_REQUIRED_INVENTORY = [
  { id: "probe-marker", needle: "junban-deferred-voice-probe-v1" },
  { id: "whisper-loader", needle: "whisper-tiny.en-q4" },
  { id: "kokoro-loader", needle: "kokoro-82m-v1-q8" },
  { id: "piper-loader", needle: "piper-en_US-ljspeech-medium" },
  { id: "vad-loader", needle: "loadVadEngine" },
  { id: "worker-whisper", needle: "junban-whisper" },
  { id: "worker-kokoro", needle: "junban-kokoro" },
  { id: "worker-piper", needle: "junban-piper" },
  { id: "transformers", needle: "transformers" },
  { id: "kokoro-package", needle: "KokoroTTS" },
  { id: "vad-package", needle: "MicVAD" },
  { id: "piper-package", needle: "piper" },
  { id: "ort-wasm", needle: "ort-wasm-simd-threaded" },
  { id: "silero", needle: "silero_vad" },
  { id: "piper-phonemize", needle: "piper_phonemize" },
  { id: "verified-kokoro-key", needle: "__junban_verified_kokoro__" },
  { id: "verified-piper-key", needle: "__junban_verified_piper__" },
];

/**
 * @param {string} dir
 * @param {(full: string, entry: fs.Dirent) => void} visit
 */
export function walk(dir, visit) {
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

/**
 * @param {string} label
 * @param {string} text
 * @param {{ forbidEngineMarkers?: boolean }} [opts]
 * @returns {string[]}
 */
export function checkShippedJs(label, text, { forbidEngineMarkers = false } = {}) {
  /** @type {string[]} */
  const errors = [];
  for (const needle of SHIPPED_FORBIDDEN) {
    if (text.includes(needle)) {
      errors.push(`${label}: forbidden substring "${needle}"`);
    }
  }
  for (const pattern of SHIPPED_MODULE_PATTERNS) {
    if (pattern.test(text)) {
      errors.push(`${label}: forbidden module pattern ${pattern}`);
    }
  }
  if (CROSS_ORIGIN_WORKER.test(text)) {
    errors.push(`${label}: cross-origin Worker constructor`);
  }
  if (forbidEngineMarkers) {
    for (const marker of ENGINE_MARKERS) {
      if (text.includes(marker)) {
        errors.push(`${label}: initial static graph must not contain "${marker}"`);
      }
    }
    if (text.includes(WASM_SENTINEL)) {
      errors.push(`${label}: initial static graph must not contain wasm sentinel`);
    }
  }
  return errors;
}

/**
 * @param {string} probeDir
 * @returns {{ errors: string[], found: string[], combined: string }}
 */
export function scanProbeInventory(probeDir) {
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const chunks = [];
  /** @type {string[]} */
  const assetNames = [];

  if (!fs.existsSync(probeDir)) {
    return {
      errors: [`probe dir missing: ${probeDir}`],
      found: [],
      combined: "",
    };
  }

  walk(probeDir, (full, entry) => {
    if (!entry.isFile()) return;
    assetNames.push(path.relative(probeDir, full).replaceAll(path.sep, "/"));
    if (/\.(m?js|css|html|json|txt|map)$/i.test(entry.name)) {
      try {
        chunks.push(read(full));
      } catch {
        // binary-ish
      }
    }
    // Always include the file name in the searchable corpus.
    chunks.push(entry.name);
    chunks.push(path.relative(probeDir, full));
  });

  const combined = `${assetNames.join("\n")}\n${chunks.join("\n")}`;

  for (const item of PROBE_REQUIRED_INVENTORY) {
    if (!combined.includes(item.needle)) {
      errors.push(`probe inventory missing ${item.id} (needle: ${item.needle})`);
    }
  }

  // Forbidden content inside probe (CDN/native/cross-origin).
  walk(probeDir, (full, entry) => {
    if (!entry.isFile()) return;
    if (!/\.m?js$/i.test(entry.name) && entry.name !== "index.html") return;
    const text = read(full);
    errors.push(...checkShippedJs(rel(full) || full, text, { forbidEngineMarkers: false }));
  });

  // Probe must actually emit JS chunks (not an empty build).
  const jsCount = assetNames.filter((name) => /\.m?js$/i.test(name)).length;
  if (jsCount < 1) {
    errors.push("probe emitted no JS chunks");
  }

  // Support asset extensions should appear for wasm/onnx/data when bundled as assets.
  const hasWasm = assetNames.some((name) => name.endsWith(".wasm")) || combined.includes(".wasm");
  const hasOnnx = assetNames.some((name) => name.endsWith(".onnx")) || combined.includes(".onnx");
  if (!hasWasm) errors.push("probe inventory missing wasm support asset");
  if (!hasOnnx) errors.push("probe inventory missing onnx support asset");

  const found = PROBE_REQUIRED_INVENTORY.filter((item) => combined.includes(item.needle)).map(
    (item) => item.id,
  );

  return { errors, found, combined };
}

/**
 * Build the deferred voice probe into `outDir` using the dedicated Vite config.
 * @param {string} outDir
 * @returns {{ ok: boolean, stdout: string, stderr: string, status: number | null }}
 */
export function buildDeferredVoiceProbe(outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const configPath = path.join(root, "scripts/deferred-voice-probe/vite.config.ts");
  const result = spawnSync(
    process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    ["exec", "vite", "build", "--config", configPath],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        JUNBAN_VOICE_PROBE_OUT: outDir,
      },
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  return {
    ok: result.status === 0,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    status: result.status,
  };
}

/**
 * @param {string} dir
 */
export function removeDirQuiet(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

/**
 * Run production boundary + dist + deferred probe checks.
 * @param {{ requireDist?: boolean, probeOutDir?: string, skipProbeBuild?: boolean, probeDir?: string }} [options]
 * @returns {string[]}
 */
export function runLocalVoiceAssetChecks(options = {}) {
  /** @type {string[]} */
  const errors = [];
  const requireDist = options.requireDist === true || process.argv.includes("--require-dist");

  // 1) Public boundary source must not statically import engines or CDN defaults.
  for (const relPath of BOUNDARY_SOURCE_FILES) {
    const full = path.join(root, relPath);
    if (!fs.existsSync(full)) {
      errors.push(`missing boundary source ${relPath}`);
      continue;
    }
    const text = read(full);
    for (const needle of ["cdn.jsdelivr.net", "cdnjs.cloudflare.com"]) {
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

  // 2) Production src (excluding tests and the build-only probe) must not embed CDN defaults.
  walk(path.join(root, "src"), (full, entry) => {
    if (!entry.isFile()) return;
    if (!/\.([cm]?[jt]sx?)$/.test(entry.name)) return;
    if (/\.test\.[cm]?[jt]sx?$/.test(entry.name)) return;
    if (entry.name === "opfs-mock.ts") return;
    if (entry.name === "web-locks-mock.ts") return;
    const text = read(full);
    for (const needle of ["cdn.jsdelivr.net", "cdnjs.cloudflare.com"]) {
      if (text.includes(needle)) {
        errors.push(`${rel(full)}: forbidden CDN host in production source`);
      }
    }
  });

  // 3) package.json pins.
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

  // 4) Built production assets.
  const distDir = path.join(root, "dist");
  if (fs.existsSync(distDir)) {
    walk(distDir, (full, entry) => {
      if (!entry.isFile()) return;
      if (!/\.m?js$/.test(entry.name)) return;
      errors.push(...checkShippedJs(rel(full), read(full), { forbidEngineMarkers: false }));
    });

    const indexHtmlPath = path.join(distDir, "index.html");
    if (!fs.existsSync(indexHtmlPath)) {
      errors.push("dist/index.html missing after build");
    } else {
      errors.push(
        ...checkShippedJs("dist/index.html", read(indexHtmlPath), { forbidEngineMarkers: true }),
      );
    }

    const manifestPath = path.join(distDir, ".vite", "manifest.json");
    const altManifestPath = path.join(distDir, "manifest.json");
    const resolvedManifest = fs.existsSync(manifestPath)
      ? manifestPath
      : fs.existsSync(altManifestPath)
        ? altManifestPath
        : null;

    if (!resolvedManifest) {
      if (requireDist) {
        errors.push("dist Vite manifest missing; enable build.manifest and rebuild");
      }
    } else {
      const manifest = JSON.parse(read(resolvedManifest));
      /** @type {Set<string>} */
      const initialFiles = new Set();

      function addClosure(fileKey) {
        if (!fileKey || initialFiles.has(fileKey)) return;
        const entry = manifest[fileKey];
        if (!entry) return;
        initialFiles.add(fileKey);
        if (entry.file) initialFiles.add(entry.file);
        for (const imp of entry.imports ?? []) {
          addClosure(imp);
        }
        // css is fine; do not follow dynamicImports — those are deferred chunks.
      }

      for (const [key, entry] of Object.entries(manifest)) {
        if (entry.isEntry) addClosure(key);
      }

      if (fs.existsSync(indexHtmlPath)) {
        const indexHtml = read(indexHtmlPath);
        for (const match of indexHtml.matchAll(/<script[^>]+src=["']([^"']+)["']/g)) {
          const src = match[1].replace(/^\//, "");
          for (const [key, entry] of Object.entries(manifest)) {
            if (entry.file === src || `assets/${path.basename(src)}` === entry.file) {
              addClosure(key);
            }
          }
          initialFiles.add(src);
          if (!src.startsWith("assets/")) {
            initialFiles.add(path.posix.join("assets", path.basename(src)));
          }
        }
      }

      // Production initial graph must not include the deferred probe entry.
      for (const [key, entry] of Object.entries(manifest)) {
        const src = String(entry.src ?? key);
        if (src.includes("deferred-voice-probe") || src.includes("deferred_voice_probe")) {
          errors.push(`production manifest must not include deferred probe entry: ${src}`);
        }
      }

      for (const fileKey of initialFiles) {
        const candidates = [
          path.join(distDir, fileKey),
          path.join(distDir, "assets", path.basename(fileKey)),
        ];
        const entry = manifest[fileKey];
        if (entry?.file) candidates.push(path.join(distDir, entry.file));

        for (const candidate of candidates) {
          if (!fs.existsSync(candidate) || !/\.m?js$/.test(candidate)) continue;
          errors.push(
            ...checkShippedJs(rel(candidate), read(candidate), { forbidEngineMarkers: true }),
          );
        }
      }
    }
  } else if (requireDist) {
    errors.push("dist/ is required but missing; run pnpm build first");
  }

  // 5) Deferred voice probe — build (unless a fixture dir is supplied) and scan.
  if (!options.skipProbeBuild || options.probeDir) {
    const probeDir =
      options.probeDir ??
      options.probeOutDir ??
      fs.mkdtempSync(path.join(os.tmpdir(), "junban-voice-probe-"));
    const createdTemp = !options.probeDir && !options.probeOutDir;
    try {
      if (!options.skipProbeBuild && !options.probeDir) {
        const built = buildDeferredVoiceProbe(probeDir);
        if (!built.ok) {
          errors.push(
            `deferred voice probe build failed (status ${built.status}): ${built.stderr || built.stdout}`,
          );
        }
      }
      if (fs.existsSync(probeDir)) {
        const scanned = scanProbeInventory(probeDir);
        errors.push(...scanned.errors);
      } else if (!errors.some((e) => e.includes("probe build failed"))) {
        errors.push(`probe output missing at ${probeDir}`);
      }
    } finally {
      if (createdTemp || options.probeOutDir) {
        // Always clean generated probe output on success or failure when we own it.
        removeDirQuiet(probeDir);
      }
    }
  }

  return errors;
}

/**
 * Negative-path helpers for unit tests (no full vite build).
 * @param {{ inventoryText?: string, forbiddenText?: string }} fixture
 * @returns {string[]}
 */
export function evaluateProbeFixture(fixture) {
  /** @type {string[]} */
  const errors = [];
  const text = fixture.inventoryText ?? "";
  for (const item of PROBE_REQUIRED_INVENTORY) {
    if (!text.includes(item.needle)) {
      errors.push(`probe inventory missing ${item.id} (needle: ${item.needle})`);
    }
  }
  if (fixture.forbiddenText) {
    errors.push(
      ...checkShippedJs("fixture", fixture.forbiddenText, { forbidEngineMarkers: false }),
    );
  }
  return errors;
}

function main() {
  const errors = runLocalVoiceAssetChecks({
    requireDist: process.argv.includes("--require-dist"),
  });

  if (errors.length > 0) {
    console.error("Local voice asset check failed:\n");
    for (const error of errors) {
      console.error(`  ${error}`);
    }
    process.exit(1);
  }

  console.log("Local voice asset check passed.");
}

if (isMain) {
  main();
}
