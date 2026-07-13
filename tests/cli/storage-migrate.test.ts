import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../src/db/schema.js";
import { MarkdownBackend } from "../../src/storage/markdown-backend.js";
import { SQLiteBackend } from "../../src/storage/sqlite-backend.js";
import {
  cleanupInterruptedMarkdownMigration,
  isPathContained,
  migrateMarkdownToSqlite,
} from "../../src/storage/markdown-to-sqlite-migration.js";
import { resolveMigrationDestination } from "../../src/cli/commands/storage.js";
import type { IStorage, TaskRow } from "../../src/storage/interface.js";

const temporaryPaths: string[] = [];
const now = "2026-07-13T12:00:00.000Z";

function temporaryDirectory(prefix: string): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temporaryPaths.push(directory);
  return directory;
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const temporaryPath of temporaryPaths.splice(0)) {
    fs.rmSync(temporaryPath, { recursive: true, force: true });
  }
});

function task(overrides: Partial<TaskRow>): TaskRow {
  return {
    id: "task-parent",
    title: "Parent recurring task",
    description: "Full Markdown description",
    status: "pending",
    priority: 1,
    dueDate: "2026-07-14T00:00:00.000Z",
    dueTime: false,
    completedAt: null,
    projectId: "project-child",
    recurrence: "FREQ=DAILY",
    recurrenceSourceId: null,
    parentId: null,
    remindAt: "2026-07-14T08:00:00.000Z",
    estimatedMinutes: 25,
    actualMinutes: null,
    deadline: "2026-07-15T00:00:00.000Z",
    isSomeday: false,
    sectionId: "section-1",
    dreadLevel: 2,
    sortOrder: 3,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function createCompleteMarkdownVault(vault: string): MarkdownBackend {
  const source = new MarkdownBackend(vault);
  source.initialize();
  source.insertProject({
    id: "project-parent",
    name: "Parent project",
    color: "#111111",
    icon: "folder",
    parentId: null,
    isFavorite: true,
    viewStyle: "board",
    sortOrder: 1,
    archived: false,
    createdAt: now,
  });
  source.insertProject({
    id: "project-child",
    name: "Child project",
    color: "#222222",
    icon: null,
    parentId: "project-parent",
    isFavorite: false,
    viewStyle: "calendar",
    sortOrder: 2,
    archived: false,
    createdAt: now,
  });
  source.insertTag({ id: "tag-1", name: "important", color: "#ff0000" });
  source.insertSection({
    id: "section-1",
    projectId: "project-child",
    name: "Doing",
    sortOrder: 4,
    isCollapsed: true,
    createdAt: now,
  });
  source.insertTask(task({}));
  source.insertTask(
    task({
      id: "task-child",
      title: "Generated subtask",
      description: null,
      status: "completed",
      completedAt: "2026-07-13T13:00:00.000Z",
      recurrence: null,
      recurrenceSourceId: "task-parent",
      parentId: "task-parent",
      actualMinutes: 20,
      sortOrder: 5,
    }),
  );
  source.insertTaskTag("task-child", "tag-1");
  source.savePluginSettings("pomodoro", '{"minutes":25}');
  source.setPluginPermissions("pomodoro", ["task:read", "task:write"]);
  source.setAppSetting("theme", "dark");
  source.setAppSetting("ai_provider", "openai");
  source.setAppSetting("ai_model", "gpt-test");
  source.insertChatMessage({
    id: 42,
    sessionId: "session-1",
    role: "user",
    content: "Original question",
    toolCallId: null,
    toolCalls: null,
    createdAt: now,
  });
  source.insertChatMessage({
    sessionId: "session-1",
    role: "assistant",
    content: "Original answer",
    toolCallId: "call-1",
    toolCalls: '[{"id":"call-1"}]',
    createdAt: "2026-07-13T12:01:00.000Z",
  });
  source.renameChatSession("session-1", "Migration chat");
  source.insertTemplate({
    id: "template-1",
    name: "Template",
    title: "Template title",
    description: "Template description",
    priority: 2,
    tags: '["important"]',
    projectId: "project-child",
    recurrence: "FREQ=WEEKLY",
    sortOrder: 6,
    createdAt: now,
    updatedAt: now,
  });
  source.insertTaskComment({
    id: "comment-1",
    taskId: "task-child",
    content: "Keep this comment",
    createdAt: now,
    updatedAt: now,
  });
  source.insertTaskActivity({
    id: "activity-1",
    taskId: "task-child",
    action: "completed",
    field: "status",
    oldValue: "pending",
    newValue: "completed",
    createdAt: now,
  });
  source.insertTaskRelation({
    taskId: "task-parent",
    relatedTaskId: "task-child",
    type: "blocks",
  });
  source.upsertDailyStat({
    id: "stat-1",
    date: "2026-07-13",
    tasksCompleted: 1,
    tasksCreated: 2,
    minutesTracked: 20,
    streak: 7,
    createdAt: now,
  });
  source.insertAiMemory({
    id: "memory-1",
    content: "Prefer short answers",
    category: "preference",
    createdAt: now,
    updatedAt: now,
  });

  // Empty sessions have no public domain row and no SQLite table; retain one
  // physical characterization fixture so the report states this exact omission.
  fs.writeFileSync(
    path.join(vault, "_chat", "empty-session.yaml"),
    "sessionId: empty-session\nmessages: []\n",
    { mode: 0o600 },
  );
  return source;
}

function vaultState(
  vault: string,
): Record<string, { content: string; mode: number; mtimeMs: number }> {
  const state: Record<string, { content: string; mode: number; mtimeMs: number }> = {};
  const visit = (directory: string): void => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(fullPath);
      else if (entry.isFile()) {
        const stats = fs.statSync(fullPath);
        state[path.relative(vault, fullPath)] = {
          content: fs.readFileSync(fullPath, "utf8"),
          mode: stats.mode & 0o7777,
          mtimeMs: stats.mtimeMs,
        };
      }
    }
  };
  visit(vault);
  return state;
}

