import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { operationErrorEnvelope } from "../../src/api/operation-error.js";
import {
  MARKDOWN_VAULT_CAPACITY_ERROR_CODE,
  MarkdownVaultCapacityError,
} from "../../src/core/errors.js";
import { toMcpError } from "../../src/mcp/errors.js";
import { MarkdownBackend } from "../../src/storage/markdown-backend.js";
import {
  metadataFilename,
  projectDirectoryName,
  taskFilename,
} from "../../src/storage/markdown-utils.js";
import type {
  AiMemoryRow,
  DailyStatRow,
  ProjectRow,
  SectionRow,
  TaskActivityRow,
  TaskCommentRow,
  TaskRow,
  TemplateRow,
} from "../../src/storage/interface.js";

const now = "2026-01-01T00:00:00.000Z";

function task(id: string, title = id, projectId: string | null = null): TaskRow {
  return {
    id,
    title,
    description: null,
    status: "pending",
    priority: null,
    dueDate: null,
    dueTime: false,
    completedAt: null,
    projectId,
    recurrence: null,
    recurrenceSourceId: null,
    parentId: null,
    remindAt: null,
    estimatedMinutes: null,
    actualMinutes: null,
    deadline: null,
    isSomeday: false,
    sectionId: null,
    dreadLevel: null,
    sortOrder: 0,
    createdAt: now,
    updatedAt: now,
  };
}

function project(id: string, name = id): ProjectRow {
  return {
    id,
    name,
    color: "#000000",
    icon: null,
    parentId: null,
    isFavorite: false,
    viewStyle: "list",
    sortOrder: 0,
    archived: false,
    createdAt: now,
  };
}

function template(id: string): TemplateRow {
  return {
    id,
    name: id,
    title: id,
    description: null,
    priority: null,
    tags: null,
    projectId: null,
    recurrence: null,
    sortOrder: 0,
    createdAt: now,
    updatedAt: now,
  };
}

function section(id: string, projectId = "project"): SectionRow {
  return { id, projectId, name: id, sortOrder: 0, isCollapsed: false, createdAt: now };
}

function comment(id: string, taskId = "task"): TaskCommentRow {
  return { id, taskId, content: id, createdAt: now, updatedAt: now };
}

function activity(id: string, taskId = "task"): TaskActivityRow {
  return {
    id,
    taskId,
    action: "updated",
    field: null,
    oldValue: null,
    newValue: null,
    createdAt: now,
  };
}

function dailyStat(id: string): DailyStatRow {
  return {
    id,
    date: id,
    tasksCompleted: 1,
    tasksCreated: 1,
    minutesTracked: 1,
    streak: 1,
    createdAt: now,
  };
}

function memory(id: string): AiMemoryRow {
  return { id, content: id, category: "context", createdAt: now, updatedAt: now };
}

type CapacityCase = {
  name: string;
  setup?: (storage: MarkdownBackend) => void;
  create: (storage: MarkdownBackend) => unknown;
  absentPath: (vault: string) => string;
};

type DeletionCase = {
  name: string;
  setup: (storage: MarkdownBackend) => void;
  remove: (storage: MarkdownBackend) => { changes: number };
  removedPath: (vault: string) => string;
};

type ExistingPathWriteCase = {
  name: string;
  setup: (storage: MarkdownBackend) => void;
  write: (storage: MarkdownBackend) => unknown;
};

