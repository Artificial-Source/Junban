import { createHash } from "node:crypto";
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { restorePreparedArtifactInAppDir } from "../../scripts/finalize-source-appimage.mjs";
import { verifyDesktopServerArtifact } from "../../scripts/build-desktop-server.mjs";
import packageMetadata from "../../package.json";

const TARGET = "x86_64-unknown-linux-gnu";
const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "junban-appimage-finalizer-"));
  temporaryDirectories.push(directory);
  return directory;
}

function elfX64(content: string): Buffer {
  const binary = Buffer.alloc(128, 0);
  binary.write("\x7fELF", 0, "binary");
  binary[4] = 2;
  binary[5] = 1;
  binary.writeUInt16LE(62, 18);
  binary.write(content, 32);
  return binary;
}

async function writeArtifact(directory: string): Promise<void> {
  const files = [
    [`bin/junban-desktop-server-${TARGET}`, elfX64("node")],
    [
      "resources/desktop-server/node_modules/better-sqlite3/build/Release/better_sqlite3.node",
      elfX64("addon"),
    ],
    ["resources/desktop-server/server.mjs", Buffer.from("export {};\n")],
  ] as const;
  files.sort(([left], [right]) => Buffer.from(left).compare(Buffer.from(right)));

  for (const [relative, content] of files) {
    const destination = path.join(directory, ...relative.split("/"));
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, content, { mode: 0o755 });
  }
  const manifest = {
    format: "junban-desktop-server-artifact",
    version: 1,
    target: TARGET,
    node: { version: "22.0.0", moduleAbi: "127" },
    addon: { moduleAbi: "127" },
    appVersion: packageMetadata.version,
    protocol: 2,
    compatibility: { strategy: "exact-app-version", protocol: 2 },
    files: files.map(([relative, content]) => ({
      path: relative,
      sha256: createHash("sha256").update(content).digest("hex"),
      size: content.length,
      mode: 0o755,
    })),
  };
  await writeFile(path.join(directory, "manifest.json"), `${JSON.stringify(manifest)}\n`, {
    mode: 0o644,
  });
}

function bundledArtifact(appDir: string): string {
  return path.join(appDir, "usr", "lib", "Junban", "resources", "desktop-server", "artifact");
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("AppImage desktop-server finalization", () => {
  it("restores the exact prepared artifact after a packager mutates the Node SEA", async () => {
    const root = await temporaryDirectory();
    const prepared = path.join(root, "prepared");
    const appDir = path.join(root, "Junban.AppDir");
    const bundled = bundledArtifact(appDir);
    await writeArtifact(prepared);
    await mkdir(path.dirname(bundled), { recursive: true });
    await cp(prepared, bundled, { recursive: true });

    const executable = `bin/junban-desktop-server-${TARGET}`;
    await writeFile(path.join(bundled, executable), elfX64("linuxdeploy-patched"), {
      mode: 0o755,
    });
    await expect(verifyDesktopServerArtifact(bundled)).rejects.toThrow("checksum mismatch");

    await restorePreparedArtifactInAppDir({ target: TARGET, appDir, preparedDirectory: prepared });

    await expect(verifyDesktopServerArtifact(bundled)).resolves.toMatchObject({ target: TARGET });
    expect(await readFile(path.join(bundled, executable))).toEqual(
      await readFile(path.join(prepared, executable)),
    );
  });

  it("fails closed when the AppDir manifest is not the prepared manifest", async () => {
    const root = await temporaryDirectory();
    const prepared = path.join(root, "prepared");
    const appDir = path.join(root, "Junban.AppDir");
    const bundled = bundledArtifact(appDir);
    await writeArtifact(prepared);
    await mkdir(path.dirname(bundled), { recursive: true });
    await cp(prepared, bundled, { recursive: true });
    await writeFile(path.join(bundled, "manifest.json"), "{}\n", { mode: 0o644 });

    await expect(
      restorePreparedArtifactInAppDir({ target: TARGET, appDir, preparedDirectory: prepared }),
    ).rejects.toThrow("differs from the prepared manifest");
    expect(await readFile(path.join(bundled, "manifest.json"), "utf8")).toBe("{}\n");
  });
});
