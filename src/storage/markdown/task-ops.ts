import fs from "node:fs";
import path from "node:path";
import { parseTaskFile, serializeTaskFile, taskFilename } from "../markdown-utils.js";
import { StorageError } from "../../core/errors.js";
import { collectTaskHierarchyClosure } from "../../utils/task-hierarchy.js";
import type { TaskRow, MutationResult, MarkdownIndexes, TaskEntry } from "./types.js";
import type { TaskStorageFilter } from "../interface.js";
import { persistTaskMeta, persistTaskRelations } from "./persistence.js";
import { OK, NOOP } from "./types.js";
import type { TaskTagJoin } from "../interface.js";
import {
  deleteMarkdownFile,
  ensureMarkdownDirectory,
  preflightMarkdownPath,
  preserveSharedMarkdownMetadata,
  reserveMarkdownFileReplacement,
  writeMarkdownFile,
} from "./private-persistence.js";

// ── Helpers ──

export function getTaskDir(idx: MarkdownIndexes, projectId: string | null): string {
  if (!projectId) return path.join(idx.basePath, "inbox");

  const projEntry = idx.projectIndex.get(projectId);
  if (projEntry) return projEntry.dirPath;

  throw new StorageError(`Project "${projectId}" not found`);
}

export function getCanonicalTaskPath(
  idx: MarkdownIndexes,
  task: Pick<TaskRow, "id" | "title" | "projectId">,
): string {
  try {
    return path.join(getTaskDir(idx, task.projectId), taskFilename(task.title, task.id));
  } catch (error) {
    throw new StorageError(
      `derive Markdown path for task "${task.id}"`,
      error instanceof Error ? error : undefined,
    );
  }
}

function assertTaskDestinationUnoccupied(filePath: string, taskId: string): void {
  let stats: fs.Stats;
  try {
    stats = fs.lstatSync(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new StorageError(`Task path for "${taskId}" is occupied by a non-file: ${filePath}`);
  }
  let persistedId = "";
  try {
    persistedId = parseTaskFile(fs.readFileSync(filePath, "utf-8"), null).task.id;
  } catch (error) {
    throw new StorageError(
      `verify occupied task path ownership for "${taskId}"`,
      error instanceof Error ? error : undefined,
    );
  }
  if (persistedId !== taskId) {
    throw new StorageError(
      `Task path ownership mismatch: "${taskId}" cannot overwrite persisted task "${persistedId || "unknown"}" at ${filePath}`,
    );
  }
  throw new StorageError(`Task path for "${taskId}" is already occupied at ${filePath}`);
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
    idx.pendingTaskFileRewrites.delete(taskId);
  } catch (err) {
    throw new StorageError(`write ${entry.filePath}`, err instanceof Error ? err : undefined);
  }
}

function rewriteTaskFileForMutation(idx: MarkdownIndexes, taskId: string): void {
  if (idx.transaction) idx.pendingTaskFileRewrites.add(taskId);
  else rewriteTaskFile(idx, taskId);
}

function persistTaskMetaForMutation(idx: MarkdownIndexes, taskId: string): void {
  if (idx.transaction) idx.pendingTaskMetaPersistence.add(taskId);
  else persistTaskMeta(idx, taskId);
}

function persistTaskRelationsForMutation(idx: MarkdownIndexes): void {
  if (idx.transaction) idx.pendingTaskRelationsPersistence = true;
  else persistTaskRelations(idx);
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
  const taskId = idx.recurrenceSourceIndex.get(sourceId);
  return taskId ? getTask(idx, taskId) : [];
}

export function getTaskByCreationIdentity(idx: MarkdownIndexes, identity: string): TaskRow[] {
  const taskId = idx.taskCreationIdentityIndex.get(identity);
  return taskId ? getTask(idx, taskId) : [];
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
  if (task.creationIdentity && getTaskByCreationIdentity(idx, task.creationIdentity).length > 0) {
    throw new StorageError(`Task creation identity "${task.creationIdentity}" already exists`);
  }

  validateTaskReferences(idx, task);

  const description = task.description;
  const filePath = getCanonicalTaskPath(idx, task);
  assertTaskDestinationUnoccupied(filePath, task.id);

  // Get tag names for frontmatter
  const tagNames = getTagNamesForTask(idx, task.id);
  const content = serializeTaskFile(task, task.title, description, tagNames);
  try {
    writeMarkdownFile(idx, filePath, content);
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }

  idx.taskIndex.set(task.id, { row: { ...task, description: null }, filePath, description });
  if (task.recurrenceSourceId) idx.recurrenceSourceIndex.set(task.recurrenceSourceId, task.id);
  if (task.creationIdentity) idx.taskCreationIdentityIndex.set(task.creationIdentity, task.id);
  return OK;
}

