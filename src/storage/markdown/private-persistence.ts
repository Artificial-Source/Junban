import fs from "node:fs";
import path from "node:path";
import {
  ensurePrivateDirectorySync,
  repairPrivatePathsSync,
  writePrivateFileSync,
} from "../../utils/private-fs.js";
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

export function ensureMarkdownDirectory(idx: MarkdownIndexes, directoryPath: string): void {
  ensurePrivateDirectorySync(directoryPath, { enforceMode: idx.privateFiles });
}

export function writeMarkdownFile(idx: MarkdownIndexes, filePath: string, content: string): void {
  writePrivateFileSync(filePath, content, {
    encoding: "utf-8",
    enforceMode: idx.privateFiles,
  });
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
