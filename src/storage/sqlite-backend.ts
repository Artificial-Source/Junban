import { and, desc, eq, gt, inArray, lte, ne, sql } from "drizzle-orm";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import * as schema from "../db/schema.js";
import { StorageError } from "../core/errors.js";
import { collectTaskHierarchyClosure } from "../utils/task-hierarchy.js";
import { createQueries, SQLITE_SAFE_ID_BATCH_SIZE } from "../db/queries.js";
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
  ReminderDeliveryLeaseRow,
  ReminderLeaseMutationResult,
  ReminderOccurrenceMutationResult,
  ReminderOccurrenceRow,
  ReminderReconcileResult,
  OperationReceiptRow,
  OperationReceiptAuthorityRow,
  CompleteBackupSnapshotRestoreOptions,
} from "./interface.js";
import type { StorageMigrationSnapshot } from "./storage-snapshot.js";
import { copyStorageSnapshot, readStorageSnapshot } from "./sqlite-snapshot.js";
import {
  CompleteBackupError,
  assertCompleteBackupStorageSnapshot,
  isCompleteBackupRestoreReadySnapshot,
} from "./complete-backup.js";
import {
  REMINDER_DELIVERY_CHANNEL_MAX_LENGTH,
  REMINDER_DELIVERY_LEASE_SCOPE,
  REMINDER_OWNER_ID_MAX_LENGTH,
  hasReminderControlCharacters,
  normalizeReminderTimestamp,
  reminderOccurrenceId,
  sanitizeReminderError,
} from "./interface.js";
import {
  REMINDER_TERMINAL_AUDIT_MAX_BYTES,
  REMINDER_TERMINAL_AUDIT_MAX_ROWS,
  REMINDER_TERMINAL_AUDIT_RETENTION_MS,
  selectReminderOccurrenceCompaction,
} from "./reminder-retention.js";

/**
 * Re-types createQueries() using IStorage row types so all per-method casts
 * collapse into a single cast in the SQLiteBackend constructor.
 *
 * The underlying Drizzle $inferInsert/$inferSelect types are structurally
 * compatible but nominally distinct — this interface bridges the two worlds.
 */
interface StorageQueries {
  // ── Tasks ──
  listTasks(): TaskRow[];
  listTasksFiltered(filter: TaskStorageFilter): TaskRow[];
  listTasksByParent(parentId: string): TaskRow[];
  getTask(id: string): TaskRow[];
  getTaskByRecurrenceSourceId(sourceId: string): TaskRow[];
  getTaskByCreationIdentity(identity: string): TaskRow[];
  insertTask(task: TaskRow): MutationResult;
  insertTaskWithId(task: TaskRow): MutationResult;
  insertManyTasksWithIds(tasks: TaskRow[]): MutationResult;
  updateTask(id: string, data: Partial<TaskRow>): MutationResult;
  deleteTask(id: string): MutationResult;
  deleteManyTasks(ids: string[]): MutationResult;
  updateManyTasks(ids: string[], data: Partial<TaskRow>): MutationResult;
  updateTaskParents(parents: Array<{ id: string; parentId: string | null }>): MutationResult;
  listTasksDueForReminder(beforeTime: string): TaskRow[];

  // ── Durable Application Mutation Receipts ──
  listOperationReceipts(): OperationReceiptRow[];
  getOperationReceipt(operation: string, identity: string): OperationReceiptRow | undefined;
  insertOperationReceipt(receipt: OperationReceiptRow): MutationResult;
  updateOperationReceipt(
    operation: string,
    identity: string,
    data: Partial<OperationReceiptRow>,
  ): MutationResult;
  deleteOperationReceipt(operation: string, identity: string): MutationResult;
  getOperationReceiptAuthority(): OperationReceiptAuthorityRow | undefined;
  setOperationReceiptAuthority(authority: OperationReceiptAuthorityRow): void;

  // ── Task-Tag Relations ──
  getTaskTags(taskId: string): TaskTagJoin[];
  getTaskTagsByTaskIds(taskIds: string[]): TaskTagJoin[];
  listAllTaskTags(): TaskTagJoin[];
  insertTaskTag(taskId: string, tagId: string): MutationResult;
  insertManyTaskTags(taskTags: Array<{ taskId: string; tagId: string }>): MutationResult;
  deleteTaskTags(taskId: string): MutationResult;
  deleteManyTaskTags(taskIds: string[]): MutationResult;

  // ── Projects ──
  listProjects(): ProjectRow[];
  getProject(id: string): ProjectRow[];
  getProjectByName(name: string): ProjectRow[];
  insertProject(project: ProjectRow): MutationResult;
  updateProject(id: string, data: Partial<ProjectRow>): MutationResult;
  deleteProject(id: string): MutationResult;

  // ── Tags ──
  listTags(): TagRow[];
  getTag(id: string): TagRow[];
  getTagByName(name: string): TagRow[];
  insertTag(tag: TagRow): MutationResult;
  deleteTag(id: string): MutationResult;

  // ── Plugin Settings ──
  loadPluginSettings(pluginId: string): PluginSettingsRow | undefined;
  savePluginSettings(pluginId: string, settings: string): void;

  // ── App Settings ──
  getAppSetting(key: string): AppSettingRow | undefined;
  listAllAppSettings(): AppSettingRow[];
  setAppSetting(key: string, value: string): void;
  deleteAppSetting(key: string): MutationResult;

  // ── Chat Messages ──
  listChatMessages(sessionId: string): ChatMessageRow[];
  insertChatMessage(msg: ChatMessageRow): MutationResult;
  deleteChatSession(sessionId: string): MutationResult;
  getLatestSessionId(): { sessionId: string } | undefined;
  /** Raw aggregate — returns session metadata without titles. */
  listChatSessions(): { sessionId: string; createdAt: string | null; messageCount: number }[];
  /** Returns first user message content for title derivation. */
  getFirstUserMessage(sessionId: string): { content: string } | undefined;

  // ── Plugin Permissions ──
  getPluginPermissions(pluginId: string): string[] | null;
  setPluginPermissions(pluginId: string, permissions: string[]): void;
  deletePluginPermissions(pluginId: string): MutationResult;

  // ── Task Templates ──
  listTemplates(): TemplateRow[];
  getTemplate(id: string): TemplateRow | undefined;
  insertTemplate(template: TemplateRow): MutationResult;
  updateTemplate(id: string, data: Partial<TemplateRow>): MutationResult;
  deleteTemplate(id: string): MutationResult;

  // ── Sections ──
  listSections(projectId: string): SectionRow[];
  getSection(id: string): SectionRow | undefined;
  getSectionsByIds(ids: string[]): SectionRow[];
  insertSection(section: SectionRow): MutationResult;
  updateSection(id: string, data: Partial<SectionRow>): MutationResult;
  deleteSection(id: string): MutationResult;

