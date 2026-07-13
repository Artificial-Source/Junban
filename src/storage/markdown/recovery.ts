import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StorageError } from "../../core/errors.js";
import { recordDiagnostic } from "../../utils/diagnostics.js";
import { createLogger } from "../../utils/logger.js";
import {
  PRIVATE_DIRECTORY_MODE,
  PRIVATE_FILE_MODE,
  assertTrustedPathSync,
  ensurePrivateDirectorySync,
  writePrivateFileSync,
} from "../../utils/private-fs.js";

const logger = createLogger("storage-md");
const TRANSACTION_PREFIX = "transaction-";
const TRANSACTION_ID_PATTERN = /^[a-f0-9]{64}$/;
const MARKER_FILE = "marker.json";
const BACKUP_DIRECTORY = "backup";
const RECOVERY_VERSION = 1;
const PRIVATE_WRITE_LOCK_FILE = "write.lock";
const IS_POSIX = process.platform !== "win32";
const NO_FOLLOW = IS_POSIX ? (fs.constants.O_NOFOLLOW ?? 0) : 0;
const DIRECTORY_ONLY = IS_POSIX ? (fs.constants.O_DIRECTORY ?? 0) : 0;

type TransactionMarker = {
  version: typeof RECOVERY_VERSION;
  transactionId: string;
  promotionId: string;
  basePath: string;
  hadBasePath: boolean;
};

type PathIdentity = { dev: number; ino: number };

type PrivateWriteLockMarker = {
  version: typeof RECOVERY_VERSION;
  lockId: string;
  basePath: string;
  pid: number;
};

const activePrivateWriteLocks = new Set<string>();

type SharedPathMetadata = {
  relativePath: string;
  type: "directory" | "file" | "symlink";
  mode: number;
  uid: number;
  gid: number;
  linkTarget?: string;
  atime: Date;
  mtime: Date;
};

export type MarkdownTransaction = {
  marker: TransactionMarker;
  transactionPath: string;
  markerPath: string;
  backupPath: string;
  restorePath: string;
  failedPath: string;
  sharedNoticePath: string;
  sharedLockPath: string;
  originalRootMode?: number;
  originalRootUid?: number;
  originalRootGid?: number;
  sharedMetadata?: SharedPathMetadata[];
  sharedNoticeIdentity?: PathIdentity;
  sharedLockIdentity?: PathIdentity;
  privateLockPath?: string;
  privateLockIdentity?: PathIdentity;
  privateLockId?: string;
  restoreIdentity?: PathIdentity;
  failedIdentity?: PathIdentity;
};

function stateHomePath(): string {
  if (process.platform === "win32") {
    return process.env.LOCALAPPDATA
      ? path.resolve(process.env.LOCALAPPDATA)
      : path.join(os.homedir(), "AppData", "Local");
  }

  const configured = process.env.XDG_STATE_HOME;
  return configured && path.isAbsolute(configured)
    ? configured
    : path.join(os.homedir(), ".local", "state");
}

function recoveryRootPath(): string {
  return path.join(stateHomePath(), "junban", "markdown-recovery");
}

function vaultRecoveryPath(basePath: string): string {
  const vaultId = createHash("sha256").update(path.resolve(basePath)).digest("hex");
  return path.join(recoveryRootPath(), vaultId);
}

function statsIfPresent(targetPath: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(targetPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

function writeExclusiveFile(
  targetPath: string,
  content: string,
  mode: number,
  requireTrustedParents: boolean,
): PathIdentity {
  assertTrustedPathSync(targetPath, { requireTrustedParents });
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(
      targetPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NO_FOLLOW,
      mode,
    );
    const opened = fs.fstatSync(descriptor);
    if (!opened.isFile()) throw new StorageError(`refuse non-file lock or notice ${targetPath}`);
    if (IS_POSIX && requireTrustedParents) fs.fchmodSync(descriptor, mode);
    fs.writeFileSync(descriptor, content, "utf-8");
    fs.fsyncSync(descriptor);
    const current = fs.lstatSync(targetPath);
    if (
      !current.isFile() ||
      current.isSymbolicLink() ||
      current.dev !== opened.dev ||
      current.ino !== opened.ino
    ) {
      throw new StorageError(`lock or notice changed while creating ${targetPath}`);
    }
    return { dev: opened.dev, ino: opened.ino };
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function writeSharedNotice(targetPath: string, content: string): PathIdentity {
  return writeExclusiveFile(targetPath, content, 0o666, false);
}

function assertSharedNotice(transaction: MarkdownTransaction): fs.Stats | undefined {
  const stats = statsIfPresent(transaction.sharedNoticePath);
  if (!stats) {
    if (transaction.sharedNoticeIdentity) {
      throw new StorageError(`missing shared Markdown notice ${transaction.sharedNoticePath}`);
    }
    return undefined;
  }
  assertTrustedPathSync(transaction.sharedNoticePath, { requireTrustedParents: false });
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new StorageError(
      `refuse replaced shared Markdown notice ${transaction.sharedNoticePath}`,
    );
  }
  const expected = transaction.sharedNoticeIdentity;
  if (!expected || stats.dev !== expected.dev || stats.ino !== expected.ino) {
    throw new StorageError(
      `refuse replaced shared Markdown notice ${transaction.sharedNoticePath}`,
    );
  }
  return stats;
}

function removeSharedNotice(transaction: MarkdownTransaction): void {
  if (!transaction.sharedNoticeIdentity || !assertSharedNotice(transaction)) return;
  fs.rmSync(transaction.sharedNoticePath, { force: true });
}

function sharedLockPath(basePath: string): string {
  return path.join(
    path.dirname(basePath),
    `.${path.basename(basePath)}.junban-shared-transaction.lock`,
  );
}

function assertSharedLock(transaction: MarkdownTransaction): fs.Stats | undefined {
  if (!transaction.sharedLockIdentity) return undefined;
  const stats = statsIfPresent(transaction.sharedLockPath);
  if (!stats) {
    throw new StorageError(`missing shared Markdown lock ${transaction.sharedLockPath}`);
  }
  assertTrustedPathSync(transaction.sharedLockPath, { requireTrustedParents: false });
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new StorageError(`refuse replaced shared Markdown lock ${transaction.sharedLockPath}`);
  }
  const expected = transaction.sharedLockIdentity;
  if (!expected || stats.dev !== expected.dev || stats.ino !== expected.ino) {
    throw new StorageError(`refuse replaced shared Markdown lock ${transaction.sharedLockPath}`);
  }
  return stats;
}

function removeSharedLock(transaction: MarkdownTransaction): void {
  if (!transaction.sharedLockIdentity || !assertSharedLock(transaction)) return;
  fs.rmSync(transaction.sharedLockPath, { force: true });
}

function acquireSharedLock(basePath: string): { path: string; identity: PathIdentity } {
  const lockPath = sharedLockPath(basePath);
  try {
    return {
      path: lockPath,
      identity: writeSharedNotice(
        lockPath,
        JSON.stringify({ version: RECOVERY_VERSION, basePath, pid: process.pid }),
      ),
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") {
      throw new StorageError(
        `shared Markdown vault is already locked and requires reconciliation before another transaction can run: ${lockPath}`,
      );
    }
    throw new StorageError(
      `acquire shared Markdown transaction lock ${lockPath}`,
      err instanceof Error ? err : undefined,
    );
  }
}

function privateWriteLockPath(basePath: string): string {
  return path.join(vaultRecoveryPath(basePath), PRIVATE_WRITE_LOCK_FILE);
}

function acquirePrivateWriteLock(basePath: string): {
  path: string;
  identity: PathIdentity;
  lockId: string;
} {
  const lockPath = privateWriteLockPath(basePath);
  const lockId = randomId();
  const marker: PrivateWriteLockMarker = {
    version: RECOVERY_VERSION,
    lockId,
    basePath,
    pid: process.pid,
  };
  try {
    const identity = writeExclusiveFile(lockPath, JSON.stringify(marker), PRIVATE_FILE_MODE, true);
    activePrivateWriteLocks.add(lockId);
    return { path: lockPath, identity, lockId };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") {
      throw new StorageError(
        `private Markdown vault is already locked by another writer: ${lockPath}`,
      );
    }
    throw new StorageError(
      `acquire private Markdown write lock ${lockPath}`,
      err instanceof Error ? err : undefined,
    );
  }
}

