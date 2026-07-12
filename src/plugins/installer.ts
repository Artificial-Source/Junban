import { createHash, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import * as tar from "tar";
import { sanitizeUrlForLogging } from "../utils/url-sanitizer.js";
import { validateManifestVersionCompatibility } from "./compatibility.js";
import { fetchOutboundNetworkUrl, validateOutboundNetworkUrl } from "./network-policy.js";
import { normalizeSha256Digest } from "./package-integrity.js";
import { PluginManifest } from "./types.js";
import { createLogger } from "../utils/logger.js";

const logger = createLogger("plugin-installer");

/** Strict plugin ID pattern: lowercase alphanumeric + hyphens only. */
const VALID_PLUGIN_ID = /^[a-z0-9][a-z0-9-]*[a-z0-9]$|^[a-z0-9]$/;
const ALLOWED_ARCHIVE_ENTRY_TYPES = new Set(["File", "OldFile", "Directory"]);

export interface PluginArchiveLimits {
  maxCompressedBytes: number;
  /** Complete decompressed tar stream, including headers and metadata records. */
  maxDecompressedBytes: number;
  /** Sum of surfaced regular-file payload sizes. */
  maxExpandedBytes: number;
  maxEntryBytes: number;
  maxEntries: number;
  maxNestingDepth: number;
}

export const DEFAULT_PLUGIN_ARCHIVE_LIMITS: Readonly<PluginArchiveLimits> = Object.freeze({
  maxCompressedBytes: 50 * 1024 * 1024,
  maxDecompressedBytes: 300 * 1024 * 1024,
  maxExpandedBytes: 250 * 1024 * 1024,
  maxEntryBytes: 25 * 1024 * 1024,
  maxEntries: 2_048,
  maxNestingDepth: 20,
});

interface ArchiveEntryHeader {
  type?: string;
  size?: number;
}

interface ArchiveValidationState {
  entries: number;
  expandedBytes: number;
  paths: Set<string>;
}

/** Validate pluginId is safe for use in filesystem paths. */
function validatePluginId(pluginId: string): string | null {
  if (!pluginId || !VALID_PLUGIN_ID.test(pluginId)) {
    return `Invalid plugin ID "${pluginId}": must contain only lowercase letters, digits, and hyphens`;
  }
  return null;
}

function archiveSizeError(limit: number): Error {
  return new Error(`Plugin archive too large (max ${limit / 1024 / 1024}MB compressed)`);
}

function decompressedArchiveSizeError(limit: number): Error {
  return new Error(`Decompressed tar stream exceeds limit (${limit} bytes)`);
}

function normalizeArchivePath(entryPath: string): { normalized: string; depth: number } {
  if (
    !entryPath ||
    entryPath.includes("\0") ||
    entryPath.includes("\\") ||
    entryPath.startsWith("/") ||
    entryPath.startsWith("//") ||
    /^[a-z]:/i.test(entryPath)
  ) {
    throw new Error(`Unsafe archive path: ${entryPath || "[empty]"}`);
  }

  const parts = entryPath.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.length === 0 || parts.some((part) => part === "..")) {
    throw new Error(`Unsafe archive path: ${entryPath}`);
  }

  return { normalized: parts.join("/"), depth: parts.length };
}

function validateArchiveEntry(
  entryPath: string,
  entry: ArchiveEntryHeader,
  limits: PluginArchiveLimits,
  state: ArchiveValidationState,
): void {
  const type = entry.type ?? "Unknown";
  if (!ALLOWED_ARCHIVE_ENTRY_TYPES.has(type)) {
    throw new Error(`Unsupported archive entry type "${type}" at "${entryPath}"`);
  }

  const { normalized, depth } = normalizeArchivePath(entryPath);
  if (depth > limits.maxNestingDepth) {
    throw new Error(
      `Archive entry nesting depth exceeds limit (${limits.maxNestingDepth}): ${entryPath}`,
    );
  }

  state.entries += 1;
  if (state.entries > limits.maxEntries) {
    throw new Error(`Archive entry count exceeds limit (${limits.maxEntries})`);
  }
  if (state.paths.has(normalized)) {
    throw new Error(`Duplicate archive entry path: ${entryPath}`);
  }
  state.paths.add(normalized);

  const size = entry.size ?? 0;
  if (!Number.isSafeInteger(size) || size < 0) {
    throw new Error(`Invalid archive entry size at "${entryPath}"`);
  }
  if (size > limits.maxEntryBytes) {
    throw new Error(`Archive entry exceeds per-entry size limit (${limits.maxEntryBytes} bytes)`);
  }

  state.expandedBytes += size;
  if (state.expandedBytes > limits.maxExpandedBytes) {
    throw new Error(`Archive expanded size exceeds limit (${limits.maxExpandedBytes} bytes)`);
  }
}

