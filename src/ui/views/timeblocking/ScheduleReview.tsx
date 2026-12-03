import { useEffect, useRef, useState } from "react";
import { ApiError, generateOperationId } from "../../api/client";
import { previewSchedule, applyScheduledBlock, type SchedulePreview } from "../../api/timeblocking";
import { civilTimeToMinutes, normalizeCivilTime } from "./timeblockingRange";

export function ScheduleReview({
  date,
  onClose,
  onChanged,
}: {
  date: string;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [review, setReview] = useState<{ preview: SchedulePreview; ids: string[] } | null>(null);
  const [error, setError] = useState("");
  const [applied, setApplied] = useState(0);
  const [busy, setBusy] = useState(false);
  const applying = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    mounted.current = true;
    const abort = new AbortController();
    void previewSchedule(date, abort.signal)
      .then((preview) => {
        if (!abort.signal.aborted)
          setReview({ preview, ids: preview.proposed_blocks.map(() => generateOperationId()) });
      })
      .catch((caught: unknown) => {
        if (!abort.signal.aborted)
          setError(
            caught instanceof ApiError && caught.code === "invalid_schedule_reservation"
              ? caught.message
              : "Could not preview this schedule. Close and try again.",
          );
      });
    return () => {
      abort.abort();
      mounted.current = false;
      element.close();
    };
  }, [date]);

  async function apply() {
    if (!review || applying.current) return;
    applying.current = true;
    setBusy(true);
    setError("");
    let index = applied;
    try {
      for (; index < review.ids.length && mounted.current; index++) {
        await applyScheduledBlock(review.preview, index, review.ids[index]!);
        setApplied(index + 1);
      }
      await onChanged();
      if (mounted.current) onClose();
    } catch (caught) {
      if (!mounted.current) return;
      const progress = `${index} of ${review.ids.length} blocks confirmed`;
      if (caught instanceof ApiError && caught.status === 409) {
        setReview(null);
        setError(
          `The schedule changed. ${progress}; no further blocks added. Close and preview again.`,
        );
      } else if (caught instanceof ApiError && caught.status < 500 && !caught.retryable) {
        setReview(null);
        setError(`${progress}. ${caught.message} Close and preview again.`);
      } else {
        setError(
          `${progress}. The next block could not be confirmed. Retry to continue without duplicates.`,
        );
      }
      await onChanged();
    } finally {
      applying.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      aria-label="Schedule preview"
      onCancel={(event) => {
        event.preventDefault();
        if (!applying.current) onClose();
      }}
      className="m-auto max-h-[85dvh] w-[min(26rem,90vw)] space-y-3 overflow-y-auto rounded-lg border border-border bg-surface p-4 text-on-surface shadow-lg backdrop:bg-black/30"
    >
      <h2 className="text-base font-semibold">Schedule preview</h2>
      <p className="text-sm text-on-surface-secondary">{date}</p>
      {!review && !error && <p role="status">Finding free times…</p>}
      {review &&
        (review.ids.length ? (
          <ol className="divide-y divide-border">
            {review.preview.proposed_blocks.map((block, i) => {
              const placed = civilTimeToMinutes(block.end)! - civilTimeToMinutes(block.start)!;
              return (
                <li
                  key={block.task_id}
                  className="flex items-baseline justify-between gap-3 py-2 text-sm"
                >
                  <span className="min-w-0">
                    {block.title}
                    {placed < block.estimated_minutes && (
                      <span className="block text-xs text-on-surface-secondary">
                        Only {placed} of {block.estimated_minutes} estimated minutes fit.
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 text-xs tabular-nums text-on-surface-secondary">
                    {normalizeCivilTime(block.start)} – {normalizeCivilTime(block.end)}
                    {i < applied && " · Added"}
                  </span>
                </li>
              );
            })}
          </ol>
        ) : (
          <p>No unscheduled tasks fit in the available time.</p>
        ))}
      {review && review.preview.unplaced_tasks > 0 && (
        <p className="text-sm text-on-surface-secondary">
          {review.preview.unplaced_tasks} {review.preview.unplaced_tasks === 1 ? "task" : "tasks"}{" "}
          could not fit ({review.preview.unplaced_minutes} estimated minutes).
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-error">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={onClose}
          className="rounded-md px-3 py-1.5 text-sm hover:bg-surface-secondary"
        >
          {review && !error && !applied ? "Cancel" : "Close"}
        </button>
        {!!review?.ids.length && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void apply()}
            className="rounded-md bg-accent-action px-3 py-1.5 text-sm text-on-accent-action disabled:opacity-60"
          >
            {busy ? "Applying…" : error ? "Retry apply" : "Apply schedule"}
          </button>
        )}
      </div>
    </dialog>
  );
}
