import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StorageError } from "../../core/errors.js";
import { recordDiagnostic } from "../../utils/diagnostics.js";
import { fileFsyncOpenFlags } from "../../utils/fsync-policy.js";
import { createLogger } from "../../utils/logger.js";
import {
  PRIVATE_DIRECTORY_MODE,
  PRIVATE_FILE_MODE,
  assertTrustedPathSync,
  ensurePrivateDirectorySync,
  writePrivateFileSync,
} from "../../utils/private-fs.js";
import {
  markdownVaultIdentityPath,
  refreshMarkdownVaultPath,
  validateMarkdownVaultPath,
  type MarkdownPathIdentity,
  type MarkdownVaultPath,
} from "./vault-path.js";

const logger = createLogger("storage-md");
const TRANSACTION_PREFIX = "transaction-";
const TRANSACTION_ID_PATTERN = /^[a-f0-9]{64}$/;
const MARKER_FILE = "marker.json";
const BACKUP_DIRECTORY = "backup";
const JOURNAL_DIRECTORY = "entries";
const LEGACY_RECOVERY_VERSION = 1;
const RECOVERY_VERSION = 2;
const PRIVATE_WRITE_LOCK_FILE = "write.lock";
const JOURNAL_RECORD_PATTERN = /^(\d{8})\.json$/;
const JOURNAL_BLOB_PATTERN = /^(\d{8})\.bin$/;
const JOURNAL_READY_PATTERN = /^(\d{8})\.ready$/;
const JOURNAL_READY_TEMP_PATTERN = /^\.(\d{8})\.ready\.junban-tmp-[a-f0-9]{64}$/;
const IS_POSIX = process.platform !== "win32";
const NO_FOLLOW = IS_POSIX ? (fs.constants.O_NOFOLLOW ?? 0) : 0;
const DIRECTORY_ONLY = IS_POSIX ? (fs.constants.O_DIRECTORY ?? 0) : 0;

type RecoveryVersion = typeof LEGACY_RECOVERY_VERSION | typeof RECOVERY_VERSION;

type TransactionMarker = {
  version: RecoveryVersion;
  transactionId: string;
  promotionId: string;
  basePath: string;
  hadBasePath: boolean;
};

type PathIdentity = MarkdownPathIdentity;

