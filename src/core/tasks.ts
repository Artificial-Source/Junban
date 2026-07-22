import { z } from "zod";
import {
  RestoreTaskInput,
  TAG_NAME_MAX_LENGTH,
  TASK_TAG_MAX_COUNT,
  type CreateTaskInput,
  type UpdateTaskInput,
  type Task,
  type Tag,
} from "./types.js";
import type {
  IStorage,
  ReminderOccurrenceRow,
  TagRow,
  TaskActivityRow,
  TaskCommentRow,
  TaskRelationRow,
  TaskRow,
  TaskTagJoin,
} from "../storage/interface.js";
import { normalizeReminderTimestamp, reminderOccurrenceId } from "../storage/interface.js";
import type { TagService } from "./tags.js";
import type { TaskFilter } from "./filters.js";
import type { EventBus } from "./event-bus.js";
import { filterTasks } from "./filters.js";
import { sortByPriority } from "./priorities.js";
import { generateId, getNextOccurrenceId } from "../utils/ids.js";
import { ConflictError, NotFoundError, ValidationError } from "./errors.js";
import { getNextOccurrence, type RecurrenceCalendarBasis } from "./recurrence.js";
import { collectTaskHierarchyClosure } from "../utils/task-hierarchy.js";
import { createLogger } from "../utils/logger.js";

const logger = createLogger("tasks");

type CompletionEvent = { type: "create" | "complete"; task: Task };

interface ParsedRecurrenceDate {
  date: Date;
  representation: "floating" | "timestamp";
  calendarBasis: RecurrenceCalendarBasis;
}

type CompletionReceiptValidator = (
  receipt: TaskCompletionReceipt,
  eventualUndoResult: Task[],
) => void;
type BulkCompletionReceiptValidator = (
  receipts: TaskCompletionReceipt[],
  eventualUndoResult: Task[],
) => void;
type CompletionUndoResultValidator = (result: Task[]) => void;

export const TASK_CASCADE_RECEIPT_MAX_COUNT = 15_000;
/** Maximum supported task-tag join count in one full-vault delete delta. */
export const TASK_DELETE_TASK_TAG_MAX_COUNT = TASK_CASCADE_RECEIPT_MAX_COUNT * TASK_TAG_MAX_COUNT;
/**
 * Defensive non-join sidecar ceiling. The authoritative 32 MiB request/result
 * boundary is tighter for serialized rows, while this prevents unbounded direct
 * object graphs without rejecting any realistically byte-admissible receipt.
 */
export const TASK_DELETE_SIDECAR_MAX_COUNT = 500_000;
/** Shared defensive schema bound for exact completion/update reminder audit. */
export const TASK_REMINDER_RECEIPT_MAX_COUNT = 500_000;

function completionCascadeCapacityError(actual?: number): ValidationError & {
  committed: false;
  retryable: false;
} {
  return Object.assign(
    new ValidationError(
      `Completion may change at most ${TASK_CASCADE_RECEIPT_MAX_COUNT.toLocaleString("en-US")} tasks`,
      {
        maximum: TASK_CASCADE_RECEIPT_MAX_COUNT,
        ...(actual === undefined ? {} : { actual }),
      },
    ),
    { committed: false as const, retryable: false as const },
  );
}

function updateCapacityError(actual?: number): ValidationError & {
  committed: false;
  retryable: false;
} {
  return Object.assign(
    new ValidationError(
      `Update may change at most ${TASK_CASCADE_RECEIPT_MAX_COUNT.toLocaleString("en-US")} tasks`,
      {
        maximum: TASK_CASCADE_RECEIPT_MAX_COUNT,
        ...(actual === undefined ? {} : { actual }),
      },
    ),
    { committed: false as const, retryable: false as const },
  );
}

interface CompletionTraversalState {
  tasksById: Map<string, Task>;
  childrenByParent: Map<string, string[]>;
  generatedOccurrences: Array<{ id: string; sourceId: string; task: Task }>;
}

interface TaskOwnershipIndex {
  tasksById: Map<string, TaskRow>;
  childrenByParent: Map<string, string[]>;
  recurrenceOwnersBySourceId: Map<string, TaskRow>;
  tagsByTaskId: Map<string, TaskTagJoin[]>;
  commentsByTaskId: Map<string, TaskCommentRow[]>;
  activityByTaskId: Map<string, TaskActivityRow[]>;
  relationsByTaskId: Map<string, TaskRelationRow[]>;
  remindersByTaskId: Map<string, ReminderOccurrenceRow[]>;
}

type CompletionTraversalFrame =
  | { phase: "enter"; id: string }
  | {
      phase: "exit";
      existing: Task;
      completed: Task;
      before: TaskCompletionState;
    };

export interface TaskCreationRetryIdentity {
  identity: string;
  fingerprint: string;
}

export interface TaskTagSnapshot {
  taskId: string;
  tagId: string;
}

/** Exact task-owned state used to prove ownership before removing a generated occurrence. */
export interface TaskCompletionReminderDelta {
  before: ReminderOccurrenceRow | null;
  after: ReminderOccurrenceRow | null;
}

export interface TaskOwnedSnapshot {
  task: TaskRow;
  tags: TagRow[];
  taskTags: TaskTagSnapshot[];
  comments: TaskCommentRow[];
  activity: TaskActivityRow[];
  relations: TaskRelationRow[];
  /** Exact reminder audit transitions at the deterministic generated task ID. */
  reminderOccurrences: TaskCompletionReminderDelta[];
}

export interface UndoCompletionOccurrence {
  id: string;
  sourceId: string;
  snapshot: TaskOwnedSnapshot;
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
  /** Exact source/descendant reminder rows before and after reconciliation. */
  reminderOccurrences: TaskCompletionReminderDelta[];
}

/** Task-compatible committed value with exact ownership for completion undo. */
export interface TaskCompletionReceipt extends Task {
  completionDelta: TaskCompletionDelta;
}

export interface TaskDeleteReminderDelta {
  before: ReminderOccurrenceRow;
  after: ReminderOccurrenceRow;
}

export interface TaskDeleteDelta {
  /** Stable parent-before-child order for exact tree restoration. */
  taskRows: TaskRow[];
  /** Exact metadata for referenced tags; tags themselves are not delete-owned. */
  tags: TagRow[];
  taskTags: TaskTagSnapshot[];
  comments: TaskCommentRow[];
  activity: TaskActivityRow[];
  relations: TaskRelationRow[];
  reminderOccurrences: TaskDeleteReminderDelta[];
}

export interface TaskDeleteReceipt {
  tasks: Task[];
  deleteDelta: TaskDeleteDelta;
}

