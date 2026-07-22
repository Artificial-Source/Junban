import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  useDroppable,
  useDraggable,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { GripVertical } from "lucide-react";
import { calendarDayKey } from "../../utils/calendar-day.js";
import { toDateKey } from "../../utils/format-date.js";
import type { Task, UpdateTaskInput } from "../../core/types.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../task-mutations.js";
import { useTaskCompletion } from "../hooks/useTaskCompletion.js";
import { columnKeyboardCoordinates } from "../dnd/columnKeyboardCoordinates.js";
import {
  TaskMutationFeedback,
  taskMutationThrownMessage,
} from "../components/TaskMutationFeedback.js";

interface MatrixProps {
  tasks: Task[];
  onToggleTask: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onSelectTask: (id: string) => void;
  onUpdateTask: (id: string, updates: UpdateTaskInput) => Promise<TaskMutationOutcome<Task>>;
  selectedTaskId: string | null;
}

type Quadrant = "q1" | "q2" | "q3" | "q4";

interface QuadrantConfig {
  id: Quadrant;
  title: string;
  subtitle: string;
  bgClass: string;
  borderClass: string;
}

const QUADRANTS: QuadrantConfig[] = [
  {
    id: "q1",
    title: "Do First",
    subtitle: "Urgent + Important",
    bgClass: "bg-error/5",
    borderClass: "border-error/20",
  },
  {
    id: "q2",
    title: "Schedule",
    subtitle: "Important",
    bgClass: "bg-accent-action/5",
    borderClass: "border-accent-action/20",
  },
  {
    id: "q3",
    title: "Delegate",
    subtitle: "Urgent",
    bgClass: "bg-warning/5",
    borderClass: "border-warning/20",
  },
  {
    id: "q4",
    title: "Eliminate",
    subtitle: "Neither",
    bgClass: "bg-surface-secondary",
    borderClass: "border-border",
  },
];

function classifyTask(task: Task, today: string): Quadrant {
  const isHighPriority =
    task.priority !== null && task.priority !== undefined && task.priority <= 2;
  const dueDay = task.dueDate ? calendarDayKey(task.dueDate) : null;
  const isUrgent = dueDay !== null && dueDay <= today;

  if (isHighPriority && isUrgent) return "q1";
  if (isHighPriority) return "q2";
  if (isUrgent) return "q3";
  return "q4";
}