type PrivateWriteLockMarker = {
  version: RecoveryVersion;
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

type JournalEntry = {
  version: typeof RECOVERY_VERSION;
  sequence: number;
  relativePath: string;
  originalType: "missing" | "directory" | "file" | "symlink";
  mode?: number;
  uid?: number;
  gid?: number;
  atimeMs?: number;
  mtimeMs?: number;
  size?: number;
  sha256?: string;
  linkTarget?: string;
};

export type MarkdownTransactionMetrics = {
  entries: number;
  payloadBytes: number;
  stateBytes: number;
};

/** Lock-scoped logical recognized paths used to enforce the vault ceiling before writes. */
export type MarkdownTransactionCapacity = {
  ceiling: number;
  caseInsensitivePaths: boolean;
  recognizedPaths: Set<string>;
};

export type MarkdownTransaction = {
  marker: TransactionMarker;
  vaultPath: MarkdownVaultPath;
  transactionPath: string;
  markerPath: string;
  backupPath: string;
  journalPath: string;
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
  journaledPaths: Set<string>;
  mutatedVaultPaths: Set<string>;
  mutatedVaultParents: Set<string>;
  mutatedStorageParents: Set<string>;
  journalEntries: number;
  journalPayloadBytes: number;
  /** Installed only after the locked authoritative recognized-file refresh. */
  capacity?: MarkdownTransactionCapacity;
  /** Initial mode repair is already rollback-safe through retained descriptors. */
  preparingInitialLoad?: boolean;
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

function recoveryPathForIdentity(identityPath: string): string {
  const vaultId = createHash("sha256").update(identityPath).digest("hex");
  return path.join(recoveryRootPath(), vaultId);
}

function vaultRecoveryPath(vaultPath: MarkdownVaultPath): string {
  return recoveryPathForIdentity(vaultPath.identityPath);
}

function migrateLegacyVaultRecoveryPath(vaultPath: MarkdownVaultPath): string {
  const canonicalPath = vaultRecoveryPath(vaultPath);
  const legacyPath = recoveryPathForIdentity(path.resolve(vaultPath.legacyIdentityPath));
  if (legacyPath === canonicalPath) return canonicalPath;

  const legacyStats = statsIfPresent(legacyPath);
  if (!legacyStats) return canonicalPath;
  assertPrivateDirectory(legacyPath, legacyStats);
  const legacyEntries = fs.readdirSync(legacyPath);
  if (legacyEntries.length === 0) {
    removeDirectoryTreeDurably(legacyPath);
    return canonicalPath;
  }

  const canonicalStats = statsIfPresent(canonicalPath);
  if (canonicalStats) {
    assertPrivateDirectory(canonicalPath, canonicalStats);
    if (fs.readdirSync(canonicalPath).length > 0) {
      throw new StorageError(
        `refuse ambiguous canonical and pre-canonical Markdown recovery state for ${vaultPath.basePath}`,
      );
    }
    removeDirectoryTreeDurably(canonicalPath);
  }

  assertTrustedPathSync(canonicalPath);
  fs.renameSync(legacyPath, canonicalPath);
  assertPrivateDirectory(canonicalPath);
  syncDirectory(path.dirname(canonicalPath));
  return canonicalPath;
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
    syncDirectory(path.dirname(targetPath));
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
  syncDirectory(path.dirname(transaction.sharedNoticePath));
}

function sharedLockPath(vaultPath: MarkdownVaultPath): string {
  const lockName = vaultPath.caseInsensitive
    ? path.basename(vaultPath.identityPath)
    : path.basename(vaultPath.basePath);
  return path.join(path.dirname(vaultPath.basePath), `.${lockName}.junban-shared-transaction.lock`);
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
  syncDirectory(path.dirname(transaction.sharedLockPath));
}

function acquireSharedLock(vaultPath: MarkdownVaultPath): {
  path: string;
  identity: PathIdentity;
} {
  const { basePath } = vaultPath;
  const lockPath = sharedLockPath(vaultPath);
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

function privateWriteLockPath(vaultPath: MarkdownVaultPath): string {
  return path.join(vaultRecoveryPath(vaultPath), PRIVATE_WRITE_LOCK_FILE);
}

function acquirePrivateWriteLock(vaultPath: MarkdownVaultPath): {
  path: string;
  identity: PathIdentity;
  lockId: string;
} {
  const { basePath } = vaultPath;
  const lockPath = privateWriteLockPath(vaultPath);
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

function parsePrivateWriteLock(vaultPath: MarkdownVaultPath): {
  marker: PrivateWriteLockMarker;
  path: string;
  identity: PathIdentity;
} {
  const lockPath = privateWriteLockPath(vaultPath);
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
    (value.version !== LEGACY_RECOVERY_VERSION && value.version !== RECOVERY_VERSION) ||
    typeof value.lockId !== "string" ||
    !TRANSACTION_ID_PATTERN.test(value.lockId) ||
    typeof value.basePath !== "string" ||
    markdownVaultIdentityPath(value.basePath, vaultPath.caseInsensitive) !==
      vaultPath.identityPath ||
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
      removeFileDurably(transaction.privateLockPath!);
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
  const missingBeforeCreate: string[] = [];
  let candidate = path.resolve(targetPath);
  while (!statsIfPresent(candidate)) {
    missingBeforeCreate.push(candidate);
    const parent = path.dirname(candidate);
    if (parent === candidate) break;
    candidate = parent;
  }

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
  if (missingBeforeCreate.length > 0) {
    // Persist every recursive mkdir namespace edge, not only the leaf.
    for (const createdPath of missingBeforeCreate) syncDirectory(createdPath);
    for (const createdPath of missingBeforeCreate) syncDirectory(path.dirname(createdPath));
  }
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
  vaultPath: MarkdownVaultPath,
  promotionId: string,
  transactionId: string,
): {
  restorePath: string;
  failedPath: string;
  sharedNoticePath: string;
  sharedLockPath: string;
} {
  const parent = path.dirname(vaultPath.basePath);
  const baseName = path.basename(vaultPath.basePath);
  return {
    restorePath: path.join(parent, `.${baseName}.junban-restore-${promotionId}`),
    failedPath: path.join(parent, `.${baseName}.junban-failed-${promotionId}`),
    sharedNoticePath: path.join(
      parent,
      `.${baseName}.junban-shared-recovery-${transactionId}.json`,
    ),
    sharedLockPath: sharedLockPath(vaultPath),
  };
}

function transactionFromMarker(
  transactionPath: string,
  marker: TransactionMarker,
  vaultPath: MarkdownVaultPath,
  runtimeMetadata: Pick<
    MarkdownTransaction,
    "originalRootMode" | "originalRootUid" | "originalRootGid" | "sharedMetadata"
  > = {},
): MarkdownTransaction {
  const localPaths = localArtifactPaths(vaultPath, marker.promotionId, marker.transactionId);
  return {
    marker,
    vaultPath,
    transactionPath,
    markerPath: path.join(transactionPath, MARKER_FILE),
    backupPath: path.join(transactionPath, BACKUP_DIRECTORY),
    journalPath: path.join(transactionPath, JOURNAL_DIRECTORY),
    journaledPaths: new Set(),
    mutatedVaultPaths: new Set(),
    mutatedVaultParents: new Set(),
    mutatedStorageParents: new Set(),
    journalEntries: 0,
    journalPayloadBytes: 0,
    ...localPaths,
    ...runtimeMetadata,
  };
}

function parseMarker(
  transactionPath: string,
  expectedVaultPath: MarkdownVaultPath,
): TransactionMarker {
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
    (value.version !== LEGACY_RECOVERY_VERSION && value.version !== RECOVERY_VERSION) ||
    typeof value.transactionId !== "string" ||
    !TRANSACTION_ID_PATTERN.test(value.transactionId) ||
    typeof value.promotionId !== "string" ||
    !TRANSACTION_ID_PATTERN.test(value.promotionId) ||
    typeof value.basePath !== "string" ||
    markdownVaultIdentityPath(value.basePath, expectedVaultPath.caseInsensitive) !==
      expectedVaultPath.identityPath ||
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
  const expected =
    transaction.marker.version === LEGACY_RECOVERY_VERSION
      ? transaction.marker.hadBasePath
        ? [BACKUP_DIRECTORY, MARKER_FILE]
        : [MARKER_FILE]
      : [JOURNAL_DIRECTORY, MARKER_FILE];
  const actual = fs.readdirSync(transaction.transactionPath).sort();
  if (actual.join("\0") !== expected.sort().join("\0")) {
    throw new StorageError(
      `refuse unexpected Markdown recovery transaction contents ${transaction.transactionPath}`,
    );
  }
  if (transaction.marker.version === LEGACY_RECOVERY_VERSION && transaction.marker.hadBasePath) {
    assertPrivateDirectory(transaction.backupPath);
  }
  if (transaction.marker.version === RECOVERY_VERSION) {
    assertPrivateDirectory(transaction.journalPath);
  }
}

function syncDirectory(directoryPath: string): void {
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(directoryPath, fs.constants.O_RDONLY | DIRECTORY_ONLY | NO_FOLLOW);
    try {
      fs.fsyncSync(descriptor);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EINVAL" && code !== "ENOTSUP" && code !== "ENOSYS" && code !== "EBADF") {
        throw error;
      }
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (
      process.platform !== "win32" ||
      (code !== "EPERM" && code !== "EACCES" && code !== "EISDIR" && code !== "ENOTSUP")
    ) {
      throw error;
    }
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function removeDirectoryTreeDurably(targetPath: string): void {
  fs.rmSync(targetPath, { recursive: true, force: true });
  syncDirectory(path.dirname(targetPath));
}

function removeFileDurably(targetPath: string): void {
  fs.rmSync(targetPath, { force: true });
  syncDirectory(path.dirname(targetPath));
}

function syncRegularFile(targetPath: string): void {
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(targetPath, fileFsyncOpenFlags());
    const opened = fs.fstatSync(descriptor);
    if (!opened.isFile()) throw new StorageError(`refuse to sync non-file ${targetPath}`);
    fs.fsyncSync(descriptor);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

/** Fail before pathname mutation when the selected physical vault changed. */
export function assertMarkdownTransactionVaultPath(transaction: MarkdownTransaction): void {
  transaction.vaultPath = validateMarkdownVaultPath(transaction.vaultPath);
}

/**
 * Create a selected absent root only while its canonical lock is held. mkdir's
 * existence result is checked so a child that appears in the validation-to-
 * creation gap is never adopted as transaction-owned.
 */
export function ensureMarkdownTransactionVaultRoot(
  transaction: MarkdownTransaction,
  privateFiles: boolean,
): void {
  if (transaction.vaultPath.rootIdentity) {
    assertMarkdownTransactionVaultPath(transaction);
    return;
  }
  validateMarkdownVaultPath(transaction.vaultPath);
  let created: string | undefined;
  try {
    created = fs.mkdirSync(transaction.vaultPath.basePath, {
      recursive: true,
      mode: privateFiles ? PRIVATE_DIRECTORY_MODE : 0o777,
    });
  } catch (error) {
    throw new StorageError(
      `create directory for canonical Markdown vault ${transaction.vaultPath.basePath}`,
      error instanceof Error ? error : undefined,
    );
  }
  if (created === undefined) {
    throw new StorageError(
      `formerly absent Markdown vault appeared during locked creation: ${transaction.vaultPath.basePath}`,
    );
  }
  const refreshed = refreshMarkdownVaultPath(transaction.vaultPath);
  if (!refreshed.rootIdentity) {
    throw new StorageError(
      `Markdown vault root was not created as a real path: ${transaction.vaultPath.basePath}`,
    );
  }
  transaction.vaultPath = refreshed;
  syncDirectory(transaction.vaultPath.basePath);
  syncDirectory(path.dirname(transaction.vaultPath.basePath));
}

/** Record the live object and containing directory whose namespace was mutated. */
export function markMarkdownPathMutated(
  transaction: MarkdownTransaction | undefined,
  targetPath: string,
): void {
  if (!transaction) return;
  const relativePath = journalRelativePath(transaction.marker.basePath, targetPath);
  transaction.mutatedVaultPaths.add(relativePath);
  const parentPath = path.dirname(path.resolve(targetPath));
  try {
    transaction.mutatedVaultParents.add(
      journalRelativePath(transaction.marker.basePath, parentPath),
    );
  } catch (error) {
    if (relativePath !== ".") throw error;
    transaction.mutatedStorageParents.add(parentPath);
  }
}

function syncMutatedVaultState(transaction: MarkdownTransaction): void {
  const basePath = transaction.marker.basePath;
  for (const relativePath of transaction.mutatedVaultPaths) {
    const targetPath = journalTargetPath(basePath, relativePath);
    const stats = statsIfPresent(targetPath);
    if (!stats || stats.isSymbolicLink()) continue;
    if (stats.isFile()) syncRegularFile(targetPath);
    else if (stats.isDirectory()) syncDirectory(targetPath);
    else throw new StorageError(`refuse unsupported mutated Markdown path ${targetPath}`);
  }
  const parents = [...transaction.mutatedVaultParents]
    .map((relativePath) => journalTargetPath(basePath, relativePath))
    .sort((left, right) => right.split(path.sep).length - left.split(path.sep).length);
  for (const parentPath of [...parents, ...transaction.mutatedStorageParents]) {
    const stats = statsIfPresent(parentPath);
    if (stats?.isDirectory() && !stats.isSymbolicLink()) syncDirectory(parentPath);
  }
}

function writeExclusiveBytes(targetPath: string, content: Buffer): void {
  assertTrustedPathSync(targetPath);
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(
      targetPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NO_FOLLOW,
      PRIVATE_FILE_MODE,
    );
    const opened = fs.fstatSync(descriptor);
    if (!opened.isFile()) throw new StorageError(`refuse non-file journal payload ${targetPath}`);
    if (IS_POSIX) fs.fchmodSync(descriptor, PRIVATE_FILE_MODE);
    fs.writeFileSync(descriptor, content);
    fs.fsyncSync(descriptor);
    const current = fs.lstatSync(targetPath);
    if (
      !current.isFile() ||
      current.isSymbolicLink() ||
      current.dev !== opened.dev ||
      current.ino !== opened.ino
    ) {
      throw new StorageError(`journal payload changed while creating ${targetPath}`);
    }
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function journalRelativePath(basePath: string, targetPath: string): string {
  const resolvedBasePath = path.resolve(basePath);
  const resolvedTargetPath = path.resolve(targetPath);
  const relative = path.relative(resolvedBasePath, resolvedTargetPath);
  if (relative === "") return ".";
  if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`)) {
    throw new StorageError(`refuse to journal path outside Markdown vault ${resolvedTargetPath}`);
  }
  return relative.split(path.sep).join("/");
}

function journalTargetPath(basePath: string, relativePath: string): string {
  if (relativePath === ".") return path.resolve(basePath);
  if (
    !relativePath ||
    relativePath.includes("\\") ||
    relativePath.startsWith("/") ||
    relativePath
      .split("/")
      .some((component) => !component || component === "." || component === "..")
  ) {
    throw new StorageError(`refuse invalid Markdown journal path ${relativePath}`);
  }
  const targetPath = path.resolve(basePath, ...relativePath.split("/"));
  if (journalRelativePath(basePath, targetPath) !== relativePath) {
    throw new StorageError(`refuse mismatched Markdown journal path ${relativePath}`);
  }
  return targetPath;
}

function assertRestorableOwnership(targetPath: string, stats: fs.Stats): void {
  if (!IS_POSIX || typeof process.geteuid !== "function" || process.geteuid() === 0) return;
  const effectiveUid = process.geteuid();
  const effectiveGid = typeof process.getegid === "function" ? process.getegid() : undefined;
  const allowedGroups = new Set([
    ...(typeof process.getgroups === "function" ? process.getgroups() : []),
    ...(effectiveGid === undefined ? [] : [effectiveGid]),
  ]);
  if (stats.uid !== effectiveUid) {
    throw new StorageError(
      `Markdown transaction cannot preserve ownership not held by the effective user for ${targetPath}`,
    );
  }
  if (!allowedGroups.has(stats.gid)) {
    throw new StorageError(
      `Markdown transaction cannot preserve group ${stats.gid} for ${targetPath}`,
    );
  }
}

function readStableFile(targetPath: string, pathStats: fs.Stats): Buffer {
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(targetPath, fs.constants.O_RDONLY | NO_FOLLOW);
    const opened = fs.fstatSync(descriptor);
    if (
      !opened.isFile() ||
      opened.dev !== pathStats.dev ||
      opened.ino !== pathStats.ino ||
      opened.size !== pathStats.size
    ) {
      throw new StorageError(`Markdown journal source changed while opening ${targetPath}`);
    }
    const content = fs.readFileSync(descriptor);
    const after = fs.fstatSync(descriptor);
    const current = fs.lstatSync(targetPath);
    if (
      after.dev !== opened.dev ||
      after.ino !== opened.ino ||
      after.size !== opened.size ||
      after.mtimeMs !== opened.mtimeMs ||
      after.ctimeMs !== opened.ctimeMs ||
      current.isSymbolicLink() ||
      !current.isFile() ||
      current.dev !== opened.dev ||
      current.ino !== opened.ino
    ) {
      throw new StorageError(`Markdown journal source changed while reading ${targetPath}`);
    }
    return content;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

/**
 * Durably records one vault path before its first mutation in the active outer
 * transaction. A ready file is published only after the optional payload and
 * record are synced; mutations may start only after that ready file and the
 * journal directory are durable.
 */
export function journalMarkdownPath(
  transaction: MarkdownTransaction | undefined,
  targetPath: string,
): void {
  if (!transaction) return;
  if (transaction.marker.version !== RECOVERY_VERSION) {
    throw new StorageError(`cannot append to legacy Markdown recovery transaction`);
  }
  const relativePath = journalRelativePath(transaction.marker.basePath, targetPath);
  if (transaction.journaledPaths.has(relativePath)) return;

  assertPrivateDirectory(transaction.transactionPath);
  assertPrivateDirectory(transaction.journalPath);
  assertTrustedPathSync(path.resolve(targetPath), {
    requireTrustedParents: transaction.privateLockId !== undefined,
  });

  const sequence = transaction.journalEntries;
  const stem = String(sequence).padStart(8, "0");
  const recordPath = path.join(transaction.journalPath, `${stem}.json`);
  const blobPath = path.join(transaction.journalPath, `${stem}.bin`);
  const readyPath = path.join(transaction.journalPath, `${stem}.ready`);
  const stats = statsIfPresent(path.resolve(targetPath));
  let entry: JournalEntry;
  let payload: Buffer | undefined;

  if (!stats) {
    entry = { version: RECOVERY_VERSION, sequence, relativePath, originalType: "missing" };
  } else {
    assertRestorableOwnership(targetPath, stats);
    const metadata = {
      mode: stats.mode & 0o7777,
      uid: stats.uid,
      gid: stats.gid,
      atimeMs: stats.atimeMs,
      mtimeMs: stats.mtimeMs,
    };
    if (stats.isSymbolicLink()) {
      entry = {
        version: RECOVERY_VERSION,
        sequence,
        relativePath,
        originalType: "symlink",
        ...metadata,
        linkTarget: fs.readlinkSync(targetPath),
      };
    } else if (stats.isDirectory()) {
      entry = {
        version: RECOVERY_VERSION,
        sequence,
        relativePath,
        originalType: "directory",
        ...metadata,
      };
    } else if (stats.isFile()) {
      payload = readStableFile(targetPath, stats);
      entry = {
        version: RECOVERY_VERSION,
        sequence,
        relativePath,
        originalType: "file",
        ...metadata,
        size: payload.byteLength,
        sha256: createHash("sha256").update(payload).digest("hex"),
      };
    } else {
      throw new StorageError(`refuse unsupported Markdown journal object ${targetPath}`);
    }
  }

  if (stats) {
    const current = fs.lstatSync(targetPath);
    if (
      current.dev !== stats.dev ||
      current.ino !== stats.ino ||
      current.mode !== stats.mode ||
      (stats.isSymbolicLink() && fs.readlinkSync(targetPath) !== entry.linkTarget)
    ) {
      throw new StorageError(`Markdown journal source changed while capturing ${targetPath}`);
    }
  }

  if (payload) writeExclusiveBytes(blobPath, payload);
  const record = Buffer.from(JSON.stringify(entry), "utf-8");
  writeExclusiveBytes(recordPath, record);
  const ready = JSON.stringify({
    version: RECOVERY_VERSION,
    sequence,
    recordSha256: createHash("sha256").update(record).digest("hex"),
  });
  writePrivateFileSync(readyPath, ready, { encoding: "utf-8" });
  syncDirectory(transaction.journalPath);

  transaction.journaledPaths.add(relativePath);
  transaction.journalEntries += 1;
  transaction.journalPayloadBytes += payload?.byteLength ?? 0;
}

function exactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).sort().join("\0") === [...keys].sort().join("\0");
}

function parseJournalEntry(transaction: MarkdownTransaction, sequence: number): JournalEntry {
  const stem = String(sequence).padStart(8, "0");
  const recordPath = path.join(transaction.journalPath, `${stem}.json`);
  const readyPath = path.join(transaction.journalPath, `${stem}.ready`);
  assertPrivateFile(recordPath);
  assertPrivateFile(readyPath);
  const record = fs.readFileSync(recordPath);
  let readyValue: unknown;
  let entryValue: unknown;
  try {
    readyValue = JSON.parse(fs.readFileSync(readyPath, "utf-8"));
    entryValue = JSON.parse(record.toString("utf-8"));
  } catch (error) {
    throw new StorageError(
      `read Markdown journal entry ${stem}`,
      error instanceof Error ? error : undefined,
    );
  }
  if (!readyValue || typeof readyValue !== "object" || Array.isArray(readyValue)) {
    throw new StorageError(`refuse invalid Markdown journal readiness record ${readyPath}`);
  }
  const ready = readyValue as Record<string, unknown>;
  if (
    !exactKeys(ready, ["recordSha256", "sequence", "version"]) ||
    ready.version !== RECOVERY_VERSION ||
    ready.sequence !== sequence ||
    ready.recordSha256 !== createHash("sha256").update(record).digest("hex")
  ) {
    throw new StorageError(`refuse invalid Markdown journal readiness values ${readyPath}`);
  }
  if (!entryValue || typeof entryValue !== "object" || Array.isArray(entryValue)) {
    throw new StorageError(`refuse invalid Markdown journal record ${recordPath}`);
  }
  const value = entryValue as Record<string, unknown>;
  const originalType = value.originalType;
  const common = ["originalType", "relativePath", "sequence", "version"];
  const metadata = ["atimeMs", "gid", "mode", "mtimeMs", "uid"];
  const expected =
    originalType === "missing"
      ? common
      : originalType === "file"
        ? [...common, ...metadata, "sha256", "size"]
        : originalType === "symlink"
          ? [...common, ...metadata, "linkTarget"]
          : originalType === "directory"
            ? [...common, ...metadata]
            : [];
  if (
    expected.length === 0 ||
    !exactKeys(value, expected) ||
    value.version !== RECOVERY_VERSION ||
    value.sequence !== sequence ||
    typeof value.relativePath !== "string"
  ) {
    throw new StorageError(`refuse invalid Markdown journal values ${recordPath}`);
  }
  journalTargetPath(transaction.marker.basePath, value.relativePath);
  if (originalType !== "missing") {
    for (const key of metadata) {
      if (typeof value[key] !== "number" || !Number.isFinite(value[key])) {
        throw new StorageError(`refuse invalid Markdown journal metadata ${recordPath}`);
      }
    }
  }
  if (
    (originalType === "file" &&
      (typeof value.size !== "number" ||
        !Number.isSafeInteger(value.size) ||
        value.size < 0 ||
        typeof value.sha256 !== "string" ||
        !TRANSACTION_ID_PATTERN.test(value.sha256))) ||
    (originalType === "symlink" && typeof value.linkTarget !== "string")
  ) {
    throw new StorageError(`refuse invalid Markdown journal payload metadata ${recordPath}`);
  }
  return value as JournalEntry;
}

function readyJournalSequences(transaction: MarkdownTransaction): number[] {
  const entries = fs.readdirSync(transaction.journalPath).sort();
  const readySequences = entries
    .map((entry) => JOURNAL_READY_PATTERN.exec(entry))
    .filter((match): match is RegExpExecArray => Boolean(match))
    .map((match) => Number(match[1]));
  const readySet = new Set(readySequences);
  for (let sequence = 0; sequence < readySequences.length; sequence += 1) {
    if (!readySet.has(sequence)) {
      throw new StorageError(`refuse non-contiguous Markdown journal entries`);
    }
  }
  const maximumReady = readySequences.at(-1) ?? -1;
  for (const entry of entries) {
    const match =
      JOURNAL_RECORD_PATTERN.exec(entry) ??
      JOURNAL_BLOB_PATTERN.exec(entry) ??
      JOURNAL_READY_PATTERN.exec(entry) ??
      JOURNAL_READY_TEMP_PATTERN.exec(entry);
    if (!match) throw new StorageError(`refuse unexpected Markdown journal state ${entry}`);
    const sequence = Number(match[1]);
    // A crash before the ready publication can leave only the next record/blob.
    if (sequence > maximumReady + 1) {
      throw new StorageError(`refuse ambiguous Markdown journal sequence ${entry}`);
    }
  }
  return readySequences;
}

function removeJournalTarget(targetPath: string, privateFiles: boolean): void {
  assertTrustedPathSync(targetPath, { requireTrustedParents: privateFiles });
  const stats = statsIfPresent(targetPath);
  if (!stats) return;
  if (stats.isDirectory() && !stats.isSymbolicLink()) {
    fs.rmdirSync(targetPath);
  } else {
    fs.unlinkSync(targetPath);
  }
}

function applyJournalMetadata(targetPath: string, entry: JournalEntry): void {
  if (entry.originalType === "missing") return;
  const stats = fs.lstatSync(targetPath);
  if (!IS_POSIX) {
    if (entry.originalType === "symlink" && fs.readlinkSync(targetPath) !== entry.linkTarget) {
      throw new StorageError(`could not preserve Markdown journal symlink ${targetPath}`);
    }
    return;
  }
  if (entry.originalType === "symlink") {
    if (stats.uid !== entry.uid || stats.gid !== entry.gid) {
      fs.lchownSync(targetPath, entry.uid!, entry.gid!);
    }
    fs.lutimesSync(targetPath, entry.atimeMs! / 1000, entry.mtimeMs! / 1000);
    const restored = fs.lstatSync(targetPath);
    if (
      !restored.isSymbolicLink() ||
      restored.uid !== entry.uid ||
      restored.gid !== entry.gid ||
      (restored.mode & 0o7777) !== entry.mode ||
      fs.readlinkSync(targetPath) !== entry.linkTarget
    ) {
      throw new StorageError(`could not preserve Markdown journal metadata ${targetPath}`);
    }
    return;
  }
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(
      targetPath,
      fs.constants.O_RDONLY | (entry.originalType === "directory" ? DIRECTORY_ONLY : 0) | NO_FOLLOW,
    );
    if (stats.uid !== entry.uid || stats.gid !== entry.gid) {
      fs.fchownSync(descriptor, entry.uid!, entry.gid!);
    }
    fs.fchmodSync(descriptor, entry.mode!);
    fs.futimesSync(descriptor, entry.atimeMs! / 1000, entry.mtimeMs! / 1000);
    fs.fsyncSync(descriptor);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }

  const restored = fs.lstatSync(targetPath);
  const typeMatches =
    (entry.originalType === "directory" && restored.isDirectory() && !restored.isSymbolicLink()) ||
    (entry.originalType === "file" && restored.isFile() && !restored.isSymbolicLink());
  if (
    !typeMatches ||
    restored.uid !== entry.uid ||
    restored.gid !== entry.gid ||
    (restored.mode & 0o7777) !== entry.mode
  ) {
    throw new StorageError(`could not preserve Markdown journal metadata ${targetPath}`);
  }
}

function restoreJournalFile(
  transaction: MarkdownTransaction,
  entry: JournalEntry,
  targetPath: string,
  payload: Buffer,
  privateFiles: boolean,
): void {
  const restorePath = path.join(
    path.dirname(targetPath),
    `.${path.basename(targetPath)}.junban-recovery-${transaction.marker.transactionId}-${String(
      entry.sequence,
    ).padStart(8, "0")}`,
  );
  assertTrustedPathSync(restorePath, { requireTrustedParents: privateFiles });
  const staleRestore = statsIfPresent(restorePath);
  if (staleRestore) {
    if (staleRestore.isDirectory() && !staleRestore.isSymbolicLink()) {
      throw new StorageError(`refuse directory at Markdown journal restore path ${restorePath}`);
    }
    fs.unlinkSync(restorePath);
  }

  let descriptor: number | undefined;
  let opened: fs.Stats | undefined;
  try {
    descriptor = fs.openSync(
      restorePath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NO_FOLLOW,
      PRIVATE_FILE_MODE,
    );
    opened = fs.fstatSync(descriptor);
    if (!opened.isFile()) {
      throw new StorageError(`refuse non-file Markdown journal restore ${restorePath}`);
    }
    fs.writeFileSync(descriptor, payload);
    if (IS_POSIX) {
      if (opened.uid !== entry.uid || opened.gid !== entry.gid) {
        fs.fchownSync(descriptor, entry.uid!, entry.gid!);
      }
      fs.fchmodSync(descriptor, entry.mode!);
      fs.futimesSync(descriptor, entry.atimeMs! / 1000, entry.mtimeMs! / 1000);
    }
    fs.fsyncSync(descriptor);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
  const prepared = fs.lstatSync(restorePath);
  if (
    !opened ||
    prepared.isSymbolicLink() ||
    !prepared.isFile() ||
    prepared.dev !== opened.dev ||
    prepared.ino !== opened.ino
  ) {
    throw new StorageError(`Markdown journal restore changed before publication ${restorePath}`);
  }
  fs.renameSync(restorePath, targetPath);
  syncDirectory(path.dirname(targetPath));
  applyJournalMetadata(targetPath, entry);
  syncRegularFile(targetPath);
}

function replayJournal(transaction: MarkdownTransaction, privateFiles: boolean): void {
  assertExactTransactionContents(transaction);
  const sequences = readyJournalSequences(transaction);
  const entries = sequences.map((sequence) => parseJournalEntry(transaction, sequence));
  const payloads = new Map<number, Buffer>();
  // Validate every original-byte payload before changing any live vault path.
  // Corrupt authenticated state must fail closed with live data untouched.
  for (const entry of entries) {
    if (entry.originalType !== "file") continue;
    const blobPath = path.join(
      transaction.journalPath,
      `${String(entry.sequence).padStart(8, "0")}.bin`,
    );
    assertPrivateFile(blobPath);
    const payload = fs.readFileSync(blobPath);
    if (
      payload.byteLength !== entry.size ||
      createHash("sha256").update(payload).digest("hex") !== entry.sha256
    ) {
      throw new StorageError(`refuse corrupted Markdown journal payload ${blobPath}`);
    }
    payloads.set(entry.sequence, payload);
  }

  // Directory records can precede their child-file records in the journal.
  // Recreate those parents shallow-first before reverse replay restores files.
  for (const entry of entries
    .filter((candidate) => candidate.originalType === "directory")
    .sort(
      (left, right) => left.relativePath.split("/").length - right.relativePath.split("/").length,
    )) {
    const targetPath = journalTargetPath(transaction.marker.basePath, entry.relativePath);
    const current = statsIfPresent(targetPath);
    if (current && (!current.isDirectory() || current.isSymbolicLink())) {
      removeJournalTarget(targetPath, privateFiles);
    }
    if (!statsIfPresent(targetPath)) fs.mkdirSync(targetPath, { mode: entry.mode });
    markMarkdownPathMutated(transaction, targetPath);
  }

  const deferredDirectories: Array<{ targetPath: string; entry: JournalEntry }> = [];
  for (const entry of [...entries].reverse()) {
    const targetPath = journalTargetPath(transaction.marker.basePath, entry.relativePath);
    markMarkdownPathMutated(transaction, targetPath);
    if (entry.originalType === "missing") {
      removeJournalTarget(targetPath, privateFiles);
      continue;
    }

    if (entry.originalType === "directory") {
      const current = statsIfPresent(targetPath);
      if (current && (!current.isDirectory() || current.isSymbolicLink())) {
        removeJournalTarget(targetPath, privateFiles);
      }
      if (!statsIfPresent(targetPath)) fs.mkdirSync(targetPath, { mode: entry.mode });
      deferredDirectories.push({ targetPath, entry });
      continue;
    }

    removeJournalTarget(targetPath, privateFiles);
    if (entry.originalType === "symlink") {
      fs.symlinkSync(entry.linkTarget!, targetPath);
      applyJournalMetadata(targetPath, entry);
      continue;
    }

    restoreJournalFile(transaction, entry, targetPath, payloads.get(entry.sequence)!, privateFiles);
  }

  deferredDirectories
    .sort(
      (left, right) =>
        right.targetPath.split(path.sep).length - left.targetPath.split(path.sep).length,
    )
    .forEach(({ targetPath, entry }) => applyJournalMetadata(targetPath, entry));
  syncMutatedVaultState(transaction);
}

export function getMarkdownTransactionMetrics(
  transaction: MarkdownTransaction,
): MarkdownTransactionMetrics {
  let stateBytes = 0;
  const visit = (directoryPath: string): void => {
    for (const entry of fs.readdirSync(directoryPath, { withFileTypes: true })) {
      const entryPath = path.join(directoryPath, entry.name);
      if (entry.isDirectory()) visit(entryPath);
      else if (entry.isFile()) stateBytes += fs.statSync(entryPath).size;
    }
  };
  visit(transaction.transactionPath);
  return {
    entries: transaction.journalEntries,
    payloadBytes: transaction.journalPayloadBytes,
    stateBytes,
  };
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
  removeDirectoryTreeDurably(targetPath);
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
  removeDirectoryTreeDurably(targetPath);
}

function completeRollback(transaction: MarkdownTransaction, privateFiles: boolean): void {
  removeFailedVaultArtifact(transaction.failedPath, privateFiles, transaction.failedIdentity);
  removeTrustedLocalArtifact(transaction.restorePath, privateFiles);
  // Shared stop signals outlive private transaction authority. The fixed lock
  // is released last, and only after rollback and artifact cleanup are verified.
  assertSharedNotice(transaction);
  assertSharedLock(transaction);
  assertPrivateDirectory(transaction.transactionPath);
  removeDirectoryTreeDurably(transaction.transactionPath);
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

function sharedRecoveryNotices(vaultPath: MarkdownVaultPath): string[] {
  const { basePath } = vaultPath;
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
  if (
    entries.length !== 1 ||
    (entries[0] !== BACKUP_DIRECTORY && entries[0] !== JOURNAL_DIRECTORY)
  ) {
    return false;
  }
  assertPrivateDirectory(path.join(transactionPath, entries[0]));
  return true;
}

function markdownMigrationRecoveryRefusal(basePath: string, states: string[]): StorageError {
  return new StorageError(
    `refuse read-only Markdown migration while recovery, transaction, or write-lock state is unresolved for ${basePath}: ${states.join(
      ", ",
    )}. Close active writers, then open the vault normally (or run normal Markdown storage initialization) to complete authenticated recovery first. Shared-vault stop signals require their documented manual reconciliation. The migration source was not modified`,
  );
}

/**
 * Non-mutating migration gate. It deliberately does not parse journal payloads,
 * reclaim stale locks, migrate legacy state paths, create recovery directories,
 * or replay/clean transactions. Any state that normal initialization might act
 * on is a stop signal, so migration cannot observe bytes normal recovery would
 * later roll back.
 */
export function assertMarkdownMigrationRecoveryClear(
  selectedVaultPath: MarkdownVaultPath,
): MarkdownVaultPath {
  const vaultPath = validateMarkdownVaultPath(selectedVaultPath, { allowCreatedRoot: true });
  const states: string[] = [];
  try {
    const parentPath = path.dirname(vaultPath.basePath);
    const parentStats = statsIfPresent(parentPath);
    if (parentStats?.isDirectory() && !parentStats.isSymbolicLink()) {
      const baseName = path.basename(vaultPath.basePath);
      const sharedLock = sharedLockPath(vaultPath);
      if (statsIfPresent(sharedLock)) states.push(sharedLock);
      states.push(...sharedRecoveryNotices(vaultPath));
      const escapedBaseName = baseName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const localArtifactPattern = new RegExp(
        `^\\.${escapedBaseName}\\.junban-(?:restore|failed)-[a-f0-9]{64}(?:\\.blocked-[a-f0-9]{64})?$`,
      );
      for (const entry of fs.readdirSync(parentPath)) {
        if (localArtifactPattern.test(entry)) states.push(path.join(parentPath, entry));
      }
    }

    const rootPath = recoveryRootPath();
    assertTrustedPathSync(rootPath);
    const rootStats = statsIfPresent(rootPath);
    if (rootStats) {
      assertPrivateDirectory(rootPath, rootStats);
      const canonicalPath = vaultRecoveryPath(vaultPath);
      const legacyPath = recoveryPathForIdentity(path.resolve(vaultPath.legacyIdentityPath));
      for (const recoveryPath of new Set([canonicalPath, legacyPath])) {
        const recoveryStats = statsIfPresent(recoveryPath);
        if (!recoveryStats) continue;
        assertPrivateDirectory(recoveryPath, recoveryStats);
        for (const entry of fs.readdirSync(recoveryPath)) {
          states.push(path.join(recoveryPath, entry));
        }
      }
    }
  } catch (error) {
    states.push(
      `poisoned or ambiguous recovery state (${error instanceof Error ? error.message : String(error)})`,
    );
  }

  if (states.length > 0) {
    throw markdownMigrationRecoveryRefusal(vaultPath.basePath, [...new Set(states)].sort());
  }
  return vaultPath;
}

/**
 * Recover only provenance-bound transaction state from the effective user's
 * private application state. Predictable legacy sibling artifacts are never
 * scanned, promoted, or deleted.
 */
export function recoverMarkdownTransactions(
  selectedVaultPath: MarkdownVaultPath,
  privateFiles: boolean,
): MarkdownVaultPath {
  let canonicalVaultPath = validateMarkdownVaultPath(selectedVaultPath, {
    allowCreatedRoot: true,
  });
  const resolvedBasePath = canonicalVaultPath.basePath;
  assertStorageParent(resolvedBasePath, privateFiles);
  // Private startup may still need to repair an owned 0755/0644 vault. The
  // ancestor chain is trusted above; final-mode repair happens as one batch.
  assertLiveDirectory(resolvedBasePath, false);

  if (!privateFiles) {
    const lockPath = sharedLockPath(canonicalVaultPath);
    const notices = sharedRecoveryNotices(canonicalVaultPath);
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
  if (!rootStats) return canonicalVaultPath;
  assertPrivateDirectory(rootPath, rootStats);

  const recoveryPath = migrateLegacyVaultRecoveryPath(canonicalVaultPath);
  const vaultStats = statsIfPresent(recoveryPath);
  if (!vaultStats) return canonicalVaultPath;
  assertPrivateDirectory(recoveryPath, vaultStats);

  let stalePrivateLock:
    { marker: PrivateWriteLockMarker; path: string; identity: PathIdentity } | undefined;
  if (privateFiles && statsIfPresent(privateWriteLockPath(canonicalVaultPath))) {
    stalePrivateLock = parsePrivateWriteLock(canonicalVaultPath);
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
    removeFileDurably(stalePrivateLock.path);
  };

  const marked: MarkdownTransaction[] = [];
  const unmarked: string[] = [];
  for (const entry of transactionEntries(recoveryPath)) {
    if (privateFiles && entry === PRIVATE_WRITE_LOCK_FILE) continue;
    if (!entry.startsWith(TRANSACTION_PREFIX)) {
      throw new StorageError(
        `refuse unexpected Markdown recovery state ${path.join(recoveryPath, entry)}`,
      );
    }
    const transactionId = entry.slice(TRANSACTION_PREFIX.length);
    if (!TRANSACTION_ID_PATTERN.test(transactionId)) {
      throw new StorageError(`refuse invalid Markdown recovery transaction name ${entry}`);
    }
    const transactionPath = path.join(recoveryPath, entry);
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
    const marker = parseMarker(transactionPath, canonicalVaultPath);
    const transaction = transactionFromMarker(transactionPath, marker, canonicalVaultPath);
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
      const recoveryPath =
        transaction.marker.version === RECOVERY_VERSION
          ? transaction.journalPath
          : transaction.backupPath;
      logger.error(message, {
        basePath: resolvedBasePath,
        recoveryPath,
        failedPath: transaction.failedPath,
        restorePath: transaction.restorePath,
      });
      recordDiagnostic(
        "storage",
        message,
        {
          basePath: resolvedBasePath,
          recoveryPath,
          failedPath: transaction.failedPath,
          restorePath: transaction.restorePath,
        },
        "error",
      );
      throw new StorageError(
        `automatic recovery is disabled for shared Markdown vault ${resolvedBasePath}; preserve the live path and reconcile manually from ${recoveryPath}`,
      );
    }
    return canonicalVaultPath;
  }

  for (const transactionPath of unmarked) {
    assertPrivateDirectory(transactionPath);
    removeDirectoryTreeDurably(transactionPath);
  }
  if (marked.length === 0) {
    removeStalePrivateLock();
    return canonicalVaultPath;
  }

  const transaction = marked[0];
  logger.warn("Recovering private Markdown vault from authenticated transaction state", {
    basePath: resolvedBasePath,
    recoveryPath:
      transaction.marker.version === RECOVERY_VERSION
        ? transaction.journalPath
        : transaction.backupPath,
  });
  recordDiagnostic(
    "storage",
    "Recovering private Markdown vault from authenticated transaction state",
    {
      basePath: resolvedBasePath,
      recoveryPath:
        transaction.marker.version === RECOVERY_VERSION
          ? transaction.journalPath
          : transaction.backupPath,
    },
  );

  if (transaction.marker.version === RECOVERY_VERSION) {
    replayJournal(transaction, true);
    assertPrivateDirectory(transaction.transactionPath);
    removeDirectoryTreeDurably(transaction.transactionPath);
    removeStalePrivateLock();
    canonicalVaultPath = refreshMarkdownVaultPath(canonicalVaultPath);
    return canonicalVaultPath;
  }

  if (!transaction.marker.hadBasePath) {
    if (statsIfPresent(resolvedBasePath)) {
      throw new StorageError(
        `refuse to delete live Markdown vault without a provenance-bound backup ${resolvedBasePath}`,
      );
    }
    assertPrivateDirectory(transaction.transactionPath);
    removeDirectoryTreeDurably(transaction.transactionPath);
    removeStalePrivateLock();
    canonicalVaultPath = refreshMarkdownVaultPath(canonicalVaultPath);
    return canonicalVaultPath;
  }

  rollbackExistingVault(transaction, true);
  removeStalePrivateLock();
  canonicalVaultPath = refreshMarkdownVaultPath(canonicalVaultPath);
  return canonicalVaultPath;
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
      syncDirectory(transactionPath);
      syncDirectory(path.dirname(transactionPath));
      return { transactionId, path: transactionPath };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
  throw new StorageError("allocate unguessable Markdown recovery transaction identity");
}

export function beginMarkdownTransaction(
  selectedVaultPath: MarkdownVaultPath,
  privateFiles: boolean,
  options: { allowPrivateRootModeRepair?: boolean } = {},
): MarkdownTransaction {
  let canonicalVaultPath = validateMarkdownVaultPath(selectedVaultPath, {
    allowCreatedRoot: true,
  });
  const resolvedBasePath = canonicalVaultPath.basePath;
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
      const recoveryPath = vaultRecoveryPath(canonicalVaultPath);
      createAndValidatePrivateDirectory(recoveryPath);
      acquiredPrivateLock = acquirePrivateWriteLock(canonicalVaultPath);
    } else {
      acquiredSharedLock = acquireSharedLock(canonicalVaultPath);
    }

    // The fixed lock is based on the canonical identity selected above. Check
    // the physical root/ancestor again after exclusive creation so an absent
    // child cannot be redirected or replaced in the selection-to-lock gap.
    canonicalVaultPath = validateMarkdownVaultPath(canonicalVaultPath);
    const liveStats = assertLiveDirectory(
      resolvedBasePath,
      privateFiles && !options.allowPrivateRootModeRepair,
    );
    const hadBasePath = Boolean(liveStats);
    if (!privateFiles && process.platform === "win32" && liveStats) {
      throw new StorageError(
        `shared Markdown transactions are unavailable on Windows because inherited ACLs cannot be reproduced safely: ${resolvedBasePath}`,
      );
    }

    const rootPath = recoveryRootPath();
    createAndValidatePrivateDirectory(rootPath, true);
    const recoveryPath = vaultRecoveryPath(canonicalVaultPath);
    createAndValidatePrivateDirectory(recoveryPath);

    const allocated = createTransactionDirectory(recoveryPath);
    const marker: TransactionMarker = {
      version: RECOVERY_VERSION,
      transactionId: allocated.transactionId,
      promotionId: randomId(),
      basePath: resolvedBasePath,
      hadBasePath,
    };
    transaction = transactionFromMarker(allocated.path, marker, canonicalVaultPath);
    if (acquiredSharedLock) transaction.sharedLockIdentity = acquiredSharedLock.identity;
    if (acquiredPrivateLock) {
      transaction.privateLockPath = acquiredPrivateLock.path;
      transaction.privateLockIdentity = acquiredPrivateLock.identity;
      transaction.privateLockId = acquiredPrivateLock.lockId;
    }

    createAndValidatePrivateDirectory(transaction.journalPath);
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
          recoveryPath: transaction.journalPath,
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
          removeDirectoryTreeDurably(transaction.transactionPath);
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
        removeFileDurably(acquired.path);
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
    // All payload/inode and namespace changes must reach stable storage while
    // the ready journal still authorizes rollback.
    assertMarkdownTransactionVaultPath(transaction);
    syncMutatedVaultState(transaction);
    assertPrivateFile(transaction.markerPath);
    removeFileDurably(transaction.markerPath);
    try {
      assertSharedNotice(transaction);
      assertSharedLock(transaction);
      assertPrivateWriteLock(transaction);
      assertPrivateDirectory(transaction.transactionPath);
      removeDirectoryTreeDurably(transaction.transactionPath);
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
    if (transaction.marker.version === RECOVERY_VERSION) {
      replayJournal(transaction, privateFiles);
      completeRollback(transaction, privateFiles);
      return;
    }
    if (transaction.marker.hadBasePath) {
      rollbackExistingVault(transaction, privateFiles);
      return;
    }

    // This state belongs to the currently running operation, so a newly created
    // path is transaction output rather than an unauthenticated startup artifact.
    const liveStats = assertLiveDirectory(transaction.marker.basePath, privateFiles);
    if (liveStats) {
      assertTrustedPathSync(transaction.marker.basePath, { requireTrustedParents: privateFiles });
      removeDirectoryTreeDurably(transaction.marker.basePath);
    }
    assertSharedNotice(transaction);
    assertSharedLock(transaction);
    assertPrivateWriteLock(transaction);
    assertPrivateDirectory(transaction.transactionPath);
    removeDirectoryTreeDurably(transaction.transactionPath);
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
