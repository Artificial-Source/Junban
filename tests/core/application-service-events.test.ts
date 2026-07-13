import { describe, expect, it, vi } from "vitest";
import { AppSettingsService } from "../../src/core/app-settings.js";
import { EventBus, type EventName } from "../../src/core/event-bus.js";
import { PostCommitDurabilityError } from "../../src/core/errors.js";
import { TaskCommentService } from "../../src/core/task-comments.js";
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

    await services.appSettingsService.setForClient("font_size", "17");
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
    await expect(services.appSettingsService.setForClient("font_size", "19")).rejects.toThrow(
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

  it("retains a committed setting across disk failure and retries only durability", async () => {
    const services = createTestServices();
    const eventBus = new EventBus();
    const order: string[] = [];
    const originalSet = services.storage.setAppSetting.bind(services.storage);
    const setSetting = vi
      .spyOn(services.storage, "setAppSetting")
      .mockImplementation((key, value) => {
        order.push("write");
        originalSet(key, value);
      });
    const postCommit = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(async () => {
        order.push("flush-failed");
        throw new Error("ENOSPC");
      })
      .mockImplementationOnce(async () => {
        order.push("flush-succeeded");
      });
    eventBus.on("setting:change", () => order.push("event"));
    const service = new AppSettingsService(services.storage, {
      postCommit,
      eventPublisher: eventBus,
    });

    const durabilityError = await service
      .setForClient("font_size", "20")
      .catch((error: unknown) => error);
    expect(durabilityError).toMatchObject({
      name: "PostCommitDurabilityError",
      committed: true,
      retryable: true,
    });
    expect(durabilityError).toBeInstanceOf(PostCommitDurabilityError);
    expect(service.getForClient("font_size")).toBe("20");
    expect(setSetting).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["write", "flush-failed"]);

    await expect(service.setForClient("font_size", "20")).resolves.toEqual({
      key: "font_size",
      value: "20",
    });
    expect(setSetting).toHaveBeenCalledTimes(1);
    expect(postCommit).toHaveBeenCalledTimes(2);
    expect(order).toEqual(["write", "flush-failed", "flush-succeeded", "event"]);

    await (durabilityError as PostCommitDurabilityError).retryDurability?.();
    expect(setSetting).toHaveBeenCalledTimes(1);
    expect(postCommit).toHaveBeenCalledTimes(2);
  });

  it("replays one committed comment result after disk failure without inserting twice", async () => {
    const services = createTestServices();
    const task = await services.taskService.create({ title: "Durability target" });
    const eventBus = new EventBus();
    const order: string[] = [];
    const originalInsert = services.storage.insertTaskComment.bind(services.storage);
    const insertComment = vi
      .spyOn(services.storage, "insertTaskComment")
      .mockImplementation((comment) => {
        order.push("write");
        originalInsert(comment);
      });
    const postCommit = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(async () => {
        order.push("flush-failed");
        throw new Error("AppData write failed");
      })
      .mockImplementationOnce(async () => {
        order.push("flush-succeeded");
      });
    const event = vi.fn(() => order.push("event"));
    eventBus.on("comment:change", event);
    const service = new TaskCommentService(services.storage, services.taskService, {
      postCommit,
      eventPublisher: eventBus,
    });

    await expect(service.create(task.id, { content: "Keep me once" })).rejects.toMatchObject({
      committed: true,
      retryable: true,
    });
    const [committed] = service.list(task.id);
    expect(committed.content).toBe("Keep me once");
    expect(insertComment).toHaveBeenCalledTimes(1);
    expect(event).not.toHaveBeenCalled();

    const retried = await service.create(task.id, { content: "Keep me once" });
    expect(retried).toEqual(committed);
    expect(service.list(task.id)).toEqual([committed]);
    expect(insertComment).toHaveBeenCalledTimes(1);
    expect(event).toHaveBeenCalledWith({
      operation: "create",
      commentId: committed.id,
      taskId: task.id,
    });
    expect(order).toEqual(["write", "flush-failed", "flush-succeeded", "event"]);
  });
});
