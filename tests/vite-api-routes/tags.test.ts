import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { registerTagRoutes } from "../../vite-api-routes/tags.js";

type Handler = (
  req: Record<string, unknown>,
  res: Record<string, unknown>,
  next: (err?: unknown) => void,
) => unknown;

function createHarness(services: unknown) {
  const handlers: Handler[] = [];
  const server = {
    middlewares: {
      use: vi.fn((handler: Handler) => handlers.push(handler)),
    },
  } as never;

  registerTagRoutes(server, async () => services);

  return async function request(method: string, url: string, body?: unknown, rawBody = false) {
    const req = Readable.from(
      body === undefined ? [] : [Buffer.from(rawBody ? String(body) : JSON.stringify(body))],
    ) as Record<string, unknown>;
    req.method = method;
    req.url = url;
    req.headers = { host: "localhost", "content-type": "application/json" };

    let ended = false;
    let text = "";
    const res = {
      statusCode: 200,
      setHeader: vi.fn(),
      end(chunk?: string) {
        ended = true;
        if (chunk) text += chunk;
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
      text,
      json: text ? (JSON.parse(text) as unknown) : undefined,
    };
  };
}

describe("vite tag routes", () => {
  it("supports GET, POST, and DELETE parity with Hono tag routes", async () => {
    const services = {
      tagService: {
        list: vi.fn().mockResolvedValue([{ id: "tag-1", name: "urgent", color: "#fff" }]),
        create: vi.fn().mockResolvedValue({ id: "tag-2", name: "home", color: "#000" }),
        delete: vi.fn().mockResolvedValue(true),
      },
    };
    const request = createHarness(services);

    await expect(request("GET", "/api/tags")).resolves.toMatchObject({
      status: 200,
      json: [{ id: "tag-1", name: "urgent", color: "#fff" }],
    });

    await expect(request("POST", "/api/tags", { name: "home" })).resolves.toMatchObject({
      status: 201,
      json: { id: "tag-2", name: "home", color: "#000" },
    });
    expect(services.tagService.create).toHaveBeenCalledWith("home", undefined);

    await expect(request("DELETE", "/api/tags/tag-2?unused=true")).resolves.toMatchObject({
      status: 204,
    });
    expect(services.tagService.delete).toHaveBeenCalledWith("tag-2");
  });

  it("validates POST payloads", async () => {
    const services = { tagService: { create: vi.fn() } };
    const request = createHarness(services);

    const response = await request("POST", "/api/tags", { name: "" });

    expect(response.status).toBe(400);
    expect(response.json).toMatchObject({ error: "Validation failed" });
    expect(services.tagService.create).not.toHaveBeenCalled();
  });

  it("returns 413 for oversized JSON bodies", async () => {
    const services = { tagService: { create: vi.fn() } };
    const request = createHarness(services);
    const oversizedBody = `{"name":"${"x".repeat(10 * 1024 * 1024 + 1)}"}`;

    const response = await request("POST", "/api/tags", oversizedBody, true);

    expect(response.status).toBe(413);
    expect(response.json).toMatchObject({ error: expect.stringContaining("too large") });
    expect(services.tagService.create).not.toHaveBeenCalled();
  });
});
