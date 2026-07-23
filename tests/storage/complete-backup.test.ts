import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle as drizzleNative } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { drizzle as drizzleSqlJs } from "drizzle-orm/sql-js";
import initSqlJs from "sql.js";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import * as schema from "../../src/db/schema.js";
import { runWebMigrations } from "../../src/db/migrate-web.js";
import {
  COMPLETE_BACKUP_EXCLUSIONS,
  COMPLETE_BACKUP_FORMAT,
  COMPLETE_BACKUP_RESERVED_RESTORE_APP_SETTING_KEYS,
  COMPLETE_BACKUP_VERSION,
  captureCompleteBackup,
  completeBackupChecksum,
  createCompleteBackupEnvelope,
  isCompleteBackupRestoreReadySnapshot,
  parseCompleteBackup,
  restoreCompleteBackup,
  serializeCompleteBackup,
} from "../../src/storage/complete-backup.js";
import type {
  IStorage,
  OperationReceiptRow,
  ProjectRow,
  TaskRow,
} from "../../src/storage/interface.js";
import { reminderOccurrenceId } from "../../src/storage/interface.js";
import { MarkdownBackend } from "../../src/storage/markdown-backend.js";
import type { StorageMigrationSnapshot } from "../../src/storage/migration-snapshot.js";
import { SQLiteBackend } from "../../src/storage/sqlite-backend.js";
import {
  CompleteBackupApplicationService,
  parseCompleteBackupRestoreAuthority,
} from "../../src/application/complete-backup.js";
import { CompleteBackupRuntimeBarrier } from "../../src/application/complete-backup-runtime.js";
import { createCompleteBackupBarrierStorage } from "../../src/storage/restore-barrier.js";
import { generateId, OPERATION_IDENTITY_MAX_FUTURE_SKEW_MS } from "../../src/utils/ids.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsFolder = path.resolve(__dirname, "../../src/db/migrations");
const NOW = "2026-07-22T12:00:00.000Z";
const REMINDER_AT = "2026-07-22T12:30:00.000Z";
const CURRENT_AI_CIPHERTEXT = `enc:v2:${Buffer.alloc(32, 7).toString("base64")}`;
const temporaryDirectories: string[] = [];
let SQL: Awaited<ReturnType<typeof initSqlJs>>;

function restoreIdentity(): string {
  return `junban-1.${Date.parse(NOW).toString(36)}.${generateId()}`;
}

beforeAll(async () => {
  SQL = await initSqlJs({
    locateFile: (file) => path.join(process.cwd(), "node_modules/sql.js/dist", file),
  });
});

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function temporaryDirectory(prefix: string): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

function emptySnapshot(): StorageMigrationSnapshot {
  return {
    tasks: [],
    projects: [],
    tags: [],
    taskTags: [],
    pluginSettings: [],
    appSettings: [],
    chatMessages: [],
    pluginPermissions: [],
    templates: [],
    sections: [],
    taskComments: [],
    taskActivity: [],
    taskRelations: [],
    dailyStats: [],
    aiMemories: [],
    reminderOccurrences: [],
    reminderDeliveryLease: null,
    operationReceipts: [],
    operationReceiptAuthority: {
      scope: "task-mutations",
      prunedThroughIssuedAt: 0,
      updatedAt: new Date(0).toISOString(),
    },
    emptyChatSessions: [],
  };
}

