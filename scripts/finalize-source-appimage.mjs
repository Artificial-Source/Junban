#!/usr/bin/env node
import { execFile } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { constants, createReadStream, createWriteStream } from "node:fs";
import {
  access,
  cp,
  lstat,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { verifyDesktopServerArtifact } from "./build-desktop-server.mjs";
import {
  TAURI_DESKTOP_SERVER_GENERATED,
  verifyPreparedTauriDesktopServer,
} from "./prepare-tauri-desktop-server.mjs";
import {
  BUNDLE_SUBPROCESS_MAX_BUFFER,
  findDesktopServerArtifactRoot,
  verifyExactBundleTarget,
} from "./verify-tauri-bundle-resources.mjs";
import { verifySourceAppImage } from "./verify-source-appimage.mjs";

const execFileAsync = promisify(execFile);
const MAX_APPIMAGE_RUNTIME_BYTES = 16 * 1024 * 1024;
const REPACK_TIMEOUT_MS = 10 * 60 * 1000;

// tauri-cli-v2.11.2's tauri-bundler linux/appimage/linuxdeploy.rs copies both generic
// resources and appimage.files into the AppDir before invoking linuxdeploy. A custom mapping
// therefore cannot restore an ELF resource after linuxdeploy patches it; finalization must repack.

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument !== "--target" && argument !== "--bundle" && argument !== "--plugin") {
      throw new Error(`Unexpected AppImage finalization argument: ${argument}`);
    }
    const value = argv[index + 1];
    const name = argument.slice(2);
    if (!value || value.startsWith("--") || Object.hasOwn(options, name)) {
      throw new Error(`Invalid AppImage finalization argument: ${argument}`);
    }
    options[name] = value;
    index += 1;
  }
  if (!options.target || !options.bundle) {
    throw new Error(
      "Usage: finalize-source-appimage.mjs --target <rust-target> --bundle <AppImage>",
    );
  }
  return options;
}

async function assertPlainFile(file, label) {
  const details = await lstat(file);
  if (details.isSymbolicLink() || !details.isFile()) {
    throw new Error(`${label} is not a plain file: ${file}`);
  }
  return details;
}

async function assertPlainDirectory(directory, label) {
  const details = await lstat(directory);
  if (details.isSymbolicLink() || !details.isDirectory()) {
    throw new Error(`${label} is not a plain directory: ${directory}`);
  }
}

async function findAppDir(bundle) {
  const parent = path.dirname(bundle);
  const entries = await readdir(parent, { withFileTypes: true });
  const candidates = entries.filter(
    (entry) => !entry.isSymbolicLink() && entry.isDirectory() && entry.name.endsWith(".AppDir"),
  );
  if (candidates.length !== 1) {
    throw new Error(
      `Expected exactly one Tauri AppDir beside ${bundle}; found ${candidates.length}`,
    );
  }
  return path.join(parent, candidates[0].name);
}

export async function restorePreparedArtifactInAppDir({
  target,
  appDir,
  preparedDirectory = TAURI_DESKTOP_SERVER_GENERATED,
}) {
  const preparedManifest = await verifyPreparedTauriDesktopServer(target, preparedDirectory);
  await assertPlainDirectory(appDir, "Tauri AppDir");
  const bundledArtifact = await findDesktopServerArtifactRoot(appDir);
  await assertPlainDirectory(bundledArtifact, "Bundled desktop-server artifact");

  const preparedManifestBytes = await readFile(path.join(preparedDirectory, "manifest.json"));
  const bundledManifestBytes = await readFile(path.join(bundledArtifact, "manifest.json"));
  if (!preparedManifestBytes.equals(bundledManifestBytes)) {
    throw new Error("Tauri AppDir desktop-server manifest differs from the prepared manifest");
  }

  await rm(bundledArtifact, { recursive: true, force: false });
  await cp(preparedDirectory, bundledArtifact, {
    recursive: true,
    dereference: false,
    preserveTimestamps: true,
  });
  const restoredManifest = await verifyDesktopServerArtifact(bundledArtifact);
  verifyExactBundleTarget(restoredManifest, target);
  if (JSON.stringify(restoredManifest) !== JSON.stringify(preparedManifest)) {
    throw new Error("Restored AppDir desktop-server manifest changed during replacement");
  }
  return { artifactRoot: bundledArtifact, manifest: restoredManifest };
}

