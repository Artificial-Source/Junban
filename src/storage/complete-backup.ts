import { z } from "zod";
import type {
  ChatMessageRow,
  CompleteBackupSnapshotRestoreOptions,
  IStorage,
  MutationResult,
} from "./interface.js";
import { isSensitiveSettingKey } from "../core/settings-policy.js";
import { ENCRYPTED_VALUE_PREFIX } from "../utils/crypto-constants.js";
import {
  assertMigrationIntegrity,
  canonicalJson,
  canonicalStorageSnapshotPayload,
  migrationInventory,
  pluginIdFromPermissionSettingKey,
  prepareStorageSnapshot,
  type MigrationInventory,
  type StorageMigrationSnapshot,
} from "./storage-snapshot.js";

export const COMPLETE_BACKUP_FORMAT = "junban-complete-backup" as const;
export const COMPLETE_BACKUP_VERSION = 1 as const;
// Canonicalization, schema validation, and Web Crypto hashing require bounded
// in-memory copies. Keep the public cap at the measured interim ceiling until
// the artifact pipeline supports bounded-memory streaming.
export const COMPLETE_BACKUP_MAX_UTF8_BYTES = 16 * 1024 * 1024;
export const COMPLETE_BACKUP_MAX_RECORDS_PER_CATEGORY = 15_000;
export const COMPLETE_BACKUP_RESTORE_AUTHORITY_APP_SETTING_KEY =
  "complete_backup_restore_authority" as const;
export const COMPLETE_BACKUP_RESERVED_RESTORE_APP_SETTING_KEYS = [
  COMPLETE_BACKUP_RESTORE_AUTHORITY_APP_SETTING_KEY,
] as const;

export const COMPLETE_BACKUP_EXCLUSIONS = [
  "runtime-api-and-browser-credentials",
  "environment-and-encryption-key-material",
  "plugin-permission-grants",
  "community-plugin-trust-mode",
  "plugin-packages-and-external-vault-files",
  "backend-runtime-and-migration-metadata",
  "empty-chat-session-files",
] as const;

const AI_SECRET_SETTING_KEYS = new Set(["ai_api_key", "ai_oauth_token"]);
const COMMUNITY_PLUGIN_TRUST_SETTING_KEY = "community_plugins_enabled";
const SHA256_PATTERN = /^[a-f\d]{64}$/;
const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const PLUGIN_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const CURRENT_CIPHERTEXT_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

export type CompleteBackupData = Omit<
  StorageMigrationSnapshot,
  "chatMessages" | "emptyChatSessions" | "pluginPermissions" | "reminderDeliveryLease"
> & {
  chatMessages: Array<ChatMessageRow & { id: number }>;
};

export type CompleteBackupInventory = Omit<
  MigrationInventory,
  "pluginPermissions" | "reminderDeliveryLeases"
>;

export interface CompleteBackupProjection {
  exclusions: Array<(typeof COMPLETE_BACKUP_EXCLUSIONS)[number]>;
  excludedAppSettingKeys: string[];
  normalizations: {
    reminderDeliveryLeaseRemoved: boolean;
    claimedReminderOccurrenceIds: string[];
    synthesizedChatMessageIds: number;
  };
}

export interface CompleteBackupEnvelope {
  format: typeof COMPLETE_BACKUP_FORMAT;
  version: typeof COMPLETE_BACKUP_VERSION;
  createdAt: string;
  data: CompleteBackupData;
  inventory: CompleteBackupInventory;
  checksum: string;
  projection: CompleteBackupProjection;
}

