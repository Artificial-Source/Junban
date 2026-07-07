import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerApiSecurityMiddleware } from "../../vite-api-routes/security.js";

type Handler = (
  req: Record<string, unknown>,
  res: Record<string, unknown>,
  next: (err?: unknown) => void,
) => unknown;

const env = {
  API_HOST: "127.0.0.1",
  API_ALLOWED_HOSTS: "junban.local",
  API_ALLOWED_ORIGINS: "",
  API_TOKEN: "secret-token",
};

function createHarness() {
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
  ) {
    const req = Readable.from([]) as Record<string, unknown>;
    req.method = method;
    req.url = url;
    req.headers = { host: "localhost:5173", ...headers };
    req.socket = { remoteAddress: "127.0.0.1" };

    let nextCalled = false;
    let text = "";
    const res = {
      statusCode: 200,
      setHeader: vi.fn(),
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
      json: text ? (JSON.parse(text) as unknown) : undefined,
    };
  };
}

describe("vite API security middleware", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("E2E_MODE", "false");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });
  it("rejects disallowed Host headers before API routes", async () => {
    const request = createHarness();

    const response = await request("GET", "/api/tasks", { host: "evil.test:5173" });

    expect(response.nextCalled).toBe(false);
    expect(response.status).toBe(403);
    expect(response.json).toEqual({ error: "Invalid Host header" });
  });

  it("requires a token for non-exempt API routes", async () => {
    const request = createHarness();

    const response = await request("GET", "/api/tasks");

    expect(response.nextCalled).toBe(false);
    expect(response.status).toBe(401);
    expect(response.json).toEqual({ error: "Unauthorized" });
  });

  it("requires a token for non-exempt API routes in E2E mode", async () => {
    vi.stubEnv("E2E_MODE", "true");
    const request = createHarness();

    const response = await request("GET", "/api/tasks");

    expect(response.nextCalled).toBe(false);
    expect(response.status).toBe(401);
    expect(response.json).toEqual({ error: "Unauthorized" });
  });

  it("allows API routes with a valid bearer token", async () => {
    const request = createHarness();

    const response = await request("GET", "/api/tasks", {
      authorization: "Bearer secret-token",
    });

    expect(response.nextCalled).toBe(true);
    expect(response.text).toBe("");
  });

  it("exposes auth mode but never returns a bearer token on the local session route", async () => {
    const request = createHarness();

    const response = await request("GET", "/api/session-token");

    expect(response.nextCalled).toBe(false);
    expect(response.status).toBe(200);
    expect(response.json).toEqual({
      authMode: "configured",
      token: null,
      credential: "configured-token",
    });
  });

  it("rejects runtime cookie bootstrap from non-loopback clients in inline dev API mode", async () => {
    const runtimeEnv = { ...env, API_TOKEN: undefined };
    const handlers: Handler[] = [];
    const server = {
      middlewares: {
        use: vi.fn((handler: Handler) => handlers.push(handler)),
      },
    } as never;
    registerApiSecurityMiddleware(server, runtimeEnv);

    const req = Readable.from([]) as Record<string, unknown>;
    req.method = "GET";
    req.url = "/api/session-token";
    req.headers = { host: "localhost:5173" };
    req.socket = { remoteAddress: "192.168.1.10" };

    let text = "";
    const res = {
      statusCode: 200,
      setHeader: vi.fn(),
      end(chunk?: string) {
        if (chunk) text += chunk;
      },
    } as Record<string, unknown>;

    await Promise.resolve(handlers[0](req, res, () => undefined));

    expect(res.statusCode).toBe(403);
    expect(JSON.parse(text)).toEqual({
      error: "API_TOKEN is required for non-loopback dev API access",
    });
    expect(res.setHeader).not.toHaveBeenCalledWith(
      "Set-Cookie",
      expect.stringContaining("junban_api_session="),
    );
  });

  it("bootstraps runtime mode with an HttpOnly cookie instead of a readable token", async () => {
    const runtimeEnv = { ...env, API_TOKEN: undefined };
    const handlers: Handler[] = [];
    const server = {
      middlewares: {
        use: vi.fn((handler: Handler) => handlers.push(handler)),
      },
    } as never;
    registerApiSecurityMiddleware(server, runtimeEnv);

    const req = Readable.from([]) as Record<string, unknown>;
    req.method = "GET";
    req.url = "/api/session-token";
    req.headers = { host: "localhost:5173" };
    req.socket = { remoteAddress: "127.0.0.1" };

    let text = "";
    const res = {
      statusCode: 200,
      setHeader: vi.fn(),
      end(chunk?: string) {
        if (chunk) text += chunk;
      },
    } as Record<string, unknown>;

    await Promise.resolve(handlers[0](req, res, () => undefined));

    expect(JSON.parse(text)).toEqual({
      authMode: "runtime",
      token: null,
      credential: "http-only-cookie",
    });
    expect(res.setHeader).toHaveBeenCalledWith(
      "Set-Cookie",
      expect.stringContaining("junban_api_session="),
    );
    expect(res.setHeader).toHaveBeenCalledWith("Set-Cookie", expect.stringContaining("HttpOnly"));
  });
});
