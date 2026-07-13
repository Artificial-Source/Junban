import fs from "node:fs";
import path from "node:path";
import { serializeTaskFile, taskFilename } from "../markdown-utils.js";
import { StorageError } from "../../core/errors.js";
import type { TaskRow, MutationResult, MarkdownIndexes, TaskEntry } from "./types.js";
import type { TaskStorageFilter } from "../interface.js";
import { persistTaskMeta, persistTaskRelations } from "./persistence.js";
import { OK, NOOP } from "./types.js";
import type { TaskTagJoin } from "../interface.js";
import { ensureMarkdownDirectory, writeMarkdownFile } from "./private-persistence.js";

// ── Helpers ──

export function getTaskDir(idx: MarkdownIndexes, projectId: string | null): string {
  if (!projectId) return path.join(idx.basePath, "inbox");

  const projEntry = idx.projectIndex.get(projectId);
  if (projEntry) return projEntry.dirPath;

  throw new StorageError(`Project "${projectId}" not found`);
}

export function getTagNamesForTask(idx: MarkdownIndexes, taskId: string): string[] {
  const tagIds = idx.taskTagIndex.get(taskId);
  if (!tagIds) return [];
  const names: string[] = [];
  for (const tagId of tagIds) {
    const tag = idx.tagIndex.get(tagId);
    if (tag) names.push(tag.name);
  }
  return names;
}

export function rewriteTaskFile(idx: MarkdownIndexes, taskId: string): void {
  const entry = idx.taskIndex.get(taskId);
  if (!entry) return;

  const tagNames = getTagNamesForTask(idx, taskId);
  const content = serializeTaskFile(entry.row, entry.row.title, entry.description, tagNames);
  try {
    writeMarkdownFile(idx, entry.filePath, content);
  } catch (err) {
    throw new StorageError(`write ${entry.filePath}`, err instanceof Error ? err : undefined);
  }
}

function validateTaskReferences(idx: MarkdownIndexes, task: TaskRow): void {
  if (task.parentId && !idx.taskIndex.has(task.parentId)) {
    throw new StorageError(`Parent task "${task.parentId}" not found`);
  }
  if (task.sectionId && !idx.sectionIndex.has(task.sectionId)) {
    throw new StorageError(`Section "${task.sectionId}" not found`);
  }
}

// ── Task CRUD ──

function hydrateTask(entry: TaskEntry): TaskRow {
  return { ...entry.row, description: entry.description };
}

export function listTasks(idx: MarkdownIndexes): TaskRow[] {
  return Array.from(idx.taskIndex.values()).map(hydrateTask);
}

export function getTask(idx: MarkdownIndexes, id: string): TaskRow[] {
  const entry = idx.taskIndex.get(id);
  return entry ? [hydrateTask(entry)] : [];
}

export function getTaskByRecurrenceSourceId(idx: MarkdownIndexes, sourceId: string): TaskRow[] {
  for (const entry of idx.taskIndex.values()) {
    if (entry.row.recurrenceSourceId === sourceId) return [hydrateTask(entry)];
  }
  return [];
}

export function insertTask(idx: MarkdownIndexes, task: TaskRow): MutationResult {
  if (idx.taskIndex.has(task.id)) {
    throw new StorageError(`Task "${task.id}" already exists`);
  }
  if (
    task.recurrenceSourceId &&
    getTaskByRecurrenceSourceId(idx, task.recurrenceSourceId).length > 0
  ) {
    throw new StorageError(
      `Recurring occurrence for task "${task.recurrenceSourceId}" already exists`,
    );
  }

  validateTaskReferences(idx, task);

  const description = task.description;
  const dir = getTaskDir(idx, task.projectId);
  const filename = taskFilename(task.title, task.id);
  const filePath = path.join(dir, filename);

  // Get tag names for frontmatter
  const tagNames = getTagNamesForTask(idx, task.id);
  const content = serializeTaskFile(task, task.title, description, tagNames);
  try {
    writeMarkdownFile(idx, filePath, content);
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }

  idx.taskIndex.set(task.id, { row: { ...task, description: null }, filePath, description });
  return OK;
}

export function insertTaskWithId(idx: MarkdownIndexes, task: TaskRow): MutationResult {
  return insertTask(idx, task);
}

