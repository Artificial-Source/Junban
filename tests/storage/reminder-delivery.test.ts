import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, describe, expect, it } from "vitest";
import * as schema from "../../src/db/schema.js";
import {
  REMINDER_OWNER_LEASE_DURATION_MS,
  ReminderDeliveryService,
} from "../../src/core/reminder-delivery.js";
import { TagService } from "../../src/core/tags.js";
import { TaskService } from "../../src/core/tasks.js";
import { MarkdownBackend } from "../../src/storage/markdown-backend.js";
import { SQLiteBackend } from "../../src/storage/sqlite-backend.js";
import {
  reminderOccurrenceId,
  type IStorage,
  type ReminderOccurrenceRow,
  type TaskRow,
} from "../../src/storage/interface.js";
import {
  MARKDOWN_REMINDER_AGGREGATE_MAX_BYTES,
  REMINDER_TERMINAL_AUDIT_MAX_ROWS,
} from "../../src/storage/reminder-retention.js";

const migrationsFolder = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../src/db/migrations",
);
const START = Date.parse("2026-11-01T05:30:00.000Z");

function task(overrides: Partial<TaskRow> = {}): TaskRow {
  return {
    id: "reminder-task",
    title: "Durable reminder",
    description: null,
    status: "pending",
    priority: null,
    dueDate: null,
    dueTime: false,
    completedAt: null,
    projectId: null,
    recurrence: null,
    recurrenceSourceId: null,
    parentId: null,
    remindAt: "2026-11-01T01:30:00-04:00",
    estimatedMinutes: null,
    actualMinutes: null,
    deadline: null,
    isSomeday: false,
    sectionId: null,
    dreadLevel: null,
    sortOrder: 0,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

type Harness = {
  first: IStorage;
  second: IStorage;
  cleanup: () => void;
};

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function sqliteHarness(): Harness {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "junban-reminder-sqlite-"));
  const databasePath = path.join(directory, "junban.db");
  const firstSqlite = new Database(databasePath);
  firstSqlite.pragma("journal_mode = WAL");
  firstSqlite.pragma("foreign_keys = ON");
  const firstDb = drizzle(firstSqlite, { schema });
  migrate(firstDb, { migrationsFolder });
  const secondSqlite = new Database(databasePath);
  secondSqlite.pragma("journal_mode = WAL");
  secondSqlite.pragma("foreign_keys = ON");
  const secondDb = drizzle(secondSqlite, { schema });
  const cleanup = () => {
    secondSqlite.close();
    firstSqlite.close();
    fs.rmSync(directory, { recursive: true, force: true });
  };
  cleanups.push(cleanup);
  return { first: new SQLiteBackend(firstDb), second: new SQLiteBackend(secondDb), cleanup };
}

function markdownHarness(): Harness {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "junban-reminder-markdown-"));
  const first = new MarkdownBackend(directory);
  first.initialize();
  const second = new MarkdownBackend(directory);
  second.initialize();
  const cleanup = () => fs.rmSync(directory, { recursive: true, force: true });
  cleanups.push(cleanup);
  return { first, second, cleanup };
}

