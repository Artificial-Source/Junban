import type { IStorage } from "./interface.js";

/**
 * Every IStorage operation in this set can change the SQLite image. Keeping the
 * list beside the storage contract makes direct service callers persistence-
 * safe without requiring them to remember a separate save call.
 */
const MUTATION_METHODS = new Set<keyof IStorage>([
  "insertTask",
  "insertTaskWithId",
  "updateTask",
  "deleteTask",
  "deleteManyTasks",
  "updateManyTasks",
  "insertTaskTag",
  "deleteTaskTags",
  "deleteManyTaskTags",
  "insertProject",
  "updateProject",
  "deleteProject",
  "insertTag",
  "deleteTag",
  "savePluginSettings",
  "setAppSetting",
  "deleteAppSetting",
  "insertChatMessage",
  "deleteChatSession",
  "renameChatSession",
  "setPluginPermissions",
  "deletePluginPermissions",
  "insertTemplate",
  "updateTemplate",
  "deleteTemplate",
  "insertSection",
  "updateSection",
  "deleteSection",
  "insertTaskComment",
  "updateTaskComment",
  "deleteTaskComment",
  "insertTaskActivity",
  "upsertDailyStat",
  "insertTaskRelation",
  "deleteTaskRelation",
  "deleteAllTaskRelations",
  "insertAiMemory",
  "updateAiMemory",
  "deleteAiMemory",
]);

export function createMutationTrackedStorage(storage: IStorage, markDirty: () => void): IStorage {
  const wrappedMethods = new Map<PropertyKey, unknown>();

  return new Proxy(storage, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function" || !MUTATION_METHODS.has(property as keyof IStorage)) {
        return value;
      }

      const cached = wrappedMethods.get(property);
      if (cached) return cached;

      const wrapped = (...args: unknown[]) => {
        // Reserve the dirty revision before the write. During acknowledged
        // shutdown this throws before SQLite can accept new state after the
        // final flush has begun.
        markDirty();
        return Reflect.apply(value, target, args) as unknown;
      };
      wrappedMethods.set(property, wrapped);
      return wrapped;
    },
  });
}
