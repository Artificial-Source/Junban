import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { createApplicationOperations } from "../src/application/operations.js";
import { TaskService } from "../src/core/tasks.js";
import { TagService } from "../src/core/tags.js";
import type { IStorage, ReminderOccurrenceRow, TaskRow } from "../src/storage/interface.js";
import type { MarkdownBackendOptions } from "../src/storage/markdown-backend.js";
import { MARKDOWN_RECOGNIZED_FILE_CEILING } from "../src/storage/markdown/capacity.js";
import { serializeTaskFile, taskFilename } from "../src/storage/markdown-utils.js";
import { OPERATION_RECEIPT_MAX_RESULT_BYTES } from "../src/storage/operation-receipt-retention.js";
import { SQLiteBackend } from "../src/storage/sqlite-backend.js";
import * as schema from "../src/db/schema.js";
import { generateOperationIdentity } from "../src/utils/ids.js";
import { setDefaultLogLevel } from "../src/utils/logger.js";

setDefaultLogLevel("error");
const { MarkdownBackend } = await import("../src/storage/markdown-backend.js");

const NOW = "2026-07-14T12:00:00.000Z";
const configuredTasks = Number(process.env.JUNBAN_BENCH_TASKS ?? MARKDOWN_RECOGNIZED_FILE_CEILING);
if (
  !Number.isSafeInteger(configuredTasks) ||
  configuredTasks < 1 ||
  configuredTasks > MARKDOWN_RECOGNIZED_FILE_CEILING
) {
  throw new RangeError(
    `JUNBAN_BENCH_TASKS must be between 1 and ${MARKDOWN_RECOGNIZED_FILE_CEILING}`,
  );
}
const TASKS = configuredTasks;
const configuredRecurringTasks = Number(process.env.JUNBAN_BENCH_RECURRING_TASKS ?? 500);
if (
  !Number.isSafeInteger(configuredRecurringTasks) ||
  configuredRecurringTasks < 1 ||
  configuredRecurringTasks > 500
) {
  throw new RangeError("JUNBAN_BENCH_RECURRING_TASKS must be between 1 and 500");
}
const RECURRING_TASKS = configuredRecurringTasks;
const selectedBackends = new Set(
  (process.env.JUNBAN_BENCH_BACKENDS ?? "markdown,sqlite")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean),
);
if (
  selectedBackends.size === 0 ||
  [...selectedBackends].some((backend) => backend !== "markdown" && backend !== "sqlite")
) {
  throw new RangeError("JUNBAN_BENCH_BACKENDS must contain markdown, sqlite, or both");
}

const WORK_BUDGET = 100_000_000;
const COMPLETION_BUDGET_MS = 1_200_000;
const UNDO_BUDGET_MS = 1_200_000;
const REPLAY_BUDGET_MS = 60_000;
const shapes = ["wide", "deep"] as const;
type Shape = (typeof shapes)[number];
type TransactionMetrics = Parameters<
  NonNullable<MarkdownBackendOptions["onTransactionMetrics"]>
>[0];

interface WorkMetrics {
  units: number;
  listTasks: number;
  listTasksByParent: number;
  getTask: number;
  updateTask: number;
  reconcileReminders: number;
  reminderScans: number;
  relationScans: number;
  commentBatchLookups: number;
  activityBatchLookups: number;
  singleCommentLookups: number;
  singleActivityLookups: number;
  recurrenceOwnerLookups: number;
}