function DraggableTaskCard({
  task,
  onToggle,
  onSelect,
  isSelected,
}: {
  task: Task;
  onToggle: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onSelect: (id: string) => void;
  isSelected: boolean;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, isDragging } =
    useDraggable({ id: task.id });
  const {
    activate: activateCompletion,
    buttonRef: completionButtonRef,
    error: completionError,
    pending: completionPending,
  } = useTaskCompletion({ task, onToggle });

  const style: React.CSSProperties = transform
    ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` }
    : {};
  const completionErrorId = `matrix-completion-error-${task.id}`;

  return (
    <article
      ref={setNodeRef}
      style={style}
      aria-busy={completionPending || undefined}
      className={`group relative flex min-h-[44px] items-center gap-2 rounded-md border border-border bg-surface px-2.5 py-2.5 text-sm transition-all md:min-h-0 md:py-1.5 ${
        isDragging ? "opacity-30" : ""
      } ${isSelected ? "ring-1 ring-accent-action bg-accent-action/5" : "hover:shadow-sm"}`}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        ref={setActivatorNodeRef}
        id={`matrix-drag-${task.id}`}
        aria-label={`Move task ${task.title}`}
        className="flex h-6 w-6 flex-shrink-0 cursor-grab items-center justify-center rounded text-on-surface-muted opacity-0 transition-opacity hover:text-on-surface-secondary group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        <GripVertical size={14} aria-hidden="true" />
      </button>
      <button
        ref={completionButtonRef}
        type="button"
        onClick={() => void activateCompletion()}
        disabled={completionPending}
        aria-busy={completionPending || undefined}
        aria-describedby={completionError ? completionErrorId : undefined}
        aria-label={`Complete task: ${task.title}`}
        className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full border-2 border-accent-action transition-colors hover:bg-accent-action/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 disabled:cursor-wait disabled:opacity-60"
      />
      <button
        type="button"
        onClick={() => onSelect(task.id)}
        aria-label={`Open task: ${task.title}`}
        className="min-h-6 min-w-0 flex-1 truncate rounded text-left text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        {task.title}
      </button>
      {task.priority && task.priority <= 2 && (
        <span className="flex-shrink-0 rounded border border-accent-action bg-surface-tertiary px-1 text-[10px] font-semibold text-on-surface-secondary">
          P{task.priority}
        </span>
      )}
      <TaskMutationFeedback
        id={completionErrorId}
        message={completionError}
        className="absolute left-8 right-2 top-full z-20 mt-1 rounded-md border border-error/30 bg-surface p-2 text-xs text-error shadow-lg"
      />
    </article>
  );
}

function DroppableQuadrant({
  config,
  tasks,
  onToggle,
  onSelect,
  selectedTaskId,
}: {
  config: QuadrantConfig;
  tasks: Task[];
  onToggle: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onSelect: (id: string) => void;
  selectedTaskId: string | null;
}) {
  const { isOver, setNodeRef } = useDroppable({ id: config.id });

  return (
    <section
      ref={setNodeRef}
      aria-labelledby={`matrix-${config.id}-heading`}
      className={`flex min-h-[150px] flex-col rounded-lg border p-2 transition-colors md:min-h-[200px] md:p-3 ${config.bgClass} ${config.borderClass} ${
        isOver ? "ring-2 ring-accent-action" : ""
      }`}
    >
      <div className="mb-2">
        <h2 id={`matrix-${config.id}-heading`} className="text-sm font-semibold text-on-surface">
          {config.title}
        </h2>
        <p className="text-xs text-on-surface-muted">{config.subtitle}</p>
      </div>
      <div className="flex-1 overflow-auto">
        {tasks.length > 0 ? (
          <ul className="space-y-1.5" aria-label={`Tasks in ${config.title}`}>
            {tasks.map((task) => (
              <li key={task.id}>
                <DraggableTaskCard
                  task={task}
                  onToggle={onToggle}
                  onSelect={onSelect}
                  isSelected={selectedTaskId === task.id}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-4 text-center text-xs text-on-surface-muted">Drop tasks here</p>
        )}
      </div>
      <div className="mt-2 text-right text-xs text-on-surface-muted">
        {tasks.length} {tasks.length === 1 ? "task" : "tasks"}
      </div>
    </section>
  );
}

export function Matrix({
  tasks,
  onToggleTask,
  onSelectTask,
  onUpdateTask,
  selectedTaskId,
}: MatrixProps) {
  const today = toDateKey(new Date());
  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null);
  const [movePending, setMovePending] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const movePendingRef = useRef(false);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: columnKeyboardCoordinates }),
  );

  const pendingTasks = useMemo(() => tasks.filter((t) => t.status === "pending"), [tasks]);
  const quadrantTasks = useMemo(() => {
    const map: Record<Quadrant, Task[]> = { q1: [], q2: [], q3: [], q4: [] };
    for (const task of pendingTasks) map[classifyTask(task, today)].push(task);
    return map;
  }, [pendingTasks, today]);

  const draggedTask = draggedTaskId
    ? (pendingTasks.find((t) => t.id === draggedTaskId) ?? null)
    : null;

  const handleDragStart = useCallback((event: DragStartEvent) => {
    setDraggedTaskId(event.active.id as string);
  }, []);

  const handleDragEnd = useCallback(
    async (event: DragEndEvent) => {
      setDraggedTaskId(null);
      if (movePendingRef.current) return;
      const { active, over } = event;
      if (!over) return;

      const taskId = active.id as string;
      const targetQuadrant = over.id as Quadrant;
      const task = pendingTasks.find((candidate) => candidate.id === taskId);
      if (!task || classifyTask(task, today) === targetQuadrant) return;

      const todayISO = new Date().toISOString();
      const updates: UpdateTaskInput = {};
      switch (targetQuadrant) {
        case "q1":
          updates.priority = 1;
          updates.dueDate = todayISO;
          break;
        case "q2":
          updates.priority = 1;
          updates.dueDate = null;
          break;
        case "q3":
          updates.priority = 3;
          updates.dueDate = todayISO;
          break;
        case "q4":
          updates.priority = 3;
          updates.dueDate = null;
          break;
      }

      movePendingRef.current = true;
      setMovePending(true);
      setMoveError(null);
      try {
        const outcome = await onUpdateTask(taskId, updates);
        if (!isTaskMutationApplied(outcome)) {
          setMoveError(outcome.message);
          requestAnimationFrame(() => document.getElementById(`matrix-drag-${taskId}`)?.focus());
        }
      } catch (caught) {
        setMoveError(taskMutationThrownMessage(caught, "The task could not be moved."));
        requestAnimationFrame(() => document.getElementById(`matrix-drag-${taskId}`)?.focus());
      } finally {
        movePendingRef.current = false;
        setMovePending(false);
      }
    },
    [pendingTasks, today, onUpdateTask],
  );

  return (
    <div className="flex h-full flex-col" aria-busy={movePending || undefined}>
      <div className="mb-4 flex items-center justify-between md:mb-6">
        <h1 className="text-2xl font-bold text-on-surface md:text-3xl">Matrix</h1>
        <span className="text-sm text-on-surface-muted">
          {pendingTasks.length} {pendingTasks.length === 1 ? "task" : "tasks"}
        </span>
      </div>
      <TaskMutationFeedback message={moveError} />

      <DndContext
        sensors={movePending ? [] : sensors}
        accessibility={{
          screenReaderInstructions: {
            draggable:
              "To move a task, press Space on its Move task button. Use the arrow keys to choose a matrix quadrant, then press Space to drop or Escape to cancel.",
          },
        }}
        onDragStart={handleDragStart}
        onDragEnd={(event) => void handleDragEnd(event)}
        onDragCancel={() => setDraggedTaskId(null)}
      >
        <div className="grid flex-1 grid-cols-1 gap-4 md:grid-cols-2">
          {QUADRANTS.map((config) => (
            <DroppableQuadrant
              key={config.id}
              config={config}
              tasks={quadrantTasks[config.id]}
              onToggle={onToggleTask}
              onSelect={onSelectTask}
              selectedTaskId={selectedTaskId}
            />
          ))}
        </div>
        <DragOverlay>
          {draggedTask ? (
            <div className="rounded-md border border-accent-action bg-surface px-2.5 py-1.5 text-sm text-on-surface shadow-lg">
              {draggedTask.title}
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
    </div>
  );
}
