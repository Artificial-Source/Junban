/**
 * Groq STT adapter using Whisper via OpenAI-compatible API.
 * Proxied through vite middleware to avoid CORS.
 */

import { apiFetch } from "../../../ui/api/helpers.js";
import type { STTProviderPlugin, STTOptions } from "../interface.js";
import type { RemoteVoiceTransport } from "../transport.js";

export class GroqSTTProvider implements STTProviderPlugin {
  readonly id = "groq-stt";
  readonly name = "Groq (Whisper)";
  readonly needsApiKey = true;

  private apiKey: string;
  private baseUrl: string;
  private transport: RemoteVoiceTransport | undefined;

  constructor(apiKey: string, baseUrl = "/api/voice/transcribe", transport?: RemoteVoiceTransport) {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl;
    this.transport = transport;
  }

  async transcribe(audio: Blob, opts?: STTOptions): Promise<string> {
    if (this.transport) {
      return this.transport.transcribeGroq(this.apiKey, audio, opts);
    }

    const formData = new FormData();
    formData.append("file", audio, "audio.wav");
    formData.append("model", opts?.model ?? "whisper-large-v3-turbo");
    if (opts?.language) {
      formData.append("language", opts.language);
    }

    const res = await apiFetch(this.baseUrl, {
      method: "POST",
      headers: { "X-Api-Key": this.apiKey },
      body: formData,
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Groq STT error (${res.status}): ${text}`);
    }

    const data = await res.json();
    return data.text ?? "";
  }

  async isAvailable(): Promise<boolean> {
    return !!this.apiKey;
  }
}
