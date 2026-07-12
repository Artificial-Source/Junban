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
 * Replace a sensitive regular file without ever truncating the live inode. The
 * complete replacement is written, metadata-adjusted, synced, and closed in an
 * exclusive no-follow sibling before a same-directory atomic rename.
 *
 * @param {string} filePath
 * @param {string | NodeJS.ArrayBufferView} data
 * @param {{ encoding?: BufferEncoding, enforceMode?: boolean }} [options]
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

  try {
    assertTrustedPathSync(targetPath, { requireTrustedParents: enforceMode });
    if (originalPathStats) {
      originalDescriptor = fs.openSync(targetPath, fs.constants.O_RDONLY | NO_FOLLOW);
      const openedOriginal = fs.fstatSync(originalDescriptor);
      if (
        !openedOriginal.isFile() ||
        openedOriginal.dev !== originalPathStats.dev ||
        openedOriginal.ino !== originalPathStats.ino
      ) {
        throw new PrivacyError(
          `Refusing sensitive path "${targetPath}" because it changed while opening.`,
        );
      }
      if (IS_POSIX && enforceMode) assertEffectiveUserOwner(targetPath, openedOriginal);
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
        openedParent.dev !== currentParent.dev ||
        openedParent.ino !== currentParent.ino
      ) {
        throw new PrivacyError(
          `Refusing sensitive path "${targetPath}" because its parent changed while opening.`,
        );
      }
    }

    for (let attempt = 0; attempt < 5; attempt += 1) {
      tempPath = unguessableSiblingPath(targetPath);
      try {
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
          currentTarget.dev !== originalPathStats.dev ||
          currentTarget.ino !== originalPathStats.ino))
    ) {
      throw new PrivacyError(
        `Refusing sensitive path "${targetPath}" because it changed before replacement.`,
      );
    }
    const currentTemp = fs.lstatSync(tempPath);
    if (
      currentTemp.isSymbolicLink() ||
      !currentTemp.isFile() ||
      !tempStats ||
      currentTemp.dev !== tempStats.dev ||
      currentTemp.ino !== tempStats.ino
    ) {
      throw new PrivacyError(
        `Refusing sensitive path "${targetPath}" because its temporary file changed.`,
      );
    }
    if (originalPathStats && IS_POSIX) {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        backupPath = unguessableSiblingPath(targetPath, "old");
        try {
          fs.linkSync(targetPath, backupPath);
          break;
        } catch (error) {
          if (/** @type {NodeJS.ErrnoException} */ (error).code !== "EEXIST") throw error;
        }
      }
      if (!backupPath) {
        throw new PrivacyError(`Could not protect the prior contents of "${targetPath}".`);
      }
      backupStats = fs.lstatSync(backupPath);
      if (
        backupStats.isSymbolicLink() ||
        !backupStats.isFile() ||
        backupStats.dev !== originalPathStats.dev ||
        backupStats.ino !== originalPathStats.ino
      ) {
        throw new PrivacyError(
          `Refusing sensitive path "${targetPath}" because its prior-content link changed.`,
        );
      }
    }

    const targetAtRename = lstatIfPresent(targetPath);
    if (
      (originalPathStats === null && targetAtRename !== null) ||
      (originalPathStats !== null &&
        (targetAtRename === null ||
          targetAtRename.isSymbolicLink() ||
          !targetAtRename.isFile() ||
          targetAtRename.dev !== originalPathStats.dev ||
          targetAtRename.ino !== originalPathStats.ino))
    ) {
      throw new PrivacyError(
        `Refusing sensitive path "${targetPath}" because it changed at replacement.`,
      );
    }

    fs.renameSync(tempPath, targetPath);
    published = true;
    const publishedStats = fs.lstatSync(targetPath);
    if (
      publishedStats.isSymbolicLink() ||
      !publishedStats.isFile() ||
      publishedStats.dev !== tempStats.dev ||
      publishedStats.ino !== tempStats.ino
    ) {
      throw new PrivacyError(
        `Refusing sensitive path "${targetPath}" because its replacement identity changed.`,
      );
    }
    assertTrustedPathSync(targetPath, { requireTrustedParents: enforceMode });
    if (parentDescriptor !== undefined) {
      try {
        fs.fsyncSync(parentDescriptor);
      } catch (syncError) {
        if (!isUnsupportedDirectorySync(syncError)) {
          try {
            if (backupPath && backupStats) {
              const currentBackup = fs.lstatSync(backupPath);
              if (
                currentBackup.isSymbolicLink() ||
                !currentBackup.isFile() ||
                currentBackup.dev !== backupStats.dev ||
                currentBackup.ino !== backupStats.ino
              ) {
                throw new PrivacyError(
                  `Refusing to restore changed prior contents for "${targetPath}".`,
                );
              }
              fs.renameSync(backupPath, targetPath);
              backupPath = undefined;
            } else {
              const currentPublished = fs.lstatSync(targetPath);
              if (
                currentPublished.dev !== tempStats.dev ||
                currentPublished.ino !== tempStats.ino
              ) {
                throw new PrivacyError(
                  `Refusing to remove changed replacement for "${targetPath}".`,
                );
              }
              fs.unlinkSync(targetPath);
            }
            published = false;
            try {
              fs.fsyncSync(parentDescriptor);
            } catch {
              // The live pathname is restored even if its directory sync also fails.
            }
          } catch (restoreError) {
            retainBackup = true;
            throw new PrivacyError(
              `Could not restore "${targetPath}" after its parent directory failed to sync.`,
              {
                cause: new AggregateError(
                  [syncError, restoreError],
                  "directory sync and prior-content restoration failed",
                ),
              },
            );
          }
          throw syncError;
        }
      }
    }

    if (backupPath && backupStats) {
      const currentBackup = fs.lstatSync(backupPath);
      if (
        currentBackup.isSymbolicLink() ||
        !currentBackup.isFile() ||
        currentBackup.dev !== backupStats.dev ||
        currentBackup.ino !== backupStats.ino
      ) {
        retainBackup = true;
        throw new PrivacyError(`Refusing to clean changed prior contents for "${targetPath}".`);
      }
      try {
        fs.unlinkSync(backupPath);
        backupPath = undefined;
      } catch (cleanupError) {
        try {
          fs.renameSync(backupPath, targetPath);
          backupPath = undefined;
          published = false;
        } catch (restoreError) {
          retainBackup = true;
          throw new PrivacyError(`Could not clean or restore "${targetPath}".`, {
            cause: new AggregateError(
              [cleanupError, restoreError],
              "prior-content cleanup and restoration failed",
            ),
          });
        }
        throw cleanupError;
      }
    }
  } catch (error) {
    if (published && tempStats) {
      try {
        if (backupPath && backupStats) {
          const currentBackup = fs.lstatSync(backupPath);
          if (
            currentBackup.isSymbolicLink() ||
            !currentBackup.isFile() ||
            currentBackup.dev !== backupStats.dev ||
            currentBackup.ino !== backupStats.ino
          ) {
            throw new PrivacyError(
              `Refusing to restore changed prior contents for "${targetPath}".`,
            );
          }
          fs.renameSync(backupPath, targetPath);
          backupPath = undefined;
        } else {
          const currentPublished = fs.lstatSync(targetPath);
          if (
            currentPublished.isSymbolicLink() ||
            !currentPublished.isFile() ||
            currentPublished.dev !== tempStats.dev ||
            currentPublished.ino !== tempStats.ino
          ) {
            throw new PrivacyError(`Refusing to remove changed replacement for "${targetPath}".`);
          }
          fs.unlinkSync(targetPath);
        }
        published = false;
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
        // The replacement descriptor was already closed and synced above.
      }
    }
    if (!published && tempPath && tempStats) {
      try {
        const current = fs.lstatSync(tempPath);
        if (
          current.isFile() &&
          !current.isSymbolicLink() &&
          current.dev === tempStats.dev &&
          current.ino === tempStats.ino
        ) {
          fs.unlinkSync(tempPath);
        }
      } catch {
        // Never remove a path whose identity cannot be proven to be our temp.
      }
    }
    if (!retainBackup && backupPath && backupStats) {
      try {
        const current = fs.lstatSync(backupPath);
        if (
          current.isFile() &&
          !current.isSymbolicLink() &&
          current.dev === backupStats.dev &&
          current.ino === backupStats.ino
        ) {
          fs.unlinkSync(backupPath);
        }
      } catch {
        // Never remove an unverified prior-content link.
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
