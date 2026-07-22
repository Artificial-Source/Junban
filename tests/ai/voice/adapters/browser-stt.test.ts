import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BrowserSTTProvider,
  SpeechRecognitionPermissionError,
} from "../../../../src/ai/voice/adapters/browser-stt.js";

const logger = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("../../../../src/utils/logger.js", () => ({
  createLogger: () => logger,
}));

function resultEvent(transcript: string): SpeechRecognitionEvent {
  return {
    results: [[{ transcript }]],
  } as unknown as SpeechRecognitionEvent;
}

class MockSpeechRecognition {
  continuous = false;
  interimResults = false;
  lang = "";
  maxAlternatives = 0;
  onresult: ((event: SpeechRecognitionEvent) => void) | null = null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null = null;
  onend: (() => void) | null = null;
  onstart: (() => void) | null = null;
  start = vi.fn();
  stop = vi.fn();
  abort = vi.fn(() => {
    // Browsers may synchronously dispatch abort callbacks. The adapter must detach first.
    this.onerror?.({ error: "aborted" } as SpeechRecognitionErrorEvent);
    this.onend?.();
  });

  constructor() {
    recognitions.push(this);
  }
}

const recognitions: MockSpeechRecognition[] = [];

function installSpeechRecognition(): void {
  vi.stubGlobal("window", {
    SpeechRecognition: MockSpeechRecognition,
  });
}

describe("BrowserSTTProvider", () => {
  let provider: BrowserSTTProvider;

  beforeEach(() => {
    vi.clearAllMocks();
    recognitions.length = 0;
    provider = new BrowserSTTProvider();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("has correct id and name", () => {
    expect(provider.id).toBe("browser-stt");
    expect(provider.name).toBe("Browser (Web Speech API)");
    expect(provider.needsApiKey).toBe(false);
  });

  it("transcribe() throws (blob mode not supported)", async () => {
    const blob = new Blob(["test"], { type: "audio/wav" });
    await expect(provider.transcribe(blob)).rejects.toThrow(
      "does not support transcribing audio blobs",
    );
  });

  it("isAvailable returns false when SpeechRecognition is not available", async () => {
    const available = await provider.isAvailable();
    expect(available).toBe(false);
  });

  it("isAvailable returns true when SpeechRecognition is available", async () => {
    installSpeechRecognition();
    await expect(provider.isAvailable()).resolves.toBe(true);
  });

  it("startLiveRecognition rejects when SpeechRecognition is not supported", async () => {
    await expect(provider.startLiveRecognition()).rejects.toThrow("not supported");
  });

  it("returns a normal recognition result and detaches callbacks", async () => {
    installSpeechRecognition();

    const pending = provider.startLiveRecognition({ language: "fr-FR" });
    const recognition = recognitions[0];
    recognition.onresult?.(resultEvent("bonjour"));

    await expect(pending).resolves.toBe("bonjour");
    expect(recognition.lang).toBe("fr-FR");
    expect(recognition.stop).toHaveBeenCalledOnce();
    expect(recognition.onresult).toBeNull();
    expect(recognition.onerror).toBeNull();
    expect(recognition.onend).toBeNull();
  });

  it("physically aborts after fencing synchronous and late callbacks", async () => {
    installSpeechRecognition();
    const controller = new AbortController();
    const removeAbortListener = vi.spyOn(controller.signal, "removeEventListener");

    const pending = provider.startLiveRecognition(undefined, controller.signal);
    const recognition = recognitions[0];
    const lateResult = recognition.onresult;

    controller.abort();
    lateResult?.(resultEvent("must never escape"));

    await expect(pending).resolves.toBe("");
    expect(recognition.abort).toHaveBeenCalledOnce();
    expect(recognition.onresult).toBeNull();
    expect(recognition.onerror).toBeNull();
    expect(recognition.onend).toBeNull();
    expect(removeAbortListener).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("does not start recognition for an already-aborted invocation", async () => {
    installSpeechRecognition();
    const controller = new AbortController();
    controller.abort();

    await expect(provider.startLiveRecognition(undefined, controller.signal)).resolves.toBe("");
    expect(recognitions).toHaveLength(0);
  });

  it.each(["aborted", "no-speech"])("treats %s as a silent empty result", async (error) => {
    installSpeechRecognition();

    const pending = provider.startLiveRecognition();
    recognitions[0].onerror?.({ error } as SpeechRecognitionErrorEvent);

    await expect(pending).resolves.toBe("");
  });

  it.each(["not-allowed", "service-not-allowed"])(
    "preserves the %s permission denial code",
    async (error) => {
      installSpeechRecognition();

      const pending = provider.startLiveRecognition();
      recognitions[0].onerror?.({ error } as SpeechRecognitionErrorEvent);

      await expect(pending).rejects.toMatchObject<Partial<SpeechRecognitionPermissionError>>({
        name: "SpeechRecognitionPermissionError",
        code: error,
      });
    },
  );

  it("logs transcript length without logging transcript content", async () => {
    installSpeechRecognition();

    const pending = provider.startLiveRecognition();
    recognitions[0].onresult?.(resultEvent("private spoken task"));
    await pending;

    expect(logger.debug).toHaveBeenCalledWith("BrowserSTT onresult", { transcriptLength: 19 });
    expect(JSON.stringify(logger.debug.mock.calls)).not.toContain("private spoken task");
  });
});
