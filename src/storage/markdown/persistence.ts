import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import YAML from "yaml";
import { z } from "zod";
import { parseTaskFile } from "../markdown-utils.js";
import { StorageError } from "../../core/errors.js";
import { parseOperationIdentity } from "../../utils/ids.js";
import { isSafeIdSegment } from "../../utils/safe-id.js";
import {
  REMINDER_DELIVERY_CHANNEL_MAX_LENGTH,
  REMINDER_ERROR_MAX_LENGTH,
  REMINDER_OWNER_ID_MAX_LENGTH,
  hasReminderControlCharacters,
  normalizeReminderTimestamp,
  reminderOccurrenceId,
} from "../interface.js";
import {
  MARKDOWN_OPERATION_RECEIPT_AGGREGATE_MAX_BYTES,
  OPERATION_RECEIPT_MAX_PHYSICAL_TOTAL_BYTES,
  OPERATION_RECEIPT_MAX_RESULT_BYTES,
  OPERATION_RECEIPT_MAX_ROWS,
  OPERATION_RECEIPT_MAX_TOTAL_BYTES,
  OPERATION_RECEIPT_MAX_UNRESOLVED_AGE_MS,
  OPERATION_RECEIPT_MAX_UNRESOLVED_ROWS,
  operationReceiptCollectionStorageBytes,
  operationReceiptLogicalStorageBytes,
  operationReceiptStorageBytes,
} from "../operation-receipt-retention.js";
import {
  MARKDOWN_REMINDER_AGGREGATE_MAX_BYTES,
  MARKDOWN_REMINDER_AGGREGATE_MAX_ROWS,
  MARKDOWN_REMINDER_LEASE_MAX_BYTES,
} from "../reminder-retention.js";
import { assertSafeMarkdownId, legacyMetadataPath, safeMetadataPath } from "./path-safety.js";
import {
  deleteMarkdownFile,
  preflightMarkdownPath,
  preserveSharedMarkdownMetadata,
  reserveMarkdownFileReplacement,
  writeMarkdownFile,
} from "./private-persistence.js";
import type {
  TagRow,
  ProjectRow,
  ChatMessageRow,
  TemplateRow,
  SectionRow,
  TaskCommentRow,
  TaskActivityRow,
  DailyStatRow,
  TaskRelationRow,
  AiMemoryRow,
  ReminderDeliveryLeaseRow,
  ReminderOccurrenceRow,
  OperationReceiptRow,
  MarkdownFileCacheEntry,
  MarkdownIndexes,
  MarkdownRefreshMetrics,
} from "./types.js";

const NO_FOLLOW = fs.constants.O_NOFOLLOW ?? 0;

const CanonicalReminderTimestamp = z.string().refine((value) => {
  try {
    return normalizeReminderTimestamp(value) === value;
  } catch {
    return false;
  }
}, "Expected normalized UTC ISO milliseconds");

const BoundedOwnerId = z
  .string()
  .min(1)
  .max(REMINDER_OWNER_ID_MAX_LENGTH)
  .refine((value) => !hasReminderControlCharacters(value));

const ReminderOccurrenceDocument = z
  .object({
    id: z.string().min(1),
    taskId: z.string().min(1),
    scheduledAt: CanonicalReminderTimestamp,
    status: z.enum(["pending", "claimed", "delivered", "cancelled"]),
    claimOwner: BoundedOwnerId.nullable(),
    claimExpiresAt: CanonicalReminderTimestamp.nullable(),
    attempts: z.number().int().nonnegative(),
    nextAttemptAt: CanonicalReminderTimestamp,
    deliveredAt: CanonicalReminderTimestamp.nullable(),
    deliveredChannel: z
      .string()
      .min(1)
      .max(REMINDER_DELIVERY_CHANNEL_MAX_LENGTH)
      .refine((value) => !hasReminderControlCharacters(value))
      .nullable(),
    lastError: z
      .string()
      .max(REMINDER_ERROR_MAX_LENGTH)
      .refine((value) => !hasReminderControlCharacters(value))
      .nullable(),
    createdAt: CanonicalReminderTimestamp,
    updatedAt: CanonicalReminderTimestamp,
  })
  .strict()
  .superRefine((occurrence, context) => {
    if (occurrence.id !== reminderOccurrenceId(occurrence.taskId, occurrence.scheduledAt)) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "Occurrence ID is not canonical" });
    }
    const claimed = occurrence.status === "claimed";
    if (
      claimed !== (occurrence.claimOwner !== null && occurrence.claimExpiresAt !== null) ||
      (!claimed && (occurrence.claimOwner !== null || occurrence.claimExpiresAt !== null))
    ) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "Claim state is inconsistent" });
    }
    const delivered = occurrence.status === "delivered";
    if (
      delivered !== (occurrence.deliveredAt !== null && occurrence.deliveredChannel !== null) ||
      (!delivered && (occurrence.deliveredAt !== null || occurrence.deliveredChannel !== null))
    ) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "Delivery state is inconsistent" });
    }
  });

const ReminderLeaseDocument = z
  .object({
    scope: z.literal("global"),
    ownerId: BoundedOwnerId,
    expiresAt: CanonicalReminderTimestamp,
    createdAt: CanonicalReminderTimestamp,
    updatedAt: CanonicalReminderTimestamp,
  })
  .strict();

const LegacyRemindersAggregateDocument = z
  .object({
    version: z.literal(1),
    lease: ReminderLeaseDocument.nullable(),
    occurrences: z.array(ReminderOccurrenceDocument).max(MARKDOWN_REMINDER_AGGREGATE_MAX_ROWS),
  })
  .strict();

const RemindersAggregateDocument = z
  .object({
    version: z.literal(2),
    occurrences: z.array(ReminderOccurrenceDocument).max(MARKDOWN_REMINDER_AGGREGATE_MAX_ROWS),
  })
  .strict();

const LoadedRemindersAggregateDocument = z.union([
  LegacyRemindersAggregateDocument,
  RemindersAggregateDocument,
]);

const ReminderLeaseAggregateDocument = z
  .object({
    version: z.literal(1),
    lease: ReminderLeaseDocument,
  })
  .strict();

const OperationReceiptFields = {
  operation: z.string().min(1).max(100),
  identity: z.string().min(1).max(200),
  identityVersion: z.literal(1),
  issuedAt: z.number().int().nonnegative(),
  fingerprint: z.string().regex(/^[a-f\d]{64}$/),
  state: z.enum(["pending", "retryable", "persistence-pending", "committed"]),
  resultJson: z.string().nullable(),
  resultBytes: z.number().int().nonnegative().max(OPERATION_RECEIPT_MAX_RESULT_BYTES),
  createdAt: CanonicalReminderTimestamp,
  updatedAt: CanonicalReminderTimestamp,
} as const;

type OperationReceiptDocumentValue = z.infer<z.ZodObject<typeof OperationReceiptFields>> & {
  reservedResultBytes?: number;
};

function validateOperationReceiptCore(
  receipt: OperationReceiptDocumentValue,
  context: z.RefinementCtx,
): void {
  const parsedIdentity = parseOperationIdentity(receipt.identity);
  if (parsedIdentity?.issuedAt !== receipt.issuedAt) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Receipt identity is invalid" });
  }
  const hasExactResult = receipt.state === "committed" || receipt.state === "persistence-pending";
  if (hasExactResult !== (receipt.resultJson !== null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Receipt result state is invalid" });
  }
  if (!hasExactResult && receipt.resultBytes !== 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Pending receipt has result bytes" });
  }
  if (
    receipt.resultJson !== null &&
    new TextEncoder().encode(receipt.resultJson).byteLength !== receipt.resultBytes
  ) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Receipt byte count is invalid" });
  }
}

