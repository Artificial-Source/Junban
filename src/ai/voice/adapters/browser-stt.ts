/**
 * Browser STT adapter wrapping the Web Speech API.
 * Free, no API key required. Default/fallback STT provider.
 */

import type { STTProviderPlugin, STTOptions } from "../interface.js";
import { SpeechRecognitionPermissionError } from "../speech-recognition-error.js";
import { createLogger } from "../../../utils/logger.js";

export {
  SpeechRecognitionPermissionError,
  isSpeechRecognitionPermissionError,
} from "../speech-recognition-error.js";

const log = createLogger("voice");

export class BrowserSTTProvider implements STTProviderPlugin {
  readonly id = "browser-stt";
  readonly name = "Browser (Web Speech API)";
  readonly needsApiKey = false;

  async transcribe(audio: Blob, opts?: STTOptions): Promise<string> {
    // Web Speech API doesn't accept audio blobs — it records from the microphone directly.
    // This method is only called by the push-to-talk / VAD path which records audio.
    // For Browser STT, we use the live recognition approach instead.
    // This path is a no-op; the live recognition is handled by startLiveRecognition().
    void audio;
    void opts;
    throw new Error(
      "Browser STT does not support transcribing audio blobs. Use startLiveRecognition() instead.",
    );
  }

  /** Start live recognition from the microphone. Returns an empty result when cancelled. */
  startLiveRecognition(opts?: STTOptions, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) return Promise.resolve("");

    return new Promise((resolve, reject) => {
      const SpeechRecognitionCtor =
        typeof window === "undefined"
          ? undefined
          : window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRecognitionCtor) {
        reject(new Error("SpeechRecognition not supported in this browser"));
        return;
      }

      const recognition = new SpeechRecognitionCtor();
      recognition.continuous = false;
      recognition.interimResults = false;
      recognition.lang = opts?.language ?? "en-US";
      recognition.maxAlternatives = 1;

      let settled = false;

      const detach = () => {
        recognition.onresult = null;
        recognition.onerror = null;
        recognition.onend = null;
        recognition.onstart = null;
        signal?.removeEventListener("abort", handleAbort);
      };

      const settleEmpty = () => {
        if (settled) return;
        settled = true;
        detach();
        resolve("");
      };

      const handleAbort = () => {
        if (settled) return;
        // Fence and detach before abort(): browsers may dispatch abort callbacks synchronously.
        settled = true;
        detach();
        try {
          recognition.abort();
        } catch {
          // Recognition may already have ended; cancellation remains a silent empty result.
        }
        resolve("");
      };

      recognition.onresult = (event: SpeechRecognitionEvent) => {
        if (settled || signal?.aborted) return;
        settled = true;
        const transcript = event.results[0]?.[0]?.transcript ?? "";
        detach();
        log.debug("BrowserSTT onresult", { transcriptLength: transcript.length });
        try {
          recognition.stop();
        } catch {
          // The result remains authoritative even if the browser already stopped recognition.
        }
        resolve(transcript);
      };

      recognition.onerror = (event: SpeechRecognitionErrorEvent) => {
        if (settled || signal?.aborted) return;
        const errorType = event.error;
        log.debug("BrowserSTT onerror", { errorType });
        if (errorType === "no-speech" || errorType === "aborted") {
          settleEmpty();
          return;
        }

        settled = true;
        detach();
        if (errorType === "not-allowed" || errorType === "service-not-allowed") {
          reject(new SpeechRecognitionPermissionError(errorType));
          return;
        }
        reject(new Error(`Speech recognition error: ${errorType}`));
      };

      recognition.onend = () => {
        if (settled || signal?.aborted) return;
        log.debug("BrowserSTT onend (no result)");
        settleEmpty();
      };

      signal?.addEventListener("abort", handleAbort, { once: true });
      if (signal?.aborted) {
        handleAbort();
        return;
      }

      log.debug("BrowserSTT recognition.start()");
      try {
        recognition.start();
      } catch (error) {
        if (settled) return;
        settled = true;
        detach();
        reject(error);
      }
    });
  }

  async isAvailable(): Promise<boolean> {
    return (
      typeof window !== "undefined" &&
      ("SpeechRecognition" in window || "webkitSpeechRecognition" in window)
    );
  }
}