function parsePrivateWriteLock(basePath: string): {
  marker: PrivateWriteLockMarker;
  path: string;
  identity: PathIdentity;
} {
  const lockPath = privateWriteLockPath(basePath);
  const stats = assertPrivateFile(lockPath);
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(lockPath, "utf-8"));
  } catch (err) {
    throw new StorageError(
      `read private Markdown write lock ${lockPath}`,
      err instanceof Error ? err : undefined,
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new StorageError(`refuse invalid private Markdown write lock ${lockPath}`);
  }
  const value = parsed as Record<string, unknown>;
  const exactKeys = ["basePath", "lockId", "pid", "version"];
  if (
    Object.keys(value).sort().join("\0") !== exactKeys.join("\0") ||
    value.version !== RECOVERY_VERSION ||
    typeof value.lockId !== "string" ||
    !TRANSACTION_ID_PATTERN.test(value.lockId) ||
    typeof value.basePath !== "string" ||
    path.resolve(value.basePath) !== path.resolve(basePath) ||
    typeof value.pid !== "number" ||
    !Number.isSafeInteger(value.pid) ||
    value.pid <= 0
  ) {
    throw new StorageError(`refuse invalid private Markdown write lock ${lockPath}`);
  }
  return {
    marker: value as PrivateWriteLockMarker,
    path: lockPath,
    identity: { dev: stats.dev, ino: stats.ino },
  };
}

function processMayBeRunning(pid: number): boolean {
  if (pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true;
    throw err;
  }
}

function assertPrivateWriteLock(transaction: MarkdownTransaction): fs.Stats | undefined {
  if (!transaction.privateLockIdentity || !transaction.privateLockPath) return undefined;
  const stats = assertPrivateFile(transaction.privateLockPath);
  const expected = transaction.privateLockIdentity;
  if (stats.dev !== expected.dev || stats.ino !== expected.ino) {
    throw new StorageError(`refuse replaced private Markdown lock ${transaction.privateLockPath}`);
  }
  return stats;
}

function removePrivateWriteLock(transaction: MarkdownTransaction): void {
  if (!transaction.privateLockId) return;
  try {
    if (assertPrivateWriteLock(transaction)) {
      fs.rmSync(transaction.privateLockPath!, { force: true });
    }
  } finally {
    activePrivateWriteLocks.delete(transaction.privateLockId);
  }
}

function assertEffectiveUserOwner(targetPath: string, stats: fs.Stats): void {
  if (!IS_POSIX || typeof process.geteuid !== "function") return;
  if (stats.uid !== process.geteuid()) {
    throw new StorageError(
      `refuse Markdown recovery path not owned by the effective user: ${targetPath}`,
    );
  }
}

function assertPrivateDirectory(
  targetPath: string,
  stats?: fs.Stats,
  requireTrustedParents = true,
): fs.Stats {
  assertTrustedPathSync(targetPath, { requireTrustedParents });
  const current = stats ?? fs.lstatSync(targetPath);
  if (current.isSymbolicLink() || !current.isDirectory()) {
    throw new StorageError(`refuse non-directory Markdown recovery path ${targetPath}`);
  }
  assertEffectiveUserOwner(targetPath, current);
  if (IS_POSIX && (current.mode & 0o777) !== PRIVATE_DIRECTORY_MODE) {
    throw new StorageError(`refuse non-private Markdown recovery directory ${targetPath}`);
  }
  return current;
}

function assertPrivateFile(targetPath: string): fs.Stats {
  assertTrustedPathSync(targetPath);
  const stats = fs.lstatSync(targetPath);
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new StorageError(`refuse non-file Markdown recovery marker ${targetPath}`);
  }
  assertEffectiveUserOwner(targetPath, stats);
  if (IS_POSIX && (stats.mode & 0o777) !== PRIVATE_FILE_MODE) {
    throw new StorageError(`refuse non-private Markdown recovery marker ${targetPath}`);
  }
  return stats;
}

