import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetServices = vi.fn();
const mockGetSecureSetting = vi.fn();
const mockSetSecureSetting = vi.fn();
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
}));

vi.mock("../../../src/storage/encrypted-settings.js", () => ({
  getSecureSetting: (...args: unknown[]) => mockGetSecureSetting(...args),
  setSecureSetting: (...args: unknown[]) => mockSetSecureSetting(...args),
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

describe("ui/api/ai direct-services updateAIConfig", () => {
  const mockStorage = {
    getAppSetting: vi.fn(),
    setAppSetting: vi.fn(),
    deleteAppSetting: vi.fn(),
    updateAiMemory: vi.fn(),
  };
  const mockClearSession = vi.fn();
  const mockGetAIRuntime = vi.fn();
  const appSettingsService = {
    setRaw: vi.fn((key: string, value: string) => mockStorage.setAppSetting(key, value)),
    deleteRaw: vi.fn((key: string) => mockStorage.deleteAppSetting(key)),
  };
  const chatSessionService = {
    clearCurrent: vi.fn((manager: { clearSession: () => void }) => manager.clearSession()),
  };
  const aiMemoryService = {
    update: vi.fn((id: string, input: { content: string; category: string }) => {
      const categories = ["preference", "habit", "context", "instruction", "pattern"];
      if (!input.content || !categories.includes(input.category))
        throw new Error("Validation failed");
      mockStorage.updateAiMemory(id, input.content, input.category);
    }),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSecureSetting.mockResolvedValue(null);
    mockSetSecureSetting.mockResolvedValue(undefined);
    mockFetchAvailableModels.mockResolvedValue([]);
    mockLoadLMStudioModel.mockResolvedValue(undefined);
    mockGetServices.mockResolvedValue({
      storage: mockStorage,
      appSettingsService,
      chatSessionService,
      aiMemoryService,
      getAIRuntime: mockGetAIRuntime,
    });
    mockStorage.getAppSetting.mockImplementation((key: string) => {
      if (key === "ai_provider") return { value: "openai" };
      if (key === "ai_model") return { value: "gpt-4o-mini" };
      if (key === "ai_base_url") return { value: "https://api.openai.com/v1" };
      if (key === "ai_auth_type") return { value: "oauth" };
      return undefined;
    });
  });

  it("reads API key and OAuth token via secure setting helper", async () => {
    mockGetSecureSetting
      .mockResolvedValueOnce("sk-secure")
      .mockResolvedValueOnce("oauth-secure-token");

    const config = await getAIConfig();

    expect(mockGetSecureSetting).toHaveBeenNthCalledWith(1, mockStorage, "ai_api_key");
    expect(mockGetSecureSetting).toHaveBeenNthCalledWith(2, mockStorage, "ai_oauth_token");
    expect(config).toEqual({
      provider: "openai",
      model: "gpt-4o-mini",
      baseUrl: "https://api.openai.com/v1",
      hasApiKey: true,
      authType: "oauth",
      hasOAuthToken: true,
    });
  });

  it("saves config before requesting AI runtime", async () => {
    mockGetAIRuntime.mockRejectedValue(new Error("runtime unavailable"));

    await expect(updateAIConfig({ provider: "openai" })).rejects.toThrow("runtime unavailable");

    expect(mockStorage.setAppSetting).toHaveBeenCalledWith("ai_provider", "openai");
    expect(mockSetSecureSetting).not.toHaveBeenCalled();
    expect(mockStorage.setAppSetting.mock.invocationCallOrder[0]).toBeLessThan(
      mockGetAIRuntime.mock.invocationCallOrder[0],
    );
  });

  it("persists again after clearing chat session", async () => {
    mockGetAIRuntime.mockResolvedValue({
      chatManager: {
        clearSession: mockClearSession,
      },
    });

    await updateAIConfig({ provider: "anthropic" });

    expect(chatSessionService.clearCurrent).toHaveBeenCalled();
    expect(mockClearSession).toHaveBeenCalledWith();
  });

  it("writes API key and OAuth token via secure setting helper", async () => {
    mockGetAIRuntime.mockResolvedValue({
      chatManager: {
        clearSession: mockClearSession,
      },
    });

    await updateAIConfig({
      provider: "anthropic",
      apiKey: "sk-ant-secure",
      oauthToken: "oauth-secure-token",
    });

    expect(mockSetSecureSetting).toHaveBeenNthCalledWith(
      1,
      mockStorage,
      "ai_api_key",
      "sk-ant-secure",
    );
    expect(mockSetSecureSetting).toHaveBeenNthCalledWith(
      2,
      mockStorage,
      "ai_oauth_token",
      "oauth-secure-token",
    );
  });

  it("rejects invalid authType values before saving any partial config", async () => {
    await expect(updateAIConfig({ provider: "anthropic", authType: "bearer" })).rejects.toThrow(
      /Validation failed/,
    );

    expect(mockStorage.setAppSetting).not.toHaveBeenCalled();
    expect(mockSetSecureSetting).not.toHaveBeenCalled();
    expect(mockGetAIRuntime).not.toHaveBeenCalled();
  });

  it("rejects unsafe baseUrl values before saving", async () => {
    await expect(
      updateAIConfig({ baseUrl: "http://169.254.169.254/latest/meta-data" }),
    ).rejects.toThrow("Invalid baseUrl");

    expect(mockStorage.setAppSetting).not.toHaveBeenCalled();
    expect(mockStorage.deleteAppSetting).not.toHaveBeenCalled();
    expect(mockGetAIRuntime).not.toHaveBeenCalled();
  });

  it("trims and stores allowed baseUrl values", async () => {
    mockGetAIRuntime.mockResolvedValue({
      chatManager: {
        clearSession: mockClearSession,
      },
    });

    await updateAIConfig({ baseUrl: " https://api.openai.com/v1 " });

    expect(mockStorage.setAppSetting).toHaveBeenCalledWith(
      "ai_base_url",
      "https://api.openai.com/v1",
    );
  });

  it("clears baseUrl when given an empty string", async () => {
    mockGetAIRuntime.mockResolvedValue({
      chatManager: {
        clearSession: mockClearSession,
      },
    });

    await updateAIConfig({ baseUrl: "   " });

    expect(mockStorage.deleteAppSetting).toHaveBeenCalledWith("ai_base_url");
  });

  it("validates direct-service AI memory updates before writing", async () => {
    await expect(updateAiMemory("memory-1", "", "preference")).rejects.toThrow("Validation failed");
    await expect(updateAiMemory("memory-1", "remember this", "invalid" as any)).rejects.toThrow(
      "Validation failed",
    );

    expect(mockStorage.updateAiMemory).not.toHaveBeenCalled();
  });

  it("uses the shared AI memory operation for direct-service updates", async () => {
    await updateAiMemory("memory-1", "remember this", "preference");

    expect(mockStorage.updateAiMemory).toHaveBeenCalledWith(
      "memory-1",
      "remember this",
      "preference",
    );
  });

  it("returns no models for invalid direct-service baseUrl overrides before discovery", async () => {
    const models = await fetchModels("openai", "http://api.openai.com/v1");

    expect(models).toEqual([]);
    expect(mockFetchAvailableModels).not.toHaveBeenCalled();
  });

  it("returns no models when a stored direct-service baseUrl is no longer allowed", async () => {
    mockStorage.getAppSetting.mockImplementation((key: string) => {
      if (key === "ai_base_url") return { value: "http://api.openai.com/v1" };
      return undefined;
    });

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

  it("returns a direct-service chat error before creating an executor for invalid stored baseUrl", async () => {
    const createExecutor = vi.fn();
    mockGetAIRuntime.mockResolvedValue({
      aiProviderRegistry: { createExecutor },
    });
    mockStorage.getAppSetting.mockImplementation((key: string) => {
      if (key === "ai_provider") return { value: "openai" };
      if (key === "ai_base_url") return { value: "http://api.openai.com/v1" };
      return undefined;
    });

    const text = await readStreamText(await sendChatMessage("hello"));

    expect(text).toContain("Stored AI baseUrl is no longer allowed");
    expect(createExecutor).not.toHaveBeenCalled();
  });
});