function appImageArchitecture(target) {
  const architecture = target.split("-", 1)[0];
  const supported = new Set(["x86_64", "aarch64", "i686", "armv7"]);
  if (
    !supported.has(architecture) ||
    (!target.endsWith("-linux-gnu") && !target.endsWith("-linux-musl"))
  ) {
    throw new Error(`Unsupported AppImage target: ${target}`);
  }
  return architecture;
}

function defaultPluginPath() {
  const cache = process.env.XDG_CACHE_HOME
    ? path.resolve(process.env.XDG_CACHE_HOME)
    : path.join(os.homedir(), ".cache");
  return path.join(cache, "tauri", "linuxdeploy-plugin-appimage.AppImage");
}

async function preserveRuntime(bundle, destination) {
  const details = await assertPlainFile(bundle, "AppImage bundle");
  const { stdout } = await execFileAsync(bundle, ["--appimage-offset"], {
    env: { ...process.env, LC_ALL: "C", LANG: "C" },
    maxBuffer: BUNDLE_SUBPROCESS_MAX_BUFFER,
    timeout: 30_000,
  });
  const value = stdout.trim();
  if (!/^[1-9]\d*$/.test(value)) throw new Error("AppImage reported an invalid runtime offset");
  const offset = Number(value);
  if (
    !Number.isSafeInteger(offset) ||
    offset > MAX_APPIMAGE_RUNTIME_BYTES ||
    offset >= details.size
  ) {
    throw new Error("AppImage runtime offset is outside the accepted range");
  }
  await pipeline(
    createReadStream(bundle, { start: 0, end: offset - 1 }),
    createWriteStream(destination, { flags: "wx", mode: 0o700 }),
  );
}

async function repackAppDir({ target, appDir, bundle, plugin }) {
  const pluginPath = path.resolve(plugin ?? defaultPluginPath());
  await assertPlainFile(pluginPath, "Tauri AppImage output plugin");
  await access(pluginPath, constants.X_OK);

  const temporaryDirectory = await mkdtemp(
    path.join(path.dirname(bundle), ".junban-appimage-finalize-"),
  );
  const candidate = path.join(temporaryDirectory, path.basename(bundle));
  const runtime = path.join(temporaryDirectory, "runtime");
  try {
    await preserveRuntime(bundle, runtime);
    await execFileAsync(pluginPath, ["--appimage-extract-and-run", `--appdir=${appDir}`], {
      env: {
        ...process.env,
        ARCH: appImageArchitecture(target),
        LDAI_OUTPUT: candidate,
        LDAI_RUNTIME_FILE: runtime,
        LC_ALL: "C",
        LANG: "C",
      },
      maxBuffer: BUNDLE_SUBPROCESS_MAX_BUFFER,
      timeout: REPACK_TIMEOUT_MS,
    });
    await verifySourceAppImage({ target, bundle: candidate });
    await rename(candidate, bundle);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

export async function finalizeSourceAppImage({ target, bundle, plugin } = {}) {
  if (!target || !bundle) throw new Error("A Rust target and AppImage are required.");
  appImageArchitecture(target);
  const candidate = path.resolve(bundle);
  await assertPlainFile(candidate, "AppImage bundle");
  try {
    await lstat(`${candidate}.sig`);
    throw new Error("Refusing to replace an AppImage that already has a detached signature");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }

  const appDir = await findAppDir(candidate);
  await restorePreparedArtifactInAppDir({ target, appDir });
  await repackAppDir({ target, appDir, bundle: candidate, plugin });
  return verifySourceAppImage({ target, bundle: candidate });
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href;
if (isMain) {
  const result = await finalizeSourceAppImage(parseArgs(process.argv.slice(2)));
  console.log(`Finalized exact manifest-checked desktop-server resources in ${result.bundle}`);
}
