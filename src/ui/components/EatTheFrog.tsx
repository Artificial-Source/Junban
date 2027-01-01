import type { ToggleTask } from "../hooks/useTaskMutations";
import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { getTemporalSettings, type EatTheFrogResponse } from "../api/client";
import { useWorkspace } from "../context/WorkspaceContext";

type TaskActions = {
  onSelectTask: (id: string) => void;
  onToggleTask: ToggleTask;
};

type FrogProps = TaskActions & { loadTask: () => Promise<EatTheFrogResponse> };

export function FrogCard({ loadTask, onSelectTask, onToggleTask }: FrogProps) {
  const { revision } = useWorkspace();
  const [result, setResult] = useState<EatTheFrogResponse | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const task = result && result.revision >= revision ? result.task : null;

  useEffect(() => {
    let disposed = false;
    void loadTask()
      .then((pick) => {
        if (disposed) return;
        setReadFailed(pick.revision < revision);
        if (pick.revision >= revision) setResult(pick);
      })
      .catch(() => {
        if (!disposed) setReadFailed(true);
      });
    return () => {
      disposed = true;
    };
  }, [loadTask, revision, retry]);

  const [pending, setPending] = useState(false);
  const [failedId, setFailedId] = useState<string | null>(null);
  const [eaten, setEaten] = useState(false);
  const submitting = useRef(false);

  useEffect(() => {
    if (!eaten) return;
    const timer = window.setTimeout(() => setEaten(false), 3000);
    return () => window.clearTimeout(timer);
  }, [eaten]);

  async function complete(id: string) {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    setFailedId(null);
    try {
      if (await onToggleTask(id, "pending")) setEaten(true);
      else setFailedId(id);
    } catch {
      setFailedId(id);
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  if (eaten)
    return (
      <div
        role="status"
        className="mb-4 flex items-center gap-3 rounded-lg border border-success/30 bg-success/5 p-4 motion-safe:animate-fade-in"
      >
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-success/15 text-success">
          <Check size={20} aria-hidden="true" />
        </span>
        <div>
          <p className="text-sm font-semibold text-success">Frog eaten!</p>
          <p className="text-xs text-on-surface-muted">
            Great job tackling your most dreaded task first.
          </p>
        </div>
      </div>
    );
  if (readFailed)
    return (
      <p role="alert" className="mb-4 text-sm text-error">
        Could not load the frog task.{" "}
        <button
          type="button"
          className="underline"
          onClick={() => {
            setReadFailed(false);
            setRetry((n) => n + 1);
          }}
        >
          Retry
        </button>
      </p>
    );
  if (!task) return null;
  return (
    <div className="mb-4 rounded-lg border border-border bg-surface-secondary p-4 motion-safe:animate-fade-in">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => onSelectTask(task.id)}
          aria-label={`Eat the frog: ${task.title}`}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left hover:bg-surface-tertiary"
        >
          <span
            className="grid size-10 shrink-0 place-items-center rounded-full bg-warning/15 text-warning"
            aria-hidden="true"
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <path d="M12 18c-4 0-7-2-7-5s3-5 7-5 7 2 7 5-3 5-7 5z M9 15c1 1 5 1 6 0" />
              <circle cx="8.5" cy="7" r="2" />
              <circle cx="15.5" cy="7" r="2" />
            </svg>
          </span>
          <span className="min-w-0">
            <span className="mb-0.5 block text-xs font-medium uppercase tracking-wider text-on-surface-muted">
              Eat this frog first!
            </span>
            <span className="block truncate text-sm font-semibold text-on-surface">
              {task.title}
            </span>
          </span>
        </button>
        <button
          type="button"
          aria-label="Complete frog task"
          disabled={pending}
          onClick={() => void complete(task.id)}
          className="min-h-11 shrink-0 rounded-md bg-success/10 px-3 py-1.5 text-xs font-medium text-success hover:bg-success/20 disabled:opacity-60 md:min-h-8"
        >
          Done
        </button>
      </div>
      {failedId === task.id && (
        <p role="alert" className="mt-2 text-sm text-error">
          The frog task could not be completed.
        </p>
      )}
    </div>
  );
}

export function TodayFrog({ morningOnly, ...props }: FrogProps & { morningOnly: boolean }) {
  const [clock, setClock] = useState<{ day: string; morning: boolean } | null>(null);
  const [zoneFailed, setZoneFailed] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let disposed = false;
    let timer: number;
    void getTemporalSettings()
      .then(({ time_zone }) => {
        if (disposed) return;
        setZoneFailed(false);
        const date = new Intl.DateTimeFormat("en-CA", { timeZone: time_zone });
        const time = new Intl.DateTimeFormat("en-GB", {
          timeZone: time_zone,
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        });
        function tick() {
          const now = new Date();
          const [hour, minute] = time.format(now).split(":").map(Number);
          const day = date.format(now);
          const morning = hour! < 12;
          setClock((last) =>
            last?.day === day && last.morning === morning ? last : { day, morning },
          );
          // Recheck on the next profile-local hour, including fractional offsets and DST.
          timer = window.setTimeout(
            tick,
            (60 - minute!) * 60_000 - now.getSeconds() * 1000 - now.getMilliseconds(),
          );
        }
        tick();
      })
      .catch(() => {
        if (!disposed) setZoneFailed(true);
      });
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [retry]);

  if (zoneFailed)
    return (
      <p role="alert" className="mb-4 text-sm text-error">
        Could not load the profile’s time zone.{" "}
        <button type="button" className="underline" onClick={() => setRetry((n) => n + 1)}>
          Retry
        </button>
      </p>
    );
  return clock && (!morningOnly || clock.morning) ? <FrogCard key={clock.day} {...props} /> : null;
}
