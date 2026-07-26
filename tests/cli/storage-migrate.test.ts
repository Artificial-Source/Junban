import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../src/db/schema.js";
import { MarkdownBackend } from "../../src/storage/markdown-backend.js";
import { SQLiteBackend } from "../../src/storage/sqlite-backend.js";
import {
  cleanupInterruptedMarkdownMigration,
  getMarkdownMigrationDurabilityStatus,
  isPathContained,
  migrateMarkdownToSqlite,
  verifyPublishedMarkdownMigration,
} from "../../src/storage/markdown-to-sqlite-migration.js";
import { PublishedDurabilityUnconfirmedError } from "../../src/core/errors.js";
import {
  migrationChecksum,
  prepareMigrationSnapshot,
} from "../../src/storage/migration-snapshot.js";
import {
  migrateStorage,
  reportPendingMigrationStorageStatus,
  resolveMigrationDestination,
} from "../../src/cli/commands/storage.js";
import type { IStorage, TaskRow } from "../../src/storage/interface.js";

const temporaryPaths: string[] = [];
const now = "2026-07-13T12:00:00.000Z";

async function waitForPath(targetPath: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!fs.existsSync(targetPath)) {
    if (child.exitCode !== null) {
      throw new Error(`migration holder exited before acquiring cutover lock (${child.exitCode})`);
    }
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${targetPath}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function childResult(child: ChildProcess): Promise<{ code: number | null; stderr: string }> {
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  const code =
    child.exitCode ?? (await new Promise<number | null>((resolve) => child.once("exit", resolve)));
  return { code, stderr };
}

function temporaryDirectory(prefix: string): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temporaryPaths.push(directory);
  return directory;
}

