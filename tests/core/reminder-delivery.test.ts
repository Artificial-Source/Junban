import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, describe, expect, it } from "vitest";
import * as schema from "../../src/db/schema.js";
import { EventBus } from "../../src/core/event-bus.js";
import { TagService } from "../../src/core/tags.js";
import { TaskService } from "../../src/core/tasks.js";
import { SQLiteBackend } from "../../src/storage/sqlite-backend.js";

const migrationsFolder = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../src/db/migrations",
);
const databases: Database.Database[] = [];
afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

function services() {
  const sqlite = new Database(":memory:");
  databases.push(sqlite);
  sqlite.pragma("foreign_keys = ON");
  const database = drizzle(sqlite, { schema });
  migrate(database, { migrationsFolder });
  const storage = new SQLiteBackend(database);
  const events = new EventBus();
  const tags = new TagService(storage);
  return { storage, tasks: new TaskService(storage, tags, events) };
}

describe("task reminder occurrence semantics", () => {
  it("normalizes offset/DST reminder input and materializes it with task creation", async () => {
    const { storage, tasks } = services();
    const created = await tasks.create({
      title: "DST reminder",
      tags: [],
      remindAt: "2026-11-01T01:30:00-04:00",
    });

    expect(created.remindAt).toBe("2026-11-01T05:30:00.000Z");
    expect(storage.getReminderDeliveryDiagnostics("2026-07-13T00:00:00.000Z").occurrences).toEqual([
      expect.objectContaining({
        taskId: created.id,
        scheduledAt: "2026-11-01T05:30:00.000Z",
        status: "pending",
      }),
    ]);
  });

  it("creates a new deterministic occurrence for snooze/edit and retains the cancelled audit", async () => {
    const { storage, tasks } = services();
    const created = await tasks.create({
      title: "Snooze",
      tags: [],
      remindAt: "2026-07-13T10:00:00.000Z",
    });
    await tasks.update(created.id, { remindAt: "2026-07-13T10:30:00.000Z" });

    const occurrences = storage.getReminderDeliveryDiagnostics(
      "2026-07-13T09:00:00.000Z",
    ).occurrences;
    expect(occurrences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          scheduledAt: "2026-07-13T10:00:00.000Z",
          status: "cancelled",
        }),
        expect.objectContaining({
          scheduledAt: "2026-07-13T10:30:00.000Z",
          status: "pending",
        }),
      ]),
    );
  });

  it("cancels the completed occurrence and safely materializes shifted recurrence", async () => {
    const { storage, tasks } = services();
    const created = await tasks.create({
      title: "Recurring reminder",
      tags: [],
      dueDate: "2026-11-01T06:30:00.000Z",
      remindAt: "2026-11-01T05:30:00.000Z",
      recurrence: "daily",
    });
    await tasks.complete(created.id);

    const occurrences = storage.getReminderDeliveryDiagnostics(
      "2026-07-13T00:00:00.000Z",
    ).occurrences;
    expect(occurrences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          taskId: created.id,
          scheduledAt: "2026-11-01T05:30:00.000Z",
          status: "cancelled",
        }),
        expect.objectContaining({
          scheduledAt: "2026-11-02T05:30:00.000Z",
          status: "pending",
        }),
      ]),
    );
  });
});