const creatorCases: CapacityCase[] = [
  {
    name: "task file",
    create: (storage) => storage.insertTask(task("created-task")),
    absentPath: (vault) => path.join(vault, "inbox", taskFilename("created-task", "created-task")),
  },
  {
    name: "project metadata",
    create: (storage) => storage.insertProject(project("created-project")),
    absentPath: (vault) =>
      path.join(vault, "projects", projectDirectoryName("created-project", "created-project")),
  },
  {
    name: "tags aggregate",
    create: (storage) => storage.insertTag({ id: "tag", name: "tag", color: "#000000" }),
    absentPath: (vault) => path.join(vault, "_tags.yaml"),
  },
  {
    name: "plugin settings",
    create: (storage) => storage.savePluginSettings("plugin", "{}"),
    absentPath: (vault) => path.join(vault, "_plugins", "plugin.yaml"),
  },
  {
    name: "app settings",
    create: (storage) => storage.setAppSetting("theme", "dark"),
    absentPath: (vault) => path.join(vault, "_settings.yaml"),
  },
  {
    name: "AI configuration settings",
    create: (storage) =>
      storage.runInTransaction(() => {
        storage.setAppSetting("ai_provider", "openai");
        storage.setAppSetting("ai_model", "model");
      }),
    absentPath: (vault) => path.join(vault, "_settings.yaml"),
  },
  {
    name: "chat session",
    create: (storage) =>
      storage.insertChatMessage({
        sessionId: "chat",
        role: "user",
        content: "hello",
        toolCallId: null,
        toolCalls: null,
        createdAt: now,
      }),
    absentPath: (vault) => path.join(vault, "_chat", metadataFilename("chat")),
  },
  {
    name: "chat title settings through rename",
    setup: (storage) =>
      storage.insertChatMessage({
        sessionId: "existing-chat",
        role: "user",
        content: "hello",
        toolCallId: null,
        toolCalls: null,
        createdAt: now,
      }),
    create: (storage) => storage.renameChatSession("existing-chat", "Renamed"),
    absentPath: (vault) => path.join(vault, "_settings.yaml"),
  },
  {
    name: "plugin permissions",
    create: (storage) => storage.setPluginPermissions("plugin", ["tasks:read"]),
    absentPath: (vault) => path.join(vault, "_plugins", "permissions.yaml"),
  },
  {
    name: "templates aggregate",
    create: (storage) => storage.insertTemplate(template("template")),
    absentPath: (vault) => path.join(vault, "_templates.yaml"),
  },
  {
    name: "sections aggregate",
    setup: (storage) => storage.insertProject(project("project")),
    create: (storage) => storage.insertSection(section("section")),
    absentPath: (vault) => path.join(vault, "_sections.yaml"),
  },
  {
    name: "comment task metadata",
    setup: (storage) => storage.insertTask(task("task")),
    create: (storage) => storage.insertTaskComment(comment("comment")),
    absentPath: (vault) => path.join(vault, "_task_meta", metadataFilename("task")),
  },
  {
    name: "activity task metadata",
    setup: (storage) => storage.insertTask(task("task")),
    create: (storage) => storage.insertTaskActivity(activity("activity")),
    absentPath: (vault) => path.join(vault, "_task_meta", metadataFilename("task")),
  },
  {
    name: "daily stats aggregate",
    create: (storage) => storage.upsertDailyStat(dailyStat("2026-01-01")),
    absentPath: (vault) => path.join(vault, "_daily_stats.yaml"),
  },
  {
    name: "task relations aggregate",
    setup: (storage) => {
      storage.insertTask(task("source"));
      storage.insertTask(task("target"));
    },
    create: (storage) =>
      storage.insertTaskRelation({ taskId: "source", relatedTaskId: "target", type: "blocks" }),
    absentPath: (vault) => path.join(vault, "_task_relations.yaml"),
  },
  {
    name: "AI memories aggregate",
    create: (storage) => storage.insertAiMemory(memory("memory")),
    absentPath: (vault) => path.join(vault, "_ai_memories.json"),
  },
  {
    name: "reminder occurrence aggregate",
    setup: (storage) => storage.insertTask({ ...task("reminder"), remindAt: now }),
    create: (storage) => storage.reconcileReminderOccurrences(now),
    absentPath: (vault) => path.join(vault, "_reminders.yaml"),
  },
  {
    name: "reminder lease state",
    create: (storage) =>
      storage.acquireReminderDeliveryLease("capacity-owner", now, "2026-01-01T00:01:30.000Z"),
    absentPath: (vault) => path.join(vault, "_reminder_lease.yaml"),
  },
];

