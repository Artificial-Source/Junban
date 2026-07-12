import { Hono } from "hono";
import type { Context } from "hono";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import fs from "node:fs/promises";
import path from "node:path";
import { bootstrap } from "./bootstrap.js";
import {
  isAllowedHostHeader,
  isLocalDevSessionRequest,
  isLoopbackAddress,
  isLoopbackHost,
  validateApiExposure,
} from "./config/api-exposure.js";
import { loadEnv } from "./config/env.js";
import { NotFoundError, ValidationError } from "./core/errors.js";
import { createLogger, setDefaultLogLevel } from "./utils/logger.js";
import { recordDiagnostic } from "./utils/diagnostics.js";
import { taskRoutes } from "./api/tasks.js";
import { projectRoutes } from "./api/projects.js";
import { tagRoutes } from "./api/tags.js";
import { sectionRoutes } from "./api/sections.js";
import { commentRoutes } from "./api/comments.js";
import { templateRoutes } from "./api/templates.js";
import { settingsRoutes } from "./api/settings.js";
import { statsRoutes } from "./api/stats.js";
import { pluginRoutes } from "./api/plugins.js";
import { aiRoutes } from "./api/ai.js";
import {
  createLocalApiSessionCookie,
  createRuntimeApiToken,
  getPublicAuthMode,
  hasValidApiToken as hasMatchingApiToken,
  LOCAL_API_SESSION_PATH,
} from "./api/local-auth.js";
import { voiceRoutes } from "./api/voice.js";
import { isTestResetAllowed, testResetRoutes } from "./api/test-reset.js";

