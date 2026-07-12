import fs from "node:fs";
import path from "node:path";
import { StorageError } from "../core/errors.js";
import { recordDiagnostic } from "../utils/diagnostics.js";
import { createLogger } from "../utils/logger.js";
import type { MarkdownIndexes } from "./markdown/types.js";
import type {
  IStorage,
  TaskRow,
  ProjectRow,
  TagRow,
  TaskTagJoin,
  TaskStorageFilter,
  PluginSettingsRow,
  AppSettingRow,
  ChatMessageRow,
  ChatSessionInfo,
  TemplateRow,
  SectionRow,
  TaskCommentRow,
  TaskActivityRow,
  DailyStatRow,
  TaskRelationRow,
  AiMemoryRow,
  MutationResult,
} from "./interface.js";
import * as taskOps from "./markdown/task-ops.js";
import * as projectOps from "./markdown/project-ops.js";
import * as metadataOps from "./markdown/metadata-ops.js";
import { prepareMarkdownStorage, writeMarkdownFile } from "./markdown/private-persistence.js";
import {
  loadTags,
  loadProjects,
  loadTasks,
  loadAppSettings,
  loadPluginData,
  loadChatData,
  loadTemplates,
  loadSections,
  loadDailyStatsFile,
  loadTaskMeta,
  loadTaskRelations,
  loadAiMemories,
  validateLoadedIntegrity,
} from "./markdown/persistence.js";

const logger = createLogger("storage-md");

type RollbackArtifact = {
  filePath: string;
  name: string;
  mtimeMs: number;
};

function cleanupRollbackArtifacts(artifacts: RollbackArtifact[], skipPath?: string): void {
  for (const artifact of artifacts) {
    if (artifact.filePath === skipPath) continue;
    fs.rmSync(artifact.filePath, { recursive: true, force: true });
  }
}

function recoverArtifact(
  basePath: string,
  artifacts: RollbackArtifact[],
  candidate: RollbackArtifact,
  description: string,
): void {
  logger.warn(`Recovering markdown storage from ${description}`, {
    basePath,
    artifact: candidate.filePath,
    replacedLivePath: fs.existsSync(basePath),
  });
  recordDiagnostic("storage", `Recovering markdown storage from ${description}`, {
    basePath,
    artifact: candidate.filePath,
    replacedLivePath: fs.existsSync(basePath),
  });

  const failedPath = `${basePath}.failed-recovery-${process.pid}-${Date.now()}`;
  if (fs.existsSync(basePath)) {
    fs.renameSync(basePath, failedPath);
  }
  fs.renameSync(candidate.filePath, basePath);

  cleanupRollbackArtifacts(artifacts, candidate.filePath);
  fs.rmSync(failedPath, { recursive: true, force: true });
}

function readTransactionMarker(markerPath: string): { hadBasePath?: boolean } | undefined {
  try {
    return JSON.parse(fs.readFileSync(markerPath, "utf-8")) as { hadBasePath?: boolean };
  } catch {
    return undefined;
  }
}

