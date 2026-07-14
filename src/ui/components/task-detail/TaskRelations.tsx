import { useEffect, useRef, useState } from "react";
import { X, Link } from "lucide-react";
import type { Task } from "../../../core/types.js";
import * as taskApi from "../../api/tasks.js";
import { TaskMutationIdentity } from "../../task-mutations.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "../TaskMutationFeedback.js";

export interface TaskRelationsLoadState {
  status: "loading" | "ready" | "error";
  scopeId: string;
  hasData: boolean;
  error: string | null;
}

interface TaskRelationsProps {
  task: Task;
  allTasks: Task[];
  relBlocks: Task[];
  setRelBlocks: React.Dispatch<React.SetStateAction<Task[]>>;
  relBlockedBy: Task[];
  setRelBlockedBy: React.Dispatch<React.SetStateAction<Task[]>>;
  loadState: TaskRelationsLoadState;
  onRetryLoad: () => void;
  relSearch: string;
  setRelSearch: (value: string) => void;
  relSearchOpen: boolean;
  setRelSearchOpen: (value: boolean) => void;
  onSelect?: (id: string) => void;
  onMutationPendingChange?: (pending: boolean) => void;
}

export function TaskRelations({
  task,
  allTasks,
  relBlocks,
  setRelBlocks,
  relBlockedBy,
  setRelBlockedBy,
  loadState,
  onRetryLoad,
  relSearch,
  setRelSearch,
  relSearchOpen,
  setRelSearchOpen,
  onSelect,
  onMutationPendingChange,
}: TaskRelationsProps) {
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const mutationIdentitiesRef = useRef(new Map<string, TaskMutationIdentity>());
  const scopedTaskIdRef = useRef(task.id);
  const errorId = `relation-mutation-error-${task.id}`;

  useEffect(() => {
    if (scopedTaskIdRef.current === task.id) return;
    scopedTaskIdRef.current = task.id;
    mutationIdentitiesRef.current.clear();
    pendingRef.current = false;
    setPendingAction(null);
    setMutationError(null);
    onMutationPendingChange?.(false);
  }, [task.id, onMutationPendingChange]);

  const runMutation = async (
    actionKey: string,
    action: (
      mutation: import("../../../application/operations.js").ApplicationMutationOptions,
    ) => Promise<void>,
    onApplied: () => void,
    focusTarget: HTMLElement,
  ) => {
    if (pendingRef.current) return;
    const requestTaskId = task.id;
    pendingRef.current = true;
    setPendingAction(actionKey);
    setMutationError(null);
    onMutationPendingChange?.(true);
    let identity = mutationIdentitiesRef.current.get(actionKey);
    if (!identity) {
      identity = new TaskMutationIdentity();
      mutationIdentitiesRef.current.set(actionKey, identity);
    }
    try {
      await identity.run(action);
      mutationIdentitiesRef.current.delete(actionKey);
      if (scopedTaskIdRef.current !== requestTaskId) return;
      onApplied();
    } catch (caught) {
      if (scopedTaskIdRef.current !== requestTaskId) return;
      setMutationError(taskMutationThrownMessage(caught, "The relation could not be saved."));
      requestAnimationFrame(() => focusTarget.focus({ preventScroll: true }));
    } finally {
      if (scopedTaskIdRef.current === requestTaskId) {
        pendingRef.current = false;
        setPendingAction(null);
        onMutationPendingChange?.(false);
      }
    }
  };

  const hasScopedData = loadState.scopeId === task.id && loadState.hasData;
  const ready = loadState.scopeId === task.id && loadState.status === "ready";
  const loadFailed = loadState.scopeId === task.id && loadState.status === "error";

  return (
    <section
      className="border-t border-border pt-4"
      aria-labelledby={`relations-heading-${task.id}`}
      aria-busy={pendingAction != null || loadState.status === "loading" || undefined}
    >
      <div className="mb-2 flex items-center gap-2">
        <Link size={14} className="text-on-surface-muted" aria-hidden="true" />
        <h3 id={`relations-heading-${task.id}`} className="text-sm font-medium text-on-surface">
          Relations
        </h3>
      </div>

      {loadState.status === "loading" && !hasScopedData && (
        <p role="status" className="text-xs text-on-surface-muted">
          Loading relations...
        </p>
      )}

      {loadFailed && (
        <div role="alert" className="mb-2 rounded-md border border-error/30 bg-error/5 p-2">
          <p className="text-xs text-error">
            {hasScopedData
              ? "Relations could not be refreshed. Showing the last known relations."
              : "Relations could not be loaded."}
          </p>
          <button
            type="button"
            onClick={onRetryLoad}
            className="mt-1 min-h-6 rounded border border-border px-2 text-xs text-on-surface-secondary hover:bg-surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-action"
          >
            Retry relations
          </button>
        </div>
      )}

      {hasScopedData && relBlocks.length > 0 && (
        <div className="mb-2">
          <span className="text-xs font-medium uppercase tracking-wider text-on-surface-muted">
            Blocks
          </span>
          <div className="mt-1 space-y-1">
            {relBlocks.map((relatedTask) => {
              const actionKey = `remove-blocks-${relatedTask.id}`;
              return (
                <div
                  key={relatedTask.id}
                  className="group flex items-center justify-between rounded px-2 py-1 hover:bg-surface-secondary"
                >
                  <button
                    type="button"
                    className="min-h-6 min-w-0 flex-1 truncate rounded text-left text-sm text-on-surface hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-action"
                    onClick={() => onSelect?.(relatedTask.id)}
                  >
                    {relatedTask.title}
                  </button>
                  <button
                    type="button"
                    className="flex h-6 w-6 items-center justify-center rounded text-on-surface-muted opacity-0 transition-opacity hover:text-error group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-action"
                    aria-label={`Remove blocks relation to ${relatedTask.title}`}
                    aria-describedby={mutationError ? errorId : undefined}
                    disabled={pendingAction != null}
                    aria-busy={pendingAction === actionKey || undefined}
                    onClick={(event) =>
                      void runMutation(
                        actionKey,
                        (mutation) => taskApi.removeTaskRelation(task.id, relatedTask.id, mutation),
                        () =>
                          setRelBlocks((current) => current.filter((r) => r.id !== relatedTask.id)),
                        event.currentTarget,
                      )
                    }
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {hasScopedData && relBlockedBy.length > 0 && (
        <div className="mb-2">
          <span className="text-xs font-medium uppercase tracking-wider text-on-surface-muted">
            Blocked by
          </span>
          <div className="mt-1 space-y-1">
            {relBlockedBy.map((relatedTask) => {
              const actionKey = `remove-blocked-by-${relatedTask.id}`;
              return (
                <div
                  key={relatedTask.id}
                  className="group flex items-center justify-between rounded px-2 py-1 hover:bg-surface-secondary"
                >
                  <button
                    type="button"
                    className="min-h-6 min-w-0 flex-1 truncate rounded text-left text-sm text-on-surface hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-action"
                    onClick={() => onSelect?.(relatedTask.id)}
                  >
                    {relatedTask.title}
                  </button>
                  <button
                    type="button"
                    className="flex h-6 w-6 items-center justify-center rounded text-on-surface-muted opacity-0 transition-opacity hover:text-error group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-action"
                    aria-label={`Remove blocked-by relation to ${relatedTask.title}`}
                    aria-describedby={mutationError ? errorId : undefined}
                    disabled={pendingAction != null}
                    aria-busy={pendingAction === actionKey || undefined}
                    onClick={(event) =>
                      void runMutation(
                        actionKey,
                        (mutation) => taskApi.removeTaskRelation(relatedTask.id, task.id, mutation),
                        () =>
                          setRelBlockedBy((current) =>
                            current.filter((r) => r.id !== relatedTask.id),
                          ),
                        event.currentTarget,
                      )
                    }
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {ready && relBlocks.length === 0 && relBlockedBy.length === 0 && !relSearchOpen && (
        <p className="text-xs text-on-surface-muted">No relations.</p>
      )}

      {relSearchOpen && hasScopedData && (
        <div className="mt-2">
          <label htmlFor={`relation-search-${task.id}`} className="sr-only">
            Search tasks to link
          </label>
          <input
            id={`relation-search-${task.id}`}
            type="text"
            value={relSearch}
            onChange={(event) => setRelSearch(event.target.value)}
            placeholder="Search tasks to link..."
            disabled={pendingAction != null}
            aria-describedby={mutationError ? errorId : undefined}
            autoFocus
            className="w-full rounded-md border border-border bg-transparent px-3 py-1.5 text-sm text-on-surface placeholder-on-surface-muted/50 focus:outline-none focus:ring-1 focus:ring-accent"
          />
          {relSearch.trim() && (
            <div className="mt-1 max-h-32 overflow-y-auto rounded-md border border-border bg-surface">
              {allTasks
                .filter(
                  (candidate) =>
                    candidate.id !== task.id &&
                    candidate.status === "pending" &&
                    candidate.title.toLowerCase().includes(relSearch.toLowerCase()) &&
                    !relBlocks.some((relation) => relation.id === candidate.id) &&
                    !relBlockedBy.some((relation) => relation.id === candidate.id),
                )
                .slice(0, 8)
                .map((candidate) => {
                  const actionKey = `add-${candidate.id}`;
                  return (
                    <button
                      key={candidate.id}
                      type="button"
                      disabled={pendingAction != null}
                      aria-busy={pendingAction === actionKey || undefined}
                      className="min-h-8 w-full truncate px-3 py-1.5 text-left text-sm text-on-surface hover:bg-surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-action disabled:cursor-wait disabled:opacity-60"
                      onClick={(event) =>
                        void runMutation(
                          actionKey,
                          (mutation) =>
                            taskApi.addTaskRelation(task.id, candidate.id, "blocks", mutation),
                          () => {
                            setRelBlocks((current) => [...current, candidate]);
                            setRelSearch("");
                            setRelSearchOpen(false);
                          },
                          event.currentTarget,
                        )
                      }
                    >
                      Add blocks relation to {candidate.title}
                    </button>
                  );
                })}
            </div>
          )}
        </div>
      )}

      <TaskMutationFeedback message={mutationError} id={errorId} />

      {!relSearchOpen && hasScopedData && (
        <button
          type="button"
          className="mt-2 flex min-h-6 items-center gap-1.5 rounded text-xs text-on-surface-muted hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-action"
          onClick={() => setRelSearchOpen(true)}
          disabled={pendingAction != null}
        >
          <Link size={12} aria-hidden="true" />
          Add relation
        </button>
      )}
    </section>
  );
}