export function updateTask(
  idx: MarkdownIndexes,
  id: string,
  data: Partial<TaskRow>,
): MutationResult {
  const entry = idx.taskIndex.get(id);
  if (!entry) return NOOP;

  const oldRow = entry.row;
  const newRow = { ...oldRow, ...data };
  if (newRow.recurrenceSourceId) {
    const existing = getTaskByRecurrenceSourceId(idx, newRow.recurrenceSourceId)[0];
    if (existing && existing.id !== id) {
      throw new StorageError(
        `Recurring occurrence for task "${newRow.recurrenceSourceId}" already exists`,
      );
    }
  }
  validateTaskReferences(idx, newRow);
  let newDescription = entry.description;
  if ("description" in data) {
    newDescription = data.description ?? null;
  }
  let newFilePath = entry.filePath;

  // If title changed -> rename file
  const titleChanged = data.title && data.title !== oldRow.title;
  // If projectId changed -> move file
  const projectChanged = "projectId" in data && data.projectId !== oldRow.projectId;
  const requiresPathChange = titleChanged || projectChanged;

  if (requiresPathChange) {
    const dir = getTaskDir(idx, newRow.projectId);
    const filename = taskFilename(newRow.title, id);
    newFilePath = path.join(dir, filename);
  }

  // Get tag names and rewrite file
  const tagNames = getTagNamesForTask(idx, id);
  const content = serializeTaskFile(newRow, newRow.title, newDescription, tagNames);
  try {
    ensureMarkdownDirectory(idx, path.dirname(newFilePath));
    writeMarkdownFile(idx, newFilePath, content);
  } catch (err) {
    throw new StorageError(`write ${newFilePath}`, err instanceof Error ? err : undefined);
  }

  // Only remove old file after the replacement has been safely written.
  if (requiresPathChange && newFilePath !== entry.filePath && fs.existsSync(entry.filePath)) {
    try {
      fs.unlinkSync(entry.filePath);
    } catch (err) {
      // Best-effort cleanup to avoid leaving a duplicate path when delete fails.
      try {
        if (fs.existsSync(newFilePath)) fs.unlinkSync(newFilePath);
      } catch {
        // Intentionally ignored: we still throw the original deletion failure.
      }
      throw new StorageError(`delete ${entry.filePath}`, err instanceof Error ? err : undefined);
    }
  }

  idx.taskIndex.set(id, { row: newRow, filePath: newFilePath, description: newDescription });
  return OK;
}

export function deleteTask(idx: MarkdownIndexes, id: string): MutationResult {
  const entry = idx.taskIndex.get(id);
  if (!entry) return NOOP;

  const childIds = Array.from(idx.taskIndex.values())
    .filter((taskEntry) => taskEntry.row.parentId === id)
    .map((taskEntry) => taskEntry.row.id);
  for (const childId of childIds) {
    deleteTask(idx, childId);
  }

  try {
    if (fs.existsSync(entry.filePath)) {
      fs.unlinkSync(entry.filePath);
    }
  } catch (err) {
    throw new StorageError(`delete ${entry.filePath}`, err instanceof Error ? err : undefined);
  }
  idx.taskIndex.delete(id);
  idx.taskTagIndex.delete(id);
  idx.taskCommentIndex.delete(id);
  idx.taskActivityIndex.delete(id);
  persistTaskMeta(idx, id);
  idx.taskRelationList = idx.taskRelationList.filter(
    (relation) => relation.taskId !== id && relation.relatedTaskId !== id,
  );
  persistTaskRelations(idx);
  return OK;
}

export function deleteManyTasks(idx: MarkdownIndexes, ids: string[]): MutationResult {
  let changes = 0;
  for (const id of ids) {
    if (deleteTask(idx, id).changes > 0) changes++;
  }
  return { changes };
}

export function updateManyTasks(
  idx: MarkdownIndexes,
  ids: string[],
  data: Partial<TaskRow>,
): MutationResult {
  let changes = 0;
  for (const id of ids) {
    if (updateTask(idx, id, data).changes > 0) changes++;
  }
  return { changes };
}