for (const [backend, createHarness] of [
  ["SQLite", sqliteHarness],
  ["Markdown", markdownHarness],
] as const) {
  describe(`${backend} durable reminder delivery`, { timeout: 30_000 }, () => {
    it("allows owner takeover only at expiry and supports renew/release", () => {
      const { first, second } = createHarness();
      let now = START;
      const clock = () => new Date(now);
      const ownerA = new ReminderDeliveryService(first, { now: clock });
      const ownerB = new ReminderDeliveryService(second, { now: clock });

      expect(ownerA.acquireOwner("owner-a").acquired).toBe(true);
      now += REMINDER_OWNER_LEASE_DURATION_MS - 1;
      expect(ownerB.acquireOwner("owner-b").acquired).toBe(false);
      expect(ownerA.renewOwner("owner-a").acquired).toBe(true);
      now += REMINDER_OWNER_LEASE_DURATION_MS - 1;
      expect(ownerB.acquireOwner("owner-b").acquired).toBe(false);
      now += 1;
      expect(ownerB.acquireOwner("owner-b").acquired).toBe(true);
      expect(ownerA.releaseOwner("owner-a").released).toBe(false);
      expect(ownerB.releaseOwner("owner-b").released).toBe(true);
    });

    it("normalizes offset input and recovers the owner's committed claim response", () => {
      const { first, second } = createHarness();
      first.insertTask(task());
      const clock = () => new Date(START);
      const firstOwner = new ReminderDeliveryService(first, { now: clock });
      const secondClient = new ReminderDeliveryService(second, { now: clock });
      firstOwner.acquireOwner("shared-owner");

      const firstClaim = firstOwner.claimDue("shared-owner").occurrences;
      const racingClaim = secondClient.claimDue("shared-owner").occurrences;
      expect(firstClaim).toHaveLength(1);
      expect(firstClaim[0]).toMatchObject({
        scheduledAt: "2026-11-01T05:30:00.000Z",
        attempts: 1,
        status: "claimed",
      });
      expect(racingClaim).toEqual(firstClaim);
      expect(racingClaim[0].attempts).toBe(1);
      expect(firstClaim[0].id).toBe("reminder-task@2026-11-01T05:30:00.000Z");
    });

    it("returns active owner claims before filling the remainder with new claims", () => {
      const { first } = createHarness();
      first.insertTask(task({ id: "first-due" }));
      first.insertTask(task({ id: "second-due", remindAt: "2026-11-01T05:15:00.000Z" }));
      const owner = new ReminderDeliveryService(first, { now: () => new Date(START) });
      owner.acquireOwner("owner-a");

      const committed = owner.claimDue("owner-a", 1).occurrences[0];
      const recovered = owner.claimDue("owner-a", 2).occurrences;

      expect(recovered).toHaveLength(2);
      expect(recovered[0]).toEqual(committed);
      expect(recovered.map((occurrence) => occurrence.attempts)).toEqual([1, 1]);
      expect(new Set(recovered.map((occurrence) => occurrence.id)).size).toBe(2);
    });

    it("retries failures with bounded backoff and recovers a crashed claim", () => {
      const { first, second } = createHarness();
      first.insertTask(task());
      let now = START;
      const clock = () => new Date(now);
      const ownerA = new ReminderDeliveryService(first, { now: clock });
      const ownerB = new ReminderDeliveryService(second, { now: clock });
      ownerA.acquireOwner("owner-a");
      const initial = ownerA.claimDue("owner-a").occurrences[0];

      const failed = ownerA.failed(initial.id, "owner-a", ` provider\n${"x".repeat(1500)} `);
      expect(failed).toMatchObject({ status: "pending", attempts: 1 });
      expect(failed.lastError).not.toContain("\n");
      expect(failed.lastError!.length).toBeLessThanOrEqual(1000);
      now += 29_999;
      expect(ownerA.claimDue("owner-a").occurrences).toEqual([]);
      now += 1;
      const retried = ownerA.claimDue("owner-a").occurrences[0];
      expect(retried.attempts).toBe(2);

      // Simulate owner A crashing with both its lease and claim left behind.
      now += REMINDER_OWNER_LEASE_DURATION_MS;
      expect(ownerB.acquireOwner("owner-b").acquired).toBe(true);
      const recovered = ownerB.claimDue("owner-b").occurrences;
      expect(recovered).toHaveLength(1);
      expect(recovered[0]).toMatchObject({ attempts: 3, claimOwner: "owner-b" });
    });

    it("keeps delivered audits, never reclaims them, and conditionally clears the task", () => {
      const { first, second } = createHarness();
      first.insertTask(task());
      const clock = () => new Date(START);
      const owner = new ReminderDeliveryService(first, { now: clock });
      owner.acquireOwner("owner-a");
      const occurrence = owner.claimDue("owner-a").occurrences[0];
      const delivered = owner.delivered(occurrence.id, "owner-a", "desktop");

      expect(delivered).toMatchObject({
        status: "delivered",
        deliveredChannel: "desktop",
        claimOwner: null,
      });
      expect(first.getTask("reminder-task")[0].remindAt).toBeNull();
      expect(owner.delivered(occurrence.id, "owner-a", "desktop")).toEqual(delivered);
      expect(
        new ReminderDeliveryService(second, { now: clock }).claimDue("owner-a").occurrences,
      ).toEqual([]);
      expect(owner.diagnostics().counts.delivered).toBe(1);

      first.updateTask("reminder-task", { remindAt: "2026-11-01T05:30:00.000Z" });
      owner.reconcile();
      expect(owner.diagnostics().occurrences).toEqual([
        expect.objectContaining({ id: occurrence.id, status: "delivered" }),
      ]);
    });

    it("reactivates exact cancelled intent with fresh retry state across task transitions", async () => {
      const { first } = createHarness();
      const tasks = new TaskService(first, new TagService(first));
      const created = await tasks.create({
        title: "Reactivated reminder",
        tags: [],
        remindAt: "2026-11-01T05:30:00.000Z",
      });
      const owner = new ReminderDeliveryService(first, { now: () => new Date(START) });
      owner.acquireOwner("owner-a");
      const initiallyClaimed = owner.claimDue("owner-a").occurrences[0];
      owner.failed(initiallyClaimed.id, "owner-a", "transient failure");

      await tasks.update(created.id, { remindAt: "2026-11-01T07:00:00.000Z" });
      await tasks.update(created.id, { remindAt: "2026-11-01T05:30:00.000Z" });
      let exact = owner
        .diagnostics()
        .occurrences.find((occurrence) => occurrence.id === initiallyClaimed.id)!;
      expect(exact).toMatchObject({
        status: "pending",
        attempts: 0,
        nextAttemptAt: "2026-11-01T05:30:00.000Z",
        claimOwner: null,
        claimExpiresAt: null,
        lastError: null,
      });

      await tasks.complete(created.id, { createNextOccurrence: false });
      expect(
        owner.diagnostics().occurrences.find((occurrence) => occurrence.id === exact.id)?.status,
      ).toBe("cancelled");
      await tasks.uncomplete(created.id);
      exact = owner.diagnostics().occurrences.find((occurrence) => occurrence.id === exact.id)!;
      expect(exact).toMatchObject({ status: "pending", attempts: 0, lastError: null });

      const snapshot = (await tasks.get(created.id))!;
      await tasks.delete(created.id);
      expect(
        owner.diagnostics().occurrences.find((occurrence) => occurrence.id === exact.id)?.status,
      ).toBe("cancelled");
      await tasks.restoreTask(snapshot);
      expect(
        owner.diagnostics().occurrences.find((occurrence) => occurrence.id === exact.id),
      ).toMatchObject({ status: "pending", attempts: 0, lastError: null });
    });

    it("cancels stale edits/deletes/completions and never clears an edited reminder", () => {
      const { first } = createHarness();
      first.insertTask(task());
      const clock = () => new Date(START);
      const owner = new ReminderDeliveryService(first, { now: clock });
      owner.acquireOwner("owner-a");
      const claimed = owner.claimDue("owner-a").occurrences[0];

      first.updateTask("reminder-task", { remindAt: "2026-11-01T07:00:00.000Z" });
      owner.delivered(claimed.id, "owner-a", "desktop");
      expect(first.getTask("reminder-task")[0].remindAt).toBe("2026-11-01T07:00:00.000Z");

      owner.reconcile();
      expect(owner.diagnostics().occurrences).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ scheduledAt: "2026-11-01T07:00:00.000Z", status: "pending" }),
        ]),
      );
      first.updateTask("reminder-task", { status: "completed" });
      owner.reconcile();
      expect(
        owner
          .diagnostics()
          .occurrences.find((occurrence) => occurrence.scheduledAt === "2026-11-01T07:00:00.000Z")
          ?.status,
      ).toBe("cancelled");

      first.insertTask(task({ id: "deleted-task", remindAt: "2026-11-01T05:00:00.000Z" }));
      owner.reconcile();
      first.deleteTask("deleted-task");
      owner.reconcile();
      expect(
        owner.diagnostics().occurrences.find((occurrence) => occurrence.taskId === "deleted-task")
          ?.status,
      ).toBe("cancelled");
    });
  });
}

