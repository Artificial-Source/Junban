import { z } from "zod";
import type { EventBus } from "../core/event-bus.js";
import { ValidationError } from "../core/errors.js";
import type { AiMemoryRow, IStorage } from "../storage/interface.js";
import { generateId } from "../utils/ids.js";
import { getSafeIdSegmentDescription, isSafeIdSegment } from "../utils/safe-id.js";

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
  constructor(
    private readonly storage: Pick<
      IStorage,
      "listAiMemories" | "insertAiMemory" | "updateAiMemory" | "deleteAiMemory" | "runInTransaction"
    >,
    private readonly eventBus?: EventBus,
  ) {}

  list(): AiMemoryRow[] {
    return this.storage.listAiMemories();
  }

  create(input: unknown): AiMemoryRow {
    const parsed = AiMemoryCreateInput.safeParse(input);
    if (!parsed.success) throw new ValidationError("Validation failed");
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
    this.eventBus?.emit("ai-memory:change", { operation: "create", memoryId: created.id });
    return created;
  }

  update(id: string, input: unknown): AiMemoryMutationOutcome {
    this.assertId(id);
    const parsed = AiMemoryUpdateInput.safeParse(input);
    if (!parsed.success) throw new ValidationError("Validation failed");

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
    if (outcome.changed) {
      this.eventBus?.emit("ai-memory:change", { operation: "update", memoryId: id });
    }
    return outcome;
  }

  delete(id: string): AiMemoryMutationOutcome {
    this.assertId(id);
    const outcome = this.storage.runInTransaction(() => {
      const memory = this.storage.listAiMemories().find((candidate) => candidate.id === id) ?? null;
      if (!memory) return { memoryId: id, changed: false, memory: null };
      const changed = this.storage.deleteAiMemory(id).changes > 0;
      return { memoryId: id, changed, memory: changed ? memory : null };
    });
    if (outcome.changed) {
      this.eventBus?.emit("ai-memory:change", { operation: "delete", memoryId: id });
    }
    return outcome;
  }

  deleteAll(): { deleted: number } {
    const outcome = this.storage.runInTransaction(() => {
      const memories = this.storage.listAiMemories();
      let deleted = 0;
      for (const memory of memories) {
        deleted += this.storage.deleteAiMemory(memory.id).changes;
      }
      return { deleted };
    });
    if (outcome.deleted > 0) {
      this.eventBus?.emit("ai-memory:change", { operation: "delete-all", memoryId: null });
    }
    return outcome;
  }

  private assertId(id: string): void {
    if (!isSafeIdSegment(id)) {
      throw new ValidationError(getSafeIdSegmentDescription("AI memory ID"));
    }
  }
}