export function listTasksFiltered(idx: MarkdownIndexes, filter: TaskStorageFilter): TaskRow[] {
  return listTasks(idx).filter((task) => {
    if (filter.status && task.status !== filter.status) return false;
    if (filter.projectId !== undefined && task.projectId !== filter.projectId) return false;
    if (filter.sectionId !== undefined && task.sectionId !== filter.sectionId) return false;
    if (filter.parentId !== undefined && task.parentId !== filter.parentId) return false;
    if (filter.priority !== undefined && task.priority !== filter.priority) return false;
    if (filter.dueBefore && (!task.dueDate || task.dueDate > filter.dueBefore)) return false;
    if (filter.dueAfter && (!task.dueDate || task.dueDate < filter.dueAfter)) return false;
    return true;
  });
}

export function listTasksDueForReminder(idx: MarkdownIndexes, beforeTime: string): TaskRow[] {
  const results: TaskRow[] = [];
  for (const entry of idx.taskIndex.values()) {
    if (entry.row.remindAt && entry.row.remindAt <= beforeTime && entry.row.status === "pending") {
      results.push(hydrateTask(entry));
    }
  }
  return results;
}

export function listTasksByParent(idx: MarkdownIndexes, parentId: string): TaskRow[] {
  const results: TaskRow[] = [];
  for (const entry of idx.taskIndex.values()) {
    if (entry.row.parentId === parentId) {
      results.push(hydrateTask(entry));
    }
  }
  return results;
}

// ── Task-Tag Relations ──

export function getTaskTags(idx: MarkdownIndexes, taskId: string): TaskTagJoin[] {
  const tagIds = idx.taskTagIndex.get(taskId);
  if (!tagIds) return [];

  const results: TaskTagJoin[] = [];
  for (const tagId of tagIds) {
    const tag = idx.tagIndex.get(tagId);
    if (tag) {
      results.push({
        task_tags: { taskId, tagId },
        tags: tag,
      });
    }
  }
  return results;
}

export function getTaskTagsByTaskIds(idx: MarkdownIndexes, taskIds: string[]): TaskTagJoin[] {
  const ids = new Set(taskIds);
  const results: TaskTagJoin[] = [];

  for (const [taskId, tagIds] of idx.taskTagIndex) {
    if (!ids.has(taskId)) {
      continue;
    }

    for (const tagId of tagIds) {
      const tag = idx.tagIndex.get(tagId);
      if (tag) {
        results.push({ task_tags: { taskId, tagId }, tags: tag });
      }
    }
  }

  return results;
}

export function insertTaskTag(idx: MarkdownIndexes, taskId: string, tagId: string): MutationResult {
  if (!idx.taskIndex.has(taskId)) {
    throw new StorageError(`Task "${taskId}" not found`);
  }
  if (!idx.tagIndex.has(tagId)) {
    throw new StorageError(`Tag "${tagId}" not found`);
  }

  let set = idx.taskTagIndex.get(taskId);
  if (!set) {
    set = new Set();
    idx.taskTagIndex.set(taskId, set);
  } else if (set.has(tagId)) {
    throw new StorageError(`Task tag "${taskId}" -> "${tagId}" already exists`);
  }
  set.add(tagId);

  // Rewrite the task file to include updated tags
  rewriteTaskFile(idx, taskId);
  return OK;
}

export function deleteTaskTags(idx: MarkdownIndexes, taskId: string): MutationResult {
  const had = idx.taskTagIndex.has(taskId);
  idx.taskTagIndex.delete(taskId);

  // Rewrite the task file to remove tags from frontmatter
  rewriteTaskFile(idx, taskId);
  return had ? OK : NOOP;
}

export function listAllTaskTags(idx: MarkdownIndexes): TaskTagJoin[] {
  const results: TaskTagJoin[] = [];
  for (const [taskId, tagIds] of idx.taskTagIndex) {
    for (const tagId of tagIds) {
      const tag = idx.tagIndex.get(tagId);
      if (tag) results.push({ task_tags: { taskId, tagId }, tags: tag });
    }
  }
  return results;
}

export function deleteManyTaskTags(idx: MarkdownIndexes, taskIds: string[]): MutationResult {
  let changes = 0;
  for (const taskId of taskIds) {
    if (deleteTaskTags(idx, taskId).changes > 0) changes++;
  }
  return { changes };
}
