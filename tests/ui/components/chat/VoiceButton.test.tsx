import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { STTProviderPlugin } from "../../../../src/ai/voice/interface.js";
import { SpeechRecognitionPermissionError } from "../../../../src/ai/voice/speech-recognition-error.js";
import { VoiceButton } from "../../../../src/ui/components/chat/VoiceButton.js";
import type { useVoiceContext } from "../../../../src/ui/context/VoiceContext.js";

vi.mock("lucide-react", () => ({
  Mic: () => <svg data-testid="mic-icon" />,
  Loader2: () => <svg data-testid="loader-icon" />,
  Volume2: () => <svg data-testid="volume-icon" />,
}));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type BrowserProvider = STTProviderPlugin & {
  startLiveRecognition: (opts?: unknown, signal?: AbortSignal) => Promise<string>;
};

function createBrowserProvider(
  startLiveRecognition: BrowserProvider["startLiveRecognition"],
): BrowserProvider {
  return {
    id: "browser-stt",
    name: "Browser",
    needsApiKey: false,
    transcribe: vi.fn(),
    isAvailable: vi.fn().mockResolvedValue(true),
    startLiveRecognition,
  };
}

function createVoice(
  provider: STTProviderPlugin,
  overrides: Partial<ReturnType<typeof useVoiceContext>> = {},
): ReturnType<typeof useVoiceContext> {
  return {
    settings: {
      sttProviderId: provider.id,
      ttsProviderId: "browser-tts",
      voiceMode: "push-to-talk",
      ttsEnabled: false,
      autoSend: true,
      ttsVoice: "",
      ttsModel: "",
      groqApiKey: "",
      inworldApiKey: "",
      microphoneId: "",
      smartEndpoint: false,
      gracePeriodMs: 1500,
    },
    updateSettings: vi.fn(),
    registry: {} as ReturnType<typeof useVoiceContext>["registry"],
    sttProvider: provider,
    ttsProvider: undefined,
    ttsVoices: [],
    ttsModels: [],
    isListening: false,
    isTranscribing: false,
    isSpeaking: false,
    ensureRegistryLoaded: vi.fn().mockResolvedValue(undefined),
    localProvidersLoaded: false,
    ensureLocalProvidersLoaded: vi.fn().mockResolvedValue(undefined),
    startListening: vi.fn(),
    stopListening: vi.fn(),
    speak: vi.fn().mockResolvedValue(undefined),
    cancelSpeech: vi.fn(),
    transcribeAudio: vi.fn().mockResolvedValue(""),
    ...overrides,
  };
}

