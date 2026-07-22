import { z } from "zod";
import {
  COMPLETE_BACKUP_MAX_RECORDS_PER_CATEGORY,
  COMPLETE_BACKUP_RESTORE_AUTHORITY_APP_SETTING_KEY,
  CompleteBackupError,
  captureCompleteBackup,
  completeBackupDataToStorageSnapshot,
  parseCompleteBackupArtifactJson,
  serializeCompleteBackup,
  validateCompleteBackup,
  type CompleteBackupInventory,
} from "../storage/complete-backup.js";
import type { CompleteBackupSnapshotRestoreOptions, IStorage } from "../storage/interface.js";
import { canonicalJson } from "../storage/storage-snapshot.js";
import { OPERATION_IDENTITY_MAX_FUTURE_SKEW_MS, parseOperationIdentity } from "../utils/ids.js";
import {
  applicationMutationOptionsFromIdempotencyKey,
  ApplicationOperationError,
  type OperationErrorCode,
} from "./operations.js";
import { CompleteBackupRuntimeBarrier } from "./complete-backup-runtime.js";

export const COMPLETE_BACKUP_RESTORE_OPERATION = "complete-backup-restore" as const;
export const COMPLETE_BACKUP_RESTORE_AUTHORITY_FORMAT =
  "junban-complete-backup-restore-authority" as const;
export const COMPLETE_BACKUP_RESTORE_AUTHORITY_VERSION = 1 as const;
export const COMPLETE_BACKUP_RESTORE_RESULT_FORMAT =
  "junban-complete-backup-restore-result" as const;

const SHA256_PATTERN = /^[a-f\d]{64}$/;
const COMPLETE_BACKUP_RESTORE_AUTHORITY_MAX_CHARS = 64 * 1024;
const CanonicalTimestamp = z
  .string()
  .max(40)
  .refine((value) => {
    const timestamp = Date.parse(value);
    return !Number.isNaN(timestamp) && new Date(timestamp).toISOString() === value;
  });
const InventoryCount = z.number().int().min(0).max(COMPLETE_BACKUP_MAX_RECORDS_PER_CATEGORY);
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

const CompleteBackupRestoreCommittedResultSchema = z
  .object({
    format: z.literal(COMPLETE_BACKUP_RESTORE_RESULT_FORMAT),
    version: z.literal(COMPLETE_BACKUP_RESTORE_AUTHORITY_VERSION),
    operation: z.literal(COMPLETE_BACKUP_RESTORE_OPERATION),
    identity: z.string().max(200),
    artifactChecksum: z.string().regex(SHA256_PATTERN),
    inventory: CompleteBackupInventorySchema,
    committedAt: CanonicalTimestamp,
  })
  .strict();

const CompleteBackupRestoreAuthoritySchema = z
  .object({
    format: z.literal(COMPLETE_BACKUP_RESTORE_AUTHORITY_FORMAT),
    version: z.literal(COMPLETE_BACKUP_RESTORE_AUTHORITY_VERSION),
    committedResult: CompleteBackupRestoreCommittedResultSchema,
  })
  .strict();

export interface CompleteBackupRestoreCommittedResult {
  format: typeof COMPLETE_BACKUP_RESTORE_RESULT_FORMAT;
  version: typeof COMPLETE_BACKUP_RESTORE_AUTHORITY_VERSION;
  operation: typeof COMPLETE_BACKUP_RESTORE_OPERATION;
  identity: string;
  artifactChecksum: string;
  inventory: CompleteBackupInventory;
  committedAt: string;
}

export interface CompleteBackupRestoreResult {
  status: "applied" | "replayed";
  restartRequired: boolean;
  result: CompleteBackupRestoreCommittedResult;
}

export interface CompleteBackupRestoreAuthority {
  format: typeof COMPLETE_BACKUP_RESTORE_AUTHORITY_FORMAT;
  version: typeof COMPLETE_BACKUP_RESTORE_AUTHORITY_VERSION;
  committedResult: CompleteBackupRestoreCommittedResult;
}

