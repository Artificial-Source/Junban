/** Motivation / Quick Wins view. */
import { useCallback, useEffect, useState } from "react";
import { Zap } from "lucide-react";
import { ApiError, getDopamineMenu, getEatTheFrog, type TaskDto } from "../api/client";
import { TaskList } from "../components/TaskList";
import { ViewSkeleton } from "../components/Skeleton";
import { TaskJar } from "../components/TaskJar";
import { FrogCard } from "../components/EatTheFrog";
import { useWorkspace } from "../context/WorkspaceContext";
import { useToday } from "../hooks/useToday";
import { VIEW_HEADING_ID } from "../lib/pageTitle";

interface DopamineMenuProps {
  onToggleTask: (id: string) => Promise<boolean>;
  onSelectTask: (id: string) => void;
  selectedTaskId: string | null;
  selectedTaskIds?: Set<string>;
  onMultiSelect?: (
    id: string,
    event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
    orderedIds: string[],
  ) => void;
}

const CONFETTI_COLORS = [
  "#6366f1",
  "#f59e0b",
  "#10b981",
  "#ef4444",
  "#ec4899",
  "#8b5cf6",
  "#14b8a6",
  "#f97316",
];

function ConfettiOverlay({ onDone }: { onDone: () => void }) {
  useEffect(() => {
    const timer = setTimeout(onDone, 1800);
    return () => clearTimeout(timer);
  }, [onDone]);

  const [particles] = useState(() =>
    Array.from({ length: 24 }, (_, i) => ({
      id: i,
      color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
      left: `${10 + ((i * 37 + 13) % 80)}%`,
      delay: `${((i * 13) % 300) / 1000}s`,
      size: 4 + ((i * 7) % 6),
    })),
  );

  return (
    <div className="pointer-events-none fixed inset-0 z-50 overflow-hidden" aria-hidden="true">
      {particles.map((p) => (
        <span
          key={p.id}
          className="absolute animate-confetti-burst rounded-full"
          style={{
            left: p.left,
            bottom: "40%",
            width: p.size,
            height: p.size,
            backgroundColor: p.color,
            animationDelay: p.delay,
          }}
        />
      ))}
    </div>
  );
}

export function DopamineMenu({
  onToggleTask,
  onSelectTask,
  selectedTaskId,
  selectedTaskIds,
  onMultiSelect,
}: DopamineMenuProps) {
  const today = useToday();
  const [quickWins, setQuickWins] = useState<TaskDto[]>([]);
  const { settings } = useWorkspace();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showConfetti, setShowConfetti] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const menu = await getDopamineMenu();
      // Prefer server task order (task_ids) when provided.
      const byId = new Map(menu.tasks.map((t) => [t.id, t]));
      const ordered =
        menu.task_ids.length > 0
          ? menu.task_ids.map((id) => byId.get(id)).filter((t): t is TaskDto => !!t)
          : menu.tasks;
      setQuickWins(ordered);
      setError(null);
    } catch (caught) {
      if (caught instanceof ApiError) setError(caught.message);
      else setError("Could not load motivation tools.");
      setQuickWins([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, today]);

  const handleToggle = useCallback(
    async (id: string, fromFrog = false): Promise<boolean> => {
      if (pendingId) return false;
      const task = quickWins.find((t) => t.id === id);
      setPendingId(id);
      setActionError(null);
      try {
        const ok = await onToggleTask(id);
        if (!ok) {
          if (!fromFrog) setActionError("The task could not be updated.");
          return false;
        }
        if (fromFrog || task?.status === "pending") {
          setShowConfetti(true);
        }
        void load();
        return true;
      } catch {
        if (!fromFrog) setActionError("The task could not be updated.");
        return false;
      } finally {
        setPendingId(null);
      }
    },
    [pendingId, quickWins, onToggleTask, load],
  );

  if (loading) {
    return <ViewSkeleton />;
  }

  return (
    <div aria-busy={pendingId !== null || undefined}>
      <div className="mb-4 flex items-center gap-3 md:mb-6">
        <Zap size={28} className="text-amber-400" />
        <div>
          <h1 id={VIEW_HEADING_ID} className="text-2xl font-bold text-on-surface md:text-3xl">
            Quick Wins
          </h1>
          <p className="text-sm text-on-surface-muted">Need a quick win? Pick one!</p>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-3 rounded-md border border-error/30 bg-error/5 p-2 text-sm text-error"
        >
          {error}{" "}
          <button type="button" onClick={() => void load()} className="underline">
            Retry
          </button>
        </div>
      )}
      {actionError && (
        <div
          role="alert"
          className="mb-3 rounded-md border border-error/30 bg-error/5 p-2 text-sm text-error"
        >
          {actionError}
        </div>
      )}

      {settings?.features.eat_the_frog_enabled && (
        <FrogCard
          key={today}
          loadTask={getEatTheFrog}
          onSelectTask={onSelectTask}
          onToggleTask={(id) => handleToggle(id, true)}
        />
      )}

      {settings?.features.task_jar_enabled && <TaskJar onSelectTask={onSelectTask} showLabel />}

      {quickWins.length === 0 ? (
        <div className="py-16 text-center">
          <p className="text-lg text-on-surface-muted">
            No quick wins right now. You&apos;re tackling the hard stuff!
          </p>
        </div>
      ) : (
        <TaskList
          tasks={quickWins}
          onToggle={(id) => handleToggle(id)}
          onSelect={onSelectTask}
          selectedTaskId={selectedTaskId}
          emptyMessage="No quick wins right now. You're tackling the hard stuff!"
          selectedTaskIds={selectedTaskIds}
          onMultiSelect={onMultiSelect}
          todayKey={today}
        />
      )}

      {showConfetti && <ConfettiOverlay onDone={() => setShowConfetti(false)} />}
    </div>
  );
}
