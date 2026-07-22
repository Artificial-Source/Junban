export const MARKDOWN_VAULT_CAPACITY_ERROR_CODE = "MARKDOWN_VAULT_CAPACITY_EXCEEDED" as const;
export const COMPLETE_BACKUP_RESTORE_IN_PROGRESS_ERROR_CODE =
  "COMPLETE_BACKUP_RESTORE_IN_PROGRESS" as const;
export const RESTORE_RESTART_REQUIRED_ERROR_CODE = "RESTORE_RESTART_REQUIRED" as const;

export type DomainErrorCode =
  | "NOT_FOUND"
  | "VALIDATION_ERROR"
  | "CONFLICT"
  | typeof MARKDOWN_VAULT_CAPACITY_ERROR_CODE
  | typeof COMPLETE_BACKUP_RESTORE_IN_PROGRESS_ERROR_CODE
  | typeof RESTORE_RESTART_REQUIRED_ERROR_CODE;

export class NotFoundError extends Error {
  readonly code = "NOT_FOUND" as const;

  constructor(entity: string, id: string) {
    super(`${entity} not found: ${id}`);
    this.name = "NotFoundError";
  }
}

export class ValidationError extends Error {
  readonly code = "VALIDATION_ERROR" as const;

  constructor(
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ValidationError";
  }
}

export class ConflictError extends Error {
  readonly code = "CONFLICT" as const;

  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

export class CompleteBackupRestoreInProgressError extends Error {
  readonly code = COMPLETE_BACKUP_RESTORE_IN_PROGRESS_ERROR_CODE;
  readonly details = { restartRequired: false } as const;
  readonly committed = false;
  readonly retryable = true;

  constructor() {
    super("Complete backup restore is in progress; retry after the restore attempt completes");
    this.name = "CompleteBackupRestoreInProgressError";
  }
}

export class RestoreRestartRequiredError extends Error {
  readonly code = RESTORE_RESTART_REQUIRED_ERROR_CODE;
  readonly details = { restartRequired: true } as const;
  readonly committed = false;
  readonly retryable = false;

  constructor() {
    super("Complete backup restore committed; restart Junban before using the application again");
    this.name = "RestoreRestartRequiredError";
  }
}

export class StorageError extends Error {
  constructor(operation: string, cause?: Error) {
    super(`Storage operation failed: ${operation}${cause ? ` — ${cause.message}` : ""}`);
    this.name = "StorageError";
    if (cause) this.cause = cause;
  }
}

/** A Markdown write was rejected before commit to keep vault scans inside the supported budget. */
export class MarkdownVaultCapacityError extends StorageError {
  readonly code = MARKDOWN_VAULT_CAPACITY_ERROR_CODE;

  constructor(
    readonly recognizedFiles: number,
    readonly ceiling: number,
    readonly projectedRecognizedFiles = recognizedFiles,
  ) {
    const state =
      recognizedFiles > ceiling
        ? `contains ${recognizedFiles.toLocaleString("en-US")} user-recognized Junban files, above the supported ${ceiling.toLocaleString("en-US")}-file ceiling`
        : `has ${recognizedFiles.toLocaleString("en-US")} user-recognized Junban files and this write would reach ${projectedRecognizedFiles.toLocaleString("en-US")}, above the supported ${ceiling.toLocaleString("en-US")}-file ceiling`;
    super(
      `Markdown vault ${state}. No files were changed; the vault remains readable. Migrate all persisted records with "junban storage migrate --source <vault> --destination <new-sqlite-path>".`,
    );
    this.name = "MarkdownVaultCapacityError";
  }
}

export type PersistencePublicationState = "pre-publication" | "published" | "ambiguous";

/**
 * Classifies where a whole-image persistence attempt failed. Callers may roll
 * back in-memory state only for `pre-publication`; unknown failures are
 * deliberately treated as ambiguous.
 */
export class PersistenceBoundaryError extends Error {
  constructor(
    message: string,
    readonly publication: PersistencePublicationState,
    options: { cause?: unknown } = {},
  ) {
    super(message, options);
    this.name = "PersistenceBoundaryError";
  }
}

export function getPersistencePublicationState(error: unknown): PersistencePublicationState {
  let candidate: unknown = error;
  const seen = new Set<unknown>();
  while (candidate && !seen.has(candidate)) {
    seen.add(candidate);
    if (
      typeof candidate === "object" &&
      "publication" in candidate &&
      ["pre-publication", "published", "ambiguous"].includes(
        String((candidate as { publication?: unknown }).publication),
      )
    ) {
      return (candidate as { publication: PersistencePublicationState }).publication;
    }
    candidate =
      typeof candidate === "object" && "cause" in candidate
        ? (candidate as { cause?: unknown }).cause
        : undefined;
  }
  return "ambiguous";
}

export const PUBLISHED_DURABILITY_UNCONFIRMED_ERROR_CODE =
  "PUBLISHED_DURABILITY_UNCONFIRMED" as const;

/**
 * A complete migration database was atomically published, but the destination
 * directory could not be synced. The destination must remain in place; the
 * retained authenticated migration state is the only safe retry authority.
 */
export class PublishedDurabilityUnconfirmedError extends Error {
  readonly code = PUBLISHED_DURABILITY_UNCONFIRMED_ERROR_CODE;
  readonly published = true;
  readonly durabilityConfirmed = false;
  readonly retryable = true;

  constructor(
    readonly destination: string,
    cause: unknown,
  ) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(
      `Migration published ${destination}, but destination-directory durability is unconfirmed: ${detail}. Leave the destination and retained migration state intact, then run "junban storage migrate --destination ${destination} --verify".`,
      { cause },
    );
    this.name = "PublishedDurabilityUnconfirmedError";
  }
}

export const POST_COMMIT_DURABILITY_ERROR_CODE = "POST_COMMIT_DURABILITY_FAILED" as const;

/**
 * The storage transaction committed to the active runtime, but its external
 * durability hook failed. This is distinct from a transaction/rollback error:
 * retrying the same service mutation retries persistence without writing again.
 */
export class PostCommitDurabilityError extends Error {
  readonly code = POST_COMMIT_DURABILITY_ERROR_CODE;
  readonly committed = true;
  readonly retryable = true;
  readonly retryDurability?: () => Promise<void>;
  readonly hasCommittedValue: boolean;
  readonly committedValue?: unknown;

  constructor(
    cause: unknown,
    /** Retries only the retained durability boundary, never the storage mutation. */
    retryDurability?: () => Promise<void>,
    /** Pass a third argument (including explicit undefined for void) only when exact. */
    ...committedValue: [] | [unknown]
  ) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(
      `Your change is pending because Junban could not save it to disk: ${detail}. Check free disk space and file permissions, then retry; retrying will not duplicate the change.`,
    );
    this.name = "PostCommitDurabilityError";
    this.cause = cause;
    this.retryDurability = retryDurability;
    this.hasCommittedValue = committedValue.length === 1;
    // Committed results may contain task content. Keep them available to the
    // caller without allowing generic diagnostic serialization to expose them.
    if (this.hasCommittedValue) {
      Object.defineProperty(this, "committedValue", {
        value: committedValue[0],
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
  }
}

export interface PostCommitDurabilityErrorBody {
  error: string;
  code: typeof POST_COMMIT_DURABILITY_ERROR_CODE;
  committed: true;
  retryable: true;
}

export function postCommitDurabilityErrorBody(
  error: PostCommitDurabilityError,
): PostCommitDurabilityErrorBody {
  return {
    error: error.message,
    code: error.code,
    committed: error.committed,
    retryable: error.retryable,
  };
}
