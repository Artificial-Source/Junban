import { z } from "zod";
export {
  AiConfigInput,
  getStoredBaseUrl,
  normalizeBaseUrl,
  readAiConfig,
  type AiConfigInfo,
  type AiConfigUpdate,
} from "../ai/configuration.js";
export { AiSessionTitleInput } from "../ai/chat-sessions.js";
export { AiMemoryUpdateInput } from "../ai/memories.js";

export const AiModelActionInput = z.object({
  model: z.string().min(1),
  baseUrl: z.string().optional(),
});

export const AiChatInput = z.object({
  message: z.string().min(1),
  voiceCall: z.boolean().optional(),
  focusedTaskId: z.string().optional(),
});

export function validationErrorBody(error: z.ZodError): { error: string; details: unknown } {
  return { error: "Validation failed", details: error.flatten() };
}
