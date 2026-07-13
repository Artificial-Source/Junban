export type DomainErrorCode = "NOT_FOUND" | "VALIDATION_ERROR" | "CONFLICT";

export class NotFoundError extends Error {
  readonly code = "NOT_FOUND" as const;

  constructor(entity: string, id: string) {
    super(`${entity} not found: ${id}`);
    this.name = "NotFoundError";
  }
}

export class ValidationError extends Error {
  readonly code = "VALIDATION_ERROR" as const;

  constructor(message: string) {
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

export class StorageError extends Error {
  constructor(operation: string, cause?: Error) {
    super(`Storage operation failed: ${operation}${cause ? ` — ${cause.message}` : ""}`);
    this.name = "StorageError";
    if (cause) this.cause = cause;
  }
}
