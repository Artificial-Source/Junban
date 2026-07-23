#!/usr/bin/env node
import { execFile } from "node:child_process";
import { chmod, lstat, mkdtemp, opendir, readlink, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { verifyDesktopServerArtifact } from "./build-desktop-server.mjs";
import {
  BUNDLE_SUBPROCESS_MAX_BUFFER,
  BUNDLE_SUBPROCESS_TIMEOUT_MS,
  BUNDLE_VERIFIER_LIMITS,
  findDesktopServerArtifactRoot,
  verifyExactBundleTarget,
} from "./verify-tauri-bundle-resources.mjs";

const execFileAsync = promisify(execFile);

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument !== "--target" && argument !== "--bundle" && argument !== "--temporary-parent") {
      throw new Error(`Unexpected AppImage verification argument: ${argument}`);
    }
    const value = argv[index + 1];
    const name = argument.slice(2);
    if (!value || value.startsWith("--") || Object.hasOwn(options, name)) {
      throw new Error(`Invalid AppImage verification argument: ${argument}`);
    }
    options[name] = value;
    index += 1;
  }
  if (!options.target || !options.bundle) {
    throw new Error("Usage: verify-source-appimage.mjs --target <rust-target> --bundle <AppImage>");
  }
  return options;
}

async function assertPlainDirectory(directory, label) {
  const details = await lstat(directory);
  if (details.isSymbolicLink() || !details.isDirectory()) {
    throw new Error(`${label} is not a plain directory: ${directory}`);
  }
}

const APPIMAGE_MAX_ENTRY_NAME_BYTES = 255;
const APPIMAGE_MAX_RELATIVE_PATH_BYTES = 4096;
const APPIMAGE_MAX_TREE_DEPTH = 128;
const APPIMAGE_MAX_SYMLINK_CHAIN = 40;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function appendLexicalTarget(parent, target, label) {
  const resolved = [...parent];
  for (const component of target.split("/")) {
    if (component === "" || component === ".") continue;
    if (component === "..") {
      if (resolved.length === 0) {
        throw new Error(`AppImage symbolic link escapes the extracted root: ${label}`);
      }
      resolved.pop();
    } else {
      resolved.push(component);
    }
  }
  return resolved;
}

function isAllowedDirIconLink(relative, target) {
  // linuxdeploy commonly leaves this build-time-only absolute link behind. It is safe to admit
  // narrowly because the verifier never follows it and no other entry or target is exempted.
  return relative === ".DirIcon" && path.posix.basename(target) === "Junban.png";
}

function validateRelativeLink(nodes, link) {
  const visitedLinks = new Set();
  let pending = appendLexicalTarget(link.parent, link.target, link.relative);
  let resolved = [];

  while (pending.length > 0) {
    const [component, ...remaining] = pending;
    pending = remaining;
    resolved.push(component);
    const relative = resolved.join("/");
    const node = nodes.get(relative);
    if (!node) throw new Error(`AppImage symbolic link is broken: ${link.relative}`);

    if (node.type === "symlink") {
      if (visitedLinks.has(relative)) {
        throw new Error(`AppImage symbolic link cycle detected: ${link.relative}`);
      }
      visitedLinks.add(relative);
      if (visitedLinks.size > APPIMAGE_MAX_SYMLINK_CHAIN) {
        throw new Error(`AppImage symbolic link chain exceeds the depth limit: ${link.relative}`);
      }
      if (path.posix.isAbsolute(node.target)) {
        throw new Error(
          `AppImage symbolic link chain reaches an absolute target: ${link.relative}`,
        );
      }
      pending = [
        ...appendLexicalTarget(resolved.slice(0, -1), node.target, node.relative),
        ...remaining,
      ];
      resolved = [];
    } else if (remaining.length > 0 && node.type !== "directory") {
      throw new Error(`AppImage symbolic link has a non-directory target chain: ${link.relative}`);
    }
  }

  const target = nodes.get(resolved.join("/"));
  if (!target || (target.type !== "file" && target.type !== "directory")) {
    throw new Error(`AppImage symbolic link does not resolve to a plain entry: ${link.relative}`);
  }
}