export function insertTaskWithId(idx: MarkdownIndexes, task: TaskRow): MutationResult {
  return insertTask(idx, task);
}

export function insertManyTasksWithIds(idx: MarkdownIndexes, tasks: TaskRow[]): MutationResult {
  const positionById = new Map(tasks.map((task, index) => [task.id, index]));
  const deferredParents: Array<{ id: string; parentId: string }> = [];
  let changes = 0;
  for (let index = 0; index < tasks.length; index += 1) {
    const task = tasks[index]!;
    const parentPosition = task.parentId ? positionById.get(task.parentId) : undefined;
    if (parentPosition !== undefined && parentPosition >= index) {
      deferredParents.push({ id: task.id, parentId: task.parentId! });
      changes += insertTaskWithId(idx, { ...task, parentId: null }).changes;
    } else {
      changes += insertTaskWithId(idx, task).changes;
    }
  }
  // Exact delete undo may contain a legacy/update-created cycle, which has no
  // parent-first order. Publish unresolved internal edges only after every row
  // exists; the outer Markdown journal makes both phases one atomic commit.
  for (const parent of deferredParents) {
    updateTask(idx, parent.id, { parentId: parent.parentId });
  }
  return { changes };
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
  if (newRow.creationIdentity) {
    const existing = getTaskByCreationIdentity(idx, newRow.creationIdentity)[0];
    if (existing && existing.id !== id) {
      throw new StorageError(`Task creation identity "${newRow.creationIdentity}" already exists`);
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
  const canonicalFilePath = getCanonicalTaskPath(idx, newRow);
  const requiresPathChange =
    titleChanged ||
    projectChanged ||
    path.resolve(canonicalFilePath) !== path.resolve(entry.filePath);

  if (requiresPathChange) {
    newFilePath = canonicalFilePath;
    if (path.resolve(newFilePath) !== path.resolve(entry.filePath)) {
      assertTaskDestinationUnoccupied(newFilePath, id);
    }
  }

  // Get tag names and rewrite file. Preflight the source first so shared
  // ownership failures happen before a new destination is published.
  const tagNames = getTagNamesForTask(idx, id);
  const content = serializeTaskFile(newRow, newRow.title, newDescription, tagNames);
  try {
    if (requiresPathChange && newFilePath !== entry.filePath) {
      reserveMarkdownFileReplacement(idx, entry.filePath, newFilePath);
      preflightMarkdownPath(idx, entry.filePath);
    }
    ensureMarkdownDirectory(idx, path.dirname(newFilePath));
    writeMarkdownFile(idx, newFilePath, content);
    if (requiresPathChange && newFilePath !== entry.filePath) {
      preserveSharedMarkdownMetadata(
        idx,
        entry.filePath,
        newFilePath,
        Object.keys(data).length === 0,
      );
    }
  } catch (err) {
    throw new StorageError(`write ${newFilePath}`, err instanceof Error ? err : undefined);
  }

  // Only remove old file after the replacement has been safely written.
  if (requiresPathChange && newFilePath !== entry.filePath && fs.existsSync(entry.filePath)) {
    try {
      deleteMarkdownFile(idx, entry.filePath);
    } catch (err) {
      // Best-effort cleanup to avoid leaving a duplicate path when delete fails.
      try {
        deleteMarkdownFile(idx, newFilePath);
      } catch {
        // Intentionally ignored: the outer journal rollback remains authoritative.
      }
      throw new StorageError(`delete ${entry.filePath}`, err instanceof Error ? err : undefined);
    }
  }

  idx.taskIndex.set(id, { row: newRow, filePath: newFilePath, description: newDescription });
  idx.pendingTaskFileRewrites.delete(id);
  if (oldRow.recurrenceSourceId !== newRow.recurrenceSourceId) {
    if (oldRow.recurrenceSourceId) idx.recurrenceSourceIndex.delete(oldRow.recurrenceSourceId);
    if (newRow.recurrenceSourceId) idx.recurrenceSourceIndex.set(newRow.recurrenceSourceId, id);
  }
  if (oldRow.creationIdentity !== newRow.creationIdentity) {
    if (oldRow.creationIdentity) idx.taskCreationIdentityIndex.delete(oldRow.creationIdentity);
    if (newRow.creationIdentity) idx.taskCreationIdentityIndex.set(newRow.creationIdentity, id);
  }
  return OK;
}

function deleteExactTaskRows(idx: MarkdownIndexes, childFirstIds: string[]): number {
  const deletedIds = new Set<string>();
  for (const id of childFirstIds) {
    if (idx.taskIndex.has(id)) deletedIds.add(id);
  }
  if (deletedIds.size === 0) return 0;

  for (const id of childFirstIds) {
    const entry = idx.taskIndex.get(id);
    if (!entry) continue;
    try {
      deleteMarkdownFile(idx, entry.filePath);
    } catch (err) {
      throw new StorageError(`delete ${entry.filePath}`, err instanceof Error ? err : undefined);
    }

    idx.taskIndex.delete(id);
    idx.pendingTaskFileRewrites.delete(id);
    if (entry.row.recurrenceSourceId)
      idx.recurrenceSourceIndex.delete(entry.row.recurrenceSourceId);
    if (entry.row.creationIdentity)
      idx.taskCreationIdentityIndex.delete(entry.row.creationIdentity);
    idx.taskTagIndex.delete(id);

    const comments = idx.taskCommentIndex.get(id) ?? [];
    for (const comment of comments) idx.taskCommentIdentityIndex.delete(comment.id);
    const activities = idx.taskActivityIndex.get(id) ?? [];
    for (const activity of activities) idx.taskActivityIdentityIndex.delete(activity.id);
    const hadTaskMetadata =
      comments.length > 0 || activities.length > 0 || idx.taskMetaPaths.has(id);
    idx.taskCommentIndex.delete(id);
    idx.taskActivityIndex.delete(id);
    if (hadTaskMetadata) persistTaskMetaForMutation(idx, id);
  }

  const relationsBefore = idx.taskRelationList.length;
  idx.taskRelationList = idx.taskRelationList.filter(
    (relation) => !deletedIds.has(relation.taskId) && !deletedIds.has(relation.relatedTaskId),
  );
  if (idx.taskRelationList.length !== relationsBefore) persistTaskRelationsForMutation(idx);
  return deletedIds.size;
}

function deleteTaskClosure(idx: MarkdownIndexes, ids: string[]): number {
  const closure = collectTaskHierarchyClosure(
    Array.from(idx.taskIndex.values(), (entry) => entry.row),
    ids,
  ).rows;
  return deleteExactTaskRows(idx, closure.map((row) => row.id).reverse());
}

export function deleteTask(idx: MarkdownIndexes, id: string): MutationResult {
  return deleteTaskClosure(idx, [id]) > 0 ? OK : NOOP;
}

export function deleteManyTasks(idx: MarkdownIndexes, ids: string[]): MutationResult {
  return { changes: deleteTaskClosure(idx, ids) };
}

export function deleteTaskRows(idx: MarkdownIndexes, childFirstIds: string[]): MutationResult {
  return { changes: deleteExactTaskRows(idx, childFirstIds) };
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

  // Coalesce frontmatter rewrites across an outer composite transaction.
  rewriteTaskFileForMutation(idx, taskId);
  return OK;
}

export function insertManyTaskTags(
  idx: MarkdownIndexes,
  taskTags: Array<{ taskId: string; tagId: string }>,
): MutationResult {
  let changes = 0;
  for (const join of taskTags) changes += insertTaskTag(idx, join.taskId, join.tagId).changes;
  return { changes };
}

export function deleteTaskTags(idx: MarkdownIndexes, taskId: string): MutationResult {
  const had = idx.taskTagIndex.has(taskId);
  idx.taskTagIndex.delete(taskId);

  // Rewrite the task file to remove tags from frontmatter.
  if (had) rewriteTaskFileForMutation(idx, taskId);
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
