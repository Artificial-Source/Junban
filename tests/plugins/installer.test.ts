import { createHash } from "node:crypto";
import fs from "node:fs";
import { gzipSync } from "node:zlib";
import os from "node:os";
import path from "node:path";
import * as tar from "tar";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PluginInstaller } from "../../src/plugins/installer.js";
import { PLUGIN_INSTALL_FAILURE_CODES } from "../../src/plugins/install-result.js";

const VALID_DIGEST = "a".repeat(64);

function createTestPluginDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "junban-test-plugins-"));
}

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

interface RawTarEntry {
  name: string;
  type?: "0" | "1" | "2" | "3" | "4" | "5" | "6" | "9" | "g" | "x" | "L" | "K";
  body?: string | Buffer;
  linkName?: string;
}

function writeOctal(header: Buffer, offset: number, length: number, value: number): void {
  header.write(value.toString(8).padStart(length - 1, "0") + "\0", offset, length, "ascii");
}

function createRawTar(entries: RawTarEntry[]): Buffer {
  const chunks: Buffer[] = [];
  for (const rawEntry of entries) {
    const type = rawEntry.type ?? "0";
    const bodyTypes = new Set(["0", "g", "x", "L", "K"]);
    const body = bodyTypes.has(type) ? Buffer.from(rawEntry.body ?? "") : Buffer.alloc(0);
    const header = Buffer.alloc(512);
    header.write(rawEntry.name, 0, 100, "utf8");
    writeOctal(header, 100, 8, type === "5" ? 0o755 : 0o644);
    writeOctal(header, 108, 8, 0);
    writeOctal(header, 116, 8, 0);
    writeOctal(header, 124, 12, body.length);
    writeOctal(header, 136, 12, 0);
    header.fill(0x20, 148, 156);
    header.write(type, 156, 1, "ascii");
    if (rawEntry.linkName) header.write(rawEntry.linkName, 157, 100, "utf8");
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");
    const checksum = header.reduce((sum, byte) => sum + byte, 0);
    header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
    chunks.push(header, body);
    if (body.length % 512 !== 0) chunks.push(Buffer.alloc(512 - (body.length % 512)));
  }
  chunks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(chunks));
}

function paxRecord(key: string, value: string): string {
  let length = Buffer.byteLength(` ${key}=${value}\n`) + 1;
  while (true) {
    const record = `${length} ${key}=${value}\n`;
    const actualLength = Buffer.byteLength(record);
    if (actualLength === length) return record;
    length = actualLength;
  }
}

function manifest(id: string): Record<string, unknown> {
  return {
    id,
    name: "Test Plugin",
    version: "1.0.0",
    author: "test",
    description: "test",
    main: "index.mjs",
    minJunbanVersion: "1.0.0",
  };
}

function rawValidEntries(id: string): RawTarEntry[] {
  return [
    { name: "plugin/", type: "5" },
    { name: "plugin/manifest.json", body: JSON.stringify(manifest(id)) },
    {
      name: "plugin/index.mjs",
      body: "export default class P { async onLoad() {} async onUnload() {} }\n",
    },
  ];
}

