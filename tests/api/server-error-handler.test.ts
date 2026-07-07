import { beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/server.js";
import { clearDiagnosticsForTests, recordDiagnostic } from "../../src/utils/diagnostics.js";

describe("server error handler", () => {
  beforeEach(() => {
    clearDiagnosticsForTests();
  });

  it("maps malformed JSON request bodies to 400", async () => {
    const session = await app.request("http://localhost/api/session-token", {
      headers: { Host: "localhost" },
    });
    const cookie = session.headers.get("set-cookie")?.split(";", 1)[0] ?? "";

    const response = await app.request("http://localhost/api/ai/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: cookie, Host: "localhost" },
      body: "{",
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "Invalid JSON in request body" });
  });

  it("requires authentication on protected API routes in test mode", async () => {
    const response = await app.request("http://localhost/api/tasks", {
      headers: { Host: "localhost" },
    });

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("exposes recent diagnostics on the health endpoint", async () => {
    recordDiagnostic("storage", "Recovered database backup", { path: "junban.db.bak" }, "warn");

    const response = await app.request("http://localhost/api/health", {
      headers: { Host: "localhost" },
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      ok: boolean;
      diagnostics: { latestBySource: Record<string, { message: string; level: string }> };
    };
    expect(body.ok).toBe(true);
    expect(body.diagnostics.latestBySource.storage).toMatchObject({
      message: "Recovered database backup",
      level: "warn",
    });
  });
});
