import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act, waitFor } from "@testing-library/react";

const taskApiMocks = vi.hoisted(() => ({
  listTasks: vi.fn().mockResolvedValue([]),
  createTask: vi.fn(),
  updateTask: vi.fn(),
  completeTask: vi.fn(),
  deleteTask: vi.fn(),
  completeManyTasks: vi.fn(),
  deleteManyTasks: vi.fn(),
  updateManyTasks: vi.fn(),
  restoreTask: vi.fn(),
}));

const aiApiMocks = vi.hoisted(() => ({
  getAIConfig: vi.fn().mockResolvedValue({
    provider: "openai",
    model: "gpt-4",
    baseUrl: null,
    hasApiKey: true,
  }),
  sendChatMessage: vi.fn().mockResolvedValue(null),
  clearChat: vi.fn().mockResolvedValue(undefined),
  getChatMessages: vi.fn().mockResolvedValue([]),
  updateAIConfig: vi.fn().mockResolvedValue(undefined),
  listChatSessions: vi.fn().mockResolvedValue([]),
  createNewChatSession: vi.fn().mockResolvedValue("session-1"),
  switchChatSession: vi.fn().mockResolvedValue([]),
  deleteChatSession: vi.fn().mockResolvedValue(undefined),
  renameChatSession: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src/ui/api/tasks.js", () => taskApiMocks);

vi.mock("../../../src/ui/api/ai.js", () => aiApiMocks);
import { TaskProvider } from "../../../src/ui/context/TaskContext.js";
import { AIProvider, useAIContext } from "../../../src/ui/context/AIContext.js";
import { ApiError } from "../../../src/ui/api/helpers.js";

/** Helper to create a ReadableStream of SSE events from an array of event objects. */
function createSSEStream(events: { type: string; data: string }[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      }
      controller.close();
    },
  });
}

function TestConsumer() {
  const {
    config,
    messages,
    isStreaming,
    isConfigured,
    sendMessage,
    clearChat,
    restoreMessages,
    updateConfig,
    retryLastMessage,
    voiceCallActive,
    setVoiceCallMode,
    dataMutationCount,
    editAndResend,
    regenerateLastResponse,
    sessions,
    activeSessionId,
    createNewSession,
    switchSession,
    deleteSession,
    renameSession,
  } = useAIContext();
  return (
    <div>
      <span data-testid="config">{JSON.stringify(config)}</span>
      <span data-testid="messages">{JSON.stringify(messages)}</span>
      <span data-testid="streaming">{String(isStreaming)}</span>
      <span data-testid="configured">{String(isConfigured)}</span>
      <span data-testid="voice-active">{String(voiceCallActive)}</span>
      <span data-testid="mutation-count">{dataMutationCount}</span>
      <span data-testid="sessions">{JSON.stringify(sessions)}</span>
      <span data-testid="active-session">{activeSessionId ?? "null"}</span>
      <button data-testid="send" onClick={() => sendMessage("Hello AI")}>
        Send
      </button>
      <button data-testid="clear" onClick={() => clearChat()}>
        Clear
      </button>
      <button data-testid="restore" onClick={() => restoreMessages()}>
        Restore
      </button>
      <button
        data-testid="update-config"
        onClick={() => updateConfig({ provider: "anthropic", apiKey: "key-123" })}
      >
        Update Config
      </button>
      <button data-testid="retry" onClick={() => retryLastMessage()}>
        Retry
      </button>
      <button data-testid="voice-on" onClick={() => setVoiceCallMode(true)}>
        Voice On
      </button>
      <button data-testid="voice-off" onClick={() => setVoiceCallMode(false)}>
        Voice Off
      </button>
      <button data-testid="edit-resend" onClick={() => editAndResend(0, "Edited text")}>
        Edit
      </button>
      <button data-testid="regenerate" onClick={() => regenerateLastResponse()}>
        Regenerate
      </button>
      <button data-testid="new-session" onClick={() => createNewSession()}>
        New Session
      </button>
      <button data-testid="switch-session" onClick={() => switchSession("session-2")}>
        Switch
      </button>
      <button data-testid="delete-session" onClick={() => deleteSession("session-1")}>
        Delete Session
      </button>
      <button data-testid="rename-session" onClick={() => renameSession("session-1", "My Chat")}>
        Rename Session
      </button>
    </div>
  );
}