function validateLegacyReservedOperationReceipt(
  receipt: OperationReceiptDocumentValue,
  context: z.RefinementCtx,
): void {
  validateOperationReceiptCore(receipt, context);
  const expected =
    receipt.state === "pending" || receipt.state === "retryable"
      ? OPERATION_RECEIPT_MAX_RESULT_BYTES
      : 0;
  if (receipt.reservedResultBytes !== expected) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Receipt reservation is invalid" });
  }
}

function validateOperationReceipt(
  receipt: OperationReceiptDocumentValue,
  context: z.RefinementCtx,
): void {
  validateOperationReceiptCore(receipt, context);
  const expected = receipt.state === "pending" ? OPERATION_RECEIPT_MAX_RESULT_BYTES : 0;
  if (receipt.reservedResultBytes !== expected) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Receipt reservation is invalid" });
  }
}

const LegacyOperationReceiptDocument = z
  .object(OperationReceiptFields)
  .strict()
  .superRefine(validateOperationReceiptCore);
const ReservedOperationReceiptFields = {
  ...OperationReceiptFields,
  reservedResultBytes: z.number().int().nonnegative().max(OPERATION_RECEIPT_MAX_RESULT_BYTES),
};
const LegacyReservedOperationReceiptDocument = z
  .object(ReservedOperationReceiptFields)
  .strict()
  .superRefine(validateLegacyReservedOperationReceipt);
const OperationReceiptDocument = z
  .object(ReservedOperationReceiptFields)
  .strict()
  .superRefine(validateOperationReceipt);

const LegacyOperationReceiptsAggregateDocument = z
  .object({
    version: z.literal(1),
    prunedThroughIssuedAt: z.number().int().nonnegative(),
    updatedAt: CanonicalReminderTimestamp,
    receipts: z.array(LegacyOperationReceiptDocument).max(OPERATION_RECEIPT_MAX_ROWS),
  })
  .strict();
const LegacyReservedOperationReceiptsAggregateDocument = z
  .object({
    version: z.literal(2),
    prunedThroughIssuedAt: z.number().int().nonnegative(),
    updatedAt: CanonicalReminderTimestamp,
    receipts: z.array(LegacyReservedOperationReceiptDocument).max(OPERATION_RECEIPT_MAX_ROWS),
  })
  .strict();
const OperationReceiptsAggregateDocument = z
  .object({
    version: z.literal(3),
    prunedThroughIssuedAt: z.number().int().nonnegative(),
    updatedAt: CanonicalReminderTimestamp,
    receipts: z.array(OperationReceiptDocument).max(OPERATION_RECEIPT_MAX_ROWS),
  })
  .strict();
const LoadedOperationReceiptsAggregateDocument = z.union([
  LegacyOperationReceiptsAggregateDocument,
  LegacyReservedOperationReceiptsAggregateDocument,
  OperationReceiptsAggregateDocument,
]);

type RemindersAggregate = z.infer<typeof RemindersAggregateDocument>;
type ReminderLeaseAggregate = z.infer<typeof ReminderLeaseAggregateDocument>;

function sameFileGeneration(entry: MarkdownFileCacheEntry, stats: fs.Stats): boolean {
  return (
    entry.dev === stats.dev &&
    entry.ino === stats.ino &&
    entry.size === stats.size &&
    entry.mtimeMs === stats.mtimeMs &&
    entry.ctimeMs === stats.ctimeMs
  );
}

/**
 * Read and parse a recognized file only when its stable filesystem generation
 * changed. A changed timestamp with identical bytes advances the generation but
 * safely reuses the immutable parsed value.
 */
function loadCachedParsed<T>(
  idx: MarkdownIndexes,
  filePath: string,
  kind: string,
  parse: (content: string) => T,
  maximumBytes?: number,
): T {
  const resolvedPath = path.resolve(filePath);
  const stats = fs.lstatSync(resolvedPath);
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new StorageError(`recognized Markdown path is not a regular file: ${resolvedPath}`);
  }
  if (maximumBytes !== undefined && stats.size > maximumBytes) {
    throw new StorageError(
      `recognized Markdown file ${resolvedPath} exceeds ${maximumBytes} bytes`,
    );
  }

  const prior = idx.generationCache.previousFiles?.get(resolvedPath);
  if (prior?.kind === kind && sameFileGeneration(prior, stats)) {
    idx.generationCache.files.set(resolvedPath, {
      ...prior,
      generation: idx.generationCache.generation,
    });
    idx.generationCache.cacheHits += 1;
    return prior.parsed as T;
  }

  let content: string;
  let after: fs.Stats;
  if (maximumBytes === undefined) {
    content = fs.readFileSync(resolvedPath, "utf-8");
    after = fs.lstatSync(resolvedPath);
    if (
      after.isSymbolicLink() ||
      !after.isFile() ||
      after.dev !== stats.dev ||
      after.ino !== stats.ino ||
      after.size !== stats.size ||
      after.mtimeMs !== stats.mtimeMs ||
      after.ctimeMs !== stats.ctimeMs
    ) {
      throw new StorageError(`recognized Markdown file changed while reading: ${resolvedPath}`);
    }
  } else {
    let descriptor: number | undefined;
    let opened: fs.Stats;
    let descriptorAfter: fs.Stats;
    try {
      descriptor = fs.openSync(resolvedPath, fs.constants.O_RDONLY | NO_FOLLOW);
      opened = fs.fstatSync(descriptor);
      if (
        !opened.isFile() ||
        opened.dev !== stats.dev ||
        opened.ino !== stats.ino ||
        opened.size !== stats.size ||
        opened.mtimeMs !== stats.mtimeMs ||
        opened.ctimeMs !== stats.ctimeMs
      ) {
        throw new StorageError(`recognized Markdown file changed while opening: ${resolvedPath}`);
      }
      if (opened.size > maximumBytes) {
        throw new StorageError(
          `recognized Markdown file ${resolvedPath} exceeds ${maximumBytes} bytes`,
        );
      }
      content = fs.readFileSync(descriptor, "utf-8");
      descriptorAfter = fs.fstatSync(descriptor);
    } finally {
      if (descriptor !== undefined) fs.closeSync(descriptor);
    }
    after = fs.lstatSync(resolvedPath);
    if (
      after.isSymbolicLink() ||
      !after.isFile() ||
      descriptorAfter.dev !== opened.dev ||
      descriptorAfter.ino !== opened.ino ||
      descriptorAfter.size !== opened.size ||
      descriptorAfter.mtimeMs !== opened.mtimeMs ||
      descriptorAfter.ctimeMs !== opened.ctimeMs ||
      after.dev !== descriptorAfter.dev ||
      after.ino !== descriptorAfter.ino ||
      after.size !== descriptorAfter.size ||
      after.mtimeMs !== descriptorAfter.mtimeMs ||
      after.ctimeMs !== descriptorAfter.ctimeMs
    ) {
      throw new StorageError(`recognized Markdown file changed while reading: ${resolvedPath}`);
    }
    if (Buffer.byteLength(content, "utf8") > maximumBytes) {
      throw new StorageError(
        `recognized Markdown file ${resolvedPath} exceeds ${maximumBytes} bytes`,
      );
    }
  }

  const sha256 = createHash("sha256").update(content).digest("hex");
  idx.generationCache.hashedFiles += 1;
  let parsed: T;
  if (prior?.kind === kind && prior.sha256 === sha256) {
    parsed = prior.parsed as T;
    idx.generationCache.cacheHits += 1;
  } else {
    parsed = parse(content);
    idx.generationCache.parsedFiles += 1;
  }
  idx.generationCache.files.set(resolvedPath, {
    kind,
    dev: after.dev,
    ino: after.ino,
    size: after.size,
    mtimeMs: after.mtimeMs,
    ctimeMs: after.ctimeMs,
    sha256,
    parsed,
    generation: idx.generationCache.generation,
  });
  return parsed;
}

