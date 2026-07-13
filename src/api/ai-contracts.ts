import { z } from "zod";
import { ValidationError } from "../core/errors.js";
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

function parseAiInput<TSchema extends z.ZodTypeAny>(
  schema: TSchema,
  input: unknown,
): z.output<TSchema> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new ValidationError("Validation failed", parsed.error.flatten());
  }
  return parsed.data;
}

export function parseAiModelAction(input: unknown): z.output<typeof AiModelActionInput> {
  return parseAiInput(AiModelActionInput, input);
}

export function parseAiChat(input: unknown): z.output<typeof AiChatInput> {
  return parseAiInput(AiChatInput, input);
}
