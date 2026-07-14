import type { CreateTaskInput, UpdateTaskInput, Task, Tag } from "./types.js";
import type { IStorage, TagRow, TaskRow, TaskTagJoin } from "../storage/interface.js";
import { normalizeReminderTimestamp } from "../storage/interface.js";
import type { TagService } from "./tags.js";
import type { TaskFilter } from "./filters.js";
import type { EventBus } from "./event-bus.js";
import { filterTasks } from "./filters.js";
import { sortByPriority } from "./priorities.js";
import { generateId, getNextOccurrenceId } from "../utils/ids.js";
import { ConflictError, NotFoundError } from "./errors.js";
import { getNextOccurrence } from "./recurrence.js";
import { createLogger } from "../utils/logger.js";

const logger = createLogger("tasks");

type CompletionEvent = { type: "create" | "complete"; task: Task };

export interface TaskCreationRetryIdentity {
  identity: string;
  fingerprint: string;
}

export interface UndoCompletionOccurrence {
  id: string;
  sourceId: string;
}

/**
 * Task service — handles task CRUD operations.
 * This is the core of the application. Both UI and CLI use this module.
 */
export class TaskService {
  constructor(
    private queries: IStorage,
    _tagService: TagService,
    private eventBus?: EventBus,
  ) {}

  private hydrateTasks(rows: TaskRow[], tagRows: TaskTagJoin[]): Task[] {
    const tagsByTaskId = new Map<string, TagRow[]>();
    for (const join of tagRows) {
      const taskId = join.task_tags.taskId;
      if (!tagsByTaskId.has(taskId)) tagsByTaskId.set(taskId, []);
      tagsByTaskId.get(taskId)!.push(join.tags);
    }

    return rows.map((storedRow) => {
      const {
        creationIdentity: _creationIdentity,
        creationFingerprint: _creationFingerprint,
        ...row
      } = storedRow;
      return {
        ...row,
        dueTime: row.dueTime ?? false,
        parentId: row.parentId ?? null,
        remindAt: row.remindAt ?? null,
        estimatedMinutes: row.estimatedMinutes ?? null,
        actualMinutes: row.actualMinutes ?? null,
        deadline: row.deadline ?? null,
        isSomeday: row.isSomeday ?? false,
        sectionId: row.sectionId ?? null,
        dreadLevel: row.dreadLevel ?? null,
        tags: tagsByTaskId.get(row.id) ?? [],
      };
    });
  }

  private normalizeUniqueTagNames(tagNames: string[] | undefined): string[] {
    if (!tagNames || tagNames.length === 0) {
      return [];
    }

    const seen = new Set<string>();
    const result: string[] = [];
    for (const tagName of tagNames) {
      const normalized = tagName.toLowerCase().trim();
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      result.push(normalized);
    }
    return result;
  }

  private resolveTagsForMutation(tagNames: string[] | undefined): Tag[] {
    const uniqueTagNames = this.normalizeUniqueTagNames(tagNames);
    if (uniqueTagNames.length === 0) {
      return [];
    }

    return uniqueTagNames.map((tagName) => {
      const existing = this.queries.getTagByName(tagName)[0];
      if (existing) return existing;
      const tag: Tag = { id: generateId(), name: tagName, color: "#6b7280" };
      this.queries.insertTag(tag);
      return tag;
    });
  }

  private runTaskMutation<T>(operation: () => T): T {
    return this.queries.runInTransaction(operation);
  }