const existingPathWriteCases: ExistingPathWriteCase[] = [
  {
    name: "task",
    setup: (storage) => storage.insertTask(task("task")),
    write: (storage) => storage.updateTask("task", { priority: 2 }),
  },
  {
    name: "project",
    setup: (storage) => storage.insertProject(project("project")),
    write: (storage) => storage.updateProject("project", { color: "#ffffff" }),
  },
  {
    name: "tags aggregate",
    setup: (storage) => storage.insertTag({ id: "first", name: "first", color: "#000000" }),
    write: (storage) => storage.insertTag({ id: "second", name: "second", color: "#ffffff" }),
  },
  {
    name: "plugin settings",
    setup: (storage) => storage.savePluginSettings("plugin", "{}"),
    write: (storage) => storage.savePluginSettings("plugin", '{"enabled":true}'),
  },
  {
    name: "app settings aggregate",
    setup: (storage) => storage.setAppSetting("theme", "light"),
    write: (storage) => storage.setAppSetting("theme", "dark"),
  },
  {
    name: "chat session",
    setup: (storage) =>
      storage.insertChatMessage({
        sessionId: "chat",
        role: "user",
        content: "first",
        toolCallId: null,
        toolCalls: null,
        createdAt: now,
      }),
    write: (storage) =>
      storage.insertChatMessage({
        sessionId: "chat",
        role: "assistant",
        content: "second",
        toolCallId: null,
        toolCalls: null,
        createdAt: now,
      }),
  },
  {
    name: "chat title settings",
    setup: (storage) => {
      storage.insertChatMessage({
        sessionId: "chat",
        role: "user",
        content: "first",
        toolCallId: null,
        toolCalls: null,
        createdAt: now,
      });
      storage.renameChatSession("chat", "Before");
    },
    write: (storage) => storage.renameChatSession("chat", "After"),
  },
  {
    name: "plugin permissions aggregate",
    setup: (storage) => storage.setPluginPermissions("plugin", ["tasks:read"]),
    write: (storage) => storage.setPluginPermissions("plugin", ["tasks:write"]),
  },
  {
    name: "templates aggregate",
    setup: (storage) => storage.insertTemplate(template("template")),
    write: (storage) => storage.updateTemplate("template", { title: "Updated" }),
  },
  {
    name: "sections aggregate",
    setup: (storage) => {
      storage.insertProject(project("project"));
      storage.insertSection(section("section"));
    },
    write: (storage) => storage.updateSection("section", { name: "Updated" }),
  },
  {
    name: "comment task metadata",
    setup: (storage) => {
      storage.insertTask(task("task"));
      storage.insertTaskComment(comment("comment"));
    },
    write: (storage) => storage.updateTaskComment("comment", { content: "Updated" }),
  },
  {
    name: "activity task metadata",
    setup: (storage) => {
      storage.insertTask(task("task"));
      storage.insertTaskActivity(activity("first"));
    },
    write: (storage) => storage.insertTaskActivity(activity("second")),
  },
  {
    name: "daily stats aggregate",
    setup: (storage) => storage.upsertDailyStat(dailyStat("2026-01-01")),
    write: (storage) => storage.upsertDailyStat({ ...dailyStat("2026-01-01"), tasksCompleted: 2 }),
  },
  {
    name: "task relations aggregate",
    setup: (storage) => {
      storage.insertTask(task("source"));
      storage.insertTask(task("target"));
      storage.insertTaskRelation({ taskId: "source", relatedTaskId: "target", type: "blocks" });
    },
    write: (storage) =>
      storage.runInTransaction(() => {
        storage.deleteTaskRelation("source", "target");
        storage.insertTaskRelation({
          taskId: "source",
          relatedTaskId: "target",
          type: "blocks",
        });
      }),
  },
  {
    name: "AI memories aggregate",
    setup: (storage) => storage.insertAiMemory(memory("memory")),
    write: (storage) => storage.updateAiMemory("memory", "Updated", "preference"),
  },
  {
    name: "reminder lease state",
    setup: (storage) =>
      storage.acquireReminderDeliveryLease("capacity-owner", now, "2026-01-01T00:01:30.000Z"),
    write: (storage) =>
      storage.renewReminderDeliveryLease(
        "capacity-owner",
        "2026-01-01T00:00:30.000Z",
        "2026-01-01T00:02:00.000Z",
      ),
  },
];

