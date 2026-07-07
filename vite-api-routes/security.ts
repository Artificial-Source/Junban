import type { IncomingMessage, ServerResponse } from "node:http";
import type { ViteDevServer } from "vite";
import { isAllowedHostHeader, isLoopbackAddress } from "../src/config/api-exposure.js";
import type { Env } from "../src/config/env.js";
import {
  createLocalApiSessionCookie,
  createRuntimeApiToken,
  getPublicAuthMode,
  hasValidApiToken,
  LOCAL_API_SESSION_PATH,
} from "../src/api/local-auth.js";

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

function isAuthExemptPath(pathname: string): boolean {
  return (
    process.env.NODE_ENV === "test" ||
    process.env.E2E_MODE === "true" ||
    pathname === "/api/health" ||
    pathname === LOCAL_API_SESSION_PATH
  );
}

export function registerApiSecurityMiddleware(
  server: ViteDevServer,
  env: Pick<Env, "API_HOST" | "API_ALLOWED_HOSTS" | "API_ALLOWED_ORIGINS" | "API_TOKEN">,
): void {
  const runtimeToken = createRuntimeApiToken(env.API_TOKEN);

  server.middlewares.use((req, res, next) => {
    const pathname = getPathname(req);
    if (!isApiPath(pathname)) return next();

    const host = Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host;
    if (!isAllowedHostHeader(host, env)) {
      sendJson(res, 403, { error: "Invalid Host header" });
      return;
    }

    if (!env.API_TOKEN && !isLoopbackAddress(req.socket?.remoteAddress)) {
      sendJson(res, 403, { error: "API_TOKEN is required for non-loopback dev API access" });
      return;
    }

    if (pathname === LOCAL_API_SESSION_PATH && req.method === "GET") {
      sendJson(
        res,
        200,
        {
          authMode: getPublicAuthMode(env.API_TOKEN),
          token: null,
          credential: env.API_TOKEN ? "configured-token" : "http-only-cookie",
        },
        env.API_TOKEN ? {} : { "Set-Cookie": createLocalApiSessionCookie(runtimeToken) },
      );
      return;
    }

    if (req.method === "OPTIONS" || isAuthExemptPath(pathname)) return next();

    if (!hasValidApiToken(req.headers, runtimeToken)) {
      sendJson(
        res,
        401,
        { error: "Unauthorized" },
        env.API_TOKEN ? {} : { "Set-Cookie": createLocalApiSessionCookie(runtimeToken) },
      );
      return;
    }

    next();
  });
}
