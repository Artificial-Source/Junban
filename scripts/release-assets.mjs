#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const PRODUCT_NAME = "Junban";
const RELEASE_REPOSITORY = "Artificial-Source/Junban";
const UPDATER_TARGETS = [
  {
    key: "darwin-aarch64",
    artifact: (version) => `${PRODUCT_NAME}_${version}_aarch64.app.tar.gz`,
  },
  {
    key: "darwin-aarch64-app",
    artifact: (version) => `${PRODUCT_NAME}_${version}_aarch64.app.tar.gz`,
  },
  {
    key: "darwin-x86_64",
    artifact: (version) => `${PRODUCT_NAME}_${version}_x64.app.tar.gz`,
  },
  {
    key: "darwin-x86_64-app",
    artifact: (version) => `${PRODUCT_NAME}_${version}_x64.app.tar.gz`,
  },
  {
    key: "linux-x86_64-appimage",
    artifact: (version) => `${PRODUCT_NAME}_${version}_amd64.AppImage`,
  },
  {
    key: "linux-x86_64-deb",
    artifact: (version) => `${PRODUCT_NAME}_${version}_amd64.deb`,
  },
  {
    key: "linux-x86_64-rpm",
    artifact: (version) => `${PRODUCT_NAME}-${version}-1.x86_64.rpm`,
  },
  {
    key: "windows-x86_64-msi",
    artifact: (version) => `${PRODUCT_NAME}_${version}_x64_en-US.msi`,
  },
  {
    key: "windows-x86_64-nsis",
    artifact: (version) => `${PRODUCT_NAME}_${version}_x64-setup.exe`,
  },
  {
    key: "windows-aarch64-msi",
    artifact: (version) => `${PRODUCT_NAME}_${version}_arm64_en-US.msi`,
  },
  {
    key: "windows-aarch64-nsis",
    artifact: (version) => `${PRODUCT_NAME}_${version}_arm64-setup.exe`,
  },
];
const STATIC_UPDATER_PLATFORMS = UPDATER_TARGETS.map(({ key }) => key).sort((left, right) =>
  Buffer.from(left).compare(Buffer.from(right)),
);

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

function required(args, name) {
  if (!args[name]) fail(`Missing --${name}`);
  return path.resolve(args[name]);
}

function requiredValue(args, name) {
  if (!args[name]) fail(`Missing --${name}`);
  return args[name];
}

function validateVersion(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`Version must have the form X.Y.Z: ${version}`);
  return version;
}

function releaseAssetNames(version) {
  validateVersion(version);
  const updaterArtifacts = [
    `${PRODUCT_NAME}_${version}_amd64.AppImage`,
    `${PRODUCT_NAME}_${version}_amd64.deb`,
    `${PRODUCT_NAME}-${version}-1.x86_64.rpm`,
    `${PRODUCT_NAME}_${version}_aarch64.app.tar.gz`,
    `${PRODUCT_NAME}_${version}_x64.app.tar.gz`,
    `${PRODUCT_NAME}_${version}_x64_en-US.msi`,
    `${PRODUCT_NAME}_${version}_x64-setup.exe`,
    `${PRODUCT_NAME}_${version}_arm64_en-US.msi`,
    `${PRODUCT_NAME}_${version}_arm64-setup.exe`,
  ];
  return [
    ...updaterArtifacts,
    ...updaterArtifacts.map((name) => `${name}.sig`),
    `${PRODUCT_NAME}_${version}_aarch64.dmg`,
    `${PRODUCT_NAME}_${version}_x64.dmg`,
    "junban-cli.tgz",
    "junban.spdx.json",
    "latest.json",
    "SHA256SUMS",
  ].sort((a, b) => Buffer.from(a).compare(Buffer.from(b)));
}