export class CompleteBackupError extends Error {
  constructor(
    message: string,
    readonly code:
      | "BACKUP_SIZE_INVALID"
      | "BACKUP_UTF8_INVALID"
      | "BACKUP_JSON_INVALID"
      | "BACKUP_VERSION_UNSUPPORTED"
      | "BACKUP_SCHEMA_INVALID"
      | "BACKUP_PROJECTION_INVALID"
      | "BACKUP_INTEGRITY_INVALID"
      | "BACKUP_INVENTORY_INVALID"
      | "BACKUP_CHECKSUM_INVALID"
      | "BACKUP_AI_SECRET_INVALID"
      | "BACKUP_TARGET_NOT_EMPTY"
      | "BACKUP_CAPTURE_FAILED"
      | "BACKUP_RESTORE_FAILED",
  ) {
    super(message);
    this.name = "CompleteBackupError";
  }
}

const SafeId = z.string().regex(SAFE_ID_PATTERN);
const OptionalSafeId = SafeId.nullable();
const SafeInteger = z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
const NonnegativeSafeInteger = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const NullableString = z.string().nullable();
const NullableInteger = SafeInteger.nullable();
const TimestampString = z.string();
const CanonicalTimestamp = z.string().refine((value) => {
  const timestamp = Date.parse(value);
  return !Number.isNaN(timestamp) && new Date(timestamp).toISOString() === value;
});

const TaskRowSchema = z
  .object({
    id: SafeId,
    title: z.string(),
    description: NullableString,
    status: z.enum(["pending", "completed", "cancelled"]),
    priority: NullableInteger,
    dueDate: NullableString,
    dueTime: z.boolean(),
    completedAt: NullableString,
    projectId: OptionalSafeId,
    recurrence: NullableString,
    recurrenceSourceId: OptionalSafeId,
    creationIdentity: NullableString.optional(),
    creationFingerprint: NullableString.optional(),
    parentId: OptionalSafeId,
    remindAt: NullableString,
    estimatedMinutes: NullableInteger,
    actualMinutes: NullableInteger,
    deadline: NullableString,
    isSomeday: z.boolean(),
    sectionId: OptionalSafeId,
    dreadLevel: NullableInteger,
    sortOrder: SafeInteger,
    createdAt: TimestampString,
    updatedAt: TimestampString,
  })
  .strict();

const ProjectRowSchema = z
  .object({
    id: SafeId,
    name: z.string(),
    color: z.string(),
    icon: NullableString,
    parentId: OptionalSafeId,
    isFavorite: z.boolean(),
    viewStyle: z.enum(["list", "board", "calendar"]),
    sortOrder: SafeInteger,
    archived: z.boolean(),
    createdAt: TimestampString,
  })
  .strict();

const TagRowSchema = z.object({ id: SafeId, name: z.string(), color: z.string() }).strict();
const TaskTagSchema = z.object({ taskId: SafeId, tagId: SafeId }).strict();
const PluginSettingsSchema = z
  .object({
    pluginId: z
      .string()
      .regex(PLUGIN_ID_PATTERN)
      .refine((value) => value !== "permissions"),
    settings: z.string(),
    updatedAt: TimestampString,
  })
  .strict();
const AppSettingSchema = z
  .object({ key: z.string().min(1), value: z.string(), updatedAt: TimestampString })
  .strict();
const ChatMessageSchema = z
  .object({
    id: SafeInteger,
    sessionId: SafeId,
    role: z.enum(["system", "user", "assistant", "tool"]),
    content: z.string(),
    toolCallId: NullableString,
    toolCalls: NullableString,
    createdAt: TimestampString,
  })
  .strict();
const TemplateSchema = z
  .object({
    id: SafeId,
    name: z.string(),
    title: z.string(),
    description: NullableString,
    priority: NullableInteger,
    tags: NullableString,
    projectId: OptionalSafeId,
    recurrence: NullableString,
    sortOrder: SafeInteger,
    createdAt: TimestampString,
    updatedAt: TimestampString,
  })
  .strict();
const SectionSchema = z
  .object({
    id: SafeId,
    projectId: SafeId,
    name: z.string(),
    sortOrder: SafeInteger,
    isCollapsed: z.boolean(),
    createdAt: TimestampString,
  })
  .strict();
const TaskCommentSchema = z
  .object({
    id: SafeId,
    taskId: SafeId,
    content: z.string(),
    createdAt: TimestampString,
    updatedAt: TimestampString,
  })
  .strict();
