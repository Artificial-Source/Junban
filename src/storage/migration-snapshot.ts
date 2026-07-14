import { createHash } from "node:crypto";
import type {
  AiMemoryRow,
  AppSettingRow,
  ChatMessageRow,
  DailyStatRow,
  PluginSettingsRow,
  ProjectRow,
  SectionRow,
  TagRow,
  TaskActivityRow,
  TaskCommentRow,
  TaskRelationRow,
  TaskRow,
  TemplateRow,
  ReminderDeliveryLeaseRow,
  ReminderOccurrenceRow,
  OperationReceiptRow,
  OperationReceiptAuthorityRow,
} from "./interface.js";
import { reminderOccurrenceId } from "./interface.js";
import { parseOperationIdentity } from "../utils/ids.js";
import {
  OPERATION_RECEIPT_MAX_PHYSICAL_TOTAL_BYTES,
  OPERATION_RECEIPT_MAX_RESULT_BYTES,
  OPERATION_RECEIPT_MAX_ROWS,
  OPERATION_RECEIPT_MAX_TOTAL_BYTES,
  operationReceiptCollectionStorageBytes,
  operationReceiptLogicalStorageBytes,
} from "./operation-receipt-retention.js";

export interface TaskTagMigrationRow {
  taskId: string;
  tagId: string;
}

export interface PluginPermissionMigrationRow {
  pluginId: string;
  permissions: string[];
}

/** Every persisted IStorage/domain record representable in SQLite. */
export interface StorageMigrationSnapshot {
  tasks: TaskRow[];
  projects: ProjectRow[];
  tags: TagRow[];
  taskTags: TaskTagMigrationRow[];
  pluginSettings: PluginSettingsRow[];
  appSettings: AppSettingRow[];
  chatMessages: ChatMessageRow[];
  pluginPermissions: PluginPermissionMigrationRow[];
  templates: TemplateRow[];
  sections: SectionRow[];
  taskComments: TaskCommentRow[];
  taskActivity: TaskActivityRow[];
  taskRelations: TaskRelationRow[];
  dailyStats: DailyStatRow[];
  aiMemories: AiMemoryRow[];
  reminderOccurrences: ReminderOccurrenceRow[];
  reminderDeliveryLease: ReminderDeliveryLeaseRow | null;
  operationReceipts: OperationReceiptRow[];
  operationReceiptAuthority: OperationReceiptAuthorityRow;
  /** Markdown can contain a chat file with no messages; SQLite has no session table. */
  emptyChatSessions: string[];
}

export type MigrationCategory =
  | "tasks"
  | "projects"
  | "tags"
  | "taskTags"
  | "pluginSettings"
  | "appSettings"
  | "chatSessions"
  | "chatMessages"
  | "pluginPermissions"
  | "templates"
  | "sections"
  | "taskComments"
  | "taskActivity"
  | "taskRelations"
  | "dailyStats"
  | "aiMemories"
  | "reminderOccurrences"
  | "reminderDeliveryLeases"
  | "operationReceipts"
  | "operationReceiptAuthorities";

export type MigrationInventory = Record<MigrationCategory, number>;

export interface PreparedMigrationSnapshot {
  snapshot: StorageMigrationSnapshot;
  synthesizedChatMessageIds: number;
  synthesizedPluginPermissionTimestamps: number;
}

const PLUGIN_PERMISSION_PREFIX = "plugin_permissions:";

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortBy<T>(rows: T[], key: (row: T) => string): T[] {
  return [...rows].sort((left, right) => compareText(key(left), key(right)));
}

