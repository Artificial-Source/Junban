export class SpeechRecognitionPermissionError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(`Speech recognition permission denied: ${code}`);
    this.name = "SpeechRecognitionPermissionError";
    this.code = code;
  }
}

export function isSpeechRecognitionPermissionError(
  error: unknown,
): error is SpeechRecognitionPermissionError {
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  return error.code === "not-allowed" || error.code === "service-not-allowed";
}