const deletionCases: DeletionCase[] = [
  {
    name: "task file",
    setup: (storage) => storage.insertTask(task("task")),
    remove: (storage) => storage.deleteTask("task"),
    removedPath: (vault) => path.join(vault, "inbox", taskFilename("task", "task")),
  },
  {
    name: "project metadata",
    setup: (storage) => storage.insertProject(project("project")),
    remove: (storage) => storage.deleteProject("project"),
    removedPath: (vault) =>
      path.join(vault, "projects", projectDirectoryName("project", "project"), "_project.yaml"),
  },
  {
    name: "tags aggregate",
    setup: (storage) => storage.insertTag({ id: "tag", name: "tag", color: "#000000" }),
    remove: (storage) => storage.deleteTag("tag"),
    removedPath: (vault) => path.join(vault, "_tags.yaml"),
  },
  {
    name: "app settings aggregate",
    setup: (storage) => storage.setAppSetting("theme", "dark"),
    remove: (storage) => storage.deleteAppSetting("theme"),
    removedPath: (vault) => path.join(vault, "_settings.yaml"),
  },
  {
    name: "chat session file",
    setup: (storage) =>
      storage.insertChatMessage({
        sessionId: "chat",
        role: "user",
        content: "hello",
        toolCallId: null,
        toolCalls: null,
        createdAt: now,
      }),
    remove: (storage) => storage.deleteChatSession("chat"),
    removedPath: (vault) => path.join(vault, "_chat", metadataFilename("chat")),
  },
  {
    name: "plugin permissions aggregate",
    setup: (storage) => storage.setPluginPermissions("plugin", ["tasks:read"]),
    remove: (storage) => storage.deletePluginPermissions("plugin"),
    removedPath: (vault) => path.join(vault, "_plugins", "permissions.yaml"),
  },
  {
    name: "templates aggregate",
    setup: (storage) => storage.insertTemplate(template("template")),
    remove: (storage) => storage.deleteTemplate("template"),
    removedPath: (vault) => path.join(vault, "_templates.yaml"),
  },
  {
    name: "sections aggregate",
    setup: (storage) => {
      storage.insertProject(project("project"));
      storage.insertSection(section("section"));
    },
    remove: (storage) => storage.deleteSection("section"),
    removedPath: (vault) => path.join(vault, "_sections.yaml"),
  },
  {
    name: "comment task metadata",
    setup: (storage) => {
      storage.insertTask(task("task"));
      storage.insertTaskComment(comment("comment"));
    },
    remove: (storage) => storage.deleteTaskComment("comment"),
    removedPath: (vault) => path.join(vault, "_task_meta", metadataFilename("task")),
  },
  {
    name: "task relations aggregate",
    setup: (storage) => {
      storage.insertTask(task("source"));
      storage.insertTask(task("target"));
      storage.insertTaskRelation({ taskId: "source", relatedTaskId: "target", type: "blocks" });
    },
    remove: (storage) => storage.deleteTaskRelation("source", "target"),
    removedPath: (vault) => path.join(vault, "_task_relations.yaml"),
  },
  {
    name: "AI memories aggregate",
    setup: (storage) => storage.insertAiMemory(memory("memory")),
    remove: (storage) => storage.deleteAiMemory("memory"),
    removedPath: (vault) => path.join(vault, "_ai_memories.json"),
  },
  {
    name: "reminder lease state",
    setup: (storage) =>
      storage.acquireReminderDeliveryLease("capacity-owner", now, "2026-01-01T00:01:30.000Z"),
    remove: (storage) => storage.releaseReminderDeliveryLease("capacity-owner"),
    removedPath: (vault) => path.join(vault, "_reminder_lease.yaml"),
  },
];

const deletionBoundaryCases = deletionCases.flatMap((testCase) => [
  { ...testCase, boundary: "at" as const, ceilingOffset: 0 },
  { ...testCase, boundary: "above" as const, ceilingOffset: -1 },
]);

