import fs from "node:fs";
import path from "node:path";

export const PRIVATE_DIRECTORY_MODE = 0o700;
export const PRIVATE_FILE_MODE = 0o600;

const IS_POSIX =
  typeof globalThis.process !== "undefined" && globalThis.process.platform !== "win32";
const NO_FOLLOW = IS_POSIX ? (fs.constants.O_NOFOLLOW ?? 0) : 0;
const DIRECTORY_ONLY = IS_POSIX ? (fs.constants.O_DIRECTORY ?? 0) : 0;

export class PrivacyError extends Error {
  /**
   * @param {string} message
   * @param {{ cause?: unknown }} [options]
   */
  constructor(message, options) {
    super(message, options);
    this.name = "PrivacyError";
  }
}

/** @param {string} targetPath */
function resolved(targetPath) {
  return path.resolve(targetPath);
}

/**
 * @param {string} targetPath
 * @returns {fs.Stats | null}
 */
function lstatIfPresent(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return null;
    throw privacyFailure(targetPath, "inspect", error);
  }
}

/**
 * @param {string} targetPath
 * @param {string} action
 * @param {unknown} cause
 * @param {boolean} [existing]
 */
function privacyFailure(targetPath, action, cause, existing = false) {
  const guidance = existing
    ? "Fix its ownership/permissions or choose another path. Existing data was left untouched."
    : "Choose a private writable location and try again; no sensitive data was written.";
  return new PrivacyError(
    `Cannot ${action} sensitive path "${targetPath}" privately. ${guidance}`,
    { cause },
  );
}

/**
 * @param {string} targetPath
 * @param {fs.Stats} stats
 * @param {"file" | "directory"} expectedType
 */
function assertSafeType(targetPath, stats, expectedType) {
  if (stats.isSymbolicLink()) {
    throw new PrivacyError(
      `Refusing sensitive path "${targetPath}" because it is a symbolic link. Choose a real ${expectedType} owned by Junban.`,
    );
  }
  const matches = expectedType === "file" ? stats.isFile() : stats.isDirectory();
  if (!matches) {
    throw new PrivacyError(`Refusing sensitive path "${targetPath}": expected a ${expectedType}.`);
  }
}

/**
 * Ownership is checked from the opened object, never from path metadata used
 * before opening it. This check must run before every permission repair.
 *
 * @param {string} targetPath
 * @param {fs.Stats} stats
 */
function assertEffectiveUserOwner(targetPath, stats) {
  const runtimeProcess = globalThis.process;
  if (!IS_POSIX || typeof runtimeProcess?.geteuid !== "function") return;
  const effectiveUid = runtimeProcess.geteuid();
  if (stats.uid !== effectiveUid) {
    throw new PrivacyError(
      `Refusing sensitive path "${targetPath}" because it is owned by uid ${stats.uid}, not effective uid ${effectiveUid}. Existing data was left untouched.`,
    );
  }
}

/**
 * Private pathname ancestry may be controlled only by root or by this process.
 * Sticky directories prevent entry deletion, but do not make foreign-owned path
 * components trustworthy.
 *
 * @param {string} targetPath
 * @param {fs.Stats} stats
 */
function assertTrustedAncestorOwner(targetPath, stats) {
  const runtimeProcess = globalThis.process;
  if (!IS_POSIX || typeof runtimeProcess?.geteuid !== "function") return;
  const effectiveUid = runtimeProcess.geteuid();
  if (stats.uid !== 0 && stats.uid !== effectiveUid) {
    throw new PrivacyError(
      `Refusing sensitive path "${targetPath}" because it is owned by uid ${stats.uid}, not root or effective uid ${effectiveUid}.`,
    );
  }
}

/**
 * Validate every existing ancestor through a no-follow directory descriptor.
 * POSIX O_NOFOLLOW protects only the final component, so sensitive pathname
 * operations must reject an ancestor symlink separately. Non-sticky directories
 * writable by group/other are also rejected: another account could replace a
 * later component between validation and use. Sticky system scratch roots such
 * as /tmp remain supported.
 *
 * @param {string} targetPath
 * @param {{ requireTrustedParents?: boolean, allowWritableAncestors?: Set<string> }} [options]
 * @returns {string}
 */