beforeEach(() => {
  const stateHome = temporaryDirectory("junban-storage-migrate-state-");
  vi.stubEnv(process.platform === "win32" ? "LOCALAPPDATA" : "XDG_STATE_HOME", stateHome);
});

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
  const receiptResult = JSON.stringify({
    version: 1,
    hasValue: true,
    value: {
      results: [task({ id: "deleted-task", title: "Deleted snapshot" })],
      deleteDelta: {
        taskRows: [task({ id: "deleted-task", title: "Deleted snapshot" })],
        tags: [{ id: "deleted-tag", name: "receipt-tag", color: "#123456" }],
        taskTags: [{ taskId: "deleted-task", tagId: "deleted-tag" }],
        comments: [
          {
            id: "deleted-comment",
            taskId: "deleted-task",
            content: "Exact receipt content",
            createdAt: now,
            updatedAt: now,
          },
        ],
        activity: [
          {
            id: "deleted-activity",
            taskId: "deleted-task",
            action: "updated",
            field: "title",
            oldValue: "Before",
            newValue: "Deleted snapshot",
            createdAt: now,
          },
        ],
        relations: [{ taskId: "deleted-task", relatedTaskId: "task-parent", type: "blocks" }],
        reminderOccurrences: [
          {
            before: {
              id: "deleted-reminder",
              taskId: "deleted-task",
              scheduledAt: now,
              status: "pending",
              claimOwner: null,
              claimExpiresAt: null,
              attempts: 1,
              nextAttemptAt: now,
              deliveredAt: null,
              deliveredChannel: null,
              lastError: "retry",
              createdAt: now,
              updatedAt: now,
            },
            after: {
              id: "deleted-reminder",
              taskId: "deleted-task",
              scheduledAt: now,
              status: "cancelled",
              claimOwner: null,
              claimExpiresAt: null,
              attempts: 1,
              nextAttemptAt: now,
              deliveredAt: null,
              deliveredChannel: null,
              lastError: "retry",
              createdAt: now,
              updatedAt: now,
            },
          },
        ],
      },
    },
  });
  source.insertOperationReceipt({
    operation: "tasks.bulkDelete",
    identity: "junban-1.1.123456789012345678901",
    identityVersion: 1,
    issuedAt: 1,
    fingerprint: "a".repeat(64),
    state: "committed",
    resultJson: receiptResult,
    resultBytes: Buffer.byteLength(receiptResult),
    reservedResultBytes: 0,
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

describe("dedicated Markdown-to-SQLite migration", { timeout: 20_000 }, () => {
  it("Windows storage durability migrates a real Markdown vault into SQLite", () => {
    const root = temporaryDirectory("junban-windows-storage-migrate-");
    const vault = path.join(root, "vault");
    const destination = path.join(root, "sqlite", "junban.db");
    const source = new MarkdownBackend(vault);
    source.initialize();
    source.setAppSetting("windows-storage-durability", "verified");

    const report = migrateMarkdownToSqlite({ source: vault, destination });

    expect(report.status).toBe("migrated");
    expect(report.validation.directorySync).toBe(
      process.platform === "win32" ? "unsupported" : "confirmed",
    );
    const { sqlite, storage } = openDestination(destination);
    try {
      expect(storage.getAppSetting("windows-storage-durability")?.value).toBe("verified");
    } finally {
      sqlite.close();
    }
  });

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
      directorySync: process.platform === "win32" ? "unsupported" : "confirmed",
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
      reminderOccurrences: 0,
      reminderDeliveryLeases: 0,
      operationReceipts: 1,
      operationReceiptAuthorities: 1,
    });
    expect(report.synthesized).toEqual({
      chatMessageIds: 1,
      pluginPermissionTimestamps: 1,
    });
    expect(report.emptyChatSessionsNotRepresentable).toBe(1);
    expect(vaultState(vault)).toEqual(before);

    const { sqlite, storage } = openDestination(destination);
    expect(storage.listTasks()).toEqual(source.listTasks());
    expect(storage.listProjects()).toEqual(source.listProjects());
    expect(storage.listTags()).toEqual(source.listTags());
    expect(storage.listAllTaskTags()).toEqual(source.listAllTaskTags());
    expect(storage.listSections("project-child")).toEqual(source.listSections("project-child"));
    expect(storage.listTemplates()).toEqual(source.listTemplates());
    expect(storage.listTaskComments("task-child")).toEqual(source.listTaskComments("task-child"));
    expect(storage.listTaskActivity("task-child")).toEqual(source.listTaskActivity("task-child"));
    expect(storage.listTaskRelations()).toEqual(source.listTaskRelations());
    expect(storage.listDailyStats("0000", "9999")).toEqual(source.listDailyStats("0000", "9999"));
    expect(storage.listAiMemories()).toEqual(source.listAiMemories());
    expect(storage.listOperationReceipts()).toEqual(source.listOperationReceipts());
    expect(storage.getOperationReceiptAuthority()).toEqual(source.getOperationReceiptAuthority());
    expect(storage.getPluginPermissions("pomodoro")).toEqual(
      source.getPluginPermissions("pomodoro"),
    );
    expect(storage.loadPluginSettings("pomodoro")).toEqual({
      pluginId: "pomodoro",
      settings: '{"minutes":25}',
      updatedAt: pluginUpdatedAt,
    });
    expect(storage.getAppSetting("theme")?.updatedAt).toBe(themeUpdatedAt);
    expect(storage.listChatMessages("session-1")).toEqual([
      {
        id: 42,
        sessionId: "session-1",
        role: "user",
        content: "Original question",
        toolCallId: null,
        toolCalls: null,
        createdAt: now,
      },
      {
        id: 43,
        sessionId: "session-1",
        role: "assistant",
        content: "Original answer",
        toolCallId: "call-1",
        toolCalls: '[{"id":"call-1"}]',
        createdAt: "2026-07-13T12:01:00.000Z",
      },
    ]);
    expect(storage.getLatestSessionId()).toEqual(source.getLatestSessionId());
    expect(storage.listChatSessions()[0].title).toBe("Migration chat");
    sqlite.close();

    if (process.platform !== "win32") {
      expect(fs.statSync(destination).mode & 0o7777).toBe(0o600);
      expect(fs.statSync(destinationDirectory).mode & 0o7777).toBe(0o700);
    }
    expect(fs.existsSync(`${destination}-wal`)).toBe(false);
    expect(fs.existsSync(`${destination}-shm`)).toBe(false);
  }, 20_000);

  it("preserves exact chat order and Markdown latest-session ties with mixed existing IDs", () => {
    const root = temporaryDirectory("junban-storage-migrate-chat-order-");
    const vault = path.join(root, "vault");
    const source = new MarkdownBackend(vault);
    source.initialize();
    for (const message of [
      {
        id: 10,
        sessionId: "session-a",
        role: "user",
        content: "a-first",
        toolCallId: null,
        toolCalls: null,
        createdAt: "2026-07-13T10:00:00.000Z",
      },
      {
        sessionId: "session-a",
        role: "assistant",
        content: "a-middle",
        toolCallId: null,
        toolCalls: null,
        createdAt: "2026-07-13T11:00:00.000Z",
      },
      {
        id: 30,
        sessionId: "session-a",
        role: "user",
        content: "a-last",
        toolCallId: null,
        toolCalls: null,
        createdAt: "2026-07-13T13:00:00.000Z",
      },
      {
        id: 5,
        sessionId: "session-b",
        role: "user",
        content: "b-first",
        toolCallId: null,
        toolCalls: null,
        createdAt: "2026-07-13T12:00:00.000Z",
      },
      {
        sessionId: "session-b",
        role: "assistant",
        content: "b-last",
        toolCallId: null,
        toolCalls: null,
        createdAt: "2026-07-13T13:00:00.000Z",
      },
    ] as const) {
      source.insertChatMessage({ ...message });
    }
    const authoritativeSource = new MarkdownBackend(vault, true, { readOnly: true });
    authoritativeSource.initialize();
    const destination = path.join(root, "ordered.db");

    migrateMarkdownToSqlite({ source: vault, destination });

    const { sqlite, storage } = openDestination(destination);
    expect(storage.listChatMessages("session-a")).toEqual([
      { ...authoritativeSource.listChatMessages("session-a")[0], id: 10 },
      { ...authoritativeSource.listChatMessages("session-a")[1], id: 11 },
      { ...authoritativeSource.listChatMessages("session-a")[2], id: 30 },
    ]);
    expect(storage.listChatMessages("session-b")).toEqual([
      { ...authoritativeSource.listChatMessages("session-b")[0], id: 5 },
      { ...authoritativeSource.listChatMessages("session-b")[1], id: 6 },
    ]);
    expect(authoritativeSource.getLatestSessionId()).toEqual({ sessionId: "session-a" });
    expect(storage.getLatestSessionId()).toEqual(authoritativeSource.getLatestSessionId());
    sqlite.close();
  });

  it("aborts chat ID layouts that cannot preserve source order or latest-session semantics", () => {
    const root = temporaryDirectory("junban-storage-migrate-chat-impossible-");
    const vault = path.join(root, "vault");
    const source = new MarkdownBackend(vault);
    source.initialize();
    source.insertChatMessage({
      id: 10,
      sessionId: "out-of-order",
      role: "user",
      content: "first",
      toolCallId: null,
      toolCalls: null,
      createdAt: "2026-07-13T10:00:00.000Z",
    });
    source.insertChatMessage({
      id: 9,
      sessionId: "out-of-order",
      role: "assistant",
      content: "second",
      toolCallId: null,
      toolCalls: null,
      createdAt: "2026-07-13T11:00:00.000Z",
    });
    const destination = path.join(root, "impossible.db");

    expect(() => migrateMarkdownToSqlite({ source: vault, destination })).toThrow(
      /cannot preserve Markdown order/,
    );
    expect(fs.existsSync(destination)).toBe(false);
    expect(fs.readdirSync(root).some((entry) => entry.includes("junban-migrate"))).toBe(false);

    const latestVault = path.join(root, "latest-vault");
    const latestSource = new MarkdownBackend(latestVault);
    latestSource.initialize();
    latestSource.insertChatMessage({
      id: 5,
      sessionId: "session-latest",
      role: "user",
      content: "latest by Markdown timestamp",
      toolCallId: null,
      toolCalls: null,
      createdAt: "2026-07-13T14:00:00.000Z",
    });
    latestSource.insertChatMessage({
      id: 10,
      sessionId: "session-old",
      role: "user",
      content: "older but larger fixed ID",
      toolCallId: null,
      toolCalls: null,
      createdAt: "2026-07-13T12:00:00.000Z",
    });
    expect(() =>
      migrateMarkdownToSqlite({ source: latestVault, destination: path.join(root, "latest.db") }),
    ).toThrow(/cannot preserve Markdown latest session/);
    expect(fs.existsSync(path.join(root, "latest.db"))).toBe(false);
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

  it("rejects non-finite human-edited numeric fields before destination creation", () => {
    const root = temporaryDirectory("junban-storage-migrate-non-finite-");
    const vault = path.join(root, "vault");
    createCompleteMarkdownVault(vault);
    const taskPath = Object.keys(vaultState(vault))
      .filter((relativePath) => relativePath.endsWith(".md"))
      .map((relativePath) => path.join(vault, relativePath))
      .find((candidate) => fs.readFileSync(candidate, "utf8").includes("Parent recurring task"))!;
    const original = fs.readFileSync(taskPath, "utf8");
    fs.writeFileSync(taskPath, original.replace("priority: 1", "priority: .inf"), {
      mode: 0o600,
    });
    const destination = path.join(root, "invalid.db");

    expect(() => migrateMarkdownToSqlite({ source: vault, destination })).toThrow(
      /non-finite numeric value.*priority/i,
    );
    expect(fs.existsSync(destination)).toBe(false);
    expect(fs.readdirSync(root).some((entry) => entry.includes("junban-migrate"))).toBe(false);
  });

  it("makes canonical migration hashing fail closed on non-finite and unsupported JSON", () => {
    const root = temporaryDirectory("junban-storage-migrate-canonical-json-");
    const vault = path.join(root, "vault");
    const source = createCompleteMarkdownVault(vault);
    const prepared = prepareMigrationSnapshot(source.createMigrationSnapshot()).snapshot;
    prepared.tasks[0].priority = Number.NaN;
    expect(() => migrationChecksum(prepared)).toThrow(/non-finite JSON number/i);

    prepared.tasks[0].priority = 1;
    (prepared.tasks[0] as unknown as Record<string, unknown>).title = undefined;
    expect(() => migrationChecksum(prepared)).toThrow(/unsupported JSON value/i);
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

  it("treats a hot rollback journal as occupied and preserves it byte-for-byte", () => {
    const root = temporaryDirectory("junban-storage-migrate-hot-journal-");
    const vault = path.join(root, "vault");
    createCompleteMarkdownVault(vault);
    const destination = path.join(root, "hot.db");
    const journal = `${destination}-journal`;
    const journalBytes = Buffer.from("hot rollback journal bytes");
    fs.writeFileSync(journal, journalBytes, { mode: 0o600 });

    expect(() => migrateMarkdownToSqlite({ source: vault, destination })).toThrow(
      /destination SQLite data already exists/,
    );
    expect(fs.readFileSync(journal)).toEqual(journalBytes);
    expect(fs.existsSync(destination)).toBe(false);
  });

  it.each([true, false])(
    "holds the canonical %s source writer lock through multiprocess publication cutover",
    async (privateFiles) => {
      const root = temporaryDirectory("junban-storage-migrate-source-lock-");
      const vault = path.join(root, "vault");
      createCompleteMarkdownVault(vault);
      const destination = path.join(root, "locked-cutover.db");
      const readyPath = path.join(root, "migration-ready");
      const releasePath = path.join(root, "migration-release");
      const before = vaultState(vault);
      const holder = spawn(
        process.execPath,
        [
          "--import",
          "tsx",
          path.resolve("tests/fixtures/markdown-migration-lock-holder.ts"),
          vault,
          destination,
          readyPath,
          releasePath,
          String(privateFiles),
        ],
        { env: process.env, stdio: ["ignore", "ignore", "pipe"] },
      );

      try {
        await waitForPath(readyPath, holder);
        const writer = spawnSync(
          process.execPath,
          [
            "--import",
            "tsx",
            path.resolve("tests/fixtures/markdown-migration-racing-writer.ts"),
            vault,
            String(privateFiles),
          ],
          { env: process.env, encoding: "utf8" },
        );
        expect(writer.status, writer.stderr).toBe(73);
        expect(writer.stderr).toMatch(
          /already locked|write-lock state is unresolved|shared Markdown lock\/recovery notice/i,
        );
        expect(vaultState(vault)).toEqual(before);
      } finally {
        fs.writeFileSync(releasePath, "release", { mode: 0o600 });
      }

      const migrated = await childResult(holder);
      expect(migrated.code, migrated.stderr).toBe(0);
      expect(vaultState(vault)).toEqual(before);
      const { sqlite, storage } = openDestination(destination);
      expect(storage.getAppSetting("migration-race")).toBeUndefined();
      sqlite.close();
    },
  );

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

  it("refuses a rollback journal that appears at the publication boundary", () => {
    const root = temporaryDirectory("junban-storage-migrate-journal-race-");
    const vault = path.join(root, "vault");
    createCompleteMarkdownVault(vault);
    const destination = path.join(root, "journal-raced.db");
    const journal = `${destination}-journal`;

    expect(() =>
      migrateMarkdownToSqlite({
        source: vault,
        destination,
        onPhase: (phase) => {
          if (phase === "source-reverified") {
            fs.writeFileSync(journal, "racing hot journal", { mode: 0o600 });
          }
        },
      }),
    ).toThrow(/destination SQLite data already exists/);
    expect(fs.existsSync(destination)).toBe(false);
    expect(fs.readFileSync(journal, "utf8")).toBe("racing hot journal");
    expect(fs.readdirSync(root).some((entry) => entry.includes("junban-migrate"))).toBe(false);
  });

  it("retains publication authority when a rollback journal wins the final link race", () => {
    const root = temporaryDirectory("junban-storage-migrate-journal-link-race-");
    const vault = path.join(root, "vault");
    createCompleteMarkdownVault(vault);
    const destination = path.join(root, "journal-link-raced.db");
    const journal = `${destination}-journal`;
    const originalLink = fs.linkSync;
    const linkSpy = vi.spyOn(fs, "linkSync").mockImplementation((sourcePath, destinationPath) => {
      fs.writeFileSync(journal, "racing hot journal", { mode: 0o600 });
      return originalLink(sourcePath, destinationPath);
    });

    let failure: unknown;
    try {
      migrateMarkdownToSqlite({ source: vault, destination });
    } catch (error) {
      failure = error;
    } finally {
      linkSpy.mockRestore();
    }

    expect(failure).toBeInstanceOf(PublishedDurabilityUnconfirmedError);
    expect(fs.existsSync(destination)).toBe(true);
    expect(fs.readFileSync(journal, "utf8")).toBe("racing hot journal");
    expect(fs.readdirSync(root).some((entry) => entry.includes("junban-migrate"))).toBe(true);
    fs.unlinkSync(journal);
    expect(verifyPublishedMarkdownMigration(destination).status).toBe("migrated");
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

  it("retains and verifies published state after a real destination-directory fsync failure", () => {
    const root = temporaryDirectory("junban-storage-migrate-durability-");
    const vault = path.join(root, "vault");
    createCompleteMarkdownVault(vault);
    const destination = path.join(root, "published.db");
    const originalFsync = fs.fsyncSync;
    let failDirectorySync = false;
    const fsyncSpy = vi.spyOn(fs, "fsyncSync").mockImplementation((descriptor) => {
      if (failDirectorySync && fs.fstatSync(descriptor).isDirectory()) {
        const error = new Error(
          "injected destination directory I/O failure",
        ) as NodeJS.ErrnoException;
        error.code = "EIO";
        throw error;
      }
      return originalFsync(descriptor);
    });

    let failure: unknown;
    try {
      migrateMarkdownToSqlite({
        source: vault,
        destination,
        onPhase: (phase) => {
          if (phase === "published") failDirectorySync = true;
        },
      });
    } catch (error) {
      failure = error;
    } finally {
      fsyncSpy.mockRestore();
    }

    expect(failure).toBeInstanceOf(PublishedDurabilityUnconfirmedError);
    expect((failure as PublishedDurabilityUnconfirmedError).code).toBe(
      "PUBLISHED_DURABILITY_UNCONFIRMED",
    );
    expect(fs.existsSync(destination)).toBe(true);
    expect(cleanupInterruptedMarkdownMigration(destination)).toBe(0);
    expect(getMarkdownMigrationDurabilityStatus(destination)).toEqual({
      status: "pending",
      destination,
      inventory: {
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
        reminderOccurrences: 0,
        reminderDeliveryLeases: 0,
        operationReceipts: 1,
        operationReceiptAuthorities: 1,
      },
      inventoryMatch: true,
      checksumMatch: true,
      sqliteIntegrity: "ok",
      foreignKeyViolations: 0,
      retryCommand: `junban storage migrate --destination ${destination} --verify`,
    });
    expect(fs.readdirSync(root).some((entry) => entry.includes("junban-migrate"))).toBe(true);

    vi.stubEnv("STORAGE_MODE", "sqlite");
    vi.stubEnv("DB_PATH", destination);
    const statusLog = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(reportPendingMigrationStorageStatus({ json: true })).toBe(true);
    expect(JSON.parse(String(statusLog.mock.calls[0][0]))).toEqual({
      mode: "sqlite",
      path: destination,
      currentCount: 2,
      ceiling: null,
      uncapped: true,
      overLimit: false,
      migrationDurability: getMarkdownMigrationDurabilityStatus(destination),
    });
    statusLog.mockRestore();

    const verifyLog = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const report = migrateStorage({ destination, verify: true, json: true });
    verifyLog.mockRestore();
    expect(report.status).toBe("migrated");
    expect(report.verificationRetry).toBe(true);
    expect(report.validation.directorySync).toBe(
      process.platform === "win32" ? "unsupported" : "confirmed",
    );
    expect(getMarkdownMigrationDurabilityStatus(destination)).toBeUndefined();
    expect(fs.existsSync(destination)).toBe(true);
    expect(fs.readdirSync(root).some((entry) => entry.includes("junban-migrate"))).toBe(false);
  });

  it("refuses pending Markdown recovery without reading or mutating uncommitted source bytes", () => {
    const root = temporaryDirectory("junban-storage-migrate-source-recovery-");
    const vault = path.join(root, "vault");
    createCompleteMarkdownVault(vault);
    const destination = path.join(root, "recovered.db");
    const crashFixture = path.resolve("tests/storage/fixtures/markdown-crash-writer.ts");

    const child = spawnSync(
      process.execPath,
      ["--import", "tsx", crashFixture, vault, "metadata"],
      {
        env: process.env,
        encoding: "utf8",
      },
    );
    expect(child.status, child.stderr).toBe(86);
    const uncommittedVault = vaultState(vault);
    const stateHome =
      process.platform === "win32" ? process.env.LOCALAPPDATA! : process.env.XDG_STATE_HOME!;
    const recoveryState = vaultState(stateHome);

    expect(() => migrateMarkdownToSqlite({ source: vault, destination })).toThrow(
      /open the vault normally.*authenticated recovery first/i,
    );
    expect(vaultState(vault)).toEqual(uncommittedVault);
    expect(vaultState(stateHome)).toEqual(recoveryState);
    expect(fs.existsSync(destination)).toBe(false);

    const recovered = new MarkdownBackend(vault);
    recovered.initialize();
    expect(recovered.getAppSetting("crash-key")).toBeUndefined();
    const report = migrateMarkdownToSqlite({ source: vault, destination });
    expect(report.status).toBe("migrated");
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
