#!/usr/bin/env node
import { execFile } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { targetRuntime, verifyDesktopServerArtifact } from "./build-desktop-server.mjs";

const execFileAsync = promisify(execFile);

// These limits comfortably exceed current release artifacts while bounding hostile installers.
export const MAX_BUNDLE_COMPRESSED_BYTES = 512 * 1024 * 1024;
export const MAX_BUNDLE_EXTRACTED_BYTES = 1024 * 1024 * 1024;
export const MAX_BUNDLE_FILE_COUNT = 50_000;
export const MAX_BUNDLE_ARCHIVES = 16;
export const MAX_BUNDLE_ARCHIVE_DEPTH = 4;
export const BUNDLE_SUBPROCESS_TIMEOUT_MS = 30_000;
export const BUNDLE_SUBPROCESS_MAX_BUFFER = 4 * 1024 * 1024;

export const BUNDLE_VERIFIER_LIMITS = Object.freeze({
  maxCompressedBytes: MAX_BUNDLE_COMPRESSED_BYTES,
  maxExtractedBytes: MAX_BUNDLE_EXTRACTED_BYTES,
  maxFiles: MAX_BUNDLE_FILE_COUNT,
  maxArchives: MAX_BUNDLE_ARCHIVES,
  maxArchiveDepth: MAX_BUNDLE_ARCHIVE_DEPTH,
  subprocessTimeoutMs: BUNDLE_SUBPROCESS_TIMEOUT_MS,
  subprocessMaxBuffer: BUNDLE_SUBPROCESS_MAX_BUFFER,
});

function resolvedLimits(overrides = {}) {
  const limits = { ...BUNDLE_VERIFIER_LIMITS };
  for (const [name, value] of Object.entries(overrides)) {
    if (!Object.hasOwn(limits, name) || !Number.isSafeInteger(value) || value <= 0) {
      throw new Error(`Invalid bundle verifier limit: ${name}`);
    }
    limits[name] = value;
  }
  return limits;
}

export function bundleSubprocessOptions(
  limits = BUNDLE_VERIFIER_LIMITS,
  environment = process.env,
) {
  return {
    env: { ...environment, LC_ALL: "C", LANG: "C" },
    maxBuffer: limits.subprocessMaxBuffer,
    timeout: limits.subprocessTimeoutMs,
    windowsHide: true,
  };
}

async function runBundleCommand(command, args, limits) {
  return execFileAsync(command, args, bundleSubprocessOptions(limits));
}

function assertArchivePath(value, label) {
  if (typeof value !== "string" || value.length === 0 || value.includes("\0")) {
    throw new Error(`${label} has an invalid archive path`);
  }
  if (path.posix.isAbsolute(value) || path.win32.isAbsolute(value)) {
    throw new Error(`${label} has an absolute archive path: ${value}`);
  }
  const segments = value.split(/[\\/]+/).filter((segment) => segment !== "" && segment !== ".");
  if (segments.includes("..")) throw new Error(`${label} has a traversal archive path: ${value}`);
}

function parseNonnegativeInteger(value, label) {
  if (!/^(?:0|[1-9]\d*)$/.test(value)) throw new Error(`${label} is not a bounded integer`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new Error(`${label} exceeds safe integer precision`);
  return parsed;
}

export function parseDebContents(output) {
  if (typeof output !== "string" || output.length === 0) {
    throw new Error("DEB contents listing is empty or malformed");
  }
  const entries = [];
  for (const line of output.split("\n")) {
    if (line.length === 0) continue;
    const match = line.match(
      /^([bcdlps-][rwxStTs-]{9})\s+\S+\s+(\d+)\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?:\s+\d{2})?\s+(.+)$/,
    );
    if (!match) throw new Error(`DEB contents listing is malformed: ${line}`);
    const [, mode, sizeText, archivePath] = match;
    assertArchivePath(archivePath, "DEB contents listing");
    const type = mode[0];
    if (type !== "-" && type !== "d") {
      throw new Error(`DEB contents listing contains a non-regular entry: ${archivePath}`);
    }
    const size = parseNonnegativeInteger(sizeText, `DEB entry ${archivePath} size`);
    if (type === "d" && size !== 0) {
      throw new Error(`DEB directory has a nonzero declared size: ${archivePath}`);
    }
    entries.push({ path: archivePath, size, isFile: type === "-" });
  }
  if (entries.length === 0) throw new Error("DEB contents listing has no entries");
  return entries;
}

