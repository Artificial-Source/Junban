import { Hono } from "hono";
import type { Context } from "hono";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { getConnInfo } from "@hono/node-server/conninfo";
import fs from "node:fs/promises";
import path from "node:path";
import type { AppServices } from "./bootstrap.js";
import {
  isAllowedHostHeader,
  isLoopbackAddress,
  isLoopbackHost,
  validateApiExposure,
} from "./config/api-exposure.js";
import type { Env } from "./config/env.js";
import {
  MARKDOWN_VAULT_CAPACITY_ERROR_CODE,
  NotFoundError,
  ValidationError,
} from "./core/errors.js";
import { ApplicationOperationError, RequestBodyTooLargeError } from "./application/operations.js";
import { OPERATION_RECEIPT_MAX_RESULT_BYTES } from "./storage/operation-receipt-retention.js";
import { operationErrorEnvelope } from "./api/operation-error.js";
import { createLogger, type Logger } from "./utils/logger.js";
import { recordDiagnostic } from "./utils/diagnostics.js";
import { taskRoutes } from "./api/tasks.js";
import { reminderRoutes } from "./api/reminders.js";
import { projectRoutes } from "./api/projects.js";
import { tagRoutes } from "./api/tags.js";
import { sectionRoutes } from "./api/sections.js";
import { commentRoutes } from "./api/comments.js";
import { templateRoutes } from "./api/templates.js";
import { settingsRoutes } from "./api/settings.js";
import { statsRoutes } from "./api/stats.js";
import { pluginRoutes } from "./api/plugins.js";
import { aiRoutes } from "./api/ai.js";
import { hasValidApiToken as hasMatchingApiToken } from "./api/local-auth.js";
import { voiceRoutes } from "./api/voice.js";
import { isTestResetAllowed, testResetRoutes } from "./api/test-reset.js";
import { completeBackupRoutes } from "./api/complete-backup.js";
import { COMPLETE_BACKUP_SENSITIVE_RESPONSE_HEADERS } from "./application/complete-backup.js";
import { COMPLETE_BACKUP_MAX_UTF8_BYTES } from "./storage/complete-backup.js";

const DEFAULT_BODY_LIMIT_BYTES = 10 * 1024 * 1024;
const VOICE_BODY_LIMIT_BYTES = 25 * 1024 * 1024;
const AUTH_FAILURE_WINDOW_MS = 60 * 1000;
const AUTH_FAILURE_LIMIT = 20;

export interface CreateServerApplicationOptions {
  env: Env;
  /** Borrowed service graph. Its bootstrap owner retains the runtime disposal handle. */
  services: AppServices;
  logger?: Logger;
}

export type DisposableServerApp = Hono & {
  dispose: () => Promise<void>;
};

export interface ServerApplication {
  app: DisposableServerApp;
  env: Env;
  services: AppServices;
  dispose: () => Promise<void>;
}

/**
 * Compose the standalone Hono application without starting a listener or
 * installing process-level lifecycle handlers.
 */
