import type { StorageMigrationSnapshot } from "./storage-snapshot.js";

/** Row types matching DB schema (without hydrated relations). */

export interface TaskRow {
  id: string;
  title: string;
  description: string | null;
  status: "pending" | "completed" | "cancelled";
  priority: number | null;
  dueDate: string | null;
  dueTime: boolean;
  completedAt: string | null;
  projectId: string | null;
  recurrence: string | null;
  /** ID of the occurrence whose completion generated this task. */
  recurrenceSourceId: string | null;
  /** Internal durable retry binding for a task-creating application mutation. */
  creationIdentity?: string | null;
  /** Canonical request fingerprint bound to creationIdentity. */
  creationFingerprint?: string | null;
  parentId: string | null;
  remindAt: string | null;
  estimatedMinutes: number | null;
  actualMinutes: number | null;
  deadline: string | null;
  isSomeday: boolean;
  sectionId: string | null;
  dreadLevel: number | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface SectionRow {
  id: string;
  projectId: string;
  name: string;
  sortOrder: number;
  isCollapsed: boolean;
  createdAt: string;
}

export interface TaskCommentRow {
  id: string;
  taskId: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

export interface TaskActivityRow {
  id: string;
  taskId: string;
  action: string;
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  createdAt: string;
}

export interface DailyStatRow {
  id: string;
  date: string;
  tasksCompleted: number;
  tasksCreated: number;
  minutesTracked: number;
  streak: number;
  createdAt: string;
}

export interface ProjectRow {
  id: string;
  name: string;
  color: string;
  icon: string | null;
  parentId: string | null;
  isFavorite: boolean;
  viewStyle: "list" | "board" | "calendar";
  sortOrder: number;
  archived: boolean;
  createdAt: string;
}

export interface TagRow {
  id: string;
  name: string;
  color: string;
}

export interface TaskTagJoin {
  task_tags: { taskId: string; tagId: string };
  tags: TagRow;
}

export interface TaskStorageFilter {
  status?: "pending" | "completed" | "cancelled";
  projectId?: string;
  sectionId?: string | null;
  parentId?: string | null;
  priority?: number;
  dueBefore?: string;
  dueAfter?: string;
}

export interface PluginSettingsRow {
  pluginId: string;
  settings: string;
  updatedAt: string;
}

export interface AppSettingRow {
  key: string;
  value: string;
  updatedAt: string;
}

export interface ChatMessageRow {
  id?: number;
  sessionId: string;
  role: string;
  content: string;
  toolCallId: string | null;
  toolCalls: string | null;
  createdAt: string;
}

export interface ChatSessionInfo {
  sessionId: string;
  title: string;
  createdAt: string;
  messageCount: number;
}

export interface TemplateRow {
  id: string;
  name: string;
  title: string;
  description: string | null;
  priority: number | null;
  tags: string | null;
  projectId: string | null;
  recurrence: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface TaskRelationRow {
  taskId: string;
  relatedTaskId: string;
  type: "blocks";
}

export interface AiMemoryRow {
  id: string;
  content: string;
  category: "preference" | "habit" | "context" | "instruction" | "pattern";
  createdAt: string;
  updatedAt: string;
}

export const REMINDER_DELIVERY_LEASE_SCOPE = "global" as const;
export const REMINDER_OWNER_ID_MAX_LENGTH = 128;
export const REMINDER_DELIVERY_CHANNEL_MAX_LENGTH = 64;
export const REMINDER_ERROR_MAX_LENGTH = 1000;

export type ReminderOccurrenceStatus = "pending" | "claimed" | "delivered" | "cancelled";

/** Durable audit and retry state for one task reminder time. */
export interface ReminderOccurrenceRow {
  id: string;
  taskId: string;
  scheduledAt: string;
  status: ReminderOccurrenceStatus;
  claimOwner: string | null;
  claimExpiresAt: string | null;
  attempts: number;
  nextAttemptAt: string;
  deliveredAt: string | null;
  deliveredChannel: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

/** The single global delivery-owner lease. */
export interface ReminderDeliveryLeaseRow {
  scope: typeof REMINDER_DELIVERY_LEASE_SCOPE;
  ownerId: string;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

/** Result type for mutations that report affected row count. */
export interface MutationResult {
  changes: number;
}

export type OperationReceiptState = "pending" | "retryable" | "persistence-pending" | "committed";

/**
 * Durable authority for one retained application mutation identity.
 * Result JSON is an internal exact replay envelope and must never be emitted by
 * diagnostics or logs.
 */
export interface OperationReceiptRow {
  operation: string;
  identity: string;
  identityVersion: number;
  issuedAt: number;
  fingerprint: string;
  state: OperationReceiptState;
  resultJson: string | null;
  resultBytes: number;
  /** Worst-case bytes while pending/in-flight; idle retryable and finalized rows hold zero. */
  reservedResultBytes: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * Unknown structured identities at or before this time were pruned and fail closed.
 * Exact retained sparse exceptions are looked up before this chronological cutoff.
 */
export interface OperationReceiptAuthorityRow {
  scope: "task-mutations";
  prunedThroughIssuedAt: number;
  updatedAt: string;
}

export interface ReminderLeaseMutationResult extends MutationResult {
  lease: ReminderDeliveryLeaseRow | null;
}

export interface ReminderReconcileResult extends MutationResult {
  materialized: number;
  reactivated: number;
  cancelled: number;
  releasedClaims: number;
  compacted: number;
}

export interface ReminderClaimMutationResult extends MutationResult {
  occurrences: ReminderOccurrenceRow[];
}

export interface ReminderOccurrenceMutationResult extends MutationResult {
  occurrence: ReminderOccurrenceRow | null;
}

export interface ReminderDeliveryDiagnostics {
  lease: ReminderDeliveryLeaseRow | null;
  occurrences: ReminderOccurrenceRow[];
  counts: Record<ReminderOccurrenceStatus, number>;
  dueCount: number;
  nextDueAt: string | null;
}

export type CompleteBackupRestoreCategory =
  | "projects"
  | "tags"
  | "sections"
  | "tasks"
  | "taskTags"
  | "pluginSettings"
  | "appSettings"
  | "pluginPermissions"
  | "chatMessages"
  | "templates"
  | "taskComments"
  | "taskActivity"
  | "taskRelations"
  | "dailyStats"
  | "aiMemories"
  | "reminderOccurrences"
  | "reminderDeliveryLease"
  | "operationReceipts"
  | "operationReceiptAuthority"
  | "restoreAuthority";

export interface CompleteBackupSnapshotRestoreOptions {
  /** Reserved authority written atomically after every restored data category. */
  restoreAuthority?: AppSettingRow & { key: "complete_backup_restore_authority" };
  /** Internal deterministic failure-injection/characterization hook. */
  onRecordRestored?: (category: CompleteBackupRestoreCategory, restored: number) => void;
}

/** Parse an ISO datetime and return the canonical UTC millisecond identity form. */
export function normalizeReminderTimestamp(value: string): string {
  if (typeof value !== "string" || !value.includes("T") || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) {
    throw new TypeError("Reminder timestamp must be an ISO 8601 datetime with a UTC offset");
  }
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) throw new TypeError("Reminder timestamp is invalid");
  return new Date(timestamp).toISOString();
}

/** Collision-free deterministic identity for one task and normalized schedule. */
export function reminderOccurrenceId(taskId: string, scheduledAt: string): string {
  return `${encodeURIComponent(taskId)}@${normalizeReminderTimestamp(scheduledAt)}`;
}

export function hasReminderControlCharacters(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
  });
}

/** Remove control characters, collapse whitespace, and cap persisted delivery errors. */
export function sanitizeReminderError(value: string): string {
  const withoutControls = Array.from(value, (character) => {
    const code = character.codePointAt(0) ?? 0;
    return code <= 0x1f || (code >= 0x7f && code <= 0x9f) ? " " : character;
  }).join("");
  const sanitized = withoutControls.replace(/\s+/g, " ").trim();
  return Array.from(sanitized).slice(0, REMINDER_ERROR_MAX_LENGTH).join("");
}

/**
 * Storage abstraction — both SQLite and Markdown backends implement this.
 * Method signatures mirror the existing Queries type for drop-in compatibility.
 */
export interface IStorage {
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
  /** Delete an exact child-before-parent row set without recapturing its hierarchy. */
  deleteTaskRows(ids: string[]): MutationResult;
  updateManyTasks(ids: string[], data: Partial<TaskRow>): MutationResult;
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
  deleteOperationReceipts(
    identities: Array<{ operation: string; identity: string }>,
  ): MutationResult;
  getOperationReceiptAuthority(): OperationReceiptAuthorityRow;
  setOperationReceiptAuthority(authority: OperationReceiptAuthorityRow): void;

