#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const REQUIRED_ASSETS = [
  ["junban-cli.tgz", (name) => name === "junban-cli.tgz"],
  ["Linux AppImage", (name) => /\.AppImage$/i.test(name)],
  ["Linux Debian package", (name) => /_amd64\.deb$/i.test(name)],
  ["Linux RPM package", (name) => /\.rpm$/i.test(name)],
  ["macOS Apple Silicon DMG", (name) => /_aarch64\.dmg$/i.test(name)],
  ["macOS Intel DMG", (name) => /_x64\.dmg$/i.test(name)],
  ["macOS Apple Silicon updater", (name) => /_aarch64\.app\.tar\.gz$/i.test(name)],
  ["macOS Intel updater", (name) => /_x64\.app\.tar\.gz$/i.test(name)],
  ["Windows MSI", (name) => /_x64.*\.msi$/i.test(name)],
  ["Windows NSIS installer", (name) => /_x64-setup\.exe$/i.test(name)],
];
const REQUIRED_UPDATER_PLATFORMS = [
  "darwin-aarch64",
  "darwin-aarch64-app",
  "darwin-x86_64",
  "darwin-x86_64-app",
  "linux-x86_64",
  "linux-x86_64-appimage",
  "linux-x86_64-deb",
  "linux-x86_64-rpm",
  "windows-x86_64",
  "windows-x86_64-msi",
  "windows-x86_64-nsis",
];

function fail(message) {
  throw new Error(message);
}

function parseArgs(args) {
  const parsed = { _: [] };
  for (let i = 0; i < args.length; i += 1) {
    if (!args[i].startsWith("--")) {
      parsed._.push(args[i]);
      continue;
    }
    const key = args[i].slice(2);
    const value = args[i + 1];
    if (!value || value.startsWith("--")) fail(`Missing value for --${key}`);
    parsed[key] = value;
    i += 1;
  }
  return parsed;
}

function filesRecursively(directory) {
  if (!fs.existsSync(directory)) fail(`Directory does not exist: ${directory}`);
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const item = path.join(directory, entry.name);
    return entry.isDirectory() ? filesRecursively(item) : [item];
  });
}

function isDesktopOrUpdater(name) {
  return (
    /\.(?:AppImage|deb|rpm|dmg|msi|exe)$/i.test(name) ||
    /(?:\.AppImage|\.deb|\.rpm|\.app)\.tar\.gz(?:\.sig)?$/i.test(name) ||
    /\.(?:msi|nsis)\.zip(?:\.sig)?$/i.test(name)
  );
}

function copyFlat(sourceFiles, outputDirectory) {
  fs.mkdirSync(outputDirectory, { recursive: true });
  const seen = new Map();
  for (const source of sourceFiles.sort()) {
    const name = path.basename(source);
    const existing = seen.get(name);
    if (existing) fail(`Duplicate release asset basename ${name}: ${existing} and ${source}`);
    seen.set(name, source);
    fs.copyFileSync(source, path.join(outputDirectory, name));
  }
}

function updaterCoordinates(signatureName) {
  if (/_aarch64\.app\.tar\.gz\.sig$/i.test(signatureName)) return ["darwin", "aarch64", "app"];
  if (/_x64\.app\.tar\.gz\.sig$/i.test(signatureName)) return ["darwin", "x86_64", "app"];
  if (/\.AppImage\.tar\.gz\.sig$/i.test(signatureName)) return ["linux", "x86_64", "appimage"];
  if (/\.deb\.tar\.gz\.sig$/i.test(signatureName)) return ["linux", "x86_64", "deb"];
  if (/\.rpm\.tar\.gz\.sig$/i.test(signatureName)) return ["linux", "x86_64", "rpm"];
  if (/\.msi\.zip\.sig$/i.test(signatureName)) return ["windows", "x86_64", "msi"];
  if (/\.nsis\.zip\.sig$/i.test(signatureName)) return ["windows", "x86_64", "nsis"];
  return null;
}

function validateSbom(file) {
  let sbom;
  try {
    sbom = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    fail(`SBOM is not valid JSON: ${error.message}`);
  }
  if (!/^SPDX-2\./.test(sbom.spdxVersion ?? "")) fail("SBOM must be SPDX 2.x JSON");
  if (!Array.isArray(sbom.packages) || sbom.packages.length === 0)
    fail("SBOM contains no packages");
  const purls = sbom.packages.flatMap((pkg) =>
    (pkg.externalRefs ?? [])
      .filter((ref) => ref.referenceType === "purl")
      .map((ref) => ref.referenceLocator),
  );
  if (!purls.some((purl) => purl.startsWith("pkg:npm/")))
    fail("SBOM has no npm dependency inventory");
  if (!purls.some((purl) => purl.startsWith("pkg:cargo/")))
    fail("SBOM has no Cargo dependency inventory");
}

