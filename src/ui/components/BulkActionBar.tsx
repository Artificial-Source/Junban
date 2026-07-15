import { useLayoutEffect, useRef, useState } from "react";
import { CheckCircle, Trash2, FolderOpen, Tag, X } from "lucide-react";
import type { Project } from "../../core/types.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../task-mutations.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "./TaskMutationFeedback.js";

interface BulkActionBarProps {
  selectedCount: number;
  onCompleteAll: () => Promise<TaskMutationOutcome<unknown>>;
  onDeleteAll: () => Promise<TaskMutationOutcome<unknown>>;
  onMoveToProject: (projectId: string | null) => Promise<TaskMutationOutcome<unknown>>;
  onAddTag: (tag: string) => Promise<TaskMutationOutcome<unknown>>;
  pending?: boolean;
  recoveryMessage?: string | null;
  recoveryActionLabel?: string;
  onRetry?: () => Promise<TaskMutationOutcome<unknown>>;
  onClear: () => void;
  projects: Project[];
}

function isSafeRecoveryTarget(target: HTMLElement): boolean {
  if (
    !target.isConnected ||
    target.matches(":disabled") ||
    target.closest('[hidden], [aria-hidden="true"], [inert]')
  ) {
    return false;
  }
  const style = window.getComputedStyle(target);
  return style.display !== "none" && style.visibility !== "hidden";
}

