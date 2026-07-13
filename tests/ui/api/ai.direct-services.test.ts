import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetServices = vi.fn();
const mockGetSecureSetting = vi.fn();
const mockFetchAvailableModels = vi.fn();
const mockLoadLMStudioModel = vi.fn();

vi.mock("../../../src/ui/api/helpers.js", () => ({
  useDirectServices: () => true,
  BASE: "/api",
  buildApiUrl: (path: string) => path,
  handleResponse: async (res: Response) => res.json(),
  handleVoidResponse: async () => {},
  apiFetch: vi.fn(),
}));

vi.mock("../../../src/ui/api/direct-services.js", () => ({
  getServices: () => mockGetServices(),
  executeDirectMutation: (operation: () => Promise<unknown>) => operation(),
}));

vi.mock("../../../src/storage/encrypted-settings.js", () => ({
  getSecureSetting: (...args: unknown[]) => mockGetSecureSetting(...args),
}));

vi.mock("../../../src/ai/model-discovery.js", () => ({
  fetchAvailableModels: (...args: unknown[]) => mockFetchAvailableModels(...args),
  loadLMStudioModel: (...args: unknown[]) => mockLoadLMStudioModel(...args),
}));

import {
  fetchModels,
  getAIConfig,
  loadModel,
  sendChatMessage,
  updateAIConfig,
  updateAiMemory,
} from "../../../src/ui/api/ai.js";

async function readStreamText(stream: ReadableStream<Uint8Array> | null): Promise<string> {
  expect(stream).not.toBeNull();
  const reader = stream!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) return text;
    text += decoder.decode(value, { stream: true });
  }
}

describe("ui/api/ai direct services", () => {
  const mockStorage = {
    getAppSetting: vi.fn(),
    updateAiMemory: vi.fn(),
  };
  const aiConfigurationService = {
    read: vi.fn(),
    update: vi.fn(),
  };
  const aiMemoryService = {
    update: vi.fn(),
  };
  const chatSession = { sessionId: "direct-chat-session" };
  const aiChatService = {
    startMessage: vi.fn(async (_message: string, _options: { requestId?: string }) => chatSession),
    run: vi.fn(async function* (_session: typeof chatSession, _requestId?: string) {
      yield { type: "done" as const, data: "" };
    }),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSecureSetting.mockResolvedValue(null);
    mockFetchAvailableModels.mockResolvedValue([]);
    mockLoadLMStudioModel.mockResolvedValue(undefined);
    aiConfigurationService.read.mockResolvedValue({
      provider: "openai",
      model: "gpt-4o-mini",
      baseUrl: "https://api.openai.com/v1",
      hasApiKey: true,
      authType: "oauth",
      hasOAuthToken: true,
    });
    aiConfigurationService.update.mockResolvedValue(undefined);
    aiMemoryService.update.mockResolvedValue({ changed: true });
    mockGetServices.mockResolvedValue({
      storage: mockStorage,
      aiConfigurationService,
      aiMemoryService,
      getAIChatService: vi.fn().mockResolvedValue(aiChatService),
    });
    mockStorage.getAppSetting.mockImplementation((key: string) => {
      if (key === "ai_base_url") return { value: "https://api.openai.com/v1" };
      return undefined;
    });
  });

  it("delegates config reads and updates to the one application service", async () => {
    await expect(getAIConfig()).resolves.toMatchObject({ provider: "openai", hasApiKey: true });
    const update = {
      provider: "anthropic",
      apiKey: "secret",
      authType: "api-key",
    };
    await updateAIConfig(update);

    expect(aiConfigurationService.read).toHaveBeenCalledOnce();
    expect(aiConfigurationService.update).toHaveBeenCalledWith(
      update,
      expect.objectContaining({ requestId: expect.any(String) }),
    );
  });

  it("propagates application-service config failures", async () => {
    aiConfigurationService.update.mockRejectedValueOnce(new Error("durable flush failed"));
    await expect(updateAIConfig({ provider: "openai" })).rejects.toThrow("durable flush failed");
  });

  it("uses the shared AI memory operation for direct updates", async () => {
    await updateAiMemory("memory-1", "remember this", "preference");
    expect(aiMemoryService.update).toHaveBeenCalledWith(
      "memory-1",
      {
        content: "remember this",
        category: "preference",
      },
      expect.objectContaining({ requestId: expect.any(String) }),
    );
  });

  it("propagates memory validation and durability failures", async () => {
    aiMemoryService.update.mockRejectedValueOnce(new Error("Validation failed"));
    await expect(updateAiMemory("memory-1", "", "preference")).rejects.toThrow("Validation failed");
  });

  it("returns no models for invalid direct-service baseUrl overrides before discovery", async () => {
    const models = await fetchModels("openai", "http://api.openai.com/v1");
    expect(models).toEqual([]);
    expect(mockFetchAvailableModels).not.toHaveBeenCalled();
  });

  it("returns no models when a stored direct-service baseUrl is no longer allowed", async () => {
    mockStorage.getAppSetting.mockReturnValue({ value: "http://api.openai.com/v1" });
    const models = await fetchModels("openai");
    expect(models).toEqual([]);
    expect(mockFetchAvailableModels).not.toHaveBeenCalled();
  });

  it("rejects invalid direct-service model-load baseUrl overrides", async () => {
    await expect(loadModel("lmstudio", "llama-3.1", "http://api.deepseek.com/v1")).rejects.toThrow(
      "Invalid baseUrl",
    );
    expect(mockLoadLMStudioModel).not.toHaveBeenCalled();
  });

  it("uses distinct identities for intentional identical direct chat sends", async () => {
    const [first, second] = await Promise.all([
      sendChatMessage("intentional duplicate"),
      sendChatMessage("intentional duplicate"),
    ]);
    await Promise.all([readStreamText(first), readStreamText(second)]);

    const firstId = aiChatService.startMessage.mock.calls[0][1].requestId;
    const secondId = aiChatService.startMessage.mock.calls[1][1].requestId;
    expect(firstId).toEqual(expect.any(String));
    expect(secondId).toEqual(expect.any(String));
    expect(secondId).not.toBe(firstId);
    expect(aiChatService.run).toHaveBeenCalledWith(chatSession, firstId);
    expect(aiChatService.run).toHaveBeenCalledWith(chatSession, secondId);
  });

  it("returns shared chat-start failures in the direct SSE contract", async () => {
    aiChatService.startMessage.mockRejectedValueOnce(
      new Error("Stored AI baseUrl is no longer allowed"),
    );
    const text = await readStreamText(await sendChatMessage("hello"));
    expect(text).toContain("Stored AI baseUrl is no longer allowed");
  });

  it.each([
    { code: "CONFLICT", category: "conflict", retryable: false },
    {
      code: "POST_COMMIT_DURABILITY_FAILED",
      category: "persistence",
      retryable: true,
    },
  ])("classifies direct $code chat-start failures for the shared UI", async (expected) => {
    aiChatService.startMessage.mockRejectedValueOnce(
      Object.assign(new Error("direct start failed"), { code: expected.code }),
    );

    const text = await readStreamText(await sendChatMessage("hello"));
    const event = JSON.parse(text.slice("data: ".length)) as { data: string };

    expect(JSON.parse(event.data)).toEqual({
      message: "direct start failed",
      category: expected.category,
      retryable: expected.retryable,
    });
  });
});