function createAndValidatePrivateDirectory(targetPath: string, recursive = false): void {
  if (recursive) {
    ensurePrivateDirectorySync(targetPath);
  } else {
    assertTrustedPathSync(targetPath);
    try {
      fs.mkdirSync(targetPath, { mode: PRIVATE_DIRECTORY_MODE });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
  assertPrivateDirectory(targetPath);
}

function assertLiveDirectory(basePath: string, privateFiles: boolean): fs.Stats | undefined {
  assertTrustedPathSync(basePath, { requireTrustedParents: privateFiles });
  const stats = statsIfPresent(basePath);
  if (!stats) return undefined;
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new StorageError(`refuse non-directory Markdown storage root ${basePath}`);
  }
  if (privateFiles) {
    assertEffectiveUserOwner(basePath, stats);
    if (IS_POSIX && (stats.mode & 0o777) !== PRIVATE_DIRECTORY_MODE) {
      throw new StorageError(
        `refuse non-private Markdown storage root during recovery ${basePath}`,
      );
    }
  }
  return stats;
}

function assertStorageParent(basePath: string, privateFiles: boolean): void {
  assertTrustedPathSync(basePath, { requireTrustedParents: privateFiles });
  const parentPath = path.dirname(basePath);
  const stats = statsIfPresent(parentPath);
  if (!stats) return;
  if (stats.isSymbolicLink()) {
    throw new StorageError(`refuse symbolic-link Markdown storage parent ${parentPath}`);
  }
  if (!stats.isDirectory()) {
    throw new StorageError(`refuse non-directory Markdown storage parent ${parentPath}`);
  }
}

function captureSharedTreeMetadata(basePath: string): SharedPathMetadata[] {
  if (!IS_POSIX) {
    throw new StorageError(
      `shared Markdown transactions are unavailable on Windows because inherited ACLs cannot be reproduced safely: ${basePath}`,
    );
  }

  const effectiveUid = typeof process.geteuid === "function" ? process.geteuid() : undefined;
  const effectiveGid = typeof process.getegid === "function" ? process.getegid() : undefined;
  const allowedGroups = new Set([
    ...(typeof process.getgroups === "function" ? process.getgroups() : []),
    ...(effectiveGid === undefined ? [] : [effectiveGid]),
  ]);
  const metadata: SharedPathMetadata[] = [];

  const visit = (targetPath: string, relativePath: string): void => {
    assertTrustedPathSync(targetPath, { requireTrustedParents: false });
    const stats = fs.lstatSync(targetPath);
    let type: SharedPathMetadata["type"];
    let linkTarget: string | undefined;
    if (stats.isSymbolicLink()) {
      type = "symlink";
      linkTarget = fs.readlinkSync(targetPath);
    } else if (stats.isDirectory()) {
      type = "directory";
    } else if (stats.isFile()) {
      type = "file";
    } else {
      throw new StorageError(`refuse unsupported shared Markdown object ${targetPath}`);
    }

    if (effectiveUid !== undefined && effectiveUid !== 0 && stats.uid !== effectiveUid) {
      throw new StorageError(
        `shared Markdown transaction cannot preserve ownership not held by the effective user for ${targetPath}`,
      );
    }
    if (effectiveUid !== 0 && !allowedGroups.has(stats.gid)) {
      throw new StorageError(
        `shared Markdown transaction cannot preserve group ${stats.gid} for ${targetPath}`,
      );
    }

    if (type !== "symlink") {
      let descriptor: number | undefined;
      try {
        descriptor = fs.openSync(
          targetPath,
          fs.constants.O_RDONLY | (type === "directory" ? DIRECTORY_ONLY : 0) | NO_FOLLOW,
        );
        const opened = fs.fstatSync(descriptor);
        if (opened.dev !== stats.dev || opened.ino !== stats.ino) {
          throw new StorageError(`shared Markdown object changed while opening ${targetPath}`);
        }
      } finally {
        if (descriptor !== undefined) fs.closeSync(descriptor);
      }
    }

    metadata.push({
      relativePath,
      type,
      mode: stats.mode & 0o7777,
      uid: stats.uid,
      gid: stats.gid,
      linkTarget,
      atime: stats.atime,
      mtime: stats.mtime,
    });

    if (type === "directory") {
      for (const entry of fs.readdirSync(targetPath).sort()) {
        visit(path.join(targetPath, entry), path.join(relativePath, entry));
      }
    }
  };

  visit(basePath, ".");
  return metadata;
}

function applySharedTreeMetadata(
  rootPath: string,
  metadata: SharedPathMetadata[],
  includeRoot: boolean,
): void {
  const entries = metadata
    .filter((entry) => includeRoot || entry.relativePath !== ".")
    .sort(
      (left, right) =>
        right.relativePath.split(path.sep).length - left.relativePath.split(path.sep).length,
    );

  for (const entry of entries) {
    const targetPath =
      entry.relativePath === "." ? rootPath : path.join(rootPath, entry.relativePath);
    assertTrustedPathSync(targetPath, { requireTrustedParents: false });
    const pathStats = fs.lstatSync(targetPath);
    const typeMatches =
      (entry.type === "directory" && pathStats.isDirectory() && !pathStats.isSymbolicLink()) ||
      (entry.type === "file" && pathStats.isFile() && !pathStats.isSymbolicLink()) ||
      (entry.type === "symlink" && pathStats.isSymbolicLink());
    if (!typeMatches) {
      throw new StorageError(`shared Markdown restore type changed for ${targetPath}`);
    }

    if (entry.type === "symlink") {
      if (fs.readlinkSync(targetPath) !== entry.linkTarget) {
        throw new StorageError(`shared Markdown restore changed symlink target ${targetPath}`);
      }
      if (pathStats.uid !== entry.uid || pathStats.gid !== entry.gid) {
        fs.lchownSync(targetPath, entry.uid, entry.gid);
      }
      fs.lutimesSync(targetPath, entry.atime, entry.mtime);
    } else {
      let descriptor: number | undefined;
      try {
        descriptor = fs.openSync(
          targetPath,
          fs.constants.O_RDONLY | (entry.type === "directory" ? DIRECTORY_ONLY : 0) | NO_FOLLOW,
        );
        const opened = fs.fstatSync(descriptor);
        if (opened.dev !== pathStats.dev || opened.ino !== pathStats.ino) {
          throw new StorageError(`shared Markdown restore changed while opening ${targetPath}`);
        }
        if (opened.uid !== entry.uid || opened.gid !== entry.gid) {
          fs.fchownSync(descriptor, entry.uid, entry.gid);
        }
        fs.fchmodSync(descriptor, entry.mode);
        fs.futimesSync(descriptor, entry.atime, entry.mtime);
      } finally {
        if (descriptor !== undefined) fs.closeSync(descriptor);
      }
    }

    const restored = fs.lstatSync(targetPath);
    if (
      restored.uid !== entry.uid ||
      restored.gid !== entry.gid ||
      (restored.mode & 0o7777) !== entry.mode ||
      (entry.type === "symlink" && fs.readlinkSync(targetPath) !== entry.linkTarget)
    ) {
      throw new StorageError(`could not preserve shared Markdown metadata ${targetPath}`);
    }
  }
}

function localArtifactPaths(
  basePath: string,
  promotionId: string,
  transactionId: string,
): {
  restorePath: string;
  failedPath: string;
  sharedNoticePath: string;
  sharedLockPath: string;
} {
  const parent = path.dirname(basePath);
  const baseName = path.basename(basePath);
  return {
    restorePath: path.join(parent, `.${baseName}.junban-restore-${promotionId}`),
    failedPath: path.join(parent, `.${baseName}.junban-failed-${promotionId}`),
    sharedNoticePath: path.join(
      parent,
      `.${baseName}.junban-shared-recovery-${transactionId}.json`,
    ),
    sharedLockPath: sharedLockPath(basePath),
  };
}

function transactionFromMarker(
  transactionPath: string,
  marker: TransactionMarker,
  runtimeMetadata: Pick<
    MarkdownTransaction,
    "originalRootMode" | "originalRootUid" | "originalRootGid" | "sharedMetadata"
  > = {},
): MarkdownTransaction {
  const basePath = marker.basePath;
  const localPaths = localArtifactPaths(basePath, marker.promotionId, marker.transactionId);
  return {
    marker,
    transactionPath,
    markerPath: path.join(transactionPath, MARKER_FILE),
    backupPath: path.join(transactionPath, BACKUP_DIRECTORY),
    ...localPaths,
    ...runtimeMetadata,
  };
}

function parseMarker(transactionPath: string, expectedBasePath: string): TransactionMarker {
  const markerPath = path.join(transactionPath, MARKER_FILE);
  assertPrivateFile(markerPath);

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(markerPath, "utf-8"));
  } catch (err) {
    throw new StorageError(
      `read Markdown recovery marker ${markerPath}`,
      err instanceof Error ? err : undefined,
    );
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new StorageError(`refuse invalid Markdown recovery marker ${markerPath}`);
  }
  const value = parsed as Record<string, unknown>;
  const exactKeys = ["basePath", "hadBasePath", "promotionId", "transactionId", "version"];
  if (Object.keys(value).sort().join("\0") !== exactKeys.join("\0")) {
    throw new StorageError(`refuse invalid Markdown recovery marker fields ${markerPath}`);
  }
  if (
    value.version !== RECOVERY_VERSION ||
    typeof value.transactionId !== "string" ||
    !TRANSACTION_ID_PATTERN.test(value.transactionId) ||
    typeof value.promotionId !== "string" ||
    !TRANSACTION_ID_PATTERN.test(value.promotionId) ||
    typeof value.basePath !== "string" ||
    path.resolve(value.basePath) !== path.resolve(expectedBasePath) ||
    typeof value.hadBasePath !== "boolean"
  ) {
    throw new StorageError(`refuse invalid Markdown recovery marker values ${markerPath}`);
  }
  if (path.basename(transactionPath) !== `${TRANSACTION_PREFIX}${value.transactionId}`) {
    throw new StorageError(`refuse mismatched Markdown recovery transaction ${transactionPath}`);
  }

  return value as TransactionMarker;
}

