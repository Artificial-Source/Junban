import type { ViteDevServer } from "vite";
import type { IncomingMessage } from "node:http";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type GetServices = () => Promise<any>;

export type RouteRegistrar = (server: ViteDevServer, getServices: GetServices) => void;

export class InvalidJsonBodyError extends Error {
  constructor() {
    super("Invalid JSON in request body");
    this.name = "InvalidJsonBodyError";
  }
}

export class RequestBodyTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Request body too large (max ${Math.floor(maxBytes / 1024 / 1024)}MB)`);
    this.name = "RequestBodyTooLargeError";
  }
}

export const DEFAULT_JSON_BODY_LIMIT_BYTES = 10 * 1024 * 1024;

export function getBodyParseErrorStatus(err: unknown): 400 | 413 | null {
  if (err instanceof RequestBodyTooLargeError) return 413;
  if (err instanceof InvalidJsonBodyError) return 400;
  return null;
}

export function parseBody(
  req: IncomingMessage,
  maxBytes = DEFAULT_JSON_BODY_LIMIT_BYTES,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let body = "";
    let bytes = 0;
    let rejected = false;
    req.on("data", (chunk: Buffer) => {
      if (rejected) return;
      bytes += chunk.byteLength;
      if (bytes > maxBytes) {
        rejected = true;
        reject(new RequestBodyTooLargeError(maxBytes));
        return;
      }
      body += chunk;
    });
    req.on("end", () => {
      if (rejected) return;
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new InvalidJsonBodyError());
      }
    });
    req.on("error", (err) => {
      if (!rejected) reject(err);
    });
  });
}
