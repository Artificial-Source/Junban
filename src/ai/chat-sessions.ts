import { z } from "zod";
import type { ChatManager, ChatSession } from "./chat.js";
import type { ChatMessage } from "./types.js";
import type { EventBus } from "../core/event-bus.js";
import { getPersistencePublicationState, ValidationError } from "../core/errors.js";
import type { ChatMessageRow, ChatSessionInfo, IStorage } from "../storage/interface.js";
import { createLogger } from "../utils/logger.js";
import { getSafeIdSegmentDescription, isSafeIdSegment } from "../utils/safe-id.js";
import { AiBackgroundWorkTracker } from "./background-work.js";
import {
  aiMutationKey,
  DurableMutationCoordinator,
  type AiMutationOptions,
  type DurableMutationOptions,
} from "./durable-mutations.js";

const logger = createLogger("chat-session-service");

export const AiSessionTitleInput = z.object({ title: z.string().min(1).max(200) });

export interface ChatSessionMutationOutcome {
  sessionId: string;
  changed: boolean;
}

type ManagedChatManager = Pick<ChatManager, "getSession" | "clearSession">;

/** Application service for persisted chat-session metadata and active-session invalidation. */
export class ChatSessionService {
  private readonly mutations: DurableMutationCoordinator;
  private readonly writers = new Map<string, Set<ChatSession>>();

  constructor(
    private readonly storage: Pick<
      IStorage,
      | "getAppSetting"
      | "listChatSessions"
      | "listChatMessages"
      | "insertChatMessage"
      | "renameChatSession"
      | "deleteChatSession"
      | "setAppSetting"
      | "deleteAppSetting"
      | "runInTransaction"
    >,
    private readonly eventBus?: EventBus,
    options: DurableMutationOptions = {},
    private readonly backgroundWork = new AiBackgroundWorkTracker(),
  ) {
    this.mutations = new DurableMutationCoordinator(options);
  }

  list(): ChatSessionInfo[] {
    return this.storage.listChatSessions();
  }

  async rename(
    sessionId: string,
    input: unknown,
    options: AiMutationOptions = {},
  ): Promise<ChatSessionMutationOutcome> {
    this.assertId(sessionId);
    const parsed = AiSessionTitleInput.safeParse(input);
    if (!parsed.success) {
      throw new ValidationError("Validation failed", parsed.error.flatten());
    }

    return this.mutations.run(
      aiMutationKey("rename", `${sessionId}:${parsed.data.title}`, options),
      () => {
        const outcome = this.storage.runInTransaction(() => {
          const exists = this.storage
            .listChatSessions()
            .some((candidate) => candidate.sessionId === sessionId);
          if (!exists) return { sessionId, changed: false };
          this.storage.renameChatSession(sessionId, parsed.data.title);
          return { sessionId, changed: true };
        });
        return { outcome, changed: outcome.changed };
      },
      () => this.eventBus?.emit("ai-session:change", { operation: "rename", sessionId }),
    );
  }

  delete(
    sessionId: string,
    manager?: ManagedChatManager,
    options: AiMutationOptions = {},
  ): Promise<ChatSessionMutationOutcome> {
    this.assertId(sessionId);
    return this.deletePersistedSession(sessionId, "delete", manager, options);
  }

  async clearCurrent(
    manager: ManagedChatManager,
    options: AiMutationOptions = {},
  ): Promise<ChatSessionMutationOutcome> {
    const current = manager.getSession();
    if (!current) {
      manager.clearSession();
      return { sessionId: "", changed: false };
    }
    return this.deletePersistedSession(current.sessionId, "clear", manager, options);
  }

  startNew(manager: Pick<ChatManager, "getSession" | "setSession">): { sessionId: "" } {
    this.scheduleMemoryExtraction(manager.getSession());
    manager.setSession(null);
    this.eventBus?.emit("ai-session:change", { operation: "new", sessionId: null });
    return { sessionId: "" };
  }

  beginSwitch(manager: Pick<ChatManager, "getSession">, sessionId: string): ChatMessageRow[] {
    this.assertId(sessionId);
    this.scheduleMemoryExtraction(manager.getSession());
    return this.storage.listChatMessages(sessionId);
  }