function assertExactTransactionContents(transaction: MarkdownTransaction): void {
  const expected = transaction.marker.hadBasePath ? [BACKUP_DIRECTORY, MARKER_FILE] : [MARKER_FILE];
  const actual = fs.readdirSync(transaction.transactionPath).sort();
  if (actual.join("\0") !== expected.sort().join("\0")) {
    throw new StorageError(
      `refuse unexpected Markdown recovery transaction contents ${transaction.transactionPath}`,
    );
  }
  if (transaction.marker.hadBasePath) {
    assertPrivateDirectory(transaction.backupPath);
  }
}

function assertTrustedLocalArtifact(
  targetPath: string,
  requireTrustedParents: boolean,
): fs.Stats | undefined {
  const stats = statsIfPresent(targetPath);
  if (!stats) return undefined;
  return assertPrivateDirectory(targetPath, stats, requireTrustedParents);
}

function removeTrustedLocalArtifact(targetPath: string, requireTrustedParents: boolean): void {
  if (!assertTrustedLocalArtifact(targetPath, requireTrustedParents)) return;
  assertTrustedPathSync(targetPath, { requireTrustedParents });
  fs.rmSync(targetPath, { recursive: true, force: true });
}

function preserveCopiedTreeModes(sourcePath: string, destinationPath: string): void {
  if (!IS_POSIX) return;
  const source = fs.lstatSync(sourcePath);
  const destination = fs.lstatSync(destinationPath);
  const typeMatches =
    (source.isDirectory() && destination.isDirectory()) ||
    (source.isFile() && destination.isFile()) ||
    (source.isSymbolicLink() && destination.isSymbolicLink());
  if (!typeMatches) {
    throw new StorageError(`Markdown transaction copy changed object type ${destinationPath}`);
  }
  if (source.isSymbolicLink()) return;

  fs.chmodSync(destinationPath, source.mode & 0o7777);
  if (source.isDirectory()) {
    for (const entry of fs.readdirSync(sourcePath)) {
      preserveCopiedTreeModes(path.join(sourcePath, entry), path.join(destinationPath, entry));
    }
  }
}