  /** Insert one task inside the caller's transaction without exposing events early. */
  private createTaskRecord(
    input: CreateTaskInput,
    recurrenceSourceId: string | null = null,
    id = generateId(),
    creationRetry?: TaskCreationRetryIdentity,
  ): Task {
    const now = new Date().toISOString();
    const tags = this.resolveTagsForMutation(input.tags);
    const row: TaskRow = {
      id,
      title: input.title,
      description: input.description ?? null,
      status: "pending",
      priority: input.priority ?? null,
      dueDate: input.dueDate ?? null,
      dueTime: input.dueTime ?? false,
      completedAt: null,
      projectId: input.projectId ?? null,
      recurrence: input.recurrence ?? null,
      recurrenceSourceId,
      creationIdentity: creationRetry?.identity ?? null,
      creationFingerprint: creationRetry?.fingerprint ?? null,
      parentId: input.parentId ?? null,
      remindAt: input.remindAt ? normalizeReminderTimestamp(input.remindAt) : null,
      estimatedMinutes: input.estimatedMinutes ?? null,
      actualMinutes: input.actualMinutes ?? null,
      deadline: input.deadline ?? null,
      isSomeday: input.isSomeday ?? false,
      sectionId: input.sectionId ?? null,
      dreadLevel: input.dreadLevel ?? null,
      sortOrder: 0,
      createdAt: now,
      updatedAt: now,
    };

    this.queries.insertTask(row);
    for (const tag of tags) this.queries.insertTaskTag(id, tag.id);
    if (row.remindAt) this.queries.reconcileReminderOccurrences(now);
    const {
      creationIdentity: _creationIdentity,
      creationFingerprint: _creationFingerprint,
      ...publicRow
    } = row;
    return { ...publicRow, tags };
  }

  async create(input: CreateTaskInput, creationRetry?: TaskCreationRetryIdentity): Promise<Task> {
    let replayed = false;
    const task = this.runTaskMutation(() => {
      if (creationRetry) {
        const existing = this.queries.getTaskByCreationIdentity(creationRetry.identity)[0];
        if (existing) {
          if (existing.creationFingerprint !== creationRetry.fingerprint) {
            throw new ConflictError("Task creation identity was reused with a different payload");
          }
          replayed = true;
          return this.hydrateTasks([existing], this.queries.getTaskTags(existing.id))[0]!;
        }
      }
      return this.createTaskRecord(input, null, generateId(), creationRetry);
    });
    if (!replayed) {
      logger.debug("Task created", { id: task.id, title: input.title });
      this.eventBus?.emit("task:create", task);
    }
    return task;
  }

  async list(filter?: TaskFilter): Promise<Task[]> {
    const storageFilter = filter
      ? {
          status: filter.status,
          projectId: filter.projectId,
          priority: filter.priority,
          dueBefore: filter.dueBefore,
          dueAfter: filter.dueAfter,
        }
      : undefined;
    const rows = storageFilter
      ? this.queries.listTasksFiltered(storageFilter)
      : this.queries.listTasks();
    const tagRows =
      rows.length > 0 ? this.queries.getTaskTagsByTaskIds(rows.map((row) => row.id)) : [];
    const tasks = this.hydrateTasks(rows, tagRows);

    // Apply any non-storage filters (tag/search) and preserve shared semantics.
    let result = filter ? filterTasks(tasks, filter) : tasks;

    result = sortByPriority(result);

    return result;
  }

  async get(id: string): Promise<Task | null> {
    const rows = this.queries.getTask(id);
    if (rows.length === 0) return null;

    return this.hydrateTasks(rows, this.queries.getTaskTags(id))[0]!;
  }

