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
import { MarkdownBackend } from "../../src/storage/markdown-backend.js";
import { SQLiteBackend } from "../../src/storage/sqlite-backend.js";
import type { IStorage, TaskRow } from "../../src/storage/interface.js";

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
  describe(`${backend} durable reminder delivery`, () => {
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

    it("normalizes offset input and replays an active claim only to the same owner", () => {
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
      expect(racingClaim[0]).toMatchObject({ attempts: 1, claimOwner: "shared-owner" });
      expect(firstClaim[0].id).toBe("reminder-task@2026-11-01T05:30:00.000Z");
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
