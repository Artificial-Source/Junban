import { useEffect, useState } from "react";
import { getConfirmedTimeFormat } from "../lib/dateTimePreferences";

const OPTIONS = [
  ["hour", "In 1 hour"],
  ["tomorrow", "Tomorrow"],
  ["monday", "Next Monday"],
] as const;
type Snooze = (typeof OPTIONS)[number][0];

export function snoozeAt(choice: Snooze, now: Date): Date {
  if (choice === "hour") return new Date(now.getTime() + 3_600_000);
  const days = choice === "tomorrow" ? 1 : (8 - now.getDay()) % 7 || 7;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 9);
}

export function formatReminderTime(instant: Date): string {
  return instant.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: getConfirmedTimeFormat() === "h12",
  });
}

export function ReminderSnooze({
  disabled,
  onSnooze,
}: {
  disabled: boolean;
  onSnooze: (iso: string) => void;
}) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: number;
    const update = () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const now = new Date();
      setNow(now);
      timer = window.setTimeout(update, 60_000 - (now.getTime() % 60_000));
    };
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    update();
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);

  return (
    <div className="mt-2">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Snooze reminder">
        {OPTIONS.map(([choice, title]) => (
          <button
            key={choice}
            type="button"
            disabled={disabled}
            className="flex min-h-[44px] flex-col justify-center rounded-md border border-border px-2.5 py-1.5 text-left text-xs text-on-surface hover:bg-surface-tertiary focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50"
            onClick={() => onSnooze(snoozeAt(choice, new Date()).toISOString())}
          >
            <span className="font-medium">{title}</span>
            <span className="tabular-nums text-on-surface-muted">
              {formatReminderTime(snoozeAt(choice, now))}
            </span>
          </button>
        ))}
      </div>
      <p className="mt-1 text-xs text-on-surface-muted">
        Times shown in {Intl.DateTimeFormat().resolvedOptions().timeZone}.
      </p>
    </div>
  );
}
