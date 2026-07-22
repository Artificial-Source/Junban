import { describe, expect, it, vi } from "vitest";
import type { IStorage } from "../../src/storage/interface.js";
import {
  createMutationTrackedStorage,
  STORAGE_METHOD_CLASSIFICATIONS,
} from "../../src/storage/mutation-tracked.js";

type CallableStorage = Record<string, (...args: unknown[]) => unknown>;

const READ_METHODS = [
  "captureCompleteBackupSnapshot",
  "getAppSetting",
  "getDailyStat",
  "getLatestSessionId",
  "getOperationReceipt",
  "getOperationReceiptAuthority",
  "getPluginPermissions",
  "getProject",
  "getProjectByName",
  "getReminderDeliveryDiagnostics",
  "getReminderOccurrence",
  "getReminderOccurrencesByIds",
  "getSection",
  "getSectionsByIds",
  "getTag",
  "getTagByName",
  "getTask",
  "getTaskActivity",
  "getTaskActivityByIds",
  "getTaskByCreationIdentity",
  "getTaskByRecurrenceSourceId",
  "getTaskComment",
  "getTaskCommentsByIds",
  "getTaskRelations",
  "getTaskRelationsByTaskIds",
  "getTaskTags",
  "getTaskTagsByTaskIds",
  "getTemplate",
  "isCompleteBackupRestoreReady",
  "listAiMemories",
  "listAllAppSettings",
  "listAllTaskTags",
  "listChatMessages",
  "listChatSessions",
  "listDailyStats",
  "listOperationReceipts",
  "listProjects",
  "listReminderOccurrencesByTaskIds",
  "listSections",
  "listTags",
  "listTaskActivity",
  "listTaskActivityByTaskIds",
  "listTaskComments",
  "listTaskCommentsByTaskIds",
  "listTaskRelations",
  "listTasks",
  "listTasksByParent",
  "listTasksDueForReminder",
  "listTasksFiltered",
  "listTemplates",
  "loadPluginSettings",
] as const;

const WRITE_METHODS = [
  "acquireReminderDeliveryLease",
  "claimDueReminderOccurrences",
  "completeReminderOccurrence",
  "deleteAiMemory",
  "deleteAllTaskRelations",
  "deleteAppSetting",
  "deleteChatSession",
  "deleteManyTaskTags",
  "deleteManyTasks",
  "deleteOperationReceipt",
  "deleteOperationReceipts",
  "deletePluginPermissions",
  "deleteProject",
  "deleteReminderOccurrence",
  "deleteSection",
  "deleteTag",
  "deleteTask",
  "deleteTaskActivity",
  "deleteTaskComment",
  "deleteTaskRelation",
  "deleteTaskRows",
  "deleteTaskTags",
  "deleteTemplate",
  "failReminderOccurrence",
  "insertAiMemory",
  "insertChatMessage",
  "insertManyTaskActivity",
  "insertManyTaskComments",
  "insertManyTaskRelations",
  "insertManyTaskTags",
  "insertManyTasksWithIds",
  "insertOperationReceipt",
  "insertProject",
  "insertReminderOccurrence",
  "insertSection",
  "insertTag",
  "insertTask",
  "insertTaskActivity",
  "insertTaskComment",
  "insertTaskRelation",
  "insertTaskTag",
  "insertTaskWithId",
  "insertTemplate",
  "reconcileReminderOccurrences",
  "releaseReminderDeliveryLease",
  "renameChatSession",
  "renewReminderDeliveryLease",
  "restoreCompleteBackupSnapshot",
  "savePluginSettings",
  "setAppSetting",
  "setOperationReceiptAuthority",
  "setPluginPermissions",
  "updateAiMemory",
  "updateManyTasks",
  "updateOperationReceipt",
  "updateProject",
  "updateSection",
  "updateTask",
  "updateTaskComment",
  "updateTemplate",
  "upsertDailyStat",
  "upsertReminderOccurrences",
] as const;

function createClassifiedTarget(changes: number): IStorage {
  return Object.fromEntries(
    Object.entries(STORAGE_METHOD_CLASSIFICATIONS).map(([method, classification]) => {
      if (classification.kind === "transaction") {
        return [method, (operation: () => unknown) => operation()];
      }
      if (classification.kind === "write" && classification.dirty === "changes") {
        return [method, () => ({ changes })];
      }
      return [method, () => undefined];
    }),
  ) as unknown as IStorage;
}

function invoke(storage: IStorage, method: keyof IStorage, ...args: unknown[]): unknown {
  return (storage as unknown as CallableStorage)[method](...args);
}

function trackingLifecycle(markDirty: () => void) {
  return { reserveMutation: vi.fn(() => ({ markDirty })) };
}

