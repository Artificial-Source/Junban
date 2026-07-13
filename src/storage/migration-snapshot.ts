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
} from "./interface.js";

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
  | "aiMemories";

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
    emptyChatSessions: [...snapshot.emptyChatSessions],
  };
}

/**
 * Assign SQLite message identities only where Markdown had no persisted numeric ID.
 * Existing IDs are retained exactly; generated IDs are deterministic and included
 * in both source-plan and destination validation checksums.
 */
export function prepareMigrationSnapshot(
  input: StorageMigrationSnapshot,
): PreparedMigrationSnapshot {
  const snapshot = cloneSnapshot(input);
  assertMigrationIntegrity(snapshot);

  const occupiedIds = new Set(
    snapshot.chatMessages
      .map((message) => message.id)
      .filter((id): id is number => id !== undefined),
  );
  let nextId = 1;
  let synthesizedChatMessageIds = 0;
  const messagesWithoutIds = snapshot.chatMessages
    .filter((message) => message.id === undefined)
    .sort((left, right) => {
      const leftKey = JSON.stringify([
        left.sessionId,
        left.createdAt,
        left.role,
        left.content,
        left.toolCallId,
        left.toolCalls,
      ]);
      const rightKey = JSON.stringify([
        right.sessionId,
        right.createdAt,
        right.role,
        right.content,
        right.toolCallId,
        right.toolCalls,
      ]);
      return compareText(leftKey, rightKey);
    });
  for (const message of messagesWithoutIds) {
    while (occupiedIds.has(nextId)) nextId += 1;
    message.id = nextId;
    occupiedIds.add(nextId);
    nextId += 1;
    synthesizedChatMessageIds += 1;
  }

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

/** Validate all cross-category references before any destination rows are written. */
export function assertMigrationIntegrity(snapshot: StorageMigrationSnapshot): void {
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
  };
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => compareText(left, right));
    return `{${entries
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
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