export interface CompleteBackupApplicationServiceOptions {
  runtime?: CompleteBackupRuntimeBarrier;
  prepareRestore?: () => void | Promise<void>;
  cancelRestorePreparation?: () => void | Promise<void>;
  now?: () => string;
  /** Deterministic backend characterization only; transports never supply this. */
  restoreOptions?: Pick<CompleteBackupSnapshotRestoreOptions, "onRecordRestored">;
}

function backupOperationError(error: CompleteBackupError): ApplicationOperationError {
  return new ApplicationOperationError(error.code as OperationErrorCode, error.message, undefined, {
    committed: false,
    retryable: ["BACKUP_CAPTURE_FAILED", "BACKUP_RESTORE_FAILED"].includes(error.code),
  });
}

function failClosedAuthority(): never {
  throw new ApplicationOperationError(
    "BACKUP_AUTHORITY_UNVERIFIABLE",
    "Complete backup restore authority is malformed or unverifiable",
    undefined,
    { committed: false, retryable: false },
  );
}

export function parseCompleteBackupRestoreAuthority(row: {
  value: string;
  updatedAt: string;
}): CompleteBackupRestoreAuthority {
  if (row.value.length > COMPLETE_BACKUP_RESTORE_AUTHORITY_MAX_CHARS) {
    return failClosedAuthority();
  }
  let value: unknown;
  try {
    value = JSON.parse(row.value) as unknown;
  } catch {
    return failClosedAuthority();
  }
  const parsed = CompleteBackupRestoreAuthoritySchema.safeParse(value);
  if (!parsed.success) return failClosedAuthority();

  const authority = parsed.data as CompleteBackupRestoreAuthority;
  const result = authority.committedResult;
  const identity = parseOperationIdentity(result.identity);
  const committedAt = Date.parse(result.committedAt);
  if (
    !identity ||
    result.committedAt !== row.updatedAt ||
    identity.issuedAt > committedAt + OPERATION_IDENTITY_MAX_FUTURE_SKEW_MS
  ) {
    return failClosedAuthority();
  }
  return authority;
}

function requiredRestoreIdentity(raw: string | string[] | undefined): string {
  const mutation = applicationMutationOptionsFromIdempotencyKey(raw);
  if (!mutation?.idempotencyKey) {
    throw new ApplicationOperationError(
      "VALIDATION_ERROR",
      "Idempotency-Key is required for complete backup restore",
      undefined,
      { committed: false, retryable: false },
    );
  }
  return mutation.idempotencyKey;
}

function canonicalNow(now: () => string): string {
  const value = now();
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp) || new Date(timestamp).toISOString() !== value) {
    throw new ApplicationOperationError(
      "INTERNAL_ERROR",
      "Complete backup restore timestamp authority is unavailable",
      undefined,
      { committed: false },
    );
  }
  return value;
}

function assertReceiptAuthorityWithinRestoreClock(
  data: Awaited<ReturnType<typeof validateCompleteBackup>>["data"],
  committedAt: string,
): void {
  const latestPermittedIssuedAt = Date.parse(committedAt) + OPERATION_IDENTITY_MAX_FUTURE_SKEW_MS;
  if (
    data.operationReceiptAuthority.prunedThroughIssuedAt > latestPermittedIssuedAt ||
    data.operationReceipts.some((receipt) => receipt.issuedAt > latestPermittedIssuedAt)
  ) {
    throw new CompleteBackupError(
      "Complete backup contains future-dated mutation authority",
      "BACKUP_SCHEMA_INVALID",
    );
  }
}

