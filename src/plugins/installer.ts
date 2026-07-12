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
import {
  PLUGIN_INSTALL_FAILURE_CODES,
  pluginInstallFailure,
  type PluginInstallResult,
} from "./install-result.js";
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

class ArchiveLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArchiveLimitError";
  }
}

function archiveSizeError(limit: number): ArchiveLimitError {
  return new ArchiveLimitError(
    `Plugin archive too large (max ${limit / 1024 / 1024}MB compressed)`,
  );
}

function decompressedArchiveSizeError(limit: number): ArchiveLimitError {
  return new ArchiveLimitError(`Decompressed tar stream exceeds limit (${limit} bytes)`);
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
    throw new Error("Unsafe archive path in plugin archive");
  }

  const parts = entryPath.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.length === 0 || parts.some((part) => part === "..")) {
    throw new Error("Unsafe archive path in plugin archive");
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
    throw new Error(`Unsupported archive entry type "${type}"`);
  }

  const { normalized, depth } = normalizeArchivePath(entryPath);
  if (depth > limits.maxNestingDepth) {
    throw new ArchiveLimitError(
      `Archive entry nesting depth exceeds limit (${limits.maxNestingDepth})`,
    );
  }

  state.entries += 1;
  if (state.entries > limits.maxEntries) {
    throw new ArchiveLimitError(`Archive entry count exceeds limit (${limits.maxEntries})`);
  }
  if (state.paths.has(normalized)) {
    throw new Error("Duplicate archive entry path");
  }
  state.paths.add(normalized);

  const size = entry.size ?? 0;
  if (!Number.isSafeInteger(size) || size < 0) {
    throw new Error("Invalid archive entry size");
  }
  if (size > limits.maxEntryBytes) {
    throw new ArchiveLimitError(
      `Archive entry exceeds per-entry size limit (${limits.maxEntryBytes} bytes)`,
    );
  }

  state.expandedBytes += size;
  if (state.expandedBytes > limits.maxExpandedBytes) {
    throw new ArchiveLimitError(
      `Archive expanded size exceeds limit (${limits.maxExpandedBytes} bytes)`,
    );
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
    parser.abort(new Error(`Unsupported archive entry type "${entry.type ?? "Unknown"}"`));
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
  await pipeline(fs.createReadStream(archivePath), createGunzip(), decompressedLimit, parser);
  if (state.entries === 0) throw new Error("Plugin archive is empty");
}

export type InstallResult = PluginInstallResult;

export interface UninstallResult {
  success: boolean;
  error?: string;
}

function filesystemFailure(error: unknown): PluginInstallResult {
  const code =
    error &&
    typeof error === "object" &&
    "code" in error &&
    ((error as { code?: unknown }).code === "EACCES" ||
      (error as { code?: unknown }).code === "EPERM")
      ? PLUGIN_INSTALL_FAILURE_CODES.PERMISSION_DENIED
      : PLUGIN_INSTALL_FAILURE_CODES.FILESYSTEM_FAILED;
  const message =
    code === PLUGIN_INSTALL_FAILURE_CODES.PERMISSION_DENIED
      ? "Plugin installation failed: plugin directory is not writable"
      : "Plugin installation failed: filesystem operation failed";
  return pluginInstallFailure(code, message);
}

function isFilesystemError(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  return new Set(["EACCES", "EPERM", "ENOSPC", "EROFS", "EDQUOT", "EIO"]).has(
    String((error as { code?: unknown }).code),
  );
}

