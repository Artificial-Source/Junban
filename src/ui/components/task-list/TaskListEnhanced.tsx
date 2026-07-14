import React, { useCallback, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  DndContext,
  DragOverlay,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useVirtualizer } from "@tanstack/react-virtual";
import { AnimatedPresence } from "../AnimatedPresence.js";
import { InlineAddSubtask } from "../InlineAddSubtask.js";
import { TaskItem } from "../TaskItem.js";
import { useReducedMotion } from "../useReducedMotion.js";
import { listItem, staggerContainer } from "../../utils/animation-variants.js";
import {
  ADD_SUBTASK_ROW_HEIGHT,
  ESTIMATED_ROW_HEIGHT,
  VIRTUALIZE_THRESHOLD,
  type TaskListProps,
} from "./TaskListShared.js";
import { TaskListBase, type TaskListBaseRenderContext } from "./TaskListBase.js";
import type { Task } from "../../../core/types.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../../task-mutations.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "../TaskMutationFeedback.js";

const SortableTaskItem = React.memo(function SortableTaskItem({
  task,
  onToggle,
  onSelect,
  isSelected,
  isMultiSelected,
  showCheckbox,
  onMultiSelect,
  depth,
  completedChildCount,
  totalChildCount,
  expanded,
  onToggleExpand,
  onUpdateDueDate,
  onContextMenu,
  isBlocked,
}: {
  task: Task;
  onToggle: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onSelect: (id: string) => void;
  isSelected: boolean;
  isMultiSelected: boolean;
  showCheckbox: boolean;
  onMultiSelect?: (
    id: string,
    event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  ) => void;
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
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition } =
    useSortable({ id: task.id });

  return (
    <TaskItem
      task={task}
      onToggle={onToggle}
      onSelect={onSelect}
      isSelected={isSelected}
      isMultiSelected={isMultiSelected}
      showCheckbox={showCheckbox}
      onMultiSelect={onMultiSelect}
      dragHandleProps={{ ...attributes, ...listeners }}
      dragHandleRef={setActivatorNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      innerRef={setNodeRef}
      depth={depth}
      completedChildCount={completedChildCount}
      totalChildCount={totalChildCount}
      expanded={expanded}
      onToggleExpand={onToggleExpand}
      onUpdateDueDate={onUpdateDueDate}
      onContextMenu={onContextMenu}
      isBlocked={isBlocked}
    />
  );
});

function VirtualizedTaskRows({
  visibleTasks,
  childStatsMap,
  expandedIds,
  selectedTaskId,
  selectedTaskIds,
  isMultiSelectActive,
  blockedTaskIds,
  handleToggleExpand,
  scrollContainerRef,
  onToggle,
  onSelect,
  onMultiSelect,
  onUpdateDueDate,
  onContextMenu,
  onAddSubtask,
}: TaskListBaseRenderContext & {
  selectedTaskId: string | null;
  selectedTaskIds?: Set<string>;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  onToggle: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onSelect: (id: string) => void;
  onMultiSelect?: (
    id: string,
    event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  ) => void;
  onUpdateDueDate?: (taskId: string, dueDate: string | null) => Promise<TaskMutationOutcome<Task>>;
  onContextMenu?: (
    taskId: string,
    position: { x: number; y: number },
    returnFocusTarget: HTMLElement,
  ) => void;
  onAddSubtask?: (parentId: string, title: string) => Promise<TaskMutationOutcome<Task>>;
}) {
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual exposes imperative methods by design.
  const virtualizer = useVirtualizer({
    count: visibleTasks.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: (index) =>
      visibleTasks[index]?.showAddSubtask ? ADD_SUBTASK_ROW_HEIGHT : ESTIMATED_ROW_HEIGHT,
    overscan: 10,
  });

  return (
    <div
      ref={scrollContainerRef}
      className="overflow-auto"
      style={{ maxHeight: "calc(100vh - 200px)" }}
    >
      <ul
        aria-label="Tasks"
        style={{
          height: `${virtualizer.getTotalSize()}px`,
          width: "100%",
          position: "relative",
        }}
      >
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const entry = visibleTasks[virtualRow.index];
          if (!entry) return null;

          if (entry.showAddSubtask) {
            return (
              <li
                key={`add-subtask-${entry.task.id}`}
                data-index={virtualRow.index}
                ref={virtualizer.measureElement}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  transform: `translateY(${virtualRow.start}px)`,
                }}
              >
                <InlineAddSubtask
                  parentId={entry.task.id}
                  parentTitle={entry.task.title}
                  depth={entry.depth}
                  onAdd={onAddSubtask!}
                />
              </li>
            );
          }

          const { task, depth } = entry;
          const stats = childStatsMap.get(task.id);

          return (
            <li
              key={task.id}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                transform: `translateY(${virtualRow.start}px)`,
              }}
            >
              <SortableTaskItem
                task={task}
                onToggle={onToggle}
                onSelect={onSelect}
                isSelected={selectedTaskId === task.id}
                isMultiSelected={selectedTaskIds?.has(task.id) ?? false}
                showCheckbox={isMultiSelectActive}
                onMultiSelect={onMultiSelect}
                depth={depth}
                completedChildCount={stats?.completed ?? 0}
                totalChildCount={stats?.total ?? 0}
                expanded={expandedIds.has(task.id)}
                onToggleExpand={handleToggleExpand}
                onUpdateDueDate={onUpdateDueDate}
                onContextMenu={onContextMenu}
                isBlocked={blockedTaskIds?.has(task.id)}
              />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function TaskListEnhanced(props: TaskListProps) {
  const { onReorder, tasks } = props;
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const reducedMotion = useReducedMotion();
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [reorderError, setReorderError] = useState<string | null>(null);
  const [reorderPending, setReorderPending] = useState(false);
  const reorderPendingRef = useRef(false);

  const handleToggleExpand = useCallback((id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleDragStart = useCallback((event: DragStartEvent) => {
    setActiveDragId(event.active.id as string);
  }, []);

  const handleDragEnd = useCallback(
    async (event: DragEndEvent) => {
      setActiveDragId(null);
      if (reorderPendingRef.current) return;
      const { active, over } = event;
      if (!over || active.id === over.id || !onReorder) return;

      const oldIndex = tasks.findIndex((task) => task.id === active.id);
      const newIndex = tasks.findIndex((task) => task.id === over.id);
      if (oldIndex === -1 || newIndex === -1) return;

      const reordered = [...tasks];
      const [moved] = reordered.splice(oldIndex, 1);
      reordered.splice(newIndex, 0, moved);
      reorderPendingRef.current = true;
      setReorderPending(true);
      setReorderError(null);
      try {
        const outcome = await onReorder(reordered.map((task) => task.id));
        if (!isTaskMutationApplied(outcome)) setReorderError(outcome.message);
      } catch (caught) {
        setReorderError(taskMutationThrownMessage(caught, "The task order could not be saved."));
      } finally {
        reorderPendingRef.current = false;
        setReorderPending(false);
      }
    },
    [onReorder, tasks],
  );

  const handleDragCancel = useCallback(() => {
    setActiveDragId(null);
  }, []);

  const activeDragTask = activeDragId
    ? (tasks.find((task) => task.id === activeDragId) ?? null)
    : null;

  return (
    <>
      <TaskMutationFeedback message={reorderError} />
      <TaskListBase
        {...props}
        expandedIds={expandedIds}
        onToggleExpand={handleToggleExpand}
        renderList={(context) => {
          const taskIds = context.visibleTasks
            .filter((entry) => !entry.showAddSubtask)
            .map((entry) => entry.task.id);
          const shouldVirtualize = context.visibleTasks.length > VIRTUALIZE_THRESHOLD;

          return (
            <DndContext
              sensors={reorderPending ? [] : sensors}
              collisionDetection={closestCenter}
              accessibility={{
                screenReaderInstructions: {
                  draggable:
                    "To reorder a task, press Space on its Reorder task button. Use the arrow keys to move it, then press Space to drop or Escape to cancel.",
                },
              }}
              onDragStart={handleDragStart}
              onDragEnd={(event) => void handleDragEnd(event)}
              onDragCancel={handleDragCancel}
            >
              <SortableContext items={taskIds} strategy={verticalListSortingStrategy}>
                {shouldVirtualize ? (
                  <VirtualizedTaskRows
                    {...context}
                    selectedTaskId={props.selectedTaskId}
                    selectedTaskIds={props.selectedTaskIds}
                    scrollContainerRef={scrollContainerRef}
                    onToggle={props.onToggle}
                    onSelect={props.onSelect}
                    onMultiSelect={props.onMultiSelect}
                    onUpdateDueDate={props.onUpdateDueDate}
                    onContextMenu={props.onContextMenu}
                    onAddSubtask={props.onAddSubtask}
                  />
                ) : (
                  <motion.ul
                    aria-label="Tasks"
                    className="space-y-0"
                    variants={reducedMotion ? undefined : staggerContainer}
                    initial={reducedMotion ? undefined : "initial"}
                    animate="animate"
                  >
                    <AnimatedPresence>
                      {context.visibleTasks.map((entry) => {
                        if (entry.showAddSubtask) {
                          return (
                            <li key={`add-subtask-${entry.task.id}`}>
                              <InlineAddSubtask
                                parentId={entry.task.id}
                                parentTitle={entry.task.title}
                                depth={entry.depth}
                                onAdd={props.onAddSubtask!}
                              />
                            </li>
                          );
                        }

                        const { task, depth } = entry;
                        const stats = context.childStatsMap.get(task.id);
                        return (
                          <motion.li
                            key={task.id}
                            variants={reducedMotion ? undefined : listItem}
                            initial={reducedMotion ? undefined : "initial"}
                            animate="animate"
                            exit="exit"
                            layout={!reducedMotion}
                          >
                            <SortableTaskItem
                              task={task}
                              onToggle={props.onToggle}
                              onSelect={props.onSelect}
                              isSelected={props.selectedTaskId === task.id}
                              isMultiSelected={props.selectedTaskIds?.has(task.id) ?? false}
                              showCheckbox={context.isMultiSelectActive}
                              onMultiSelect={props.onMultiSelect}
                              depth={depth}
                              completedChildCount={stats?.completed ?? 0}
                              totalChildCount={stats?.total ?? 0}
                              expanded={context.expandedIds.has(task.id)}
                              onToggleExpand={context.handleToggleExpand}
                              onUpdateDueDate={props.onUpdateDueDate}
                              onContextMenu={props.onContextMenu}
                              isBlocked={context.blockedTaskIds?.has(task.id)}
                            />
                          </motion.li>
                        );
                      })}
                    </AnimatedPresence>
                  </motion.ul>
                )}
              </SortableContext>
              <DragOverlay>
                {activeDragTask ? (
                  <div className="opacity-80 shadow-lg rounded-lg rotate-1 bg-surface border border-accent-action/30">
                    <TaskItem
                      task={activeDragTask}
                      onToggle={props.onToggle}
                      onSelect={() => {}}
                      isSelected={false}
                    />
                  </div>
                ) : null}
              </DragOverlay>
            </DndContext>
          );
        }}
      />
    </>
  );
}