export function assertTrustedPathSync(targetPath, options = {}) {
  const resolvedPath = resolved(targetPath);
  const requireTrustedParents = options.requireTrustedParents ?? true;
  const parentPath = path.dirname(resolvedPath);
  const parsed = path.parse(parentPath);
  const ancestors = [parsed.root];
  let currentPath = parsed.root;
  const relativeParent = parentPath.slice(parsed.root.length);
  if (relativeParent) {
    for (const component of relativeParent.split(path.sep).filter(Boolean)) {
      currentPath = path.join(currentPath, component);
      ancestors.push(currentPath);
    }
  }

  /** @type {{ path: string, descriptor: number, stats: fs.Stats }[]} */
  const openedAncestors = [];
  try {
    for (const ancestorPath of ancestors) {
      const pathStats = lstatIfPresent(ancestorPath);
      if (!pathStats) break;
      if (pathStats.isSymbolicLink() || !pathStats.isDirectory()) {
        throw new PrivacyError(
          `Refusing sensitive path "${resolvedPath}" because ancestor "${ancestorPath}" is not a real directory.`,
        );
      }

      if (!IS_POSIX) continue;
      let descriptor;
      try {
        descriptor = fs.openSync(ancestorPath, fs.constants.O_RDONLY | DIRECTORY_ONLY | NO_FOLLOW);
        const openedStats = fs.fstatSync(descriptor);
        if (
          !openedStats.isDirectory() ||
          openedStats.dev !== pathStats.dev ||
          openedStats.ino !== pathStats.ino ||
          openedStats.uid !== pathStats.uid ||
          (openedStats.mode & 0o7777) !== (pathStats.mode & 0o7777)
        ) {
          throw new PrivacyError(
            `Refusing sensitive path "${resolvedPath}" because ancestor "${ancestorPath}" changed while opening.`,
          );
        }
        if (requireTrustedParents) assertTrustedAncestorOwner(ancestorPath, openedStats);
        const writableByOthers = (openedStats.mode & 0o022) !== 0;
        const sticky = (openedStats.mode & 0o1000) !== 0;
        const managedAncestor = options.allowWritableAncestors?.has(ancestorPath) ?? false;
        if (requireTrustedParents && writableByOthers && !sticky && !managedAncestor) {
          throw new PrivacyError(
            `Refusing sensitive path "${resolvedPath}" because ancestor "${ancestorPath}" is group/other-writable without the sticky bit.`,
          );
        }
        openedAncestors.push({ path: ancestorPath, descriptor, stats: openedStats });
        descriptor = undefined;
      } finally {
        if (descriptor !== undefined) fs.closeSync(descriptor);
      }
    }

    // Keep every component open until the complete walk is known-good, then
    // verify that each pathname still resolves to the opened directory.
    for (const ancestor of openedAncestors) {
      const current = fs.lstatSync(ancestor.path);
      if (
        current.isSymbolicLink() ||
        !current.isDirectory() ||
        current.dev !== ancestor.stats.dev ||
        current.ino !== ancestor.stats.ino ||
        current.uid !== ancestor.stats.uid ||
        (current.mode & 0o7777) !== (ancestor.stats.mode & 0o7777)
      ) {
        throw new PrivacyError(
          `Refusing sensitive path "${resolvedPath}" because ancestor "${ancestor.path}" changed during validation.`,
        );
      }
    }
  } catch (error) {
    if (error instanceof PrivacyError) throw error;
    throw privacyFailure(resolvedPath, "validate trusted ancestors", error, true);
  } finally {
    for (const ancestor of openedAncestors) fs.closeSync(ancestor.descriptor);
  }
  return resolvedPath;
}

/**
 * @typedef {{ path: string, type: "file" | "directory", allowMissing?: boolean, mode?: number }} PrivatePathSpec
 * @typedef {{ targetPath: string, descriptor: number, stats: fs.Stats, mode: number }} OpenedPrivatePath
 */

/**
 * @param {PrivatePathSpec} spec
 * @param {boolean} enforceMode
 * @param {Set<string>} managedDirectories
 * @returns {OpenedPrivatePath | null}
 */
function openPrivatePath(spec, enforceMode, managedDirectories) {
  const targetPath = resolved(spec.path);
  assertTrustedPathSync(targetPath, {
    requireTrustedParents: enforceMode,
    allowWritableAncestors: managedDirectories,
  });
  const pathStats = lstatIfPresent(targetPath);
  if (!pathStats) {
    if (spec.allowMissing) return null;
    throw new PrivacyError(`Sensitive ${spec.type} "${targetPath}" does not exist.`);
  }
  assertSafeType(targetPath, pathStats, spec.type);

  let descriptor;
  try {
    const typeFlags = spec.type === "directory" ? DIRECTORY_ONLY : 0;
    descriptor = fs.openSync(targetPath, fs.constants.O_RDONLY | typeFlags | NO_FOLLOW);
    const openedStats = fs.fstatSync(descriptor);
    const matches = spec.type === "file" ? openedStats.isFile() : openedStats.isDirectory();
    if (!matches) {
      throw new PrivacyError(`Refusing sensitive path "${targetPath}": expected a ${spec.type}.`);
    }
    if (openedStats.dev !== pathStats.dev || openedStats.ino !== pathStats.ino) {
      throw new PrivacyError(
        `Refusing sensitive path "${targetPath}" because it changed while opening.`,
      );
    }
    if (enforceMode) assertEffectiveUserOwner(targetPath, openedStats);
    return {
      targetPath,
      descriptor,
      stats: openedStats,
      mode: spec.mode ?? (spec.type === "directory" ? PRIVATE_DIRECTORY_MODE : PRIVATE_FILE_MODE),
    };
  } catch (error) {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    if (error instanceof PrivacyError) throw error;
    throw privacyFailure(targetPath, `open ${spec.type}`, error, true);
  }
}

/**
 * Preflight a set of paths before changing any mode. On POSIX, every existing
 * path is opened without following its final symlink, checked for effective-user
 * ownership from that descriptor, and kept open through the repair. If a later
 * chmod or callback fails, prior modes are restored through those descriptors.
 *
 * @template T
 * @param {PrivatePathSpec[]} specs
 * @param {{ enforceMode?: boolean, operation?: () => T }} [options]
 * @returns {T | undefined}
 */