function cloneSnapshot(snapshot: StorageMigrationSnapshot): StorageMigrationSnapshot {
  return {
    tasks: snapshot.tasks.map((row) => ({ ...row })),
    projects: snapshot.projects.map((row) => ({ ...row })),
    tags: snapshot.tags.map((row) => ({ ...row })),
    taskTags: snapshot.taskTags.map((row) => ({ ...row })),
    pluginSettings: snapshot.pluginSettings.map((row) => ({ ...row })),
    appSettings: snapshot.appSettings.map((row) => ({ ...row })),
    chatMessages: snapshot.chatMessages.map((row) => ({ ...row })),
    pluginPermissions: snapshot.pluginPermissions.map((row) => ({
      pluginId: row.pluginId,
      permissions: [...row.permissions],
    })),
    templates: snapshot.templates.map((row) => ({ ...row })),
    sections: snapshot.sections.map((row) => ({ ...row })),
    taskComments: snapshot.taskComments.map((row) => ({ ...row })),
    taskActivity: snapshot.taskActivity.map((row) => ({ ...row })),
    taskRelations: snapshot.taskRelations.map((row) => ({ ...row })),
    dailyStats: snapshot.dailyStats.map((row) => ({ ...row })),
    aiMemories: snapshot.aiMemories.map((row) => ({ ...row })),
    reminderOccurrences: snapshot.reminderOccurrences.map((row) => ({ ...row })),
    reminderDeliveryLease: snapshot.reminderDeliveryLease
      ? { ...snapshot.reminderDeliveryLease }
      : null,
    operationReceipts: snapshot.operationReceipts.map((row) => ({ ...row })),
    operationReceiptAuthority: { ...snapshot.operationReceiptAuthority },
    emptyChatSessions: [...snapshot.emptyChatSessions],
  };
}

type MissingChatIdentity = {
  message: ChatMessageRow;
  sourceOrder: number;
  lower: number;
  upper: number;
};

