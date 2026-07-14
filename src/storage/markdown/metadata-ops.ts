import path from "node:path";
import YAML from "yaml";
import { StorageError } from "../../core/errors.js";
import { assertSafeMarkdownId, safeMetadataPath } from "./path-safety.js";
import { deleteMarkdownFile, writeMarkdownFile } from "./private-persistence.js";
import type {
  TagRow,
  TemplateRow,
  SectionRow,
  ChatMessageRow,
  ChatSessionInfo,
  TaskCommentRow,
  TaskActivityRow,
  DailyStatRow,
  TaskRelationRow,
  AiMemoryRow,
  PluginSettingsRow,
  AppSettingRow,
  MutationResult,
  MarkdownIndexes,
} from "./types.js";
import { OK, NOOP } from "./types.js";
import {
  persistTags,
  persistAppSettings,
  persistPluginPermissions,
  persistChatSession,
  persistTemplates,
  persistSections,
  persistTaskMeta,
  persistDailyStats,
  persistTaskRelations,
  persistAiMemories,
} from "./persistence.js";
import { rewriteTaskFile, updateTask } from "./task-ops.js";

// ── Tags ──

export function listTags(idx: MarkdownIndexes): TagRow[] {
  return Array.from(idx.tagIndex.values());
}

export function getTag(idx: MarkdownIndexes, id: string): TagRow[] {
  const tag = idx.tagIndex.get(id);
  return tag ? [{ ...tag }] : [];
}

export function getTagByName(idx: MarkdownIndexes, name: string): TagRow[] {
  for (const tag of idx.tagIndex.values()) {
    if (tag.name === name) return [{ ...tag }];
  }
  return [];
}

export function insertTag(idx: MarkdownIndexes, tag: TagRow): MutationResult {
  if (idx.tagIndex.has(tag.id)) {
    throw new StorageError(`Tag "${tag.id}" already exists`);
  }
  if (getTagByName(idx, tag.name).length > 0) {
    throw new StorageError(`Tag name "${tag.name}" already exists`);
  }
  idx.tagIndex.set(tag.id, tag);
  persistTags(idx);
  return OK;
}

export function deleteTag(idx: MarkdownIndexes, id: string): MutationResult {
  const had = idx.tagIndex.has(id);
  if (!had) return NOOP;

  idx.tagIndex.delete(id);
  for (const [taskId, tagIds] of idx.taskTagIndex) {
    if (tagIds.delete(id)) {
      rewriteTaskFile(idx, taskId);
    }
    if (tagIds.size === 0) idx.taskTagIndex.delete(taskId);
  }
  persistTags(idx);
  return OK;
}

// ── Plugin Settings ──

export function loadPluginSettings(
  idx: MarkdownIndexes,
  pluginId: string,
): PluginSettingsRow | undefined {
  return idx.pluginSettingsMap.get(pluginId);
}

