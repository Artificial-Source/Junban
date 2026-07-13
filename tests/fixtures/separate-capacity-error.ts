import { MARKDOWN_VAULT_CAPACITY_ERROR_CODE } from "../../src/core/errors.js";

/** Simulates an error class created by a separately instantiated SSR module. */
export class SeparateMarkdownCapacityError extends Error {
  readonly code = MARKDOWN_VAULT_CAPACITY_ERROR_CODE;
}
