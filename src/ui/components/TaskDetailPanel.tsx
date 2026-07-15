import { useCallback, useEffect, useRef, useState } from "react";
import type { Task, UpdateTaskInput, TaskComment, TaskActivity } from "../../core/types.js";
import type { DataLoadState, ScopedDataLoadState } from "../context/AppStateContext.js";
import type { RegisterNavigationBlocker } from "../hooks/useRouting.js";
import { useBeforeUnloadGuard } from "../hooks/useBeforeUnloadGuard.js";
import * as taskApi from "../api/tasks.js";
import { SubtaskSection } from "./SubtaskSection.js";
import { TaskMetadataSidebar } from "./TaskMetadataSidebar.js";
import { useGeneralSettings } from "../context/SettingsContext.js";
import { TaskRelations, type TaskRelationsLoadState } from "./task-detail/TaskRelations.js";
import { TaskCommentsActivity } from "./task-detail/TaskCommentsActivity.js";
import { TaskDetailHeader } from "./task-detail/TaskDetailHeader.js";
import { TaskDetailDescription } from "./task-detail/TaskDetailDescription.js";
import { useFocusTrap } from "../hooks/useFocusTrap.js";
import {
  durablyAcknowledgedTaskMutation,
  isTaskMutationApplied,
  taskMutationErrorOutcome,
  type TaskMutationOutcome,
} from "../task-mutations.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "./TaskMutationFeedback.js";

interface TaskDetailPanelProps {
  task: Task;
  allTasks?: Task[];
  onUpdate: (id: string, input: UpdateTaskInput) => Promise<TaskMutationOutcome<Task>>;
  onDelete: (id: string) => Promise<TaskMutationOutcome<void>>;
  onClose: () => void;
  onIndent?: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onOutdent?: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onSelect?: (id: string) => void;
  onAddSubtask?: (parentId: string, title: string) => Promise<TaskMutationOutcome<Task>>;
  onToggleSubtask?: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onReorder?: (orderedIds: string[]) => Promise<TaskMutationOutcome<void>>;
  onNavigatePrev?: () => void;
  onNavigateNext?: () => void;
  onOpenFullPage?: (id: string) => void;
  hasPrev?: boolean;
  hasNext?: boolean;
  projectName?: string;
  availableTags?: string[];
  tagLoadState?: DataLoadState;
  onRetryTags?: () => void;
  comments?: TaskComment[];
  activity?: TaskActivity[];
  commentsActivityLoadState?: ScopedDataLoadState;
  onRetryCommentsActivity?: () => void;
  onAddComment?: (taskId: string, content: string) => Promise<void>;
  onUpdateComment?: (commentId: string, content: string) => Promise<void>;
  onDeleteComment?: (commentId: string) => Promise<void>;
  registerNavigationBlocker?: RegisterNavigationBlocker;
}

