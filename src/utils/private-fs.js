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

  assertSafeType(targetPath, stats, "directory");
  if (!IS_POSIX || !enforceMode) return targetPath;

  let descriptor;
  try {
    descriptor = fs.openSync(targetPath, fs.constants.O_RDONLY | DIRECTORY_ONLY | NO_FOLLOW);
    const openedStats = fs.fstatSync(descriptor);
    if (!openedStats.isDirectory()) {
      throw new PrivacyError(`Refusing sensitive path "${targetPath}": expected a directory.`);
    }
    fs.fchmodSync(descriptor, PRIVATE_DIRECTORY_MODE);
  } catch (error) {
    if (error instanceof PrivacyError) throw error;
    throw privacyFailure(targetPath, "restrict directory", error, existed);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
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
  const stats = lstatIfPresent(targetPath);
  if (!stats) {
    if (options.allowMissing) return false;
    throw new PrivacyError(`Sensitive file "${targetPath}" does not exist.`);
  }
  assertSafeType(targetPath, stats, "file");

  const enforceMode = options.enforceMode ?? true;
  let descriptor;
  try {
    descriptor = fs.openSync(targetPath, fs.constants.O_RDONLY | NO_FOLLOW);
    const openedStats = fs.fstatSync(descriptor);
    if (!openedStats.isFile()) {
      throw new PrivacyError(`Refusing sensitive path "${targetPath}": expected a file.`);
    }
    if (IS_POSIX && enforceMode) fs.fchmodSync(descriptor, PRIVATE_FILE_MODE);
  } catch (error) {
    if (error instanceof PrivacyError) throw error;
    throw privacyFailure(targetPath, "restrict file", error, true);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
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
  const parentPath = path.dirname(targetPath);
  const parentStats = lstatIfPresent(parentPath);
  if (!parentStats) ensurePrivateDirectorySync(parentPath, { enforceMode });
  else assertSafeType(parentPath, parentStats, "directory");

  const existingStats = lstatIfPresent(targetPath);
  if (existingStats) assertSafeType(targetPath, existingStats, "file");

  let descriptor;
  try {
    descriptor = fs.openSync(
      targetPath,
      fs.constants.O_RDWR | fs.constants.O_CREAT | NO_FOLLOW,
      enforceMode ? PRIVATE_FILE_MODE : 0o666,
    );
    const openedStats = fs.fstatSync(descriptor);
    if (!openedStats.isFile()) {
      throw new PrivacyError(`Refusing sensitive path "${targetPath}": expected a file.`);
    }
    if (IS_POSIX && enforceMode) fs.fchmodSync(descriptor, PRIVATE_FILE_MODE);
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
    descriptor = fs.openSync(targetPath, fs.constants.O_WRONLY | NO_FOLLOW);
    openedStats = fs.fstatSync(descriptor);
    if (!openedStats.isFile()) {
      throw new PrivacyError(`Refusing sensitive path "${targetPath}": expected a file.`);
    }
    if (IS_POSIX && enforceMode) fs.fchmodSync(descriptor, PRIVATE_FILE_MODE);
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
    descriptor = fs.openSync(targetPath, fs.constants.O_RDONLY | NO_FOLLOW);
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
  for (const suffix of ["-wal", "-shm"]) {
    repairPrivateFileSync(`${resolvedDbPath}${suffix}`, { allowMissing: true });
  }
}

/** @param {string} dbPath */
export function preparePrivateSqlitePathSync(dbPath) {
  if (dbPath === ":memory:") return dbPath;
  const resolvedDbPath = resolved(dbPath);
  ensurePrivateDirectorySync(path.dirname(resolvedDbPath));
  ensurePrivateFileSync(resolvedDbPath);
  repairPrivateSqliteSidecarsSync(resolvedDbPath);
  return resolvedDbPath;
}
