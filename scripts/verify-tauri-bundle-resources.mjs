#!/usr/bin/env node
import { execFile } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { targetRuntime, verifyDesktopServerArtifact } from "./build-desktop-server.mjs";

const execFileAsync = promisify(execFile);
const MAX_WINDOWS_ARCHIVES = 16;
const MAX_WINDOWS_ARCHIVE_DEPTH = 4;

export function parseBundleVerifierArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument !== "--target" && argument !== "--bundle") {
      throw new Error(`Unexpected bundle verification argument: ${argument}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--") || Object.hasOwn(options, argument.slice(2))) {
      throw new Error(`Invalid bundle verification argument: ${argument}`);
    }
    options[argument.slice(2)] = value;
    index += 1;
  }
  if (!options.target) {
    throw new Error(
      "Usage: verify-tauri-bundle-resources.mjs --target <rust-target> [--bundle <bundle-path>]",
    );
  }
  targetRuntime(options.target);
  return options;
}

async function walk(directory, predicate, results = [], rejectSymlinks = true) {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const absolute = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      if (rejectSymlinks) throw new Error(`Bundle contains a symbolic link: ${absolute}`);
      continue;
    }
    if (entry.isDirectory()) await walk(absolute, predicate, results, rejectSymlinks);
    else if (entry.isFile() && predicate(absolute, entry.name)) results.push(absolute);
    else if (!entry.isFile()) throw new Error(`Bundle contains an unsupported entry: ${absolute}`);
  }
  return results;
}

async function plainDirectory(directory, label) {
  const details = await lstat(directory);
  if (details.isSymbolicLink() || !details.isDirectory()) {
    throw new Error(`${label} is not a plain directory: ${directory}`);
  }
}

function targetBundleDirectory(target) {
  return path.resolve("src-tauri", "target", target, "release", "bundle");
}

async function findSingle(root, predicate, label) {
  const candidates = await walk(root, predicate, [], false);
  if (candidates.length !== 1) {
    throw new Error(`Expected exactly one ${label} below ${root}; found ${candidates.length}`);
  }
  return candidates[0];
}

async function findSingleAppBundle(root) {
  const candidates = [];
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (!entry.isDirectory()) continue;
      if (entry.name.endsWith(".app")) candidates.push(absolute);
      else await visit(absolute);
    }
  }
  await visit(root);
  if (candidates.length !== 1) {
    throw new Error(
      `Expected exactly one macOS .app bundle below ${root}; found ${candidates.length}`,
    );
  }
  return candidates[0];
}

export async function discoverBundleInput(target, bundlePath) {
  const runtime = targetRuntime(target);
  const candidate = path.resolve(bundlePath ?? targetBundleDirectory(target));
  const details = await lstat(candidate);
  if (details.isSymbolicLink()) throw new Error(`Bundle input is a symbolic link: ${candidate}`);

  if (runtime.platform === "darwin") {
    if (details.isDirectory() && candidate.endsWith(".app")) return candidate;
    if (!details.isDirectory())
      throw new Error("macOS bundle input must be a .app bundle or a bundle directory");
    return findSingleAppBundle(candidate);
  }

  if (details.isFile()) return candidate;
  if (!details.isDirectory())
    throw new Error(`Bundle input is not a file or directory: ${candidate}`);
  if (runtime.platform === "linux") {
    return findSingle(candidate, (_absolute, name) => name.endsWith(".deb"), "Linux DEB");
  }
  return findSingle(
    candidate,
    (_absolute, name) => name.endsWith("-setup.exe"),
    "Windows NSIS setup executable",
  );
}

async function temporaryExtraction() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "junban-bundle-verify-"));
  await chmod(directory, 0o700);
  return directory;
}

async function extractDeb(bundle, destination) {
  await execFileAsync("dpkg-deb", ["--extract", bundle, destination], {
    maxBuffer: 16 * 1024 * 1024,
  });
}

async function extractWindowsArchive(archive, destination) {
  await mkdir(destination, { recursive: true, mode: 0o700 });
  await execFileAsync("7z", ["x", "-y", `-o${destination}`, archive], {
    maxBuffer: 16 * 1024 * 1024,
  });
}

function isWindowsArchive(name) {
  return /\.(?:7z|zip|tar|gz|xz|bz2|cab)$/i.test(name);
}

async function recursivelyExtractWindowsArchives(archive, root) {
  const queue = [{ archive, depth: 0 }];
  let extracted = 0;
  while (queue.length > 0) {
    const { archive: current, depth } = queue.shift();
    if (extracted >= MAX_WINDOWS_ARCHIVES || depth > MAX_WINDOWS_ARCHIVE_DEPTH) {
      throw new Error("Windows NSIS extraction exceeded the bounded archive nesting limit");
    }
    const destination = path.join(root, `archive-${extracted}`);
    await extractWindowsArchive(current, destination);
    extracted += 1;
    if (depth === MAX_WINDOWS_ARCHIVE_DEPTH) continue;
    const nested = await walk(destination, (_absolute, name) => isWindowsArchive(name));
    for (const item of nested) queue.push({ archive: item, depth: depth + 1 });
  }
}

export async function findDesktopServerArtifactRoot(root) {
  await plainDirectory(root, "Extracted bundle root");
  const manifests = await walk(root, (_absolute, name) => name === "manifest.json", [], false);
  const candidates = manifests.filter((manifest) => {
    const normalized = manifest.split(path.sep).join("/");
    return /\/desktop-server\/artifact\/manifest\.json$/.test(normalized);
  });
  if (candidates.length !== 1) {
    throw new Error(
      `Expected exactly one bundled desktop-server artifact manifest below ${root}; found ${candidates.length}`,
    );
  }
  return path.dirname(candidates[0]);
}

export function verifyExactBundleTarget(manifest, target) {
  if (manifest.target !== target) {
    throw new Error(
      `Bundled desktop-server target mismatch: expected ${target}, found ${manifest.target}`,
    );
  }
}

async function materializeBundle(target, bundle, extractionRoot) {
  const runtime = targetRuntime(target);
  if (runtime.platform === "darwin") {
    await plainDirectory(bundle, "macOS app bundle");
    return bundle;
  }
  const destination = path.join(extractionRoot, "bundle");
  if (runtime.platform === "linux") {
    await extractDeb(bundle, destination);
  } else {
    await recursivelyExtractWindowsArchives(bundle, destination);
  }
  return destination;
}

export async function verifyTauriBundleResources({ target, bundle } = {}) {
  if (!target) throw new Error("A Rust target is required for bundle verification");
  const bundleInput = await discoverBundleInput(target, bundle);
  const extractionRoot = await temporaryExtraction();
  try {
    const materialized = await materializeBundle(target, bundleInput, extractionRoot);
    const artifactRoot = await findDesktopServerArtifactRoot(materialized);
    const manifest = await verifyDesktopServerArtifact(artifactRoot);
    verifyExactBundleTarget(manifest, target);
    return { bundle: bundleInput, artifactRoot, manifest };
  } finally {
    await rm(extractionRoot, { recursive: true, force: true });
  }
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href;
if (isMain) {
  const options = parseBundleVerifierArgs(process.argv.slice(2));
  const result = await verifyTauriBundleResources(options);
  console.log(`Verified manifest-checked desktop-server resources in ${result.bundle}`);
}
