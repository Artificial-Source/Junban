/**
 * Bulk action bar for multiselected tasks.
 * Named region with complete, delete, move, and tag actions.
 * Preserves the legacy sticky bar layout and responsive behavior.
 */
import { useState, useRef } from "react";
import { CheckCircle, Trash2, FolderOpen, Tag, X } from "lucide-react";
import type { ProjectDto } from "../api/client";

interface BulkActionBarProps {
  selectedCount: number;
  onComplete: () => Promise<boolean>;
  onDelete: () => Promise<boolean>;
  onMoveToProject: (projectId: string | null) => Promise<boolean>;
  onAddTag: (tag: string) => Promise<boolean>;
  onSetPriority?: (priority: number) => Promise<boolean>;
  pending?: boolean;
  onClear: () => void;
  projects: ProjectDto[];
}

export function BulkActionBar({
  selectedCount,
  onComplete,
  onDelete,
  onMoveToProject,
  onAddTag,
  onSetPriority,
  pending = false,
  onClear,
  projects,
}: BulkActionBarProps) {
  const [showProjectMenu, setShowProjectMenu] = useState(false);
  const [showTagInput, setShowTagInput] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const [localPending, setLocalPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const projectMenuRef = useRef<HTMLDivElement>(null);
  const tagInputRef = useRef<HTMLInputElement>(null);

  const runAction = async (action: () => Promise<boolean>) => {
    if (localPending || pending) return;
    setLocalPending(true);
    setError(null);
    try {
      const success = await action();
      if (!success) setError("The bulk action could not be completed.");
    } catch {
      setError("The bulk action could not be completed.");
    } finally {
      setLocalPending(false);
    }
  };

  if (selectedCount === 0) return null;

  const busy = localPending || pending;

  return (
    <div
      role="region"
      aria-label="Bulk task actions"
      aria-busy={busy || undefined}
      className="sticky top-0 z-10 mb-2 flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-accent-action/20 bg-accent-action/10 p-2 min-[320px]:px-4"
    >
      <span className="min-w-0 text-sm font-medium text-accent-foreground">
        {selectedCount} selected
      </span>
      <div className="flex w-full min-w-0 flex-wrap items-center justify-end gap-1 min-[320px]:ml-auto min-[320px]:w-auto">
        <button
          onClick={() => void runAction(onComplete)}
          disabled={busy}
          aria-label="Complete selected tasks"
          className="flex min-h-6 items-center gap-1.5 rounded-md bg-success/10 px-3 py-1 text-xs text-success transition-colors hover:bg-success/20 disabled:opacity-50"
        >
          <CheckCircle size={14} aria-hidden="true" />
          <span>Complete</span>
        </button>
        <button
          onClick={() => void runAction(onDelete)}
          disabled={busy}
          aria-label="Delete selected tasks"
          className="flex min-h-6 items-center gap-1.5 rounded-md bg-error/10 px-3 py-1 text-xs text-error transition-colors hover:bg-error/20 disabled:opacity-50"
        >
          <Trash2 size={14} aria-hidden="true" />
          <span>Delete</span>
        </button>
        {/* Move to project dropdown */}
        <div className="relative" ref={projectMenuRef}>
          <button
            onClick={() => setShowProjectMenu((v) => !v)}
            disabled={busy}
            aria-label="Move selected tasks"
            aria-expanded={showProjectMenu}
            className="flex min-h-6 items-center gap-1.5 rounded-md bg-surface-tertiary px-3 py-1 text-xs text-on-surface-secondary transition-colors hover:bg-border disabled:opacity-50"
          >
            <FolderOpen size={14} aria-hidden="true" />
            <span>Move</span>
          </button>
          {showProjectMenu && (
            <div
              role="menu"
              className="absolute right-0 top-full mt-1 max-h-60 w-48 overflow-auto rounded-lg border border-border bg-surface shadow-lg z-20"
            >
              <button
                onClick={() => {
                  void runAction(() => onMoveToProject(null));
                  setShowProjectMenu(false);
                }}
                className="flex w-full items-center px-3 py-2 text-left text-sm text-on-surface hover:bg-surface-secondary"
                role="menuitem"
              >
                Inbox (no project)
              </button>
              {projects.map((p) => (
                <button
                  key={p.id}
                  onClick={() => {
                    void runAction(() => onMoveToProject(p.id));
                    setShowProjectMenu(false);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-on-surface hover:bg-surface-secondary"
                  role="menuitem"
                >
                  <span
                    aria-hidden="true"
                    className="h-2 w-2 rounded-full flex-shrink-0"
                    style={{ backgroundColor: p.color }}
                  />
                  {p.name}
                </button>
              ))}
            </div>
          )}
        </div>
        {/* Tag input */}
        <div className="relative">
          <button
            onClick={() => {
              setShowTagInput((v) => !v);
              if (!showTagInput) setTimeout(() => tagInputRef.current?.focus(), 0);
            }}
            disabled={busy}
            aria-label="Add tag to selected tasks"
            aria-expanded={showTagInput}
            className="flex min-h-6 items-center gap-1.5 rounded-md bg-surface-tertiary px-3 py-1 text-xs text-on-surface-secondary transition-colors hover:bg-border disabled:opacity-50"
          >
            <Tag size={14} aria-hidden="true" />
            <span>Tag</span>
          </button>
          {showTagInput && (
            <div className="absolute right-0 top-full mt-1 flex gap-1 rounded-lg border border-border bg-surface p-2 shadow-lg z-20">
              <input
                ref={tagInputRef}
                type="text"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                placeholder="Tag name"
                className="w-32 px-2 py-1 text-sm border border-border rounded-md bg-surface text-on-surface focus:outline-none focus:ring-2 focus:ring-focus"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && tagInput.trim()) {
                    void runAction(() => onAddTag(tagInput.trim()));
                    setTagInput("");
                    setShowTagInput(false);
                  }
                }}
              />
              <button
                onClick={() => {
                  if (tagInput.trim()) {
                    void runAction(() => onAddTag(tagInput.trim()));
                    setTagInput("");
                    setShowTagInput(false);
                  }
                }}
                disabled={busy || !tagInput.trim()}
                className="rounded-md bg-accent-action px-2 py-1 text-xs text-on-accent-action disabled:opacity-50"
              >
                Add
              </button>
            </div>
          )}
        </div>
        {/* Priority (optional) */}
        {onSetPriority && (
          <select
            onChange={(e) => {
              const val = parseInt(e.target.value, 10);
              if (Number.isFinite(val)) void runAction(() => onSetPriority(val));
              e.target.value = "";
            }}
            disabled={busy}
            aria-label="Set priority"
            className="rounded-md bg-surface-tertiary px-2 py-1 text-xs text-on-surface-secondary disabled:opacity-50"
            defaultValue=""
          >
            <option value="" disabled>
              Priority
            </option>
            <option value="1">P1</option>
            <option value="2">P2</option>
            <option value="3">P3</option>
            <option value="4">P4</option>
          </select>
        )}
        <button
          onClick={onClear}
          disabled={busy}
          aria-label="Clear selection"
          className="flex min-h-6 items-center gap-1.5 rounded-md px-2 py-1 text-xs text-on-surface-muted transition-colors hover:bg-surface-tertiary disabled:opacity-50"
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      {error && (
        <p role="alert" className="w-full text-xs text-error">
          {error}
        </p>
      )}
    </div>
  );
}
