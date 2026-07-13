import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { operationErrorEnvelope } from "../application/operations.js";

export async function operationResponse<T>(
  c: Context,
  operation: () => Promise<T>,
  successStatus: ContentfulStatusCode | 204 = 200,
): Promise<Response> {
  try {
    const value = await operation();
    if (successStatus === 204) return c.body(null, 204);
    return c.json(value, successStatus as ContentfulStatusCode);
  } catch (error) {
    const { status, body } = operationErrorEnvelope(error);
    return c.json(body, status);
  }
}