const env = loadEnv();
setDefaultLogLevel(env.LOG_LEVEL);
const logger = createLogger("server");
try {
  validateApiExposure(env);
} catch (err) {
  logger.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

const API_HOST = env.API_HOST;
const API_PORT = env.API_PORT;
const API_RUNTIME_TOKEN = createRuntimeApiToken(env.API_TOKEN, env.API_LOCAL_DEV_SESSION);
const FRONTEND_ROOT = path.resolve(env.FRONTEND_DIST_PATH);
const DEFAULT_BODY_LIMIT_BYTES = 10 * 1024 * 1024;
const VOICE_BODY_LIMIT_BYTES = 25 * 1024 * 1024;
const AUTH_FAILURE_WINDOW_MS = 60 * 1000;
const AUTH_FAILURE_LIMIT = 20;

const DEFAULT_ALLOWED_ORIGINS = [
  `http://localhost:${API_PORT}`,
  `http://127.0.0.1:${API_PORT}`,
  `http://localhost:${env.PORT}`,
  `http://127.0.0.1:${env.PORT}`,
  "http://localhost:4173", // Vite preview
  "http://127.0.0.1:4173",
  "tauri://localhost", // Tauri webview
  "https://tauri.localhost", // Tauri webview (Windows)
];

const STATIC_MIME_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

type AuthFailureBucket = {
  count: number;
  resetAt: number;
};

const authFailures = new Map<string, AuthFailureBucket>();

function parseAllowedOrigins(value: string): string[] {
  return value
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function getAllowedOrigins(): string[] {
  return Array.from(
    new Set([...DEFAULT_ALLOWED_ORIGINS, ...parseAllowedOrigins(env.API_ALLOWED_ORIGINS)]),
  );
}

function hasValidApiToken(c: Context): boolean {
  return hasMatchingApiToken(
    {
      authorization: c.req.header("Authorization"),
      "x-junban-token": c.req.header("x-junban-token"),
      cookie: c.req.header("Cookie"),
    },
    API_RUNTIME_TOKEN,
  );
}

function canBootstrapRuntimeSession(c: Context): boolean {
  if (!env.API_LOCAL_DEV_SESSION || env.API_TOKEN || !API_RUNTIME_TOKEN) return false;
  return isLocalDevSessionRequest({
    remoteAddress: getRequestRemoteAddress(c),
    host: c.req.header("Host"),
    origin: c.req.header("Origin"),
    headers: c.req.raw.headers,
  });
}

function setRuntimeSessionCookie(c: Context): boolean {
  if (!canBootstrapRuntimeSession(c) || !API_RUNTIME_TOKEN) return false;
  c.header("Set-Cookie", createLocalApiSessionCookie(API_RUNTIME_TOKEN));
  return true;
}

function isAuthExemptPath(pathName: string): boolean {
  return pathName === "/api/health" || pathName === LOCAL_API_SESSION_PATH;
}

function getRequestRemoteAddress(c: Context): string | undefined {
  try {
    return getConnInfo(c).remote.address;
  } catch {
    return undefined;
  }
}

function getClientAddress(c: Context): string {
  return getRequestRemoteAddress(c) ?? "unknown";
}

function isLoopbackTestResetClient(c: Context): boolean {
  const remoteAddress = getRequestRemoteAddress(c);
  if (remoteAddress) return isLoopbackAddress(remoteAddress);

  // In-process Hono tests do not have a socket, so fall back to loopback Host only in tests.
  return process.env.NODE_ENV === "test" && isLoopbackHost(c.req.header("Host") ?? "");
}

function pruneAuthFailures(now: number): void {
  for (const [clientAddress, bucket] of authFailures) {
    if (bucket.resetAt <= now) {
      authFailures.delete(clientAddress);
    }
  }
}

function isAuthRateLimited(clientAddress: string): boolean {
  const now = Date.now();
  const bucket = authFailures.get(clientAddress);
  if (bucket && bucket.resetAt <= now) {
    authFailures.delete(clientAddress);
    return false;
  }
  return Boolean(bucket && bucket.count >= AUTH_FAILURE_LIMIT);
}

function recordAuthFailure(clientAddress: string, pathName: string): void {
  const now = Date.now();
  pruneAuthFailures(now);

  const current = authFailures.get(clientAddress);
  const bucket =
    current && current.resetAt > now
      ? current
      : { count: 0, resetAt: now + AUTH_FAILURE_WINDOW_MS };
  bucket.count += 1;
  authFailures.set(clientAddress, bucket);

  logger.warn(`API authentication failed from ${clientAddress} for ${pathName}`);
  recordDiagnostic("auth", "API authentication failed", { clientAddress, pathName }, "warn");
}

function clearAuthFailure(clientAddress: string): void {
  authFailures.delete(clientAddress);
}

function isVoiceApiPath(pathName: string): boolean {
  return pathName === "/api/voice" || pathName.startsWith("/api/voice/");
}

function getHttpExceptionMessage(status: ContentfulStatusCode): string {
  switch (status) {
    case 413:
      return "Request body too large";
    case 429:
      return "Too many requests";
    default:
      return `Request failed with HTTP ${status}`;
  }
}

function resolveFrontendPath(urlPath: string): string | null {
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(urlPath);
  } catch {
    return null;
  }

  const relativePath = decodedPath === "/" ? "./index.html" : `.${decodedPath}`;
  const resolvedPath = path.resolve(FRONTEND_ROOT, relativePath);
  if (resolvedPath !== FRONTEND_ROOT && !resolvedPath.startsWith(`${FRONTEND_ROOT}${path.sep}`)) {
    return null;
  }
  return resolvedPath;
}

async function isReadableFile(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

async function serveFrontend(c: Context): Promise<Response> {
  const urlPath = new URL(c.req.url).pathname;
  if (urlPath === "/api" || urlPath.startsWith("/api/")) return c.notFound();

  const requestedPath = resolveFrontendPath(urlPath);
  if (!requestedPath) return c.notFound();

  let filePath = requestedPath;

  if (!(await isReadableFile(filePath))) {
    if (path.extname(urlPath)) return c.notFound();
    filePath = path.join(FRONTEND_ROOT, "index.html");
  }

  if (!(await isReadableFile(filePath))) {
    return c.text("Frontend build not found. Run `pnpm build` or disable API_SERVE_FRONTEND.", 404);
  }

  const body = await fs.readFile(filePath);
  const contentType =
    STATIC_MIME_TYPES[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
  return new Response(body, {
    headers: {
      "Content-Type": contentType,
    },
  });
}

logger.info("Bootstrapping services...");
const services = bootstrap();

// Load plugins (failures don't crash the server)
try {
  await services.pluginLoader.loadAll();
  const loaded = services.pluginLoader.getAll().filter((p) => p.enabled);
  logger.info(`Plugins loaded: ${loaded.length}`);
} catch (err) {
  logger.error(`Plugin loading failed: ${err instanceof Error ? err.message : err}`);
}

// Build Hono app
const app = new Hono();

// Security headers
app.use("*", secureHeaders());

const defaultBodyLimit = bodyLimit({ maxSize: DEFAULT_BODY_LIMIT_BYTES });
const voiceBodyLimit = bodyLimit({ maxSize: VOICE_BODY_LIMIT_BYTES });

app.use("*", async (c, next) => {
  const limit = isVoiceApiPath(c.req.path) ? voiceBodyLimit : defaultBodyLimit;
  return limit(c, next);
});

app.use("/api/*", async (c, next) => {
  if (!isAllowedHostHeader(c.req.header("Host"), env)) {
    logger.warn(
      `Rejected API request with disallowed Host header: ${c.req.header("Host") ?? "<missing>"}`,
    );
    return c.json({ error: "Invalid Host header" }, 403);
  }
  await next();
});

// CORS middleware — defaults stay localhost-only; LAN/Tailscale origins are explicit opt-ins.
const ALLOWED_ORIGINS = getAllowedOrigins();
app.use(
  "*",
  cors({
    origin: ALLOWED_ORIGINS,
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "x-api-key", "x-junban-token", "Authorization"],
  }),
);

app.use("/api/*", async (c, next) => {
  if (c.req.method === "OPTIONS" || isAuthExemptPath(c.req.path)) {
    await next();
    return;
  }

  const clientAddress = getClientAddress(c);
  if (isAuthRateLimited(clientAddress)) {
    return c.json({ error: "Too many authentication attempts" }, 429);
  }

  if (!hasValidApiToken(c)) {
    recordAuthFailure(clientAddress, c.req.path);
    return c.json({ error: "Unauthorized" }, 401, { "WWW-Authenticate": "Bearer" });
  }

  clearAuthFailure(clientAddress);
  await next();
});

// Global error handler
app.onError((err, c) => {
  let message = err instanceof Error ? err.message : "Internal server error";
  let status: ContentfulStatusCode = 500;
  if (err instanceof NotFoundError) {
    status = 404;
  } else if (err instanceof ValidationError) {
    status = 400;
  } else if (err instanceof SyntaxError) {
    status = 400;
    message = "Invalid JSON in request body";
  } else if (err instanceof HTTPException) {
    status = err.status;
    message = message || getHttpExceptionMessage(status);
  } else if (message.includes("Invalid JSON") || message.includes("cycle")) {
    status = 400;
  }
  logger.error(`API error: ${message}`);
  recordDiagnostic("api", message, { path: c.req.path, status }, status >= 500 ? "error" : "warn");
  // Only expose specific error messages for client errors; hide internal details for 500s
  const clientMessage = status >= 500 ? "Internal server error" : message;
  return c.json({ error: clientMessage }, status);
});

app.get(LOCAL_API_SESSION_PATH, (c) => {
  if (!env.API_TOKEN && !setRuntimeSessionCookie(c)) {
    return c.json(
      {
        error: env.API_LOCAL_DEV_SESSION
          ? "Local development session bootstrap requires a direct loopback request"
          : "Local development session bootstrap is disabled",
      },
      403,
    );
  }

  return c.json({
    authMode: getPublicAuthMode(env.API_TOKEN, env.API_LOCAL_DEV_SESSION),
    token: null,
    credential: env.API_TOKEN ? "configured-token" : "http-only-cookie",
  });
});

// POST /api/test-reset — restore canonical state for E2E tests only.
// The normal /api auth middleware above still applies.
if (isTestResetAllowed()) {
  app.route("/api/test-reset", testResetRoutes(services, isLoopbackTestResetClient));
}

// Mount route modules
app.route("/api/tasks", taskRoutes(services));
app.route("/api/projects", projectRoutes(services));
app.route("/api/tags", tagRoutes(services));
app.route("/api/sections", sectionRoutes(services));
app.route("/api/comments", commentRoutes(services));
app.route("/api/templates", templateRoutes(services));
app.route("/api/settings", settingsRoutes(services));
app.route("/api/stats", statsRoutes(services));
app.route("/api/plugins", pluginRoutes(services));
app.route("/api/ai", aiRoutes(services));
app.route("/api/voice", voiceRoutes());

// Health check intentionally stays public but does not expose diagnostics.
app.get("/api/health", (c) => c.json({ ok: true }));

if (env.API_SERVE_FRONTEND) {
  logger.info("Serving frontend build", { path: FRONTEND_ROOT });
  app.get("*", serveFrontend);
}

// Start the server
const server = serve(
  {
    fetch: app.fetch,
    hostname: API_HOST,
    port: API_PORT,
  },
  (info) => {
    logger.info(`API server listening on ${API_HOST}:${info.port}`);
  },
);

// Graceful shutdown
async function shutdown(signal: string) {
  logger.info(`${signal} received, shutting down...`);
  try {
    await services.pluginLoader.unloadAll();
  } catch (err) {
    logger.error(`Plugin unload error: ${err instanceof Error ? err.message : err}`);
  }
  server.close(() => {
    logger.info("Server closed");
    process.exit(0);
  });
  // Force exit after 5s if graceful shutdown stalls
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

process.on("uncaughtException", (err) => {
  logger.error(`Uncaught exception: ${err.message}`);
  process.exit(1);
});

process.on("unhandledRejection", (reason) => {
  logger.error(`Unhandled rejection: ${reason}`);
  process.exit(1);
});

export { app, services };