function copyBackupToRestore(
  transaction: MarkdownTransaction,
  requireTrustedParents: boolean,
): void {
  removeTrustedLocalArtifact(transaction.restorePath, requireTrustedParents);
  assertPrivateDirectory(transaction.backupPath);
  assertTrustedPathSync(transaction.restorePath, { requireTrustedParents });
  fs.cpSync(transaction.backupPath, transaction.restorePath, {
    recursive: true,
    force: false,
    errorOnExist: true,
    dereference: false,
    verbatimSymlinks: true,
  });
  preserveCopiedTreeModes(transaction.backupPath, transaction.restorePath);
  assertTrustedPathSync(transaction.restorePath, { requireTrustedParents });
  if (IS_POSIX) fs.chmodSync(transaction.restorePath, PRIVATE_DIRECTORY_MODE);
  const restoreStats = assertPrivateDirectory(
    transaction.restorePath,
    undefined,
    requireTrustedParents,
  );
  transaction.restoreIdentity = { dev: restoreStats.dev, ino: restoreStats.ino };
}

function applySharedMetadata(transaction: MarkdownTransaction, restoreStats: fs.Stats): void {
  if (!IS_POSIX || !transaction.sharedMetadata) {
    throw new StorageError(
      `shared Markdown rollback lacks reproducible tree metadata ${transaction.marker.basePath}`,
    );
  }
  applySharedTreeMetadata(transaction.restorePath, transaction.sharedMetadata, true);
  const restored = fs.lstatSync(transaction.restorePath);
  if (restored.dev !== restoreStats.dev || restored.ino !== restoreStats.ino) {
    throw new StorageError(
      `Markdown shared restore changed while applying metadata ${transaction.restorePath}`,
    );
  }
}

function promoteRestore(transaction: MarkdownTransaction, privateFiles: boolean): void {
  const { basePath } = transaction.marker;
  assertStorageParent(basePath, privateFiles);
  const restoreStats = assertTrustedLocalArtifact(transaction.restorePath, privateFiles);
  if (!restoreStats) {
    throw new StorageError(`missing Markdown restore path ${transaction.restorePath}`);
  }

  const failedStats = assertTrustedLocalArtifact(transaction.failedPath, privateFiles);
  const liveStats = assertLiveDirectory(basePath, privateFiles);
  if (!privateFiles) applySharedMetadata(transaction, restoreStats);

  // A prior recovery already promoted the backup and only cleanup was interrupted.
  if (failedStats && liveStats) return;

  let movedLive = false;
  try {
    if (liveStats) {
      if (failedStats) {
        throw new StorageError(
          `refuse occupied Markdown failed-recovery path ${transaction.failedPath}`,
        );
      }
      assertStorageParent(basePath, privateFiles);
      assertTrustedPathSync(transaction.failedPath, { requireTrustedParents: privateFiles });
      fs.renameSync(basePath, transaction.failedPath);
      const movedStats = assertLiveDirectory(transaction.failedPath, privateFiles);
      if (!movedStats || movedStats.dev !== liveStats.dev || movedStats.ino !== liveStats.ino) {
        throw new StorageError(`Markdown live identity changed while staging ${basePath}`);
      }
      transaction.failedIdentity = { dev: movedStats.dev, ino: movedStats.ino };
      movedLive = true;
    }
    assertStorageParent(basePath, privateFiles);
    if (privateFiles) {
      assertTrustedLocalArtifact(transaction.restorePath, true);
    } else {
      const readyRestore = assertLiveDirectory(transaction.restorePath, false);
      if (
        !readyRestore ||
        readyRestore.dev !== restoreStats.dev ||
        readyRestore.ino !== restoreStats.ino
      ) {
        throw new StorageError(
          `Markdown shared restore identity changed before promotion ${transaction.restorePath}`,
        );
      }
    }
    fs.renameSync(transaction.restorePath, basePath);
    const promotedStats = assertLiveDirectory(basePath, privateFiles);
    if (
      !promotedStats ||
      promotedStats.dev !== restoreStats.dev ||
      promotedStats.ino !== restoreStats.ino
    ) {
      throw new StorageError(`Markdown restore identity changed during promotion ${basePath}`);
    }
  } catch (promotionError) {
    if (movedLive) {
      try {
        if (statsIfPresent(basePath)) {
          const blockedPath = `${transaction.failedPath}.blocked-${randomId()}`;
          assertTrustedPathSync(blockedPath, { requireTrustedParents: privateFiles });
          if (statsIfPresent(blockedPath)) {
            throw new StorageError(`refuse occupied Markdown blocked path ${blockedPath}`);
          }
          fs.renameSync(basePath, blockedPath);
        }
        assertStorageParent(basePath, privateFiles);
        const failedBeforeRestore = assertLiveDirectory(transaction.failedPath, privateFiles);
        if (
          !failedBeforeRestore ||
          !transaction.failedIdentity ||
          failedBeforeRestore.dev !== transaction.failedIdentity.dev ||
          failedBeforeRestore.ino !== transaction.failedIdentity.ino
        ) {
          throw new StorageError(
            `refuse replaced Markdown failed-recovery path ${transaction.failedPath}`,
          );
        }
        fs.renameSync(transaction.failedPath, basePath);
      } catch (restoreError) {
        throw new StorageError(
          `promote Markdown rollback and restore live vault ${basePath}`,
          new AggregateError(
            [promotionError, restoreError],
            "promotion and live-path restoration failed",
          ),
        );
      }
    }
    throw promotionError;
  }
}

function removeFailedVaultArtifact(
  targetPath: string,
  privateFiles: boolean,
  expectedIdentity?: PathIdentity,
): void {
  const stats = statsIfPresent(targetPath);
  if (!stats) return;
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new StorageError(`refuse non-directory Markdown failed-recovery path ${targetPath}`);
  }
  if (privateFiles) assertPrivateDirectory(targetPath, stats);
  else {
    assertTrustedPathSync(targetPath, { requireTrustedParents: false });
    if (
      !expectedIdentity ||
      stats.dev !== expectedIdentity.dev ||
      stats.ino !== expectedIdentity.ino
    ) {
      throw new StorageError(`refuse replaced Markdown failed-recovery path ${targetPath}`);
    }
  }
  fs.rmSync(targetPath, { recursive: true, force: true });
}

