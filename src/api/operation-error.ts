import { normalizeOperationError, type OperationErrorCode } from "../application/operations.js";

export const OPERATION_ERROR_HTTP_STATUS = {
  VALIDATION_ERROR: 400,
  INVALID_JSON: 400,
  INVALID_URL_ENCODING: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  INTERNAL_ERROR: 500,
} as const satisfies Record<OperationErrorCode, number>;

export type OperationErrorHttpStatus = (typeof OPERATION_ERROR_HTTP_STATUS)[OperationErrorCode];

export interface OperationErrorEnvelope {
  error: string;
  code: OperationErrorCode;
  details?: unknown;
}

/** Map a transport-neutral operation failure onto the canonical HTTP contract. */
export function operationErrorEnvelope(error: unknown): {
  status: OperationErrorHttpStatus;
  body: OperationErrorEnvelope;
} {
  const normalized = normalizeOperationError(error);
  return {
    status: OPERATION_ERROR_HTTP_STATUS[normalized.code],
    body: {
      error: normalized.message,
      code: normalized.code,
      ...(normalized.details === undefined ? {} : { details: normalized.details }),
    },
  };
}
