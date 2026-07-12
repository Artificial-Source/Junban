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
  writePrivateFileSync,
} from "../../utils/private-fs.js";

const logger = createLogger("storage-md");
const TRANSACTION_PREFIX = "transaction-";
const TRANSACTION_ID_PATTERN = /^[a-f0-9]{64}$/;
const MARKER_FILE = "marker.json";
const BACKUP_DIRECTORY = "backup";
const RECOVERY_VERSION = 1;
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

export type MarkdownTransaction = {
  marker: TransactionMarker;
  transactionPath: string;
  markerPath: string;
  backupPath: string;
  restorePath: string;
  failedPath: string;
  sharedNoticePath: string;
  originalRootMode?: number;
  originalRootUid?: number;
  originalRootGid?: number;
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

function assertEffectiveUserOwner(targetPath: string, stats: fs.Stats): void {
  if (!IS_POSIX || typeof process.geteuid !== "function") return;
  if (stats.uid !== process.geteuid()) {
    throw new StorageError(
      `refuse Markdown recovery path not owned by the effective user: ${targetPath}`,
    );
  }
}

function assertPrivateDirectory(targetPath: string, stats?: fs.Stats): fs.Stats {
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
  try {
    fs.mkdirSync(targetPath, { recursive, mode: PRIVATE_DIRECTORY_MODE });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  }
  assertPrivateDirectory(targetPath);
}

function assertLiveDirectory(basePath: string, privateFiles: boolean): fs.Stats | undefined {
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

function assertStorageParent(basePath: string): void {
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

function localArtifactPaths(
  basePath: string,
  promotionId: string,
  transactionId: string,
): {
  restorePath: string;
  failedPath: string;
  sharedNoticePath: string;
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
  };
}

function transactionFromMarker(
  transactionPath: string,
  marker: TransactionMarker,
  rootMetadata: Pick<
    MarkdownTransaction,
    "originalRootMode" | "originalRootUid" | "originalRootGid"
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
    ...rootMetadata,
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

function assertTrustedLocalArtifact(targetPath: string): fs.Stats | undefined {
  const stats = statsIfPresent(targetPath);
  if (!stats) return undefined;
  return assertPrivateDirectory(targetPath, stats);
}

function removeTrustedLocalArtifact(targetPath: string): void {
  if (!assertTrustedLocalArtifact(targetPath)) return;
  fs.rmSync(targetPath, { recursive: true, force: true });
}

function copyBackupToRestore(transaction: MarkdownTransaction): void {
  removeTrustedLocalArtifact(transaction.restorePath);
  fs.cpSync(transaction.backupPath, transaction.restorePath, {
    recursive: true,
    force: false,
    errorOnExist: true,
    dereference: false,
    verbatimSymlinks: true,
  });
  if (IS_POSIX) fs.chmodSync(transaction.restorePath, PRIVATE_DIRECTORY_MODE);
  assertPrivateDirectory(transaction.restorePath);
}

function applySharedRootMetadata(transaction: MarkdownTransaction, restoreStats: fs.Stats): void {
  if (!IS_POSIX) return;
  const { originalRootMode, originalRootUid, originalRootGid } = transaction;
  if (
    originalRootMode === undefined ||
    originalRootUid === undefined ||
    originalRootGid === undefined
  ) {
    throw new StorageError(
      `shared Markdown rollback lacks original root metadata ${transaction.marker.basePath}`,
    );
  }

  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(
      transaction.restorePath,
      fs.constants.O_RDONLY | DIRECTORY_ONLY | NO_FOLLOW,
    );
    const opened = fs.fstatSync(descriptor);
    if (
      !opened.isDirectory() ||
      opened.dev !== restoreStats.dev ||
      opened.ino !== restoreStats.ino
    ) {
      throw new StorageError(
        `Markdown shared restore changed while opening ${transaction.restorePath}`,
      );
    }
    assertEffectiveUserOwner(transaction.restorePath, opened);
    if (opened.uid !== originalRootUid || opened.gid !== originalRootGid) {
      fs.fchownSync(descriptor, originalRootUid, originalRootGid);
    }
    fs.fchmodSync(descriptor, originalRootMode);
    const repaired = fs.fstatSync(descriptor);
    if (
      repaired.uid !== originalRootUid ||
      repaired.gid !== originalRootGid ||
      (repaired.mode & 0o7777) !== originalRootMode
    ) {
      throw new StorageError(
        `could not preserve shared Markdown root metadata ${transaction.marker.basePath}`,
      );
    }
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function promoteRestore(transaction: MarkdownTransaction, privateFiles: boolean): void {
  const { basePath } = transaction.marker;
  assertStorageParent(basePath);
  const restoreStats = assertTrustedLocalArtifact(transaction.restorePath);
  if (!restoreStats) {
    throw new StorageError(`missing Markdown restore path ${transaction.restorePath}`);
  }

  const failedStats = assertTrustedLocalArtifact(transaction.failedPath);
  const liveStats = assertLiveDirectory(basePath, privateFiles);
  if (!privateFiles) applySharedRootMetadata(transaction, restoreStats);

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
      fs.renameSync(basePath, transaction.failedPath);
      movedLive = true;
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
          fs.renameSync(basePath, blockedPath);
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

function removeFailedVaultArtifact(targetPath: string, privateFiles: boolean): void {
  const stats = statsIfPresent(targetPath);
  if (!stats) return;
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new StorageError(`refuse non-directory Markdown failed-recovery path ${targetPath}`);
  }
  if (privateFiles) assertPrivateDirectory(targetPath, stats);
  fs.rmSync(targetPath, { recursive: true, force: true });
}

function completeRollback(transaction: MarkdownTransaction, privateFiles: boolean): void {
  removeFailedVaultArtifact(transaction.failedPath, privateFiles);
  removeTrustedLocalArtifact(transaction.restorePath);
  // In shared mode the cross-account notice must outlive private transaction
  // state. Removing it first could let another account write while this account
  // still has an authoritative rollback marker.
  fs.rmSync(transaction.transactionPath, { recursive: true, force: true });
  fs.rmSync(transaction.sharedNoticePath, { force: true });
}

function rollbackExistingVault(transaction: MarkdownTransaction, privateFiles: boolean): void {
  assertPrivateDirectory(transaction.backupPath);
  copyBackupToRestore(transaction);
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
  assertStorageParent(resolvedBasePath);
  assertLiveDirectory(resolvedBasePath, false);

  if (!privateFiles) {
    const notices = sharedRecoveryNotices(resolvedBasePath);
    if (notices.length > 0) {
      throw new StorageError(
        `shared Markdown recovery notice requires manual reconciliation; live data was left untouched: ${notices.join(
          ", ",
        )}`,
      );
    }
  }

  const rootPath = recoveryRootPath();
  const rootStats = statsIfPresent(rootPath);
  if (!rootStats) return;
  assertPrivateDirectory(rootPath, rootStats);

  const vaultPath = vaultRecoveryPath(resolvedBasePath);
  const vaultStats = statsIfPresent(vaultPath);
  if (!vaultStats) return;
  assertPrivateDirectory(vaultPath, vaultStats);

  const marked: MarkdownTransaction[] = [];
  const unmarked: string[] = [];
  for (const entry of transactionEntries(vaultPath)) {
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
    fs.rmSync(transactionPath, { recursive: true, force: true });
  }
  if (marked.length === 0) return;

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
    fs.rmSync(transaction.transactionPath, { recursive: true, force: true });
    return;
  }

  rollbackExistingVault(transaction, true);
}

function randomId(): string {
  return randomBytes(32).toString("hex");
}

function createTransactionDirectory(vaultPath: string): { transactionId: string; path: string } {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const transactionId = randomId();
    const transactionPath = path.join(vaultPath, `${TRANSACTION_PREFIX}${transactionId}`);
    try {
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
  assertStorageParent(resolvedBasePath);
  const liveStats = assertLiveDirectory(resolvedBasePath, false);
  const hadBasePath = Boolean(liveStats);
  let rootMetadata: Pick<
    MarkdownTransaction,
    "originalRootMode" | "originalRootUid" | "originalRootGid"
  > = {};
  if (!privateFiles && IS_POSIX && liveStats) {
    let descriptor: number | undefined;
    try {
      descriptor = fs.openSync(
        resolvedBasePath,
        fs.constants.O_RDONLY | DIRECTORY_ONLY | NO_FOLLOW,
      );
      const opened = fs.fstatSync(descriptor);
      if (!opened.isDirectory() || opened.dev !== liveStats.dev || opened.ino !== liveStats.ino) {
        throw new StorageError(`shared Markdown root changed while opening ${resolvedBasePath}`);
      }
      assertEffectiveUserOwner(resolvedBasePath, opened);
      rootMetadata = {
        originalRootMode: opened.mode & 0o7777,
        originalRootUid: opened.uid,
        originalRootGid: opened.gid,
      };
    } finally {
      if (descriptor !== undefined) fs.closeSync(descriptor);
    }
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
  const transaction = transactionFromMarker(allocated.path, marker, rootMetadata);

  try {
    if (hadBasePath) {
      fs.cpSync(resolvedBasePath, transaction.backupPath, {
        recursive: true,
        force: false,
        errorOnExist: true,
        dereference: false,
        verbatimSymlinks: true,
      });
      if (IS_POSIX) fs.chmodSync(transaction.backupPath, PRIVATE_DIRECTORY_MODE);
      assertPrivateDirectory(transaction.backupPath);
    }
    writePrivateFileSync(transaction.markerPath, JSON.stringify(marker), {
      encoding: "utf-8",
    });
    if (!privateFiles) {
      writePrivateFileSync(
        transaction.sharedNoticePath,
        JSON.stringify({
          version: RECOVERY_VERSION,
          transactionId: marker.transactionId,
          basePath: marker.basePath,
          backupPath: transaction.backupPath,
        }),
        { encoding: "utf-8", enforceMode: false },
      );
    }
    assertExactTransactionContents(transaction);
    return transaction;
  } catch (err) {
    fs.rmSync(transaction.sharedNoticePath, { force: true });
    fs.rmSync(transaction.transactionPath, { recursive: true, force: true });
    throw err;
  }
}

export function commitMarkdownTransaction(transaction: MarkdownTransaction): void {
  // Removing the private marker is the commit point. Cleanup after that point is
  // best-effort; startup can safely discard an unmarked private backup.
  fs.rmSync(transaction.markerPath, { force: true });
  try {
    fs.rmSync(transaction.sharedNoticePath, { force: true });
    fs.rmSync(transaction.transactionPath, { recursive: true, force: true });
  } catch (err) {
    logger.warn("Committed Markdown transaction left cleanup artifacts", {
      basePath: transaction.marker.basePath,
      transactionPath: transaction.transactionPath,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export function rollbackMarkdownTransaction(
  transaction: MarkdownTransaction,
  privateFiles: boolean,
): void {
  assertExactTransactionContents(transaction);
  if (transaction.marker.hadBasePath) {
    rollbackExistingVault(transaction, privateFiles);
    return;
  }

  // This state belongs to the currently running operation, so a newly created
  // path is transaction output rather than an unauthenticated startup artifact.
  const liveStats = assertLiveDirectory(transaction.marker.basePath, privateFiles);
  if (liveStats) fs.rmSync(transaction.marker.basePath, { recursive: true, force: true });
  fs.rmSync(transaction.sharedNoticePath, { force: true });
  fs.rmSync(transaction.transactionPath, { recursive: true, force: true });
}
