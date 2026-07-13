import path from "node:path";
import YAML from "yaml";
import { slugify } from "../markdown-utils.js";
import { StorageError } from "../../core/errors.js";
import type { ProjectRow, MutationResult, MarkdownIndexes } from "./types.js";
import { OK, NOOP } from "./types.js";
import { deleteSection } from "./metadata-ops.js";
import { updateTask } from "./task-ops.js";
import {
  deleteMarkdownDirectory,
  deleteMarkdownFile,
  ensureMarkdownDirectory,
  writeMarkdownFile,
} from "./private-persistence.js";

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

  const dirName = slugify(project.name) || project.id;
  const dirPath = path.join(idx.basePath, "projects", dirName);

  const meta: Record<string, unknown> = {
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
  try {
    ensureMarkdownDirectory(idx, dirPath);
    writeMarkdownFile(idx, path.join(dirPath, "_project.yaml"), YAML.stringify(meta));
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

  const meta: Record<string, unknown> = {
    id: newRow.id,
    name: newRow.name,
    color: newRow.color,
    icon: newRow.icon,
    parentId: newRow.parentId,
    isFavorite: newRow.isFavorite,
    viewStyle: newRow.viewStyle,
    sortOrder: newRow.sortOrder,
    archived: newRow.archived,
    createdAt: newRow.createdAt,
  };
  try {
    writeMarkdownFile(idx, path.join(entry.dirPath, "_project.yaml"), YAML.stringify(meta));
  } catch (err) {
    throw new StorageError(
      `write project ${entry.dirPath}`,
      err instanceof Error ? err : undefined,
    );
  }

  idx.projectIndex.set(id, { row: newRow, dirPath: entry.dirPath });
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
