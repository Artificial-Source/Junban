/**
 * @vitest-environment jsdom
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatMessageView } from "../message-view";
import { ReplyAnnouncer } from "./ReplyAnnouncer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function message(overrides: Partial<ChatMessageView>): ChatMessageView {
  return {
    id: "m1",
    role: "assistant",
    status: "completed",
    text: "",
    createdAt: "2026-07-23T10:00:00Z",
    sequence: 1,
    turnId: "turn-1",
    focusedTaskId: null,
    briefingDate: null,
    segments: [],
    proposals: [],
    isError: false,
    retryable: false,
    ...overrides,
  };
}

let container: HTMLDivElement;
let transcript: HTMLDivElement;
let root: Root;
const transcriptRef: { current: HTMLDivElement | null } = { current: null };

/** Mirrors MessageBubble's markers: the bubble id and its rendered (not markdown) text. */
function showBubble(id: string, renderedText: string) {
  const bubble = document.createElement("div");
  bubble.dataset.messageId = id;
  const text = document.createElement("div");
  text.setAttribute("data-message-text", "");
  text.textContent = renderedText;
  bubble.append(text);
  transcript.append(bubble);
}

function renderAnnouncer(messages: ChatMessageView[], isStreaming: boolean, sessionId = "s1") {
  act(() => {
    root.render(createElement(ReplyAnnouncer, { messages, isStreaming, sessionId, transcriptRef }));
  });
}

const log = () => container.querySelector('[role="log"]')!;

beforeEach(() => {
  container = document.createElement("div");
  transcript = document.createElement("div");
  transcriptRef.current = transcript;
  document.body.append(container, transcript);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  transcript.remove();
});

describe("ReplyAnnouncer", () => {
  const question = message({ id: "u1", role: "user", text: "Plan my day" });

  it("announces the saved reply once, not the streamed draft", () => {
    renderAnnouncer([question], false);
    const draft = message({ id: "streaming:run-1", status: "streaming", streaming: true });
    renderAnnouncer([question, draft], true);
    expect(log().textContent).toBe("");

    // Streaming ended but the draft has not been replaced yet.
    renderAnnouncer([question, { ...draft, status: "completed" }], false);
    expect(log().textContent).toBe("");

    showBubble("a1", "Start with the report.");
    const reply = message({ id: "a1", text: "**Start** with the report." });
    renderAnnouncer([question, reply], false);
    expect(log().getAttribute("aria-live")).toBe("polite");
    expect(log().textContent).toBe("Start with the report.");

    // Later re-renders (history reloads) do not repeat it.
    renderAnnouncer([question, { ...reply }], false);
    expect(log().querySelectorAll("p")).toHaveLength(1);
  });

  it("stays quiet for failures, cancellations and a chat switched mid-reply", () => {
    renderAnnouncer([question], true);
    renderAnnouncer([question, message({ id: "e1", role: "error", isError: true })], false);
    expect(log().textContent).toBe("");

    renderAnnouncer([question], true);
    renderAnnouncer([question, message({ id: "c1", status: "cancelled" })], false);
    expect(log().textContent).toBe("");

    renderAnnouncer([question], true, "s1");
    showBubble("old", "An older answer.");
    renderAnnouncer([message({ id: "old" })], false, "s2");
    expect(log().textContent).toBe("");
  });
});
