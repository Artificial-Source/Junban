import { describe, expect, it, vi } from "vitest";
import { ChatManager } from "../../src/ai/chat.js";
import { createTestServices } from "../integration/helpers.js";

function insertChatMessage(
  services: ReturnType<typeof createTestServices>,
  sessionId = "session-1",
): void {
  services.storage.insertChatMessage({
    sessionId,
    role: "user",
    content: "hello",
    toolCallId: null,
    toolCalls: null,
    createdAt: "2026-07-12T00:00:00.000Z",
  });
}

describe("application service contracts", () => {
  it("keeps raw client settings validation and redaction in one service", async () => {
    const services = createTestServices();
    await services.appSettingsService.setForClient("font_size", "18");
    services.appSettingsService.setRaw("ai_api_key", "secret");
    services.appSettingsService.setRaw("complete_backup_restore_authority", "internal-marker");

    expect(services.appSettingsService.getForClient("font_size")).toBe("18");
    expect(services.appSettingsService.getForClient("ai_api_key")).toBe("[REDACTED]");
    expect(
      services.appSettingsService.getForClient("complete_backup_restore_authority"),
    ).toBeNull();
    expect(services.appSettingsService.listForClient()).toEqual({ font_size: "18" });
    await expect(services.appSettingsService.setForClient("ai_api_key", "exposed")).rejects.toThrow(
      'Setting key "ai_api_key" is not allowed',
    );
    await expect(
      services.appSettingsService.setForClient(
        "complete_backup_restore_authority",
        "replacement-marker",
      ),
    ).rejects.toThrow('Setting key "complete_backup_restore_authority" is not allowed');
    await expect(services.appSettingsService.setForClient("font_size", 18)).rejects.toThrow(
      "value must be a string",
    );
    await expect(
      services.appSettingsService.setForClient("font_size", { value: 18 }),
    ).rejects.toThrow("value must be a string");
  });

  it("owns comment validation, task existence, and canonical mutation outcomes", async () => {
    const services = createTestServices();
    await expect(services.taskCommentService.create("missing", { content: "hi" })).rejects.toThrow(
      "Task not found: missing",
    );
    await expect(services.taskCommentService.create("missing", { content: "" })).rejects.toThrow(
      "Validation failed",
    );

    const task = await services.taskService.create({ title: "Comment target" });
    const comment = await services.taskCommentService.create(task.id, { content: "first" });
    expect(services.taskCommentService.list(task.id)).toEqual([comment]);
    await expect(
      services.taskCommentService.update(comment.id, { content: "edited" }),
    ).resolves.toEqual({
      commentId: comment.id,
      changed: true,
    });
    await expect(
      services.taskCommentService.update("missing", { content: "edited" }),
    ).resolves.toMatchObject({ changed: false });
    await expect(services.taskCommentService.delete(comment.id)).resolves.toEqual({
      commentId: comment.id,
      changed: true,
    });
    await expect(services.taskCommentService.delete(comment.id)).resolves.toMatchObject({
      changed: false,
    });
  });

  it("owns AI memory validation and atomic bulk deletion", async () => {
    const services = createTestServices();
    await expect(
      services.aiMemoryService.create({ content: "", category: "context" }),
    ).rejects.toThrow("Validation failed");
    const first = await services.aiMemoryService.create({ content: "Prefers focus time" });
    const second = await services.aiMemoryService.create({
      content: "Works mornings",
      category: "pattern",
    });

    const updated = await services.aiMemoryService.update(first.id, {
      content: "Prefers quiet focus time",
      category: "preference",
    });
    expect(updated).toMatchObject({ memoryId: first.id, changed: true });
    expect(updated.memory).toMatchObject({
      content: "Prefers quiet focus time",
      category: "preference",
    });
    await expect(
      services.aiMemoryService.update("missing", {
        content: "none",
        category: "context",
      }),
    ).resolves.toMatchObject({ changed: false });
    await expect(services.aiMemoryService.deleteAll()).resolves.toEqual({ deleted: 2 });
    expect(services.aiMemoryService.list()).toEqual([]);
    expect(second.id).toBeTruthy();
  });

  it("owns chat title validation and composite session deletion", async () => {
    const services = createTestServices();
    insertChatMessage(services);

    await expect(services.chatSessionService.rename("session-1", { title: "" })).rejects.toThrow(
      "Validation failed",
    );
    await expect(
      services.chatSessionService.rename("session-1", { title: "Renamed" }),
    ).resolves.toEqual({ sessionId: "session-1", changed: true });
    expect(services.chatSessionService.list()[0].title).toBe("Renamed");

    const outcome = await services.chatSessionService.delete("session-1");
    expect(outcome).toEqual({ sessionId: "session-1", changed: true });
    expect(services.storage.listChatMessages("session-1")).toEqual([]);
    expect(services.storage.getAppSetting("chat_session_title:session-1")).toBeUndefined();
  });

  it("does not invalidate an active chat when durable clear fails", async () => {
    const services = createTestServices();
    const manager = new ChatManager();
    const session = {
      sessionId: "session-1",
      extractMemories: vi.fn(),
      prepareForDeletion: vi.fn(async () => undefined),
      cancelDeletion: vi.fn(),
    };
    vi.spyOn(manager, "getSession").mockReturnValue(session as never);
    const clear = vi.spyOn(manager, "clearSession");
    vi.spyOn(services.storage, "deleteChatSession").mockImplementation(() => {
      throw new Error("persistence failed");
    });

    await expect(services.chatSessionService.clearCurrent(manager)).rejects.toThrow(
      "persistence failed",
    );
    expect(clear).not.toHaveBeenCalled();
    expect(session.cancelDeletion).toHaveBeenCalled();
  });
});