function assignMissingChatMessageIds(messages: ChatMessageRow[]): number {
  if (messages.length === 0) return 0;

  const sessions = new Map<string, ChatMessageRow[]>();
  for (const message of messages) {
    const session = sessions.get(message.sessionId);
    if (session) session.push(message);
    else sessions.set(message.sessionId, [message]);
  }

  const occupied = new Set<number>();
  for (const [sessionId, sessionMessages] of sessions) {
    let priorId: number | undefined;
    for (const message of sessionMessages) {
      if (message.id === undefined) continue;
      if (!Number.isSafeInteger(message.id)) {
        throw new Error(`Migration source has invalid chat message ID: ${message.id}`);
      }
      if (occupied.has(message.id)) {
        throw new Error(`Migration source has duplicate chat message identity: ${message.id}`);
      }
      if (priorId !== undefined && message.id <= priorId) {
        throw new Error(
          `Migration source chat message IDs cannot preserve Markdown order for session ${sessionId}: ${message.id} follows ${priorId}`,
        );
      }
      occupied.add(message.id);
      priorId = message.id;
    }
  }

  // Markdown chooses the first session encountered whose final message has the
  // greatest timestamp. Equal timestamps deliberately retain that first session.
  let latestSessionId: string | undefined;
  let latestTimestamp: string | undefined;
  for (const [sessionId, sessionMessages] of sessions) {
    const timestamp = sessionMessages.at(-1)!.createdAt;
    if (latestTimestamp === undefined || timestamp > latestTimestamp) {
      latestSessionId = sessionId;
      latestTimestamp = timestamp;
    }
  }
  const latestMessages = sessions.get(latestSessionId!)!;
  const latestLastMessage = latestMessages.at(-1)!;
  const fixedLatestLastId = latestLastMessage.id;

  if (fixedLatestLastId !== undefined) {
    for (const message of messages) {
      if (message.sessionId !== latestSessionId && message.id !== undefined) {
        if (message.id >= fixedLatestLastId) {
          throw new Error(
            `Migration source chat message IDs cannot preserve Markdown latest session ${latestSessionId}: existing ID ${message.id} is not below latest-session ID ${fixedLatestLastId}`,
          );
        }
      }
    }
  }

  const missing: MissingChatIdentity[] = [];
  let sourceOrder = 0;
  for (const [sessionId, sessionMessages] of sessions) {
    for (let index = 0; index < sessionMessages.length; index += 1) {
      const message = sessionMessages[index];
      if (message.id !== undefined) {
        sourceOrder += 1;
        continue;
      }
      if (message === latestLastMessage && fixedLatestLastId === undefined) {
        sourceOrder += 1;
        continue;
      }

      let previousIndex = index - 1;
      while (previousIndex >= 0 && sessionMessages[previousIndex].id === undefined) {
        previousIndex -= 1;
      }
      let nextIndex = index + 1;
      while (nextIndex < sessionMessages.length && sessionMessages[nextIndex].id === undefined) {
        nextIndex += 1;
      }

      let lower =
        previousIndex >= 0
          ? sessionMessages[previousIndex].id! + (index - previousIndex)
          : Number.MIN_SAFE_INTEGER + index;
      let upper =
        nextIndex < sessionMessages.length
          ? sessionMessages[nextIndex].id! - (nextIndex - index)
          : Number.MAX_SAFE_INTEGER - (sessionMessages.length - 1 - index);

      if (fixedLatestLastId !== undefined && sessionId !== latestSessionId) {
        upper = Math.min(upper, fixedLatestLastId - 1);
      } else if (fixedLatestLastId === undefined) {
        // Reserve one representable integer above every other message for the
        // synthesized final message of Markdown's latest session.
        upper = Math.min(upper, Number.MAX_SAFE_INTEGER - 1);
      }
      lower = Math.max(lower, Number.MIN_SAFE_INTEGER);
      upper = Math.min(upper, Number.MAX_SAFE_INTEGER);
      if (lower > upper) {
        throw new Error(
          `Migration source chat message IDs leave no representable SQLite identity for session ${sessionId} at source position ${index}`,
        );
      }
      missing.push({ message, sourceOrder, lower, upper });
      sourceOrder += 1;
    }
  }

  const tryAssign = (minimumPreferredId: number): Map<ChatMessageRow, number> | undefined => {
    const assigned = new Map<ChatMessageRow, number>();
    const used = new Set(occupied);
    const byDeadline = [...missing].sort(
      (left, right) => left.upper - right.upper || left.sourceOrder - right.sourceOrder,
    );
    for (const item of byDeadline) {
      let candidate = Math.max(item.lower, minimumPreferredId);
      while (used.has(candidate) && candidate <= item.upper) candidate += 1;
      if (!Number.isSafeInteger(candidate) || candidate > item.upper) return undefined;
      assigned.set(item.message, candidate);
      used.add(candidate);
    }
    return assigned;
  };

  // Prefer ordinary positive SQLite IDs. If fixed negative IDs make that
  // impossible, retry across SQLite's complete safely representable range.
  const assigned = tryAssign(1) ?? tryAssign(Number.MIN_SAFE_INTEGER);
  if (!assigned) {
    throw new Error(
      "Migration source chat message IDs leave no collision-free SQLite ordering that preserves Markdown message order",
    );
  }
  for (const [message, id] of assigned) {
    message.id = id;
    occupied.add(id);
  }

  if (fixedLatestLastId === undefined) {
    let maximum = 0;
    for (const id of occupied) maximum = Math.max(maximum, id);
    if (maximum >= Number.MAX_SAFE_INTEGER) {
      throw new Error(
        `Migration source chat message IDs leave no representable final ID for Markdown latest session ${latestSessionId}`,
      );
    }
    latestLastMessage.id = maximum + 1;
    occupied.add(latestLastMessage.id);
  }

  for (const [sessionId, sessionMessages] of sessions) {
    for (let index = 1; index < sessionMessages.length; index += 1) {
      if (sessionMessages[index - 1].id! >= sessionMessages[index].id!) {
        throw new Error(
          `Migration source chat message IDs cannot preserve Markdown order for session ${sessionId}`,
        );
      }
    }
  }
  let greatestId = Number.MIN_SAFE_INTEGER;
  for (const message of messages) greatestId = Math.max(greatestId, message.id!);
  if (latestLastMessage.id !== greatestId) {
    throw new Error(
      `Migration source chat message IDs cannot preserve Markdown latest session ${latestSessionId}`,
    );
  }

  return missing.length + (fixedLatestLastId === undefined ? 1 : 0);
}

