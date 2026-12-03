/**
 * Today view: overdue section + today tasks with workload summary.
 * Preserves the legacy header with completion ring.
 * Plan My Day / End of Day / Weekly Review openers are large-desktop only.
 * Create defaults to today when the Rust parser gives no date.
 */
import { useMemo } from "react";
import { getEatTheFrog } from "../api/client";
import { TodayFrog } from "../components/EatTheFrog";
import { TaskInput } from "../components/TaskInput";
import { TaskViewResults } from "../components/TaskList";
import { OverdueSection } from "../components/OverdueSection";
import { TodayHeader } from "./today/TodayHeader";
import { TodayTaskList } from "./today/TodayTaskList";
import { calendarDayKey } from "../lib/dates";
import { useToday } from "../hooks/useToday";
import { useViewTasks } from "../hooks/useViewTasks";
import { useTaskMutations } from "../hooks/useTaskMutations";
import { useWorkspace } from "../context/WorkspaceContext";

const getTodayFrog = () => getEatTheFrog({ scope: "today" });

interface TodayProps {
  onOpenAiSettings: () => void;
  onToggleTask: (id: string) => Promise<boolean>;
  onSelectTask: (id: string) => void;
  selectedTaskId: string | null;
  selectedTaskIds?: Set<string>;
  onMultiSelect?: (
    id: string,
    event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
    orderedIds: string[],
  ) => void;
  autoFocusTrigger?: number;
  onPlanMyDay?: () => void;
  onEndOfDay?: () => void;
  onWeeklyReview?: () => void;
  /** Reproduce the Phase 2 task-detail authority backdrop only in its visual fixture. */
  phase2DetailVisualFixture?: boolean;
}

export function Today({
  onOpenAiSettings,
  onToggleTask,
  onSelectTask,
  selectedTaskId,
  selectedTaskIds,
  onMultiSelect,
  autoFocusTrigger,
  onPlanMyDay,
  onEndOfDay,
  onWeeklyReview,
  phase2DetailVisualFixture = false,
}: TodayProps) {
  const today = useToday();
  const { patchTask } = useTaskMutations();
  const { settings, showGettingStarted } = useWorkspace();
  const query = useViewTasks({ view: "today", status: "pending", limit: 100 });
  const { tasks, loading, error, asOfDate, nextCursor } = query;

  // Use server as_of_date if available, otherwise browser local date
  const effectiveToday = asOfDate ?? today;

  const showingPhase2DetailFixture = __JUNBAN_QA__ && phase2DetailVisualFixture;
  const overdueTasks = useMemo(
    () =>
      showingPhase2DetailFixture
        ? tasks
        : tasks.filter((t) => {
            const dueDay = t.due_date ? calendarDayKey(t.due_date) : null;
            return t.status === "pending" && dueDay !== null && dueDay < effectiveToday;
          }),
    [showingPhase2DetailFixture, tasks, effectiveToday],
  );

  const todayTasks = useMemo(
    () =>
      showingPhase2DetailFixture
        ? []
        : tasks.filter(
            (t) =>
              t.status === "pending" &&
              t.due_date !== null &&
              t.due_date !== undefined &&
              calendarDayKey(t.due_date) === effectiveToday,
          ),
    [showingPhase2DetailFixture, tasks, effectiveToday],
  );

  const todayCompletedCount = useMemo(
    () =>
      tasks.filter((t) => {
        if (t.status !== "completed" || !t.completed_at) return false;
        return calendarDayKey(t.completed_at) === effectiveToday;
      }).length,
    [tasks, effectiveToday],
  );

  const totalCount = showingPhase2DetailFixture
    ? tasks.length
    : overdueTasks.length + todayTasks.length;
  const ringTotal = todayCompletedCount + todayTasks.length;

  // Workload: sum of estimated minutes for today's tasks
  const workloadMinutes = useMemo(
    () =>
      showingPhase2DetailFixture
        ? 0
        : todayTasks.reduce((sum, t) => sum + (t.estimated_minutes ?? 0), 0),
    [showingPhase2DetailFixture, todayTasks],
  );
  const handleReschedule = async () => {
    for (const task of overdueTasks) {
      await patchTask(task.id, { due_date: effectiveToday });
    }
  };

  return (
    <div>
      <TodayHeader
        totalCount={totalCount}
        todayCompletedCount={todayCompletedCount}
        ringTotal={ringTotal}
        onPlanMyDay={onPlanMyDay}
        onEndOfDay={onEndOfDay}
        onWeeklyReview={onWeeklyReview}
        onSelectTask={
          !showingPhase2DetailFixture && settings?.features.task_jar_enabled
            ? onSelectTask
            : undefined
        }
      />
      {!loading && nextCursor && (
        <p className="mb-2 text-xs text-on-surface-muted">
          Counts and workload reflect loaded tasks.
        </p>
      )}

      {!loading && (!error || nextCursor) && workloadMinutes > 0 && (
        <p className="mb-2 text-xs text-on-surface-muted" aria-live="polite">
          Workload: {Math.floor(workloadMinutes / 60)}h {workloadMinutes % 60}m estimated
        </p>
      )}

      <TaskInput
        origin={{ name: "today" }}
        onOpenAiSettings={onOpenAiSettings}
        ownerDate={asOfDate}
        todayDefault
        firstRun
        autoFocusTrigger={autoFocusTrigger}
      />
      {!showingPhase2DetailFixture && settings?.features.eat_the_frog_enabled && (
        <TodayFrog
          loadTask={getTodayFrog}
          morningOnly={settings.frog_morning_only}
          onSelectTask={onSelectTask}
          onToggleTask={onToggleTask}
        />
      )}

      <TaskViewResults query={query}>
        <OverdueSection
          tasks={overdueTasks}
          onToggleTask={onToggleTask}
          onSelectTask={onSelectTask}
          onReschedule={handleReschedule}
          selectedTaskId={selectedTaskId}
        />
        <TodayTaskList
          todayTasks={todayTasks}
          overdueTasks={overdueTasks}
          partial={Boolean(nextCursor || error)}
          firstRun={showGettingStarted}
          onToggleTask={onToggleTask}
          onSelectTask={onSelectTask}
          selectedTaskId={selectedTaskId}
          selectedTaskIds={selectedTaskIds}
          onMultiSelect={onMultiSelect}
          todayKey={effectiveToday}
        />
      </TaskViewResults>
    </div>
  );
}