  activate(manager: Pick<ChatManager, "setSession">, session: ChatSession): ChatMessage[] {
    manager.setSession(session);
    this.eventBus?.emit("ai-session:change", {
      operation: "activate",
      sessionId: session.sessionId,
    });
    return session.getMessages();
  }

  /** Register every session object that can still write for deletion retirement. */
  registerWriter(session: ChatSession): () => void {
    const scoped = this.writers.get(session.sessionId) ?? new Set<ChatSession>();
    scoped.add(session);
    this.writers.set(session.sessionId, scoped);
    return () => {
      scoped.delete(session);
      if (scoped.size === 0) this.writers.delete(session.sessionId);
    };
  }

  /** Track foreground streaming work through its final durability boundary. */
  trackForeground(sessionId: string, operation: () => Promise<void>): Promise<void> {
    return this.backgroundWork.track(sessionId, operation);
  }

  retryPending(): Promise<void> {
    return this.mutations.retryPending();
  }

  private deletePersistedSession(
    sessionId: string,
    operation: "delete" | "clear",
    manager: ManagedChatManager | undefined,
    options: AiMutationOptions,
  ): Promise<ChatSessionMutationOutcome> {
    const key = aiMutationKey(operation, sessionId, options);
    let finalizeRetirement = (): void => undefined;

    return this.mutations.run(
      key,
      async () => {
        const active = manager?.getSession();
        const deletingActive = active?.sessionId === sessionId;
        const scopedWriters = new Set(this.writers.get(sessionId) ?? []);
        if (deletingActive) scopedWriters.add(active);
        const releaseScope = this.backgroundWork.blockScope(sessionId);
        let finalized = false;
        let released = false;
        const release = (): void => {
          if (released) return;
          released = true;
          releaseScope();
        };
        const cancelRetirement = (): void => {
          for (const writer of scopedWriters) writer.cancelDeletion();
          release();
        };
        finalizeRetirement = (): void => {
          if (finalized) return;
          finalized = true;
          if (manager?.getSession()?.sessionId === sessionId) manager.clearSession();
          // Session objects remain retired even after dropping our strong refs.
          this.writers.delete(sessionId);
        };

        try {
          await Promise.all([...scopedWriters].map((writer) => writer.prepareForDeletion()));
          // Includes extraction and every foreground stream through terminal flush.
          await this.backgroundWork.drain(sessionId);

          const rows = this.storage.listChatMessages(sessionId).map((row) => ({ ...row }));
          const titleKey = `chat_session_title:${sessionId}`;
          const title = this.storage.getAppSetting(titleKey)?.value;
          const outcome = this.storage.runInTransaction(() => {
            const messagesDeleted = this.storage.deleteChatSession(sessionId).changes;
            const titleDeleted = this.storage.deleteAppSetting(titleKey).changes;
            return {
              sessionId,
              changed: messagesDeleted + titleDeleted > 0 || scopedWriters.size > 0,
              storageChanged: messagesDeleted + titleDeleted > 0,
            };
          });

          if (!outcome.changed) release();
          return {
            outcome: { sessionId, changed: outcome.changed },
            changed: outcome.changed,
            onPersistenceFailure: (error: unknown) => {
              if (getPersistencePublicationState(error) !== "pre-publication") {
                // Published or ambiguous deletion must never reactivate a writer.
                finalizeRetirement();
                return;
              }
              this.storage.runInTransaction(() => {
                for (const row of rows) this.storage.insertChatMessage(row);
                if (title !== undefined) this.storage.setAppSetting(titleKey, title);
              });
              cancelRetirement();
              return "discard";
            },
          };
        } catch (error) {
          cancelRetirement();
          throw error;
        }
      },
      (outcome) => {
        finalizeRetirement();
        if (outcome.changed) {
          this.eventBus?.emit("ai-session:change", { operation, sessionId });
        }
      },
    );
  }

  private scheduleMemoryExtraction(session: ChatSession | null): void {
    if (!session) return;
    const work = this.backgroundWork.track(session.sessionId, () => session.extractMemories());
    void work.catch((err: unknown) => {
      logger.warn("Memory extraction failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  private assertId(sessionId: string): void {
    if (!isSafeIdSegment(sessionId)) {
      throw new ValidationError(getSafeIdSegmentDescription("chat session ID"));
    }
  }
}
