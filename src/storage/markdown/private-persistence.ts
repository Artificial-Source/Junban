import fs from "node:fs";
import path from "node:path";
import {
  PRIVATE_DIRECTORY_MODE,
  PRIVATE_FILE_MODE,
  ensurePrivateDirectorySync,
  repairPrivatePathsSync,
  writePrivateFileSync,
} from "../../utils/private-fs.js";
import {
  releaseMarkdownRecognizedPath,
  reserveMarkdownRecognizedPath,
  reserveMarkdownRecognizedPathReplacement,
} from "./capacity-transaction.js";
import {
  assertMarkdownTransactionVaultPath,
  ensureMarkdownTransactionVaultRoot,
  journalMarkdownPath,
  markMarkdownPathMutated,
} from "./recovery.js";
import type { MarkdownIndexes } from "./types.js";

const IS_POSIX = process.platform !== "win32";
const NO_FOLLOW = IS_POSIX ? (fs.constants.O_NOFOLLOW ?? 0) : 0;
const DIRECTORY_ONLY = IS_POSIX ? (fs.constants.O_DIRECTORY ?? 0) : 0;

const ROOT_METADATA_FILES = [
  "_tags.yaml",
  "_settings.yaml",
  "_templates.yaml",
  "_sections.yaml",
  "_daily_stats.yaml",
  "_task_relations.yaml",
  "_ai_memories.json",
  "_operation_receipts.json",
  "_reminders.yaml",
  "_reminder_lease.yaml",
] as const;

type PrivatePathSpec = {
  path: string;
  type: "file" | "directory";
  allowMissing?: boolean;
};

function lstatIfPresent(targetPath: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function directoryChain(basePath: string, directoryPath: string): string[] {
  const resolvedBase = path.resolve(basePath);
  const resolvedDirectory = path.resolve(directoryPath);
  const relative = path.relative(resolvedBase, resolvedDirectory);
  if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`)) {
    throw new Error(`Markdown directory is outside the vault: ${resolvedDirectory}`);
  }
  const chain = [resolvedBase];
  let current = resolvedBase;
  for (const component of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    chain.push(current);
  }
  return chain;
}

function journalParentDirectory(idx: MarkdownIndexes, targetPath: string): void {
  const parentPath = path.dirname(path.resolve(targetPath));
  const relative = path.relative(path.resolve(idx.basePath), parentPath);
  if (
    relative === "" ||
    (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`))
  ) {
    journalMarkdownPath(idx.transaction, parentPath);
  }
}

/** Validate and durably journal a path before a later multi-path mutation starts. */
export function preflightMarkdownPath(idx: MarkdownIndexes, targetPath: string): void {
  journalParentDirectory(idx, targetPath);
  journalMarkdownPath(idx.transaction, targetPath);
}

/** Reserve a one-for-one recognized file move before creating its destination. */
export function reserveMarkdownFileReplacement(
  idx: MarkdownIndexes,
  sourcePath: string,
  destinationPath: string,
): void {
  reserveMarkdownRecognizedPathReplacement(idx.transaction, sourcePath, destinationPath);
}

