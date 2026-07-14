import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  AiMemoryRow,
  IStorage,
  ProjectRow,
  SectionRow,
  TagRow,
  TaskRow,
  TemplateRow,
} from "../../src/storage/interface.js";
import { reminderOccurrenceId } from "../../src/storage/interface.js";

export interface StorageContractHarness {
  storage: IStorage;
  cleanup?: () => void;
}

const NOW = "2026-07-12T12:00:00.000Z";

function task(overrides: Partial<TaskRow> = {}): TaskRow {
  return {
    id: "task-1",
    title: "Contract task",
    description: "Contract description",
    status: "pending",
    priority: null,
    dueDate: null,
    dueTime: false,
    completedAt: null,
    projectId: null,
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
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function project(overrides: Partial<ProjectRow> = {}): ProjectRow {
  return {
    id: "project-1",
    name: "Contract project",
    color: "#123456",
    icon: null,
    parentId: null,
    isFavorite: false,
    viewStyle: "list",
    sortOrder: 0,
    archived: false,
    createdAt: NOW,
    ...overrides,
  };
}

function tag(overrides: Partial<TagRow> = {}): TagRow {
  return { id: "tag-1", name: "contract", color: "#654321", ...overrides };
}

function section(overrides: Partial<SectionRow> = {}): SectionRow {
  return {
    id: "section-1",
    projectId: "project-1",
    name: "Contract section",
    sortOrder: 0,
    isCollapsed: false,
    createdAt: NOW,
    ...overrides,
  };
}

function template(overrides: Partial<TemplateRow> = {}): TemplateRow {
  return {
    id: "template-1",
    name: "Contract template",
    title: "From contract",
    description: "Template description",
    priority: 2,
    tags: '["contract"]',
    projectId: null,
    recurrence: "FREQ=WEEKLY",
    sortOrder: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function memory(overrides: Partial<AiMemoryRow> = {}): AiMemoryRow {
  return {
    id: "memory-1",
    content: "Contract memory",
    category: "context",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/**
 * Reusable behavioral contract for every synchronous IStorage backend.
 * Backend-specific persistence and failure-mode tests remain beside each adapter.
 */
export function defineStorageContract(
  backendName: string,
  createHarness: () => StorageContractHarness,
  options: { testTimeout?: number } = {},
): void {
  describe(`${backendName} storage contract`, { timeout: options.testTimeout }, () => {
    let harness: StorageContractHarness;
    let storage: IStorage;

    beforeEach(() => {
      harness = createHarness();
      storage = harness.storage;
    });

    afterEach(() => {
      harness?.cleanup?.();
    });

    it("round-trips task, project, tag, and section behavior", () => {
      expect(storage.insertProject(project()).changes).toBe(1);
      expect(storage.insertSection(section()).changes).toBe(1);
      expect(storage.insertTag(tag()).changes).toBe(1);
      expect(
        storage.insertTask(
          task({
            projectId: "project-1",
            sectionId: "section-1",
            dueDate: "2026-07-20T00:00:00.000Z",
            priority: 2,
          }),
        ).changes,
      ).toBe(1);
      expect(storage.insertTaskTag("task-1", "tag-1").changes).toBe(1);

      expect(storage.getTask("task-1")[0]).toMatchObject({
        title: "Contract task",
        description: "Contract description",
        projectId: "project-1",
        sectionId: "section-1",
      });
      expect(storage.listTasksFiltered({ projectId: "project-1", priority: 2 })).toHaveLength(1);
      expect(storage.getTaskTagsByTaskIds(["task-1"])[0]).toMatchObject({
        task_tags: { taskId: "task-1", tagId: "tag-1" },
        tags: { name: "contract" },
      });
      expect(storage.getTag("tag-1")).toEqual([tag()]);
      expect(storage.getProjectByName("Contract project")).toHaveLength(1);
      expect(storage.getTagByName("contract")).toHaveLength(1);
      expect(storage.listSections("project-1")).toEqual([section()]);

      expect(storage.updateTask("task-1", { title: "Updated task" }).changes).toBe(1);
      expect(storage.updateProject("project-1", { isFavorite: true }).changes).toBe(1);
      expect(storage.updateSection("section-1", { isCollapsed: true }).changes).toBe(1);
      expect(storage.getTask("task-1")[0].title).toBe("Updated task");
      expect(storage.getProject("project-1")[0].isFavorite).toBe(true);
      expect(storage.getSection("section-1")?.isCollapsed).toBe(true);

      expect(storage.deleteTag("tag-1").changes).toBe(1);
      expect(storage.getTaskTags("task-1")).toEqual([]);
      expect(storage.deleteSection("section-1").changes).toBe(1);
      expect(storage.getTask("task-1")[0].sectionId).toBeNull();
      expect(storage.deleteProject("project-1").changes).toBe(1);
      expect(storage.getTask("task-1")[0].projectId).toBeNull();
      expect(storage.deleteTask("task-1").changes).toBe(1);
      expect(storage.getTask("task-1")).toEqual([]);
    });

    it("batches exact task ownership reads, writes, and child-first deletion", () => {
      storage.insertProject(project());
      storage.insertSection(section());
      storage.insertTag(tag());
      const parent = task({ id: "batch-parent", title: "Batch parent" });
      const child = task({
        id: "batch-child",
        title: "Batch child",
        parentId: parent.id,
        projectId: "project-1",
        sectionId: "section-1",
      });
      expect(storage.insertManyTasksWithIds([parent, child]).changes).toBe(2);
      expect(
        storage.insertManyTaskTags([
          { taskId: parent.id, tagId: "tag-1" },
          { taskId: child.id, tagId: "tag-1" },
        ]).changes,
      ).toBe(2);
      const comments = [parent, child].map((row) => ({
        id: `comment-${row.id}`,
        taskId: row.id,
        content: row.title,
        createdAt: NOW,
        updatedAt: NOW,
      }));
      const activity = [parent, child].map((row) => ({
        id: `activity-${row.id}`,
        taskId: row.id,
        action: "created",
        field: null,
        oldValue: null,
        newValue: null,
        createdAt: NOW,
      }));
      expect(storage.insertManyTaskComments(comments).changes).toBe(2);
      expect(storage.insertManyTaskActivity(activity).changes).toBe(2);
      expect(
        storage.insertManyTaskRelations([
          { taskId: parent.id, relatedTaskId: child.id, type: "blocks" },
        ]).changes,
      ).toBe(1);
      const reminder = {
        id: reminderOccurrenceId(child.id, NOW),
        taskId: child.id,
        scheduledAt: NOW,
        status: "pending" as const,
        claimOwner: null,
        claimExpiresAt: null,
        attempts: 0,
        nextAttemptAt: NOW,
        deliveredAt: null,
        deliveredChannel: null,
        lastError: null,
        createdAt: NOW,
        updatedAt: NOW,
      };
      expect(storage.upsertReminderOccurrences([reminder]).changes).toBe(1);

      expect(storage.getSectionsByIds(["section-1", "missing", "section-1"])).toEqual([section()]);
      expect(storage.getTaskCommentsByIds([comments[1].id, "missing"])).toEqual([comments[1]]);
      expect(storage.getTaskActivityByIds([activity[0].id, "missing"])).toEqual([activity[0]]);
      expect(storage.getReminderOccurrencesByIds([reminder.id, "missing"])).toEqual([reminder]);
      expect(
        storage
          .listTaskCommentsByTaskIds([parent.id, child.id])
          .sort((left, right) => left.id.localeCompare(right.id)),
      ).toEqual([...comments].sort((left, right) => left.id.localeCompare(right.id)));
      expect(
        storage
          .listTaskActivityByTaskIds([parent.id, child.id])
          .sort((left, right) => left.id.localeCompare(right.id)),
      ).toEqual([...activity].sort((left, right) => left.id.localeCompare(right.id)));
      expect(storage.getTaskRelationsByTaskIds([parent.id, child.id])).toEqual([
        { taskId: parent.id, relatedTaskId: child.id, type: "blocks" },
      ]);

      expect(storage.deleteTaskRows([child.id, parent.id]).changes).toBeGreaterThan(0);
      expect(storage.getTask(parent.id)).toEqual([]);
      expect(storage.getTask(child.id)).toEqual([]);
      expect(storage.getReminderOccurrencesByIds([reminder.id])).toEqual([reminder]);
    });

    it("keeps same-slug projects and same-title/suffix tasks distinct", () => {
      storage.insertProject(project({ id: "project-cafe", name: "Café" }));
      storage.insertProject(project({ id: "project-cafe-plain", name: "Cafe" }));
      storage.insertTask(task({ id: "task-first-shared", title: "Same title" }));
      storage.insertTask(task({ id: "task-second-shared", title: "Same title" }));

      expect(storage.getProject("project-cafe")[0].name).toBe("Café");
      expect(storage.getProject("project-cafe-plain")[0].name).toBe("Cafe");
      expect(storage.getTask("task-first-shared")[0].id).toBe("task-first-shared");
      expect(storage.getTask("task-second-shared")[0].id).toBe("task-second-shared");
      expect(storage.listTasks()).toHaveLength(2);
    });

    it("round-trips templates, app settings, and plugin state", () => {
      storage.insertProject(project());
      expect(storage.insertTemplate(template({ projectId: "project-1" })).changes).toBe(1);
      expect(storage.getTemplate("template-1")).toMatchObject({
        title: "From contract",
        description: "Template description",
        projectId: "project-1",
      });
      expect(storage.updateTemplate("template-1", { priority: 1 }).changes).toBe(1);
      expect(storage.getTemplate("template-1")?.priority).toBe(1);
      expect(storage.deleteTemplate("template-1").changes).toBe(1);
      expect(storage.getTemplate("template-1")).toBeUndefined();

      storage.setAppSetting("theme", "dark");
      storage.setAppSetting("density", "compact");
      expect(storage.getAppSetting("theme")?.value).toBe("dark");
      expect(
        storage
          .listAllAppSettings()
          .map(({ key }) => key)
          .sort(),
      ).toEqual(["density", "theme"]);
      expect(storage.deleteAppSetting("missing").changes).toBe(0);

      storage.savePluginSettings("contract-plugin", '{"enabled":true}');
      storage.setPluginPermissions("contract-plugin", ["task:read", "storage"]);
      expect(storage.loadPluginSettings("contract-plugin")?.settings).toBe('{"enabled":true}');
      expect(storage.getPluginPermissions("contract-plugin")).toEqual(["task:read", "storage"]);
      expect(storage.deletePluginPermissions("contract-plugin").changes).toBe(1);
      expect(storage.getPluginPermissions("contract-plugin")).toBeNull();
    });

    it("keeps chat messages and session metadata consistent", () => {
      storage.insertChatMessage({
        sessionId: "session-old",
        role: "user",
        content: "Older session title that is intentionally longer than forty characters",
        toolCallId: null,
        toolCalls: null,
        createdAt: "2026-07-10T10:00:00.000Z",
      });
      storage.insertChatMessage({
        sessionId: "session-new",
        role: "assistant",
        content: "assistant first",
        toolCallId: null,
        toolCalls: null,
        createdAt: "2026-07-11T10:00:00.000Z",
      });
      storage.insertChatMessage({
        sessionId: "session-new",
        role: "user",
        content: "New user title",
        toolCallId: null,
        toolCalls: null,
        createdAt: "2026-07-12T10:00:00.000Z",
      });

      expect(storage.listChatMessages("session-new").map(({ content }) => content)).toEqual([
        "assistant first",
        "New user title",
      ]);
      expect(storage.getLatestSessionId()).toEqual({ sessionId: "session-new" });
      expect(storage.listChatSessions()).toEqual([
        {
          sessionId: "session-new",
          title: "New user title",
          createdAt: "2026-07-11T10:00:00.000Z",
          messageCount: 2,
        },
        {
          sessionId: "session-old",
          title: "Older session title that is intentionall",
          createdAt: "2026-07-10T10:00:00.000Z",
          messageCount: 1,
        },
      ]);

      storage.renameChatSession("session-new", "Renamed session");
      expect(storage.listChatSessions()[0].title).toBe("Renamed session");
      expect(storage.deleteChatSession("session-new").changes).toBe(2);
      expect(storage.listChatMessages("session-new")).toEqual([]);
    });

    it("keeps case-distinct chat sessions and task metadata independent", () => {
      for (const id of ["abc", "ABC"]) {
        storage.insertTask(task({ id, title: `Case task ${id}` }));
        storage.insertTaskComment({
          id: `comment-${id}`,
          taskId: id,
          content: `Comment ${id}`,
          createdAt: NOW,
          updatedAt: NOW,
        });
        storage.insertTaskActivity({
          id: `activity-${id}`,
          taskId: id,
          action: "created",
          field: null,
          oldValue: null,
          newValue: null,
          createdAt: NOW,
        });
        storage.insertReminderOccurrence({
          id: reminderOccurrenceId(id, NOW),
          taskId: id,
          scheduledAt: NOW,
          status: "pending",
          claimOwner: null,
          claimExpiresAt: null,
          attempts: 0,
          nextAttemptAt: NOW,
          deliveredAt: null,
          deliveredChannel: null,
          lastError: null,
          createdAt: NOW,
          updatedAt: NOW,
        });
        storage.insertChatMessage({
          sessionId: id,
          role: "user",
          content: `Chat ${id}`,
          toolCallId: null,
          toolCalls: null,
          createdAt: NOW,
        });
      }

      storage.insertTaskRelation({ taskId: "abc", relatedTaskId: "ABC", type: "blocks" });

      expect(storage.listChatMessages("abc")[0].content).toBe("Chat abc");
      expect(storage.listChatMessages("ABC")[0].content).toBe("Chat ABC");
      expect(storage.listTaskComments("abc")[0].content).toBe("Comment abc");
      expect(storage.listTaskComments("ABC")[0].content).toBe("Comment ABC");
      expect(storage.getTaskComment("comment-abc")?.taskId).toBe("abc");
      expect(storage.getTaskComment("comment-ABC")?.taskId).toBe("ABC");
      expect(storage.listTaskActivity("abc")[0].id).toBe("activity-abc");
      expect(storage.listTaskActivity("ABC")[0].id).toBe("activity-ABC");
      expect(storage.getTaskActivity("activity-abc")?.taskId).toBe("abc");
      expect(storage.listTaskCommentsByTaskIds(["ABC", "missing"])).toEqual([
        expect.objectContaining({ id: "comment-ABC", taskId: "ABC" }),
      ]);
      expect(storage.listTaskActivityByTaskIds(["abc", "missing"])).toEqual([
        expect.objectContaining({ id: "activity-abc", taskId: "abc" }),
      ]);
      expect(storage.getTaskRelationsByTaskIds(["ABC"])).toEqual([
        { taskId: "abc", relatedTaskId: "ABC", type: "blocks" },
      ]);
      expect(storage.listReminderOccurrencesByTaskIds(["abc", "missing"])).toEqual([
        expect.objectContaining({ id: reminderOccurrenceId("abc", NOW), taskId: "abc" }),
      ]);
      expect(storage.listTaskCommentsByTaskIds([])).toEqual([]);
      expect(storage.listTaskActivityByTaskIds([])).toEqual([]);
      expect(storage.getTaskRelationsByTaskIds([])).toEqual([]);
      expect(storage.listReminderOccurrencesByTaskIds([])).toEqual([]);
      expect(storage.deleteTaskActivity("activity-abc").changes).toBe(1);
      expect(storage.getTaskActivity("activity-abc")).toBeUndefined();
      expect(storage.getReminderOccurrence(reminderOccurrenceId("abc", NOW))?.taskId).toBe("abc");
      expect(storage.getReminderOccurrence(reminderOccurrenceId("ABC", NOW))?.taskId).toBe("ABC");
      expect(storage.deleteReminderOccurrence(reminderOccurrenceId("abc", NOW)).changes).toBe(1);
      expect(storage.getReminderOccurrence(reminderOccurrenceId("abc", NOW))).toBeUndefined();
    });

    it("round-trips AI memory behavior", () => {
      storage.insertAiMemory(memory());
      expect(storage.listAiMemories()).toEqual([memory()]);
      storage.updateAiMemory("memory-1", "Updated memory", "preference");
      expect(storage.listAiMemories()[0]).toMatchObject({
        id: "memory-1",
        content: "Updated memory",
        category: "preference",
        createdAt: NOW,
      });
      expect(storage.deleteAiMemory("memory-1").changes).toBe(1);
      expect(storage.deleteAiMemory("memory-1").changes).toBe(0);
    });

    it("indexes task creation identities uniquely", () => {
      storage.insertTask(
        task({ creationIdentity: "create-identity", creationFingerprint: "fingerprint" }),
      );
      expect(storage.getTaskByCreationIdentity("create-identity")).toMatchObject([
        { id: "task-1", creationFingerprint: "fingerprint" },
      ]);
      expect(() =>
        storage.insertTask(
          task({
            id: "task-2",
            creationIdentity: "create-identity",
            creationFingerprint: "fingerprint",
          }),
        ),
      ).toThrow();
      expect(storage.getTask("task-2")).toEqual([]);
    });

    it("persists operation receipts independently with duplicate identity protection", () => {
      const resultJson = JSON.stringify({ version: 1, hasValue: true, value: { id: "task-1" } });
      const receipt = {
        operation: "tasks.create",
        identity: "junban-1.1.123456789012345678901",
        identityVersion: 1,
        issuedAt: 1,
        fingerprint: "a".repeat(64),
        state: "committed" as const,
        resultJson,
        resultBytes: new TextEncoder().encode(resultJson).byteLength,
        reservedResultBytes: 0,
        createdAt: NOW,
        updatedAt: NOW,
      };
      storage.insertTask(task());
      expect(storage.insertOperationReceipt(receipt).changes).toBe(1);
      expect(() => storage.insertOperationReceipt(receipt)).toThrow();
      storage.deleteTask("task-1");
      expect(storage.getOperationReceipt(receipt.operation, receipt.identity)).toEqual(receipt);
      expect(storage.listOperationReceipts()).toEqual([receipt]);

      expect(
        storage.updateOperationReceipt(receipt.operation, receipt.identity, {
          state: "persistence-pending",
          updatedAt: "2026-07-12T13:00:00.000Z",
        }).changes,
      ).toBe(1);
      expect(storage.getOperationReceipt(receipt.operation, receipt.identity)).toMatchObject({
        state: "persistence-pending",
        resultJson,
      });
      storage.setOperationReceiptAuthority({
        scope: "task-mutations",
        prunedThroughIssuedAt: 1,
        updatedAt: NOW,
      });
      expect(storage.getOperationReceipt(receipt.operation, receipt.identity)).toMatchObject({
        state: "persistence-pending",
      });
      expect(
        storage.deleteOperationReceipts([
          { operation: receipt.operation, identity: receipt.identity },
          { operation: receipt.operation, identity: "missing" },
        ]).changes,
      ).toBe(1);
      storage.setOperationReceiptAuthority({
        scope: "task-mutations",
        prunedThroughIssuedAt: 1,
        updatedAt: NOW,
      });
      expect(storage.getOperationReceiptAuthority()).toMatchObject({
        prunedThroughIssuedAt: 1,
      });
      expect(() =>
        storage.setOperationReceiptAuthority({
          scope: "task-mutations",
          prunedThroughIssuedAt: 0,
          updatedAt: NOW,
        }),
      ).toThrow(/backwards/);
      expect(storage.getOperationReceipt(receipt.operation, receipt.identity)).toBeUndefined();
    });

    it("commits a transaction and rolls every mutation back on error", () => {
      storage.runInTransaction(() => {
        storage.insertProject(project());
        storage.insertTag(tag());
        storage.setAppSetting("committed", "yes");
      });
      expect(storage.getProject("project-1")).toHaveLength(1);
      expect(storage.getTagByName("contract")).toHaveLength(1);
      expect(storage.getAppSetting("committed")?.value).toBe("yes");

      expect(() =>
        storage.runInTransaction(() => {
          storage.insertTask(task());
          storage.insertTemplate(template());
          storage.savePluginSettings("rollback-plugin", "{}");
          storage.insertAiMemory(memory());
          throw new Error("injected transaction failure");
        }),
      ).toThrow("injected transaction failure");

      expect(storage.getTask("task-1")).toEqual([]);
      expect(storage.getTemplate("template-1")).toBeUndefined();
      expect(storage.loadPluginSettings("rollback-plugin")).toBeUndefined();
      expect(storage.listAiMemories()).toEqual([]);
    });

    it("enforces recurrence identity and duplicate-key error invariants atomically", () => {
      storage.insertTask(task({ id: "source", description: null }));
      storage.insertTask(
        task({ id: "occurrence-1", recurrenceSourceId: "source", description: null }),
      );
      expect(storage.getTaskByRecurrenceSourceId("source")[0].id).toBe("occurrence-1");

      expect(() =>
        storage.insertTask(
          task({ id: "occurrence-2", recurrenceSourceId: "source", description: null }),
        ),
      ).toThrow();
      expect(storage.getTask("occurrence-2")).toEqual([]);

      storage.insertTag(tag());
      storage.insertTaskTag("source", "tag-1");
      expect(() => storage.insertTaskTag("source", "tag-1")).toThrow();
      expect(storage.getTaskTags("source")).toHaveLength(1);

      storage.insertAiMemory(memory());
      expect(() => storage.insertAiMemory(memory({ content: "replacement" }))).toThrow();
      expect(storage.listAiMemories()[0].content).toBe("Contract memory");
    });

    it("reports no-op mutations and rejects missing references without partial writes", () => {
      expect(storage.updateTask("missing", { title: "Nope" }).changes).toBe(0);
      expect(storage.deleteProject("missing").changes).toBe(0);
      expect(storage.deleteTag("missing").changes).toBe(0);
      expect(storage.updateTemplate("missing", { title: "Nope" }).changes).toBe(0);
      expect(storage.updateSection("missing", { name: "Nope" }).changes).toBe(0);

      expect(() => storage.insertTask(task({ projectId: "missing-project" }))).toThrow();
      expect(() => storage.insertSection(section())).toThrow();
      expect(() => storage.insertTemplate(template({ projectId: "missing-project" }))).toThrow();
      expect(storage.listTasks()).toEqual([]);
      expect(storage.listSections("project-1")).toEqual([]);
      expect(storage.listTemplates()).toEqual([]);
    });
  });
}
