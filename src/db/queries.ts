import {
  eq,
  asc,
  desc,
  inArray,
  and,
  or,
  lte,
  gte,
  isNotNull,
  isNull,
  min,
  count,
  sql,
  type SQL,
} from "drizzle-orm";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import * as schema from "./schema.js";

type MutationRunResult = { changes: number };

type QueryOptions = {
  getRowsModified?: () => number;
};

/** Below SQLite's legacy 999-variable limit, including two-list relation predicates. */
export const SQLITE_SAFE_ID_BATCH_SIZE = 400;

function uniqueIdBatches(ids: readonly string[]): string[][] {
  const unique = [...new Set(ids)];
  const batches: string[][] = [];
  for (let offset = 0; offset < unique.length; offset += SQLITE_SAFE_ID_BATCH_SIZE) {
    batches.push(unique.slice(offset, offset + SQLITE_SAFE_ID_BATCH_SIZE));
  }
  return batches;
}

/** Keep multi-row writes below SQLite's legacy 999-host-parameter boundary. */
function valueBatches<T>(rows: readonly T[], columnCount: number): T[][] {
  const batchSize = Math.min(SQLITE_SAFE_ID_BATCH_SIZE, Math.floor(999 / columnCount));
  const batches: T[][] = [];
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    batches.push(rows.slice(offset, offset + batchSize));
  }
  return batches;
}

