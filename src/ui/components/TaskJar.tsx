import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Dices, X } from "lucide-react";
import type { Task } from "../../core/types.js";
import { calendarDayKey } from "../../utils/calendar-day.js";
import { toDateKey } from "../../utils/format-date.js";
import { useFocusTrap } from "../hooks/useFocusTrap.js";
import { useReducedMotion } from "./useReducedMotion.js";

/** Build the pool of tasks eligible for the jar: pending + due today or overdue. */
export function buildJarPool(tasks: Task[]): Task[] {
  const today = toDateKey(new Date());
  return tasks.filter((t) => {
    const dueDay = t.dueDate ? calendarDayKey(t.dueDate) : null;
    return t.status === "pending" && dueDay !== null && dueDay <= today;
  });
}

/** Pick a random task from a pool, optionally excluding the current one. */
export function pickRandom(pool: Task[], excludeId?: string): Task | null {
  if (pool.length === 0) return null;
  if (pool.length === 1) return pool[0];
  const candidates = excludeId ? pool.filter((t) => t.id !== excludeId) : pool;
  if (candidates.length === 0) return pool[0];
  return candidates[Math.floor(Math.random() * candidates.length)];
}

interface TaskJarProps {
  tasks: Task[];
  onSelectTask: (id: string) => void;
}

export function TaskJar({ tasks, onSelectTask }: TaskJarProps) {
  const [open, setOpen] = useState(false);
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const [spinning, setSpinning] = useState(false);
  const [displayTitle, setDisplayTitle] = useState("");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const reducedMotion = useReducedMotion();
  useFocusTrap(dialogRef, open);

  const pool = useMemo(() => buildJarPool(tasks), [tasks]);

  const cleanup = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);

  useEffect(() => cleanup, [cleanup]);

  const runAnimation = useCallback(
    (target: Task) => {
      cleanup();
      setSelectedTask(target);
      if (reducedMotion || pool.length <= 1) {
        setDisplayTitle(target.title);
        setSpinning(false);
        return;
      }

      setSpinning(true);
      let elapsed = 0;
      const totalDuration = 1500;
      let currentInterval = 80;

      const tick = () => {
        const random = pool[Math.floor(Math.random() * pool.length)];
        setDisplayTitle(random.title);
        elapsed += currentInterval;

        if (elapsed >= totalDuration) {
          cleanup();
          setDisplayTitle(target.title);
          setSelectedTask(target);
          setSpinning(false);
          return;
        }

        // Slow down over time
        currentInterval = Math.min(80 + (elapsed / totalDuration) * 250, 300);
        timerRef.current = setTimeout(tick, currentInterval);
      };

      timerRef.current = setTimeout(tick, currentInterval);
    },
    [cleanup, pool, reducedMotion],
  );

  useEffect(() => {
    if (!reducedMotion || !spinning || !selectedTask) return;
    cleanup();
    setDisplayTitle(selectedTask.title);
    setSpinning(false);
  }, [cleanup, reducedMotion, selectedTask, spinning]);

  const handleOpen = useCallback(() => {
    setOpen(true);
    const target = pickRandom(pool);
    if (target) {
      runAnimation(target);
    } else {
      setSelectedTask(null);
      setDisplayTitle("");
      setSpinning(false);
    }
  }, [pool, runAnimation]);

  const handleShakeAgain = useCallback(() => {
    const target = pickRandom(pool, selectedTask?.id);
    if (target) {
      runAnimation(target);
    }
  }, [pool, selectedTask, runAnimation]);

  const handleStartTask = useCallback(() => {
    if (selectedTask) {
      onSelectTask(selectedTask.id);
      setOpen(false);
    }
  }, [selectedTask, onSelectTask]);

  const handleClose = useCallback(() => {
    cleanup();
    setOpen(false);
    setSelectedTask(null);
    setSpinning(false);
  }, [cleanup]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        handleClose();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, handleClose]);

  return (
    <>
      <button
        onClick={handleOpen}
        className="p-1.5 rounded-md text-on-surface-muted hover:bg-surface-tertiary hover:text-on-surface transition-colors"
        aria-label="Pick a random task"
        title="Task Jar - pick a random task"
      >
        <Dices size={20} />
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 animate-fade-in"
          role="dialog"
          aria-modal="true"
          aria-label="Task Jar"
          onClick={handleClose}
        >
          <div
            ref={dialogRef}
            className="w-full max-w-md mx-4 bg-surface rounded-xl shadow-2xl border border-border animate-scale-fade-in overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between px-5 pt-5 pb-2">
              <div className="flex items-center gap-2">
                <Dices size={22} className="text-accent-foreground" />
                <h2 className="text-lg font-bold text-on-surface">Task Jar</h2>
              </div>
              <button
                onClick={handleClose}
                data-autofocus
                className="p-1.5 rounded-md text-on-surface-muted hover:bg-surface-tertiary hover:text-on-surface transition-colors"
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>

            {/* Content */}
            <div className="px-5 pb-5 pt-2">
              {pool.length === 0 ? (
                <div className="text-center py-10">
                  <p className="text-on-surface-muted">Nothing due today!</p>
                </div>
              ) : (
                <>
                  <div
                    data-testid="task-jar-selection"
                    className={`mb-4 flex min-h-[80px] items-center justify-center rounded-lg border border-border/60 bg-surface-secondary px-4 py-6 transition-all ${
                      spinning ? "animate-pulse" : reducedMotion ? "" : "animate-pop-in"
                    }`}
                  >
                    <p
                      className={`text-center text-lg font-semibold ${
                        spinning ? "text-on-surface-muted" : "text-on-surface"
                      }`}
                    >
                      {displayTitle || "..."}
                    </p>
                  </div>

                  <div className="flex gap-3">
                    <button
                      onClick={handleShakeAgain}
                      disabled={spinning || pool.length <= 1}
                      className="flex-1 px-4 py-2.5 rounded-lg bg-surface-tertiary text-on-surface font-medium text-sm hover:bg-surface-tertiary/80 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                    >
                      Shake Again
                    </button>
                    <button
                      onClick={handleStartTask}
                      disabled={spinning || !selectedTask}
                      className="flex-1 px-4 py-2.5 rounded-lg bg-accent-action text-on-accent-action font-medium text-sm hover:bg-accent-action-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                    >
                      Start This Task
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
