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

export interface TaskCompletionState {
  status: Task["status"];
  completedAt: string | null;
  updatedAt: string;
}

export interface TaskCompletionDeltaEntry {
  id: string;
  before: TaskCompletionState;
  after: TaskCompletionState;
}

export interface TaskCompletionDelta {
  changedTasks: TaskCompletionDeltaEntry[];
  createdOccurrences: UndoCompletionOccurrence[];
}

/** Task-compatible committed value with exact ownership for completion undo. */
export interface TaskCompletionReceipt extends Task {
  completionDelta: TaskCompletionDelta;
}

export interface TaskDeleteReceipt {
  tasks: Task[];
  relations: Array<{ taskId: string; relatedTaskId: string; type: "blocks" }>;
}

export interface TaskUpdateDeltaEntry {
  id: string;
  before: Task;
  after: Task;
}

export interface TaskUpdateDelta {
  changedTasks: TaskUpdateDeltaEntry[];
}

/** Task-compatible committed value with exact ownership for update undo. */
export interface TaskUpdateReceipt extends Task {
  updateDelta: TaskUpdateDelta;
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

  async update(id: string, input: UpdateTaskInput): Promise<TaskUpdateReceipt> {
    const now = new Date().toISOString();
    const { tags: tagNames, ...fields } = input;
    const normalizedFields = {
      ...fields,
      ...(typeof fields.remindAt === "string"
        ? { remindAt: normalizeReminderTimestamp(fields.remindAt) }
        : {}),
    };

    const { before, updated } = this.runTaskMutation(() => {
      const rows = this.queries.getTask(id);
      if (rows.length === 0) throw new NotFoundError("Task", id);
      const before = this.hydrateTasks(rows, this.queries.getTaskTags(id))[0]!;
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
      const updated = this.hydrateTasks(this.queries.getTask(id), this.queries.getTaskTags(id))[0]!;
      return { before, updated };
    });
    logger.debug("Task updated", { id, fields: Object.keys(normalizedFields) });
    this.eventBus?.emit("task:update", { task: updated, changes: normalizedFields });

    if ("projectId" in normalizedFields && before.projectId !== updated.projectId) {
      this.eventBus?.emit("task:moved", {
        task: updated,
        fromProjectId: before.projectId,
        toProjectId: updated.projectId,
      });
    }

    if (
      "estimatedMinutes" in normalizedFields &&
      before.estimatedMinutes !== updated.estimatedMinutes
    ) {
      this.eventBus?.emit("task:estimated", {
        task: updated,
        previousMinutes: before.estimatedMinutes,
        newMinutes: updated.estimatedMinutes,
      });
    }

    return {
      ...updated,
      updateDelta: { changedTasks: [{ id, before, after: updated }] },
    };
  }