  async update(id: string, input: UpdateTaskInput): Promise<Task> {
    const existing = await this.get(id);
    if (!existing) throw new NotFoundError("Task", id);

    const now = new Date().toISOString();
    const { tags: tagNames, ...fields } = input;
    const normalizedFields = {
      ...fields,
      ...(typeof fields.remindAt === "string"
        ? { remindAt: normalizeReminderTimestamp(fields.remindAt) }
        : {}),
    };

    const updated = this.runTaskMutation(() => {
      this.queries.updateTask(id, { ...normalizedFields, updatedAt: now });

      if (tagNames !== undefined) {
        const resolvedTags = this.resolveTagsForMutation(tagNames);
        this.queries.deleteTaskTags(id);
        for (const tag of resolvedTags) {
          this.queries.insertTaskTag(id, tag.id);
        }
      }

      if ("remindAt" in normalizedFields || "status" in normalizedFields) {
        this.queries.reconcileReminderOccurrences(now);
      }
      return this.hydrateTasks(this.queries.getTask(id), this.queries.getTaskTags(id))[0]!;
    });
    logger.debug("Task updated", { id, fields: Object.keys(normalizedFields) });
    this.eventBus?.emit("task:update", { task: updated, changes: normalizedFields });

    // Emit task:moved when projectId changes
    if ("projectId" in normalizedFields && existing.projectId !== updated.projectId) {
      this.eventBus?.emit("task:moved", {
        task: updated,
        fromProjectId: existing.projectId,
        toProjectId: updated.projectId,
      });
    }

    // Emit task:estimated when estimatedMinutes changes
    if (
      "estimatedMinutes" in normalizedFields &&
      existing.estimatedMinutes !== updated.estimatedMinutes
    ) {
      this.eventBus?.emit("task:estimated", {
        task: updated,
        previousMinutes: existing.estimatedMinutes,
        newMinutes: updated.estimatedMinutes,
      });
    }

    return updated;
  }

  async complete(id: string, options: { createNextOccurrence?: boolean } = {}): Promise<Task> {
    const events: CompletionEvent[] = [];
    const completed = this.runTaskMutation(() => this.completeTaskRecord(id, options, events));

    this.emitCompletionEvents(events);
    return completed;
  }

  private emitCompletionEvents(events: CompletionEvent[]): void {
    // Storage transactions are the visibility boundary: listeners never observe
    // a completion or generated occurrence that was subsequently rolled back.
    for (const event of events) {
      this.eventBus?.emit(event.type === "create" ? "task:create" : "task:complete", event.task);
    }
  }

  private completeTaskRecord(
    id: string,
    options: { createNextOccurrence?: boolean },
    events: CompletionEvent[],
  ): Task {
    const rows = this.queries.getTask(id);
    if (rows.length === 0) throw new NotFoundError("Task", id);
    const existing = this.hydrateTasks(rows, this.queries.getTaskTags(id))[0]!;

    // A completed task is the idempotency state. Retried/concurrent requests
    // return the committed result without creating or emitting anything again.
    if (existing.status === "completed") return existing;

    const now = new Date().toISOString();
    this.queries.updateTask(id, {
      status: "completed",
      completedAt: now,
      updatedAt: now,
    });

    const childRows = this.queries.listTasksByParent(id);
    const children = this.hydrateTasks(
      childRows,
      this.queries.getTaskTagsByTaskIds(childRows.map((row) => row.id)),
    );
    for (const child of children) {
      if (child.status === "pending") this.completeTaskRecord(child.id, options, events);
    }

    if (existing.recurrence && options.createNextOccurrence !== false) {
      const priorOccurrence = this.queries.getTaskByRecurrenceSourceId(id)[0];
      if (!priorOccurrence) {
        const fromDate = existing.dueDate ? new Date(existing.dueDate) : new Date();
        const nextDate = getNextOccurrence(existing.recurrence, fromDate);
        if (nextDate) {
          logger.debug("Creating next recurrence", {
            originalId: id,
            nextDate: nextDate.toISOString(),
          });
          let nextRemindAt: string | null = null;
          if (existing.remindAt && existing.dueDate) {
            const offsetMs =
              new Date(existing.dueDate).getTime() - new Date(existing.remindAt).getTime();
            nextRemindAt = new Date(nextDate.getTime() - offsetMs).toISOString();
          } else if (existing.remindAt) {
            nextRemindAt = existing.remindAt;
          }

          let nextDeadline: string | null = null;
          if (existing.deadline && existing.dueDate) {
            const deadlineOffsetMs =
              new Date(existing.deadline).getTime() - new Date(existing.dueDate).getTime();
            nextDeadline = new Date(nextDate.getTime() + deadlineOffsetMs).toISOString();
          }

          const next = this.createTaskRecord(
            {
              title: existing.title,
              description: existing.description,
              priority: existing.priority,
              dueDate: nextDate.toISOString(),
              dueTime: existing.dueTime,
              projectId: existing.projectId,
              recurrence: existing.recurrence,
              remindAt: nextRemindAt,
              sectionId: existing.sectionId,
              estimatedMinutes: existing.estimatedMinutes,
              deadline: nextDeadline,
              isSomeday: existing.isSomeday,
              tags: existing.tags.map((tag) => tag.name),
            },
            id,
            getNextOccurrenceId(id),
          );
          events.push({ type: "create", task: next });
        }
      }
    }

    this.queries.reconcileReminderOccurrences(now);
    const completed = this.hydrateTasks(this.queries.getTask(id), this.queries.getTaskTags(id))[0]!;
    logger.debug("Task completed", { id });
    events.push({ type: "complete", task: completed });
    return completed;
  }

