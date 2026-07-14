import {
  sqliteTable,
  text,
  integer,
  primaryKey,
  index,
  uniqueIndex,
  check,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

export const tasks = sqliteTable(
  "tasks",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    description: text("description"),
    status: text("status", { enum: ["pending", "completed", "cancelled"] })
      .notNull()
      .default("pending"),
    priority: integer("priority"),
    dueDate: text("due_date"),
    dueTime: integer("due_time", { mode: "boolean" }).default(false),
    completedAt: text("completed_at"),
    projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
    recurrence: text("recurrence"),
    recurrenceSourceId: text("recurrence_source_id"),
    creationIdentity: text("creation_identity"),
    creationFingerprint: text("creation_fingerprint"),
    // Self-referential FK requires a broad column type due Drizzle circular inference.
    parentId: text("parent_id").references((): AnySQLiteColumn => tasks.id, {
      onDelete: "cascade",
    }),
    remindAt: text("remind_at"),
    sortOrder: integer("sort_order").notNull().default(0),
    estimatedMinutes: integer("estimated_minutes"),
    actualMinutes: integer("actual_minutes"),
    deadline: text("deadline"),
    isSomeday: integer("is_someday", { mode: "boolean" }).notNull().default(false),
    sectionId: text("section_id").references(() => sections.id, { onDelete: "set null" }),
    dreadLevel: integer("dread_level"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_tasks_status").on(table.status),
    index("idx_tasks_project_id").on(table.projectId),
    index("idx_tasks_section_id").on(table.sectionId),
    index("idx_tasks_parent_id").on(table.parentId),
    index("idx_tasks_remind_at").on(table.remindAt),
    index("idx_tasks_due_date").on(table.dueDate),
    uniqueIndex("idx_tasks_recurrence_source_id")
      .on(table.recurrenceSourceId)
      .where(sql`${table.recurrenceSourceId} IS NOT NULL`),
    uniqueIndex("idx_tasks_creation_identity")
      .on(table.creationIdentity)
      .where(sql`${table.creationIdentity} IS NOT NULL`),
  ],
);

export const operationReceipts = sqliteTable(
  "operation_receipts",
  {
    operation: text("operation").notNull(),
    identity: text("identity").notNull(),
    identityVersion: integer("identity_version").notNull(),
    issuedAt: integer("issued_at").notNull(),
    fingerprint: text("fingerprint").notNull(),
    state: text("state", {
      enum: ["pending", "retryable", "persistence-pending", "committed"],
    }).notNull(),
    resultJson: text("result_json"),
    resultBytes: integer("result_bytes").notNull().default(0),
    reservedResultBytes: integer("reserved_result_bytes").notNull().default(0),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.operation, table.identity] }),
    index("idx_operation_receipts_retention").on(table.issuedAt, table.operation, table.identity),
    check("operation_receipts_identity_version", sql`${table.identityVersion} = 1`),
    check("operation_receipts_issued_at", sql`${table.issuedAt} >= 0`),
    check("operation_receipts_result_bytes", sql`${table.resultBytes} >= 0`),
    check(
      "operation_receipts_reserved_result_bytes",
      sql`${table.reservedResultBytes} >= 0 AND ${table.reservedResultBytes} <= 33554432`,
    ),
    check(
      "operation_receipts_result_state",
      sql`(${table.state} IN ('committed', 'persistence-pending') AND ${table.resultJson} IS NOT NULL AND ${table.reservedResultBytes} = 0) OR (${table.state} = 'pending' AND ${table.resultJson} IS NULL AND ${table.resultBytes} = 0 AND ${table.reservedResultBytes} = 33554432) OR (${table.state} = 'retryable' AND ${table.resultJson} IS NULL AND ${table.resultBytes} = 0 AND ${table.reservedResultBytes} = 0)`,
    ),
  ],
);

export const operationReceiptAuthority = sqliteTable(
  "operation_receipt_authority",
  {
    scope: text("scope", { enum: ["task-mutations"] }).primaryKey(),
    prunedThroughIssuedAt: integer("pruned_through_issued_at").notNull().default(0),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check("operation_receipt_authority_scope", sql`${table.scope} = 'task-mutations'`),
    check("operation_receipt_authority_cutoff", sql`${table.prunedThroughIssuedAt} >= 0`),
  ],
);

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  color: text("color").notNull().default("#3b82f6"),
  icon: text("icon"),
  parentId: text("parent_id").references((): AnySQLiteColumn => projects.id, {
    onDelete: "set null",
  }),
  isFavorite: integer("is_favorite", { mode: "boolean" }).notNull().default(false),
  viewStyle: text("view_style", { enum: ["list", "board", "calendar"] })
    .notNull()
    .default("list"),
  sortOrder: integer("sort_order").notNull().default(0),
  archived: integer("archived", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull(),
});

export const tags = sqliteTable("tags", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  color: text("color").notNull().default("#6b7280"),
});

export const taskTags = sqliteTable(
  "task_tags",
  {
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.tagId] }),
    index("idx_task_tags_tag_id").on(table.tagId),
  ],
);

export const taskRelations = sqliteTable(
  "task_relations",
  {
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    relatedTaskId: text("related_task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    type: text("type", { enum: ["blocks"] })
      .notNull()
      .default("blocks"),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.relatedTaskId] }),
    index("idx_task_relations_related_task_id").on(table.relatedTaskId),
  ],
);

