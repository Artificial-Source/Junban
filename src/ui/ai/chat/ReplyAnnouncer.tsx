/**
 * Polite log that announces each finished assistant reply once, as rendered text,
 * instead of every streamed token.
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import type { ChatMessageView } from "../message-view";

interface ReplyAnnouncerProps {
  messages: ChatMessageView[];
  isStreaming: boolean;
  sessionId: string | null;
  /** Transcript whose `[data-message-id]` bubbles hold the rendered reply text. */
  transcriptRef: RefObject<HTMLElement | null>;
}

export function ReplyAnnouncer({
  messages,
  isStreaming,
  sessionId,
  transcriptRef,
}: ReplyAnnouncerProps) {
  /** Session whose reply is still due, so switching chats mid-reply announces nothing. */
  const awaitingRef = useRef<string | null | undefined>(undefined);
  const [announcement, setAnnouncement] = useState<{ id: string; text: string } | null>(null);

  useEffect(() => {
    if (isStreaming) {
      if (awaitingRef.current === undefined) awaitingRef.current = sessionId;
      return;
    }
    const last = messages[messages.length - 1];
    // The streamed draft stays until the saved reply replaces it.
    if (awaitingRef.current === undefined || !last || last.streaming) return;
    const sameSession = awaitingRef.current === sessionId;
    awaitingRef.current = undefined;
    if (!sameSession || last.role !== "assistant" || last.isError) return;
    if (last.status !== "completed") return;
    const bubble = Array.from(
      transcriptRef.current?.querySelectorAll<HTMLElement>("[data-message-id]") ?? [],
    ).find((element) => element.dataset.messageId === last.id);
    const text = bubble?.querySelector("[data-message-text]")?.textContent?.trim();
    setAnnouncement({ id: last.id, text: text || "The assistant replied." });
  }, [messages, isStreaming, sessionId, transcriptRef]);

  return (
    <div
      role="log"
      aria-live="polite"
      aria-relevant="additions"
      aria-label="AI replies"
      className="sr-only"
    >
      {announcement && <p key={announcement.id}>{announcement.text}</p>}
    </div>
  );
}