export function repairPrivatePathsSync(specs, options = {}) {
  const enforceMode = options.enforceMode ?? true;

  // Node's POSIX descriptor guarantees do not map to Windows ACLs, and opening
  // directory handles is not portable there. Preserve the existing Windows
  // contract: validate final path types/symlinks and rely on inherited ACLs.
  if (!IS_POSIX) {
    const seen = new Map();
    for (const spec of specs) {
      const targetPath = resolved(spec.path);
      assertTrustedPathSync(targetPath, { requireTrustedParents: false });
      const prior = seen.get(targetPath);
      if (prior) {
        if (prior.type !== spec.type) {
          throw new PrivacyError(`Conflicting private path types requested for "${targetPath}".`);
        }
        continue;
      }
      seen.set(targetPath, spec);
      const stats = lstatIfPresent(targetPath);
      if (!stats) {
        if (spec.allowMissing) continue;
        throw new PrivacyError(`Sensitive ${spec.type} "${targetPath}" does not exist.`);
      }
      assertSafeType(targetPath, stats, spec.type);
    }
    return options.operation?.();
  }

  /** @type {OpenedPrivatePath[]} */
  const opened = [];
  const seen = new Map();
  const managedDirectories = new Set(
    specs.filter((spec) => spec.type === "directory").map((spec) => resolved(spec.path)),
  );

  try {
    for (const spec of specs) {
      const targetPath = resolved(spec.path);
      const prior = seen.get(targetPath);
      if (prior) {
        if (prior.type !== spec.type) {
          throw new PrivacyError(`Conflicting private path types requested for "${targetPath}".`);
        }
        continue;
      }
      seen.set(targetPath, spec);
      const handle = openPrivatePath(spec, enforceMode, managedDirectories);
      if (handle) opened.push(handle);
    }
  } catch (error) {
    for (const handle of opened) fs.closeSync(handle.descriptor);
    throw error;
  }

  /** @type {OpenedPrivatePath[]} */
  const changed = [];
  let result;
  let failed = false;
  let failure;
  try {
    if (IS_POSIX && enforceMode) {
      for (const handle of opened) {
        if ((handle.stats.mode & 0o7777) === handle.mode) continue;
        fs.fchmodSync(handle.descriptor, handle.mode);
        changed.push(handle);
      }
    }
    result = options.operation?.();
  } catch (error) {
    failed = true;
    failure = error;
  }

  if (failed) {
    const restoreErrors = [];
    for (const handle of changed.reverse()) {
      try {
        fs.fchmodSync(handle.descriptor, handle.stats.mode & 0o7777);
      } catch (error) {
        restoreErrors.push(error);
      }
    }
    for (const handle of opened) fs.closeSync(handle.descriptor);

    if (restoreErrors.length > 0) {
      throw new PrivacyError(
        "Private path repair failed and one or more prior modes could not be restored.",
        {
          cause: new AggregateError(
            [failure, ...restoreErrors],
            "permission repair and mode restoration failed",
          ),
        },
      );
    }
    if (failure instanceof PrivacyError) throw failure;
    const targetPath = opened[0]?.targetPath ?? "requested paths";
    throw privacyFailure(targetPath, "repair private paths", failure, true);
  }

  for (const handle of opened) fs.closeSync(handle.descriptor);
  return result;
}

/**
 * Create or repair a Junban-owned sensitive directory without chmoding through
 * the directory path. On Windows, Node mode bits do not manage inherited ACLs,
 * so the safe supported behavior is type/symlink validation plus OS-managed ACL
 * inheritance.
 *
 * @param {string} directoryPath
 * @param {{ enforceMode?: boolean }} [options]
 * @returns {string}
 */
export function ensurePrivateDirectorySync(directoryPath, options = {}) {
  const targetPath = resolved(directoryPath);
  const enforceMode = options.enforceMode ?? true;
  assertTrustedPathSync(targetPath, { requireTrustedParents: enforceMode });
  let stats = lstatIfPresent(targetPath);
  const existed = stats !== null;

  if (!stats) {
    try {
      fs.mkdirSync(targetPath, {
        recursive: true,
        mode: enforceMode ? PRIVATE_DIRECTORY_MODE : 0o777,
      });
      stats = fs.lstatSync(targetPath);
    } catch (error) {
      throw privacyFailure(targetPath, "create directory", error);
    }
  }

  assertTrustedPathSync(targetPath, { requireTrustedParents: enforceMode });
  assertSafeType(targetPath, stats, "directory");
  try {
    repairPrivatePathsSync([{ path: targetPath, type: "directory" }], { enforceMode });
  } catch (error) {
    if (error instanceof PrivacyError) throw error;
    throw privacyFailure(targetPath, "restrict directory", error, existed);
  }
  return targetPath;
}

/**
 * Verify a file is regular and, on POSIX, repair it to 0600 through an opened
 * no-follow descriptor. Returns false when allowMissing is set and it is absent.
 *
 * @param {string} filePath
 * @param {{ allowMissing?: boolean, enforceMode?: boolean }} [options]
 * @returns {boolean}
 */
export function repairPrivateFileSync(filePath, options = {}) {
  const targetPath = resolved(filePath);
  if (!lstatIfPresent(targetPath)) {
    if (options.allowMissing) return false;
    throw new PrivacyError(`Sensitive file "${targetPath}" does not exist.`);
  }
  repairPrivatePathsSync([{ path: targetPath, type: "file" }], {
    enforceMode: options.enforceMode,
  });
  return true;
}

