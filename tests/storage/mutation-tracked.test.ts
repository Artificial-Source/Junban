import { describe, expect, it, vi } from "vitest";
import type { IStorage } from "../../src/storage/interface.js";
import { createMutationTrackedStorage } from "../../src/storage/mutation-tracked.js";

describe("mutation-tracked storage", () => {
  it("marks direct service, settings, plugin, and AI writes dirty automatically", () => {
    const target = {
      insertTask: vi.fn(() => ({ changes: 1 })),
      setAppSetting: vi.fn(),
      savePluginSettings: vi.fn(),
      insertChatMessage: vi.fn(() => ({ changes: 1 })),
      insertAiMemory: vi.fn(),
      listTasks: vi.fn(() => []),
    } as unknown as IStorage;
    const markDirty = vi.fn();
    const storage = createMutationTrackedStorage(target, markDirty);

    storage.insertTask({} as never);
    storage.setAppSetting("theme", "dark");
    storage.savePluginSettings("plugin", "{}");
    storage.insertChatMessage({} as never);
    storage.insertAiMemory({} as never);
    expect(markDirty).toHaveBeenCalledTimes(5);

    storage.listTasks();
    expect(markDirty).toHaveBeenCalledTimes(5);
  });

  it("reserves a dirty revision before attempting a mutation", () => {
    const target = {
      updateTask: vi.fn(() => {
        throw new Error("constraint failed");
      }),
    } as unknown as IStorage;
    const markDirty = vi.fn();
    const storage = createMutationTrackedStorage(target, markDirty);

    expect(() => storage.updateTask("missing", {})).toThrow("constraint failed");
    expect(markDirty).toHaveBeenCalledTimes(1);
  });
});
