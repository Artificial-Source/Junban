import type { IncomingMessage, ServerResponse } from "node:http";
import type { ViteDevServer } from "vite";
import { isAllowedHostHeader } from "../src/config/api-exposure.js";
import type { Env } from "../src/config/env.js";
import { hasValidApiToken } from "../src/api/local-auth.js";

const REMOVED_LOCAL_SESSION_PATH = "/api/session-token";

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json");
  for (const [name, value] of Object.entries(headers)) {
    res.setHeader(name, value);
  }
  res.end(JSON.stringify(body));
}

function getPathname(req: IncomingMessage): string {
  const host = Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host;
  try {
    return new URL(req.url ?? "/", `http://${host ?? "localhost"}`).pathname;
  } catch {
    return req.url?.split("?", 1)[0] ?? "/";
  }
}

function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

export function registerApiSecurityMiddleware(
  server: ViteDevServer,
  env: Pick<Env, "API_HOST" | "API_ALLOWED_HOSTS" | "API_ALLOWED_ORIGINS" | "API_TOKEN">,
): void {
  server.middlewares.use((req, res, next) => {
    const pathname = getPathname(req);
    if (!isApiPath(pathname)) return next();

    const host = Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host;
    if (!isAllowedHostHeader(host, env)) {
      sendJson(res, 403, { error: "Invalid Host header" });
      return;
    }

    if (req.method === "OPTIONS" || pathname === "/api/health") return next();

    if (!hasValidApiToken(req.headers, env.API_TOKEN)) {
      sendJson(res, 401, { error: "Unauthorized" }, { "WWW-Authenticate": "Bearer" });
      return;
    }

    // Keep the removed bootstrap path from falling through to Vite's HTML fallback.
    if (pathname === REMOVED_LOCAL_SESSION_PATH) {
      sendJson(res, 404, { error: "Not found" });
      return;
    }

    next();
  });
}
