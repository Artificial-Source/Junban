import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { registerTemplateRoutes } from "../../vite-api-routes/templates.js";

type Handler = (
  req: Record<string, unknown>,
  res: Record<string, unknown>,
  next: (err?: unknown) => void,
) => unknown;

function createHarness() {
  const handlers: Handler[] = [];
  const server = {
    middlewares: {
      use: vi.fn((handler: Handler) => handlers.push(handler)),
    },
  } as never;

  registerTemplateRoutes(server, async () => ({ storage: {}, taskService: {} }) as never);

  return async function request(method: string, url: string, body?: unknown, raw = false) {
    const chunks =
      body === undefined ? [] : [Buffer.from(raw ? String(body) : JSON.stringify(body))];
    const req = Readable.from(chunks) as Record<string, unknown>;
    req.method = method;
    req.url = url;
    req.headers = { host: "localhost", "content-type": "application/json" };

    let ended = false;
    let text = "";
    const res = {
      statusCode: 200,
      setHeader: vi.fn(),
      end(chunk?: string | Buffer) {
        ended = true;
        if (chunk) text += chunk.toString();
      },
    } as Record<string, unknown>;

    async function dispatch(index: number): Promise<void> {
      if (ended || index >= handlers.length) return;
      let nextPromise: Promise<void> | undefined;
      const next = (err?: unknown) => {
        if (err) throw err;
        nextPromise = dispatch(index + 1);
      };
      await Promise.resolve(handlers[index](req, res, next));
      if (nextPromise) await nextPromise;
    }

    await dispatch(0);

    return {
      status: res.statusCode as number,
      json: text ? (JSON.parse(text) as unknown) : undefined,
    };
  };
}

describe("vite template routes", () => {
  it("returns 400 for malformed PATCH JSON", async () => {
    const request = createHarness();

    const response = await request("PATCH", "/api/templates/template-1", "{", true);

    expect(response.status).toBe(400);
    expect(response.json).toEqual({
      error: "Invalid JSON in request body",
      code: "INVALID_JSON",
      committed: false,
    });
  });

  it("returns 413 for oversized PATCH JSON", async () => {
    const request = createHarness();
    const oversizedBody = `{"name":"${"x".repeat(10 * 1024 * 1024 + 1)}"}`;

    const response = await request("PATCH", "/api/templates/template-1", oversizedBody, true);

    expect(response.status).toBe(413);
    expect(response.json).toMatchObject({ error: expect.stringContaining("too large") });
  });
});