  /**
   * Atomically undo one completion execution. Only tasks captured as pending
   * before that execution are restored, and only its deterministic recurrence
   * occurrences are removed.
   */
  async undoCompletion(
    changedTaskIds: string[],
    createdOccurrences: UndoCompletionOccurrence[],
  ): Promise<Task[]> {
    const changedIds = [...new Set(changedTaskIds)];
    const occurrences = [
      ...new Map(createdOccurrences.map((occurrence) => [occurrence.id, occurrence])).values(),
    ];
    const removed: Task[] = [];
    const now = new Date().toISOString();

    const restored = this.runTaskMutation(() => {
      for (const id of changedIds) {
        if (this.queries.getTask(id).length === 0) throw new NotFoundError("Task", id);
      }

      const changedIdSet = new Set(changedIds);
      for (const occurrence of occurrences) {
        if (!changedIdSet.has(occurrence.sourceId)) {
          throw new ConflictError("Completion undo occurrence source was not changed");
        }
        if (getNextOccurrenceId(occurrence.sourceId) !== occurrence.id) {
          throw new ConflictError("Completion undo occurrence identity is not deterministic");
        }
        const rows = this.queries.getTask(occurrence.id);
        if (rows.length === 0) continue;
        if (rows[0].recurrenceSourceId !== occurrence.sourceId) {
          throw new ConflictError(`Completion undo cannot remove unrelated task: ${occurrence.id}`);
        }
        removed.push(this.hydrateTasks(rows, this.queries.getTaskTags(occurrence.id))[0]!);
        this.queries.deleteTaskTags(occurrence.id);
        this.queries.deleteTask(occurrence.id);
      }

      for (const id of changedIds) {
        this.queries.updateTask(id, {
          status: "pending",
          completedAt: null,
          updatedAt: now,
        });
      }
      this.queries.reconcileReminderOccurrences(now);
      const rows = changedIds.flatMap((id) => this.queries.getTask(id));
      return this.hydrateTasks(rows, this.queries.getTaskTagsByTaskIds(changedIds));
    });

    for (const task of removed) this.eventBus?.emit("task:delete", task);
    for (const task of restored) this.eventBus?.emit("task:uncomplete", task);
    return restored;
  }

  async uncomplete(id: string): Promise<Task> {
    const existing = await this.get(id);
    if (!existing) throw new NotFoundError("Task", id);

    const now = new Date().toISOString();
    const uncompleted = this.runTaskMutation(() => {
      this.queries.updateTask(id, {
        status: "pending",
        completedAt: null,
        updatedAt: now,
      });
      this.queries.reconcileReminderOccurrences(now);
      return this.hydrateTasks(this.queries.getTask(id), this.queries.getTaskTags(id))[0]!;
    });
    logger.debug("Task uncompleted", { id });
    this.eventBus?.emit("task:uncomplete", uncompleted);

    return uncompleted;
  }

  async delete(id: string): Promise<boolean> {
    const existing = await this.get(id);
    const result = this.runTaskMutation(() => {
      this.queries.deleteTaskTags(id);
      const deleted = this.queries.deleteTask(id);
      if (deleted.changes > 0) this.queries.reconcileReminderOccurrences(new Date().toISOString());
      return deleted;
    });
    const deleted = result.changes > 0;
    if (deleted && existing) {
      logger.debug("Task deleted", { id });
      this.eventBus?.emit("task:delete", existing);
    }
    return deleted;
  }