describe("VoiceButton browser recognition lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps Stop operable during capture and physically aborts before ignoring a late result", async () => {
    const recognition = deferred<string>();
    const signals: AbortSignal[] = [];
    const provider = createBrowserProvider((_opts, signal) => {
      if (signal) signals.push(signal);
      return recognition.promise;
    });
    const onResult = vi.fn();
    const { rerender } = render(
      <VoiceButton onResult={onResult} disabled={false} voice={createVoice(provider)} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
    const stopButton = screen.getByRole("button", { name: "Stop voice input" });
    expect(stopButton).not.toBeDisabled();

    rerender(
      <VoiceButton
        onResult={onResult}
        disabled={false}
        voice={createVoice(provider, { isTranscribing: true })}
      />,
    );
    expect(screen.getByRole("button", { name: "Stop voice input" })).not.toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Stop voice input" }));
    expect(signals[0].aborted).toBe(true);
    rerender(<VoiceButton onResult={onResult} disabled={false} voice={createVoice(provider)} />);
    expect(screen.getByRole("button", { name: "Start voice input" })).toBeInTheDocument();

    await act(async () => recognition.resolve("late private text"));
    expect(onResult).not.toHaveBeenCalled();
  });

  it("fences stop-then-restart so only the replacement result is delivered", async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const invocations = [first, second];
    const signals: AbortSignal[] = [];
    const provider = createBrowserProvider((_opts, signal) => {
      if (signal) signals.push(signal);
      return invocations.shift()!.promise;
    });
    const onResult = vi.fn();
    render(<VoiceButton onResult={onResult} disabled={false} voice={createVoice(provider)} />);

    fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop voice input" }));
    fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));

    await act(async () => first.resolve("superseded"));
    expect(onResult).not.toHaveBeenCalled();

    await act(async () => second.resolve("current result"));
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);
    expect(onResult).toHaveBeenCalledWith("current result");
  });

  it("aborts and fences recognition on unmount", async () => {
    const recognition = deferred<string>();
    let signal: AbortSignal | undefined;
    const provider = createBrowserProvider((_opts, nextSignal) => {
      signal = nextSignal;
      return recognition.promise;
    });
    const onResult = vi.fn();
    const { unmount } = render(
      <VoiceButton onResult={onResult} disabled={false} voice={createVoice(provider)} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
    unmount();
    expect(signal?.aborted).toBe(true);

    await act(async () => recognition.resolve("after unmount"));
    expect(onResult).not.toHaveBeenCalled();
  });

  it("aborts and fences recognition when the provider is replaced", async () => {
    const first = deferred<string>();
    let firstSignal: AbortSignal | undefined;
    const firstProvider = createBrowserProvider((_opts, signal) => {
      firstSignal = signal;
      return first.promise;
    });
    const secondProvider = createBrowserProvider(() => Promise.resolve("replacement"));
    const onResult = vi.fn();
    const { rerender } = render(
      <VoiceButton onResult={onResult} disabled={false} voice={createVoice(firstProvider)} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
    rerender(
      <VoiceButton onResult={onResult} disabled={false} voice={createVoice(secondProvider)} />,
    );

    expect(firstSignal?.aborted).toBe(true);
    await act(async () => first.resolve("old provider result"));
    expect(onResult).not.toHaveBeenCalled();
  });

  it("aborts and fences recognition when voice mode changes", async () => {
    const recognition = deferred<string>();
    let signal: AbortSignal | undefined;
    const provider = createBrowserProvider((_opts, nextSignal) => {
      signal = nextSignal;
      return recognition.promise;
    });
    const onResult = vi.fn();
    const voice = createVoice(provider);
    const { rerender } = render(<VoiceButton onResult={onResult} disabled={false} voice={voice} />);

    fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
    rerender(
      <VoiceButton
        onResult={onResult}
        disabled={false}
        voice={{ ...voice, settings: { ...voice.settings, voiceMode: "off" } }}
      />,
    );

    expect(signal?.aborted).toBe(true);
    await act(async () => recognition.resolve("old mode result"));
    expect(onResult).not.toHaveBeenCalled();
  });

  it("aborts active recognition on a disabled transition", async () => {
    const recognition = deferred<string>();
    let signal: AbortSignal | undefined;
    const provider = createBrowserProvider((_opts, nextSignal) => {
      signal = nextSignal;
      return recognition.promise;
    });
    const onResult = vi.fn();
    const voice = createVoice(provider);
    const { rerender } = render(<VoiceButton onResult={onResult} disabled={false} voice={voice} />);

    fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
    rerender(<VoiceButton onResult={onResult} disabled voice={voice} />);

    await waitFor(() => expect(signal?.aborted).toBe(true));
    expect(screen.getByRole("button", { name: "Start voice input" })).toBeDisabled();
  });

  it.each(["not-allowed", "service-not-allowed"])(
    "shows accessible retry guidance for %s",
    async (code) => {
      const first = deferred<string>();
      const second = deferred<string>();
      const provider = createBrowserProvider(
        vi
          .fn()
          .mockImplementationOnce(() => first.promise)
          .mockImplementationOnce(() => second.promise),
      );
      const onResult = vi.fn();
      render(<VoiceButton onResult={onResult} disabled={false} voice={createVoice(provider)} />);

      fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
      await act(async () => first.reject(new SpeechRecognitionPermissionError(code)));

      const alert = screen.getByRole("alert");
      expect(alert).toHaveTextContent(/microphone access was denied/i);
      const retryControl = screen.getByRole("button", { name: "Retry voice input" });
      expect(retryControl).toHaveAttribute("aria-describedby", alert.id);

      fireEvent.click(screen.getByRole("button", { name: "Retry microphone access" }));
      expect(provider.startLiveRecognition).toHaveBeenCalledTimes(2);
      await act(async () => second.resolve("allowed after retry"));
      expect(onResult).toHaveBeenCalledWith("allowed after retry");
    },
  );

  it("keeps cancellation and no-speech empty results silent", async () => {
    const provider = createBrowserProvider(() => Promise.resolve(""));
    const onResult = vi.fn();
    render(<VoiceButton onResult={onResult} disabled={false} voice={createVoice(provider)} />);

    fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Start voice input" })).toBeInTheDocument(),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(onResult).not.toHaveBeenCalled();
  });
});
