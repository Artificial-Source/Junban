import {
  ApiError,
  createTag,
  createTask,
  generateOperationId,
  getCatalog,
  NetworkError,
  parseQuickEntry,
} from "../api/client";
import type { CatalogResponse, CreateTaskRequest, QuickEntryDto } from "../api/types";
import {
  prepareQuickEntry,
  QUICK_ENTRY_TAG_COLOR,
  tagFromReceipt,
} from "../hooks/prepareQuickEntry";
import {
  catalogNameKey,
  formatCatalogResolveError,
  resolveCatalogEntity,
  trimCatalogName,
} from "../lib/catalogResolve";

export type CaptureSubmission = {
  save: () => Promise<void>;
  mustRetry: (error: unknown) => boolean;
};

function isUnconfirmed(error: unknown): boolean {
  return (
    error instanceof NetworkError ||
    (error instanceof ApiError && (error.retryable || error.status >= 500))
  );
}

/** One logical submission, retained in the capture document until its receipt arrives. */
export function captureSubmission(input: string): CaptureSubmission {
  let parsed: QuickEntryDto | undefined;
  let catalog: CatalogResponse | undefined;
  let body: CreateTaskRequest | undefined;
  const taskOperation = generateOperationId();
  const tags = new Map<string, { operation: string; id?: string; conflict?: boolean }>();
  let taskUnconfirmed = false;
  let writesStarted = false;

  async function resolveTag(name: string): Promise<string> {
    const key = catalogNameKey(name);
    let tag = tags.get(key);
    if (!tag) {
      const existing = resolveCatalogEntity(catalog!.tags, name);
      if (existing.kind === "ambiguous") {
        throw new Error(formatCatalogResolveError("tag", name, existing));
      }
      if (existing.kind === "found") return existing.id;
      tag = { operation: generateOperationId() };
      tags.set(key, tag);
    }
    if (tag.id) return tag.id;
    if (!tag.conflict) {
      writesStarted = true;
      try {
        const result = await createTag(
          { name: trimCatalogName(name), color: QUICK_ENTRY_TAG_COLOR },
          tag.operation,
        );
        const receipt = tagFromReceipt(result);
        if (!receipt || result.event.operation_id !== tag.operation) {
          throw new NetworkError("The tag receipt could not be verified.");
        }
        return (tag.id = receipt.id);
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 409) throw error;
        tag.conflict = true;
      }
    }
    // An authoritative rejection may mean another client created the tag first.
    // A lost response never takes this path: replay the same ID to obtain its receipt.
    const existing = resolveCatalogEntity((await getCatalog()).tags, name);
    if (existing.kind !== "found")
      throw new Error(formatCatalogResolveError("tag", name, existing));
    return (tag.id = existing.id);
  }

  return {
    async save() {
      parsed ??= await parseQuickEntry({ input });
      catalog ??= await getCatalog();
      body ??= await prepareQuickEntry(parsed, catalog.projects, resolveTag);
      writesStarted = true;
      try {
        const receipt = await createTask(body, taskOperation);
        if (
          receipt?.event?.operation_id !== taskOperation ||
          receipt.event.snapshot?.resource_type !== "task" ||
          !receipt.event.snapshot.task.id
        ) {
          throw new NetworkError("The task receipt could not be verified.");
        }
      } catch (error) {
        taskUnconfirmed ||= isUnconfirmed(error);
        throw error;
      }
    },
    mustRetry(error: unknown) {
      return taskUnconfirmed || (writesStarted && isUnconfirmed(error));
    },
  };
}
