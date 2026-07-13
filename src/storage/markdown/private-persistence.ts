import fs from "node:fs";
import path from "node:path";
import {
  PRIVATE_DIRECTORY_MODE,
  PRIVATE_FILE_MODE,
  ensurePrivateDirectorySync,
  repairPrivatePathsSync,
  writePrivateFileSync,
} from "../../utils/private-fs.js";
import { journalMarkdownPath } from "./recovery.js";
import type { MarkdownIndexes } from "./types.js";

const ROOT_METADATA_FILES = [
  "_tags.yaml",
  "_settings.yaml",
  "_templates.yaml",
  "_sections.yaml",
  "_daily_stats.yaml",
  "_task_relations.yaml",
  "_ai_memories.json",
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

export function ensureMarkdownDirectory(idx: MarkdownIndexes, directoryPath: string): void {
  for (const candidate of directoryChain(idx.basePath, directoryPath)) {
    const stats = lstatIfPresent(candidate);
    if (!stats) {
      journalParentDirectory(idx, candidate);
      journalMarkdownPath(idx.transaction, candidate);
    } else if (idx.privateFiles && (stats.mode & 0o7777) !== PRIVATE_DIRECTORY_MODE) {
      journalMarkdownPath(idx.transaction, candidate);
    }
  }
  ensurePrivateDirectorySync(directoryPath, { enforceMode: idx.privateFiles });
}

export function writeMarkdownFile(idx: MarkdownIndexes, filePath: string, content: string): void {
  ensureMarkdownDirectory(idx, path.dirname(filePath));
  journalParentDirectory(idx, filePath);
  journalMarkdownPath(idx.transaction, filePath);
  writePrivateFileSync(filePath, content, {
    encoding: "utf-8",
    enforceMode: idx.privateFiles,
    beforeTemporaryPath: (artifactPath) => journalMarkdownPath(idx.transaction, artifactPath),
  });
}

export function deleteMarkdownFile(idx: MarkdownIndexes, filePath: string): boolean {
  if (!lstatIfPresent(filePath)) return false;
  journalParentDirectory(idx, filePath);
  journalMarkdownPath(idx.transaction, filePath);
  fs.unlinkSync(filePath);
  return true;
}

export function deleteMarkdownDirectory(idx: MarkdownIndexes, directoryPath: string): boolean {
  if (!lstatIfPresent(directoryPath)) return false;
  journalParentDirectory(idx, directoryPath);
  journalMarkdownPath(idx.transaction, directoryPath);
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

/**
 * Validate every recognized existing path before repairing any mode. A later
 * failure restores modes already changed by the batch helper, so startup cannot
 * partially lock collaborators out of a vault.
 */
export function prepareMarkdownStorage(idx: MarkdownIndexes): void {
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

  if (idx.privateFiles && idx.transaction) {
    for (const spec of specs) {
      const stats = lstatIfPresent(spec.path);
      const expectedMode = spec.type === "directory" ? PRIVATE_DIRECTORY_MODE : PRIVATE_FILE_MODE;
      if (stats && (stats.mode & 0o7777) !== expectedMode) {
        journalMarkdownPath(idx.transaction, spec.path);
      }
    }
  }

  repairPrivatePathsSync(specs, {
    enforceMode: idx.privateFiles,
    operation: () => {
      ensureMarkdownDirectory(idx, idx.basePath);
      for (const directoryPath of [inboxPath, projectsPath, pluginsPath, chatPath]) {
        ensureMarkdownDirectory(idx, directoryPath);
      }
    },
  });
}
