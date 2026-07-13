import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetServices = vi.fn();

vi.mock("../../../src/ui/api/helpers.js", () => ({
  useDirectServices: () => true,
  BASE: "/api",
  handleResponse: async (res: Response) => res.json(),
  handleVoidResponse: async () => {},
  apiFetch: vi.fn(),
}));
vi.mock("../../../src/ui/api/direct-services.js", () => ({
  getServices: () => mockGetServices(),
}));

import {
  createNewChatSession,
  deleteChatSession,
  listChatSessions,
  renameChatSession,
} from "../../../src/ui/api/ai.js";

describe("ui/api AI session direct-service ownership", () => {
  const chatManager = {};
  const chatSessionService = {
    list: vi.fn(() => []),
    rename: vi.fn(),
    delete: vi.fn(),
    startNew: vi.fn(() => ({ sessionId: "" as const })),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetServices.mockResolvedValue({
      chatSessionService,
      getAIRuntime: vi.fn().mockResolvedValue({ chatManager }),
    });
  });

  it("uses the chat-session service for list, rename, delete, and new", async () => {
    await expect(listChatSessions()).resolves.toEqual([]);
    await renameChatSession("session-1", "Renamed");
    await deleteChatSession("session-1");
    await expect(createNewChatSession()).resolves.toBe("");

    expect(chatSessionService.list).toHaveBeenCalledOnce();
    expect(chatSessionService.rename).toHaveBeenCalledWith("session-1", { title: "Renamed" });
    expect(chatSessionService.delete).toHaveBeenCalledWith("session-1");
    expect(chatSessionService.startNew).toHaveBeenCalledWith(chatManager);
  });

  it("propagates persistence failures and does not emulate success", async () => {
    chatSessionService.delete.mockImplementationOnce(() => {
      throw new Error("delete failed");
    });
    await expect(deleteChatSession("session-1")).rejects.toThrow("delete failed");
  });
});
