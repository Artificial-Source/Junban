import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AppServices } from "../../src/bootstrap.js";
import { bootstrap } from "../../src/bootstrap.js";
import { loadEnv, type Env } from "../../src/config/env.js";
import { resetDbConnectionForTests } from "../../src/db/client.js";
import {
  createServerApp,
  createServerApplication,
  type DisposableServerApp,
  type ServerApplication,
} from "../../src/server-app.js";
import { createServerRuntime, type ServerRuntimeHandle } from "../../src/server-runtime.js";
import type { Logger } from "../../src/utils/logger.js";
import { CompleteBackupRuntimeBarrier } from "../../src/application/complete-backup-runtime.js";

vi.mock("../../src/utils/diagnostics.js", () => ({ recordDiagnostic: vi.fn() }));

const logger: Logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

function createEnv(overrides: NodeJS.ProcessEnv = {}): Env {
  return loadEnv({
    ...process.env,
    API_ALLOWED_HOSTS: "proxy.example",
    API_ALLOWED_ORIGINS: "https://app.example",
    API_TOKEN: "server-app-token",
    DB_PATH: ":memory:",
    ...overrides,
  });
}

describe("server application composition", () => {
  let env: Env;
  let services: AppServices;
  let runtime: ServerRuntimeHandle;
  const applications: ServerApplication[] = [];
  const fetchApps: DisposableServerApp[] = [];

  beforeAll(() => {
    env = createEnv();
    runtime = createServerRuntime(bootstrap(env));
    services = runtime.services;
  });

  afterAll(async () => {
    await Promise.all([
      ...applications.map((application) => application.dispose()),
      ...fetchApps.map((app) => app.dispose()),
    ]);
    await runtime?.dispose();
    resetDbConnectionForTests();
  });

  it("constructs repeatedly without process handler leaks and mounts the same routes", async () => {
    const before = {
      SIGINT: process.listenerCount("SIGINT"),
      SIGTERM: process.listenerCount("SIGTERM"),
      uncaughtException: process.listenerCount("uncaughtException"),
      unhandledRejection: process.listenerCount("unhandledRejection"),
    };

    const first = createServerApplication({ env, services, logger });
    const second = createServerApplication({ env, services, logger });
    applications.push(first, second);

    expect(process.listenerCount("SIGINT")).toBe(before.SIGINT);
    expect(process.listenerCount("SIGTERM")).toBe(before.SIGTERM);
    expect(process.listenerCount("uncaughtException")).toBe(before.uncaughtException);
    expect(process.listenerCount("unhandledRejection")).toBe(before.unhandledRejection);

    for (const application of [first, second]) {
      const health = await application.app.request("http://localhost/api/health?probe=ready", {
        headers: { Host: "localhost" },
      });
      expect(health.status).toBe(200);
      await expect(health.json()).resolves.toEqual({ ok: true });

      const tasks = await application.app.request("http://localhost/api/tasks", {
        headers: {
          Authorization: "Bearer server-app-token",
          Host: "localhost",
        },
      });
      expect(tasks.status).toBe(200);
      await expect(tasks.json()).resolves.toEqual([]);
    }
  });

  it("accepts only the newly launched token after native-style token rotation", async () => {
    const beforeRotation = createServerApp({ env, services, logger });
    const afterRotation = createServerApp({
      env: createEnv({ API_TOKEN: "rotated-server-app-token" }),
      services,
      logger,
    });
    fetchApps.push(beforeRotation, afterRotation);

    const acceptedBefore = await beforeRotation.request("http://localhost/api/tasks", {
      headers: { Authorization: "Bearer server-app-token", Host: "localhost" },
    });
    expect(acceptedBefore.status).toBe(200);

    const rejectedOld = await afterRotation.request("http://localhost/api/tasks", {
      headers: { Authorization: "Bearer server-app-token", Host: "localhost" },
    });
    expect(rejectedOld.status).toBe(401);
    const acceptedNew = await afterRotation.request("http://localhost/api/tasks", {
      headers: { Authorization: "Bearer rotated-server-app-token", Host: "localhost" },
    });
    expect(acceptedNew.status).toBe(200);
  });

  it("keeps authentication rate limits local to each application instance", async () => {
    const limited = createServerApp({ env, services, logger });
    const fresh = createServerApp({ env, services, logger });
    fetchApps.push(limited, fresh);

    for (let attempt = 0; attempt < 20; attempt += 1) {
      const response = await limited.request("http://localhost/api/tasks", {
        headers: { Host: "localhost" },
      });
      expect(response.status).toBe(401);
    }

    const rateLimited = await limited.request("http://localhost/api/tasks", {
      headers: { Host: "localhost" },
    });
    expect(rateLimited.status).toBe(429);
    await expect(rateLimited.json()).resolves.toEqual({
      error: "Too many authentication attempts",
    });

    const independent = await fresh.request("http://localhost/api/tasks", {
      headers: { Host: "localhost" },
    });
    expect(independent.status).toBe(401);
    await expect(independent.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("admits a valid token through a saturated shared-address auth failure bucket and clears it", async () => {
    const limited = createServerApp({ env, services, logger });
    const independent = createServerApp({ env, services, logger });
    fetchApps.push(limited, independent);

    // Collapse all clients onto the same in-process address bucket (no socket).
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const response = await limited.request("http://localhost/api/tasks", {
        headers: { Host: "localhost" },
      });
      expect(response.status).toBe(401);
      expect(response.headers.get("WWW-Authenticate")).toBe("Bearer");
    }

    const rateLimited = await limited.request("http://localhost/api/tasks", {
      headers: { Host: "localhost" },
    });
    expect(rateLimited.status).toBe(429);
    await expect(rateLimited.json()).resolves.toEqual({
      error: "Too many authentication attempts",
    });

    // Valid configured token must succeed even while the shared address is locked out.
    const authorized = await limited.request("http://localhost/api/tasks", {
      headers: {
        Authorization: "Bearer server-app-token",
        Host: "localhost",
      },
    });
    expect(authorized.status).toBe(200);
    await expect(authorized.json()).resolves.toEqual([]);

    // Successful auth clears the bucket so the next invalid attempt is 401 again.
    const afterClear = await limited.request("http://localhost/api/tasks", {
      headers: { Host: "localhost" },
    });
    expect(afterClear.status).toBe(401);
    expect(afterClear.headers.get("WWW-Authenticate")).toBe("Bearer");
    await expect(afterClear.json()).resolves.toEqual({ error: "Unauthorized" });

    // Application-instance isolation remains intact after the saturated-bucket path.
    const otherInstance = await independent.request("http://localhost/api/tasks", {
      headers: { Host: "localhost" },
    });
    expect(otherInstance.status).toBe(401);
    await expect(otherInstance.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("preserves default and voice-specific request body limits", async () => {
    const app = createServerApp({ env, services, logger });
    fetchApps.push(app);
    const authenticatedHeaders = {
      Authorization: "Bearer server-app-token",
      "Content-Type": "application/json",
      Host: "localhost",
    };

    const oversizedDefault = await app.request("http://localhost/api/tasks", {
      method: "POST",
      headers: {
        ...authenticatedHeaders,
        "Content-Length": String(10 * 1024 * 1024 + 1),
      },
      body: "{}",
    });
    expect(oversizedDefault.status).toBe(413);
    await expect(oversizedDefault.json()).resolves.toEqual({
      error: "Request body too large",
      code: "PAYLOAD_TOO_LARGE",
      committed: false,
    });

    const allowedByTaskUndoLimit = await app.request("http://localhost/api/tasks/delete/undo", {
      method: "POST",
      headers: {
        ...authenticatedHeaders,
        "Content-Length": String(10 * 1024 * 1024 + 1),
      },
      body: "{}",
    });
    expect(allowedByTaskUndoLimit.status).toBe(400);
    await expect(allowedByTaskUndoLimit.json()).resolves.toMatchObject({
      code: "VALIDATION_ERROR",
      committed: false,
    });

    const oversizedTaskUndo = await app.request("http://localhost/api/tasks/delete/undo", {
      method: "POST",
      headers: {
        ...authenticatedHeaders,
        "Content-Length": String(32 * 1024 * 1024 + 1),
      },
      body: "{}",
    });
    expect(oversizedTaskUndo.status).toBe(413);

    const oversizedAi = await app.request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: {
        ...authenticatedHeaders,
        "Content-Length": String(10 * 1024 * 1024 + 1),
      },
      body: "{}",
    });
    expect(oversizedAi.status).toBe(413);
    await expect(oversizedAi.json()).resolves.toEqual({
      error: "Request body too large",
      code: "PAYLOAD_TOO_LARGE",
      committed: false,
    });

    const allowedByVoiceLimit = await app.request("http://localhost/api/voice/transcribe", {
      method: "POST",
      headers: {
        ...authenticatedHeaders,
        "Content-Length": String(10 * 1024 * 1024 + 1),
      },
      body: "audio",
    });
    expect(allowedByVoiceLimit.status).toBe(401);
    await expect(allowedByVoiceLimit.json()).resolves.toEqual({ error: "Missing API key" });

    const oversizedVoice = await app.request("http://localhost/api/voice/transcribe", {
      method: "POST",
      headers: {
        ...authenticatedHeaders,
        "Content-Length": String(25 * 1024 * 1024 + 1),
      },
      body: "audio",
    });
    expect(oversizedVoice.status).toBe(413);
    await expect(oversizedVoice.json()).resolves.toEqual({ error: "Request body too large" });
  });

  it("requires authentication and applies sensitive complete-backup download headers", async () => {
    const app = createServerApp({ env, services, logger });
    fetchApps.push(app);

    const unauthorized = await app.request("http://localhost/api/backup/complete", {
      headers: { Host: "localhost" },
    });
    expect(unauthorized.status).toBe(401);

    const response = await app.request("http://localhost/api/backup/complete", {
      headers: {
        Authorization: "Bearer server-app-token",
        Host: "localhost",
      },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="junban-complete-backup.json"',
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("pragma")).toBe("no-cache");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    await expect(response.json()).resolves.toMatchObject({
      format: "junban-complete-backup",
      version: 1,
    });
  });

  it("preserves Host validation and configured CORS contracts", async () => {
    const app = createServerApp({ env, services, logger });
    fetchApps.push(app);

    const rejectedHost = await app.request("http://evil.example/api/tasks", {
      headers: {
        Authorization: "Bearer server-app-token",
        Host: "evil.example",
      },
    });
    expect(rejectedHost.status).toBe(403);
    await expect(rejectedHost.json()).resolves.toEqual({ error: "Invalid Host header" });

    const preflight = await app.request("http://proxy.example/api/tasks", {
      method: "OPTIONS",
      headers: {
        Host: "proxy.example",
        Origin: "https://app.example",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "Authorization, Idempotency-Key",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("https://app.example");
    expect(preflight.headers.get("access-control-allow-headers")).toContain("Authorization");
    expect(preflight.headers.get("access-control-allow-headers")).toContain("Idempotency-Key");

    const rejectedOrigin = await app.request("http://localhost/api/tasks", {
      method: "OPTIONS",
      headers: {
        Host: "localhost",
        Origin: "https://evil.example",
        "Access-Control-Request-Method": "GET",
      },
    });
    expect(rejectedOrigin.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("keeps the packaged frontend unreachable when serving is disabled", async () => {
    const app = createServerApp({
      env: createEnv({ API_SERVE_FRONTEND: "false", FRONTEND_DIST_PATH: undefined }),
      services,
      logger,
    });
    fetchApps.push(app);

    const rejectedHost = await app.request("http://evil.example/", {
      headers: { Host: "evil.example" },
    });
    expect(rejectedHost.status).toBe(403);
    await expect(rejectedHost.json()).resolves.toEqual({ error: "Invalid Host header" });

    const response = await app.request("http://localhost/today", {
      headers: { Host: "localhost" },
    });
    expect(response.status).toBe(404);
  });

  it("preserves static frontend assets and SPA fallback outside /api", async () => {
    const frontendRoot = await fs.mkdtemp(path.join(os.tmpdir(), "junban-server-app-"));
    await fs.writeFile(path.join(frontendRoot, "index.html"), "<main>Junban</main>");
    await fs.writeFile(path.join(frontendRoot, "app.js"), "console.log('junban');");

    try {
      const staticEnv = createEnv({
        API_SERVE_FRONTEND: "true",
        FRONTEND_DIST_PATH: frontendRoot,
      });
      const app = createServerApp({ env: staticEnv, services, logger });
      fetchApps.push(app);

      const rejectedAsset = await app.request("http://evil.example/app.js", {
        headers: { Host: "evil.example" },
      });
      expect(rejectedAsset.status).toBe(403);
      await expect(rejectedAsset.json()).resolves.toEqual({ error: "Invalid Host header" });

      const asset = await app.request("http://proxy.example/app.js", {
        headers: { Host: "proxy.example", Origin: "https://app.example" },
      });
      expect(asset.status).toBe(200);
      expect(asset.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
      expect(asset.headers.get("access-control-allow-origin")).toBe("https://app.example");
      await expect(asset.text()).resolves.toBe("console.log('junban');");

      const fallback = await app.request("http://localhost/today", {
        headers: { Host: "localhost" },
      });
      expect(fallback.status).toBe(200);
      await expect(fallback.text()).resolves.toBe("<main>Junban</main>");

      const reservedApi = await app.request("http://localhost/api/missing", {
        headers: {
          Authorization: "Bearer server-app-token",
          Host: "localhost",
        },
      });
      expect(reservedApi.status).toBe(404);
      await expect(reservedApi.json()).resolves.toEqual({
        error: "Not found",
        code: "NOT_FOUND",
      });
    } finally {
      await fs.rm(frontendRoot, { force: true, recursive: true });
    }
  });

  it("keeps health and exact restore replay available behind the restart-required barrier", async () => {
    const completeBackupRuntime = new CompleteBackupRuntimeBarrier();
    completeBackupRuntime.failClosed();
    const replay = {
      status: "replayed" as const,
      restartRequired: true,
      result: {
        format: "junban-complete-backup-restore-result" as const,
        version: 1 as const,
        operation: "complete-backup-restore" as const,
        identity: `junban-1.${Date.now().toString(36)}.${"R".repeat(21)}`,
        artifactChecksum: "a".repeat(64),
        inventory: {},
        committedAt: "2026-07-22T12:00:00.000Z",
      },
    };
    const cutoverServices = {
      completeBackupRuntime,
      completeBackupService: {
        exportArtifact: vi.fn(),
        restoreArtifact: vi.fn(async () => replay),
      },
    } as unknown as AppServices;
    const app = createServerApp({ env, services: cutoverServices, logger });
    fetchApps.push(app);
    const headers = { Authorization: "Bearer server-app-token", Host: "localhost" };

    const blocked = await app.request("http://localhost/api/tasks", { headers });
    expect(blocked.status).toBe(503);
    await expect(blocked.json()).resolves.toEqual({
      error: "Complete backup restore committed; restart Junban before using the application again",
      code: "RESTORE_RESTART_REQUIRED",
      details: { restartRequired: true },
      committed: false,
      retryable: false,
    });

    const health = await app.request("http://localhost/api/health", {
      headers: { Host: "localhost" },
    });
    expect(health.status).toBe(200);

    const replayed = await app.request("http://localhost/api/backup/complete", {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": "application/json",
        "Idempotency-Key": replay.result.identity,
      },
      body: "{}",
    });
    expect(replayed.status).toBe(200);
    await expect(replayed.json()).resolves.toEqual(replay);
  });

  it("disposes sibling applications without tearing down their shared services", async () => {
    const first = createServerApplication({ env, services, logger });
    const sibling = createServerApplication({ env, services, logger });
    applications.push(first, sibling);
    const disposeRuntime = vi.spyOn(services.pluginLoader, "dispose");
    const listener = vi.fn();
    services.eventBus.on("task:create", listener);

    await first.dispose();

    expect(disposeRuntime).not.toHaveBeenCalled();
    expect(services.eventBus.listenerCount("task:create")).toBe(1);
    const response = await sibling.app.request("http://localhost/api/tasks", {
      headers: {
        Authorization: "Bearer server-app-token",
        Host: "localhost",
      },
    });
    expect(response.status).toBe(200);

    services.eventBus.off("task:create", listener);
    disposeRuntime.mockRestore();
  });

  it("retains idempotent app-local disposal on both factory forms", async () => {
    const application = createServerApplication({ env, services, logger });
    const app = createServerApp({ env, services, logger });
    applications.push(application);
    fetchApps.push(app);

    expect(app.dispose).toBeTypeOf("function");
    expect(application.dispose()).toBe(application.dispose());
    expect(app.dispose()).toBe(app.dispose());
    await Promise.all([application.dispose(), app.dispose()]);
  });

  it("makes owned runtime disposal explicit, awaited, and idempotent", async () => {
    let release = () => undefined;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const disposeServices = vi.fn(() => pending);
    const ownedRuntime = createServerRuntime(services, disposeServices);

    const first = ownedRuntime.dispose();
    const second = ownedRuntime.dispose();
    expect(first).toBe(second);
    expect(disposeServices).toHaveBeenCalledTimes(1);
    release();
    await first;
  });
});