export function savePluginSettings(idx: MarkdownIndexes, pluginId: string, settings: string): void {
  // Validate pluginId to prevent path traversal
  if (!pluginId || !/^[a-z0-9][a-z0-9-]*[a-z0-9]$|^[a-z0-9]$/.test(pluginId)) {
    throw new StorageError(`Invalid plugin ID: ${pluginId}`);
  }

  const now = new Date().toISOString();
  const row: PluginSettingsRow = { pluginId, settings, updatedAt: now };
  idx.pluginSettingsMap.set(pluginId, row);

  const filePath = path.join(idx.basePath, "_plugins", `${pluginId}.yaml`);
  try {
    writeMarkdownFile(idx, filePath, YAML.stringify({ settings, updatedAt: now }));
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

// ── App Settings ──

export function getAppSetting(idx: MarkdownIndexes, key: string): AppSettingRow | undefined {
  return idx.appSettings.get(key);
}

export function setAppSetting(idx: MarkdownIndexes, key: string, value: string): void {
  const now = new Date().toISOString();
  idx.appSettings.set(key, { key, value, updatedAt: now });
  persistAppSettings(idx);
}

export function deleteAppSetting(idx: MarkdownIndexes, key: string): MutationResult {
  if (!idx.appSettings.has(key)) return NOOP;
  idx.appSettings.delete(key);
  persistAppSettings(idx);
  return OK;
}

// ── Chat Messages ──

export function listChatMessages(idx: MarkdownIndexes, sessionId: string): ChatMessageRow[] {
  return idx.chatMessages.get(sessionId) ?? [];
}

export function insertChatMessage(idx: MarkdownIndexes, msg: ChatMessageRow): MutationResult {
  safeMetadataPath(path.join(idx.basePath, "_chat"), msg.sessionId, ".yaml", "chat session ID");
  let messages = idx.chatMessages.get(msg.sessionId);
  if (!messages) {
    messages = [];
    idx.chatMessages.set(msg.sessionId, messages);
  }
  messages.push(msg);
  persistChatSession(idx, msg.sessionId);
  return OK;
}

export function deleteChatSession(idx: MarkdownIndexes, sessionId: string): MutationResult {
  assertSafeMarkdownId(sessionId, "chat session ID");
  const filePath = idx.chatSessionPaths.get(sessionId);
  const changes = idx.chatMessages.get(sessionId)?.length ?? 0;
  idx.chatMessages.delete(sessionId);

  if (filePath) {
    try {
      deleteMarkdownFile(idx, filePath);
      idx.chatSessionPaths.delete(sessionId);
    } catch (err) {
      throw new StorageError(`delete ${filePath}`, err instanceof Error ? err : undefined);
    }
  }
  return { changes };
}

export function getLatestSessionId(idx: MarkdownIndexes): { sessionId: string } | undefined {
  let latest: { sessionId: string; time: string } | undefined;
  for (const [sessionId, messages] of idx.chatMessages) {
    if (messages.length === 0) continue;
    const lastMsg = messages[messages.length - 1];
    if (!latest || lastMsg.createdAt > latest.time) {
      latest = { sessionId, time: lastMsg.createdAt };
    }
  }
  return latest ? { sessionId: latest.sessionId } : undefined;
}

export function listChatSessions(idx: MarkdownIndexes): ChatSessionInfo[] {
  const sessions: ChatSessionInfo[] = [];
  for (const [sessionId, messages] of idx.chatMessages) {
    if (messages.length === 0) continue;
    const override = getAppSetting(idx, `chat_session_title:${sessionId}`);
    let title = override?.value ?? "";
    if (!title) {
      const firstUserMsg = messages.find((m) => m.role === "user");
      title = firstUserMsg?.content?.slice(0, 40) ?? "New chat";
    }
    sessions.push({
      sessionId,
      title,
      createdAt: messages[0].createdAt,
      messageCount: messages.length,
    });
  }
  sessions.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return sessions;
}

export function renameChatSession(idx: MarkdownIndexes, sessionId: string, title: string): void {
  setAppSetting(idx, `chat_session_title:${sessionId}`, title);
}

// ── Plugin Permissions ──

export function getPluginPermissions(idx: MarkdownIndexes, pluginId: string): string[] | null {
  return idx.pluginPermissions.get(pluginId) ?? null;
}

export function setPluginPermissions(
  idx: MarkdownIndexes,
  pluginId: string,
  permissions: string[],
): void {
  idx.pluginPermissions.set(pluginId, permissions);
  persistPluginPermissions(idx);
}

export function deletePluginPermissions(idx: MarkdownIndexes, pluginId: string): MutationResult {
  if (!idx.pluginPermissions.has(pluginId)) return NOOP;
  idx.pluginPermissions.delete(pluginId);
  persistPluginPermissions(idx);
  return OK;
}

// ── Task Templates ──

export function listTemplates(idx: MarkdownIndexes): TemplateRow[] {
  return Array.from(idx.templateIndex.values());
}

export function getTemplate(idx: MarkdownIndexes, id: string): TemplateRow | undefined {
  return idx.templateIndex.get(id);
}

export function insertTemplate(idx: MarkdownIndexes, template: TemplateRow): MutationResult {
  if (idx.templateIndex.has(template.id)) {
    throw new StorageError(`Template "${template.id}" already exists`);
  }
  if (template.projectId && !idx.projectIndex.has(template.projectId)) {
    throw new StorageError(`Project "${template.projectId}" not found for template`);
  }
  idx.templateIndex.set(template.id, template);
  persistTemplates(idx);
  return OK;
}

export function updateTemplate(
  idx: MarkdownIndexes,
  id: string,
  data: Partial<TemplateRow>,
): MutationResult {
  const existing = idx.templateIndex.get(id);
  if (!existing) return NOOP;
  const next = { ...existing, ...data };
  if (next.projectId && !idx.projectIndex.has(next.projectId)) {
    throw new StorageError(`Project "${next.projectId}" not found for template`);
  }
  idx.templateIndex.set(id, next);
  persistTemplates(idx);
  return OK;
}

export function deleteTemplate(idx: MarkdownIndexes, id: string): MutationResult {
  if (!idx.templateIndex.has(id)) return NOOP;
  idx.templateIndex.delete(id);
  persistTemplates(idx);
  return OK;
}

// ── Sections ──

export function listSections(idx: MarkdownIndexes, projectId: string): SectionRow[] {
  return Array.from(idx.sectionIndex.values()).filter((s) => s.projectId === projectId);
}

export function getSection(idx: MarkdownIndexes, id: string): SectionRow | undefined {
  return idx.sectionIndex.get(id);
}

export function insertSection(idx: MarkdownIndexes, section: SectionRow): MutationResult {
  if (idx.sectionIndex.has(section.id)) {
    throw new StorageError(`Section "${section.id}" already exists`);
  }
  if (!idx.projectIndex.has(section.projectId)) {
    throw new StorageError(`Project "${section.projectId}" not found for section`);
  }
  idx.sectionIndex.set(section.id, section);
  persistSections(idx);
  return OK;
}

export function updateSection(
  idx: MarkdownIndexes,
  id: string,
  data: Partial<SectionRow>,
): MutationResult {
  const existing = idx.sectionIndex.get(id);
  if (!existing) return NOOP;
  const next = { ...existing, ...data };
  if (!idx.projectIndex.has(next.projectId)) {
    throw new StorageError(`Project "${next.projectId}" not found for section`);
  }
  idx.sectionIndex.set(id, next);
  persistSections(idx);
  return OK;
}

export function deleteSection(idx: MarkdownIndexes, id: string): MutationResult {
  if (!idx.sectionIndex.has(id)) return NOOP;
  idx.sectionIndex.delete(id);
  // Clear sectionId on tasks that referenced this section
  for (const [taskId, entry] of idx.taskIndex) {
    if (entry.row.sectionId === id) {
      updateTask(idx, taskId, { sectionId: null });
    }
  }
  persistSections(idx);
  return OK;
}

// ── Task Comments ──

export function listTaskComments(idx: MarkdownIndexes, taskId: string): TaskCommentRow[] {
  return (idx.taskCommentIndex.get(taskId) ?? [])
    .map((comment) => ({ ...comment }))
    .sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
    );
}

export function getTaskComment(idx: MarkdownIndexes, id: string): TaskCommentRow | undefined {
  for (const comments of idx.taskCommentIndex.values()) {
    const comment = comments.find((candidate) => candidate.id === id);
    if (comment) return { ...comment };
  }
  return undefined;
}

export function insertTaskComment(idx: MarkdownIndexes, comment: TaskCommentRow): MutationResult {
  if (!idx.taskIndex.has(comment.taskId)) {
    throw new StorageError(`task not found for comment metadata: ${comment.taskId}`);
  }
  if (getTaskComment(idx, comment.id)) {
    throw new StorageError(`task comment already exists: ${comment.id}`);
  }
  let comments = idx.taskCommentIndex.get(comment.taskId);
  if (!comments) {
    comments = [];
    idx.taskCommentIndex.set(comment.taskId, comments);
  }
  comments.push(comment);
  persistTaskMeta(idx, comment.taskId);
  return OK;
}

export function updateTaskComment(
  idx: MarkdownIndexes,
  id: string,
  data: Partial<TaskCommentRow>,
): MutationResult {
  for (const [taskId, comments] of idx.taskCommentIndex) {
    const i = comments.findIndex((c) => c.id === id);
    if (i >= 0) {
      comments[i] = { ...comments[i], ...data };
      persistTaskMeta(idx, taskId);
      return OK;
    }
  }
  return NOOP;
}

export function deleteTaskComment(idx: MarkdownIndexes, id: string): MutationResult {
  for (const [taskId, comments] of idx.taskCommentIndex) {
    const i = comments.findIndex((c) => c.id === id);
    if (i >= 0) {
      comments.splice(i, 1);
      persistTaskMeta(idx, taskId);
      return OK;
    }
  }
  return NOOP;
}

// ── Task Activity ──

export function listTaskActivity(idx: MarkdownIndexes, taskId: string): TaskActivityRow[] {
  return (idx.taskActivityIndex.get(taskId) ?? [])
    .map((activity) => ({ ...activity }))
    .sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
    );
}