function collectionSpec(input, platform, version, includeSignatures = true) {
  const root = (...segments) => path.join(input, ...segments);
  const item = (source, name = path.basename(source)) => ({ source, name });
  const signedItem = (source, name = path.basename(source)) => [
    item(source, name),
    ...(includeSignatures ? [item(`${source}.sig`, `${name}.sig`)] : []),
  ];

  if (platform === "linux-x86_64") {
    const bundle = root("x86_64-unknown-linux-gnu", "release", "bundle");
    const appImage = `${PRODUCT_NAME}_${version}_amd64.AppImage`;
    const deb = `${PRODUCT_NAME}_${version}_amd64.deb`;
    const rpm = `${PRODUCT_NAME}-${version}-1.x86_64.rpm`;
    return [
      ...signedItem(path.join(bundle, "appimage", appImage)),
      ...signedItem(path.join(bundle, "deb", deb)),
      ...signedItem(path.join(bundle, "rpm", rpm)),
    ];
  }

  const windows = {
    "windows-x86_64": { triple: "x86_64-pc-windows-msvc", arch: "x64" },
    "windows-aarch64": { triple: "aarch64-pc-windows-msvc", arch: "arm64" },
  }[platform];
  if (windows) {
    const bundle = root(windows.triple, "release", "bundle");
    const msi = `${PRODUCT_NAME}_${version}_${windows.arch}_en-US.msi`;
    const nsis = `${PRODUCT_NAME}_${version}_${windows.arch}-setup.exe`;
    return [
      ...signedItem(path.join(bundle, "msi", msi)),
      ...signedItem(path.join(bundle, "nsis", nsis)),
    ];
  }

  const mac = {
    "macos-aarch64": { triple: "aarch64-apple-darwin", arch: "aarch64" },
    "macos-x86_64": { triple: "x86_64-apple-darwin", arch: "x64" },
  }[platform];
  if (mac) {
    const bundle = root(mac.triple, "release", "bundle");
    const updaterSource = path.join(bundle, "macos", `${PRODUCT_NAME}.app.tar.gz`);
    const updaterName = `${PRODUCT_NAME}_${version}_${mac.arch}.app.tar.gz`;
    return [
      item(path.join(bundle, "dmg", `${PRODUCT_NAME}_${version}_${mac.arch}.dmg`)),
      ...signedItem(updaterSource, updaterName),
    ];
  }

  fail(`Unsupported release platform: ${platform}`);
}

function assertRegularFile(file, label = file) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch {
    fail(`Required file does not exist: ${label}`);
  }
  if (!stat.isFile() || stat.isSymbolicLink())
    fail(`Required path is not a regular file: ${label}`);
}

function filesRecursively(directory) {
  if (!fs.existsSync(directory)) fail(`Directory does not exist: ${directory}`);
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const item = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) fail(`Symbolic links are not allowed in release input: ${item}`);
    if (entry.isDirectory()) return filesRecursively(item);
    if (!entry.isFile()) fail(`Non-regular release input is not allowed: ${item}`);
    return [item];
  });
}

function copyFlat(items, outputDirectory) {
  fs.mkdirSync(outputDirectory, { recursive: true });
  const seen = new Map();
  for (const item of items.sort((a, b) => a.name.localeCompare(b.name))) {
    assertRegularFile(item.source);
    const existing = seen.get(item.name);
    if (existing)
      fail(`Duplicate release asset basename ${item.name}: ${existing} and ${item.source}`);
    seen.set(item.name, item.source);
    fs.copyFileSync(item.source, path.join(outputDirectory, item.name));
  }
}

function isStagedInput(name) {
  return (
    /^Junban_\d+\.\d+\.\d+_amd64\.(?:AppImage|deb)(?:\.sig)?$/.test(name) ||
    /^Junban-\d+\.\d+\.\d+-1\.x86_64\.rpm(?:\.sig)?$/.test(name) ||
    /^Junban_\d+\.\d+\.\d+_(?:aarch64|x64)\.dmg$/.test(name) ||
    /^Junban_\d+\.\d+\.\d+_(?:aarch64|x64)\.app\.tar\.gz(?:\.sig)?$/.test(name) ||
    /^Junban_\d+\.\d+\.\d+_(?:x64|arm64)_en-US\.msi(?:\.sig)?$/.test(name) ||
    /^Junban_\d+\.\d+\.\d+_(?:x64|arm64)-setup\.exe(?:\.sig)?$/.test(name) ||
    name === "junban-cli.tgz" ||
    name === "junban.spdx.json"
  );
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
  if (repository !== RELEASE_REPOSITORY) fail(`Release repository must be ${RELEASE_REPOSITORY}`);
  if (tag !== `v${version}`) fail(`Release tag must be v${version}`);
  const names = fs.readdirSync(directory).sort();
  const platforms = Object.fromEntries(
    UPDATER_TARGETS.map(({ key, artifact }) => {
      const artifactName = artifact(version);
      const signatureName = `${artifactName}.sig`;
      if (!names.includes(artifactName))
        fail(`Updater target ${key} has no artifact: ${artifactName}`);
      if (!names.includes(signatureName))
        fail(`Updater target ${key} has no signature: ${signatureName}`);
      const signature = fs.readFileSync(path.join(directory, signatureName), "utf8").trim();
      if (!signature) fail(`Updater signature is empty: ${signatureName}`);
      return [
        key,
        {
          signature,
          url: `https://github.com/${repository}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(artifactName)}`,
        },
      ];
    }),
  );
  const latest = { version, notes, pub_date: pubDate, platforms };
  fs.writeFileSync(path.join(directory, "latest.json"), `${JSON.stringify(latest, null, 2)}\n`);
}