  async complete(
    id: string,
    options: { createNextOccurrence?: boolean } = {},
  ): Promise<TaskCompletionReceipt> {
    const events: CompletionEvent[] = [];
    const delta: TaskCompletionDelta = { changedTasks: [], createdOccurrences: [] };
    const completed = this.runTaskMutation(() =>
      this.completeTaskRecord(id, options, events, delta),
    );

    this.emitCompletionEvents(events);
    return { ...completed, completionDelta: delta };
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
    delta: TaskCompletionDelta,
  ): Task {
    const rows = this.queries.getTask(id);
    if (rows.length === 0) throw new NotFoundError("Task", id);
    const existing = this.hydrateTasks(rows, this.queries.getTaskTags(id))[0]!;

    // A completed task is the idempotency state. Retried/concurrent requests
    // return the committed result without creating or emitting anything again.
    if (existing.status === "completed") return existing;

    const before: TaskCompletionState = {
      status: existing.status,
      completedAt: existing.completedAt,
      updatedAt: existing.updatedAt,
    };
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
      if (child.status === "pending") this.completeTaskRecord(child.id, options, events, delta);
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
          delta.createdOccurrences.push({ id: next.id, sourceId: id });
        }
      }
    }

    this.queries.reconcileReminderOccurrences(now);
    const completed = this.hydrateTasks(this.queries.getTask(id), this.queries.getTaskTags(id))[0]!;
    logger.debug("Task completed", { id });
    events.push({ type: "complete", task: completed });
    delta.changedTasks.push({
      id,
      before,
      after: {
        status: completed.status,
        completedAt: completed.completedAt,
        updatedAt: completed.updatedAt,
      },
    });
    return completed;
  }

  /**
   * Atomically undo one completion execution. Only tasks captured as pending
   * before that execution are restored, and only its deterministic recurrence
   * occurrences are removed.
   */
  async undoCompletion(delta: TaskCompletionDelta): Promise<Task[]> {
    const changedTasks = [
      ...new Map(delta.changedTasks.map((entry) => [entry.id, entry])).values(),
    ];
    const occurrences = [
      ...new Map(
        delta.createdOccurrences.map((occurrence) => [occurrence.id, occurrence]),
      ).values(),
    ];
    const removed: Task[] = [];
    const changed: Task[] = [];
    const reconciledAt = new Date().toISOString();

    const restored = this.runTaskMutation(() => {
      const changedIdSet = new Set(changedTasks.map((entry) => entry.id));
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

      for (const entry of changedTasks) {
        const row = this.queries.getTask(entry.id)[0];
        if (!row) throw new NotFoundError("Task", entry.id);
        const current: TaskCompletionState = {
          status: row.status,
          completedAt: row.completedAt,
          updatedAt: row.updatedAt,
        };
        const sameState = (left: TaskCompletionState, right: TaskCompletionState): boolean =>
          left.status === right.status &&
          left.completedAt === right.completedAt &&
          left.updatedAt === right.updatedAt;
        if (sameState(current, entry.before)) continue;
        if (!sameState(current, entry.after)) {
          throw new ConflictError(
            `Task changed after completion and cannot be undone: ${entry.id}`,
          );
        }
        this.queries.updateTask(entry.id, { ...entry.before });
        changed.push(
          this.hydrateTasks(this.queries.getTask(entry.id), this.queries.getTaskTags(entry.id))[0]!,
        );
      }
      this.queries.reconcileReminderOccurrences(reconciledAt);
      const ids = changedTasks.map((entry) => entry.id);
      const rows = ids.flatMap((id) => this.queries.getTask(id));
      return this.hydrateTasks(rows, this.queries.getTaskTagsByTaskIds(ids));
    });

    for (const task of removed) this.eventBus?.emit("task:delete", task);
    for (const task of changed) this.eventBus?.emit("task:uncomplete", task);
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

  private deleteTaskRecords(ids: string[]): TaskDeleteReceipt {
    const uniqueRootIds = [...new Set(ids)];
    const allRows = this.queries.listTasks();
    const rowById = new Map(allRows.map((row) => [row.id, row]));
    const childrenByParent = new Map<string, TaskRow[]>();
    for (const row of allRows) {
      if (!row.parentId) continue;
      const children = childrenByParent.get(row.parentId) ?? [];
      children.push(row);
      childrenByParent.set(row.parentId, children);
    }
    const deletedRows: TaskRow[] = [];
    const deletedIds = new Set<string>();
    const capture = (taskId: string): void => {
      if (deletedIds.has(taskId)) return;
      const row = rowById.get(taskId);
      if (!row) return;
      deletedIds.add(taskId);
      deletedRows.push(row);
      for (const child of childrenByParent.get(taskId) ?? []) capture(child.id);
    };
    for (const taskId of uniqueRootIds) capture(taskId);
    const capturedDepth = (row: TaskRow): number => {
      let depth = 0;
      let parentId = row.parentId;
      const visited = new Set<string>();
      while (parentId && deletedIds.has(parentId) && !visited.has(parentId)) {
        visited.add(parentId);
        depth += 1;
        parentId = rowById.get(parentId)?.parentId ?? null;
      }
      return depth;
    };
    // Undo can restore this stable parent-before-child ordering even when the
    // caller selected overlapping roots in child-first order.
    deletedRows.sort((left, right) => capturedDepth(left) - capturedDepth(right));

    const tagRows = this.queries.getTaskTagsByTaskIds([...deletedIds]);
    const tasks = this.hydrateTasks(deletedRows, tagRows);
    const relations = this.queries
      .listTaskRelations()
      .filter(
        (relation) => deletedIds.has(relation.taskId) || deletedIds.has(relation.relatedTaskId),
      )
      .map((relation) => ({ ...relation }));

    if (deletedIds.size > 0) {
      this.queries.deleteManyTaskTags([...deletedIds]);
      this.queries.deleteManyTasks(uniqueRootIds);
      this.queries.reconcileReminderOccurrences(new Date().toISOString());
    }
    return { tasks, relations };
  }

  async delete(id: string): Promise<TaskDeleteReceipt> {
    const receipt = this.runTaskMutation(() => this.deleteTaskRecords([id]));
    for (const task of receipt.tasks) {
      logger.debug("Task deleted", { id: task.id });
      this.eventBus?.emit("task:delete", task);
    }
    return receipt;
  }

  /**
   * Complete multiple tasks atomically, including recurrence and child cascades.
   * Duplicate IDs retain duplicate result positions but only the first pending
   * occurrence transitions state or emits events; committed retries are no-ops.
   */
  async completeMany(ids: string[]): Promise<TaskCompletionReceipt[]> {
    logger.debug("Completing batch", { count: ids.length });
    const events: CompletionEvent[] = [];
    const delta: TaskCompletionDelta = { changedTasks: [], createdOccurrences: [] };
    const results = this.runTaskMutation(() =>
      ids.map((id) => this.completeTaskRecord(id, {}, events, delta)),
    );

    this.emitCompletionEvents(events);
    return results.map((task) => ({ ...task, completionDelta: delta }));
  }

  /** Delete multiple tasks in one transaction and return exact undo ownership. */
  async deleteMany(ids: string[]): Promise<TaskDeleteReceipt> {
    logger.debug("Deleting batch", { count: ids.length });
    const receipt = this.runTaskMutation(() => this.deleteTaskRecords(ids));
    for (const task of receipt.tasks) this.eventBus?.emit("task:delete", task);
    return receipt;
  }

  /** Update multiple tasks with the same changes. */
  async updateMany(ids: string[], changes: UpdateTaskInput): Promise<TaskUpdateReceipt[]> {
    logger.debug("Updating batch", { count: ids.length, fields: Object.keys(changes) });
    const { tags: tagNames, ...fields } = changes;
    const now = new Date().toISOString();
    const normalizedFields = {
      ...fields,
      ...(typeof fields.remindAt === "string"
        ? { remindAt: normalizeReminderTimestamp(fields.remindAt) }
        : {}),
    };

    const { results, delta } = this.runTaskMutation(() => {
      const uniqueIds = [...new Set(ids)];
      const beforeRows = uniqueIds.flatMap((id) => this.queries.getTask(id));
      const beforeTasks = this.hydrateTasks(
        beforeRows,
        this.queries.getTaskTagsByTaskIds(uniqueIds),
      );
      const beforeById = new Map(beforeTasks.map((task) => [task.id, task]));

      if (Object.keys(normalizedFields).length > 0) {
        this.queries.updateManyTasks(uniqueIds, { ...normalizedFields, updatedAt: now });
      }

      if (tagNames !== undefined) {
        const resolvedTags = this.resolveTagsForMutation(tagNames);
        for (const taskId of uniqueIds) {
          if (!beforeById.has(taskId)) continue;
          this.queries.deleteTaskTags(taskId);
          for (const tag of resolvedTags) {
            this.queries.insertTaskTag(taskId, tag.id);
          }
        }
      }

      if ("remindAt" in normalizedFields || "status" in normalizedFields) {
        this.queries.reconcileReminderOccurrences(now);
      }
      const rows = ids.flatMap((taskId) => this.queries.getTask(taskId));
      const results = this.hydrateTasks(rows, this.queries.getTaskTagsByTaskIds(uniqueIds));
      const afterById = new Map(results.map((task) => [task.id, task]));
      const delta: TaskUpdateDelta = {
        changedTasks: uniqueIds.flatMap((taskId) => {
          const before = beforeById.get(taskId);
          const after = afterById.get(taskId);
          return before && after && !this.restoreSnapshotMatches(before, after)
            ? [{ id: taskId, before, after }]
            : [];
        }),
      };
      return { results, delta };
    });

    for (const updated of new Map(results.map((task) => [task.id, task])).values()) {
      this.eventBus?.emit("task:update", { task: updated, changes: normalizedFields });
    }
    return results.map((task) => ({ ...task, updateDelta: delta }));
  }

  /** Restore only rows still in the exact after-state owned by one update execution. */
  async undoUpdate(delta: TaskUpdateDelta): Promise<Task[]> {
    const entries = [...new Map(delta.changedTasks.map((entry) => [entry.id, entry])).values()];
    const changed: Task[] = [];
    const restored = this.runTaskMutation(() => {
      for (const entry of entries) {
        const rows = this.queries.getTask(entry.id);
        if (rows.length === 0) throw new NotFoundError("Task", entry.id);
        const current = this.hydrateTasks(rows, this.queries.getTaskTags(entry.id))[0]!;
        if (this.restoreSnapshotMatches(current, entry.before)) continue;
        if (!this.restoreSnapshotMatches(current, entry.after)) {
          throw new ConflictError(`Task changed after update and cannot be undone: ${entry.id}`);
        }
        const before = entry.before;
        this.queries.updateTask(entry.id, {
          title: before.title,
          description: before.description,
          status: before.status,
          priority: before.priority,
          dueDate: before.dueDate,
          dueTime: before.dueTime,
          completedAt: before.completedAt,
          projectId: before.projectId,
          recurrence: before.recurrence,
          recurrenceSourceId: before.recurrenceSourceId ?? null,
          parentId: before.parentId,
          remindAt: before.remindAt,
          estimatedMinutes: before.estimatedMinutes,
          actualMinutes: before.actualMinutes,
          deadline: before.deadline,
          isSomeday: before.isSomeday,
          sectionId: before.sectionId,
          dreadLevel: before.dreadLevel,
          sortOrder: before.sortOrder,
          createdAt: before.createdAt,
          updatedAt: before.updatedAt,
        });
        this.queries.deleteTaskTags(entry.id);
        for (const tag of this.resolveTagsForMutation(before.tags.map((item) => item.name))) {
          this.queries.insertTaskTag(entry.id, tag.id);
        }
        changed.push(
          this.hydrateTasks(this.queries.getTask(entry.id), this.queries.getTaskTags(entry.id))[0]!,
        );
      }
      this.queries.reconcileReminderOccurrences(new Date().toISOString());
      const ids = entries.map((entry) => entry.id);
      return this.hydrateTasks(
        ids.flatMap((id) => this.queries.getTask(id)),
        this.queries.getTaskTagsByTaskIds(ids),
      );
    });
    for (const task of changed) this.eventBus?.emit("task:update", { task, changes: {} });
    return restored;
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