  // ── Task Comments ──
  listTaskComments(taskId: string): TaskCommentRow[];
  listTaskCommentsByTaskIds(taskIds: string[]): TaskCommentRow[];
  getTaskComment(id: string): TaskCommentRow | undefined;
  getTaskCommentsByIds(ids: string[]): TaskCommentRow[];
  insertTaskComment(comment: TaskCommentRow): MutationResult;
  insertManyTaskComments(comments: TaskCommentRow[]): MutationResult;
  updateTaskComment(id: string, data: Partial<TaskCommentRow>): MutationResult;
  deleteTaskComment(id: string): MutationResult;

  // ── Task Activity ──
  listTaskActivity(taskId: string): TaskActivityRow[];
  listTaskActivityByTaskIds(taskIds: string[]): TaskActivityRow[];
  getTaskActivity(id: string): TaskActivityRow | undefined;
  getTaskActivityByIds(ids: string[]): TaskActivityRow[];
  insertTaskActivity(activity: TaskActivityRow): MutationResult;
  insertManyTaskActivity(activity: TaskActivityRow[]): MutationResult;
  deleteTaskActivity(id: string): MutationResult;

  // ── Daily Stats ──
  getDailyStat(date: string): DailyStatRow | undefined;
  upsertDailyStat(stat: DailyStatRow): MutationResult;
  listDailyStats(startDate: string, endDate: string): DailyStatRow[];

  // ── Task Relations ──
  listTaskRelations(): TaskRelationRow[];
  getTaskRelations(taskId: string): TaskRelationRow[];
  getTaskRelationsByTaskIds(taskIds: string[]): TaskRelationRow[];
  insertTaskRelation(relation: TaskRelationRow): MutationResult;
  insertManyTaskRelations(relations: TaskRelationRow[]): MutationResult;
  deleteTaskRelation(taskId: string, relatedTaskId: string): MutationResult;
  deleteAllTaskRelations(taskId: string): MutationResult;

  getReminderOccurrencesByIds(ids: string[]): ReminderOccurrenceRow[];
  upsertReminderOccurrences(rows: ReminderOccurrenceRow[]): MutationResult;

  // ── AI Memories ──
  listAiMemories(): AiMemoryRow[];
  insertAiMemory(row: AiMemoryRow): MutationResult;
  updateAiMemory(id: string, content: string, category: AiMemoryRow["category"]): MutationResult;
  deleteAiMemory(id: string): MutationResult;
}

/**
 * SQLite backend — thin wrapper that delegates to the existing createQueries() function.
 * Satisfies IStorage so services can use either backend interchangeably.
 */
type SQLiteBackendOptions = {
  getRowsModified?: () => number;
};

type ReminderDatabase = BaseSQLiteDatabase<"sync", unknown, typeof schema>;

/** Keep self-referential FK cascades below SQLite's default trigger-depth limit. */
const SQLITE_HIERARCHY_DELETE_BATCH_SIZE = 500;

function cloneOccurrence(row: ReminderOccurrenceRow): ReminderOccurrenceRow {
  return { ...row };
}

function cloneLease(row: ReminderDeliveryLeaseRow): ReminderDeliveryLeaseRow {
  return { ...row };
}

function normalizedTaskReminder(task: TaskRow | undefined): string | null {
  if (!task || task.status !== "pending" || !task.remindAt) return null;
  try {
    return normalizeReminderTimestamp(task.remindAt);
  } catch {
    return null;
  }
}

function assertReminderOwner(ownerId: string): void {
  if (
    !ownerId ||
    ownerId.length > REMINDER_OWNER_ID_MAX_LENGTH ||
    hasReminderControlCharacters(ownerId)
  ) {
    throw new TypeError("Reminder delivery owner ID is invalid");
  }
}

export class SQLiteBackend implements IStorage {
  private q: StorageQueries;
  private activeTransactionDb: ReminderDatabase | undefined;

  constructor(
    private db: BaseSQLiteDatabase<"sync", unknown, typeof schema>,
    private options: SQLiteBackendOptions = {},
  ) {
    this.q = createQueries(db, options) as unknown as StorageQueries;
  }

  // ── Tasks ──

  listTasks(): TaskRow[] {
    return this.q.listTasks();
  }

  listTasksFiltered(filter: TaskStorageFilter): TaskRow[] {
    return this.q.listTasksFiltered(filter);
  }

  listTasksByParent(parentId: string): TaskRow[] {
    return this.q.listTasksByParent(parentId);
  }

  getTask(id: string): TaskRow[] {
    return this.q.getTask(id);
  }

  getTaskByRecurrenceSourceId(sourceId: string): TaskRow[] {
    return this.q.getTaskByRecurrenceSourceId(sourceId);
  }

  getTaskByCreationIdentity(identity: string): TaskRow[] {
    return this.q.getTaskByCreationIdentity(identity);
  }

  insertTask(task: TaskRow): MutationResult {
    return this.q.insertTask(task);
  }

  insertTaskWithId(task: TaskRow): MutationResult {
    return this.q.insertTaskWithId(task);
  }

  insertManyTasksWithIds(tasks: TaskRow[]): MutationResult {
    const insert = (): MutationResult => {
      const positionById = new Map(tasks.map((task, index) => [task.id, index]));
      const deferredParents: Array<{ id: string; parentId: string }> = [];
      const staged = tasks.map((task, index) => {
        const parentPosition = task.parentId ? positionById.get(task.parentId) : undefined;
        if (parentPosition === undefined || parentPosition < index) return task;
        deferredParents.push({ id: task.id, parentId: task.parentId! });
        return { ...task, parentId: null };
      });
      const result = this.q.insertManyTasksWithIds(staged);
      if (deferredParents.length > 0) this.q.updateTaskParents(deferredParents);
      return result;
    };
    return this.activeTransactionDb ? insert() : this.runInTransaction(insert);
  }

  updateTask(id: string, data: Partial<TaskRow>): MutationResult {
    return this.q.updateTask(id, data);
  }

  deleteTask(id: string): MutationResult {
    return this.deleteManyTasks([id]);
  }

  deleteManyTasks(ids: string[]): MutationResult {
    if (ids.length === 0) return { changes: 0 };
    const deleteBatches = (): MutationResult => {
      const closure = collectTaskHierarchyClosure(this.q.listTasks(), ids);
      const idsByDepth = new Map<number, string[]>();
      let maximumDepth = 0;
      for (const row of closure.rows) {
        const depth = closure.depthById.get(row.id) ?? 0;
        maximumDepth = Math.max(maximumDepth, depth);
        const atDepth = idsByDepth.get(depth);
        if (atDepth) atDepth.push(row.id);
        else idsByDepth.set(depth, [row.id]);
      }

      let changes = 0;
      // Deleting one depth at a time means no batch contains an ancestor and
      // descendant, so self-referential FK cascades cannot recurse through a
      // 15k chain. Chunking also bounds SQLite host parameters on every build.
      for (let depth = maximumDepth; depth >= 0; depth -= 1) {
        const atDepth = idsByDepth.get(depth) ?? [];
        for (
          let offset = 0;
          offset < atDepth.length;
          offset += SQLITE_HIERARCHY_DELETE_BATCH_SIZE
        ) {
          changes += this.mutationChanges(
            this.q.deleteManyTasks(
              atDepth.slice(offset, offset + SQLITE_HIERARCHY_DELETE_BATCH_SIZE),
            ),
          );
        }
      }
      return { changes };
    };
    return this.activeTransactionDb ? deleteBatches() : this.runInTransaction(deleteBatches);
  }