/**
 * Create a private empty file if missing, or repair an existing regular file,
 * without truncating it.
 *
 * @param {string} filePath
 * @param {{ enforceMode?: boolean }} [options]
 * @returns {string}
 */
export function ensurePrivateFileSync(filePath, options = {}) {
  const targetPath = resolved(filePath);
  const enforceMode = options.enforceMode ?? true;
  assertTrustedPathSync(targetPath, { requireTrustedParents: enforceMode });
  const parentPath = path.dirname(targetPath);
  const parentStats = lstatIfPresent(parentPath);
  if (!parentStats) ensurePrivateDirectorySync(parentPath, { enforceMode });
  else repairPrivatePathsSync([{ path: parentPath, type: "directory" }], { enforceMode });

  const existingStats = lstatIfPresent(targetPath);
  if (existingStats) assertSafeType(targetPath, existingStats, "file");

  let descriptor;
  try {
    assertTrustedPathSync(targetPath, { requireTrustedParents: enforceMode });
    descriptor = fs.openSync(
      targetPath,
      fs.constants.O_RDWR | fs.constants.O_CREAT | NO_FOLLOW,
      enforceMode ? PRIVATE_FILE_MODE : 0o666,
    );
    const openedStats = fs.fstatSync(descriptor);
    assertTrustedPathSync(targetPath, { requireTrustedParents: enforceMode });
    if (!openedStats.isFile()) {
      throw new PrivacyError(`Refusing sensitive path "${targetPath}": expected a file.`);
    }
    if (
      existingStats &&
      (openedStats.dev !== existingStats.dev || openedStats.ino !== existingStats.ino)
    ) {
      throw new PrivacyError(
        `Refusing sensitive path "${targetPath}" because it changed while opening.`,
      );
    }
    if (IS_POSIX && enforceMode) {
      assertEffectiveUserOwner(targetPath, openedStats);
      fs.fchmodSync(descriptor, PRIVATE_FILE_MODE);
    }
  } catch (error) {
    if (error instanceof PrivacyError) throw error;
    throw privacyFailure(targetPath, "prepare file", error, existingStats !== null);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
  return targetPath;
}

/**
 * @param {string | NodeJS.ArrayBufferView} data
 * @param {BufferEncoding | undefined} encoding
 */
function bytesForWrite(data, encoding) {
  if (typeof data === "string") return globalThis.Buffer.from(data, encoding);
  return globalThis.Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

/**
 * @param {string} targetPath
 * @param {"tmp" | "old"} [kind]
 */
function unguessableSiblingPath(targetPath, kind = "tmp") {
  const random = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const randomHex = Array.from(random, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return path.join(
    path.dirname(targetPath),
    `.${path.basename(targetPath)}.junban-${kind}-${randomHex}`,
  );
}

/** @param {unknown} error */
function isUnsupportedDirectorySync(error) {
  const code = /** @type {NodeJS.ErrnoException} */ (error).code;
  return code === "EINVAL" || code === "ENOTSUP" || code === "ENOSYS" || code === "EBADF";
}

/**
 * @param {fs.Stats} actual
 * @param {fs.Stats} expected
 */
function hasFileIdentity(actual, expected) {
  return actual.dev === expected.dev && actual.ino === expected.ino;
}

/**
 * Validate a sibling pathname both before and after opening it. On Windows,
 * Node does not expose a no-follow CreateFile handle for arbitrary reparse
 * points, so the lstat/open/fstat identity comparison is the strongest portable
 * final-component check available here.
 *
 * @param {string} siblingPath
 * @param {fs.Stats} expectedStats
 * @param {string} targetPath
 * @param {string} purpose
 * @returns {fs.Stats}
 */
function validateSiblingFileSync(siblingPath, expectedStats, targetPath, purpose) {
  const pathStats = fs.lstatSync(siblingPath);
  if (
    pathStats.isSymbolicLink() ||
    !pathStats.isFile() ||
    !hasFileIdentity(pathStats, expectedStats)
  ) {
    throw new PrivacyError(
      `Refusing sensitive path "${targetPath}" because its ${purpose} changed.`,
    );
  }

  let descriptor;
  try {
    descriptor = fs.openSync(siblingPath, fs.constants.O_RDONLY | NO_FOLLOW);
    const openedStats = fs.fstatSync(descriptor);
    if (!openedStats.isFile() || !hasFileIdentity(openedStats, pathStats)) {
      throw new PrivacyError(
        `Refusing sensitive path "${targetPath}" because its ${purpose} changed while opening.`,
      );
    }
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
  return pathStats;
}

/**
 * @param {number} sourceDescriptor
 * @param {number} destinationDescriptor
 * @param {fs.Stats} sourceStats
 * @param {string} targetPath
 */
function copyFileDescriptorSync(sourceDescriptor, destinationDescriptor, sourceStats, targetPath) {
  const buffer = globalThis.Buffer.allocUnsafe(64 * 1024);
  let readOffset = 0;
  while (readOffset < sourceStats.size) {
    const requested = Math.min(buffer.byteLength, sourceStats.size - readOffset);
    const bytesRead = fs.readSync(sourceDescriptor, buffer, 0, requested, readOffset);
    if (bytesRead <= 0) {
      throw new Error(`short read while protecting prior contents of "${targetPath}"`);
    }

    let writeOffset = 0;
    while (writeOffset < bytesRead) {
      const written = fs.writeSync(
        destinationDescriptor,
        buffer,
        writeOffset,
        bytesRead - writeOffset,
        null,
      );
      if (written <= 0) {
        throw new Error(`short write while protecting prior contents of "${targetPath}"`);
      }
      writeOffset += written;
    }
    readOffset += bytesRead;
  }

  const currentSource = fs.fstatSync(sourceDescriptor);
  if (
    !currentSource.isFile() ||
    !hasFileIdentity(currentSource, sourceStats) ||
    currentSource.size !== sourceStats.size ||
    currentSource.mtimeMs !== sourceStats.mtimeMs ||
    currentSource.ctimeMs !== sourceStats.ctimeMs
  ) {
    throw new PrivacyError(
      `Refusing sensitive path "${targetPath}" because its prior contents changed while copying.`,
    );
  }

  if (IS_POSIX) {
    const destinationStats = fs.fstatSync(destinationDescriptor);
    if (destinationStats.uid !== sourceStats.uid || destinationStats.gid !== sourceStats.gid) {
      fs.fchownSync(destinationDescriptor, sourceStats.uid, sourceStats.gid);
    }
  }
  fs.fchmodSync(destinationDescriptor, sourceStats.mode & 0o7777);
  fs.futimesSync(destinationDescriptor, sourceStats.atime, sourceStats.mtime);
  fs.fsyncSync(destinationDescriptor);
}

/**
 * Protect an existing destination with an exclusive sibling. A hard link is a
 * metadata-exact snapshot and is preferred when the filesystem permits it. If
 * links are unavailable, copy from the already validated source descriptor so
 * a final-path swap cannot redirect the copied bytes.
 *
 * @param {string} targetPath
 * @param {number} sourceDescriptor
 * @param {fs.Stats} sourceStats
 * @param {((artifactPath: string) => void) | undefined} beforeTemporaryPath
 * @returns {{ path: string, stats: fs.Stats }}
 */
function createPriorBackupSync(targetPath, sourceDescriptor, sourceStats, beforeTemporaryPath) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidatePath = unguessableSiblingPath(targetPath, "old");
    try {
      beforeTemporaryPath?.(candidatePath);
      fs.linkSync(targetPath, candidatePath);
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code === "EEXIST") continue;
      break;
    }

    const candidateStats = fs.lstatSync(candidatePath);
    if (
      candidateStats.isSymbolicLink() ||
      !candidateStats.isFile() ||
      !hasFileIdentity(candidateStats, sourceStats)
    ) {
      try {
        fs.unlinkSync(candidatePath);
      } catch {
        // Do not obscure the source-identity failure.
      }
      throw new PrivacyError(
        `Refusing sensitive path "${targetPath}" because its prior-content link changed.`,
      );
    }
    try {
      validateSiblingFileSync(candidatePath, candidateStats, targetPath, "prior-content link");
      return { path: candidatePath, stats: candidateStats };
    } catch (error) {
      try {
        const current = fs.lstatSync(candidatePath);
        if (
          !current.isSymbolicLink() &&
          current.isFile() &&
          hasFileIdentity(current, candidateStats)
        ) {
          fs.unlinkSync(candidatePath);
        }
      } catch {
        // Never remove an unverified path.
      }
      throw error;
    }
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidatePath = unguessableSiblingPath(targetPath, "old");
    let descriptor;
    try {
      beforeTemporaryPath?.(candidatePath);
      descriptor = fs.openSync(
        candidatePath,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NO_FOLLOW,
        PRIVATE_FILE_MODE,
      );
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code === "EEXIST") continue;
      throw error;
    }

    let candidateStats;
    try {
      const openedStats = fs.fstatSync(descriptor);
      if (!openedStats.isFile()) {
        throw new PrivacyError(`Refusing non-file prior-content backup for "${targetPath}".`);
      }
      candidateStats = openedStats;
      copyFileDescriptorSync(sourceDescriptor, descriptor, sourceStats, targetPath);
      candidateStats = fs.fstatSync(descriptor);
      const pathStats = fs.lstatSync(candidatePath);
      if (
        pathStats.isSymbolicLink() ||
        !pathStats.isFile() ||
        !hasFileIdentity(pathStats, candidateStats)
      ) {
        throw new PrivacyError(
          `Refusing sensitive path "${targetPath}" because its prior-content copy changed.`,
        );
      }
      fs.closeSync(descriptor);
      descriptor = undefined;
      validateSiblingFileSync(candidatePath, candidateStats, targetPath, "prior-content copy");
      return { path: candidatePath, stats: candidateStats };
    } catch (error) {
      if (descriptor !== undefined) {
        try {
          fs.closeSync(descriptor);
        } catch {
          // Preserve the primary backup failure.
        }
      }
      try {
        const current = fs.lstatSync(candidatePath);
        if (
          candidateStats &&
          !current.isSymbolicLink() &&
          current.isFile() &&
          hasFileIdentity(current, candidateStats)
        ) {
          fs.unlinkSync(candidatePath);
        }
      } catch {
        // Never remove an unverified path.
      }
      throw error;
    }
  }

  throw new PrivacyError(`Could not protect the prior contents of "${targetPath}".`);
}

