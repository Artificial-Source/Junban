/**
 * Completed view: completed-only history grouped by day.
 * Preserves the legacy CheckCircle2 header, project filter, and grouped rows.
 */
import { useMemo, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { EmptyState } from "../components/EmptyState";
import { TaskPagination } from "../components/TaskList";
import { TaskMoreButton } from "../components/TaskMoreButton";
import { useTaskMenu } from "../hooks/useTaskMenu";
import { useViewTasks } from "../hooks/useViewTasks";
import { useWorkspace } from "../context/WorkspaceContext";
import { formatTimestampTime } from "../lib/dates";
import { groupCompletedHistory, historyTimestamp } from "./completedHistory";
import { VIEW_HEADING_ID } from "../lib/pageTitle";

interface CompletedProps {
  onSelectTask: (id: string) => void;
}

function formatGroupDate(dateStr: string): string {
  const date = new Date(dateStr + "T00:00:00");
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", weekday: "long" });
}

function formatTime(isoStr: string): string {
  return formatTimestampTime(isoStr);
}

export function Completed({ onSelectTask }: CompletedProps) {
  const menuProps = useTaskMenu();
  const { catalog } = useWorkspace();
  const [filterProjectId, setFilterProjectId] = useState<string | null>(null);
  const query = useViewTasks({
    view: "completed",
    status: "completed",
    project_id: filterProjectId ?? undefined,
    limit: 100,
  });
  const { tasks, loading, error, nextCursor } = query;

  const projectMap = useMemo(() => {
    const map = new Map<string, { name: string; color: string }>();
    for (const p of catalog?.projects ?? []) map.set(p.id, { name: p.name, color: p.color });
    return map;
  }, [catalog]);

  const grouped = useMemo(
    () => groupCompletedHistory(tasks.filter((task) => task.status === "completed")),
    [tasks],
  );

  const initialError = !nextCursor ? error : null;

  return (
    <div>
      <div className="flex items-center gap-3 mb-4 md:mb-6">
        <CheckCircle2 size={24} className="text-success" />
        <h1 id={VIEW_HEADING_ID} className="text-xl md:text-2xl font-bold text-on-surface">
          Completed
        </h1>
      </div>

      <div className="mb-4">
        <select
          value={filterProjectId ?? ""}
          onChange={(e) => setFilterProjectId(e.target.value || null)}
          className="px-3 py-1.5 text-sm border border-border rounded-lg bg-surface text-on-surface focus:outline-none focus:ring-2 focus:ring-focus"
          aria-label="Filter by project"
        >
          <option value="">All projects</option>
          {(catalog?.projects ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      {loading ? (
        <p className="text-sm text-on-surface-muted" role="status">
          Loading…
        </p>
      ) : initialError ? null : grouped.length === 0 ? (
        <EmptyState
          icon={<CheckCircle2 size={40} strokeWidth={1.25} />}
          title="No completed tasks yet"
          description="Completed tasks will appear here."
        />
      ) : (
        <div className="space-y-6">
          {grouped.map((group) => (
            <div key={group.date}>
              <h2 className="text-xs font-semibold text-on-surface-muted uppercase tracking-wider mb-2 px-1">
                {group.date === "unknown" ? "Unknown date" : formatGroupDate(group.date)}
              </h2>
              <div className="space-y-0.5">
                {group.tasks.map((task) => {
                  const project = task.project_id ? projectMap.get(task.project_id) : null;
                  const dateField = historyTimestamp(task);
                  return (
                    <div
                      key={task.id}
                      data-task-focus-control
                      data-task-id={task.id}
                      aria-keyshortcuts="Shift+F10"
                      {...menuProps(task)}
                      role="button"
                      tabIndex={0}
                      onClick={(e) => {
                        e.currentTarget.focus();
                        onSelectTask(task.id);
                      }}
                      onKeyDown={(e) => {
                        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                          e.preventDefault();
                          onSelectTask(task.id);
                        }
                      }}
                      className="group flex items-center gap-3 px-3 py-2.5 rounded-lg transition-colors cursor-pointer hover:bg-surface-secondary hover:ring-1 hover:ring-accent-action/30"
                    >
                      <CheckCircle2 size={18} className="text-success flex-shrink-0" />
                      <span className="flex-1 text-sm text-on-surface-muted line-through">
                        {task.title}
                      </span>
                      {project && (
                        <span className="flex items-center gap-1.5 text-xs text-on-surface-muted flex-shrink-0">
                          <span
                            className="w-2 h-2 rounded-full flex-shrink-0"
                            style={{ backgroundColor: project.color }}
                          />
                          {project.name}
                        </span>
                      )}
                      {dateField && (
                        <span className="text-xs text-on-surface-muted flex-shrink-0">
                          {formatTime(dateField)}
                        </span>
                      )}
                      <TaskMoreButton task={task} revealOnRowHover />
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
      <TaskPagination query={query} showInitialError />
    </div>
  );
}