export function getTaskActivity(idx: MarkdownIndexes, id: string): TaskActivityRow | undefined {
  for (const activities of idx.taskActivityIndex.values()) {
    const activity = activities.find((candidate) => candidate.id === id);
    if (activity) return { ...activity };
  }
  return undefined;
}

export function insertTaskActivity(
  idx: MarkdownIndexes,
  activity: TaskActivityRow,
): MutationResult {
  if (!idx.taskIndex.has(activity.taskId)) {
    throw new StorageError(`task not found for activity metadata: ${activity.taskId}`);
  }
  if (getTaskActivity(idx, activity.id)) {
    throw new StorageError(`task activity already exists: ${activity.id}`);
  }
  let activities = idx.taskActivityIndex.get(activity.taskId);
  if (!activities) {
    activities = [];
    idx.taskActivityIndex.set(activity.taskId, activities);
  }
  activities.push(activity);
  persistTaskMeta(idx, activity.taskId);
  return OK;
}

export function deleteTaskActivity(idx: MarkdownIndexes, id: string): MutationResult {
  for (const [taskId, activities] of idx.taskActivityIndex) {
    const index = activities.findIndex((activity) => activity.id === id);
    if (index >= 0) {
      activities.splice(index, 1);
      persistTaskMeta(idx, taskId);
      return OK;
    }
  }
  return NOOP;
}