export function assertCompleteBackupJsonContentType(raw: string | string[] | undefined): void {
  const value = Array.isArray(raw) ? (raw.length === 1 ? raw[0] : "") : (raw ?? "");
  const [mediaType, ...parameters] = value.split(";").map((part) => part.trim().toLowerCase());
  const parametersAreCanonical =
    parameters.length <= 1 &&
    parameters.every(
      (parameter) => parameter === "charset=utf-8" || parameter === 'charset="utf-8"',
    );
  if (mediaType !== "application/json" || !parametersAreCanonical) {
    throw new ApplicationOperationError(
      "VALIDATION_ERROR",
      "Content-Type must be application/json encoded as UTF-8",
      undefined,
      { committed: false, retryable: false },
    );
  }
}

export const COMPLETE_BACKUP_SENSITIVE_RESPONSE_HEADERS = {
  "Cache-Control": "no-store",
  Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff",
} as const;

/** Browser-neutral complete-backup application authority. */
export class CompleteBackupApplicationService {
  readonly runtime: CompleteBackupRuntimeBarrier;
  private readonly prepareRestore: () => void | Promise<void>;
  private readonly cancelRestorePreparation: () => void | Promise<void>;
  private readonly now: () => string;
  private readonly restoreOptions: CompleteBackupApplicationServiceOptions["restoreOptions"];
  private restoreTail: Promise<void> = Promise.resolve();

  constructor(
    private readonly storage: IStorage,
    options: CompleteBackupApplicationServiceOptions = {},
  ) {
    this.runtime = options.runtime ?? new CompleteBackupRuntimeBarrier();
    this.prepareRestore = options.prepareRestore ?? (() => undefined);
    this.cancelRestorePreparation = options.cancelRestorePreparation ?? (() => undefined);
    this.now = options.now ?? (() => new Date().toISOString());
    this.restoreOptions = options.restoreOptions;
  }

  isRestoreReady(): boolean {
    this.runtime.assertRequestAvailable();
    return this.storage.isCompleteBackupRestoreReady();
  }

  async exportArtifact(): Promise<string> {
    this.runtime.assertRequestAvailable();
    try {
      return serializeCompleteBackup(await captureCompleteBackup(this.storage));
    } catch (error) {
      if (error instanceof CompleteBackupError) throw backupOperationError(error);
      throw error;
    }
  }

