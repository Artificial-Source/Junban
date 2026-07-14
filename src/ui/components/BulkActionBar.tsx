import { useRef, useState } from "react";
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
  onClear: () => void;
  projects: Project[];
}

export function BulkActionBar({
  selectedCount,
  onCompleteAll,
  onDeleteAll,
  onMoveToProject,
  onAddTag,
  onClear,
  projects,
}: BulkActionBarProps) {
  const [showProjectMenu, setShowProjectMenu] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const [showTagInput, setShowTagInput] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef(false);

  const runAction = async (
    action: () => Promise<TaskMutationOutcome<unknown>>,
    onApplied?: () => void,
    focusTarget?: HTMLElement,
  ) => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    try {
      const outcome = await action();
      if (isTaskMutationApplied(outcome)) onApplied?.();
      else {
        setError(outcome.message);
        requestAnimationFrame(() => focusTarget?.focus({ preventScroll: true }));
      }
    } catch (caught) {
      setError(taskMutationThrownMessage(caught, "The bulk action could not be completed."));
      requestAnimationFrame(() => focusTarget?.focus({ preventScroll: true }));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  if (selectedCount === 0) return null;

  return (
    <div
      className="sticky top-0 z-10 flex flex-wrap items-center gap-2 px-4 py-2 mb-2 bg-accent-action/10 border border-accent-action/20 rounded-lg"
      aria-busy={pending || undefined}
    >
      <span className="text-sm font-medium text-accent-foreground">{selectedCount} selected</span>
      <div className="flex items-center gap-1 ml-auto">
        <button
          onClick={(event) => void runAction(onCompleteAll, undefined, event.currentTarget)}
          disabled={pending}
          className="px-3 py-1 text-xs rounded-md bg-success/10 text-success hover:bg-success/20 flex items-center gap-1.5 transition-colors"
        >
          <CheckCircle size={14} />
          Complete
        </button>
        <button
          onClick={(event) => void runAction(onDeleteAll, undefined, event.currentTarget)}
          disabled={pending}
          className="px-3 py-1 text-xs rounded-md bg-error/10 text-error hover:bg-error/20 flex items-center gap-1.5 transition-colors"
        >
          <Trash2 size={14} />
          Delete
        </button>
        <div className="relative">
          <button
            onClick={() => setShowProjectMenu((v) => !v)}
            disabled={pending}
            className="px-3 py-1 text-xs rounded-md bg-surface-tertiary text-on-surface-secondary hover:bg-border flex items-center gap-1.5 transition-colors"
          >
            <FolderOpen size={14} />
            Move
          </button>
          {showProjectMenu && (
            <div className="absolute top-full left-0 mt-1 w-48 bg-surface border border-border rounded-lg shadow-lg z-20">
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
            className="flex items-center gap-1"
          >
            <input
              type="text"
              name="bulk-tag"
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              placeholder="Tag name"
              disabled={pending}
              autoFocus
              className="w-24 px-2 py-1 text-xs border border-border rounded bg-surface text-on-surface"
              onBlur={() => {
                if (!tagInput) setShowTagInput(false);
              }}
            />
          </form>
        ) : (
          <button
            onClick={() => setShowTagInput(true)}
            disabled={pending}
            className="px-3 py-1 text-xs rounded-md bg-surface-tertiary text-on-surface-secondary hover:bg-border flex items-center gap-1.5 transition-colors"
          >
            <Tag size={14} />
            Tag
          </button>
        )}
        <button
          onClick={onClear}
          disabled={pending}
          aria-label="Clear selection"
          className="px-2 py-1 text-xs rounded-md text-on-surface-muted hover:text-on-surface-secondary hover:bg-surface-tertiary transition-colors"
        >
          <X size={14} />
        </button>
      </div>
      <TaskMutationFeedback message={error} className="basis-full text-xs text-error" />
    </div>
  );
}
