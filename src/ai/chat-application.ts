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
import { PostCommitDurabilityError, ValidationError } from "../core/errors.js";
import { getSecureSetting } from "../storage/encrypted-settings.js";
import type { IStorage } from "../storage/interface.js";
import { getStoredBaseUrl } from "./configuration.js";
import { aiRequestIdentity, type AiMutationOptions } from "./durable-mutations.js";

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

export interface StartChatOptions extends AiMutationOptions {
  voiceCall?: boolean;
  focusedTaskId?: string;
}

interface ProviderRuntime {
  providerName: string;
  model?: string;
  executor: LLMExecutor;
}

interface ChatRequestRecord {
  identity: string;
  fingerprint: string;
  session: ChatSession;
  persisted: boolean;
  runCompleted: boolean;
  events: StreamEvent[];
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

/** Shared provider/session factory and complete chat start/switch use cases. */
export class AiChatApplicationService {
  private readonly toolContext: ToolContext;
  private readonly backgroundToolContext: ToolContext;
  private readonly requests = new Map<string, ChatRequestRecord>();
  private readonly startInFlight = new Map<string, Promise<ChatSession | null>>();
  private readonly requestQueue = new WeakMap<ChatSession, string[]>();
  private flushTail: Promise<void> = Promise.resolve();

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

  startMessage(message: string, options: StartChatOptions = {}): Promise<ChatSession | null> {
    const fingerprint = JSON.stringify({
      message,
      voiceCall: options.voiceCall ?? false,
      focusedTaskId: options.focusedTaskId ?? null,
    });
    // Legacy/internal callers get deterministic retry behavior while UI and
    // transports supply a unique identity for distinct identical messages.
    const identity = aiRequestIdentity(`legacy:${fingerprint}`, options);
    const retained = this.requests.get(identity);
    if (retained) {
      this.assertMatchingRequest(retained, fingerprint);
      return (async () => {
        if (!retained.persisted) await this.flushChatWrites();
        return retained.session;
      })();
    }
    const pending = this.startInFlight.get(identity);
    if (pending) return pending;

    const start = this.startMessageOnce(identity, fingerprint, message, options);
    this.startInFlight.set(identity, start);
    void start.finally(() => this.startInFlight.delete(identity)).catch(() => undefined);
    return start;
  }

  private async startMessageOnce(
    identity: string,
    fingerprint: string,
    message: string,
    options: StartChatOptions,
  ): Promise<ChatSession | null> {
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
    this.services.chatSessionService.registerWriter(session);
    session.addUserMessage(message);

    const record: ChatRequestRecord = {
      identity,
      fingerprint,
      session,
      persisted: false,
      runCompleted: false,
      events: [],
    };
    this.requests.set(identity, record);
    const queue = this.requestQueue.get(session) ?? [];
    queue.push(identity);
    this.requestQueue.set(session, queue);
    await this.flushChatWrites();
    return session;
  }

  async *run(session: ChatSession, requestId?: string): AsyncIterable<StreamEvent> {
    const record = this.resolveRunRecord(session, requestId);
    const completion = deferred();
    const tracked = this.services.chatSessionService.trackForeground(
      session.sessionId,
      () => completion.promise,
    );

    try {
      if (record?.runCompleted) {
        if (!record.persisted) await this.flushChatWrites();
        for (const event of record.events) yield event;
        this.acknowledgeChatRequest(record);
        return;
      }

      if (record) record.persisted = false;
      let terminal = false;
      try {
        for await (const event of session.run()) {
          if (record) record.events.push(event);
          if (event.type === "done" || event.type === "error") {
            terminal = true;
            if (record) {
              record.runCompleted = true;
              // Writes can occur after another request's whole-image flush, so
              // the terminal boundary always marks this request dirty again.
              record.persisted = false;
            }
            await this.flushChatWrites();
          }
          yield event;
        }
        if (terminal && record) this.acknowledgeChatRequest(record);
      } finally {
        if (!terminal) await this.flushChatWrites();
      }
    } finally {
      completion.resolve();
      await tracked;
    }
  }

  async restoreLatest(): Promise<ChatSession | null> {
    const current = this.services.chatManager.getSession();
    if (current) return current;
    const runtime = await this.resolveProviderRuntime();
    if (!runtime) return null;

    const session = this.services.chatManager.restoreSession(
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
    if (session) this.services.chatSessionService.registerWriter(session);
    return session;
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
    this.services.chatSessionService.registerWriter(session);
    return this.services.chatSessionService.activate(this.services.chatManager, session);
  }

  startNew(): { sessionId: "" } {
    return this.services.chatSessionService.startNew(this.services.chatManager);
  }

  clear(
    options: AiMutationOptions = {},
  ): Promise<import("./chat-sessions.js").ChatSessionMutationOutcome> {
    return this.services.chatSessionService.clearCurrent(this.services.chatManager, options);
  }

  delete(
    sessionId: string,
    options: AiMutationOptions = {},
  ): Promise<import("./chat-sessions.js").ChatSessionMutationOutcome> {
    return this.services.chatSessionService.delete(sessionId, this.services.chatManager, options);
  }

  getMessages(): ChatMessage[] {
    return this.services.chatManager.getSession()?.getMessages() ?? [];
  }

  private resolveRunRecord(
    session: ChatSession,
    requestId: string | undefined,
  ): ChatRequestRecord | undefined {
    if (requestId?.trim()) {
      const record = this.requests.get(requestId.trim());
      if (!record || record.session !== session) {
        throw new ValidationError("Unknown AI chat request identity");
      }
      const queue = this.requestQueue.get(session);
      if (queue) {
        const index = queue.indexOf(record.identity);
        if (index >= 0) queue.splice(index, 1);
      }
      return record;
    }

    const queue = this.requestQueue.get(session);
    while (queue?.length) {
      const identity = queue.shift()!;
      const record = this.requests.get(identity);
      if (record) return record;
    }
    return undefined;
  }

  private acknowledgeChatRequest(record: ChatRequestRecord): void {
    if (this.requests.get(record.identity) === record) this.requests.delete(record.identity);
  }

  private assertMatchingRequest(record: ChatRequestRecord, fingerprint: string): void {
    if (record.fingerprint !== fingerprint) {
      throw new ValidationError("AI request identity was reused with a different payload");
    }
  }

  /** One successful whole-image flush settles every chat record, not just its caller. */
  private flushChatWrites(): Promise<void> {
    const flush = this.flushTail.then(async () => {
      try {
        await this.services.postCommit?.();
      } catch (cause) {
        throw new PostCommitDurabilityError(cause, () => this.flushChatWrites());
      }
      for (const record of this.requests.values()) record.persisted = true;
    });
    this.flushTail = flush.catch(() => undefined);
    return flush;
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
