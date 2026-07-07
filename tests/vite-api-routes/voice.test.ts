import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { registerVoiceRoutes } from "../../vite-api-routes/voice.js";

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

  registerVoiceRoutes(server, async () => ({}));

  return async function request(
    method: string,
    url: string,
    body?: unknown,
    headers: Record<string, string> = {},
    raw = false,
  ) {
    const chunks =
      body === undefined ? [] : [Buffer.from(raw ? String(body) : JSON.stringify(body))];
    const req = Readable.from(chunks) as Record<string, unknown>;
    req.method = method;
    req.url = url;
    req.headers = { host: "localhost", "content-type": "application/json", ...headers };

    let ended = false;
    let text = "";
    const res = {
      statusCode: 200,
      headersSent: false,
      setHeader: vi.fn(),
      write(chunk: Buffer) {
        text += chunk.toString("utf-8");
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

    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }

    return {
      status: res.statusCode as number,
      text,
      json,
    };
  };
}

describe("vite voice routes", () => {
  it("rejects oversized transcribe uploads before proxying", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const request = createHarness();

    const response = await request("POST", "/api/voice/transcribe", undefined, {
      "x-api-key": "key",
      "content-length": String(26 * 1024 * 1024),
    });

    expect(response.status).toBe(413);
    expect(response.json).toEqual({ error: "Request body too large (max 25MB)" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects oversized synthesize JSON before proxying", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const request = createHarness();

    const response = await request(
      "POST",
      "/api/voice/synthesize",
      { input: "hello" },
      {
        "x-api-key": "key",
        "content-length": String(26 * 1024 * 1024),
      },
    );

    expect(response.status).toBe(413);
    expect(response.json).toEqual({ error: "Request body too large (max 25MB)" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects oversized Inworld synthesize JSON before proxying", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const request = createHarness();

    const response = await request(
      "POST",
      "/api/voice/inworld-synthesize",
      { text: "hello" },
      {
        "x-api-key": "key",
        "content-length": String(26 * 1024 * 1024),
      },
    );

    expect(response.status).toBe(413);
    expect(response.json).toEqual({ error: "Request body too large (max 25MB)" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 400 for invalid synthesize JSON", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const request = createHarness();

    const response = await request(
      "POST",
      "/api/voice/synthesize",
      "{",
      { "x-api-key": "key" },
      true,
    );

    expect(response.status).toBe(400);
    expect(response.json).toEqual({ error: "Invalid JSON in request body" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 413 for oversized chunked synthesize JSON", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const request = createHarness();

    const response = await request(
      "POST",
      "/api/voice/synthesize",
      { input: "x".repeat(26 * 1024 * 1024) },
      { "x-api-key": "key" },
    );

    expect(response.status).toBe(413);
    expect(response.json).toEqual({ error: "Request body too large (max 25MB)" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards Inworld voice/model/audio settings selected by the adapter", async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"result":{"audioContent":"AQID"}}\n'));
        controller.close();
      },
    });
    const fetchMock = vi.fn().mockResolvedValue(new Response(stream, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const request = createHarness();

    await request(
      "POST",
      "/api/voice/inworld-synthesize",
      {
        text: "hello",
        voiceId: "Ashley",
        modelId: "inworld-tts-1.5-mini",
        audioConfig: { audioEncoding: "MP3" },
        applyTextNormalization: "OFF",
        ignored: "drop",
      },
      { "x-api-key": "key" },
    );

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.inworld.ai/tts/v1/voice:stream",
      expect.objectContaining({
        body: JSON.stringify({
          text: "hello",
          voiceId: "Ashley",
          modelId: "inworld-tts-1.5-mini",
          audioConfig: { audioEncoding: "MP3" },
          applyTextNormalization: "OFF",
        }),
      }),
    );
  });

  it("sanitizes Groq synthesize payloads like the Hono route", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "Content-Type": "audio/wav" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const request = createHarness();

    await request(
      "POST",
      "/api/voice/synthesize",
      { model: "m", input: "hello", voice: "v", ignored: "drop" },
      { "x-api-key": "key" },
    );

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.groq.com/openai/v1/audio/speech",
      expect.objectContaining({
        body: JSON.stringify({ model: "m", input: "hello", voice: "v" }),
      }),
    );
  });
});