export const pluginSettings = sqliteTable("plugin_settings", {
  pluginId: text("plugin_id").primaryKey(),
  settings: text("settings").notNull().default("{}"),
  updatedAt: text("updated_at").notNull(),
});

export const appSettings = sqliteTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const taskTemplates = sqliteTable(
  "task_templates",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    priority: integer("priority"),
    tags: text("tags"),
    projectId: text("project_id").references(() => projects.id),
    recurrence: text("recurrence"),
    sortOrder: integer("sort_order").default(0),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("idx_task_templates_project_id").on(table.projectId)],
);

export const chatMessages = sqliteTable(
  "chat_messages",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    sessionId: text("session_id").notNull(),
    role: text("role", { enum: ["system", "user", "assistant", "tool"] }).notNull(),
    content: text("content").notNull(),
    toolCallId: text("tool_call_id"),
    toolCalls: text("tool_calls"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("idx_chat_messages_session_id").on(table.sessionId)],
);

export const sections = sqliteTable(
  "sections",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    isCollapsed: integer("is_collapsed", { mode: "boolean" }).notNull().default(false),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("idx_sections_project_id").on(table.projectId)],
);

export const taskComments = sqliteTable(
  "task_comments",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("idx_task_comments_task_id").on(table.taskId)],
);

export const taskActivity = sqliteTable(
  "task_activity",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    action: text("action").notNull(),
    field: text("field"),
    oldValue: text("old_value"),
    newValue: text("new_value"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("idx_task_activity_task_id").on(table.taskId)],
);

export const aiMemories = sqliteTable("ai_memories", {
  id: text("id").primaryKey(),
  content: text("content").notNull(),
  category: text("category", {
    enum: ["preference", "habit", "context", "instruction", "pattern"],
  })
    .notNull()
    .default("context"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const dailyStats = sqliteTable("daily_stats", {
  id: text("id").primaryKey(),
  date: text("date").notNull().unique(),
  tasksCompleted: integer("tasks_completed").notNull().default(0),
  tasksCreated: integer("tasks_created").notNull().default(0),
  minutesTracked: integer("minutes_tracked").notNull().default(0),
  streak: integer("streak").notNull().default(0),
  createdAt: text("created_at").notNull(),
});

export const reminderOccurrences = sqliteTable(
  "reminder_occurrences",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id").notNull(),
    scheduledAt: text("scheduled_at").notNull(),
    status: text("status", { enum: ["pending", "claimed", "delivered", "cancelled"] })
      .notNull()
      .default("pending"),
    claimOwner: text("claim_owner"),
    claimExpiresAt: text("claim_expires_at"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: text("next_attempt_at").notNull(),
    deliveredAt: text("delivered_at"),
    deliveredChannel: text("delivered_channel"),
    lastError: text("last_error"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_reminder_occurrences_task_scheduled").on(table.taskId, table.scheduledAt),
    index("idx_reminder_occurrences_due").on(table.status, table.nextAttemptAt, table.scheduledAt),
    index("idx_reminder_occurrences_claim_expiry").on(table.status, table.claimExpiresAt),
    index("idx_reminder_occurrences_owner_claim").on(
      table.status,
      table.claimOwner,
      table.claimExpiresAt,
    ),
    index("idx_reminder_occurrences_terminal_updated").on(table.status, table.updatedAt, table.id),
    index("idx_reminder_occurrences_task_status").on(table.taskId, table.status),
    check(
      "reminder_occurrences_status",
      sql`${table.status} IN ('pending', 'claimed', 'delivered', 'cancelled')`,
    ),
    check("reminder_occurrences_attempts", sql`${table.attempts} >= 0`),
    check(
      "reminder_occurrences_claim_state",
      sql`(${table.status} = 'claimed' AND ${table.claimOwner} IS NOT NULL AND ${table.claimExpiresAt} IS NOT NULL) OR (${table.status} <> 'claimed' AND ${table.claimOwner} IS NULL AND ${table.claimExpiresAt} IS NULL)`,
    ),
    check(
      "reminder_occurrences_delivery_state",
      sql`(${table.status} = 'delivered' AND ${table.deliveredAt} IS NOT NULL AND ${table.deliveredChannel} IS NOT NULL) OR (${table.status} <> 'delivered' AND ${table.deliveredAt} IS NULL AND ${table.deliveredChannel} IS NULL)`,
    ),
    check(
      "reminder_occurrences_owner_length",
      sql`${table.claimOwner} IS NULL OR (length(${table.claimOwner}) BETWEEN 1 AND 128)`,
    ),
    check(
      "reminder_occurrences_channel_length",
      sql`${table.deliveredChannel} IS NULL OR (length(${table.deliveredChannel}) BETWEEN 1 AND 64)`,
    ),
    check(
      "reminder_occurrences_error_length",
      sql`${table.lastError} IS NULL OR length(${table.lastError}) <= 1000`,
    ),
  ],
);

export const reminderDeliveryLease = sqliteTable(
  "reminder_delivery_lease",
  {
    scope: text("scope", { enum: ["global"] }).primaryKey(),
    ownerId: text("owner_id").notNull(),
    expiresAt: text("expires_at").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check("reminder_delivery_lease_scope", sql`${table.scope} = 'global'`),
    check("reminder_delivery_lease_owner_length", sql`length(${table.ownerId}) BETWEEN 1 AND 128`),
  ],
);