  /**
   * Complete multiple tasks atomically, including recurrence and child cascades.
   * Duplicate IDs retain duplicate result positions but only the first pending
   * occurrence transitions state or emits events; committed retries are no-ops.
   */
  async completeMany(ids: string[]): Promise<Task[]> {
    logger.debug("Completing batch", { count: ids.length });
    const events: CompletionEvent[] = [];
    const results = this.runTaskMutation(() =>
      ids.map((id) => this.completeTaskRecord(id, {}, events)),
    );

    this.emitCompletionEvents(events);
    return results;
  }

  /** Delete multiple tasks in batch. */
  async deleteMany(ids: string[]): Promise<Task[]> {
    logger.debug("Deleting batch", { count: ids.length });
    const snapshots: Task[] = [];
    for (const id of ids) {
      const task = await this.get(id);
      if (task) snapshots.push(task);
    }
    if (ids.length > 0) {
      this.runTaskMutation(() => {
        this.queries.deleteManyTaskTags(ids);
        const deleted = this.queries.deleteManyTasks(ids);
        if (deleted.changes > 0)
          this.queries.reconcileReminderOccurrences(new Date().toISOString());
      });
    }
    for (const task of snapshots) {
      this.eventBus?.emit("task:delete", task);
    }
    return snapshots;
  }

  /** Update multiple tasks with the same changes. */
  async updateMany(ids: string[], changes: UpdateTaskInput): Promise<Task[]> {
    logger.debug("Updating batch", { count: ids.length, fields: Object.keys(changes) });
    const { tags: tagNames, ...fields } = changes;
    const now = new Date().toISOString();
    const normalizedFields = {
      ...fields,
      ...(typeof fields.remindAt === "string"
        ? { remindAt: normalizeReminderTimestamp(fields.remindAt) }
        : {}),
    };

    const results = this.runTaskMutation(() => {
      if (Object.keys(normalizedFields).length > 0) {
        this.queries.updateManyTasks(ids, { ...normalizedFields, updatedAt: now });
      }

      if (tagNames !== undefined) {
        const resolvedTags = this.resolveTagsForMutation(tagNames);
        for (const id of ids) {
          this.queries.deleteTaskTags(id);
          for (const tag of resolvedTags) {
            this.queries.insertTaskTag(id, tag.id);
          }
        }
      }

      if ("remindAt" in normalizedFields || "status" in normalizedFields) {
        this.queries.reconcileReminderOccurrences(now);
      }
      const rows = ids.flatMap((id) => this.queries.getTask(id));
      return this.hydrateTasks(rows, this.queries.getTaskTagsByTaskIds(ids));
    });

    for (const updated of results) {
      this.eventBus?.emit("task:update", { task: updated, changes: normalizedFields });
    }
    return results;
  }

  private restoreSnapshotMatches(existing: Task, snapshot: Task): boolean {
    const scalarFields: Array<Exclude<keyof Task, "tags" | "children">> = [
      "id",
      "title",
      "description",
      "status",
      "priority",
      "dueDate",
      "dueTime",
      "completedAt",
      "projectId",
      "recurrence",
      "recurrenceSourceId",
      "parentId",
      "remindAt",
      "estimatedMinutes",
      "actualMinutes",
      "deadline",
      "isSomeday",
      "sectionId",
      "dreadLevel",
      "sortOrder",
      "createdAt",
      "updatedAt",
    ];
    if (
      scalarFields.some((field) => {
        if (field === "recurrenceSourceId") {
          return (existing[field] ?? null) !== (snapshot[field] ?? null);
        }
        return existing[field] !== snapshot[field];
      })
    )
      return false;
    const names = (value: Task) => value.tags.map((tag) => tag.name).sort();
    return JSON.stringify(names(existing)) === JSON.stringify(names(snapshot));
  }

