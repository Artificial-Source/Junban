import fs from "node:fs";
import path from "node:path";
import {
  ensurePrivateDirectorySync,
  repairPrivateFileSync,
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

export function ensureMarkdownDirectory(idx: MarkdownIndexes, directoryPath: string): void {
  ensurePrivateDirectorySync(directoryPath, { enforceMode: idx.privateFiles });
}

export function writeMarkdownFile(idx: MarkdownIndexes, filePath: string, content: string): void {
  writePrivateFileSync(filePath, content, {
    encoding: "utf-8",
    enforceMode: idx.privateFiles,
  });
}

function repairKnownFiles(
  idx: MarkdownIndexes,
  directoryPath: string,
  accepts: (name: string) => boolean,
): void {
  if (!fs.existsSync(directoryPath)) return;
  ensureMarkdownDirectory(idx, directoryPath);
  for (const entry of fs.readdirSync(directoryPath, { withFileTypes: true })) {
    if (!accepts(entry.name)) continue;
    repairPrivateFileSync(path.join(directoryPath, entry.name), {
      enforceMode: idx.privateFiles,
    });
  }
}

/** Repair only paths whose names and locations are owned by the Markdown backend. */
export function prepareMarkdownStorage(idx: MarkdownIndexes): void {
  ensureMarkdownDirectory(idx, idx.basePath);

  for (const fileName of ROOT_METADATA_FILES) {
    repairPrivateFileSync(path.join(idx.basePath, fileName), {
      allowMissing: true,
      enforceMode: idx.privateFiles,
    });
  }

  const inboxPath = path.join(idx.basePath, "inbox");
  const projectsPath = path.join(idx.basePath, "projects");
  const pluginsPath = path.join(idx.basePath, "_plugins");
  const chatPath = path.join(idx.basePath, "_chat");
  for (const directoryPath of [inboxPath, projectsPath, pluginsPath, chatPath]) {
    ensureMarkdownDirectory(idx, directoryPath);
  }

  repairKnownFiles(idx, inboxPath, (name) => name.endsWith(".md"));
  repairKnownFiles(idx, pluginsPath, (name) => name.endsWith(".yaml"));
  repairKnownFiles(idx, chatPath, (name) => name.endsWith(".yaml"));

  const taskMetaPath = path.join(idx.basePath, "_task_meta");
  repairKnownFiles(idx, taskMetaPath, (name) => name.endsWith(".yaml"));

  for (const entry of fs.readdirSync(projectsPath, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const projectPath = path.join(projectsPath, entry.name);
    repairKnownFiles(idx, projectPath, (name) => name === "_project.yaml" || name.endsWith(".md"));
  }
}
