import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { ApiError, parseQuickEntry } from "../api/client";
import type { QuickEntryDto } from "../api/types";

type Preview = { input: string; parsed: QuickEntryDto } | { input: string; error: string };
export type QuickEntryPreviewResult = Preview & { listDate: string | null | undefined };

type Request = {
  input: string;
  listDate: string | null | undefined;
  controller: AbortController;
  result: Promise<QuickEntryPreviewResult | null>;
};

function parseMessage(error: unknown) {
  if (error instanceof ApiError && error.status === 422) {
    const field = Object.keys(error.fields ?? {})[0];
    const label = (
      {
        deadline: "deadline",
        due_date: "date",
        due_time: "time",
        time_zone: "time zone",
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

export function useQuickEntryPreview(input: string, paused: boolean, listDate?: string | null) {
  const active = useRef<Request | null>(null);
  const settled = useRef<QuickEntryPreviewResult | null>(null);
  const [visible, setVisible] = useState<QuickEntryPreviewResult | null>(null);

  const invalidate = useCallback(() => {
    active.current?.controller.abort();
    active.current = null;
    settled.current = null;
  }, []);

  const read = useCallback(
    (text: string, fresh = false) => {
      if (!fresh && active.current?.input === text && active.current.listDate === listDate)
        return active.current.result;
      const cached = settled.current;
      if (!fresh && cached?.input === text && cached.listDate === listDate && "parsed" in cached)
        return Promise.resolve(cached);
      invalidate();
      const controller = new AbortController();
      const result = parseQuickEntry({ input: text, include_tokens: true }, controller.signal).then<
        QuickEntryPreviewResult,
        QuickEntryPreviewResult
      >(
        (parsed) => ({ input: text, listDate, parsed }),
        (error) => ({ input: text, listDate, error: parseMessage(error) }),
      );
      const request: Request = {
        input: text,
        listDate,
        controller,
        result: result.then((next) => {
          if (active.current !== request) return null;
          active.current = null;
          settled.current = next;
          setVisible(next);
          return next;
        }),
      };
      active.current = request;
      return request.result;
    },
    [invalidate, listDate],
  );

  useEffect(() => {
    if (paused || !input.trim()) return;
    const timeout = window.setTimeout(() => {
      void read(input);
    }, 200);
    return () => window.clearTimeout(timeout);
  }, [input, paused, read]);
  useEffect(() => invalidate, [invalidate]);

  const resume = useEffectEvent(() => {
    if (!paused && input.trim() && !document.hidden) void read(input, true);
  });
  const tracksDay = listDate !== undefined;
  useEffect(() => {
    if (!tracksDay) return;
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [tracksDay]);

  return { visible: visible?.listDate === listDate ? visible : null, read, invalidate };
}