function archiveFailure(error: unknown): PluginInstallResult {
  if (error instanceof ArchiveLimitError) {
    return pluginInstallFailure(PLUGIN_INSTALL_FAILURE_CODES.ARCHIVE_TOO_LARGE, error.message);
  }

  const rawMessage = error instanceof Error ? error.message : "";
  const safeMessage =
    /^(Unsafe archive path|Unsupported archive entry type|Duplicate archive entry path|Invalid archive entry size|Plugin archive is empty)/.test(
      rawMessage,
    )
      ? rawMessage
      : "Plugin archive validation failed";
  return pluginInstallFailure(PLUGIN_INSTALL_FAILURE_CODES.ARCHIVE_INVALID, safeMessage);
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
    if (idError) {
      return pluginInstallFailure(PLUGIN_INSTALL_FAILURE_CODES.INVALID_REQUEST, idError);
    }

    let normalizedExpectedDigest: string;
    try {
      normalizedExpectedDigest = normalizeSha256Digest(expectedSha256);
    } catch (error) {
      return pluginInstallFailure(
        PLUGIN_INSTALL_FAILURE_CODES.INVALID_REQUEST,
        error instanceof Error ? error.message : "Invalid SHA-256 digest",
      );
    }

    let validatedUrl: URL;
    try {
      validatedUrl = validateOutboundNetworkUrl(downloadUrl, {
        context: "plugin install download",
        requireHttps: true,
      });
    } catch (error) {
      return pluginInstallFailure(
        PLUGIN_INSTALL_FAILURE_CODES.INVALID_REQUEST,
        error instanceof Error ? error.message : "Invalid plugin download URL",
      );
    }

    const targetDir = path.join(this.pluginDir, pluginId);
    let tempDir: string | undefined;

    try {
      if (fs.existsSync(targetDir)) {
        return pluginInstallFailure(
          PLUGIN_INSTALL_FAILURE_CODES.CONFLICT,
          `Plugin "${pluginId}" is already installed`,
        );
      }

      // Keep staging beside the target so final publication is a same-filesystem rename.
      try {
        fs.mkdirSync(this.pluginDir, { recursive: true });
        tempDir = fs.mkdtempSync(path.join(this.pluginDir, ".junban-install-"));
      } catch (error) {
        return filesystemFailure(error);
      }
      const tempFile = path.join(tempDir, "plugin.tar.gz");
      const tempExtractDir = path.join(tempDir, "extracted");

      logger.info(`Downloading plugin "${pluginId}"`, {
        url: sanitizeUrlForLogging(validatedUrl),
      });

      let res: Response;
      try {
        res = await this.downloadFetch(downloadUrl, {
          context: "plugin install download",
          requireHttps: true,
        });
      } catch {
        return pluginInstallFailure(
          PLUGIN_INSTALL_FAILURE_CODES.DOWNLOAD_FAILED,
          "Plugin download failed due to a network error",
        );
      }
      if (res.status >= 300 && res.status < 400) {
        return pluginInstallFailure(
          PLUGIN_INSTALL_FAILURE_CODES.DOWNLOAD_FAILED,
          "Plugin download failed: redirects are not allowed",
        );
      }
      if (!res.ok) {
        return pluginInstallFailure(
          PLUGIN_INSTALL_FAILURE_CODES.DOWNLOAD_FAILED,
          `Plugin download failed: HTTP ${res.status}`,
        );
      }
      if (!res.body) {
        return pluginInstallFailure(
          PLUGIN_INSTALL_FAILURE_CODES.DOWNLOAD_FAILED,
          "Plugin download failed: empty response",
        );
      }

      const contentLength = res.headers.get("content-length");
      if (contentLength) {
        const declaredSize = Number(contentLength);
        if (Number.isFinite(declaredSize) && declaredSize > this.limits.maxCompressedBytes) {
          return pluginInstallFailure(
            PLUGIN_INSTALL_FAILURE_CODES.ARCHIVE_TOO_LARGE,
            archiveSizeError(this.limits.maxCompressedBytes).message,
          );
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

      try {
        const fileStream = fs.createWriteStream(tempFile, { flags: "wx" });
        // Node's DOM and stream declarations model the same web stream differently.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await pipeline(Readable.fromWeb(res.body as any), hashAndLimit, fileStream);
      } catch (error) {
        if (error instanceof ArchiveLimitError) return archiveFailure(error);
        if (isFilesystemError(error)) return filesystemFailure(error);
        return pluginInstallFailure(
          PLUGIN_INSTALL_FAILURE_CODES.DOWNLOAD_FAILED,
          "Plugin download failed due to a network error",
        );
      }

      const actualDigest = hash.digest();
      const expectedDigest = Buffer.from(normalizedExpectedDigest, "hex");
      if (!timingSafeEqual(actualDigest, expectedDigest)) {
        return pluginInstallFailure(
          PLUGIN_INSTALL_FAILURE_CODES.DIGEST_MISMATCH,
          "Plugin archive SHA-256 digest mismatch",
        );
      }

      try {
        // Validate every header before creating the extraction directory or writing entries.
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
      } catch (error) {
        if (isFilesystemError(error)) return filesystemFailure(error);
        return archiveFailure(error);
      }

      // Find manifest.json — either at archive root or in one top-level directory.
      let manifestDir = tempExtractDir;
      let manifestRaw: unknown;
      try {
        const extractedEntries = fs.readdirSync(tempExtractDir);
        if (!extractedEntries.includes("manifest.json")) {
          const subdirs = extractedEntries.filter((entry) =>
            fs.lstatSync(path.join(tempExtractDir, entry)).isDirectory(),
          );
          const matchingDirs = subdirs.filter((subdir) =>
            fs.existsSync(path.join(tempExtractDir, subdir, "manifest.json")),
          );
          if (matchingDirs.length !== 1) {
            return pluginInstallFailure(
              PLUGIN_INSTALL_FAILURE_CODES.MANIFEST_INVALID,
              "No unambiguous manifest.json found in archive",
            );
          }
          manifestDir = path.join(tempExtractDir, matchingDirs[0]);
        }
        manifestRaw = JSON.parse(fs.readFileSync(path.join(manifestDir, "manifest.json"), "utf-8"));
      } catch {
        return pluginInstallFailure(
          PLUGIN_INSTALL_FAILURE_CODES.MANIFEST_INVALID,
          "Plugin manifest could not be read or parsed",
        );
      }

      const result = PluginManifest.safeParse(manifestRaw);
      if (!result.success) {
        return pluginInstallFailure(
          PLUGIN_INSTALL_FAILURE_CODES.MANIFEST_INVALID,
          `Invalid manifest: ${result.error.issues[0]?.message ?? "unknown error"}`,
        );
      }

      if (result.data.id !== pluginId) {
        return pluginInstallFailure(
          PLUGIN_INSTALL_FAILURE_CODES.MANIFEST_INVALID,
          `Manifest ID mismatch: requested "${pluginId}" but manifest declares "${result.data.id}"`,
        );
      }

      const compatibilityIssues = validateManifestVersionCompatibility(result.data);
      if (compatibilityIssues.length > 0) {
        return pluginInstallFailure(
          PLUGIN_INSTALL_FAILURE_CODES.INCOMPATIBLE,
          compatibilityIssues.map((issue) => issue.message).join("; "),
        );
      }

      if (fs.existsSync(targetDir)) {
        return pluginInstallFailure(
          PLUGIN_INSTALL_FAILURE_CODES.CONFLICT,
          `Plugin "${pluginId}" is already installed`,
        );
      }

      try {
        // A same-filesystem directory rename is the only operation that publishes the plugin.
        fs.renameSync(manifestDir, targetDir);
      } catch (error) {
        const errorCode =
          error && typeof error === "object" && "code" in error
            ? String((error as { code?: unknown }).code)
            : "";
        if (errorCode === "EEXIST" || errorCode === "ENOTEMPTY") {
          return pluginInstallFailure(
            PLUGIN_INSTALL_FAILURE_CODES.CONFLICT,
            `Plugin "${pluginId}" is already installed`,
          );
        }
        return filesystemFailure(error);
      }

      logger.info(`Installed plugin "${pluginId}"`);
      return { success: true };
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
  async uninstall(pluginId: string): Promise<UninstallResult> {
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