  /** Restore a previously deleted task (for undo). Exact retries are idempotent. */
  async restoreTask(task: Task): Promise<Task> {
    let replayed = false;
    const restored = this.runTaskMutation(() => {
      const existingRows = this.queries.getTask(task.id);
      if (existingRows.length > 0) {
        const existing = this.hydrateTasks(existingRows, this.queries.getTaskTags(task.id))[0]!;
        if (!this.restoreSnapshotMatches(existing, task)) {
          throw new ConflictError(`Task already exists with different content: ${task.id}`);
        }
        replayed = true;
        return existing;
      }
      this.queries.insertTaskWithId({
        id: task.id,
        title: task.title,
        description: task.description,
        status: task.status,
        priority: task.priority,
        dueDate: task.dueDate,
        dueTime: task.dueTime,
        completedAt: task.completedAt,
        projectId: task.projectId,
        recurrence: task.recurrence,
        recurrenceSourceId: task.recurrenceSourceId ?? null,
        creationIdentity: null,
        creationFingerprint: null,
        parentId: task.parentId,
        remindAt: task.remindAt ? normalizeReminderTimestamp(task.remindAt) : null,
        estimatedMinutes: task.estimatedMinutes,
        actualMinutes: task.actualMinutes,
        deadline: task.deadline,
        isSomeday: task.isSomeday,
        sectionId: task.sectionId,
        dreadLevel: task.dreadLevel,
        sortOrder: task.sortOrder,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
      });

      const tags = this.resolveTagsForMutation(task.tags.map((tag) => tag.name));
      for (const tag of tags) this.queries.insertTaskTag(task.id, tag.id);
      if (task.remindAt) this.queries.reconcileReminderOccurrences(new Date().toISOString());
      return {
        ...task,
        remindAt: task.remindAt ? normalizeReminderTimestamp(task.remindAt) : null,
        tags,
      };
    });

    if (!replayed) this.eventBus?.emit("task:create", restored);
    return restored;
  }

  /** Reorder tasks by assigning sequential sort orders. */
  async reorder(orderedIds: string[]): Promise<void> {
    this.runTaskMutation(() => {
      for (let i = 0; i < orderedIds.length; i++) {
        this.queries.updateTask(orderedIds[i], { sortOrder: i });
      }
    });
    this.eventBus?.emit("task:reorder", orderedIds);
  }

  /** Get tasks with reminders that are due (remindAt <= now, status pending). */
  async getDueReminders(): Promise<Task[]> {
    const now = new Date().toISOString();
    const rows = this.queries.listTasksDueForReminder(now);
    const taskIds = rows.map((row) => row.id);
    const tagJoins = this.queries.getTaskTagsByTaskIds(taskIds);
    return this.hydrateTasks(rows, tagJoins);
  }

  // ── Sub-task methods ──

  /** Get direct children of a task. */
  async getChildren(parentId: string): Promise<Task[]> {
    const rows = this.queries.listTasksByParent(parentId);
    const tagJoins = this.queries.getTaskTagsByTaskIds(rows.map((row) => row.id));
    return this.hydrateTasks(rows, tagJoins);
  }

  /** List tasks as a nested tree (top-level tasks with children populated). */
  async listTree(filter?: TaskFilter): Promise<Task[]> {
    const allTasks = await this.list(filter);

    // Build parent → children map
    const childMap = new Map<string, Task[]>();
    const topLevel: Task[] = [];

    for (const task of allTasks) {
      if (task.parentId) {
        if (!childMap.has(task.parentId)) childMap.set(task.parentId, []);
        childMap.get(task.parentId)!.push(task);
      } else {
        topLevel.push(task);
      }
    }

    // Recursively attach children
    function attachChildren(task: Task): Task {
      const children = childMap.get(task.id);
      if (children && children.length > 0) {
        return { ...task, children: children.map(attachChildren) };
      }
      return { ...task, children: [] };
    }

    return topLevel.map(attachChildren);
  }

