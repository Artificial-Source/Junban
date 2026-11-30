import { useEffect, useState } from "react";
import { previewTaskRecurrence, type TaskDto } from "../api/client";
import { getConfirmedTimeFormat } from "../lib/dateTimePreferences";
import { formatRecurrenceLabel } from "../lib/recurrence";

type Projection = Awaited<ReturnType<typeof previewTaskRecurrence>>;
type Schedule = { rule: string; date: string; time: TaskDto["due_time"] };

export function RecurrencePreview({ task, rule, date, time }: Schedule & { task: TaskDto }) {
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ input: string; projection: Projection | null } | null>(
    null,
  );
  const input = JSON.stringify([
    task.id,
    task.revision,
    rule,
    date,
    time?.time,
    time?.time_zone,
    retry,
  ]);
  const taskId = task.id;
  const revision = task.revision;
  const clock = time?.time;
  const timeZone = time?.time_zone;

  useEffect(() => {
    const request = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const projection = await previewTaskRecurrence(
          taskId,
          {
            base_revision: revision,
            recurrence_rule: rule,
            due_date: date || null,
            due_time: date && clock && timeZone ? { time: clock, time_zone: timeZone } : null,
          },
          request.signal,
        );
        if (!request.signal.aborted)
          setResult({
            input,
            projection: projection.base_revision === revision ? projection : null,
          });
      } catch {
        if (!request.signal.aborted) setResult({ input, projection: null });
      }
    }, 200);
    return () => {
      window.clearTimeout(timer);
      request.abort();
    };
  }, [taskId, revision, rule, date, clock, timeZone, input]);

  const refreshing = result?.input !== input;
  const projection = result?.projection;
  if (!refreshing && !projection) {
    return (
      <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-on-surface-muted">
        <p role="status">Couldn’t check the next dates.</p>
        <button
          type="button"
          className="min-h-11 rounded px-2 text-accent-foreground underline focus-visible:ring-2 focus-visible:ring-focus md:min-h-8"
          onClick={() => setRetry((n) => n + 1)}
        >
          Retry
        </button>
      </div>
    );
  }
  if (!projection) return null;

  const year = projection.as_of_date.slice(0, 4);
  const formatDate = (value: string) =>
    new Date(`${value}T00:00:00Z`).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: value.startsWith(year) ? undefined : "numeric",
      timeZone: "UTC",
    });
  const dates = projection.occurrences.map((next) => {
    const displayDate = formatDate(next.due_date);
    if (!next.due_instant || !next.due_time) return displayDate;
    const clock = new Date(next.due_instant).toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
      hour12: getConfirmedTimeFormat() === "h12",
      timeZone: next.due_time.time_zone,
    });
    return `${displayDate}, ${clock}`;
  });
  let sentence = `${formatRecurrenceLabel(rule)} from the due date.`;
  if (!date) {
    sentence = `If you finish today (${formatDate(projection.as_of_date)}), the next dates are:`;
  } else if (rule === "monthly" && dates.length === 3) {
    // Every three-month window contains a 31-day month: the maximum projected day is the stored anchor.
    const day = Math.max(...projection.occurrences.map((next) => Number(next.due_date.slice(-2))));
    const suffix =
      day >= 11 && day <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[day % 10] ?? "th");
    sentence = `Every month on the ${day}${suffix}.${day > 28 ? " In shorter months, the last day counts." : ""}`;
  }

  return (
    <div
      className={`mt-1 space-y-1 text-xs tabular-nums text-on-surface-muted ${refreshing ? "opacity-60" : ""}`}
      aria-busy={refreshing || undefined}
    >
      {!refreshing && <p>{sentence}</p>}
      <p
        className="flex flex-wrap gap-x-1.5"
        aria-label={`Next possible dates: ${dates.join(" · ")}`}
      >
        <span>Next:</span>
        {dates.map((next, i) => (
          <span key={next}>
            {i > 0 && <span aria-hidden="true">· </span>}
            {next}
          </span>
        ))}
      </p>
      {!refreshing && date && date < projection.as_of_date && (
        <p>Finishing late won’t skip a date. The next task may still be overdue.</p>
      )}
    </div>
  );
}
