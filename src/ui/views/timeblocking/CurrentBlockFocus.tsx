import { Clock, Play, Square } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { TimeBlockDto } from "../../api/client";
import { formatDurationMinutes } from "./timeblockingRange";

export function CurrentBlockFocus({ blocks }: { blocks: TimeBlockDto[] }) {
  const windows = useMemo(
    () =>
      blocks.flatMap((block) =>
        block.start_at && block.end_at
          ? [{ block, start: Date.parse(block.start_at), end: Date.parse(block.end_at) }]
          : [],
      ),
    [blocks],
  );
  const [now, setNow] = useState(Date.now);
  const [focused, setFocused] = useState<string | null>(null);
  const current =
    windows.find((w) => w.block.occurrence_key === focused && w.start <= now && now < w.end) ??
    windows.find((w) => w.start <= now && now < w.end);
  const active = Boolean(current && focused === current.block.occurrence_key);
  if (focused && !active) setFocused(null);
  useEffect(() => {
    const clock = Date.now();
    let next = current?.end ?? Infinity;
    for (const w of windows) if (w.start > now && w.start < next) next = w.start;
    if (current && active) next = Math.min(next, now + ((current.end - now) % 60_000 || 60_000));
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(Math.max(0, next - clock), 2_147_483_647),
    );
    return () => window.clearTimeout(timer);
  }, [windows, now, current, active]);
  useEffect(() => {
    const wake = () => setNow(Date.now());
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
    };
  }, []);
  if (!current) return null;
  if (!active)
    return (
      <button
        type="button"
        aria-label={`Focus on ${current.block.title}`}
        className="flex items-center gap-1 rounded-md bg-accent-action/10 px-2 py-1 text-xs text-accent-foreground"
        onClick={() => {
          const clock = Date.now();
          setNow(clock);
          if (current.start <= clock && clock < current.end)
            setFocused(current.block.occurrence_key);
        }}
      >
        <Play size={12} /> Focus
      </button>
    );
  return (
    <div className="flex items-center gap-2 text-xs">
      <span
        className="flex items-center gap-1 rounded-md bg-accent-action/10 px-2 py-1 text-accent-foreground"
        role="timer"
      >
        <Clock size={12} />
        {current.block.title}: {formatDurationMinutes(Math.ceil((current.end - now) / 60_000))}{" "}
        remaining
      </span>
      <button
        type="button"
        aria-label="Stop focus"
        onClick={() => setFocused(null)}
        className="rounded p-1 hover:bg-surface-secondary"
      >
        <Square size={12} />
      </button>
    </div>
  );
}
