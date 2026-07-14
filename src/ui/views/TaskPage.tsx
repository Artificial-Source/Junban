import { useState, useEffect, useCallback, useRef } from "react";
import { ArrowLeft, Inbox, Pencil } from "lucide-react";
import type { Task, UpdateTaskInput } from "../../core/types.js";
import type { DataLoadState } from "../context/AppStateContext.js";
import type { RegisterNavigationBlocker } from "../hooks/useRouting.js";
import { useBeforeUnloadGuard } from "../hooks/useBeforeUnloadGuard.js";
import * as taskApi from "../api/tasks.js";
import { TaskMetadataSidebar } from "../components/TaskMetadataSidebar.js";
import { SubtaskSection } from "../components/SubtaskSection.js";
import {
  TaskRelations,
  type TaskRelationsLoadState,
} from "../components/task-detail/TaskRelations.js";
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

type EditorKind = "title" | "description" | "subtask";

interface TaskPageProps {
  task: Task;
  allTasks: Task[];
  projects: { id: string; name: string }[];
  onUpdate: (id: string, input: UpdateTaskInput) => Promise<TaskMutationOutcome<Task>>;
  onDelete: (id: string) => Promise<TaskMutationOutcome<void>>;
  onDeleted?: () => void;
  onNavigateBack: () => void;
  onSelect: (id: string) => void;
  onAddSubtask?: (parentId: string, title: string) => Promise<TaskMutationOutcome<Task>>;
  onToggleSubtask?: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onReorder?: (orderedIds: string[]) => Promise<TaskMutationOutcome<void>>;
  availableTags?: string[];
  tagLoadState?: DataLoadState;
  onRetryTags?: () => void;
  registerNavigationBlocker?: RegisterNavigationBlocker;
}

