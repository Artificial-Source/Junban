import {
  AUDIO_TOO_LARGE_ERROR,
  MAX_AUDIO_SIZE,
  sanitizeGroqSpeechRequest,
  sanitizeInworldSpeechRequest,
} from "../../api/voice-contracts.js";
import type { STTOptions, TTSOptions, Voice } from "./interface.js";

export interface RemoteVoiceTransport {
  transcribeGroq(apiKey: string, audio: Blob, opts?: STTOptions): Promise<string>;
  synthesizeGroq(apiKey: string, text: string, opts?: TTSOptions): Promise<ArrayBuffer>;
  synthesizeInworld(apiKey: string, text: string, opts?: TTSOptions): Promise<ArrayBuffer>;
  listInworldVoices(apiKey: string): Promise<Voice[]>;
}

export type VoiceFetch = typeof fetch;

function getFetch(fetcher?: VoiceFetch): VoiceFetch {
  const activeFetch = fetcher ?? globalThis.fetch;
  if (!activeFetch) {
    throw new Error("Voice transport requires fetch support");
  }
  return activeFetch.bind(globalThis) as VoiceFetch;
}

function decodeBase64(value: string): Uint8Array {
  const binary = globalThis.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function concatByteArrays(chunks: Uint8Array[]): ArrayBuffer {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output.buffer;
}

async function readInworldAudio(response: Response): Promise<ArrayBuffer> {
  if (!response.body) {
    throw new Error("Empty response from Inworld");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks: Uint8Array[] = [];
  let ndjsonBuffer = "";

  const processLine = (line: string): void => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const chunk = JSON.parse(trimmed) as {
      error?: { message?: string };
      result?: { audioContent?: string };
    };
    if (chunk.error) {
      throw new Error(chunk.error.message ?? "Inworld stream error");
    }
    if (chunk.result?.audioContent) {
      chunks.push(decodeBase64(chunk.result.audioContent));
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    ndjsonBuffer += decoder.decode(value, { stream: true });

    while (ndjsonBuffer.includes("\n")) {
      const idx = ndjsonBuffer.indexOf("\n");
      const line = ndjsonBuffer.slice(0, idx);
      ndjsonBuffer = ndjsonBuffer.slice(idx + 1);
      processLine(line);
    }
  }

  ndjsonBuffer += decoder.decode();
  processLine(ndjsonBuffer);
  return concatByteArrays(chunks);
}

export function createDirectVoiceTransport(fetcher?: VoiceFetch): RemoteVoiceTransport {
  const voiceFetch = getFetch(fetcher);

  return {
    async transcribeGroq(apiKey, audio, opts) {
      if (audio.size > MAX_AUDIO_SIZE) {
        throw new Error(AUDIO_TOO_LARGE_ERROR);
      }
      const formData = new FormData();
      formData.append("file", audio, "audio.wav");
      formData.append("model", opts?.model ?? "whisper-large-v3-turbo");
      if (opts?.language) {
        formData.append("language", opts.language);
      }

      const response = await voiceFetch("https://api.groq.com/openai/v1/audio/transcriptions", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
        body: formData,
      });
      if (!response.ok) {
        const text = await response.text();
        throw new Error(`Groq STT error (${response.status}): ${text}`);
      }
      const data = (await response.json()) as { text?: string };
      return data.text ?? "";
    },

    async synthesizeGroq(apiKey, text, opts) {
      const body = sanitizeGroqSpeechRequest({
        model: "playai-tts",
        input: text,
        voice: opts?.voice ?? "Fritz-PlayAI",
        response_format: "wav",
        speed: opts?.speed,
      });
      const response = await voiceFetch("https://api.groq.com/openai/v1/audio/speech", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const textBody = await response.text();
        throw new Error(`Groq TTS error (${response.status}): ${textBody}`);
      }
      return response.arrayBuffer();
    },

    async synthesizeInworld(apiKey, text, opts) {
      const body = sanitizeInworldSpeechRequest({
        text,
        voiceId: opts?.voice || "Ashley",
        modelId: opts?.model || "inworld-tts-1.5-max",
        audioConfig: { audioEncoding: "MP3" },
        applyTextNormalization: "OFF",
      });
      const response = await voiceFetch("https://api.inworld.ai/tts/v1/voice:stream", {
        method: "POST",
        headers: {
          Authorization: `Basic ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const textBody = await response.text();
        throw new Error(`Inworld TTS error (${response.status}): ${textBody}`);
      }
      return readInworldAudio(response);
    },

    async listInworldVoices(apiKey) {
      const response = await voiceFetch("https://api.inworld.ai/tts/v1/voices", {
        headers: { Authorization: `Basic ${apiKey}` },
      });
      if (!response.ok) return [];
      const data = (await response.json()) as {
        voices?: { voiceId: string; displayName: string }[];
      };
      return (data.voices ?? []).map((voice) => ({ id: voice.voiceId, name: voice.displayName }));
    },
  };
}
