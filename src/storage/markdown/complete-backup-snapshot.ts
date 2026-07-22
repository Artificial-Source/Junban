import path from "node:path";
import YAML from "yaml";
import type { CompleteBackupSnapshotRestoreOptions, MutationResult } from "../interface.js";
import type { StorageMigrationSnapshot } from "../storage-snapshot.js";
import * as projectOps from "./project-ops.js";
import * as taskOps from "./task-ops.js";
import { operationReceiptKey } from "./operation-receipt-ops.js";
import {
  persistAiMemories,
  persistAppSettings,
  persistChatSession,
  persistDailyStats,
  persistOperationReceipts,
  persistReminders,
  persistSections,
  persistTags,
  persistTaskMeta,
  persistTaskRelations,
  persistTemplates,
} from "./persistence.js";
import { writeMarkdownFile } from "./private-persistence.js";
import type { MarkdownIndexes } from "./types.js";

function restored(
  options: CompleteBackupSnapshotRestoreOptions,
  category: Parameters<NonNullable<CompleteBackupSnapshotRestoreOptions["onRecordRestored"]>>[0],
  count: number,
): void {
  options.onRecordRestored?.(category, count);
}

/** Conservative upper bound for recognized user files introduced into a restore-ready vault. */
export function completeBackupRecognizedFileCount(snapshot: StorageMigrationSnapshot): number {
  const chatSessions = new Set(snapshot.chatMessages.map((row) => row.sessionId)).size;
  const taskMetadataOwners = new Set([
    ...snapshot.taskComments.map((row) => row.taskId),
    ...snapshot.taskActivity.map((row) => row.taskId),
  ]).size;
  return (
    snapshot.projects.length +
    snapshot.tasks.length +
    snapshot.pluginSettings.length +
    chatSessions +
    taskMetadataOwners +
    (snapshot.tags.length > 0 ? 1 : 0) +
    (snapshot.appSettings.length > 0 ? 1 : 0) +
    (snapshot.templates.length > 0 ? 1 : 0) +
    (snapshot.sections.length > 0 ? 1 : 0) +
    (snapshot.taskRelations.length > 0 ? 1 : 0) +
    (snapshot.dailyStats.length > 0 ? 1 : 0) +
    (snapshot.aiMemories.length > 0 ? 1 : 0) +
    (snapshot.reminderOccurrences.length > 0 ? 1 : 0)
    // _operation_receipts.json is bounded reserved metadata and capacity-exempt.
  );
}

