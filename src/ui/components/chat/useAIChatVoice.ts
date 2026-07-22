/**
 * Voice integration hook for AIChatPanel.
 * Encapsulates VAD, browser STT fallback, TTS auto-speak, and voice call setup.
 */

import { useRef, useEffect, useCallback, useState, useLayoutEffect } from "react";
import { useVoiceContext } from "../../context/VoiceContext.js";
import { useVAD } from "../../hooks/useVAD.js";
import { useVoiceCall } from "../../hooks/useVoiceCall.js";
import { isSpeechRecognitionPermissionError } from "../../../ai/voice/speech-recognition-error.js";
import type { STTOptions } from "../../../ai/voice/interface.js";
import type { ChatMessage } from "../../../ai/types.js";

export interface UseAIChatVoiceOptions {
  isStreaming: boolean;
  messages: ChatMessage[];
  sendMessage: (text: string) => void;
  setVoiceCallMode: (active: boolean) => void;
}

type BrowserLiveSTT = {
  startLiveRecognition: (opts?: STTOptions, signal?: AbortSignal) => Promise<string>;
};

const MICROPHONE_PERMISSION_GUIDANCE =
  "Microphone access was denied. Allow microphone access in your browser settings, then retry.";

export function useAIChatVoice({
  isStreaming,
  messages,
  sendMessage,
  setVoiceCallMode,
}: UseAIChatVoiceOptions) {
  const voice = useVoiceContext();
  const wasStreamingRef = useRef(false);
  const [browserSTT, setBrowserSTT] = useState<BrowserLiveSTT | null>(null);
  const [voiceCallRecognitionError, setVoiceCallRecognitionError] = useState<string | null>(null);
  const [recognitionRetryEpoch, setRecognitionRetryEpoch] = useState(0);
  const browserRecognitionEpochRef = useRef(0);
  const activeBrowserRecognitionRef = useRef<{
    epoch: number;
    controller: AbortController;
  } | null>(null);

  useEffect(() => {
    void voice.ensureRegistryLoaded();
  }, [voice.ensureRegistryLoaded]);

  const ttsAvailable = !!(voice.ttsProvider && voice.settings.ttsEnabled);

  const voiceCall = useVoiceCall({
    speak: voice.speak,
    cancelSpeech: voice.cancelSpeech,
    isSpeaking: voice.isSpeaking,
    isStreaming,
    messages,
    ttsAvailable,
    setVoiceCallMode,
  });

  const handleVoiceResult = useCallback(
    (transcript: string) => {
      const cleaned = transcript.trim();
      if (!cleaned || cleaned === "[BLANK_AUDIO]") return;
      if (voiceCall.isCallActive || voice.settings.autoSend) {
        sendMessage(cleaned);
      } else {
        // Append to input — handled via ChatInput's own state
      }
    },
    [voice.settings.autoSend, sendMessage, voiceCall.isCallActive],
  );

  // VAD integration
  const handleVADSpeechEnd = useCallback(
    async (audio: Blob) => {
      try {
        const transcript = await voice.transcribeAudio(audio);
        handleVoiceResult(transcript);
      } catch {
        // VAD transcription failed
      }
    },
    [voice, handleVoiceResult],
  );

  const isNonBrowserSTT = voiceCall.isCallActive && voice.sttProvider?.id !== "browser-stt";
  const browserSTTAvailable =
    typeof window !== "undefined" &&
    ("SpeechRecognition" in window || "webkitSpeechRecognition" in window);

  const vadEnabled =
    (voice.settings.voiceMode === "vad" &&
      !isStreaming &&
      !voice.isSpeaking &&
      !voiceCall.isCallActive) ||
    (voiceCall.vadEnabled && isNonBrowserSTT);

  const vad = useVAD({
    onSpeechEnd: handleVADSpeechEnd,
    enabled: vadEnabled,
    deviceId: voice.settings.microphoneId || undefined,
    smartEndpoint: voice.settings.smartEndpoint,
    gracePeriodMs: voice.settings.gracePeriodMs,
  });

  const needBrowserSTTFallback =
    voiceCall.isCallActive &&
    (voice.sttProvider?.id === "browser-stt" || (isNonBrowserSTT && !vad.isSupported));
  const useBrowserSTTLoop = needBrowserSTTFallback && browserSTTAvailable;

  useEffect(() => {
    let cancelled = false;
    if (!browserSTT && browserSTTAvailable) {
      void import("../../../ai/voice/adapters/browser-stt.js").then(({ BrowserSTTProvider }) => {
        if (!cancelled) setBrowserSTT(new BrowserSTTProvider());
      });
    }
    return () => {
      cancelled = true;
    };
  }, [browserSTT, browserSTTAvailable]);

  useEffect(() => {
    if (!voiceCall.isCallActive) setVoiceCallRecognitionError(null);
  }, [voiceCall.isCallActive]);

  const abortActiveBrowserRecognition = useCallback(() => {
    const active = activeBrowserRecognitionRef.current;
    if (!active) return;
    // Invalidate first: abort listeners may synchronously settle recognition.
    if (browserRecognitionEpochRef.current === active.epoch) {
      browserRecognitionEpochRef.current += 1;
    }
    activeBrowserRecognitionRef.current = null;
    active.controller.abort();
  }, []);

  // Browser STT recognition loop. Its epoch is invalidated before every physical abort.
  useLayoutEffect(() => {
    setVoiceCallRecognitionError(null);
    if (!useBrowserSTTLoop || voiceCall.callState !== "listening" || !browserSTT) return;

    const epoch = ++browserRecognitionEpochRef.current;
    const controller = new AbortController();
    activeBrowserRecognitionRef.current = { epoch, controller };
    let delayTimer: ReturnType<typeof setTimeout> | null = null;
    let resolveDelay: (() => void) | null = null;

    const isCurrent = () =>
      browserRecognitionEpochRef.current === epoch && !controller.signal.aborted;

    const waitForRetry = (delayMs: number) =>
      new Promise<void>((resolve) => {
        resolveDelay = resolve;
        delayTimer = setTimeout(() => {
          delayTimer = null;
          resolveDelay = null;
          resolve();
        }, delayMs);
      });

    const listen = async () => {
      while (isCurrent()) {
        try {
          const transcript = await browserSTT.startLiveRecognition(undefined, controller.signal);
          if (!isCurrent()) break;
          const cleaned = transcript.trim();
          if (cleaned && cleaned !== "[BLANK_AUDIO]") {
            // This is the final privacy fence before voice-call text can auto-send to AI.
            if (isCurrent()) handleVoiceResult(cleaned);
            break;
          }
          await waitForRetry(200);
        } catch (error) {
          if (!isCurrent()) break;
          if (isSpeechRecognitionPermissionError(error)) {
            setVoiceCallRecognitionError(MICROPHONE_PERMISSION_GUIDANCE);
            break;
          }
          await waitForRetry(1000);
        }
      }
    };
    void listen();

    return () => {
      if (activeBrowserRecognitionRef.current?.controller === controller) {
        abortActiveBrowserRecognition();
      }
      if (delayTimer) clearTimeout(delayTimer);
      delayTimer = null;
      resolveDelay?.();
      resolveDelay = null;
    };
  }, [
    abortActiveBrowserRecognition,
    browserSTT,
    handleVoiceResult,
    recognitionRetryEpoch,
    useBrowserSTTLoop,
    voice.settings.sttProviderId,
    voice.settings.voiceMode,
    voice.sttProvider,
    voiceCall.callState,
    voiceCall.isCallActive,
  ]);

  const retryVoiceCallRecognition = useCallback(() => {
    setVoiceCallRecognitionError(null);
    setRecognitionRetryEpoch((epoch) => epoch + 1);
  }, []);

  const endVoiceCall = useCallback(() => {
    abortActiveBrowserRecognition();
    voiceCall.endCall();
  }, [abortActiveBrowserRecognition, voiceCall.endCall]);

  // TTS when AI finishes responding
  useEffect(() => {
    const wasStreaming = wasStreamingRef.current;
    wasStreamingRef.current = isStreaming;
    if (!wasStreaming || isStreaming) return;
    if (voiceCall.isCallActive) return;
    if (!voice.settings.ttsEnabled || voice.settings.voiceMode === "off") return;

    const lastMsg = messages[messages.length - 1];
    if (
      lastMsg?.role === "assistant" &&
      lastMsg.content &&
      !(lastMsg as unknown as Record<string, unknown>).isError
    ) {
      voice.speak(lastMsg.content).catch((err) => console.warn("[voice] TTS failed:", err));
    }
  }, [isStreaming, messages, voice, voiceCall.isCallActive]);

  const showCallButton = !!(voice.sttProvider && ttsAvailable);

  return {
    voice,
    voiceCall: { ...voiceCall, endCall: endVoiceCall },
    vad,
    handleVoiceResult,
    ttsAvailable,
    showCallButton,
    isNonBrowserSTT,
    voiceCallRecognitionError,
    retryVoiceCallRecognition,
  };
}