function generateUpdaterJson(directory, { repository, tag, version, notes, pubDate }) {
  const names = fs.readdirSync(directory).sort();
  const entries = new Map();
  for (const signatureName of names.filter((name) => name.endsWith(".sig"))) {
    const coordinates = updaterCoordinates(signatureName);
    if (!coordinates) continue;
    const artifactName = signatureName.slice(0, -4);
    if (!names.includes(artifactName)) fail(`Updater signature has no artifact: ${signatureName}`);
    const [os, arch, bundle] = coordinates;
    const value = {
      signature: fs.readFileSync(path.join(directory, signatureName), "utf8").trim(),
      url: `https://github.com/${repository}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(artifactName)}`,
    };
    if (!value.signature) fail(`Updater signature is empty: ${signatureName}`);
    entries.set(`${os}-${arch}-${bundle}`, value);
  }

  for (const [osArch, preferredBundle] of [
    ["darwin-aarch64", "app"],
    ["darwin-x86_64", "app"],
    ["linux-x86_64", "appimage"],
    ["windows-x86_64", "msi"],
  ]) {
    const value = entries.get(`${osArch}-${preferredBundle}`);
    if (value) entries.set(osArch, value);
  }

  const missing = REQUIRED_UPDATER_PLATFORMS.filter((key) => !entries.has(key));
  if (missing.length > 0) fail(`Updater metadata is missing platforms: ${missing.join(", ")}`);

  const platforms = Object.fromEntries(
    REQUIRED_UPDATER_PLATFORMS.map((key) => [key, entries.get(key)]),
  );
  const latest = { version, notes, pub_date: pubDate, platforms };
  fs.writeFileSync(path.join(directory, "latest.json"), `${JSON.stringify(latest, null, 2)}\n`);
}

function checksum(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function writeChecksums(directory) {
  const names = fs
    .readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== "SHA256SUMS")
    .map((entry) => entry.name)
    .sort((a, b) => Buffer.from(a).compare(Buffer.from(b)));
  const content = names
    .map((name) => `${checksum(path.join(directory, name))}  ${name}\n`)
    .join("");
  fs.writeFileSync(path.join(directory, "SHA256SUMS"), content);
}

function validateRelease(directory) {
  const names = fs
    .readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
  const stale = names.find((name) => /saydo|docket/i.test(name));
  if (stale) fail(`Release asset contains stale branding: ${stale}`);
  const missingAssets = REQUIRED_ASSETS.filter(([, matches]) => !names.some(matches)).map(
    ([label]) => label,
  );
  for (const required of ["latest.json", "junban.spdx.json", "SHA256SUMS"]) {
    if (!names.includes(required)) missingAssets.push(required);
  }
  if (missingAssets.length > 0)
    fail(`Release is missing required assets: ${missingAssets.join(", ")}`);

  validateSbom(path.join(directory, "junban.spdx.json"));
  const latest = JSON.parse(fs.readFileSync(path.join(directory, "latest.json"), "utf8"));
  const missingPlatforms = REQUIRED_UPDATER_PLATFORMS.filter(
    (platform) => !latest.platforms?.[platform]?.url || !latest.platforms?.[platform]?.signature,
  );
  if (missingPlatforms.length > 0)
    fail(`latest.json is missing platforms: ${missingPlatforms.join(", ")}`);
  for (const entry of Object.values(latest.platforms)) {
    const assetName = decodeURIComponent(new URL(entry.url).pathname.split("/").pop());
    if (!names.includes(assetName)) fail(`latest.json references missing asset: ${assetName}`);
  }

  const sumLines = fs
    .readFileSync(path.join(directory, "SHA256SUMS"), "utf8")
    .trimEnd()
    .split("\n");
  const sums = new Map();
  for (const line of sumLines) {
    const match = line.match(/^([0-9a-f]{64})  (.+)$/);
    if (!match) fail(`Malformed SHA256SUMS line: ${line}`);
    sums.set(match[2], match[1]);
  }
  const expectedNames = names.filter((name) => name !== "SHA256SUMS");
  if (sums.size !== expectedNames.length || expectedNames.some((name) => !sums.has(name))) {
    fail("SHA256SUMS does not cover every release asset exactly once");
  }
  for (const name of expectedNames) {
    if (checksum(path.join(directory, name)) !== sums.get(name)) fail(`Checksum mismatch: ${name}`);
  }
  return {
    assets: names.length,
    checksums: sums.size,
    platforms: REQUIRED_UPDATER_PLATFORMS.length,
  };
}

function required(args, name) {
  if (!args[name]) fail(`Missing --${name}`);
  return path.resolve(args[name]);
}

function run() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  if (command === "collect") {
    const input = required(args, "input");
    const output = required(args, "output");
    const assets = filesRecursively(input).filter((file) =>
      isDesktopOrUpdater(path.basename(file)),
    );
    if (assets.length === 0) fail(`No desktop or updater artifacts found under ${input}`);
    fs.rmSync(output, { recursive: true, force: true });
    copyFlat(assets, output);
    console.log(`Collected ${assets.length} desktop/updater artifacts.`);
    return;
  }
  if (command === "stage") {
    const input = required(args, "input");
    const output = required(args, "output");
    for (const value of ["repository", "tag", "version", "pub-date", "notes-file"]) {
      if (!args[value]) fail(`Missing --${value}`);
    }
    const selected = filesRecursively(input).filter((file) => {
      const name = path.basename(file);
      return isDesktopOrUpdater(name) || name === "junban-cli.tgz" || name === "junban.spdx.json";
    });
    fs.rmSync(output, { recursive: true, force: true });
    copyFlat(selected, output);
    validateSbom(path.join(output, "junban.spdx.json"));
    generateUpdaterJson(output, {
      repository: args.repository,
      tag: args.tag,
      version: args.version,
      notes: fs.readFileSync(path.resolve(args["notes-file"]), "utf8").trim(),
      pubDate: args["pub-date"],
    });
    writeChecksums(output);
    const result = validateRelease(output);
    console.log(
      `Staged ${result.assets} release assets with ${result.platforms} updater platforms.`,
    );
    return;
  }
  if (command === "verify") {
    const result = validateRelease(required(args, "directory"));
    console.log(
      `Verified ${result.assets} assets, ${result.checksums} checksums, and ${result.platforms} updater platforms.`,
    );
    return;
  }
  fail("Usage: release-assets.mjs <collect|stage|verify> [options]");
}

try {
  run();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
