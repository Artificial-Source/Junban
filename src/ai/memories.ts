import { z } from "zod";
import type { EventBus } from "../core/event-bus.js";
import { ValidationError } from "../core/errors.js";
import type { AiMemoryRow, IStorage } from "../storage/interface.js";
import { generateId } from "../utils/ids.js";
import { getSafeIdSegmentDescription, isSafeIdSegment } from "../utils/safe-id.js";
import {
  aiMutationKey,
  aiPayloadFingerprint,
  DurableMutationCoordinator,
  type AiMutationOptions,
  type DurableMutationOptions,
} from "./durable-mutations.js";

export const AiMemoryCategory = z.enum([
  "preference",
  "habit",
  "context",
  "instruction",
  "pattern",
]);

export const AiMemoryCreateInput = z.object({
  content: z.string().min(1).max(10000),
  category: AiMemoryCategory.optional().default("context"),
});

export const AiMemoryUpdateInput = z.object({
  content: z.string().min(1).max(10000),
  category: AiMemoryCategory,
});

export type AiMemoryCreate = z.infer<typeof AiMemoryCreateInput>;
export type AiMemoryUpdate = z.infer<typeof AiMemoryUpdateInput>;

export interface AiMemoryMutationOutcome {
  memoryId: string;
  changed: boolean;
  memory: AiMemoryRow | null;
}

/** Application service owning AI-memory validation and durable mutation outcomes. */
export class AiMemoryService {
  private readonly mutations: DurableMutationCoordinator;

  constructor(
    private readonly storage: Pick<
      IStorage,
      "listAiMemories" | "insertAiMemory" | "updateAiMemory" | "deleteAiMemory" | "runInTransaction"
    >,
    private readonly eventBus?: EventBus,
    options: DurableMutationOptions = {},
  ) {
    this.mutations = new DurableMutationCoordinator(options);
  }

  list(): AiMemoryRow[] {
    return this.storage.listAiMemories();
  }

  async create(input: unknown, options: AiMutationOptions = {}): Promise<AiMemoryRow> {
    const parsed = AiMemoryCreateInput.safeParse(input);
    if (!parsed.success) {
      throw new ValidationError("Validation failed", parsed.error.flatten());
    }
    const fingerprint = aiPayloadFingerprint(parsed.data);
    const key = aiMutationKey("create", fingerprint, options);

    return this.mutations.run(
      key,
      fingerprint,
      () => {
        const now = new Date().toISOString();
        const memory: AiMemoryRow = {
          id: generateId(),
          content: parsed.data.content,
          category: parsed.data.category,
          createdAt: now,
          updatedAt: now,
        };
        const created = this.storage.runInTransaction(() => {
          this.storage.insertAiMemory(memory);
          return memory;
        });
        return { outcome: created, changed: true };
      },
      (created) =>
        this.eventBus?.emit("ai-memory:change", {
          operation: "create",
          memoryId: created.id,
        }),
    );
  }

  async update(
    id: string,
    input: unknown,
    options: AiMutationOptions = {},
  ): Promise<AiMemoryMutationOutcome> {
    this.assertId(id);
    const parsed = AiMemoryUpdateInput.safeParse(input);
    if (!parsed.success) {
      throw new ValidationError("Validation failed", parsed.error.flatten());
    }
    const fingerprint = aiPayloadFingerprint({ id, ...parsed.data });
    const key = aiMutationKey("update", fingerprint, options);

    return this.mutations.run(
      key,
      fingerprint,
      () => {
        const outcome = this.storage.runInTransaction(() => {
          const existing = this.storage.listAiMemories().find((memory) => memory.id === id);
          if (!existing) return { memoryId: id, changed: false, memory: null };
          this.storage.updateAiMemory(id, parsed.data.content, parsed.data.category);
          const memory = this.storage.listAiMemories().find((candidate) => candidate.id === id) ?? {
            ...existing,
            ...parsed.data,
            updatedAt: new Date().toISOString(),
          };
          return { memoryId: id, changed: true, memory };
        });
        return { outcome, changed: outcome.changed };
      },
      () => this.eventBus?.emit("ai-memory:change", { operation: "update", memoryId: id }),
    );
  }

  async delete(id: string, options: AiMutationOptions = {}): Promise<AiMemoryMutationOutcome> {
    this.assertId(id);
    return this.mutations.run(
      aiMutationKey("delete", id, options),
      aiPayloadFingerprint({ id }),
      () => {
        const outcome = this.storage.runInTransaction(() => {
          const memory =
            this.storage.listAiMemories().find((candidate) => candidate.id === id) ?? null;
          if (!memory) return { memoryId: id, changed: false, memory: null };
          const changed = this.storage.deleteAiMemory(id).changes > 0;
          return { memoryId: id, changed, memory: changed ? memory : null };
        });
        return { outcome, changed: outcome.changed };
      },
      () => this.eventBus?.emit("ai-memory:change", { operation: "delete", memoryId: id }),
    );
  }

  async deleteAll(options: AiMutationOptions = {}): Promise<{ deleted: number }> {
    return this.mutations.run(
      aiMutationKey("delete-all", "all", options),
      aiPayloadFingerprint({ all: true }),
      () => {
        const outcome = this.storage.runInTransaction(() => {
          const memories = this.storage.listAiMemories();
          let deleted = 0;
          for (const memory of memories) {
            deleted += this.storage.deleteAiMemory(memory.id).changes;
          }
          return { deleted };
        });
        return { outcome, changed: outcome.deleted > 0 };
      },
      () => this.eventBus?.emit("ai-memory:change", { operation: "delete-all", memoryId: null }),
    );
  }

  retryPending(): Promise<void> {
    return this.mutations.retryPending();
  }

  private assertId(id: string): void {
    if (!isSafeIdSegment(id)) {
      throw new ValidationError(getSafeIdSegmentDescription("AI memory ID"));
    }
  }
}