/** Preserve shared-vault ownership/group/mode across a canonical path migration. */
export function preserveSharedMarkdownMetadata(
  idx: MarkdownIndexes,
  sourcePath: string,
  destinationPath: string,
  preserveTimestamps: boolean,
): void {
  if (idx.privateFiles || !IS_POSIX) return;
  const source = fs.lstatSync(sourcePath);
  const destination = fs.lstatSync(destinationPath);
  const sourceDirectory = source.isDirectory() && !source.isSymbolicLink();
  const sourceFile = source.isFile() && !source.isSymbolicLink();
  const typeMatches =
    (sourceDirectory && destination.isDirectory() && !destination.isSymbolicLink()) ||
    (sourceFile && destination.isFile() && !destination.isSymbolicLink());
  if (!typeMatches) throw new Error(`cannot preserve Markdown metadata for ${destinationPath}`);

  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(
      destinationPath,
      fs.constants.O_RDONLY | (sourceDirectory ? DIRECTORY_ONLY : 0) | NO_FOLLOW,
    );
    const opened = fs.fstatSync(descriptor);
    if (opened.dev !== destination.dev || opened.ino !== destination.ino) {
      throw new Error(`Markdown destination changed while preserving metadata: ${destinationPath}`);
    }
    if (opened.uid !== source.uid || opened.gid !== source.gid) {
      fs.fchownSync(descriptor, source.uid, source.gid);
    }
    fs.fchmodSync(descriptor, source.mode & 0o7777);
    if (preserveTimestamps) fs.futimesSync(descriptor, source.atime, source.mtime);
    fs.fsyncSync(descriptor);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

export function ensureMarkdownDirectory(idx: MarkdownIndexes, directoryPath: string): void {
  if (idx.transaction) assertMarkdownTransactionVaultPath(idx.transaction);
  for (const candidate of directoryChain(idx.basePath, directoryPath)) {
    const stats = lstatIfPresent(candidate);
    if (!stats) {
      if (candidate === path.resolve(idx.basePath) && idx.transaction) {
        // Root creation itself contains no user data. Create it atomically only
        // after the canonical lock, then journal every child/data mutation in
        // the usual write-ahead order. A crash in this tiny boundary may leave
        // an empty owned root, which restart validates instead of deleting.
        markMarkdownPathMutated(idx.transaction, candidate);
        ensureMarkdownTransactionVaultRoot(idx.transaction, idx.privateFiles);
        idx.vaultPath = idx.transaction.vaultPath;
        continue;
      }
      journalParentDirectory(idx, candidate);
      journalMarkdownPath(idx.transaction, candidate);
      markMarkdownPathMutated(idx.transaction, candidate);
    } else if (
      idx.privateFiles &&
      !idx.transaction?.preparingInitialLoad &&
      (stats.mode & 0o7777) !== PRIVATE_DIRECTORY_MODE
    ) {
      journalMarkdownPath(idx.transaction, candidate);
      markMarkdownPathMutated(idx.transaction, candidate);
    }
  }
  if (idx.transaction) assertMarkdownTransactionVaultPath(idx.transaction);
  ensurePrivateDirectorySync(directoryPath, { enforceMode: idx.privateFiles });
}

export function writeMarkdownFile(idx: MarkdownIndexes, filePath: string, content: string): void {
  reserveMarkdownRecognizedPath(idx.transaction, filePath);
  ensureMarkdownDirectory(idx, path.dirname(filePath));
  journalParentDirectory(idx, filePath);
  journalMarkdownPath(idx.transaction, filePath);
  markMarkdownPathMutated(idx.transaction, filePath);
  if (idx.transaction) assertMarkdownTransactionVaultPath(idx.transaction);
  writePrivateFileSync(filePath, content, {
    encoding: "utf-8",
    enforceMode: idx.privateFiles,
    beforeTemporaryPath: (artifactPath) => {
      journalMarkdownPath(idx.transaction, artifactPath);
      markMarkdownPathMutated(idx.transaction, artifactPath);
    },
  });
}

export function deleteMarkdownFile(idx: MarkdownIndexes, filePath: string): boolean {
  if (!lstatIfPresent(filePath)) return false;
  journalParentDirectory(idx, filePath);
  journalMarkdownPath(idx.transaction, filePath);
  markMarkdownPathMutated(idx.transaction, filePath);
  if (idx.transaction) assertMarkdownTransactionVaultPath(idx.transaction);
  fs.unlinkSync(filePath);
  releaseMarkdownRecognizedPath(idx.transaction, filePath);
  return true;
}

export function deleteMarkdownDirectory(idx: MarkdownIndexes, directoryPath: string): boolean {
  if (!lstatIfPresent(directoryPath)) return false;
  journalParentDirectory(idx, directoryPath);
  journalMarkdownPath(idx.transaction, directoryPath);
  markMarkdownPathMutated(idx.transaction, directoryPath);
  if (idx.transaction) assertMarkdownTransactionVaultPath(idx.transaction);
  fs.rmdirSync(directoryPath);
  return true;
}

function collectKnownFiles(
  specs: PrivatePathSpec[],
  directoryPath: string,
  accepts: (name: string) => boolean,
): void {
  const stats = lstatIfPresent(directoryPath);
  specs.push({ path: directoryPath, type: "directory", allowMissing: true });
  if (!stats?.isDirectory() || stats.isSymbolicLink()) return;

  for (const entry of fs.readdirSync(directoryPath, { withFileTypes: true })) {
    if (!accepts(entry.name)) continue;
    specs.push({ path: path.join(directoryPath, entry.name), type: "file" });
  }
}

/** Enumerate every recognized path subject to private/read-only validation. */
function collectMarkdownStoragePathSpecs(idx: MarkdownIndexes): {
  specs: PrivatePathSpec[];
  requiredDirectories: string[];
} {
  const specs: PrivatePathSpec[] = [{ path: idx.basePath, type: "directory", allowMissing: true }];

  for (const fileName of ROOT_METADATA_FILES) {
    specs.push({
      path: path.join(idx.basePath, fileName),
      type: "file",
      allowMissing: true,
    });
  }

  const inboxPath = path.join(idx.basePath, "inbox");
  const projectsPath = path.join(idx.basePath, "projects");
  const pluginsPath = path.join(idx.basePath, "_plugins");
  const chatPath = path.join(idx.basePath, "_chat");
  collectKnownFiles(specs, inboxPath, (name) => name.endsWith(".md"));
  collectKnownFiles(specs, pluginsPath, (name) => name.endsWith(".yaml"));
  collectKnownFiles(specs, chatPath, (name) => name.endsWith(".yaml"));

  const taskMetaPath = path.join(idx.basePath, "_task_meta");
  collectKnownFiles(specs, taskMetaPath, (name) => name.endsWith(".yaml"));

  specs.push({ path: projectsPath, type: "directory", allowMissing: true });
  const projectsStats = lstatIfPresent(projectsPath);
  if (projectsStats?.isDirectory() && !projectsStats.isSymbolicLink()) {
    for (const entry of fs.readdirSync(projectsPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const projectPath = path.join(projectsPath, entry.name);
      collectKnownFiles(
        specs,
        projectPath,
        (name) => name === "_project.yaml" || name.endsWith(".md"),
      );
    }
  }

  return {
    specs,
    requiredDirectories: [idx.basePath, inboxPath, projectsPath, pluginsPath, chatPath],
  };
}

/** Validate recognized source paths without creating files or changing permissions. */
export function validateMarkdownStorageReadOnly(idx: MarkdownIndexes): void {
  const { specs } = collectMarkdownStoragePathSpecs(idx);
  repairPrivatePathsSync(specs, { enforceMode: false });
}

/**
 * Validate every recognized existing path before repairing any mode. A later
 * failure restores modes already changed by the batch helper, so startup cannot
 * partially lock collaborators out of a vault.
 */
export function prepareMarkdownStorage(idx: MarkdownIndexes): void {
  // Root creation is a canonical lock-bound operation, not part of the later
  // batch mode repair. Keeping it outside that wrapper also preserves the
  // actionable create-directory error from the filesystem boundary.
  if (idx.transaction && !idx.transaction.vaultPath.rootIdentity) {
    ensureMarkdownDirectory(idx, idx.basePath);
  }
  const { specs, requiredDirectories } = collectMarkdownStoragePathSpecs(idx);

  if (idx.privateFiles && idx.transaction && !idx.transaction.preparingInitialLoad) {
    for (const spec of specs) {
      const stats = lstatIfPresent(spec.path);
      const expectedMode = spec.type === "directory" ? PRIVATE_DIRECTORY_MODE : PRIVATE_FILE_MODE;
      if (stats && (stats.mode & 0o7777) !== expectedMode) {
        journalMarkdownPath(idx.transaction, spec.path);
        markMarkdownPathMutated(idx.transaction, spec.path);
      }
    }
  }

  repairPrivatePathsSync(specs, {
    enforceMode: idx.privateFiles,
    operation: () => {
      for (const directoryPath of requiredDirectories) {
        ensureMarkdownDirectory(idx, directoryPath);
      }
    },
  });
}