export function createServerApplication({
  env,
  services,
  logger = createLogger("server", env.LOG_LEVEL),
}: CreateServerApplicationOptions): ServerApplication {
  validateApiExposure(env);

  const API_PORT = env.API_PORT;
  const API_TOKEN = env.API_TOKEN;
  const FRONTEND_ROOT = path.resolve(env.FRONTEND_DIST_PATH);
  const DEFAULT_ALLOWED_ORIGINS = [
    `http://localhost:${API_PORT}`,
    `http://127.0.0.1:${API_PORT}`,
    `http://localhost:${env.PORT}`,
    `http://127.0.0.1:${env.PORT}`,
    "http://localhost:4173", // Vite preview
    "http://127.0.0.1:4173",
    "tauri://localhost", // Tauri webview (macOS/Linux)
    "http://tauri.localhost", // Tauri webview (Windows)
    "https://tauri.localhost", // Tauri secure custom protocol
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
      },
      API_TOKEN,
    );
  }

  function isAuthExemptPath(pathName: string): boolean {
    return pathName === "/api/health";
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

  function isCompleteBackupPath(pathName: string): boolean {
    return pathName === "/api/backup/complete" || pathName === "/api/backup/complete/";
  }

  function isConvergedOperationPath(pathName: string): boolean {
    return [
      "tasks",
      "reminders",
      "projects",
      "tags",
      "sections",
      "templates",
      "stats",
      "ai",
      "backup",
    ].some((domain) => pathName === `/api/${domain}` || pathName.startsWith(`/api/${domain}/`));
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
      return c.text(
        "Frontend build not found. Run `pnpm build` or disable API_SERVE_FRONTEND.",
        404,
      );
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

  // Build Hono app
  const app = new Hono();

  // Security headers
  app.use("*", secureHeaders());
  app.use("*", async (c, next) => {
    if (isCompleteBackupPath(c.req.path)) {
      for (const [name, value] of Object.entries(COMPLETE_BACKUP_SENSITIVE_RESPONSE_HEADERS)) {
        c.header(name, value);
      }
    }
    await next();
  });

  const defaultBodyLimit = bodyLimit({ maxSize: DEFAULT_BODY_LIMIT_BYTES });
  const voiceBodyLimit = bodyLimit({ maxSize: VOICE_BODY_LIMIT_BYTES });
  const completeBackupBodyLimit = bodyLimit({ maxSize: COMPLETE_BACKUP_MAX_UTF8_BYTES });
  const taskUndoBodyLimit = bodyLimit({ maxSize: OPERATION_RECEIPT_MAX_RESULT_BYTES });

  app.use("*", async (c, next) => {
    const taskUndo = /^\/api\/tasks\/(?:completion|update|delete)\/undo$/.test(c.req.path);
    const limit = isCompleteBackupPath(c.req.path)
      ? completeBackupBodyLimit
      : isVoiceApiPath(c.req.path)
        ? voiceBodyLimit
        : taskUndo
          ? taskUndoBodyLimit
          : defaultBodyLimit;
    return limit(c, next);
  });

  app.use("*", async (c, next) => {
    if (!isAllowedHostHeader(c.req.header("Host"), env)) {
      logger.warn("Rejected request with a disallowed Host header");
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
      allowHeaders: [
        "Content-Type",
        "x-api-key",
        "x-junban-token",
        "Authorization",
        "Idempotency-Key",
      ],
    }),
  );

  app.use("/api/*", async (c, next) => {
    if (c.req.method === "OPTIONS" || isAuthExemptPath(c.req.path)) {
      await next();
      return;
    }

    const clientAddress = getClientAddress(c);

    // Validate the configured API token before the failure throttle so a correct
    // credential always clears a collapsed shared address (e.g. Tailscale Serve
    // loopback) and proceeds. Only invalid credentials are subject to lockout.
    if (hasValidApiToken(c)) {
      clearAuthFailure(clientAddress);
      await next();
      return;
    }

    if (isAuthRateLimited(clientAddress)) {
      return c.json({ error: "Too many authentication attempts" }, 429);
    }

    recordAuthFailure(clientAddress, c.req.path);
    return c.json({ error: "Unauthorized" }, 401, { "WWW-Authenticate": "Bearer" });
  });

  app.use("/api/*", async (c, next) => {
    if (
      c.req.method === "OPTIONS" ||
      c.req.path === "/api/health" ||
      (c.req.method === "POST" && isCompleteBackupPath(c.req.path))
    ) {
      await next();
      return;
    }
    try {
      services.completeBackupRuntime.assertRequestAvailable();
      await next();
    } catch (error) {
      const mapped = operationErrorEnvelope(error);
      return c.json(mapped.body, mapped.status);
    }
  });

  // Global error handler
  app.onError((err, c) => {
    const isMarkdownCapacityError =
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      err.code === MARKDOWN_VAULT_CAPACITY_ERROR_CODE;
    if (isConvergedOperationPath(c.req.path) || isMarkdownCapacityError) {
      const operationError =
        err instanceof HTTPException && err.status === 413 ? new RequestBodyTooLargeError() : err;
      const mapped = operationErrorEnvelope(operationError);
      logger.error(`API error: ${mapped.body.error}`);
      recordDiagnostic(
        "api",
        mapped.body.error,
        { path: c.req.path, status: mapped.status },
        mapped.status >= 500 ? "error" : "warn",
      );
      return c.json(mapped.body, mapped.status);
    }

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
    }
    logger.error(`API error: ${message}`);
    recordDiagnostic(
      "api",
      message,
      { path: c.req.path, status },
      status >= 500 ? "error" : "warn",
    );

    // Only expose specific error messages for client errors; hide internal details for 500s
    const clientMessage = status >= 500 ? "Internal server error" : message;
    return c.json(
      {
        error: clientMessage,
        ...(err instanceof ValidationError && err.details !== undefined
          ? { details: err.details }
          : {}),
      },
      status,
    );
  });

  // POST /api/test-reset — restore canonical state for E2E tests only.
  // The normal /api auth middleware above still applies.
  if (isTestResetAllowed()) {
    app.route("/api/test-reset", testResetRoutes(services, isLoopbackTestResetClient));
  }

  // Mount route modules
  app.route("/api/tasks", taskRoutes(services));
  app.route("/api/reminders", reminderRoutes(services));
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
  app.route("/api/backup/complete", completeBackupRoutes(services));

  // Health check intentionally stays public but does not expose diagnostics.
  app.get("/api/health", (c) => c.json({ ok: true }));

  const apiNotFound = (c: Context): Response => {
    const mapped = operationErrorEnvelope(new ApplicationOperationError("NOT_FOUND", "Not found"));
    return c.json(mapped.body, mapped.status);
  };
  app.all("/api", apiNotFound);
  app.all("/api/*", apiNotFound);

  if (env.API_SERVE_FRONTEND) {
    app.get("*", serveFrontend);
  }

  let disposal: Promise<void> | undefined;
  const dispose = (): Promise<void> => {
    disposal ??= (async () => authFailures.clear())();
    return disposal;
  };
  const disposableApp = Object.assign(app, { dispose });

  return {
    app: disposableApp,
    env,
    services,
    dispose,
  };
}

/** Convenience factory that retains app-local disposal on the returned Hono app. */
export function createServerApp(options: CreateServerApplicationOptions): DisposableServerApp {
  return createServerApplication(options).app;
}
