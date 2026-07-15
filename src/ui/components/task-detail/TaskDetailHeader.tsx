import { useRef, useState, useEffect } from "react";
import {
  X,
  Trash2,
  ArrowRight,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  MoreHorizontal,
  Maximize2,
  Inbox,
} from "lucide-react";
import type { Task } from "../../../core/types.js";
import { ConfirmDialog } from "../ConfirmDialog.js";
import { useGeneralSettings } from "../../context/SettingsContext.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../../task-mutations.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "../TaskMutationFeedback.js";

interface TaskDetailHeaderProps {
  task: Task;
  allTasks: Task[];
  projectName: string;
  onClose: () => void;
  onDelete: (id: string) => Promise<TaskMutationOutcome<void>>;
  onSelect?: (id: string) => void;
  onIndent?: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onOutdent?: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onNavigatePrev?: () => void;
  onNavigateNext?: () => void;
  onOpenFullPage?: (id: string) => void;
  hasPrev: boolean;
  hasNext: boolean;
}

export function TaskDetailHeader({
  task,
  allTasks,
  projectName,
  onClose,
  onDelete,
  onSelect,
  onIndent,
  onOutdent,
  onNavigatePrev,
  onNavigateNext,
  onOpenFullPage,
  hasPrev,
  hasNext,
}: TaskDetailHeaderProps) {
  const { settings } = useGeneralSettings();
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);

  // Reset menu when task changes
  useEffect(() => {
    setMoreMenuOpen(false);
  }, [task.id]);

  // Close more menu on outside click
  useEffect(() => {
    if (!moreMenuOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (pendingRef.current) return;
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [moreMenuOpen]);

  const runAction = async <T,>(
    action: () => Promise<TaskMutationOutcome<T>>,
    fallback: string,
    onApplied?: () => void,
    focusTarget?: HTMLElement,
  ) => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setMutationError(null);
    try {
      const outcome = await action();
      if (isTaskMutationApplied(outcome)) onApplied?.();
      else {
        setMutationError(outcome.message);
        requestAnimationFrame(() => focusTarget?.focus({ preventScroll: true }));
      }
    } catch (caught) {
      setMutationError(taskMutationThrownMessage(caught, fallback));
      requestAnimationFrame(() => focusTarget?.focus({ preventScroll: true }));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  // Format created date for the more menu
  const createdDateLabel = new Date(task.createdAt).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  const createdTimeLabel = new Date(task.createdAt).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });

  return (
    <>
      <div className="flex flex-shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-2 py-2 min-[240px]:px-3 min-[240px]:py-3 md:px-6">
        {/* Left: Project / parent breadcrumb */}
        {task.parentId ? (
          <button
            className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-on-surface-muted transition-colors hover:text-accent-foreground-hover"
            onClick={() => onSelect?.(task.parentId!)}
          >
            <ArrowLeft size={12} />
            <span className="min-w-0 max-w-[200px] truncate">
              {allTasks.find((t) => t.id === task.parentId)?.title ?? "Parent task"}
            </span>
          </button>
        ) : (
          <span className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-on-surface-muted">
            <Inbox size={12} className="shrink-0" />
            <span className="truncate">{projectName}</span>
          </span>
        )}

        {/* Right: prev/next, more, close */}
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <button
            onClick={onNavigatePrev}
            disabled={!hasPrev}
            aria-label="Previous task"
            className="min-h-7 min-w-7 rounded-md p-1.5 text-on-surface-muted transition-colors hover:bg-surface-tertiary hover:text-on-surface disabled:pointer-events-none disabled:opacity-30 max-[239px]:hidden"
            title="Previous task"
          >
            <ChevronUp size={16} aria-hidden="true" />
          </button>
          <button
            onClick={onNavigateNext}
            disabled={!hasNext}
            aria-label="Next task"
            className="min-h-7 min-w-7 rounded-md p-1.5 text-on-surface-muted transition-colors hover:bg-surface-tertiary hover:text-on-surface disabled:pointer-events-none disabled:opacity-30 max-[239px]:hidden"
            title="Next task"
          >
            <ChevronDown size={16} aria-hidden="true" />
          </button>

          {/* More menu */}
          <div className="relative" ref={moreMenuRef}>
            <button
              onClick={() => setMoreMenuOpen((prev) => !prev)}
              aria-label="More options"
              className={`min-h-7 min-w-7 rounded-md p-1.5 text-on-surface-muted transition-colors hover:bg-surface-tertiary hover:text-on-surface ${
                moreMenuOpen ? "bg-surface-tertiary text-on-surface" : ""
              }`}
              title="More options"
            >
              <MoreHorizontal size={16} aria-hidden="true" />
            </button>
            {moreMenuOpen && (
              <div className="absolute right-0 top-full z-50 mt-1 max-h-[calc(100dvh-3.5rem)] w-56 overflow-y-auto rounded-lg border border-border bg-surface py-1 text-sm shadow-xl animate-drop-fade-in max-[239px]:fixed max-[239px]:inset-x-2 max-[239px]:top-12 max-[239px]:mt-0 max-[239px]:w-auto">
                <div className="px-3 py-2 text-xs text-on-surface-muted">
                  Added on {createdDateLabel} &middot; {createdTimeLabel}
                </div>
                <div className="border-t border-border my-1" />
                {onIndent && (
                  <button
                    onClick={(event) =>
                      void runAction(
                        () => onIndent(task.id),
                        "The task could not be indented.",
                        () => setMoreMenuOpen(false),
                        event.currentTarget,
                      )
                    }
                    disabled={pending}
                    className="w-full text-left px-3 py-2 flex items-center gap-2.5 hover:bg-surface-tertiary transition-colors text-on-surface"
                  >
                    <ArrowRight size={14} className="text-on-surface-muted" />
                    Make sub-task
                  </button>
                )}
                {onOutdent && task.parentId && (
                  <button
                    onClick={(event) =>
                      void runAction(
                        () => onOutdent(task.id),
                        "The task could not be outdented.",
                        () => setMoreMenuOpen(false),
                        event.currentTarget,
                      )
                    }
                    disabled={pending}
                    className="w-full text-left px-3 py-2 flex items-center gap-2.5 hover:bg-surface-tertiary transition-colors text-on-surface"
                  >
                    <ArrowLeft size={14} className="text-on-surface-muted" />
                    Move up one level
                  </button>
                )}
                {(onIndent || (onOutdent && task.parentId)) && (
                  <div className="border-t border-border my-1" />
                )}
                <button
                  onClick={(event) => {
                    if (settings.confirm_delete === "true") {
                      setMoreMenuOpen(false);
                      setConfirmDeleteOpen(true);
                      return;
                    }
                    void runAction(
                      () => onDelete(task.id),
                      "The task could not be deleted.",
                      undefined,
                      event.currentTarget,
                    );
                  }}
                  disabled={pending}
                  className="w-full text-left px-3 py-2 flex items-center gap-2.5 hover:bg-surface-tertiary transition-colors text-error"
                >
                  <Trash2 size={14} />
                  Delete task
                </button>
                <TaskMutationFeedback
                  message={mutationError}
                  className="px-3 py-2 text-xs text-error"
                />
              </div>
            )}
          </div>

          {onOpenFullPage && (
            <button
              onClick={() => {
                onOpenFullPage(task.id);
                onClose();
              }}
              aria-label="Open full page"
              className="min-h-7 min-w-7 rounded-md p-1.5 text-on-surface-muted transition-colors hover:bg-surface-tertiary hover:text-on-surface max-[239px]:hidden"
              title="Open as full page"
            >
              <Maximize2 size={16} aria-hidden="true" />
            </button>
          )}

          <button
            onClick={onClose}
            aria-label="Close task details"
            className="ml-0.5 min-h-7 min-w-7 rounded-md p-2 text-on-surface-muted transition-colors hover:bg-surface-tertiary hover:text-on-surface min-[240px]:p-2.5 md:p-1.5"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      </div>

      <ConfirmDialog
        open={confirmDeleteOpen}
        title="Delete task"
        message="This task will be permanently deleted. This cannot be undone."
        confirmLabel="Delete"
        variant="danger"
        onConfirm={() =>
          void runAction(
            () => onDelete(task.id),
            "The task could not be deleted.",
            () => setConfirmDeleteOpen(false),
          )
        }
        onCancel={() => setConfirmDeleteOpen(false)}
        pending={pending}
        error={mutationError}
      />
    </>
  );
}