  deleteTaskRows(ids: string[]): MutationResult {
    if (ids.length === 0) return { changes: 0 };
    const remove = (): MutationResult => {
      const uniqueIds = [...new Set(ids)];
      // The caller supplies the exact closure from this transaction. Detaching
      // its internal parent edges first avoids both recursive FK triggers and
      // the quadratic cascade work caused by deleting ancestor/descendant IDs
      // in the same IN statement. Rollback restores every detached edge.
      this.q.updateManyTasks(uniqueIds, { parentId: null });
      return this.q.deleteManyTasks(uniqueIds);
    };
    return this.activeTransactionDb ? remove() : this.runInTransaction(remove);
  }

  updateManyTasks(ids: string[], data: Partial<TaskRow>): MutationResult {
    const update = (): MutationResult => this.q.updateManyTasks(ids, data);
    return this.activeTransactionDb ? update() : this.runInTransaction(update);
  }

  listTasksDueForReminder(beforeTime: string): TaskRow[] {
    return this.q.listTasksDueForReminder(beforeTime);
  }

  // ── Durable Application Mutation Receipts ──

  listOperationReceipts(): OperationReceiptRow[] {
    return this.q.listOperationReceipts();
  }

  getOperationReceipt(operation: string, identity: string): OperationReceiptRow | undefined {
    return this.q.getOperationReceipt(operation, identity);
  }

  insertOperationReceipt(receipt: OperationReceiptRow): MutationResult {
    return this.q.insertOperationReceipt(receipt);
  }

  updateOperationReceipt(
    operation: string,
    identity: string,
    data: Partial<OperationReceiptRow>,
  ): MutationResult {
    return this.q.updateOperationReceipt(operation, identity, data);
  }

  deleteOperationReceipt(operation: string, identity: string): MutationResult {
    return this.q.deleteOperationReceipt(operation, identity);
  }

  deleteOperationReceipts(
    identities: Array<{ operation: string; identity: string }>,
  ): MutationResult {
    let changes = 0;
    for (const identity of identities) {
      changes += this.mutationChanges(
        this.q.deleteOperationReceipt(identity.operation, identity.identity),
      );
    }
    return { changes };
  }

  getOperationReceiptAuthority(): OperationReceiptAuthorityRow {
    return (
      this.q.getOperationReceiptAuthority() ?? {
        scope: "task-mutations",
        prunedThroughIssuedAt: 0,
        updatedAt: new Date(0).toISOString(),
      }
    );
  }

  setOperationReceiptAuthority(authority: OperationReceiptAuthorityRow): void {
    const current = this.getOperationReceiptAuthority();
    if (
      authority.scope !== "task-mutations" ||
      !Number.isSafeInteger(authority.prunedThroughIssuedAt) ||
      authority.prunedThroughIssuedAt < current.prunedThroughIssuedAt
    ) {
      throw new StorageError("Operation receipt authority is invalid or moved backwards");
    }
    // Exact retained sparse exceptions are resolved before the chronological
    // cutoff, so advancing authority past one does not invalidate it.
    this.q.setOperationReceiptAuthority(authority);
  }

  // ── Durable Reminder Delivery ──

  private mutationChanges(result: unknown): number {
    const changes = (result as { changes?: unknown } | undefined)?.changes;
    return typeof changes === "number" ? changes : (this.options.getRowsModified?.() ?? 0);
  }

  private withReminderTransaction<T>(operation: (database: ReminderDatabase) => T): T {
    if (this.activeTransactionDb) return operation(this.activeTransactionDb);
    return this.db.transaction((tx) => operation(tx as ReminderDatabase));
  }

  private compactReminderOccurrencesInDatabase(
    database: ReminderDatabase,
    now: string,
    knownTasks?: ReadonlyMap<string, TaskRow>,
  ): number {
    const terminalStatuses: ReminderOccurrenceRow["status"][] = ["delivered", "cancelled"];
    const summary = database
      .select({
        count: sql<number>`count(*)`,
        oldest: sql<string | null>`min(${schema.reminderOccurrences.updatedAt})`,
        bytes: sql<number>`coalesce(sum(
          128 +
          length(cast(${schema.reminderOccurrences.id} as blob)) +
          length(cast(${schema.reminderOccurrences.taskId} as blob)) +
          length(cast(${schema.reminderOccurrences.scheduledAt} as blob)) +
          length(cast(${schema.reminderOccurrences.status} as blob)) +
          coalesce(length(cast(${schema.reminderOccurrences.claimOwner} as blob)), 0) +
          coalesce(length(cast(${schema.reminderOccurrences.claimExpiresAt} as blob)), 0) +
          length(cast(${schema.reminderOccurrences.nextAttemptAt} as blob)) +
          coalesce(length(cast(${schema.reminderOccurrences.deliveredAt} as blob)), 0) +
          coalesce(length(cast(${schema.reminderOccurrences.deliveredChannel} as blob)), 0) +
          coalesce(length(cast(${schema.reminderOccurrences.lastError} as blob)), 0) +
          length(cast(${schema.reminderOccurrences.createdAt} as blob)) +
          length(cast(${schema.reminderOccurrences.updatedAt} as blob))
        ), 0)`,
      })
      .from(schema.reminderOccurrences)
      .where(inArray(schema.reminderOccurrences.status, terminalStatuses))
      .get();
    const cutoff = new Date(Date.parse(now) - REMINDER_TERMINAL_AUDIT_RETENTION_MS).toISOString();
    if (
      Number(summary?.count ?? 0) <= REMINDER_TERMINAL_AUDIT_MAX_ROWS &&
      Number(summary?.bytes ?? 0) <= REMINDER_TERMINAL_AUDIT_MAX_BYTES &&
      (!summary?.oldest || summary.oldest >= cutoff)
    ) {
      return 0;
    }

    // Hydrate terminal rows only when the indexed aggregate says a policy boundary was crossed.
    const terminal = database
      .select()
      .from(schema.reminderOccurrences)
      .where(inArray(schema.reminderOccurrences.status, terminalStatuses))
      .orderBy(desc(schema.reminderOccurrences.updatedAt), desc(schema.reminderOccurrences.id))
      .all() as ReminderOccurrenceRow[];
    const tasks =
      knownTasks ??
      new Map(
        (database.select().from(schema.tasks).all() as TaskRow[]).map((task) => [task.id, task]),
      );
    const protectedIds = new Set<string>();
    for (const task of tasks.values()) {
      const scheduledAt = normalizedTaskReminder(task);
      if (scheduledAt) protectedIds.add(reminderOccurrenceId(task.id, scheduledAt));
    }
    const removable = selectReminderOccurrenceCompaction(terminal, protectedIds, now);
    let compacted = 0;
    for (const id of removable) {
      compacted += this.mutationChanges(
        database
          .delete(schema.reminderOccurrences)
          .where(
            and(
              eq(schema.reminderOccurrences.id, id),
              inArray(schema.reminderOccurrences.status, terminalStatuses),
            ),
          )
          .run(),
      );
    }
    return compacted;
  }