function makeTask(shape: Shape, index: number): TaskRow {
  const prefix = shape === "wide" ? "wide" : "deep";
  return {
    id: `${prefix}-${String(index).padStart(5, "0")}`,
    title: `${shape} representative completion task ${index}`,
    description: `Representative ${shape} completion and undo payload ${index}.`,
    status: "pending",
    priority: index % 5 === 0 ? null : (index % 4) + 1,
    dueDate: index % 7 === 0 ? "2026-07-21T09:00:00.000Z" : null,
    dueTime: index % 7 === 0,
    completedAt: null,
    projectId: null,
    recurrence: null,
    recurrenceSourceId: null,
    creationIdentity: null,
    creationFingerprint: null,
    parentId:
      index === 0
        ? null
        : shape === "wide"
          ? `${prefix}-00000`
          : `${prefix}-${String(index - 1).padStart(5, "0")}`,
    remindAt: null,
    estimatedMinutes: index % 6 === 0 ? 45 : null,
    actualMinutes: null,
    deadline: index % 13 === 0 ? "2026-07-22T17:00:00.000Z" : null,
    isSomeday: index % 17 === 0,
    sectionId: null,
    dreadLevel: index % 8 === 0 ? 3 : null,
    sortOrder: index,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function makeRecurringTask(index: number): TaskRow {
  return {
    ...makeTask("wide", index),
    id: `recurring-${String(index).padStart(5, "0")}`,
    title: `Recurring representative completion task ${index}`,
    recurrence: "daily",
    parentId: index === 0 ? null : "recurring-00000",
    dueDate: "2099-07-14T09:00:00.000Z",
    dueTime: true,
    remindAt: "2099-07-14T08:30:00.000Z",
  };
}

function seedRecurringWorkload(storage: IStorage): void {
  storage.runInTransaction(() => {
    storage.insertTag({ id: "recurring-tag", name: "recurring", color: "#6b7280" });
    for (let index = 0; index < RECURRING_TASKS; index += 1) {
      const task = makeRecurringTask(index);
      storage.insertTask(task);
      storage.insertTaskTag(task.id, "recurring-tag");
      if (index > 0) {
        storage.insertTaskRelation({
          taskId: `recurring-${String(index - 1).padStart(5, "0")}`,
          relatedTaskId: task.id,
          type: "blocks",
        });
      }
    }
    storage.insertTaskComment({
      id: "recurring-root-comment",
      taskId: "recurring-00000",
      content: "Representative source comment",
      createdAt: NOW,
      updatedAt: NOW,
    });
    storage.insertTaskActivity({
      id: "recurring-root-activity",
      taskId: "recurring-00000",
      action: "created",
      field: null,
      oldValue: null,
      newValue: null,
      createdAt: NOW,
    });
  });
  // Establish real source audit rows before any timed completion work. Without
  // this baseline, undo could merely materialize fresh reminders and appear exact.
  storage.reconcileReminderOccurrences(NOW);
}

function sortedReminderRows(rows: readonly ReminderOccurrenceRow[]): ReminderOccurrenceRow[] {
  return [...rows].sort((left, right) => left.id.localeCompare(right.id));
}

function measuredStorage(
  storage: IStorage,
  taskPopulation: number,
): { storage: IStorage; metrics: WorkMetrics } {
  const metrics: WorkMetrics = {
    units: 0,
    listTasks: 0,
    listTasksByParent: 0,
    getTask: 0,
    updateTask: 0,
    reconcileReminders: 0,
    reminderScans: 0,
    relationScans: 0,
    commentBatchLookups: 0,
    activityBatchLookups: 0,
    singleCommentLookups: 0,
    singleActivityLookups: 0,
    recurrenceOwnerLookups: 0,
  };
  const measured = new Proxy(storage, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const result = Reflect.apply(value, target, args) as unknown;
        if (property === "listTasks") {
          metrics.listTasks += 1;
          metrics.units += (result as unknown[]).length;
        } else if (property === "listTasksByParent") {
          metrics.listTasksByParent += 1;
          // Markdown historically scanned the full task map for each call. Weight
          // this access by the fixture size so that regression fails independent
          // of machine timing; the iterative implementation makes no such calls.
          metrics.units += taskPopulation + (result as unknown[]).length;
        } else if (property === "getTask") {
          metrics.getTask += 1;
          metrics.units += 1;
        } else if (property === "updateTask") {
          metrics.updateTask += 1;
          metrics.units += 1;
        } else if (property === "getTaskTagsByTaskIds") {
          metrics.units += (args[0] as unknown[]).length + (result as unknown[]).length;
        } else if (property === "getTaskByRecurrenceSourceId") {
          metrics.recurrenceOwnerLookups += 1;
          metrics.units += 1;
        } else if (property === "reconcileReminderOccurrences") {
          metrics.reconcileReminders += 1;
          metrics.units += taskPopulation;
        } else if (
          property === "listReminderOccurrencesByTaskIds" ||
          property === "getReminderDeliveryDiagnostics"
        ) {
          metrics.reminderScans += 1;
          const rows =
            property === "getReminderDeliveryDiagnostics"
              ? (result as { occurrences: unknown[] }).occurrences
              : (result as unknown[]);
          metrics.units += taskPopulation + rows.length;
        } else if (
          property === "getTaskRelationsByTaskIds" ||
          property === "listTaskRelations" ||
          property === "getTaskRelations"
        ) {
          metrics.relationScans += 1;
          metrics.units += taskPopulation + (result as unknown[]).length;
        } else if (property === "listTaskCommentsByTaskIds") {
          metrics.commentBatchLookups += 1;
          metrics.units += (args[0] as unknown[]).length + (result as unknown[]).length;
        } else if (property === "listTaskActivityByTaskIds") {
          metrics.activityBatchLookups += 1;
          metrics.units += (args[0] as unknown[]).length + (result as unknown[]).length;
        } else if (property === "listTaskComments") {
          metrics.singleCommentLookups += 1;
          metrics.units += 1 + (result as unknown[]).length;
        } else if (property === "listTaskActivity") {
          metrics.singleActivityLookups += 1;
          metrics.units += 1 + (result as unknown[]).length;
        }
        return result;
      };
    },
  });
  return { storage: measured, metrics };
}

