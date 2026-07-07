import { describe, expect, it } from "vitest";
import { createDefaultVoiceRegistry } from "../../../src/ai/voice/provider.js";

describe("createDefaultVoiceRegistry", () => {
  it("does not register Inworld TTS when API key is missing", () => {
    const registry = createDefaultVoiceRegistry();
    expect(registry.getTTS("inworld-tts")).toBeUndefined();
  });

  it("registers Inworld TTS when API key is configured", () => {
    const registry = createDefaultVoiceRegistry({ inworldApiKey: "inworld-key" });
    expect(registry.getTTS("inworld-tts")).toBeDefined();
  });

  it("injects a shared voice transport into remote providers", async () => {
    const transport = {
      transcribeGroq: async () => "direct transcript",
      synthesizeGroq: async () => new ArrayBuffer(3),
      synthesizeInworld: async () => new ArrayBuffer(5),
      listInworldVoices: async () => [{ id: "ashley", name: "Ashley" }],
    };

    const registry = createDefaultVoiceRegistry({
      groqApiKey: "groq-key",
      inworldApiKey: "inworld-key",
      transport,
    });

    const stt = registry.getSTT("groq-stt");
    const groqTts = registry.getTTS("groq-tts");
    const inworldTts = registry.getTTS("inworld-tts");

    await expect(stt?.transcribe(new Blob(["audio"]))).resolves.toBe("direct transcript");
    await expect(groqTts?.synthesize("hello")).resolves.toHaveProperty("byteLength", 3);
    await expect(inworldTts?.synthesize("hello")).resolves.toHaveProperty("byteLength", 5);
    await expect(inworldTts?.getVoices?.()).resolves.toEqual([{ id: "ashley", name: "Ashley" }]);
  });
});
