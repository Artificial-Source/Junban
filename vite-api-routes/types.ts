import type { ViteDevServer } from "vite";
import type { IncomingMessage } from "node:http";
import type { AppServices } from "../src/bootstrap.js";
import {
  InvalidJsonBodyError as ApplicationInvalidJsonBodyError,
  RequestBodyTooLargeError as ApplicationRequestBodyTooLargeError,
} from "../src/application/operations.js";

export type GetServices = () => Promise<AppServices>;

export type RouteRegistrar = (server: ViteDevServer, getServices: GetServices) => void;

export class InvalidJsonBodyError extends ApplicationInvalidJsonBodyError {}

export class RequestBodyTooLargeError extends ApplicationRequestBodyTooLargeError {
  constructor(readonly maxBytes: number) {
    super();
  }
}

export const DEFAULT_JSON_BODY_LIMIT_BYTES = 10 * 1024 * 1024;

/** Parse the origin-form Connect URL once so route matching ignores its query. */
export function requestUrl(req: IncomingMessage): URL {
  const rawHost = req.headers?.host;
  const host = Array.isArray(rawHost) ? rawHost[0] : rawHost;
  try {
    return new URL(req.url ?? "/", `http://${host ?? "localhost"}`);
  } catch {
    return new URL((req.url ?? "/").split("?", 1)[0], "http://localhost");
  }
}

export function requestPathname(req: IncomingMessage): string {
  return requestUrl(req).pathname;
}

type ParseBodyOptions = {
  maxBytes?: number;
  allowEmpty?: boolean;
};

export function getBodyParseErrorStatus(err: unknown): 400 | 413 | null {
  if (err instanceof RequestBodyTooLargeError) return 413;
  if (err instanceof InvalidJsonBodyError) return 400;
  return null;
}

export function readBoundedBodyBytes(req: IncomingMessage, maxBytes: number): Promise<Uint8Array> {
  const rawLength = req.headers?.["content-length"];
  const contentLength = Array.isArray(rawLength) ? rawLength[0] : rawLength;
  if (contentLength && /^\d+$/.test(contentLength) && Number(contentLength) > maxBytes) {
    return Promise.reject(new RequestBodyTooLargeError(maxBytes));
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let rejected = false;
    req.on("data", (chunk: Buffer | Uint8Array | string) => {
      if (rejected) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.byteLength;
      if (bytes > maxBytes) {
        rejected = true;
        reject(new RequestBodyTooLargeError(maxBytes));
        return;
      }
      chunks.push(buffer);
    });
    req.on("end", () => {
      if (!rejected) resolve(Buffer.concat(chunks, bytes));
    });
    req.on("error", (err) => {
      if (!rejected) reject(err);
    });
  });
}

async function readBoundedBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return Buffer.from(await readBoundedBodyBytes(req, maxBytes)).toString("utf8");
}

/** Enforce Hono's body-limit precedence on mutation routes that do not parse JSON. */
export async function enforceBodyLimit(
  req: IncomingMessage,
  maxBytes = DEFAULT_JSON_BODY_LIMIT_BYTES,
): Promise<void> {
  await readBoundedBody(req, maxBytes);
}

export async function parseBody(
  req: IncomingMessage,
  maxBytesOrOptions: number | ParseBodyOptions = DEFAULT_JSON_BODY_LIMIT_BYTES,
): Promise<Record<string, unknown>> {
  const maxBytes =
    typeof maxBytesOrOptions === "number"
      ? maxBytesOrOptions
      : (maxBytesOrOptions.maxBytes ?? DEFAULT_JSON_BODY_LIMIT_BYTES);
  const allowEmpty =
    typeof maxBytesOrOptions === "number" ? true : (maxBytesOrOptions.allowEmpty ?? true);
  const body = await readBoundedBody(req, maxBytes);
  if (!body) {
    if (allowEmpty) return {};
    throw new InvalidJsonBodyError();
  }
  try {
    return JSON.parse(body) as Record<string, unknown>;
  } catch {
    throw new InvalidJsonBodyError();
  }
}