export function parse7zListing(output) {
  if (typeof output !== "string" || output.length === 0) {
    throw new Error("7z listing is empty or malformed");
  }
  const lines = output.split("\n").map((line) => line.replace(/\r$/, ""));
  const separator = lines.indexOf("----------");
  if (separator < 0) throw new Error("7z listing is missing its entry separator");
  const entries = [];
  let record = {};
  const finishRecord = () => {
    if (Object.keys(record).length === 0) return;
    const archivePath = record.Path;
    if (typeof archivePath !== "string") throw new Error("7z listing has an unparseable entry");
    assertArchivePath(archivePath, "7z listing");
    const attributes = record.Attributes;
    if (
      Object.hasOwn(record, "Symbolic Link") ||
      Object.hasOwn(record, "Hard Link") ||
      Object.hasOwn(record, "Reparse Point") ||
      (typeof attributes === "string" && /(?:^|\s)l/.test(attributes.trim()))
    ) {
      throw new Error(`7z listing contains a link or special entry: ${archivePath}`);
    }
    const folder = record.Folder;
    const isDirectory =
      folder === "+" ||
      (!Object.hasOwn(record, "Folder") &&
        typeof attributes === "string" &&
        /^(?:D(?:\s|$)|d)/.test(attributes.trim()));
    const isFile =
      folder === "-" ||
      (!Object.hasOwn(record, "Folder") &&
        typeof attributes === "string" &&
        /^(?:A(?:\s|$)|-)/.test(attributes.trim()));
    if (!isDirectory && !isFile) {
      throw new Error(`7z listing has an invalid entry type: ${archivePath}`);
    }
    if (isDirectory) {
      if (
        Object.hasOwn(record, "Size") &&
        parseNonnegativeInteger(record.Size, `7z directory ${archivePath} size`) !== 0
      ) {
        throw new Error(`7z directory has a nonzero declared size: ${archivePath}`);
      }
      entries.push({ path: archivePath, size: 0, isFile: false });
    } else {
      if (typeof record.Size !== "string") {
        throw new Error(`7z listing has no size for file: ${archivePath}`);
      }
      entries.push({
        path: archivePath,
        size: parseNonnegativeInteger(record.Size, `7z entry ${archivePath} size`),
        isFile: true,
      });
    }
    record = {};
  };
  const entryLines = lines.slice(separator + 1);
  for (let index = 0; index < entryLines.length; index += 1) {
    const line = entryLines[index];
    if (line === "") {
      finishRecord();
      continue;
    }
    if (Object.keys(record).length === 0 && /^Warnings: \d+$/.test(line)) {
      if (entryLines.slice(index + 1).some((trailing) => trailing !== "")) {
        throw new Error("7z listing has malformed trailing metadata");
      }
      break;
    }
    const match = line.match(/^([^=]+) = (.*)$/);
    if (!match || Object.hasOwn(record, match[1])) {
      throw new Error(`7z listing is malformed: ${line}`);
    }
    record[match[1]] = match[2];
  }
  finishRecord();
  if (entries.length === 0) throw new Error("7z listing has no entries");
  return entries;
}

function listingTotals(entries, label) {
  let bytes = 0;
  let files = 0;
  for (const entry of entries) {
    if (!entry.isFile) continue;
    bytes += entry.size;
    files += 1;
    if (!Number.isSafeInteger(bytes)) throw new Error(`${label} byte total exceeds safe precision`);
  }
  return { bytes, files };
}

class ExtractionBudget {
  constructor(limits) {
    this.limits = limits;
    this.compressedBytes = 0;
    this.extractedBytes = 0;
    this.files = 0;
  }

  addArchiveInput(size, label) {
    this.compressedBytes += size;
    if (this.compressedBytes > this.limits.maxCompressedBytes) {
      throw new Error(`${label} exceeds the compressed input byte limit`);
    }
  }

  admitDeclared(totals, label) {
    if (
      this.extractedBytes + totals.bytes > this.limits.maxExtractedBytes ||
      this.files + totals.files > this.limits.maxFiles
    ) {
      throw new Error(`${label} exceeds the extracted file or byte limit`);
    }
    return totals;
  }

  finalize(totals, declared, label) {
    if (totals.bytes !== declared.bytes || totals.files !== declared.files) {
      throw new Error(`${label} extracted tree does not match its declared metadata`);
    }
    this.extractedBytes += totals.bytes;
    this.files += totals.files;
    if (this.extractedBytes > this.limits.maxExtractedBytes || this.files > this.limits.maxFiles) {
      throw new Error(`${label} exceeds the extracted file or byte limit`);
    }
  }
}

