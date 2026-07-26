import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, lstat, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  BUNDLE_SUBPROCESS_MAX_BUFFER,
  BUNDLE_SUBPROCESS_TIMEOUT_MS,
  BUNDLE_VERIFIER_LIMITS,
  discoverBundleInput,
  findDesktopServerArtifactRoot,
  materializeBundle,
  measure7zExtraction,
  parse7zListing,
  parseBundleVerifierArgs,
  scanBoundedTree,
  bundleSubprocessOptions,
  verifyExactBundleTarget,
  verifyTauriBundleResources,
} from "../../scripts/verify-tauri-bundle-resources.mjs";

const execFileAsync = promisify(execFile);
const temporaryDirectories: string[] = [];

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "junban-bundle-resources-test-"));
  temporaryDirectories.push(directory);
  return directory;
}

async function writeManifest(root: string, prefix: string) {
  const manifest = path.join(root, ...prefix.split("/"), "manifest.json");
  await mkdir(path.dirname(manifest), { recursive: true });
  await writeFile(manifest, "{}\n");
  return manifest;
}

function fakeNativeBinary(target: "linux" | "windows") {
  const binary = Buffer.alloc(128);
  if (target === "linux") {
    binary.write("\x7fELF", 0, "binary");
    binary[5] = 1;
    binary.writeUInt16LE(62, 18);
  } else {
    binary.write("MZ", 0, "ascii");
    binary.writeUInt32LE(64, 0x3c);
    binary.write("PE\0\0", 64, "binary");
    binary.writeUInt16LE(0xaa64, 68);
  }
  return binary;
}

async function writeSyntheticArtifact(
  root: string,
  target: string,
  binaryTarget: "linux" | "windows",
) {
  const artifact = path.join(root, "resources", "desktop-server", "artifact");
  const executable = `bin/junban-desktop-server-${target}${binaryTarget === "windows" ? ".exe" : ""}`;
  const files = [
    [executable, fakeNativeBinary(binaryTarget)],
    [
      "resources/desktop-server/node_modules/better-sqlite3/build/Release/better_sqlite3.node",
      fakeNativeBinary(binaryTarget),
    ],
    ["resources/desktop-server/server.mjs", Buffer.from("export {};\n")],
  ] as const;
  for (const [relative, contents] of files) {
    const file = path.join(artifact, ...relative.split("/"));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, contents);
    await chmod(file, 0o755);
  }
  const packageJson = JSON.parse(await readFile("package.json", "utf8"));
  const manifest = {
    format: "junban-desktop-server-artifact",
    version: 1,
    target,
    node: { version: "22.0.0", moduleAbi: "127" },
    addon: { moduleAbi: "127" },
    appVersion: packageJson.version,
    protocol: 1,
    compatibility: { strategy: "exact-app-version", protocol: 1 },
    files: await Promise.all(
      [...files]
        .sort(([left], [right]) => Buffer.from(left).compare(Buffer.from(right)))
        .map(async ([relative, contents]) => ({
          path: relative,
          sha256: createHash("sha256").update(contents).digest("hex"),
          size: contents.length,
          mode: 0o755,
        })),
    ),
  };
  await writeFile(path.join(artifact, "manifest.json"), `${JSON.stringify(manifest)}\n`);
}

async function buildDeb(root: string) {
  const packageRoot = path.join(root, "deb-root");
  await mkdir(path.join(packageRoot, "DEBIAN"), { recursive: true });
  await writeFile(
    path.join(packageRoot, "DEBIAN", "control"),
    "Package: junban-test\nVersion: 1\nArchitecture: amd64\nMaintainer: test\nDescription: test\n",
  );
  await writeSyntheticArtifact(
    path.join(packageRoot, "usr", "lib", "Junban"),
    "x86_64-unknown-linux-gnu",
    "linux",
  );
  const archive = path.join(root, "Junban_1.0.19_amd64.deb");
  await execFileAsync("dpkg-deb", ["--build", packageRoot, archive]);
  return archive;
}

async function buildSetupExe(root: string) {
  const payload = path.join(root, "payload", "$PLUGINSDIR");
  await writeSyntheticArtifact(payload, "aarch64-pc-windows-msvc", "windows");
  const archive = path.join(root, "Junban_1.0.19_arm64-setup.exe");
  await execFileAsync("7z", ["a", "-tzip", archive, "$PLUGINSDIR"], {
    cwd: path.dirname(payload),
  });
  return archive;
}

