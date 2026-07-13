import { ChatSession, type ChatManager } from "./chat.js";
import { gatherContext } from "./chat-context.js";
import { buildSystemMessage } from "./chat-prompts.js";
import type { ChatSessionService } from "./chat-sessions.js";
import type { AiWorkReservation } from "./background-work.js";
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
import {
  ConflictError,
  POST_COMMIT_DURABILITY_ERROR_CODE,
  PostCommitDurabilityError,
  ValidationError,
} from "../core/errors.js";
import { getSecureSetting } from "../storage/encrypted-settings.js";
import type { IStorage } from "../storage/interface.js";
import { getStoredBaseUrl } from "./configuration.js";
import {
  aiPayloadFingerprint,
  aiRequestIdentity,
  type AiMutationOptions,
} from "./durable-mutations.js";

const DEFAULT_CHAT_REQUEST_RETENTION_LIMIT = 256;

interface AiChatForegroundServices {
  storage: IStorage;
  taskService: TaskService;
  projectService: ProjectService;
  tagService: TagService;
  statsService: StatsService;
  aiMemoryService: AiMemoryService;
}

export interface AiChatApplicationDependencies {
  storage: IStorage;
  taskService: TaskService;
  projectService: ProjectService;
  tagService: TagService;
  statsService: StatsService;
  aiMemoryService: AiMemoryService;
  backgroundAiMemoryService?: AiMemoryService;
  /** AI-only writer graph whose acceptance is guarded by foreground reservations. */
  foregroundServices?: AiChatForegroundServices;
  chatSessionService: ChatSessionService;
  chatManager: ChatManager;
  aiProviderRegistry: LLMProviderRegistry;
  toolRegistry: ToolRegistry;
  postCommit?: () => Promise<void>;
  requestRetentionLimit?: number;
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
  session: ChatSession | null;
  reservation: AiWorkReservation;
  reservationCompleted: boolean;
  start: Promise<ChatSession | null>;
  startSettled: boolean;
  startError?: unknown;
  persisted: boolean;
  runCompleted: boolean;
  execution?: Promise<void>;
  executionSettled: boolean;
  executionError?: unknown;
  events: StreamEvent[];
  publishedEventCount: number;
  updateWaiters: Set<() => void>;
}

function isPostCommitDurabilityError(error: unknown): boolean {
  return (
    error instanceof PostCommitDurabilityError ||
    (typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: unknown }).code === POST_COMMIT_DURABILITY_ERROR_CODE)
  );
}

/** Shared provider/session factory and complete chat start/switch use cases. */
export class AiChatApplicationService {
  private readonly toolContext: ToolContext;
  private readonly backgroundToolContext: ToolContext;
  private readonly requests = new Map<string, ChatRequestRecord>();
  private readonly requestQueue = new WeakMap<ChatSession, string[]>();
  private readonly requestRetentionLimit: number;
  private flushTail: Promise<void> = Promise.resolve();

  constructor(private readonly services: AiChatApplicationDependencies) {
    const foreground = services.foregroundServices ?? services;
    this.toolContext = {
      taskService: foreground.taskService,
      projectService: foreground.projectService,
      tagService: foreground.tagService,
      statsService: foreground.statsService,
      storage: foreground.storage,
      aiMemoryService: foreground.aiMemoryService,
    };
    this.backgroundToolContext = {
      ...this.toolContext,
      aiMemoryService: services.backgroundAiMemoryService ?? foreground.aiMemoryService,
    };
    const retentionLimit = services.requestRetentionLimit ?? DEFAULT_CHAT_REQUEST_RETENTION_LIMIT;
    if (!Number.isSafeInteger(retentionLimit) || retentionLimit < 1) {
      throw new RangeError("AI chat request retention limit must be a positive safe integer");
    }
    this.requestRetentionLimit = retentionLimit;
  }

