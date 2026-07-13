import { z } from "zod";
import type { ChatManager, ChatSession } from "./chat.js";
import type { ChatMessage } from "./types.js";
import type { EventBus } from "../core/event-bus.js";
import { ValidationError } from "../core/errors.js";
import type { ChatMessageRow, ChatSessionInfo, IStorage } from "../storage/interface.js";
import { createLogger } from "../utils/logger.js";
import { getSafeIdSegmentDescription, isSafeIdSegment } from "../utils/safe-id.js";
import { AiBackgroundWorkTracker } from "./background-work.js";
import { DurableMutationCoordinator, type DurableMutationOptions } from "./durable-mutations.js";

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
  private readonly postCommit?: () => Promise<void>;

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
    this.postCommit = options.postCommit;
    this.mutations = new DurableMutationCoordinator(options);
  }

  list(): ChatSessionInfo[] {
    return this.storage.listChatSessions();
  }

  async rename(sessionId: string, input: unknown): Promise<ChatSessionMutationOutcome> {
    this.assertId(sessionId);
    const parsed = AiSessionTitleInput.safeParse(input);
    if (!parsed.success) throw new ValidationError("Validation failed");

    return this.mutations.run(
      `rename:${sessionId}:${parsed.data.title}`,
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

  delete(sessionId: string, manager?: ManagedChatManager): Promise<ChatSessionMutationOutcome> {
    this.assertId(sessionId);
    return this.deletePersistedSession(sessionId, "delete", manager);
  }

  async clearCurrent(manager: ManagedChatManager): Promise<ChatSessionMutationOutcome> {
    const current = manager.getSession();
    if (!current) {
      manager.clearSession();
      return { sessionId: "", changed: false };
    }
    return this.deletePersistedSession(current.sessionId, "clear", manager);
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

  retryPending(): Promise<void> {
    return this.mutations.retryPending();
  }

  private deletePersistedSession(
    sessionId: string,
    operation: "delete" | "clear",
    manager?: ManagedChatManager,
  ): Promise<ChatSessionMutationOutcome> {
    return this.mutations.exclusive(async () => {
      const active = manager?.getSession();
      const deletingActive = active?.sessionId === sessionId;
      const releaseScope = this.backgroundWork.blockScope(sessionId);
      let keepScopeBlocked = false;

      try {
        if (deletingActive) await active.prepareForDeletion();
        await this.backgroundWork.drain(sessionId);

        const rows = this.storage.listChatMessages(sessionId).map((row) => ({ ...row }));
        const titleKey = `chat_session_title:${sessionId}`;
        const title = this.storage.getAppSetting(titleKey)?.value;
        const outcome = this.storage.runInTransaction(() => {
          const messagesDeleted = this.storage.deleteChatSession(sessionId).changes;
          const titleDeleted = this.storage.deleteAppSetting(titleKey).changes;
          return {
            sessionId,
            changed: messagesDeleted + titleDeleted > 0 || deletingActive,
            storageChanged: messagesDeleted + titleDeleted > 0,
          };
        });

        try {
          if (outcome.storageChanged) await this.postCommit?.();
        } catch (error) {
          // A failed sql.js export means the durable image still contains the
          // session. Restore the in-memory image too, so a retained active
          // session cannot later recreate only a fragment of deleted context.
          this.storage.runInTransaction(() => {
            for (const row of rows) this.storage.insertChatMessage(row);
            if (title !== undefined) this.storage.setAppSetting(titleKey, title);
          });
          active?.cancelDeletion();
          throw error;
        }

        if (deletingActive && manager?.getSession()?.sessionId === sessionId) {
          manager.clearSession();
        }
        if (outcome.changed) {
          this.eventBus?.emit("ai-session:change", { operation, sessionId });
        }
        // Keep a successful deletion tombstoned for this runtime. Any stale
        // session reference is then unable to schedule extraction that would
        // recreate the deleted session after commit.
        keepScopeBlocked = true;
        return { sessionId, changed: outcome.changed };
      } catch (error) {
        if (deletingActive) active.cancelDeletion();
        throw error;
      } finally {
        if (!keepScopeBlocked) releaseScope();
      }
    });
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
