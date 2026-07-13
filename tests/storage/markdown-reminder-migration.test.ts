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
import { MARKDOWN_REMINDER_AGGREGATE_MAX_BYTES } from "../../src/storage/reminder-retention.js";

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

describe("Markdown reminder aggregate migration and recovery", { timeout: 30_000 }, () => {
  it("renews the constant-size lease without rewriting occurrence history", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "junban-reminder-lease-split-"));
    cleanupPaths.push(directory);
    const metrics: Array<{ entries: number; payloadBytes: number; stateBytes: number }> = [];
    const markdown = new MarkdownBackend(directory, true, {
      onTransactionMetrics: (sample) => metrics.push(sample),
    });
    markdown.initialize();
    markdown.insertTask(task());
    markdown.reconcileReminderOccurrences("2026-07-13T10:01:00.000Z");
    markdown.acquireReminderDeliveryLease(
      "renewing-owner",
      "2026-07-13T10:01:00.000Z",
      "2026-07-13T10:02:30.000Z",
    );

    const historyPath = path.join(directory, "_reminders.yaml");
    const leasePath = path.join(directory, "_reminder_lease.yaml");
    const historyBefore = fs.readFileSync(historyPath);
    metrics.length = 0;
    markdown.renewReminderDeliveryLease(
      "renewing-owner",
      "2026-07-13T10:01:30.000Z",
      "2026-07-13T10:03:00.000Z",
    );

    expect(fs.readFileSync(historyPath)).toEqual(historyBefore);
    expect(fs.readFileSync(historyPath, "utf8")).toContain("version: 2");
    expect(fs.readFileSync(historyPath, "utf8")).not.toContain("lease:");
    expect(fs.readFileSync(leasePath, "utf8")).toContain("version: 1");
    expect(metrics.at(-1)?.payloadBytes).toBeLessThan(historyBefore.byteLength);

    const reloaded = new MarkdownBackend(directory);
    reloaded.initialize();
    expect(reloaded.getReminderDeliveryDiagnostics("2026-07-13T10:01:30.000Z").lease).toMatchObject(
      {
        ownerId: "renewing-owner",
        expiresAt: "2026-07-13T10:03:00.000Z",
      },
    );
  });

  it("atomically splits a legacy aggregate lease on its next renewal", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "junban-reminder-lease-legacy-"));
    cleanupPaths.push(directory);
    fs.writeFileSync(
      path.join(directory, "_reminders.yaml"),
      JSON.stringify({
        version: 1,
        lease: {
          scope: "global",
          ownerId: "legacy-owner",
          expiresAt: "2026-07-13T10:02:30.000Z",
          createdAt: "2026-07-13T10:01:00.000Z",
          updatedAt: "2026-07-13T10:01:00.000Z",
        },
        occurrences: [],
      }),
      { mode: 0o600 },
    );

    const markdown = new MarkdownBackend(directory);
    markdown.initialize();
    markdown.renewReminderDeliveryLease(
      "legacy-owner",
      "2026-07-13T10:01:30.000Z",
      "2026-07-13T10:03:00.000Z",
    );

    expect(fs.existsSync(path.join(directory, "_reminders.yaml"))).toBe(false);
    expect(fs.readFileSync(path.join(directory, "_reminder_lease.yaml"), "utf8")).toContain(
      "legacy-owner",
    );
  });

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
    expect(report.source.inventory).toMatchObject({
      reminderOccurrences: 1,
      reminderDeliveryLeases: 1,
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

  it("rejects an oversized reminder aggregate before parsing or rewriting it", () => {
    const vault = fs.mkdtempSync(path.join(os.tmpdir(), "junban-reminder-oversized-"));
    cleanupPaths.push(vault);
    const aggregatePath = path.join(vault, "_reminders.yaml");
    fs.writeFileSync(aggregatePath, Buffer.alloc(MARKDOWN_REMINDER_AGGREGATE_MAX_BYTES + 1, 0x20));
    const before = fs.statSync(aggregatePath).size;

    expect(() => new MarkdownBackend(vault).initialize()).toThrow(/aggregate.*exceeds.*bytes/i);
    expect(fs.statSync(aggregatePath).size).toBe(before);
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