export function TaskDetailPanel({
  task,
  allTasks = [],
  onUpdate,
  onDelete,
  onClose,
  onIndent,
  onOutdent,
  onSelect,
  onAddSubtask,
  onToggleSubtask,
  onReorder,
  onNavigatePrev,
  onNavigateNext,
  onOpenFullPage,
  hasPrev = false,
  hasNext = false,
  projectName = "Inbox",
  availableTags = [],
  tagLoadState,
  onRetryTags,
  comments,
  activity,
  commentsActivityLoadState,
  onRetryCommentsActivity,
  onAddComment,
  onUpdateComment,
  onDeleteComment,
  registerNavigationBlocker,
}: TaskDetailPanelProps) {
  const { settings } = useGeneralSettings();
  const [title, setTitle] = useState(task.title);
  const [taskEditPending, setTaskEditPending] = useState(false);
  const [taskEditError, setTaskEditError] = useState<string | null>(null);
  const taskEditPendingRef = useRef(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, true);

  // The modal owns every mutation started within it so dismissal cannot discard
  // a later failure. A generation fences results from a deliberately changed task.
  const [trackedMutationPending, setTrackedMutationPending] = useState(false);
  const pendingMutationCountRef = useRef(0);
  const relationMutationPendingRef = useRef(false);
  const [relationMutationPending, setRelationMutationPending] = useState(false);
  const workflowGenerationRef = useRef(0);
  const scopedTaskIdRef = useRef(task.id);
  const committedTitleRef = useRef(task.title);
  const [dismissFeedback, setDismissFeedback] = useState<string | null>(null);

  const trackMutation = useCallback(async <T,>(action: () => Promise<T>): Promise<T> => {
    const generation = workflowGenerationRef.current;
    pendingMutationCountRef.current += 1;
    setTrackedMutationPending(true);
    try {
      return await action();
    } finally {
      if (workflowGenerationRef.current === generation) {
        pendingMutationCountRef.current = Math.max(0, pendingMutationCountRef.current - 1);
        if (pendingMutationCountRef.current === 0) {
          setTrackedMutationPending(false);
          if (!relationMutationPendingRef.current) setDismissFeedback(null);
        }
      }
    }
  }, []);

  const trackedUpdate = useCallback(
    (id: string, input: UpdateTaskInput) => trackMutation(() => onUpdate(id, input)),
    [onUpdate, trackMutation],
  );
  const trackedDelete = useCallback(
    (id: string) => trackMutation(() => onDelete(id)),
    [onDelete, trackMutation],
  );
  const trackedIndent = useCallback(
    (id: string) => trackMutation(() => onIndent!(id)),
    [onIndent, trackMutation],
  );
  const trackedOutdent = useCallback(
    (id: string) => trackMutation(() => onOutdent!(id)),
    [onOutdent, trackMutation],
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

  // Comments & activity tab state
  const [activeTab, setActiveTab] = useState<"comments" | "activity">("comments");
  const [newComment, setNewComment] = useState("");
  const newCommentRef = useRef("");
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingCommentContent, setEditingCommentContent] = useState("");
  const [commentError, setCommentError] = useState<string | null>(null);

  // Subtask inline edit state
  const [editingSubtaskId, setEditingSubtaskId] = useState<string | null>(null);
  const [editingSubtaskTitle, setEditingSubtaskTitle] = useState("");
  const [focusedSubtaskIdx, setFocusedSubtaskIdx] = useState(-1);

  // Relations are explicitly scoped. Old-task arrays may exist in state for one
  // render, but loadState prevents them from being exposed under the new task.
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

  // Reset workflow state only for a new task identity. A same-task metadata or
  // refresh render leaves drafts and local errors intact, and only syncs a clean,
  // idle title field to its latest committed value.
  useEffect(() => {
    if (scopedTaskIdRef.current !== task.id) {
      scopedTaskIdRef.current = task.id;
      committedTitleRef.current = task.title;
      workflowGenerationRef.current += 1;
      pendingMutationCountRef.current = 0;
      relationMutationPendingRef.current = false;
      taskEditPendingRef.current = false;
      setTrackedMutationPending(false);
      setRelationMutationPending(false);
      setDismissFeedback(null);
      setTitle(task.title);
      setTaskEditPending(false);
      setTaskEditError(null);
      setActiveTab("comments");
      newCommentRef.current = "";
      setNewComment("");
      setEditingCommentId(null);
      setEditingCommentContent("");
      setCommentError(null);
      setEditingSubtaskId(null);
      setEditingSubtaskTitle("");
      setFocusedSubtaskIdx(-1);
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

    if (!taskEditPendingRef.current) {
      const previousCommitted = committedTitleRef.current;
      committedTitleRef.current = task.title;
      setTitle((current) => (current === previousCommitted ? task.title : current));
    }
  }, [task.id, task.title, taskEditPending]);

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

  const handleRelationPendingChange = useCallback((pending: boolean) => {
    relationMutationPendingRef.current = pending;
    setRelationMutationPending(pending);
    if (!pending && pendingMutationCountRef.current === 0) setDismissFeedback(null);
  }, []);

  const mutationPending = trackedMutationPending || relationMutationPending;
  useBeforeUnloadGuard(mutationPending);

  const routeNavigationIsBlocked = useCallback(() => {
    if (pendingMutationCountRef.current === 0 && !relationMutationPendingRef.current) return false;
    setDismissFeedback("Save in progress. Wait for it to finish before leaving this task.");
    return true;
  }, []);

  useEffect(() => {
    if (!registerNavigationBlocker) return;
    return registerNavigationBlocker(routeNavigationIsBlocked);
  }, [registerNavigationBlocker, routeNavigationIsBlocked]);

  const requestClose = useCallback(() => {
    if (pendingMutationCountRef.current > 0 || relationMutationPendingRef.current) {
      setDismissFeedback("Save in progress. Wait for it to finish before closing task details.");
      return;
    }
    onClose();
  }, [onClose]);

  const guardTaskNavigation = useCallback((action?: () => void) => {
    if (!action) return;
    if (pendingMutationCountRef.current > 0 || relationMutationPendingRef.current) {
      setDismissFeedback("Save in progress. Wait for it to finish before leaving this task.");
      return;
    }
    action();
  }, []);

  // The detail modal owns dismissal and list-style task switching. App-level
  // keyboard navigation is disabled while it is open; nested traps keep their
  // own keys, and text editors keep ordinary j/k input.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (dialogRef.current?.querySelector('[data-focus-trap-active="true"]')) return;

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        requestClose();
        return;
      }

      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.matches("input, textarea, select") || target.isContentEditable)
      ) {
        return;
      }

      if (event.key === "j" && onNavigateNext) {
        event.preventDefault();
        event.stopImmediatePropagation();
        guardTaskNavigation(onNavigateNext);
      } else if (event.key === "k" && onNavigatePrev) {
        event.preventDefault();
        event.stopImmediatePropagation();
        guardTaskNavigation(onNavigatePrev);
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [guardTaskNavigation, onNavigateNext, onNavigatePrev, requestClose]);

  const handleTitleBlur = async () => {
    const trimmed = title.trim();
    if (!trimmed || trimmed === task.title || taskEditPendingRef.current) return;
    const requestTaskId = task.id;
    taskEditPendingRef.current = true;
    setTaskEditPending(true);
    setTaskEditError(null);
    try {
      const outcome = await trackedUpdate(task.id, { title: trimmed });
      if (scopedTaskIdRef.current !== requestTaskId) return;
      if (!isTaskMutationApplied(outcome)) {
        setTaskEditError(outcome.message);
        requestAnimationFrame(() => titleRef.current?.focus({ preventScroll: true }));
      }
    } catch (caught) {
      if (scopedTaskIdRef.current !== requestTaskId) return;
      setTaskEditError(taskMutationThrownMessage(caught, "The task title could not be saved."));
      requestAnimationFrame(() => titleRef.current?.focus({ preventScroll: true }));
    } finally {
      if (scopedTaskIdRef.current === requestTaskId) {
        taskEditPendingRef.current = false;
        setTaskEditPending(false);
      }
    }
  };

  const handleDescriptionChange = useCallback(
    async (description: string | null) => trackedUpdate(task.id, { description }),
    [task.id, trackedUpdate],
  );

  const handleStartEdit = useCallback((child: Task) => {
    setEditingSubtaskId(child.id);
    setEditingSubtaskTitle(child.title);
  }, []);

  const handleSaveEdit = useCallback(async (): Promise<TaskMutationOutcome<Task>> => {
    const original = allTasks.find((candidate) => candidate.id === editingSubtaskId) ?? task;
    if (!editingSubtaskId) return durablyAcknowledgedTaskMutation("tasks.update", original);
    if (taskEditPendingRef.current) {
      return taskMutationErrorOutcome<Task>("tasks.update", new Error("An edit is already saving"));
    }
    const trimmed = editingSubtaskTitle.trim();
    if (!trimmed || trimmed === original.title) {
      setEditingSubtaskId(null);
      setEditingSubtaskTitle("");
      return durablyAcknowledgedTaskMutation("tasks.update", original);
    }

    const requestTaskId = task.id;
    taskEditPendingRef.current = true;
    setTaskEditPending(true);
    setTaskEditError(null);
    try {
      const outcome = await trackedUpdate(editingSubtaskId, { title: trimmed });
      if (scopedTaskIdRef.current !== requestTaskId) return outcome;
      if (isTaskMutationApplied(outcome)) {
        setEditingSubtaskId(null);
        setEditingSubtaskTitle("");
      } else {
        setTaskEditError(outcome.message);
      }
      return outcome;
    } catch (caught) {
      if (scopedTaskIdRef.current === requestTaskId) {
        setTaskEditError(
          taskMutationThrownMessage(caught, "The sub-task title could not be saved."),
        );
      }
      return taskMutationErrorOutcome<Task>("tasks.update", caught);
    } finally {
      if (scopedTaskIdRef.current === requestTaskId) {
        taskEditPendingRef.current = false;
        setTaskEditPending(false);
      }
    }
  }, [editingSubtaskId, editingSubtaskTitle, allTasks, trackedUpdate, task]);

  const handleCancelEdit = useCallback(() => {
    if (taskEditPendingRef.current) return;
    setEditingSubtaskId(null);
    setEditingSubtaskTitle("");
  }, []);

  const handleNewCommentChange = useCallback((value: string) => {
    newCommentRef.current = value;
    setNewComment(value);
  }, []);

  const handleSubmitComment = useCallback(() => {
    const submittedDraft = newCommentRef.current;
    const trimmed = submittedDraft.trim();
    if (!trimmed || !onAddComment) return;
    const requestTaskId = task.id;

    // Clearing the captured draft closes the same-render duplicate-submit window.
    // A rejected save restores it only if no newer draft has replaced it.
    newCommentRef.current = "";
    setNewComment("");
    setCommentError(null);

    const handleFailure = (error: unknown) => {
      if (scopedTaskIdRef.current !== requestTaskId) return;
      setCommentError(error instanceof Error ? error.message : "The comment could not be saved.");
      if (newCommentRef.current === "") {
        newCommentRef.current = submittedDraft;
        setNewComment(submittedDraft);
      }
    };

    try {
      void trackMutation(() => onAddComment(task.id, trimmed)).catch(handleFailure);
    } catch (error: unknown) {
      handleFailure(error);
    }
  }, [onAddComment, task.id, trackMutation]);

  const handleSaveCommentEdit = useCallback(
    (commentId: string) => {
      const trimmed = editingCommentContent.trim();
      if (!trimmed || !onUpdateComment) return;
      const requestTaskId = task.id;
      setCommentError(null);
      void trackMutation(() => onUpdateComment(commentId, trimmed))
        .then(() => {
          if (scopedTaskIdRef.current !== requestTaskId) return;
          setEditingCommentId(null);
          setEditingCommentContent("");
        })
        .catch((error: unknown) => {
          if (scopedTaskIdRef.current !== requestTaskId) return;
          setCommentError(
            error instanceof Error ? error.message : "The comment edit could not be saved.",
          );
        });
    },
    [editingCommentContent, onUpdateComment, task.id, trackMutation],
  );

  const handleDeleteComment = useCallback(
    (commentId: string) => {
      if (!onDeleteComment) return;
      const requestTaskId = task.id;
      setCommentError(null);
      void trackMutation(() => onDeleteComment(commentId)).catch((error: unknown) => {
        if (scopedTaskIdRef.current !== requestTaskId) return;
        setCommentError(
          error instanceof Error ? error.message : "The comment could not be deleted.",
        );
      });
    },
    [onDeleteComment, task.id, trackMutation],
  );

  const showCommentsActivity =
    settings.feature_comments !== "false" && (comments !== undefined || activity !== undefined);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-label="Task details"
      aria-busy={mutationPending || undefined}
      aria-describedby={dismissFeedback ? `task-detail-dismiss-feedback-${task.id}` : undefined}
      onClick={requestClose}
    >
      <div
        ref={dialogRef}
        data-testid="task-detail-surface"
        className="fixed inset-0 flex h-[100dvh] max-h-[100dvh] w-full min-w-0 flex-col overflow-hidden border border-border bg-surface shadow-xl animate-slide-up-fade md:relative md:inset-auto md:mx-4 md:h-[85dvh] md:max-h-[85dvh] md:max-w-4xl md:rounded-lg md:animate-scale-fade-in"
        onClick={(event) => event.stopPropagation()}
      >
        <TaskDetailHeader
          task={task}
          allTasks={allTasks}
          projectName={projectName}
          onClose={requestClose}
          onDelete={trackedDelete}
          onSelect={onSelect ? (id) => guardTaskNavigation(() => onSelect(id)) : undefined}
          onIndent={onIndent ? trackedIndent : undefined}
          onOutdent={onOutdent ? trackedOutdent : undefined}
          onNavigatePrev={() => guardTaskNavigation(onNavigatePrev)}
          onNavigateNext={() => guardTaskNavigation(onNavigateNext)}
          onOpenFullPage={
            onOpenFullPage ? (id) => guardTaskNavigation(() => onOpenFullPage(id)) : undefined
          }
          hasPrev={hasPrev}
          hasNext={hasNext}
        />

        <TaskMutationFeedback
          id={`task-detail-dismiss-feedback-${task.id}`}
          message={dismissFeedback}
          className="mx-3 mt-2 rounded-md border border-warning/40 bg-warning/10 p-2 text-xs text-on-surface md:mx-6"
        />

        <div
          data-testid="task-detail-scroll-region"
          className="flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden md:flex-row md:overflow-hidden"
        >
          <div className="flex-none space-y-4 overflow-visible p-3 md:flex-1 md:overflow-auto md:p-6">
            <input
              ref={titleRef}
              type="text"
              aria-label="Task title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              onBlur={() => void handleTitleBlur()}
              disabled={taskEditPending}
              aria-describedby={taskEditError ? `task-edit-error-${task.id}` : undefined}
              data-autofocus
              className="w-full text-xl font-semibold bg-transparent border-none focus:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-surface rounded-md text-on-surface"
            />

            <TaskMutationFeedback message={taskEditError} id={`task-edit-error-${task.id}`} />

            <TaskDetailDescription
              description={task.description}
              onDescriptionChange={handleDescriptionChange}
              taskId={task.id}
            />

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
              editPending={taskEditPending}
              onToggle={onToggleSubtask ? trackedToggleSubtask : undefined}
              onSelect={onSelect ? (id) => guardTaskNavigation(() => onSelect(id)) : undefined}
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
              onSelect={onSelect ? (id) => guardTaskNavigation(() => onSelect(id)) : undefined}
              onMutationPendingChange={handleRelationPendingChange}
            />

            {showCommentsActivity && (
              <TaskCommentsActivity
                activeTab={activeTab}
                setActiveTab={setActiveTab}
                comments={comments}
                activity={activity}
                loadState={commentsActivityLoadState}
                onRetryLoad={onRetryCommentsActivity}
                newComment={newComment}
                setNewComment={handleNewCommentChange}
                editingCommentId={editingCommentId}
                setEditingCommentId={setEditingCommentId}
                editingCommentContent={editingCommentContent}
                setEditingCommentContent={setEditingCommentContent}
                onSubmitComment={handleSubmitComment}
                onSaveCommentEdit={handleSaveCommentEdit}
                onUpdateComment={onUpdateComment}
                onDeleteComment={onDeleteComment ? handleDeleteComment : undefined}
                commentError={commentError}
                showAddComment={!!onAddComment}
              />
            )}
          </div>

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
    </div>
  );
}
