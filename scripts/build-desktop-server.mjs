#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import {
  DESKTOP_SERVER_BUILD_COMPATIBILITY,
  DESKTOP_SERVER_PROTOCOL_VERSION,
} from "../src/desktop-server/protocol.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const NODE_MAJOR = 22;
const NODE_MODULE_ABI = "127";
const MANIFEST_NAME = "manifest.json";

const TARGETS = Object.freeze({
  "x86_64-unknown-linux-gnu": { platform: "linux", arch: "x64", format: "elf" },
  "x86_64-unknown-linux-musl": { platform: "linux", arch: "x64", format: "elf" },
  "x86_64-pc-windows-msvc": { platform: "win32", arch: "x64", format: "pe" },
  "aarch64-pc-windows-msvc": { platform: "win32", arch: "arm64", format: "pe" },
  "x86_64-apple-darwin": { platform: "darwin", arch: "x64", format: "macho" },
  "aarch64-apple-darwin": { platform: "darwin", arch: "arm64", format: "macho" },
});

function parseArgs(argv) {
  const options = {};
  const allowed = new Set([
    "target",
    "node",
    "addon",
    "node-version",
    "node-abi",
    "addon-abi",
    "node-platform",
    "node-arch",
    "output",
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith("--")) throw new Error(`Unexpected argument: ${argument}`);
    const name = argument.slice(2);
    if (!allowed.has(name) || Object.hasOwn(options, name)) {
      throw new Error(`Unexpected argument: ${argument}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for --${name}`);
    options[name] = value;
    index += 1;
  }
  return options;
}

export function targetRuntime(target) {
  const runtime = TARGETS[target];
  if (!runtime) throw new Error(`Unsupported Rust target: ${target}`);
  return runtime;
}

export function rustTargetsForRuntime(platform, arch) {
  return Object.entries(TARGETS)
    .filter(([, runtime]) => runtime.platform === platform && runtime.arch === arch)
    .map(([target]) => target);
}

export function defaultRustTarget(platform = process.platform, arch = process.arch) {
  const target = rustTargetsForRuntime(platform, arch).find((value) => !value.endsWith("-musl"));
  if (!target) throw new Error(`No supported Rust target for ${platform}/${arch}`);
  return target;
}

function binaryIdentity(buffer) {
  if (buffer.length >= 20 && buffer[0] === 0x7f && buffer.subarray(1, 4).toString() === "ELF") {
    const littleEndian = buffer[5] === 1;
    const machine = littleEndian ? buffer.readUInt16LE(18) : buffer.readUInt16BE(18);
    const arch = machine === 62 ? "x64" : machine === 183 ? "arm64" : "unknown";
    return { format: "elf", arch };
  }

  if (buffer.length >= 64 && buffer.subarray(0, 2).toString() === "MZ") {
    const headerOffset = buffer.readUInt32LE(0x3c);
    if (
      headerOffset + 6 > buffer.length ||
      buffer.subarray(headerOffset, headerOffset + 4).toString() !== "PE\0\0"
    ) {
      throw new Error("Invalid PE binary header");
    }
    const machine = buffer.readUInt16LE(headerOffset + 4);
    const arch = machine === 0x8664 ? "x64" : machine === 0xaa64 ? "arm64" : "unknown";
    return { format: "pe", arch };
  }

  if (buffer.length >= 8) {
    const magicBe = buffer.readUInt32BE(0);
    const magicLe = buffer.readUInt32LE(0);
    let littleEndian;
    if (magicBe === 0xfeedfacf) littleEndian = false;
    else if (magicLe === 0xfeedfacf) littleEndian = true;
    if (littleEndian !== undefined) {
      const cpu = littleEndian ? buffer.readUInt32LE(4) : buffer.readUInt32BE(4);
      const arch = cpu === 0x01000007 ? "x64" : cpu === 0x0100000c ? "arm64" : "unknown";
      return { format: "macho", arch };
    }
  }

  throw new Error("Unsupported native binary format");
}

export async function verifyNativeBinary(filePath, target) {
  const expected = targetRuntime(target);
  const identity = binaryIdentity(await readFile(filePath));
  if (identity.format !== expected.format || identity.arch !== expected.arch) {
    throw new Error(
      `Native binary architecture mismatch: expected ${expected.format}/${expected.arch}, found ${identity.format}/${identity.arch}`,
    );
  }
  return identity;
}

function readNodeMetadata(nodePath) {
  const output = execFileSync(
    nodePath,
    [
      "-p",
      "JSON.stringify({version:process.versions.node,modules:process.versions.modules,platform:process.platform,arch:process.arch})",
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  return JSON.parse(output);
}

export function validateAddonAbi(addonAbi, nodeAbi) {
  if (String(addonAbi) !== String(nodeAbi)) {
    throw new Error(`Native addon ABI mismatch: Node ABI ${nodeAbi}, addon ABI ${addonAbi}`);
  }
}

export function validateRuntimeMetadata(metadata, target) {
  const expected = targetRuntime(target);
  if (metadata.platform !== expected.platform || metadata.arch !== expected.arch) {
    throw new Error(
      `Node runtime target mismatch: Rust target ${target} requires ${expected.platform}/${expected.arch}, got ${metadata.platform}/${metadata.arch}`,
    );
  }
  const major = Number(String(metadata.version).split(".")[0]);
  if (major !== NODE_MAJOR)
    throw new Error(`Desktop server requires Node ${NODE_MAJOR}, got ${metadata.version}`);
  if (String(metadata.modules) !== NODE_MODULE_ABI) {
    throw new Error(
      `Node module ABI mismatch: Node ${NODE_MAJOR} requires ABI ${NODE_MODULE_ABI}, got ${metadata.modules}`,
    );
  }
}

function packageRoot(specifier) {
  if (specifier === "better-sqlite3") {
    return path.dirname(require.resolve("better-sqlite3/package.json"));
  }
  const betterSqliteRoot = packageRoot("better-sqlite3");
  const betterSqliteRequire = createRequire(path.join(betterSqliteRoot, "package.json"));
  if (specifier === "bindings") {
    return path.dirname(betterSqliteRequire.resolve("bindings/package.json"));
  }
  if (specifier === "file-uri-to-path") {
    const bindingsRoot = packageRoot("bindings");
    const bindingsRequire = createRequire(path.join(bindingsRoot, "package.json"));
    return path.dirname(bindingsRequire.resolve("file-uri-to-path/package.json"));
  }
  throw new Error(`Unsupported runtime package: ${specifier}`);
}

async function inputDetails(inputPath, label) {
  let details;
  try {
    details = await lstat(inputPath);
  } catch {
    throw new Error(`Missing build input: ${label}`);
  }
  if (details.isSymbolicLink()) throw new Error(`Symlink build input is forbidden: ${label}`);
  return details;
}

async function assertFile(filePath, label) {
  const details = await inputDetails(filePath, label);
  if (!details.isFile()) throw new Error(`Build input is not a file: ${label}`);
}

async function assertDirectory(directory, label) {
  const details = await inputDetails(directory, label);
  if (!details.isDirectory()) throw new Error(`Build input is not a directory: ${label}`);
}

async function assertNoSymlinks(inputPath, label) {
  const details = await inputDetails(inputPath, label);
  if (!details.isDirectory()) return;
  for (const entry of await readdir(inputPath)) {
    await assertNoSymlinks(path.join(inputPath, entry), `${label}/${entry}`);
  }
}

async function copyRuntimePackage(name, destination, entries) {
  const source = packageRoot(name);
  await mkdir(destination, { recursive: true });
  for (const entry of entries) {
    const from = path.join(source, entry);
    await assertFileOrDirectory(from, `${name}/${entry}`);
    await assertNoSymlinks(from, `${name}/${entry}`);
    await cp(from, path.join(destination, entry), { recursive: true, dereference: true });
  }
}

async function assertFileOrDirectory(inputPath, label) {
  const details = await inputDetails(inputPath, label);
  if (!details.isFile() && !details.isDirectory()) throw new Error(`Invalid build input: ${label}`);
}

async function listFiles(directory) {
  const result = [];
  async function visit(current) {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = path.join(current, entry.name);
      const relative = path.relative(directory, absolute).split(path.sep).join("/");
      const details = await lstat(absolute);
      if (details.isSymbolicLink())
        throw new Error(`Symlinks are forbidden in desktop artifacts: ${relative}`);
      if (details.isDirectory()) await visit(absolute);
      else if (details.isFile()) result.push(relative);
      else throw new Error(`Unexpected artifact entry type: ${relative}`);
    }
  }
  await visit(directory);
  return result.sort((left, right) => Buffer.from(left).compare(Buffer.from(right)));
}

async function sha256(filePath) {
  return createHash("sha256")
    .update(await readFile(filePath))
    .digest("hex");
}

async function normalizeArtifact(directory, executablePaths) {
  const files = await listFiles(directory);
  for (const relative of files) {
    const absolute = path.join(directory, ...relative.split("/"));
    await chmod(absolute, executablePaths.has(relative) ? 0o755 : 0o644);
    await utimes(absolute, 0, 0);
  }
}

async function createManifest(outputDirectory, metadata, executablePaths) {
  const files = await listFiles(outputDirectory);
  const payloadFiles = files.filter((file) => file !== MANIFEST_NAME);
  const records = [];
  for (const relative of payloadFiles) {
    const absolute = path.join(outputDirectory, ...relative.split("/"));
    const details = await stat(absolute);
    records.push({
      path: relative,
      sha256: await sha256(absolute),
      size: details.size,
      mode: executablePaths.has(relative) ? 0o755 : 0o644,
    });
  }
  const manifest = {
    format: "junban-desktop-server-artifact",
    version: 1,
    target: metadata.target,
    node: { version: metadata.nodeVersion, moduleAbi: metadata.nodeAbi },
    addon: { moduleAbi: metadata.addonAbi },
    appVersion: metadata.appVersion,
    protocol: DESKTOP_SERVER_PROTOCOL_VERSION,
    compatibility: DESKTOP_SERVER_BUILD_COMPATIBILITY,
    files: records,
  };
  await writeFile(
    path.join(outputDirectory, MANIFEST_NAME),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  await chmod(path.join(outputDirectory, MANIFEST_NAME), 0o644);
  await utimes(path.join(outputDirectory, MANIFEST_NAME), 0, 0);
  return manifest;
}

function manifestExecutablePaths(manifest) {
  const target = targetRuntime(manifest.target);
  const executableSuffix = target.platform === "win32" ? ".exe" : "";
  return new Set([
    `bin/junban-desktop-server-${manifest.target}${executableSuffix}`,
    "resources/desktop-server/server.mjs",
    "resources/desktop-server/node_modules/better-sqlite3/build/Release/better_sqlite3.node",
    ...manifest.files
      .map((entry) => entry.path)
      .filter((entryPath) =>
        /^resources\/desktop-server\/plugins\/builtin\/[^/]+\/index\.mjs$/.test(entryPath),
      ),
  ]);
}

export async function verifyManifestFiles(
  outputDirectory,
  manifest,
  platform = process.platform,
) {
  const listed = manifest.files.map((entry) => entry.path);
  const sorted = [...listed].sort((left, right) => Buffer.from(left).compare(Buffer.from(right)));
  if (
    new Set(listed).size !== listed.length ||
    listed.some((value, index) => value !== sorted[index])
  ) {
    throw new Error("Desktop-server manifest paths must be unique and bytewise sorted");
  }

  const actual = (await listFiles(outputDirectory)).filter((file) => file !== MANIFEST_NAME);
  if (actual.length !== listed.length || actual.some((value, index) => value !== listed[index])) {
    throw new Error("Desktop-server artifact contains missing or unexpected files");
  }

  const executablePaths = manifestExecutablePaths(manifest);
  for (const entry of manifest.files) {
    const expectedMode = executablePaths.has(entry.path) ? 0o755 : 0o644;
    if (entry.mode !== expectedMode) {
      throw new Error(`Desktop-server artifact manifest mode is invalid: ${entry.path}`);
    }

    const absolute = path.join(outputDirectory, ...entry.path.split("/"));
    const details = await stat(absolute);
    const mode = details.mode & 0o777;
    if (platform !== "win32" && (mode & 0o002) !== 0) {
      throw new Error(`World-writable runtime file: ${entry.path}`);
    }
    if (
      (platform !== "win32" && mode !== entry.mode) ||
      details.size !== entry.size ||
      (await sha256(absolute)) !== entry.sha256
    ) {
      throw new Error(`Desktop-server artifact checksum mismatch: ${entry.path}`);
    }
  }
  return listed;
}

export async function verifyDesktopServerArtifact(outputDirectory, platform = process.platform) {
  const manifestPath = path.join(outputDirectory, MANIFEST_NAME);
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (manifest.format !== "junban-desktop-server-artifact" || manifest.version !== 1) {
    throw new Error("Invalid desktop-server artifact manifest");
  }
  const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  if (
    manifest.appVersion !== packageJson.version ||
    manifest.addon?.moduleAbi !== manifest.node?.moduleAbi ||
    manifest.protocol !== DESKTOP_SERVER_PROTOCOL_VERSION ||
    manifest.compatibility?.strategy !== DESKTOP_SERVER_BUILD_COMPATIBILITY.strategy ||
    manifest.compatibility?.protocol !== DESKTOP_SERVER_BUILD_COMPATIBILITY.protocol
  ) {
    throw new Error("Desktop-server artifact compatibility metadata mismatch");
  }
  validateRuntimeMetadata(
    {
      version: manifest.node?.version,
      modules: manifest.node?.moduleAbi,
      ...targetRuntime(manifest.target),
    },
    manifest.target,
  );

  const listed = await verifyManifestFiles(outputDirectory, manifest, platform);
  const executable = listed.find((file) => file.startsWith("bin/junban-desktop-server-"));
  const addon =
    "resources/desktop-server/node_modules/better-sqlite3/build/Release/better_sqlite3.node";
  if (!executable || !listed.includes(addon))
    throw new Error("Desktop-server runtime files are incomplete");
  const executableEntries = manifest.files.filter(
    (entry) =>
      entry.path === executable ||
      entry.path === addon ||
      entry.path === "resources/desktop-server/server.mjs" ||
      /resources\/desktop-server\/plugins\/builtin\/[^/]+\/index\.mjs$/.test(entry.path),
  );
  if (executableEntries.some((entry) => entry.mode !== 0o755)) {
    throw new Error("Desktop-server executable runtime file has an invalid mode");
  }
  await verifyNativeBinary(path.join(outputDirectory, ...executable.split("/")), manifest.target);
  await verifyNativeBinary(path.join(outputDirectory, ...addon.split("/")), manifest.target);
  return manifest;
}

async function resolveRuntime(options, target) {
  const expected = targetRuntime(target);
  const nodePath = path.resolve(options.node ?? process.execPath);
  await assertFile(nodePath, "Node executable");
  await verifyNativeBinary(nodePath, target);

  const canExecute = expected.platform === process.platform && expected.arch === process.arch;
  let metadata;
  if (canExecute) {
    metadata = readNodeMetadata(nodePath);
    for (const [option, key] of [
      ["node-version", "version"],
      ["node-abi", "modules"],
      ["node-platform", "platform"],
      ["node-arch", "arch"],
    ]) {
      if (options[option] && String(options[option]) !== String(metadata[key])) {
        throw new Error(`Explicit ${option} does not match the staged Node executable`);
      }
    }
  } else {
    const required = ["node-version", "node-abi", "node-platform", "node-arch"];
    if (required.some((name) => !options[name])) {
      throw new Error(
        `Cross-target Node metadata is required: ${required.map((name) => `--${name}`).join(", ")}`,
      );
    }
    metadata = {
      version: options["node-version"],
      modules: options["node-abi"],
      platform: options["node-platform"],
      arch: options["node-arch"],
    };
  }
  validateRuntimeMetadata(metadata, target);

  const defaultAddon = path.join(
    packageRoot("better-sqlite3"),
    "build",
    "Release",
    "better_sqlite3.node",
  );
  const addonPath = path.resolve(options.addon ?? defaultAddon);
  await assertFile(addonPath, "better-sqlite3 native addon");
  await verifyNativeBinary(addonPath, target);
  const addonAbi = options["addon-abi"] ?? (canExecute ? metadata.modules : undefined);
  if (!addonAbi) throw new Error("Cross-target addon metadata is required: --addon-abi");
  validateAddonAbi(addonAbi, metadata.modules);
  if (canExecute) {
    execFileSync(nodePath, ["-e", "require(process.argv[1])", addonPath], {
      stdio: ["ignore", "ignore", "pipe"],
    });
  }
  return { nodePath, addonPath, addonAbi: String(addonAbi), metadata };
}

export async function buildDesktopServerArtifact(options = {}) {
  const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  const target = options.target ?? process.env.CARGO_BUILD_TARGET ?? defaultRustTarget();
  const runtime = await resolveRuntime(options, target);
  const outputDirectory = path.resolve(
    options.output ?? path.join(root, ".desktop-server", target),
  );
  const resources = path.join(outputDirectory, "resources", "desktop-server");
  const executableName = `junban-desktop-server-${target}${target.includes("windows") ? ".exe" : ""}`;
  const executableRelative = `bin/${executableName}`;

  const requiredDirectories = [
    [path.join(root, "dist"), "built frontend (run pnpm build first)"],
    [path.join(root, "src", "db", "migrations"), "database migrations"],
    [path.join(root, "src", "plugins", "builtin"), "built-in plugins"],
  ];
  for (const [directory, label] of requiredDirectories) {
    await assertDirectory(directory, label);
    await assertNoSymlinks(directory, label);
  }
  await assertFile(path.join(root, "sources.json"), "sources.json");

  await rm(outputDirectory, { recursive: true, force: true });
  await mkdir(path.join(outputDirectory, "bin"), { recursive: true });
  await mkdir(resources, { recursive: true });
  await copyFile(runtime.nodePath, path.join(outputDirectory, executableRelative));

  await build({
    entryPoints: [path.join(root, "src", "server.ts")],
    outfile: path.join(resources, "server.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    external: ["better-sqlite3"],
    banner: {
      js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
    },
    define: {
      __JUNBAN_DESKTOP_SERVER_BUILD_VERSION__: JSON.stringify(packageJson.version),
    },
    logLevel: "warning",
  });

  // Bundling collapses migrate.ts beside server.mjs, so its import.meta-relative
  // migration lookup resolves this top-level resource directory.
  await cp(path.join(root, "src", "db", "migrations"), path.join(resources, "migrations"), {
    recursive: true,
    dereference: true,
  });
  await cp(path.join(root, "dist"), path.join(resources, "frontend"), {
    recursive: true,
    dereference: true,
  });
  await copyFile(path.join(root, "sources.json"), path.join(resources, "sources.json"));

  const builtinSource = path.join(root, "src", "plugins", "builtin");
  const builtinEntries = await readdir(builtinSource, { withFileTypes: true });
  const executablePaths = new Set([executableRelative, "resources/desktop-server/server.mjs"]);
  for (const entry of builtinEntries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (!entry.isDirectory()) continue;
    const sourceDirectory = path.join(builtinSource, entry.name);
    const manifestPath = path.join(sourceDirectory, "manifest.json");
    const entryPath = path.join(sourceDirectory, "index.ts");
    await assertFile(manifestPath, `built-in plugin ${entry.name} manifest`);
    await assertFile(entryPath, `built-in plugin ${entry.name} entry`);
    const destination = path.join(resources, "plugins", "builtin", entry.name);
    await mkdir(destination, { recursive: true });
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.main = "index.mjs";
    await writeFile(
      path.join(destination, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );
    await build({
      entryPoints: [entryPath],
      outfile: path.join(destination, "index.mjs"),
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      external: ["better-sqlite3"],
      loader: { ".sql": "text", ".wasm": "binary" },
      logLevel: "warning",
    });
    executablePaths.add(`resources/desktop-server/plugins/builtin/${entry.name}/index.mjs`);
  }

  const modules = path.join(resources, "node_modules");
  await copyRuntimePackage("better-sqlite3", path.join(modules, "better-sqlite3"), [
    "package.json",
    "LICENSE",
    "lib",
  ]);
  await mkdir(path.join(modules, "better-sqlite3", "build", "Release"), { recursive: true });
  await copyFile(
    runtime.addonPath,
    path.join(modules, "better-sqlite3", "build", "Release", "better_sqlite3.node"),
  );
  await copyRuntimePackage("bindings", path.join(modules, "bindings"), [
    "package.json",
    "LICENSE.md",
    "bindings.js",
  ]);
  await copyRuntimePackage("file-uri-to-path", path.join(modules, "file-uri-to-path"), [
    "package.json",
    "LICENSE",
    "index.js",
  ]);

  executablePaths.add(
    "resources/desktop-server/node_modules/better-sqlite3/build/Release/better_sqlite3.node",
  );
  await normalizeArtifact(outputDirectory, executablePaths);
  await createManifest(
    outputDirectory,
    {
      target,
      nodeVersion: runtime.metadata.version,
      nodeAbi: runtime.metadata.modules,
      addonAbi: runtime.addonAbi,
      appVersion: packageJson.version,
    },
    executablePaths,
  );
  await verifyDesktopServerArtifact(outputDirectory);
  return { outputDirectory, target };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const result = await buildDesktopServerArtifact(options);
  console.log(
    `Built desktop-server artifact for ${result.target} at ${path.relative(root, result.outputDirectory)}`,
  );
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href;
if (isMain) {
  await main();
}