/**
 * Assign SQLite message identities only where Markdown had no persisted numeric ID.
 * Existing IDs are retained exactly. Generated IDs preserve each Markdown chat
 * document's exact array order and SQLite's ID-based latest-session read.
 */
export function prepareMigrationSnapshot(
  input: StorageMigrationSnapshot,
): PreparedMigrationSnapshot {
  const snapshot = cloneSnapshot(input);
  assertMigrationIntegrity(snapshot);
  const synthesizedChatMessageIds = assignMissingChatMessageIds(snapshot.chatMessages);
  assertMigrationIntegrity(snapshot);

  // The permission value is persisted by both backends. Markdown has no
  // permission timestamp, while SQLite stores permissions in app_settings.
  return {
    snapshot,
    synthesizedChatMessageIds,
    synthesizedPluginPermissionTimestamps: snapshot.pluginPermissions.length,
  };
}

function assertUnique(category: string, values: Iterable<string | number>): void {
  const seen = new Set<string | number>();
  for (const value of values) {
    if (seen.has(value))
      throw new Error(`Migration source has duplicate ${category} identity: ${value}`);
    seen.add(value);
  }
}

function assertReference(
  present: ReadonlySet<string>,
  value: string | null,
  description: string,
): void {
  if (value !== null && !present.has(value)) {
    throw new Error(`Migration source has dangling ${description}: ${value}`);
  }
}

function assertFiniteSnapshotNumbers(value: unknown, location: string, seen: Set<object>): void {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(
        `Migration source has non-finite numeric value at ${location}: ${String(value)}`,
      );
    }
    return;
  }
  if (!value || typeof value !== "object") return;
  if (seen.has(value)) throw new Error(`Migration source has cyclic data at ${location}`);
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      assertFiniteSnapshotNumbers(entry, `${location}[${index}]`, seen),
    );
  } else {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      assertFiniteSnapshotNumbers(entry, `${location}.${key}`, seen);
    }
  }
  seen.delete(value);
}