describe("Markdown recognized-path capacity accounting", () => {
  let vault: string;
  let state: string;

  beforeEach(() => {
    vault = fs.mkdtempSync(path.join(os.tmpdir(), "junban-capacity-accounting-"));
    state = fs.mkdtempSync(path.join(os.tmpdir(), "junban-capacity-accounting-state-"));
    vi.stubEnv("XDG_STATE_HOME", state);
    vi.stubEnv("LOCALAPPDATA", state);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(state, { recursive: true, force: true });
  });

  it.each(creatorCases)("rejects a new $name at the exact ceiling", (testCase) => {
    const seed = new MarkdownBackend(vault);
    seed.initialize();
    testCase.setup?.(seed);
    const current = new MarkdownBackend(vault);
    current.initialize();
    const count = current.getCapacityInfo().recognizedFiles;
    const limited = new MarkdownBackend(vault, true, { recognizedFileCeilingForTests: count });
    limited.initialize();

    expect(() => testCase.create(limited)).toThrow(MarkdownVaultCapacityError);
    expect(fs.existsSync(testCase.absentPath(vault))).toBe(false);
    const reloaded = new MarkdownBackend(vault);
    reloaded.initialize();
    expect(reloaded.getCapacityInfo().recognizedFiles).toBe(count);
  });

  it("rejects a new recognized path when the locked vault is already over capacity", () => {
    const seed = new MarkdownBackend(vault);
    seed.initialize();
    seed.insertTask(task("one"));
    seed.insertTask(task("two"));
    const limited = new MarkdownBackend(vault, true, { recognizedFileCeilingForTests: 1 });
    limited.initialize();

    expect(() => limited.setAppSetting("theme", "dark")).toThrow(MarkdownVaultCapacityError);
    expect(fs.existsSync(path.join(vault, "_settings.yaml"))).toBe(false);
  });

  it("preserves the concrete typed error through storage wrappers and transport mapping", () => {
    const seed = new MarkdownBackend(vault);
    seed.initialize();
    seed.insertChatMessage({
      sessionId: "chat",
      role: "user",
      content: "hello",
      toolCallId: null,
      toolCalls: null,
      createdAt: now,
    });
    const limited = new MarkdownBackend(vault, true, { recognizedFileCeilingForTests: 1 });
    limited.initialize();

    let error: unknown;
    try {
      limited.renameChatSession("chat", "Renamed");
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(MarkdownVaultCapacityError);
    expect(error).toMatchObject({
      code: MARKDOWN_VAULT_CAPACITY_ERROR_CODE,
      recognizedFiles: 1,
      ceiling: 1,
      projectedRecognizedFiles: 2,
    });
    expect(operationErrorEnvelope(error)).toMatchObject({
      status: 409,
      body: { code: MARKDOWN_VAULT_CAPACITY_ERROR_CODE },
    });
    expect(toMcpError(error).content[0].text).toContain(MARKDOWN_VAULT_CAPACITY_ERROR_CODE);
  });

  it.each([
    [
      "app setting",
      "_settings.yaml",
      (storage: MarkdownBackend) => storage.deleteAppSetting("missing"),
    ],
    [
      "plugin permissions",
      path.join("_plugins", "permissions.yaml"),
      (storage: MarkdownBackend) => storage.deletePluginPermissions("missing"),
    ],
    [
      "template",
      "_templates.yaml",
      (storage: MarkdownBackend) => storage.deleteTemplate("missing"),
    ],
    ["section", "_sections.yaml", (storage: MarkdownBackend) => storage.deleteSection("missing")],
    [
      "AI memory",
      "_ai_memories.json",
      (storage: MarkdownBackend) => storage.deleteAiMemory("missing"),
    ],
  ] as const)(
    "does not materialize an absent aggregate for a no-op %s deletion at or above capacity",
    (_name, relativePath, remove) => {
      const seed = new MarkdownBackend(vault);
      seed.initialize();
      seed.insertTask(task("one"));
      seed.insertTask(task("two"));

      for (const ceiling of [2, 1]) {
        const limited = new MarkdownBackend(vault, true, {
          recognizedFileCeilingForTests: ceiling,
        });
        limited.initialize();
        expect(remove(limited)).toMatchObject({ changes: 0 });
        expect(fs.existsSync(path.join(vault, relativePath))).toBe(false);
      }
    },
  );

  it.each(deletionBoundaryCases)(
    "allows a true $name deletion $boundary the ceiling and releases its last path",
    (testCase) => {
      const seed = new MarkdownBackend(vault);
      seed.initialize();
      testCase.setup(seed);
      const current = new MarkdownBackend(vault);
      current.initialize();
      const before = current.getCapacityInfo().recognizedFiles;
      const ceiling = Math.max(0, before + testCase.ceilingOffset);
      const limited = new MarkdownBackend(vault, true, {
        recognizedFileCeilingForTests: ceiling,
      });
      limited.initialize();

      expect(fs.existsSync(testCase.removedPath(vault))).toBe(true);
      expect(testCase.remove(limited).changes).toBeGreaterThan(0);
      expect(fs.existsSync(testCase.removedPath(vault))).toBe(false);
      const reloaded = new MarkdownBackend(vault);
      reloaded.initialize();
      expect(reloaded.getCapacityInfo().recognizedFiles).toBe(before - 1);
    },
  );

  it.each(existingPathWriteCases)(
    "allows a $name write that replaces an existing recognized path at the ceiling",
    (testCase) => {
      const seed = new MarkdownBackend(vault);
      seed.initialize();
      testCase.setup(seed);
      const current = new MarkdownBackend(vault);
      current.initialize();
      const before = current.getCapacityInfo().recognizedFiles;
      const limited = new MarkdownBackend(vault, true, {
        recognizedFileCeilingForTests: before,
      });
      limited.initialize();

      expect(() => testCase.write(limited)).not.toThrow();
      const reloaded = new MarkdownBackend(vault);
      reloaded.initialize();
      expect(reloaded.getCapacityInfo().recognizedFiles).toBe(before);
    },
  );

  it("allows non-growing record writes and recognized path replacements at and above capacity", () => {
    const seed = new MarkdownBackend(vault);
    seed.initialize();
    seed.insertProject(project("project", "Before"));
    seed.insertTask(task("task", "Before", "project"));
    seed.setAppSetting("theme", "light");
    const limited = new MarkdownBackend(vault, true, { recognizedFileCeilingForTests: 2 });
    limited.initialize();

    expect(() => limited.setAppSetting("theme", "dark")).not.toThrow();
    expect(() => limited.updateTask("task", { title: "After" })).not.toThrow();
    expect(() => limited.updateProject("project", { name: "After" })).not.toThrow();

    const reloaded = new MarkdownBackend(vault);
    reloaded.initialize();
    expect(reloaded.getAppSetting("theme")?.value).toBe("dark");
    expect(reloaded.getTask("task")[0]?.title).toBe("After");
    expect(reloaded.getProject("project")[0]?.name).toBe("After");
    expect(reloaded.getCapacityInfo().recognizedFiles).toBe(3);
  });

  it("uses the locked authoritative path set so only available creator slots commit", async () => {
    const seed = new MarkdownBackend(vault);
    seed.initialize();
    seed.insertTask(task("seed"));
    const first = new MarkdownBackend(vault, true, { recognizedFileCeilingForTests: 2 });
    const second = new MarkdownBackend(vault, true, { recognizedFileCeilingForTests: 2 });
    first.initialize();
    second.initialize();

    const results = await Promise.allSettled([
      Promise.resolve().then(() => first.insertTask(task("first"))),
      Promise.resolve().then(() => second.insertTask(task("second"))),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find(
      (result) => result.status === "rejected",
    ) as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(MarkdownVaultCapacityError);
    const reloaded = new MarkdownBackend(vault);
    reloaded.initialize();
    expect(reloaded.listTasks()).toHaveLength(2);
    expect(reloaded.getCapacityInfo().recognizedFiles).toBe(2);
  });
});