/** Copy a normalized complete-backup snapshot inside the caller's Markdown journal. */
export function restoreMarkdownCompleteBackupSnapshot(
  idx: MarkdownIndexes,
  snapshot: StorageMigrationSnapshot,
  options: CompleteBackupSnapshotRestoreOptions = {},
): MutationResult {
  let count = 0;
  for (const project of snapshot.projects) {
    projectOps.insertProject(idx, { ...project, parentId: null });
    count += 1;
    restored(options, "projects", count);
  }
  for (const project of snapshot.projects) {
    if (project.parentId !== null)
      projectOps.updateProject(idx, project.id, { parentId: project.parentId });
  }

  count = 0;
  for (const tag of snapshot.tags) {
    idx.tagIndex.set(tag.id, { ...tag });
    count += 1;
    restored(options, "tags", count);
  }
  if (snapshot.tags.length > 0) persistTags(idx);

  count = 0;
  for (const section of snapshot.sections) {
    idx.sectionIndex.set(section.id, { ...section });
    count += 1;
    restored(options, "sections", count);
  }
  if (snapshot.sections.length > 0) persistSections(idx);

  count = 0;
  for (const relation of snapshot.taskTags) {
    let tags = idx.taskTagIndex.get(relation.taskId);
    if (!tags) {
      tags = new Set();
      idx.taskTagIndex.set(relation.taskId, tags);
    }
    tags.add(relation.tagId);
    count += 1;
    restored(options, "taskTags", count);
  }

  count = 0;
  for (const task of snapshot.tasks) {
    taskOps.insertTaskWithId(idx, { ...task, parentId: null });
    count += 1;
    restored(options, "tasks", count);
  }
  for (const task of snapshot.tasks) {
    if (task.parentId !== null) taskOps.updateTask(idx, task.id, { parentId: task.parentId });
  }

  count = 0;
  for (const setting of snapshot.pluginSettings) {
    idx.pluginSettingsMap.set(setting.pluginId, { ...setting });
    writeMarkdownFile(
      idx,
      path.join(idx.basePath, "_plugins", `${setting.pluginId}.yaml`),
      YAML.stringify({ settings: setting.settings, updatedAt: setting.updatedAt }),
    );
    count += 1;
    restored(options, "pluginSettings", count);
  }

  count = 0;
  for (const setting of snapshot.appSettings) {
    idx.appSettings.set(setting.key, { ...setting });
    count += 1;
    restored(options, "appSettings", count);
  }
  if (snapshot.appSettings.length > 0) persistAppSettings(idx);

  const chatSessions = new Map<string, typeof snapshot.chatMessages>();
  count = 0;
  for (const message of snapshot.chatMessages) {
    const messages = chatSessions.get(message.sessionId);
    if (messages) messages.push({ ...message });
    else chatSessions.set(message.sessionId, [{ ...message }]);
    count += 1;
    restored(options, "chatMessages", count);
  }
  for (const [sessionId, messages] of chatSessions) {
    idx.chatMessages.set(sessionId, messages);
    persistChatSession(idx, sessionId);
  }

  count = 0;
  for (const template of snapshot.templates) {
    idx.templateIndex.set(template.id, { ...template });
    count += 1;
    restored(options, "templates", count);
  }
  if (snapshot.templates.length > 0) persistTemplates(idx);

  const taskMetaOwners = new Set<string>();
  count = 0;
  for (const comment of snapshot.taskComments) {
    let comments = idx.taskCommentIndex.get(comment.taskId);
    if (!comments) {
      comments = [];
      idx.taskCommentIndex.set(comment.taskId, comments);
    }
    const row = { ...comment };
    comments.push(row);
    idx.taskCommentIdentityIndex.set(row.id, row);
    taskMetaOwners.add(row.taskId);
    count += 1;
    restored(options, "taskComments", count);
  }

  count = 0;
  for (const activity of snapshot.taskActivity) {
    let activities = idx.taskActivityIndex.get(activity.taskId);
    if (!activities) {
      activities = [];
      idx.taskActivityIndex.set(activity.taskId, activities);
    }
    const row = { ...activity };
    activities.push(row);
    idx.taskActivityIdentityIndex.set(row.id, row);
    taskMetaOwners.add(row.taskId);
    count += 1;
    restored(options, "taskActivity", count);
  }
  for (const taskId of taskMetaOwners) persistTaskMeta(idx, taskId);

  idx.taskRelationList = snapshot.taskRelations.map((row) => ({ ...row }));
  snapshot.taskRelations.forEach((_row, index) => restored(options, "taskRelations", index + 1));
  if (snapshot.taskRelations.length > 0) persistTaskRelations(idx);

  count = 0;
  for (const stat of snapshot.dailyStats) {
    idx.dailyStatIndex.set(stat.date, { ...stat });
    count += 1;
    restored(options, "dailyStats", count);
  }
  if (snapshot.dailyStats.length > 0) persistDailyStats(idx);

  count = 0;
  for (const memory of snapshot.aiMemories) {
    idx.aiMemoryIndex.set(memory.id, { ...memory });
    count += 1;
    restored(options, "aiMemories", count);
  }
  if (snapshot.aiMemories.length > 0) persistAiMemories(idx);

  count = 0;
  for (const occurrence of snapshot.reminderOccurrences) {
    idx.reminderOccurrenceIndex.set(occurrence.id, { ...occurrence });
    count += 1;
    restored(options, "reminderOccurrences", count);
  }
  if (snapshot.reminderOccurrences.length > 0) persistReminders(idx);

  count = 0;
  for (const receipt of snapshot.operationReceipts) {
    idx.operationReceiptIndex.set(operationReceiptKey(receipt.operation, receipt.identity), {
      ...receipt,
    });
    count += 1;
    restored(options, "operationReceipts", count);
  }
  idx.operationReceiptAuthority = { ...snapshot.operationReceiptAuthority };
  persistOperationReceipts(idx);
  restored(options, "operationReceiptAuthority", 1);

  if (options.restoreAuthority) {
    if (options.restoreAuthority.key !== "complete_backup_restore_authority") {
      throw new Error("Complete backup restore authority key is invalid");
    }
    idx.appSettings.set(options.restoreAuthority.key, { ...options.restoreAuthority });
    persistAppSettings(idx);
    restored(options, "restoreAuthority", 1);
  }

  return {
    changes:
      snapshot.tasks.length +
      snapshot.projects.length +
      snapshot.tags.length +
      snapshot.taskTags.length +
      snapshot.pluginSettings.length +
      snapshot.appSettings.length +
      snapshot.chatMessages.length +
      snapshot.templates.length +
      snapshot.sections.length +
      snapshot.taskComments.length +
      snapshot.taskActivity.length +
      snapshot.taskRelations.length +
      snapshot.dailyStats.length +
      snapshot.aiMemories.length +
      snapshot.reminderOccurrences.length +
      snapshot.operationReceipts.length +
      1 +
      (options.restoreAuthority ? 1 : 0),
  };
}