/** Validate all values and cross-category references before destination creation. */
export function assertMigrationIntegrity(snapshot: StorageMigrationSnapshot): void {
  assertFiniteSnapshotNumbers(snapshot, "snapshot", new Set());
  assertUnique(
    "task",
    snapshot.tasks.map((row) => row.id),
  );
  assertUnique(
    "project",
    snapshot.projects.map((row) => row.id),
  );
  assertUnique(
    "project name",
    snapshot.projects.map((row) => row.name),
  );
  assertUnique(
    "tag",
    snapshot.tags.map((row) => row.id),
  );
  assertUnique(
    "tag name",
    snapshot.tags.map((row) => row.name),
  );
  assertUnique(
    "plugin setting",
    snapshot.pluginSettings.map((row) => row.pluginId),
  );
  assertUnique(
    "app setting",
    snapshot.appSettings.map((row) => row.key),
  );
  assertUnique(
    "plugin permission",
    snapshot.pluginPermissions.map((row) => row.pluginId),
  );
  assertUnique(
    "template",
    snapshot.templates.map((row) => row.id),
  );
  assertUnique(
    "section",
    snapshot.sections.map((row) => row.id),
  );
  assertUnique(
    "task comment",
    snapshot.taskComments.map((row) => row.id),
  );
  assertUnique(
    "task activity",
    snapshot.taskActivity.map((row) => row.id),
  );
  assertUnique(
    "daily statistic",
    snapshot.dailyStats.map((row) => row.id),
  );
  assertUnique(
    "daily statistic date",
    snapshot.dailyStats.map((row) => row.date),
  );
  assertUnique(
    "AI memory",
    snapshot.aiMemories.map((row) => row.id),
  );
  assertUnique(
    "reminder occurrence",
    snapshot.reminderOccurrences.map((row) => row.id),
  );
  assertUnique(
    "operation receipt",
    snapshot.operationReceipts.map((row) => `${row.operation}\0${row.identity}`),
  );
  if (snapshot.operationReceipts.length > OPERATION_RECEIPT_MAX_ROWS) {
    throw new Error("Migration source exceeds bounded operation receipt rows");
  }
  if (
    snapshot.operationReceipts.reduce(
      (total, receipt) => total + operationReceiptLogicalStorageBytes(receipt),
      0,
    ) > OPERATION_RECEIPT_MAX_TOTAL_BYTES ||
    operationReceiptCollectionStorageBytes(snapshot.operationReceipts) >
      OPERATION_RECEIPT_MAX_PHYSICAL_TOTAL_BYTES
  ) {
    throw new Error("Migration source exceeds bounded operation receipt bytes");
  }
  if (snapshot.operationReceiptAuthority.scope !== "task-mutations") {
    throw new Error("Migration source has invalid operation receipt authority scope");
  }
  if (
    !Number.isSafeInteger(snapshot.operationReceiptAuthority.prunedThroughIssuedAt) ||
    snapshot.operationReceiptAuthority.prunedThroughIssuedAt < 0
  ) {
    throw new Error("Migration source has invalid operation receipt pruning cutoff");
  }
  for (const receipt of snapshot.operationReceipts) {
    const parsedIdentity = parseOperationIdentity(receipt.identity);
    if (
      receipt.identityVersion !== 1 ||
      !Number.isSafeInteger(receipt.issuedAt) ||
      parsedIdentity?.issuedAt !== receipt.issuedAt
    ) {
      throw new Error(
        `Migration source has invalid operation receipt identity: ${receipt.identity}`,
      );
    }
    if (!/^[a-f\d]{64}$/.test(receipt.fingerprint)) {
      throw new Error(
        `Migration source has invalid operation receipt fingerprint: ${receipt.identity}`,
      );
    }
    const hasExactResult = receipt.state === "committed" || receipt.state === "persistence-pending";
    const expectedReservation =
      receipt.state === "pending" ? OPERATION_RECEIPT_MAX_RESULT_BYTES : 0;
    if (
      !Number.isSafeInteger(receipt.reservedResultBytes) ||
      receipt.reservedResultBytes !== expectedReservation
    ) {
      throw new Error(
        `Migration source has invalid operation receipt reservation: ${receipt.identity}`,
      );
    }
    if (hasExactResult !== (receipt.resultJson !== null)) {
      throw new Error(`Migration source has inconsistent operation receipt: ${receipt.identity}`);
    }
    if (receipt.resultJson !== null) {
      try {
        JSON.parse(receipt.resultJson);
      } catch (error) {
        throw new Error(
          `Migration source has invalid operation receipt JSON: ${receipt.identity}`,
          {
            cause: error,
          },
        );
      }
      if (new TextEncoder().encode(receipt.resultJson).byteLength !== receipt.resultBytes) {
        throw new Error(
          `Migration source has invalid operation receipt bytes: ${receipt.identity}`,
        );
      }
    } else if (receipt.resultBytes !== 0) {
      throw new Error(
        `Migration source has invalid pending operation receipt bytes: ${receipt.identity}`,
      );
    }
  }
  assertUnique(
    "task reminder occurrence",
    snapshot.reminderOccurrences.map((row) => `${row.taskId}\0${row.scheduledAt}`),
  );
  for (const occurrence of snapshot.reminderOccurrences) {
    if (occurrence.id !== reminderOccurrenceId(occurrence.taskId, occurrence.scheduledAt)) {
      throw new Error(`Migration source has non-canonical reminder occurrence: ${occurrence.id}`);
    }
    const claimed = occurrence.status === "claimed";
    if (
      claimed !== (occurrence.claimOwner !== null && occurrence.claimExpiresAt !== null) ||
      (!claimed && (occurrence.claimOwner !== null || occurrence.claimExpiresAt !== null))
    ) {
      throw new Error(`Migration source has inconsistent reminder claim: ${occurrence.id}`);
    }
    const delivered = occurrence.status === "delivered";
    if (
      delivered !== (occurrence.deliveredAt !== null && occurrence.deliveredChannel !== null) ||
      (!delivered && (occurrence.deliveredAt !== null || occurrence.deliveredChannel !== null))
    ) {
      throw new Error(`Migration source has inconsistent reminder delivery: ${occurrence.id}`);
    }
  }
  if (
    snapshot.reminderDeliveryLease?.scope !== undefined &&
    snapshot.reminderDeliveryLease.scope !== "global"
  ) {
    throw new Error("Migration source has invalid reminder delivery lease scope");
  }
  assertUnique("empty chat session", snapshot.emptyChatSessions);

  const allowedChatRoles = new Set(["system", "user", "assistant", "tool"]);
  for (const message of snapshot.chatMessages) {
    if (!allowedChatRoles.has(message.role)) {
      throw new Error(`Migration source has invalid chat message role: ${message.role}`);
    }
  }
  const messageIds = snapshot.chatMessages
    .map((row) => row.id)
    .filter((id): id is number => id !== undefined);
  for (const id of messageIds) {
    if (!Number.isSafeInteger(id))
      throw new Error(`Migration source has invalid chat message ID: ${id}`);
  }
  assertUnique("chat message", messageIds);

  for (const setting of snapshot.appSettings) {
    if (setting.key.startsWith(PLUGIN_PERMISSION_PREFIX)) {
      throw new Error(
        `Markdown app setting "${setting.key}" uses SQLite's reserved plugin-permission keyspace and cannot be represented without changing its category`,
      );
    }
  }

  const projectIds = new Set(snapshot.projects.map((row) => row.id));
  const tagIds = new Set(snapshot.tags.map((row) => row.id));
  const taskIds = new Set(snapshot.tasks.map((row) => row.id));
  const sectionIds = new Set(snapshot.sections.map((row) => row.id));

  for (const project of snapshot.projects) {
    assertReference(projectIds, project.parentId, `parent project for ${project.id}`);
  }
  for (const section of snapshot.sections) {
    assertReference(projectIds, section.projectId, `project for section ${section.id}`);
  }
  for (const task of snapshot.tasks) {
    assertReference(projectIds, task.projectId, `project for task ${task.id}`);
    assertReference(taskIds, task.parentId, `parent for task ${task.id}`);
    assertReference(sectionIds, task.sectionId, `section for task ${task.id}`);
  }
  const recurrenceSources = snapshot.tasks
    .map((row) => row.recurrenceSourceId)
    .filter((value): value is string => value !== null);
  assertUnique("recurrence source", recurrenceSources);

  const taskTagKeys: string[] = [];
  for (const relation of snapshot.taskTags) {
    assertReference(taskIds, relation.taskId, "task for task-tag relation");
    assertReference(tagIds, relation.tagId, "tag for task-tag relation");
    taskTagKeys.push(`${relation.taskId}\0${relation.tagId}`);
  }
  assertUnique("task-tag relation", taskTagKeys);

  for (const template of snapshot.templates) {
    assertReference(projectIds, template.projectId, `project for template ${template.id}`);
  }
  for (const comment of snapshot.taskComments) {
    assertReference(taskIds, comment.taskId, `task for comment ${comment.id}`);
  }
  for (const activity of snapshot.taskActivity) {
    assertReference(taskIds, activity.taskId, `task for activity ${activity.id}`);
  }

  const relationKeys: string[] = [];
  for (const relation of snapshot.taskRelations) {
    assertReference(taskIds, relation.taskId, "task for dependency");
    assertReference(taskIds, relation.relatedTaskId, "related task for dependency");
    relationKeys.push(`${relation.taskId}\0${relation.relatedTaskId}`);
  }
  assertUnique("task relation", relationKeys);
}

