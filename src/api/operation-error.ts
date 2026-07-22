import { normalizeOperationError, type OperationErrorCode } from "../application/operations.js";
import {
  POST_COMMIT_DURABILITY_ERROR_CODE,
  type PostCommitDurabilityErrorBody,
} from "../core/errors.js";

export const OPERATION_ERROR_HTTP_STATUS = {
  VALIDATION_ERROR: 400,
  INVALID_JSON: 400,
  INVALID_URL_ENCODING: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  MARKDOWN_VAULT_CAPACITY_EXCEEDED: 409,
  PAYLOAD_TOO_LARGE: 413,
  IDEMPOTENCY_OUTCOME_EXPIRED: 409,
  IDEMPOTENCY_OUTCOME_UNVERIFIABLE: 409,
  IDEMPOTENCY_CAPACITY_EXCEEDED: 503,
  COMPLETE_BACKUP_RESTORE_IN_PROGRESS: 503,
  RESTORE_RESTART_REQUIRED: 503,
  BACKUP_SIZE_INVALID: 413,
  BACKUP_UTF8_INVALID: 400,
  BACKUP_JSON_INVALID: 400,
  BACKUP_VERSION_UNSUPPORTED: 400,
  BACKUP_SCHEMA_INVALID: 400,
  BACKUP_PROJECTION_INVALID: 400,
  BACKUP_INTEGRITY_INVALID: 400,
  BACKUP_INVENTORY_INVALID: 400,
  BACKUP_CHECKSUM_INVALID: 400,
  BACKUP_AI_SECRET_INVALID: 400,
  BACKUP_TARGET_NOT_EMPTY: 409,
  BACKUP_AUTHORITY_UNVERIFIABLE: 409,
  BACKUP_CAPTURE_FAILED: 500,
  BACKUP_RESTORE_FAILED: 500,
  INTERNAL_ERROR: 500,
} as const satisfies Record<OperationErrorCode, number>;

export type OperationErrorHttpStatus = (typeof OPERATION_ERROR_HTTP_STATUS)[OperationErrorCode];

export interface OperationErrorEnvelope {
  error: string;
  code: OperationErrorCode;
  details?: unknown;
  committed?: false;
  retryable?: boolean;
}

export interface OperationErrorEnvelopeOptions {
  /** Task mutation transports return the exact known committed value for recovery. */
  includeCommittedValue?: boolean;
}

export interface AppliedPersistencePendingErrorBody extends PostCommitDurabilityErrorBody {
  hasCommittedValue: true;
  committedValue?: unknown;
}

/** Map a transport-neutral operation failure onto the canonical HTTP contract. */
export function operationErrorEnvelope(
  error: unknown,
  options: OperationErrorEnvelopeOptions = {},
): {
  status: OperationErrorHttpStatus | 503;
  body: OperationErrorEnvelope | PostCommitDurabilityErrorBody | AppliedPersistencePendingErrorBody;
} {
  if (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    (error as { code?: unknown }).code === POST_COMMIT_DURABILITY_ERROR_CODE
  ) {
    const base: PostCommitDurabilityErrorBody = {
      error:
        "message" in error && typeof error.message === "string"
          ? error.message
          : "Database persistence is pending",
      code: POST_COMMIT_DURABILITY_ERROR_CODE,
      committed: true,
      retryable: true,
    };
    const hasCommittedValue =
      "hasCommittedValue" in error &&
      (error as { hasCommittedValue?: unknown }).hasCommittedValue === true &&
      "committedValue" in error;
    return {
      status: 503,
      body:
        options.includeCommittedValue && hasCommittedValue
          ? {
              ...base,
              hasCommittedValue: true as const,
              ...((error as { committedValue: unknown }).committedValue === undefined
                ? {}
                : { committedValue: (error as { committedValue: unknown }).committedValue }),
            }
          : base,
    };
  }

  const normalized = normalizeOperationError(error);
  return {
    status: OPERATION_ERROR_HTTP_STATUS[normalized.code],
    body: {
      error: normalized.message,
      code: normalized.code,
      ...(normalized.details === undefined ? {} : { details: normalized.details }),
      ...(normalized.committed === undefined ? {} : { committed: normalized.committed }),
      ...(normalized.retryable === undefined ? {} : { retryable: normalized.retryable }),
    },
  };
}
