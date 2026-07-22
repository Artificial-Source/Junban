import { useState, useRef, useCallback, useLayoutEffect, useId } from "react";
import { Mic, Loader2, Volume2 } from "lucide-react";
import { isSpeechRecognitionPermissionError } from "../../../ai/voice/speech-recognition-error.js";
import type { STTOptions } from "../../../ai/voice/interface.js";
import type { useVoiceContext } from "../../context/VoiceContext.js";

type AudioRecorder = {
  start: () => Promise<void>;
  stop: () => Promise<Blob>;
};

type BrowserLikeSTTProvider = {
  startLiveRecognition: (opts?: STTOptions, signal?: AbortSignal) => Promise<string>;
};

interface VoiceButtonProps {
  onResult: (text: string) => void;
  disabled: boolean;
  voice: ReturnType<typeof useVoiceContext>;
}

const MICROPHONE_PERMISSION_GUIDANCE =
  "Microphone access was denied. Allow microphone access in your browser settings, then retry.";

export function VoiceButton({ onResult, disabled, voice }: VoiceButtonProps) {
  const [listening, setListeningState] = useState(false);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const recorderRef = useRef<AudioRecorder | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const epochRef = useRef(0);
  const listeningRef = useRef(false);
  const operationActiveRef = useRef(false);
  const permissionAlertId = useId();

  const { settings, sttProvider, isTranscribing, isSpeaking } = voice;

  const setListening = useCallback((next: boolean) => {
    listeningRef.current = next;
    setListeningState(next);
  }, []);

  const invalidateActiveRecognition = useCallback(() => {
    // Invalidate first: AbortController listeners may synchronously settle recognition.
    const nextEpoch = ++epochRef.current;
    const controller = abortControllerRef.current;
    abortControllerRef.current = null;
    controller?.abort();
    return nextEpoch;
  }, []);

  const discardRecorder = useCallback(() => {
    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder) {
      void recorder.stop().catch(() => undefined);
    }
  }, []);

  const cancelAndReset = useCallback(() => {
    invalidateActiveRecognition();
    operationActiveRef.current = false;
    discardRecorder();
    setListening(false);
  }, [discardRecorder, invalidateActiveRecognition, setListening]);

  const previousProviderRef = useRef(sttProvider);
  const previousProviderIdRef = useRef(settings.sttProviderId);
  const previousModeRef = useRef(settings.voiceMode);
  useLayoutEffect(() => {
    if (
      previousProviderRef.current !== sttProvider ||
      previousProviderIdRef.current !== settings.sttProviderId ||
      previousModeRef.current !== settings.voiceMode
    ) {
      previousProviderRef.current = sttProvider;
      previousProviderIdRef.current = settings.sttProviderId;
      previousModeRef.current = settings.voiceMode;
      cancelAndReset();
      setPermissionError(null);
    }
  }, [cancelAndReset, settings.sttProviderId, settings.voiceMode, sttProvider]);

  useLayoutEffect(() => {
    if (disabled && operationActiveRef.current) {
      cancelAndReset();
    }
  }, [cancelAndReset, disabled]);

  useLayoutEffect(
    () => () => {
      // Unmount cleanup must invalidate before physical microphone cleanup.
      invalidateActiveRecognition();
      operationActiveRef.current = false;
      discardRecorder();
    },
    [discardRecorder, invalidateActiveRecognition],
  );

  const handlePushToTalk = useCallback(async () => {
    if (listeningRef.current) {
      const recorder = recorderRef.current;
      recorderRef.current = null;
      const processingEpoch = invalidateActiveRecognition();
      setListening(false);

      if (sttProvider?.id === "browser-stt") {
        operationActiveRef.current = false;
        return;
      }

      if (recorder) {
        operationActiveRef.current = true;
        try {
          const blob = await recorder.stop();
          const transcript = await voice.transcribeAudio(blob);
          if (epochRef.current === processingEpoch && transcript) {
            onResult(transcript);
          }
        } catch {
          // Transcription failed.
        } finally {
          if (epochRef.current === processingEpoch) {
            operationActiveRef.current = false;
          }
        }
      }
      return;
    }

    if (disabled || isTranscribing) return;

    // Every start replaces and invalidates any operation that has not fully settled.
    invalidateActiveRecognition();
    discardRecorder();
    const epoch = epochRef.current;
    operationActiveRef.current = true;
    setPermissionError(null);
    setListening(true);

    if (sttProvider?.id === "browser-stt" && "startLiveRecognition" in sttProvider) {
      const controller = new AbortController();
      abortControllerRef.current = controller;
      try {
        const transcript = await (sttProvider as BrowserLikeSTTProvider).startLiveRecognition(
          undefined,
          controller.signal,
        );
        if (epochRef.current === epoch && !controller.signal.aborted && transcript) {
          onResult(transcript);
        }
      } catch (error) {
        if (
          epochRef.current === epoch &&
          !controller.signal.aborted &&
          isSpeechRecognitionPermissionError(error)
        ) {
          setPermissionError(MICROPHONE_PERMISSION_GUIDANCE);
        }
      } finally {
        if (epochRef.current === epoch) {
          abortControllerRef.current = null;
          operationActiveRef.current = false;
          setListening(false);
        }
      }
      return;
    }

    try {
      const { createAudioRecorder } = await import("../../../ai/voice/audio-utils.js");
      if (epochRef.current !== epoch) return;
      const recorder = createAudioRecorder(voice.settings.microphoneId || undefined);
      recorderRef.current = recorder;
      await recorder.start();
      if (epochRef.current !== epoch && recorderRef.current === recorder) {
        recorderRef.current = null;
        void recorder.stop().catch(() => undefined);
      }
    } catch {
      if (epochRef.current === epoch) {
        recorderRef.current = null;
        operationActiveRef.current = false;
        setListening(false);
      }
    }
  }, [
    disabled,
    discardRecorder,
    invalidateActiveRecognition,
    isTranscribing,
    onResult,
    setListening,
    sttProvider,
    voice,
  ]);

  if (settings.voiceMode === "off" || settings.voiceMode === "vad") return null;

  const buttonState = listening
    ? "listening"
    : isTranscribing
      ? "transcribing"
      : isSpeaking
        ? "speaking"
        : "idle";

  const title = {
    idle: permissionError ? "Retry voice input" : "Start voice input",
    listening: "Stop voice input",
    transcribing: "Transcribing voice input",
    speaking: "AI speaking",
  }[buttonState];

  const icon = {
    idle: <Mic size={16} />,
    listening: <Mic size={16} />,
    transcribing: <Loader2 size={16} className="animate-spin" />,
    speaking: <Volume2 size={16} className="animate-pulse" />,
  }[buttonState];

  const colorClass = {
    idle: "border-border text-on-surface-muted hover:bg-surface-secondary",
    listening:
      "bg-error/20 border-error text-error animate-pulse shadow-[0_0_8px_rgba(239,68,68,0.4)]",
    transcribing: "bg-accent-action/10 border-accent-action/30 text-accent-foreground",
    speaking: "bg-success/10 border-success/30 text-success",
  }[buttonState];

  const controlDisabled = !listening && (disabled || isTranscribing);

  return (
    <div className="flex flex-col items-start gap-2">
      <button
        type="button"
        onClick={handlePushToTalk}
        disabled={controlDisabled}
        aria-label={title}
        aria-describedby={permissionError ? permissionAlertId : undefined}
        title={title}
        className={`shrink-0 px-2 py-2 text-sm rounded-lg border disabled:opacity-50 transition-colors ${colorClass}`}
      >
        {icon}
      </button>
      {permissionError && (
        <div
          id={permissionAlertId}
          role="alert"
          className="max-w-xs rounded-lg border border-error/40 bg-error/10 p-2 text-xs text-error"
        >
          <p>{permissionError}</p>
          <button
            type="button"
            onClick={handlePushToTalk}
            disabled={disabled || isTranscribing}
            className="mt-2 rounded border border-error/50 px-2 py-1 font-medium hover:bg-error/10 disabled:opacity-50"
          >
            Retry microphone access
          </button>
        </div>
      )}
    </div>
  );
}
