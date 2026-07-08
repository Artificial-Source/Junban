import { Readable } from "node:stream";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { tagRoutes } from "../../src/api/tags.js";
import { registerTagRoutes } from "../../vite-api-routes/tags.js";

type Handler = (
  req: Record<string, unknown>,
  res: Record<string, unknown>,
  next: (err?: unknown) => void,
) => unknown;

type RouteResponse = {
  status: number;
  text: string;
  json: unknown;
};

type RequestPayload =
  | {
      type: "json";
      value: unknown;
    }
  | {
      type: "raw";
      value: string;
    };

const INVALID_JSON_BODY_ERROR = "Invalid JSON in request body";
const INVALID_TAG_ID_ENCODING_ERROR = "Invalid URL encoding";

function jsonPayload(value: unknown): RequestPayload {
  return { type: "json", value };
}

function rawPayload(value: string): RequestPayload {
  return { type: "raw", value };
}

function createTagServices() {
  return {
    tagService: {
      list: vi.fn().mockResolvedValue([{ id: "tag-1", name: "urgent", color: "#fff" }]),
      create: vi.fn().mockResolvedValue({ id: "tag-2", name: "home", color: "#000" }),
      delete: vi.fn().mockResolvedValue(true),
    },
  };
}

type TagServices = ReturnType<typeof createTagServices>;

function parseResponseText(text: string): unknown {
  return text ? (JSON.parse(text) as unknown) : undefined;
}

function serviceCalls(services: TagServices) {
  return {
    list: services.tagService.list.mock.calls,
    create: services.tagService.create.mock.calls,
    delete: services.tagService.delete.mock.calls,
  };
}

function createViteHarness(services: unknown) {
  const handlers: Handler[] = [];
  const server = {
    middlewares: {
      use: vi.fn((handler: Handler) => handlers.push(handler)),
    },
  } as never;

  registerTagRoutes(server, async () => services);

  return async function request(
    method: string,
    url: string,
    payload?: RequestPayload,
  ): Promise<RouteResponse> {
    const req = Readable.from(
      payload === undefined
        ? []
        : [Buffer.from(payload.type === "raw" ? payload.value : JSON.stringify(payload.value))],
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
      json: parseResponseText(text),
    };
  };
}

function createHonoHarness(services: unknown) {
  const app = new Hono();
  app.onError((err, c) => {
    let message = err instanceof Error ? err.message : "Internal server error";
    let status = 500;

    if (err instanceof SyntaxError) {
      status = 400;
      message = INVALID_JSON_BODY_ERROR;
    } else if (message.includes("Invalid JSON") || message.includes("cycle")) {
      status = 400;
    }

    return c.json(
      { error: status >= 500 ? "Internal server error" : message },
      status as 400 | 500,
    );
  });
  app.route("/api/tags", tagRoutes(services as never));

  return async function request(
    method: string,
    url: string,
    payload?: RequestPayload,
  ): Promise<RouteResponse> {
    const init: RequestInit = {
      method,
      headers: { "Content-Type": "application/json" },
    };
    if (payload !== undefined) {
      init.body = payload.type === "raw" ? payload.value : JSON.stringify(payload.value);
    }

    const response = await app.request(`http://localhost${url}`, init);
    const text = await response.text();
    return {
      status: response.status,
      text,
      json: parseResponseText(text),
    };
  };
}

async function expectTagRouteParity(
  method: string,
  url: string,
  payload?: RequestPayload,
  configureServices?: (services: TagServices) => void,
): Promise<{ response: RouteResponse; calls: ReturnType<typeof serviceCalls> }> {
  const honoServices = createTagServices();
  const viteServices = createTagServices();
  configureServices?.(honoServices);
  configureServices?.(viteServices);
  const honoRequest = createHonoHarness(honoServices);
  const viteRequest = createViteHarness(viteServices);

  const [honoResponse, viteResponse] = await Promise.all([
    honoRequest(method, url, payload),
    viteRequest(method, url, payload),
  ]);

  expect(viteResponse).toEqual(honoResponse);
  expect(serviceCalls(viteServices)).toEqual(serviceCalls(honoServices));

  return { response: honoResponse, calls: serviceCalls(honoServices) };
}

describe("vite tag routes", () => {
  it("keeps Hono and Vite tag routes in parity for representative cases", async () => {
    await expect(expectTagRouteParity("GET", "/api/tags")).resolves.toMatchObject({
      response: {
        status: 200,
        json: [{ id: "tag-1", name: "urgent", color: "#fff" }],
      },
      calls: { list: [[]], create: [], delete: [] },
    });

    await expect(
      expectTagRouteParity("POST", "/api/tags", jsonPayload({ name: "home", color: "#000" })),
    ).resolves.toMatchObject({
      response: {
        status: 201,
        json: { id: "tag-2", name: "home", color: "#000" },
      },
      calls: { list: [], create: [["home", "#000"]], delete: [] },
    });

    await expect(
      expectTagRouteParity("DELETE", "/api/tags/tag-2?unused=true"),
    ).resolves.toMatchObject({
      response: { status: 204, text: "" },
      calls: { list: [], create: [], delete: [["tag-2"]] },
    });

    await expect(
      expectTagRouteParity("POST", "/api/tags", jsonPayload({ name: "" })),
    ).resolves.toMatchObject({
      response: { status: 400, json: { error: "Validation failed" } },
      calls: { list: [], create: [], delete: [] },
    });
  });

  it("masks tag service failures consistently", async () => {
    await expect(
      expectTagRouteParity("GET", "/api/tags", undefined, (services) => {
        services.tagService.list.mockRejectedValue(new Error("database path leaked"));
      }),
    ).resolves.toMatchObject({
      response: { status: 500, json: { error: "Internal server error" } },
      calls: { list: [[]], create: [], delete: [] },
    });
  });

  it("keeps empty and malformed JSON body errors in parity", async () => {
    await expect(expectTagRouteParity("POST", "/api/tags")).resolves.toMatchObject({
      response: { status: 400, json: { error: INVALID_JSON_BODY_ERROR } },
      calls: { list: [], create: [], delete: [] },
    });

    await expect(expectTagRouteParity("POST", "/api/tags", rawPayload("{"))).resolves.toMatchObject(
      {
        response: { status: 400, json: { error: INVALID_JSON_BODY_ERROR } },
        calls: { list: [], create: [], delete: [] },
      },
    );
  });

  it("keeps encoded DELETE ids and malformed encodings in parity", async () => {
    await expect(
      expectTagRouteParity("DELETE", "/api/tags/id%20with%2Fslash%25?unused=true"),
    ).resolves.toMatchObject({
      response: { status: 204, text: "" },
      calls: { list: [], create: [], delete: [["id with/slash%"]] },
    });

    await expect(expectTagRouteParity("DELETE", "/api/tags/bad%ZZ")).resolves.toMatchObject({
      response: { status: 400, json: { error: INVALID_TAG_ID_ENCODING_ERROR } },
      calls: { list: [], create: [], delete: [] },
    });
  });

  it("returns 413 for oversized JSON bodies", async () => {
    const services = { tagService: { create: vi.fn() } };
    const request = createViteHarness(services);
    const oversizedBody = `{"name":"${"x".repeat(10 * 1024 * 1024 + 1)}"}`;

    const response = await request("POST", "/api/tags", rawPayload(oversizedBody));

    expect(response.status).toBe(413);
    expect(response.json).toMatchObject({ error: expect.stringContaining("too large") });
    expect(services.tagService.create).not.toHaveBeenCalled();
  });
});