function openDestination(destination: string): { sqlite: Database.Database; storage: IStorage } {
  const sqlite = new Database(destination, { readonly: true, fileMustExist: true });
  const db = drizzle(sqlite, { schema });
  return { sqlite, storage: new SQLiteBackend(db) };
}

describe("dedicated Markdown-to-SQLite migration", () => {
  it("round-trips every persisted category with relations, timestamps, and checksums intact", () => {
    const root = temporaryDirectory("junban-storage-migrate-");
    const vault = path.join(root, "vault");
    const destinationDirectory = path.join(root, "private-destination");
    fs.mkdirSync(destinationDirectory, { mode: 0o755 });
    const destination = path.join(destinationDirectory, "junban.db");
    const source = createCompleteMarkdownVault(vault);
    if (process.platform !== "win32") fs.chmodSync(path.join(vault, "_tags.yaml"), 0o644);
    const before = vaultState(vault);
    const pluginUpdatedAt = source.loadPluginSettings("pomodoro")!.updatedAt;
    const themeUpdatedAt = source.getAppSetting("theme")!.updatedAt;

    const report = migrateMarkdownToSqlite({ source: vault, destination });

    expect(report.status).toBe("migrated");
    expect(report.validation).toEqual({
      sourceStable: true,
      inventoryMatch: true,
      checksumMatch: true,
      sqliteIntegrity: "ok",
      foreignKeyViolations: 0,
    });
    expect(report.source.checksum).toBe(report.destination.checksum);
    expect(report.source.inventory).toMatchObject({
      tasks: 2,
      projects: 2,
      tags: 1,
      taskTags: 1,
      pluginSettings: 1,
      appSettings: 4,
      chatSessions: 1,
      chatMessages: 2,
      pluginPermissions: 1,
      templates: 1,
      sections: 1,
      taskComments: 1,
      taskActivity: 1,
      taskRelations: 1,
      dailyStats: 1,
      aiMemories: 1,
    });
    expect(report.synthesized).toEqual({
      chatMessageIds: 1,
      pluginPermissionTimestamps: 1,
    });
    expect(report.emptyChatSessionsNotRepresentable).toBe(1);
    expect(vaultState(vault)).toEqual(before);

    const { sqlite, storage } = openDestination(destination);
    expect(storage.listTasks()).toEqual(expect.arrayContaining(source.listTasks()));
    expect(storage.listProjects()).toEqual(expect.arrayContaining(source.listProjects()));
    expect(storage.listTags()).toEqual(source.listTags());
    expect(storage.listAllTaskTags()).toEqual(source.listAllTaskTags());
    expect(storage.listSections("project-child")).toEqual(source.listSections("project-child"));
    expect(storage.listTemplates()).toEqual(source.listTemplates());
    expect(storage.listTaskComments("task-child")).toEqual(source.listTaskComments("task-child"));
    expect(storage.listTaskActivity("task-child")).toEqual(source.listTaskActivity("task-child"));
    expect(storage.listTaskRelations()).toEqual(source.listTaskRelations());
    expect(storage.listDailyStats("0000", "9999")).toEqual(source.listDailyStats("0000", "9999"));
    expect(storage.listAiMemories()).toEqual(source.listAiMemories());
    expect(storage.getPluginPermissions("pomodoro")).toEqual(
      source.getPluginPermissions("pomodoro"),
    );
    expect(storage.loadPluginSettings("pomodoro")).toEqual({
      pluginId: "pomodoro",
      settings: '{"minutes":25}',
      updatedAt: pluginUpdatedAt,
    });
    expect(storage.getAppSetting("theme")?.updatedAt).toBe(themeUpdatedAt);
    expect(storage.listChatMessages("session-1")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 42, content: "Original question" }),
        expect.objectContaining({ id: 1, content: "Original answer" }),
      ]),
    );
    expect(storage.listChatSessions()[0].title).toBe("Migration chat");
    sqlite.close();

    if (process.platform !== "win32") {
      expect(fs.statSync(destination).mode & 0o7777).toBe(0o600);
      expect(fs.statSync(destinationDirectory).mode & 0o7777).toBe(0o700);
    }
    expect(fs.existsSync(`${destination}-wal`)).toBe(false);
    expect(fs.existsSync(`${destination}-shm`)).toBe(false);
  });

  it("dry-runs without creating destination files", () => {
    const root = temporaryDirectory("junban-storage-migrate-dry-");
    const vault = path.join(root, "vault");
    createCompleteMarkdownVault(vault);
    const destination = path.join(root, "dry.db");

    const report = migrateMarkdownToSqlite({ source: vault, destination, dryRun: true });

    expect(report.status).toBe("dry-run");
    expect(report.destination.published).toBe(false);
    expect(report.validation.sqliteIntegrity).toBe("planned");
    expect(fs.existsSync(destination)).toBe(false);
    expect(fs.readdirSync(root).some((entry) => entry.includes("junban-migrate"))).toBe(false);
  });

  it("uses an uncapped reader even when a safely injected ceiling marks the source over-limit", () => {
    const root = temporaryDirectory("junban-storage-migrate-over-limit-");
    const vault = path.join(root, "vault");
    createCompleteMarkdownVault(vault);
    const destination = path.join(root, "over-limit.db");

    const report = migrateMarkdownToSqlite({
      source: vault,
      destination,
      sourceBackendOptions: { recognizedFileCeilingForTests: 1 },
    });

    expect(report.source.overMarkdownCeiling).toBe(true);
    expect(report.source.recognizedFiles).toBeGreaterThan(1);
    expect(report.source.inventory.tasks).toBe(2);
    expect(report.destination.uncapped).toBe(true);
    expect(fs.existsSync(destination)).toBe(true);
  });

  it("refuses an existing destination and leaves its bytes unchanged", () => {
    const root = temporaryDirectory("junban-storage-migrate-existing-");
    const vault = path.join(root, "vault");
    createCompleteMarkdownVault(vault);
    const destination = path.join(root, "existing.db");
    fs.writeFileSync(destination, "existing data", { mode: 0o600 });

    expect(() => migrateMarkdownToSqlite({ source: vault, destination })).toThrow(
      /destination SQLite data already exists/,
    );
    expect(fs.readFileSync(destination, "utf8")).toBe("existing data");
  });

  it("does not replace a destination that appears at the atomic publication boundary", () => {
    const root = temporaryDirectory("junban-storage-migrate-race-");
    const vault = path.join(root, "vault");
    createCompleteMarkdownVault(vault);
    const destination = path.join(root, "raced.db");

    expect(() =>
      migrateMarkdownToSqlite({
        source: vault,
        destination,
        onPhase: (phase) => {
          if (phase === "source-reverified") {
            fs.writeFileSync(destination, "racing destination", { mode: 0o600 });
          }
        },
      }),
    ).toThrow(/destination SQLite data already exists/);
    expect(fs.readFileSync(destination, "utf8")).toBe("racing destination");
    expect(fs.readdirSync(root).some((entry) => entry.includes("junban-migrate"))).toBe(false);
  });

  it("removes temporary data after an injected pre-publication failure", () => {
    const root = temporaryDirectory("junban-storage-migrate-failure-");
    const vault = path.join(root, "vault");
    createCompleteMarkdownVault(vault);
    const destination = path.join(root, "failed.db");

    expect(() =>
      migrateMarkdownToSqlite({
        source: vault,
        destination,
        onPhase: (phase) => {
          if (phase === "copied") throw new Error("injected copy failure");
        },
      }),
    ).toThrow("injected copy failure");
    expect(fs.existsSync(destination)).toBe(false);
    expect(fs.readdirSync(root).some((entry) => entry.includes("junban-migrate"))).toBe(false);
  });

  it("cleans authenticated temporary data left by a crashed migration", () => {
    const root = temporaryDirectory("junban-storage-migrate-crash-");
    const vault = path.join(root, "vault");
    createCompleteMarkdownVault(vault);
    const destination = path.join(root, "crashed.db");
    const fixture = path.resolve("tests/fixtures/markdown-migration-crash.ts");

    const child = spawnSync(process.execPath, ["--import", "tsx", fixture, vault, destination], {
      encoding: "utf8",
    });
    expect(child.status, child.stderr).toBe(86);
    expect(fs.existsSync(destination)).toBe(false);
    expect(fs.readdirSync(root).some((entry) => entry.includes("junban-migrate"))).toBe(true);

    expect(cleanupInterruptedMarkdownMigration(destination)).toBe(1);
    expect(fs.readdirSync(root).some((entry) => entry.includes("junban-migrate"))).toBe(false);
  });

  it("handles case-insensitive Windows containment and explicit profile selection", () => {
    expect(
      isPathContained("C:\\Users\\Me\\Vault", "c:\\users\\me\\vault\\data.db", path.win32, true),
    ).toBe(true);
    expect(
      isPathContained("C:\\Users\\Me\\Vault", "C:\\Users\\Me\\data.db", path.win32, true),
    ).toBe(false);
    expect(resolveMigrationDestination({ source: "vault", profile: "daily" })).toBe(
      "./data/junban.db",
    );
    expect(() =>
      resolveMigrationDestination({ source: "vault", destination: "one.db", profile: "dev" }),
    ).toThrow(/either --destination or --profile/);
  });
});
