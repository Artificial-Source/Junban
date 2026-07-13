import { describe, expect, it, vi } from "vitest";
import { AiBackgroundWorkTracker } from "../../src/ai/background-work.js";
import { AiChatApplicationService } from "../../src/ai/chat-application.js";
import { ChatManager, ChatSession } from "../../src/ai/chat.js";
import { AiConfigurationService } from "../../src/ai/configuration.js";
import { AiMemoryService } from "../../src/ai/memories.js";
import { ChatSessionService } from "../../src/ai/chat-sessions.js";
import { registerMemoryTools } from "../../src/ai/tools/builtin/memory-tools.js";
import { ToolRegistry } from "../../src/ai/tools/registry.js";
import { PersistenceBoundaryError } from "../../src/core/errors.js";
import { createApplicationLifecycle } from "../../src/application-lifecycle.js";
import { ProjectService } from "../../src/core/projects.js";
import { StatsService } from "../../src/core/stats.js";
import { TagService } from "../../src/core/tags.js";
import { TaskService } from "../../src/core/tasks.js";
import { createMutationTrackedStorage } from "../../src/storage/mutation-tracked.js";
import { createTestServices } from "../integration/helpers.js";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function activeManager(sessionId: string) {
  const session = {
    sessionId,
    extractMemories: vi.fn(async () => undefined),
    prepareForDeletion: vi.fn(async () => undefined),
    cancelDeletion: vi.fn(),
  };
  let current: typeof session | null = session;
  return {
    session,
    manager: {
      getSession: vi.fn(() => current),
      clearSession: vi.fn(() => {
        current = null;
      }),
    },
  };
}

