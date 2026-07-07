import { describe, expect, it, vi } from "vitest";
import { createDirectVoiceTransport } from "../../../src/ai/voice/transport.js";

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: init?.status ?? 200,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
}

describe("createDirectVoiceTransport", () => {
  it("calls Groq transcription directly without the local voice route", async () => {
    const fetcher = vi.fn().mockResolvedValue(jsonResponse({ text: "hello world" }));
    const transport = createDirectVoiceTransport(fetcher as typeof fetch);

    await expect(transport.transcribeGroq("gsk-test", new Blob(["audio"]))).resolves.toBe(
      "hello world",
    );

    expect(fetcher).toHaveBeenCalledWith(
      "https://api.groq.com/openai/v1/audio/transcriptions",
      expect.objectContaining({
        method: "POST",
        headers: { Authorization: "Bearer gsk-test" },
      }),
    );
  });

  it("sanitizes Groq speech requests for direct synthesis", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(new ArrayBuffer(4)));
    const transport = createDirectVoiceTransport(fetcher as typeof fetch);

    const audio = await transport.synthesizeGroq("gsk-test", "hello", {
      voice: "Celeste-PlayAI",
      speed: 1.2,
    });

    expect(audio.byteLength).toBe(4);
    const [, init] = fetcher.mock.calls[0];
    expect(fetcher.mock.calls[0][0]).toBe("https://api.groq.com/openai/v1/audio/speech");
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      model: "playai-tts",
      input: "hello",
      voice: "Celeste-PlayAI",
      response_format: "wav",
      speed: 1.2,
    });
  });

  it("decodes Inworld NDJSON audio chunks for direct synthesis", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(`${JSON.stringify({ result: { audioContent: btoa("hi") } })}\n`),
        );
        controller.close();
      },
    });
    const fetcher = vi.fn().mockResolvedValue(new Response(stream, { status: 200 }));
    const transport = createDirectVoiceTransport(fetcher as typeof fetch);

    const audio = await transport.synthesizeInworld("iw-key", "hello", { voice: "Ashley" });

    expect(new TextDecoder().decode(audio)).toBe("hi");
    expect(fetcher.mock.calls[0][0]).toBe("https://api.inworld.ai/tts/v1/voice:stream");
    const body = JSON.parse((fetcher.mock.calls[0][1] as RequestInit).body as string);
    expect(body).toMatchObject({ text: "hello", voiceId: "Ashley" });
  });
});
