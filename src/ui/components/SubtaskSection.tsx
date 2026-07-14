import { useState, useRef, useCallback, useId, useMemo } from "react";
import { Plus, ChevronDown } from "lucide-react";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import type { Task } from "../../core/types.js";
import { SortableSubtaskBlock } from "./SubtaskBlock.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../task-mutations.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "./TaskMutationFeedback.js";

interface SubtaskSectionProps {
  task: Task;
  allTasks: Task[];
  editingSubtaskId: string | null;
  editingSubtaskTitle: string;
  focusedSubtaskIdx: number;
  onEditTitleChange: (val: string) => void;
  onStartEdit: (child: Task) => void;
  onSaveEdit: () => Promise<TaskMutationOutcome<Task>>;
  onCancelEdit: () => void;
  editPending?: boolean;
  onToggle?: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onSelect?: (id: string) => void;
  onAddSubtask?: (parentId: string, title: string) => Promise<TaskMutationOutcome<Task>>;
  onReorder?: (orderedIds: string[]) => Promise<TaskMutationOutcome<void>>;
  onFocusedIdxChange: (idx: number) => void;
}

export function SubtaskSection({
  task,
  allTasks,
  editingSubtaskId,
  editingSubtaskTitle,
  focusedSubtaskIdx,
  onEditTitleChange,
  onStartEdit,
  onSaveEdit,
  onCancelEdit,
  editPending = false,
  onToggle,
  onSelect,
  onAddSubtask,
  onReorder,
  onFocusedIdxChange,
}: SubtaskSectionProps) {
  const [subtasksExpanded, setSubtasksExpanded] = useState(true);
  const contentId = useId();
  const addInputId = useId();
  const [addingSubtask, setAddingSubtask] = useState(false);
  const [subtaskTitle, setSubtaskTitle] = useState("");
  const subtaskInputRef = useRef<HTMLInputElement>(null);
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [localChildOrder, setLocalChildOrder] = useState<string[] | null>(null);
  const scopedTaskIdRef = useRef(task.id);

  // A different task owns a different sub-task workflow. Same-task refreshes
  // leave add drafts, local errors, expansion, and optimistic order untouched.
  const [trackedTaskId, setTrackedTaskId] = useState(task.id);
  if (task.id !== trackedTaskId) {
    scopedTaskIdRef.current = task.id;
    pendingRef.current = false;
    setTrackedTaskId(task.id);
    setSubtasksExpanded(true);
    setAddingSubtask(false);
    setSubtaskTitle("");
    setPending(false);
    setMutationError(null);
    setLocalChildOrder(null);
  }

  const subtaskSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const children = useMemo(
    () => allTasks.filter((t) => t.parentId === task.id),
    [allTasks, task.id],
  );

  const orderedChildren = useMemo(() => {
    if (!localChildOrder) return children;
    const childMap = new Map(children.map((c) => [c.id, c]));
    const ordered = localChildOrder
      .map((id) => childMap.get(id))
      .filter((c): c is Task => c !== undefined);
    for (const child of children) {
      if (!localChildOrder.includes(child.id)) {
        ordered.push(child);
      }
    }
    return ordered;
  }, [localChildOrder, children]);

  const handleSubtaskDragEnd = useCallback(
    async (event: DragEndEvent) => {
      const { active, over } = event;
      if (pendingRef.current) return;
      if (!over || active.id === over.id) return;

      const currentIds = localChildOrder ?? children.map((c) => c.id);
      const oldIndex = currentIds.indexOf(active.id as string);
      const newIndex = currentIds.indexOf(over.id as string);
      if (oldIndex === -1 || newIndex === -1) return;

      const reordered = [...currentIds];
      const [moved] = reordered.splice(oldIndex, 1);
      reordered.splice(newIndex, 0, moved);

      setLocalChildOrder(reordered);
      if (!onReorder) return;

      const requestTaskId = task.id;
      pendingRef.current = true;
      setPending(true);
      setMutationError(null);
      try {
        const outcome = await onReorder(reordered);
        if (scopedTaskIdRef.current !== requestTaskId) return;
        if (!isTaskMutationApplied(outcome)) {
          setLocalChildOrder(null);
          setMutationError(outcome.message);
        }
      } catch (caught) {
        if (scopedTaskIdRef.current !== requestTaskId) return;
        setLocalChildOrder(null);
        setMutationError(
          taskMutationThrownMessage(caught, "The sub-task order could not be saved."),
        );
      } finally {
        if (scopedTaskIdRef.current === requestTaskId) {
          pendingRef.current = false;
          setPending(false);
        }
      }
    },
    [children, localChildOrder, onReorder, task.id],
  );

  const handleSubtaskKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      // Child buttons/inputs own their key events, especially the DnD activator's
      // arrow keys. This legacy roving handler applies only when the section
      // container itself is deliberately focused.
      if (e.target !== e.currentTarget || orderedChildren.length === 0) return;

      if (e.key === "ArrowDown") {
        e.preventDefault();
        onFocusedIdxChange(Math.min(focusedSubtaskIdx + 1, orderedChildren.length - 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        onFocusedIdxChange(Math.max(focusedSubtaskIdx - 1, 0));
      } else if (
        e.key === "Enter" &&
        focusedSubtaskIdx >= 0 &&
        focusedSubtaskIdx < orderedChildren.length
      ) {
        e.preventDefault();
        onStartEdit(orderedChildren[focusedSubtaskIdx]);
      }
    },
    [orderedChildren, focusedSubtaskIdx, onStartEdit, onFocusedIdxChange],
  );

  const handleAddSubtask = async () => {
    const trimmed = subtaskTitle.trim();
    if (!trimmed || !onAddSubtask || pendingRef.current) return;
    const requestTaskId = task.id;
    pendingRef.current = true;
    setPending(true);
    setMutationError(null);
    try {
      const outcome = await onAddSubtask(task.id, trimmed);
      if (scopedTaskIdRef.current !== requestTaskId) return;
      if (isTaskMutationApplied(outcome)) setSubtaskTitle("");
      else setMutationError(outcome.message);
    } catch (caught) {
      if (scopedTaskIdRef.current !== requestTaskId) return;
      setMutationError(taskMutationThrownMessage(caught, "The sub-task could not be added."));
    } finally {
      if (scopedTaskIdRef.current === requestTaskId) {
        pendingRef.current = false;
        setPending(false);
        requestAnimationFrame(() => subtaskInputRef.current?.focus({ preventScroll: true }));
      }
    }
  };

  const completedCount = orderedChildren.filter((c) => c.status === "completed").length;
  const progressPercent =
    orderedChildren.length > 0 ? (completedCount / orderedChildren.length) * 100 : 0;

  if (orderedChildren.length === 0 && !onAddSubtask) return null;

  return (
    <div className="pt-2" aria-busy={pending || undefined}>
      {/* Section header */}
      <div className="flex items-center justify-between px-2">
        <button
          type="button"
          onClick={() => setSubtasksExpanded((prev) => !prev)}
          aria-expanded={subtasksExpanded}
          aria-controls={contentId}
          className="flex items-center gap-2 text-xs font-medium text-on-surface-muted uppercase tracking-wider hover:text-on-surface transition-colors"
        >
          <ChevronDown
            size={14}
            className={`transition-transform duration-200 ${subtasksExpanded ? "" : "-rotate-90"}`}
          />
          Sub-tasks
          {orderedChildren.length > 0 && (
            <span className="text-on-surface-muted normal-case tracking-normal">
              {completedCount}/{orderedChildren.length}
            </span>
          )}
        </button>
        {onAddSubtask && (
          <button
            type="button"
            aria-label={`Add sub-task in task details for ${task.title}`}
            onClick={() => {
              setAddingSubtask(true);
              setSubtasksExpanded(true);
              setTimeout(() => subtaskInputRef.current?.focus(), 0);
            }}
            className="p-1 rounded text-on-surface-muted hover:text-accent-foreground-hover hover:bg-accent-action/10 transition-colors"
            title="Add sub-task"
          >
            <Plus size={14} />
          </button>
        )}
      </div>

      {/* Progress bar */}
      {orderedChildren.length > 0 && (
        <div className="mx-2 mt-1.5 mb-2 h-1 bg-surface-tertiary rounded-full overflow-hidden">
          <div
            className="h-full bg-accent-action rounded-full transition-all duration-300"
            style={{ width: `${progressPercent}%` }}
          />
        </div>
      )}

      {/* `hidden` keeps aria-controls resolvable while removing every child
          control from both the tab order and accessibility tree. */}
      <div
        id={contentId}
        hidden={!subtasksExpanded}
        className="grid transition-[grid-template-rows] duration-200 ease-in-out"
        style={{ gridTemplateRows: subtasksExpanded ? "1fr" : "0fr" }}
      >
        <div className="overflow-hidden" onKeyDown={handleSubtaskKeyDown} tabIndex={-1}>
          <DndContext
            sensors={pending ? [] : subtaskSensors}
            collisionDetection={closestCenter}
            accessibility={{
              screenReaderInstructions: {
                draggable:
                  "To reorder a sub-task, press Space on its reorder button. Use the arrow keys to move it, then press Space to drop or Escape to cancel.",
              },
            }}
            onDragEnd={(event) => void handleSubtaskDragEnd(event)}
          >
            <SortableContext
              items={orderedChildren.map((c) => c.id)}
              strategy={verticalListSortingStrategy}
            >
              {orderedChildren.map((child, idx) => (
                <SortableSubtaskBlock
                  key={child.id}
                  task={child}
                  isEditing={editingSubtaskId === child.id}
                  editTitle={editingSubtaskTitle}
                  isFocused={focusedSubtaskIdx === idx}
                  onEditTitleChange={onEditTitleChange}
                  onStartEdit={() => onStartEdit(child)}
                  onSaveEdit={onSaveEdit}
                  onCancelEdit={onCancelEdit}
                  editPending={editPending}
                  onToggle={onToggle}
                  onSelect={onSelect}
                />
              ))}
            </SortableContext>
          </DndContext>

          {/* Inline add subtask — rapid entry */}
          {onAddSubtask &&
            (addingSubtask ? (
              <div className="flex items-center gap-2 px-2 py-1.5">
                {/* Spacer for drag handle alignment */}
                <span className="w-[14px] flex-shrink-0" />
                <div className="w-4 h-4 rounded-full border-2 border-dashed border-on-surface-muted/40 flex-shrink-0" />
                <label htmlFor={addInputId} className="sr-only">
                  New sub-task title in task details for {task.title}
                </label>
                <input
                  id={addInputId}
                  ref={subtaskInputRef}
                  type="text"
                  value={subtaskTitle}
                  onChange={(e) => setSubtaskTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleAddSubtask();
                    if (e.key === "Escape" && !pending) {
                      setSubtaskTitle("");
                      setAddingSubtask(false);
                    }
                  }}
                  onBlur={() => {
                    if (!subtaskTitle.trim()) setAddingSubtask(false);
                    else void handleAddSubtask();
                  }}
                  disabled={pending}
                  aria-describedby={mutationError ? `subtask-error-${task.id}` : undefined}
                  placeholder="Add a sub-task..."
                  autoFocus
                  className="flex-1 text-sm bg-transparent border-none outline-none text-on-surface placeholder-on-surface-muted"
                />
              </div>
            ) : (
              <button
                onClick={() => {
                  setAddingSubtask(true);
                  setTimeout(() => subtaskInputRef.current?.focus(), 0);
                }}
                className="flex items-center gap-2 px-2 py-1.5 text-sm text-on-surface-muted hover:text-accent-foreground-hover transition-colors w-full text-left"
              >
                <span className="w-[14px] flex-shrink-0" />
                <Plus size={14} />
                Add sub-task
              </button>
            ))}
          <TaskMutationFeedback message={mutationError} id={`subtask-error-${task.id}`} />
        </div>
      </div>
    </div>
  );
}
