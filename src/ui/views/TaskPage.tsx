import { useState, useEffect, useCallback, useRef } from "react";
import { ArrowLeft, Inbox, Pencil } from "lucide-react";
import type { Task, UpdateTaskInput } from "../../core/types.js";
import type { DataLoadState } from "../context/AppStateContext.js";
import { TaskMetadataSidebar } from "../components/TaskMetadataSidebar.js";
import { SubtaskSection } from "../components/SubtaskSection.js";
import { MarkdownMessage } from "../components/chat/MarkdownMessage.js";
import {
  durablyAcknowledgedTaskMutation,
  isTaskMutationApplied,
  taskMutationErrorOutcome,
  type TaskMutationOutcome,
} from "../task-mutations.js";
import {
  TaskMutationFeedback,
  taskMutationThrownMessage,
} from "../components/TaskMutationFeedback.js";

interface TaskPageProps {
  task: Task;
  allTasks: Task[];
  projects: { id: string; name: string }[];
  onUpdate: (id: string, input: UpdateTaskInput) => Promise<TaskMutationOutcome<Task>>;
  onDelete: (id: string) => Promise<TaskMutationOutcome<void>>;
  onNavigateBack: () => void;
  onSelect: (id: string) => void;
  onAddSubtask?: (parentId: string, title: string) => Promise<TaskMutationOutcome<Task>>;
  onToggleSubtask?: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onReorder?: (orderedIds: string[]) => Promise<TaskMutationOutcome<void>>;
  availableTags?: string[];
  tagLoadState?: DataLoadState;
  onRetryTags?: () => void;
}

