import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAIChatVoice } from "../../../../src/ui/components/chat/useAIChatVoice.js";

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

const testState = vi.hoisted(() => ({
  startLiveRecognition: vi.fn(),
  voice: {
    settings: {
      sttProviderId: "browser-stt",
      voiceMode: "push-to-talk",
      ttsEnabled: true,
      autoSend: true,
      microphoneId: "",
      smartEndpoint: false,
      gracePeriodMs: 1500,
    },
    sttProvider: { id: "browser-stt" },
    ttsProvider: { id: "browser-tts" },
    isSpeaking: false,
    speak: vi.fn().mockResolvedValue(undefined),
    cancelSpeech: vi.fn(),
    transcribeAudio: vi.fn(),
    ensureRegistryLoaded: vi.fn().mockResolvedValue(undefined),
  },
  call: {
    isCallActive: true,
    callState: "listening",
    callDuration: 0,
    startCall: vi.fn(),
    endCall: vi.fn(),
    vadEnabled: true,
  },
}));

vi.mock("../../../../src/ui/context/VoiceContext.js", () => ({
  useVoiceContext: () => testState.voice,
}));

vi.mock("../../../../src/ui/hooks/useVoiceCall.js", () => ({
  useVoiceCall: () => testState.call,
}));

vi.mock("../../../../src/ui/hooks/useVAD.js", () => ({
  useVAD: () => ({
    isSupported: false,
    isListening: false,
    isInGracePeriod: false,
    gracePeriodProgress: 0,
  }),
}));

vi.mock("../../../../src/ai/voice/adapters/browser-stt.js", () => ({
  BrowserSTTProvider: class {
    startLiveRecognition(opts?: unknown, signal?: AbortSignal) {
      return testState.startLiveRecognition(opts, signal);
    }
  },
}));

function renderVoiceHook(sendMessage = vi.fn()) {
  return {
    sendMessage,
    ...renderHook(() =>
      useAIChatVoice({
        isStreaming: false,
        messages: [],
        sendMessage,
        setVoiceCallMode: vi.fn(),
      }),
    ),
  };
}

describe("useAIChatVoice browser voice-call recognition", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    testState.startLiveRecognition.mockReset();
    testState.voice.settings.sttProviderId = "browser-stt";
    testState.voice.settings.voiceMode = "push-to-talk";
    testState.voice.sttProvider = { id: "browser-stt" };
    testState.call.isCallActive = true;
    testState.call.callState = "listening";
    Object.defineProperty(window, "SpeechRecognition", {
      configurable: true,
      value: vi.fn(),
    });
  });

  it("physically aborts on cleanup and fences a late transcript before AI send", async () => {
    const recognition = deferred<string>();
    testState.startLiveRecognition.mockReturnValue(recognition.promise);
    const { sendMessage, unmount } = renderVoiceHook();

    await waitFor(() => expect(testState.startLiveRecognition).toHaveBeenCalledOnce());
    const signal = testState.startLiveRecognition.mock.calls[0][1] as AbortSignal;

    unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => recognition.resolve("late voice-call transcript"));
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("aborts and fences recognition before ending the voice call", async () => {
    const recognition = deferred<string>();
    testState.startLiveRecognition.mockReturnValue(recognition.promise);
    const { result, sendMessage } = renderVoiceHook();

    await waitFor(() => expect(testState.startLiveRecognition).toHaveBeenCalledOnce());
    const signal = testState.startLiveRecognition.mock.calls[0][1] as AbortSignal;

    act(() => result.current.voiceCall.endCall());

    expect(signal.aborted).toBe(true);
    expect(testState.call.endCall).toHaveBeenCalledOnce();
    await act(async () => recognition.resolve("after the call ended"));
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("aborts and replaces recognition when the active provider changes", async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    testState.startLiveRecognition
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const { sendMessage, rerender } = renderVoiceHook();

    await waitFor(() => expect(testState.startLiveRecognition).toHaveBeenCalledOnce());
    const firstSignal = testState.startLiveRecognition.mock.calls[0][1] as AbortSignal;

    testState.voice.settings.sttProviderId = "groq-stt";
    testState.voice.sttProvider = { id: "groq-stt" };
    rerender();

    await waitFor(() => expect(firstSignal.aborted).toBe(true));
    await act(async () => first.resolve("superseded provider transcript"));
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("stops silent retry after permission denial and exposes a retry action", async () => {
    const denied = deferred<string>();
    const retried = deferred<string>();
    testState.startLiveRecognition
      .mockReturnValueOnce(denied.promise)
      .mockReturnValueOnce(retried.promise);
    const { result } = renderVoiceHook();

    await waitFor(() => expect(testState.startLiveRecognition).toHaveBeenCalledOnce());
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    await act(async () =>
      denied.reject({ name: "SpeechRecognitionPermissionError", code: "not-allowed" }),
    );

    expect(result.current.voiceCallRecognitionError).toMatch(/microphone access was denied/i);
    expect(testState.startLiveRecognition).toHaveBeenCalledOnce();
    expect(timeoutSpy).not.toHaveBeenCalledWith(expect.any(Function), 1000);

    act(() => result.current.retryVoiceCallRecognition());
    await waitFor(() => expect(testState.startLiveRecognition).toHaveBeenCalledTimes(2));
    await act(async () => retried.resolve("allowed voice call"));
    expect(result.current.voiceCallRecognitionError).toBeNull();
  });

  it("keeps cancellation/no-speech empty results out of AI send and error UI", async () => {
    const nextRecognition = deferred<string>();
    testState.startLiveRecognition
      .mockResolvedValueOnce("")
      .mockReturnValueOnce(nextRecognition.promise);
    const { result, sendMessage, unmount } = renderVoiceHook();

    await waitFor(() => expect(testState.startLiveRecognition).toHaveBeenCalledOnce());
    await act(async () => undefined);

    expect(sendMessage).not.toHaveBeenCalled();
    expect(result.current.voiceCallRecognitionError).toBeNull();
    unmount();
  });

  it("allows only the current non-aborted epoch to auto-send a successful transcript", async () => {
    const recognition = deferred<string>();
    testState.startLiveRecognition.mockReturnValue(recognition.promise);
    const { sendMessage } = renderVoiceHook();

    await waitFor(() => expect(testState.startLiveRecognition).toHaveBeenCalledOnce());
    await act(async () => recognition.resolve("  current voice command  "));

    expect(sendMessage).toHaveBeenCalledOnce();
    expect(sendMessage).toHaveBeenCalledWith("current voice command");
  });
});
