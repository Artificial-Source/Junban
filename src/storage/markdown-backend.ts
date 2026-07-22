import { createHash } from "node:crypto";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { MARKDOWN_VAULT_CAPACITY_ERROR_CODE, StorageError } from "../core/errors.js";
import { createLogger } from "../utils/logger.js";
import type {
  MarkdownGenerationCache,
  MarkdownIndexes,
  MarkdownRefreshMetrics,
} from "./markdown/types.js";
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
  ReminderClaimMutationResult,
  ReminderDeliveryDiagnostics,
  ReminderLeaseMutationResult,
  ReminderOccurrenceMutationResult,
  ReminderOccurrenceRow,
  ReminderReconcileResult,
  OperationReceiptRow,
  OperationReceiptAuthorityRow,
  CompleteBackupSnapshotRestoreOptions,
} from "./interface.js";
import * as taskOps from "./markdown/task-ops.js";
import * as projectOps from "./markdown/project-ops.js";
import * as metadataOps from "./markdown/metadata-ops.js";
import * as reminderOps from "./markdown/reminder-ops.js";
import * as operationReceiptOps from "./markdown/operation-receipt-ops.js";
import {
  prepareMarkdownStorage,
  validateMarkdownStorageReadOnly,
} from "./markdown/private-persistence.js";
import { legacyTaskFilename, slugify } from "./markdown-utils.js";
import {
  canonicalizeMarkdownVaultPath,
  validateMarkdownVaultPath,
  type MarkdownVaultPath,
} from "./markdown/vault-path.js";
import {
  beginMarkdownTransaction,
  commitMarkdownTransaction,
  getMarkdownTransactionMetrics,
  recoverMarkdownTransactions,
  rollbackMarkdownTransaction,
  type MarkdownTransaction,
  type MarkdownTransactionMetrics,
} from "./markdown/recovery.js";
import {
  assertMarkdownCapacity,
  countCapacityRecognizedFiles,
  MARKDOWN_RECOGNIZED_FILE_CEILING,
  markdownCapacityInfo,
  type MarkdownVaultCapacityInfo,
} from "./markdown/capacity.js";
import {
  initializeMarkdownTransactionCapacity,
  markdownTransactionRecognizedFiles,
} from "./markdown/capacity-transaction.js";
import type { StorageMigrationSnapshot } from "./storage-snapshot.js";
import {
  CompleteBackupError,
  assertCompleteBackupStorageSnapshot,
  isCompleteBackupRestoreReadySnapshot,
} from "./complete-backup.js";
import {
  completeBackupRecognizedFileCount,
  restoreMarkdownCompleteBackupSnapshot,
} from "./markdown/complete-backup-snapshot.js";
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
  loadReminders,
  loadReminderLease,
  loadOperationReceipts,
  validateLoadedIntegrity,
  finalizeMarkdownGenerationCache,
  migrateLegacyMetadataPaths,
  persistTaskMeta,
  persistTags,
  persistTaskRelations,
  persistReminders,
} from "./markdown/persistence.js";

const logger = createLogger("storage-md");

function findMarkdownCapacityError(error: unknown): unknown {
  let candidate = error;
  const seen = new Set<unknown>();
  while (candidate && !seen.has(candidate)) {
    seen.add(candidate);
    if (
      typeof candidate === "object" &&
      "code" in candidate &&
      candidate.code === MARKDOWN_VAULT_CAPACITY_ERROR_CODE
    ) {
      return candidate;
    }
    candidate =
      typeof candidate === "object" && "cause" in candidate
        ? (candidate as { cause?: unknown }).cause
        : undefined;
  }
  return undefined;
}

function createMarkdownIndexes(
  vaultPath: MarkdownVaultPath,
  privateFiles: boolean,
  transaction?: MarkdownTransaction,
  previousGeneration?: MarkdownGenerationCache,
): MarkdownIndexes {
  return {
    basePath: vaultPath.basePath,
    vaultPath,
    privateFiles,
    caseInsensitivePaths: vaultPath.caseInsensitive,
    transaction,
    generationCache: {
      generation: (previousGeneration?.generation ?? 0) + 1,
      files: new Map(),
      previousFiles: previousGeneration?.files,
      startedAt: performance.now(),
      parsedFiles: 0,
      hashedFiles: 0,
      cacheHits: 0,
    },
    taskIndex: new Map(),
    recurrenceSourceIndex: new Map(),
    taskCreationIdentityIndex: new Map(),
    operationReceiptIndex: new Map(),
    operationReceiptAuthority: {
      scope: "task-mutations",
      prunedThroughIssuedAt: 0,
      updatedAt: new Date(0).toISOString(),
    },
    projectIndex: new Map(),
    tagIndex: new Map(),
    taskTagIndex: new Map(),
    appSettings: new Map(),
    pluginSettingsMap: new Map(),
    pluginPermissions: new Map(),
    chatMessages: new Map(),
    chatSessionPaths: new Map(),
    templateIndex: new Map(),
    sectionIndex: new Map(),
    taskCommentIndex: new Map(),
    taskCommentIdentityIndex: new Map(),
    taskActivityIndex: new Map(),
    taskActivityIdentityIndex: new Map(),
    taskMetaPaths: new Map(),
    dailyStatIndex: new Map(),
    taskRelationList: [],
    pendingTaskFileRewrites: new Set(),
    pendingTaskMetaPersistence: new Set(),
    pendingTagsPersistence: false,
    pendingTaskRelationsPersistence: false,
    pendingRemindersPersistence: false,
    aiMemoryIndex: new Map(),
    reminderOccurrenceIndex: new Map(),
    reminderDeliveryLease: null,
    legacyReminderLeaseInAggregate: false,
  };
}

