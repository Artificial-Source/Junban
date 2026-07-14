import type { IncomingMessage, ServerResponse } from "node:http";
import type { ViteDevServer } from "vite";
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

export function sendCanonicalError(res: ServerResponse, error: unknown): void {
  if (res.writableEnded) return;
  if (res.headersSent) {
    res.end();
    return;
  }
  const { status, body } = operationErrorEnvelope(error);
  sendJson(res, status, body);
}

export async function operationResponse<T>(
  res: ServerResponse,
  operation: () => Promise<T>,
  successStatus = 200,
  options: { includeCommittedValue?: boolean } = {},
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
    if (options.includeCommittedValue) {
      const { status, body } = operationErrorEnvelope(error, options);
      sendJson(res, status, body);
      return;
    }
    sendCanonicalError(res, error);
  }
}

export type ViteAsyncRouteHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  next: (error?: unknown) => void,
) => void | Promise<void>;

/**
 * Connect does not consume a returned promise. Attach rejection handling while
 * still on the synchronous middleware stack so bootstrap and handler failures
 * always terminate with a masked canonical response.
 */
export function useCanonicalAsyncRoutes(
  server: ViteDevServer,
): (handler: ViteAsyncRouteHandler) => void {
  return (handler) => {
    server.middlewares.use((req, res, next) => {
      try {
        const pending = handler(req, res, next);
        if (pending) {
          // Returning remains useful to test/alternate Connect harnesses; the
          // catch is attached synchronously for real Connect, which ignores it.
          return pending.catch((error: unknown) => sendCanonicalError(res, error));
        }
      } catch (error) {
        sendCanonicalError(res, error);
      }
    });
  };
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
