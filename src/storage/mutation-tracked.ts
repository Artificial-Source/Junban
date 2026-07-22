import type { IStorage, MutationResult } from "./interface.js";

type StorageMethod = IStorage[keyof IStorage];
type StorageMethodResult<Method extends StorageMethod> = Method extends (
  ...args: never[]
) => infer Result
  ? Result
  : never;

type ReadClassification<Method extends StorageMethod> = {
  readonly kind: "read";
  /** Carries the complete method signature, including generic/overloaded call signatures. */
  readonly signature?: Method;
};

type WriteClassification<Method extends StorageMethod> = {
  readonly kind: "write";
  /**
   * MutationResult methods can prove whether state changed. Successful void
   * methods are write commands and therefore imply a state change.
   */
  readonly dirty: StorageMethodResult<Method> extends MutationResult ? "changes" : "success";
  readonly signature?: Method;
};

type TransactionClassification<Method extends StorageMethod> = {
  readonly kind: "transaction";
  readonly signature?: Method;
};

type StorageMethodClassification<Method extends StorageMethod> =
  | ReadClassification<Method>
  | WriteClassification<Method>
  | TransactionClassification<Method>;

type StorageMethodClassifications = {
  readonly [Method in keyof IStorage]: StorageMethodClassification<IStorage[Method]>;
};

/**
 * Exhaustive durability classification for IStorage. The mapped type makes a
 * new method a compile error until it is classified. Each entry also carries
 * its complete IStorage signature, and write result policy must be updated if
 * a method changes between MutationResult and command-style void semantics.
 */
export const STORAGE_METHOD_CLASSIFICATIONS: StorageMethodClassifications = {
  listTasks: { kind: "read" },
  listTasksFiltered: { kind: "read" },
  listTasksByParent: { kind: "read" },
  getTask: { kind: "read" },
  getTaskByRecurrenceSourceId: { kind: "read" },
  getTaskByCreationIdentity: { kind: "read" },
  insertTask: { kind: "write", dirty: "changes" },
  insertTaskWithId: { kind: "write", dirty: "changes" },
  insertManyTasksWithIds: { kind: "write", dirty: "changes" },
  updateTask: { kind: "write", dirty: "changes" },
  deleteTask: { kind: "write", dirty: "changes" },
  deleteManyTasks: { kind: "write", dirty: "changes" },
  deleteTaskRows: { kind: "write", dirty: "changes" },
  updateManyTasks: { kind: "write", dirty: "changes" },
  listTasksDueForReminder: { kind: "read" },

  listOperationReceipts: { kind: "read" },
  getOperationReceipt: { kind: "read" },
  insertOperationReceipt: { kind: "write", dirty: "changes" },
  updateOperationReceipt: { kind: "write", dirty: "changes" },
  deleteOperationReceipt: { kind: "write", dirty: "changes" },
  deleteOperationReceipts: { kind: "write", dirty: "changes" },
  getOperationReceiptAuthority: { kind: "read" },
  setOperationReceiptAuthority: { kind: "write", dirty: "success" },

  acquireReminderDeliveryLease: { kind: "write", dirty: "changes" },
  renewReminderDeliveryLease: { kind: "write", dirty: "changes" },
  releaseReminderDeliveryLease: { kind: "write", dirty: "changes" },
  reconcileReminderOccurrences: { kind: "write", dirty: "changes" },
  getReminderOccurrence: { kind: "read" },
  getReminderOccurrencesByIds: { kind: "read" },
  insertReminderOccurrence: { kind: "write", dirty: "success" },
  upsertReminderOccurrences: { kind: "write", dirty: "changes" },
  deleteReminderOccurrence: { kind: "write", dirty: "changes" },
  claimDueReminderOccurrences: { kind: "write", dirty: "changes" },
  completeReminderOccurrence: { kind: "write", dirty: "changes" },
  failReminderOccurrence: { kind: "write", dirty: "changes" },
  getReminderDeliveryDiagnostics: { kind: "read" },
  listReminderOccurrencesByTaskIds: { kind: "read" },

  getTaskTags: { kind: "read" },
  getTaskTagsByTaskIds: { kind: "read" },
  listAllTaskTags: { kind: "read" },
  insertTaskTag: { kind: "write", dirty: "changes" },
  insertManyTaskTags: { kind: "write", dirty: "changes" },
  deleteTaskTags: { kind: "write", dirty: "changes" },
  deleteManyTaskTags: { kind: "write", dirty: "changes" },

  listProjects: { kind: "read" },
  getProject: { kind: "read" },
  getProjectByName: { kind: "read" },
  insertProject: { kind: "write", dirty: "changes" },
  updateProject: { kind: "write", dirty: "changes" },
  deleteProject: { kind: "write", dirty: "changes" },

  listTags: { kind: "read" },
  getTag: { kind: "read" },
  getTagByName: { kind: "read" },
  insertTag: { kind: "write", dirty: "changes" },
  deleteTag: { kind: "write", dirty: "changes" },

  loadPluginSettings: { kind: "read" },
  savePluginSettings: { kind: "write", dirty: "success" },

  getAppSetting: { kind: "read" },
  listAllAppSettings: { kind: "read" },
  setAppSetting: { kind: "write", dirty: "success" },
  deleteAppSetting: { kind: "write", dirty: "changes" },

  listChatMessages: { kind: "read" },
  insertChatMessage: { kind: "write", dirty: "changes" },
  deleteChatSession: { kind: "write", dirty: "changes" },
  getLatestSessionId: { kind: "read" },
  listChatSessions: { kind: "read" },
  renameChatSession: { kind: "write", dirty: "success" },

  getPluginPermissions: { kind: "read" },
  setPluginPermissions: { kind: "write", dirty: "success" },
  deletePluginPermissions: { kind: "write", dirty: "changes" },

  listTemplates: { kind: "read" },
  getTemplate: { kind: "read" },
  insertTemplate: { kind: "write", dirty: "changes" },
  updateTemplate: { kind: "write", dirty: "changes" },
  deleteTemplate: { kind: "write", dirty: "changes" },

  listSections: { kind: "read" },
  getSection: { kind: "read" },
  getSectionsByIds: { kind: "read" },
  insertSection: { kind: "write", dirty: "changes" },
  updateSection: { kind: "write", dirty: "changes" },
  deleteSection: { kind: "write", dirty: "changes" },

  listTaskComments: { kind: "read" },
  listTaskCommentsByTaskIds: { kind: "read" },
  getTaskComment: { kind: "read" },
  getTaskCommentsByIds: { kind: "read" },
  insertTaskComment: { kind: "write", dirty: "changes" },
  insertManyTaskComments: { kind: "write", dirty: "changes" },
  updateTaskComment: { kind: "write", dirty: "changes" },
  deleteTaskComment: { kind: "write", dirty: "changes" },

  listTaskActivity: { kind: "read" },
  listTaskActivityByTaskIds: { kind: "read" },
  getTaskActivity: { kind: "read" },
  getTaskActivityByIds: { kind: "read" },
  insertTaskActivity: { kind: "write", dirty: "changes" },
  insertManyTaskActivity: { kind: "write", dirty: "changes" },
  deleteTaskActivity: { kind: "write", dirty: "changes" },

  listTaskRelations: { kind: "read" },
  getTaskRelations: { kind: "read" },
  getTaskRelationsByTaskIds: { kind: "read" },
  insertTaskRelation: { kind: "write", dirty: "changes" },
  insertManyTaskRelations: { kind: "write", dirty: "changes" },
  deleteTaskRelation: { kind: "write", dirty: "changes" },
  deleteAllTaskRelations: { kind: "write", dirty: "changes" },

  getDailyStat: { kind: "read" },
  upsertDailyStat: { kind: "write", dirty: "changes" },
  listDailyStats: { kind: "read" },

  listAiMemories: { kind: "read" },
  insertAiMemory: { kind: "write", dirty: "changes" },
  updateAiMemory: { kind: "write", dirty: "changes" },
  deleteAiMemory: { kind: "write", dirty: "changes" },

  captureCompleteBackupSnapshot: { kind: "read" },
  isCompleteBackupRestoreReady: { kind: "read" },
  restoreCompleteBackupSnapshot: { kind: "write", dirty: "changes" },

  runInTransaction: { kind: "transaction" },
};