function migrateLegacyMarkdownPaths(idx: MarkdownIndexes): void {
  for (const [projectId, entry] of [...idx.projectIndex]) {
    const canonicalPath = projectOps.getCanonicalProjectPath(idx, entry.row);
    const legacyDirectoryName = slugify(entry.row.name) || entry.row.id;
    if (canonicalPath !== entry.dirPath && path.basename(entry.dirPath) === legacyDirectoryName) {
      projectOps.updateProject(idx, projectId, {});
    }
  }
  for (const [taskId, entry] of [...idx.taskIndex]) {
    const canonicalPath = taskOps.getCanonicalTaskPath(idx, entry.row);
    if (
      canonicalPath !== entry.filePath &&
      path.basename(entry.filePath) === legacyTaskFilename(entry.row.title, entry.row.id)
    ) {
      taskOps.updateTask(idx, taskId, {});
    }
  }
  migrateLegacyMetadataPaths(idx);
}

function flushMarkdownPendingPersistence(idx: MarkdownIndexes): void {
  for (const taskId of [...idx.pendingTaskFileRewrites]) {
    taskOps.rewriteTaskFile(idx, taskId);
    idx.pendingTaskFileRewrites.delete(taskId);
  }
  for (const taskId of [...idx.pendingTaskMetaPersistence]) {
    persistTaskMeta(idx, taskId);
    idx.pendingTaskMetaPersistence.delete(taskId);
  }
  if (idx.pendingTagsPersistence) {
    persistTags(idx);
    idx.pendingTagsPersistence = false;
  }
  if (idx.pendingTaskRelationsPersistence) {
    persistTaskRelations(idx);
    idx.pendingTaskRelationsPersistence = false;
  }
  if (idx.pendingRemindersPersistence) {
    persistReminders(idx);
    idx.pendingRemindersPersistence = false;
  }
}

function loadMarkdownIndexes(
  vaultPath: MarkdownVaultPath,
  privateFiles: boolean,
  transaction?: MarkdownTransaction,
  previousGeneration?: MarkdownGenerationCache,
  onRefreshMetrics?: (metrics: MarkdownRefreshMetrics) => void,
  readOnly = false,
): MarkdownIndexes {
  const idx = createMarkdownIndexes(vaultPath, privateFiles, transaction, previousGeneration);
  if (readOnly) validateMarkdownStorageReadOnly(idx);
  else prepareMarkdownStorage(idx);
  loadTags(idx);
  loadProjects(idx);
  loadTasks(idx);
  loadAppSettings(idx);
  loadPluginData(idx);
  loadChatData(idx);
  loadTemplates(idx);
  loadSections(idx);
  loadDailyStatsFile(idx);
  loadTaskMeta(idx);
  loadTaskRelations(idx);
  loadAiMemories(idx);
  loadReminders(idx);
  loadReminderLease(idx);
  loadOperationReceipts(idx);
  validateLoadedIntegrity(idx);
  const metrics = finalizeMarkdownGenerationCache(idx);
  try {
    onRefreshMetrics?.(metrics);
  } catch {
    // Diagnostics must never change storage semantics.
  }
  return idx;
}

/**
 * Markdown storage backend — stores tasks as .md files with YAML frontmatter.
 * Reads are served from in-memory indexes; writes update both index and disk.
 */
export type MarkdownBackendOptions = {
  /** Internal benchmark/diagnostic hook. Errors are ignored and never affect commits. */
  onTransactionMetrics?: (metrics: MarkdownTransactionMetrics) => void;
  /** Reports recognized-file cache generations and changed-file parsing work. */
  onRefreshMetrics?: (metrics: MarkdownRefreshMetrics) => void;
  /**
   * Test/portability override for metadata and physical vault path folding.
   * Defaults to true on Windows and is detected per target filesystem on macOS.
   */
  caseInsensitivePaths?: boolean;
  /** Internal regression-test override. It may only lower the supported production ceiling. */
  recognizedFileCeilingForTests?: number;
  /** Dedicated migration reader: never recovers, creates, repairs, migrates, or writes source paths. */
  readOnly?: boolean;
};

export type { MarkdownRefreshMetrics } from "./markdown/types.js";

export class MarkdownBackend implements IStorage {
  private _idx: MarkdownIndexes;
  private poisonError: StorageError | undefined;
  private writeDepth = 0;
  private readonly recognizedFileCeiling: number;

