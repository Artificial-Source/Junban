import React, { useState, useRef, useEffect } from "react";
import { ChevronDown, ChevronRight, GripVertical } from "lucide-react";
import type { Task } from "../../core/types.js";
import type { TaskMutationOutcome } from "../task-mutations.js";
import { getPriority } from "../../core/priorities.js";
import { useGeneralSettings } from "../context/SettingsContext.js";
import { useReducedMotion } from "./useReducedMotion.js";
import { CompletionBurst } from "./CompletionBurst.js";
import { TaskItemContent } from "./task-item/TaskItemContent.js";
import { TaskItemActions } from "./task-item/TaskItemActions.js";
import { formatDuration, getRowClassName } from "./task-item/task-item-utils.js";
import { useToday } from "../hooks/useToday.js";
import { useTaskCompletion } from "../hooks/useTaskCompletion.js";
import { TaskMutationFeedback } from "./TaskMutationFeedback.js";
import { calendarDayKey } from "../../utils/calendar-day.js";

interface TaskItemProps {
  task: Task;
  onToggle: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onSelect: (id: string) => void;
  isSelected: boolean;
  isMultiSelected?: boolean;
  showCheckbox?: boolean;
  onMultiSelect?: (
    id: string,
    event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  ) => void;
  dragHandleProps?: React.ButtonHTMLAttributes<HTMLButtonElement>;
  dragHandleRef?: React.Ref<HTMLButtonElement>;
  style?: React.CSSProperties;
  innerRef?: React.Ref<HTMLDivElement>;
  depth?: number;
  completedChildCount?: number;
  totalChildCount?: number;
  expanded?: boolean;
  onToggleExpand?: (id: string) => void;
  onUpdateDueDate?: (taskId: string, dueDate: string | null) => Promise<TaskMutationOutcome<Task>>;
  onContextMenu?: (
    taskId: string,
    position: { x: number; y: number },
    returnFocusTarget: HTMLElement,
  ) => void;
  isBlocked?: boolean;
}