type TransactionFrame = { changed: boolean };

export interface MutationTrackingReservation {
  markDirty(): void;
}

export interface MutationTrackingLifecycle {
  reserveMutation(): MutationTrackingReservation;
}

function reportsStateChange(result: unknown): result is MutationResult {
  return (
    typeof result === "object" &&
    result !== null &&
    "changes" in result &&
    typeof result.changes === "number" &&
    result.changes > 0
  );
}

/**
 * Decorates IStorage so committed state changes dirty the durable sql.js image.
 * Reads are passed through. Every write and outer transaction reserves lifecycle
 * acceptance before touching the backend, then successful changes are classified
 * dirty after the write returns or the outer transaction commits.
 */
export function createMutationTrackedStorage(
  storage: IStorage,
  lifecycle: MutationTrackingLifecycle,
): IStorage {
  const wrappedMethods = new Map<keyof IStorage, StorageMethod>();
  const transactionFrames: TransactionFrame[] = [];

  const recordTransactionStateChange = (): void => {
    const transaction = transactionFrames.at(-1);
    if (!transaction) {
      throw new Error("Transaction state change was recorded without an active transaction");
    }
    transaction.changed = true;
  };

  return new Proxy(storage, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown;
      if (typeof value !== "function" || !Object.hasOwn(STORAGE_METHOD_CLASSIFICATIONS, property)) {
        return value;
      }

      const method = property as keyof IStorage;
      const classification = STORAGE_METHOD_CLASSIFICATIONS[method];
      if (classification.kind === "read") return value;

      const cached = wrappedMethods.get(method);
      if (cached) return cached;

      const wrapped = (...args: unknown[]): unknown => {
        if (classification.kind === "write") {
          const reservation = lifecycle.reserveMutation();
          const result = Reflect.apply(value, target, args) as unknown;
          if (classification.dirty === "success" || reportsStateChange(result)) {
            if (transactionFrames.length > 0) {
              recordTransactionStateChange();
            } else {
              reservation.markDirty();
            }
          }
          return result;
        }

        const outermost = transactionFrames.length === 0;
        const reservation = outermost ? lifecycle.reserveMutation() : null;
        const frame: TransactionFrame = { changed: false };
        transactionFrames.push(frame);
        let result: unknown;
        try {
          result = Reflect.apply(value, target, args) as unknown;
        } catch (error) {
          transactionFrames.pop();
          throw error;
        }
        transactionFrames.pop();
        if (frame.changed) {
          const parent = transactionFrames.at(-1);
          if (parent) parent.changed = true;
          else reservation?.markDirty();
        }
        return result;
      };
      wrappedMethods.set(method, wrapped as StorageMethod);
      return wrapped;
    },
  });
}