  private get idx(): MarkdownIndexes {
    if (this.poisonError) throw this.poisonError;
    return this._idx;
  }

  constructor(
    basePath: string,
    privateFiles = true,
    private readonly options: MarkdownBackendOptions = {},
  ) {
    const configuredCeiling = options.recognizedFileCeilingForTests;
    if (
      configuredCeiling !== undefined &&
      (!Number.isSafeInteger(configuredCeiling) || configuredCeiling < 0)
    ) {
      throw new TypeError("recognized Markdown file ceiling must be a non-negative integer");
    }
    this.recognizedFileCeiling = Math.min(
      configuredCeiling ?? MARKDOWN_RECOGNIZED_FILE_CEILING,
      MARKDOWN_RECOGNIZED_FILE_CEILING,
    );
    const vaultPath = canonicalizeMarkdownVaultPath(basePath, options.caseInsensitivePaths);
    this._idx = createMarkdownIndexes(vaultPath, privateFiles);
  }

  /** Scan directory tree, parse all files, build in-memory indexes. */
  initialize(): void {
    const current = this._idx;
    const { privateFiles } = current;
    if (!this.options.readOnly) {
      logger.info("Initializing markdown backend", { basePath: current.basePath });
    }

    if (this.options.readOnly) {
      if (!current.vaultPath.rootIdentity) {
        throw new StorageError(
          `read Markdown migration source ${current.basePath}: vault does not exist`,
        );
      }
      try {
        const validatedVaultPath = validateMarkdownVaultPath(current.vaultPath);
        this._idx = loadMarkdownIndexes(
          validatedVaultPath,
          privateFiles,
          undefined,
          current.generationCache,
          this.options.onRefreshMetrics,
          true,
        );
        this.poisonError = undefined;
      } catch (err) {
        throw new StorageError(
          `read Markdown migration source ${current.basePath} without modification`,
          err instanceof Error ? err : undefined,
        );
      }
      return;
    }

    const recoveredVaultPath = recoverMarkdownTransactions(current.vaultPath, privateFiles);

    // Existing shared Windows vaults remain readable, but Node cannot reproduce
    // inherited ACLs for transaction rollback. Preserve the established
    // read-only initialization contract; any later coordinated write still
    // fails before its callback.
    if (process.platform === "win32" && !privateFiles && recoveredVaultPath.rootIdentity) {
      try {
        this._idx = loadMarkdownIndexes(
          recoveredVaultPath,
          privateFiles,
          undefined,
          current.generationCache,
          this.options.onRefreshMetrics,
        );
      } catch (err) {
        throw new StorageError(
          `prepare and load markdown storage ${current.basePath}`,
          err instanceof Error ? err : undefined,
        );
      }
      this.poisonError = undefined;
      logger.info("Markdown backend ready", {
        tasks: this._idx.taskIndex.size,
        projects: this._idx.projectIndex.size,
        tags: this._idx.tagIndex.size,
      });
      return;
    }

    const transaction = beginMarkdownTransaction(recoveredVaultPath, privateFiles, {
      allowPrivateRootModeRepair: true,
    });
    transaction.preparingInitialLoad = true;

    let idx: MarkdownIndexes;
    try {
      idx = loadMarkdownIndexes(
        transaction.vaultPath,
        privateFiles,
        transaction,
        current.generationCache,
        this.options.onRefreshMetrics,
      );
      commitMarkdownTransaction(transaction);
      idx.transaction = undefined;
      idx.vaultPath = transaction.vaultPath;
      idx.basePath = transaction.vaultPath.basePath;
    } catch (err) {
      try {
        rollbackMarkdownTransaction(transaction, privateFiles);
      } catch (rollbackError) {
        this.poisonError = new StorageError(
          `prepare and load markdown storage ${current.basePath}; initialization rollback failed and backend is poisoned`,
          new AggregateError(
            [err, rollbackError],
            "Markdown initialization and rollback both failed",
          ),
        );
        throw this.poisonError;
      }
      throw new StorageError(
        `prepare and load markdown storage ${current.basePath}`,
        err instanceof Error ? err : undefined,
      );
    }

    this._idx = idx;
    this.poisonError = undefined;

    logger.info("Markdown backend ready", {
      tasks: idx.taskIndex.size,
      projects: idx.projectIndex.size,
      tags: idx.tagIndex.size,
    });
  }

  /** Current recognized-file usage. Reads remain available when over the ceiling. */
  getCapacityInfo(): MarkdownVaultCapacityInfo {
    return markdownCapacityInfo(this.idx, this.recognizedFileCeiling);
  }

  /** Query the current authoritative generation for exact composite projections. */
  hasRecognizedFileKind(kind: string): boolean {
    for (const entry of this.idx.generationCache.files.values()) {
      if (entry.kind === kind) return true;
    }
    return false;
  }