function recoverRollbackArtifacts(basePath: string): void {
  try {
    const baseStats = fs.lstatSync(basePath);
    if (baseStats.isSymbolicLink()) {
      throw new StorageError(`refuse symbolic-link markdown storage root ${basePath}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }

  const parent = path.dirname(basePath);
  const baseName = path.basename(basePath);
  let parentStats: fs.Stats;
  try {
    parentStats = fs.lstatSync(parent);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }
  if (parentStats.isSymbolicLink()) {
    throw new StorageError(`refuse symbolic-link markdown storage parent ${parent}`);
  }
  if (!parentStats.isDirectory()) return;

  const restorePrefix = `${baseName}.restore-`;
  const rollbackPrefix = `${baseName}.rollback-`;
  const failedPrefix = `${baseName}.failed-`;
  const transactionPrefix = `${baseName}.transaction-`;

  const artifacts = fs
    .readdirSync(parent)
    .filter(
      (name) =>
        name.startsWith(restorePrefix) ||
        name.startsWith(rollbackPrefix) ||
        name.startsWith(failedPrefix) ||
        name.startsWith(transactionPrefix),
    )
    .map((name) => {
      const filePath = path.join(parent, name);
      const stats = fs.lstatSync(filePath);
      if (stats.isSymbolicLink()) {
        throw new StorageError(`refuse symbolic-link markdown recovery artifact ${filePath}`);
      }
      return { filePath, name, mtimeMs: stats.mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  const transactionMarker = artifacts.find((artifact) =>
    artifact.name.startsWith(transactionPrefix),
  );
  if (transactionMarker) {
    const suffix = transactionMarker.name.slice(transactionPrefix.length);
    const rollbackPath = path.join(parent, `${rollbackPrefix}${suffix}`);
    const rollbackCandidate = artifacts.find((artifact) => artifact.filePath === rollbackPath);

    if (rollbackCandidate) {
      recoverArtifact(basePath, artifacts, rollbackCandidate, "in-progress transaction rollback");
      return;
    }

    const marker = readTransactionMarker(transactionMarker.filePath);
    if (marker?.hadBasePath !== false) {
      logger.warn("Ignoring interrupted markdown transaction without rollback backup", {
        basePath,
        marker: transactionMarker.filePath,
      });
      recordDiagnostic(
        "storage",
        "Ignoring interrupted markdown transaction without rollback backup",
        {
          basePath,
          marker: transactionMarker.filePath,
        },
      );
      cleanupRollbackArtifacts(artifacts);
      return;
    }

    logger.warn("Cleaning partial markdown storage from interrupted transaction", {
      basePath,
      marker: transactionMarker.filePath,
    });
    recordDiagnostic("storage", "Cleaning partial markdown storage from interrupted transaction", {
      basePath,
      marker: transactionMarker.filePath,
    });
    fs.rmSync(basePath, { recursive: true, force: true });
    cleanupRollbackArtifacts(artifacts);
    return;
  }

  const restoreCandidate = artifacts.find((artifact) => artifact.name.startsWith(restorePrefix));
  if (restoreCandidate) {
    recoverArtifact(basePath, artifacts, restoreCandidate, "restore artifact");
    return;
  }

  cleanupRollbackArtifacts(artifacts);
}

/**
 * Markdown storage backend — stores tasks as .md files with YAML frontmatter.
 * Reads are served from in-memory indexes; writes update both index and disk.
 */
export class MarkdownBackend implements IStorage {
  private idx: MarkdownIndexes;

  constructor(basePath: string, privateFiles = true) {
    this.idx = {
      basePath,
      privateFiles,
      taskIndex: new Map(),
      projectIndex: new Map(),
      tagIndex: new Map(),
      taskTagIndex: new Map(),
      appSettings: new Map(),
      pluginSettingsMap: new Map(),
      pluginPermissions: new Map(),
      chatMessages: new Map(),
      templateIndex: new Map(),
      sectionIndex: new Map(),
      taskCommentIndex: new Map(),
      taskActivityIndex: new Map(),
      dailyStatIndex: new Map(),
      taskRelationList: [],
      aiMemoryIndex: new Map(),
    };
  }

  /** Scan directory tree, parse all files, build in-memory indexes. */
  initialize(): void {
    logger.info("Initializing markdown backend", { basePath: this.idx.basePath });
    recoverRollbackArtifacts(this.idx.basePath);
    try {
      prepareMarkdownStorage(this.idx);
    } catch (err) {
      throw new StorageError(
        `prepare private markdown storage ${this.idx.basePath}`,
        err instanceof Error ? err : undefined,
      );
    }

    loadTags(this.idx);
    loadProjects(this.idx);
    loadTasks(this.idx);
    loadAppSettings(this.idx);
    loadPluginData(this.idx);
    loadChatData(this.idx);
    loadTemplates(this.idx);
    loadSections(this.idx);
    loadDailyStatsFile(this.idx);
    loadTaskMeta(this.idx);
    loadTaskRelations(this.idx);
    loadAiMemories(this.idx);
    validateLoadedIntegrity(this.idx);

    logger.info("Markdown backend ready", {
      tasks: this.idx.taskIndex.size,
      projects: this.idx.projectIndex.size,
      tags: this.idx.tagIndex.size,
    });
  }

  // ── Tasks ──

  listTasks(): TaskRow[] {
    return taskOps.listTasks(this.idx);
  }

  listTasksFiltered(filter: TaskStorageFilter): TaskRow[] {
    return taskOps.listTasksFiltered(this.idx, filter);
  }

  getTask(id: string): TaskRow[] {
    return taskOps.getTask(this.idx, id);
  }

  insertTask(task: TaskRow): MutationResult {
    return taskOps.insertTask(this.idx, task);
  }

  insertTaskWithId(task: TaskRow): MutationResult {
    return taskOps.insertTaskWithId(this.idx, task);
  }

  updateTask(id: string, data: Partial<TaskRow>): MutationResult {
    return taskOps.updateTask(this.idx, id, data);
  }

  deleteTask(id: string): MutationResult {
    return taskOps.deleteTask(this.idx, id);
  }

  deleteManyTasks(ids: string[]): MutationResult {
    return taskOps.deleteManyTasks(this.idx, ids);
  }

  updateManyTasks(ids: string[], data: Partial<TaskRow>): MutationResult {
    return taskOps.updateManyTasks(this.idx, ids, data);
  }

  listTasksDueForReminder(beforeTime: string): TaskRow[] {
    return taskOps.listTasksDueForReminder(this.idx, beforeTime);
  }

  listTasksByParent(parentId: string): TaskRow[] {
    return taskOps.listTasksByParent(this.idx, parentId);
  }

  // ── Task-Tag Relations ──

  getTaskTags(taskId: string): TaskTagJoin[] {
    return taskOps.getTaskTags(this.idx, taskId);
  }

  getTaskTagsByTaskIds(taskIds: string[]): TaskTagJoin[] {
    return taskOps.getTaskTagsByTaskIds(this.idx, taskIds);
  }

  insertTaskTag(taskId: string, tagId: string): MutationResult {
    return taskOps.insertTaskTag(this.idx, taskId, tagId);
  }

  deleteTaskTags(taskId: string): MutationResult {
    return taskOps.deleteTaskTags(this.idx, taskId);
  }

  listAllTaskTags(): TaskTagJoin[] {
    return taskOps.listAllTaskTags(this.idx);
  }

  deleteManyTaskTags(taskIds: string[]): MutationResult {
    return taskOps.deleteManyTaskTags(this.idx, taskIds);
  }

  // ── Projects ──

  listProjects(): ProjectRow[] {
    return projectOps.listProjects(this.idx);
  }

  getProject(id: string): ProjectRow[] {
    return projectOps.getProject(this.idx, id);
  }

  getProjectByName(name: string): ProjectRow[] {
    return projectOps.getProjectByName(this.idx, name);
  }

  insertProject(project: ProjectRow): MutationResult {
    return projectOps.insertProject(this.idx, project);
  }

  updateProject(id: string, data: Partial<ProjectRow>): MutationResult {
    return projectOps.updateProject(this.idx, id, data);
  }

  deleteProject(id: string): MutationResult {
    return projectOps.deleteProject(this.idx, id);
  }

  // ── Tags ──

  listTags(): TagRow[] {
    return metadataOps.listTags(this.idx);
  }

  getTagByName(name: string): TagRow[] {
    return metadataOps.getTagByName(this.idx, name);
  }

  insertTag(tag: TagRow): MutationResult {
    return metadataOps.insertTag(this.idx, tag);
  }

  deleteTag(id: string): MutationResult {
    return metadataOps.deleteTag(this.idx, id);
  }

  // ── Plugin Settings ──

  loadPluginSettings(pluginId: string): PluginSettingsRow | undefined {
    return metadataOps.loadPluginSettings(this.idx, pluginId);
  }

  savePluginSettings(pluginId: string, settings: string): void {
    metadataOps.savePluginSettings(this.idx, pluginId, settings);
  }

  // ── App Settings ──

  getAppSetting(key: string): AppSettingRow | undefined {
    return metadataOps.getAppSetting(this.idx, key);
  }

  listAllAppSettings(): AppSettingRow[] {
    return Array.from(this.idx.appSettings.values());
  }

  setAppSetting(key: string, value: string): void {
    metadataOps.setAppSetting(this.idx, key, value);
  }

  deleteAppSetting(key: string): MutationResult {
    return metadataOps.deleteAppSetting(this.idx, key);
  }

  // ── Chat Messages ──

  listChatMessages(sessionId: string): ChatMessageRow[] {
    return metadataOps.listChatMessages(this.idx, sessionId);
  }

  insertChatMessage(msg: ChatMessageRow): MutationResult {
    return metadataOps.insertChatMessage(this.idx, msg);
  }

  deleteChatSession(sessionId: string): MutationResult {
    return metadataOps.deleteChatSession(this.idx, sessionId);
  }

  getLatestSessionId(): { sessionId: string } | undefined {
    return metadataOps.getLatestSessionId(this.idx);
  }

  listChatSessions(): ChatSessionInfo[] {
    return metadataOps.listChatSessions(this.idx);
  }

  renameChatSession(sessionId: string, title: string): void {
    metadataOps.renameChatSession(this.idx, sessionId, title);
  }

  // ── Plugin Permissions ──

  getPluginPermissions(pluginId: string): string[] | null {
    return metadataOps.getPluginPermissions(this.idx, pluginId);
  }

  setPluginPermissions(pluginId: string, permissions: string[]): void {
    metadataOps.setPluginPermissions(this.idx, pluginId, permissions);
  }

  deletePluginPermissions(pluginId: string): MutationResult {
    return metadataOps.deletePluginPermissions(this.idx, pluginId);
  }

  // ── Task Templates ──

  listTemplates(): TemplateRow[] {
    return metadataOps.listTemplates(this.idx);
  }

  getTemplate(id: string): TemplateRow | undefined {
    return metadataOps.getTemplate(this.idx, id);
  }

  insertTemplate(template: TemplateRow): MutationResult {
    return metadataOps.insertTemplate(this.idx, template);
  }

  updateTemplate(id: string, data: Partial<TemplateRow>): MutationResult {
    return metadataOps.updateTemplate(this.idx, id, data);
  }

  deleteTemplate(id: string): MutationResult {
    return metadataOps.deleteTemplate(this.idx, id);
  }

  // ── Sections ──

  listSections(projectId: string): SectionRow[] {
    return metadataOps.listSections(this.idx, projectId);
  }

  getSection(id: string): SectionRow | undefined {
    return metadataOps.getSection(this.idx, id);
  }

  insertSection(section: SectionRow): MutationResult {
    return metadataOps.insertSection(this.idx, section);
  }

  updateSection(id: string, data: Partial<SectionRow>): MutationResult {
    return metadataOps.updateSection(this.idx, id, data);
  }

  deleteSection(id: string): MutationResult {
    return metadataOps.deleteSection(this.idx, id);
  }

  // ── Task Comments ──

  listTaskComments(taskId: string): TaskCommentRow[] {
    return metadataOps.listTaskComments(this.idx, taskId);
  }

  insertTaskComment(comment: TaskCommentRow): MutationResult {
    return metadataOps.insertTaskComment(this.idx, comment);
  }

  updateTaskComment(id: string, data: Partial<TaskCommentRow>): MutationResult {
    return metadataOps.updateTaskComment(this.idx, id, data);
  }

  deleteTaskComment(id: string): MutationResult {
    return metadataOps.deleteTaskComment(this.idx, id);
  }

  // ── Task Activity ──

  listTaskActivity(taskId: string): TaskActivityRow[] {
    return metadataOps.listTaskActivity(this.idx, taskId);
  }

  insertTaskActivity(activity: TaskActivityRow): MutationResult {
    return metadataOps.insertTaskActivity(this.idx, activity);
  }

  // ── Daily Stats ──

  getDailyStat(date: string): DailyStatRow | undefined {
    return metadataOps.getDailyStat(this.idx, date);
  }

  upsertDailyStat(stat: DailyStatRow): MutationResult {
    return metadataOps.upsertDailyStat(this.idx, stat);
  }

  listDailyStats(startDate: string, endDate: string): DailyStatRow[] {
    return metadataOps.listDailyStats(this.idx, startDate, endDate);
  }

  // ── Task Relations ──

  listTaskRelations(): TaskRelationRow[] {
    return metadataOps.listTaskRelations(this.idx);
  }

  getTaskRelations(taskId: string): TaskRelationRow[] {
    return metadataOps.getTaskRelations(this.idx, taskId);
  }

  insertTaskRelation(relation: TaskRelationRow): MutationResult {
    return metadataOps.insertTaskRelation(this.idx, relation);
  }

  deleteTaskRelation(taskId: string, relatedTaskId: string): MutationResult {
    return metadataOps.deleteTaskRelation(this.idx, taskId, relatedTaskId);
  }

  deleteAllTaskRelations(taskId: string): MutationResult {
    return metadataOps.deleteAllTaskRelations(this.idx, taskId);
  }

  // ── AI Memories ──

  listAiMemories(): AiMemoryRow[] {
    return metadataOps.listAiMemories(this.idx);
  }

  insertAiMemory(row: AiMemoryRow): void {
    metadataOps.insertAiMemory(this.idx, row);
  }

  updateAiMemory(id: string, content: string, category: AiMemoryRow["category"]): void {
    metadataOps.updateAiMemory(this.idx, id, content, category);
  }

  deleteAiMemory(id: string): MutationResult {
    return metadataOps.deleteAiMemory(this.idx, id);
  }

  runInTransaction<T>(operation: () => T): T {
    const snapshot = structuredClone(this.idx) as MarkdownIndexes;
    const basePath = this.idx.basePath;
    const suffix = `${process.pid}-${Date.now()}`;
    const backupPath = `${basePath}.rollback-${suffix}`;
    const restorePath = `${basePath}.restore-${suffix}`;
    const failedPath = `${basePath}.failed-${suffix}`;
    const transactionMarkerPath = `${basePath}.transaction-${suffix}`;
    const hadBasePath = fs.existsSync(basePath);

    if (hadBasePath) {
      fs.cpSync(basePath, backupPath, { recursive: true });
    }
    writeMarkdownFile(this.idx, transactionMarkerPath, JSON.stringify({ hadBasePath }));

    try {
      const result = operation();
      fs.rmSync(transactionMarkerPath, { force: true });
      if (hadBasePath) fs.rmSync(backupPath, { recursive: true, force: true });
      return result;
    } catch (err) {
      this.idx = snapshot;
      let restored = false;
      try {
        if (hadBasePath) {
          // Prepare the full restore tree before moving the live tree aside; this
          // avoids the previous delete-then-copy data-loss window.
          fs.cpSync(backupPath, restorePath, { recursive: true });
          if (fs.existsSync(basePath)) fs.renameSync(basePath, failedPath);
          fs.renameSync(restorePath, basePath);
          restored = true;
        } else {
          fs.rmSync(basePath, { recursive: true, force: true });
          restored = true;
        }
      } finally {
        if (restored) {
          fs.rmSync(transactionMarkerPath, { force: true });
          if (hadBasePath) fs.rmSync(backupPath, { recursive: true, force: true });
          fs.rmSync(failedPath, { recursive: true, force: true });
          fs.rmSync(restorePath, { recursive: true, force: true });
        }
      }
      throw err;
    }
  }
}
