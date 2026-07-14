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
import { collectTaskHierarchyClosure } from "../src/utils/task-hierarchy.js";
import type { MarkdownBackendOptions } from "../src/storage/markdown-backend.js";
import { MARKDOWN_RECOGNIZED_FILE_CEILING } from "../src/storage/markdown/capacity.js";
import { serializeTaskFile, taskFilename } from "../src/storage/markdown-utils.js";
import { SQLiteBackend } from "../src/storage/sqlite-backend.js";
import * as schema from "../src/db/schema.js";
import type { TaskRow } from "../src/storage/interface.js";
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
const COMPARISON_WORK_BUDGET = 100_000_000;
const DELETE_BUDGET_MS = 600_000;
const UNDO_BUDGET_MS = 600_000;
const IDEMPOTENT_REPLAY_BUDGET_MS = 60_000;
const SQLITE_DELETE_STATEMENT_BUDGET = 600;
const SQLITE_UNDO_STATEMENT_BUDGET = 800;
const SQLITE_REPLAY_STATEMENT_BUDGET = 100;
const shapes = ["wide", "deep"] as const;
type Shape = (typeof shapes)[number];
type TransactionMetrics = Parameters<
  NonNullable<MarkdownBackendOptions["onTransactionMetrics"]>
>[0];