function metadataOwnerFromFilename(file: string): string | undefined {
  const stem = file.endsWith(".yaml") ? file.slice(0, -".yaml".length) : file;
  return isSafeIdSegment(stem) ? stem : undefined;
}

function metadataOwnerFromRows(
  rows: unknown[],
  field: "sessionId" | "taskId",
  description: string,
): string | undefined {
  const owners = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const value = (row as Record<string, unknown>)[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string" || !isSafeIdSegment(value)) {
      throw new StorageError(`${description} contains an invalid ${field}`);
    }
    owners.add(value);
  }
  if (owners.size > 1) {
    throw new StorageError(`${description} contains multiple occupied owners`);
  }
  return owners.values().next().value;
}

function assertRowsOwnedBy(
  rows: unknown[],
  field: "sessionId" | "taskId",
  owner: string,
  description: string,
): void {
  const rowOwner = metadataOwnerFromRows(rows, field, description);
  if (rowOwner && rowOwner !== owner) {
    throw new StorageError(
      `${description} ownership mismatch: persisted owner "${rowOwner}" does not match "${owner}"`,
    );
  }
}

function registerMetadataPath(
  idx: MarkdownIndexes,
  paths: Map<string, string>,
  owner: string,
  filePath: string,
  description: string,
): void {
  assertSafeMarkdownId(owner, `${description} owner`);
  const duplicate = paths.get(owner);
  if (duplicate) {
    throw new StorageError(
      `${description} owner "${owner}" already occupies ${duplicate}; refusing duplicate ${filePath}`,
    );
  }
  if (idx.caseInsensitivePaths) {
    const foldedName = path.basename(filePath).toLowerCase();
    for (const [occupiedOwner, occupiedPath] of paths) {
      if (path.basename(occupiedPath).toLowerCase() === foldedName) {
        throw new StorageError(
          `${description} paths ${occupiedPath} and ${filePath} are case-fold-equivalent but have occupied owners "${occupiedOwner}" and "${owner}"`,
        );
      }
    }
  }
  paths.set(owner, filePath);
}

function occupiedMetadataPath(
  idx: MarkdownIndexes,
  directory: string,
  destinationPath: string,
): string | undefined {
  let names: string[];
  try {
    names = fs.readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }

  const destinationName = path.basename(destinationPath);
  const matches = names.filter((name) =>
    idx.caseInsensitivePaths
      ? name.toLowerCase() === destinationName.toLowerCase()
      : name === destinationName,
  );
  if (matches.length > 1) {
    throw new StorageError(
      `Multiple case-fold-equivalent paths occupy metadata destination ${destinationPath}`,
    );
  }
  return matches[0] ? path.join(directory, matches[0]) : undefined;
}

function assertMetadataDestinationOwned(
  idx: MarkdownIndexes,
  paths: Map<string, string>,
  owner: string,
  destinationPath: string,
  description: string,
): void {
  const occupiedPath = occupiedMetadataPath(idx, path.dirname(destinationPath), destinationPath);
  if (!occupiedPath) return;

  const occupiedEntry = Array.from(paths.entries()).find(
    ([, ownedPath]) => path.resolve(ownedPath) === path.resolve(occupiedPath),
  );
  if (!occupiedEntry || occupiedEntry[0] !== owner) {
    throw new StorageError(
      `${description} path ownership mismatch: "${owner}" cannot overwrite ${
        occupiedEntry ? `owner "${occupiedEntry[0]}"` : "an unowned file"
      } at ${occupiedPath}`,
    );
  }
  if (path.resolve(occupiedPath) !== path.resolve(destinationPath)) {
    throw new StorageError(
      `${description} canonical path ${destinationPath} is occupied by case-fold-equivalent path ${occupiedPath}; refusing overwrite`,
    );
  }
}

function chatDocument(sessionId: string, messages: ChatMessageRow[]): string {
  return YAML.stringify({ sessionId, messages });
}

function taskMetaDocument(
  taskId: string,
  comments: TaskCommentRow[],
  activities: TaskActivityRow[],
): string {
  return YAML.stringify({ taskId, comments, activities });
}

function migrateLegacyMetadataFile(
  idx: MarkdownIndexes,
  paths: Map<string, string>,
  owner: string,
  sourcePath: string,
  directory: string,
  description: string,
  content: string,
): void {
  const canonicalPath = safeMetadataPath(directory, owner, ".yaml", `${description} ID`);
  if (path.resolve(sourcePath) === path.resolve(canonicalPath)) return;
  const legacyPath = legacyMetadataPath(directory, owner, ".yaml", `${description} ID`);
  if (path.resolve(sourcePath) !== path.resolve(legacyPath)) return;

  assertMetadataDestinationOwned(idx, paths, owner, canonicalPath, description);
  try {
    reserveMarkdownFileReplacement(idx, sourcePath, canonicalPath);
    preflightMarkdownPath(idx, sourcePath);
    writeMarkdownFile(idx, canonicalPath, content);
    preserveSharedMarkdownMetadata(idx, sourcePath, canonicalPath, true);
    deleteMarkdownFile(idx, sourcePath);
    paths.set(owner, canonicalPath);
  } catch (error) {
    throw new StorageError(
      `migrate legacy ${description} metadata for "${owner}"`,
      error instanceof Error ? error : undefined,
    );
  }
}

/** Migrate only exact legacy metadata derivations while the caller owns the vault lock/journal. */
export function migrateLegacyMetadataPaths(idx: MarkdownIndexes): void {
  const chatDirectory = path.join(idx.basePath, "_chat");
  for (const [sessionId, sourcePath] of [...idx.chatSessionPaths]) {
    migrateLegacyMetadataFile(
      idx,
      idx.chatSessionPaths,
      sessionId,
      sourcePath,
      chatDirectory,
      "chat session",
      chatDocument(sessionId, idx.chatMessages.get(sessionId) ?? []),
    );
  }

  const taskMetaDirectory = path.join(idx.basePath, "_task_meta");
  for (const [taskId, sourcePath] of [...idx.taskMetaPaths]) {
    migrateLegacyMetadataFile(
      idx,
      idx.taskMetaPaths,
      taskId,
      sourcePath,
      taskMetaDirectory,
      "task",
      taskMetaDocument(
        taskId,
        idx.taskCommentIndex.get(taskId) ?? [],
        idx.taskActivityIndex.get(taskId) ?? [],
      ),
    );
  }
}

export function finalizeMarkdownGenerationCache(idx: MarkdownIndexes): MarkdownRefreshMetrics {
  const previous = idx.generationCache.previousFiles;
  let deletedFiles = 0;
  if (previous) {
    for (const filePath of previous.keys()) {
      if (!idx.generationCache.files.has(filePath)) deletedFiles += 1;
    }
  }
  const metrics: MarkdownRefreshMetrics = {
    generation: idx.generationCache.generation,
    recognizedFiles: idx.generationCache.files.size,
    parsedFiles: idx.generationCache.parsedFiles,
    hashedFiles: idx.generationCache.hashedFiles,
    cacheHits: idx.generationCache.cacheHits,
    deletedFiles,
    durationMs: performance.now() - idx.generationCache.startedAt,
  };
  idx.generationCache.previousFiles = undefined;
  idx.generationCache.lastRefresh = metrics;
  return metrics;
}

// ── Persist helpers (write index state to disk) ──