export async function scanBoundedTree(directory, limits = BUNDLE_VERIFIER_LIMITS) {
  let bytes = 0;
  let files = 0;
  async function visit(current) {
    const details = await lstat(current);
    if (details.isSymbolicLink() || !details.isDirectory()) {
      throw new Error(`Extracted bundle directory is not plain: ${current}`);
    }
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name);
      const item = await lstat(absolute);
      if (item.isSymbolicLink()) throw new Error(`Bundle contains a symbolic link: ${absolute}`);
      if (item.isDirectory()) {
        await visit(absolute);
      } else if (item.isFile()) {
        files += 1;
        bytes += item.size;
        if (files > limits.maxFiles || bytes > limits.maxExtractedBytes) {
          throw new Error("Extracted bundle exceeds the file or byte limit");
        }
      } else {
        throw new Error(`Bundle contains an unsupported entry: ${absolute}`);
      }
    }
  }
  await visit(directory);
  return { bytes, files };
}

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

async function temporaryExtraction(parent) {
  const directoryParent = path.resolve(parent ?? os.tmpdir());
  await plainDirectory(directoryParent, "Bundle verifier temporary parent");
  const directory = await mkdtemp(path.join(directoryParent, "junban-bundle-verify-"));
  await chmod(directory, 0o700);
  return directory;
}

async function archiveInputSize(archive, budget, label) {
  const details = await lstat(archive);
  if (details.isSymbolicLink() || !details.isFile()) {
    throw new Error(`${label} is not a plain archive file: ${archive}`);
  }
  budget.addArchiveInput(details.size, label);
}

async function extractDeb(bundle, destination, limits, budget) {
  await archiveInputSize(bundle, budget, "Linux DEB");
  const { stdout } = await runBundleCommand("dpkg-deb", ["--contents", bundle], limits);
  const declared = budget.admitDeclared(
    listingTotals(parseDebContents(stdout), "DEB contents"),
    "Linux DEB",
  );
  await runBundleCommand("dpkg-deb", ["--extract", bundle, destination], limits);
  budget.finalize(await scanBoundedTree(destination, limits), declared, "Linux DEB");
}

async function extractWindowsArchive(archive, destination, limits, budget) {
  await archiveInputSize(archive, budget, "Windows archive");
  const { stdout } = await runBundleCommand("7z", ["l", "-slt", archive], limits);
  const declared = budget.admitDeclared(
    listingTotals(parse7zListing(stdout), "7z listing"),
    "Windows archive",
  );
  await mkdir(destination, { recursive: true, mode: 0o700 });
  await runBundleCommand("7z", ["x", "-y", `-o${destination}`, archive], limits);
  budget.finalize(await scanBoundedTree(destination, limits), declared, "Windows archive");
}

function isWindowsArchive(name) {
  return /\.(?:7z|zip|tar|gz|xz|bz2|cab)$/i.test(name);
}

async function recursivelyExtractWindowsArchives(archive, root, limits, budget) {
  const queue = [{ archive, depth: 0 }];
  let extracted = 0;
  while (queue.length > 0) {
    const { archive: current, depth } = queue.shift();
    if (extracted >= limits.maxArchives || depth > limits.maxArchiveDepth) {
      throw new Error("Windows NSIS extraction exceeded the bounded archive nesting limit");
    }
    const destination = path.join(root, `archive-${extracted}`);
    await extractWindowsArchive(current, destination, limits, budget);
    extracted += 1;
    const nested = await walk(destination, (_absolute, name) => isWindowsArchive(name));
    if (depth === limits.maxArchiveDepth && nested.length > 0) {
      throw new Error("Windows NSIS extraction exceeded the bounded archive nesting limit");
    }
    nested.sort((left, right) => Buffer.from(left).compare(Buffer.from(right)));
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

export async function materializeBundle(target, bundle, extractionRoot, options = {}) {
  const runtime = targetRuntime(target);
  const limits = resolvedLimits(options.limits);
  const budget = new ExtractionBudget(limits);
  if (runtime.platform === "darwin") {
    await plainDirectory(bundle, "macOS app bundle");
    const totals = await scanBoundedTree(bundle, limits);
    budget.finalize(totals, budget.admitDeclared(totals, "macOS app bundle"), "macOS app bundle");
    return bundle;
  }
  const destination = path.join(extractionRoot, "bundle");
  if (runtime.platform === "linux") {
    await extractDeb(bundle, destination, limits, budget);
  } else {
    await recursivelyExtractWindowsArchives(bundle, destination, limits, budget);
  }
  return destination;
}

export async function verifyTauriBundleResources({ target, bundle, limits, temporaryParent } = {}) {
  if (!target) throw new Error("A Rust target is required for bundle verification");
  const bundleInput = await discoverBundleInput(target, bundle);
  const extractionRoot = await temporaryExtraction(temporaryParent);
  try {
    const materialized = await materializeBundle(target, bundleInput, extractionRoot, { limits });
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