const TaskActivitySchema = z
  .object({
    id: SafeId,
    taskId: SafeId,
    action: z.string(),
    field: NullableString,
    oldValue: NullableString,
    newValue: NullableString,
    createdAt: TimestampString,
  })
  .strict();
const TaskRelationSchema = z
  .object({ taskId: SafeId, relatedTaskId: SafeId, type: z.literal("blocks") })
  .strict();
const DailyStatSchema = z
  .object({
    id: SafeId,
    date: z.string(),
    tasksCompleted: SafeInteger,
    tasksCreated: SafeInteger,
    minutesTracked: SafeInteger,
    streak: SafeInteger,
    createdAt: TimestampString,
  })
  .strict();
const AiMemorySchema = z
  .object({
    id: SafeId,
    content: z.string(),
    category: z.enum(["preference", "habit", "context", "instruction", "pattern"]),
    createdAt: TimestampString,
    updatedAt: TimestampString,
  })
  .strict();
const ReminderOccurrenceSchema = z
  .object({
    id: z.string().min(1),
    taskId: SafeId,
    scheduledAt: CanonicalTimestamp,
    status: z.enum(["pending", "delivered", "cancelled"]),
    claimOwner: z.null(),
    claimExpiresAt: z.null(),
    attempts: NonnegativeSafeInteger,
    nextAttemptAt: CanonicalTimestamp,
    deliveredAt: CanonicalTimestamp.nullable(),
    deliveredChannel: NullableString,
    lastError: NullableString,
    createdAt: CanonicalTimestamp,
    updatedAt: CanonicalTimestamp,
  })
  .strict();
const OperationReceiptSchema = z
  .object({
    operation: z.string().min(1),
    identity: z.string().min(1),
    identityVersion: z.literal(1),
    issuedAt: NonnegativeSafeInteger,
    fingerprint: z.string().regex(SHA256_PATTERN),
    state: z.enum(["pending", "retryable", "persistence-pending", "committed"]),
    resultJson: NullableString,
    resultBytes: NonnegativeSafeInteger,
    reservedResultBytes: NonnegativeSafeInteger,
    createdAt: TimestampString,
    updatedAt: TimestampString,
  })
  .strict();
const OperationReceiptAuthoritySchema = z
  .object({
    scope: z.literal("task-mutations"),
    prunedThroughIssuedAt: NonnegativeSafeInteger,
    updatedAt: TimestampString,
  })
  .strict();

function boundedRows<T extends z.ZodTypeAny>(schema: T): z.ZodArray<T> {
  return z.array(schema).max(COMPLETE_BACKUP_MAX_RECORDS_PER_CATEGORY);
}

const CompleteBackupDataSchema = z
  .object({
    tasks: boundedRows(TaskRowSchema),
    projects: boundedRows(ProjectRowSchema),
    tags: boundedRows(TagRowSchema),
    taskTags: boundedRows(TaskTagSchema),
    pluginSettings: boundedRows(PluginSettingsSchema),
    appSettings: boundedRows(AppSettingSchema),
    chatMessages: boundedRows(ChatMessageSchema),
    templates: boundedRows(TemplateSchema),
    sections: boundedRows(SectionSchema),
    taskComments: boundedRows(TaskCommentSchema),
    taskActivity: boundedRows(TaskActivitySchema),
    taskRelations: boundedRows(TaskRelationSchema),
    dailyStats: boundedRows(DailyStatSchema),
    aiMemories: boundedRows(AiMemorySchema),
    reminderOccurrences: boundedRows(ReminderOccurrenceSchema),
    operationReceipts: boundedRows(OperationReceiptSchema),
    operationReceiptAuthority: OperationReceiptAuthoritySchema,
  })
  .strict();