export function persistTags(idx: MarkdownIndexes): void {
  const tags = Array.from(idx.tagIndex.values()).sort((a, b) => a.name.localeCompare(b.name));
  const filePath = path.join(idx.basePath, "_tags.yaml");
  try {
    if (tags.length === 0) {
      deleteMarkdownFile(idx, filePath);
      return;
    }
    writeMarkdownFile(idx, filePath, YAML.stringify(tags));
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

export function persistAppSettings(idx: MarkdownIndexes): void {
  const obj: Record<string, { value: string; updatedAt: string }> = {};
  for (const [key, row] of [...idx.appSettings.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    obj[key] = { value: row.value, updatedAt: row.updatedAt };
  }
  const filePath = path.join(idx.basePath, "_settings.yaml");
  try {
    if (idx.appSettings.size === 0) {
      deleteMarkdownFile(idx, filePath);
      return;
    }
    writeMarkdownFile(idx, filePath, YAML.stringify(obj));
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

export function persistPluginPermissions(idx: MarkdownIndexes): void {
  const obj: Record<string, string[]> = {};
  for (const [id, perms] of idx.pluginPermissions) {
    obj[id] = perms;
  }
  const filePath = path.join(idx.basePath, "_plugins", "permissions.yaml");
  try {
    if (idx.pluginPermissions.size === 0) {
      deleteMarkdownFile(idx, filePath);
      return;
    }
    writeMarkdownFile(idx, filePath, YAML.stringify(obj));
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

export function persistChatSession(idx: MarkdownIndexes, sessionId: string): void {
  const messages = idx.chatMessages.get(sessionId);
  if (!messages) return;
  assertRowsOwnedBy(messages, "sessionId", sessionId, `Chat session "${sessionId}"`);
  const filePath = safeMetadataPath(
    path.join(idx.basePath, "_chat"),
    sessionId,
    ".yaml",
    "chat session ID",
  );
  const currentPath = idx.chatSessionPaths.get(sessionId);
  if (currentPath && path.resolve(currentPath) !== path.resolve(filePath)) {
    throw new StorageError(
      `Chat session path ownership mismatch: "${sessionId}" is loaded from noncanonical path ${currentPath}`,
    );
  }
  assertMetadataDestinationOwned(idx, idx.chatSessionPaths, sessionId, filePath, "Chat session");
  try {
    writeMarkdownFile(idx, filePath, chatDocument(sessionId, messages));
    idx.chatSessionPaths.set(sessionId, filePath);
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

export function persistTemplates(idx: MarkdownIndexes): void {
  const templates = Array.from(idx.templateIndex.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const filePath = path.join(idx.basePath, "_templates.yaml");
  try {
    if (templates.length === 0) {
      deleteMarkdownFile(idx, filePath);
      return;
    }
    writeMarkdownFile(idx, filePath, YAML.stringify(templates));
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

export function persistSections(idx: MarkdownIndexes): void {
  const sections = Array.from(idx.sectionIndex.values());
  const filePath = path.join(idx.basePath, "_sections.yaml");
  try {
    if (sections.length === 0) {
      deleteMarkdownFile(idx, filePath);
      return;
    }
    writeMarkdownFile(idx, filePath, YAML.stringify(sections));
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

export function persistTaskMeta(idx: MarkdownIndexes, taskId: string): void {
  const comments = idx.taskCommentIndex.get(taskId) ?? [];
  const activities = idx.taskActivityIndex.get(taskId) ?? [];
  const metaDir = path.join(idx.basePath, "_task_meta");
  const filePath = safeMetadataPath(metaDir, taskId, ".yaml", "task ID");
  const currentPath = idx.taskMetaPaths.get(taskId);

  if (comments.length === 0 && activities.length === 0) {
    if (!currentPath) return;
    try {
      deleteMarkdownFile(idx, currentPath);
      idx.taskMetaPaths.delete(taskId);
    } catch (err) {
      throw new StorageError(`delete ${currentPath}`, err instanceof Error ? err : undefined);
    }
    return;
  }

  assertRowsOwnedBy(comments, "taskId", taskId, `Task metadata "${taskId}" comments`);
  assertRowsOwnedBy(activities, "taskId", taskId, `Task metadata "${taskId}" activities`);
  if (currentPath && path.resolve(currentPath) !== path.resolve(filePath)) {
    throw new StorageError(
      `Task metadata path ownership mismatch: "${taskId}" is loaded from noncanonical path ${currentPath}`,
    );
  }
  assertMetadataDestinationOwned(idx, idx.taskMetaPaths, taskId, filePath, "Task metadata");
  try {
    writeMarkdownFile(idx, filePath, taskMetaDocument(taskId, comments, activities));
    idx.taskMetaPaths.set(taskId, filePath);
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

export function persistDailyStats(idx: MarkdownIndexes): void {
  const stats = Array.from(idx.dailyStatIndex.values()).sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  const filePath = path.join(idx.basePath, "_daily_stats.yaml");
  try {
    writeMarkdownFile(idx, filePath, YAML.stringify(stats));
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

export function persistTaskRelations(idx: MarkdownIndexes): void {
  const filePath = path.join(idx.basePath, "_task_relations.yaml");
  try {
    if (idx.taskRelationList.length === 0) {
      deleteMarkdownFile(idx, filePath);
      return;
    }
    writeMarkdownFile(idx, filePath, YAML.stringify(idx.taskRelationList));
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

export function persistAiMemories(idx: MarkdownIndexes): void {
  const memories = Array.from(idx.aiMemoryIndex.values());
  const filePath = path.join(idx.basePath, "_ai_memories.json");
  try {
    if (memories.length === 0) {
      deleteMarkdownFile(idx, filePath);
      return;
    }
    writeMarkdownFile(idx, filePath, JSON.stringify(memories, null, 2));
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

export function persistOperationReceipts(idx: MarkdownIndexes): void {
  const filePath = path.join(idx.basePath, "_operation_receipts.json");
  try {
    const document = {
      version: 3 as const,
      prunedThroughIssuedAt: idx.operationReceiptAuthority.prunedThroughIssuedAt,
      updatedAt: idx.operationReceiptAuthority.updatedAt,
      receipts: Array.from(idx.operationReceiptIndex.values(), (receipt) => ({ ...receipt })).sort(
        (left, right) =>
          left.issuedAt - right.issuedAt ||
          left.operation.localeCompare(right.operation) ||
          left.identity.localeCompare(right.identity),
      ),
    };
    OperationReceiptsAggregateDocument.parse(document);
    const content = `${JSON.stringify(document)}\n`;
    if (
      new TextEncoder().encode(content).byteLength > MARKDOWN_OPERATION_RECEIPT_AGGREGATE_MAX_BYTES
    ) {
      throw new StorageError(
        `Operation receipt aggregate exceeds ${MARKDOWN_OPERATION_RECEIPT_AGGREGATE_MAX_BYTES} bytes`,
      );
    }
    // Retain an authority-only document after pruning all receipts. Removing it
    // would forget the fail-closed cutoff and permit an old identity to execute.
    writeMarkdownFile(idx, filePath, content);
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

function persistDedicatedReminderLease(idx: MarkdownIndexes): void {
  const filePath = path.join(idx.basePath, "_reminder_lease.yaml");
  if (!idx.reminderDeliveryLease) {
    deleteMarkdownFile(idx, filePath);
    return;
  }
  const document: ReminderLeaseAggregate = {
    version: 1,
    lease: { ...idx.reminderDeliveryLease },
  };
  ReminderLeaseAggregateDocument.parse(document);
  const content = YAML.stringify(document);
  if (Buffer.byteLength(content, "utf8") > MARKDOWN_REMINDER_LEASE_MAX_BYTES) {
    throw new StorageError(
      `Reminder lease state exceeds ${MARKDOWN_REMINDER_LEASE_MAX_BYTES} bytes`,
    );
  }
  writeMarkdownFile(idx, filePath, content);
}

export function persistReminders(idx: MarkdownIndexes): void {
  const filePath = path.join(idx.basePath, "_reminders.yaml");
  const occurrences = Array.from(idx.reminderOccurrenceIndex.values()).sort(
    (left, right) =>
      left.scheduledAt.localeCompare(right.scheduledAt) || left.id.localeCompare(right.id),
  );
  try {
    if (idx.legacyReminderLeaseInAggregate) {
      persistDedicatedReminderLease(idx);
      idx.legacyReminderLeaseInAggregate = false;
    }
    if (occurrences.length === 0) {
      deleteMarkdownFile(idx, filePath);
      return;
    }
    const document: RemindersAggregate = {
      version: 2,
      occurrences: occurrences.map((occurrence) => ({ ...occurrence })),
    };
    // Validate row count/state and final encoded bytes before publishing the aggregate.
    RemindersAggregateDocument.parse(document);
    const content = YAML.stringify(document);
    if (Buffer.byteLength(content, "utf8") > MARKDOWN_REMINDER_AGGREGATE_MAX_BYTES) {
      throw new StorageError(
        `Reminder aggregate exceeds ${MARKDOWN_REMINDER_AGGREGATE_MAX_BYTES} bytes`,
      );
    }
    writeMarkdownFile(idx, filePath, content);
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

/** Persist only the constant-size owner lease; v1 aggregate state is split atomically once. */
export function persistReminderLease(idx: MarkdownIndexes): void {
  const filePath = path.join(idx.basePath, "_reminder_lease.yaml");
  try {
    persistDedicatedReminderLease(idx);
    if (idx.legacyReminderLeaseInAggregate) {
      idx.legacyReminderLeaseInAggregate = false;
      persistReminders(idx);
    }
  } catch (err) {
    throw new StorageError(`write ${filePath}`, err instanceof Error ? err : undefined);
  }
}

// ── Load helpers (read from disk into indexes) ──

function assertUniqueLoadedValue(
  seen: Set<string>,
  value: unknown,
  description: string,
): asserts value is string {
  if (typeof value !== "string" || !value) {
    throw new StorageError(`${description} must be a non-empty string`);
  }
  if (seen.has(value)) {
    throw new StorageError(`${description} "${value}" already exists in Markdown files`);
  }
  seen.add(value);
}

export function loadTags(idx: MarkdownIndexes): void {
  const filePath = path.join(idx.basePath, "_tags.yaml");
  if (!fs.existsSync(filePath)) return;

  const tags = loadCachedParsed(idx, filePath, "tags", (content) => YAML.parse(content));
  if (Array.isArray(tags)) {
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    for (const tag of tags) {
      assertUniqueLoadedValue(seenIds, tag.id, "Tag");
      assertUniqueLoadedValue(seenNames, tag.name, "Tag name");
      idx.tagIndex.set(tag.id, { ...(tag as TagRow) });
    }
  }
}

export function loadProjects(idx: MarkdownIndexes): void {
  const projectsDir = path.join(idx.basePath, "projects");
  if (!fs.existsSync(projectsDir)) return;

  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  const entries = fs.readdirSync(projectsDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dirPath = path.join(projectsDir, entry.name);
    const metaPath = path.join(dirPath, "_project.yaml");
    if (!fs.existsSync(metaPath)) continue;

    const meta = loadCachedParsed<Partial<ProjectRow>>(idx, metaPath, "project", (content) =>
      YAML.parse(content),
    );
    const projectName = meta.name ?? entry.name; // prefer stored name, fall back to directory name
    assertUniqueLoadedValue(seenIds, meta.id, "Project");
    assertUniqueLoadedValue(seenNames, projectName, "Project name");
    const row: ProjectRow = {
      id: meta.id,
      name: projectName,
      color: meta.color ?? "#3b82f6",
      icon: meta.icon ?? null,
      parentId: meta.parentId ?? null,
      isFavorite: meta.isFavorite ?? false,
      viewStyle: meta.viewStyle ?? "list",
      sortOrder: meta.sortOrder ?? 0,
      archived: meta.archived ?? false,
      createdAt: meta.createdAt ?? new Date().toISOString(),
    };

    idx.projectIndex.set(row.id, { row, dirPath });
  }
}

export function loadTasks(idx: MarkdownIndexes): void {
  // Load tasks from inbox/
  loadTasksFromDir(idx, path.join(idx.basePath, "inbox"), null);

  // Load tasks from each project directory
  for (const [projectId, entry] of idx.projectIndex) {
    loadTasksFromDir(idx, entry.dirPath, projectId);
  }
}

export function loadTasksFromDir(
  idx: MarkdownIndexes,
  dirPath: string,
  projectId: string | null,
): void {
  if (!fs.existsSync(dirPath)) return;

  const files = fs.readdirSync(dirPath).filter((f) => f.endsWith(".md"));
  for (const file of files) {
    const filePath = path.join(dirPath, file);
    const parsed = loadCachedParsed(idx, filePath, "task", (content) =>
      parseTaskFile(content, null),
    );
    const task = { ...parsed.task, projectId };
    const tagNames = [...parsed.tagNames];

    if (!task.id) continue; // Skip files without an ID
    if (idx.taskIndex.has(task.id)) {
      throw new StorageError(`Task "${task.id}" already exists in Markdown files`);
    }
    if (task.recurrenceSourceId && idx.recurrenceSourceIndex.has(task.recurrenceSourceId)) {
      throw new StorageError(
        `Recurring occurrence for task "${task.recurrenceSourceId}" already exists in Markdown files`,
      );
    }
    if (task.creationIdentity && idx.taskCreationIdentityIndex.has(task.creationIdentity)) {
      throw new StorageError(
        `Task creation identity "${task.creationIdentity}" already exists in Markdown files`,
      );
    }

    idx.taskIndex.set(task.id, {
      row: { ...task, description: null },
      filePath,
      description: task.description,
    });
    if (task.recurrenceSourceId) idx.recurrenceSourceIndex.set(task.recurrenceSourceId, task.id);
    if (task.creationIdentity) idx.taskCreationIdentityIndex.set(task.creationIdentity, task.id);

    // Resolve tag names to IDs. Unknown persisted names are an integrity
    // failure: silently dropping them would erase user frontmatter on rewrite.
    const tagIds = new Set<string>();
    for (const tagName of tagNames) {
      if (typeof tagName !== "string" || !tagName) {
        throw new StorageError(`Task "${task.id}" has an invalid persisted tag name`);
      }
      const resolved = Array.from(idx.tagIndex.entries()).find(([, tag]) => tag.name === tagName);
      if (!resolved) {
        throw new StorageError(`Unknown persisted tag name "${tagName}" for task "${task.id}"`);
      }
      tagIds.add(resolved[0]);
    }
    if (tagIds.size > 0) {
      idx.taskTagIndex.set(task.id, tagIds);
    }
  }
}

export function loadAppSettings(idx: MarkdownIndexes): void {
  const filePath = path.join(idx.basePath, "_settings.yaml");
  if (!fs.existsSync(filePath)) return;

  const obj = loadCachedParsed(idx, filePath, "app-settings", (content) => YAML.parse(content));
  if (obj && typeof obj === "object") {
    for (const [key, val] of Object.entries(obj)) {
      const entry = val as { value: string; updatedAt: string };
      idx.appSettings.set(key, { key, value: entry.value, updatedAt: entry.updatedAt });
    }
  }
}

export function loadPluginData(idx: MarkdownIndexes): void {
  const pluginsDir = path.join(idx.basePath, "_plugins");
  if (!fs.existsSync(pluginsDir)) return;

  // Load plugin settings
  const files = fs.readdirSync(pluginsDir).filter((f) => f.endsWith(".yaml"));
  for (const file of files) {
    if (file === "permissions.yaml") continue;
    const pluginId = file.replace(".yaml", "");
    const filePath = path.join(pluginsDir, file);
    const data = loadCachedParsed(idx, filePath, `plugin:${pluginId}`, (content) =>
      YAML.parse(content),
    );
    if (data) {
      idx.pluginSettingsMap.set(pluginId, {
        pluginId,
        settings: data.settings ?? "{}",
        updatedAt: data.updatedAt ?? new Date().toISOString(),
      });
    }
  }

  // Load plugin permissions
  const permPath = path.join(pluginsDir, "permissions.yaml");
  if (fs.existsSync(permPath)) {
    const obj = loadCachedParsed(idx, permPath, "plugin-permissions", (content) =>
      YAML.parse(content),
    );
    if (obj && typeof obj === "object") {
      for (const [id, perms] of Object.entries(obj)) {
        idx.pluginPermissions.set(id, [...(perms as string[])]);
      }
    }
  }
}

export function loadChatData(idx: MarkdownIndexes): void {
  const chatDir = path.join(idx.basePath, "_chat");
  if (!fs.existsSync(chatDir)) return;

  const files = fs.readdirSync(chatDir).filter((f) => f.endsWith(".yaml"));
  for (const file of files) {
    const filePath = path.join(chatDir, file);
    const data = loadCachedParsed<unknown>(idx, filePath, `chat-file:${file}`, (content) =>
      YAML.parse(content),
    );
    const documentOwner =
      data && typeof data === "object" && !Array.isArray(data)
        ? (data as Record<string, unknown>).sessionId
        : undefined;
    const messages = Array.isArray(data)
      ? data
      : data && typeof data === "object"
        ? (data as Record<string, unknown>).messages
        : undefined;
    if (!Array.isArray(messages)) continue;

    if (
      documentOwner !== undefined &&
      (typeof documentOwner !== "string" || !isSafeIdSegment(documentOwner))
    ) {
      throw new StorageError(`Chat metadata ${filePath} has an invalid session owner`);
    }
    const rowOwner = metadataOwnerFromRows(messages, "sessionId", `Chat metadata ${filePath}`);
    const sessionId =
      (documentOwner as string | undefined) ?? metadataOwnerFromFilename(file) ?? rowOwner;
    if (!sessionId) {
      throw new StorageError(`Chat metadata ${filePath} has no safe occupied owner`);
    }
    assertRowsOwnedBy(messages, "sessionId", sessionId, `Chat metadata ${filePath}`);
    registerMetadataPath(idx, idx.chatSessionPaths, sessionId, filePath, "Chat metadata");
    idx.chatMessages.set(
      sessionId,
      (messages as ChatMessageRow[]).map((message) => ({ ...message })),
    );
  }
}

export function loadTemplates(idx: MarkdownIndexes): void {
  const filePath = path.join(idx.basePath, "_templates.yaml");
  if (!fs.existsSync(filePath)) return;

  const templates = loadCachedParsed(idx, filePath, "templates", (content) => YAML.parse(content));
  if (Array.isArray(templates)) {
    const seenIds = new Set<string>();
    for (const t of templates) {
      assertUniqueLoadedValue(seenIds, t.id, "Template");
      idx.templateIndex.set(t.id, { ...(t as TemplateRow) });
    }
  }
}

export function loadSections(idx: MarkdownIndexes): void {
  const filePath = path.join(idx.basePath, "_sections.yaml");
  if (!fs.existsSync(filePath)) return;

  const sections = loadCachedParsed(idx, filePath, "sections", (content) => YAML.parse(content));
  if (Array.isArray(sections)) {
    const seenIds = new Set<string>();
    for (const s of sections) {
      assertUniqueLoadedValue(seenIds, s.id, "Section");
      idx.sectionIndex.set(s.id, { ...(s as SectionRow) });
    }
  }
}

export function loadDailyStatsFile(idx: MarkdownIndexes): void {
  const filePath = path.join(idx.basePath, "_daily_stats.yaml");
  if (!fs.existsSync(filePath)) return;

  const stats = loadCachedParsed(idx, filePath, "daily-stats", (content) => YAML.parse(content));
  if (Array.isArray(stats)) {
    const seenDates = new Set<string>();
    for (const s of stats) {
      assertUniqueLoadedValue(seenDates, s.date, "Daily stat date");
      idx.dailyStatIndex.set(s.date, { ...(s as DailyStatRow) });
    }
  }
}

export function loadTaskMeta(idx: MarkdownIndexes): void {
  const metaDir = path.join(idx.basePath, "_task_meta");
  if (!fs.existsSync(metaDir)) return;

  const files = fs.readdirSync(metaDir).filter((f) => f.endsWith(".yaml"));
  for (const file of files) {
    const filePath = path.join(metaDir, file);
    const data = loadCachedParsed<Record<string, unknown>>(
      idx,
      filePath,
      `task-meta-file:${file}`,
      (content) => YAML.parse(content),
    );
    if (!data || typeof data !== "object" || Array.isArray(data)) continue;
    const comments = Array.isArray(data.comments) ? data.comments : [];
    const activities = Array.isArray(data.activities) ? data.activities : [];
    const documentOwner = data.taskId;
    if (
      documentOwner !== undefined &&
      (typeof documentOwner !== "string" || !isSafeIdSegment(documentOwner))
    ) {
      throw new StorageError(`Task metadata ${filePath} has an invalid task owner`);
    }
    const commentOwner = metadataOwnerFromRows(
      comments,
      "taskId",
      `Task metadata ${filePath} comments`,
    );
    const activityOwner = metadataOwnerFromRows(
      activities,
      "taskId",
      `Task metadata ${filePath} activities`,
    );
    const taskId =
      (documentOwner as string | undefined) ??
      metadataOwnerFromFilename(file) ??
      commentOwner ??
      activityOwner;
    if (!taskId) {
      throw new StorageError(`Task metadata ${filePath} has no safe occupied owner`);
    }
    registerMetadataPath(idx, idx.taskMetaPaths, taskId, filePath, "Task metadata");
    if (comments.length > 0) {
      const loadedComments = (comments as TaskCommentRow[]).map((comment) => ({ ...comment }));
      for (const comment of loadedComments) {
        if (idx.taskCommentIdentityIndex.has(comment.id)) {
          throw new StorageError(`Task comment "${comment.id}" already exists`);
        }
        idx.taskCommentIdentityIndex.set(comment.id, comment);
      }
      idx.taskCommentIndex.set(taskId, loadedComments);
    }
    if (activities.length > 0) {
      const loadedActivities = (activities as TaskActivityRow[]).map((activity) => ({
        ...activity,
      }));
      for (const activity of loadedActivities) {
        if (idx.taskActivityIdentityIndex.has(activity.id)) {
          throw new StorageError(`Task activity "${activity.id}" already exists`);
        }
        idx.taskActivityIdentityIndex.set(activity.id, activity);
      }
      idx.taskActivityIndex.set(taskId, loadedActivities);
    }
  }
}

export function loadTaskRelations(idx: MarkdownIndexes): void {
  const filePath = path.join(idx.basePath, "_task_relations.yaml");
  if (!fs.existsSync(filePath)) return;

  const relations = loadCachedParsed(idx, filePath, "task-relations", (content) =>
    YAML.parse(content),
  );
  if (Array.isArray(relations)) {
    idx.taskRelationList = (relations as TaskRelationRow[]).map((relation) => ({ ...relation }));
  }
}

function assertCanonicalReminderStatePath(
  idx: MarkdownIndexes,
  canonicalName: string,
  description: string,
): string {
  const filePath = path.join(idx.basePath, canonicalName);
  if (idx.caseInsensitivePaths && fs.existsSync(idx.basePath)) {
    const occupants = fs
      .readdirSync(idx.basePath)
      .filter((name) => name.toLowerCase() === canonicalName.toLowerCase());
    if (occupants.length > 1) {
      throw new StorageError(
        `Multiple case-fold-equivalent paths occupy ${description} ${filePath}`,
      );
    }
    if (occupants.length === 1 && occupants[0] !== canonicalName) {
      throw new StorageError(
        `${description} canonical path ${filePath} is occupied by case-fold-equivalent path ${path.join(idx.basePath, occupants[0])}`,
      );
    }
  }
  return filePath;
}

export function loadReminders(idx: MarkdownIndexes): void {
  const filePath = assertCanonicalReminderStatePath(idx, "_reminders.yaml", "reminder aggregate");
  if (!fs.existsSync(filePath)) return;

  const document = loadCachedParsed(idx, filePath, "reminders", (content) => {
    if (Buffer.byteLength(content, "utf8") > MARKDOWN_REMINDER_AGGREGATE_MAX_BYTES) {
      throw new StorageError(
        `Reminder aggregate ${filePath} exceeds ${MARKDOWN_REMINDER_AGGREGATE_MAX_BYTES} bytes`,
      );
    }
    const parsed = LoadedRemindersAggregateDocument.safeParse(YAML.parse(content));
    if (!parsed.success) {
      throw new StorageError(
        `Reminder aggregate ${filePath} failed validation: ${parsed.error.issues
          .map((issue) => issue.message)
          .join("; ")}`,
      );
    }
    return parsed.data;
  });
  const occurrenceIds = new Set<string>();
  const taskSchedules = new Set<string>();
  for (const occurrence of document.occurrences) {
    if (occurrenceIds.has(occurrence.id)) {
      throw new StorageError(`Reminder occurrence "${occurrence.id}" is duplicated`);
    }
    const taskSchedule = `${occurrence.taskId}\u0000${occurrence.scheduledAt}`;
    if (taskSchedules.has(taskSchedule)) {
      throw new StorageError(
        `Reminder occurrence for task "${occurrence.taskId}" at ${occurrence.scheduledAt} is duplicated`,
      );
    }
    occurrenceIds.add(occurrence.id);
    taskSchedules.add(taskSchedule);
    idx.reminderOccurrenceIndex.set(occurrence.id, {
      ...(occurrence as ReminderOccurrenceRow),
    });
  }
  if (document.version === 1) {
    idx.reminderDeliveryLease = document.lease
      ? ({ ...document.lease } as ReminderDeliveryLeaseRow)
      : null;
    idx.legacyReminderLeaseInAggregate = true;
  }
}

export function loadReminderLease(idx: MarkdownIndexes): void {
  const filePath = assertCanonicalReminderStatePath(
    idx,
    "_reminder_lease.yaml",
    "reminder lease state",
  );
  if (!fs.existsSync(filePath)) return;
  if (idx.legacyReminderLeaseInAggregate) {
    throw new StorageError(
      `Reminder lease is ambiguously present in both ${path.join(idx.basePath, "_reminders.yaml")} and ${filePath}`,
    );
  }
  const document = loadCachedParsed(idx, filePath, "reminder-lease", (content) => {
    if (Buffer.byteLength(content, "utf8") > MARKDOWN_REMINDER_LEASE_MAX_BYTES) {
      throw new StorageError(
        `Reminder lease state ${filePath} exceeds ${MARKDOWN_REMINDER_LEASE_MAX_BYTES} bytes`,
      );
    }
    const parsed = ReminderLeaseAggregateDocument.safeParse(YAML.parse(content));
    if (!parsed.success) {
      throw new StorageError(
        `Reminder lease state ${filePath} failed validation: ${parsed.error.issues
          .map((issue) => issue.message)
          .join("; ")}`,
      );
    }
    return parsed.data;
  });
  idx.reminderDeliveryLease = { ...document.lease } as ReminderDeliveryLeaseRow;
}

export function validateLoadedIntegrity(idx: MarkdownIndexes): void {
  for (const projectEntry of idx.projectIndex.values()) {
    const { id, name, parentId } = projectEntry.row;
    if (parentId && !idx.projectIndex.has(parentId)) {
      throw new StorageError(`Parent project "${parentId}" not found for project "${id}"`);
    }
    const duplicateNames = Array.from(idx.projectIndex.values()).filter(
      (entry) => entry.row.name === name,
    );
    if (duplicateNames.length > 1) {
      throw new StorageError(`Project name "${name}" already exists`);
    }
  }

  for (const template of idx.templateIndex.values()) {
    if (template.projectId && !idx.projectIndex.has(template.projectId)) {
      throw new StorageError(`Project "${template.projectId}" not found for template`);
    }
  }

  for (const section of idx.sectionIndex.values()) {
    if (!idx.projectIndex.has(section.projectId)) {
      throw new StorageError(`Project "${section.projectId}" not found for section`);
    }
  }

  for (const entry of idx.taskIndex.values()) {
    const task = entry.row;
    if (task.projectId && !idx.projectIndex.has(task.projectId)) {
      throw new StorageError(`Project "${task.projectId}" not found for task "${task.id}"`);
    }
    if (task.parentId && !idx.taskIndex.has(task.parentId)) {
      throw new StorageError(`Parent task "${task.parentId}" not found for task "${task.id}"`);
    }
    if (task.sectionId && !idx.sectionIndex.has(task.sectionId)) {
      throw new StorageError(`Section "${task.sectionId}" not found for task "${task.id}"`);
    }
  }

  for (const [taskId, tagIds] of idx.taskTagIndex) {
    if (!idx.taskIndex.has(taskId)) {
      throw new StorageError(`Task "${taskId}" not found for task tags`);
    }
    for (const tagId of tagIds) {
      if (!idx.tagIndex.has(tagId)) {
        throw new StorageError(`Tag "${tagId}" not found for task "${taskId}"`);
      }
    }
  }

  const commentIds = new Set<string>();
  for (const [taskId, comments] of idx.taskCommentIndex) {
    if (!idx.taskIndex.has(taskId)) {
      throw new StorageError(`Task "${taskId}" not found for comments metadata`);
    }
    for (const comment of comments) {
      if (comment.taskId !== taskId) {
        throw new StorageError(
          `Comment "${comment.id}" taskId does not match metadata task "${taskId}"`,
        );
      }
      assertUniqueLoadedValue(commentIds, comment.id, "Task comment");
      if (idx.taskCommentIdentityIndex.get(comment.id) !== comment) {
        throw new StorageError(`Task comment "${comment.id}" identity index is inconsistent`);
      }
    }
  }
  const activityIds = new Set<string>();
  for (const [taskId, activities] of idx.taskActivityIndex) {
    if (!idx.taskIndex.has(taskId)) {
      throw new StorageError(`Task "${taskId}" not found for activity metadata`);
    }
    for (const activity of activities) {
      if (activity.taskId !== taskId) {
        throw new StorageError(
          `Activity "${activity.id}" taskId does not match metadata task "${taskId}"`,
        );
      }
      assertUniqueLoadedValue(activityIds, activity.id, "Task activity");
      if (idx.taskActivityIdentityIndex.get(activity.id) !== activity) {
        throw new StorageError(`Task activity "${activity.id}" identity index is inconsistent`);
      }
    }
  }

  const relationKeys = new Set<string>();
  for (const relation of idx.taskRelationList) {
    if (typeof relation.taskId !== "string" || !idx.taskIndex.has(relation.taskId)) {
      throw new StorageError(`Task "${String(relation.taskId)}" not found for relation`);
    }
    if (typeof relation.relatedTaskId !== "string" || !idx.taskIndex.has(relation.relatedTaskId)) {
      throw new StorageError(
        `Related task "${String(relation.relatedTaskId)}" not found for relation`,
      );
    }
    const key = `${relation.taskId}\0${relation.relatedTaskId}`;
    if (relationKeys.has(key)) {
      throw new StorageError(
        `Task relation "${relation.taskId}" -> "${relation.relatedTaskId}" already exists`,
      );
    }
    relationKeys.add(key);
  }
}

export function loadOperationReceipts(idx: MarkdownIndexes): void {
  const filePath = assertCanonicalReminderStatePath(
    idx,
    "_operation_receipts.json",
    "operation receipt aggregate",
  );
  if (!fs.existsSync(filePath)) return;

  const document = loadCachedParsed(
    idx,
    filePath,
    "operation-receipts",
    (content) => {
      let value: unknown;
      try {
        value = JSON.parse(content);
      } catch (error) {
        throw new StorageError(
          `Operation receipt aggregate ${filePath} is invalid JSON`,
          error instanceof Error ? error : undefined,
        );
      }
      const parsed = LoadedOperationReceiptsAggregateDocument.safeParse(value);
      if (!parsed.success) {
        throw new StorageError(
          `Operation receipt aggregate ${filePath} failed validation: ${parsed.error.issues
            .map((issue) => issue.message)
            .join("; ")}`,
        );
      }
      return parsed.data;
    },
    MARKDOWN_OPERATION_RECEIPT_AGGREGATE_MAX_BYTES,
  );

  const receiptKey = (receipt: OperationReceiptRow): string =>
    `${receipt.operation}\u0000${receipt.identity}`;
  const normalized = document.receipts.map(
    (raw): OperationReceiptRow => ({
      ...raw,
      // v1/v2 retryable claims were over-reserved. Only a pending claim may
      // dispatch, so idle retryable rows normalize to zero on every load.
      reservedResultBytes: raw.state === "pending" ? OPERATION_RECEIPT_MAX_RESULT_BYTES : 0,
    }),
  );
  const seen = new Set<string>();
  for (const receipt of normalized) {
    const key = receiptKey(receipt);
    if (seen.has(key)) {
      throw new StorageError(
        `Operation receipt "${receipt.operation}" / "${receipt.identity}" is duplicated`,
      );
    }
    seen.add(key);
  }

  const removed = new Set<string>();
  let retainedLogicalBytes = normalized.reduce(
    (total, receipt) => total + operationReceiptLogicalStorageBytes(receipt),
    0,
  );
  let retainedReceiptCount = normalized.length;
  let retainedPhysicalBytes = operationReceiptCollectionStorageBytes(normalized);
  const removeRetainedBytes = (receipt: OperationReceiptRow): void => {
    retainedLogicalBytes -= operationReceiptLogicalStorageBytes(receipt);
    retainedPhysicalBytes -=
      operationReceiptStorageBytes(receipt) + (retainedReceiptCount > 1 ? 1 : 0);
    retainedReceiptCount -= 1;
  };
  if (document.version < 3) {
    // Legacy aggregates can contain more formerly-unreserved pending rows than
    // current replay authority can reserve. Normalize them deterministically:
    // expire stale/excess unresolved rows, then prune oldest rows until both
    // logical and physical authority fit. Every removal advances fail-closed authority.
    const now = Date.now();
    const unresolved = normalized
      .filter((receipt) => ["pending", "retryable", "persistence-pending"].includes(receipt.state))
      .sort(
        (left, right) =>
          Date.parse(left.updatedAt) - Date.parse(right.updatedAt) ||
          left.issuedAt - right.issuedAt ||
          left.operation.localeCompare(right.operation) ||
          left.identity.localeCompare(right.identity),
      );
    for (const receipt of unresolved) {
      const updatedAt = Date.parse(receipt.updatedAt);
      if (
        !Number.isFinite(updatedAt) ||
        now - updatedAt >= OPERATION_RECEIPT_MAX_UNRESOLVED_AGE_MS
      ) {
        removed.add(receiptKey(receipt));
        removeRetainedBytes(receipt);
      }
    }
    const liveUnresolved = unresolved.filter((receipt) => !removed.has(receiptKey(receipt)));
    while (liveUnresolved.length > OPERATION_RECEIPT_MAX_UNRESOLVED_ROWS) {
      const receipt = liveUnresolved.shift()!;
      removed.add(receiptKey(receipt));
      removeRetainedBytes(receipt);
    }

    const chronological = [...normalized].sort(
      (left, right) =>
        left.issuedAt - right.issuedAt ||
        left.operation.localeCompare(right.operation) ||
        left.identity.localeCompare(right.identity),
    );
    for (const receipt of chronological) {
      if (
        retainedLogicalBytes <= OPERATION_RECEIPT_MAX_TOTAL_BYTES &&
        retainedPhysicalBytes <= OPERATION_RECEIPT_MAX_PHYSICAL_TOTAL_BYTES
      ) {
        break;
      }
      const key = receiptKey(receipt);
      if (removed.has(key)) continue;
      removed.add(key);
      removeRetainedBytes(receipt);
    }
  } else {
    const unresolved = normalized
      .filter((receipt) => ["pending", "retryable", "persistence-pending"].includes(receipt.state))
      .sort(
        (left, right) =>
          Date.parse(left.updatedAt) - Date.parse(right.updatedAt) ||
          left.issuedAt - right.issuedAt ||
          left.operation.localeCompare(right.operation) ||
          left.identity.localeCompare(right.identity),
      );
    while (unresolved.length > OPERATION_RECEIPT_MAX_UNRESOLVED_ROWS) {
      const receipt = unresolved.shift()!;
      removed.add(receiptKey(receipt));
      removeRetainedBytes(receipt);
    }
    if (
      retainedLogicalBytes > OPERATION_RECEIPT_MAX_TOTAL_BYTES ||
      retainedPhysicalBytes > OPERATION_RECEIPT_MAX_PHYSICAL_TOTAL_BYTES
    ) {
      throw new StorageError("Operation receipt aggregate exceeds bounded reserved capacity");
    }
  }

  const removedCutoff = normalized.reduce(
    (cutoff, receipt) =>
      removed.has(receiptKey(receipt)) ? Math.max(cutoff, receipt.issuedAt) : cutoff,
    document.prunedThroughIssuedAt,
  );
  idx.operationReceiptAuthority = {
    scope: "task-mutations",
    prunedThroughIssuedAt: removedCutoff,
    updatedAt:
      removedCutoff > document.prunedThroughIssuedAt
        ? new Date().toISOString()
        : document.updatedAt,
  };
  for (const receipt of normalized) {
    if (removed.has(receiptKey(receipt))) continue;
    if (receipt.resultJson !== null) {
      try {
        JSON.parse(receipt.resultJson);
      } catch (error) {
        throw new StorageError(
          `Operation receipt "${receipt.operation}" / "${receipt.identity}" has invalid replay JSON`,
          error instanceof Error ? error : undefined,
        );
      }
    }
    idx.operationReceiptIndex.set(receiptKey(receipt), receipt);
  }
}

export function loadAiMemories(idx: MarkdownIndexes): void {
  const filePath = path.join(idx.basePath, "_ai_memories.json");
  if (!fs.existsSync(filePath)) return;

  const memories = loadCachedParsed(idx, filePath, "ai-memories", (content) => JSON.parse(content));
  if (Array.isArray(memories)) {
    const seenIds = new Set<string>();
    for (const m of memories) {
      assertUniqueLoadedValue(seenIds, m.id, "AI memory");
      idx.aiMemoryIndex.set(m.id, { ...(m as AiMemoryRow) });
    }
  }
}