function validationState(): ArchiveValidationState {
  return { entries: 0, expandedBytes: 0, paths: new Set() };
}

async function validateArchiveBeforeExtraction(
  archivePath: string,
  limits: PluginArchiveLimits,
): Promise<void> {
  const state = validationState();
  const parser = new tar.Parser({
    strict: true,
    onReadEntry: (entry) => {
      try {
        validateArchiveEntry(entry.path, entry, limits, state);
        entry.resume();
      } catch (err) {
        parser.abort(err instanceof Error ? err : new Error(String(err)));
      }
    },
  });

  // Parser emits entries it cannot process (including unknown type flags) separately.
  parser.on("ignoredEntry", (entry: { path?: string; type?: string }) => {
    parser.abort(
      new Error(
        `Unsupported archive entry type "${entry.type ?? "Unknown"}" at "${entry.path ?? "[unknown]"}"`,
      ),
    );
  });

  let decompressedBytes = 0;
  const decompressedLimit = new Transform({
    transform: (chunk: Buffer, _encoding, callback) => {
      decompressedBytes += chunk.length;
      if (decompressedBytes > limits.maxDecompressedBytes) {
        callback(decompressedArchiveSizeError(limits.maxDecompressedBytes));
        return;
      }
      callback(null, chunk);
    },
  });

  // Count the raw tar bytes before parsing. tar's entry callbacks intentionally hide
  // PAX/GNU metadata records, so entry payload totals alone are not a stream bound.
  await pipeline(
    fs.createReadStream(archivePath),
    createGunzip(),
    decompressedLimit,
    parser,
  );
  if (state.entries === 0) throw new Error("Plugin archive is empty");
}

export interface InstallResult {
  success: boolean;
  error?: string;
}

/**
 * Plugin installer — downloads, verifies, and safely extracts plugin archives.
 */
export class PluginInstaller {
  private readonly limits: PluginArchiveLimits;

  constructor(
    private pluginDir: string,
    private downloadFetch: typeof fetchOutboundNetworkUrl = fetchOutboundNetworkUrl,
    limits: Partial<PluginArchiveLimits> = {},
  ) {
    this.limits = { ...DEFAULT_PLUGIN_ARCHIVE_LIMITS, ...limits };
  }

  /** Download and install a plugin from a tar.gz URL with an expected SHA-256 digest. */
  async install(
    pluginId: string,
    downloadUrl: string,
    expectedSha256: string,
  ): Promise<InstallResult> {
    const idError = validatePluginId(pluginId);
    if (idError) return { success: false, error: idError };

    let normalizedExpectedDigest: string;
    try {
      normalizedExpectedDigest = normalizeSha256Digest(expectedSha256);
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : "Invalid SHA-256 digest",
      };
    }

    const targetDir = path.join(this.pluginDir, pluginId);
    let tempDir: string | undefined;