export function BulkActionBar({
  selectedCount,
  onCompleteAll,
  onDeleteAll,
  onMoveToProject,
  onAddTag,
  pending: ownedPending = false,
  recoveryMessage = null,
  recoveryActionLabel,
  onRetry,
  onClear,
  projects,
}: BulkActionBarProps) {
  const [showProjectMenu, setShowProjectMenu] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const [showTagInput, setShowTagInput] = useState(false);
  const [localPending, setLocalPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Repeated failures can have the same message and final pending state, so a
  // monotonic request guarantees that each one gets a committed focus pass.
  const [focusRecoveryRequest, setFocusRecoveryRequest] = useState(0);
  const pendingRef = useRef(false);
  const mountedRef = useRef(false);
  const recoveryTargetRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      recoveryTargetRef.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    // The alert and enabled controls must both be committed before focus moves.
    if (localPending || ownedPending || !(recoveryMessage ?? error)) return;

    const target = recoveryTargetRef.current;
    recoveryTargetRef.current = null;
    if (target && isSafeRecoveryTarget(target)) {
      target.focus({ preventScroll: true });
    }
  }, [error, focusRecoveryRequest, localPending, ownedPending, recoveryMessage]);

  const runAction = async (
    action: () => Promise<TaskMutationOutcome<unknown>>,
    onApplied?: () => void,
    focusTarget?: HTMLElement,
  ) => {
    if (pendingRef.current || ownedPending) return;
    pendingRef.current = true;
    recoveryTargetRef.current = null;
    setLocalPending(true);
    setError(null);

    const retainFailure = (message: string) => {
      if (!mountedRef.current) return;
      recoveryTargetRef.current = focusTarget ?? null;
      setError(message);
      setFocusRecoveryRequest((request) => request + 1);
    };

    try {
      const outcome = await action();
      if (isTaskMutationApplied(outcome)) {
        recoveryTargetRef.current = null;
        if (mountedRef.current) onApplied?.();
      } else {
        retainFailure(outcome.message);
      }
    } catch (caught) {
      retainFailure(taskMutationThrownMessage(caught, "The bulk action could not be completed."));
    } finally {
      pendingRef.current = false;
      if (mountedRef.current) setLocalPending(false);
    }
  };

  if (selectedCount === 0) return null;

  const pending = localPending || ownedPending;
  const visibleError = recoveryMessage ?? error;

  return (
    <div
      role="region"
      aria-label="Bulk task actions"
      className="sticky top-0 z-10 mb-2 flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-accent-action/20 bg-accent-action/10 p-2 min-[320px]:px-4"
      aria-busy={pending || undefined}
    >
      <span className="min-w-0 text-sm font-medium text-accent-foreground">
        {selectedCount} selected
      </span>
      <div className="flex w-full min-w-0 flex-wrap items-center justify-end gap-1 min-[320px]:ml-auto min-[320px]:w-auto">
        <button
          onClick={(event) => void runAction(onCompleteAll, undefined, event.currentTarget)}
          disabled={pending}
          aria-label="Complete"
          className="flex min-h-6 items-center gap-1.5 rounded-md bg-success/10 px-3 py-1 text-xs text-success transition-colors hover:bg-success/20 max-[239px]:px-1.5"
        >
          <CheckCircle size={14} aria-hidden="true" />
          <span className="max-[239px]:sr-only">Complete</span>
        </button>
        <button
          onClick={(event) => void runAction(onDeleteAll, undefined, event.currentTarget)}
          disabled={pending}
          aria-label="Delete"
          className="flex min-h-6 items-center gap-1.5 rounded-md bg-error/10 px-3 py-1 text-xs text-error transition-colors hover:bg-error/20 max-[239px]:px-1.5"
        >
          <Trash2 size={14} aria-hidden="true" />
          <span className="max-[239px]:sr-only">Delete</span>
        </button>
        <div className="relative">
          <button
            onClick={() => setShowProjectMenu((v) => !v)}
            disabled={pending}
            aria-label="Move"
            className="flex min-h-6 items-center gap-1.5 rounded-md bg-surface-tertiary px-3 py-1 text-xs text-on-surface-secondary transition-colors hover:bg-border max-[239px]:px-1.5"
          >
            <FolderOpen size={14} aria-hidden="true" />
            <span className="max-[239px]:sr-only">Move</span>
          </button>
          {showProjectMenu && (
            <div className="absolute right-0 top-full z-20 mt-1 max-h-[calc(100dvh-2rem)] w-[min(12rem,calc(100vw-2rem))] overflow-y-auto rounded-lg border border-border bg-surface shadow-lg">
              <button
                disabled={pending}
                onClick={(event) =>
                  void runAction(
                    () => onMoveToProject(null),
                    () => setShowProjectMenu(false),
                    event.currentTarget,
                  )
                }
                className="w-full text-left px-3 py-2 text-xs hover:bg-surface-secondary text-on-surface-muted"
              >
                No Project (Inbox)
              </button>
              {projects.map((p) => (
                <button
                  key={p.id}
                  disabled={pending}
                  onClick={(event) =>
                    void runAction(
                      () => onMoveToProject(p.id),
                      () => setShowProjectMenu(false),
                      event.currentTarget,
                    )
                  }
                  className="w-full text-left px-3 py-2 text-xs text-on-surface hover:bg-surface-secondary"
                >
                  {p.name}
                </button>
              ))}
            </div>
          )}
        </div>
        {showTagInput ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const tag = tagInput.trim();
              if (tag) {
                const input = e.currentTarget.elements.namedItem("bulk-tag") as HTMLElement | null;
                void runAction(
                  () => onAddTag(tag),
                  () => {
                    setTagInput("");
                    setShowTagInput(false);
                  },
                  input ?? undefined,
                );
              }
            }}
            className="flex max-w-full min-w-0 items-center gap-1"
          >
            <input
              type="text"
              name="bulk-tag"
              aria-label="Tag name"
              autoComplete="off"
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              placeholder="Tag name"
              disabled={pending}
              autoFocus
              className="min-h-6 w-24 min-w-0 max-w-full rounded border border-border bg-surface px-2 py-1 text-xs text-on-surface"
              onBlur={() => {
                if (!tagInput) setShowTagInput(false);
              }}
            />
          </form>
        ) : (
          <button
            onClick={() => setShowTagInput(true)}
            disabled={pending}
            aria-label="Tag"
            className="flex min-h-6 items-center gap-1.5 rounded-md bg-surface-tertiary px-3 py-1 text-xs text-on-surface-secondary transition-colors hover:bg-border max-[239px]:px-1.5"
          >
            <Tag size={14} aria-hidden="true" />
            <span className="max-[239px]:sr-only">Tag</span>
          </button>
        )}
        <button
          onClick={onClear}
          disabled={pending}
          aria-label="Clear selection"
          className="min-h-6 min-w-6 rounded-md p-1.5 text-xs text-on-surface-muted transition-colors hover:bg-surface-tertiary hover:text-on-surface-secondary"
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      {visibleError && (
        <div className="flex basis-full flex-wrap items-center gap-2">
          <TaskMutationFeedback
            message={visibleError}
            className="min-w-0 flex-1 text-xs text-error"
          />
          {onRetry && recoveryActionLabel && (
            <button
              type="button"
              disabled={pending}
              onClick={(event) => void runAction(onRetry, undefined, event.currentTarget)}
              className="min-h-6 rounded-md border border-error/40 px-2 py-1 text-xs font-medium text-error hover:bg-error/10 disabled:cursor-wait disabled:opacity-60"
            >
              {recoveryActionLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
