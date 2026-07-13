import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import * as schema from "../../src/db/schema.js";
import { MarkdownBackend } from "../../src/storage/markdown-backend.js";
import { migrateMarkdownToSqlite } from "../../src/storage/markdown-to-sqlite-migration.js";
import { SQLiteBackend } from "../../src/storage/sqlite-backend.js";
import type { TaskRow } from "../../src/storage/interface.js";

const cleanupPaths: string[] = [];
afterEach(() => {
  for (const target of cleanupPaths.splice(0)) {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

function task(): TaskRow {
  return {
    id: "migration-reminder",
    title: "Migrate reminder state",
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
    remindAt: "2026-07-13T10:00:00.000Z",
    estimatedMinutes: null,
    actualMinutes: null,
    deadline: null,
    isSomeday: false,
    sectionId: null,
    dreadLevel: null,
    sortOrder: 0,
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
  };
}

describe("Markdown reminder aggregate migration and recovery", () => {
  it("migrates occurrence and live lease state to SQLite with full fidelity", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "junban-reminder-migration-"));
    cleanupPaths.push(directory);
    const vault = path.join(directory, "vault");
    const destination = path.join(directory, "junban.db");
    const markdown = new MarkdownBackend(vault);
    markdown.initialize();
    markdown.insertTask(task());
    markdown.reconcileReminderOccurrences("2026-07-13T10:01:00.000Z");
    markdown.acquireReminderDeliveryLease(
      "migration-owner",
      "2026-07-13T10:01:00.000Z",
      "2026-07-13T10:02:30.000Z",
    );
    const claimed = markdown.claimDueReminderOccurrences(
      "migration-owner",
      "2026-07-13T10:01:00.000Z",
      "2026-07-13T10:02:30.000Z",
      10,
    ).occurrences[0];
    markdown.failReminderOccurrence(
      claimed.id,
      "migration-owner",
      "2026-07-13T10:01:10.000Z",
      "2026-07-13T10:01:40.000Z",
      "temporary failure",
    );
    const sourceState = markdown.getReminderDeliveryDiagnostics("2026-07-13T10:01:10.000Z");

    const report = migrateMarkdownToSqlite({ source: vault, destination });
    expect(report.validation).toMatchObject({
      sourceStable: true,
      inventoryMatch: true,
      checksumMatch: true,
      sqliteIntegrity: "ok",
      foreignKeyViolations: 0,
    });

    const sqlite = new Database(destination, { readonly: true });
    try {
      const storage = new SQLiteBackend(drizzle(sqlite, { schema }));
      expect(storage.getReminderDeliveryDiagnostics("2026-07-13T10:01:10.000Z")).toEqual(
        sourceState,
      );
    } finally {
      sqlite.close();
    }
  });

  it("fails closed on an invalid aggregate without rewriting recovery evidence", () => {
    const vault = fs.mkdtempSync(path.join(os.tmpdir(), "junban-reminder-invalid-"));
    cleanupPaths.push(vault);
    const aggregatePath = path.join(vault, "_reminders.yaml");
    const invalid = "version: 1\nlease: null\noccurrences:\n  - id: forged\n";
    fs.writeFileSync(aggregatePath, invalid);

    const markdown = new MarkdownBackend(vault);
    expect(() => markdown.initialize()).toThrow(/reminder aggregate|validation/i);
    expect(fs.readFileSync(aggregatePath, "utf8")).toBe(invalid);
  });

  it("rejects a case-fold-equivalent aggregate occupant", () => {
    const vault = fs.mkdtempSync(path.join(os.tmpdir(), "junban-reminder-case-"));
    cleanupPaths.push(vault);
    fs.writeFileSync(
      path.join(vault, "_REMINDERS.yaml"),
      "version: 1\nlease: null\noccurrences: []\n",
    );
    const markdown = new MarkdownBackend(vault, true, { caseInsensitivePaths: true });
    expect(() => markdown.initialize()).toThrow(/case-fold-equivalent/i);
  });
});