/**
 * Replace a sensitive regular file without ever truncating the live inode. The
 * complete replacement is written, metadata-adjusted, synced, and closed in an
 * exclusive no-follow sibling before a same-directory atomic rename.
 *
 * @param {string} filePath
 * @param {string | NodeJS.ArrayBufferView} data
 * @param {{ encoding?: BufferEncoding, enforceMode?: boolean, beforeTemporaryPath?: (artifactPath: string) => void }} [options]
 * @returns {void}
 */
export function writePrivateFileSync(filePath, data, options = {}) {
  const targetPath = resolved(filePath);
  const enforceMode = options.enforceMode ?? true;
  const parentPath = path.dirname(targetPath);
  assertTrustedPathSync(targetPath, { requireTrustedParents: enforceMode });
  const parentStats = lstatIfPresent(parentPath);
  if (!parentStats) ensurePrivateDirectorySync(parentPath, { enforceMode });
  else repairPrivatePathsSync([{ path: parentPath, type: "directory" }], { enforceMode });
  const stableParentStats = fs.lstatSync(parentPath);
  assertSafeType(parentPath, stableParentStats, "directory");

  const existingPathStats = lstatIfPresent(targetPath);
  if (existingPathStats) {
    assertSafeType(targetPath, existingPathStats, "file");
    repairPrivateFileSync(targetPath, { enforceMode });
  }
  const originalPathStats = lstatIfPresent(targetPath);
  const existed = originalPathStats !== null;
  let originalDescriptor;
  let tempDescriptor;
  let parentDescriptor;
  let tempPath;
  let tempStats;
  let backupPath;
  let backupStats;
  let retainBackup = false;
  let published = false;
  let failure;

  /** Ensure sibling operations still address the parent that was preflighted. */
  const assertStableParent = () => {
    const currentParent = fs.lstatSync(parentPath);
    if (
      currentParent.isSymbolicLink() ||
      !currentParent.isDirectory() ||
      !hasFileIdentity(currentParent, stableParentStats)
    ) {
      throw new PrivacyError(
        `Refusing sensitive path "${targetPath}" because its parent changed during replacement.`,
      );
    }
  };

  /** Sync directory entries where Node and the host filesystem support it. */
  const syncParent = () => {
    if (parentDescriptor === undefined) return;
    try {
      fs.fsyncSync(parentDescriptor);
    } catch (error) {
      if (!isUnsupportedDirectorySync(error)) throw error;
    }
  };

  /** Restore the validated old sibling over the replacement with one rename. */
  const restoreOriginal = () => {
    if (!backupPath || !backupStats) {
      throw new PrivacyError(
        `Cannot restore "${targetPath}" because no validated prior-content backup remains.`,
      );
    }
    assertTrustedPathSync(targetPath, { requireTrustedParents: enforceMode });
    assertStableParent();
    validateSiblingFileSync(backupPath, backupStats, targetPath, "prior contents");
    const restoringPath = backupPath;
    try {
      fs.renameSync(restoringPath, targetPath);
      backupPath = undefined;
      published = false;
    } catch (error) {
      // rename(2)/MoveFileEx can have an ambiguous outcome at an injected or
      // native error boundary. Recognize a completed restore by identity.
      try {
        const restoredStats = fs.lstatSync(targetPath);
        if (
          !restoredStats.isSymbolicLink() &&
          restoredStats.isFile() &&
          hasFileIdentity(restoredStats, backupStats)
        ) {
          backupPath = undefined;
          published = false;
          return;
        }
      } catch {
        // The validated backup pathname remains the only safe rollback source.
      }
      retainBackup = true;
      throw error;
    }

    const restoredStats = fs.lstatSync(targetPath);
    if (
      restoredStats.isSymbolicLink() ||
      !restoredStats.isFile() ||
      !hasFileIdentity(restoredStats, backupStats)
    ) {
      throw new PrivacyError(`Could not validate restored prior contents for "${targetPath}".`);
    }
    try {
      syncParent();
    } catch {
      // The original bytes and metadata are live even if rollback durability
      // cannot be confirmed after the operation has already failed.
    }
  };

  try {
    assertTrustedPathSync(targetPath, { requireTrustedParents: enforceMode });
    let openedOriginalStats;
    if (originalPathStats) {
      originalDescriptor = fs.openSync(targetPath, fs.constants.O_RDONLY | NO_FOLLOW);
      openedOriginalStats = fs.fstatSync(originalDescriptor);
      if (
        !openedOriginalStats.isFile() ||
        !hasFileIdentity(openedOriginalStats, originalPathStats)
      ) {
        throw new PrivacyError(
          `Refusing sensitive path "${targetPath}" because it changed while opening.`,
        );
      }
      if (IS_POSIX && enforceMode) assertEffectiveUserOwner(targetPath, openedOriginalStats);
    }

    if (IS_POSIX) {
      parentDescriptor = fs.openSync(
        parentPath,
        fs.constants.O_RDONLY | DIRECTORY_ONLY | NO_FOLLOW,
      );
      const openedParent = fs.fstatSync(parentDescriptor);
      const currentParent = fs.lstatSync(parentPath);
      if (
        !openedParent.isDirectory() ||
        currentParent.isSymbolicLink() ||
        !currentParent.isDirectory() ||
        !hasFileIdentity(openedParent, currentParent)
      ) {
        throw new PrivacyError(
          `Refusing sensitive path "${targetPath}" because its parent changed while opening.`,
        );
      }
    }

    assertStableParent();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      tempPath = unguessableSiblingPath(targetPath);
      try {
        options.beforeTemporaryPath?.(tempPath);
        tempDescriptor = fs.openSync(
          tempPath,
          fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NO_FOLLOW,
          PRIVATE_FILE_MODE,
        );
        break;
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code !== "EEXIST") throw error;
      }
    }
    if (tempDescriptor === undefined || !tempPath) {
      throw new PrivacyError(`Could not allocate a private temporary file for "${targetPath}".`);
    }

    tempStats = fs.fstatSync(tempDescriptor);
    if (!tempStats.isFile()) {
      throw new PrivacyError(`Refusing non-file temporary path for "${targetPath}".`);
    }

    const bytes = bytesForWrite(data, options.encoding);
    let offset = 0;
    while (offset < bytes.byteLength) {
      const written = fs.writeSync(tempDescriptor, bytes, offset, bytes.byteLength - offset, null);
      if (written <= 0) throw new Error(`short write while preparing "${targetPath}"`);
      offset += written;
    }

    if (IS_POSIX) {
      if (!enforceMode && originalPathStats) {
        if (tempStats.uid !== originalPathStats.uid || tempStats.gid !== originalPathStats.gid) {
          fs.fchownSync(tempDescriptor, originalPathStats.uid, originalPathStats.gid);
        }
        fs.fchmodSync(tempDescriptor, originalPathStats.mode & 0o7777);
      } else {
        const requestedMode = enforceMode ? PRIVATE_FILE_MODE : 0o666 & ~globalThis.process.umask();
        fs.fchmodSync(tempDescriptor, requestedMode);
      }
    }

    fs.fsyncSync(tempDescriptor);
    fs.closeSync(tempDescriptor);
    tempDescriptor = undefined;

    assertTrustedPathSync(targetPath, { requireTrustedParents: enforceMode });
    const currentTarget = lstatIfPresent(targetPath);
    if (
      (originalPathStats === null && currentTarget !== null) ||
      (originalPathStats !== null &&
        (currentTarget === null ||
          currentTarget.isSymbolicLink() ||
          !currentTarget.isFile() ||
          !hasFileIdentity(currentTarget, originalPathStats)))
    ) {
      throw new PrivacyError(
        `Refusing sensitive path "${targetPath}" because it changed before replacement.`,
      );
    }
    validateSiblingFileSync(tempPath, tempStats, targetPath, "temporary file");

    if (originalPathStats && originalDescriptor !== undefined && openedOriginalStats) {
      assertStableParent();
      const backup = createPriorBackupSync(
        targetPath,
        originalDescriptor,
        openedOriginalStats,
        options.beforeTemporaryPath,
      );
      backupPath = backup.path;
      backupStats = backup.stats;
      assertStableParent();
      // Make the rollback entry durable before the old destination loses its
      // live pathname. This is a no-op on platforms without directory handles.
      syncParent();
      fs.closeSync(originalDescriptor);
      originalDescriptor = undefined;
    }

    const targetAtRename = lstatIfPresent(targetPath);
    if (
      (originalPathStats === null && targetAtRename !== null) ||
      (originalPathStats !== null &&
        (targetAtRename === null ||
          targetAtRename.isSymbolicLink() ||
          !targetAtRename.isFile() ||
          !hasFileIdentity(targetAtRename, originalPathStats)))
    ) {
      throw new PrivacyError(
        `Refusing sensitive path "${targetPath}" because it changed at replacement.`,
      );
    }
    if (backupPath && backupStats) {
      validateSiblingFileSync(backupPath, backupStats, targetPath, "prior contents");
    }
    assertStableParent();

    try {
      fs.renameSync(tempPath, targetPath);
      published = true;
    } catch (error) {
      // If the OS completed the rename before surfacing an error, recognize the
      // replacement so the catch path restores rather than deleting the backup.
      try {
        const current = fs.lstatSync(targetPath);
        if (
          tempStats &&
          !current.isSymbolicLink() &&
          current.isFile() &&
          hasFileIdentity(current, tempStats)
        ) {
          published = true;
        }
      } catch {
        // The original error remains authoritative.
      }
      throw error;
    }

    const publishedStats = fs.lstatSync(targetPath);
    if (
      publishedStats.isSymbolicLink() ||
      !publishedStats.isFile() ||
      !hasFileIdentity(publishedStats, tempStats)
    ) {
      throw new PrivacyError(
        `Refusing sensitive path "${targetPath}" because its replacement identity changed.`,
      );
    }
    assertTrustedPathSync(targetPath, { requireTrustedParents: enforceMode });
    assertStableParent();
    syncParent();

    // A backup is removed only after the replacement and its parent entry have
    // both been validated and synced. If cleanup fails while the backup still
    // exists, the outer catch atomically restores it.
    if (backupPath && backupStats) {
      assertStableParent();
      validateSiblingFileSync(backupPath, backupStats, targetPath, "prior contents");
      const cleaningPath = backupPath;
      try {
        fs.unlinkSync(cleaningPath);
        backupPath = undefined;
      } catch (cleanupError) {
        try {
          fs.lstatSync(cleaningPath);
        } catch (inspectionError) {
          if (/** @type {NodeJS.ErrnoException} */ (inspectionError).code === "ENOENT") {
            backupPath = undefined;
            return;
          }
        }
        throw cleanupError;
      }
    }
  } catch (error) {
    if (published && tempStats) {
      try {
        if (existed) {
          restoreOriginal();
        } else {
          const currentPublished = fs.lstatSync(targetPath);
          if (
            currentPublished.isSymbolicLink() ||
            !currentPublished.isFile() ||
            !hasFileIdentity(currentPublished, tempStats)
          ) {
            throw new PrivacyError(`Refusing to remove changed replacement for "${targetPath}".`);
          }
          fs.unlinkSync(targetPath);
          published = false;
          try {
            syncParent();
          } catch {
            // The newly-created pathname is absent even if the directory sync fails.
          }
        }
      } catch (restoreError) {
        retainBackup = true;
        failure = new PrivacyError(`Could not restore "${targetPath}" after replacement failed.`, {
          cause: new AggregateError(
            [error, restoreError],
            "replacement and prior-content restoration failed",
          ),
        });
      }
    }
    failure ??= error;
  } finally {
    if (tempDescriptor !== undefined) {
      try {
        fs.closeSync(tempDescriptor);
      } catch (error) {
        failure ??= error;
      }
    }
    if (originalDescriptor !== undefined) {
      try {
        fs.closeSync(originalDescriptor);
      } catch {
        // Closing the read-only identity descriptor cannot change the outcome.
      }
    }
    if (parentDescriptor !== undefined) {
      try {
        fs.closeSync(parentDescriptor);
      } catch {
        // The replacement and any rollback were already synced above.
      }
    }
    if (!published && tempPath && tempStats) {
      try {
        const current = fs.lstatSync(tempPath);
        if (current.isFile() && !current.isSymbolicLink() && hasFileIdentity(current, tempStats)) {
          fs.unlinkSync(tempPath);
        }
      } catch {
        // Never remove a path whose identity cannot be proven to be our temp.
      }
    }
    if (!retainBackup && backupPath && backupStats) {
      try {
        // On a pre-publish failure, remove the redundant backup only while the
        // original destination is still proven live. Otherwise retain what may
        // be the sole surviving copy of the old bytes.
        const currentTarget = originalPathStats ? fs.lstatSync(targetPath) : null;
        if (
          originalPathStats &&
          !currentTarget?.isSymbolicLink() &&
          currentTarget?.isFile() &&
          hasFileIdentity(currentTarget, originalPathStats)
        ) {
          validateSiblingFileSync(backupPath, backupStats, targetPath, "prior contents");
          fs.unlinkSync(backupPath);
          backupPath = undefined;
        }
      } catch {
        // Never remove an unverified or potentially sole prior-content copy.
      }
    }
  }

  if (!failure) return;
  if (failure instanceof PrivacyError) throw failure;
  throw privacyFailure(targetPath, "write file", failure, existed);
}