  /**
   * Indent a task: make it a child of its previous sibling.
   * Tasks are ordered by sortOrder. The previous sibling is the nearest task
   * with the same parentId and a lower sortOrder.
   */
  async indent(id: string): Promise<Task> {
    const task = await this.get(id);
    if (!task) throw new NotFoundError("Task", id);

    // Find siblings (tasks with same parentId)
    const allTasks = await this.list();
    const siblings = allTasks
      .filter((t) => t.parentId === task.parentId && t.id !== id)
      .sort((a, b) => a.sortOrder - b.sortOrder);

    // Find the previous sibling by sortOrder
    const prevSibling = siblings.filter((s) => s.sortOrder < task.sortOrder).pop();

    if (!prevSibling) {
      // No previous sibling — cannot indent
      return task;
    }

    // Make this task a child of prevSibling
    return this.update(id, { parentId: prevSibling.id });
  }

  // ── Task Relations ──

  async addRelation(
    taskId: string,
    relatedTaskId: string,
    type: "blocks" = "blocks",
  ): Promise<void> {
    const task = await this.get(taskId);
    if (!task) throw new NotFoundError("Task", taskId);
    const related = await this.get(relatedTaskId);
    if (!related) throw new NotFoundError("Task", relatedTaskId);

    // Cycle detection: would relatedTaskId transitively block taskId?
    if (this.wouldCreateCycle(taskId, relatedTaskId)) {
      throw new ConflictError("Cannot create relation: would create a cycle");
    }
    if (
      this.queries
        .listTaskRelations()
        .some(
          (relation) =>
            relation.taskId === taskId &&
            relation.relatedTaskId === relatedTaskId &&
            relation.type === type,
        )
    ) {
      // The relation itself is the durable idempotency state for undo retries.
      return;
    }

    this.queries.insertTaskRelation({ taskId, relatedTaskId, type });
    this.eventBus?.emit("task:update", { task, changes: {} });
  }

  async removeRelation(taskId: string, relatedTaskId: string): Promise<void> {
    this.queries.deleteTaskRelation(taskId, relatedTaskId);
  }

  async getRelations(taskId: string): Promise<{ blocks: string[]; blockedBy: string[] }> {
    const rows = this.queries.getTaskRelations(taskId);
    const blocks: string[] = [];
    const blockedBy: string[] = [];

    for (const row of rows) {
      if (row.taskId === taskId) {
        blocks.push(row.relatedTaskId);
      } else {
        blockedBy.push(row.taskId);
      }
    }

    return { blocks, blockedBy };
  }

  async listAllRelations(): Promise<
    Array<{ taskId: string; relatedTaskId: string; type: string }>
  > {
    return this.queries.listTaskRelations();
  }

  private wouldCreateCycle(blockerId: string, blockedId: string): boolean {
    // BFS from blockedId through "blocks" edges to see if we reach blockerId
    const allRelations = this.queries.listTaskRelations();
    const adjacency = new Map<string, string[]>();
    for (const rel of allRelations) {
      if (!adjacency.has(rel.taskId)) adjacency.set(rel.taskId, []);
      adjacency.get(rel.taskId)!.push(rel.relatedTaskId);
    }

    const visited = new Set<string>();
    const queue = [blockedId];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (current === blockerId) return true;
      if (visited.has(current)) continue;
      visited.add(current);
      const neighbors = adjacency.get(current) ?? [];
      queue.push(...neighbors);
    }
    return false;
  }

  /**
   * Outdent a task: make it a sibling of its parent.
   * Moves the task up one level in the hierarchy.
   */
  async outdent(id: string): Promise<Task> {
    const task = await this.get(id);
    if (!task) throw new NotFoundError("Task", id);

    if (!task.parentId) {
      // Already at top level — cannot outdent
      return task;
    }

    const parent = await this.get(task.parentId);
    if (!parent) throw new NotFoundError("Task", task.parentId);

    // Move to parent's parent (or top level if parent is top level)
    return this.update(id, { parentId: parent.parentId });
  }
}