export function TaskPage({
  task,
  allTasks,
  projects,
  onUpdate,
  onDelete,
  onDeleted,
  onNavigateBack,
  onSelect,
  onAddSubtask,
  onToggleSubtask,
  onReorder,
  availableTags = [],
  tagLoadState,
  onRetryTags,
  registerNavigationBlocker,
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
  const [editErrorKind, setEditErrorKind] = useState<EditorKind | null>(null);
  const editorPendingRef = useRef(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  const scopedTaskIdRef = useRef(task.id);
  const committedTitleRef = useRef(task.title);
  const committedDescriptionRef = useRef(task.description ?? "");

  // Every mutation started from this route is route-owned. Navigation is
  // blocked until the last one settles so a late failure cannot be unmounted.
  const [ownedMutationPending, setOwnedMutationPending] = useState(false);
  const ownedMutationCountRef = useRef(0);
  const relationMutationPendingRef = useRef(false);
  const [relationMutationPending, setRelationMutationPending] = useState(false);
  const workflowGenerationRef = useRef(0);
  const [navigationFeedback, setNavigationFeedback] = useState<string | null>(null);
  const navigationFeedbackRef = useRef<HTMLParagraphElement>(null);
  const navigationFeedbackVisibleRef = useRef(false);
  const navigationReturnFocusRef = useRef<HTMLElement | null>(null);
  const backButtonRef = useRef<HTMLButtonElement>(null);

  const clearNavigationFeedback = useCallback(() => {
    const activeElement = document.activeElement;
    const focusNeedsRestore =
      navigationFeedbackVisibleRef.current &&
      (activeElement === document.body ||
        (activeElement instanceof Node && navigationFeedbackRef.current?.contains(activeElement)));
    navigationFeedbackVisibleRef.current = false;
    setNavigationFeedback(null);

    if (!focusNeedsRestore) {
      navigationReturnFocusRef.current = null;
      return;
    }

    requestAnimationFrame(() => {
      const priorTarget = navigationReturnFocusRef.current;
      const target = priorTarget?.isConnected ? priorTarget : backButtonRef.current;
      target?.focus({ preventScroll: true });
      navigationReturnFocusRef.current = null;
    });
  }, []);

  const trackMutation = useCallback(
    async <T,>(action: () => Promise<T>): Promise<T> => {
      const generation = workflowGenerationRef.current;
      ownedMutationCountRef.current += 1;
      setOwnedMutationPending(true);
      try {
        return await action();
      } finally {
        if (workflowGenerationRef.current === generation) {
          ownedMutationCountRef.current = Math.max(0, ownedMutationCountRef.current - 1);
          if (ownedMutationCountRef.current === 0) {
            setOwnedMutationPending(false);
            if (!relationMutationPendingRef.current) clearNavigationFeedback();
          }
        }
      }
    },
    [clearNavigationFeedback],
  );

  const trackedUpdate = useCallback(
    (id: string, input: UpdateTaskInput) => trackMutation(() => onUpdate(id, input)),
    [onUpdate, trackMutation],
  );
  const trackedDelete = useCallback(
    async (id: string) => {
      const outcome = await trackMutation(() => onDelete(id));
      if (isTaskMutationApplied(outcome)) onDeleted?.();
      return outcome;
    },
    [onDelete, onDeleted, trackMutation],
  );
  const trackedAddSubtask = useCallback(
    (parentId: string, childTitle: string) =>
      trackMutation(() => onAddSubtask!(parentId, childTitle)),
    [onAddSubtask, trackMutation],
  );
  const trackedToggleSubtask = useCallback(
    (id: string) => trackMutation(() => onToggleSubtask!(id)),
    [onToggleSubtask, trackMutation],
  );
  const trackedReorder = useCallback(
    (orderedIds: string[]) => trackMutation(() => onReorder!(orderedIds)),
    [onReorder, trackMutation],
  );

  // Relations are scoped to the route task and retain last-known data on a
  // failed refresh. Relation mutations report pending state into the guard.
  const [relBlocks, setRelBlocks] = useState<Task[]>([]);
  const [relBlockedBy, setRelBlockedBy] = useState<Task[]>([]);
  const [relationLoadState, setRelationLoadState] = useState<TaskRelationsLoadState>({
    status: "loading",
    scopeId: task.id,
    hasData: false,
    error: null,
  });
  const relationRequestRef = useRef(0);
  const [relSearch, setRelSearch] = useState("");
  const [relSearchOpen, setRelSearchOpen] = useState(false);

  // A route task identity owns the workflow. Same-task metadata refreshes keep
  // dirty editors and local failures, while clean committed fields still sync.
  useEffect(() => {
    const nextDescription = task.description ?? "";
    if (scopedTaskIdRef.current !== task.id) {
      scopedTaskIdRef.current = task.id;
      committedTitleRef.current = task.title;
      committedDescriptionRef.current = nextDescription;
      workflowGenerationRef.current += 1;
      ownedMutationCountRef.current = 0;
      relationMutationPendingRef.current = false;
      editorPendingRef.current = false;
      setTitle(task.title);
      setDescription(nextDescription);
      setEditingDescription(false);
      setEditingSubtaskId(null);
      setEditingSubtaskTitle("");
      setFocusedSubtaskIdx(-1);
      setEditPending(false);
      setEditError(null);
      setEditErrorKind(null);
      setOwnedMutationPending(false);
      setRelationMutationPending(false);
      navigationFeedbackVisibleRef.current = false;
      navigationReturnFocusRef.current = null;
      setNavigationFeedback(null);
      setRelBlocks([]);
      setRelBlockedBy([]);
      setRelationLoadState({
        status: "loading",
        scopeId: task.id,
        hasData: false,
        error: null,
      });
      setRelSearch("");
      setRelSearchOpen(false);
      return;
    }

    if (!editorPendingRef.current) {
      const previousTitle = committedTitleRef.current;
      const previousDescription = committedDescriptionRef.current;
      committedTitleRef.current = task.title;
      committedDescriptionRef.current = nextDescription;
      setTitle((current) => (current === previousTitle ? task.title : current));
      setDescription((current) => (current === previousDescription ? nextDescription : current));
    }
  }, [task.id, task.title, task.description, editPending]);

  const loadRelations = useCallback(async (taskId: string) => {
    const request = ++relationRequestRef.current;
    setRelationLoadState((current) => {
      const sameScope = current.scopeId === taskId;
      return {
        status: "loading",
        scopeId: taskId,
        hasData: sameScope && current.hasData,
        error: null,
      };
    });
    try {
      const relations = await taskApi.getTaskRelations(taskId);
      if (relationRequestRef.current !== request || scopedTaskIdRef.current !== taskId) return;
      setRelBlocks(relations.blocks);
      setRelBlockedBy(relations.blockedBy);
      setRelationLoadState({ status: "ready", scopeId: taskId, hasData: true, error: null });
    } catch (caught) {
      if (relationRequestRef.current !== request || scopedTaskIdRef.current !== taskId) return;
      setRelationLoadState((current) => ({
        status: "error",
        scopeId: taskId,
        hasData: current.scopeId === taskId && current.hasData,
        error: taskMutationThrownMessage(caught, "Relations could not be loaded."),
      }));
    }
  }, []);

  useEffect(() => {
    void loadRelations(task.id);
  }, [loadRelations, task.id]);

  const handleRelationPendingChange = useCallback(
    (pending: boolean) => {
      relationMutationPendingRef.current = pending;
      setRelationMutationPending(pending);
      if (!pending && ownedMutationCountRef.current === 0) clearNavigationFeedback();
    },
    [clearNavigationFeedback],
  );

  const navigationIsBlocked = useCallback(() => {
    if (ownedMutationCountRef.current === 0 && !relationMutationPendingRef.current) return false;
    if (!navigationFeedbackVisibleRef.current) {
      const activeElement = document.activeElement;
      navigationReturnFocusRef.current =
        activeElement instanceof HTMLElement && activeElement !== document.body
          ? activeElement
          : backButtonRef.current;
      navigationFeedbackVisibleRef.current = true;
    }
    setNavigationFeedback("Save in progress. Wait for it to finish before leaving this task.");
    requestAnimationFrame(() => navigationFeedbackRef.current?.focus({ preventScroll: true }));
    return true;
  }, []);

  useEffect(() => {
    if (!registerNavigationBlocker) return;
    return registerNavigationBlocker(navigationIsBlocked);
  }, [navigationIsBlocked, registerNavigationBlocker]);

  const guardNavigation = useCallback(
    (action: () => void) => {
      if (!navigationIsBlocked()) action();
    },
    [navigationIsBlocked],
  );

  const updateDraft = async (
    changes: UpdateTaskInput,
    failureMessage: string,
    focusTarget: React.RefObject<HTMLElement | null>,
    kind: EditorKind,
  ) => {
    if (editorPendingRef.current) return null;
    const requestTaskId = task.id;
    editorPendingRef.current = true;
    setEditPending(true);
    setEditError(null);
    setEditErrorKind(null);
    try {
      const outcome = await trackedUpdate(task.id, changes);
      if (scopedTaskIdRef.current !== requestTaskId) return null;
      if (!isTaskMutationApplied(outcome)) {
        setEditError(outcome.message);
        setEditErrorKind(kind);
        requestAnimationFrame(() => focusTarget.current?.focus({ preventScroll: true }));
      }
      return outcome;
    } catch (caught) {
      if (scopedTaskIdRef.current !== requestTaskId) return null;
      setEditError(taskMutationThrownMessage(caught, failureMessage));
      setEditErrorKind(kind);
      requestAnimationFrame(() => focusTarget.current?.focus({ preventScroll: true }));
      return taskMutationErrorOutcome<Task>("tasks.update", caught);
    } finally {
      if (scopedTaskIdRef.current === requestTaskId) {
        editorPendingRef.current = false;
        setEditPending(false);
      }
    }
  };

  const handleTitleBlur = async () => {
    const trimmed = title.trim();
    if (trimmed && trimmed !== task.title) {
      await updateDraft(
        { title: trimmed },
        "The task title could not be saved.",
        titleRef,
        "title",
      );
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
      "description",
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
    if (editorPendingRef.current) {
      return taskMutationErrorOutcome<Task>("tasks.update", new Error("An edit is already saving"));
    }
    const trimmed = editingSubtaskTitle.trim();
    if (!trimmed || trimmed === original.title) {
      setEditingSubtaskId(null);
      setEditingSubtaskTitle("");
      return durablyAcknowledgedTaskMutation("tasks.update", original);
    }

    const requestTaskId = task.id;
    editorPendingRef.current = true;
    setEditPending(true);
    setEditError(null);
    setEditErrorKind(null);
    try {
      const outcome = await trackedUpdate(editingSubtaskId, { title: trimmed });
      if (scopedTaskIdRef.current !== requestTaskId) return outcome;
      if (isTaskMutationApplied(outcome)) {
        setEditingSubtaskId(null);
        setEditingSubtaskTitle("");
      } else {
        setEditError(outcome.message);
        setEditErrorKind("subtask");
      }
      return outcome;
    } catch (caught) {
      if (scopedTaskIdRef.current === requestTaskId) {
        setEditError(taskMutationThrownMessage(caught, "The sub-task title could not be saved."));
        setEditErrorKind("subtask");
      }
      return taskMutationErrorOutcome<Task>("tasks.update", caught);
    } finally {
      if (scopedTaskIdRef.current === requestTaskId) {
        editorPendingRef.current = false;
        setEditPending(false);
      }
    }
  }, [editingSubtaskId, editingSubtaskTitle, allTasks, trackedUpdate, task]);

  const handleCancelEdit = useCallback(() => {
    if (editorPendingRef.current) return;
    setEditingSubtaskId(null);
    setEditingSubtaskTitle("");
    setEditError(null);
    setEditErrorKind(null);
  }, []);

  const retryFailedEdit = () => {
    if (editErrorKind === "title") void handleTitleBlur();
    else if (editErrorKind === "description") void handleDescriptionBlur();
    else if (editErrorKind === "subtask") void handleSaveEdit();
  };

  const cancelFailedEdit = () => {
    if (editorPendingRef.current) return;
    if (editErrorKind === "title") {
      setTitle(committedTitleRef.current);
      requestAnimationFrame(() => titleRef.current?.focus({ preventScroll: true }));
    } else if (editErrorKind === "description") {
      setDescription(committedDescriptionRef.current);
      setEditingDescription(false);
    } else if (editErrorKind === "subtask") {
      setEditingSubtaskId(null);
      setEditingSubtaskTitle("");
    }
    setEditError(null);
    setEditErrorKind(null);
  };

  const mutationPending = ownedMutationPending || relationMutationPending;
  useBeforeUnloadGuard(mutationPending);

  // Breadcrumb label
  const projectName = task.projectId
    ? (projects.find((p) => p.id === task.projectId)?.name ?? "Project")
    : "Inbox";

  return (
    <div className="flex h-full flex-col" aria-busy={mutationPending || undefined}>
      <div className="sr-only" role="status" aria-live="polite">
        {mutationPending ? "Saving task changes…" : ""}
      </div>
      {navigationFeedback && (
        <p
          ref={navigationFeedbackRef}
          tabIndex={-1}
          role="alert"
          className="mb-3 rounded-md border border-warning/40 bg-warning/10 p-2 text-sm text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-action"
        >
          {navigationFeedback}
        </p>
      )}

      {/* Top bar: back button + breadcrumb */}
      <div className="mb-4 flex items-center gap-2 border-b border-border pb-4">
        <button
          ref={backButtonRef}
          type="button"
          onClick={() => guardNavigation(onNavigateBack)}
          className="rounded-md p-1.5 text-on-surface-muted transition-colors hover:bg-surface-tertiary hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-action"
          title="Go back"
          aria-label="Go back"
        >
          <ArrowLeft size={18} />
        </button>
        <span className="flex items-center gap-1.5 text-sm text-on-surface-muted">
          <Inbox size={14} aria-hidden="true" />
          {projectName}
        </span>
      </div>

      {/* Two-column layout */}
      <div className="flex flex-1 flex-col gap-4 overflow-hidden md:flex-row md:gap-6">
        {/* Left column — main content */}
        <div className="flex-1 space-y-4 overflow-auto">
          <input
            ref={titleRef}
            type="text"
            aria-label="Task title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !editorPendingRef.current) {
                setTitle(committedTitleRef.current);
                setEditError(null);
                setEditErrorKind(null);
              }
            }}
            onBlur={() => void handleTitleBlur()}
            disabled={editPending}
            aria-describedby={editError ? `task-page-error-${task.id}` : undefined}
            className="w-full rounded border-none bg-transparent text-2xl font-bold text-on-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-action"
          />

          {/* Description with markdown preview / edit toggle */}
          <div className="group/desc relative">
            {editingDescription ? (
              <textarea
                ref={descriptionRef}
                aria-label="Task description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && !editorPendingRef.current) {
                    setDescription(committedDescriptionRef.current);
                    setEditingDescription(false);
                    setEditError(null);
                    setEditErrorKind(null);
                  }
                }}
                onBlur={() => void handleDescriptionBlur()}
                disabled={editPending}
                aria-describedby={editError ? `task-page-error-${task.id}` : undefined}
                autoFocus
                placeholder="Add a description... (supports **markdown**)"
                className="min-h-[120px] w-full resize-none rounded border-none bg-transparent p-0 text-sm text-on-surface placeholder-on-surface-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-action"
              />
            ) : description ? (
              <button
                type="button"
                aria-label="Edit task description"
                className="min-h-[120px] w-full rounded text-left text-sm text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-action"
                onClick={() => setEditingDescription(true)}
              >
                <MarkdownMessage content={description} />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setEditingDescription(true)}
                className="min-h-[120px] w-full rounded text-left text-sm text-on-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-action"
              >
                Add a description...
              </button>
            )}
            {!editingDescription && description && (
              <button
                type="button"
                onClick={() => setEditingDescription(true)}
                className="absolute top-0 right-0 rounded-md p-1 text-on-surface-muted opacity-0 transition-opacity hover:bg-surface-tertiary hover:text-on-surface group-hover/desc:opacity-100 group-focus-within/desc:opacity-100 focus:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-action"
                title="Edit description"
                aria-label="Edit description"
              >
                <Pencil size={14} />
              </button>
            )}
          </div>

          <TaskMutationFeedback message={editError} id={`task-page-error-${task.id}`} />
          {editError && editErrorKind && (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={retryFailedEdit}
                disabled={editPending}
                className="rounded border border-accent-action px-2 py-1 text-xs font-medium text-on-surface-secondary hover:bg-surface-tertiary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-action"
              >
                Retry save
              </button>
              <button
                type="button"
                onClick={cancelFailedEdit}
                disabled={editPending}
                className="rounded px-2 py-1 text-xs font-medium text-on-surface-secondary hover:bg-surface-tertiary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-action"
              >
                Cancel edit
              </button>
            </div>
          )}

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
            onToggle={onToggleSubtask ? trackedToggleSubtask : undefined}
            onSelect={(id) => guardNavigation(() => onSelect(id))}
            onAddSubtask={onAddSubtask ? trackedAddSubtask : undefined}
            onReorder={onReorder ? trackedReorder : undefined}
            onFocusedIdxChange={setFocusedSubtaskIdx}
          />

          <TaskRelations
            task={task}
            allTasks={allTasks}
            relBlocks={relBlocks}
            setRelBlocks={setRelBlocks}
            relBlockedBy={relBlockedBy}
            setRelBlockedBy={setRelBlockedBy}
            loadState={relationLoadState}
            onRetryLoad={() => void loadRelations(task.id)}
            relSearch={relSearch}
            setRelSearch={setRelSearch}
            relSearchOpen={relSearchOpen}
            setRelSearchOpen={setRelSearchOpen}
            onSelect={(id) => guardNavigation(() => onSelect(id))}
            onMutationPendingChange={handleRelationPendingChange}
          />
        </div>

        {/* Right column — metadata sidebar */}
        <TaskMetadataSidebar
          key={task.id}
          task={task}
          onUpdate={trackedUpdate}
          onDelete={trackedDelete}
          availableTags={availableTags}
          tagLoadState={tagLoadState}
          onRetryTags={onRetryTags}
        />
      </div>
    </div>
  );
}
