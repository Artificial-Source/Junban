import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { registerAIRoutes } from "../../vite-api-routes/ai.js";

type Handler = (
  req: Record<string, unknown>,
  res: Record<string, unknown>,
  next: (err?: unknown) => void,
) => unknown;

function createHarness() {
  const handlers: Handler[] = [];
  const settings = new Map<string, { value: string }>();
  const svc = {
    storage: {
      getAppSetting: vi.fn((key: string) => settings.get(key)),
      setAppSetting: vi.fn((key: string, value: string) => settings.set(key, { value })),
      deleteAppSetting: vi.fn((key: string) => settings.delete(key)),
      listAiMemories: vi.fn(() => []),
      updateAiMemory: vi.fn(),
      deleteAiMemory: vi.fn(),
      listChatSessions: vi.fn(() => []),
      renameChatSession: vi.fn(),
      deleteChatSession: vi.fn(),
      listChatMessages: vi.fn(() => []),
    },
    chatManager: {
      clearSession: vi.fn(),
      getSession: vi.fn(() => null),
      setSession: vi.fn(),
    },
    aiProviderRegistry: {
      getAll: vi.fn(() => []),
      createExecutor: vi.fn(() => ({})),
    },
  };
  const server = {
    middlewares: {
      use: vi.fn((handler: Handler) => handlers.push(handler)),
    },
  } as never;

  registerAIRoutes(server, async () => svc);

  async function request(method: string, url: string, body?: unknown, raw = false) {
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
      write(chunk: string | Buffer) {
        text += chunk.toString();
      },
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
  }

  return { request, svc, settings };
}

describe("vite AI routes", () => {
  it("rejects disallowed provider base URLs when saving config", async () => {
    const { request, svc } = createHarness();

    const response = await request("PUT", "/api/ai/config", {
      provider: "lmstudio",
      baseUrl: "http://169.254.169.254/latest/meta-data",
    });

    expect(response.status).toBe(400);
    expect(response.json).toEqual({ error: "Invalid baseUrl" });
    expect(svc.storage.setAppSetting).not.toHaveBeenCalled();
  });

  it("returns 400 for malformed config JSON", async () => {
    const { request } = createHarness();

    const response = await request("PUT", "/api/ai/config", "{", true);

    expect(response.status).toBe(400);
    expect(response.json).toEqual({ error: "Invalid JSON in request body" });
  });

  it("validates AI chat bodies like Hono", async () => {
    const { request } = createHarness();

    const response = await request("POST", "/api/ai/chat", { message: "" });

    expect(response.status).toBe(400);
    expect(response.json).toMatchObject({ error: "Validation failed" });
  });

  it("validates AI memory categories like Hono", async () => {
    const { request, svc } = createHarness();

    const response = await request("PUT", "/api/ai/memories/mem-1", {
      content: "remember this",
      category: "not-a-category",
    });

    expect(response.status).toBe(400);
    expect(response.json).toMatchObject({ error: "Validation failed" });
    expect(svc.storage.updateAiMemory).not.toHaveBeenCalled();
  });
});
