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
  executeDirectMutation: (operation: () => Promise<unknown>) => operation(),
}));

import {
  createNewChatSession,
  deleteChatSession,
  listChatSessions,
  renameChatSession,
  switchChatSession,
} from "../../../src/ui/api/ai.js";

describe("ui/api AI session direct-service ownership", () => {
  const chatSessionService = {
    list: vi.fn(() => []),
    rename: vi.fn(async () => ({ changed: true })),
  };
  const aiChatService = {
    delete: vi.fn(async () => ({ changed: true })),
    startNew: vi.fn(() => ({ sessionId: "" as const })),
    switch: vi.fn(async () => [{ role: "user", content: "restored" }]),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetServices.mockResolvedValue({
      chatSessionService,
      getAIChatService: vi.fn().mockResolvedValue(aiChatService),
    });
  });

  it("uses shared session/chat services for every direct operation", async () => {
    await expect(listChatSessions()).resolves.toEqual([]);
    await renameChatSession("session-1", "Renamed");
    await deleteChatSession("session-1");
    await expect(switchChatSession("session-1")).resolves.toEqual([
      { role: "user", content: "restored" },
    ]);
    await expect(createNewChatSession()).resolves.toBe("");

    expect(chatSessionService.list).toHaveBeenCalledOnce();
    expect(chatSessionService.rename).toHaveBeenCalledWith(
      "session-1",
      { title: "Renamed" },
      expect.objectContaining({ requestId: expect.any(String) }),
    );
    expect(aiChatService.delete).toHaveBeenCalledWith(
      "session-1",
      expect.objectContaining({ requestId: expect.any(String) }),
    );
    expect(aiChatService.switch).toHaveBeenCalledWith("session-1");
    expect(aiChatService.startNew).toHaveBeenCalledOnce();
  });

  it("propagates persistence failures and does not emulate success", async () => {
    aiChatService.delete.mockRejectedValueOnce(new Error("delete failed"));
    await expect(deleteChatSession("session-1")).rejects.toThrow("delete failed");
  });
});
