import { ChatSession, type ChatManager } from "./chat.js";
import { gatherContext } from "./chat-context.js";
import { buildSystemMessage } from "./chat-prompts.js";
import type { ChatSessionService } from "./chat-sessions.js";
import { deserializeChatMessages } from "./message-utils.js";
import type { LLMExecutor } from "./provider/interface.js";
import type { LLMProviderRegistry } from "./provider/registry.js";
import type { ToolRegistry } from "./tools/registry.js";
import type { ToolContext } from "./tools/types.js";
import type { ChatMessage, StreamEvent } from "./types.js";
import type { AiMemoryService } from "./memories.js";
import type { ProjectService } from "../core/projects.js";
import type { StatsService } from "../core/stats.js";
import type { TagService } from "../core/tags.js";
import type { TaskService } from "../core/tasks.js";
import { getSecureSetting } from "../storage/encrypted-settings.js";
import type { IStorage } from "../storage/interface.js";
import { getStoredBaseUrl } from "./configuration.js";

export interface AiChatApplicationDependencies {
  storage: IStorage;
  taskService: TaskService;
  projectService: ProjectService;
  tagService: TagService;
  statsService: StatsService;
  aiMemoryService: AiMemoryService;
  backgroundAiMemoryService?: AiMemoryService;
  chatSessionService: ChatSessionService;
  chatManager: ChatManager;
  aiProviderRegistry: LLMProviderRegistry;
  toolRegistry: ToolRegistry;
  postCommit?: () => Promise<void>;
}

export interface StartChatOptions {
  voiceCall?: boolean;
  focusedTaskId?: string;
}

interface ProviderRuntime {
  providerName: string;
  model?: string;
  executor: LLMExecutor;
}

/** Shared provider/session factory and complete chat start/switch use cases. */
export class AiChatApplicationService {
  private readonly toolContext: ToolContext;
  private readonly backgroundToolContext: ToolContext;

  constructor(private readonly services: AiChatApplicationDependencies) {
    this.toolContext = {
      taskService: services.taskService,
      projectService: services.projectService,
      tagService: services.tagService,
      statsService: services.statsService,
      storage: services.storage,
      aiMemoryService: services.aiMemoryService,
    };
    this.backgroundToolContext = {
      ...this.toolContext,
      aiMemoryService: services.backgroundAiMemoryService ?? services.aiMemoryService,
    };
  }

  async startMessage(message: string, options: StartChatOptions = {}): Promise<ChatSession | null> {
    const runtime = await this.resolveProviderRuntime();
    if (!runtime) return null;

    const isLocalProvider =
      runtime.providerName === "ollama" || runtime.providerName === "lmstudio";
    const contextBlock = await gatherContext(this.toolContext, {
      compact: isLocalProvider,
      voiceCall: options.voiceCall,
      focusedTaskId: options.focusedTaskId,
    });
    const session = this.services.chatManager.getOrCreateSession(
      runtime.executor,
      this.toolContext,
      {
        queries: this.services.storage,
        contextBlock,
        backgroundServices: this.backgroundToolContext,
        toolRegistry: this.services.toolRegistry,
        model: runtime.model,
        providerName: runtime.providerName,
      },
    );
    session.addUserMessage(message);
    await this.services.postCommit?.();
    return session;
  }

  async *run(session: ChatSession): AsyncIterable<StreamEvent> {
    let terminalFlushAttempted = false;
    try {
      for await (const event of session.run()) {
        if (event.type === "done" || event.type === "error") {
          terminalFlushAttempted = true;
          await this.services.postCommit?.();
        }
        yield event;
      }
    } finally {
      if (!terminalFlushAttempted) await this.services.postCommit?.();
    }
  }

  async restoreLatest(): Promise<ChatSession | null> {
    const current = this.services.chatManager.getSession();
    if (current) return current;
    const runtime = await this.resolveProviderRuntime();
    if (!runtime) return null;

    return this.services.chatManager.restoreSession(
      runtime.executor,
      this.toolContext,
      this.services.storage,
      {
        toolRegistry: this.services.toolRegistry,
        backgroundServices: this.backgroundToolContext,
        model: runtime.model,
        providerName: runtime.providerName,
      },
    );
  }

  async switch(sessionId: string): Promise<ChatMessage[]> {
    const rows = this.services.chatSessionService.beginSwitch(this.services.chatManager, sessionId);
    const runtime = await this.resolveProviderRuntime();
    if (!runtime || rows.length === 0) return [];

    const session = new ChatSession(
      runtime.executor,
      this.toolContext,
      buildSystemMessage(this.toolContext, "", runtime.providerName),
      {
        sessionId,
        queries: this.services.storage,
        backgroundServices: this.backgroundToolContext,
        toolRegistry: this.services.toolRegistry,
        model: runtime.model,
        providerName: runtime.providerName,
      },
    );
    session.restoreMessages(deserializeChatMessages(rows));
    return this.services.chatSessionService.activate(this.services.chatManager, session);
  }

  startNew(): { sessionId: "" } {
    return this.services.chatSessionService.startNew(this.services.chatManager);
  }

  clear(): Promise<import("./chat-sessions.js").ChatSessionMutationOutcome> {
    return this.services.chatSessionService.clearCurrent(this.services.chatManager);
  }

  delete(sessionId: string): Promise<import("./chat-sessions.js").ChatSessionMutationOutcome> {
    return this.services.chatSessionService.delete(sessionId, this.services.chatManager);
  }

  getMessages(): ChatMessage[] {
    return this.services.chatManager.getSession()?.getMessages() ?? [];
  }

  private async resolveProviderRuntime(): Promise<ProviderRuntime | null> {
    const providerSetting = this.services.storage.getAppSetting("ai_provider");
    if (!providerSetting?.value) return null;

    const [apiKey, oauthToken] = await Promise.all([
      getSecureSetting(this.services.storage, "ai_api_key"),
      getSecureSetting(this.services.storage, "ai_oauth_token"),
    ]);
    const model = this.services.storage.getAppSetting("ai_model")?.value;
    const authTypeValue = this.services.storage.getAppSetting("ai_auth_type")?.value;
    const authType =
      authTypeValue === "api-key" || authTypeValue === "oauth" ? authTypeValue : undefined;
    const providerName = providerSetting.value;
    const executor = this.services.aiProviderRegistry.createExecutor({
      provider: providerName,
      apiKey: apiKey ?? undefined,
      model,
      baseUrl: getStoredBaseUrl(this.services),
      authType,
      oauthToken: oauthToken ?? undefined,
    });
    return { providerName, model, executor };
  }
}