  startMessage(message: string, options: StartChatOptions = {}): Promise<ChatSession | null> {
    const fingerprint = aiPayloadFingerprint({
      message,
      voiceCall: options.voiceCall ?? false,
      focusedTaskId: options.focusedTaskId ?? null,
    });
    // Legacy/internal callers get deterministic retry behavior while UI and
    // transports supply a unique identity for distinct identical messages.
    const identity = aiRequestIdentity(`legacy:${fingerprint}`, options);
    const retained = this.requests.get(identity);
    if (retained) {
      try {
        this.assertMatchingRequest(retained, fingerprint);
      } catch (error) {
        return Promise.reject(error);
      }
      this.touchRequest(retained);
      if (retained.session) this.enqueueRun(retained.session, identity);
      if (!retained.startSettled) return retained.start;
      if (
        retained.session &&
        !retained.persisted &&
        (!retained.execution || retained.executionSettled)
      ) {
        return this.retryChatPersistence(retained);
      }
      if (retained.startError) return Promise.reject(retained.startError);
      return Promise.resolve(retained.session);
    }

    if (!this.reserveRequestSlot()) {
      return Promise.reject(
        new ConflictError("AI chat retry cache is busy; retry after active requests complete"),
      );
    }

    // Claim the fingerprint before lifecycle reservation/provider/context/tool
    // or persistence work starts. Changed-payload duplicates now fail locally.
    let reservation: AiWorkReservation;
    try {
      reservation = this.services.chatSessionService.reserveForeground(identity);
    } catch (error) {
      return Promise.reject(error);
    }

    const record: ChatRequestRecord = {
      identity,
      fingerprint,
      session: null,
      reservation,
      reservationCompleted: false,
      start: Promise.resolve(null),
      startSettled: false,
      persisted: false,
      runCompleted: false,
      executionSettled: false,
      events: [],
      publishedEventCount: 0,
      updateWaiters: new Set<() => void>(),
    };
    this.requests.set(identity, record);

    const start = Promise.resolve().then(() => this.startMessageOnce(record, message, options));
    record.start = start;
    void start
      .then(
        () => {
          record.startSettled = true;
          record.startError = undefined;
        },
        (error: unknown) => {
          record.startSettled = true;
          record.startError = error;
          if (!record.session) {
            record.persisted = true;
            this.completeReservation(record);
          }
        },
      )
      .finally(() => this.trimRequests());
    return start;
  }