function terminalHistoryRows(): ReminderOccurrenceRow[] {
  const rows: ReminderOccurrenceRow[] = [];
  for (let index = 0; index < REMINDER_TERMINAL_AUDIT_MAX_ROWS + 2; index += 1) {
    const scheduledAt = new Date(
      Date.parse("2025-01-01T00:00:00.000Z") + index * 60_000,
    ).toISOString();
    const taskId = `audit-${index}`;
    rows.push({
      id: reminderOccurrenceId(taskId, scheduledAt),
      taskId,
      scheduledAt,
      status: "cancelled",
      claimOwner: null,
      claimExpiresAt: null,
      attempts: 1,
      nextAttemptAt: scheduledAt,
      deliveredAt: null,
      deliveredChannel: null,
      lastError: "retained audit",
      createdAt: scheduledAt,
      updatedAt: index === 0 ? "2026-01-01T00:00:00.000Z" : "2026-10-31T00:00:00.000Z",
    });
  }
  const scheduledAt = "2026-11-01T05:30:00.000Z";
  rows.push({
    id: reminderOccurrenceId("protected-intent", scheduledAt),
    taskId: "protected-intent",
    scheduledAt,
    status: "delivered",
    claimOwner: null,
    claimExpiresAt: null,
    attempts: 1,
    nextAttemptAt: scheduledAt,
    deliveredAt: "2026-10-31T12:00:00.000Z",
    deliveredChannel: "desktop",
    lastError: null,
    createdAt: "2026-10-31T12:00:00.000Z",
    updatedAt: "2026-10-31T12:00:00.000Z",
  });
  return rows;
}