  /** Atomically preflight a composite operation after its outer transaction refresh. */
  preflightRecognizedFileCapacity(additionalFiles: number): void {
    const recognizedFiles =
      markdownTransactionRecognizedFiles(this.idx.transaction) ??
      countCapacityRecognizedFiles(this.idx);
    assertMarkdownCapacity(recognizedFiles, this.recognizedFileCeiling, additionalFiles);
  }

  /**
   * Full migration-only snapshot. This intentionally bypasses list methods that
   * need an owner key (comments, activities, permissions) but does not expose
   * mutable index objects.
   */
  createMigrationSnapshot(): StorageMigrationSnapshot {
    const idx = this.idx;
    const chatMessages: ChatMessageRow[] = [];
    const emptyChatSessions: string[] = [];
    for (const [sessionId, messages] of idx.chatMessages) {
      if (messages.length === 0) emptyChatSessions.push(sessionId);
      else chatMessages.push(...messages.map((message) => ({ ...message })));
    }

    return {
      tasks: taskOps.listTasks(idx).map((row) => ({ ...row })),
      projects: Array.from(idx.projectIndex.values(), (entry) => ({ ...entry.row })),
      tags: Array.from(idx.tagIndex.values(), (row) => ({ ...row })),
      taskTags: Array.from(idx.taskTagIndex.entries()).flatMap(([taskId, tagIds]) =>
        Array.from(tagIds, (tagId) => ({ taskId, tagId })),
      ),
      pluginSettings: Array.from(idx.pluginSettingsMap.values(), (row) => ({ ...row })),
      appSettings: Array.from(idx.appSettings.values(), (row) => ({ ...row })),
      chatMessages,
      pluginPermissions: Array.from(idx.pluginPermissions, ([pluginId, permissions]) => ({
        pluginId,
        permissions: [...permissions],
      })),
      templates: Array.from(idx.templateIndex.values(), (row) => ({ ...row })),
      sections: Array.from(idx.sectionIndex.values(), (row) => ({ ...row })),
      taskComments: Array.from(idx.taskCommentIndex.values()).flatMap((rows) =>
        rows.map((row) => ({ ...row })),
      ),
      taskActivity: Array.from(idx.taskActivityIndex.values()).flatMap((rows) =>
        rows.map((row) => ({ ...row })),
      ),
      taskRelations: idx.taskRelationList.map((row) => ({ ...row })),
      dailyStats: Array.from(idx.dailyStatIndex.values(), (row) => ({ ...row })),
      aiMemories: Array.from(idx.aiMemoryIndex.values(), (row) => ({ ...row })),
      reminderOccurrences: Array.from(idx.reminderOccurrenceIndex.values(), (row) => ({ ...row })),
      reminderDeliveryLease: idx.reminderDeliveryLease ? { ...idx.reminderDeliveryLease } : null,
      operationReceipts: operationReceiptOps.listOperationReceipts(idx),
      operationReceiptAuthority: operationReceiptOps.getOperationReceiptAuthority(idx),
      emptyChatSessions,
    };
  }

  captureCompleteBackupSnapshot(): StorageMigrationSnapshot {
    return this.coordinateWrite(() => this.createMigrationSnapshot());
  }

  isCompleteBackupRestoreReady(): boolean {
    return isCompleteBackupRestoreReadySnapshot(this.captureCompleteBackupSnapshot());
  }

  restoreCompleteBackupSnapshot(
    snapshot: StorageMigrationSnapshot,
    options: CompleteBackupSnapshotRestoreOptions = {},
  ): MutationResult {
    assertCompleteBackupStorageSnapshot(snapshot);
    return this.coordinateWrite(() => {
      const target = this.createMigrationSnapshot();
      if (!isCompleteBackupRestoreReadySnapshot(target)) {
        throw new CompleteBackupError(
          "Complete backup restore target is not empty",
          "BACKUP_TARGET_NOT_EMPTY",
        );
      }
      const authoritySettingsFile =
        options.restoreAuthority && snapshot.appSettings.length === 0 ? 1 : 0;
      this.preflightRecognizedFileCapacity(
        completeBackupRecognizedFileCount(snapshot) + authoritySettingsFile,
      );
      return restoreMarkdownCompleteBackupSnapshot(this.idx, snapshot, options);
    });
  }