async function elapsed<T>(
  operation: () => T | Promise<T>,
): Promise<{ value: T; durationMs: number }> {
  const started = performance.now();
  const value = await operation();
  return { value, durationMs: performance.now() - started };
}

function assertBudget(name: string, actual: number, budget: number): void {
  if (actual > budget) {
    throw new Error(`${name} exceeded budget: ${actual.toFixed(1)} ms > ${budget} ms`);
  }
}

function assertCompletionOrder(shape: Shape, ids: string[]): void {
  if (ids.length !== TASKS) throw new Error(`${shape} completion receipt lost tasks`);
  for (let index = 0; index < TASKS; index += 1) {
    const taskIndex = shape === "wide" ? (index === TASKS - 1 ? 0 : index + 1) : TASKS - 1 - index;
    const expected = `${shape}-${String(taskIndex).padStart(5, "0")}`;
    if (ids[index] !== expected) {
      throw new Error(`${shape} completion exit order diverged at ${index}: ${ids[index]}`);
    }
  }
}

async function runScenario(
  backend: "markdown" | "sqlite",
  shape: Shape,
  baseStorage: IStorage,
  transactionMetrics: TransactionMetrics[] = [],
): Promise<Record<string, number | string>> {
  const measured = measuredStorage(baseStorage, TASKS);
  const taskService = new TaskService(measured.storage, new TagService(measured.storage));
  const operations = createApplicationOperations({
    taskService,
    storage: measured.storage,
  } as never);
  const rootId = `${shape}-00000`;
  const completionIdentity = generateOperationIdentity();
  const undoIdentity = generateOperationIdentity();

  transactionMetrics.length = 0;
  const completed = await elapsed(() =>
    operations.tasks.complete(rootId, { idempotencyKey: completionIdentity }),
  );
  const completionDelta = completed.value.completionDelta;
  assertCompletionOrder(
    shape,
    completionDelta.changedTasks.map((entry) => entry.id),
  );
  if (
    baseStorage.listTasks().some((task) => task.status !== "completed") ||
    completionDelta.createdOccurrences.length !== 0
  ) {
    throw new Error(`${shape} ${backend} completion did not apply the exact 15k closure`);
  }
  const completionReceipt = baseStorage.getOperationReceipt("tasks.complete", completionIdentity);
  if (
    completionReceipt?.state !== "committed" ||
    completionReceipt.resultBytes <= 0 ||
    completionReceipt.resultBytes > OPERATION_RECEIPT_MAX_RESULT_BYTES
  ) {
    throw new Error(`${shape} ${backend} completion has no exact durable receipt`);
  }

  const updatesBeforeCompletionReplay = measured.metrics.updateTask;
  const reconcilesBeforeCompletionReplay = measured.metrics.reconcileReminders;
  const replayOperations = createApplicationOperations({
    taskService: new TaskService(measured.storage, new TagService(measured.storage)),
    storage: measured.storage,
  } as never);
  const completionReplay = await elapsed(() =>
    replayOperations.tasks.complete(rootId, { idempotencyKey: completionIdentity }),
  );
  if (
    JSON.stringify(completionReplay.value) !== JSON.stringify(completed.value) ||
    measured.metrics.updateTask !== updatesBeforeCompletionReplay ||
    measured.metrics.reconcileReminders !== reconcilesBeforeCompletionReplay
  ) {
    throw new Error(`${shape} ${backend} lost-response completion replay redispatched or diverged`);
  }

  transactionMetrics.length = 0;
  const undone = await elapsed(() =>
    replayOperations.tasks.undoCompletion(
      { delta: completionDelta },
      { idempotencyKey: undoIdentity },
    ),
  );
  if (
    undone.value.length !== TASKS ||
    undone.value.some((task) => task.status !== "pending") ||
    baseStorage.listTasks().some((task) => task.status !== "pending")
  ) {
    throw new Error(`${shape} ${backend} completion undo did not restore the exact 15k closure`);
  }
  const undoReceipt = baseStorage.getOperationReceipt("tasks.undoCompletion", undoIdentity);
  if (
    undoReceipt?.state !== "committed" ||
    undoReceipt.resultBytes <= 0 ||
    undoReceipt.resultBytes > OPERATION_RECEIPT_MAX_RESULT_BYTES
  ) {
    throw new Error(`${shape} ${backend} completion undo has no exact durable receipt`);
  }

  const updatesBeforeUndoReplay = measured.metrics.updateTask;
  const reconcilesBeforeUndoReplay = measured.metrics.reconcileReminders;
  const undoReplay = await elapsed(() =>
    replayOperations.tasks.undoCompletion(
      { delta: completionDelta },
      { idempotencyKey: undoIdentity },
    ),
  );
  if (
    JSON.stringify(undoReplay.value) !== JSON.stringify(undone.value) ||
    measured.metrics.updateTask !== updatesBeforeUndoReplay ||
    measured.metrics.reconcileReminders !== reconcilesBeforeUndoReplay
  ) {
    throw new Error(`${shape} ${backend} completion undo replay redispatched or diverged`);
  }

  if (measured.metrics.units >= WORK_BUDGET) {
    throw new Error(
      `${shape} ${backend} completion/undo used ${measured.metrics.units} counted work units`,
    );
  }
  if (reconcilesBeforeCompletionReplay !== 1 || reconcilesBeforeUndoReplay !== 2) {
    throw new Error(`${shape} ${backend} did not reconcile reminders once per domain transaction`);
  }
  assertBudget(`${shape} ${backend} completion`, completed.durationMs, COMPLETION_BUDGET_MS);
  assertBudget(
    `${shape} ${backend} completion replay`,
    completionReplay.durationMs,
    REPLAY_BUDGET_MS,
  );
  assertBudget(`${shape} ${backend} undo`, undone.durationMs, UNDO_BUDGET_MS);
  assertBudget(`${shape} ${backend} undo replay`, undoReplay.durationMs, REPLAY_BUDGET_MS);

  const largestTransaction = transactionMetrics.reduce<TransactionMetrics | undefined>(
    (largest, metrics) => (!largest || metrics.entries > largest.entries ? metrics : largest),
    undefined,
  );
  return {
    backend,
    shape,
    tasks: TASKS,
    workUnits: measured.metrics.units,
    listTasksCalls: measured.metrics.listTasks,
    listTasksByParentCalls: measured.metrics.listTasksByParent,
    getTaskCalls: measured.metrics.getTask,
    updateTaskCalls: measured.metrics.updateTask,
    reminderReconciliations: measured.metrics.reconcileReminders,
    reminderScans: measured.metrics.reminderScans,
    relationScans: measured.metrics.relationScans,
    completionMs: Number(completed.durationMs.toFixed(1)),
    completionReplayMs: Number(completionReplay.durationMs.toFixed(1)),
    undoMs: Number(undone.durationMs.toFixed(1)),
    undoReplayMs: Number(undoReplay.durationMs.toFixed(1)),
    completionReceiptBytes: completionReceipt.resultBytes,
    durableUndoResultBytes: undoReceipt.resultBytes,
    largestJournalEntries: largestTransaction?.entries ?? 0,
    largestJournalPayloadBytes: largestTransaction?.payloadBytes ?? 0,
  };
}

