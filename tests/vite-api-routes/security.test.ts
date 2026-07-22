import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { registerApiSecurityMiddleware } from "../../vite-api-routes/security.js";

type Handler = (
  req: Record<string, unknown>,
  res: Record<string, unknown>,
  next: (err?: unknown) => void,
) => unknown;

const baseEnv = {
  API_HOST: "127.0.0.1",
  API_ALLOWED_HOSTS: "junban.local",
  API_ALLOWED_ORIGINS: "",
  API_TOKEN: "secret-token" as string | undefined,
};

function createHarness(env = baseEnv) {
  const handlers: Handler[] = [];
  const server = {
    middlewares: {
      use: vi.fn((handler: Handler) => handlers.push(handler)),
    },
  } as never;

  registerApiSecurityMiddleware(server, env);

  return async function request(
    method: string,
    url: string,
    headers: Record<string, string | undefined> = {},
    remoteAddress = "127.0.0.1",
  ) {
    const req = Readable.from([]) as Record<string, unknown>;
    req.method = method;
    req.url = url;
    req.headers = { host: "localhost:5173", ...headers };
    req.socket = { remoteAddress };

    let nextCalled = false;
    let text = "";
    const responseHeaders = new Map<string, string>();
    const res = {
      statusCode: 200,
      setHeader: vi.fn((name: string, value: string) => responseHeaders.set(name, value)),
      end(chunk?: string) {
        if (chunk) text += chunk;
      },
    } as Record<string, unknown>;

    const next = (err?: unknown) => {
      if (err) throw err;
      nextCalled = true;
    };

    await Promise.resolve(handlers[0](req, res, next));

    return {
      nextCalled,
      status: res.statusCode as number,
      text,
      headers: responseHeaders,
      json: text ? (JSON.parse(text) as unknown) : undefined,
    };
  };
}

describe("vite API security middleware", () => {
  it("rejects disallowed Host headers before API routes", async () => {
    const response = await createHarness()("GET", "/api/tasks", {
      host: "evil.test:5173",
    });

    expect(response.nextCalled).toBe(false);
    expect(response.status).toBe(403);
    expect(response.json).toEqual({ error: "Invalid Host header" });
  });

  it("requires the configured token for protected API routes", async () => {
    const request = createHarness();

    expect((await request("GET", "/api/tasks")).status).toBe(401);
    expect((await request("GET", "/api/backup/complete")).status).toBe(401);
    expect(
      (
        await request("GET", "/api/tasks", {
          authorization: "Bearer secret-token",
        })
      ).nextCalled,
    ).toBe(true);
  });

  it("fails closed when no API_TOKEN is configured, including on loopback", async () => {
    const request = createHarness({ ...baseEnv, API_TOKEN: undefined });

    const loopback = await request("POST", "/api/tasks");
    const remote = await request("POST", "/api/tasks", {}, "192.168.1.10");

    expect(loopback.status).toBe(401);
    expect(remote.status).toBe(401);
    expect(loopback.headers.has("Set-Cookie")).toBe(false);
    expect(remote.headers.has("Set-Cookie")).toBe(false);
  });

  it("does not expose the removed session bootstrap through direct or proxied requests", async () => {
    const withoutToken = createHarness({ ...baseEnv, API_TOKEN: undefined });
    const configured = createHarness();

    const direct = await withoutToken("GET", "/api/session-token");
    const proxyEquivalent = await withoutToken("GET", "/api/session-token", {
      forwarded: "for=203.0.113.10;proto=https",
      "x-forwarded-for": "203.0.113.10",
    });
    const authenticated = await configured("GET", "/api/session-token", {
      authorization: "Bearer secret-token",
    });

    expect(direct.status).toBe(401);
    expect(proxyEquivalent.status).toBe(401);
    expect(authenticated.status).toBe(404);
    expect(authenticated.json).toEqual({ error: "Not found" });
    expect(direct.headers.has("Set-Cookie")).toBe(false);
    expect(proxyEquivalent.headers.has("Set-Cookie")).toBe(false);
  });

  it("keeps health and preflight unauthenticated", async () => {
    const request = createHarness({ ...baseEnv, API_TOKEN: undefined });

    expect((await request("GET", "/api/health")).nextCalled).toBe(true);
    const preflight = await request("OPTIONS", "/api/tasks");
    expect(preflight.nextCalled).toBe(false);
    expect(preflight.status).toBe(204);
  });

  it("allows configured remote authenticated requests and idempotent mutation preflights", async () => {
    const request = createHarness({
      ...baseEnv,
      API_ALLOWED_ORIGINS: "https://app.example",
    });
    const corsHeaders = {
      origin: "https://app.example",
      "access-control-request-method": "POST",
      "access-control-request-headers": "Authorization, Idempotency-Key",
    };

    const preflight = await request("OPTIONS", "/api/ai/chat", corsHeaders);
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe("https://app.example");
    expect(preflight.headers.get("Access-Control-Allow-Headers")).toContain("Authorization");
    expect(preflight.headers.get("Access-Control-Allow-Headers")).toContain("Idempotency-Key");

    const authenticated = await request("POST", "/api/ai/chat", {
      origin: "https://app.example",
      authorization: "Bearer secret-token",
      "idempotency-key": "chat-request-1",
    });
    expect(authenticated.nextCalled).toBe(true);
    expect(authenticated.headers.get("Access-Control-Allow-Origin")).toBe("https://app.example");
  });
});