export function TaskPage({
  task,
  allTasks,
  projects,
  onUpdate,
  onDelete,
  onNavigateBack,
  onSelect,
  onAddSubtask,
  onToggleSubtask,
  onReorder,
  availableTags = [],
  tagLoadState,
  onRetryTags,
}: TaskPageProps) {
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description ?? "");
  const [editingDescription, setEditingDescription] = useState(false);

  // Subtask inline edit state
  const [editingSubtaskId, setEditingSubtaskId] = useState<string | null>(null);
  const [editingSubtaskTitle, setEditingSubtaskTitle] = useState("");
  const [focusedSubtaskIdx, setFocusedSubtaskIdx] = useState(-1);
  const [editPending, setEditPending] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  const scopedTaskIdRef = useRef(task.id);
  const committedTitleRef = useRef(task.title);
  const committedDescriptionRef = useRef(task.description ?? "");

  // A route task identity owns the workflow. Same-task metadata refreshes keep
  // dirty editors and local failures, while clean committed fields still sync.
  useEffect(() => {
    const nextDescription = task.description ?? "";
    if (scopedTaskIdRef.current !== task.id) {
      scopedTaskIdRef.current = task.id;
      committedTitleRef.current = task.title;
      committedDescriptionRef.current = nextDescription;
      pendingRef.current = false;
      setTitle(task.title);
      setDescription(nextDescription);
      setEditingDescription(false);
      setEditingSubtaskId(null);
      setEditingSubtaskTitle("");
      setFocusedSubtaskIdx(-1);
      setEditPending(false);
      setEditError(null);
      return;
    }

    if (!pendingRef.current) {
      const previousTitle = committedTitleRef.current;
      const previousDescription = committedDescriptionRef.current;
      committedTitleRef.current = task.title;
      committedDescriptionRef.current = nextDescription;
      setTitle((current) => (current === previousTitle ? task.title : current));
      setDescription((current) => (current === previousDescription ? nextDescription : current));
    }
  }, [task.id, task.title, task.description, editPending]);

  const updateDraft = async (
    changes: UpdateTaskInput,
    failureMessage: string,
    focusTarget: React.RefObject<HTMLElement | null>,
  ) => {
    if (pendingRef.current) return null;
    const requestTaskId = task.id;
    pendingRef.current = true;
    setEditPending(true);
    setEditError(null);
    try {
      const outcome = await onUpdate(task.id, changes);
      if (scopedTaskIdRef.current !== requestTaskId) return null;
      if (!isTaskMutationApplied(outcome)) {
        setEditError(outcome.message);
        requestAnimationFrame(() => focusTarget.current?.focus({ preventScroll: true }));
      }
      return outcome;
    } catch (caught) {
      if (scopedTaskIdRef.current !== requestTaskId) return null;
      setEditError(taskMutationThrownMessage(caught, failureMessage));
      requestAnimationFrame(() => focusTarget.current?.focus({ preventScroll: true }));
      return taskMutationErrorOutcome<Task>("tasks.update", caught);
    } finally {
      if (scopedTaskIdRef.current === requestTaskId) {
        pendingRef.current = false;
        setEditPending(false);
      }
    }
  };

  const handleTitleBlur = async () => {
    const trimmed = title.trim();
    if (trimmed && trimmed !== task.title) {
      await updateDraft({ title: trimmed }, "The task title could not be saved.", titleRef);
    }
  };

  const handleDescriptionBlur = async () => {
    const newDesc = description || null;
    if (newDesc === task.description) {
      setEditingDescription(false);
      return;
    }
    const outcome = await updateDraft(
      { description: newDesc },
      "The task description could not be saved.",
      descriptionRef,
    );
    if (outcome && isTaskMutationApplied(outcome)) setEditingDescription(false);
  };

  const handleStartEdit = useCallback((child: Task) => {
    setEditingSubtaskId(child.id);
    setEditingSubtaskTitle(child.title);
  }, []);

  const handleSaveEdit = useCallback(async (): Promise<TaskMutationOutcome<Task>> => {
    const original = allTasks.find((candidate) => candidate.id === editingSubtaskId) ?? task;
    if (!editingSubtaskId) return durablyAcknowledgedTaskMutation("tasks.update", original);
    if (pendingRef.current) {
      return taskMutationErrorOutcome<Task>("tasks.update", new Error("An edit is already saving"));
    }
    const trimmed = editingSubtaskTitle.trim();
    if (!trimmed || trimmed === original.title) {
      setEditingSubtaskId(null);
      setEditingSubtaskTitle("");
      return durablyAcknowledgedTaskMutation("tasks.update", original);
    }

    const requestTaskId = task.id;
    pendingRef.current = true;
    setEditPending(true);
    setEditError(null);
    try {
      const outcome = await onUpdate(editingSubtaskId, { title: trimmed });
      if (scopedTaskIdRef.current !== requestTaskId) return outcome;
      if (isTaskMutationApplied(outcome)) {
        setEditingSubtaskId(null);
        setEditingSubtaskTitle("");
      } else setEditError(outcome.message);
      return outcome;
    } catch (caught) {
      if (scopedTaskIdRef.current === requestTaskId) {
        setEditError(taskMutationThrownMessage(caught, "The sub-task title could not be saved."));
      }
      return taskMutationErrorOutcome<Task>("tasks.update", caught);
    } finally {
      if (scopedTaskIdRef.current === requestTaskId) {
        pendingRef.current = false;
        setEditPending(false);
      }
    }
  }, [editingSubtaskId, editingSubtaskTitle, allTasks, onUpdate, task]);

  const handleCancelEdit = useCallback(() => {
    setEditingSubtaskId(null);
    setEditingSubtaskTitle("");
  }, []);

  // Breadcrumb label
  const projectName = task.projectId
    ? (projects.find((p) => p.id === task.projectId)?.name ?? "Project")
    : "Inbox";

  return (
    <div className="flex flex-col h-full">
      {/* Top bar: back button + breadcrumb */}
      <div className="flex items-center gap-2 pb-4 border-b border-border mb-4">
        <button
          onClick={onNavigateBack}
          className="p-1.5 rounded-md text-on-surface-muted hover:text-on-surface hover:bg-surface-tertiary transition-colors"
          title="Go back"
        >
          <ArrowLeft size={18} />
        </button>
        <span className="text-sm text-on-surface-muted flex items-center gap-1.5">
          <Inbox size={14} />
          {projectName}
        </span>
      </div>

      {/* Two-column layout */}
      <div className="flex flex-col md:flex-row flex-1 overflow-hidden gap-4 md:gap-6">
        {/* Left column — main content */}
        <div className="flex-1 overflow-auto space-y-4">
          <input
            ref={titleRef}
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => void handleTitleBlur()}
            disabled={editPending}
            aria-describedby={editError ? `task-page-error-${task.id}` : undefined}
            className="w-full text-2xl font-bold bg-transparent border-none focus:outline-none focus:ring-0 text-on-surface"
          />

          {/* Description with markdown preview / edit toggle */}
          <div className="relative group/desc">
            {editingDescription ? (
              <textarea
                ref={descriptionRef}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                onBlur={() => void handleDescriptionBlur()}
                disabled={editPending}
                aria-describedby={editError ? `task-page-error-${task.id}` : undefined}
                autoFocus
                placeholder="Add a description... (supports **markdown**)"
                className="w-full p-0 text-sm bg-transparent border-none text-on-surface placeholder-on-surface-muted/50 focus:outline-none focus:ring-0 min-h-[120px] resize-none"
              />
            ) : description ? (
              <div
                className="text-sm text-on-surface cursor-text min-h-[120px] prose-sm"
                onClick={() => setEditingDescription(true)}
              >
                <MarkdownMessage content={description} />
              </div>
            ) : (
              <button
                onClick={() => setEditingDescription(true)}
                className="w-full text-left text-sm text-on-surface-muted/50 min-h-[120px]"
              >
                Add a description...
              </button>
            )}
            {!editingDescription && description && (
              <button
                onClick={() => setEditingDescription(true)}
                className="absolute top-0 right-0 p-1 rounded-md text-on-surface-muted hover:text-on-surface hover:bg-surface-tertiary opacity-0 group-hover/desc:opacity-100 transition-opacity"
                title="Edit description"
              >
                <Pencil size={14} />
              </button>
            )}
          </div>

          <TaskMutationFeedback message={editError} id={`task-page-error-${task.id}`} />

          <SubtaskSection
            task={task}
            allTasks={allTasks}
            editingSubtaskId={editingSubtaskId}
            editingSubtaskTitle={editingSubtaskTitle}
            focusedSubtaskIdx={focusedSubtaskIdx}
            onEditTitleChange={setEditingSubtaskTitle}
            onStartEdit={handleStartEdit}
            onSaveEdit={handleSaveEdit}
            onCancelEdit={handleCancelEdit}
            editPending={editPending}
            onToggle={onToggleSubtask}
            onSelect={onSelect}
            onAddSubtask={onAddSubtask}
            onReorder={onReorder}
            onFocusedIdxChange={setFocusedSubtaskIdx}
          />
        </div>

        {/* Right column — metadata sidebar */}
        <TaskMetadataSidebar
          key={task.id}
          task={task}
          onUpdate={onUpdate}
          onDelete={onDelete}
          availableTags={availableTags}
          tagLoadState={tagLoadState}
          onRetryTags={onRetryTags}
        />
      </div>
    </div>
  );
}
