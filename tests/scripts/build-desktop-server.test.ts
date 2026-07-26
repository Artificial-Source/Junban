import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  defaultRustTarget,
  rustTargetsForRuntime,
  validateAddonAbi,
  validateRuntimeMetadata,
  verifyManifestFiles,
  verifyNativeBinary,
} from "../../scripts/build-desktop-server.mjs";

const cleanup: string[] = [];

afterEach(async () => {
  await Promise.all(
    cleanup.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("desktop-server artifact validation", () => {
  it("makes staged smoke use the shared manifest verifier", async () => {
    const smokeSource = await readFile(
      path.join(process.cwd(), "scripts", "test-desktop-server.mjs"),
      "utf8",
    );
    const diagnosticSource = await readFile(
      path.join(process.cwd(), "scripts", "desktop-server-early-eof-diagnostic.mjs"),
      "utf8",
    );

    expect(smokeSource).toMatch(
      /import\s*\{[\s\S]*?verifyManifestFiles,[\s\S]*?\}\s*from "\.\/build-desktop-server\.mjs"/,
    );
    expect(smokeSource).toMatch(/await verifyManifestFiles\(artifact, manifest\);/);
    expect(smokeSource).not.toMatch(/async function verifyArtifactManifest/);
    expect(smokeSource).not.toMatch(/mode\s*!==\s*entry\.mode/);
    expect(smokeSource).not.toMatch(/details\.mode/);
    expect(smokeSource).toContain("Desktop-server protocol error ${message.kind}/${message.code}");
    expect(smokeSource).toContain('from "./desktop-server-early-eof-diagnostic.mjs"');
    expect(diagnosticSource).toContain("PROTOCOL_ERROR_CODES.has(value.code)");
    expect(smokeSource).toContain(
      `const DESKTOP_SERVER_ADMIT_FRAME = '{"kind":"admit","protocol":2}\\n'`,
    );
    expect(smokeSource).not.toContain("run.stderr()");
    expect(smokeSource).not.toMatch(/One-shot recovery[^\n]*\$\{stderr\}/);
  });

  it("rejects a Node ABI or platform that does not match the Rust target", () => {
    expect(() =>
      validateRuntimeMetadata(
        { version: "22.22.0", modules: "128", platform: "linux", arch: "x64" },
        "x86_64-unknown-linux-gnu",
      ),
    ).toThrowError(/ABI mismatch/);
    expect(() =>
      validateRuntimeMetadata(
        { version: "22.22.0", modules: "127", platform: "darwin", arch: "x64" },
        "x86_64-unknown-linux-gnu",
      ),
    ).toThrowError(/target mismatch/);
    expect(() => validateAddonAbi("128", "127")).toThrowError(/addon ABI mismatch/);
  });

  it("rejects a native executable staged for the wrong target", async () => {
    if (process.platform !== "linux" || process.arch !== "x64") return;
    await expect(
      verifyNativeBinary(process.execPath, "x86_64-pc-windows-msvc"),
    ).rejects.toThrowError(/architecture mismatch/);
    expect(defaultRustTarget("linux", "x64")).toBe("x86_64-unknown-linux-gnu");
  });

  it("maps Windows ARM64 deterministically for smoke artifacts and runtime metadata", () => {
    expect(defaultRustTarget("win32", "arm64")).toBe("aarch64-pc-windows-msvc");
    expect(rustTargetsForRuntime("win32", "arm64")).toEqual(["aarch64-pc-windows-msvc"]);
  });

  it("accepts Windows-emulated modes only when executable roles have canonical modes", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "junban-windows-mode-test-"));
    cleanup.push(directory);
    const relative = "bin/junban-desktop-server-x86_64-pc-windows-msvc.exe";
    const executable = path.join(directory, ...relative.split("/"));
    const contents = "windows executable fixture\n";
    await mkdir(path.dirname(executable), { recursive: true });
    await writeFile(executable, contents);
    await chmod(executable, 0o666);
    const manifest = {
      target: "x86_64-pc-windows-msvc",
      files: [
        {
          path: relative,
          sha256: createHash("sha256").update(contents).digest("hex"),
          size: Buffer.byteLength(contents),
          mode: 0o755,
        },
      ],
    };
    await writeFile(path.join(directory, "manifest.json"), "{}\n");

    await expect(verifyManifestFiles(directory, manifest, "win32")).resolves.toEqual([relative]);
    manifest.files[0].mode = 0o644;
    await expect(verifyManifestFiles(directory, manifest, "win32")).rejects.toThrowError(
      /manifest mode is invalid/,
    );
  });

  it("detects manifest payload tampering and unexpected files", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "junban-artifact-manifest-test-"));
    cleanup.push(directory);
    const payload = path.join(directory, "payload.txt");
    const contents = "verified\n";
    await writeFile(payload, contents);
    await chmod(payload, 0o644);
    const manifest = {
      target: "x86_64-unknown-linux-gnu",
      files: [
        {
          path: "payload.txt",
          sha256: createHash("sha256").update(contents).digest("hex"),
          size: Buffer.byteLength(contents),
          mode: 0o644,
        },
      ],
    };
    await writeFile(path.join(directory, "manifest.json"), "{}\n");

    await expect(verifyManifestFiles(directory, manifest)).resolves.toEqual(["payload.txt"]);
    if (process.platform !== "win32") {
      const link = path.join(directory, "payload-link.txt");
      await symlink("payload.txt", link);
      await expect(verifyManifestFiles(directory, manifest)).rejects.toThrowError(/Symlinks/);
      await unlink(link);
    }
    await chmod(payload, 0o666);
    await expect(verifyManifestFiles(directory, manifest, "win32")).resolves.toEqual([
      "payload.txt",
    ]);
    await expect(verifyManifestFiles(directory, manifest, "linux")).rejects.toThrowError(
      /World-writable/,
    );

    manifest.files[0].mode = 0o666;
    await expect(verifyManifestFiles(directory, manifest, "win32")).rejects.toThrowError(
      /manifest mode is invalid/,
    );
    await expect(verifyManifestFiles(directory, manifest, "linux")).rejects.toThrowError(
      /manifest mode is invalid/,
    );

    manifest.files[0].mode = 0o644;
    await chmod(payload, 0o600);
    await expect(verifyManifestFiles(directory, manifest, "linux")).rejects.toThrowError(
      /checksum mismatch/,
    );
    await chmod(payload, 0o644);
    await writeFile(payload, "tampered\n");
    await expect(verifyManifestFiles(directory, manifest)).rejects.toThrowError(
      /checksum mismatch/,
    );

    await writeFile(payload, contents);
    await writeFile(path.join(directory, "unexpected.txt"), await readFile(payload));
    await expect(verifyManifestFiles(directory, manifest)).rejects.toThrowError(/unexpected files/);
  });
});