  private reconcileReminderOccurrencesInDatabase(
    database: ReminderDatabase,
    nowInput: string,
  ): ReminderReconcileResult {
    const now = normalizeReminderTimestamp(nowInput);
    const tasks = database.select().from(schema.tasks).all() as TaskRow[];
    const tasksById = new Map(tasks.map((task) => [task.id, task]));
    // Delivered history is terminal and irrelevant to ordinary reconciliation. Cancelled history
    // is bounded by compaction and is included so an exact task intent can be reactivated.
    const occurrences = database
      .select()
      .from(schema.reminderOccurrences)
      .where(inArray(schema.reminderOccurrences.status, ["pending", "claimed", "cancelled"]))
      .all() as ReminderOccurrenceRow[];
    const occurrencesById = new Map(occurrences.map((occurrence) => [occurrence.id, occurrence]));
    let materialized = 0;
    let reactivated = 0;
    let cancelled = 0;
    let releasedClaims = 0;

    for (const occurrence of occurrences) {
      if (occurrence.status === "delivered") continue;
      const reminder = normalizedTaskReminder(tasksById.get(occurrence.taskId));
      if (reminder !== occurrence.scheduledAt) {
        if (occurrence.status !== "cancelled") {
          const result = database
            .update(schema.reminderOccurrences)
            .set({
              status: "cancelled",
              claimOwner: null,
              claimExpiresAt: null,
              deliveredAt: null,
              deliveredChannel: null,
              updatedAt: now,
            })
            .where(
              and(
                eq(schema.reminderOccurrences.id, occurrence.id),
                ne(schema.reminderOccurrences.status, "delivered"),
              ),
            )
            .run();
          const changed = this.mutationChanges(result);
          cancelled += changed;
          if (changed > 0) {
            occurrencesById.set(occurrence.id, {
              ...occurrence,
              status: "cancelled",
              claimOwner: null,
              claimExpiresAt: null,
              deliveredAt: null,
              deliveredChannel: null,
              updatedAt: now,
            });
          }
        }
        continue;
      }

      if (occurrence.status === "cancelled") {
        const result = database
          .update(schema.reminderOccurrences)
          .set({
            status: "pending",
            claimOwner: null,
            claimExpiresAt: null,
            attempts: 0,
            nextAttemptAt: occurrence.scheduledAt,
            deliveredAt: null,
            deliveredChannel: null,
            lastError: null,
            updatedAt: now,
          })
          .where(
            and(
              eq(schema.reminderOccurrences.id, occurrence.id),
              eq(schema.reminderOccurrences.status, "cancelled"),
            ),
          )
          .run();
        const changed = this.mutationChanges(result);
        reactivated += changed;
        if (changed > 0) {
          occurrencesById.set(occurrence.id, {
            ...occurrence,
            status: "pending",
            claimOwner: null,
            claimExpiresAt: null,
            attempts: 0,
            nextAttemptAt: occurrence.scheduledAt,
            deliveredAt: null,
            deliveredChannel: null,
            lastError: null,
            updatedAt: now,
          });
        }
        continue;
      }

      if (
        occurrence.status === "claimed" &&
        occurrence.claimExpiresAt !== null &&
        occurrence.claimExpiresAt <= now
      ) {
        const result = database
          .update(schema.reminderOccurrences)
          .set({
            status: "pending",
            claimOwner: null,
            claimExpiresAt: null,
            nextAttemptAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(schema.reminderOccurrences.id, occurrence.id),
              eq(schema.reminderOccurrences.status, "claimed"),
              lte(schema.reminderOccurrences.claimExpiresAt, now),
            ),
          )
          .run();
        const changed = this.mutationChanges(result);
        releasedClaims += changed;
        if (changed > 0) {
          occurrencesById.set(occurrence.id, {
            ...occurrence,
            status: "pending",
            claimOwner: null,
            claimExpiresAt: null,
            nextAttemptAt: now,
            updatedAt: now,
          });
        }
      }
    }

    for (const task of tasks) {
      const scheduledAt = normalizedTaskReminder(task);
      if (!scheduledAt) continue;
      const id = reminderOccurrenceId(task.id, scheduledAt);
      if (occurrencesById.has(id)) continue;
      const occurrence: ReminderOccurrenceRow = {
        id,
        taskId: task.id,
        scheduledAt,
        status: "pending",
        claimOwner: null,
        claimExpiresAt: null,
        attempts: 0,
        nextAttemptAt: scheduledAt,
        deliveredAt: null,
        deliveredChannel: null,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      };
      const result = database
        .insert(schema.reminderOccurrences)
        .values(occurrence)
        .onConflictDoNothing()
        .run();
      const changed = this.mutationChanges(result);
      materialized += changed;
      if (changed > 0) occurrencesById.set(id, occurrence);
    }

    const compacted = this.compactReminderOccurrencesInDatabase(database, now, tasksById);
    return {
      changes: materialized + reactivated + cancelled + releasedClaims + compacted,
      materialized,
      reactivated,
      cancelled,
      releasedClaims,
      compacted,
    };
  }

  acquireReminderDeliveryLease(
    ownerId: string,
    nowInput: string,
    expiresAtInput: string,
  ): ReminderLeaseMutationResult {
    assertReminderOwner(ownerId);
    const now = normalizeReminderTimestamp(nowInput);
    const expiresAt = normalizeReminderTimestamp(expiresAtInput);
    if (expiresAt <= now) throw new RangeError("Reminder owner lease must expire in the future");

    return this.withReminderTransaction((database) => {
      const current = database
        .select()
        .from(schema.reminderDeliveryLease)
        .where(eq(schema.reminderDeliveryLease.scope, REMINDER_DELIVERY_LEASE_SCOPE))
        .get() as ReminderDeliveryLeaseRow | undefined;
      if (current && current.ownerId !== ownerId && current.expiresAt > now) {
        return { changes: 0, lease: cloneLease(current) };
      }

      if (!current) {
        const lease: ReminderDeliveryLeaseRow = {
          scope: REMINDER_DELIVERY_LEASE_SCOPE,
          ownerId,
          expiresAt,
          createdAt: now,
          updatedAt: now,
        };
        const result = database.insert(schema.reminderDeliveryLease).values(lease).run();
        return { changes: this.mutationChanges(result), lease };
      }

      const result = database
        .update(schema.reminderDeliveryLease)
        .set({ ownerId, expiresAt, updatedAt: now })
        .where(
          and(
            eq(schema.reminderDeliveryLease.scope, REMINDER_DELIVERY_LEASE_SCOPE),
            eq(schema.reminderDeliveryLease.ownerId, current.ownerId),
            eq(schema.reminderDeliveryLease.expiresAt, current.expiresAt),
          ),
        )
        .run();
      const changes = this.mutationChanges(result);
      const lease = changes > 0 ? { ...current, ownerId, expiresAt, updatedAt: now } : current;
      return { changes, lease: cloneLease(lease) };
    });
  }

