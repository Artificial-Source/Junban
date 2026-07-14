import { useRef, type ButtonHTMLAttributes, type CSSProperties, type Ref } from "react";
import { Check, GripVertical, ArrowRight } from "lucide-react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { Task } from "../../core/types.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../task-mutations.js";
import { useTaskCompletion } from "../hooks/useTaskCompletion.js";
import { TaskMutationFeedback } from "./TaskMutationFeedback.js";

export interface SubtaskBlockProps {
  task: Task;
  isEditing: boolean;
  editTitle: string;
  isFocused: boolean;
  onEditTitleChange: (val: string) => void;
  onStartEdit: () => void;
  onSaveEdit: () => Promise<TaskMutationOutcome<Task>>;
  onCancelEdit: () => void;
  editPending?: boolean;
  onToggle?: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onSelect?: (id: string) => void;
  dragHandleProps?: ButtonHTMLAttributes<HTMLButtonElement>;
  dragHandleRef?: Ref<HTMLButtonElement>;
  style?: CSSProperties;
  innerRef?: Ref<HTMLDivElement>;
}

export function SubtaskBlock({
  task,
  isEditing,
  editTitle,
  isFocused,
  onEditTitleChange,
  onStartEdit,
  onSaveEdit,
  onCancelEdit,
  editPending = false,
  onToggle,
  onSelect,
  dragHandleProps,
  dragHandleRef,
  style,
  innerRef,
}: SubtaskBlockProps) {
  const editInputRef = useRef<HTMLInputElement>(null);
  const {
    activate: activateCompletion,
    available: completionAvailable,
    buttonRef: completionButtonRef,
    error: completionError,
    pending: completionPending,
  } = useTaskCompletion({ task, onToggle });
  const completionErrorId = `subtask-completion-error-${task.id}`;

  const saveEdit = async () => {
    const outcome = await onSaveEdit();
    if (!isTaskMutationApplied(outcome)) {
      requestAnimationFrame(() => editInputRef.current?.focus({ preventScroll: true }));
    }
  };

  return (
    <div
      ref={innerRef}
      style={style}
      className={`group/subtask relative flex items-center gap-2 rounded-md px-2 py-1.5 transition-colors ${
        isFocused ? "bg-surface-tertiary" : "hover:bg-surface-tertiary"
      }`}
    >
      {/* Dedicated drag activator. */}
      {dragHandleProps && (
        <button
          type="button"
          {...dragHandleProps}
          ref={dragHandleRef}
          aria-label={`Reorder sub-task ${task.title}`}
          className="flex h-6 w-6 flex-shrink-0 cursor-grab items-center justify-center rounded text-on-surface-muted opacity-0 transition-opacity hover:text-on-surface-muted group-hover/subtask:opacity-100 group-focus-within/subtask:opacity-100 focus:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-action"
        >
          <GripVertical size={14} aria-hidden="true" />
        </button>
      )}

      {/* Completion is independent from title editing and opening details. */}
      <button
        ref={completionButtonRef}
        type="button"
        onClick={() => void activateCompletion()}
        disabled={!completionAvailable || completionPending}
        aria-busy={completionPending || undefined}
        aria-describedby={completionError ? completionErrorId : undefined}
        aria-label={
          task.status === "completed"
            ? `Mark sub-task incomplete: ${task.title}`
            : `Complete sub-task: ${task.title}`
        }
        className={`flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full border-2 transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-action focus-visible:ring-offset-2 disabled:cursor-wait disabled:opacity-60 ${
          task.status === "completed"
            ? "bg-success border-success"
            : "border-accent-action hover:bg-accent/10"
        }`}
      >
        {task.status === "completed" && <Check size={10} className="text-white" />}
        {task.status === "pending" && task.priority && (
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 rounded-full"
            style={{ backgroundColor: `var(--color-priority-${task.priority})` }}
          />
        )}
      </button>

      {/* Title editor or a semantic edit-title control. */}
      {isEditing ? (
        <input
          ref={editInputRef}
          type="text"
          aria-label={`Edit sub-task title: ${task.title}`}
          value={editTitle}
          onChange={(e) => onEditTitleChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void saveEdit();
            if (e.key === "Escape" && !editPending) onCancelEdit();
          }}
          onBlur={() => void saveEdit()}
          disabled={editPending}
          autoFocus
          className="flex-1 rounded bg-transparent text-sm text-on-surface outline-none focus-visible:ring-2 focus-visible:ring-accent-action"
        />
      ) : (
        <button
          type="button"
          onClick={onStartEdit}
          aria-label={`Edit sub-task: ${task.title}`}
          className={`min-h-6 min-w-0 flex-1 truncate rounded text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-action ${
            task.status === "completed" ? "line-through text-on-surface-muted" : "text-on-surface"
          }`}
        >
          {task.title}
        </button>
      )}

      {/* Dedicated open-details action. */}
      {onSelect && !isEditing && (
        <button
          type="button"
          onClick={() => onSelect(task.id)}
          aria-label={`Open sub-task: ${task.title}`}
          className="flex h-6 w-6 items-center justify-center rounded text-on-surface-muted opacity-0 transition-all hover:text-on-surface group-hover/subtask:opacity-100 group-focus-within/subtask:opacity-100 focus:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-action"
        >
          <ArrowRight size={14} aria-hidden="true" />
        </button>
      )}

      <TaskMutationFeedback
        id={completionErrorId}
        message={completionError}
        className="absolute left-10 right-2 top-full z-20 mt-1 rounded-md border border-error/30 bg-surface p-2 text-xs text-error shadow-lg"
      />
    </div>
  );
}

export function SortableSubtaskBlock(
  props: Omit<SubtaskBlockProps, "dragHandleProps" | "dragHandleRef" | "style" | "innerRef">,
) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition } =
    useSortable({ id: props.task.id });
  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <SubtaskBlock
      {...props}
      dragHandleProps={{ ...attributes, ...listeners }}
      dragHandleRef={setActivatorNodeRef}
      style={style}
      innerRef={setNodeRef}
    />
  );
}
