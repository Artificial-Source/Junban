import path from "node:path";
import YAML from "yaml";
import fs from "node:fs";
import { projectDirectoryName } from "../markdown-utils.js";
import { StorageError } from "../../core/errors.js";
import type { ProjectRow, MutationResult, MarkdownIndexes } from "./types.js";
import { OK, NOOP } from "./types.js";
import { deleteSection } from "./metadata-ops.js";
import { updateTask } from "./task-ops.js";
import {
  deleteMarkdownDirectory,
  deleteMarkdownFile,
  ensureMarkdownDirectory,
  preflightMarkdownPath,
  preserveSharedMarkdownMetadata,
  reserveMarkdownFileReplacement,
  writeMarkdownFile,
} from "./private-persistence.js";

export function getCanonicalProjectPath(
  idx: MarkdownIndexes,
  project: Pick<ProjectRow, "id" | "name">,
): string {
  try {
    return path.join(idx.basePath, "projects", projectDirectoryName(project.name, project.id));
  } catch (error) {
    throw new StorageError(
      `derive Markdown path for project "${project.id}"`,
      error instanceof Error ? error : undefined,
    );
  }
}

function assertProjectDestinationUnoccupied(dirPath: string, projectId: string): void {
  let stats: fs.Stats;
  try {
    stats = fs.lstatSync(dirPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new StorageError(
      `Project path for "${projectId}" is occupied by a non-directory: ${dirPath}`,
    );
  }
  const metaPath = path.join(dirPath, "_project.yaml");
  let persistedId = "";
  try {
    const metaStats = fs.lstatSync(metaPath);
    if (metaStats.isSymbolicLink() || !metaStats.isFile()) throw new Error("not a regular file");
    persistedId = String(YAML.parse(fs.readFileSync(metaPath, "utf-8"))?.id ?? "");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new StorageError(
        `verify occupied project path ownership for "${projectId}"`,
        error instanceof Error ? error : undefined,
      );
    }
  }
  if (persistedId !== projectId) {
    throw new StorageError(
      `Project path ownership mismatch: "${projectId}" cannot overwrite ${persistedId ? `persisted project "${persistedId}"` : "an unowned directory"} at ${dirPath}`,
    );
  }
  throw new StorageError(`Project path for "${projectId}" is already occupied at ${dirPath}`);
}

function projectMetadata(project: ProjectRow): Record<string, unknown> {
  return {
    id: project.id,
    name: project.name,
    color: project.color,
    icon: project.icon,
    parentId: project.parentId,
    isFavorite: project.isFavorite,
    viewStyle: project.viewStyle,
    sortOrder: project.sortOrder,
    archived: project.archived,
    createdAt: project.createdAt,
  };
}

export function listProjects(idx: MarkdownIndexes): ProjectRow[] {
  return Array.from(idx.projectIndex.values()).map((e) => e.row);
}

export function getProject(idx: MarkdownIndexes, id: string): ProjectRow[] {
  const entry = idx.projectIndex.get(id);
  return entry ? [entry.row] : [];
}

export function getProjectByName(idx: MarkdownIndexes, name: string): ProjectRow[] {
  for (const entry of idx.projectIndex.values()) {
    if (entry.row.name === name) return [entry.row];
  }
  return [];
}

export function insertProject(idx: MarkdownIndexes, project: ProjectRow): MutationResult {
  if (idx.projectIndex.has(project.id)) {
    throw new StorageError(`Project "${project.id}" already exists`);
  }
  if (getProjectByName(idx, project.name).length > 0) {
    throw new StorageError(`Project name "${project.name}" already exists`);
  }
  if (project.parentId && !idx.projectIndex.has(project.parentId)) {
    throw new StorageError(`Parent project "${project.parentId}" not found`);
  }

  const dirPath = getCanonicalProjectPath(idx, project);
  assertProjectDestinationUnoccupied(dirPath, project.id);

  try {
    ensureMarkdownDirectory(idx, dirPath);
    writeMarkdownFile(
      idx,
      path.join(dirPath, "_project.yaml"),
      YAML.stringify(projectMetadata(project)),
    );
  } catch (err) {
    throw new StorageError(`write project ${dirPath}`, err instanceof Error ? err : undefined);
  }

  idx.projectIndex.set(project.id, { row: project, dirPath });
  return OK;
}