describe("mutation-tracked storage", () => {
  it("classifies every current IStorage method exactly once", () => {
    const classifiedReads = Object.entries(STORAGE_METHOD_CLASSIFICATIONS)
      .filter(([, classification]) => classification.kind === "read")
      .map(([method]) => method)
      .sort();
    const classifiedWrites = Object.entries(STORAGE_METHOD_CLASSIFICATIONS)
      .filter(([, classification]) => classification.kind === "write")
      .map(([method]) => method)
      .sort();
    const classifiedTransactions = Object.entries(STORAGE_METHOD_CLASSIFICATIONS)
      .filter(([, classification]) => classification.kind === "transaction")
      .map(([method]) => method)
      .sort();

    expect(classifiedReads).toEqual(READ_METHODS);
    expect(classifiedWrites).toEqual(WRITE_METHODS);
    expect(classifiedTransactions).toEqual(["runInTransaction"]);
  });

  it("never marks any classified read and marks every successful classified write", () => {
    const markDirty = vi.fn();
    const storage = createMutationTrackedStorage(
      createClassifiedTarget(1),
      trackingLifecycle(markDirty),
    );

    for (const method of READ_METHODS) invoke(storage, method);
    expect(markDirty).not.toHaveBeenCalled();

    for (const method of WRITE_METHODS) invoke(storage, method);
    expect(markDirty).toHaveBeenCalledTimes(WRITE_METHODS.length);
  });

  it("does not mark MutationResult writes, including batches, when no rows changed", () => {
    const markDirty = vi.fn();
    const storage = createMutationTrackedStorage(
      createClassifiedTarget(0),
      trackingLifecycle(markDirty),
    );

    for (const [method, classification] of Object.entries(STORAGE_METHOD_CLASSIFICATIONS)) {
      if (classification.kind === "write" && classification.dirty === "changes") {
        invoke(storage, method as keyof IStorage);
      }
    }

    expect(markDirty).not.toHaveBeenCalled();
  });

  it("marks a successful transaction once and only after it commits", () => {
    const calls: string[] = [];
    const target = {
      insertTask: vi.fn(() => {
        calls.push("write");
        return { changes: 1 };
      }),
      updateManyTasks: vi.fn(() => ({ changes: 2 })),
      runInTransaction: vi.fn((operation: () => unknown) => {
        calls.push("begin");
        const result = operation();
        calls.push("commit");
        return result;
      }),
    } as unknown as IStorage;
    const markDirty = vi.fn(() => calls.push("dirty"));
    const storage = createMutationTrackedStorage(target, trackingLifecycle(markDirty));

    const result: "committed" = storage.runInTransaction(() => {
      storage.insertTask({} as never);
      storage.updateManyTasks([], {});
      expect(markDirty).not.toHaveBeenCalled();
      return "committed" as const;
    });

    expect(result).toBe("committed");
    expect(markDirty).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(["begin", "write", "commit", "dirty"]);
  });

  it("does not mark empty, unchanged, or rolled-back transactions", () => {
    const target = {
      updateManyTasks: vi.fn(() => ({ changes: 0 })),
      insertTask: vi.fn(() => ({ changes: 1 })),
      runInTransaction: vi.fn((operation: () => unknown) => operation()),
    } as unknown as IStorage;
    const markDirty = vi.fn();
    const storage = createMutationTrackedStorage(target, trackingLifecycle(markDirty));

    storage.runInTransaction(() => undefined);
    storage.runInTransaction(() => storage.updateManyTasks([], {}));
    expect(() =>
      storage.runInTransaction(() => {
        storage.insertTask({} as never);
        throw new Error("rolled back");
      }),
    ).toThrow("rolled back");

    expect(markDirty).not.toHaveBeenCalled();
  });

  it("coalesces nested committed transactions without leaking rolled-back inner writes", () => {
    const target = {
      insertTask: vi.fn(() => ({ changes: 1 })),
      runInTransaction: vi.fn((operation: () => unknown) => operation()),
    } as unknown as IStorage;
    const markDirty = vi.fn();
    const storage = createMutationTrackedStorage(target, trackingLifecycle(markDirty));

    storage.runInTransaction(() => {
      expect(() =>
        storage.runInTransaction(() => {
          storage.insertTask({} as never);
          throw new Error("inner rollback");
        }),
      ).toThrow("inner rollback");
      storage.runInTransaction(() => storage.insertTask({} as never));
    });

    expect(markDirty).toHaveBeenCalledTimes(1);
  });

  it("does not mark a write that fails before changing backend state", () => {
    const target = {
      updateTask: vi.fn(() => {
        throw new Error("constraint failed");
      }),
    } as unknown as IStorage;
    const markDirty = vi.fn();
    const storage = createMutationTrackedStorage(target, trackingLifecycle(markDirty));

    expect(() => storage.updateTask("missing", {})).toThrow("constraint failed");
    expect(markDirty).not.toHaveBeenCalled();
  });

  it("does not call a backend write or outer transaction when lifecycle preflight rejects", () => {
    const target = {
      insertTask: vi.fn(() => ({ changes: 1 })),
      runInTransaction: vi.fn((operation: () => unknown) => operation()),
    } as unknown as IStorage;
    const reserveMutation = vi.fn(() => {
      throw new Error("durability boundary closed");
    });
    const storage = createMutationTrackedStorage(target, { reserveMutation });

    expect(() => storage.insertTask({} as never)).toThrow("durability boundary closed");
    expect(() => storage.runInTransaction(() => undefined)).toThrow("durability boundary closed");
    expect(target.insertTask).not.toHaveBeenCalled();
    expect(target.runInTransaction).not.toHaveBeenCalled();
  });
});
