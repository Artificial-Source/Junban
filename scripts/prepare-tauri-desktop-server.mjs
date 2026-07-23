#!/usr/bin/env node
import { cp, lstat, mkdir, readFile, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  buildDesktopServerArtifact,
  defaultRustTarget,
  verifyDesktopServerArtifact,
} from "./build-desktop-server.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const TAURI_DESKTOP_SERVER_GENERATED = path.join(
  root,
  "src-tauri",
  "resources",
  "desktop-server",
  "artifact",
);

function parseArgs(argv) {
  const result = {};
  const allowed = new Set([
    "target",
    "node",
    "addon",
    "node-version",
    "node-abi",
    "addon-abi",
    "node-platform",
    "node-arch",
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const name = argument.startsWith("--") ? argument.slice(2) : "";
    const value = argv[index + 1];
    if (!allowed.has(name) || !value || value.startsWith("--") || Object.hasOwn(result, name)) {
      throw new Error(`Unexpected preparation argument: ${argument}`);
    }
    result[name] = value;
    index += 1;
  }
  return result;
}

export function activeRustTarget(
  explicit,
  source = process.env,
  platform = process.platform,
  arch = process.arch,
) {
  return (
    explicit ??
    source.TAURI_ENV_TARGET_TRIPLE ??
    source.CARGO_BUILD_TARGET ??
    defaultRustTarget(platform, arch)
  );
}

export async function verifyPreparedTauriDesktopServer(
  target,
  directory = TAURI_DESKTOP_SERVER_GENERATED,
) {
  const details = await lstat(directory);
  if (details.isSymbolicLink() || !details.isDirectory()) {
    throw new Error("Prepared Tauri desktop-server artifact is not a plain directory");
  }
  const manifest = await verifyDesktopServerArtifact(directory);
  if (manifest.target !== target) {
    throw new Error(
      `Prepared Tauri desktop-server target mismatch: expected ${target}, found ${manifest.target}`,
    );
  }
  return manifest;
}

export async function prepareTauriDesktopServer(options = {}) {
  const target = activeRustTarget(options.target);
  const built = await buildDesktopServerArtifact({ ...options, target });
  await rm(TAURI_DESKTOP_SERVER_GENERATED, { recursive: true, force: true });
  await mkdir(path.dirname(TAURI_DESKTOP_SERVER_GENERATED), { recursive: true });
  await cp(built.outputDirectory, TAURI_DESKTOP_SERVER_GENERATED, {
    recursive: true,
    dereference: false,
    preserveTimestamps: true,
  });
  const manifest = await verifyPreparedTauriDesktopServer(target);
  return { target, manifest, directory: TAURI_DESKTOP_SERVER_GENERATED };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const result = await prepareTauriDesktopServer(options);
  const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  if (result.manifest.appVersion !== packageJson.version) {
    throw new Error("Prepared Tauri desktop-server app version is stale");
  }
  console.log(`Prepared verified Tauri desktop-server resources for ${result.target}`);
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href;
if (isMain) await main();