export function updateProject(
  idx: MarkdownIndexes,
  id: string,
  data: Partial<ProjectRow>,
): MutationResult {
  const entry = idx.projectIndex.get(id);
  if (!entry) return NOOP;

  const newRow = { ...entry.row, ...data };
  if (data.name && data.name !== entry.row.name && getProjectByName(idx, data.name).length > 0) {
    throw new StorageError(`Project name "${data.name}" already exists`);
  }
  if (newRow.parentId && !idx.projectIndex.has(newRow.parentId)) {
    throw new StorageError(`Parent project "${newRow.parentId}" not found`);
  }

  const canonicalDirPath = getCanonicalProjectPath(idx, newRow);
  const pathChanged = path.resolve(canonicalDirPath) !== path.resolve(entry.dirPath);
  if (pathChanged) assertProjectDestinationUnoccupied(canonicalDirPath, id);

  try {
    const priorMetaPath = path.join(entry.dirPath, "_project.yaml");
    const canonicalMetaPath = path.join(canonicalDirPath, "_project.yaml");
    if (pathChanged) {
      // Capacity and shared ownership/group failures must be known before
      // publishing a new directory or metadata file.
      reserveMarkdownFileReplacement(idx, priorMetaPath, canonicalMetaPath);
      preflightMarkdownPath(idx, priorMetaPath);
      preflightMarkdownPath(idx, entry.dirPath);
    }
    ensureMarkdownDirectory(idx, canonicalDirPath);
    if (pathChanged) {
      preserveSharedMarkdownMetadata(
        idx,
        entry.dirPath,
        canonicalDirPath,
        Object.keys(data).length === 0,
      );
    }
    writeMarkdownFile(idx, canonicalMetaPath, YAML.stringify(projectMetadata(newRow)));
    if (pathChanged) {
      preserveSharedMarkdownMetadata(
        idx,
        priorMetaPath,
        canonicalMetaPath,
        Object.keys(data).length === 0,
      );
    }
    idx.projectIndex.set(id, { row: newRow, dirPath: canonicalDirPath });

    if (pathChanged) {
      // Recompute every owned task path under the new project directory before
      // retiring legacy metadata. Unknown attachments remain in the old folder.
      for (const [taskId, taskEntry] of idx.taskIndex) {
        if (taskEntry.row.projectId === id) updateTask(idx, taskId, {});
      }
      deleteMarkdownFile(idx, priorMetaPath);
      try {
        deleteMarkdownDirectory(idx, entry.dirPath);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOTEMPTY" && code !== "EEXIST") throw error;
      }
    }
  } catch (err) {
    throw new StorageError(
      `write project ${canonicalDirPath}`,
      err instanceof Error ? err : undefined,
    );
  }

  idx.projectIndex.set(id, { row: newRow, dirPath: canonicalDirPath });
  return OK;
}

export function deleteProject(idx: MarkdownIndexes, id: string): MutationResult {
  const entry = idx.projectIndex.get(id);
  if (!entry) return NOOP;

  for (const template of idx.templateIndex.values()) {
    if (template.projectId === id) {
      throw new StorageError(`delete project ${id}: referenced by task template ${template.id}`);
    }
  }

  // Mirror SQLite FK behavior: child projects and tasks are detached; project sections cascade.
  for (const [projectId, projectEntry] of idx.projectIndex) {
    if (projectEntry.row.parentId === id) {
      updateProject(idx, projectId, { parentId: null });
    }
  }

  for (const section of Array.from(idx.sectionIndex.values())) {
    if (section.projectId === id) {
      deleteSection(idx, section.id);
    }
  }

  // Move project tasks to inbox
  for (const [taskId, taskEntry] of idx.taskIndex) {
    if (taskEntry.row.projectId === id) {
      updateTask(idx, taskId, { projectId: null, sectionId: null });
    }
  }

  // Remove only Junban-owned project metadata. Unknown attachments (including
  // nested .git state) are deliberately left in place and never journaled.
  try {
    deleteMarkdownFile(idx, path.join(entry.dirPath, "_project.yaml"));
    try {
      deleteMarkdownDirectory(idx, entry.dirPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOTEMPTY" && code !== "EEXIST") throw error;
    }
  } catch (err) {
    throw new StorageError(
      `delete project ${entry.dirPath}`,
      err instanceof Error ? err : undefined,
    );
  }
  idx.projectIndex.delete(id);
  return OK;
}
