import React, { useCallback, useRef, useState } from "react";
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
import { Calendar, GripVertical } from "lucide-react";
import type { Task, Project, Section } from "../../core/types.js";
import { getPriority } from "../../core/priorities.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../task-mutations.js";
import {
  TaskMutationFeedback,
  taskMutationThrownMessage,
} from "../components/TaskMutationFeedback.js";
import { useTaskCompletion } from "../hooks/useTaskCompletion.js";
import { columnKeyboardCoordinates } from "../dnd/columnKeyboardCoordinates.js";
import { calendarDayKey, currentCalendarDayKey } from "../../utils/calendar-day.js";
import { formatDate } from "../../utils/dates.js";

interface BoardProps {
  project: Project;
  tasks: Task[];
  sections: Section[];
  onMoveTask: (taskId: string, sectionId: string | null) => Promise<TaskMutationOutcome<Task>>;
  onToggleTask: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onSelectTask: (id: string) => void;
  selectedTaskId: string | null;
}

/** Priority value to left-border color class mapping. */
const PRIORITY_BORDER_COLORS: Record<number, string> = {
  1: "border-l-3 border-l-priority-1",
  2: "border-l-3 border-l-priority-2",
  3: "border-l-2 border-l-priority-3",
  4: "",
};

/** A single draggable card representing a task. */
function DraggableCard({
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

  const priority = task.priority ? getPriority(task.priority) : null;
  const priorityBorder = task.priority ? (PRIORITY_BORDER_COLORS[task.priority] ?? "") : "";
  const dueDay = task.dueDate ? calendarDayKey(task.dueDate) : null;
  const isOverdue =
    dueDay !== null && task.status === "pending" && dueDay < currentCalendarDayKey();
  const completionErrorId = `board-completion-error-${task.id}`;

  return (
    <article
      ref={setNodeRef}
      style={style}
      aria-busy={completionPending || undefined}
      className={`group relative rounded-md border border-border bg-surface p-3 shadow-sm transition-all duration-150 ${priorityBorder} ${
        isDragging ? "opacity-30" : ""
      } ${isSelected ? "ring-1 ring-accent-action bg-accent-action/5" : "hover:shadow-md"}`}
    >
      <div className="flex items-start gap-2">
        {/* Actual pointer and keyboard drag activator. */}
        <button
          type="button"
          {...attributes}
          {...listeners}
          ref={setActivatorNodeRef}
          id={`board-drag-${task.id}`}
          aria-label={`Move task ${task.title}`}
          className="mt-0.5 flex h-6 w-6 flex-shrink-0 cursor-grab items-center justify-center rounded text-on-surface-muted opacity-0 transition-opacity duration-150 hover:text-on-surface-secondary group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          <GripVertical size={14} aria-hidden="true" />
        </button>

        {/* Completion is a sibling of opening and dragging. */}
        <button
          ref={completionButtonRef}
          type="button"
          onClick={() => void activateCompletion()}
          disabled={completionPending}
          aria-busy={completionPending || undefined}
          aria-describedby={completionError ? completionErrorId : undefined}
          aria-label={
            task.status === "completed"
              ? `Mark task incomplete: ${task.title}`
              : `Complete task: ${task.title}${priority ? ` (${priority.label})` : ""}`
          }
          className={`mt-0.5 flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full border-2 transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 disabled:cursor-wait disabled:opacity-60 ${
            task.status === "completed" ? "bg-success border-success" : "border-accent-action"
          }`}
        >
          {task.status === "pending" && task.priority && (
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: `var(--color-priority-${task.priority})` }}
            />
          )}
        </button>

        {/* Dedicated semantic open-details target. */}
        <button
          type="button"
          onClick={() => onSelect(task.id)}
          aria-label={`Open task: ${task.title}`}
          className={`min-h-6 min-w-0 flex-1 rounded text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
            task.status === "completed" ? "line-through text-on-surface-muted" : "text-on-surface"
          }`}
        >
          {task.title}
        </button>
      </div>

      {/* Metadata row: tags + due date */}
      {(task.tags.length > 0 || task.dueDate) && (
        <div className="ml-8 mt-2 flex flex-wrap items-center gap-1.5">
          {task.tags.map((tag) => (
            <span
              key={tag.id}
              className="inline-flex items-center gap-1 rounded-md border border-accent-action bg-surface-tertiary px-1.5 py-0 font-mono text-xs text-on-surface-secondary"
            >
              {tag.color && (
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: tag.color }}
                />
              )}
              {tag.name}
            </span>
          ))}
          {task.dueDate && (
            <span
              className={`flex flex-shrink-0 items-center gap-1 text-xs ${
                isOverdue ? "font-medium text-error" : "text-on-surface-muted"
              }`}
            >
              <Calendar size={11} aria-hidden="true" />
              {formatDate(task.dueDate)}
            </span>
          )}
        </div>
      )}
      <TaskMutationFeedback
        id={completionErrorId}
        message={completionError}
        className="mt-2 rounded-md border border-error/30 bg-error/5 p-2 text-xs text-error"
      />
    </article>
  );
}