export async function scanBoundedAppImageTree(directory, limits = BUNDLE_VERIFIER_LIMITS) {
  await assertPlainDirectory(directory, "Extracted AppImage root");
  const nodes = new Map([["", { type: "directory", relative: "" }]]);
  const links = [];
  let bytes = 0;
  // Reuse the generic maxFiles budget as a stricter total-node budget, including directories and links.
  let files = 0;

  function account(relative, size) {
    files += 1;
    bytes += size;
    if (files > limits.maxFiles || bytes > limits.maxExtractedBytes) {
      throw new Error("Extracted AppImage exceeds the file or byte limit");
    }
    if (Buffer.byteLength(relative) > APPIMAGE_MAX_RELATIVE_PATH_BYTES) {
      throw new Error(`AppImage entry exceeds the relative path length limit: ${relative}`);
    }
  }

  async function visit(current, parent, depth) {
    const handle = await opendir(current);
    for await (const entry of handle) {
      if (Buffer.byteLength(entry.name) > APPIMAGE_MAX_ENTRY_NAME_BYTES) {
        throw new Error(`AppImage entry exceeds the name length limit: ${entry.name}`);
      }
      if (depth > APPIMAGE_MAX_TREE_DEPTH) {
        throw new Error(`AppImage entry exceeds the tree depth limit: ${entry.name}`);
      }

      const components = [...parent, entry.name];
      const relative = components.join("/");
      const absolute = path.join(current, entry.name);
      const details = await lstat(absolute);

      if (details.isSymbolicLink()) {
        const targetBytes = await readlink(absolute, { encoding: "buffer" });
        account(relative, targetBytes.length);
        if (targetBytes.length > APPIMAGE_MAX_RELATIVE_PATH_BYTES) {
          throw new Error(`AppImage symbolic link target exceeds the length limit: ${relative}`);
        }
        let target;
        try {
          target = utf8Decoder.decode(targetBytes);
        } catch {
          throw new Error(`AppImage symbolic link target is not valid UTF-8: ${relative}`);
        }
        const link = { type: "symlink", relative, parent, target };
        nodes.set(relative, link);
        links.push(link);
      } else if (details.isDirectory()) {
        account(relative, 0);
        nodes.set(relative, { type: "directory", relative });
        await visit(absolute, components, depth + 1);
      } else if (details.isFile()) {
        account(relative, details.size);
        nodes.set(relative, { type: "file", relative });
      } else {
        throw new Error(`AppImage contains an unsupported special entry: ${relative}`);
      }
    }
  }

  await visit(directory, [], 1);
  for (const link of links) {
    if (path.posix.isAbsolute(link.target)) {
      if (!isAllowedDirIconLink(link.relative, link.target)) {
        throw new Error(`AppImage contains an absolute symbolic link: ${link.relative}`);
      }
      continue;
    }
    validateRelativeLink(nodes, link);
  }
  return { bytes, files };
}

export async function verifySourceAppImage({ target, bundle, temporaryParent } = {}) {
  if (!target || !bundle) throw new Error("A Rust target and AppImage are required.");
  if (!target.endsWith("-linux-gnu") && !target.endsWith("-linux-musl")) {
    throw new Error(`Source AppImage verification requires a Linux Rust target: ${target}`);
  }

  const candidate = path.resolve(bundle);
  const details = await lstat(candidate);
  if (details.isSymbolicLink() || !details.isFile()) {
    throw new Error(`AppImage is not a plain file: ${candidate}`);
  }
  if (details.size > BUNDLE_VERIFIER_LIMITS.maxCompressedBytes) {
    throw new Error("AppImage exceeds the compressed input byte limit");
  }

  const parent = path.resolve(temporaryParent ?? os.tmpdir());
  await assertPlainDirectory(parent, "AppImage verifier temporary parent");
  const extraction = await mkdtemp(path.join(parent, "junban-appimage-verify-"));
  await chmod(extraction, 0o700);
  try {
    await execFileAsync(candidate, ["--appimage-extract"], {
      cwd: extraction,
      env: { ...process.env, LC_ALL: "C", LANG: "C" },
      maxBuffer: BUNDLE_SUBPROCESS_MAX_BUFFER,
      timeout: BUNDLE_SUBPROCESS_TIMEOUT_MS,
    });
    const root = path.join(extraction, "squashfs-root");
    await assertPlainDirectory(root, "Extracted AppImage root");
    await scanBoundedAppImageTree(root, BUNDLE_VERIFIER_LIMITS);
    const artifactRoot = await findDesktopServerArtifactRoot(root);
    const manifest = await verifyDesktopServerArtifact(artifactRoot);
    verifyExactBundleTarget(manifest, target);
    return { bundle: candidate, artifactRoot, manifest };
  } finally {
    await rm(extraction, { recursive: true, force: true });
  }
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href;
if (isMain) {
  const result = await verifySourceAppImage(parseArgs(process.argv.slice(2)));
  console.log(`Verified manifest-checked desktop-server resources in ${result.bundle}`);
}