  renewReminderDeliveryLease(
    ownerId: string,
    nowInput: string,
    expiresAtInput: string,
  ): ReminderLeaseMutationResult {
    assertReminderOwner(ownerId);
    const now = normalizeReminderTimestamp(nowInput);
    const expiresAt = normalizeReminderTimestamp(expiresAtInput);
    if (expiresAt <= now) throw new RangeError("Reminder owner lease must expire in the future");

    return this.withReminderTransaction((database) => {
      const current = database
        .select()
        .from(schema.reminderDeliveryLease)
        .where(eq(schema.reminderDeliveryLease.scope, REMINDER_DELIVERY_LEASE_SCOPE))
        .get() as ReminderDeliveryLeaseRow | undefined;
      if (!current || current.ownerId !== ownerId || current.expiresAt <= now) {
        return { changes: 0, lease: current ? cloneLease(current) : null };
      }
      const result = database
        .update(schema.reminderDeliveryLease)
        .set({ expiresAt, updatedAt: now })
        .where(
          and(
            eq(schema.reminderDeliveryLease.scope, REMINDER_DELIVERY_LEASE_SCOPE),
            eq(schema.reminderDeliveryLease.ownerId, ownerId),
            eq(schema.reminderDeliveryLease.expiresAt, current.expiresAt),
          ),
        )
        .run();
      const changes = this.mutationChanges(result);
      return {
        changes,
        lease: cloneLease(changes > 0 ? { ...current, expiresAt, updatedAt: now } : current),
      };
    });
  }

  releaseReminderDeliveryLease(ownerId: string): MutationResult {
    assertReminderOwner(ownerId);
    return this.withReminderTransaction((database) => ({
      changes: this.mutationChanges(
        database
          .delete(schema.reminderDeliveryLease)
          .where(
            and(
              eq(schema.reminderDeliveryLease.scope, REMINDER_DELIVERY_LEASE_SCOPE),
              eq(schema.reminderDeliveryLease.ownerId, ownerId),
            ),
          )
          .run(),
      ),
    }));
  }

  reconcileReminderOccurrences(now: string): ReminderReconcileResult {
    return this.withReminderTransaction((database) =>
      this.reconcileReminderOccurrencesInDatabase(database, now),
    );
  }

  getReminderOccurrence(id: string): ReminderOccurrenceRow | undefined {
    return this.withReminderTransaction(
      (database) =>
        database
          .select()
          .from(schema.reminderOccurrences)
          .where(eq(schema.reminderOccurrences.id, id))
          .get() as ReminderOccurrenceRow | undefined,
    );
  }

  getReminderOccurrencesByIds(ids: string[]): ReminderOccurrenceRow[] {
    return this.q.getReminderOccurrencesByIds(ids);
  }

  insertReminderOccurrence(row: ReminderOccurrenceRow): void {
    this.withReminderTransaction((database) => {
      database.insert(schema.reminderOccurrences).values(row).run();
    });
  }

  upsertReminderOccurrences(rows: ReminderOccurrenceRow[]): MutationResult {
    const upsert = (): MutationResult => this.q.upsertReminderOccurrences(rows);
    return this.activeTransactionDb ? upsert() : this.runInTransaction(upsert);
  }

  deleteReminderOccurrence(id: string): MutationResult {
    return this.withReminderTransaction((database) => ({
      changes: this.mutationChanges(
        database
          .delete(schema.reminderOccurrences)
          .where(eq(schema.reminderOccurrences.id, id))
          .run(),
      ),
    }));
  }

  claimDueReminderOccurrences(
    ownerId: string,
    nowInput: string,
    claimExpiresAtInput: string,
    limit: number,
  ): ReminderClaimMutationResult {
    assertReminderOwner(ownerId);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError("Reminder claim batch limit must be between 1 and 100");
    }
    const now = normalizeReminderTimestamp(nowInput);
    const claimExpiresAt = normalizeReminderTimestamp(claimExpiresAtInput);
    if (claimExpiresAt <= now) throw new RangeError("Reminder claim must expire in the future");