  private async startMessageOnce(
    record: ChatRequestRecord,
    message: string,
    options: StartChatOptions,
  ): Promise<ChatSession | null> {
    const runtime = await this.resolveProviderRuntime();
    if (!runtime) {
      record.persisted = true;
      this.completeReservation(record);
      return null;
    }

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
        queries: this.toolContext.storage,
        contextBlock,
        backgroundServices: this.backgroundToolContext,
        toolRegistry: this.services.toolRegistry,
        model: runtime.model,
        providerName: runtime.providerName,
      },
    );
    session.setPersistenceStorage(this.toolContext.storage);
    this.services.chatSessionService.registerWriter(session);
    record.reservation.bindScope(session.sessionId);
    record.session = session;
    this.enqueueRun(session, record.identity);
    session.addUserMessage(message);
    record.persisted = false;
    await this.flushChatWrites();
    return session;
  }

  async *run(session: ChatSession, requestId?: string): AsyncIterable<StreamEvent> {
    const record = this.resolveRunRecord(session, requestId);
    if (!record) throw new ValidationError("Unknown AI chat request identity");
    if (!record.execution) this.startExecution(record);

    let cursor = 0;
    while (true) {
      while (cursor < record.publishedEventCount) {
        yield record.events[cursor++];
      }
      if (record.executionSettled) break;
      await this.waitForRequestUpdate(record);
    }

    while (cursor < record.publishedEventCount) {
      yield record.events[cursor++];
    }
    this.touchRequest(record);
    this.trimRequests();
    if (record.executionError) throw record.executionError;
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
    const snapshot = this.services.chatSessionService.beginSwitch(
      this.services.chatManager,
      sessionId,
    );
    const runtime = await this.resolveProviderRuntime();
    if (!runtime || snapshot.rows.length === 0) return [];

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
    session.restoreMessages(deserializeChatMessages(snapshot.rows));
    this.services.chatSessionService.registerWriter(session, snapshot.lease);
    return this.services.chatSessionService.activate(
      this.services.chatManager,
      session,
      snapshot.lease,
    );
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

  private startExecution(record: ChatRequestRecord): void {
    const execution = Promise.resolve().then(async () => {
      let terminal = false;
      try {
        for await (const event of record.session!.run()) {
          record.events.push(event);
          if (event.type === "done" || event.type === "error") {
            terminal = true;
            record.runCompleted = true;
            // Writes can occur after another request's whole-image flush, so
            // every terminal boundary marks this request dirty again.
            record.persisted = false;
            await this.flushChatWrites();
          }
          record.publishedEventCount = record.events.length;
          this.notifyRequestUpdate(record);
        }
        if (!terminal) {
          record.runCompleted = true;
          record.persisted = false;
          await this.flushChatWrites();
        }
      } catch (error) {
        record.runCompleted = true;
        record.executionError = error;
      } finally {
        record.executionSettled = true;
        this.completeReservation(record);
        this.notifyRequestUpdate(record);
        this.trimRequests();
      }
    });
    record.execution = execution;
    // Execution errors are retained on the record and observed by every stream
    // consumer; never leave a detached rejection behind.
    void execution.catch(() => undefined);
  }

  private async retryChatPersistence(record: ChatRequestRecord): Promise<ChatSession | null> {
    await this.flushChatWrites();
    record.startError = undefined;
    if (isPostCommitDurabilityError(record.executionError)) record.executionError = undefined;
    if (record.runCompleted) {
      record.publishedEventCount = record.events.length;
      this.notifyRequestUpdate(record);
    }
    return record.session;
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

  private enqueueRun(session: ChatSession, identity: string): void {
    const queue = this.requestQueue.get(session) ?? [];
    queue.push(identity);
    this.requestQueue.set(session, queue);
  }

  private waitForRequestUpdate(record: ChatRequestRecord): Promise<void> {
    if (record.executionSettled) return Promise.resolve();
    return new Promise<void>((resolve) => record.updateWaiters.add(resolve));
  }

  private notifyRequestUpdate(record: ChatRequestRecord): void {
    const waiters = [...record.updateWaiters];
    record.updateWaiters.clear();
    for (const resolve of waiters) resolve();
  }

  private completeReservation(record: ChatRequestRecord): void {
    if (record.reservationCompleted) return;
    record.reservationCompleted = true;
    record.reservation.complete();
  }

  private assertMatchingRequest(record: ChatRequestRecord, fingerprint: string): void {
    if (record.fingerprint !== fingerprint) {
      throw new ConflictError("AI request identity was reused with a different payload");
    }
  }

  private touchRequest(record: ChatRequestRecord): void {
    if (this.requests.get(record.identity) !== record) return;
    this.requests.delete(record.identity);
    this.requests.set(record.identity, record);
  }

  private reserveRequestSlot(): boolean {
    if (this.requests.size < this.requestRetentionLimit) return true;
    return this.evictOldestSettledRequest();
  }

  private evictOldestSettledRequest(): boolean {
    for (const [identity, record] of this.requests) {
      const settled =
        record.startSettled &&
        record.reservationCompleted &&
        record.persisted &&
        (!record.session || record.executionSettled);
      if (!settled) continue;
      this.requests.delete(identity);
      return true;
    }
    return false;
  }

  private trimRequests(): void {
    while (this.requests.size > this.requestRetentionLimit && this.evictOldestSettledRequest()) {
      // Keep evicting deterministic oldest completed records.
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
      for (const record of this.requests.values()) {
        if (!record.session) continue;
        record.persisted = true;
        if (isPostCommitDurabilityError(record.startError)) record.startError = undefined;
        if (record.runCompleted && isPostCommitDurabilityError(record.executionError)) {
          record.executionError = undefined;
          record.publishedEventCount = record.events.length;
          this.notifyRequestUpdate(record);
        }
      }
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
