import { z } from "zod";
import type { ChatManager, ChatSession } from "./chat.js";
import type { ChatMessage } from "./types.js";
import type { EventBus } from "../core/event-bus.js";
import { ConflictError, getPersistencePublicationState, ValidationError } from "../core/errors.js";
import type { ChatMessageRow, ChatSessionInfo, IStorage } from "../storage/interface.js";
import { createLogger } from "../utils/logger.js";
import { getSafeIdSegmentDescription, isSafeIdSegment } from "../utils/safe-id.js";
import { AiBackgroundWorkTracker, type AiWorkReservation } from "./background-work.js";
import {
  aiMutationKey,
  aiPayloadFingerprint,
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

export interface ChatSessionActivationLease {
  readonly sessionId: string;
  readonly generation: number;
}

export interface ChatSessionSwitchSnapshot {
  readonly lease: ChatSessionActivationLease;
  readonly rows: ChatMessageRow[];
  readonly source: {
    readonly session: ChatSession;
    readonly generation: number;
  } | null;
}

/** Application service for persisted chat-session metadata and active-session invalidation. */
export class ChatSessionService {
  private readonly mutations: DurableMutationCoordinator;
  private readonly writers = new Map<string, Set<ChatSession>>();
  private readonly generations = new Map<string, number>();
  private readonly tombstones = new Set<string>();
  private readonly deletionClaims = new Map<string, number>();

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

    const fingerprint = aiPayloadFingerprint({ sessionId, title: parsed.data.title });
    return this.mutations.run(
      aiMutationKey("rename", fingerprint, options),
      fingerprint,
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
      const fingerprint = aiPayloadFingerprint({ operation: "clear", sessionId: null });
      return this.mutations.run(
        aiMutationKey("clear", "none", options),
        fingerprint,
        () => {
          manager.clearSession();
          return {
            outcome: { sessionId: "", changed: false },
            changed: false,
          };
        },
        () => undefined,
      );
    }
    return this.deletePersistedSession(current.sessionId, "clear", manager, options);
  }

  startNew(manager: Pick<ChatManager, "getSession" | "setSession">): { sessionId: "" } {
    this.scheduleMemoryExtraction(manager.getSession());
    manager.setSession(null);
    this.eventBus?.emit("ai-session:change", { operation: "new", sessionId: null });
    return { sessionId: "" };
  }

  beginSwitch(
    manager: Pick<ChatManager, "getSession">,
    sessionId: string,
  ): ChatSessionSwitchSnapshot {
    this.assertId(sessionId);
    const active = manager.getSession();
    if (this.tombstones.has(sessionId)) {
      throw new ConflictError(`Chat session "${sessionId}" was deleted during activation`);
    }
    const lease = {
      sessionId,
      generation: this.generations.get(sessionId) ?? 0,
    };
    return {
      lease,
      rows: this.storage.listChatMessages(sessionId),
      source:
        active && !this.tombstones.has(active.sessionId)
          ? {
              session: active,
              generation: this.generations.get(active.sessionId) ?? 0,
            }
          : null,
    };
  }

  activate(
    manager: Pick<ChatManager, "setSession">,
    session: ChatSession,
    snapshot: ChatSessionSwitchSnapshot,
  ): ChatMessage[] {
    this.assertActivationLease(snapshot.lease);
    manager.setSession(session);
    this.eventBus?.emit("ai-session:change", {
      operation: "activate",
      sessionId: session.sessionId,
    });
    this.scheduleLeasedMemoryExtraction(snapshot.source);
    return session.getMessages();
  }

  /** Register every session object that can still write for deletion retirement. */
  registerWriter(session: ChatSession, lease?: ChatSessionActivationLease): () => void {
    if (lease) this.assertActivationLease(lease);
    else if (this.tombstones.has(session.sessionId)) {
      throw new ConflictError(`Chat session "${session.sessionId}" was deleted`);
    }
    const scoped = this.writers.get(session.sessionId) ?? new Set<ChatSession>();
    scoped.add(session);
    this.writers.set(session.sessionId, scoped);
    return () => {
      scoped.delete(session);
      if (scoped.size === 0) this.writers.delete(session.sessionId);
    };
  }

  /** Reserve foreground work before provider/context work and runtime quiescence can race. */
  reserveForeground(requestIdentity: string): AiWorkReservation {
    return this.backgroundWork.reserve(`__foreground:${requestIdentity}`);
  }

  /** Track detached/background work through its final durability boundary. */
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
    const fingerprint = aiPayloadFingerprint({ operation, sessionId });
    let deletionGeneration = 0;
    let deletionClaimReleased = false;
    const finishDeletionClaim = (restore: boolean): void => {
      if (deletionClaimReleased) return;
      deletionClaimReleased = true;
      this.finishDeletion(sessionId, deletionGeneration, restore);
    };
    let finalizeRetirement = (): void => undefined;

    return this.mutations.run(
      key,
      fingerprint,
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
          finishDeletionClaim(true);
          release();
        };
        finalizeRetirement = (): void => {
          if (finalized) return;
          finalized = true;
          if (manager?.getSession()?.sessionId === sessionId) manager.clearSession();
          // Session objects remain retired even after dropping our strong refs.
          this.writers.delete(sessionId);
          finishDeletionClaim(false);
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

          if (!outcome.changed) {
            finishDeletionClaim(false);
            release();
          }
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
      () => {
        // The coordinator has synchronously claimed and fingerprinted this new
        // identity. Only now may the tombstone invalidate pending switch leases.
        deletionGeneration = this.beginDeletion(sessionId);
      },
    );
  }

  private beginDeletion(sessionId: string): number {
    this.deletionClaims.set(sessionId, (this.deletionClaims.get(sessionId) ?? 0) + 1);
    if (this.tombstones.has(sessionId)) return this.generations.get(sessionId) ?? 0;
    const generation = (this.generations.get(sessionId) ?? 0) + 1;
    this.generations.set(sessionId, generation);
    this.tombstones.add(sessionId);
    return generation;
  }

  private finishDeletion(sessionId: string, generation: number, restore: boolean): void {
    const remaining = Math.max(0, (this.deletionClaims.get(sessionId) ?? 1) - 1);
    if (remaining === 0) this.deletionClaims.delete(sessionId);
    else this.deletionClaims.set(sessionId, remaining);
    if (restore && remaining === 0 && this.generations.get(sessionId) === generation) {
      this.tombstones.delete(sessionId);
    }
  }

  private assertActivationLease(lease: ChatSessionActivationLease): void {
    if (
      lease.generation !== (this.generations.get(lease.sessionId) ?? 0) ||
      this.tombstones.has(lease.sessionId)
    ) {
      throw new ConflictError(`Chat session "${lease.sessionId}" was deleted during activation`);
    }
  }

  private scheduleLeasedMemoryExtraction(source: ChatSessionSwitchSnapshot["source"]): void {
    if (
      !source ||
      source.generation !== (this.generations.get(source.session.sessionId) ?? 0) ||
      this.tombstones.has(source.session.sessionId)
    ) {
      return;
    }
    this.scheduleMemoryExtraction(source.session);
  }

  private scheduleMemoryExtraction(session: ChatSession | null): void {
    if (!session) return;
    try {
      const work = this.backgroundWork.track(session.sessionId, () => session.extractMemories());
      void work.catch((err: unknown) => {
        logger.warn("Memory extraction failed", {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    } catch (err) {
      logger.warn("Memory extraction did not start", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private assertId(sessionId: string): void {
    if (!isSafeIdSegment(sessionId)) {
      throw new ValidationError(getSafeIdSegmentDescription("chat session ID"));
    }
  }
}