function completeRollback(transaction: MarkdownTransaction, privateFiles: boolean): void {
  removeFailedVaultArtifact(transaction.failedPath, privateFiles, transaction.failedIdentity);
  removeTrustedLocalArtifact(transaction.restorePath, privateFiles);
  // Shared stop signals outlive private transaction authority. The fixed lock
  // is released last, and only after rollback and artifact cleanup are verified.
  assertSharedNotice(transaction);
  assertSharedLock(transaction);
  assertPrivateDirectory(transaction.transactionPath);
  fs.rmSync(transaction.transactionPath, { recursive: true, force: true });
  removeSharedNotice(transaction);
  if (statsIfPresent(transaction.sharedNoticePath)) {
    throw new StorageError(`shared Markdown notice remained after rollback`);
  }
  removeSharedLock(transaction);
  removePrivateWriteLock(transaction);
}

function rollbackExistingVault(transaction: MarkdownTransaction, privateFiles: boolean): void {
  assertPrivateDirectory(transaction.backupPath);
  copyBackupToRestore(transaction, privateFiles);
  promoteRestore(transaction, privateFiles);
  completeRollback(transaction, privateFiles);
}

function transactionEntries(vaultPath: string): string[] {
  return fs.readdirSync(vaultPath).sort();
}

function sharedRecoveryNotices(basePath: string): string[] {
  const parentPath = path.dirname(basePath);
  const parentStats = statsIfPresent(parentPath);
  if (!parentStats?.isDirectory() || parentStats.isSymbolicLink()) return [];
  const prefix = `.${path.basename(basePath)}.junban-shared-recovery-`;
  return fs
    .readdirSync(parentPath)
    .filter((entry) => {
      if (!entry.startsWith(prefix) || !entry.endsWith(".json")) return false;
      const transactionId = entry.slice(prefix.length, -".json".length);
      return TRANSACTION_ID_PATTERN.test(transactionId);
    })
    .map((entry) => path.join(parentPath, entry));
}

function isUnmarkedTransactionSafeToClean(transactionPath: string): boolean {
  const entries = fs.readdirSync(transactionPath).sort();
  if (entries.length === 0) return true;
  if (entries.length !== 1 || entries[0] !== BACKUP_DIRECTORY) return false;
  assertPrivateDirectory(path.join(transactionPath, BACKUP_DIRECTORY));
  return true;
}

/**
 * Recover only provenance-bound transaction state from the effective user's
 * private application state. Predictable legacy sibling artifacts are never
 * scanned, promoted, or deleted.
 */
export function recoverMarkdownTransactions(basePath: string, privateFiles: boolean): void {
  const resolvedBasePath = path.resolve(basePath);
  assertStorageParent(resolvedBasePath, privateFiles);
  // Private startup may still need to repair an owned 0755/0644 vault. The
  // ancestor chain is trusted above; final-mode repair happens as one batch.
  assertLiveDirectory(resolvedBasePath, false);

  if (!privateFiles) {
    const lockPath = sharedLockPath(resolvedBasePath);
    const notices = sharedRecoveryNotices(resolvedBasePath);
    const stopSignals = [...(statsIfPresent(lockPath) ? [lockPath] : []), ...notices];
    if (stopSignals.length > 0) {
      throw new StorageError(
        `shared Markdown lock/recovery notice requires manual reconciliation; live data was left untouched: ${stopSignals.join(
          ", ",
        )}`,
      );
    }
  }

  const rootPath = recoveryRootPath();
  assertTrustedPathSync(rootPath);
  const rootStats = statsIfPresent(rootPath);
  if (!rootStats) return;
  assertPrivateDirectory(rootPath, rootStats);

  const vaultPath = vaultRecoveryPath(resolvedBasePath);
  const vaultStats = statsIfPresent(vaultPath);
  if (!vaultStats) return;
  assertPrivateDirectory(vaultPath, vaultStats);

  let stalePrivateLock:
    | { marker: PrivateWriteLockMarker; path: string; identity: PathIdentity }
    | undefined;
  if (privateFiles && statsIfPresent(privateWriteLockPath(resolvedBasePath))) {
    stalePrivateLock = parsePrivateWriteLock(resolvedBasePath);
    if (
      activePrivateWriteLocks.has(stalePrivateLock.marker.lockId) ||
      processMayBeRunning(stalePrivateLock.marker.pid)
    ) {
      throw new StorageError(
        `private Markdown vault is already locked by another writer: ${stalePrivateLock.path}`,
      );
    }
  }
  const removeStalePrivateLock = (): void => {
    if (!stalePrivateLock) return;
    const current = assertPrivateFile(stalePrivateLock.path);
    if (
      current.dev !== stalePrivateLock.identity.dev ||
      current.ino !== stalePrivateLock.identity.ino
    ) {
      throw new StorageError(`refuse replaced private Markdown lock ${stalePrivateLock.path}`);
    }
    fs.rmSync(stalePrivateLock.path, { force: true });
  };

  const marked: MarkdownTransaction[] = [];
  const unmarked: string[] = [];
  for (const entry of transactionEntries(vaultPath)) {
    if (privateFiles && entry === PRIVATE_WRITE_LOCK_FILE) continue;
    if (!entry.startsWith(TRANSACTION_PREFIX)) {
      throw new StorageError(
        `refuse unexpected Markdown recovery state ${path.join(vaultPath, entry)}`,
      );
    }
    const transactionId = entry.slice(TRANSACTION_PREFIX.length);
    if (!TRANSACTION_ID_PATTERN.test(transactionId)) {
      throw new StorageError(`refuse invalid Markdown recovery transaction name ${entry}`);
    }
    const transactionPath = path.join(vaultPath, entry);
    assertPrivateDirectory(transactionPath);
    if (!statsIfPresent(path.join(transactionPath, MARKER_FILE))) {
      if (!isUnmarkedTransactionSafeToClean(transactionPath)) {
        throw new StorageError(
          `refuse malformed unmarked Markdown recovery state ${transactionPath}`,
        );
      }
      unmarked.push(transactionPath);
      continue;
    }
    const marker = parseMarker(transactionPath, resolvedBasePath);
    const transaction = transactionFromMarker(transactionPath, marker);
    assertExactTransactionContents(transaction);
    marked.push(transaction);
  }

  if (marked.length > 1) {
    throw new StorageError(`refuse ambiguous Markdown recovery state for ${resolvedBasePath}`);
  }

  if (!privateFiles) {
    if (marked.length > 0) {
      const transaction = marked[0];
      const message = "Shared Markdown vault requires manual crash recovery";
      logger.error(message, {
        basePath: resolvedBasePath,
        backupPath: transaction.backupPath,
        failedPath: transaction.failedPath,
        restorePath: transaction.restorePath,
      });
      recordDiagnostic(
        "storage",
        message,
        {
          basePath: resolvedBasePath,
          backupPath: transaction.backupPath,
          failedPath: transaction.failedPath,
          restorePath: transaction.restorePath,
        },
        "error",
      );
      throw new StorageError(
        `automatic recovery is disabled for shared Markdown vault ${resolvedBasePath}; preserve the live path and restore manually from ${transaction.backupPath}`,
      );
    }
    return;
  }

  for (const transactionPath of unmarked) {
    assertPrivateDirectory(transactionPath);
    fs.rmSync(transactionPath, { recursive: true, force: true });
  }
  if (marked.length === 0) {
    removeStalePrivateLock();
    return;
  }

  const transaction = marked[0];
  logger.warn("Recovering private Markdown vault from authenticated transaction state", {
    basePath: resolvedBasePath,
    backupPath: transaction.backupPath,
  });
  recordDiagnostic(
    "storage",
    "Recovering private Markdown vault from authenticated transaction state",
    { basePath: resolvedBasePath, backupPath: transaction.backupPath },
  );

  if (!transaction.marker.hadBasePath) {
    if (statsIfPresent(resolvedBasePath)) {
      throw new StorageError(
        `refuse to delete live Markdown vault without a provenance-bound backup ${resolvedBasePath}`,
      );
    }
    assertPrivateDirectory(transaction.transactionPath);
    fs.rmSync(transaction.transactionPath, { recursive: true, force: true });
    removeStalePrivateLock();
    return;
  }

  rollbackExistingVault(transaction, true);
  removeStalePrivateLock();
}

