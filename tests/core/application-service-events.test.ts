import { describe, expect, it, vi } from "vitest";
import type { EventName } from "../../src/core/event-bus.js";
import { createTestServices } from "../integration/helpers.js";

describe("application service event commit boundary", () => {
  it("emits settings, comments, sessions, and memories only after transactions commit", async () => {
    const services = createTestServices();
    const originalTransaction = services.storage.runInTransaction.bind(services.storage);
    let transactionOpen = false;
    vi.spyOn(services.storage, "runInTransaction").mockImplementation((operation) => {
      transactionOpen = true;
      try {
        return originalTransaction(operation);
      } finally {
        transactionOpen = false;
      }
    });

    const eventStates: Array<{ event: EventName; transactionOpen: boolean }> = [];
    for (const event of [
      "setting:change",
      "comment:change",
      "ai-session:change",
      "ai-memory:change",
    ] as const) {
      services.eventBus.on(event, () => eventStates.push({ event, transactionOpen }));
    }

    services.appSettingsService.setForClient("font_size", "17");
    const task = await services.taskService.create({ title: "Comment target" });
    await services.taskCommentService.create(task.id, { content: "Committed comment" });
    const memory = await services.aiMemoryService.create({ content: "Committed memory" });
    services.storage.insertChatMessage({
      sessionId: "session-1",
      role: "user",
      content: "hello",
      toolCallId: null,
      toolCalls: null,
      createdAt: "2026-07-12T00:00:00.000Z",
    });
    await services.chatSessionService.rename("session-1", { title: "Committed title" });
    await services.aiMemoryService.delete(memory.id);

    expect(eventStates.map(({ event }) => event)).toEqual([
      "setting:change",
      "comment:change",
      "ai-memory:change",
      "ai-session:change",
      "ai-memory:change",
    ]);
    expect(eventStates.every((state) => !state.transactionOpen)).toBe(true);
  });

  it("emits no success invalidation when persistence rolls back", async () => {
    const services = createTestServices();
    const settingListener = vi.fn();
    const memoryListener = vi.fn();
    services.eventBus.on("setting:change", settingListener);
    services.eventBus.on("ai-memory:change", memoryListener);

    vi.spyOn(services.storage, "setAppSetting").mockImplementation(() => {
      throw new Error("setting write failed");
    });
    expect(() => services.appSettingsService.setForClient("font_size", "19")).toThrow(
      "setting write failed",
    );
    expect(settingListener).not.toHaveBeenCalled();

    vi.spyOn(services.storage, "insertAiMemory").mockImplementation(() => {
      throw new Error("memory write failed");
    });
    await expect(services.aiMemoryService.create({ content: "not committed" })).rejects.toThrow(
      "memory write failed",
    );
    expect(memoryListener).not.toHaveBeenCalled();
    expect(services.appSettingsService.getForClient("font_size")).toBeNull();
    expect(services.aiMemoryService.list()).toEqual([]);
  });
});