  /** Hash recognized source bytes and relative ownership, not filesystem timestamps. */
  getRecognizedContentChecksum(): string {
    const entries = Array.from(this.idx.generationCache.files, ([filePath, entry]) => ({
      path: path.relative(this.idx.basePath, filePath).split(path.sep).join("/"),
      kind: entry.kind,
      sha256: entry.sha256,
    })).sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
    return createHash("sha256").update(JSON.stringify(entries)).digest("hex");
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

  getTaskByRecurrenceSourceId(sourceId: string): TaskRow[] {
    return taskOps.getTaskByRecurrenceSourceId(this.idx, sourceId);
  }

  getTaskByCreationIdentity(identity: string): TaskRow[] {
    return taskOps.getTaskByCreationIdentity(this.idx, identity);
  }

  insertTask(task: TaskRow): MutationResult {
    return this.coordinateWrite(() => taskOps.insertTask(this.idx, task));
  }

  insertTaskWithId(task: TaskRow): MutationResult {
    return this.coordinateWrite(() => taskOps.insertTaskWithId(this.idx, task));
  }

  insertManyTasksWithIds(tasks: TaskRow[]): MutationResult {
    return this.coordinateWrite(() => taskOps.insertManyTasksWithIds(this.idx, tasks));
  }

  updateTask(id: string, data: Partial<TaskRow>): MutationResult {
    return this.coordinateWrite(() => taskOps.updateTask(this.idx, id, data));
  }

  deleteTask(id: string): MutationResult {
    return this.coordinateWrite(() => taskOps.deleteTask(this.idx, id));
  }

  deleteManyTasks(ids: string[]): MutationResult {
    return this.coordinateWrite(() => taskOps.deleteManyTasks(this.idx, ids));
  }

  deleteTaskRows(ids: string[]): MutationResult {
    return this.coordinateWrite(() => taskOps.deleteTaskRows(this.idx, ids));
  }

  updateManyTasks(ids: string[], data: Partial<TaskRow>): MutationResult {
    return this.coordinateWrite(() => taskOps.updateManyTasks(this.idx, ids, data));
  }

  listTasksDueForReminder(beforeTime: string): TaskRow[] {
    return taskOps.listTasksDueForReminder(this.idx, beforeTime);
  }

  // ── Durable Application Mutation Receipts ──

  listOperationReceipts(): OperationReceiptRow[] {
    return operationReceiptOps.listOperationReceipts(this.idx);
  }

  getOperationReceipt(operation: string, identity: string): OperationReceiptRow | undefined {
    return operationReceiptOps.getOperationReceipt(this.idx, operation, identity);
  }

  insertOperationReceipt(receipt: OperationReceiptRow): MutationResult {
    return this.coordinateWrite(() =>
      operationReceiptOps.insertOperationReceipt(this.idx, receipt),
    );
  }

  updateOperationReceipt(
    operation: string,
    identity: string,
    data: Partial<OperationReceiptRow>,
  ): MutationResult {
    return this.coordinateWrite(() =>
      operationReceiptOps.updateOperationReceipt(this.idx, operation, identity, data),
    );
  }

  deleteOperationReceipt(operation: string, identity: string): MutationResult {
    return this.coordinateWrite(() =>
      operationReceiptOps.deleteOperationReceipt(this.idx, operation, identity),
    );
  }

  deleteOperationReceipts(
    identities: Array<{ operation: string; identity: string }>,
  ): MutationResult {
    return this.coordinateWrite(() =>
      operationReceiptOps.deleteOperationReceipts(this.idx, identities),
    );
  }

  getOperationReceiptAuthority(): OperationReceiptAuthorityRow {
    return operationReceiptOps.getOperationReceiptAuthority(this.idx);
  }

  setOperationReceiptAuthority(authority: OperationReceiptAuthorityRow): void {
    this.coordinateWrite(() =>
      operationReceiptOps.setOperationReceiptAuthority(this.idx, authority),
    );
  }

  // ── Durable Reminder Delivery ──

  acquireReminderDeliveryLease(
    ownerId: string,
    now: string,
    expiresAt: string,
  ): ReminderLeaseMutationResult {
    return this.coordinateWrite(() =>
      reminderOps.acquireReminderDeliveryLease(this.idx, ownerId, now, expiresAt),
    );
  }

  renewReminderDeliveryLease(
    ownerId: string,
    now: string,
    expiresAt: string,
  ): ReminderLeaseMutationResult {
    return this.coordinateWrite(() =>
      reminderOps.renewReminderDeliveryLease(this.idx, ownerId, now, expiresAt),
    );
  }

  releaseReminderDeliveryLease(ownerId: string): MutationResult {
    return this.coordinateWrite(() => reminderOps.releaseReminderDeliveryLease(this.idx, ownerId));
  }

  reconcileReminderOccurrences(now: string): ReminderReconcileResult {
    return this.coordinateWrite(() => reminderOps.reconcileReminderOccurrences(this.idx, now));
  }

  getReminderOccurrence(id: string): ReminderOccurrenceRow | undefined {
    return reminderOps.getReminderOccurrence(this.idx, id);
  }

  getReminderOccurrencesByIds(ids: string[]): ReminderOccurrenceRow[] {
    return reminderOps.getReminderOccurrencesByIds(this.idx, ids);
  }

  insertReminderOccurrence(row: ReminderOccurrenceRow): void {
    this.coordinateWrite(() => reminderOps.insertReminderOccurrence(this.idx, row));
  }

  upsertReminderOccurrences(rows: ReminderOccurrenceRow[]): MutationResult {
    return this.coordinateWrite(() => reminderOps.upsertReminderOccurrences(this.idx, rows));
  }

  deleteReminderOccurrence(id: string): MutationResult {
    return this.coordinateWrite(() => reminderOps.deleteReminderOccurrence(this.idx, id));
  }

  claimDueReminderOccurrences(
    ownerId: string,
    now: string,
    claimExpiresAt: string,
    limit: number,
  ): ReminderClaimMutationResult {
    return this.coordinateWrite(() =>
      reminderOps.claimDueReminderOccurrences(this.idx, ownerId, now, claimExpiresAt, limit),
    );
  }

  completeReminderOccurrence(
    occurrenceId: string,
    ownerId: string,
    deliveredAt: string,
    channel: string,
  ): ReminderOccurrenceMutationResult {
    return this.coordinateWrite(() =>
      reminderOps.completeReminderOccurrence(this.idx, occurrenceId, ownerId, deliveredAt, channel),
    );
  }

  failReminderOccurrence(
    occurrenceId: string,
    ownerId: string,
    failedAt: string,
    retryAt: string,
    error: string,
  ): ReminderOccurrenceMutationResult {
    return this.coordinateWrite(() =>
      reminderOps.failReminderOccurrence(this.idx, occurrenceId, ownerId, failedAt, retryAt, error),
    );
  }

  getReminderDeliveryDiagnostics(now: string): ReminderDeliveryDiagnostics {
    return reminderOps.getReminderDeliveryDiagnostics(this.idx, now);
  }

  listReminderOccurrencesByTaskIds(taskIds: string[]): ReminderOccurrenceRow[] {
    return reminderOps.listReminderOccurrencesByTaskIds(this.idx, taskIds);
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
    return this.coordinateWrite(() => taskOps.insertTaskTag(this.idx, taskId, tagId));
  }

  insertManyTaskTags(taskTags: Array<{ taskId: string; tagId: string }>): MutationResult {
    return this.coordinateWrite(() => taskOps.insertManyTaskTags(this.idx, taskTags));
  }

  deleteTaskTags(taskId: string): MutationResult {
    return this.coordinateWrite(() => taskOps.deleteTaskTags(this.idx, taskId));
  }

  listAllTaskTags(): TaskTagJoin[] {
    return taskOps.listAllTaskTags(this.idx);
  }

  deleteManyTaskTags(taskIds: string[]): MutationResult {
    return this.coordinateWrite(() => taskOps.deleteManyTaskTags(this.idx, taskIds));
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
    return this.coordinateWrite(() => projectOps.insertProject(this.idx, project));
  }

  updateProject(id: string, data: Partial<ProjectRow>): MutationResult {
    return this.coordinateWrite(() => projectOps.updateProject(this.idx, id, data));
  }

  deleteProject(id: string): MutationResult {
    return this.coordinateWrite(() => projectOps.deleteProject(this.idx, id));
  }

  // ── Tags ──

  listTags(): TagRow[] {
    return metadataOps.listTags(this.idx);
  }

  getTag(id: string): TagRow[] {
    return metadataOps.getTag(this.idx, id);
  }

  getTagByName(name: string): TagRow[] {
    return metadataOps.getTagByName(this.idx, name);
  }

  insertTag(tag: TagRow): MutationResult {
    return this.coordinateWrite(() => metadataOps.insertTag(this.idx, tag));
  }

  deleteTag(id: string): MutationResult {
    return this.coordinateWrite(() => metadataOps.deleteTag(this.idx, id));
  }

  // ── Plugin Settings ──

  loadPluginSettings(pluginId: string): PluginSettingsRow | undefined {
    return metadataOps.loadPluginSettings(this.idx, pluginId);
  }

  savePluginSettings(pluginId: string, settings: string): void {
    this.coordinateWrite(() => metadataOps.savePluginSettings(this.idx, pluginId, settings));
  }

  // ── App Settings ──

  getAppSetting(key: string): AppSettingRow | undefined {
    return metadataOps.getAppSetting(this.idx, key);
  }

  listAllAppSettings(): AppSettingRow[] {
    return Array.from(this.idx.appSettings.values());
  }

  setAppSetting(key: string, value: string): void {
    this.coordinateWrite(() => metadataOps.setAppSetting(this.idx, key, value));
  }

  deleteAppSetting(key: string): MutationResult {
    return this.coordinateWrite(() => metadataOps.deleteAppSetting(this.idx, key));
  }

  // ── Chat Messages ──

  listChatMessages(sessionId: string): ChatMessageRow[] {
    return metadataOps.listChatMessages(this.idx, sessionId);
  }

  insertChatMessage(msg: ChatMessageRow): MutationResult {
    return this.coordinateWrite(() => metadataOps.insertChatMessage(this.idx, msg));
  }

  deleteChatSession(sessionId: string): MutationResult {
    return this.coordinateWrite(() => metadataOps.deleteChatSession(this.idx, sessionId));
  }

  getLatestSessionId(): { sessionId: string } | undefined {
    return metadataOps.getLatestSessionId(this.idx);
  }

  listChatSessions(): ChatSessionInfo[] {
    return metadataOps.listChatSessions(this.idx);
  }

  renameChatSession(sessionId: string, title: string): void {
    this.coordinateWrite(() => metadataOps.renameChatSession(this.idx, sessionId, title));
  }

  // ── Plugin Permissions ──

  getPluginPermissions(pluginId: string): string[] | null {
    return metadataOps.getPluginPermissions(this.idx, pluginId);
  }

  setPluginPermissions(pluginId: string, permissions: string[]): void {
    this.coordinateWrite(() => metadataOps.setPluginPermissions(this.idx, pluginId, permissions));
  }

  deletePluginPermissions(pluginId: string): MutationResult {
    return this.coordinateWrite(() => metadataOps.deletePluginPermissions(this.idx, pluginId));
  }

  // ── Task Templates ──

  listTemplates(): TemplateRow[] {
    return metadataOps.listTemplates(this.idx);
  }

  getTemplate(id: string): TemplateRow | undefined {
    return metadataOps.getTemplate(this.idx, id);
  }

  insertTemplate(template: TemplateRow): MutationResult {
    return this.coordinateWrite(() => metadataOps.insertTemplate(this.idx, template));
  }

  updateTemplate(id: string, data: Partial<TemplateRow>): MutationResult {
    return this.coordinateWrite(() => metadataOps.updateTemplate(this.idx, id, data));
  }

  deleteTemplate(id: string): MutationResult {
    return this.coordinateWrite(() => metadataOps.deleteTemplate(this.idx, id));
  }

  // ── Sections ──

  listSections(projectId: string): SectionRow[] {
    return metadataOps.listSections(this.idx, projectId);
  }

  getSection(id: string): SectionRow | undefined {
    return metadataOps.getSection(this.idx, id);
  }

  getSectionsByIds(ids: string[]): SectionRow[] {
    return metadataOps.getSectionsByIds(this.idx, ids);
  }

  insertSection(section: SectionRow): MutationResult {
    return this.coordinateWrite(() => metadataOps.insertSection(this.idx, section));
  }

  updateSection(id: string, data: Partial<SectionRow>): MutationResult {
    return this.coordinateWrite(() => metadataOps.updateSection(this.idx, id, data));
  }

  deleteSection(id: string): MutationResult {
    return this.coordinateWrite(() => metadataOps.deleteSection(this.idx, id));
  }

  // ── Task Comments ──

  listTaskComments(taskId: string): TaskCommentRow[] {
    return metadataOps.listTaskComments(this.idx, taskId);
  }

  listTaskCommentsByTaskIds(taskIds: string[]): TaskCommentRow[] {
    return metadataOps.listTaskCommentsByTaskIds(this.idx, taskIds);
  }

  getTaskComment(id: string): TaskCommentRow | undefined {
    return metadataOps.getTaskComment(this.idx, id);
  }

  getTaskCommentsByIds(ids: string[]): TaskCommentRow[] {
    return metadataOps.getTaskCommentsByIds(this.idx, ids);
  }

  insertTaskComment(comment: TaskCommentRow): MutationResult {
    return this.coordinateWrite(() => metadataOps.insertTaskComment(this.idx, comment));
  }

  insertManyTaskComments(comments: TaskCommentRow[]): MutationResult {
    return this.coordinateWrite(() => metadataOps.insertManyTaskComments(this.idx, comments));
  }

  updateTaskComment(id: string, data: Partial<TaskCommentRow>): MutationResult {
    return this.coordinateWrite(() => metadataOps.updateTaskComment(this.idx, id, data));
  }

  deleteTaskComment(id: string): MutationResult {
    return this.coordinateWrite(() => metadataOps.deleteTaskComment(this.idx, id));
  }

  // ── Task Activity ──

  listTaskActivity(taskId: string): TaskActivityRow[] {
    return metadataOps.listTaskActivity(this.idx, taskId);
  }

  listTaskActivityByTaskIds(taskIds: string[]): TaskActivityRow[] {
    return metadataOps.listTaskActivityByTaskIds(this.idx, taskIds);
  }

  getTaskActivity(id: string): TaskActivityRow | undefined {
    return metadataOps.getTaskActivity(this.idx, id);
  }

  getTaskActivityByIds(ids: string[]): TaskActivityRow[] {
    return metadataOps.getTaskActivityByIds(this.idx, ids);
  }

  insertTaskActivity(activity: TaskActivityRow): MutationResult {
    return this.coordinateWrite(() => metadataOps.insertTaskActivity(this.idx, activity));
  }

  insertManyTaskActivity(activity: TaskActivityRow[]): MutationResult {
    return this.coordinateWrite(() => metadataOps.insertManyTaskActivity(this.idx, activity));
  }

  deleteTaskActivity(id: string): MutationResult {
    return this.coordinateWrite(() => metadataOps.deleteTaskActivity(this.idx, id));
  }

  // ── Daily Stats ──

  getDailyStat(date: string): DailyStatRow | undefined {
    return metadataOps.getDailyStat(this.idx, date);
  }

  upsertDailyStat(stat: DailyStatRow): MutationResult {
    return this.coordinateWrite(() => metadataOps.upsertDailyStat(this.idx, stat));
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

  getTaskRelationsByTaskIds(taskIds: string[]): TaskRelationRow[] {
    return metadataOps.getTaskRelationsByTaskIds(this.idx, taskIds);
  }

  insertTaskRelation(relation: TaskRelationRow): MutationResult {
    return this.coordinateWrite(() => metadataOps.insertTaskRelation(this.idx, relation));
  }

  insertManyTaskRelations(relations: TaskRelationRow[]): MutationResult {
    return this.coordinateWrite(() => metadataOps.insertManyTaskRelations(this.idx, relations));
  }

  deleteTaskRelation(taskId: string, relatedTaskId: string): MutationResult {
    return this.coordinateWrite(() =>
      metadataOps.deleteTaskRelation(this.idx, taskId, relatedTaskId),
    );
  }

  deleteAllTaskRelations(taskId: string): MutationResult {
    return this.coordinateWrite(() => metadataOps.deleteAllTaskRelations(this.idx, taskId));
  }

  // ── AI Memories ──

  listAiMemories(): AiMemoryRow[] {
    return metadataOps.listAiMemories(this.idx);
  }

  insertAiMemory(row: AiMemoryRow): MutationResult {
    return this.coordinateWrite(() => metadataOps.insertAiMemory(this.idx, row));
  }

  updateAiMemory(id: string, content: string, category: AiMemoryRow["category"]): MutationResult {
    return this.coordinateWrite(() => metadataOps.updateAiMemory(this.idx, id, content, category));
  }

  deleteAiMemory(id: string): MutationResult {
    return this.coordinateWrite(() => metadataOps.deleteAiMemory(this.idx, id));
  }

  runInTransaction<T>(operation: () => T): T {
    return this.coordinateWrite(operation);
  }

  /**
   * Serializes every Markdown write through one synchronous, reentrant
   * per-backend coordinator. The outer frame owns the cross-process vault lock,
   * refresh and touched-path recovery journal; mutations and composite
   * transactions nested inside its callback reuse that frame.
   */
  private coordinateWrite<T>(operation: () => T): T {
    if (this.options.readOnly) {
      throw new StorageError("write read-only Markdown migration source");
    }

    if (this.writeDepth > 0) return operation();

    const current = this.idx;
    let transaction;
    try {
      transaction = beginMarkdownTransaction(current.vaultPath, current.privateFiles);
    } catch (error) {
      if (error instanceof StorageError) throw error;
      throw new StorageError(
        `begin coordinated Markdown write for ${current.basePath}`,
        error instanceof Error ? error : undefined,
      );
    }
    let authoritativeLoaded = false;
    try {
      // Transaction setup acquires the per-vault lock before returning. Rebuild
      // every index from the locked authoritative vault before invoking any
      // mutation. The transaction is attached so low-level file operations can
      // capture each original path lazily before its first change.
      const authoritative = loadMarkdownIndexes(
        transaction.vaultPath,
        current.privateFiles,
        transaction,
        current.generationCache,
        this.options.onRefreshMetrics,
      );
      this._idx = authoritative;
      initializeMarkdownTransactionCapacity(
        transaction,
        authoritative.generationCache.files.keys(),
        this.recognizedFileCeiling,
        authoritative.caseInsensitivePaths,
      );
      authoritativeLoaded = true;
      migrateLegacyMarkdownPaths(authoritative);

      this.writeDepth += 1;
      let result: T;
      try {
        result = operation();
        flushMarkdownPendingPersistence(this._idx);
      } finally {
        this.writeDepth -= 1;
      }
      try {
        this.options.onTransactionMetrics?.(getMarkdownTransactionMetrics(transaction));
      } catch {
        // Diagnostics must never change transaction semantics.
      }
      commitMarkdownTransaction(transaction);
      this._idx.transaction = undefined;
      this._idx.vaultPath = transaction.vaultPath;
      this._idx.basePath = transaction.vaultPath.basePath;
      return result;
    } catch (operationError) {
      this.writeDepth = 0;
      try {
        rollbackMarkdownTransaction(transaction, current.privateFiles);
        // Rebuild from the restored vault instead of cloning every in-memory
        // index before each write. This work is paid only after an operation
        // actually received the authoritative index; a failed refresh leaves
        // the prior read snapshot available and can be retried later.
        this._idx = authoritativeLoaded
          ? loadMarkdownIndexes(
              transaction.vaultPath,
              current.privateFiles,
              undefined,
              this._idx.generationCache,
              this.options.onRefreshMetrics,
            )
          : current;
      } catch (rollbackError) {
        const describe = (error: unknown): string =>
          error instanceof Error ? error.message : String(error);
        const aggregate = new AggregateError(
          [operationError, rollbackError],
          `Markdown operation failed (${describe(operationError)}) and rollback failed (${describe(
            rollbackError,
          )})`,
        );
        this.poisonError = new StorageError(
          `rollback Markdown transaction for ${current.basePath}; backend is poisoned until authenticated recovery and reinitialization succeed`,
          aggregate,
        );
        throw this.poisonError;
      }
      throw findMarkdownCapacityError(operationError) ?? operationError;
    }
  }
}