function checksum(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function flatFiles(directory) {
  if (!fs.existsSync(directory)) fail(`Directory does not exist: ${directory}`);
  return fs
    .readdirSync(directory, { withFileTypes: true })
    .map((entry) => {
      const file = path.join(directory, entry.name);
      if (!entry.isFile() || entry.isSymbolicLink())
        fail(`Release directories must contain only regular files: ${file}`);
      return entry.name;
    })
    .sort((a, b) => Buffer.from(a).compare(Buffer.from(b)));
}

function writeChecksums(directory) {
  const names = flatFiles(directory).filter((name) => name !== "SHA256SUMS");
  const content = names
    .map((name) => `${checksum(path.join(directory, name))}  ${name}\n`)
    .join("");
  fs.writeFileSync(path.join(directory, "SHA256SUMS"), content);
}

function sealUnsigned(directory) {
  const manifestName = "UNSIGNED_SHA256SUMS";
  const files = filesRecursively(directory)
    .filter((file) => path.basename(file) !== manifestName)
    .map((file) => path.relative(directory, file).split(path.sep).join("/"))
    .sort((a, b) => Buffer.from(a).compare(Buffer.from(b)));
  if (files.length === 0) fail("Unsigned artifact directory is empty");
  const content = files
    .map((name) => `${checksum(path.join(directory, name))}  ${name}\n`)
    .join("");
  fs.writeFileSync(path.join(directory, manifestName), content);
  return files.length;
}

function validateUpdaterMetadata(directory, names, latest) {
  const platformKeys = Object.keys(latest.platforms ?? {}).sort();
  if (
    platformKeys.length !== STATIC_UPDATER_PLATFORMS.length ||
    STATIC_UPDATER_PLATFORMS.some((platform, index) => platformKeys[index] !== platform)
  ) {
    fail(
      `latest.json must contain exactly these platforms: ${STATIC_UPDATER_PLATFORMS.join(", ")}`,
    );
  }
  if (latest.pub_date && Number.isNaN(Date.parse(latest.pub_date)))
    fail("latest.json pub_date must be an RFC 3339 date");

  for (const target of UPDATER_TARGETS) {
    const platform = target.key;
    const entry = latest.platforms[platform];
    if (typeof entry?.url !== "string" || typeof entry?.signature !== "string")
      fail(`latest.json is missing platform data: ${platform}`);
    let url;
    try {
      url = new URL(entry.url);
    } catch {
      fail(`latest.json has an invalid URL for ${platform}`);
    }
    const expectedPrefix = `/${RELEASE_REPOSITORY}/releases/download/v${latest.version}/`;
    if (url.origin !== "https://github.com" || !url.pathname.startsWith(expectedPrefix))
      fail(`latest.json has an unexpected release URL for ${platform}`);
    const assetName = decodeURIComponent(url.pathname.slice(expectedPrefix.length));
    if (!assetName || assetName.includes("/") || !names.includes(assetName))
      fail(`latest.json references missing asset: ${assetName || entry.url}`);
    const expectedAssetName = target.artifact(latest.version);
    if (assetName !== expectedAssetName)
      fail(`latest.json target ${platform} must reference ${expectedAssetName}`);
    const signatureName = `${assetName}.sig`;
    if (!names.includes(signatureName))
      fail(`latest.json updater has no signature file: ${assetName}`);
    const signature = fs.readFileSync(path.join(directory, signatureName), "utf8").trim();
    if (!signature || entry.signature !== signature)
      fail(`latest.json signature does not match ${signatureName}`);
  }
}

function validateRelease(directory) {
  const names = flatFiles(directory);
  const stale = names.find((name) => /saydo|docket/i.test(name));
  if (stale) fail(`Release asset contains stale branding: ${stale}`);

  let latest;
  try {
    latest = JSON.parse(fs.readFileSync(path.join(directory, "latest.json"), "utf8"));
  } catch (error) {
    fail(`latest.json is not valid JSON: ${error.message}`);
  }
  const version = validateVersion(latest.version ?? "");
  const expectedNames = releaseAssetNames(version);
  const missing = expectedNames.filter((name) => !names.includes(name));
  const unexpected = names.filter((name) => !expectedNames.includes(name));
  if (missing.length > 0) fail(`Release is missing required assets: ${missing.join(", ")}`);
  if (unexpected.length > 0) fail(`Release contains unexpected assets: ${unexpected.join(", ")}`);

  validateSbom(path.join(directory, "junban.spdx.json"));
  for (const signatureName of names.filter((name) => name.endsWith(".sig"))) {
    const artifactName = signatureName.slice(0, -4);
    if (!names.includes(artifactName)) fail(`Updater signature has no artifact: ${signatureName}`);
    if (!fs.readFileSync(path.join(directory, signatureName), "utf8").trim())
      fail(`Updater signature is empty: ${signatureName}`);
  }
  validateUpdaterMetadata(directory, names, latest);

  const sumLines = fs
    .readFileSync(path.join(directory, "SHA256SUMS"), "utf8")
    .trimEnd()
    .split("\n");
  const sums = new Map();
  for (const line of sumLines) {
    const match = line.match(/^([0-9a-f]{64})  (.+)$/);
    if (!match) fail(`Malformed SHA256SUMS line: ${line}`);
    if (sums.has(match[2])) fail(`Duplicate SHA256SUMS entry: ${match[2]}`);
    sums.set(match[2], match[1]);
  }
  const checksummedNames = names.filter((name) => name !== "SHA256SUMS");
  if (
    sumLines.length !== checksummedNames.length ||
    sums.size !== checksummedNames.length ||
    checksummedNames.some((name) => !sums.has(name))
  ) {
    fail("SHA256SUMS does not cover every release asset exactly once");
  }
  for (const name of checksummedNames) {
    if (checksum(path.join(directory, name)) !== sums.get(name)) fail(`Checksum mismatch: ${name}`);
  }
  return { assets: names.length, checksums: sums.size, platforms: STATIC_UPDATER_PLATFORMS.length };
}

function compareDirectories(expectedDirectory, actualDirectory) {
  const expectedNames = flatFiles(expectedDirectory);
  const actualNames = flatFiles(actualDirectory);
  if (
    expectedNames.length !== actualNames.length ||
    expectedNames.some((name, index) => name !== actualNames[index])
  ) {
    const missing = expectedNames.filter((name) => !actualNames.includes(name));
    const unexpected = actualNames.filter((name) => !expectedNames.includes(name));
    fail(
      `Release file set differs from immutable candidate (missing: ${missing.join(", ") || "none"}; unexpected: ${unexpected.join(", ") || "none"})`,
    );
  }
  for (const name of expectedNames) {
    const expected = fs.readFileSync(path.join(expectedDirectory, name));
    const actual = fs.readFileSync(path.join(actualDirectory, name));
    if (!expected.equals(actual)) fail(`Release bytes differ from immutable candidate: ${name}`);
  }
  return expectedNames.length;
}

function run() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  if (command === "collect" || command === "collect-unsigned") {
    const input = required(args, "input");
    const output = required(args, "output");
    const platform = requiredValue(args, "platform");
    const version = validateVersion(requiredValue(args, "version"));
    const unsigned = command === "collect-unsigned";
    const assets = collectionSpec(input, platform, version, !unsigned);
    for (const asset of assets) assertRegularFile(asset.source);
    fs.rmSync(output, { recursive: true, force: true });
    copyFlat(assets, output);
    console.log(
      `Collected ${assets.length} ${platform} ${unsigned ? "unsigned " : ""}desktop/updater artifacts.`,
    );
    return;
  }
  if (command === "seal-unsigned") {
    const files = sealUnsigned(required(args, "directory"));
    console.log(`Checksum-sealed ${files} unsigned build inputs.`);
    return;
  }
  if (command === "stage") {
    const input = required(args, "input");
    const output = required(args, "output");
    for (const value of ["repository", "tag", "version", "pub-date", "notes-file"])
      requiredValue(args, value);
    const version = validateVersion(args.version);
    const selected = filesRecursively(input)
      .filter((file) => isStagedInput(path.basename(file)))
      .map((source) => ({ source, name: path.basename(source) }));
    fs.rmSync(output, { recursive: true, force: true });
    copyFlat(selected, output);
    validateSbom(path.join(output, "junban.spdx.json"));
    generateUpdaterJson(output, {
      repository: args.repository,
      tag: args.tag,
      version,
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
  if (command === "compare") {
    const files = compareDirectories(required(args, "expected"), required(args, "actual"));
    console.log(`Matched ${files} files byte-for-byte to the immutable release candidate.`);
    return;
  }
  fail(
    "Usage: release-assets.mjs <collect|collect-unsigned|seal-unsigned|stage|verify|compare> [options]",
  );
}

try {
  run();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