  async restoreArtifact(
    artifact: string | Uint8Array,
    rawIdentity: string | string[] | undefined,
  ): Promise<CompleteBackupRestoreResult> {
    let parsedArtifact: unknown;
    try {
      // Match mutation-route precedence: bytes, UTF-8, and JSON syntax precede
      // operation identity; strict schema/checksum validation follows identity.
      parsedArtifact = parseCompleteBackupArtifactJson(artifact);
    } catch (error) {
      if (error instanceof CompleteBackupError) throw backupOperationError(error);
      throw error;
    }
    const identity = requiredRestoreIdentity(rawIdentity);

    let envelope: Awaited<ReturnType<typeof validateCompleteBackup>>;
    try {
      envelope = await validateCompleteBackup(parsedArtifact);
    } catch (error) {
      if (error instanceof CompleteBackupError) throw backupOperationError(error);
      throw error;
    }

    const execute = async (): Promise<CompleteBackupRestoreResult> =>
      this.restoreValidated(envelope, identity);
    const result = this.restoreTail.then(execute, execute);
    this.restoreTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private readAuthority(): CompleteBackupRestoreAuthority | null {
    try {
      const row = this.storage.getAppSetting(COMPLETE_BACKUP_RESTORE_AUTHORITY_APP_SETTING_KEY);
      return row ? parseCompleteBackupRestoreAuthority(row) : null;
    } catch (error) {
      if (error instanceof ApplicationOperationError) throw error;
      return failClosedAuthority();
    }
  }

  private replayIfAuthorized(
    identity: string,
    artifactChecksum: string,
    inventory: CompleteBackupInventory,
  ): CompleteBackupRestoreResult | null {
    const authority = this.readAuthority();
    if (!authority) return null;
    const committed = authority.committedResult;
    if (committed.identity !== identity) return null;
    if (committed.artifactChecksum !== artifactChecksum) {
      throw new ApplicationOperationError(
        "CONFLICT",
        "Complete backup restore identity was reused with a different artifact checksum",
        undefined,
        { committed: false, retryable: false },
      );
    }
    if (canonicalJson(committed.inventory) !== canonicalJson(inventory)) {
      return failClosedAuthority();
    }
    return {
      status: "replayed",
      restartRequired: this.runtime.restartRequired,
      result: committed,
    };
  }

  private async restoreValidated(
    envelope: Awaited<ReturnType<typeof validateCompleteBackup>>,
    identity: string,
  ): Promise<CompleteBackupRestoreResult> {
    const replay = this.replayIfAuthorized(identity, envelope.checksum, envelope.inventory);
    if (replay) return replay;

    let restoreReady: boolean;
    try {
      restoreReady = this.storage.isCompleteBackupRestoreReady();
    } catch (error) {
      if (error instanceof CompleteBackupError) throw backupOperationError(error);
      throw backupOperationError(
        new CompleteBackupError(
          "Complete backup restore target readiness could not be verified",
          "BACKUP_RESTORE_FAILED",
        ),
      );
    }
    if (!restoreReady) {
      throw backupOperationError(
        new CompleteBackupError(
          "Complete backup restore target is not empty",
          "BACKUP_TARGET_NOT_EMPTY",
        ),
      );
    }

    this.runtime.beginRestore();
    let storageRestoreEntered = false;
    try {
      await this.prepareRestore();
      this.runtime.sealWrites();

      const committedAt = canonicalNow(this.now);
      assertReceiptAuthorityWithinRestoreClock(envelope.data, committedAt);
      const committedResult: CompleteBackupRestoreCommittedResult = {
        format: COMPLETE_BACKUP_RESTORE_RESULT_FORMAT,
        version: COMPLETE_BACKUP_RESTORE_AUTHORITY_VERSION,
        operation: COMPLETE_BACKUP_RESTORE_OPERATION,
        identity,
        artifactChecksum: envelope.checksum,
        inventory: envelope.inventory,
        committedAt,
      };
      const authority: CompleteBackupRestoreAuthority = {
        format: COMPLETE_BACKUP_RESTORE_AUTHORITY_FORMAT,
        version: COMPLETE_BACKUP_RESTORE_AUTHORITY_VERSION,
        committedResult,
      };
      const snapshot = completeBackupDataToStorageSnapshot(envelope.data);
      storageRestoreEntered = true;
      this.storage.restoreCompleteBackupSnapshot(snapshot, {
        ...this.restoreOptions,
        restoreAuthority: {
          key: COMPLETE_BACKUP_RESTORE_AUTHORITY_APP_SETTING_KEY,
          value: canonicalJson(authority),
          updatedAt: committedAt,
        },
      });
      this.runtime.commitRestore();
      return { status: "applied", restartRequired: true, result: committedResult };
    } catch (error) {
      try {
        await this.cancelRestorePreparation();
        this.runtime.cancelRestore();
      } catch {
        this.runtime.failClosed();
        throw new ApplicationOperationError(
          "INTERNAL_ERROR",
          "Complete backup restore recovery failed; restart Junban before continuing",
          { restartRequired: true },
          { committed: false, retryable: false },
        );
      }
      if (error instanceof ApplicationOperationError) throw error;
      if (error instanceof CompleteBackupError) throw backupOperationError(error);
      if (storageRestoreEntered) {
        throw backupOperationError(
          new CompleteBackupError(
            "Complete backup restore failed atomically without exposing artifact content",
            "BACKUP_RESTORE_FAILED",
          ),
        );
      }
      throw new ApplicationOperationError(
        "INTERNAL_ERROR",
        "Complete backup restore preparation failed before storage commit",
        undefined,
        { committed: false, retryable: true },
      );
    }
  }
}