    return this.withReminderTransaction((database) => {
      const lease = database
        .select()
        .from(schema.reminderDeliveryLease)
        .where(eq(schema.reminderDeliveryLease.scope, REMINDER_DELIVERY_LEASE_SCOPE))
        .get() as ReminderDeliveryLeaseRow | undefined;
      if (!lease || lease.ownerId !== ownerId || lease.expiresAt <= now) {
        return { changes: 0, occurrences: [] };
      }
      const reconciled = this.reconcileReminderOccurrencesInDatabase(database, now);

      // Recover a committed batch whose response was lost before claiming anything new. The
      // owner/expiry index keeps this bounded lookup independent of terminal audit history.
      const recovered = database
        .select()
        .from(schema.reminderOccurrences)
        .where(
          and(
            eq(schema.reminderOccurrences.status, "claimed"),
            eq(schema.reminderOccurrences.claimOwner, ownerId),
            gt(schema.reminderOccurrences.claimExpiresAt, now),
          ),
        )
        .orderBy(
          schema.reminderOccurrences.nextAttemptAt,
          schema.reminderOccurrences.scheduledAt,
          schema.reminderOccurrences.id,
        )
        .limit(limit)
        .all() as ReminderOccurrenceRow[];

      const candidates = database
        .select()
        .from(schema.reminderOccurrences)
        .where(
          and(
            eq(schema.reminderOccurrences.status, "pending"),
            lte(schema.reminderOccurrences.nextAttemptAt, now),
            lte(schema.reminderOccurrences.scheduledAt, now),
          ),
        )
        .orderBy(
          schema.reminderOccurrences.nextAttemptAt,
          schema.reminderOccurrences.scheduledAt,
          schema.reminderOccurrences.id,
        )
        .limit(limit - recovered.length)
        .all() as ReminderOccurrenceRow[];

      const claimed: ReminderOccurrenceRow[] = [];
      let claimChanges = 0;
      for (const candidate of candidates) {
        const result = database
          .update(schema.reminderOccurrences)
          .set({
            status: "claimed",
            claimOwner: ownerId,
            claimExpiresAt,
            attempts: candidate.attempts + 1,
            updatedAt: now,
          })
          .where(
            and(
              eq(schema.reminderOccurrences.id, candidate.id),
              eq(schema.reminderOccurrences.status, "pending"),
              lte(schema.reminderOccurrences.nextAttemptAt, now),
            ),
          )
          .run();
        const changes = this.mutationChanges(result);
        if (changes < 1) continue;
        claimChanges += changes;
        claimed.push({
          ...candidate,
          status: "claimed",
          claimOwner: ownerId,
          claimExpiresAt,
          attempts: candidate.attempts + 1,
          updatedAt: now,
        });
      }
      return {
        changes: reconciled.changes + claimChanges,
        occurrences: [...recovered, ...claimed].map(cloneOccurrence),
      };
    });
  }

  completeReminderOccurrence(
    occurrenceId: string,
    ownerId: string,
    deliveredAtInput: string,
    channel: string,
  ): ReminderOccurrenceMutationResult {
    assertReminderOwner(ownerId);
    if (
      !channel ||
      channel.length > REMINDER_DELIVERY_CHANNEL_MAX_LENGTH ||
      hasReminderControlCharacters(channel)
    ) {
      throw new TypeError("Reminder delivery channel is invalid");
    }
    const deliveredAt = normalizeReminderTimestamp(deliveredAtInput);

    return this.withReminderTransaction((database) => {
      const current = database
        .select()
        .from(schema.reminderOccurrences)
        .where(eq(schema.reminderOccurrences.id, occurrenceId))
        .get() as ReminderOccurrenceRow | undefined;
      if (!current) return { changes: 0, occurrence: null };
      if (current.status === "delivered") {
        return { changes: 0, occurrence: cloneOccurrence(current) };
      }
      if (current.status !== "claimed" || current.claimOwner !== ownerId) {
        return { changes: 0, occurrence: null };
      }

      const delivered: ReminderOccurrenceRow = {
        ...current,
        status: "delivered",
        claimOwner: null,
        claimExpiresAt: null,
        deliveredAt,
        deliveredChannel: channel,
        lastError: null,
        updatedAt: deliveredAt,
      };
      const occurrenceResult = database
        .update(schema.reminderOccurrences)
        .set(delivered)
        .where(
          and(
            eq(schema.reminderOccurrences.id, occurrenceId),
            eq(schema.reminderOccurrences.status, "claimed"),
            eq(schema.reminderOccurrences.claimOwner, ownerId),
          ),
        )
        .run();
      const occurrenceChanges = this.mutationChanges(occurrenceResult);
      if (occurrenceChanges < 1) return { changes: 0, occurrence: null };

      let taskChanges = 0;
      const task = database
        .select()
        .from(schema.tasks)
        .where(eq(schema.tasks.id, current.taskId))
        .get() as TaskRow | undefined;
      if (task?.remindAt) {
        let normalized: string | null = null;
        try {
          normalized = normalizeReminderTimestamp(task.remindAt);
        } catch {
          // Invalid legacy task values do not authorize clearing.
        }
        if (normalized === current.scheduledAt) {
          taskChanges = this.mutationChanges(
            database
              .update(schema.tasks)
              .set({ remindAt: null, updatedAt: deliveredAt })
              .where(and(eq(schema.tasks.id, task.id), eq(schema.tasks.remindAt, task.remindAt)))
              .run(),
          );
        }
      }

      const compacted = this.compactReminderOccurrencesInDatabase(database, deliveredAt);
      return {
        changes: occurrenceChanges + taskChanges + compacted,
        occurrence: cloneOccurrence(delivered),
      };
    });
  }

  failReminderOccurrence(
    occurrenceId: string,
    ownerId: string,
    failedAtInput: string,
    retryAtInput: string,
    error: string,
  ): ReminderOccurrenceMutationResult {
    assertReminderOwner(ownerId);
    const failedAt = normalizeReminderTimestamp(failedAtInput);
    const requestedRetryAt = normalizeReminderTimestamp(retryAtInput);
    const maximumRetryAt = new Date(Date.parse(failedAt) + 60 * 60_000).toISOString();
    const retryAt =
      requestedRetryAt < failedAt
        ? failedAt
        : requestedRetryAt > maximumRetryAt
          ? maximumRetryAt
          : requestedRetryAt;
    const boundedError = sanitizeReminderError(error) || null;

    return this.withReminderTransaction((database) => {
      const current = database
        .select()
        .from(schema.reminderOccurrences)
        .where(eq(schema.reminderOccurrences.id, occurrenceId))
        .get() as ReminderOccurrenceRow | undefined;
      if (!current) return { changes: 0, occurrence: null };
      if (current.status === "delivered") {
        return { changes: 0, occurrence: cloneOccurrence(current) };
      }
      if (current.status !== "claimed" || current.claimOwner !== ownerId) {
        return { changes: 0, occurrence: null };
      }

      const task = database
        .select()
        .from(schema.tasks)
        .where(eq(schema.tasks.id, current.taskId))
        .get() as TaskRow | undefined;
      const stale = normalizedTaskReminder(task) !== current.scheduledAt;
      const next: ReminderOccurrenceRow = stale
        ? {
            ...current,
            status: "cancelled",
            claimOwner: null,
            claimExpiresAt: null,
            deliveredAt: null,
            deliveredChannel: null,
            lastError: boundedError,
            updatedAt: failedAt,
          }
        : {
            ...current,
            status: "pending",
            claimOwner: null,
            claimExpiresAt: null,
            nextAttemptAt: retryAt,
            deliveredAt: null,
            deliveredChannel: null,
            lastError: boundedError,
            updatedAt: failedAt,
          };
      const result = database
        .update(schema.reminderOccurrences)
        .set(next)
        .where(
          and(
            eq(schema.reminderOccurrences.id, occurrenceId),
            eq(schema.reminderOccurrences.status, "claimed"),
            eq(schema.reminderOccurrences.claimOwner, ownerId),
          ),
        )
        .run();
      const occurrenceChanges = this.mutationChanges(result);
      if (occurrenceChanges < 1) return { changes: 0, occurrence: null };
      const compacted = this.compactReminderOccurrencesInDatabase(database, failedAt);
      return { changes: occurrenceChanges + compacted, occurrence: cloneOccurrence(next) };
    });
  }

  listReminderOccurrencesByTaskIds(taskIds: string[]): ReminderOccurrenceRow[] {
    const uniqueIds = [...new Set(taskIds)];
    const occurrences: ReminderOccurrenceRow[] = [];
    for (let offset = 0; offset < uniqueIds.length; offset += SQLITE_SAFE_ID_BATCH_SIZE) {
      occurrences.push(
        ...(this.db
          .select()
          .from(schema.reminderOccurrences)
          .where(
            inArray(
              schema.reminderOccurrences.taskId,
              uniqueIds.slice(offset, offset + SQLITE_SAFE_ID_BATCH_SIZE),
            ),
          )
          .all() as ReminderOccurrenceRow[]),
      );
    }
    return occurrences
      .map(cloneOccurrence)
      .sort(
        (left, right) =>
          left.scheduledAt.localeCompare(right.scheduledAt) || left.id.localeCompare(right.id),
      );
  }

  getReminderDeliveryDiagnostics(nowInput: string): ReminderDeliveryDiagnostics {
    const now = normalizeReminderTimestamp(nowInput);
    const lease = this.db
      .select()
      .from(schema.reminderDeliveryLease)
      .where(eq(schema.reminderDeliveryLease.scope, REMINDER_DELIVERY_LEASE_SCOPE))
      .get() as ReminderDeliveryLeaseRow | undefined;
    const occurrences = (
      this.db
        .select()
        .from(schema.reminderOccurrences)
        .orderBy(schema.reminderOccurrences.scheduledAt, schema.reminderOccurrences.id)
        .all() as ReminderOccurrenceRow[]
    ).map(cloneOccurrence);
    const counts = { pending: 0, claimed: 0, delivered: 0, cancelled: 0 };
    let dueCount = 0;
    let nextDueAt: string | null = null;
    for (const occurrence of occurrences) {
      counts[occurrence.status] += 1;
      if (
        occurrence.status === "pending" &&
        occurrence.scheduledAt <= now &&
        occurrence.nextAttemptAt <= now
      ) {
        dueCount += 1;
      }
      if (occurrence.status === "pending") {
        const dueAt =
          occurrence.nextAttemptAt > occurrence.scheduledAt
            ? occurrence.nextAttemptAt
            : occurrence.scheduledAt;
        if (nextDueAt === null || dueAt < nextDueAt) nextDueAt = dueAt;
      }
    }
    return { lease: lease ? cloneLease(lease) : null, occurrences, counts, dueCount, nextDueAt };
  }

  // ── Task-Tag Relations ──

  getTaskTags(taskId: string): TaskTagJoin[] {
    return this.q.getTaskTags(taskId);
  }

  getTaskTagsByTaskIds(taskIds: string[]): TaskTagJoin[] {
    return this.q.getTaskTagsByTaskIds(taskIds);
  }

  listAllTaskTags(): TaskTagJoin[] {
    return this.q.listAllTaskTags();
  }

  insertTaskTag(taskId: string, tagId: string): MutationResult {
    return this.q.insertTaskTag(taskId, tagId);
  }

  insertManyTaskTags(taskTags: Array<{ taskId: string; tagId: string }>): MutationResult {
    const insert = (): MutationResult => this.q.insertManyTaskTags(taskTags);
    return this.activeTransactionDb ? insert() : this.runInTransaction(insert);
  }

  deleteTaskTags(taskId: string): MutationResult {
    return this.q.deleteTaskTags(taskId);
  }

  deleteManyTaskTags(taskIds: string[]): MutationResult {
    const remove = (): MutationResult => this.q.deleteManyTaskTags(taskIds);
    return this.activeTransactionDb ? remove() : this.runInTransaction(remove);
  }

  // ── Projects ──

  listProjects(): ProjectRow[] {
    return this.q.listProjects();
  }

  getProject(id: string): ProjectRow[] {
    return this.q.getProject(id);
  }

  getProjectByName(name: string): ProjectRow[] {
    return this.q.getProjectByName(name);
  }

  insertProject(project: ProjectRow): MutationResult {
    return this.q.insertProject(project);
  }

  updateProject(id: string, data: Partial<ProjectRow>): MutationResult {
    return this.q.updateProject(id, data);
  }

  deleteProject(id: string): MutationResult {
    return this.q.deleteProject(id);
  }

  // ── Tags ──

  listTags(): TagRow[] {
    return this.q.listTags();
  }

  getTag(id: string): TagRow[] {
    return this.q.getTag(id);
  }

  getTagByName(name: string): TagRow[] {
    return this.q.getTagByName(name);
  }

  insertTag(tag: TagRow): MutationResult {
    return this.q.insertTag(tag);
  }

  deleteTag(id: string): MutationResult {
    return this.q.deleteTag(id);
  }

  // ── Plugin Settings ──

  loadPluginSettings(pluginId: string): PluginSettingsRow | undefined {
    return this.q.loadPluginSettings(pluginId);
  }

  savePluginSettings(pluginId: string, settings: string): void {
    this.q.savePluginSettings(pluginId, settings);
  }

  // ── App Settings ──

  getAppSetting(key: string): AppSettingRow | undefined {
    return this.q.getAppSetting(key);
  }

  listAllAppSettings(): AppSettingRow[] {
    return this.q.listAllAppSettings();
  }

  setAppSetting(key: string, value: string): void {
    this.q.setAppSetting(key, value);
  }

  deleteAppSetting(key: string): MutationResult {
    return this.q.deleteAppSetting(key);
  }

  // ── Chat Messages ──

  listChatMessages(sessionId: string): ChatMessageRow[] {
    return this.q.listChatMessages(sessionId);
  }

  insertChatMessage(msg: ChatMessageRow): MutationResult {
    return this.q.insertChatMessage(msg);
  }

  deleteChatSession(sessionId: string): MutationResult {
    return this.q.deleteChatSession(sessionId);
  }

  getLatestSessionId(): { sessionId: string } | undefined {
    return this.q.getLatestSessionId();
  }

  listChatSessions(): ChatSessionInfo[] {
    const rows = this.q.listChatSessions();
    return rows.map((row) => {
      // Derive title from first user message or stored override
      const override = this.q.getAppSetting(`chat_session_title:${row.sessionId}`);
      let title = override?.value ?? "";
      if (!title) {
        const firstMsg = this.q.getFirstUserMessage(row.sessionId);
        title = firstMsg?.content?.slice(0, 40) ?? "New chat";
      }
      return {
        sessionId: row.sessionId,
        title,
        createdAt: row.createdAt ?? new Date().toISOString(),
        messageCount: row.messageCount,
      };
    });
  }

  renameChatSession(sessionId: string, title: string): void {
    this.q.setAppSetting(`chat_session_title:${sessionId}`, title);
  }

  // ── Plugin Permissions ──

  getPluginPermissions(pluginId: string): string[] | null {
    return this.q.getPluginPermissions(pluginId);
  }

  setPluginPermissions(pluginId: string, permissions: string[]): void {
    this.q.setPluginPermissions(pluginId, permissions);
  }

  deletePluginPermissions(pluginId: string): MutationResult {
    return this.q.deletePluginPermissions(pluginId);
  }

  // ── Task Templates ──

  listTemplates(): TemplateRow[] {
    return this.q.listTemplates();
  }

  getTemplate(id: string): TemplateRow | undefined {
    return this.q.getTemplate(id);
  }

  insertTemplate(template: TemplateRow): MutationResult {
    return this.q.insertTemplate(template);
  }

  updateTemplate(id: string, data: Partial<TemplateRow>): MutationResult {
    return this.q.updateTemplate(id, data);
  }

  deleteTemplate(id: string): MutationResult {
    return this.q.deleteTemplate(id);
  }

  // ── Sections ──

  listSections(projectId: string): SectionRow[] {
    return this.q.listSections(projectId);
  }

  getSection(id: string): SectionRow | undefined {
    return this.q.getSection(id);
  }

  getSectionsByIds(ids: string[]): SectionRow[] {
    return this.q.getSectionsByIds(ids);
  }

  insertSection(section: SectionRow): MutationResult {
    return this.q.insertSection(section);
  }

  updateSection(id: string, data: Partial<SectionRow>): MutationResult {
    return this.q.updateSection(id, data);
  }

  deleteSection(id: string): MutationResult {
    return this.q.deleteSection(id);
  }

  // ── Task Comments ──

  listTaskComments(taskId: string): TaskCommentRow[] {
    return this.q.listTaskComments(taskId);
  }

  listTaskCommentsByTaskIds(taskIds: string[]): TaskCommentRow[] {
    return this.q.listTaskCommentsByTaskIds(taskIds);
  }

  getTaskComment(id: string): TaskCommentRow | undefined {
    return this.q.getTaskComment(id);
  }

  getTaskCommentsByIds(ids: string[]): TaskCommentRow[] {
    return this.q.getTaskCommentsByIds(ids);
  }

  insertTaskComment(comment: TaskCommentRow): MutationResult {
    return this.q.insertTaskComment(comment);
  }

  insertManyTaskComments(comments: TaskCommentRow[]): MutationResult {
    const insert = (): MutationResult => this.q.insertManyTaskComments(comments);
    return this.activeTransactionDb ? insert() : this.runInTransaction(insert);
  }

  updateTaskComment(id: string, data: Partial<TaskCommentRow>): MutationResult {
    return this.q.updateTaskComment(id, data);
  }

  deleteTaskComment(id: string): MutationResult {
    return this.q.deleteTaskComment(id);
  }

  // ── Task Activity ──

  listTaskActivity(taskId: string): TaskActivityRow[] {
    return this.q.listTaskActivity(taskId);
  }

  listTaskActivityByTaskIds(taskIds: string[]): TaskActivityRow[] {
    return this.q.listTaskActivityByTaskIds(taskIds);
  }

  getTaskActivity(id: string): TaskActivityRow | undefined {
    return this.q.getTaskActivity(id);
  }

  getTaskActivityByIds(ids: string[]): TaskActivityRow[] {
    return this.q.getTaskActivityByIds(ids);
  }

  insertTaskActivity(activity: TaskActivityRow): MutationResult {
    return this.q.insertTaskActivity(activity);
  }

  insertManyTaskActivity(activity: TaskActivityRow[]): MutationResult {
    const insert = (): MutationResult => this.q.insertManyTaskActivity(activity);
    return this.activeTransactionDb ? insert() : this.runInTransaction(insert);
  }

  deleteTaskActivity(id: string): MutationResult {
    return this.q.deleteTaskActivity(id);
  }

  // ── Daily Stats ──

  getDailyStat(date: string): DailyStatRow | undefined {
    return this.q.getDailyStat(date);
  }

  upsertDailyStat(stat: DailyStatRow): MutationResult {
    return this.q.upsertDailyStat(stat);
  }

  listDailyStats(startDate: string, endDate: string): DailyStatRow[] {
    return this.q.listDailyStats(startDate, endDate);
  }

  // ── Task Relations ──

  listTaskRelations(): TaskRelationRow[] {
    return this.q.listTaskRelations();
  }

  getTaskRelations(taskId: string): TaskRelationRow[] {
    return this.q.getTaskRelations(taskId);
  }

  getTaskRelationsByTaskIds(taskIds: string[]): TaskRelationRow[] {
    return this.q.getTaskRelationsByTaskIds(taskIds);
  }

  insertTaskRelation(relation: TaskRelationRow): MutationResult {
    return this.q.insertTaskRelation(relation);
  }

  insertManyTaskRelations(relations: TaskRelationRow[]): MutationResult {
    const insert = (): MutationResult => this.q.insertManyTaskRelations(relations);
    return this.activeTransactionDb ? insert() : this.runInTransaction(insert);
  }

  deleteTaskRelation(taskId: string, relatedTaskId: string): MutationResult {
    return this.q.deleteTaskRelation(taskId, relatedTaskId);
  }

  deleteAllTaskRelations(taskId: string): MutationResult {
    return this.q.deleteAllTaskRelations(taskId);
  }

  // ── AI Memories ──

  listAiMemories(): AiMemoryRow[] {
    return this.q.listAiMemories();
  }

  insertAiMemory(row: AiMemoryRow): MutationResult {
    return this.q.insertAiMemory(row);
  }

  updateAiMemory(id: string, content: string, category: AiMemoryRow["category"]): MutationResult {
    return this.q.updateAiMemory(id, content, category);
  }

  deleteAiMemory(id: string): MutationResult {
    return this.q.deleteAiMemory(id);
  }

  // ── Complete backup storage primitives ──

  captureCompleteBackupSnapshot(): StorageMigrationSnapshot {
    return this.runInTransaction(() =>
      readStorageSnapshot(
        this.activeTransactionDb as BaseSQLiteDatabase<"sync", unknown, typeof schema>,
      ),
    );
  }

  isCompleteBackupRestoreReady(): boolean {
    return isCompleteBackupRestoreReadySnapshot(this.captureCompleteBackupSnapshot());
  }

  restoreCompleteBackupSnapshot(
    snapshot: StorageMigrationSnapshot,
    options: CompleteBackupSnapshotRestoreOptions = {},
  ): MutationResult {
    assertCompleteBackupStorageSnapshot(snapshot);
    return this.runInTransaction(() => {
      const transactionDb = this.activeTransactionDb as BaseSQLiteDatabase<
        "sync",
        unknown,
        typeof schema
      >;
      const target = readStorageSnapshot(transactionDb);
      if (!isCompleteBackupRestoreReadySnapshot(target)) {
        throw new CompleteBackupError(
          "Complete backup restore target is not empty",
          "BACKUP_TARGET_NOT_EMPTY",
        );
      }
      copyStorageSnapshot(transactionDb, snapshot, options);
      if (options.restoreAuthority) {
        if (options.restoreAuthority.key !== "complete_backup_restore_authority") {
          throw new CompleteBackupError(
            "Complete backup restore authority key is invalid",
            "BACKUP_RESTORE_FAILED",
          );
        }
        transactionDb
          .delete(schema.appSettings)
          .where(eq(schema.appSettings.key, options.restoreAuthority.key))
          .run();
        transactionDb.insert(schema.appSettings).values(options.restoreAuthority).run();
        options.onRecordRestored?.("restoreAuthority", 1);
      }
      const changes =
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
        (options.restoreAuthority ? 1 : 0);
      return { changes };
    });
  }

  runInTransaction<T>(operation: () => T): T {
    const previousQueries = this.q;
    const previousTransactionDb = this.activeTransactionDb;
    return this.db.transaction((tx) => {
      const transactionDb = tx as BaseSQLiteDatabase<"sync", unknown, typeof schema>;
      this.q = createQueries(transactionDb, this.options) as unknown as StorageQueries;
      this.activeTransactionDb = transactionDb;
      try {
        return operation();
      } finally {
        this.q = previousQueries;
        this.activeTransactionDb = previousTransactionDb;
      }
    });
  }
}