function makeTask(shape: Shape, index: number): TaskRow {
  const prefix = shape === "wide" ? "wide" : "deep";
  return {
    id: `${prefix}-${String(index).padStart(5, "0")}`,
    title: `${shape} representative task ${index}`,
    description: `Representative ${shape} destructive transaction payload ${index}.`,
    status: index % 11 === 0 ? "completed" : "pending",
    priority: index % 5 === 0 ? null : (index % 4) + 1,
    dueDate: index % 7 === 0 ? "2026-07-21T09:00:00.000Z" : null,
    dueTime: index % 7 === 0,
    completedAt: index % 11 === 0 ? NOW : null,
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

function assertStatementBudget(name: string, actual: number, budget: number): void {
  if (actual > budget) {
    throw new Error(`${name} exceeded statement budget: ${actual} > ${budget}`);
  }
}

const results: Array<Record<string, number | string>> = [];
if (selectedBackends.has("markdown")) {
  for (const shape of shapes) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `junban-md-delete-${shape}-`));
    const state = fs.mkdtempSync(path.join(os.tmpdir(), `junban-md-delete-state-${shape}-`));
    const priorState = process.env.XDG_STATE_HOME;
    const priorLocalAppData = process.env.LOCALAPPDATA;
    process.env.XDG_STATE_HOME = state;
    process.env.LOCALAPPDATA = state;

    try {
      const inbox = path.join(root, "inbox");
      fs.mkdirSync(inbox, { recursive: true, mode: 0o700 });
      const seed = await elapsed(() => {
        for (let index = 0; index < TASKS; index += 1) {
          const task = makeTask(shape, index);
          fs.writeFileSync(
            path.join(inbox, taskFilename(task.title, task.id)),
            serializeTaskFile(task, task.title, task.description, []),
            { mode: 0o600 },
          );
        }
      });

      const transactionMetrics: TransactionMetrics[] = [];
      const storage = new MarkdownBackend(root, true, {
        onTransactionMetrics: (metrics) => transactionMetrics.push(metrics),
      });
      const initialized = await elapsed(() => storage.initialize());
      if (storage.getCapacityInfo().recognizedFiles !== TASKS) {
        throw new Error(`${shape} fixture did not initialize at the ${TASKS}-file ceiling`);
      }
      const rootId = `${shape}-00000`;
      const hierarchy = collectTaskHierarchyClosure(storage.listTasks(), [rootId]);
      if (hierarchy.rows.length !== TASKS) {
        throw new Error(`${shape} hierarchy closure lost tasks`);
      }
      if (hierarchy.metrics.comparisonWorkUnits >= COMPARISON_WORK_BUDGET) {
        throw new Error(
          `${shape} hierarchy used ${hierarchy.metrics.comparisonWorkUnits} comparison work units`,
        );
      }

      const tasks = new TaskService(storage, new TagService(storage));
      const operations = createApplicationOperations({ taskService: tasks, storage } as never);
      const deleteIdentity = generateOperationIdentity();
      transactionMetrics.length = 0;
      const deleted = await elapsed(() =>
        operations.tasks.delete(rootId, { idempotencyKey: deleteIdentity }),
      );
      const receipt = deleted.value;
      const deleteMetrics = transactionMetrics.reduce<TransactionMetrics | undefined>(
        (largest, metrics) => (!largest || metrics.entries > largest.entries ? metrics : largest),
        undefined,
      );
      if (!deleteMetrics || receipt.deleteDelta.taskRows.length !== TASKS) {
        throw new Error(`${shape} deletion did not capture the exact 15k closure`);
      }
      if (
        storage.listTasks().length !== 0 ||
        fs.readdirSync(inbox).some((name) => name.endsWith(".md"))
      ) {
        throw new Error(`${shape} deletion left task rows or files behind`);
      }

      const undoIdentity = generateOperationIdentity();
      transactionMetrics.length = 0;
      const undone = await elapsed(() =>
        operations.tasks.undoDelete(
          { delta: receipt.deleteDelta },
          { idempotencyKey: undoIdentity },
        ),
      );
      const restored = undone.value;
      const undoMetrics = transactionMetrics.reduce<TransactionMetrics | undefined>(
        (largest, metrics) => (!largest || metrics.entries > largest.entries ? metrics : largest),
        undefined,
      );
      if (!undoMetrics || restored.length !== TASKS || storage.listTasks().length !== TASKS) {
        throw new Error(
          `${shape} application-validated undo did not restore the exact 15k closure`,
        );
      }

      transactionMetrics.length = 0;
      const replayed = await elapsed(() =>
        operations.tasks.undoDelete(
          { delta: receipt.deleteDelta },
          { idempotencyKey: undoIdentity },
        ),
      );
      const replayJournalEntries = transactionMetrics.reduce(
        (total, metrics) => total + metrics.entries,
        0,
      );
      if (
        replayed.value.length !== TASKS ||
        storage.listTasks().length !== TASKS ||
        replayJournalEntries >= TASKS
      ) {
        throw new Error(`${shape} durable application undo replay diverged or redispatched`);
      }

      assertBudget(`${shape} delete`, deleted.durationMs, DELETE_BUDGET_MS);
      assertBudget(`${shape} undo`, undone.durationMs, UNDO_BUDGET_MS);
      assertBudget(
        `${shape} idempotent undo replay`,
        replayed.durationMs,
        IDEMPOTENT_REPLAY_BUDGET_MS,
      );

      results.push({
        backend: "markdown",
        shape,
        tasks: TASKS,
        seedMs: Number(seed.durationMs.toFixed(1)),
        initializeMs: Number(initialized.durationMs.toFixed(1)),
        comparisonWorkUnits: hierarchy.metrics.comparisonWorkUnits,
        deleteMs: Number(deleted.durationMs.toFixed(1)),
        undoMs: Number(undone.durationMs.toFixed(1)),
        idempotentUndoReplayMs: Number(replayed.durationMs.toFixed(1)),
        deleteJournalEntries: deleteMetrics.entries,
        deleteJournalPayloadBytes: deleteMetrics.payloadBytes,
        undoJournalEntries: undoMetrics.entries,
        undoJournalPayloadBytes: undoMetrics.payloadBytes,
        replayJournalEntries,
        receiptBytes: Buffer.byteLength(JSON.stringify(receipt), "utf8"),
        durableDeleteResultBytes:
          storage.getOperationReceipt("tasks.delete", deleteIdentity)?.resultBytes ?? 0,
        durableUndoResultBytes:
          storage.getOperationReceipt("tasks.undoDelete", undoIdentity)?.resultBytes ?? 0,
      });
    } finally {
      if (priorState === undefined) delete process.env.XDG_STATE_HOME;
      else process.env.XDG_STATE_HOME = priorState;
      if (priorLocalAppData === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = priorLocalAppData;
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(state, { recursive: true, force: true });
    }
  }
}