export function createQueries(
  db: BaseSQLiteDatabase<"sync", unknown, typeof schema>,
  options: QueryOptions = {},
) {
  const runMutation = (operation: () => unknown): MutationRunResult => {
    const result = operation() as { changes?: unknown } | undefined;
    if (typeof result?.changes === "number") {
      return { changes: result.changes };
    }
    if (options.getRowsModified) {
      return { changes: options.getRowsModified() };
    }
    return { changes: 0 };
  };

  return {
    // ── Tasks ────────────────────────────────────────────
    listTasks: () => db.select().from(schema.tasks).all(),

    listTasksFiltered: (filter: {
      status?: "pending" | "completed" | "cancelled";
      projectId?: string;
      sectionId?: string | null;
      parentId?: string | null;
      priority?: number;
      dueBefore?: string;
      dueAfter?: string;
    }) => {
      const conditions: SQL[] = [];
      if (filter.status) conditions.push(eq(schema.tasks.status, filter.status));
      if (filter.projectId !== undefined)
        conditions.push(eq(schema.tasks.projectId, filter.projectId));
      if (filter.sectionId !== undefined) {
        conditions.push(
          filter.sectionId === null
            ? isNull(schema.tasks.sectionId)
            : eq(schema.tasks.sectionId, filter.sectionId),
        );
      }
      if (filter.parentId !== undefined) {
        conditions.push(
          filter.parentId === null
            ? isNull(schema.tasks.parentId)
            : eq(schema.tasks.parentId, filter.parentId),
        );
      }
      if (filter.priority !== undefined)
        conditions.push(eq(schema.tasks.priority, filter.priority));
      if (filter.dueBefore) conditions.push(lte(schema.tasks.dueDate, filter.dueBefore));
      if (filter.dueAfter) conditions.push(gte(schema.tasks.dueDate, filter.dueAfter));
      return conditions.length > 0
        ? db
            .select()
            .from(schema.tasks)
            .where(and(...conditions))
            .all()
        : db.select().from(schema.tasks).all();
    },

    listTasksByParent: (parentId: string) =>
      db.select().from(schema.tasks).where(eq(schema.tasks.parentId, parentId)).all(),

    getTask: (id: string) => db.select().from(schema.tasks).where(eq(schema.tasks.id, id)).all(),

    getTaskByRecurrenceSourceId: (sourceId: string) =>
      db.select().from(schema.tasks).where(eq(schema.tasks.recurrenceSourceId, sourceId)).all(),

    getTaskByCreationIdentity: (identity: string) =>
      db.select().from(schema.tasks).where(eq(schema.tasks.creationIdentity, identity)).all(),

    insertTask: (task: typeof schema.tasks.$inferInsert) =>
      runMutation(() => db.insert(schema.tasks).values(task).run()),

    updateTask: (id: string, data: Partial<typeof schema.tasks.$inferInsert>) =>
      runMutation(() => db.update(schema.tasks).set(data).where(eq(schema.tasks.id, id)).run()),

    deleteTask: (id: string) =>
      runMutation(() => db.delete(schema.tasks).where(eq(schema.tasks.id, id)).run()),

    // ── Batch Task Operations ───────────────────────────
    deleteManyTasks: (ids: string[]) => {
      let changes = 0;
      for (const batch of uniqueIdBatches(ids)) {
        changes += runMutation(() =>
          db.delete(schema.tasks).where(inArray(schema.tasks.id, batch)).run(),
        ).changes;
      }
      return { changes };
    },

    updateManyTasks: (ids: string[], data: Partial<typeof schema.tasks.$inferInsert>) => {
      let changes = 0;
      for (const batch of uniqueIdBatches(ids)) {
        changes += runMutation(() =>
          db.update(schema.tasks).set(data).where(inArray(schema.tasks.id, batch)).run(),
        ).changes;
      }
      return { changes };
    },

    updateTaskParents: (parents: Array<{ id: string; parentId: string | null }>) => {
      let changes = 0;
      // Each row contributes two CASE parameters and one WHERE parameter.
      for (const batch of valueBatches(parents, 3)) {
        const cases = sql.join(
          batch.map((row) => sql`when ${row.id} then ${row.parentId}`),
          sql.raw(" "),
        );
        changes += runMutation(() =>
          db
            .update(schema.tasks)
            .set({
              parentId: sql`case ${schema.tasks.id} ${cases} else ${schema.tasks.parentId} end`,
            })
            .where(
              inArray(
                schema.tasks.id,
                batch.map((row) => row.id),
              ),
            )
            .run(),
        ).changes;
      }
      return { changes };
    },

    deleteManyTaskTags: (taskIds: string[]) => {
      let changes = 0;
      for (const batch of uniqueIdBatches(taskIds)) {
        changes += runMutation(() =>
          db.delete(schema.taskTags).where(inArray(schema.taskTags.taskId, batch)).run(),
        ).changes;
      }
      return { changes };
    },

    insertTaskWithId: (task: typeof schema.tasks.$inferInsert) =>
      runMutation(() => db.insert(schema.tasks).values(task).run()),

    insertManyTasksWithIds: (tasks: (typeof schema.tasks.$inferInsert)[]) => {
      let changes = 0;
      for (const batch of valueBatches(tasks, 25)) {
        changes += runMutation(() => db.insert(schema.tasks).values(batch).run()).changes;
      }
      return { changes };
    },

    listTasksDueForReminder: (beforeTime: string) =>
      db
        .select()
        .from(schema.tasks)
        .where(
          and(
            isNotNull(schema.tasks.remindAt),
            lte(schema.tasks.remindAt, beforeTime),
            eq(schema.tasks.status, "pending"),
          ),
        )
        .all(),

    // ── Durable Application Mutation Receipts ────────────
    listOperationReceipts: () =>
      db
        .select()
        .from(schema.operationReceipts)
        .orderBy(
          asc(schema.operationReceipts.issuedAt),
          asc(schema.operationReceipts.operation),
          asc(schema.operationReceipts.identity),
        )
        .all(),

    getOperationReceipt: (operation: string, identity: string) =>
      db
        .select()
        .from(schema.operationReceipts)
        .where(
          and(
            eq(schema.operationReceipts.operation, operation),
            eq(schema.operationReceipts.identity, identity),
          ),
        )
        .get(),

    insertOperationReceipt: (receipt: typeof schema.operationReceipts.$inferInsert) =>
      runMutation(() => db.insert(schema.operationReceipts).values(receipt).run()),

    updateOperationReceipt: (
      operation: string,
      identity: string,
      data: Partial<typeof schema.operationReceipts.$inferInsert>,
    ) =>
      runMutation(() =>
        db
          .update(schema.operationReceipts)
          .set(data)
          .where(
            and(
              eq(schema.operationReceipts.operation, operation),
              eq(schema.operationReceipts.identity, identity),
            ),
          )
          .run(),
      ),

    deleteOperationReceipt: (operation: string, identity: string) =>
      runMutation(() =>
        db
          .delete(schema.operationReceipts)
          .where(
            and(
              eq(schema.operationReceipts.operation, operation),
              eq(schema.operationReceipts.identity, identity),
            ),
          )
          .run(),
      ),

    getOperationReceiptAuthority: () =>
      db
        .select()
        .from(schema.operationReceiptAuthority)
        .where(eq(schema.operationReceiptAuthority.scope, "task-mutations"))
        .get(),

    setOperationReceiptAuthority: (
      authority: typeof schema.operationReceiptAuthority.$inferInsert,
    ) => {
      db.insert(schema.operationReceiptAuthority)
        .values(authority)
        .onConflictDoUpdate({
          target: schema.operationReceiptAuthority.scope,
          set: {
            prunedThroughIssuedAt: authority.prunedThroughIssuedAt,
            updatedAt: authority.updatedAt,
          },
        })
        .run();
    },

    // ── Task Tags (junction) ─────────────────────────────
    getTaskTags: (taskId: string) =>
      db
        .select()
        .from(schema.taskTags)
        .innerJoin(schema.tags, eq(schema.taskTags.tagId, schema.tags.id))
        .where(eq(schema.taskTags.taskId, taskId))
        .all(),

    getTaskTagsByTaskIds: (taskIds: string[]) =>
      uniqueIdBatches(taskIds)
        .flatMap((batch) =>
          db
            .select()
            .from(schema.taskTags)
            .innerJoin(schema.tags, eq(schema.taskTags.tagId, schema.tags.id))
            .where(inArray(schema.taskTags.taskId, batch))
            .all(),
        )
        .sort(
          (left, right) =>
            left.task_tags.taskId.localeCompare(right.task_tags.taskId) ||
            left.task_tags.tagId.localeCompare(right.task_tags.tagId),
        ),

    listAllTaskTags: () =>
      db
        .select()
        .from(schema.taskTags)
        .innerJoin(schema.tags, eq(schema.taskTags.tagId, schema.tags.id))
        .all(),

    insertTaskTag: (taskId: string, tagId: string) =>
      runMutation(() => db.insert(schema.taskTags).values({ taskId, tagId }).run()),

    insertManyTaskTags: (taskTags: (typeof schema.taskTags.$inferInsert)[]) => {
      let changes = 0;
      for (const batch of valueBatches(taskTags, 2)) {
        changes += runMutation(() => db.insert(schema.taskTags).values(batch).run()).changes;
      }
      return { changes };
    },

    deleteTaskTags: (taskId: string) =>
      runMutation(() => db.delete(schema.taskTags).where(eq(schema.taskTags.taskId, taskId)).run()),

    // ── Projects ─────────────────────────────────────────
    listProjects: () => db.select().from(schema.projects).all(),

    getProject: (id: string) =>
      db.select().from(schema.projects).where(eq(schema.projects.id, id)).all(),

    getProjectByName: (name: string) =>
      db.select().from(schema.projects).where(eq(schema.projects.name, name)).all(),

    insertProject: (project: typeof schema.projects.$inferInsert) =>
      runMutation(() => db.insert(schema.projects).values(project).run()),

    updateProject: (id: string, data: Partial<typeof schema.projects.$inferInsert>) =>
      runMutation(() =>
        db.update(schema.projects).set(data).where(eq(schema.projects.id, id)).run(),
      ),

    deleteProject: (id: string) =>
      runMutation(() => db.delete(schema.projects).where(eq(schema.projects.id, id)).run()),

    // ── Tags ─────────────────────────────────────────────
    listTags: () => db.select().from(schema.tags).all(),

    getTag: (id: string) => db.select().from(schema.tags).where(eq(schema.tags.id, id)).all(),

    getTagByName: (name: string) =>
      db.select().from(schema.tags).where(eq(schema.tags.name, name)).all(),

    insertTag: (tag: typeof schema.tags.$inferInsert) =>
      runMutation(() => db.insert(schema.tags).values(tag).run()),

    deleteTag: (id: string) =>
      runMutation(() => db.delete(schema.tags).where(eq(schema.tags.id, id)).run()),

    // ── Plugin Settings ─────────────────────────────────
    loadPluginSettings: (pluginId: string) =>
      db
        .select()
        .from(schema.pluginSettings)
        .where(eq(schema.pluginSettings.pluginId, pluginId))
        .get(),

    savePluginSettings: (pluginId: string, settings: string) => {
      const now = new Date().toISOString();
      db.insert(schema.pluginSettings)
        .values({ pluginId, settings, updatedAt: now })
        .onConflictDoUpdate({
          target: schema.pluginSettings.pluginId,
          set: { settings, updatedAt: now },
        })
        .run();
    },

    // ── App Settings ──────────────────────────────────
    getAppSetting: (key: string) =>
      db.select().from(schema.appSettings).where(eq(schema.appSettings.key, key)).get(),

    listAllAppSettings: () => db.select().from(schema.appSettings).all(),

    setAppSetting: (key: string, value: string) => {
      const now = new Date().toISOString();
      db.insert(schema.appSettings)
        .values({ key, value, updatedAt: now })
        .onConflictDoUpdate({
          target: schema.appSettings.key,
          set: { value, updatedAt: now },
        })
        .run();
    },

    deleteAppSetting: (key: string) =>
      runMutation(() => db.delete(schema.appSettings).where(eq(schema.appSettings.key, key)).run()),

    // ── Chat Messages ──────────────────────────────────
    listChatMessages: (sessionId: string) =>
      db
        .select()
        .from(schema.chatMessages)
        .where(eq(schema.chatMessages.sessionId, sessionId))
        .orderBy(asc(schema.chatMessages.id))
        .all(),

    insertChatMessage: (msg: typeof schema.chatMessages.$inferInsert) =>
      runMutation(() => db.insert(schema.chatMessages).values(msg).run()),

    deleteChatSession: (sessionId: string) =>
      runMutation(() =>
        db.delete(schema.chatMessages).where(eq(schema.chatMessages.sessionId, sessionId)).run(),
      ),

    getLatestSessionId: () =>
      db
        .select({ sessionId: schema.chatMessages.sessionId })
        .from(schema.chatMessages)
        .orderBy(desc(schema.chatMessages.id))
        .limit(1)
        .get(),

    listChatSessions: () =>
      db
        .select({
          sessionId: schema.chatMessages.sessionId,
          createdAt: min(schema.chatMessages.createdAt),
          messageCount: count(),
        })
        .from(schema.chatMessages)
        .groupBy(schema.chatMessages.sessionId)
        .orderBy(desc(min(schema.chatMessages.createdAt)))
        .all(),

    getFirstUserMessage: (sessionId: string) =>
      db
        .select({ content: schema.chatMessages.content })
        .from(schema.chatMessages)
        .where(
          and(eq(schema.chatMessages.sessionId, sessionId), eq(schema.chatMessages.role, "user")),
        )
        .orderBy(asc(schema.chatMessages.id))
        .limit(1)
        .get(),

    // ── Plugin Permissions ────────────────────────────
    getPluginPermissions: (pluginId: string): string[] | null => {
      const row = db
        .select()
        .from(schema.appSettings)
        .where(eq(schema.appSettings.key, `plugin_permissions:${pluginId}`))
        .get();
      return row ? JSON.parse(row.value) : null;
    },

    setPluginPermissions: (pluginId: string, permissions: string[]) => {
      const now = new Date().toISOString();
      db.insert(schema.appSettings)
        .values({
          key: `plugin_permissions:${pluginId}`,
          value: JSON.stringify(permissions),
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: schema.appSettings.key,
          set: { value: JSON.stringify(permissions), updatedAt: now },
        })
        .run();
    },

    deletePluginPermissions: (pluginId: string) =>
      runMutation(() =>
        db
          .delete(schema.appSettings)
          .where(eq(schema.appSettings.key, `plugin_permissions:${pluginId}`))
          .run(),
      ),

    // ── Task Templates ────────────────────────────────
    listTemplates: () => db.select().from(schema.taskTemplates).all(),

    getTemplate: (id: string) =>
      db.select().from(schema.taskTemplates).where(eq(schema.taskTemplates.id, id)).get(),

    insertTemplate: (template: typeof schema.taskTemplates.$inferInsert) =>
      runMutation(() => db.insert(schema.taskTemplates).values(template).run()),

    updateTemplate: (id: string, data: Partial<typeof schema.taskTemplates.$inferInsert>) =>
      runMutation(() =>
        db.update(schema.taskTemplates).set(data).where(eq(schema.taskTemplates.id, id)).run(),
      ),

    deleteTemplate: (id: string) =>
      runMutation(() =>
        db.delete(schema.taskTemplates).where(eq(schema.taskTemplates.id, id)).run(),
      ),

    // ── Sections ────────────────────────────────────
    listSections: (projectId: string) =>
      db.select().from(schema.sections).where(eq(schema.sections.projectId, projectId)).all(),

    getSection: (id: string) =>
      db.select().from(schema.sections).where(eq(schema.sections.id, id)).get(),

    getSectionsByIds: (ids: string[]) =>
      uniqueIdBatches(ids).flatMap((batch) =>
        db.select().from(schema.sections).where(inArray(schema.sections.id, batch)).all(),
      ),

    insertSection: (section: typeof schema.sections.$inferInsert) =>
      runMutation(() => db.insert(schema.sections).values(section).run()),

    updateSection: (id: string, data: Partial<typeof schema.sections.$inferInsert>) =>
      runMutation(() =>
        db.update(schema.sections).set(data).where(eq(schema.sections.id, id)).run(),
      ),

    deleteSection: (id: string) =>
      runMutation(() => db.delete(schema.sections).where(eq(schema.sections.id, id)).run()),

    // ── Task Comments ──────────────────────────────
    listTaskComments: (taskId: string) =>
      db
        .select()
        .from(schema.taskComments)
        .where(eq(schema.taskComments.taskId, taskId))
        .orderBy(schema.taskComments.createdAt, schema.taskComments.id)
        .all(),

    listTaskCommentsByTaskIds: (taskIds: string[]) =>
      uniqueIdBatches(taskIds)
        .flatMap((batch) =>
          db
            .select()
            .from(schema.taskComments)
            .where(inArray(schema.taskComments.taskId, batch))
            .all(),
        )
        .sort(
          (left, right) =>
            left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
        ),

    getTaskComment: (id: string) =>
      db.select().from(schema.taskComments).where(eq(schema.taskComments.id, id)).get(),

    getTaskCommentsByIds: (ids: string[]) =>
      uniqueIdBatches(ids)
        .flatMap((batch) =>
          db.select().from(schema.taskComments).where(inArray(schema.taskComments.id, batch)).all(),
        )
        .sort((left, right) => left.id.localeCompare(right.id)),

    insertTaskComment: (comment: typeof schema.taskComments.$inferInsert) =>
      runMutation(() => db.insert(schema.taskComments).values(comment).run()),

    insertManyTaskComments: (comments: (typeof schema.taskComments.$inferInsert)[]) => {
      let changes = 0;
      for (const batch of valueBatches(comments, 5)) {
        changes += runMutation(() => db.insert(schema.taskComments).values(batch).run()).changes;
      }
      return { changes };
    },

    updateTaskComment: (id: string, data: Partial<typeof schema.taskComments.$inferInsert>) =>
      runMutation(() =>
        db.update(schema.taskComments).set(data).where(eq(schema.taskComments.id, id)).run(),
      ),

    deleteTaskComment: (id: string) =>
      runMutation(() => db.delete(schema.taskComments).where(eq(schema.taskComments.id, id)).run()),

    // ── Task Activity ──────────────────────────────
    listTaskActivity: (taskId: string) =>
      db
        .select()
        .from(schema.taskActivity)
        .where(eq(schema.taskActivity.taskId, taskId))
        .orderBy(schema.taskActivity.createdAt, schema.taskActivity.id)
        .all(),

    listTaskActivityByTaskIds: (taskIds: string[]) =>
      uniqueIdBatches(taskIds)
        .flatMap((batch) =>
          db
            .select()
            .from(schema.taskActivity)
            .where(inArray(schema.taskActivity.taskId, batch))
            .all(),
        )
        .sort(
          (left, right) =>
            left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
        ),

    getTaskActivity: (id: string) =>
      db.select().from(schema.taskActivity).where(eq(schema.taskActivity.id, id)).get(),

    getTaskActivityByIds: (ids: string[]) =>
      uniqueIdBatches(ids)
        .flatMap((batch) =>
          db.select().from(schema.taskActivity).where(inArray(schema.taskActivity.id, batch)).all(),
        )
        .sort((left, right) => left.id.localeCompare(right.id)),

    insertTaskActivity: (activity: typeof schema.taskActivity.$inferInsert) =>
      runMutation(() => db.insert(schema.taskActivity).values(activity).run()),

    insertManyTaskActivity: (activity: (typeof schema.taskActivity.$inferInsert)[]) => {
      let changes = 0;
      for (const batch of valueBatches(activity, 7)) {
        changes += runMutation(() => db.insert(schema.taskActivity).values(batch).run()).changes;
      }
      return { changes };
    },

    deleteTaskActivity: (id: string) =>
      runMutation(() => db.delete(schema.taskActivity).where(eq(schema.taskActivity.id, id)).run()),

    // ── Daily Stats ────────────────────────────────
    getDailyStat: (date: string) =>
      db.select().from(schema.dailyStats).where(eq(schema.dailyStats.date, date)).get(),

    upsertDailyStat: (stat: typeof schema.dailyStats.$inferInsert) =>
      runMutation(() =>
        db
          .insert(schema.dailyStats)
          .values(stat)
          .onConflictDoUpdate({
            target: schema.dailyStats.date,
            set: {
              tasksCompleted: stat.tasksCompleted,
              tasksCreated: stat.tasksCreated,
              minutesTracked: stat.minutesTracked,
              streak: stat.streak,
            },
          })
          .run(),
      ),

    listDailyStats: (startDate: string, endDate: string) =>
      db
        .select()
        .from(schema.dailyStats)
        .where(and(gte(schema.dailyStats.date, startDate), lte(schema.dailyStats.date, endDate)))
        .all(),

    // ── Task Relations ────────────────────────────────
    listTaskRelations: () => db.select().from(schema.taskRelations).all(),

    getTaskRelations: (taskId: string) =>
      db
        .select()
        .from(schema.taskRelations)
        .where(
          or(
            eq(schema.taskRelations.taskId, taskId),
            eq(schema.taskRelations.relatedTaskId, taskId),
          ),
        )
        .all(),

    getTaskRelationsByTaskIds: (taskIds: string[]) => {
      const relations = new Map<string, typeof schema.taskRelations.$inferSelect>();
      for (const batch of uniqueIdBatches(taskIds)) {
        for (const relation of db
          .select()
          .from(schema.taskRelations)
          .where(
            or(
              inArray(schema.taskRelations.taskId, batch),
              inArray(schema.taskRelations.relatedTaskId, batch),
            ),
          )
          .all()) {
          relations.set(
            `${relation.taskId}\u0000${relation.relatedTaskId}\u0000${relation.type}`,
            relation,
          );
        }
      }
      return [...relations.values()].sort(
        (left, right) =>
          left.taskId.localeCompare(right.taskId) ||
          left.relatedTaskId.localeCompare(right.relatedTaskId) ||
          left.type.localeCompare(right.type),
      );
    },

    insertTaskRelation: (relation: typeof schema.taskRelations.$inferInsert) =>
      runMutation(() => db.insert(schema.taskRelations).values(relation).run()),

    insertManyTaskRelations: (relations: (typeof schema.taskRelations.$inferInsert)[]) => {
      let changes = 0;
      for (const batch of valueBatches(relations, 3)) {
        changes += runMutation(() => db.insert(schema.taskRelations).values(batch).run()).changes;
      }
      return { changes };
    },

    deleteTaskRelation: (taskId: string, relatedTaskId: string) =>
      runMutation(() =>
        db
          .delete(schema.taskRelations)
          .where(
            and(
              eq(schema.taskRelations.taskId, taskId),
              eq(schema.taskRelations.relatedTaskId, relatedTaskId),
            ),
          )
          .run(),
      ),

    deleteAllTaskRelations: (taskId: string) =>
      runMutation(() =>
        db
          .delete(schema.taskRelations)
          .where(
            or(
              eq(schema.taskRelations.taskId, taskId),
              eq(schema.taskRelations.relatedTaskId, taskId),
            ),
          )
          .run(),
      ),

    // ── Reminder Occurrence Batch Persistence ──────
    getReminderOccurrencesByIds: (ids: string[]) =>
      uniqueIdBatches(ids)
        .flatMap((batch) =>
          db
            .select()
            .from(schema.reminderOccurrences)
            .where(inArray(schema.reminderOccurrences.id, batch))
            .all(),
        )
        .sort((left, right) => left.id.localeCompare(right.id)),

    upsertReminderOccurrences: (rows: (typeof schema.reminderOccurrences.$inferInsert)[]) => {
      let changes = 0;
      for (const batch of valueBatches(rows, 13)) {
        changes += runMutation(() =>
          db
            .insert(schema.reminderOccurrences)
            .values(batch)
            .onConflictDoUpdate({
              target: schema.reminderOccurrences.id,
              set: {
                taskId: sql`excluded.task_id`,
                scheduledAt: sql`excluded.scheduled_at`,
                status: sql`excluded.status`,
                claimOwner: sql`excluded.claim_owner`,
                claimExpiresAt: sql`excluded.claim_expires_at`,
                attempts: sql`excluded.attempts`,
                nextAttemptAt: sql`excluded.next_attempt_at`,
                deliveredAt: sql`excluded.delivered_at`,
                deliveredChannel: sql`excluded.delivered_channel`,
                lastError: sql`excluded.last_error`,
                createdAt: sql`excluded.created_at`,
                updatedAt: sql`excluded.updated_at`,
              },
            })
            .run(),
        ).changes;
      }
      return { changes };
    },

    // ── AI Memories ────────────────────────────────
    listAiMemories: () => db.select().from(schema.aiMemories).all(),

    insertAiMemory: (memory: typeof schema.aiMemories.$inferInsert) =>
      runMutation(() => db.insert(schema.aiMemories).values(memory).run()),

    updateAiMemory: (
      id: string,
      content: string,
      category: "preference" | "habit" | "context" | "instruction" | "pattern",
    ) =>
      runMutation(() =>
        db
          .update(schema.aiMemories)
          .set({ content, category, updatedAt: new Date().toISOString() })
          .where(eq(schema.aiMemories.id, id))
          .run(),
      ),

    deleteAiMemory: (id: string) =>
      runMutation(() => db.delete(schema.aiMemories).where(eq(schema.aiMemories.id, id)).run()),
  };
}

export type Queries = ReturnType<typeof createQueries>;
