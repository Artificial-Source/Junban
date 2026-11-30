import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, parseQuickEntry } from "../api/client";
import type { QuickEntryDto } from "../api/types";

export type QuickEntryPreviewResult =
  { input: string; parsed: QuickEntryDto } | { input: string; error: string };

type Request = {
  input: string;
  controller: AbortController;
  result: Promise<QuickEntryPreviewResult>;
};

function parseMessage(error: unknown) {
  if (error instanceof ApiError && error.status === 422) {
    const field = Object.keys(error.fields ?? {})[0];
    const label = (
      {
        deadline: "deadline",
        due_date: "date",
        recurrence_rule: "repeat rule",
        priority: "priority",
        dread: "dread level",
        project_name: "project name",
        tag_name: "tag name",
        tag_names: "tags",
        estimated_minutes: "estimate",
        title: "title",
      } as Record<string, string>
    )[field ?? ""];
    if (label) return `Couldn’t read the ${label}. Edit the words and try again.`;
  }
  return "Couldn’t check the task. Try again.";
}

export function useQuickEntryPreview(input: string, paused: boolean) {
  const active = useRef<Request | null>(null);
  const settled = useRef<QuickEntryPreviewResult | null>(null);
  const [visible, setVisible] = useState<QuickEntryPreviewResult | null>(null);

  const invalidate = useCallback(() => {
    active.current?.controller.abort();
    active.current = null;
    settled.current = null;
  }, []);

  const read = useCallback(
    (text: string) => {
      if (active.current?.input === text) return active.current.result;
      const cached = settled.current;
      if (cached?.input === text && "parsed" in cached) return Promise.resolve(cached);
      invalidate();
      const controller = new AbortController();
      const result = parseQuickEntry({ input: text, include_tokens: true }, controller.signal).then<
        QuickEntryPreviewResult,
        QuickEntryPreviewResult
      >(
        (parsed) => ({ input: text, parsed }),
        (error) => ({ input: text, error: parseMessage(error) }),
      );
      const request = { input: text, controller, result };
      active.current = request;
      void result.then((next) => {
        if (active.current !== request) return;
        active.current = null;
        settled.current = next;
        setVisible(next);
      });
      return result;
    },
    [invalidate],
  );

  useEffect(() => {
    if (paused || !input.trim()) return;
    const timeout = window.setTimeout(() => {
      void read(input);
    }, 200);
    return () => window.clearTimeout(timeout);
  }, [input, paused, read]);
  useEffect(() => invalidate, [invalidate]);

  return { visible, read, invalidate };
}