if (selectedBackends.has("sqlite")) {
  for (const shape of shapes) {
    let statements = 0;
    const sqlite = new Database(":memory:", { verbose: () => (statements += 1) });
    sqlite.pragma("foreign_keys = ON");
    const db = drizzle(sqlite, { schema });
    try {
      const initialized = await elapsed(() =>
        migrate(db, { migrationsFolder: "src/db/migrations" }),
      );
      const storage = new SQLiteBackend(db);
      const seed = await elapsed(() =>
        storage.runInTransaction(() => {
          for (let index = 0; index < TASKS; index += 1) {
            storage.insertTask(makeTask(shape, index));
          }
        }),
      );
      const rootId = `${shape}-00000`;
      const hierarchy = collectTaskHierarchyClosure(storage.listTasks(), [rootId]);
      if (
        hierarchy.rows.length !== TASKS ||
        hierarchy.metrics.comparisonWorkUnits >= COMPARISON_WORK_BUDGET
      ) {
        throw new Error(`${shape} SQLite hierarchy closure exceeded its work budget`);
      }

      const tasks = new TaskService(storage, new TagService(storage));
      const operations = createApplicationOperations({ taskService: tasks, storage } as never);
      const deleteIdentity = generateOperationIdentity();
      statements = 0;
      const deleted = await elapsed(() =>
        operations.tasks.delete(rootId, { idempotencyKey: deleteIdentity }),
      );
      const deleteStatements = statements;
      const receipt = deleted.value;
      if (receipt.deleteDelta.taskRows.length !== TASKS || storage.listTasks().length !== 0) {
        throw new Error(`${shape} SQLite deletion did not remove the exact closure`);
      }
      const undoIdentity = generateOperationIdentity();
      statements = 0;
      const undone = await elapsed(() =>
        operations.tasks.undoDelete(
          { delta: receipt.deleteDelta },
          { idempotencyKey: undoIdentity },
        ),
      );
      const undoStatements = statements;
      if (undone.value.length !== TASKS || storage.listTasks().length !== TASKS) {
        throw new Error(
          `${shape} SQLite application-validated undo did not restore the exact closure`,
        );
      }
      statements = 0;
      const replayed = await elapsed(() =>
        operations.tasks.undoDelete(
          { delta: receipt.deleteDelta },
          { idempotencyKey: undoIdentity },
        ),
      );
      const replayStatements = statements;
      if (replayed.value.length !== TASKS || storage.listTasks().length !== TASKS) {
        throw new Error(`${shape} SQLite durable undo replay diverged`);
      }

      assertBudget(`${shape} SQLite delete`, deleted.durationMs, DELETE_BUDGET_MS);
      assertBudget(`${shape} SQLite undo`, undone.durationMs, UNDO_BUDGET_MS);
      assertBudget(
        `${shape} SQLite idempotent undo replay`,
        replayed.durationMs,
        IDEMPOTENT_REPLAY_BUDGET_MS,
      );
      assertStatementBudget(
        `${shape} SQLite durable delete`,
        deleteStatements,
        SQLITE_DELETE_STATEMENT_BUDGET,
      );
      assertStatementBudget(`${shape} SQLite undo`, undoStatements, SQLITE_UNDO_STATEMENT_BUDGET);
      assertStatementBudget(
        `${shape} SQLite undo replay`,
        replayStatements,
        SQLITE_REPLAY_STATEMENT_BUDGET,
      );
      results.push({
        backend: "sqlite",
        shape,
        tasks: TASKS,
        seedMs: Number(seed.durationMs.toFixed(1)),
        initializeMs: Number(initialized.durationMs.toFixed(1)),
        comparisonWorkUnits: hierarchy.metrics.comparisonWorkUnits,
        deleteMs: Number(deleted.durationMs.toFixed(1)),
        undoMs: Number(undone.durationMs.toFixed(1)),
        idempotentUndoReplayMs: Number(replayed.durationMs.toFixed(1)),
        deleteStatements,
        undoStatements,
        replayStatements,
        receiptBytes: Buffer.byteLength(JSON.stringify(receipt), "utf8"),
        durableDeleteResultBytes:
          storage.getOperationReceipt("tasks.delete", deleteIdentity)?.resultBytes ?? 0,
        durableUndoResultBytes:
          storage.getOperationReceipt("tasks.undoDelete", undoIdentity)?.resultBytes ?? 0,
      });
    } finally {
      sqlite.close();
    }
  }
}

console.log(
  JSON.stringify(
    {
      measuredAt: new Date().toISOString(),
      platform: `${process.platform}-${process.arch}`,
      node: process.version,
      operation: `preview and durably delete one ${TASKS}-task wide/deep hierarchy through ApplicationOperations, parse and durably undo it, then replay without redispatch`,
      budgets: {
        comparisonWorkUnits: COMPARISON_WORK_BUDGET,
        deleteMs: DELETE_BUDGET_MS,
        undoMs: UNDO_BUDGET_MS,
        idempotentUndoReplayMs: IDEMPOTENT_REPLAY_BUDGET_MS,
        sqliteDeleteStatements: SQLITE_DELETE_STATEMENT_BUDGET,
        sqliteUndoStatements: SQLITE_UNDO_STATEMENT_BUDGET,
        sqliteReplayStatements: SQLITE_REPLAY_STATEMENT_BUDGET,
      },
      results,
    },
    null,
    2,
  ),
);