describe("PluginInstaller", () => {
  let pluginDir: string;
  let tempDir: string;
  let installer: PluginInstaller;
  let downloadFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    pluginDir = createTestPluginDir();
    tempDir = createTestPluginDir();
    downloadFetch = vi.fn();
    installer = new PluginInstaller(pluginDir, downloadFetch);
  });

  afterEach(() => {
    fs.rmSync(pluginDir, { recursive: true, force: true });
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  async function createArchiveBuffer(
    folderName: string,
    pluginManifest: Record<string, unknown>,
  ): Promise<Buffer> {
    const archiveRoot = path.join(tempDir, `archive-root-${folderName}`);
    const pluginRoot = path.join(archiveRoot, folderName);
    fs.mkdirSync(pluginRoot, { recursive: true });
    fs.writeFileSync(
      path.join(pluginRoot, "manifest.json"),
      JSON.stringify(pluginManifest, null, 2),
    );
    fs.writeFileSync(
      path.join(pluginRoot, "index.mjs"),
      "export default class P { async onLoad() {} async onUnload() {} }\n",
    );

    const archivePath = path.join(tempDir, `${folderName}.tar.gz`);
    await tar.create({ gzip: true, file: archivePath, cwd: archiveRoot }, [folderName]);
    return fs.readFileSync(archivePath);
  }

  function mockArchiveDownload(archive: Buffer): void {
    downloadFetch.mockResolvedValue(
      new Response(archive, {
        status: 200,
        headers: { "content-length": String(archive.length) },
      }),
    );
  }

  async function installArchive(pluginId: string, archive: Buffer, selectedInstaller = installer) {
    mockArchiveDownload(archive);
    return selectedInstaller.install(
      pluginId,
      "https://user:password@example.com/plugin.tar.gz?X-Amz-Signature=secret#token",
      sha256(archive),
    );
  }

  describe("install integrity and network policy", () => {
    it("rejects a malformed digest before downloading", async () => {
      const result = await installer.install(
        "test-plugin",
        "https://example.com/plugin.tar.gz",
        "not-a-digest",
      );

      expect(result).toEqual({
        success: false,
        error: "SHA-256 digest must be exactly 64 hexadecimal characters",
        code: PLUGIN_INSTALL_FAILURE_CODES.INVALID_REQUEST,
      });
      expect(downloadFetch).not.toHaveBeenCalled();
      expect(fs.existsSync(path.join(pluginDir, "test-plugin"))).toBe(false);
    });

    it("rejects a digest mismatch without publishing a plugin", async () => {
      const archive = createRawTar(rawValidEntries("test-plugin"));
      mockArchiveDownload(archive);

      const result = await installer.install(
        "test-plugin",
        "https://example.com/plugin.tar.gz",
        VALID_DIGEST,
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain("SHA-256 digest mismatch");
      expect(result).toMatchObject({ code: PLUGIN_INSTALL_FAILURE_CODES.DIGEST_MISMATCH });
      expect(fs.existsSync(path.join(pluginDir, "test-plugin"))).toBe(false);
    });

    it("redacts signed plugin URL credentials and parameters from logs", async () => {
      const archive = createRawTar(rawValidEntries("test-plugin"));
      mockArchiveDownload(archive);
      const logSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

      try {
        await installer.install(
          "test-plugin",
          "https://user:password@example.com/plugin.tar.gz?api_key=secret#token",
          VALID_DIGEST,
        );

        const output = logSpy.mock.calls.flat().join("\n");
        expect(output).toContain("https://example.com/plugin.tar.gz");
        expect(output).not.toContain("user");
        expect(output).not.toContain("password");
        expect(output).not.toContain("api_key");
        expect(output).not.toContain("secret");
        expect(output).not.toContain("token");
      } finally {
        logSpy.mockRestore();
      }
    });

    it("enforces the compressed size limit while streaming", async () => {
      const archive = createRawTar(rawValidEntries("test-plugin"));
      const limitedInstaller = new PluginInstaller(pluginDir, downloadFetch, {
        maxCompressedBytes: 32,
      });

      const result = await installArchive("test-plugin", archive, limitedInstaller);

      expect(result.success).toBe(false);
      expect(result.error).toContain("too large");
      expect(result).toMatchObject({ code: PLUGIN_INSTALL_FAILURE_CODES.ARCHIVE_TOO_LARGE });
      expect(fs.existsSync(path.join(pluginDir, "test-plugin"))).toBe(false);
    });

    it("rejects non-HTTPS download URLs", async () => {
      const result = await installer.install(
        "test-plugin",
        "http://example.com/plugin.tar.gz",
        VALID_DIGEST,
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain("HTTPS is required");
      expect(downloadFetch).not.toHaveBeenCalled();
    });

    it("rejects localhost download targets", async () => {
      const result = await installer.install(
        "test-plugin",
        "https://localhost/plugin.tar.gz",
        VALID_DIGEST,
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain('host "localhost" is not allowed');
      expect(downloadFetch).not.toHaveBeenCalled();
    });

    it("rejects IPv4-mapped IPv6 private download targets", async () => {
      const result = await installer.install(
        "test-plugin",
        "https://[::ffff:c0a8:0102]/plugin.tar.gz",
        VALID_DIGEST,
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain("local/private IPv6 ranges are not allowed");
      expect(downloadFetch).not.toHaveBeenCalled();
    });

    it("rejects redirect responses to prevent SSRF bypass", async () => {
      downloadFetch.mockResolvedValue(
        new Response(null, {
          status: 302,
          headers: { location: "http://localhost/internal" },
        }),
      );

      const result = await installer.install(
        "test-plugin",
        "https://example.com/plugin.tar.gz",
        VALID_DIGEST,
      );

      expect(result).toMatchObject({
        success: false,
        code: PLUGIN_INSTALL_FAILURE_CODES.DOWNLOAD_FAILED,
        error: expect.stringContaining("redirects are not allowed"),
      });
      expect(downloadFetch).toHaveBeenCalledWith("https://example.com/plugin.tar.gz", {
        context: "plugin install download",
        requireHttps: true,
      });
    });

    it("classifies network failures without exposing the upstream error", async () => {
      downloadFetch.mockRejectedValue(
        new Error("request failed for https://user:pass@example.com/file?token=secret"),
      );

      const result = await installer.install(
        "test-plugin",
        "https://example.com/plugin.tar.gz",
        VALID_DIGEST,
      );

      expect(result).toEqual({
        success: false,
        code: PLUGIN_INSTALL_FAILURE_CODES.DOWNLOAD_FAILED,
        error: "Plugin download failed due to a network error",
      });
      expect(JSON.stringify(result)).not.toContain("secret");
    });
  });

  describe("archive extraction hardening", () => {
    it.each([
      ["traversal", { name: "../escaped.txt", body: "escaped" }],
      ["absolute", { name: "/tmp/escaped.txt", body: "escaped" }],
    ])("rejects %s paths before extraction", async (_label, maliciousEntry) => {
      const archive = createRawTar([...rawValidEntries("test-plugin"), maliciousEntry]);

      const result = await installArchive("test-plugin", archive);

      expect(result.success).toBe(false);
      expect(result.error).toContain("Unsafe archive path");
      expect(fs.existsSync(path.join(pluginDir, "test-plugin"))).toBe(false);
    });

    it.each([
      ["symlink", { name: "plugin/link", type: "2" as const, linkName: "../../outside" }],
      ["hard link", { name: "plugin/link", type: "1" as const, linkName: "plugin/index.mjs" }],
      ["character device", { name: "plugin/device", type: "3" as const }],
      ["block device", { name: "plugin/device", type: "4" as const }],
      ["FIFO", { name: "plugin/fifo", type: "6" as const }],
      ["unsupported", { name: "plugin/unknown", type: "9" as const }],
    ])("rejects %s entries", async (_label, maliciousEntry) => {
      const archive = createRawTar([...rawValidEntries("test-plugin"), maliciousEntry]);

      const result = await installArchive("test-plugin", archive);

      expect(result.success).toBe(false);
      expect(result.error).toContain("Unsupported archive entry type");
      expect(fs.existsSync(path.join(pluginDir, "test-plugin"))).toBe(false);
    });

    it("rejects excessive entry counts", async () => {
      const archive = createRawTar(rawValidEntries("test-plugin"));
      const limitedInstaller = new PluginInstaller(pluginDir, downloadFetch, { maxEntries: 2 });

      const result = await installArchive("test-plugin", archive, limitedInstaller);

      expect(result.success).toBe(false);
      expect(result.error).toContain("entry count exceeds limit");
    });

    it("rejects excessive nesting depth", async () => {
      const archive = createRawTar([
        ...rawValidEntries("test-plugin"),
        { name: "plugin/one/two/three.txt", body: "deep" },
      ]);
      const limitedInstaller = new PluginInstaller(pluginDir, downloadFetch, {
        maxNestingDepth: 3,
      });

      const result = await installArchive("test-plugin", archive, limitedInstaller);

      expect(result.success).toBe(false);
      expect(result.error).toContain("nesting depth exceeds limit");
    });

    it("rejects excessive total expanded bytes", async () => {
      const archive = createRawTar(rawValidEntries("test-plugin"));
      const limitedInstaller = new PluginInstaller(pluginDir, downloadFetch, {
        maxExpandedBytes: 100,
      });

      const result = await installArchive("test-plugin", archive, limitedInstaller);

      expect(result.success).toBe(false);
      expect(result.error).toContain("expanded size exceeds limit");
    });

    it("rejects an excessive per-entry size", async () => {
      const archive = createRawTar([
        { name: "plugin/large.bin", body: "x".repeat(128) },
        ...rawValidEntries("test-plugin"),
      ]);
      const limitedInstaller = new PluginInstaller(pluginDir, downloadFetch, {
        maxEntryBytes: 64,
      });

      const result = await installArchive("test-plugin", archive, limitedInstaller);

      expect(result.success).toBe(false);
      expect(result.error).toContain("per-entry size limit");
    });

    it.each([
      [
        "PAX global metadata",
        {
          name: "pax-global",
          type: "g" as const,
          body: paxRecord("comment", "x".repeat(4_096)),
        },
      ],
      [
        "GNU long-name metadata",
        {
          name: "././@LongLink",
          type: "L" as const,
          body: `${"x".repeat(4_096)}\0`,
        },
      ],
    ])("counts %s in the complete decompressed stream limit", async (_label, metadataEntry) => {
      const archive = createRawTar([metadataEntry, ...rawValidEntries("test-plugin")]);
      const limitedInstaller = new PluginInstaller(pluginDir, downloadFetch, {
        maxDecompressedBytes: 4_096,
      });

      const result = await installArchive("test-plugin", archive, limitedInstaller);

      expect(result.success).toBe(false);
      expect(result.error).toContain("Decompressed tar stream exceeds limit");
      expect(fs.existsSync(path.join(pluginDir, "test-plugin"))).toBe(false);
    });

    it("cleans partial download and extraction staging after failure", async () => {
      const archive = createRawTar([
        ...rawValidEntries("test-plugin"),
        { name: "../escaped.txt", body: "escaped" },
      ]);
      await installArchive("test-plugin", archive);

      const stagingEntries = fs
        .readdirSync(pluginDir)
        .filter((entry) => entry.startsWith(".junban-install-"));
      expect(stagingEntries).toEqual([]);
      expect(fs.existsSync(path.join(pluginDir, "test-plugin"))).toBe(false);
    });
  });

  describe("install result filesystem contract", () => {
    it("classifies an existing plugin as a filesystem conflict", async () => {
      fs.mkdirSync(path.join(pluginDir, "test-plugin"));

      const result = await installer.install(
        "test-plugin",
        "https://example.com/plugin.tar.gz",
        VALID_DIGEST,
      );

      expect(result).toEqual({
        success: false,
        error: 'Plugin "test-plugin" is already installed',
        code: PLUGIN_INSTALL_FAILURE_CODES.CONFLICT,
      });
      expect(downloadFetch).not.toHaveBeenCalled();
    });

    it("returns a failure when the plugin root is a non-directory", async () => {
      const rootFile = path.join(tempDir, "plugin-root-file");
      fs.writeFileSync(rootFile, "not a directory");
      const rootInstaller = new PluginInstaller(rootFile, downloadFetch);

      const result = await rootInstaller.install(
        "test-plugin",
        "https://example.com/plugin.tar.gz",
        VALID_DIGEST,
      );

      expect(result).toMatchObject({
        success: false,
        code: PLUGIN_INSTALL_FAILURE_CODES.FILESYSTEM_FAILED,
        error: "Plugin installation failed: filesystem operation failed",
      });
      expect(downloadFetch).not.toHaveBeenCalled();
    });

    it("returns a failure when staging cannot be created in the plugin root", async () => {
      const stagingError = Object.assign(new Error("permission denied"), { code: "EACCES" });
      const mkdtempSpy = vi.spyOn(fs, "mkdtempSync").mockImplementationOnce(() => {
        throw stagingError;
      });

      try {
        const result = await installer.install(
          "test-plugin",
          "https://example.com/plugin.tar.gz",
          VALID_DIGEST,
        );

        expect(result).toEqual({
          success: false,
          error: "Plugin installation failed: plugin directory is not writable",
          code: PLUGIN_INSTALL_FAILURE_CODES.PERMISSION_DENIED,
        });
        expect(downloadFetch).not.toHaveBeenCalled();
      } finally {
        mkdtempSpy.mockRestore();
      }
    });
  });

  describe("manifest validation and atomic publication", () => {
    it("rejects install when manifest ID mismatches requested pluginId", async () => {
      const archive = await createArchiveBuffer("plugin-folder", manifest("different-id"));

      const result = await installArchive("requested-id", archive);

      expect(result.success).toBe(false);
      expect(result.error).toContain("Manifest ID mismatch");
      expect(fs.existsSync(path.join(pluginDir, "requested-id"))).toBe(false);
    });

    it("rejects install when minJunbanVersion is incompatible", async () => {
      const archive = await createArchiveBuffer("plugin-folder", {
        ...manifest("compat-check"),
        minJunbanVersion: "999.0.0",
      });

      const result = await installArchive("compat-check", archive);

      expect(result.success).toBe(false);
      expect(result.error).toContain("requires Junban >= 999.0.0");
      expect(fs.existsSync(path.join(pluginDir, "compat-check"))).toBe(false);
    });

    it("publishes a complete verified plugin with one atomic rename", async () => {
      const archive = await createArchiveBuffer("atomic-plugin", manifest("atomic-plugin"));
      const targetDir = path.join(pluginDir, "atomic-plugin");
      expect(fs.existsSync(targetDir)).toBe(false);

      const result = await installArchive("atomic-plugin", archive);

      expect(result).toEqual({ success: true });
      expect(fs.readFileSync(path.join(targetDir, "manifest.json"), "utf8")).toContain(
        '"id": "atomic-plugin"',
      );
      expect(fs.existsSync(path.join(targetDir, "index.mjs"))).toBe(true);
    });
  });

  describe("uninstall", () => {
    it("removes an installed plugin directory", async () => {
      const pluginPath = path.join(pluginDir, "test-plugin");
      fs.mkdirSync(pluginPath, { recursive: true });
      fs.writeFileSync(path.join(pluginPath, "manifest.json"), "{}");

      const result = await installer.uninstall("test-plugin");

      expect(result.success).toBe(true);
      expect(fs.existsSync(pluginPath)).toBe(false);
    });

    it("returns error for non-existent plugin", async () => {
      const result = await installer.uninstall("nonexistent");

      expect(result.success).toBe(false);
      expect(result.error).toContain("not installed");
    });
  });
});