describe("durable AI application services", () => {
  it("clears an active session only after durable deletion succeeds", async () => {
    const services = createTestServices();
    const gate = deferred<void>();
    const postCommit = vi.fn(() => gate.promise);
    const sessionService = new ChatSessionService(services.storage, services.eventBus, {
      postCommit,
    });
    services.storage.insertChatMessage({
      sessionId: "active-session",
      role: "user",
      content: "retained until commit",
      toolCallId: null,
      toolCalls: null,
      createdAt: "2026-07-12T00:00:00.000Z",
    });
    const { manager } = activeManager("active-session");

    const deletion = sessionService.delete("active-session", manager as never);
    await vi.waitFor(() => expect(postCommit).toHaveBeenCalledOnce());
    expect(manager.getSession()?.sessionId).toBe("active-session");
    expect(manager.clearSession).not.toHaveBeenCalled();

    gate.resolve();
    await expect(deletion).resolves.toEqual({ sessionId: "active-session", changed: true });
    expect(manager.clearSession).toHaveBeenCalledOnce();
    expect(services.storage.listChatMessages("active-session")).toEqual([]);
  });

  it("restores failed active deletion and retries without resurrecting partial context", async () => {
    const services = createTestServices();
    const postCommit = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new PersistenceBoundaryError("flush failed", "pre-publication"))
      .mockResolvedValue(undefined);
    const listener = vi.fn();
    services.eventBus.on("ai-session:change", listener);
    const sessionService = new ChatSessionService(services.storage, services.eventBus, {
      postCommit,
    });
    for (const content of ["first", "second"]) {
      services.storage.insertChatMessage({
        sessionId: "active-session",
        role: "user",
        content,
        toolCallId: null,
        toolCalls: null,
        createdAt: `2026-07-12T00:00:0${content === "first" ? "1" : "2"}.000Z`,
      });
    }
    services.storage.setAppSetting("chat_session_title:active-session", "Important context");
    const { manager, session } = activeManager("active-session");

    await expect(sessionService.delete("active-session", manager as never)).rejects.toThrow(
      "flush failed",
    );
    expect(manager.getSession()).toBe(session);
    expect(session.cancelDeletion).toHaveBeenCalled();
    expect(
      services.storage.listChatMessages("active-session").map(({ content }) => content),
    ).toEqual(["first", "second"]);
    expect(services.storage.getAppSetting("chat_session_title:active-session")?.value).toBe(
      "Important context",
    );
    expect(listener).not.toHaveBeenCalled();

    await expect(sessionService.delete("active-session", manager as never)).resolves.toMatchObject({
      changed: true,
    });
    expect(services.storage.listChatMessages("active-session")).toEqual([]);
    expect(manager.getSession()).toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("fingerprints concurrent mutation identities and evicts only bounded completed outcomes", async () => {
    const services = createTestServices();
    const memories = new AiMemoryService(services.storage, services.eventBus, {
      retentionLimit: 2,
    });
    const insert = vi.spyOn(services.storage, "insertAiMemory");
    const firstInput = { content: "first", category: "context" as const };

    const [first, duplicate] = await Promise.all([
      memories.create(firstInput, { requestId: "shared-key" }),
      memories.create(firstInput, { requestId: "shared-key" }),
    ]);
    expect(duplicate).toEqual(first);
    await expect(memories.create(firstInput, { requestId: "shared-key" })).resolves.toEqual(first);
    expect(insert).toHaveBeenCalledTimes(1);

    await expect(
      memories.create({ content: "changed", category: "habit" }, { requestId: "shared-key" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(insert).toHaveBeenCalledTimes(1);

    await memories.create({ content: "second" }, { requestId: "second-key" });
    await memories.create({ content: "third" }, { requestId: "third-key" });
    await expect(
      memories.create({ content: "after eviction" }, { requestId: "shared-key" }),
    ).resolves.toMatchObject({ content: "after eviction" });
    expect(insert).toHaveBeenCalledTimes(4);
  });

  it("rejects changed config/session payloads before secret work or deletion tombstones", async () => {
    const services = createTestServices();
    const prepareSecret = vi.fn(async (_key: string, value: string) => `protected:${value}`);
    const config = new AiConfigurationService(services.storage, services.eventBus, {
      prepareSecret,
    });
    await config.update({ apiKey: "first-secret" }, { requestId: "config-key" });
    await expect(
      config.update({ apiKey: "changed-secret" }, { requestId: "config-key" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(prepareSecret).toHaveBeenCalledTimes(1);

    for (const sessionId of ["session-one", "session-two"]) {
      services.storage.insertChatMessage({
        sessionId,
        role: "user",
        content: sessionId,
        toolCallId: null,
        toolCalls: null,
        createdAt: "2026-07-12T00:00:00.000Z",
      });
    }
    const sessions = new ChatSessionService(services.storage, services.eventBus);
    await sessions.delete("session-one", undefined, { requestId: "delete-key" });
    await expect(
      sessions.delete("session-two", undefined, { requestId: "delete-key" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(services.storage.listChatMessages("session-two")).toHaveLength(1);

    const writer = {
      sessionId: "session-two",
    } as ChatSession;
    expect(() => sessions.registerWriter(writer)).not.toThrow();
  });

  it("retries a failed direct memory flush idempotently and invalidates once", async () => {
    const services = createTestServices();
    const postCommit = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("flush failed"))
      .mockResolvedValue(undefined);
    const listener = vi.fn();
    services.eventBus.on("ai-memory:change", listener);
    const memories = new AiMemoryService(services.storage, services.eventBus, { postCommit });
    const input = { content: "Works best before noon", category: "pattern" as const };

    await expect(memories.create(input)).rejects.toThrow("flush failed");
    expect(memories.list()).toHaveLength(1);
    expect(listener).not.toHaveBeenCalled();

    const retried = await memories.create(input);
    expect(memories.list()).toHaveLength(1);
    expect(retried.id).toBe(memories.list()[0].id);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("retries a failed direct session flush without a duplicate write or invalidation", async () => {
    const services = createTestServices();
    services.storage.insertChatMessage({
      sessionId: "session-1",
      role: "user",
      content: "hello",
      toolCallId: null,
      toolCalls: null,
      createdAt: "2026-07-12T00:00:00.000Z",
    });
    const rename = vi.spyOn(services.storage, "renameChatSession");
    const postCommit = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("flush failed"))
      .mockResolvedValue(undefined);
    const listener = vi.fn();
    services.eventBus.on("ai-session:change", listener);
    const sessions = new ChatSessionService(services.storage, services.eventBus, { postCommit });

    await expect(sessions.rename("session-1", { title: "Renamed" })).rejects.toThrow(
      "flush failed",
    );
    expect(listener).not.toHaveBeenCalled();
    await expect(sessions.rename("session-1", { title: "Renamed" })).resolves.toMatchObject({
      changed: true,
    });

    expect(rename).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(services.storage.getAppSetting("chat_session_title:session-1")?.value).toBe("Renamed");
  });

  it("retains interleaved memory outcomes until the failed caller acknowledges them", async () => {
    const services = createTestServices();
    const postCommit = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("flush A failed"))
      .mockResolvedValue(undefined);
    const listener = vi.fn();
    services.eventBus.on("ai-memory:change", listener);
    const memories = new AiMemoryService(services.storage, services.eventBus, { postCommit });
    const inputA = { content: "Outcome A", category: "context" as const };
    const inputB = { content: "Outcome B", category: "habit" as const };

    await expect(memories.create(inputA, { requestId: "request-A" })).rejects.toThrow(
      "flush A failed",
    );
    const resultB = await memories.create(inputB, { requestId: "request-B" });
    const retriedA = await memories.create(inputA, { requestId: "request-A" });

    expect(memories.list()).toHaveLength(2);
    expect(retriedA.id).not.toBe(resultB.id);
    expect(retriedA).toEqual(memories.list().find((memory) => memory.content === "Outcome A"));
    expect(postCommit).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("does not let an interleaved config retry overwrite newer committed settings", async () => {
    const services = createTestServices();
    const postCommit = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("flush A failed"))
      .mockResolvedValue(undefined);
    const setSetting = vi.spyOn(services.storage, "setAppSetting");
    const listener = vi.fn();
    services.eventBus.on("setting:change", listener);
    const config = new AiConfigurationService(services.storage, services.eventBus, { postCommit });

    await expect(config.update({ provider: "openai" }, { requestId: "request-A" })).rejects.toThrow(
      "flush A failed",
    );
    await config.update({ provider: "anthropic" }, { requestId: "request-B" });
    await config.update({ provider: "openai" }, { requestId: "request-A" });

    expect(services.storage.getAppSetting("ai_provider")?.value).toBe("anthropic");
    expect(setSetting.mock.calls.filter(([key]) => key === "ai_provider")).toHaveLength(2);
    expect(postCommit).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("does not let an interleaved session retry replace a newer title", async () => {
    const services = createTestServices();
    services.storage.insertChatMessage({
      sessionId: "session-1",
      role: "user",
      content: "hello",
      toolCallId: null,
      toolCalls: null,
      createdAt: "2026-07-12T00:00:00.000Z",
    });
    const postCommit = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("flush A failed"))
      .mockResolvedValue(undefined);
    const rename = vi.spyOn(services.storage, "renameChatSession");
    const listener = vi.fn();
    services.eventBus.on("ai-session:change", listener);
    const sessions = new ChatSessionService(services.storage, services.eventBus, { postCommit });

    await expect(
      sessions.rename("session-1", { title: "Title A" }, { requestId: "request-A" }),
    ).rejects.toThrow("flush A failed");
    await sessions.rename("session-1", { title: "Title B" }, { requestId: "request-B" });
    await sessions.rename("session-1", { title: "Title A" }, { requestId: "request-A" });

    expect(services.storage.getAppSetting("chat_session_title:session-1")?.value).toBe("Title B");
    expect(rename).toHaveBeenCalledTimes(2);
    expect(postCommit).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("never reactivates a deletion after a published cleanup failure", async () => {
    const services = createTestServices();
    services.storage.insertChatMessage({
      sessionId: "published-session",
      role: "user",
      content: "delete me",
      toolCallId: null,
      toolCalls: null,
      createdAt: "2026-07-12T00:00:00.000Z",
    });
    const postCommit = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new PersistenceBoundaryError("cleanup failed", "published"))
      .mockResolvedValue(undefined);
    const deletionWrite = vi.spyOn(services.storage, "deleteChatSession");
    const listener = vi.fn();
    services.eventBus.on("ai-session:change", listener);
    const sessions = new ChatSessionService(services.storage, services.eventBus, { postCommit });
    const { manager, session } = activeManager("published-session");

    await expect(
      sessions.delete("published-session", manager as never, { requestId: "delete-A" }),
    ).rejects.toThrow("cleanup failed");
    expect(manager.getSession()).toBeNull();
    expect(session.cancelDeletion).not.toHaveBeenCalled();
    expect(services.storage.listChatMessages("published-session")).toEqual([]);

    await expect(
      sessions.delete("published-session", manager as never, { requestId: "delete-A" }),
    ).resolves.toEqual({ sessionId: "published-session", changed: true });
    expect(deletionWrite).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("prepares secrets before one atomic config transaction and emits one redacted invalidation", async () => {
    const services = createTestServices();
    services.storage.setAppSetting("ai_provider", "openai");
    services.storage.setAppSetting("ai_model", "old-model");
    const prepareSecret = vi.fn(async (key: string, value: string) => `protected:${key}:${value}`);
    const invalidateChat = vi.fn();
    const listener = vi.fn();
    services.eventBus.on("setting:change", listener);
    const config = new AiConfigurationService(services.storage, services.eventBus, {
      prepareSecret,
      invalidateChat,
    });

    await config.update({
      provider: "anthropic",
      model: "claude",
      authType: "oauth",
      apiKey: "api-secret",
      oauthToken: "oauth-secret",
      baseUrl: " https://api.anthropic.com/v1 ",
    });

    expect(services.storage.getAppSetting("ai_provider")?.value).toBe("anthropic");
    expect(services.storage.getAppSetting("ai_model")?.value).toBe("claude");
    expect(services.storage.getAppSetting("ai_api_key")?.value).toBe(
      "protected:ai_api_key:api-secret",
    );
    expect(services.storage.getAppSetting("ai_oauth_token")?.value).toBe(
      "protected:ai_oauth_token:oauth-secret",
    );
    expect(services.storage.getAppSetting("ai_base_url")?.value).toBe(
      "https://api.anthropic.com/v1",
    );
    expect(invalidateChat).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenCalledWith({ key: "ai_config" });
    expect(JSON.stringify(listener.mock.calls)).not.toContain("secret");
  });

  it("defers config invalidation across a failed durable flush and emits once on retry", async () => {
    const services = createTestServices();
    const postCommit = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("flush failed"))
      .mockResolvedValue(undefined);
    const invalidateChat = vi.fn();
    const listener = vi.fn();
    services.eventBus.on("setting:change", listener);
    const config = new AiConfigurationService(services.storage, services.eventBus, {
      postCommit,
      invalidateChat,
    });

    await expect(config.update({ provider: "openai", model: "gpt-test" })).rejects.toThrow(
      "flush failed",
    );
    expect(invalidateChat).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();

    await config.update({ provider: "openai", model: "gpt-test" });
    expect(invalidateChat).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("preserves flattened config validation details and supports null baseUrl", async () => {
    const services = createTestServices();
    services.storage.setAppSetting("ai_base_url", "https://api.openai.com/v1");
    const config = new AiConfigurationService(services.storage, services.eventBus);

    expect(() => config.update({ authType: "cookie" })).toThrowError(
      expect.objectContaining({
        message: "Validation failed",
        details: {
          fieldErrors: { authType: expect.any(Array) },
          formErrors: [],
        },
      }),
    );
    await expect(config.update({ baseUrl: null })).resolves.toBeUndefined();
    expect(services.storage.getAppSetting("ai_base_url")).toBeUndefined();
  });

  it("leaves provider settings unchanged when config preparation or commit fails", async () => {
    const services = createTestServices();
    services.storage.setAppSetting("ai_provider", "openai");
    services.storage.setAppSetting("ai_model", "old-model");
    const encryptionFailure = new AiConfigurationService(services.storage, services.eventBus, {
      prepareSecret: async () => {
        throw new Error("encryption unavailable");
      },
    });
    await expect(
      encryptionFailure.update({ provider: "anthropic", model: "claude", apiKey: "secret" }),
    ).rejects.toThrow("encryption unavailable");
    expect(services.storage.getAppSetting("ai_provider")?.value).toBe("openai");
    expect(services.storage.getAppSetting("ai_model")?.value).toBe("old-model");

    const originalSet = services.storage.setAppSetting.bind(services.storage);
    vi.spyOn(services.storage, "setAppSetting").mockImplementation((key, value) => {
      if (key === "ai_model") throw new Error("model write failed");
      originalSet(key, value);
    });
    const commitFailure = new AiConfigurationService(services.storage, services.eventBus);
    await expect(commitFailure.update({ provider: "anthropic", model: "claude" })).rejects.toThrow(
      "model write failed",
    );
    expect(services.storage.getAppSetting("ai_provider")?.value).toBe("openai");
    expect(services.storage.getAppSetting("ai_model")?.value).toBe("old-model");
  });
});

describe("shared chat session factory", () => {
  it("normalizes provider auth, restores messages, and activates one constructed session", async () => {
    const services = createTestServices();
    services.storage.setAppSetting("ai_provider", "anthropic");
    services.storage.setAppSetting("ai_model", "claude-test");
    services.storage.setAppSetting("ai_auth_type", "oauth");
    // Plaintext reads remain supported for legacy settings migration.
    services.storage.setAppSetting("ai_api_key", "legacy-api-key");
    services.storage.setAppSetting("ai_oauth_token", "legacy-oauth-token");
    services.storage.insertChatMessage({
      sessionId: "session-1",
      role: "user",
      content: "restored message",
      toolCallId: null,
      toolCalls: null,
      createdAt: "2026-07-12T00:00:00.000Z",
    });
    const executor = {
      getCapabilities: vi.fn(() => ({
        streaming: true,
        toolCalling: true,
        vision: false,
        structuredOutput: false,
      })),
      execute: vi.fn(),
    };
    const createExecutor = vi.fn(() => executor);
    const manager = new ChatManager();
    const chat = new AiChatApplicationService({
      storage: services.storage,
      taskService: services.taskService,
      projectService: services.projectService,
      tagService: services.tagService,
      statsService: {} as never,
      aiMemoryService: services.aiMemoryService,
      chatSessionService: services.chatSessionService,
      chatManager: manager,
      aiProviderRegistry: { createExecutor } as never,
      toolRegistry: new ToolRegistry(),
    });

    await expect(chat.switch("session-1")).resolves.toEqual([
      { role: "user", content: "restored message" },
    ]);
    expect(createExecutor).toHaveBeenCalledWith({
      provider: "anthropic",
      apiKey: "legacy-api-key",
      model: "claude-test",
      baseUrl: undefined,
      authType: "oauth",
      oauthToken: "legacy-oauth-token",
    });
    expect(manager.getSession()?.sessionId).toBe("session-1");
  });

  it("serializes concurrent switches and extracts the source only after one activation", async () => {
    const services = createTestServices();
    services.storage.setAppSetting("ai_provider", "openai");
    services.storage.insertChatMessage({
      sessionId: "target-session",
      role: "user",
      content: "target history",
      toolCallId: null,
      toolCalls: null,
      createdAt: "2026-07-12T00:00:00.000Z",
    });
    const source = {
      sessionId: "source-session",
      getMessages: vi.fn(() => [{ role: "user" as const, content: "source history" }]),
      extractMemories: vi.fn(async () => undefined),
    } as unknown as ChatSession;
    const manager = new ChatManager();
    manager.setSession(source);
    const tracker = new AiBackgroundWorkTracker();
    const sessions = new ChatSessionService(services.storage, services.eventBus, {}, tracker);
    const executor = {
      getCapabilities: vi.fn(() => ({
        streaming: false,
        toolCalling: false,
        vision: false,
        structuredOutput: false,
      })),
      execute: vi.fn(),
    };
    const createExecutor = vi.fn(() => executor);
    const activated = vi.fn();
    services.eventBus.on("ai-session:change", activated);
    const chat = new AiChatApplicationService({
      storage: services.storage,
      taskService: services.taskService,
      projectService: services.projectService,
      tagService: services.tagService,
      statsService: {} as never,
      aiMemoryService: services.aiMemoryService,
      chatSessionService: sessions,
      chatManager: manager,
      aiProviderRegistry: { createExecutor } as never,
      toolRegistry: new ToolRegistry(),
    });

    const [first, concurrent] = await Promise.all([
      chat.switch("target-session"),
      chat.switch("target-session"),
    ]);
    const replay = await chat.switch("target-session");
    await tracker.drain();

    expect(concurrent).toEqual(first);
    expect(replay).toEqual(first);
    expect(createExecutor).toHaveBeenCalledOnce();
    expect(source.extractMemories).toHaveBeenCalledOnce();
    expect(manager.getSession()?.sessionId).toBe("target-session");
    expect(activated).toHaveBeenCalledTimes(1);
  });

  it("does not extract or change the active session until a failed switch retry activates", async () => {
    const services = createTestServices();
    services.storage.setAppSetting("ai_provider", "openai");
    services.storage.insertChatMessage({
      sessionId: "retry-target",
      role: "user",
      content: "retry history",
      toolCallId: null,
      toolCalls: null,
      createdAt: "2026-07-12T00:00:00.000Z",
    });
    const source = {
      sessionId: "retry-source",
      getMessages: vi.fn(() => []),
      extractMemories: vi.fn(async () => undefined),
    } as unknown as ChatSession;
    const manager = new ChatManager();
    manager.setSession(source);
    const tracker = new AiBackgroundWorkTracker();
    const sessions = new ChatSessionService(services.storage, services.eventBus, {}, tracker);
    const executor = {
      getCapabilities: vi.fn(() => ({
        streaming: false,
        toolCalling: false,
        vision: false,
        structuredOutput: false,
      })),
      execute: vi.fn(),
    };
    const createExecutor = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error("provider construction failed");
      })
      .mockReturnValue(executor);
    const chat = new AiChatApplicationService({
      storage: services.storage,
      taskService: services.taskService,
      projectService: services.projectService,
      tagService: services.tagService,
      statsService: {} as never,
      aiMemoryService: services.aiMemoryService,
      chatSessionService: sessions,
      chatManager: manager,
      aiProviderRegistry: { createExecutor } as never,
      toolRegistry: new ToolRegistry(),
    });

    await expect(chat.switch("retry-target")).rejects.toThrow("provider construction failed");
    expect(manager.getSession()).toBe(source);
    expect(source.extractMemories).not.toHaveBeenCalled();

    await expect(chat.switch("retry-target")).resolves.toEqual([
      { role: "user", content: "retry history" },
    ]);
    await tracker.drain();
    expect(manager.getSession()?.sessionId).toBe("retry-target");
    expect(source.extractMemories).toHaveBeenCalledOnce();
    expect(createExecutor).toHaveBeenCalledTimes(2);
  });

  it("invalidates a delayed switch lease when the target session is deleted", async () => {
    const services = createTestServices();
    services.storage.setAppSetting("ai_provider", "openai");
    services.storage.insertChatMessage({
      sessionId: "delayed-session",
      role: "user",
      content: "must stay deleted",
      toolCallId: null,
      toolCalls: null,
      createdAt: "2026-07-12T00:00:00.000Z",
    });
    const executor = {
      getCapabilities: vi.fn(() => ({
        streaming: false,
        toolCalling: false,
        vision: false,
        structuredOutput: false,
      })),
      execute: vi.fn(),
    };
    const manager = new ChatManager();
    const sessions = new ChatSessionService(services.storage, services.eventBus);
    const chat = new AiChatApplicationService({
      storage: services.storage,
      taskService: services.taskService,
      projectService: services.projectService,
      tagService: services.tagService,
      statsService: {} as never,
      aiMemoryService: services.aiMemoryService,
      chatSessionService: sessions,
      chatManager: manager,
      aiProviderRegistry: { createExecutor: vi.fn(() => executor) } as never,
      toolRegistry: new ToolRegistry(),
    });

    const switching = chat.switch("delayed-session");
    await chat.delete("delayed-session", { requestId: "delete-delayed" });

    await expect(switching).rejects.toMatchObject({ code: "CONFLICT" });
    expect(manager.getSession()).toBeNull();
    expect(services.storage.listChatMessages("delayed-session")).toEqual([]);
    expect(() =>
      sessions.registerWriter(
        new ChatSession(
          executor as never,
          {
            taskService: services.taskService,
            projectService: services.projectService,
          },
          { role: "system", content: "system" },
          {
            sessionId: "delayed-session",
            queries: services.storage,
            toolRegistry: new ToolRegistry(),
          },
        ),
      ),
    ).toThrow("was deleted");
  });
});

describe("chat request durability and writer retirement", () => {
  it("joins concurrent duplicate streams behind one charged provider/tool execution", async () => {
    const services = createTestServices();
    services.storage.setAppSetting("ai_provider", "openai");
    const providerGate = deferred<void>();
    const mutate = vi.fn(
      async (_args: unknown, context: { taskService: typeof services.taskService }) => {
        await context.taskService.create({ title: "Created once" });
        return JSON.stringify({ ok: true });
      },
    );
    const registry = new ToolRegistry();
    registry.register(
      {
        name: "mutate_once",
        description: "Mutate once",
        parameters: { type: "object", properties: {} },
      },
      mutate as never,
    );
    const executor = {
      getCapabilities: vi.fn(() => ({
        streaming: false,
        toolCalling: true,
        vision: false,
        structuredOutput: false,
      })),
      execute: vi
        .fn()
        .mockImplementationOnce(async () => {
          await providerGate.promise;
          return {
            mode: "complete" as const,
            response: {
              content: "",
              toolCalls: [{ id: "call-1", name: "mutate_once", arguments: "{}" }],
            },
          };
        })
        .mockResolvedValue({
          mode: "complete" as const,
          response: { content: "finished" },
        }),
    };
    const manager = new ChatManager();
    const sessionService = new ChatSessionService(services.storage, services.eventBus);
    const chat = new AiChatApplicationService({
      storage: services.storage,
      taskService: services.taskService,
      projectService: services.projectService,
      tagService: services.tagService,
      statsService: {} as never,
      aiMemoryService: services.aiMemoryService,
      chatSessionService: sessionService,
      chatManager: manager,
      aiProviderRegistry: { createExecutor: vi.fn(() => executor) } as never,
      toolRegistry: registry,
    });

    const [firstSession, duplicateSession] = await Promise.all([
      chat.startMessage("do it", { requestId: "charged-request" }),
      chat.startMessage("do it", { requestId: "charged-request" }),
    ]);
    expect(duplicateSession).toBe(firstSession);

    const consume = async () => {
      const events: unknown[] = [];
      for await (const event of chat.run(firstSession!, "charged-request")) events.push(event);
      return events;
    };
    const firstStream = consume();
    const duplicateStream = consume();
    await vi.waitFor(() => expect(executor.execute).toHaveBeenCalledTimes(1));
    providerGate.resolve();

    const [firstEvents, duplicateEvents] = await Promise.all([firstStream, duplicateStream]);
    expect(duplicateEvents).toEqual(firstEvents);
    expect(executor.execute).toHaveBeenCalledTimes(2);
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(
      (await services.taskService.list()).filter((task) => task.title === "Created once"),
    ).toHaveLength(1);
    expect(
      services.storage
        .listChatMessages(firstSession!.sessionId)
        .filter((message) => message.role === "assistant" && message.content === "finished"),
    ).toHaveLength(1);
  });

  it("serializes distinct turn admission with provider context and mutating tools", async () => {
    const services = createTestServices();
    services.storage.setAppSetting("ai_provider", "openai");
    const capturedUserTurns: string[][] = [];
    const mutate = vi.fn(async (_args: unknown, context: { taskService: TaskService }) => {
      await context.taskService.create({ title: "Created by r1" });
      return JSON.stringify({ ok: true });
    });
    const registry = new ToolRegistry();
    registry.register(
      {
        name: "mutate_r1",
        description: "Mutate during the first turn",
        parameters: { type: "object", properties: {} },
      },
      mutate as never,
    );
    let providerCall = 0;
    const executor = {
      getCapabilities: vi.fn(() => ({
        streaming: false,
        toolCalling: true,
        vision: false,
        structuredOutput: false,
      })),
      execute: vi.fn(
        async (context: { request: { messages: { role: string; content: string }[] } }) => {
          capturedUserTurns.push(
            context.request.messages
              .filter((message) => message.role === "user")
              .map((message) => message.content),
          );
          providerCall += 1;
          if (providerCall === 1) {
            return {
              mode: "complete" as const,
              response: {
                content: "",
                toolCalls: [{ id: "r1-tool", name: "mutate_r1", arguments: "{}" }],
              },
            };
          }
          return {
            mode: "complete" as const,
            response: { content: providerCall === 2 ? "r1 complete" : "r2 complete" },
          };
        },
      ),
    };
    const chat = new AiChatApplicationService({
      storage: services.storage,
      taskService: services.taskService,
      projectService: services.projectService,
      tagService: services.tagService,
      statsService: {} as never,
      aiMemoryService: services.aiMemoryService,
      chatSessionService: new ChatSessionService(services.storage, services.eventBus),
      chatManager: new ChatManager(),
      aiProviderRegistry: { createExecutor: vi.fn(() => executor) } as never,
      toolRegistry: registry,
    });

    const [sessionR1, sessionR2] = await Promise.all([
      chat.startMessage("turn r1", { requestId: "r1" }),
      chat.startMessage("turn r2", { requestId: "r2" }),
    ]);
    const consume = async (session: ChatSession, requestId: string) => {
      for await (const _event of chat.run(session, requestId)) {
        // Consume retained events from the one serialized execution.
      }
    };
    await Promise.all([consume(sessionR1!, "r1"), consume(sessionR2!, "r2")]);

    expect(capturedUserTurns).toEqual([["turn r1"], ["turn r1"], ["turn r1", "turn r2"]]);
    expect(mutate).toHaveBeenCalledOnce();
    expect(
      (await services.taskService.list()).filter((task) => task.title === "Created by r1"),
    ).toHaveLength(1);
    expect(
      services.storage
        .listChatMessages(sessionR1!.sessionId)
        .filter((message) => message.role === "user")
        .map((message) => message.content),
    ).toEqual(["turn r1", "turn r2"]);
  });

  it("treats identical direct starts without a request key as distinct turns", async () => {
    const services = createTestServices();
    services.storage.setAppSetting("ai_provider", "openai");
    const executor = {
      getCapabilities: vi.fn(() => ({
        streaming: false,
        toolCalling: false,
        vision: false,
        structuredOutput: false,
      })),
      execute: vi.fn(async () => ({
        mode: "complete" as const,
        response: { content: "ok" },
      })),
    };
    const chat = new AiChatApplicationService({
      storage: services.storage,
      taskService: services.taskService,
      projectService: services.projectService,
      tagService: services.tagService,
      statsService: {} as never,
      aiMemoryService: services.aiMemoryService,
      chatSessionService: new ChatSessionService(services.storage, services.eventBus),
      chatManager: new ChatManager(),
      aiProviderRegistry: { createExecutor: vi.fn(() => executor) } as never,
      toolRegistry: new ToolRegistry(),
    });

    await Promise.all([chat.startMessage("same"), chat.startMessage("same")]);
    await vi.waitFor(() => expect(executor.execute).toHaveBeenCalledTimes(2));
    expect(
      chat.getMessages().filter((message) => message.role === "user" && message.content === "same"),
    ).toHaveLength(2);
  });

  it("rejects changed chat payloads while retaining and bounding request identities", async () => {
    const services = createTestServices();
    services.storage.setAppSetting("ai_provider", "openai");
    const executor = {
      getCapabilities: vi.fn(() => ({
        streaming: false,
        toolCalling: false,
        vision: false,
        structuredOutput: false,
      })),
      execute: vi.fn(async () => ({
        mode: "complete" as const,
        response: { content: "ok" },
      })),
    };
    const manager = new ChatManager();
    const sessionService = new ChatSessionService(services.storage, services.eventBus);
    const chat = new AiChatApplicationService({
      storage: services.storage,
      taskService: services.taskService,
      projectService: services.projectService,
      tagService: services.tagService,
      statsService: {} as never,
      aiMemoryService: services.aiMemoryService,
      chatSessionService: sessionService,
      chatManager: manager,
      aiProviderRegistry: { createExecutor: vi.fn(() => executor) } as never,
      toolRegistry: new ToolRegistry(),
      requestRetentionLimit: 1,
    });

    const firstStart = chat.startMessage("first", { requestId: "bounded-key" });
    await expect(
      chat.startMessage("changed too early", { requestId: "bounded-key" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const first = await firstStart;
    for await (const _event of chat.run(first!, "bounded-key")) {
      // Complete the retained first request.
    }

    const second = await chat.startMessage("second", { requestId: "second-key" });
    for await (const _event of chat.run(second!, "second-key")) {
      // Evicts the completed oldest request at the bounded capacity.
    }

    const reusedAfterEviction = await chat.startMessage("changed after eviction", {
      requestId: "bounded-key",
    });
    for await (const _event of chat.run(reusedAfterEviction!, "bounded-key")) {
      // Complete the newly accepted identity.
    }
    expect(executor.execute).toHaveBeenCalledTimes(3);
  });

  it("replays a retained stream without rerunning its provider or tools after interleaved success", async () => {
    const services = createTestServices();
    services.storage.setAppSetting("ai_provider", "openai");
    const executeTool = vi.fn(async () => JSON.stringify({ ok: true }));
    const registry = new ToolRegistry();
    registry.register(
      {
        name: "record_action",
        description: "Record one action",
        parameters: { type: "object", properties: {} },
      },
      executeTool,
    );
    const executor = {
      getCapabilities: vi.fn(() => ({
        streaming: false,
        toolCalling: true,
        vision: false,
        structuredOutput: false,
      })),
      execute: vi
        .fn()
        .mockResolvedValueOnce({
          mode: "complete",
          response: {
            content: "",
            toolCalls: [{ id: "call-A", name: "record_action", arguments: "{}" }],
          },
        })
        .mockResolvedValue({ mode: "complete", response: { content: "response B" } }),
    };
    const postCommit = vi
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("terminal flush A failed"))
      .mockResolvedValue(undefined);
    const manager = new ChatManager();
    const sessionService = new ChatSessionService(services.storage, services.eventBus, {
      postCommit,
    });
    const chat = new AiChatApplicationService({
      storage: services.storage,
      taskService: services.taskService,
      projectService: services.projectService,
      tagService: services.tagService,
      statsService: {} as never,
      aiMemoryService: services.aiMemoryService,
      chatSessionService: sessionService,
      chatManager: manager,
      aiProviderRegistry: { createExecutor: vi.fn(() => executor) } as never,
      toolRegistry: registry,
      postCommit,
    });

    const sessionA = await chat.startMessage("message A", { requestId: "request-A" });
    expect(sessionA).not.toBeNull();
    const firstEvents: unknown[] = [];
    await expect(
      (async () => {
        for await (const event of chat.run(sessionA!, "request-A")) firstEvents.push(event);
      })(),
    ).rejects.toThrow("terminal flush A failed");
    expect(executeTool).toHaveBeenCalledOnce();

    const sessionB = await chat.startMessage("message B", { requestId: "request-B" });
    for await (const _event of chat.run(sessionB!, "request-B")) {
      // Drain B so its successful whole-image flush settles A.
    }
    const providerCallsAfterB = executor.execute.mock.calls.length;

    await expect(chat.startMessage("message A", { requestId: "request-A" })).resolves.toBe(
      sessionA,
    );
    const replayed: unknown[] = [];
    for await (const event of chat.run(sessionA!, "request-A")) replayed.push(event);

    expect(executor.execute).toHaveBeenCalledTimes(providerCallsAfterB);
    expect(executeTool).toHaveBeenCalledOnce();
    expect(replayed).toEqual([
      expect.objectContaining({ type: "tool_call" }),
      expect.objectContaining({ type: "tool_result" }),
      { type: "done", data: "" },
    ]);
    expect(postCommit).toHaveBeenCalledTimes(4);
  });

  it("releases a failed initial flush reservation and reacquires acceptance on retry", async () => {
    const services = createTestServices();
    services.storage.setAppSetting("ai_provider", "openai");
    const tracker = new AiBackgroundWorkTracker();
    const postCommit = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("initial flush failed"))
      .mockResolvedValue(undefined);
    const sessions = new ChatSessionService(
      services.storage,
      services.eventBus,
      { postCommit },
      tracker,
    );
    const executor = {
      getCapabilities: vi.fn(() => ({
        streaming: false,
        toolCalling: false,
        vision: false,
        structuredOutput: false,
      })),
      execute: vi.fn(async () => ({
        mode: "complete" as const,
        response: { content: "retry completed" },
      })),
    };
    const chat = new AiChatApplicationService({
      storage: services.storage,
      taskService: services.taskService,
      projectService: services.projectService,
      tagService: services.tagService,
      statsService: {} as never,
      aiMemoryService: services.aiMemoryService,
      chatSessionService: sessions,
      chatManager: new ChatManager(),
      aiProviderRegistry: { createExecutor: vi.fn(() => executor) } as never,
      toolRegistry: new ToolRegistry(),
      postCommit,
    });

    await expect(chat.startMessage("retry me", { requestId: "failed-start" })).rejects.toThrow(
      "initial flush failed",
    );
    await tracker.drain();
    expect(tracker.pendingCount).toBe(0);
    expect(executor.execute).not.toHaveBeenCalled();

    // A later whole-image flush may persist the admitted user row, but it must
    // not make the failed request look provider-complete.
    const later = await chat.startMessage("later turn", { requestId: "later-start" });
    for await (const _event of chat.run(later!, "later-start")) {
      // Consume the interleaved successful turn.
    }
    expect(executor.execute).toHaveBeenCalledOnce();

    tracker.quiesce();
    const flushesBeforeRejectedRetry = postCommit.mock.calls.length;
    await expect(chat.startMessage("retry me", { requestId: "failed-start" })).rejects.toThrow(
      "preparing to shut down",
    );
    expect(postCommit).toHaveBeenCalledTimes(flushesBeforeRejectedRetry);

    tracker.resume();
    const session = await chat.startMessage("retry me", { requestId: "failed-start" });
    for await (const _event of chat.run(session!, "failed-start")) {
      // Consume the resumed execution.
    }
    await tracker.drain();

    expect(executor.execute).toHaveBeenCalledTimes(2);
    expect(
      services.storage
        .listChatMessages(session!.sessionId)
        .filter((message) => message.role === "user" && message.content === "retry me"),
    ).toHaveLength(1);
    expect(tracker.pendingCount).toBe(0);
  });

  it("releases failed bind and add reservations before a clean retry", async () => {
    const services = createTestServices();
    services.storage.setAppSetting("ai_provider", "openai");
    const tracker = new AiBackgroundWorkTracker();
    const sessions = new ChatSessionService(services.storage, services.eventBus, {}, tracker);
    const reserveForeground = sessions.reserveForeground.bind(sessions);
    vi.spyOn(sessions, "reserveForeground")
      .mockImplementationOnce((identity) => {
        const reservation = tracker.reserve(`__foreground:${identity}`);
        return {
          bindScope: () => {
            throw new Error("bind failed");
          },
          complete: reservation.complete,
        };
      })
      .mockImplementation((identity) => reserveForeground(identity));
    const insertMessage = services.storage.insertChatMessage.bind(services.storage);
    vi.spyOn(services.storage, "insertChatMessage")
      .mockImplementationOnce(() => {
        throw new Error("add failed");
      })
      .mockImplementation(insertMessage);
    const executor = {
      getCapabilities: vi.fn(() => ({
        streaming: false,
        toolCalling: false,
        vision: false,
        structuredOutput: false,
      })),
      execute: vi.fn(async () => ({
        mode: "complete" as const,
        response: { content: "ok" },
      })),
    };
    const chat = new AiChatApplicationService({
      storage: services.storage,
      taskService: services.taskService,
      projectService: services.projectService,
      tagService: services.tagService,
      statsService: {} as never,
      aiMemoryService: services.aiMemoryService,
      chatSessionService: sessions,
      chatManager: new ChatManager(),
      aiProviderRegistry: { createExecutor: vi.fn(() => executor) } as never,
      toolRegistry: new ToolRegistry(),
    });

    await expect(chat.startMessage("bind", { requestId: "bind-failure" })).rejects.toThrow(
      "bind failed",
    );
    await tracker.drain();
    expect(tracker.pendingCount).toBe(0);

    await expect(chat.startMessage("add", { requestId: "add-failure" })).rejects.toThrow(
      "add failed",
    );
    await tracker.drain();
    expect(tracker.pendingCount).toBe(0);

    const [bindSession, addSession] = await Promise.all([
      chat.startMessage("bind", { requestId: "bind-failure" }),
      chat.startMessage("add", { requestId: "add-failure" }),
    ]);
    await Promise.all([
      (async () => {
        for await (const _event of chat.run(bindSession!, "bind-failure")) {
          // Consume the retried bind turn.
        }
      })(),
      (async () => {
        for await (const _event of chat.run(addSession!, "add-failure")) {
          // Consume the retried add turn.
        }
      })(),
    ]);
    await tracker.drain();

    expect(executor.execute).toHaveBeenCalledTimes(2);
    expect(
      services.storage
        .listChatMessages(bindSession!.sessionId)
        .filter((message) => message.role === "user")
        .map((message) => message.content),
    ).toEqual(["bind", "add"]);
  });

  it("lets an accepted foreground writer finish through shutdown drain while ordinary writes stay gated", async () => {
    const services = createTestServices();
    services.storage.setAppSetting("ai_provider", "openai");
    const write = vi.fn(async () => undefined);
    const lifecycle = createApplicationLifecycle({ write, tauri: false });
    await lifecycle.start();
    const normalStorage = createMutationTrackedStorage(services.storage, lifecycle);
    const foregroundStorage = createMutationTrackedStorage(services.storage, {
      reserveMutation: lifecycle.backgroundMutations.reserveMutation,
    });
    const foregroundTags = new TagService(foregroundStorage);
    const foregroundProjects = new ProjectService(foregroundStorage);
    const foregroundTasks = new TaskService(foregroundStorage, foregroundTags, services.eventBus);
    const foregroundMemories = new AiMemoryService(foregroundStorage, services.eventBus, {
      postCommit: lifecycle.flush,
    });
    const tracker = new AiBackgroundWorkTracker();
    const sessions = new ChatSessionService(
      normalStorage,
      services.eventBus,
      { postCommit: lifecycle.flush },
      tracker,
    );
    const providerGate = deferred<void>();
    const registry = new ToolRegistry();
    registry.register(
      {
        name: "shutdown_mutation",
        description: "Write after shutdown starts",
        parameters: { type: "object", properties: {} },
      },
      async (_args, context) => {
        const task = await context.taskService.create({ title: "Shutdown-safe mutation" });
        return JSON.stringify({ id: task.id });
      },
    );
    const executor = {
      getCapabilities: vi.fn(() => ({
        streaming: false,
        toolCalling: true,
        vision: false,
        structuredOutput: false,
      })),
      execute: vi
        .fn()
        .mockImplementationOnce(async () => {
          await providerGate.promise;
          return {
            mode: "complete" as const,
            response: {
              content: "",
              toolCalls: [{ id: "shutdown-call", name: "shutdown_mutation", arguments: "{}" }],
            },
          };
        })
        .mockResolvedValue({
          mode: "complete" as const,
          response: { content: "persisted during drain" },
        }),
    };
    const chat = new AiChatApplicationService({
      storage: normalStorage,
      taskService: services.taskService,
      projectService: services.projectService,
      tagService: services.tagService,
      statsService: new StatsService(normalStorage),
      aiMemoryService: services.aiMemoryService,
      foregroundServices: {
        storage: foregroundStorage,
        taskService: foregroundTasks,
        projectService: foregroundProjects,
        tagService: foregroundTags,
        statsService: new StatsService(foregroundStorage),
        aiMemoryService: foregroundMemories,
      },
      chatSessionService: sessions,
      chatManager: new ChatManager(),
      aiProviderRegistry: { createExecutor: vi.fn(() => executor) } as never,
      toolRegistry: registry,
      postCommit: lifecycle.flush,
    });

    const session = await chat.startMessage("run during shutdown", {
      requestId: "accepted-before-shutdown",
    });
    write.mockClear();
    const stream = (async () => {
      for await (const _event of chat.run(session!, "accepted-before-shutdown")) {
        // Consume the one shared execution.
      }
    })();
    await vi.waitFor(() => expect(executor.execute).toHaveBeenCalledTimes(1));

    tracker.quiesce();
    lifecycle.quiesce();
    expect(() => normalStorage.setAppSetting("late", "blocked")).toThrow("shutting down");
    await expect(
      chat.startMessage("ordinary late work", { requestId: "late-request" }),
    ).rejects.toThrow("preparing to shut down");
    let drained = false;
    const drain = tracker.drain().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);

    providerGate.resolve();
    await stream;
    await drain;
    expect(drained).toBe(true);
    expect(write).toHaveBeenCalled();
    expect(
      (await foregroundTasks.list()).filter((task) => task.title === "Shutdown-safe mutation"),
    ).toHaveLength(1);
    expect(
      services.storage
        .listChatMessages(session!.sessionId)
        .some((message) => message.content === "persisted during drain"),
    ).toBe(true);

    lifecycle.resume();
    await lifecycle.dispose();
  });

  it("drains a detached one-message foreground run before deleting and retires its writer", async () => {
    const services = createTestServices();
    services.storage.setAppSetting("ai_provider", "openai");
    const gate = deferred<void>();
    const executor = {
      getCapabilities: vi.fn(() => ({
        streaming: false,
        toolCalling: false,
        vision: false,
        structuredOutput: false,
      })),
      execute: vi.fn(async () => {
        await gate.promise;
        return { mode: "complete" as const, response: { content: "finished" } };
      }),
    };
    const manager = new ChatManager();
    const sessionService = new ChatSessionService(services.storage, services.eventBus);
    const chat = new AiChatApplicationService({
      storage: services.storage,
      taskService: services.taskService,
      projectService: services.projectService,
      tagService: services.tagService,
      statsService: {} as never,
      aiMemoryService: services.aiMemoryService,
      chatSessionService: sessionService,
      chatManager: manager,
      aiProviderRegistry: { createExecutor: vi.fn(() => executor) } as never,
      toolRegistry: new ToolRegistry(),
    });

    const session = await chat.startMessage("only message", { requestId: "foreground-A" });
    expect(session).not.toBeNull();
    chat.startNew();
    const stream = (async () => {
      for await (const _event of chat.run(session!, "foreground-A")) {
        // Drain the foreground writer.
      }
    })();
    await vi.waitFor(() => expect(executor.execute).toHaveBeenCalledOnce());

    let deletionSettled = false;
    const deletion = chat.delete(session!.sessionId, { requestId: "delete-A" }).then(() => {
      deletionSettled = true;
    });
    await Promise.resolve();
    expect(deletionSettled).toBe(false);

    gate.resolve();
    await stream;
    await deletion;
    expect(services.storage.listChatMessages(session!.sessionId)).toEqual([]);
    expect(() => session!.addUserMessage("resurrect")).toThrow("being deleted");
  });
});

describe("memory extraction isolation", () => {
  it("uses the background memory writer without persisting its meta-conversation", async () => {
    const services = createTestServices();
    const normalCreate = vi.spyOn(services.aiMemoryService, "create");
    const backgroundCreate = vi.fn(async (input: unknown) => ({
      id: "memory-1",
      content: (input as { content: string }).content,
      category: "context" as const,
      createdAt: "2026-07-12T00:00:00.000Z",
      updatedAt: "2026-07-12T00:00:00.000Z",
    }));
    const executor = {
      getCapabilities: vi.fn(() => ({
        streaming: false,
        toolCalling: true,
        vision: false,
        structuredOutput: false,
      })),
      execute: vi
        .fn()
        .mockResolvedValueOnce({
          mode: "complete",
          response: {
            content: "",
            toolCalls: [
              {
                id: "call-1",
                name: "save_memory",
                arguments: JSON.stringify({ content: "Prefers mornings" }),
              },
            ],
          },
        })
        .mockResolvedValueOnce({ mode: "complete", response: { content: "" } }),
    };
    const registry = new ToolRegistry();
    registerMemoryTools(registry);
    const toolContext = {
      taskService: services.taskService,
      projectService: services.projectService,
      storage: services.storage,
      aiMemoryService: services.aiMemoryService,
    };
    const session = new ChatSession(
      executor as never,
      toolContext,
      { role: "system", content: "system" },
      {
        sessionId: "session-1",
        queries: services.storage,
        toolRegistry: registry,
        backgroundServices: {
          ...toolContext,
          aiMemoryService: { create: backgroundCreate } as never,
        },
      },
    );
    session.addUserMessage("I prefer mornings");
    session.addUserMessage("Please remember that");
    const persistedBefore = services.storage.listChatMessages("session-1");

    await session.extractMemories();

    expect(backgroundCreate).toHaveBeenCalledWith({
      content: "Prefers mornings",
      category: "context",
    });
    expect(normalCreate).not.toHaveBeenCalled();
    expect(services.storage.listChatMessages("session-1")).toEqual(persistedBefore);
    expect(session.getMessages()).toEqual([
      { role: "user", content: "I prefer mornings" },
      { role: "user", content: "Please remember that" },
    ]);
  });
});

describe("AI background work shutdown race", () => {
  it("keeps a pre-quiescence scoped reservation drain-visible after late session binding", async () => {
    const tracker = new AiBackgroundWorkTracker();
    const reservation = tracker.reserve();
    tracker.quiesce();
    reservation.bindScope("accepted-session");
    expect(() => tracker.reserve("ordinary-late-work")).toThrow("preparing to shut down");

    let drained = false;
    const drain = tracker.drain("accepted-session").then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);

    reservation.complete();
    await drain;
    expect(drained).toBe(true);
  });

  it("quiesces registration, drains accepted writes, and resumes after cancellation", async () => {
    const tracker = new AiBackgroundWorkTracker();
    const gate = deferred<void>();
    const completed = vi.fn();
    tracker.track("session-1", async () => {
      await gate.promise;
      completed();
    });

    tracker.quiesce();
    expect(() => tracker.track("late", async () => undefined)).toThrow("preparing to shut down");
    let drained = false;
    const drain = tracker.drain().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);

    gate.resolve();
    await drain;
    expect(completed).toHaveBeenCalledOnce();
    expect(tracker.pendingCount).toBe(0);

    tracker.resume();
    await expect(tracker.track("after-cancel", async () => undefined)).resolves.toBeUndefined();
  });
});