export function migrationInventory(snapshot: StorageMigrationSnapshot): MigrationInventory {
  return {
    tasks: snapshot.tasks.length,
    projects: snapshot.projects.length,
    tags: snapshot.tags.length,
    taskTags: snapshot.taskTags.length,
    pluginSettings: snapshot.pluginSettings.length,
    appSettings: snapshot.appSettings.length,
    chatSessions: new Set(snapshot.chatMessages.map((message) => message.sessionId)).size,
    chatMessages: snapshot.chatMessages.length,
    pluginPermissions: snapshot.pluginPermissions.length,
    templates: snapshot.templates.length,
    sections: snapshot.sections.length,
    taskComments: snapshot.taskComments.length,
    taskActivity: snapshot.taskActivity.length,
    taskRelations: snapshot.taskRelations.length,
    dailyStats: snapshot.dailyStats.length,
    aiMemories: snapshot.aiMemories.length,
    reminderOccurrences: snapshot.reminderOccurrences.length,
    reminderDeliveryLeases: snapshot.reminderDeliveryLease ? 1 : 0,
    operationReceipts: snapshot.operationReceipts.length,
    operationReceiptAuthorities: 1,
  };
}

function canonicalMigrationPayload(
  snapshot: StorageMigrationSnapshot,
): Omit<StorageMigrationSnapshot, "emptyChatSessions"> {
  return {
    tasks: sortBy(snapshot.tasks, (row) => row.id),
    projects: sortBy(snapshot.projects, (row) => row.id),
    tags: sortBy(snapshot.tags, (row) => row.id),
    taskTags: sortBy(snapshot.taskTags, (row) => `${row.taskId}\0${row.tagId}`),
    pluginSettings: sortBy(snapshot.pluginSettings, (row) => row.pluginId),
    appSettings: sortBy(snapshot.appSettings, (row) => row.key),
    chatMessages: [...snapshot.chatMessages].sort(
      (left, right) =>
        compareText(left.sessionId, right.sessionId) || (left.id ?? 0) - (right.id ?? 0),
    ),
    pluginPermissions: sortBy(snapshot.pluginPermissions, (row) => row.pluginId).map((row) => ({
      pluginId: row.pluginId,
      permissions: [...row.permissions],
    })),
    templates: sortBy(snapshot.templates, (row) => row.id),
    sections: sortBy(snapshot.sections, (row) => row.id),
    taskComments: sortBy(snapshot.taskComments, (row) => row.id),
    taskActivity: sortBy(snapshot.taskActivity, (row) => row.id),
    taskRelations: sortBy(snapshot.taskRelations, (row) => `${row.taskId}\0${row.relatedTaskId}`),
    dailyStats: sortBy(snapshot.dailyStats, (row) => row.id),
    aiMemories: sortBy(snapshot.aiMemories, (row) => row.id),
    reminderOccurrences: sortBy(snapshot.reminderOccurrences, (row) => row.id),
    reminderDeliveryLease: snapshot.reminderDeliveryLease
      ? { ...snapshot.reminderDeliveryLease }
      : null,
    operationReceipts: sortBy(
      snapshot.operationReceipts,
      (row) => `${row.operation}\0${row.identity}`,
    ),
    operationReceiptAuthority: { ...snapshot.operationReceiptAuthority },
  };
}

