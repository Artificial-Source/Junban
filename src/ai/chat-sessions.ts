import { z } from "zod";
import type { ChatManager, ChatSession } from "./chat.js";
import type { ChatMessage } from "./types.js";
import type { EventBus } from "../core/event-bus.js";
import { ValidationError } from "../core/errors.js";
import type { ChatMessageRow, ChatSessionInfo, IStorage } from "../storage/interface.js";
import { createLogger } from "../utils/logger.js";
import { getSafeIdSegmentDescription, isSafeIdSegment } from "../utils/safe-id.js";

const logger = createLogger("chat-session-service");

export const AiSessionTitleInput = z.object({ title: z.string().min(1).max(200) });

export interface ChatSessionMutationOutcome {
  sessionId: string;
  changed: boolean;
}

/** Application service for persisted chat-session metadata and active-session invalidation. */
export class ChatSessionService {
  constructor(
    private readonly storage: Pick<
      IStorage,
      | "listChatSessions"
      | "listChatMessages"
      | "renameChatSession"
      | "deleteChatSession"
      | "deleteAppSetting"
      | "runInTransaction"
    >,
    private readonly eventBus?: EventBus,
  ) {}

  list(): ChatSessionInfo[] {
    return this.storage.listChatSessions();
  }

  rename(sessionId: string, input: unknown): ChatSessionMutationOutcome {
    this.assertId(sessionId);
    const parsed = AiSessionTitleInput.safeParse(input);
    if (!parsed.success) throw new ValidationError("Validation failed");

    const outcome = this.storage.runInTransaction(() => {
      const exists = this.storage
        .listChatSessions()
        .some((candidate) => candidate.sessionId === sessionId);
      if (!exists) return { sessionId, changed: false };
      this.storage.renameChatSession(sessionId, parsed.data.title);
      return { sessionId, changed: true };
    });
    if (outcome.changed) {
      this.eventBus?.emit("ai-session:change", { operation: "rename", sessionId });
    }
    return outcome;
  }

  delete(sessionId: string): ChatSessionMutationOutcome {
    this.assertId(sessionId);
    const outcome = this.storage.runInTransaction(() => {
      const messagesDeleted = this.storage.deleteChatSession(sessionId).changes;
      const titleDeleted = this.storage.deleteAppSetting(`chat_session_title:${sessionId}`).changes;
      return { sessionId, changed: messagesDeleted + titleDeleted > 0 };
    });
    if (outcome.changed) {
      this.eventBus?.emit("ai-session:change", { operation: "delete", sessionId });
    }
    return outcome;
  }

  clearCurrent(
    manager: Pick<ChatManager, "getSession" | "clearSession">,
  ): ChatSessionMutationOutcome {
    const current = manager.getSession();
    if (!current) {
      manager.clearSession();
      return { sessionId: "", changed: false };
    }

    const sessionId = current.sessionId;
    const outcome = this.storage.runInTransaction(() => ({
      sessionId,
      changed: this.storage.deleteChatSession(sessionId).changes > 0,
    }));
    // In-memory invalidation follows the commit; failed persistence keeps the active session usable.
    manager.clearSession();
    this.eventBus?.emit("ai-session:change", { operation: "clear", sessionId });
    return outcome;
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

  private scheduleMemoryExtraction(session: ChatSession | null): void {
    if (!session) return;
    void session.extractMemories().catch((err: unknown) => {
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