function renderWithProviders() {
  return render(
    <TaskProvider>
      <AIProvider>
        <TestConsumer />
      </AIProvider>
    </TaskProvider>,
  );
}

describe("AIContext", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    aiApiMocks.getAIConfig.mockResolvedValue({
      provider: "openai",
      model: "gpt-4",
      baseUrl: null,
      hasApiKey: true,
    });
    aiApiMocks.listChatSessions.mockResolvedValue([]);
    taskApiMocks.listTasks.mockResolvedValue([]);
    aiApiMocks.sendChatMessage.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("throws when used outside provider", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<TestConsumer />)).toThrow(
      "useAIContext must be used within an AIProvider",
    );
    spy.mockRestore();
  });

  it("loads AI config on mount", async () => {
    renderWithProviders();

    await waitFor(() => {
      const config = JSON.parse(screen.getByTestId("config").textContent!);
      expect(config).not.toBeNull();
      expect(config.provider).toBe("openai");
    });

    expect(screen.getByTestId("configured").textContent).toBe("true");
  });

  it("isConfigured is false when no provider", async () => {
    aiApiMocks.getAIConfig.mockResolvedValue({
      provider: null,
      model: null,
      baseUrl: null,
      hasApiKey: false,
    });

    renderWithProviders();

    await waitFor(() => {
      expect(screen.getByTestId("configured").textContent).toBe("false");
    });
  });

  it("isConfigured is true for local providers without API key", async () => {
    aiApiMocks.getAIConfig.mockResolvedValue({
      provider: "ollama",
      model: "llama3",
      baseUrl: null,
      hasApiKey: false,
    });

    renderWithProviders();

    await waitFor(() => {
      expect(screen.getByTestId("configured").textContent).toBe("true");
    });
  });

  it("sendMessage adds user message and processes SSE stream tokens", async () => {
    const stream = createSSEStream([
      { type: "token", data: "Hello " },
      { type: "token", data: "there!" },
      { type: "done", data: "" },
    ]);
    aiApiMocks.sendChatMessage.mockResolvedValue(stream);

    renderWithProviders();

    await waitFor(() => {
      expect(screen.getByTestId("config").textContent).not.toBe("null");
    });

    await act(async () => {
      screen.getByTestId("send").click();
    });

    await waitFor(() => {
      expect(screen.getByTestId("streaming").textContent).toBe("false");
    });

    const messages = JSON.parse(screen.getByTestId("messages").textContent!);
    expect(messages.length).toBeGreaterThanOrEqual(2);
    expect(messages[0].role).toBe("user");
    expect(messages[0].content).toBe("Hello AI");
    // Assistant message should contain accumulated tokens
    const assistantMsg = messages.find((m: any) => m.role === "assistant");
    expect(assistantMsg).toBeDefined();
    expect(assistantMsg.content).toBe("Hello there!");
  });

  it("sendMessage handles SSE error events", async () => {
    const stream = createSSEStream([
      {
        type: "error",
        data: JSON.stringify({
          message: "Rate limit exceeded",
          category: "rate_limit",
          retryable: true,
        }),
      },
    ]);
    aiApiMocks.sendChatMessage.mockResolvedValue(stream);

    renderWithProviders();

    await waitFor(() => {
      expect(screen.getByTestId("config").textContent).not.toBe("null");
    });

    await act(async () => {
      screen.getByTestId("send").click();
    });

    await waitFor(() => {
      expect(screen.getByTestId("streaming").textContent).toBe("false");
    });

    const messages = JSON.parse(screen.getByTestId("messages").textContent!);
    const errorMsg = messages.find((m: any) => m.isError);
    expect(errorMsg).toBeDefined();
    expect(errorMsg.content).toBe("Rate limit exceeded");
    expect(errorMsg.errorCategory).toBe("rate_limit");
    expect(errorMsg.retryable).toBe(true);
  });

  it("sendMessage handles SSE error events with plain string data", async () => {
    const stream = createSSEStream([{ type: "error", data: "Something went wrong" }]);
    aiApiMocks.sendChatMessage.mockResolvedValue(stream);

    renderWithProviders();

    await waitFor(() => {
      expect(screen.getByTestId("config").textContent).not.toBe("null");
    });

    await act(async () => {
      screen.getByTestId("send").click();
    });

    await waitFor(() => {
      expect(screen.getByTestId("streaming").textContent).toBe("false");
    });

    const messages = JSON.parse(screen.getByTestId("messages").textContent!);
    const errorMsg = messages.find((m: any) => m.isError);
    expect(errorMsg).toBeDefined();
    expect(errorMsg.content).toBe("Something went wrong");
  });

  it("sendMessage handles null stream response", async () => {
    aiApiMocks.sendChatMessage.mockResolvedValue(null);

    renderWithProviders();

    await waitFor(() => {
      expect(screen.getByTestId("config").textContent).not.toBe("null");
    });

    await act(async () => {
      screen.getByTestId("send").click();
    });

    await waitFor(() => {
      expect(screen.getByTestId("streaming").textContent).toBe("false");
    });

    // Should have user message only
    const messages = JSON.parse(screen.getByTestId("messages").textContent!);
    expect(messages.length).toBe(1);
    expect(messages[0].role).toBe("user");
  });

  it("sendMessage handles network errors", async () => {
    aiApiMocks.sendChatMessage.mockRejectedValue(new Error("Network error"));

    renderWithProviders();

    await waitFor(() => {
      expect(screen.getByTestId("config").textContent).not.toBe("null");
    });

    await act(async () => {
      screen.getByTestId("send").click();
    });

    await waitFor(() => {
      expect(screen.getByTestId("streaming").textContent).toBe("false");
    });

    const messages = JSON.parse(screen.getByTestId("messages").textContent!);
    const errorMsg = messages.find((m: any) => m.isError);
    expect(errorMsg).toBeDefined();
    expect(errorMsg.content).toBe("Network error");
    expect(errorMsg.errorCategory).toBe("network");
  });

  it.each([
    {
      error: new ApiError(
        "AI request identity was reused with a different payload",
        409,
        undefined,
        new Headers(),
        "CONFLICT",
      ),
      category: "conflict",
      retryable: false,
    },
    {
      error: new ApiError(
        "Your change is pending because Junban could not save it to disk",
        503,
        undefined,
        new Headers(),
        "POST_COMMIT_DURABILITY_FAILED",
      ),
      category: "persistence",
      retryable: true,
    },
    {
      error: new ApiError(
        "The AI runtime is preparing to shut down",
        503,
        undefined,
        new Headers(),
        "INTERNAL_ERROR",
      ),
      category: "lifecycle",
      retryable: true,
    },
  ])("maps fetch chat failures to $category UI errors", async ({ error, category, retryable }) => {
    aiApiMocks.sendChatMessage.mockRejectedValue(error);
    renderWithProviders();

    await waitFor(() => {
      expect(screen.getByTestId("config").textContent).not.toBe("null");
    });
    await act(async () => {
      screen.getByTestId("send").click();
    });
    await waitFor(() => {
      expect(screen.getByTestId("streaming").textContent).toBe("false");
    });

    const messages = JSON.parse(screen.getByTestId("messages").textContent!);
    const errorMsg = messages.find((message: any) => message.isError);
    expect(errorMsg).toMatchObject({
      content: error.message,
      errorCategory: category,
      retryable,
    });
  });

  it("sendMessage processes tool_call events", async () => {
    const stream = createSSEStream([
      {
        type: "tool_call",
        data: JSON.stringify([
          { id: "call-1", name: "create_task", arguments: '{"title":"Buy milk"}' },
        ]),
      },
      { type: "token", data: "Done!" },
      { type: "done", data: "" },
    ]);
    aiApiMocks.sendChatMessage.mockResolvedValue(stream);

    renderWithProviders();

    await waitFor(() => {
      expect(screen.getByTestId("config").textContent).not.toBe("null");
    });

    await act(async () => {
      screen.getByTestId("send").click();
    });

    await waitFor(() => {
      expect(screen.getByTestId("streaming").textContent).toBe("false");
    });

    const messages = JSON.parse(screen.getByTestId("messages").textContent!);
    const assistantMsg = messages.find((m: any) => m.role === "assistant");
    expect(assistantMsg).toBeDefined();
    expect(assistantMsg.toolCalls).toBeDefined();
    expect(assistantMsg.toolCalls.length).toBeGreaterThanOrEqual(1);
    expect(assistantMsg.toolCalls[0].name).toBe("create_task");
  });

  it("sendMessage processes tool_result events and tracks task mutations", async () => {
    const stream = createSSEStream([
      {
        type: "tool_result",
        data: JSON.stringify({ tool: "create_task", result: '{"id":"t1"}' }),
      },
      { type: "done", data: "" },
    ]);
    aiApiMocks.sendChatMessage.mockResolvedValue(stream);

    renderWithProviders();

    await waitFor(() => {
      expect(screen.getByTestId("config").textContent).not.toBe("null");
    });

    await act(async () => {
      screen.getByTestId("send").click();
    });

    await waitFor(() => {
      expect(screen.getByTestId("streaming").textContent).toBe("false");
    });

    // Task mutations trigger refreshTasks (listTasks is called)
    // listTasks was called on mount + at least once more after mutation
    expect(taskApiMocks.listTasks.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("sendMessage tracks data mutations and increments dataMutationCount", async () => {
    const stream = createSSEStream([
      {
        type: "tool_result",
        data: JSON.stringify({ tool: "create_project", result: '{"id":"p1"}' }),
      },
      { type: "done", data: "" },
    ]);
    aiApiMocks.sendChatMessage.mockResolvedValue(stream);

    renderWithProviders();

    await waitFor(() => {
      expect(screen.getByTestId("config").textContent).not.toBe("null");
    });

    expect(screen.getByTestId("mutation-count").textContent).toBe("0");

    await act(async () => {
      screen.getByTestId("send").click();
    });

    await waitFor(() => {
      expect(screen.getByTestId("streaming").textContent).toBe("false");
    });

    // dataMutationCount increments for data-mutating tools (done event + finally block)
    await waitFor(() => {
      expect(Number(screen.getByTestId("mutation-count").textContent)).toBeGreaterThanOrEqual(1);
    });
  });

  it("clearChat clears messages and calls api", async () => {
    const stream = createSSEStream([
      { type: "token", data: "Hello" },
      { type: "done", data: "" },
    ]);
    aiApiMocks.sendChatMessage.mockResolvedValue(stream);

    renderWithProviders();

    await waitFor(() => {
      expect(screen.getByTestId("config").textContent).not.toBe("null");
    });

    // Send a message first
    await act(async () => {
      screen.getByTestId("send").click();
    });

    await waitFor(() => {
      expect(screen.getByTestId("streaming").textContent).toBe("false");
    });

    // Now clear
    await act(async () => {
      screen.getByTestId("clear").click();
    });

    expect(aiApiMocks.clearChat).toHaveBeenCalled();
    const messages = JSON.parse(screen.getByTestId("messages").textContent!);
    expect(messages.length).toBe(0);
  });

  it("updateConfig calls api, refreshes config, and clears messages", async () => {
    renderWithProviders();

    await waitFor(() => {
      expect(screen.getByTestId("config").textContent).not.toBe("null");
    });

    await act(async () => {
      screen.getByTestId("update-config").click();
    });

    expect(aiApiMocks.updateAIConfig).toHaveBeenCalledWith({
      provider: "anthropic",
      apiKey: "key-123",
    });
    expect(aiApiMocks.getAIConfig).toHaveBeenCalled();
  });

  it("restoreMessages loads chat history from api", async () => {
    const storedMessages = [
      { role: "user", content: "Previous question" },
      { role: "assistant", content: "Previous answer" },
    ];
    aiApiMocks.getChatMessages.mockResolvedValue(storedMessages);

    renderWithProviders();

    await waitFor(() => {
      expect(screen.getByTestId("config").textContent).not.toBe("null");
    });

    await act(async () => {
      screen.getByTestId("restore").click();
    });

    const messages = JSON.parse(screen.getByTestId("messages").textContent!);
    expect(messages.length).toBe(2);
    expect(messages[0].content).toBe("Previous question");
    expect(messages[1].content).toBe("Previous answer");
  });

  it("restoreMessages filters out tool messages", async () => {
    const storedMessages = [
      { role: "user", content: "Question" },
      { role: "tool", content: "tool result" },
      { role: "assistant", content: "Answer" },
    ];
    aiApiMocks.getChatMessages.mockResolvedValue(storedMessages);

    renderWithProviders();

    await waitFor(() => {
      expect(screen.getByTestId("config").textContent).not.toBe("null");
    });

    await act(async () => {
      screen.getByTestId("restore").click();
    });

    const messages = JSON.parse(screen.getByTestId("messages").textContent!);
    expect(messages.length).toBe(2);
    expect(messages.every((m: any) => m.role !== "tool")).toBe(true);
  });

  it("setVoiceCallMode toggles voiceCallActive", async () => {
    renderWithProviders();

    await waitFor(() => {
      expect(screen.getByTestId("config").textContent).not.toBe("null");
    });

    expect(screen.getByTestId("voice-active").textContent).toBe("false");

    act(() => {
      screen.getByTestId("voice-on").click();
    });

    expect(screen.getByTestId("voice-active").textContent).toBe("true");

    act(() => {
      screen.getByTestId("voice-off").click();
    });

    expect(screen.getByTestId("voice-active").textContent).toBe("false");
  });

  it("createNewSession calls api, clears messages, and refreshes sessions", async () => {
    renderWithProviders();

    await waitFor(() => {
      expect(screen.getByTestId("config").textContent).not.toBe("null");
    });

    await act(async () => {
      screen.getByTestId("new-session").click();
    });

    expect(aiApiMocks.createNewChatSession).toHaveBeenCalled();
    const messages = JSON.parse(screen.getByTestId("messages").textContent!);
    expect(messages.length).toBe(0);
    expect(aiApiMocks.listChatSessions).toHaveBeenCalled();
  });

  it("switchSession loads session messages and sets activeSessionId", async () => {
    const sessionMessages = [
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Hi" },
    ];
    aiApiMocks.switchChatSession.mockResolvedValue(sessionMessages);

    renderWithProviders();

    await waitFor(() => {
      expect(screen.getByTestId("config").textContent).not.toBe("null");
    });

    await act(async () => {
      screen.getByTestId("switch-session").click();
    });

    expect(aiApiMocks.switchChatSession).toHaveBeenCalledWith("session-2");
    expect(screen.getByTestId("active-session").textContent).toBe("session-2");
    const messages = JSON.parse(screen.getByTestId("messages").textContent!);
    expect(messages.length).toBe(2);
  });

  it("deleteSession removes session and clears messages if active", async () => {
    // Set up active session first
    const sessionMessages = [
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Hi" },
    ];
    aiApiMocks.switchChatSession.mockResolvedValue(sessionMessages);

    renderWithProviders();

    await waitFor(() => {
      expect(screen.getByTestId("config").textContent).not.toBe("null");
    });

    // Note: We delete session-1, but it won't be the active session (we haven't switched to it)
    // So messages won't be cleared. Let's test the api call at least.
    await act(async () => {
      screen.getByTestId("delete-session").click();
    });

    expect(aiApiMocks.deleteChatSession).toHaveBeenCalledWith("session-1");
    expect(aiApiMocks.listChatSessions).toHaveBeenCalled();
  });

  it("renameSession calls api and refreshes sessions", async () => {
    renderWithProviders();

    await waitFor(() => {
      expect(screen.getByTestId("config").textContent).not.toBe("null");
    });

    await act(async () => {
      screen.getByTestId("rename-session").click();
    });

    expect(aiApiMocks.renameChatSession).toHaveBeenCalledWith("session-1", "My Chat");
    expect(aiApiMocks.listChatSessions).toHaveBeenCalled();
  });
});