    try {
      if (fs.existsSync(targetDir)) {
        return { success: false, error: `Plugin "${pluginId}" is already installed` };
      }

      // Keep staging beside the target so final publication is a same-filesystem rename.
      // Root/staging failures are part of the InstallResult contract, not thrown to callers.
      fs.mkdirSync(this.pluginDir, { recursive: true });
      tempDir = fs.mkdtempSync(path.join(this.pluginDir, ".junban-install-"));
      const tempFile = path.join(tempDir, "plugin.tar.gz");
      const tempExtractDir = path.join(tempDir, "extracted");

      const validatedUrl = validateOutboundNetworkUrl(downloadUrl, {
        context: "plugin install download",
        requireHttps: true,
      });

      logger.info(`Downloading plugin "${pluginId}"`, {
        url: sanitizeUrlForLogging(validatedUrl),
      });
      const res = await this.downloadFetch(downloadUrl, {
        context: "plugin install download",
        requireHttps: true,
      });
      if (res.status >= 300 && res.status < 400) {
        return { success: false, error: "Download failed: redirects are not allowed" };
      }
      if (!res.ok) {
        return { success: false, error: `Download failed: HTTP ${res.status}` };
      }
      if (!res.body) {
        return { success: false, error: "Download failed: empty response" };
      }

      const contentLength = res.headers.get("content-length");
      if (contentLength) {
        const declaredSize = Number(contentLength);
        if (Number.isFinite(declaredSize) && declaredSize > this.limits.maxCompressedBytes) {
          return { success: false, error: archiveSizeError(this.limits.maxCompressedBytes).message };
        }
      }

      const hash = createHash("sha256");
      let compressedBytes = 0;
      const hashAndLimit = new Transform({
        transform: (chunk: Buffer, _encoding, callback) => {
          compressedBytes += chunk.length;
          if (compressedBytes > this.limits.maxCompressedBytes) {
            callback(archiveSizeError(this.limits.maxCompressedBytes));
            return;
          }
          hash.update(chunk);
          callback(null, chunk);
        },
      });

      const fileStream = fs.createWriteStream(tempFile, { flags: "wx" });
      // Node's DOM and stream declarations model the same web stream differently.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await pipeline(Readable.fromWeb(res.body as any), hashAndLimit, fileStream);

      const actualDigest = hash.digest();
      const expectedDigest = Buffer.from(normalizedExpectedDigest, "hex");
      if (!timingSafeEqual(actualDigest, expectedDigest)) {
        return { success: false, error: "Plugin archive SHA-256 digest mismatch" };
      }

      // List and validate every header before creating the extraction directory or writing entries.
      await validateArchiveBeforeExtraction(tempFile, this.limits);

      fs.mkdirSync(tempExtractDir, { recursive: false });
      const extractionState = validationState();
      await tar.extract({
        file: tempFile,
        cwd: tempExtractDir,
        strict: true,
        preservePaths: false,
        filter: (entryPath, entry) => {
          validateArchiveEntry(entryPath, entry, this.limits, extractionState);
          return true;
        },
      });

      // Find manifest.json — either at archive root or in one top-level directory.
      let manifestDir = tempExtractDir;
      const extractedEntries = fs.readdirSync(tempExtractDir);
      if (!extractedEntries.includes("manifest.json")) {
        const subdirs = extractedEntries.filter((entry) =>
          fs.lstatSync(path.join(tempExtractDir, entry)).isDirectory(),
        );
        const matchingDirs = subdirs.filter((subdir) =>
          fs.existsSync(path.join(tempExtractDir, subdir, "manifest.json")),
        );
        if (matchingDirs.length !== 1) {
          return { success: false, error: "No unambiguous manifest.json found in archive" };
        }
        manifestDir = path.join(tempExtractDir, matchingDirs[0]);
      }

      const manifestRaw = JSON.parse(
        fs.readFileSync(path.join(manifestDir, "manifest.json"), "utf-8"),
      );
      const result = PluginManifest.safeParse(manifestRaw);
      if (!result.success) {
        return {
          success: false,
          error: `Invalid manifest: ${result.error.issues[0]?.message ?? "unknown error"}`,
        };
      }

      if (result.data.id !== pluginId) {
        return {
          success: false,
          error: `Manifest ID mismatch: requested "${pluginId}" but manifest declares "${result.data.id}"`,
        };
      }

      const compatibilityIssues = validateManifestVersionCompatibility(result.data);
      if (compatibilityIssues.length > 0) {
        return {
          success: false,
          error: compatibilityIssues.map((issue) => issue.message).join("; "),
        };
      }

      if (fs.existsSync(targetDir)) {
        return { success: false, error: `Plugin "${pluginId}" is already installed` };
      }

      // A same-filesystem directory rename is the only operation that publishes the plugin.
      fs.renameSync(manifestDir, targetDir);

      logger.info(`Installed plugin "${pluginId}"`, { path: targetDir });
      return { success: true };
    } catch (err) {
      return {
        success: false,
        error: `Install failed: ${err instanceof Error ? err.message : "unknown error"}`,
      };
    } finally {
      if (tempDir) {
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch {
          // Cleanup is best-effort and never changes the install result.
        }
      }
    }
  }

  /** Uninstall a plugin by removing its directory. */
  async uninstall(pluginId: string): Promise<InstallResult> {
    const idError = validatePluginId(pluginId);
    if (idError) return { success: false, error: idError };

    const targetDir = path.join(this.pluginDir, pluginId);
    if (!fs.existsSync(targetDir)) {
      return { success: false, error: `Plugin "${pluginId}" is not installed` };
    }

    try {
      fs.rmSync(targetDir, { recursive: true, force: true });
      logger.info(`Uninstalled plugin "${pluginId}"`);
      return { success: true };
    } catch (err) {
      return {
        success: false,
        error: `Uninstall failed: ${err instanceof Error ? err.message : "unknown error"}`,
      };
    }
  }
}
