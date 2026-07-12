import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.API_TOKEN = "vitest-server-token";
  process.env.API_ALLOWED_HOSTS = "proxy.example";
  process.env.API_ALLOWED_ORIGINS = "https://app.example";
});

import { app } from "../../src/server.js";
import { clearDiagnosticsForTests, recordDiagnostic } from "../../src/utils/diagnostics.js";

describe("server error handler", () => {
  beforeEach(() => {
    clearDiagnosticsForTests();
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
    await expect(response.json()).resolves.toEqual({ error: "Invalid JSON in request body" });
  });

  it("allows configured external CORS origins without issuing a session credential", async () => {
    const preflight = await app.request("http://proxy.example/api/tasks", {
      method: "OPTIONS",
      headers: {
        Host: "proxy.example",
        Origin: "https://app.example",
        "Access-Control-Request-Method": "GET",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("https://app.example");

    const session = await app.request("http://proxy.example/api/session-token", {
      headers: { Host: "proxy.example", Origin: "https://app.example" },
    });
    expect(session.status).toBe(200);
    expect(session.headers.get("set-cookie")).toBeNull();
    await expect(session.json()).resolves.toEqual({
      authMode: "configured",
      token: null,
      credential: "configured-token",
    });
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
