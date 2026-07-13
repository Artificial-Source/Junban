import {
  useDirectServices,
  BASE,
  handleResponse,
  handleVoidResponse,
  apiFetch,
} from "../helpers.js";
import { executeDirectMutation, getServices } from "../direct-services.js";
import { generateId } from "../../../utils/ids.js";
import type { AIChatMessage } from "./ai-types.js";

function streamError(message: string): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      controller.enqueue(
        encoder.encode(`data: ${JSON.stringify({ type: "error", data: message })}\n\n`),
      );
      controller.close();
    },
  });
}

export async function sendChatMessage(
  message: string,
  options?: { voiceCall?: boolean; focusedTaskId?: string; requestId?: string },
): Promise<ReadableStream<Uint8Array> | null> {
  const requestId = options?.requestId ?? generateId();
  if (useDirectServices()) {
    try {
      const svc = await getServices();
      const chat = await svc.getAIChatService();
      const session = await chat.startMessage(message, { ...options, requestId });
      if (!session) {
        return streamError("No AI provider configured. Go to Settings to set one up.");
      }

      const encoder = new TextEncoder();
      return new ReadableStream({
        async start(controller) {
          try {
            for await (const event of chat.run(session, requestId)) {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
            }
          } catch (err: unknown) {
            const errorMsg = err instanceof Error ? err.message : "Unknown error";
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ type: "error", data: errorMsg })}\n\n`),
            );
          }
          controller.close();
        },
      });
    } catch (err: unknown) {
      return streamError(err instanceof Error ? err.message : "Unknown error");
    }
  }

  const res = await apiFetch(`${BASE}/ai/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": requestId },
    body: JSON.stringify({
      message,
      voiceCall: options?.voiceCall,
      focusedTaskId: options?.focusedTaskId,
    }),
  });
  return res.body;
}

export async function getChatMessages(): Promise<AIChatMessage[]> {
  if (useDirectServices()) {
    const svc = await getServices();
    const chat = await svc.getAIChatService();
    try {
      await chat.restoreLatest();
    } catch {
      // A missing or temporarily unavailable provider does not make history fatal.
    }
    return chat.getMessages() as AIChatMessage[];
  }

  const res = await apiFetch(`${BASE}/ai/messages`);
  return handleResponse<AIChatMessage[]>(res);
}

export async function clearChat(): Promise<void> {
  const requestId = generateId();
  if (useDirectServices()) {
    const svc = await getServices();
    await executeDirectMutation(() =>
      svc.getAIChatService().then((chat) => chat.clear({ requestId })),
    );
    return;
  }
  await handleVoidResponse(
    await apiFetch(`${BASE}/ai/clear`, {
      method: "POST",
      headers: { "Idempotency-Key": requestId },
    }),
  );
}