const InventoryCount = NonnegativeSafeInteger.max(COMPLETE_BACKUP_MAX_RECORDS_PER_CATEGORY);
const CompleteBackupInventorySchema = z
  .object({
    tasks: InventoryCount,
    projects: InventoryCount,
    tags: InventoryCount,
    taskTags: InventoryCount,
    pluginSettings: InventoryCount,
    appSettings: InventoryCount,
    chatSessions: InventoryCount,
    chatMessages: InventoryCount,
    templates: InventoryCount,
    sections: InventoryCount,
    taskComments: InventoryCount,
    taskActivity: InventoryCount,
    taskRelations: InventoryCount,
    dailyStats: InventoryCount,
    aiMemories: InventoryCount,
    reminderOccurrences: InventoryCount,
    operationReceipts: InventoryCount,
    operationReceiptAuthorities: z.literal(1),
  })
  .strict();

const CompleteBackupProjectionSchema = z
  .object({
    exclusions: z
      .array(z.enum(COMPLETE_BACKUP_EXCLUSIONS))
      .length(COMPLETE_BACKUP_EXCLUSIONS.length),
    excludedAppSettingKeys: boundedRows(z.string().min(1)),
    normalizations: z
      .object({
        reminderDeliveryLeaseRemoved: z.boolean(),
        claimedReminderOccurrenceIds: boundedRows(z.string().min(1)),
        synthesizedChatMessageIds: NonnegativeSafeInteger,
      })
      .strict(),
  })
  .strict();

const CompleteBackupEnvelopeSchema = z
  .object({
    format: z.literal(COMPLETE_BACKUP_FORMAT),
    version: z.literal(COMPLETE_BACKUP_VERSION),
    createdAt: CanonicalTimestamp,
    data: CompleteBackupDataSchema,
    inventory: CompleteBackupInventorySchema,
    checksum: z.string().regex(SHA256_PATTERN),
    projection: CompleteBackupProjectionSchema,
  })
  .strict();

function isCurrentEncryptedCiphertext(value: string): boolean {
  if (!value.startsWith(ENCRYPTED_VALUE_PREFIX)) return false;
  const encoded = value.slice(ENCRYPTED_VALUE_PREFIX.length);
  if (
    encoded.length === 0 ||
    encoded.length % 4 !== 0 ||
    !CURRENT_CIPHERTEXT_PATTERN.test(encoded) ||
    /=[^=]|={3,}/.test(encoded)
  ) {
    return false;
  }
  const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
  const decodedBytes = (encoded.length / 4) * 3 - padding;
  // AES-GCM v2 stores a 12-byte IV, at least one ciphertext byte, and a 16-byte tag.
  return decodedBytes >= 29;
}

const RESERVED_RESTORE_APP_SETTING_KEY_SET = new Set<string>(
  COMPLETE_BACKUP_RESERVED_RESTORE_APP_SETTING_KEYS,
);

function shouldExcludeAppSetting(key: string): boolean {
  return (
    key === COMMUNITY_PLUGIN_TRUST_SETTING_KEY ||
    RESERVED_RESTORE_APP_SETTING_KEY_SET.has(key) ||
    pluginIdFromPermissionSettingKey(key) !== undefined ||
    (isSensitiveSettingKey(key) && !AI_SECRET_SETTING_KEYS.has(key))
  );
}

function assertAiSecretProjection(settings: readonly { key: string; value: string }[]): void {
  for (const setting of settings) {
    if (AI_SECRET_SETTING_KEYS.has(setting.key) && !isCurrentEncryptedCiphertext(setting.value)) {
      throw new CompleteBackupError(
        "Complete backup requires AI credentials to be re-saved with current enc:v2 encryption before capture",
        "BACKUP_AI_SECRET_INVALID",
      );
    }
  }
}