function canonicalJson(value: unknown, seen = new Set<object>()): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError(`Cannot canonicalize non-finite JSON number: ${String(value)}`);
    }
    return JSON.stringify(value);
  }
  if (typeof value !== "object") {
    throw new TypeError(`Cannot canonicalize unsupported JSON value: ${typeof value}`);
  }
  if (seen.has(value)) throw new TypeError("Cannot canonicalize cyclic JSON data");
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${value.map((entry) => canonicalJson(entry, seen)).join(",")}]`;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("Cannot canonicalize a non-plain JSON object");
    }
    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
      compareText(left, right),
    );
    return `{${entries
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry, seen)}`)
      .join(",")}}`;
  } finally {
    seen.delete(value);
  }
}

/** SHA-256 of normalized representable records, independent of row/file ordering. */
export function migrationChecksum(snapshot: StorageMigrationSnapshot): string {
  return createHash("sha256")
    .update(canonicalJson(canonicalMigrationPayload(snapshot)))
    .digest("hex");
}

export function pluginPermissionSettingKey(pluginId: string): string {
  return `${PLUGIN_PERMISSION_PREFIX}${pluginId}`;
}

export function pluginIdFromPermissionSettingKey(key: string): string | undefined {
  return key.startsWith(PLUGIN_PERMISSION_PREFIX)
    ? key.slice(PLUGIN_PERMISSION_PREFIX.length)
    : undefined;
}
