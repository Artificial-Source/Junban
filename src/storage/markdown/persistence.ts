import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { parseTaskFile } from "../markdown-utils.js";
import { StorageError } from "../../core/errors.js";
import { isSafeIdSegment } from "../../utils/safe-id.js";
import { safeMetadataPath } from "./path-safety.js";
import {
  deleteMarkdownFile,
  ensureMarkdownDirectory,
  writeMarkdownFile,
} from "./private-persistence.js";
import type {
  TagRow,
  ProjectRow,
  ChatMessageRow,
  TemplateRow,
  SectionRow,
  TaskCommentRow,
  TaskActivityRow,
  DailyStatRow,
  TaskRelationRow,
  AiMemoryRow,
  MarkdownIndexes,
} from "./types.js";

// ── Persist helpers (write index state to disk) ──

export function persistTags(idx: MarkdownIndexes): void {
  const tags = Array.from(idx.tagIndex.values()).sort((a, b) => a.name.localeCompare(b.name));
  const filePath = path.join(idx.basePath, "_tags.yaml");
  try {
    writeMarkdownFile(idx, filePath, YAML.stringify(tags));
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

export function persistAppSettings(idx: MarkdownIndexes): void {
  const obj: Record<string, { value: string; updatedAt: string }> = {};
  for (const [key, row] of [...idx.appSettings.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    obj[key] = { value: row.value, updatedAt: row.updatedAt };
  }
  const filePath = path.join(idx.basePath, "_settings.yaml");
  try {
    writeMarkdownFile(idx, filePath, YAML.stringify(obj));
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

export function persistPluginPermissions(idx: MarkdownIndexes): void {
  const obj: Record<string, string[]> = {};
  for (const [id, perms] of idx.pluginPermissions) {
    obj[id] = perms;
  }
  const filePath = path.join(idx.basePath, "_plugins", "permissions.yaml");
  try {
    writeMarkdownFile(idx, filePath, YAML.stringify(obj));
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

export function persistChatSession(idx: MarkdownIndexes, sessionId: string): void {
  const messages = idx.chatMessages.get(sessionId);
  if (!messages) return;
  const filePath = safeMetadataPath(
    path.join(idx.basePath, "_chat"),
    sessionId,
    ".yaml",
    "chat session ID",
  );
  try {
    writeMarkdownFile(idx, filePath, YAML.stringify(messages));
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

export function persistTemplates(idx: MarkdownIndexes): void {
  const templates = Array.from(idx.templateIndex.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const filePath = path.join(idx.basePath, "_templates.yaml");
  try {
    writeMarkdownFile(idx, filePath, YAML.stringify(templates));
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

export function persistSections(idx: MarkdownIndexes): void {
  const sections = Array.from(idx.sectionIndex.values());
  const filePath = path.join(idx.basePath, "_sections.yaml");
  try {
    writeMarkdownFile(idx, filePath, YAML.stringify(sections));
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

export function persistTaskMeta(idx: MarkdownIndexes, taskId: string): void {
  const comments = idx.taskCommentIndex.get(taskId) ?? [];
  const activities = idx.taskActivityIndex.get(taskId) ?? [];
  const metaDir = path.join(idx.basePath, "_task_meta");
  const filePath = safeMetadataPath(metaDir, taskId, ".yaml", "task ID");
  try {
    ensureMarkdownDirectory(idx, metaDir);
  } catch {
    // directory may already exist
  }

  if (comments.length === 0 && activities.length === 0) {
    try {
      deleteMarkdownFile(idx, filePath);
    } catch (err) {
      throw new StorageError(`delete ${filePath}`, err instanceof Error ? err : undefined);
    }
    return;
  }

  try {
    writeMarkdownFile(idx, filePath, YAML.stringify({ comments, activities }));
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

export function persistDailyStats(idx: MarkdownIndexes): void {
  const stats = Array.from(idx.dailyStatIndex.values()).sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  const filePath = path.join(idx.basePath, "_daily_stats.yaml");
  try {
    writeMarkdownFile(idx, filePath, YAML.stringify(stats));
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

export function persistTaskRelations(idx: MarkdownIndexes): void {
  const filePath = path.join(idx.basePath, "_task_relations.yaml");
  try {
    writeMarkdownFile(idx, filePath, YAML.stringify(idx.taskRelationList));
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

export function persistAiMemories(idx: MarkdownIndexes): void {
  const memories = Array.from(idx.aiMemoryIndex.values());
  const filePath = path.join(idx.basePath, "_ai_memories.json");
  try {
    writeMarkdownFile(idx, filePath, JSON.stringify(memories, null, 2));
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

// ── Load helpers (read from disk into indexes) ──

function assertUniqueLoadedValue(
  seen: Set<string>,
  value: unknown,
  description: string,
): asserts value is string {
  if (typeof value !== "string" || !value) {
    throw new StorageError(`${description} must be a non-empty string`);
  }
  if (seen.has(value)) {
    throw new StorageError(`${description} "${value}" already exists in Markdown files`);
  }
  seen.add(value);
}

export function loadTags(idx: MarkdownIndexes): void {
  const filePath = path.join(idx.basePath, "_tags.yaml");
  if (!fs.existsSync(filePath)) return;

  const content = fs.readFileSync(filePath, "utf-8");
  const tags = YAML.parse(content);
  if (Array.isArray(tags)) {
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    for (const tag of tags) {
      assertUniqueLoadedValue(seenIds, tag.id, "Tag");
      assertUniqueLoadedValue(seenNames, tag.name, "Tag name");
      idx.tagIndex.set(tag.id, tag as TagRow);
    }
  }
}

export function loadProjects(idx: MarkdownIndexes): void {
  const projectsDir = path.join(idx.basePath, "projects");
  if (!fs.existsSync(projectsDir)) return;

  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  const entries = fs.readdirSync(projectsDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dirPath = path.join(projectsDir, entry.name);
    const metaPath = path.join(dirPath, "_project.yaml");
    if (!fs.existsSync(metaPath)) continue;

    const content = fs.readFileSync(metaPath, "utf-8");
    const meta = YAML.parse(content);
    const projectName = meta.name ?? entry.name; // prefer stored name, fall back to directory name
    assertUniqueLoadedValue(seenIds, meta.id, "Project");
    assertUniqueLoadedValue(seenNames, projectName, "Project name");
    const row: ProjectRow = {
      id: meta.id,
      name: projectName,
      color: meta.color ?? "#3b82f6",
      icon: meta.icon ?? null,
      parentId: meta.parentId ?? null,
      isFavorite: meta.isFavorite ?? false,
      viewStyle: meta.viewStyle ?? "list",
      sortOrder: meta.sortOrder ?? 0,
      archived: meta.archived ?? false,
      createdAt: meta.createdAt ?? new Date().toISOString(),
    };

    idx.projectIndex.set(row.id, { row, dirPath });
  }
}

export function loadTasks(idx: MarkdownIndexes): void {
  // Load tasks from inbox/
  loadTasksFromDir(idx, path.join(idx.basePath, "inbox"), null);

  // Load tasks from each project directory
  for (const [projectId, entry] of idx.projectIndex) {
    loadTasksFromDir(idx, entry.dirPath, projectId);
  }
}

export function loadTasksFromDir(
  idx: MarkdownIndexes,
  dirPath: string,
  projectId: string | null,
): void {
  if (!fs.existsSync(dirPath)) return;

  const files = fs.readdirSync(dirPath).filter((f) => f.endsWith(".md"));
  for (const file of files) {
    const filePath = path.join(dirPath, file);
    const content = fs.readFileSync(filePath, "utf-8");
    const { task, tagNames } = parseTaskFile(content, projectId);

    if (!task.id) continue; // Skip files without an ID
    if (idx.taskIndex.has(task.id)) {
      throw new StorageError(`Task "${task.id}" already exists in Markdown files`);
    }
    if (
      task.recurrenceSourceId &&
      Array.from(idx.taskIndex.values()).some(
        (entry) => entry.row.recurrenceSourceId === task.recurrenceSourceId,
      )
    ) {
      throw new StorageError(
        `Recurring occurrence for task "${task.recurrenceSourceId}" already exists in Markdown files`,
      );
    }

    idx.taskIndex.set(task.id, {
      row: { ...task, description: null },
      filePath,
      description: task.description,
    });

    // Resolve tag names to IDs
    const tagIds = new Set<string>();
    for (const tagName of tagNames) {
      for (const [tagId, tag] of idx.tagIndex) {
        if (tag.name === tagName) {
          tagIds.add(tagId);
          break;
        }
      }
    }
    if (tagIds.size > 0) {
      idx.taskTagIndex.set(task.id, tagIds);
    }
  }
}

export function loadAppSettings(idx: MarkdownIndexes): void {
  const filePath = path.join(idx.basePath, "_settings.yaml");
  if (!fs.existsSync(filePath)) return;

  const content = fs.readFileSync(filePath, "utf-8");
  const obj = YAML.parse(content);
  if (obj && typeof obj === "object") {
    for (const [key, val] of Object.entries(obj)) {
      const entry = val as { value: string; updatedAt: string };
      idx.appSettings.set(key, { key, value: entry.value, updatedAt: entry.updatedAt });
    }
  }
}

export function loadPluginData(idx: MarkdownIndexes): void {
  const pluginsDir = path.join(idx.basePath, "_plugins");
  if (!fs.existsSync(pluginsDir)) return;

  // Load plugin settings
  const files = fs.readdirSync(pluginsDir).filter((f) => f.endsWith(".yaml"));
  for (const file of files) {
    if (file === "permissions.yaml") continue;
    const pluginId = file.replace(".yaml", "");
    const filePath = path.join(pluginsDir, file);
    const content = fs.readFileSync(filePath, "utf-8");
    const data = YAML.parse(content);
    if (data) {
      idx.pluginSettingsMap.set(pluginId, {
        pluginId,
        settings: data.settings ?? "{}",
        updatedAt: data.updatedAt ?? new Date().toISOString(),
      });
    }
  }

  // Load plugin permissions
  const permPath = path.join(pluginsDir, "permissions.yaml");
  if (fs.existsSync(permPath)) {
    const content = fs.readFileSync(permPath, "utf-8");
    const obj = YAML.parse(content);
    if (obj && typeof obj === "object") {
      for (const [id, perms] of Object.entries(obj)) {
        idx.pluginPermissions.set(id, perms as string[]);
      }
    }
  }
}

export function loadChatData(idx: MarkdownIndexes): void {
  const chatDir = path.join(idx.basePath, "_chat");
  if (!fs.existsSync(chatDir)) return;

  const files = fs.readdirSync(chatDir).filter((f) => f.endsWith(".yaml"));
  for (const file of files) {
    const sessionId = file.replace(".yaml", "");
    if (!isSafeIdSegment(sessionId)) continue;
    const filePath = path.join(chatDir, file);
    const content = fs.readFileSync(filePath, "utf-8");
    const messages = YAML.parse(content);
    if (Array.isArray(messages)) {
      idx.chatMessages.set(sessionId, messages as ChatMessageRow[]);
    }
  }
}

export function loadTemplates(idx: MarkdownIndexes): void {
  const filePath = path.join(idx.basePath, "_templates.yaml");
  if (!fs.existsSync(filePath)) return;

  const content = fs.readFileSync(filePath, "utf-8");
  const templates = YAML.parse(content);
  if (Array.isArray(templates)) {
    const seenIds = new Set<string>();
    for (const t of templates) {
      assertUniqueLoadedValue(seenIds, t.id, "Template");
      idx.templateIndex.set(t.id, t as TemplateRow);
    }
  }
}

export function loadSections(idx: MarkdownIndexes): void {
  const filePath = path.join(idx.basePath, "_sections.yaml");
  if (!fs.existsSync(filePath)) return;

  const content = fs.readFileSync(filePath, "utf-8");
  const sections = YAML.parse(content);
  if (Array.isArray(sections)) {
    const seenIds = new Set<string>();
    for (const s of sections) {
      assertUniqueLoadedValue(seenIds, s.id, "Section");
      idx.sectionIndex.set(s.id, s as SectionRow);
    }
  }
}

export function loadDailyStatsFile(idx: MarkdownIndexes): void {
  const filePath = path.join(idx.basePath, "_daily_stats.yaml");
  if (!fs.existsSync(filePath)) return;

  const content = fs.readFileSync(filePath, "utf-8");
  const stats = YAML.parse(content);
  if (Array.isArray(stats)) {
    const seenDates = new Set<string>();
    for (const s of stats) {
      assertUniqueLoadedValue(seenDates, s.date, "Daily stat date");
      idx.dailyStatIndex.set(s.date, s as DailyStatRow);
    }
  }
}

export function loadTaskMeta(idx: MarkdownIndexes): void {
  const metaDir = path.join(idx.basePath, "_task_meta");
  if (!fs.existsSync(metaDir)) return;

  const files = fs.readdirSync(metaDir).filter((f) => f.endsWith(".yaml"));
  for (const file of files) {
    const taskId = file.replace(".yaml", "");
    if (!isSafeIdSegment(taskId)) continue;
    const filePath = path.join(metaDir, file);
    const content = fs.readFileSync(filePath, "utf-8");
    const data = YAML.parse(content);
    if (data) {
      if (Array.isArray(data.comments)) {
        idx.taskCommentIndex.set(taskId, data.comments as TaskCommentRow[]);
      }
      if (Array.isArray(data.activities)) {
        idx.taskActivityIndex.set(taskId, data.activities as TaskActivityRow[]);
      }
    }
  }
}

export function loadTaskRelations(idx: MarkdownIndexes): void {
  const filePath = path.join(idx.basePath, "_task_relations.yaml");
  if (!fs.existsSync(filePath)) return;

  const content = fs.readFileSync(filePath, "utf-8");
  const relations = YAML.parse(content);
  if (Array.isArray(relations)) {
    idx.taskRelationList = relations as TaskRelationRow[];
  }
}

export function validateLoadedIntegrity(idx: MarkdownIndexes): void {
  for (const projectEntry of idx.projectIndex.values()) {
    const { id, name, parentId } = projectEntry.row;
    if (parentId && !idx.projectIndex.has(parentId)) {
      throw new StorageError(`Parent project "${parentId}" not found for project "${id}"`);
    }
    const duplicateNames = Array.from(idx.projectIndex.values()).filter(
      (entry) => entry.row.name === name,
    );
    if (duplicateNames.length > 1) {
      throw new StorageError(`Project name "${name}" already exists`);
    }
  }

  for (const template of idx.templateIndex.values()) {
    if (template.projectId && !idx.projectIndex.has(template.projectId)) {
      throw new StorageError(`Project "${template.projectId}" not found for template`);
    }
  }

  for (const section of idx.sectionIndex.values()) {
    if (!idx.projectIndex.has(section.projectId)) {
      throw new StorageError(`Project "${section.projectId}" not found for section`);
    }
  }

  for (const entry of idx.taskIndex.values()) {
    const task = entry.row;
    if (task.projectId && !idx.projectIndex.has(task.projectId)) {
      throw new StorageError(`Project "${task.projectId}" not found for task "${task.id}"`);
    }
    if (task.parentId && !idx.taskIndex.has(task.parentId)) {
      throw new StorageError(`Parent task "${task.parentId}" not found for task "${task.id}"`);
    }
    if (task.sectionId && !idx.sectionIndex.has(task.sectionId)) {
      throw new StorageError(`Section "${task.sectionId}" not found for task "${task.id}"`);
    }
  }

  for (const [taskId, tagIds] of idx.taskTagIndex) {
    if (!idx.taskIndex.has(taskId)) {
      throw new StorageError(`Task "${taskId}" not found for task tags`);
    }
    for (const tagId of tagIds) {
      if (!idx.tagIndex.has(tagId)) {
        throw new StorageError(`Tag "${tagId}" not found for task "${taskId}"`);
      }
    }
  }

  const commentIds = new Set<string>();
  for (const [taskId, comments] of idx.taskCommentIndex) {
    if (!idx.taskIndex.has(taskId)) {
      throw new StorageError(`Task "${taskId}" not found for comments metadata`);
    }
    for (const comment of comments) {
      if (comment.taskId !== taskId) {
        throw new StorageError(
          `Comment "${comment.id}" taskId does not match metadata task "${taskId}"`,
        );
      }
      assertUniqueLoadedValue(commentIds, comment.id, "Task comment");
    }
  }
  const activityIds = new Set<string>();
  for (const [taskId, activities] of idx.taskActivityIndex) {
    if (!idx.taskIndex.has(taskId)) {
      throw new StorageError(`Task "${taskId}" not found for activity metadata`);
    }
    for (const activity of activities) {
      if (activity.taskId !== taskId) {
        throw new StorageError(
          `Activity "${activity.id}" taskId does not match metadata task "${taskId}"`,
        );
      }
      assertUniqueLoadedValue(activityIds, activity.id, "Task activity");
    }
  }

  const relationKeys = new Set<string>();
  for (const relation of idx.taskRelationList) {
    if (typeof relation.taskId !== "string" || !idx.taskIndex.has(relation.taskId)) {
      throw new StorageError(`Task "${String(relation.taskId)}" not found for relation`);
    }
    if (typeof relation.relatedTaskId !== "string" || !idx.taskIndex.has(relation.relatedTaskId)) {
      throw new StorageError(
        `Related task "${String(relation.relatedTaskId)}" not found for relation`,
      );
    }
    const key = `${relation.taskId}\0${relation.relatedTaskId}`;
    if (relationKeys.has(key)) {
      throw new StorageError(
        `Task relation "${relation.taskId}" -> "${relation.relatedTaskId}" already exists`,
      );
    }
    relationKeys.add(key);
  }
}

export function loadAiMemories(idx: MarkdownIndexes): void {
  const filePath = path.join(idx.basePath, "_ai_memories.json");
  if (!fs.existsSync(filePath)) return;

  const content = fs.readFileSync(filePath, "utf-8");
  const memories = JSON.parse(content);
  if (Array.isArray(memories)) {
    const seenIds = new Set<string>();
    for (const m of memories) {
      assertUniqueLoadedValue(seenIds, m.id, "AI memory");
      idx.aiMemoryIndex.set(m.id, m as AiMemoryRow);
    }
  }
}