async function runRecurringScenario(
  backend: "markdown" | "sqlite",
  baseStorage: IStorage,
  transactionMetrics: TransactionMetrics[] = [],
): Promise<Record<string, number | string>> {
  const sourceIds = Array.from(
    { length: RECURRING_TASKS },
    (_, index) => `recurring-${String(index).padStart(5, "0")}`,
  );
  const baselineSourceReminders = sortedReminderRows(
    baseStorage.listReminderOccurrencesByTaskIds(sourceIds),
  );
  if (
    baselineSourceReminders.length !== RECURRING_TASKS ||
    baselineSourceReminders.some(
      (reminder) =>
        reminder.status !== "pending" ||
        reminder.attempts !== 0 ||
        reminder.nextAttemptAt !== reminder.scheduledAt,
    )
  ) {
    throw new Error(`${backend} recurring fixture has no exact pending reminder baseline`);
  }
  const baselineSourceRemindersById = new Map(
    baselineSourceReminders.map((reminder) => [reminder.id, reminder]),
  );
  const measured = measuredStorage(baseStorage, RECURRING_TASKS);
  const taskService = new TaskService(measured.storage, new TagService(measured.storage));
  const operations = createApplicationOperations({
    taskService,
    storage: measured.storage,
  } as never);
  const completionIdentity = generateOperationIdentity();
  const undoIdentity = generateOperationIdentity();

  transactionMetrics.length = 0;
  const completed = await elapsed(() =>
    operations.tasks.complete("recurring-00000", {
      idempotencyKey: completionIdentity,
    }),
  );
  const delta = completed.value.completionDelta;
  if (
    delta.changedTasks.length !== RECURRING_TASKS ||
    delta.createdOccurrences.length !== RECURRING_TASKS ||
    delta.reminderOccurrences?.length !== RECURRING_TASKS ||
    delta.reminderOccurrences.some(
      (transition) =>
        transition.before === null ||
        transition.after?.status !== "cancelled" ||
        JSON.stringify(transition.before) !==
          JSON.stringify(baselineSourceRemindersById.get(transition.before.id)),
    ) ||
    delta.createdOccurrences.some(
      (occurrence) =>
        occurrence.snapshot.tags.length !== 1 ||
        occurrence.snapshot.taskTags.length !== 1 ||
        occurrence.snapshot.comments.length !== 0 ||
        occurrence.snapshot.activity.length !== 0 ||
        occurrence.snapshot.relations.length !== 0 ||
        occurrence.snapshot.reminderOccurrences.length !== 1 ||
        occurrence.snapshot.reminderOccurrences[0]?.before !== null ||
        occurrence.snapshot.reminderOccurrences[0]?.after?.status !== "pending",
    )
  ) {
    throw new Error(`${backend} recurring completion lost exact generated ownership`);
  }
  const generatedIds = new Set(delta.createdOccurrences.map((occurrence) => occurrence.id));
  const afterCompletion = baseStorage.listTasks();
  const afterCompletionReminders = baseStorage.listReminderOccurrencesByTaskIds([
    ...sourceIds,
    ...generatedIds,
  ]);
  if (
    afterCompletion.length !== RECURRING_TASKS * 2 ||
    afterCompletion
      .filter((task) => generatedIds.has(task.id))
      .some((task) => task.status !== "pending") ||
    afterCompletion
      .filter((task) => !generatedIds.has(task.id))
      .some((task) => task.status !== "completed") ||
    afterCompletionReminders.length !== RECURRING_TASKS * 2 ||
    afterCompletionReminders.some((reminder) =>
      generatedIds.has(reminder.taskId)
        ? reminder.status !== "pending"
        : reminder.status !== "cancelled",
    )
  ) {
    throw new Error(`${backend} recurring completion did not apply the exact source/generated set`);
  }
  const completionReceipt = baseStorage.getOperationReceipt("tasks.complete", completionIdentity);
  if (
    completionReceipt?.state !== "committed" ||
    completionReceipt.resultBytes <= 0 ||
    completionReceipt.resultBytes > OPERATION_RECEIPT_MAX_RESULT_BYTES
  ) {
    throw new Error(`${backend} recurring completion has no exact durable receipt`);
  }
  if (
    measured.metrics.listTasks !== 2 ||
    measured.metrics.listTasksByParent !== 0 ||
    // One conservative application preflight plus transaction before/after.
    measured.metrics.reminderScans !== 3 ||
    measured.metrics.relationScans !== 0 ||
    measured.metrics.commentBatchLookups !== 0 ||
    measured.metrics.activityBatchLookups !== 0 ||
    measured.metrics.recurrenceOwnerLookups !== RECURRING_TASKS ||
    measured.metrics.reconcileReminders !== 1
  ) {
    throw new Error(
      `${backend} recurring completion exceeded constant global scan bounds: ${JSON.stringify(measured.metrics)}`,
    );
  }

  const completionDispatchCounters = JSON.stringify(measured.metrics);
  const replayOperations = createApplicationOperations({
    taskService: new TaskService(measured.storage, new TagService(measured.storage)),
    storage: measured.storage,
  } as never);
  const completionReplay = await elapsed(() =>
    replayOperations.tasks.complete("recurring-00000", {
      idempotencyKey: completionIdentity,
    }),
  );
  if (
    JSON.stringify(completionReplay.value) !== JSON.stringify(completed.value) ||
    JSON.stringify(measured.metrics) !== completionDispatchCounters
  ) {
    throw new Error(`${backend} recurring completion replay redispatched or diverged`);
  }

  transactionMetrics.length = 0;
  const undone = await elapsed(() =>
    replayOperations.tasks.undoCompletion({ delta }, { idempotencyKey: undoIdentity }),
  );
  const remainingTasks = baseStorage.listTasks();
  const remainingReminders = baseStorage.listReminderOccurrencesByTaskIds(
    remainingTasks.map((task) => task.id),
  );
  if (
    undone.value.length !== RECURRING_TASKS ||
    undone.value.some((task) => task.status !== "pending") ||
    remainingTasks.length !== RECURRING_TASKS ||
    remainingTasks.some((task) => task.status !== "pending" || generatedIds.has(task.id)) ||
    JSON.stringify(sortedReminderRows(remainingReminders)) !==
      JSON.stringify(baselineSourceReminders) ||
    baseStorage.listTaskRelations().length !== Math.max(0, RECURRING_TASKS - 1) ||
    baseStorage.listTaskComments("recurring-00000").length !== 1 ||
    baseStorage.listTaskActivity("recurring-00000").length !== 1
  ) {
    throw new Error(`${backend} recurring undo did not restore exact source ownership`);
  }
  const undoReceipt = baseStorage.getOperationReceipt("tasks.undoCompletion", undoIdentity);
  if (
    undoReceipt?.state !== "committed" ||
    undoReceipt.resultBytes <= 0 ||
    undoReceipt.resultBytes > OPERATION_RECEIPT_MAX_RESULT_BYTES
  ) {
    throw new Error(`${backend} recurring undo has no exact durable receipt`);
  }
  if (
    measured.metrics.listTasks !== 4 ||
    measured.metrics.listTasksByParent !== 0 ||
    // Completion's three scans plus one authoritative undo validation scan.
    measured.metrics.reminderScans !== 4 ||
    measured.metrics.relationScans !== 1 ||
    measured.metrics.commentBatchLookups !== 1 ||
    measured.metrics.activityBatchLookups !== 1 ||
    measured.metrics.singleCommentLookups !== 0 ||
    measured.metrics.singleActivityLookups !== 0 ||
    measured.metrics.recurrenceOwnerLookups !== RECURRING_TASKS ||
    measured.metrics.reconcileReminders !== 2
  ) {
    throw new Error(`${backend} recurring undo exceeded constant global scan/lookup bounds`);
  }

  const undoDispatchCounters = JSON.stringify(measured.metrics);
  const undoReplay = await elapsed(() =>
    replayOperations.tasks.undoCompletion({ delta }, { idempotencyKey: undoIdentity }),
  );
  if (
    JSON.stringify(undoReplay.value) !== JSON.stringify(undone.value) ||
    JSON.stringify(measured.metrics) !== undoDispatchCounters
  ) {
    throw new Error(`${backend} recurring undo replay redispatched or diverged`);
  }

  if (measured.metrics.units >= WORK_BUDGET) {
    throw new Error(
      `${backend} recurring completion/undo used ${measured.metrics.units} work units`,
    );
  }
  assertBudget(`${backend} recurring completion`, completed.durationMs, COMPLETION_BUDGET_MS);
  assertBudget(
    `${backend} recurring completion replay`,
    completionReplay.durationMs,
    REPLAY_BUDGET_MS,
  );
  assertBudget(`${backend} recurring undo`, undone.durationMs, UNDO_BUDGET_MS);
  assertBudget(`${backend} recurring undo replay`, undoReplay.durationMs, REPLAY_BUDGET_MS);

  const largestTransaction = transactionMetrics.reduce<TransactionMetrics | undefined>(
    (largest, metrics) => (!largest || metrics.entries > largest.entries ? metrics : largest),
    undefined,
  );
  return {
    backend,
    shape: "recurring-wide",
    tasks: RECURRING_TASKS,
    generatedOccurrences: RECURRING_TASKS,
    workUnits: measured.metrics.units,
    listTasksCalls: measured.metrics.listTasks,
    listTasksByParentCalls: measured.metrics.listTasksByParent,
    reminderScans: measured.metrics.reminderScans,
    relationScans: measured.metrics.relationScans,
    commentBatchLookups: measured.metrics.commentBatchLookups,
    activityBatchLookups: measured.metrics.activityBatchLookups,
    singleCommentLookups: measured.metrics.singleCommentLookups,
    singleActivityLookups: measured.metrics.singleActivityLookups,
    recurrenceOwnerLookups: measured.metrics.recurrenceOwnerLookups,
    updateTaskCalls: measured.metrics.updateTask,
    reminderReconciliations: measured.metrics.reconcileReminders,
    completionMs: Number(completed.durationMs.toFixed(1)),
    completionReplayMs: Number(completionReplay.durationMs.toFixed(1)),
    undoMs: Number(undone.durationMs.toFixed(1)),
    undoReplayMs: Number(undoReplay.durationMs.toFixed(1)),
    completionReceiptBytes: completionReceipt.resultBytes,
    durableUndoResultBytes: undoReceipt.resultBytes,
    largestJournalEntries: largestTransaction?.entries ?? 0,
    largestJournalPayloadBytes: largestTransaction?.payloadBytes ?? 0,
  };
}

