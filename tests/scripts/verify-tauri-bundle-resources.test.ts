import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  discoverBundleInput,
  findDesktopServerArtifactRoot,
  parseBundleVerifierArgs,
  verifyExactBundleTarget,
} from "../../scripts/verify-tauri-bundle-resources.mjs";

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
});