export const TaskItem = React.memo(function TaskItem({
  task,
  onToggle,
  onSelect,
  isSelected,
  isMultiSelected,
  showCheckbox,
  onMultiSelect,
  dragHandleProps,
  dragHandleRef,
  style,
  innerRef,
  depth = 0,
  completedChildCount = 0,
  totalChildCount = 0,
  expanded,
  onToggleExpand,
  onUpdateDueDate,
  onContextMenu,
  isBlocked,
}: TaskItemProps) {
  const { settings } = useGeneralSettings();
  const { today } = useToday();
  const [animClass, setAnimClass] = useState("");
  const [showBurst, setShowBurst] = useState(false);
  const prevStatusRef = useRef(task.status);
  const openButtonRef = useRef<HTMLButtonElement>(null);
  const reducedMotion = useReducedMotion();
  const {
    activate: activateCompletion,
    buttonRef: completionButtonRef,
    error: completionError,
    pending: completionPending,
  } = useTaskCompletion({ task, onToggle });

  // Handle animation class and completion burst in a single effect (merged PERF-320)
  useEffect(() => {
    if (reducedMotion) {
      prevStatusRef.current = task.status;
      setAnimClass("");
      setShowBurst(false);
      return;
    }

    if (prevStatusRef.current === "pending" && task.status === "completed") {
      setAnimClass("animate-task-complete");
      setShowBurst(true);
      const animTimer = setTimeout(() => setAnimClass(""), 600);
      const burstTimer = setTimeout(() => setShowBurst(false), 600);
      prevStatusRef.current = task.status;
      return () => {
        clearTimeout(animTimer);
        clearTimeout(burstTimer);
      };
    }
    if (prevStatusRef.current === "completed" && task.status === "pending") {
      setAnimClass("animate-task-revive");
      const timer = setTimeout(() => setAnimClass(""), 500);
      prevStatusRef.current = task.status;
      return () => clearTimeout(timer);
    }
    prevStatusRef.current = task.status;
  }, [reducedMotion, task.status]);

  const priority = task.priority ? getPriority(task.priority) : null;
  const dueDay = task.dueDate ? calendarDayKey(task.dueDate) : null;
  const isOverdue = dueDay !== null && task.status === "pending" && dueDay < today;

  const handleOpenTask = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (onMultiSelect && (e.ctrlKey || e.metaKey || e.shiftKey)) {
      e.preventDefault();
      onMultiSelect(task.id, { ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey });
      return;
    }
    onSelect(task.id);
  };

  const stopActionKeyPropagation = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") e.stopPropagation();
  };

  const indentPadding = depth > 0 ? { paddingLeft: `${depth * 1.5 + 0.75}rem` } : undefined;

  const durationEnabled = settings.feature_duration !== "false";
  const hasDuration = durationEnabled && task.estimatedMinutes != null && task.estimatedMinutes > 0;
  const formattedDuration = hasDuration ? formatDuration(task.estimatedMinutes!) : "";

  const rowClassName = getRowClassName(!!isMultiSelected, isSelected, task.status, task.priority);
  const checkboxClassName = [
    "relative w-7 h-7 rounded-full border-2 flex-shrink-0 flex items-center justify-center",
    reducedMotion
      ? "transition-colors duration-200"
      : "transition-transform duration-150 hover:scale-110 active:scale-95",
    !reducedMotion && task.priority === 1 && task.status === "pending"
      ? "animate-subtle-pulse"
      : "",
    task.status === "completed"
      ? "bg-success border-success"
      : showCheckbox && isMultiSelected
        ? "bg-accent-action border-accent-action"
        : "border-accent-action hover:bg-accent-action/10",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      ref={innerRef}
      style={{ ...style, ...indentPadding }}
      className={`group relative flex items-center gap-2 px-3 py-2 border-b border-border/30 transition-all duration-150 ${animClass} ${rowClassName}`}
      onContextMenu={(e) => {
        if (onContextMenu && openButtonRef.current) {
          e.preventDefault();
          onContextMenu(task.id, { x: e.clientX, y: e.clientY }, openButtonRef.current);
        }
      }}
    >
      {/* Vertical connector line for nested tasks */}
      {depth > 0 && (
        <div
          className="absolute top-0 bottom-0 border-l border-border/30"
          style={{ left: `${(depth - 1) * 1.5 + 1.5}rem` }}
        />
      )}

      {/* Expand/collapse toggle for parents */}
      {totalChildCount > 0 && onToggleExpand && (
        <button
          type="button"
          onClick={() => onToggleExpand(task.id)}
          onKeyDown={stopActionKeyPropagation}
          aria-label={
            expanded
              ? `Collapse sub-tasks for ${task.title}`
              : `Expand ${totalChildCount} sub-tasks for ${task.title}`
          }
          className="flex h-7 w-7 items-center justify-center rounded text-on-surface-muted hover:bg-surface-tertiary hover:text-on-surface-secondary flex-shrink-0 -ml-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
      )}

      {/* Drag handle */}
      {dragHandleProps && (
        <button
          type="button"
          {...dragHandleProps}
          ref={dragHandleRef}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            stopActionKeyPropagation(e);
            dragHandleProps.onKeyDown?.(e);
          }}
          aria-label={`Reorder task ${task.title}`}
          className="flex h-7 w-7 items-center justify-center rounded cursor-grab text-on-surface-muted hover:bg-surface-tertiary hover:text-on-surface-secondary select-none opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100 transition-opacity duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          <GripVertical size={16} />
        </button>
      )}

      {/* Priority-colored circle (unified checkbox + completion) */}
      <div className="relative flex-shrink-0">
        <button
          ref={completionButtonRef}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (showCheckbox && onMultiSelect) {
              onMultiSelect(task.id, { ctrlKey: true, metaKey: false, shiftKey: false });
            } else {
              void activateCompletion();
            }
          }}
          onKeyDown={stopActionKeyPropagation}
          disabled={!showCheckbox && completionPending}
          aria-busy={!showCheckbox && completionPending ? "true" : undefined}
          aria-describedby={completionError ? `task-completion-error-${task.id}` : undefined}
          aria-label={
            showCheckbox
              ? isMultiSelected
                ? `Deselect task ${task.title}`
                : `Select task ${task.title}`
              : task.status === "completed"
                ? `Mark task incomplete: ${task.title}`
                : `Complete task: ${task.title}${priority ? ` (${priority.label})` : ""}`
          }
          className={`${checkboxClassName} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-wait disabled:opacity-60`}
        >
          {task.status === "completed" && (
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" className="text-surface">
              <path
                d="M5 13l4 4L19 7"
                stroke="currentColor"
                strokeWidth={3}
                strokeLinecap="round"
                strokeLinejoin="round"
                className={reducedMotion ? "" : "animate-checkmark-stroke"}
              />
            </svg>
          )}
          {!showCheckbox && task.status === "pending" && task.priority && (
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: `var(--color-priority-${task.priority})` }}
            />
          )}
          {showCheckbox && isMultiSelected && task.status !== "completed" && (
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" className="text-surface">
              <path
                d="M5 13l4 4L19 7"
                stroke="currentColor"
                strokeWidth={3}
                strokeLinecap="round"
                strokeLinejoin="round"
                className={reducedMotion ? "" : "animate-checkmark-stroke"}
              />
            </svg>
          )}
          <CompletionBurst active={showBurst} />
        </button>
        <TaskMutationFeedback
          id={`task-completion-error-${task.id}`}
          message={completionError}
          className="absolute left-0 top-full z-20 mt-1 min-w-48 rounded-md border border-error/30 bg-surface p-2 text-xs text-error shadow-lg"
        />
      </div>
      {priority && <span className="sr-only">{priority.label}</span>}

      {/* Dedicated open-details target; all other task controls are siblings. */}
      <button
        ref={openButtonRef}
        type="button"
        data-task-focus-control
        data-task-id={task.id}
        aria-label={`Task: ${task.title}${depth > 0 ? ` (sub-task, level ${depth})` : ""}`}
        onClick={handleOpenTask}
        className="min-w-0 flex-1 self-stretch rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
      >
        <TaskItemContent
          task={task}
          isOverdue={!!isOverdue}
          hasDuration={!!hasDuration}
          formattedDuration={formattedDuration}
          isBlocked={isBlocked}
          totalChildCount={totalChildCount}
          completedChildCount={completedChildCount}
          expanded={expanded}
        />
      </button>

      {/* Sibling edit/due-date actions. */}
      <TaskItemActions task={task} onSelect={onSelect} onUpdateDueDate={onUpdateDueDate} />
    </div>
  );
});