  // ── Durable Reminder Delivery ──
  acquireReminderDeliveryLease(
    ownerId: string,
    now: string,
    expiresAt: string,
  ): ReminderLeaseMutationResult;
  renewReminderDeliveryLease(
    ownerId: string,
    now: string,
    expiresAt: string,
  ): ReminderLeaseMutationResult;
  releaseReminderDeliveryLease(ownerId: string): MutationResult;
  reconcileReminderOccurrences(now: string): ReminderReconcileResult;
  getReminderOccurrence(id: string): ReminderOccurrenceRow | undefined;
  getReminderOccurrencesByIds(ids: string[]): ReminderOccurrenceRow[];
  insertReminderOccurrence(row: ReminderOccurrenceRow): void;
  upsertReminderOccurrences(rows: ReminderOccurrenceRow[]): MutationResult;
  deleteReminderOccurrence(id: string): MutationResult;
  claimDueReminderOccurrences(
    ownerId: string,
    now: string,
    claimExpiresAt: string,
    limit: number,
  ): ReminderClaimMutationResult;
  completeReminderOccurrence(
    occurrenceId: string,
    ownerId: string,
    deliveredAt: string,
    channel: string,
  ): ReminderOccurrenceMutationResult;
  failReminderOccurrence(
    occurrenceId: string,
    ownerId: string,
    failedAt: string,
    retryAt: string,
    error: string,
  ): ReminderOccurrenceMutationResult;
  getReminderDeliveryDiagnostics(now: string): ReminderDeliveryDiagnostics;
  /** Exact occurrence rows for a task set, fetched/grouped in one storage pass. */
  listReminderOccurrencesByTaskIds(taskIds: string[]): ReminderOccurrenceRow[];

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
  listChatSessions(): ChatSessionInfo[];
  renameChatSession(sessionId: string, title: string): void;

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