function storageSnapshotFromData(data: CompleteBackupData): StorageMigrationSnapshot {
  return {
    ...data,
    tasks: data.tasks.map((row) => ({ ...row })),
    projects: data.projects.map((row) => ({ ...row })),
    tags: data.tags.map((row) => ({ ...row })),
    taskTags: data.taskTags.map((row) => ({ ...row })),
    pluginSettings: data.pluginSettings.map((row) => ({ ...row })),
    appSettings: data.appSettings.map((row) => ({ ...row })),
    chatMessages: data.chatMessages.map((row) => ({ ...row })),
    templates: data.templates.map((row) => ({ ...row })),
    sections: data.sections.map((row) => ({ ...row })),
    taskComments: data.taskComments.map((row) => ({ ...row })),
    taskActivity: data.taskActivity.map((row) => ({ ...row })),
    taskRelations: data.taskRelations.map((row) => ({ ...row })),
    dailyStats: data.dailyStats.map((row) => ({ ...row })),
    aiMemories: data.aiMemories.map((row) => ({ ...row })),
    reminderOccurrences: data.reminderOccurrences.map((row) => ({ ...row })),
    operationReceipts: data.operationReceipts.map((row) => ({ ...row })),
    operationReceiptAuthority: { ...data.operationReceiptAuthority },
    pluginPermissions: [],
    reminderDeliveryLease: null,
    emptyChatSessions: [],
  };
}

export function completeBackupDataToStorageSnapshot(
  data: CompleteBackupData,
): StorageMigrationSnapshot {
  return storageSnapshotFromData(data);
}

export function assertCompleteBackupStorageSnapshot(snapshot: StorageMigrationSnapshot): void {
  if (
    snapshot.pluginPermissions.length > 0 ||
    snapshot.reminderDeliveryLease !== null ||
    snapshot.emptyChatSessions.length > 0 ||
    snapshot.reminderOccurrences.some(
      (row) => row.status === "claimed" || row.claimOwner !== null || row.claimExpiresAt !== null,
    ) ||
    snapshot.appSettings.some((row) => shouldExcludeAppSetting(row.key))
  ) {
    throw new CompleteBackupError(
      "Complete backup storage projection contains excluded or live runtime authority",
      "BACKUP_PROJECTION_INVALID",
    );
  }
  assertAiSecretProjection(snapshot.appSettings);
  assertStorageIntegrity(snapshot);
}

export function isCompleteBackupRestoreReadySnapshot(snapshot: StorageMigrationSnapshot): boolean {
  const reserved = RESERVED_RESTORE_APP_SETTING_KEY_SET;
  return (
    snapshot.tasks.length === 0 &&
    snapshot.projects.length === 0 &&
    snapshot.tags.length === 0 &&
    snapshot.taskTags.length === 0 &&
    snapshot.pluginSettings.length === 0 &&
    snapshot.appSettings.every((row) => reserved.has(row.key)) &&
    snapshot.chatMessages.length === 0 &&
    snapshot.pluginPermissions.length === 0 &&
    snapshot.templates.length === 0 &&
    snapshot.sections.length === 0 &&
    snapshot.taskComments.length === 0 &&
    snapshot.taskActivity.length === 0 &&
    snapshot.taskRelations.length === 0 &&
    snapshot.dailyStats.length === 0 &&
    snapshot.aiMemories.length === 0 &&
    snapshot.reminderOccurrences.length === 0 &&
    snapshot.reminderDeliveryLease === null &&
    snapshot.operationReceipts.length === 0 &&
    snapshot.operationReceiptAuthority.prunedThroughIssuedAt === 0 &&
    snapshot.emptyChatSessions.length === 0
  );
}

function dataFromStorageSnapshot(snapshot: StorageMigrationSnapshot): CompleteBackupData {
  const canonical = canonicalStorageSnapshotPayload(snapshot);
  if (canonical.chatMessages.some((row) => row.id === undefined)) {
    throw new CompleteBackupError(
      "Complete backup chat identities were not normalized",
      "BACKUP_INTEGRITY_INVALID",
    );
  }
  const { pluginPermissions: _permissions, reminderDeliveryLease: _lease, ...data } = canonical;
  return data as CompleteBackupData;
}