function task(id: string, overrides: Partial<TaskRow> = {}): TaskRow {
  return {
    id,
    title: `Task ${id}`,
    description: `Description ${id}`,
    status: "pending",
    priority: 2,
    dueDate: "2026-07-23",
    dueTime: false,
    completedAt: null,
    projectId: null,
    recurrence: null,
    recurrenceSourceId: null,
    creationIdentity: null,
    creationFingerprint: null,
    parentId: null,
    remindAt: null,
    estimatedMinutes: 25,
    actualMinutes: null,
    deadline: "2026-07-24",
    isSomeday: false,
    sectionId: null,
    dreadLevel: 1,
    sortOrder: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function project(id: string, name: string, overrides: Partial<ProjectRow> = {}): ProjectRow {
  return {
    id,
    name,
    color: "#123456",
    icon: "folder",
    parentId: null,
    isFavorite: true,
    viewStyle: "board",
    sortOrder: 0,
    archived: false,
    createdAt: NOW,
    ...overrides,
  };
}

interface BackendHarness {
  kind: "sqlite" | "sql.js" | "markdown";
  storage: IStorage;
  state(): Uint8Array | string;
  reopen(): BackendHarness;
  close(): void;
}

function nativeHarness(databasePath = ":memory:"): BackendHarness {
  const sqlite = new Database(databasePath);
  sqlite.pragma("journal_mode = DELETE");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzleNative(sqlite, { schema });
  migrate(db, { migrationsFolder });
  return {
    kind: "sqlite",
    storage: new SQLiteBackend(db),
    state: () => Uint8Array.from(sqlite.serialize()),
    reopen: () => {
      if (databasePath === ":memory:") {
        const bytes = sqlite.serialize();
        const reopened = new Database(bytes);
        reopened.pragma("foreign_keys = ON");
        const reopenedDb = drizzleNative(reopened, { schema });
        return {
          kind: "sqlite",
          storage: new SQLiteBackend(reopenedDb),
          state: () => Uint8Array.from(reopened.serialize()),
          reopen: () => {
            throw new Error("Nested in-memory reopen is not used");
          },
          close: () => reopened.close(),
        };
      }
      sqlite.close();
      return nativeHarness(databasePath);
    },
    close: () => sqlite.close(),
  };
}

function sqlJsHarness(existing?: Uint8Array): BackendHarness {
  const sqlite = existing ? new SQL.Database(existing) : new SQL.Database();
  if (!existing) runWebMigrations(sqlite);
  sqlite.run("PRAGMA foreign_keys = ON");
  const db = drizzleSqlJs(sqlite, { schema });
  return {
    kind: "sql.js",
    storage: new SQLiteBackend(db, { getRowsModified: () => sqlite.getRowsModified() }),
    state: () => Uint8Array.from(sqlite.export()),
    reopen: () => sqlJsHarness(Uint8Array.from(sqlite.export())),
    close: () => sqlite.close(),
  };
}

function markdownVaultState(vault: string): string {
  const entries: Array<[string, string]> = [];
  const visit = (directory: string): void => {
    if (!fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(fullPath);
      else if (entry.isFile()) {
        entries.push([
          path.relative(vault, fullPath).split(path.sep).join("/"),
          fs.readFileSync(fullPath).toString("base64"),
        ]);
      }
    }
  };
  visit(vault);
  return JSON.stringify(entries.sort(([left], [right]) => left.localeCompare(right)));
}

function markdownHarness(
  vault = path.join(temporaryDirectory("junban-complete-backup-md-"), "vault"),
): BackendHarness {
  const storage = new MarkdownBackend(vault);
  storage.initialize();
  return {
    kind: "markdown",
    storage,
    state: () => markdownVaultState(vault),
    reopen: () => markdownHarness(vault),
    close: () => undefined,
  };
}

function populateEveryCategory(storage: IStorage): void {
  storage.insertProject(project("project-a", "Project A"));
  storage.insertProject(project("project-b", "Project B"));
  // Cyclic and forward hierarchy references are legal persisted shapes and must restore exactly.
  storage.updateProject("project-a", { parentId: "project-b" });
  storage.updateProject("project-b", { parentId: "project-a" });
  storage.insertTag({ id: "tag-a", name: "important", color: "#ff0000" });
  storage.insertSection({
    id: "section-a",
    projectId: "project-a",
    name: "Doing",
    sortOrder: 4,
    isCollapsed: true,
    createdAt: NOW,
  });
  storage.insertTask(
    task("task-a", {
      projectId: "project-a",
      sectionId: "section-a",
      recurrence: "FREQ=DAILY",
      remindAt: REMINDER_AT,
    }),
  );
  storage.insertTask(
    task("task-b", {
      projectId: "project-b",
      recurrenceSourceId: "task-a",
      description: null,
    }),
  );
  storage.updateTask("task-a", { parentId: "task-b" });
  storage.updateTask("task-b", { parentId: "task-a" });
  storage.insertTaskTag("task-a", "tag-a");

  storage.savePluginSettings("pomodoro", '{"opaque":{"minutes":25}}');
  storage.setPluginPermissions("pomodoro", ["task:read", "task:write"]);
  storage.setAppSetting("theme", "dark");
  storage.setAppSetting("community_plugins_enabled", "true");
  storage.setAppSetting("ai_api_key", CURRENT_AI_CIPHERTEXT);
  storage.setAppSetting("ai_base_url_override", "https://example.test/v1");

  storage.insertChatMessage({
    id: 40,
    sessionId: "session-a",
    role: "user",
    content: "Private fixture question",
    toolCallId: null,
    toolCalls: null,
    createdAt: NOW,
  });
  storage.insertChatMessage({
    id: 41,
    sessionId: "session-a",
    role: "assistant",
    content: "Private fixture answer",
    toolCallId: "call-a",
    toolCalls: '[{"id":"call-a"}]',
    createdAt: "2026-07-22T12:01:00.000Z",
  });
  storage.renameChatSession("session-a", "Exact chat title");

  storage.insertTemplate({
    id: "template-a",
    name: "Template",
    title: "Template title",
    description: "Template description",
    priority: 1,
    tags: '["important"]',
    projectId: "project-a",
    recurrence: "FREQ=WEEKLY",
    sortOrder: 6,
    createdAt: NOW,
    updatedAt: NOW,
  });
  storage.insertTaskComment({
    id: "comment-a",
    taskId: "task-a",
    content: "Exact comment",
    createdAt: NOW,
    updatedAt: NOW,
  });
  storage.insertTaskActivity({
    id: "activity-a",
    taskId: "task-a",
    action: "updated",
    field: "title",
    oldValue: "Before",
    newValue: "After",
    createdAt: NOW,
  });
  storage.insertTaskRelation({ taskId: "task-a", relatedTaskId: "task-b", type: "blocks" });
  storage.upsertDailyStat({
    id: "stat-a",
    date: "2026-07-22",
    tasksCompleted: 1,
    tasksCreated: 2,
    minutesTracked: 30,
    streak: 3,
    createdAt: NOW,
  });
  storage.insertAiMemory({
    id: "memory-a",
    content: "Exact AI memory",
    category: "preference",
    createdAt: NOW,
    updatedAt: NOW,
  });

  storage.insertReminderOccurrence({
    id: reminderOccurrenceId("task-a", REMINDER_AT),
    taskId: "task-a",
    scheduledAt: REMINDER_AT,
    status: "claimed",
    claimOwner: "source-process-owner",
    claimExpiresAt: "2026-07-22T12:35:00.000Z",
    attempts: 2,
    nextAttemptAt: REMINDER_AT,
    deliveredAt: null,
    deliveredChannel: null,
    lastError: null,
    createdAt: NOW,
    updatedAt: NOW,
  });
  storage.acquireReminderDeliveryLease("source-process-owner", NOW, "2026-07-22T12:35:00.000Z");

  const resultJson = JSON.stringify({ version: 1, hasValue: true, value: { exact: true } });
  const receipt: OperationReceiptRow = {
    operation: "tasks.bulkDelete",
    identity: "junban-1.1.123456789012345678901",
    identityVersion: 1,
    issuedAt: 1,
    fingerprint: "a".repeat(64),
    state: "committed",
    resultJson,
    resultBytes: new TextEncoder().encode(resultJson).byteLength,
    reservedResultBytes: 0,
    createdAt: NOW,
    updatedAt: NOW,
  };
  storage.insertOperationReceipt(receipt);
  storage.setOperationReceiptAuthority({
    scope: "task-mutations",
    prunedThroughIssuedAt: 1,
    updatedAt: NOW,
  });
}

async function richArtifact(source: BackendHarness): Promise<{
  envelope: Awaited<ReturnType<typeof captureCompleteBackup>>;
  serialized: string;
}> {
  populateEveryCategory(source.storage);
  const envelope = await captureCompleteBackup(source.storage, { createdAt: NOW });
  return { envelope, serialized: serializeCompleteBackup(envelope) };
}

function expectBytesEqual(left: Uint8Array | string, right: Uint8Array | string): void {
  if (typeof left === "string" || typeof right === "string") expect(left).toBe(right);
  else expect(Buffer.from(left)).toEqual(Buffer.from(right));
}

describe("complete backup v1 envelope", () => {
  it("creates and parses a strict versioned browser-neutral envelope", async () => {
    const envelope = await createCompleteBackupEnvelope(emptySnapshot(), { createdAt: NOW });

    expect(envelope).toMatchObject({
      format: COMPLETE_BACKUP_FORMAT,
      version: COMPLETE_BACKUP_VERSION,
      createdAt: NOW,
      inventory: { tasks: 0, operationReceiptAuthorities: 1 },
      projection: { exclusions: COMPLETE_BACKUP_EXCLUSIONS },
    });
    expect(envelope.checksum).toMatch(/^[a-f\d]{64}$/);
    await expect(parseCompleteBackup(serializeCompleteBackup(envelope))).resolves.toEqual(envelope);
  });

  it("rejects unknown fields, future versions, malformed UTF-8, and bounded-size overflow", async () => {
    const envelope = await createCompleteBackupEnvelope(emptySnapshot(), { createdAt: NOW });
    const unknown = JSON.stringify({ ...envelope, unexpected: true });
    const nestedUnknown = structuredClone(envelope) as typeof envelope & {
      data: typeof envelope.data & { pluginPermissions?: unknown[] };
    };
    nestedUnknown.data.pluginPermissions = [];
    const future = JSON.stringify({ ...envelope, version: 2 });

    await expect(parseCompleteBackup(unknown)).rejects.toThrow(/schema/i);
    await expect(parseCompleteBackup(JSON.stringify(nestedUnknown))).rejects.toThrow(/schema/i);
    await expect(parseCompleteBackup(future)).rejects.toThrow(/version/i);
    await expect(parseCompleteBackup(Uint8Array.from([0xff]))).rejects.toThrow(/UTF-8/i);
    await expect(
      parseCompleteBackup(serializeCompleteBackup(envelope), { maximumBytes: 8 }),
    ).rejects.toThrow(/size/i);
  });

  it("fails closed for checksum, inventory, reference, and projection tampering", async () => {
    const source = nativeHarness();
    try {
      const { envelope } = await richArtifact(source);

      const contentTamper = structuredClone(envelope);
      contentTamper.data.tasks[0]!.title = "Tampered private title";
      await expect(parseCompleteBackup(JSON.stringify(contentTamper))).rejects.toThrow(/checksum/i);

      const inventoryTamper = structuredClone(envelope);
      inventoryTamper.inventory.tasks += 1;
      await expect(parseCompleteBackup(JSON.stringify(inventoryTamper))).rejects.toThrow(
        /inventory/i,
      );

      const referenceTamper = structuredClone(envelope);
      referenceTamper.data.tasks[0]!.projectId = "missing-project";
      referenceTamper.checksum = await completeBackupChecksum(referenceTamper.data);
      await expect(parseCompleteBackup(JSON.stringify(referenceTamper))).rejects.toThrow(
        /integrity/i,
      );

      const projectionTamper = structuredClone(envelope);
      projectionTamper.projection.exclusions = projectionTamper.projection.exclusions.slice(1);
      await expect(parseCompleteBackup(JSON.stringify(projectionTamper))).rejects.toThrow(
        /schema|projection/i,
      );

      const duplicate = structuredClone(envelope);
      duplicate.data.tasks.push({ ...duplicate.data.tasks[0]! });
      duplicate.inventory.tasks += 1;
      duplicate.checksum = await completeBackupChecksum(duplicate.data);
      let duplicateFailure: unknown;
      try {
        await parseCompleteBackup(JSON.stringify(duplicate));
      } catch (error) {
        duplicateFailure = error;
      }
      expect(duplicateFailure).toBeInstanceOf(Error);
      expect((duplicateFailure as Error).message).toMatch(/integrity/i);
      expect((duplicateFailure as Error).message).not.toContain(duplicate.data.tasks[0]!.title);
      expect((duplicateFailure as Error).message).not.toContain(
        duplicate.data.operationReceipts[0]!.resultJson!,
      );

      const missingChatIdentity = structuredClone(envelope);
      delete (missingChatIdentity.data.chatMessages[0] as { id?: number }).id;
      await expect(completeBackupChecksum(missingChatIdentity.data)).rejects.toThrow(/identit/i);
      await expect(parseCompleteBackup(JSON.stringify(missingChatIdentity))).rejects.toThrow(
        /schema/i,
      );
    } finally {
      source.close();
    }
  });

  it("requires every user-domain category and live authority to be empty", () => {
    const arrayCategories: Array<
      keyof Pick<
        StorageMigrationSnapshot,
        | "tasks"
        | "projects"
        | "tags"
        | "taskTags"
        | "pluginSettings"
        | "appSettings"
        | "chatMessages"
        | "pluginPermissions"
        | "templates"
        | "sections"
        | "taskComments"
        | "taskActivity"
        | "taskRelations"
        | "dailyStats"
        | "aiMemories"
        | "reminderOccurrences"
        | "operationReceipts"
        | "emptyChatSessions"
      >
    > = [
      "tasks",
      "projects",
      "tags",
      "taskTags",
      "pluginSettings",
      "appSettings",
      "chatMessages",
      "pluginPermissions",
      "templates",
      "sections",
      "taskComments",
      "taskActivity",
      "taskRelations",
      "dailyStats",
      "aiMemories",
      "reminderOccurrences",
      "operationReceipts",
      "emptyChatSessions",
    ];

    expect(isCompleteBackupRestoreReadySnapshot(emptySnapshot())).toBe(true);
    for (const category of arrayCategories) {
      const snapshot = emptySnapshot();
      (snapshot[category] as unknown[]).push({});
      expect(isCompleteBackupRestoreReadySnapshot(snapshot), category).toBe(false);
    }

    const lease = emptySnapshot();
    lease.reminderDeliveryLease = {
      scope: "reminder-delivery",
      ownerId: "runtime",
      expiresAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    };
    expect(isCompleteBackupRestoreReadySnapshot(lease)).toBe(false);

    const cutoff = emptySnapshot();
    cutoff.operationReceiptAuthority.prunedThroughIssuedAt = 1;
    expect(isCompleteBackupRestoreReadySnapshot(cutoff)).toBe(false);
  });

  it("rejects plaintext and legacy AI secrets without exposing their value", async () => {
    const source = nativeHarness();
    const secret = "plain-fixture-secret-never-report";
    try {
      source.storage.setAppSetting("ai_api_key", secret);
      let failure: unknown;
      try {
        await captureCompleteBackup(source.storage, { createdAt: NOW });
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toMatch(/re-saved.*enc:v2/i);
      expect((failure as Error).message).not.toContain(secret);

      source.storage.setAppSetting("ai_api_key", `enc:v1:${Buffer.alloc(32).toString("base64")}`);
      await expect(captureCompleteBackup(source.storage, { createdAt: NOW })).rejects.toThrow(
        /enc:v2/i,
      );
    } finally {
      source.close();
    }
  });

  it("projects exact records while excluding trust grants and normalizing reminder ownership", async () => {
    const source = nativeHarness();
    try {
      const { envelope } = await richArtifact(source);
      expect(envelope.inventory).toEqual({
        tasks: 2,
        projects: 2,
        tags: 1,
        taskTags: 1,
        pluginSettings: 1,
        appSettings: 4,
        chatSessions: 1,
        chatMessages: 2,
        templates: 1,
        sections: 1,
        taskComments: 1,
        taskActivity: 1,
        taskRelations: 1,
        dailyStats: 1,
        aiMemories: 1,
        reminderOccurrences: 1,
        operationReceipts: 1,
        operationReceiptAuthorities: 1,
      });
      expect(envelope.data.appSettings.find((row) => row.key === "ai_api_key")?.value).toBe(
        CURRENT_AI_CIPHERTEXT,
      );
      expect(envelope.data.appSettings.some((row) => row.key === "community_plugins_enabled")).toBe(
        false,
      );
      expect(envelope.projection.excludedAppSettingKeys).toEqual(["community_plugins_enabled"]);
      expect(envelope.data.pluginSettings[0]!.settings).toBe('{"opaque":{"minutes":25}}');
      expect(envelope.projection.normalizations).toEqual({
        reminderDeliveryLeaseRemoved: true,
        claimedReminderOccurrenceIds: [reminderOccurrenceId("task-a", REMINDER_AT)],
        synthesizedChatMessageIds: 0,
      });
      expect(envelope.data.reminderOccurrences[0]).toMatchObject({
        status: "pending",
        claimOwner: null,
        claimExpiresAt: null,
        attempts: 2,
      });
      expect(envelope.data.operationReceipts[0]!.resultJson).toContain('"exact":true');
      expect(envelope.data.operationReceiptAuthority.prunedThroughIssuedAt).toBe(1);
    } finally {
      source.close();
    }
  });

  it("synthesizes deterministic identities for legacy Markdown chat rows", async () => {
    const source = markdownHarness();
    try {
      source.storage.insertChatMessage({
        sessionId: "legacy-session",
        role: "user",
        content: "Legacy row without a stored numeric identity",
        toolCallId: null,
        toolCalls: null,
        createdAt: NOW,
      });
      const envelope = await captureCompleteBackup(source.storage, { createdAt: NOW });

      expect(envelope.data.chatMessages[0]!.id).toBe(1);
      expect(envelope.projection.normalizations.synthesizedChatMessageIds).toBe(1);
      await expect(parseCompleteBackup(serializeCompleteBackup(envelope))).resolves.toEqual(
        envelope,
      );
    } finally {
      source.close();
    }
  });
});

describe("complete backup backend matrix", { timeout: 15_000 }, () => {
  it("captures and atomically restores SQLite with exact projected data", async () => {
    const source = nativeHarness();
    const target = nativeHarness();
    try {
      const { envelope, serialized } = await richArtifact(source);
      expect(target.storage.isCompleteBackupRestoreReady()).toBe(true);

      await restoreCompleteBackup(target.storage, serialized);
      const restored = await captureCompleteBackup(target.storage, { createdAt: NOW });

      expect(restored.data).toEqual(envelope.data);
      expect(restored.checksum).toBe(envelope.checksum);
      expect(target.storage.getPluginPermissions("pomodoro")).toBeNull();
      expect(target.storage.getAppSetting("community_plugins_enabled")).toBeUndefined();
    } finally {
      source.close();
      target.close();
    }
  });

  it("captures and restores sql.js, then preserves the snapshot after export and reopen", async () => {
    const source = sqlJsHarness();
    const target = sqlJsHarness();
    let reopened: BackendHarness | undefined;
    try {
      const { envelope, serialized } = await richArtifact(source);
      await restoreCompleteBackup(target.storage, serialized);
      reopened = target.reopen();
      const restored = await captureCompleteBackup(reopened.storage, { createdAt: NOW });

      expect(restored.data).toEqual(envelope.data);
      expect(restored.checksum).toBe(envelope.checksum);
    } finally {
      reopened?.close();
      source.close();
      target.close();
    }
  });

  it("captures and restores Markdown, then preserves the snapshot after reload", async () => {
    const source = markdownHarness();
    const target = markdownHarness();
    let reloaded: BackendHarness | undefined;
    try {
      const { envelope, serialized } = await richArtifact(source);
      await restoreCompleteBackup(target.storage, serialized);
      reloaded = target.reopen();
      const restored = await captureCompleteBackup(reloaded.storage, { createdAt: NOW });

      expect(restored.data).toEqual(envelope.data);
      expect(restored.checksum).toBe(envelope.checksum);
    } finally {
      reloaded?.close();
      source.close();
      target.close();
    }
  });

  it("uses one artifact compatibly across SQLite, sql.js, and Markdown", async () => {
    const source = nativeHarness();
    const targets = [sqlJsHarness(), markdownHarness(), nativeHarness()];
    try {
      const { envelope, serialized } = await richArtifact(source);
      for (const target of targets) {
        await restoreCompleteBackup(target.storage, serialized);
        const restored = await captureCompleteBackup(target.storage, { createdAt: NOW });
        expect(restored.checksum, target.kind).toBe(envelope.checksum);
        expect(restored.data, target.kind).toEqual(envelope.data);
      }
    } finally {
      source.close();
      targets.forEach((target) => target.close());
    }
  });

  it.each([
    ["sqlite", () => nativeHarness()],
    ["sql.js", () => sqlJsHarness()],
    ["markdown", () => markdownHarness()],
  ] as const)(
    "refuses a near-empty %s target before the first restore write",
    async (_name, make) => {
      const source = nativeHarness();
      const target = make();
      try {
        const { serialized } = await richArtifact(source);
        target.storage.setAppSetting("near_empty_marker", "occupied");
        const before = target.state();

        await expect(restoreCompleteBackup(target.storage, serialized)).rejects.toThrow(
          /not empty/i,
        );
        expectBytesEqual(target.state(), before);
        expect(target.storage.getAppSetting("near_empty_marker")?.value).toBe("occupied");
      } finally {
        source.close();
        target.close();
      }
    },
  );

  it("treats permission/trust state as nonempty and accepts only the static restore-authority key", () => {
    const permissionTarget = nativeHarness();
    const trustTarget = nativeHarness();
    const reservedTarget = nativeHarness();
    try {
      permissionTarget.storage.setPluginPermissions("pomodoro", ["task:read"]);
      trustTarget.storage.setAppSetting("community_plugins_enabled", "true");
      reservedTarget.storage.setAppSetting(
        COMPLETE_BACKUP_RESERVED_RESTORE_APP_SETTING_KEYS[0],
        "opaque",
      );

      expect(permissionTarget.storage.isCompleteBackupRestoreReady()).toBe(false);
      expect(trustTarget.storage.isCompleteBackupRestoreReady()).toBe(false);
      expect(reservedTarget.storage.isCompleteBackupRestoreReady()).toBe(true);
    } finally {
      permissionTarget.close();
      trustTarget.close();
      reservedTarget.close();
    }
  });

  it("preserves static restore-authority metadata while restoring an otherwise-empty target", async () => {
    const target = nativeHarness();
    try {
      const reservedKey = COMPLETE_BACKUP_RESERVED_RESTORE_APP_SETTING_KEYS[0];
      target.storage.setAppSetting(reservedKey, "opaque-authority");
      const envelope = await createCompleteBackupEnvelope(emptySnapshot(), { createdAt: NOW });

      await restoreCompleteBackup(target.storage, serializeCompleteBackup(envelope));

      expect(target.storage.getAppSetting(reservedKey)?.value).toBe("opaque-authority");
      const captured = await captureCompleteBackup(target.storage, { createdAt: NOW });
      expect(captured.data).toEqual(envelope.data);
      expect(captured.projection.excludedAppSettingKeys).toContain(reservedKey);
    } finally {
      target.close();
    }
  });

  it.each([
    ["sqlite", () => nativeHarness()],
    ["sql.js", () => sqlJsHarness()],
    ["markdown", () => markdownHarness()],
  ] as const)(
    "rolls back an injected mid-restore failure byte-for-byte for %s",
    async (_name, make) => {
      const source = nativeHarness();
      const target = make();
      try {
        const { serialized } = await richArtifact(source);
        const before = target.state();

        await expect(
          restoreCompleteBackup(target.storage, serialized, {
            onRecordRestored: (category, restored) => {
              if (category === "projects" && restored === 1)
                throw new Error("injected restore failure");
            },
          }),
        ).rejects.toThrow(/failed atomically/i);

        expectBytesEqual(target.state(), before);
        expect(target.storage.isCompleteBackupRestoreReady()).toBe(true);
      } finally {
        source.close();
        target.close();
      }
    },
  );

  it("restores a 15,000-task cyclic/forward hierarchy without exceeding SQLite host parameters", async () => {
    const source = emptySnapshot();
    source.tasks = Array.from({ length: 15_000 }, (_, index) =>
      task(`bulk-${String(index).padStart(5, "0")}`, {
        description: null,
        parentId: `bulk-${String((index + 1) % 15_000).padStart(5, "0")}`,
      }),
    );
    const envelope = await createCompleteBackupEnvelope(source, { createdAt: NOW });
    const target = nativeHarness();
    try {
      await restoreCompleteBackup(target.storage, serializeCompleteBackup(envelope));
      expect(target.storage.listTasks()).toHaveLength(15_000);
      expect(target.storage.getTask("bulk-00000")[0]!.parentId).toBe("bulk-00001");
      expect(target.storage.getTask("bulk-14999")[0]!.parentId).toBe("bulk-00000");
    } finally {
      target.close();
    }
  }, 60_000);
});

describe("complete backup application restore authority", () => {
  it.each([
    ["sqlite", () => nativeHarness()],
    ["sql.js", () => sqlJsHarness()],
    ["markdown", () => markdownHarness()],
  ] as const)("atomically commits and replays durable authority for %s", async (_name, make) => {
    const source = sqlJsHarness();
    const target = make();
    let reopened: BackendHarness | undefined;
    try {
      const { envelope, serialized } = await richArtifact(source);
      const identity = restoreIdentity();
      const service = new CompleteBackupApplicationService(target.storage, {
        now: () => NOW,
      });

      const applied = await service.restoreArtifact(serialized, identity);
      expect(applied).toEqual({
        status: "applied",
        restartRequired: true,
        result: expect.objectContaining({
          identity,
          artifactChecksum: envelope.checksum,
          inventory: envelope.inventory,
          committedAt: NOW,
        }),
      });
      const authorityRow = target.storage.getAppSetting(
        COMPLETE_BACKUP_RESERVED_RESTORE_APP_SETTING_KEYS[0],
      );
      expect(authorityRow).toBeDefined();
      expect(authorityRow!.value).not.toContain(envelope.data.tasks[0]!.title);
      expect(authorityRow!.value).not.toContain(envelope.data.operationReceipts[0]!.resultJson!);
      expect(parseCompleteBackupRestoreAuthority(authorityRow!)).toEqual({
        format: "junban-complete-backup-restore-authority",
        version: 1,
        committedResult: applied.result,
      });
      const sameRuntimeReplay = await service.restoreArtifact(serialized, identity);
      expect(sameRuntimeReplay).toEqual({
        status: "replayed",
        restartRequired: true,
        result: applied.result,
      });

      reopened = target.reopen();
      const recreated = new CompleteBackupApplicationService(reopened.storage, {
        now: () => NOW,
      });
      await expect(recreated.restoreArtifact(serialized, identity)).resolves.toEqual({
        status: "replayed",
        restartRequired: false,
        result: applied.result,
      });
      const captured = await captureCompleteBackup(reopened.storage, { createdAt: NOW });
      expect(captured.data).toEqual(envelope.data);
      expect(captured.data.appSettings).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: COMPLETE_BACKUP_RESERVED_RESTORE_APP_SETTING_KEYS[0],
          }),
        ]),
      );

      const different = await createCompleteBackupEnvelope(emptySnapshot(), { createdAt: NOW });
      await expect(
        recreated.restoreArtifact(serializeCompleteBackup(different), identity),
      ).rejects.toMatchObject({ code: "CONFLICT", committed: false });
      await expect(recreated.restoreArtifact(serialized, restoreIdentity())).rejects.toMatchObject({
        code: "BACKUP_TARGET_NOT_EMPTY",
        committed: false,
      });

      const mismatchedAuthority = structuredClone(
        parseCompleteBackupRestoreAuthority(
          reopened.storage.getAppSetting(COMPLETE_BACKUP_RESERVED_RESTORE_APP_SETTING_KEYS[0])!,
        ),
      );
      mismatchedAuthority.committedResult.inventory.tasks += 1;
      reopened.storage.setAppSetting(
        COMPLETE_BACKUP_RESERVED_RESTORE_APP_SETTING_KEYS[0],
        JSON.stringify(mismatchedAuthority),
      );
      await expect(recreated.restoreArtifact(serialized, identity)).rejects.toMatchObject({
        code: "BACKUP_AUTHORITY_UNVERIFIABLE",
        committed: false,
      });
    } finally {
      reopened?.close();
      source.close();
      target.close();
    }
  });

  it.each([
    ["sqlite", () => nativeHarness()],
    ["sql.js", () => sqlJsHarness()],
    ["markdown", () => markdownHarness()],
  ] as const)(
    "rolls data and marker back together at the %s authority boundary",
    async (_name, make) => {
      const source = sqlJsHarness();
      const target = make();
      try {
        const { serialized } = await richArtifact(source);
        const before = target.state();
        const service = new CompleteBackupApplicationService(target.storage, {
          now: () => NOW,
          restoreOptions: {
            onRecordRestored: (category) => {
              if (category === "restoreAuthority") throw new Error("injected marker failure");
            },
          },
        });

        await expect(service.restoreArtifact(serialized, restoreIdentity())).rejects.toMatchObject({
          code: "BACKUP_RESTORE_FAILED",
          committed: false,
        });
        expectBytesEqual(target.state(), before);
        expect(target.storage.isCompleteBackupRestoreReady()).toBe(true);
        expect(service.runtime.currentState).toBe("accepting");
      } finally {
        source.close();
        target.close();
      }
    },
  );

  it("rejects future-dated retained receipt authority before restoring any data", async () => {
    const target = sqlJsHarness();
    try {
      const futureIssuedAt = Date.parse(NOW) + OPERATION_IDENTITY_MAX_FUTURE_SKEW_MS + 1;
      const futureIdentity = `junban-1.${futureIssuedAt.toString(36)}.123456789012345678901`;
      const committedResult = JSON.stringify({ version: 1, hasValue: true, value: null });
      const service = new CompleteBackupApplicationService(target.storage, { now: () => NOW });

      const futureCutoff = emptySnapshot();
      futureCutoff.operationReceiptAuthority.prunedThroughIssuedAt = futureIssuedAt;
      const cutoffArtifact = serializeCompleteBackup(
        await createCompleteBackupEnvelope(futureCutoff, { createdAt: NOW }),
      );
      await expect(
        service.restoreArtifact(cutoffArtifact, restoreIdentity()),
      ).rejects.toMatchObject({ code: "BACKUP_SCHEMA_INVALID", committed: false });
      expect(target.storage.isCompleteBackupRestoreReady()).toBe(true);
      expect(service.runtime.currentState).toBe("accepting");

      const futureReceipt = emptySnapshot();
      futureReceipt.operationReceipts.push({
        operation: "tasks.create",
        identity: futureIdentity,
        identityVersion: 1,
        issuedAt: futureIssuedAt,
        fingerprint: "a".repeat(64),
        state: "committed",
        resultJson: committedResult,
        resultBytes: new TextEncoder().encode(committedResult).byteLength,
        reservedResultBytes: 0,
        createdAt: NOW,
        updatedAt: NOW,
      });
      const receiptArtifact = serializeCompleteBackup(
        await createCompleteBackupEnvelope(futureReceipt, { createdAt: NOW }),
      );
      await expect(
        service.restoreArtifact(receiptArtifact, restoreIdentity()),
      ).rejects.toMatchObject({ code: "BACKUP_SCHEMA_INVALID", committed: false });
      expect(target.storage.isCompleteBackupRestoreReady()).toBe(true);
      expect(service.runtime.currentState).toBe("accepting");
    } finally {
      target.close();
    }
  });

  it("fails closed for malformed authority and validates JSON before operation identity", async () => {
    const target = sqlJsHarness();
    try {
      target.storage.setAppSetting(
        COMPLETE_BACKUP_RESERVED_RESTORE_APP_SETTING_KEYS[0],
        '{"version":1,"private":"do-not-log-this"}',
      );
      const envelope = await createCompleteBackupEnvelope(emptySnapshot(), { createdAt: NOW });
      const artifact = serializeCompleteBackup(envelope);
      const service = new CompleteBackupApplicationService(target.storage, { now: () => NOW });

      await expect(service.restoreArtifact(artifact, restoreIdentity())).rejects.toMatchObject({
        code: "BACKUP_AUTHORITY_UNVERIFIABLE",
        committed: false,
      });
      await expect(service.restoreArtifact("", restoreIdentity())).rejects.toMatchObject({
        code: "BACKUP_SIZE_INVALID",
        committed: false,
      });
      await expect(service.restoreArtifact("{", "not-an-identity")).rejects.toMatchObject({
        code: "BACKUP_JSON_INVALID",
        committed: false,
      });
      await expect(service.restoreArtifact(artifact, "not-an-identity")).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        committed: false,
      });
      await expect(service.restoreArtifact(artifact, undefined)).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        committed: false,
      });
    } finally {
      target.close();
    }
  });

  it("serializes one atomic capture snapshot while a later mutation runs concurrently", async () => {
    const source = sqlJsHarness();
    try {
      source.storage.insertTask(task("snapshot-task", { title: "Before snapshot" }));
      const wrapped = new Proxy(source.storage, {
        get(target, property, receiver) {
          if (property !== "captureCompleteBackupSnapshot") {
            return Reflect.get(target, property, receiver) as unknown;
          }
          return () => {
            const snapshot = target.captureCompleteBackupSnapshot();
            queueMicrotask(() => target.updateTask("snapshot-task", { title: "After snapshot" }));
            return snapshot;
          };
        },
      });
      const service = new CompleteBackupApplicationService(wrapped);

      const artifact = await service.exportArtifact();
      const captured = await parseCompleteBackup(artifact);
      await Promise.resolve();

      expect(captured.data.tasks[0]!.title).toBe("Before snapshot");
      expect(source.storage.getTask("snapshot-task")[0]!.title).toBe("After snapshot");
    } finally {
      source.close();
    }
  });

  it("blocks stale service writers after commit while privileged exact replay remains available", async () => {
    const source = sqlJsHarness();
    const target = sqlJsHarness();
    try {
      const { serialized } = await richArtifact(source);
      const runtime = new CompleteBackupRuntimeBarrier();
      const staleStorage = createCompleteBackupBarrierStorage(target.storage, runtime);
      const service = new CompleteBackupApplicationService(target.storage, {
        runtime,
        now: () => NOW,
      });
      const identity = restoreIdentity();

      await service.restoreArtifact(serialized, identity);
      expect(() => staleStorage.setAppSetting("font_size", "18")).toThrowError(
        expect.objectContaining({ code: "RESTORE_RESTART_REQUIRED" }),
      );
      expect(() => staleStorage.listTasks()).toThrowError(
        expect.objectContaining({ code: "RESTORE_RESTART_REQUIRED" }),
      );
      expect(() => runtime.assertRequestAvailable()).toThrowError(
        expect.objectContaining({ code: "RESTORE_RESTART_REQUIRED" }),
      );
      await expect(service.restoreArtifact(serialized, identity)).resolves.toMatchObject({
        status: "replayed",
        restartRequired: true,
      });
    } finally {
      source.close();
      target.close();
    }
  });
});