const DeleteDeltaNonEmptyId = z.string().min(1);
const DeleteTaskRowSnapshotInput = RestoreTaskInput.omit({ tags: true }).extend({
  recurrenceSourceId: z.string().nullable(),
  creationIdentity: z.string().nullable().optional(),
  creationFingerprint: z.string().nullable().optional(),
});
const DeleteTagRowSnapshotInput = z.object({
  id: DeleteDeltaNonEmptyId,
  // Exact receipts must preserve tags persisted before current input limits.
  name: z.string(),
  color: z.string(),
});
const DeleteTaskTagSnapshotInput = z.object({
  taskId: DeleteDeltaNonEmptyId,
  tagId: DeleteDeltaNonEmptyId,
});
const DeleteTaskCommentSnapshotInput = z.object({
  id: DeleteDeltaNonEmptyId,
  taskId: DeleteDeltaNonEmptyId,
  content: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
const DeleteTaskActivitySnapshotInput = z.object({
  id: DeleteDeltaNonEmptyId,
  taskId: DeleteDeltaNonEmptyId,
  action: z.string(),
  field: z.string().nullable(),
  oldValue: z.string().nullable(),
  newValue: z.string().nullable(),
  createdAt: z.string(),
});
const DeleteTaskRelationSnapshotInput = z.object({
  taskId: DeleteDeltaNonEmptyId,
  relatedTaskId: DeleteDeltaNonEmptyId,
  type: z.literal("blocks"),
});
const DeleteReminderOccurrenceSnapshotInput = z.object({
  id: DeleteDeltaNonEmptyId,
  taskId: DeleteDeltaNonEmptyId,
  scheduledAt: z.string().datetime(),
  status: z.enum(["pending", "claimed", "delivered", "cancelled"]),
  claimOwner: z.string().nullable(),
  claimExpiresAt: z.string().datetime().nullable(),
  attempts: z.number().int().nonnegative(),
  nextAttemptAt: z.string().datetime(),
  deliveredAt: z.string().datetime().nullable(),
  deliveredChannel: z.string().nullable(),
  lastError: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
const DeleteReminderDeltaInput = z.object({
  before: DeleteReminderOccurrenceSnapshotInput,
  after: DeleteReminderOccurrenceSnapshotInput,
});
const TaskDeleteDeltaInput = z.object({
  taskRows: z.array(DeleteTaskRowSnapshotInput).max(TASK_CASCADE_RECEIPT_MAX_COUNT),
  tags: z.array(DeleteTagRowSnapshotInput).max(TASK_DELETE_SIDECAR_MAX_COUNT),
  taskTags: z.array(DeleteTaskTagSnapshotInput).max(TASK_DELETE_TASK_TAG_MAX_COUNT),
  comments: z.array(DeleteTaskCommentSnapshotInput).max(TASK_DELETE_SIDECAR_MAX_COUNT),
  activity: z.array(DeleteTaskActivitySnapshotInput).max(TASK_DELETE_SIDECAR_MAX_COUNT),
  relations: z.array(DeleteTaskRelationSnapshotInput).max(TASK_DELETE_SIDECAR_MAX_COUNT),
  reminderOccurrences: z.array(DeleteReminderDeltaInput).max(TASK_DELETE_SIDECAR_MAX_COUNT),
});

const DELETE_DELTA_CARDINALITY_LIMITS = {
  taskRows: TASK_CASCADE_RECEIPT_MAX_COUNT,
  tags: TASK_DELETE_SIDECAR_MAX_COUNT,
  taskTags: TASK_DELETE_TASK_TAG_MAX_COUNT,
  comments: TASK_DELETE_SIDECAR_MAX_COUNT,
  activity: TASK_DELETE_SIDECAR_MAX_COUNT,
  relations: TASK_DELETE_SIDECAR_MAX_COUNT,
  reminderOccurrences: TASK_DELETE_SIDECAR_MAX_COUNT,
} as const;

function deleteDeltaValidationError(details: unknown): ValidationError & {
  committed: false;
  retryable: false;
} {
  return Object.assign(new ValidationError("Delete delta validation failed", details), {
    committed: false as const,
    retryable: false as const,
  });
}

/**
 * Canonical delete-delta parser for produced candidates and undo input. Array
 * lengths are checked before element parsing so a rejected direct object graph
 * cannot amplify validation work.
 */
export function validateTaskDeleteDelta(value: unknown): TaskDeleteDelta {
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const [field, maximum] of Object.entries(DELETE_DELTA_CARDINALITY_LIMITS)) {
      const candidate = record[field];
      if (Array.isArray(candidate) && candidate.length > maximum) {
        throw deleteDeltaValidationError({
          formErrors: [],
          fieldErrors: {
            [field]: [`Array must contain at most ${maximum} element(s)`],
          },
        });
      }
    }
  }

  const parsed = TaskDeleteDeltaInput.safeParse(value);
  if (!parsed.success) throw deleteDeltaValidationError(parsed.error.flatten());
  return parsed.data as TaskDeleteDelta;
}

export interface TaskUpdateDeltaEntry {
  id: string;
  before: Task;
  after: Task;
}

export interface TaskUpdateDelta {
  changedTasks: TaskUpdateDeltaEntry[];
  /** Exact reminder rows for every changed task before and after reconciliation. */
  reminderOccurrences: TaskCompletionReminderDelta[];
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
    if (tagNames.length > TASK_TAG_MAX_COUNT) {
      throw new ValidationError(`A task may have at most ${TASK_TAG_MAX_COUNT} tags`);
    }
    for (const tagName of tagNames) {
      const normalizedLength = tagName.trim().length;
      if (normalizedLength === 0 || normalizedLength > TAG_NAME_MAX_LENGTH) {
        throw new ValidationError(`Tag names must contain 1 to ${TAG_NAME_MAX_LENGTH} characters`);
      }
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

  private exactRecordMatches(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) return true;
    if (left === null || right === null || typeof left !== "object" || typeof right !== "object") {
      return false;
    }
    if (Array.isArray(left) || Array.isArray(right)) {
      return (
        Array.isArray(left) &&
        Array.isArray(right) &&
        left.length === right.length &&
        left.every((value, index) => this.exactRecordMatches(value, right[index]))
      );
    }
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const leftKeys = Object.keys(leftRecord).sort();
    const rightKeys = Object.keys(rightRecord).sort();
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every(
        (key, index) =>
          key === rightKeys[index] && this.exactRecordMatches(leftRecord[key], rightRecord[key]),
      )
    );
  }

  private taskRowSnapshot(row: TaskRow): TaskRow {
    return {
      ...row,
      creationIdentity: row.creationIdentity ?? null,
      creationFingerprint: row.creationFingerprint ?? null,
    };
  }

  private groupByTaskId<T extends { taskId: string }>(records: readonly T[]): Map<string, T[]> {
    const grouped = new Map<string, T[]>();
    for (const record of records) {
      const group = grouped.get(record.taskId);
      if (group) group.push(record);
      else grouped.set(record.taskId, [record]);
    }
    return grouped;
  }

  private reminderTransitionChanged(transition: TaskCompletionReminderDelta): boolean {
    return !this.exactRecordMatches(transition.before, transition.after);
  }

  private captureReminderTransitions(
    beforeRows: readonly ReminderOccurrenceRow[],
    afterRows: readonly ReminderOccurrenceRow[],
  ): TaskCompletionReminderDelta[] {
    const beforeById = new Map(beforeRows.map((row) => [row.id, row]));
    const afterById = new Map(afterRows.map((row) => [row.id, row]));
    return [...new Set([...beforeById.keys(), ...afterById.keys()])]
      .sort((left, right) => left.localeCompare(right))
      .map((id) => ({
        before: beforeById.has(id) ? { ...beforeById.get(id)! } : null,
        after: afterById.has(id) ? { ...afterById.get(id)! } : null,
      }));
  }

  /**
   * Generated occurrences are transaction-owned task rows. Their reminder
   * snapshots retain exact before/after audit transitions because a deterministic
   * task ID may already have cancelled, delivered, or retry history.
   */
  private captureGeneratedOccurrenceSnapshots(
    occurrences: CompletionTraversalState["generatedOccurrences"],
    reminderTransitions: readonly TaskCompletionReminderDelta[],
  ): UndoCompletionOccurrence[] {
    if (occurrences.length === 0) return [];
    const remindersByTaskId = new Map<string, TaskCompletionReminderDelta[]>();
    for (const transition of reminderTransitions) {
      const taskId = transition.after?.taskId ?? transition.before?.taskId;
      if (!taskId) continue;
      const reminders = remindersByTaskId.get(taskId);
      if (reminders) reminders.push(transition);
      else remindersByTaskId.set(taskId, [transition]);
    }
    return occurrences.map(({ id, sourceId, task }) => {
      const { tags, ...publicRow } = task;
      const taskRow: TaskRow = {
        ...publicRow,
        recurrenceSourceId: sourceId,
        creationIdentity: null,
        creationFingerprint: null,
      };
      return {
        id,
        sourceId,
        snapshot: {
          task: this.taskRowSnapshot(taskRow),
          tags: tags.map((tag) => ({ ...tag })),
          taskTags: tags.map((tag) => ({ taskId: id, tagId: tag.id })),
          comments: [],
          activity: [],
          relations: [],
          reminderOccurrences: (remindersByTaskId.get(id) ?? []).map((transition) => ({
            before: transition.before ? { ...transition.before } : null,
            after: transition.after ? { ...transition.after } : null,
          })),
        },
      };
    });
  }

  private reminderStateAfterTaskDelete(
    occurrence: ReminderOccurrenceRow,
    deletedAt: string,
  ): ReminderOccurrenceRow {
    if (occurrence.status === "delivered" || occurrence.status === "cancelled") {
      return { ...occurrence };
    }
    return {
      ...occurrence,
      status: "cancelled",
      claimOwner: null,
      claimExpiresAt: null,
      deliveredAt: null,
      deliveredChannel: null,
      updatedAt: deletedAt,
    };
  }

  private captureDeleteReceipt(rows: TaskRow[], deletedAt: string): TaskDeleteReceipt {
    const taskRows = rows.map((row) => this.taskRowSnapshot(row));
    const ids = taskRows.map((row) => row.id);
    const joins = this.queries.getTaskTagsByTaskIds(ids);
    const commentsByTaskId = this.groupByTaskId(this.queries.listTaskCommentsByTaskIds(ids));
    const activityByTaskId = this.groupByTaskId(this.queries.listTaskActivityByTaskIds(ids));
    const tags = [...new Map(joins.map((join) => [join.tags.id, { ...join.tags }])).values()];
    return {
      tasks: this.hydrateTasks(taskRows, joins),
      deleteDelta: {
        taskRows,
        tags,
        taskTags: joins.map((join) => ({ ...join.task_tags })),
        comments: taskRows.flatMap((row) =>
          (commentsByTaskId.get(row.id) ?? []).map((comment) => ({ ...comment })),
        ),
        activity: taskRows.flatMap((row) =>
          (activityByTaskId.get(row.id) ?? []).map((activity) => ({ ...activity })),
        ),
        relations: this.queries.getTaskRelationsByTaskIds(ids).map((relation) => ({ ...relation })),
        reminderOccurrences: this.queries
          .listReminderOccurrencesByTaskIds(ids)
          .map((occurrence) => ({
            before: { ...occurrence },
            after: this.reminderStateAfterTaskDelete(occurrence, deletedAt),
          })),
      },
    };
  }

  private sortedRecords<T>(records: readonly T[], key: (record: T) => string): T[] {
    return [...records].sort((left, right) => key(left).localeCompare(key(right)));
  }

  private createTaskOwnershipIndex(
    taskIds: readonly string[],
    taskRows = this.queries.listTasks(),
    reminderTaskIds: readonly string[] = taskIds,
  ): TaskOwnershipIndex {
    const ids = [...new Set(taskIds)];
    const idSet = new Set(ids);
    const tasksById = new Map(taskRows.map((row) => [row.id, row]));
    const childrenByParent = new Map<string, string[]>();
    const recurrenceOwnersBySourceId = new Map<string, TaskRow>();
    for (const row of taskRows) {
      if (row.parentId) {
        const children = childrenByParent.get(row.parentId);
        if (children) children.push(row.id);
        else childrenByParent.set(row.parentId, [row.id]);
      }
      if (row.recurrenceSourceId) recurrenceOwnersBySourceId.set(row.recurrenceSourceId, row);
    }

    const tagsByTaskId = new Map<string, TaskTagJoin[]>();
    for (const join of this.queries.getTaskTagsByTaskIds(ids)) {
      const taskId = join.task_tags.taskId;
      const joins = tagsByTaskId.get(taskId);
      if (joins) joins.push(join);
      else tagsByTaskId.set(taskId, [join]);
    }
    const commentsByTaskId = this.groupByTaskId(this.queries.listTaskCommentsByTaskIds(ids));
    const activityByTaskId = this.groupByTaskId(this.queries.listTaskActivityByTaskIds(ids));
    const relationsByTaskId = new Map<string, TaskRelationRow[]>();
    for (const relation of this.queries.getTaskRelationsByTaskIds(ids)) {
      for (const taskId of new Set([relation.taskId, relation.relatedTaskId])) {
        if (!idSet.has(taskId)) continue;
        const relations = relationsByTaskId.get(taskId);
        if (relations) relations.push(relation);
        else relationsByTaskId.set(taskId, [relation]);
      }
    }
    const remindersByTaskId = this.groupByTaskId(
      this.queries.listReminderOccurrencesByTaskIds([...new Set(reminderTaskIds)]),
    );
    return {
      tasksById,
      childrenByParent,
      recurrenceOwnersBySourceId,
      tagsByTaskId,
      commentsByTaskId,
      activityByTaskId,
      relationsByTaskId,
      remindersByTaskId,
    };
  }

  private assertOwnedSnapshotAbsent(
    snapshot: TaskOwnedSnapshot,
    ownership: TaskOwnershipIndex,
  ): void {
    const taskId = snapshot.task.id;
    const hasDependentState =
      (ownership.childrenByParent.get(taskId)?.length ?? 0) > 0 ||
      (ownership.tagsByTaskId.get(taskId)?.length ?? 0) > 0 ||
      (ownership.commentsByTaskId.get(taskId)?.length ?? 0) > 0 ||
      (ownership.activityByTaskId.get(taskId)?.length ?? 0) > 0 ||
      (ownership.relationsByTaskId.get(taskId)?.length ?? 0) > 0;
    if (hasDependentState) {
      throw new ConflictError(
        `Generated occurrence dependencies remain after task removal: ${taskId}`,
      );
    }
  }

  private assertReminderTransitionsCurrent(
    taskId: string,
    transitions: readonly TaskCompletionReminderDelta[],
    currentRows: readonly ReminderOccurrenceRow[],
    rejectUnexpected: boolean,
    requireAfter: boolean,
  ): void {
    const transitionsById = new Map<string, TaskCompletionReminderDelta>();
    for (const transition of transitions) {
      const before = transition.before;
      const after = transition.after;
      if (!before && !after) {
        throw new ConflictError(`Completion reminder transition is empty: ${taskId}`);
      }
      const id = after?.id ?? before!.id;
      if (transitionsById.has(id)) {
        throw new ConflictError(`Completion reminder transition is duplicated: ${id}`);
      }
      for (const row of [before, after]) {
        if (!row) continue;
        if (
          row.id !== id ||
          row.taskId !== taskId ||
          row.id !== reminderOccurrenceId(row.taskId, row.scheduledAt)
        ) {
          throw new ConflictError(`Completion reminder transition is invalid: ${id}`);
        }
      }
      transitionsById.set(id, transition);
    }

    const currentById = new Map(currentRows.map((row) => [row.id, row]));
    for (const current of currentRows) {
      const transition = transitionsById.get(current.id);
      if (!transition) {
        if (rejectUnexpected) {
          throw new ConflictError(`Generated occurrence reminder state diverged: ${taskId}`);
        }
        continue;
      }
      const matchesAfter = this.exactRecordMatches(current, transition.after);
      if (
        (requireAfter && !matchesAfter) ||
        (!requireAfter && !matchesAfter && !this.exactRecordMatches(current, transition.before))
      ) {
        throw new ConflictError(`Completion reminder occurrence diverged: ${current.id}`);
      }
    }
    for (const [id, transition] of transitionsById) {
      const current = currentById.get(id);
      if (
        current === undefined &&
        ((requireAfter && transition.after !== null) ||
          (!requireAfter && transition.before !== null && transition.after !== null))
      ) {
        throw new ConflictError(`Completion reminder occurrence disappeared: ${id}`);
      }
    }
  }

  private restoreReminderTransitions(transitions: readonly TaskCompletionReminderDelta[]): void {
    for (const transition of transitions) {
      const before = transition.before;
      const after = transition.after;
      const id = after?.id ?? before?.id;
      if (!id) throw new ConflictError("Completion reminder transition is empty");
      const current = this.queries.getReminderOccurrence(id);
      if (before === null) {
        if (current) this.queries.deleteReminderOccurrence(id);
        continue;
      }
      if (this.exactRecordMatches(current, before)) continue;
      if (current) this.queries.deleteReminderOccurrence(id);
      this.queries.insertReminderOccurrence({ ...before });
    }
  }

  private assertOwnedSnapshotCurrent(
    snapshot: TaskOwnedSnapshot,
    ownership: TaskOwnershipIndex,
  ): void {
    const currentRow = ownership.tasksById.get(snapshot.task.id);
    if (!currentRow || !this.exactRecordMatches(this.taskRowSnapshot(currentRow), snapshot.task)) {
      throw new ConflictError(
        `Generated occurrence changed after completion and cannot be removed: ${snapshot.task.id}`,
      );
    }
    if ((ownership.childrenByParent.get(snapshot.task.id)?.length ?? 0) > 0) {
      throw new ConflictError(
        `Generated occurrence has task dependents and cannot be removed: ${snapshot.task.id}`,
      );
    }
    const currentJoins = ownership.tagsByTaskId.get(snapshot.task.id) ?? [];
    const currentTags = currentJoins.map((join) => join.tags);
    const currentTaskTags = currentJoins.map((join) => join.task_tags);
    const relationKey = (relation: TaskRelationRow): string =>
      `${relation.taskId}\u0000${relation.relatedTaskId}\u0000${relation.type}`;
    const matches = <T>(current: T[], expected: T[], key: (record: T) => string): boolean =>
      this.exactRecordMatches(this.sortedRecords(current, key), this.sortedRecords(expected, key));
    if (
      !matches(currentTags, snapshot.tags, (tag) => tag.id) ||
      !matches(currentTaskTags, snapshot.taskTags, (join) => `${join.taskId}\u0000${join.tagId}`) ||
      !this.exactRecordMatches(
        ownership.commentsByTaskId.get(snapshot.task.id) ?? [],
        snapshot.comments,
      ) ||
      !this.exactRecordMatches(
        ownership.activityByTaskId.get(snapshot.task.id) ?? [],
        snapshot.activity,
      ) ||
      !matches(
        ownership.relationsByTaskId.get(snapshot.task.id) ?? [],
        snapshot.relations,
        relationKey,
      )
    ) {
      throw new ConflictError(
        `Generated occurrence dependencies changed after completion: ${snapshot.task.id}`,
      );
    }
    this.assertReminderTransitionsCurrent(
      snapshot.task.id,
      snapshot.reminderOccurrences,
      ownership.remindersByTaskId.get(snapshot.task.id) ?? [],
      true,
      true,
    );
  }

  /** Insert one task inside the caller's transaction without exposing events early. */
  private createTaskRecord(
    input: CreateTaskInput,
    recurrenceSourceId: string | null = null,
    id = generateId(),
    creationRetry?: TaskCreationRetryIdentity,
    reconcileReminders = true,
    persistedTags?: readonly Tag[],
  ): Task {
    const now = new Date().toISOString();
    // Recurrence clones existing persisted identities. Routing those tags back
    // through new-input normalization would reject or rename legacy labels.
    const tags = persistedTags
      ? persistedTags.map((tag) => ({ ...tag }))
      : this.resolveTagsForMutation(input.tags);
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
    if (row.remindAt && reconcileReminders) this.queries.reconcileReminderOccurrences(now);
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

  async update(
    id: string,
    input: UpdateTaskInput,
    validateReceipt?: (receipt: TaskUpdateReceipt) => void,
  ): Promise<TaskUpdateReceipt> {
    const now = new Date().toISOString();
    const { tags: tagNames, ...fields } = input;
    const normalizedFields = {
      ...fields,
      ...(typeof fields.remindAt === "string"
        ? { remindAt: normalizeReminderTimestamp(fields.remindAt) }
        : {}),
    };

    const { before, updated, receipt, changed } = this.runTaskMutation(() => {
      const rows = this.queries.getTask(id);
      if (rows.length === 0) throw new NotFoundError("Task", id);
      const before = this.hydrateTasks(rows, this.queries.getTaskTags(id))[0]!;
      const reminderRowsBefore = this.queries.listReminderOccurrencesByTaskIds([id]);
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
      const reminderRowsAfter = this.queries.listReminderOccurrencesByTaskIds([id]);
      const reminderTransitions = this.captureReminderTransitions(
        reminderRowsBefore,
        reminderRowsAfter,
      );
      const changed =
        !this.restoreSnapshotMatches(before, updated) ||
        reminderTransitions.some((transition) => this.reminderTransitionChanged(transition));
      const receipt: TaskUpdateReceipt = {
        ...updated,
        updateDelta: {
          changedTasks: changed ? [{ id, before, after: updated }] : [],
          reminderOccurrences: changed ? reminderTransitions : [],
        },
      };
      validateReceipt?.(receipt);
      return { before, updated, receipt, changed };
    });
    if (changed) {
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
    }

    return receipt;
  }

  async complete(
    id: string,
    options: { createNextOccurrence?: boolean } = {},
    validateReceipt?: CompletionReceiptValidator,
  ): Promise<TaskCompletionReceipt> {
    const events: CompletionEvent[] = [];
    const delta: TaskCompletionDelta = {
      changedTasks: [],
      createdOccurrences: [],
      reminderOccurrences: [],
    };
    const receipt = this.runTaskMutation(() => {
      const [completed] = this.completeTaskRecords([id], options, events, delta);
      const candidate = { ...completed, completionDelta: delta };
      validateReceipt?.(candidate, this.previewUndoCompletionResult(delta));
      return candidate;
    });

    this.emitCompletionEvents(events);
    return receipt;
  }

  private emitCompletionEvents(events: CompletionEvent[]): void {
    // Storage transactions are the visibility boundary: listeners never observe
    // a completion or generated occurrence that was subsequently rolled back.
    for (const event of events) {
      this.eventBus?.emit(event.type === "create" ? "task:create" : "task:complete", event.task);
    }
  }

  private parseRecurrenceDate(value: string | null): ParsedRecurrenceDate | null {
    if (!value) return null;
    const floating = /^\d{4}-\d{2}-\d{2}$/.test(value);
    if (!floating && !value.includes("T")) return null;
    const date = new Date(floating ? `${value}T00:00:00.000Z` : value);
    if (Number.isNaN(date.getTime())) return null;
    if (floating && date.toISOString().slice(0, 10) !== value) return null;
    return {
      date,
      representation: floating ? "floating" : "timestamp",
      calendarBasis: floating ? "utc" : "local",
    };
  }

  private recurrenceDayOfMonth(value: ParsedRecurrenceDate): number {
    return value.calendarBasis === "utc" ? value.date.getUTCDate() : value.date.getDate();
  }

  /**
   * Recover the active monthly anchor from a bounded, intact generated-occurrence
   * lineage. Any unverifiable lineage uses the current occurrence's own day.
   */
  private resolveMonthlyAnchorDay(
    current: Task,
    tasksById: ReadonlyMap<string, Task>,
  ): number | undefined {
    const currentDate = this.parseRecurrenceDate(current.dueDate);
    if (!currentDate) return undefined;
    const fallbackDay = this.recurrenceDayOfMonth(currentDate);
    const lineage = [current];
    const visited = new Set([current.id]);
    let cursor = current;
    let links = 0;

    while (cursor.recurrenceSourceId) {
      links += 1;
      if (links > TASK_CASCADE_RECEIPT_MAX_COUNT) return fallbackDay;
      const sourceId = cursor.recurrenceSourceId;
      if (visited.has(sourceId)) return fallbackDay;
      const source = tasksById.get(sourceId);
      if (!source) return fallbackDay;
      visited.add(sourceId);
      lineage.push(source);
      cursor = source;
    }

    lineage.reverse();
    const earliestDate = this.parseRecurrenceDate(lineage[0]!.dueDate);
    if (!earliestDate) return fallbackDay;
    let anchorDay = this.recurrenceDayOfMonth(earliestDate);
    let previous = lineage[0]!;
    let previousDate = earliestDate;

    for (let index = 1; index < lineage.length; index += 1) {
      const occurrence = lineage[index]!;
      const occurrenceDate = this.parseRecurrenceDate(occurrence.dueDate);
      if (!occurrenceDate) return fallbackDay;
      const expected = getNextOccurrence(
        previous.recurrence ?? "",
        previousDate.date,
        anchorDay,
        previousDate.calendarBasis,
      );
      if (
        previous.recurrence !== occurrence.recurrence ||
        previousDate.representation !== occurrenceDate.representation ||
        !expected ||
        expected.getTime() !== occurrenceDate.date.getTime()
      ) {
        anchorDay = this.recurrenceDayOfMonth(occurrenceDate);
      }
      previous = occurrence;
      previousDate = occurrenceDate;
    }

    return anchorDay;
  }

  private createCompletionTraversalState(): CompletionTraversalState {
    const rows = this.queries.listTasks();
    const tasks = this.hydrateTasks(
      rows,
      rows.length > 0 ? this.queries.getTaskTagsByTaskIds(rows.map((row) => row.id)) : [],
    );
    const tasksById = new Map(tasks.map((task) => [task.id, task]));
    const childrenByParent = new Map<string, string[]>();
    for (const task of tasks) {
      if (!task.parentId) continue;
      const children = childrenByParent.get(task.parentId);
      if (children) children.push(task.id);
      else childrenByParent.set(task.parentId, [task.id]);
    }
    return { tasksById, childrenByParent, generatedOccurrences: [] };
  }

  /** Fail before the first task write when a requested closure cannot fit exact undo. */
  private assertCompletionTraversalCapacity(
    ids: readonly string[],
    traversal: CompletionTraversalState,
  ): void {
    const statuses = new Map(
      [...traversal.tasksById].map(([id, task]) => [id, task.status] as const),
    );
    let changedTasks = 0;
    for (const rootId of ids) {
      if (!traversal.tasksById.has(rootId)) throw new NotFoundError("Task", rootId);
      if (statuses.get(rootId) === "completed") continue;
      const stack = [rootId];
      while (stack.length > 0) {
        const id = stack.pop()!;
        if (statuses.get(id) === "completed") continue;
        statuses.set(id, "completed");
        changedTasks += 1;
        if (changedTasks > TASK_CASCADE_RECEIPT_MAX_COUNT) {
          throw completionCascadeCapacityError(changedTasks);
        }
        const children = traversal.childrenByParent.get(id) ?? [];
        for (let index = children.length - 1; index >= 0; index -= 1) {
          const childId = children[index]!;
          if (statuses.get(childId) === "pending") stack.push(childId);
        }
      }
    }
  }

  /**
   * Complete one requested root with deterministic iterative enter/exit frames.
   * Enter updates parent state before descendants; exit preserves historical
   * child-before-parent deltas, recurrence creation, and completion events.
   */
  private completeTaskRecordIterative(
    id: string,
    options: { createNextOccurrence?: boolean },
    events: CompletionEvent[],
    delta: TaskCompletionDelta,
    traversal: CompletionTraversalState,
  ): Task {
    const requested = traversal.tasksById.get(id);
    if (!requested) throw new NotFoundError("Task", id);

    // A completed task is the idempotency state. Retried/concurrent requests
    // return the committed result without creating or emitting anything again.
    if (requested.status === "completed") return requested;

    const stack: CompletionTraversalFrame[] = [{ phase: "enter", id }];
    while (stack.length > 0) {
      const frame = stack.pop()!;
      if (frame.phase === "enter") {
        const existing = traversal.tasksById.get(frame.id);
        if (!existing) throw new NotFoundError("Task", frame.id);
        if (existing.status === "completed") continue;

        const before: TaskCompletionState = {
          status: existing.status,
          completedAt: existing.completedAt,
          updatedAt: existing.updatedAt,
        };
        const now = new Date().toISOString();
        const completed: Task = {
          ...existing,
          status: "completed",
          completedAt: now,
          updatedAt: now,
        };
        this.queries.updateTask(existing.id, {
          status: completed.status,
          completedAt: completed.completedAt,
          updatedAt: completed.updatedAt,
        });
        traversal.tasksById.set(existing.id, completed);
        stack.push({ phase: "exit", existing, completed, before });

        const children = traversal.childrenByParent.get(existing.id) ?? [];
        for (let index = children.length - 1; index >= 0; index -= 1) {
          const child = traversal.tasksById.get(children[index]!);
          if (child?.status === "pending") stack.push({ phase: "enter", id: child.id });
        }
        continue;
      }

      const { existing, completed, before } = frame;
      if (existing.recurrence && options.createNextOccurrence !== false) {
        const priorOccurrence = this.queries.getTaskByRecurrenceSourceId(existing.id)[0];
        if (!priorOccurrence) {
          const recurrenceDate = this.parseRecurrenceDate(existing.dueDate);
          const fromDate = existing.dueDate ? recurrenceDate?.date : new Date();
          const monthlyAnchorDay =
            existing.recurrence === "monthly"
              ? this.resolveMonthlyAnchorDay(existing, traversal.tasksById)
              : undefined;
          const nextDate = fromDate
            ? getNextOccurrence(
                existing.recurrence,
                fromDate,
                monthlyAnchorDay,
                recurrenceDate?.calendarBasis,
              )
            : null;
          if (nextDate) {
            logger.debug("Creating next recurrence", {
              originalId: existing.id,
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
                dueDate:
                  recurrenceDate?.representation === "floating"
                    ? nextDate.toISOString().slice(0, 10)
                    : nextDate.toISOString(),
                dueTime: existing.dueTime,
                projectId: existing.projectId,
                recurrence: existing.recurrence,
                remindAt: nextRemindAt,
                sectionId: existing.sectionId,
                estimatedMinutes: existing.estimatedMinutes,
                deadline: nextDeadline,
                isSomeday: existing.isSomeday,
                tags: [],
              },
              existing.id,
              getNextOccurrenceId(existing.id),
              undefined,
              false,
              existing.tags,
            );
            traversal.tasksById.set(next.id, next);
            traversal.generatedOccurrences.push({
              id: next.id,
              sourceId: existing.id,
              task: next,
            });
            events.push({ type: "create", task: next });
          }
        }
      }

      logger.debug("Task completed", { id: completed.id });
      events.push({ type: "complete", task: completed });
      if (delta.changedTasks.length >= TASK_CASCADE_RECEIPT_MAX_COUNT) {
        throw completionCascadeCapacityError(delta.changedTasks.length + 1);
      }
      delta.changedTasks.push({
        id: existing.id,
        before,
        after: {
          status: completed.status,
          completedAt: completed.completedAt,
          updatedAt: completed.updatedAt,
        },
      });
    }

    return traversal.tasksById.get(id)!;
  }

  private completeTaskRecords(
    ids: string[],
    options: { createNextOccurrence?: boolean },
    events: CompletionEvent[],
    delta: TaskCompletionDelta,
  ): Task[] {
    const traversal = this.createCompletionTraversalState();
    this.assertCompletionTraversalCapacity(ids, traversal);
    const results = ids.map((id) =>
      this.completeTaskRecordIterative(id, options, events, delta, traversal),
    );

    const changedTaskIds = new Set(delta.changedTasks.map((entry) => entry.id));
    const generatedTaskIds = new Set(
      traversal.generatedOccurrences.map((occurrence) => occurrence.id),
    );
    const reminderTaskIds = [...changedTaskIds, ...generatedTaskIds];
    const reminderRowsBefore =
      reminderTaskIds.length > 0
        ? this.queries.listReminderOccurrencesByTaskIds(reminderTaskIds)
        : [];
    if (reminderTaskIds.length > 0) {
      this.queries.reconcileReminderOccurrences(new Date().toISOString());
    }
    const reminderRowsAfter =
      reminderTaskIds.length > 0
        ? this.queries.listReminderOccurrencesByTaskIds(reminderTaskIds)
        : [];
    const reminderTransitions = this.captureReminderTransitions(
      reminderRowsBefore,
      reminderRowsAfter,
    );
    // Undo reconciliation can reactivate a cancelled row whose task intent is
    // restored. Retain every source/descendant row, including unchanged
    // cancelled and delivered audit, so undo can validate and restore it exactly.
    delta.reminderOccurrences = reminderTransitions.filter((transition) => {
      const taskId = transition.after?.taskId ?? transition.before?.taskId;
      return taskId !== undefined && changedTaskIds.has(taskId);
    });
    delta.createdOccurrences.push(
      ...this.captureGeneratedOccurrenceSnapshots(
        traversal.generatedOccurrences,
        reminderTransitions.filter((transition) => {
          const taskId = transition.after?.taskId ?? transition.before?.taskId;
          return taskId !== undefined && generatedTaskIds.has(taskId);
        }),
      ),
    );

    return results;
  }

  /** Exact non-mutating result that the matching completion undo will return. */
  private previewUndoCompletionResult(delta: TaskCompletionDelta): Task[] {
    const changedTasks = [
      ...new Map(delta.changedTasks.map((entry) => [entry.id, entry])).values(),
    ];
    const ids = changedTasks.map((entry) => entry.id);
    const current = this.hydrateTasks(
      ids.flatMap((id) => this.queries.getTask(id)),
      ids.length > 0 ? this.queries.getTaskTagsByTaskIds(ids) : [],
    );
    const currentById = new Map(current.map((task) => [task.id, task]));
    return changedTasks.map((entry) => {
      const task = currentById.get(entry.id);
      if (!task) throw new NotFoundError("Task", entry.id);
      return { ...task, ...entry.before };
    });
  }

  /**
   * Atomically undo one completion execution. Only tasks captured as pending
   * before that execution are restored, and only its deterministic recurrence
   * occurrences are removed.
   */
  async undoCompletion(
    delta: TaskCompletionDelta,
    validateResult?: CompletionUndoResultValidator,
  ): Promise<Task[]> {
    if (
      !Array.isArray(delta.changedTasks) ||
      !Array.isArray(delta.createdOccurrences) ||
      !Array.isArray(delta.reminderOccurrences) ||
      delta.createdOccurrences.some(
        (occurrence) => !Array.isArray(occurrence.snapshot.reminderOccurrences),
      )
    ) {
      throw new ConflictError("Completion undo requires exact reminder transitions");
    }
    if (
      delta.changedTasks.length > TASK_CASCADE_RECEIPT_MAX_COUNT ||
      delta.createdOccurrences.length > TASK_CASCADE_RECEIPT_MAX_COUNT
    ) {
      throw completionCascadeCapacityError();
    }
    const changedTasks = [
      ...new Map(delta.changedTasks.map((entry) => [entry.id, entry])).values(),
    ];
    const occurrences = [
      ...new Map(
        delta.createdOccurrences.map((occurrence) => [occurrence.id, occurrence]),
      ).values(),
    ];
    const sourceReminderTransitions = delta.reminderOccurrences;
    const generatedReminderTransitions = occurrences.flatMap(
      (occurrence) => occurrence.snapshot.reminderOccurrences,
    );
    const allReminderTransitions = [...sourceReminderTransitions, ...generatedReminderTransitions];
    const transitionIds = allReminderTransitions.map(
      (transition) => transition.after?.id ?? transition.before?.id,
    );
    if (
      allReminderTransitions.length > TASK_REMINDER_RECEIPT_MAX_COUNT ||
      transitionIds.some((id) => !id) ||
      new Set(transitionIds).size !== transitionIds.length
    ) {
      throw new ConflictError("Completion undo contains invalid reminder transitions");
    }
    const removed: Task[] = [];
    const changed: Task[] = [];
    const reconciledAt = new Date().toISOString();

    const restored = this.runTaskMutation(() => {
      const taskRows = this.queries.listTasks();
      const tasksById = new Map(taskRows.map((row) => [row.id, row]));
      const occurrenceIds = occurrences.map((occurrence) => occurrence.id);
      const changedIds = changedTasks.map((entry) => entry.id);
      const reminderTaskIds = [
        ...occurrenceIds,
        ...allReminderTransitions.flatMap((transition) => {
          const taskId = transition.after?.taskId ?? transition.before?.taskId;
          return taskId ? [taskId] : [];
        }),
      ];
      const ownership =
        occurrences.length > 0 || reminderTaskIds.length > 0
          ? this.createTaskOwnershipIndex(occurrenceIds, taskRows, reminderTaskIds)
          : undefined;
      const changedTagsByTaskId = new Map<string, TaskTagJoin[]>();
      for (const join of this.queries.getTaskTagsByTaskIds(changedIds)) {
        const taskId = join.task_tags.taskId;
        const joins = changedTagsByTaskId.get(taskId);
        if (joins) joins.push(join);
        else changedTagsByTaskId.set(taskId, [join]);
      }
      const changedIdSet = new Set(changedIds);
      const existingOccurrenceIds: string[] = [];

      // Validate the complete ownership set before any delete/update so all
      // conflict decisions use one authoritative transaction snapshot.
      for (const occurrence of occurrences) {
        if (!changedIdSet.has(occurrence.sourceId)) {
          throw new ConflictError("Completion undo occurrence source was not changed");
        }
        if (getNextOccurrenceId(occurrence.sourceId) !== occurrence.id) {
          throw new ConflictError("Completion undo occurrence identity is not deterministic");
        }
        if (
          occurrence.snapshot.task.id !== occurrence.id ||
          occurrence.snapshot.task.recurrenceSourceId !== occurrence.sourceId
        ) {
          throw new ConflictError("Completion undo occurrence snapshot identity is invalid");
        }
        const current = ownership!.tasksById.get(occurrence.id);
        if (!current) {
          const recurrenceOwner = ownership!.recurrenceOwnersBySourceId.get(occurrence.sourceId);
          if (recurrenceOwner) {
            throw new ConflictError(
              `Completion undo recurrence identity has a replacement owner: ${occurrence.sourceId}`,
            );
          }
          this.assertOwnedSnapshotAbsent(occurrence.snapshot, ownership!);
          this.assertReminderTransitionsCurrent(
            occurrence.id,
            occurrence.snapshot.reminderOccurrences,
            ownership!.remindersByTaskId.get(occurrence.id) ?? [],
            true,
            false,
          );
          continue;
        }
        this.assertOwnedSnapshotCurrent(occurrence.snapshot, ownership!);
        existingOccurrenceIds.push(occurrence.id);
        removed.push(
          this.hydrateTasks([current], ownership!.tagsByTaskId.get(occurrence.id) ?? [])[0]!,
        );
      }

      const sameState = (left: TaskCompletionState, right: TaskCompletionState): boolean =>
        left.status === right.status &&
        left.completedAt === right.completedAt &&
        left.updatedAt === right.updatedAt;
      const changedTaskIsAfter = new Map<string, boolean>();
      for (const entry of changedTasks) {
        const row = tasksById.get(entry.id);
        if (!row) throw new NotFoundError("Task", entry.id);
        const current: TaskCompletionState = {
          status: row.status,
          completedAt: row.completedAt,
          updatedAt: row.updatedAt,
        };
        if (!sameState(current, entry.before) && !sameState(current, entry.after)) {
          throw new ConflictError(
            `Task changed after completion and cannot be undone: ${entry.id}`,
          );
        }
        changedTaskIsAfter.set(entry.id, sameState(current, entry.after));
      }

      const sourceTransitionsByTaskId = new Map<string, TaskCompletionReminderDelta[]>();
      for (const transition of sourceReminderTransitions) {
        const taskId = transition.after?.taskId ?? transition.before?.taskId;
        if (!taskId || !changedIdSet.has(taskId)) {
          throw new ConflictError("Completion source reminder was not changed");
        }
        const transitions = sourceTransitionsByTaskId.get(taskId);
        if (transitions) transitions.push(transition);
        else sourceTransitionsByTaskId.set(taskId, [transition]);
      }
      for (const [taskId, transitions] of sourceTransitionsByTaskId) {
        this.assertReminderTransitionsCurrent(
          taskId,
          transitions,
          ownership?.remindersByTaskId.get(taskId) ?? [],
          true,
          changedTaskIsAfter.get(taskId) === true,
        );
      }

      // This transaction-local projection is authoritative for the exact value
      // returned after undo. Validate it after every conflict check and before
      // the first task/reminder delete or update closes preflight TOCTOU races.
      const restoredResult = this.hydrateTasks(
        changedTasks.map((entry) => ({ ...tasksById.get(entry.id)!, ...entry.before })),
        [...changedTagsByTaskId.values()].flat(),
      );
      validateResult?.(restoredResult);

      if (existingOccurrenceIds.length > 0) {
        this.queries.deleteManyTaskTags(existingOccurrenceIds);
        this.queries.deleteManyTasks(existingOccurrenceIds);
        for (const id of existingOccurrenceIds) ownership!.tasksById.delete(id);
      }

      for (const entry of changedTasks) {
        const row = tasksById.get(entry.id)!;
        const current: TaskCompletionState = {
          status: row.status,
          completedAt: row.completedAt,
          updatedAt: row.updatedAt,
        };
        if (sameState(current, entry.before)) continue;
        this.queries.updateTask(entry.id, { ...entry.before });
        const updatedRow = { ...row, ...entry.before };
        tasksById.set(entry.id, updatedRow);
        changed.push(this.hydrateTasks([updatedRow], changedTagsByTaskId.get(entry.id) ?? [])[0]!);
      }
      this.queries.reconcileReminderOccurrences(reconciledAt);
      this.restoreReminderTransitions(allReminderTransitions);
      return restoredResult;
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

  private deleteRowsForRoots(ids: string[]): TaskRow[] {
    return collectTaskHierarchyClosure(this.queries.listTasks(), [...new Set(ids)]).rows;
  }

  private deleteTaskRecords(
    ids: string[],
    validateReceipt?: (receipt: TaskDeleteReceipt) => void,
  ): TaskDeleteReceipt {
    const deletedRows = this.deleteRowsForRoots(ids);
    const deletedIds = deletedRows.map((row) => row.id);
    const receipt = this.captureDeleteReceipt(deletedRows, new Date().toISOString());
    validateTaskDeleteDelta(receipt.deleteDelta);
    validateReceipt?.(receipt);

    if (deletedIds.length > 0) {
      this.queries.deleteManyTaskTags(deletedIds);
      // The transaction snapshot already proved the exact closure. Supplying it
      // child-first avoids a stale preview and a duplicate hierarchy recapture.
      this.queries.deleteTaskRows([...deletedIds].reverse());
      this.queries.upsertReminderOccurrences(
        receipt.deleteDelta.reminderOccurrences.flatMap((reminder) =>
          this.exactRecordMatches(reminder.before, reminder.after) ? [] : [reminder.after],
        ),
      );
    }
    return receipt;
  }

  /** Exact, non-mutating candidate used by the application replay-size gate. */
  async previewDelete(ids: string[]): Promise<TaskDeleteReceipt> {
    const receipt = this.captureDeleteReceipt(
      this.deleteRowsForRoots(ids),
      new Date().toISOString(),
    );
    validateTaskDeleteDelta(receipt.deleteDelta);
    return receipt;
  }

  async delete(
    id: string,
    validateReceipt?: (receipt: TaskDeleteReceipt) => void,
  ): Promise<TaskDeleteReceipt> {
    const receipt = this.runTaskMutation(() => this.deleteTaskRecords([id], validateReceipt));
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
  async completeMany(
    ids: string[],
    validateReceipt?: BulkCompletionReceiptValidator,
  ): Promise<TaskCompletionReceipt[]> {
    logger.debug("Completing batch", { count: ids.length });
    const events: CompletionEvent[] = [];
    const delta: TaskCompletionDelta = {
      changedTasks: [],
      createdOccurrences: [],
      reminderOccurrences: [],
    };
    const receipts = this.runTaskMutation(() => {
      const results = this.completeTaskRecords(ids, {}, events, delta);
      const candidates = results.map((task) => ({ ...task, completionDelta: delta }));
      validateReceipt?.(candidates, this.previewUndoCompletionResult(delta));
      return candidates;
    });

    this.emitCompletionEvents(events);
    return receipts;
  }

  /** Delete multiple tasks in one transaction and return exact undo ownership. */
  async deleteMany(
    ids: string[],
    validateReceipt?: (receipt: TaskDeleteReceipt) => void,
  ): Promise<TaskDeleteReceipt> {
    logger.debug("Deleting batch", { count: ids.length });
    const receipt = this.runTaskMutation(() => this.deleteTaskRecords(ids, validateReceipt));
    for (const task of receipt.tasks) this.eventBus?.emit("task:delete", task);
    return receipt;
  }

  /**
   * Atomically restore every delete-owned row. Matching rows from a prior partial
   * restore are accepted; any extra or conflicting row aborts the whole retry.
   */
  async undoDelete(delta: TaskDeleteDelta): Promise<Task[]> {
    const restoredEventIds: string[] = [];
    const restored = this.runTaskMutation(() => {
      const taskRows = delta.taskRows.map((row) => this.taskRowSnapshot(row));
      const taskIdList = taskRows.map((row) => row.id);
      const taskIds = new Set(taskIdList);
      if (taskIds.size !== taskRows.length) {
        throw new ConflictError("Delete undo contains duplicate task snapshots");
      }
      const tagsById = new Map(delta.tags.map((tag) => [tag.id, tag]));
      if (tagsById.size !== delta.tags.length) {
        throw new ConflictError("Delete undo contains duplicate tag snapshots");
      }
      const taskTagKey = (join: TaskTagSnapshot): string => `${join.taskId}\u0000${join.tagId}`;
      const taskTagsByKey = new Map(delta.taskTags.map((join) => [taskTagKey(join), join]));
      const commentsById = new Map(delta.comments.map((comment) => [comment.id, comment]));
      const activityById = new Map(delta.activity.map((activity) => [activity.id, activity]));
      const relationKey = (relation: TaskRelationRow): string =>
        `${relation.taskId}\u0000${relation.relatedTaskId}\u0000${relation.type}`;
      const relationsByKey = new Map(
        delta.relations.map((relation) => [relationKey(relation), relation]),
      );
      const remindersById = new Map(
        delta.reminderOccurrences.map((reminder) => [reminder.before.id, reminder]),
      );
      if (
        taskTagsByKey.size !== delta.taskTags.length ||
        commentsById.size !== delta.comments.length ||
        activityById.size !== delta.activity.length ||
        relationsByKey.size !== delta.relations.length ||
        remindersById.size !== delta.reminderOccurrences.length
      ) {
        throw new ConflictError("Delete undo contains duplicate dependent snapshots");
      }

      for (const join of delta.taskTags) {
        if (!taskIds.has(join.taskId) || !tagsById.has(join.tagId)) {
          throw new ConflictError("Delete undo task-tag snapshot is not owned by the deletion");
        }
      }
      for (const comment of delta.comments) {
        if (!taskIds.has(comment.taskId)) {
          throw new ConflictError("Delete undo comment snapshot is not owned by the deletion");
        }
      }
      for (const activity of delta.activity) {
        if (!taskIds.has(activity.taskId)) {
          throw new ConflictError("Delete undo activity snapshot is not owned by the deletion");
        }
      }
      for (const relation of delta.relations) {
        if (!taskIds.has(relation.taskId) && !taskIds.has(relation.relatedTaskId)) {
          throw new ConflictError("Delete undo relation snapshot is not owned by the deletion");
        }
      }
      for (const reminder of delta.reminderOccurrences) {
        if (
          reminder.before.id !==
          reminderOccurrenceId(reminder.before.taskId, reminder.before.scheduledAt)
        ) {
          throw new ConflictError("Delete undo reminder identity is invalid");
        }
        if (!taskIds.has(reminder.before.taskId)) {
          throw new ConflictError("Delete undo reminder snapshot is not owned by the deletion");
        }
        const expectedAfter = this.reminderStateAfterTaskDelete(
          reminder.before,
          reminder.after.updatedAt,
        );
        if (!this.exactRecordMatches(reminder.after, expectedAfter)) {
          throw new ConflictError("Delete undo reminder transition is invalid");
        }
      }

      // One transaction-local ownership snapshot is authoritative for every
      // conflict and partial-progress decision below. Exact-ID reads catch an
      // expected comment/activity/reminder identity occupied by another task.
      const currentTaskRows = this.queries.listTasks();
      const currentTasksById = new Map(currentTaskRows.map((row) => [row.id, row]));
      const existingTaskIdList = taskIdList.filter((id) => currentTasksById.has(id));
      const creationOwners = new Map<string, TaskRow>();
      const recurrenceOwners = new Map<string, TaskRow>();
      for (const row of currentTaskRows) {
        if (row.creationIdentity) creationOwners.set(row.creationIdentity, row);
        if (row.recurrenceSourceId) recurrenceOwners.set(row.recurrenceSourceId, row);
      }
      const currentTagsById = new Map(this.queries.listTags().map((tag) => [tag.id, tag]));
      const currentProjectsById = new Map(
        this.queries.listProjects().map((project) => [project.id, project]),
      );
      const sectionIds = taskRows.flatMap((row) => (row.sectionId ? [row.sectionId] : []));
      const currentSectionsById = new Map(
        this.queries.getSectionsByIds(sectionIds).map((section) => [section.id, section]),
      );
      const currentTaskTags = this.queries.getTaskTagsByTaskIds(existingTaskIdList);
      const currentCommentsOwned = this.queries.listTaskCommentsByTaskIds(existingTaskIdList);
      const currentCommentsById = new Map(
        [
          ...currentCommentsOwned,
          ...this.queries.getTaskCommentsByIds([...commentsById.keys()]),
        ].map((comment) => [comment.id, comment]),
      );
      const currentActivityOwned = this.queries.listTaskActivityByTaskIds(existingTaskIdList);
      const currentActivityById = new Map(
        [
          ...currentActivityOwned,
          ...this.queries.getTaskActivityByIds([...activityById.keys()]),
        ].map((activity) => [activity.id, activity]),
      );
      const currentRelations = this.queries.getTaskRelationsByTaskIds(existingTaskIdList);
      const currentRelationsByKey = new Map(
        currentRelations.map((relation) => [relationKey(relation), relation]),
      );
      const currentRemindersOwned =
        this.queries.listReminderOccurrencesByTaskIds(existingTaskIdList);
      const currentRemindersById = new Map(
        [
          ...currentRemindersOwned,
          ...this.queries.getReminderOccurrencesByIds([...remindersById.keys()]),
        ].map((reminder) => [reminder.id, reminder]),
      );

      for (const tag of delta.tags) {
        const current = currentTagsById.get(tag.id);
        if (!current || !this.exactRecordMatches(current, tag)) {
          throw new ConflictError(`Delete undo tag changed or disappeared: ${tag.id}`);
        }
      }

      for (const row of taskRows) {
        const current = currentTasksById.get(row.id);
        if (current && !this.exactRecordMatches(this.taskRowSnapshot(current), row)) {
          throw new ConflictError(`Task already exists with different content: ${row.id}`);
        }
        if (!current && row.creationIdentity) {
          const identityOwner = creationOwners.get(row.creationIdentity);
          if (identityOwner && identityOwner.id !== row.id) {
            throw new ConflictError(`Task creation identity is already owned: ${row.id}`);
          }
        }
        if (!current && row.recurrenceSourceId) {
          const recurrenceOwner = recurrenceOwners.get(row.recurrenceSourceId);
          if (recurrenceOwner && recurrenceOwner.id !== row.id) {
            throw new ConflictError(`Task recurrence identity is already owned: ${row.id}`);
          }
        }
        if (row.parentId && !taskIds.has(row.parentId) && !currentTasksById.has(row.parentId)) {
          throw new ConflictError(`Delete undo parent disappeared: ${row.parentId}`);
        }
        if (row.projectId && !currentProjectsById.has(row.projectId)) {
          throw new ConflictError(`Delete undo project disappeared: ${row.projectId}`);
        }
        if (row.sectionId && !currentSectionsById.has(row.sectionId)) {
          throw new ConflictError(`Delete undo section disappeared: ${row.sectionId}`);
        }
      }

      for (const join of currentTaskTags) {
        if (!taskTagsByKey.has(taskTagKey(join.task_tags))) {
          throw new ConflictError(
            `Task tags diverged during delete undo: ${join.task_tags.taskId}`,
          );
        }
      }
      for (const comment of currentCommentsOwned) {
        const expected = commentsById.get(comment.id);
        if (!expected || !this.exactRecordMatches(comment, expected)) {
          throw new ConflictError(`Task comments diverged during delete undo: ${comment.taskId}`);
        }
      }
      for (const comment of delta.comments) {
        const current = currentCommentsById.get(comment.id);
        if (current && !this.exactRecordMatches(current, comment)) {
          throw new ConflictError(`Comment identity is already occupied: ${comment.id}`);
        }
      }
      for (const activity of currentActivityOwned) {
        const expected = activityById.get(activity.id);
        if (!expected || !this.exactRecordMatches(activity, expected)) {
          throw new ConflictError(`Task activity diverged during delete undo: ${activity.taskId}`);
        }
      }
      for (const activity of delta.activity) {
        const current = currentActivityById.get(activity.id);
        if (current && !this.exactRecordMatches(current, activity)) {
          throw new ConflictError(`Activity identity is already occupied: ${activity.id}`);
        }
      }
      for (const relation of currentRelations) {
        const expected = relationsByKey.get(relationKey(relation));
        if (!expected || !this.exactRecordMatches(relation, expected)) {
          throw new ConflictError("Task relations diverged during delete undo");
        }
      }
      for (const relation of delta.relations) {
        for (const endpoint of [relation.taskId, relation.relatedTaskId]) {
          if (!taskIds.has(endpoint) && !currentTasksById.has(endpoint)) {
            throw new ConflictError(`Delete undo relation endpoint disappeared: ${endpoint}`);
          }
        }
      }
      for (const reminder of delta.reminderOccurrences) {
        const current = currentRemindersById.get(reminder.before.id);
        const deleteOwnedTransition = !this.exactRecordMatches(reminder.before, reminder.after);
        if (!current && !deleteOwnedTransition) {
          throw new ConflictError(
            `Unchanged reminder occurrence disappeared during delete undo: ${reminder.before.id}`,
          );
        }
        if (
          current &&
          !this.exactRecordMatches(current, reminder.before) &&
          !this.exactRecordMatches(current, reminder.after)
        ) {
          throw new ConflictError(
            `Reminder occurrence diverged during delete undo: ${reminder.before.id}`,
          );
        }
      }
      for (const reminder of currentRemindersOwned) {
        if (!remindersById.has(reminder.id)) {
          throw new ConflictError(`Task reminders diverged during delete undo: ${reminder.taskId}`);
        }
      }

      const missingTaskRows = taskRows.filter((row) => !currentTasksById.has(row.id));
      this.queries.insertManyTasksWithIds(missingTaskRows);
      restoredEventIds.push(...missingTaskRows.map((row) => row.id));

      this.queries.deleteManyTaskTags(existingTaskIdList);
      this.queries.insertManyTaskTags(delta.taskTags);
      this.queries.insertManyTaskComments(
        delta.comments.filter((comment) => !currentCommentsById.has(comment.id)),
      );
      this.queries.insertManyTaskActivity(
        delta.activity.filter((activity) => !currentActivityById.has(activity.id)),
      );
      this.queries.insertManyTaskRelations(
        delta.relations.filter((relation) => !currentRelationsByKey.has(relationKey(relation))),
      );
      this.queries.upsertReminderOccurrences(
        delta.reminderOccurrences.flatMap((reminder) => {
          const current = currentRemindersById.get(reminder.before.id);
          return current && this.exactRecordMatches(current, reminder.before)
            ? []
            : [reminder.before];
        }),
      );

      const restoredJoins: TaskTagJoin[] = delta.taskTags.map((join) => ({
        task_tags: { ...join },
        tags: { ...tagsById.get(join.tagId)! },
      }));
      return this.hydrateTasks(taskRows, restoredJoins);
    });

    const restoredById = new Map(restored.map((task) => [task.id, task]));
    for (const id of restoredEventIds) {
      const task = restoredById.get(id);
      if (task) this.eventBus?.emit("task:create", task);
    }
    return restored;
  }

  /** Exact, non-mutating result candidate for bounded delete-undo replay. */
  async previewUndoDelete(delta: TaskDeleteDelta): Promise<Task[]> {
    const tagsById = new Map(delta.tags.map((tag) => [tag.id, tag]));
    const joins = delta.taskTags.flatMap((join) => {
      const tag = tagsById.get(join.tagId);
      return tag ? [{ task_tags: join, tags: tag }] : [];
    });
    return this.hydrateTasks(delta.taskRows, joins);
  }

  /** Update multiple tasks with the same changes. */
  async updateMany(
    ids: string[],
    changes: UpdateTaskInput,
    validateReceipt?: (receipts: TaskUpdateReceipt[]) => void,
  ): Promise<TaskUpdateReceipt[]> {
    logger.debug("Updating batch", { count: ids.length, fields: Object.keys(changes) });
    const { tags: tagNames, ...fields } = changes;
    const now = new Date().toISOString();
    const normalizedFields = {
      ...fields,
      ...(typeof fields.remindAt === "string"
        ? { remindAt: normalizeReminderTimestamp(fields.remindAt) }
        : {}),
    };

    const { results, receipts, changedIds } = this.runTaskMutation(() => {
      const uniqueIds = [...new Set(ids)];
      if (uniqueIds.length > TASK_CASCADE_RECEIPT_MAX_COUNT) {
        throw updateCapacityError(uniqueIds.length);
      }
      const beforeRows = uniqueIds.flatMap((id) => this.queries.getTask(id));
      const beforeTasks = this.hydrateTasks(
        beforeRows,
        this.queries.getTaskTagsByTaskIds(uniqueIds),
      );
      const beforeById = new Map(beforeTasks.map((task) => [task.id, task]));
      const existingIds = [...beforeById.keys()];
      const reminderRowsBefore = this.queries.listReminderOccurrencesByTaskIds(existingIds);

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
      const reminderRowsAfter = this.queries.listReminderOccurrencesByTaskIds(existingIds);
      const reminderTransitions = this.captureReminderTransitions(
        reminderRowsBefore,
        reminderRowsAfter,
      );
      const changedIds = new Set(
        uniqueIds.filter((taskId) => {
          const before = beforeById.get(taskId);
          const after = afterById.get(taskId);
          if (before && after && !this.restoreSnapshotMatches(before, after)) return true;
          return reminderTransitions.some((transition) => {
            const ownerId = transition.after?.taskId ?? transition.before?.taskId;
            return ownerId === taskId && this.reminderTransitionChanged(transition);
          });
        }),
      );
      const changedTasks = uniqueIds.flatMap((taskId) => {
        const before = beforeById.get(taskId);
        const after = afterById.get(taskId);
        return before && after && changedIds.has(taskId) ? [{ id: taskId, before, after }] : [];
      });
      const delta: TaskUpdateDelta = {
        changedTasks,
        reminderOccurrences: reminderTransitions.filter((transition) => {
          const taskId = transition.after?.taskId ?? transition.before?.taskId;
          return taskId !== undefined && changedIds.has(taskId);
        }),
      };
      const receipts = results.map((task) => ({ ...task, updateDelta: delta }));
      validateReceipt?.(receipts);
      return { results, receipts, changedIds };
    });

    for (const updated of new Map(results.map((task) => [task.id, task])).values()) {
      if (changedIds.has(updated.id)) {
        this.eventBus?.emit("task:update", { task: updated, changes: normalizedFields });
      }
    }
    return receipts;
  }

  /** Exact, non-mutating result returned by a matching update undo. */
  async previewUndoUpdate(delta: TaskUpdateDelta): Promise<Task[]> {
    return [...new Map(delta.changedTasks.map((entry) => [entry.id, entry.before])).values()];
  }

  /** Restore only rows still in the exact after-state owned by one update execution. */
  async undoUpdate(delta: TaskUpdateDelta): Promise<Task[]> {
    if (!Array.isArray(delta.changedTasks) || !Array.isArray(delta.reminderOccurrences)) {
      throw new ConflictError("Update undo requires exact task and reminder transitions");
    }
    if (delta.changedTasks.length > TASK_CASCADE_RECEIPT_MAX_COUNT) {
      throw updateCapacityError(delta.changedTasks.length);
    }
    if (delta.reminderOccurrences.length > TASK_REMINDER_RECEIPT_MAX_COUNT) {
      throw new ConflictError("Update undo contains too many reminder transitions");
    }
    const entriesById = new Map(delta.changedTasks.map((entry) => [entry.id, entry]));
    if (entriesById.size !== delta.changedTasks.length) {
      throw new ConflictError("Update undo contains duplicate task transitions");
    }
    const entries = [...entriesById.values()];
    if (entries.length === 0) {
      if (delta.reminderOccurrences.length > 0) {
        throw new ConflictError("Update undo reminder transitions have no changed task");
      }
      return [];
    }

    const changed: Task[] = [];
    const restored = this.runTaskMutation(() => {
      const ids = entries.map((entry) => entry.id);
      const idSet = new Set(ids);
      const transitionsByTaskId = new Map<string, TaskCompletionReminderDelta[]>();
      const transitionIds = new Set<string>();
      for (const transition of delta.reminderOccurrences) {
        const taskId = transition.after?.taskId ?? transition.before?.taskId;
        const transitionId = transition.after?.id ?? transition.before?.id;
        if (!taskId || !transitionId || !idSet.has(taskId) || transitionIds.has(transitionId)) {
          throw new ConflictError("Update undo contains invalid reminder transitions");
        }
        transitionIds.add(transitionId);
        const transitions = transitionsByTaskId.get(taskId);
        if (transitions) transitions.push(transition);
        else transitionsByTaskId.set(taskId, [transition]);
      }

      const currentById = new Map<string, boolean>();
      const taskStateChangesById = new Map<string, boolean>();
      for (const entry of entries) {
        const taskStateChanges = !this.restoreSnapshotMatches(entry.before, entry.after);
        const reminderStateChanges = (transitionsByTaskId.get(entry.id) ?? []).some((transition) =>
          this.reminderTransitionChanged(transition),
        );
        if (
          entry.before.id !== entry.id ||
          entry.after.id !== entry.id ||
          (!taskStateChanges && !reminderStateChanges)
        ) {
          throw new ConflictError(`Update undo task transition is invalid: ${entry.id}`);
        }
        const rows = this.queries.getTask(entry.id);
        if (rows.length === 0) throw new NotFoundError("Task", entry.id);
        const current = this.hydrateTasks(rows, this.queries.getTaskTags(entry.id))[0]!;
        const isBefore = this.restoreSnapshotMatches(current, entry.before);
        const isAfter = this.restoreSnapshotMatches(current, entry.after);
        if (!isBefore && !isAfter) {
          throw new ConflictError(`Task changed after update and cannot be undone: ${entry.id}`);
        }
        for (const tag of entry.before.tags) {
          const currentTag = this.queries.getTag(tag.id)[0];
          if (!currentTag || !this.exactRecordMatches(currentTag, tag)) {
            throw new ConflictError(`Task tag changed after update: ${tag.id}`);
          }
        }
        currentById.set(entry.id, taskStateChanges && isAfter);
        taskStateChangesById.set(entry.id, taskStateChanges);
      }

      const reminderRowsByTaskId = this.groupByTaskId(
        this.queries.listReminderOccurrencesByTaskIds(ids),
      );
      for (const entry of entries) {
        this.assertReminderTransitionsCurrent(
          entry.id,
          transitionsByTaskId.get(entry.id) ?? [],
          reminderRowsByTaskId.get(entry.id) ?? [],
          true,
          taskStateChangesById.get(entry.id) ? currentById.get(entry.id)! : false,
        );
      }

      for (const entry of entries) {
        if (!taskStateChangesById.get(entry.id) || !currentById.get(entry.id)!) continue;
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
        for (const tag of before.tags) this.queries.insertTaskTag(entry.id, tag.id);
        changed.push(
          this.hydrateTasks(this.queries.getTask(entry.id), this.queries.getTaskTags(entry.id))[0]!,
        );
      }
      this.queries.reconcileReminderOccurrences(new Date().toISOString());
      this.restoreReminderTransitions(delta.reminderOccurrences);
      return entries.map((entry) => entry.before);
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
    const tags = (value: Task) =>
      [...value.tags].sort((left, right) => left.id.localeCompare(right.id));
    return this.exactRecordMatches(tags(existing), tags(snapshot));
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
