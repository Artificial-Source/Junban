import type { ServerResponse } from "node:http";
import {
  createApplicationOperations,
  type ApplicationOperations,
} from "../src/application/operations.js";
import { operationErrorEnvelope } from "../src/api/operation-error.js";
import type { GetServices } from "./types.js";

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

/** Resolve Vite services inside canonical handling so bootstrap failures use the same envelope. */
export function applicationOperationResponse<T>(
  res: ServerResponse,
  getServices: GetServices,
  operation: (operations: ApplicationOperations) => Promise<T>,
  successStatus = 200,
): Promise<void> {
  return operationResponse(
    res,
    async () => operation(createApplicationOperations(await getServices())),
    successStatus,
  );
}