function randomId(): string {
  return randomBytes(32).toString("hex");
}

function createTransactionDirectory(vaultPath: string): { transactionId: string; path: string } {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const transactionId = randomId();
    const transactionPath = path.join(vaultPath, `${TRANSACTION_PREFIX}${transactionId}`);
    try {
      assertTrustedPathSync(transactionPath);
      fs.mkdirSync(transactionPath, { mode: PRIVATE_DIRECTORY_MODE });
      assertPrivateDirectory(transactionPath);
      return { transactionId, path: transactionPath };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
  throw new StorageError("allocate unguessable Markdown recovery transaction identity");
}

export function beginMarkdownTransaction(
  basePath: string,
  privateFiles: boolean,
): MarkdownTransaction {
  const resolvedBasePath = path.resolve(basePath);
  assertStorageParent(resolvedBasePath, privateFiles);
  let acquiredSharedLock: { path: string; identity: PathIdentity } | undefined;
  let acquiredPrivateLock: { path: string; identity: PathIdentity; lockId: string } | undefined;
  let transaction: MarkdownTransaction | undefined;

  try {
    // Acquire one fixed O_EXCL lock before metadata capture, backup, index
    // refresh, or callback execution. Private locks live in authenticated
    // per-user recovery state; shared locks remain beside the vault so every
    // collaborating account sees the same crash stop signal.
    if (privateFiles) {
      const rootPath = recoveryRootPath();
      createAndValidatePrivateDirectory(rootPath, true);
      const vaultPath = vaultRecoveryPath(resolvedBasePath);
      createAndValidatePrivateDirectory(vaultPath);
      acquiredPrivateLock = acquirePrivateWriteLock(resolvedBasePath);
    } else {
      acquiredSharedLock = acquireSharedLock(resolvedBasePath);
    }

    const liveStats = assertLiveDirectory(resolvedBasePath, privateFiles);
    const hadBasePath = Boolean(liveStats);
    let runtimeMetadata: Pick<
      MarkdownTransaction,
      "originalRootMode" | "originalRootUid" | "originalRootGid" | "sharedMetadata"
    > = {};
    if (!privateFiles && liveStats) {
      const sharedMetadata = captureSharedTreeMetadata(resolvedBasePath);
      const root = sharedMetadata.find((entry) => entry.relativePath === ".");
      if (!root) {
        throw new StorageError(
          `shared Markdown transaction lacks root metadata ${resolvedBasePath}`,
        );
      }
      runtimeMetadata = {
        originalRootMode: root.mode,
        originalRootUid: root.uid,
        originalRootGid: root.gid,
        sharedMetadata,
      };
    }

    const rootPath = recoveryRootPath();
    createAndValidatePrivateDirectory(rootPath, true);
    const vaultPath = vaultRecoveryPath(resolvedBasePath);
    createAndValidatePrivateDirectory(vaultPath);

    const allocated = createTransactionDirectory(vaultPath);
    const marker: TransactionMarker = {
      version: RECOVERY_VERSION,
      transactionId: allocated.transactionId,
      promotionId: randomId(),
      basePath: resolvedBasePath,
      hadBasePath,
    };
    transaction = transactionFromMarker(allocated.path, marker, runtimeMetadata);
    if (acquiredSharedLock) transaction.sharedLockIdentity = acquiredSharedLock.identity;
    if (acquiredPrivateLock) {
      transaction.privateLockPath = acquiredPrivateLock.path;
      transaction.privateLockIdentity = acquiredPrivateLock.identity;
      transaction.privateLockId = acquiredPrivateLock.lockId;
    }

    if (hadBasePath) {
      assertTrustedPathSync(resolvedBasePath, { requireTrustedParents: privateFiles });
      assertTrustedPathSync(transaction.backupPath);
      fs.cpSync(resolvedBasePath, transaction.backupPath, {
        recursive: true,
        force: false,
        errorOnExist: true,
        dereference: false,
        verbatimSymlinks: true,
      });
      preserveCopiedTreeModes(resolvedBasePath, transaction.backupPath);
      const sourceAfterCopy = assertLiveDirectory(resolvedBasePath, privateFiles);
      if (
        !sourceAfterCopy ||
        !liveStats ||
        sourceAfterCopy.dev !== liveStats.dev ||
        sourceAfterCopy.ino !== liveStats.ino
      ) {
        throw new StorageError(
          `Markdown storage root changed while backing up ${resolvedBasePath}`,
        );
      }
      assertTrustedPathSync(transaction.backupPath);
      if (!privateFiles && transaction.sharedMetadata) {
        applySharedTreeMetadata(transaction.backupPath, transaction.sharedMetadata, false);
      }
      if (IS_POSIX) fs.chmodSync(transaction.backupPath, PRIVATE_DIRECTORY_MODE);
      assertPrivateDirectory(transaction.backupPath);
    }
    writePrivateFileSync(transaction.markerPath, JSON.stringify(marker), {
      encoding: "utf-8",
    });
    if (!privateFiles) {
      transaction.sharedNoticeIdentity = writeSharedNotice(
        transaction.sharedNoticePath,
        JSON.stringify({
          version: RECOVERY_VERSION,
          transactionId: marker.transactionId,
          basePath: marker.basePath,
          backupPath: transaction.backupPath,
        }),
      );
    }
    assertExactTransactionContents(transaction);
    return transaction;
  } catch (err) {
    // An ordinary setup failure happens before the callback and can release its
    // own lock only after all artifacts it created are proven cleaned. A crash
    // skips this path; an ambiguous cleanup deliberately leaves the lock.
    if (!acquiredSharedLock && !acquiredPrivateLock) throw err;
    try {
      if (transaction) {
        removeSharedNotice(transaction);
        if (statsIfPresent(transaction.sharedNoticePath)) {
          throw new StorageError(`shared Markdown notice remained after setup failure`);
        }
        if (statsIfPresent(transaction.transactionPath)) {
          assertPrivateDirectory(transaction.transactionPath);
          fs.rmSync(transaction.transactionPath, { recursive: true, force: true });
        }
        removeSharedLock(transaction);
        removePrivateWriteLock(transaction);
      } else {
        const acquired = acquiredSharedLock ?? acquiredPrivateLock!;
        const current = statsIfPresent(acquired.path);
        if (
          !current ||
          current.isSymbolicLink() ||
          !current.isFile() ||
          current.dev !== acquired.identity.dev ||
          current.ino !== acquired.identity.ino
        ) {
          throw new StorageError(`refuse replaced Markdown lock ${acquired.path}`);
        }
        fs.rmSync(acquired.path, { force: true });
        if (acquiredPrivateLock) activePrivateWriteLocks.delete(acquiredPrivateLock.lockId);
      }
    } catch (cleanupError) {
      if (acquiredPrivateLock) activePrivateWriteLocks.delete(acquiredPrivateLock.lockId);
      throw new StorageError(
        `prepare Markdown transaction and clean trusted artifacts ${resolvedBasePath}`,
        new AggregateError([err, cleanupError], "transaction setup and cleanup failed"),
      );
    }
    throw err;
  }
}

export function commitMarkdownTransaction(transaction: MarkdownTransaction): void {
  // Removing the private marker is the commit point. Cleanup after that point is
  // best-effort, but the write lock is retained unless every commit artifact was
  // verified and removed so another writer cannot start from ambiguous state.
  try {
    assertPrivateFile(transaction.markerPath);
    fs.rmSync(transaction.markerPath, { force: true });
    try {
      assertSharedNotice(transaction);
      assertSharedLock(transaction);
      assertPrivateWriteLock(transaction);
      assertPrivateDirectory(transaction.transactionPath);
      fs.rmSync(transaction.transactionPath, { recursive: true, force: true });
      removeSharedNotice(transaction);
      if (statsIfPresent(transaction.sharedNoticePath)) {
        throw new StorageError(`shared Markdown notice remained after commit`);
      }
      removeSharedLock(transaction);
      removePrivateWriteLock(transaction);
    } catch (err) {
      logger.warn("Committed Markdown transaction left cleanup artifacts", {
        basePath: transaction.marker.basePath,
        transactionPath: transaction.transactionPath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  } finally {
    if (transaction.privateLockId) activePrivateWriteLocks.delete(transaction.privateLockId);
  }
}

export function rollbackMarkdownTransaction(
  transaction: MarkdownTransaction,
  privateFiles: boolean,
): void {
  try {
    assertExactTransactionContents(transaction);
    if (transaction.marker.hadBasePath) {
      rollbackExistingVault(transaction, privateFiles);
      return;
    }

    // This state belongs to the currently running operation, so a newly created
    // path is transaction output rather than an unauthenticated startup artifact.
    const liveStats = assertLiveDirectory(transaction.marker.basePath, privateFiles);
    if (liveStats) {
      assertTrustedPathSync(transaction.marker.basePath, { requireTrustedParents: privateFiles });
      fs.rmSync(transaction.marker.basePath, { recursive: true, force: true });
    }
    assertSharedNotice(transaction);
    assertSharedLock(transaction);
    assertPrivateWriteLock(transaction);
    assertPrivateDirectory(transaction.transactionPath);
    fs.rmSync(transaction.transactionPath, { recursive: true, force: true });
    removeSharedNotice(transaction);
    if (statsIfPresent(transaction.sharedNoticePath)) {
      throw new StorageError(`shared Markdown notice remained after rollback`);
    }
    removeSharedLock(transaction);
    removePrivateWriteLock(transaction);
  } finally {
    if (transaction.privateLockId) activePrivateWriteLocks.delete(transaction.privateLockId);
  }
}