/**
 * Read and repair a private regular file through a no-follow descriptor.
 *
 * @param {string} filePath
 * @param {BufferEncoding} [encoding]
 * @returns {Buffer | string}
 */
export function readPrivateFileSync(filePath, encoding) {
  const targetPath = resolved(filePath);
  repairPrivateFileSync(targetPath);
  let descriptor;
  try {
    assertTrustedPathSync(targetPath);
    const pathStats = fs.lstatSync(targetPath);
    descriptor = fs.openSync(targetPath, fs.constants.O_RDONLY | NO_FOLLOW);
    const openedStats = fs.fstatSync(descriptor);
    assertTrustedPathSync(targetPath);
    if (openedStats.dev !== pathStats.dev || openedStats.ino !== pathStats.ino) {
      throw new PrivacyError(
        `Refusing sensitive path "${targetPath}" because it changed while opening.`,
      );
    }
    return encoding ? fs.readFileSync(descriptor, encoding) : fs.readFileSync(descriptor);
  } catch (error) {
    throw privacyFailure(targetPath, "read file", error, true);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

/** @param {string} dbPath */
export function repairPrivateSqliteSidecarsSync(dbPath) {
  if (dbPath === ":memory:") return;
  const resolvedDbPath = resolved(dbPath);
  repairPrivatePathsSync(
    ["-wal", "-shm"].map((suffix) => ({
      path: `${resolvedDbPath}${suffix}`,
      type: "file",
      allowMissing: true,
    })),
  );
}

/** @param {string} dbPath */
export function preparePrivateSqlitePathSync(dbPath) {
  if (dbPath === ":memory:") return dbPath;
  const resolvedDbPath = resolved(dbPath);
  const parentPath = path.dirname(resolvedDbPath);
  repairPrivatePathsSync(
    [
      { path: parentPath, type: "directory", allowMissing: true },
      { path: resolvedDbPath, type: "file", allowMissing: true },
      { path: `${resolvedDbPath}-wal`, type: "file", allowMissing: true },
      { path: `${resolvedDbPath}-shm`, type: "file", allowMissing: true },
    ],
    {
      operation: () => {
        ensurePrivateDirectorySync(parentPath);
        ensurePrivateFileSync(resolvedDbPath);
      },
    },
  );
  return resolvedDbPath;
}