describe("reminder terminal audit retention", { timeout: 30_000 }, () => {
  it("compacts SQLite terminal audits by age/count while preserving current task intent", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "junban-reminder-retention-sqlite-"));
    const sqlite = new Database(path.join(directory, "junban.db"));
    try {
      sqlite.pragma("foreign_keys = ON");
      const db = drizzle(sqlite, { schema });
      migrate(db, { migrationsFolder });
      const storage = new SQLiteBackend(db);
      storage.insertTask(task({ id: "protected-intent" }));
      const insert = sqlite.prepare(`
        INSERT INTO reminder_occurrences (
          id, task_id, scheduled_at, status, claim_owner, claim_expires_at, attempts,
          next_attempt_at, delivered_at, delivered_channel, last_error, created_at, updated_at
        ) VALUES (
          @id, @taskId, @scheduledAt, @status, @claimOwner, @claimExpiresAt, @attempts,
          @nextAttemptAt, @deliveredAt, @deliveredChannel, @lastError, @createdAt, @updatedAt
        )
      `);
      sqlite.transaction((rows: ReminderOccurrenceRow[]) => {
        for (const row of rows) insert.run(row);
      })(terminalHistoryRows());

      const result = storage.reconcileReminderOccurrences("2026-11-01T05:30:00.000Z");
      const diagnostics = storage.getReminderDeliveryDiagnostics("2026-11-01T05:30:00.000Z");
      expect(result.compacted).toBe(2);
      expect(diagnostics.counts.cancelled).toBe(REMINDER_TERMINAL_AUDIT_MAX_ROWS);
      expect(diagnostics.occurrences).toContainEqual(
        expect.objectContaining({ taskId: "protected-intent", status: "delivered" }),
      );
    } finally {
      sqlite.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("compacts and byte-bounds Markdown history while preserving current task intent", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "junban-reminder-retention-markdown-"));
    cleanups.push(() => fs.rmSync(directory, { recursive: true, force: true }));
    const seed = new MarkdownBackend(directory);
    seed.initialize();
    seed.insertTask(task({ id: "protected-intent" }));
    fs.writeFileSync(
      path.join(directory, "_reminders.yaml"),
      JSON.stringify({ version: 2, occurrences: terminalHistoryRows() }),
      { mode: 0o600 },
    );
    const storage = new MarkdownBackend(directory);
    storage.initialize();

    const result = storage.reconcileReminderOccurrences("2026-11-01T05:30:00.000Z");
    const diagnostics = storage.getReminderDeliveryDiagnostics("2026-11-01T05:30:00.000Z");
    expect(result.compacted).toBe(2);
    expect(diagnostics.counts.cancelled).toBe(REMINDER_TERMINAL_AUDIT_MAX_ROWS);
    expect(diagnostics.occurrences).toContainEqual(
      expect.objectContaining({ taskId: "protected-intent", status: "delivered" }),
    );
    expect(fs.statSync(path.join(directory, "_reminders.yaml")).size).toBeLessThanOrEqual(
      MARKDOWN_REMINDER_AGGREGATE_MAX_BYTES,
    );
  });
});