function inventoryFromStorageSnapshot(snapshot: StorageMigrationSnapshot): CompleteBackupInventory {
  const inventory = migrationInventory(snapshot);
  const {
    pluginPermissions: _permissions,
    reminderDeliveryLeases: _leases,
    ...projected
  } = inventory;
  return projected;
}

function assertStorageIntegrity(snapshot: StorageMigrationSnapshot): void {
  try {
    assertMigrationIntegrity(snapshot);
  } catch {
    throw new CompleteBackupError(
      "Complete backup record identities or references failed integrity validation",
      "BACKUP_INTEGRITY_INVALID",
    );
  }
}

function arraysEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function inventoriesEqual(left: CompleteBackupInventory, right: CompleteBackupInventory): boolean {
  const keys = Object.keys(left) as Array<keyof CompleteBackupInventory>;
  return keys.length === Object.keys(right).length && keys.every((key) => left[key] === right[key]);
}

function projectedCanonicalData(data: CompleteBackupData): CompleteBackupData {
  return dataFromStorageSnapshot(storageSnapshotFromData(data));
}

async function sha256(value: string): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new CompleteBackupError(
      "Complete backup checksum support is unavailable in this runtime",
      "BACKUP_CHECKSUM_INVALID",
    );
  }
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function completeBackupChecksum(data: CompleteBackupData): Promise<string> {
  return sha256(canonicalJson(projectedCanonicalData(data)));
}

function projectSnapshot(source: StorageMigrationSnapshot): {
  data: CompleteBackupData;
  inventory: CompleteBackupInventory;
  projection: CompleteBackupProjection;
} {
  assertAiSecretProjection(source.appSettings);
  let prepared: ReturnType<typeof prepareStorageSnapshot>;
  try {
    prepared = prepareStorageSnapshot(source);
  } catch {
    throw new CompleteBackupError(
      "Complete backup source records failed integrity validation",
      "BACKUP_INTEGRITY_INVALID",
    );
  }

  const snapshot = prepared.snapshot;
  const excludedAppSettingKeys = sortedUnique(
    snapshot.appSettings.filter((row) => shouldExcludeAppSetting(row.key)).map((row) => row.key),
  );
  snapshot.appSettings = snapshot.appSettings.filter((row) => !shouldExcludeAppSetting(row.key));

  const claimedReminderOccurrenceIds: string[] = [];
  snapshot.reminderOccurrences = snapshot.reminderOccurrences.map((row) => {
    if (row.status !== "claimed") return { ...row };
    claimedReminderOccurrenceIds.push(row.id);
    return {
      ...row,
      status: "pending" as const,
      claimOwner: null,
      claimExpiresAt: null,
    };
  });
  const reminderDeliveryLeaseRemoved = snapshot.reminderDeliveryLease !== null;
  snapshot.reminderDeliveryLease = null;
  snapshot.pluginPermissions = [];
  snapshot.emptyChatSessions = [];
  assertStorageIntegrity(snapshot);

  const data = dataFromStorageSnapshot(snapshot);
  return {
    data,
    inventory: inventoryFromStorageSnapshot(snapshot),
    projection: {
      exclusions: [...COMPLETE_BACKUP_EXCLUSIONS],
      excludedAppSettingKeys,
      normalizations: {
        reminderDeliveryLeaseRemoved,
        claimedReminderOccurrenceIds: claimedReminderOccurrenceIds.sort(),
        synthesizedChatMessageIds: prepared.synthesizedChatMessageIds,
      },
    },
  };
}

export interface CreateCompleteBackupOptions {
  createdAt?: string;
  maximumBytes?: number;
}

function maximumBytes(options?: { maximumBytes?: number }): number {
  const maximum = options?.maximumBytes ?? COMPLETE_BACKUP_MAX_UTF8_BYTES;
  if (!Number.isSafeInteger(maximum) || maximum <= 0 || maximum > COMPLETE_BACKUP_MAX_UTF8_BYTES) {
    throw new CompleteBackupError("Complete backup byte limit is invalid", "BACKUP_SIZE_INVALID");
  }
  return maximum;
}

