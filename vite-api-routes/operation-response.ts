import type { ServerResponse } from "node:http";
import { operationErrorEnvelope } from "../src/application/operations.js";

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

export async function operationResponse<T>(
  res: ServerResponse,
  operation: () => Promise<T>,
  successStatus = 200,
): Promise<void> {
  try {
    const value = await operation();
    res.statusCode = successStatus;
    if (successStatus === 204) {
      res.end();
      return;
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(value));
  } catch (error) {
    const { status, body } = operationErrorEnvelope(error);
    sendJson(res, status, body);
  }
}