/** A droppable column representing a section (or "no section"). */
function BoardColumn({
  columnId,
  title,
  tasks,
  onToggle,
  onSelect,
  selectedTaskId,
}: {
  columnId: string;
  title: string;
  tasks: Task[];
  onToggle: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onSelect: (id: string) => void;
  selectedTaskId: string | null;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: columnId });

  return (
    <section
      ref={setNodeRef}
      aria-label={`${title} board column`}
      className={`flex w-full flex-shrink-0 flex-col rounded-lg bg-surface-secondary p-3 transition-colors duration-150 md:min-w-[280px] md:max-w-[320px] ${
        isOver ? "ring-2 ring-accent-action/50 bg-accent-action/5" : ""
      }`}
    >
      <div className="mb-3 flex items-center justify-between px-1">
        <h3 className="text-sm font-semibold text-on-surface">{title}</h3>
        <span className="rounded-full bg-surface-tertiary px-1.5 py-0.5 text-xs text-on-surface-muted">
          {tasks.length}
        </span>
      </div>

      <div className="flex min-h-[60px] flex-1 flex-col">
        {tasks.length > 0 ? (
          <ul className="space-y-2" aria-label={`Tasks in ${title}`}>
            {tasks.map((task) => (
              <li key={task.id}>
                <DraggableCard
                  task={task}
                  onToggle={onToggle}
                  onSelect={onSelect}
                  isSelected={selectedTaskId === task.id}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="rounded-md border-2 border-dashed border-border/50 py-4 text-center text-xs text-on-surface-muted">
            Drop tasks here
          </p>
        )}
      </div>
    </section>
  );
}

function DragOverlayCard({ task }: { task: Task }) {
  const priorityBorder = task.priority ? (PRIORITY_BORDER_COLORS[task.priority] ?? "") : "";
  return (
    <div
      className={`min-w-[260px] rotate-2 rounded-md border border-accent-action/30 bg-surface p-3 opacity-90 shadow-lg ${priorityBorder}`}
    >
      <div className="flex items-start gap-2">
        <span className="mt-0.5 text-on-surface-muted" aria-hidden="true">
          <GripVertical size={14} />
        </span>
        <span className="text-sm text-on-surface">{task.title}</span>
      </div>
    </div>
  );
}

/** Kanban board view: columns = sections within a project. */
export function Board({
  project: _project,
  tasks,
  sections,
  onMoveTask,
  onToggleTask,
  onSelectTask,
  selectedTaskId,
}: BoardProps) {
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [movePending, setMovePending] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const movePendingRef = useRef(false);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: columnKeyboardCoordinates }),
  );

  const sortedSections = [...sections].sort((a, b) => a.sortOrder - b.sortOrder);
  const noSectionTasks = tasks.filter((t) => t.sectionId === null);
  const tasksBySection = new Map<string, Task[]>();
  for (const section of sortedSections) {
    tasksBySection.set(
      section.id,
      tasks.filter((t) => t.sectionId === section.id),
    );
  }

  const handleDragStart = useCallback((event: DragStartEvent) => {
    setActiveDragId(event.active.id as string);
  }, []);

  const handleDragEnd = useCallback(
    async (event: DragEndEvent) => {
      setActiveDragId(null);
      if (movePendingRef.current) return;
      const { active, over } = event;
      if (!over) return;

      const taskId = active.id as string;
      const targetColumnId = over.id as string;
      const newSectionId = targetColumnId === "__no_section__" ? null : targetColumnId;
      const task = tasks.find((candidate) => candidate.id === taskId);
      if (!task || task.sectionId === newSectionId) return;

      movePendingRef.current = true;
      setMovePending(true);
      setMoveError(null);
      try {
        const outcome = await onMoveTask(taskId, newSectionId);
        if (!isTaskMutationApplied(outcome)) {
          setMoveError(outcome.message);
          requestAnimationFrame(() => document.getElementById(`board-drag-${taskId}`)?.focus());
        }
      } catch (caught) {
        setMoveError(taskMutationThrownMessage(caught, "The task could not be moved."));
        requestAnimationFrame(() => document.getElementById(`board-drag-${taskId}`)?.focus());
      } finally {
        movePendingRef.current = false;
        setMovePending(false);
      }
    },
    [tasks, onMoveTask],
  );

  const handleDragCancel = useCallback(() => setActiveDragId(null), []);
  const activeDragTask = activeDragId ? tasks.find((t) => t.id === activeDragId) : null;

  return (
    <DndContext
      sensors={movePending ? [] : sensors}
      accessibility={{
        screenReaderInstructions: {
          draggable:
            "To move a task, press Space on its Move task button. Use the arrow keys to choose a board column, then press Space to drop or Escape to cancel.",
        },
      }}
      onDragStart={handleDragStart}
      onDragEnd={(event) => void handleDragEnd(event)}
      onDragCancel={handleDragCancel}
    >
      <div aria-busy={movePending || undefined}>
        <TaskMutationFeedback message={moveError} />
        <div className="-mx-2 flex flex-col gap-4 px-2 pb-4 md:flex-row md:overflow-x-auto md:snap-x md:snap-mandatory">
          <BoardColumn
            columnId="__no_section__"
            title="No section"
            tasks={noSectionTasks}
            onToggle={onToggleTask}
            onSelect={onSelectTask}
            selectedTaskId={selectedTaskId}
          />
          {sortedSections.map((section) => (
            <BoardColumn
              key={section.id}
              columnId={section.id}
              title={section.name}
              tasks={tasksBySection.get(section.id) ?? []}
              onToggle={onToggleTask}
              onSelect={onSelectTask}
              selectedTaskId={selectedTaskId}
            />
          ))}
        </div>
      </div>
      <DragOverlay>{activeDragTask ? <DragOverlayCard task={activeDragTask} /> : null}</DragOverlay>
    </DndContext>
  );
}