function assertArtifactSize(value: string | Uint8Array, maximum: number): void {
  const bytes =
    typeof value === "string" ? new TextEncoder().encode(value).byteLength : value.byteLength;
  if (bytes === 0 || bytes > maximum) {
    throw new CompleteBackupError(
      "Complete backup artifact exceeds the bounded UTF-8 size limit",
      "BACKUP_SIZE_INVALID",
    );
  }
}

export async function createCompleteBackupEnvelope(
  source: StorageMigrationSnapshot,
  options: CreateCompleteBackupOptions = {},
): Promise<CompleteBackupEnvelope> {
  const createdAt = options.createdAt ?? new Date().toISOString();
  const createdAtTimestamp = Date.parse(createdAt);
  if (
    Number.isNaN(createdAtTimestamp) ||
    new Date(createdAtTimestamp).toISOString() !== createdAt
  ) {
    throw new CompleteBackupError(
      "Complete backup creation timestamp is invalid",
      "BACKUP_SCHEMA_INVALID",
    );
  }
  const projected = projectSnapshot(source);
  const maximum = maximumBytes(options);
  // Bound the projected payload before allocating checksum/envelope work around it.
  assertArtifactSize(canonicalJson(projected.data), maximum);
  const envelope: CompleteBackupEnvelope = {
    format: COMPLETE_BACKUP_FORMAT,
    version: COMPLETE_BACKUP_VERSION,
    createdAt,
    data: projected.data,
    inventory: projected.inventory,
    checksum: await completeBackupChecksum(projected.data),
    projection: projected.projection,
  };
  const validated = await validateCompleteBackup(envelope);
  assertArtifactSize(canonicalJson(validated), maximum);
  return validated;
}

export function serializeCompleteBackup(
  envelope: CompleteBackupEnvelope,
  options: { maximumBytes?: number } = {},
): string {
  const serialized = canonicalJson(envelope);
  assertArtifactSize(serialized, maximumBytes(options));
  return serialized;
}

function decodeArtifact(value: string | Uint8Array, maximum: number): string {
  assertArtifactSize(value, maximum);
  if (typeof value === "string") return value;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(value);
  } catch {
    throw new CompleteBackupError(
      "Complete backup artifact is not valid UTF-8",
      "BACKUP_UTF8_INVALID",
    );
  }
}

function parseJsonArtifact(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new CompleteBackupError(
      "Complete backup artifact is not valid JSON",
      "BACKUP_JSON_INVALID",
    );
  }
}

function assertProjectionPolicy(envelope: CompleteBackupEnvelope): void {
  if (!arraysEqual(envelope.projection.exclusions, COMPLETE_BACKUP_EXCLUSIONS)) {
    throw new CompleteBackupError(
      "Complete backup exclusion policy does not match this version",
      "BACKUP_PROJECTION_INVALID",
    );
  }
  const excludedKeys = envelope.projection.excludedAppSettingKeys;
  if (
    !arraysEqual(excludedKeys, sortedUnique(excludedKeys)) ||
    excludedKeys.some((key) => !shouldExcludeAppSetting(key)) ||
    envelope.data.appSettings.some((row) => shouldExcludeAppSetting(row.key)) ||
    envelope.projection.normalizations.synthesizedChatMessageIds > envelope.data.chatMessages.length
  ) {
    throw new CompleteBackupError(
      "Complete backup app-setting projection is invalid",
      "BACKUP_PROJECTION_INVALID",
    );
  }
  assertAiSecretProjection(envelope.data.appSettings);

  const normalizedIds = envelope.projection.normalizations.claimedReminderOccurrenceIds;
  const occurrenceById = new Map(envelope.data.reminderOccurrences.map((row) => [row.id, row]));
  if (
    !arraysEqual(normalizedIds, sortedUnique(normalizedIds)) ||
    normalizedIds.some((id) => occurrenceById.get(id)?.status !== "pending")
  ) {
    throw new CompleteBackupError(
      "Complete backup reminder normalization metadata is invalid",
      "BACKUP_PROJECTION_INVALID",
    );
  }
}

