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
          openedStats.ino !== pathStats.ino
        ) {
          throw new PrivacyError(
            `Refusing sensitive path "${resolvedPath}" because ancestor "${ancestorPath}" changed while opening.`,
          );
        }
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
        current.ino !== ancestor.stats.ino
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
 * Write a sensitive regular file through a no-follow descriptor. Existing files
 * are restricted before truncation, so a failed chmod leaves user data intact.
 *
 * @param {string} filePath
 * @param {string | NodeJS.ArrayBufferView} data
 * @param {{ encoding?: BufferEncoding, enforceMode?: boolean }} [options]
 * @returns {void}
 */
export function writePrivateFileSync(filePath, data, options = {}) {
  const requestedPath = resolved(filePath);
  const existed = lstatIfPresent(requestedPath) !== null;
  const targetPath = ensurePrivateFileSync(requestedPath, { enforceMode: options.enforceMode });
  const enforceMode = options.enforceMode ?? true;
  let descriptor;
  let openedStats;
  let failure;
  try {
    assertTrustedPathSync(targetPath, { requireTrustedParents: enforceMode });
    const pathStats = fs.lstatSync(targetPath);
    descriptor = fs.openSync(targetPath, fs.constants.O_WRONLY | NO_FOLLOW);
    openedStats = fs.fstatSync(descriptor);
    assertTrustedPathSync(targetPath, { requireTrustedParents: enforceMode });
    if (openedStats.dev !== pathStats.dev || openedStats.ino !== pathStats.ino) {
      throw new PrivacyError(
        `Refusing sensitive path "${targetPath}" because it changed while opening.`,
      );
    }
    if (!openedStats.isFile()) {
      throw new PrivacyError(`Refusing sensitive path "${targetPath}": expected a file.`);
    }
    if (IS_POSIX && enforceMode) {
      assertEffectiveUserOwner(targetPath, openedStats);
      fs.fchmodSync(descriptor, PRIVATE_FILE_MODE);
    }
    fs.ftruncateSync(descriptor, 0);
    fs.writeFileSync(
      descriptor,
      data,
      options.encoding ? { encoding: options.encoding } : undefined,
    );
  } catch (error) {
    failure = error;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }

  if (!failure) return;
  if (!existed && openedStats) {
    try {
      const currentStats = fs.lstatSync(targetPath);
      if (
        currentStats.isFile() &&
        currentStats.dev === openedStats.dev &&
        currentStats.ino === openedStats.ino
      ) {
        assertTrustedPathSync(targetPath, { requireTrustedParents: enforceMode });
        fs.unlinkSync(targetPath);
      }
    } catch {
      // The new private file may already be absent; never remove a replacement.
    }
  }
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
