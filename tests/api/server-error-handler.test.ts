import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.API_TOKEN = "vitest-server-token";
  // Avoid coupling this transport test to the checkout directory's POSIX mode.
  process.env.DB_PATH = ":memory:";
  process.env.API_ALLOWED_HOSTS = "proxy.example";
  process.env.API_ALLOWED_ORIGINS = "https://app.example";
});

import { bootstrap } from "../../src/bootstrap.js";
import { loadEnv } from "../../src/config/env.js";
import { resetDbConnectionForTests } from "../../src/db/client.js";
import { createServerApplication } from "../../src/server-app.js";
import {
  MARKDOWN_VAULT_CAPACITY_ERROR_CODE,
  MarkdownVaultCapacityError,
} from "../../src/core/errors.js";
import { createServerRuntime } from "../../src/server-runtime.js";
import { clearDiagnosticsForTests, recordDiagnostic } from "../../src/utils/diagnostics.js";

const env = loadEnv();
const runtime = createServerRuntime(bootstrap(env));
const application = createServerApplication({ env, services: runtime.services });
const { app } = application;

describe("server error handler", () => {
  beforeEach(() => {
    clearDiagnosticsForTests();
  });

  afterAll(async () => {
    await application.dispose();
    await runtime.dispose();
    clearDiagnosticsForTests();
    resetDbConnectionForTests();
  });

  it("maps malformed JSON request bodies to 400", async () => {
    const response = await app.request("http://localhost/api/ai/config", {
      method: "PUT",
      headers: {
        Authorization: "Bearer vitest-server-token",
        "Content-Type": "application/json",
        Host: "localhost",
      },
      body: "{",
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Invalid JSON in request body",
      code: "INVALID_JSON",
      committed: false,
    });
  });

  it("preserves Markdown capacity errors on non-operation settings routes", async () => {
    vi.spyOn(runtime.services.appSettingsService, "setForClient").mockRejectedValueOnce(
      new MarkdownVaultCapacityError(15_000, 15_000, 15_001),
    );

    const response = await app.request("http://localhost/api/settings/theme", {
      method: "PUT",
      headers: {
        Authorization: "Bearer vitest-server-token",
        "Content-Type": "application/json",
        Host: "localhost",
      },
      body: JSON.stringify({ value: "dark" }),
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: MARKDOWN_VAULT_CAPACITY_ERROR_CODE,
      error: expect.stringMatching(/junban storage migrate.*SQLite/i),
    });
  });

  it("allows configured external CORS origins without exposing session bootstrap", async () => {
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

    const unauthenticatedSession = await app.request("http://proxy.example/api/session-token", {
      headers: {
        Host: "proxy.example",
        Origin: "https://app.example",
        Forwarded: "for=203.0.113.10;proto=https",
      },
    });
    expect(unauthenticatedSession.status).toBe(401);
    expect(unauthenticatedSession.headers.get("set-cookie")).toBeNull();

    const authenticatedSession = await app.request("http://proxy.example/api/session-token", {
      headers: {
        Authorization: "Bearer vitest-server-token",
        Host: "proxy.example",
        Origin: "https://app.example",
      },
    });
    expect(authenticatedSession.status).toBe(404);
    expect(authenticatedSession.headers.get("set-cookie")).toBeNull();
  });

  it("requires authentication on protected API routes in test mode", async () => {
    const response = await app.request("http://localhost/api/tasks", {
      headers: { Host: "localhost" },
    });

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("keeps diagnostics off the unauthenticated health endpoint", async () => {
    recordDiagnostic("storage", "Recovered database backup", { path: "junban.db.bak" }, "warn");

    const response = await app.request("http://localhost/api/health", {
      headers: { Host: "localhost" },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
  });
});