export async function validateCompleteBackup(value: unknown): Promise<CompleteBackupEnvelope> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const candidate = value as { format?: unknown; version?: unknown };
    if (
      candidate.format === COMPLETE_BACKUP_FORMAT &&
      candidate.version !== COMPLETE_BACKUP_VERSION
    ) {
      throw new CompleteBackupError(
        "Complete backup version is unsupported; refusing a future or downgraded schema",
        "BACKUP_VERSION_UNSUPPORTED",
      );
    }
  }

  const parsed = CompleteBackupEnvelopeSchema.safeParse(value);
  if (!parsed.success) {
    throw new CompleteBackupError(
      "Complete backup schema validation failed",
      "BACKUP_SCHEMA_INVALID",
    );
  }
  const envelope = parsed.data as CompleteBackupEnvelope;
  assertProjectionPolicy(envelope);
  const snapshot = storageSnapshotFromData(envelope.data);
  assertStorageIntegrity(snapshot);

  const expectedInventory = inventoryFromStorageSnapshot(snapshot);
  if (!inventoriesEqual(envelope.inventory, expectedInventory)) {
    throw new CompleteBackupError(
      "Complete backup inventory does not match projected records",
      "BACKUP_INVENTORY_INVALID",
    );
  }
  const expectedChecksum = await completeBackupChecksum(envelope.data);
  if (envelope.checksum !== expectedChecksum) {
    throw new CompleteBackupError(
      "Complete backup checksum does not match projected records",
      "BACKUP_CHECKSUM_INVALID",
    );
  }
  return envelope;
}

export function parseCompleteBackupArtifactJson(
  artifact: string | Uint8Array,
  options: { maximumBytes?: number } = {},
): unknown {
  const decoded = decodeArtifact(artifact, maximumBytes(options));
  return parseJsonArtifact(decoded);
}

export async function parseCompleteBackup(
  artifact: string | Uint8Array,
  options: { maximumBytes?: number } = {},
): Promise<CompleteBackupEnvelope> {
  return validateCompleteBackup(parseCompleteBackupArtifactJson(artifact, options));
}

export async function captureCompleteBackup(
  storage: IStorage,
  options: CreateCompleteBackupOptions = {},
): Promise<CompleteBackupEnvelope> {
  let snapshot: StorageMigrationSnapshot;
  try {
    snapshot = storage.captureCompleteBackupSnapshot();
  } catch (error) {
    if (error instanceof CompleteBackupError) throw error;
    throw new CompleteBackupError(
      "Complete backup capture failed before an artifact was created",
      "BACKUP_CAPTURE_FAILED",
    );
  }
  return createCompleteBackupEnvelope(snapshot, options);
}

export interface RestoreCompleteBackupOptions extends CompleteBackupSnapshotRestoreOptions {
  maximumBytes?: number;
}

export interface RestoreCompleteBackupResult extends MutationResult {
  envelope: CompleteBackupEnvelope;
}

/** Validate the complete artifact before entering the backend's atomic empty-target restore. */
export async function restoreCompleteBackup(
  storage: IStorage,
  artifact: string | Uint8Array,
  options: RestoreCompleteBackupOptions = {},
): Promise<RestoreCompleteBackupResult> {
  const envelope = await parseCompleteBackup(artifact, { maximumBytes: options.maximumBytes });
  const snapshot = storageSnapshotFromData(envelope.data);
  assertCompleteBackupStorageSnapshot(snapshot);
  try {
    const result = storage.restoreCompleteBackupSnapshot(snapshot, options);
    return { ...result, envelope };
  } catch (error) {
    if (error instanceof CompleteBackupError) throw error;
    throw new CompleteBackupError(
      "Complete backup restore failed atomically without exposing artifact content",
      "BACKUP_RESTORE_FAILED",
    );
  }
}