const results: Array<Record<string, number | string>> = [];
if (selectedBackends.has("markdown")) {
  for (const shape of shapes) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `junban-md-completion-${shape}-`));
    const state = fs.mkdtempSync(path.join(os.tmpdir(), `junban-md-completion-state-${shape}-`));
    const priorState = process.env.XDG_STATE_HOME;
    const priorLocalAppData = process.env.LOCALAPPDATA;
    process.env.XDG_STATE_HOME = state;
    process.env.LOCALAPPDATA = state;
    try {
      const inbox = path.join(root, "inbox");
      fs.mkdirSync(inbox, { recursive: true, mode: 0o700 });
      for (let index = 0; index < TASKS; index += 1) {
        const task = makeTask(shape, index);
        fs.writeFileSync(
          path.join(inbox, taskFilename(task.title, task.id)),
          serializeTaskFile(task, task.title, task.description, []),
          { mode: 0o600 },
        );
      }
      const transactionMetrics: TransactionMetrics[] = [];
      const storage = new MarkdownBackend(root, true, {
        onTransactionMetrics: (metrics) => transactionMetrics.push(metrics),
      });
      storage.initialize();
      if (storage.getCapacityInfo().recognizedFiles !== TASKS) {
        throw new Error(`${shape} Markdown fixture did not initialize at ${TASKS} tasks`);
      }
      results.push(await runScenario("markdown", shape, storage, transactionMetrics));
    } finally {
      if (priorState === undefined) delete process.env.XDG_STATE_HOME;
      else process.env.XDG_STATE_HOME = priorState;
      if (priorLocalAppData === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = priorLocalAppData;
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(state, { recursive: true, force: true });
    }
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "junban-md-completion-recurring-"));
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "junban-md-completion-recurring-state-"));
  const priorState = process.env.XDG_STATE_HOME;
  const priorLocalAppData = process.env.LOCALAPPDATA;
  process.env.XDG_STATE_HOME = state;
  process.env.LOCALAPPDATA = state;
  try {
    const transactionMetrics: TransactionMetrics[] = [];
    const storage = new MarkdownBackend(root, true, {
      onTransactionMetrics: (metrics) => transactionMetrics.push(metrics),
    });
    storage.initialize();
    seedRecurringWorkload(storage);
    results.push(await runRecurringScenario("markdown", storage, transactionMetrics));
  } finally {
    if (priorState === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = priorState;
    if (priorLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = priorLocalAppData;
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(state, { recursive: true, force: true });
  }
}

if (selectedBackends.has("sqlite")) {
  for (const shape of shapes) {
    const sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    const db = drizzle(sqlite, { schema });
    try {
      migrate(db, { migrationsFolder: "src/db/migrations" });
      const storage = new SQLiteBackend(db);
      storage.runInTransaction(() => {
        for (let index = 0; index < TASKS; index += 1) storage.insertTask(makeTask(shape, index));
      });
      results.push(await runScenario("sqlite", shape, storage));
    } finally {
      sqlite.close();
    }
  }

  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema });
  try {
    migrate(db, { migrationsFolder: "src/db/migrations" });
    const storage = new SQLiteBackend(db);
    seedRecurringWorkload(storage);
    results.push(await runRecurringScenario("sqlite", storage));
  } finally {
    sqlite.close();
  }
}

console.log(
  JSON.stringify(
    {
      measuredAt: new Date().toISOString(),
      platform: `${process.platform}-${process.arch}`,
      node: process.version,
      operation: `complete one ${TASKS}-task wide/deep hierarchy plus one ${RECURRING_TASKS}-task recurring hierarchy through ApplicationOperations, replay each lost completion response, durably undo it, and replay undo without redispatch`,
      budgets: {
        workUnits: WORK_BUDGET,
        completionMs: COMPLETION_BUDGET_MS,
        undoMs: UNDO_BUDGET_MS,
        replayMs: REPLAY_BUDGET_MS,
      },
      results,
    },
    null,
    2,
  ),
);
