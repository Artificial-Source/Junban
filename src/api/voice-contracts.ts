export const MAX_AUDIO_SIZE = 25 * 1024 * 1024;
export const AUDIO_TOO_LARGE_ERROR = "Request body too large (max 25MB)";

export function hasOversizedAudioContentLength(
  contentLength: string | string[] | null | undefined,
): boolean {
  const contentLengthValue = Array.isArray(contentLength) ? contentLength[0] : contentLength;
  return !!contentLengthValue && parseInt(contentLengthValue, 10) > MAX_AUDIO_SIZE;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function sanitizeGroqSpeechRequest(body: unknown): Record<string, unknown> {
  if (!isObject(body)) return {};
  return {
    model: body.model,
    input: body.input,
    voice: body.voice,
    ...(body.response_format ? { response_format: body.response_format } : {}),
    ...(body.speed ? { speed: body.speed } : {}),
  };
}

export function sanitizeInworldSpeechRequest(body: unknown): Record<string, unknown> {
  if (!isObject(body)) return {};
  return {
    ...(body.text ? { text: body.text } : {}),
    ...(body.voice ? { voice: body.voice } : {}),
    ...(body.output_spec ? { output_spec: body.output_spec } : {}),
    ...(body.voiceId ? { voiceId: body.voiceId } : {}),
    ...(body.modelId ? { modelId: body.modelId } : {}),
    ...(body.audioConfig ? { audioConfig: body.audioConfig } : {}),
    ...(body.applyTextNormalization ? { applyTextNormalization: body.applyTextNormalization } : {}),
  };
}