  // ── Task Relations ──
  listTaskRelations(): TaskRelationRow[];
  getTaskRelations(taskId: string): TaskRelationRow[];
  getTaskRelationsByTaskIds(taskIds: string[]): TaskRelationRow[];
  insertTaskRelation(relation: TaskRelationRow): MutationResult;
  insertManyTaskRelations(relations: TaskRelationRow[]): MutationResult;
  deleteTaskRelation(taskId: string, relatedTaskId: string): MutationResult;
  deleteAllTaskRelations(taskId: string): MutationResult;

  // ── Daily Stats ──
  getDailyStat(date: string): DailyStatRow | undefined;
  upsertDailyStat(stat: DailyStatRow): MutationResult;
  listDailyStats(startDate: string, endDate: string): DailyStatRow[];

  // ── AI Memories ──
  listAiMemories(): AiMemoryRow[];
  insertAiMemory(row: AiMemoryRow): MutationResult;
  updateAiMemory(id: string, content: string, category: AiMemoryRow["category"]): MutationResult;
  deleteAiMemory(id: string): MutationResult;

  // ── Complete backup storage primitives ──
  captureCompleteBackupSnapshot(): StorageMigrationSnapshot;
  isCompleteBackupRestoreReady(): boolean;
  restoreCompleteBackupSnapshot(
    snapshot: StorageMigrationSnapshot,
    options?: CompleteBackupSnapshotRestoreOptions,
  ): MutationResult;

  // ── Transaction support ──
  runInTransaction<T>(operation: () => T): T;
}