// ── Daily Stats ──

export function getDailyStat(idx: MarkdownIndexes, date: string): DailyStatRow | undefined {
  return idx.dailyStatIndex.get(date);
}

export function upsertDailyStat(idx: MarkdownIndexes, stat: DailyStatRow): MutationResult {
  idx.dailyStatIndex.set(stat.date, stat);
  persistDailyStats(idx);
  return OK;
}

export function listDailyStats(
  idx: MarkdownIndexes,
  startDate: string,
  endDate: string,
): DailyStatRow[] {
  const results: DailyStatRow[] = [];
  for (const stat of idx.dailyStatIndex.values()) {
    if (stat.date >= startDate && stat.date <= endDate) {
      results.push(stat);
    }
  }
  return results.sort((a, b) => a.date.localeCompare(b.date));
}

// ── Task Relations ──

export function listTaskRelations(idx: MarkdownIndexes): TaskRelationRow[] {
  return [...idx.taskRelationList];
}

export function getTaskRelations(idx: MarkdownIndexes, taskId: string): TaskRelationRow[] {
  return idx.taskRelationList.filter((r) => r.taskId === taskId || r.relatedTaskId === taskId);
}

export function insertTaskRelation(
  idx: MarkdownIndexes,
  relation: TaskRelationRow,
): MutationResult {
  if (!idx.taskIndex.has(relation.taskId)) {
    throw new StorageError(`Task "${relation.taskId}" not found for relation`);
  }
  if (!idx.taskIndex.has(relation.relatedTaskId)) {
    throw new StorageError(`Related task "${relation.relatedTaskId}" not found for relation`);
  }
  const exists = idx.taskRelationList.some(
    (existing) =>
      existing.taskId === relation.taskId && existing.relatedTaskId === relation.relatedTaskId,
  );
  if (exists) {
    throw new StorageError(
      `Task relation "${relation.taskId}" -> "${relation.relatedTaskId}" already exists`,
    );
  }
  idx.taskRelationList.push({ ...relation });
  persistTaskRelations(idx);
  return OK;
}

export function deleteTaskRelation(
  idx: MarkdownIndexes,
  taskId: string,
  relatedTaskId: string,
): MutationResult {
  const i = idx.taskRelationList.findIndex(
    (r) => r.taskId === taskId && r.relatedTaskId === relatedTaskId,
  );
  if (i < 0) return NOOP;
  idx.taskRelationList.splice(i, 1);
  persistTaskRelations(idx);
  return OK;
}

export function deleteAllTaskRelations(idx: MarkdownIndexes, taskId: string): MutationResult {
  const before = idx.taskRelationList.length;
  idx.taskRelationList = idx.taskRelationList.filter(
    (r) => r.taskId !== taskId && r.relatedTaskId !== taskId,
  );
  const removed = before - idx.taskRelationList.length;
  if (removed > 0) persistTaskRelations(idx);
  return { changes: removed };
}

// ── AI Memories ──

export function listAiMemories(idx: MarkdownIndexes): AiMemoryRow[] {
  return Array.from(idx.aiMemoryIndex.values());
}

export function insertAiMemory(idx: MarkdownIndexes, row: AiMemoryRow): MutationResult {
  if (idx.aiMemoryIndex.has(row.id)) {
    throw new StorageError(`AI memory "${row.id}" already exists`);
  }
  idx.aiMemoryIndex.set(row.id, row);
  persistAiMemories(idx);
  return OK;
}

export function updateAiMemory(
  idx: MarkdownIndexes,
  id: string,
  content: string,
  category: AiMemoryRow["category"],
): MutationResult {
  const existing = idx.aiMemoryIndex.get(id);
  if (!existing) return NOOP;
  idx.aiMemoryIndex.set(id, {
    ...existing,
    content,
    category,
    updatedAt: new Date().toISOString(),
  });
  persistAiMemories(idx);
  return OK;
}

export function deleteAiMemory(idx: MarkdownIndexes, id: string): MutationResult {
  if (!idx.aiMemoryIndex.has(id)) return NOOP;
  idx.aiMemoryIndex.delete(id);
  persistAiMemories(idx);
  return OK;
}