async function temporaryVerifierEntries(parent: string) {
  return (await readdir(parent)).filter((name) => name.startsWith("junban-bundle-verify-"));
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("Tauri release bundle desktop-server resources", () => {
  it("parses an explicit target and optional deterministic bundle path", () => {
    expect(
      parseBundleVerifierArgs([
        "--target",
        "x86_64-unknown-linux-gnu",
        "--bundle",
        "out/Junban.deb",
      ]),
    ).toEqual({ target: "x86_64-unknown-linux-gnu", bundle: "out/Junban.deb" });
    expect(() =>
      parseBundleVerifierArgs(["--target", "x86_64-unknown-linux-gnu", "--target", "x"]),
    ).toThrow(/Invalid bundle verification argument/);
    expect(() => parseBundleVerifierArgs(["--bundle", "out/Junban.deb"])).toThrow(/Usage/);
  });

  it("discovers exactly the platform package layout", async () => {
    const root = await fixture();
    const linux = path.join(root, "linux");
    const mac = path.join(root, "mac");
    const windows = path.join(root, "windows");
    await mkdir(linux);
    await mkdir(path.join(mac, "Junban.app", "Contents"), { recursive: true });
    await mkdir(windows);
    await writeFile(path.join(linux, "Junban_1.0.19_amd64.deb"), "deb");
    await writeFile(path.join(windows, "Junban_1.0.19_arm64-setup.exe"), "nsis");

    await expect(discoverBundleInput("x86_64-unknown-linux-gnu", linux)).resolves.toMatch(/\.deb$/);
    await expect(discoverBundleInput("aarch64-apple-darwin", mac)).resolves.toBe(
      path.join(mac, "Junban.app"),
    );
    await expect(discoverBundleInput("aarch64-pc-windows-msvc", windows)).resolves.toMatch(
      /-setup\.exe$/,
    );
  });

  it("finds the macOS app layout and extracted Linux/Windows resource layouts", async () => {
    const root = await fixture();
    const layouts = [
      ["mac", "Junban.app/Contents/Resources/resources/desktop-server/artifact"],
      ["linux", "usr/lib/Junban/resources/desktop-server/artifact"],
      ["windows", "archive-0/$PLUGINSDIR/resources/desktop-server/artifact"],
    ] as const;
    for (const [name, prefix] of layouts) {
      const layoutRoot = path.join(root, name);
      const manifest = await writeManifest(layoutRoot, prefix);
      await expect(findDesktopServerArtifactRoot(layoutRoot)).resolves.toBe(path.dirname(manifest));
    }
  });

  it("rejects missing or duplicate bundled manifests", async () => {
    const root = await fixture();
    await expect(findDesktopServerArtifactRoot(root)).rejects.toThrow(/exactly one/);
    await writeManifest(root, "resources/desktop-server/artifact");
    await writeManifest(root, "duplicate/desktop-server/artifact");
    await expect(findDesktopServerArtifactRoot(root)).rejects.toThrow(/found 2/);
  });

  it("rejects an exact target mismatch before accepting a bundle", () => {
    expect(() =>
      verifyExactBundleTarget({ target: "x86_64-unknown-linux-gnu" }, "aarch64-pc-windows-msvc"),
    ).toThrow(/target mismatch/);
  });

  it("fails closed for malformed 7z metadata and configures bounded subprocesses", () => {
    expect(() => parse7zListing("Path = archive.zip\n")).toThrow(/separator/);
    expect(() => parse7zListing("----------\nPath = payload\nFolder = -\n\n")).toThrow(/no size/);
    expect(
      parse7zListing("----------\nPath = payload\nSize = 1\nAttributes = A -rw-r--r--\n\n"),
    ).toEqual([{ path: "payload", size: 1, isFile: true }]);
    expect(() =>
      parse7zListing("----------\nPath = payload\nFolder = -\nSize = 1\nAttributes = \n\n"),
    ).toThrow(/invalid entry type/);
    expect(() =>
      parse7zListing(
        "----------\nPath = payload\nFolder = +\nSize = 0\nAttributes = A -rw-r--r--\n\n",
      ),
    ).toThrow(/ambiguous entry type/);
    expect(() =>
      parse7zListing(
        "----------\nPath = payload\nSize = 1\nAttributes = A -rw-r--r--\n\nPath = payload\nSize = 1\nAttributes = A -rw-r--r--\n\n",
      ),
    ).toThrow(/duplicate entry/);
    expect(() =>
      parse7zListing("----------\nPath = ../payload\nSize = 1\nAttributes = A -rw-r--r--\n\n"),
    ).toThrow(/traversal archive path/);
    expect(() =>
      parse7zListing(
        "----------\nPath = payload\nSize = 1\nAttributes = A -rw-r--r--\nSymbolic Link = target\n\n",
      ),
    ).toThrow(/link or special entry/);
    expect(() => parse7zListing("----------\nWarnings: 1\nnot metadata\n")).toThrow(
      /trailing metadata/,
    );
    expect(bundleSubprocessOptions()).toMatchObject({
      maxBuffer: BUNDLE_SUBPROCESS_MAX_BUFFER,
      timeout: BUNDLE_SUBPROCESS_TIMEOUT_MS,
      env: { LC_ALL: "C", LANG: "C" },
    });
  });

  it("classifies real NSIS records with omitted type fields and unknown sizes", async () => {
    const listing = await readFile("tests/fixtures/nsis-1.0.19-x64-7z-slt.txt", "utf8");

    expect(parse7zListing(listing)).toEqual(
      expect.arrayContaining([
        { path: "$PLUGINSDIR/System.dll", size: 12288, isFile: true },
        { path: "asf-junban.exe", size: undefined, isFile: true },
      ]),
    );
    expect(() => parse7zListing(listing.replace("Type = Nsis", "Type = zip"))).toThrow(
      /invalid entry type/,
    );
  });

  it("streams 7z extraction output within the remaining byte budget", async () => {
    const root = await fixture();
    const payload = path.join(root, "payload.txt");
    const archive = path.join(root, "payload.zip");
    await writeFile(payload, "x".repeat(128));
    await execFileAsync("7z", ["a", "-tzip", archive, "payload.txt"], { cwd: root });

    await expect(measure7zExtraction(archive, 128, BUNDLE_VERIFIER_LIMITS)).resolves.toBe(128);
    await expect(measure7zExtraction(archive, 127, BUNDLE_VERIFIER_LIMITS)).rejects.toThrow(
      /extracted byte limit/,
    );
  });

  it("rejects post-extraction file-count and byte-limit breaches", async () => {
    const root = await fixture();
    await writeFile(path.join(root, "one"), "1234");
    await writeFile(path.join(root, "two"), "5678");
    await expect(scanBoundedTree(root, { maxFiles: 1, maxExtractedBytes: 100 })).rejects.toThrow(
      /file or byte limit/,
    );
    await expect(scanBoundedTree(root, { maxFiles: 10, maxExtractedBytes: 4 })).rejects.toThrow(
      /file or byte limit/,
    );
  });

  it("applies the same bounded scan to macOS app bundles", async () => {
    const root = await fixture();
    const app = path.join(root, "Junban.app");
    await mkdir(path.join(app, "Contents"), { recursive: true });
    await writeFile(path.join(app, "Contents", "first"), "a");
    await writeFile(path.join(app, "Contents", "second"), "b");
    await expect(
      materializeBundle("aarch64-apple-darwin", app, root, { limits: { maxFiles: 1 } }),
    ).rejects.toThrow(/file or byte limit/);
  });

  it("extracts and verifies a real DEB, rejecting declared oversize input and cleaning private roots", async () => {
    const root = await fixture();
    const deb = await buildDeb(root);
    const temporaryParent = path.join(root, "extractions");
    await mkdir(temporaryParent);

    await expect(
      verifyTauriBundleResources({
        target: "x86_64-unknown-linux-gnu",
        bundle: deb,
        temporaryParent,
      }),
    ).resolves.toMatchObject({ manifest: { target: "x86_64-unknown-linux-gnu" } });
    expect(await temporaryVerifierEntries(temporaryParent)).toEqual([]);

    await expect(
      verifyTauriBundleResources({
        target: "x86_64-unknown-linux-gnu",
        bundle: deb,
        temporaryParent,
        limits: { maxExtractedBytes: 1 },
      }),
    ).rejects.toThrow(/extracted file or byte limit/);
    expect(await temporaryVerifierEntries(temporaryParent)).toEqual([]);

    const malformed = path.join(root, "malformed.deb");
    await writeFile(malformed, "not a deb");
    await expect(
      verifyTauriBundleResources({
        target: "x86_64-unknown-linux-gnu",
        bundle: malformed,
        temporaryParent,
      }),
    ).rejects.toThrow();
    expect(await temporaryVerifierEntries(temporaryParent)).toEqual([]);
  });

  it("extracts a real zip-backed setup executable and carries one nested archive budget", async () => {
    const root = await fixture();
    const setup = await buildSetupExe(root);
    const temporaryParent = path.join(root, "extractions");
    await mkdir(temporaryParent);
    await expect(
      verifyTauriBundleResources({
        target: "aarch64-pc-windows-msvc",
        bundle: setup,
        temporaryParent,
      }),
    ).resolves.toMatchObject({ manifest: { target: "aarch64-pc-windows-msvc" } });
    expect(await temporaryVerifierEntries(temporaryParent)).toEqual([]);

    const nestedRoot = path.join(root, "nested");
    await mkdir(nestedRoot);
    const payload = path.join(nestedRoot, "payload.txt");
    await writeFile(payload, "x".repeat(128));
    const inner = path.join(nestedRoot, "inner.zip");
    await execFileAsync("7z", ["a", "-tzip", inner, "payload.txt"], { cwd: nestedRoot });
    const outer = path.join(nestedRoot, "Junban_1.0.19_arm64-setup.exe");
    await execFileAsync("7z", ["a", "-tzip", outer, "inner.zip"], { cwd: nestedRoot });
    const extractionRoot = path.join(root, "nested-extraction");
    await mkdir(extractionRoot);
    const innerSize = (await lstat(inner)).size;
    await expect(
      materializeBundle("aarch64-pc-windows-msvc", outer, extractionRoot, {
        limits: { maxExtractedBytes: innerSize + 1 },
      }),
    ).rejects.toThrow(/extracted file or byte limit/);
  });
});
