import { useEffect, useId, useRef, useState } from "react";
import { Dices, X } from "lucide-react";
import { getTaskJar, type TaskDto } from "../api/client";

type Draw = { task: TaskDto | undefined; canRedraw: boolean };

export function TaskJar({
  onSelectTask,
  showLabel = false,
}: {
  onSelectTask: (id: string) => void;
  showLabel?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const request = useRef(0);
  const previous = useRef<string | undefined>(undefined);
  const [draw, setDraw] = useState<Draw | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function shake() {
    const turn = ++request.current;
    window.clearTimeout(timer.current);
    setPreview(null);
    setLoading(true);
    setFailed(false);
    try {
      const { tasks } = await getTaskJar();
      if (!ref.current?.open || request.current !== turn) return;
      const last = tasks.findIndex((task) => task.id === previous.current);
      const skip = tasks.length > 1 && last !== -1;
      const index = Math.floor(Math.random() * (tasks.length - Number(skip)));
      const task = tasks[skip && index >= last ? index + 1 : index];
      previous.current = task?.id;
      setDraw({ task, canRedraw: tasks.length > 1 });
      const motion = tasks.length > 1 && window.matchMedia?.("(prefers-reduced-motion: reduce)");
      let step = 0;
      const shuffle = () => {
        if (!ref.current?.open || request.current !== turn) return;
        if (
          tasks.length <= 1 ||
          step === 8 ||
          document.documentElement.classList.contains("reduce-motion") ||
          (motion && motion.matches)
        ) {
          setPreview(null);
          setLoading(false);
          return;
        }
        setPreview(tasks[(index + ++step) % tasks.length]!.title);
        timer.current = window.setTimeout(shuffle, 60 + 25 * step);
      };
      shuffle();
    } catch {
      if (ref.current?.open && request.current === turn) {
        setFailed(true);
        setLoading(false);
      }
    }
  }

  return (
    <>
      <button
        type="button"
        aria-label="Pick a random task"
        aria-haspopup="dialog"
        title="Task Jar — pick a random task"
        onClick={() => {
          setDraw(null);
          ref.current?.showModal();
          void shake();
        }}
        className={
          showLabel
            ? "mb-4 flex w-full items-center gap-3 rounded-lg border border-border bg-surface-secondary p-4 text-left hover:bg-surface-tertiary"
            : "grid size-11 place-items-center rounded-md text-on-surface-muted hover:bg-surface-tertiary hover:text-on-surface md:size-8"
        }
      >
        <Dices
          size={20}
          aria-hidden="true"
          className={showLabel ? "text-accent-foreground" : undefined}
        />
        {showLabel && (
          <span>
            <span className="block text-sm font-semibold text-on-surface">Task Jar</span>
            <span className="text-xs text-on-surface-muted">Pick a random task</span>
          </span>
        )}
      </button>
      <dialog
        ref={ref}
        closedby="any"
        aria-labelledby={titleId}
        onClose={() => {
          if (!ref.current?.open) window.clearTimeout(timer.current);
        }}
        className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overscroll-contain rounded-xl border border-border bg-surface p-0 text-on-surface shadow-2xl backdrop:overflow-hidden backdrop:overscroll-contain backdrop:bg-black/50"
        onClick={(event) => {
          const dialog = event.currentTarget;
          if (event.target !== dialog || "closedBy" in HTMLDialogElement.prototype) return;
          const bounds = dialog.getBoundingClientRect();
          if (
            event.clientX < bounds.left ||
            event.clientX > bounds.right ||
            event.clientY < bounds.top ||
            event.clientY > bounds.bottom
          )
            dialog.close();
        }}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <div className="p-5">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Dices size={22} className="text-accent-foreground" aria-hidden="true" />
              <h2 id={titleId} className="text-lg font-bold">
                Task Jar
              </h2>
            </div>
            <button
              type="button"
              aria-label="Close Task Jar"
              onClick={() => ref.current?.close()}
              className="grid size-11 place-items-center rounded-md text-on-surface-muted hover:bg-surface-tertiary md:size-8"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          {failed ? (
            <div role="alert" className="py-4 text-sm text-error">
              Could not load the Task Jar.{" "}
              <button type="button" onClick={() => void shake()} className="underline">
                Retry
              </button>
            </div>
          ) : (
            <>
              <div
                role="status"
                aria-live="polite"
                className="flex min-h-20 items-center justify-center rounded-lg border border-border/60 bg-surface-secondary px-4 py-6 text-center"
              >
                {preview !== null ? (
                  <>
                    <span className="sr-only">Drawing a task…</span>
                    <span
                      aria-hidden="true"
                      className="wrap-anywhere text-lg font-semibold text-on-surface-muted"
                    >
                      {preview}
                    </span>
                  </>
                ) : !loading && draw?.task ? (
                  <p
                    key={draw.task.id}
                    data-testid="task-jar-selection"
                    className="animate-pop-in wrap-anywhere text-lg font-semibold"
                  >
                    {draw.task.title}
                  </p>
                ) : (
                  <p className="text-on-surface-muted">
                    {loading ? "Drawing a task…" : "Nothing due today!"}
                  </p>
                )}
              </div>
              {draw?.task && (
                <div className="mt-4 grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      if (!loading) void shake();
                    }}
                    aria-disabled={loading || undefined}
                    disabled={!draw.canRedraw}
                    className="min-h-11 rounded-lg bg-surface-tertiary px-3 text-sm font-medium hover:bg-surface-tertiary/80 disabled:opacity-50"
                  >
                    Shake Again
                  </button>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => {
                      ref.current?.close();
                      onSelectTask(draw.task!.id);
                    }}
                    className="min-h-11 rounded-lg bg-accent-action px-3 text-sm font-medium text-on-accent-action hover:bg-accent-action-hover disabled:opacity-50"
                  >
                    Start This Task
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </dialog>
    </>
  );
}
