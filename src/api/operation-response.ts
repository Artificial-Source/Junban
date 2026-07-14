import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { InvalidJsonBodyError } from "../application/operations.js";
import { operationErrorEnvelope } from "./operation-error.js";

/** Mark only failures from this explicit request-body parse boundary as INVALID_JSON. */
export async function operationJsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json<unknown>();
  } catch {
    throw new InvalidJsonBodyError();
  }
}

export async function operationResponse<T>(
  c: Context,
  operation: () => Promise<T>,
  successStatus: ContentfulStatusCode | 204 = 200,
  options: { includeCommittedValue?: boolean } = {},
): Promise<Response> {
  try {
    const value = await operation();
    if (successStatus === 204) return c.body(null, 204);
    return c.json(value, successStatus as ContentfulStatusCode);
  } catch (error) {
    const { status, body } = operationErrorEnvelope(error, options);
    return c.json(body, status);
  }
}
