#!/usr/bin/env node
import { execFile } from "node:child_process";
import { chmod, lstat, mkdtemp, realpath, rm } from "node:fs/promises";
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
  scanBoundedTree,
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
    await scanBoundedTree(root, BUNDLE_VERIFIER_LIMITS);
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
