/**
 * Quick Add modal with template selector and quick-entry parsing.
 * Preserves the legacy dialog layout and Escape/close semantics.
 */
import { useEffect, useRef, useCallback, useState } from "react";
import { X } from "lucide-react";
import { TaskInput } from "./TaskInput";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { useTaskMutations } from "../hooks/useTaskMutations";
import { useWorkspace } from "../context/WorkspaceContext";
import type { TemplateDto } from "../api/client";

interface QuickAddModalProps {
  open: boolean;
  onClose: () => void;
  /** Optional path to Filters & Labels template management when none exist yet. */
  onManageTemplates?: () => void;
}

export function QuickAddModal({ open, onClose, onManageTemplates }: QuickAddModalProps) {
  const { catalog } = useWorkspace();
  const { parseQuickEntry, createFromQuickEntry, applyTemplate } = useTaskMutations();
  const [submitting, setSubmitting] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, open);

  const templates = catalog?.templates ?? [];

  const handleParseAndCreate = useCallback(
    async (input: string): Promise<boolean> => {
      setSubmitting(true);
      try {
        const parsed = await parseQuickEntry(input);
        const result = await createFromQuickEntry(parsed);
        if (result) onClose();
        return result !== null;
      } catch {
        return false;
      } finally {
        setSubmitting(false);
      }
    },
    [parseQuickEntry, createFromQuickEntry, onClose],
  );

  const handleApplyTemplate = useCallback(
    async (template: TemplateDto) => {
      setSubmitting(true);
      try {
        await applyTemplate(template.id);
        onClose();
      } finally {
        setSubmitting(false);
      }
    },
    [applyTemplate, onClose],
  );

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose, submitting]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[20vh] bg-black/40 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="quick-add-title"
        className="w-full max-w-lg mx-4 bg-surface rounded-xl shadow-2xl border border-border animate-scale-fade-in"
        aria-busy={submitting || undefined}
      >
        <div className="flex items-center justify-between px-4 pt-3 pb-1">
          <span
            id="quick-add-title"
            className="text-xs font-medium text-on-surface-muted uppercase tracking-wider"
          >
            Quick Add
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowTemplates((v) => !v)}
              disabled={submitting}
              aria-expanded={showTemplates}
              className="text-xs text-accent-foreground hover:underline"
            >
              Templates
            </button>
            <button
              onClick={onClose}
              disabled={submitting}
              aria-label="Close quick add"
              className="p-1 text-on-surface-muted hover:text-on-surface rounded-md hover:bg-surface-tertiary transition-colors"
            >
              <X size={16} />
            </button>
          </div>
        </div>
        <div className="px-4 pb-4">
          <TaskInput
            onParseAndCreate={handleParseAndCreate}
            placeholder='Add a task... (e.g., "buy milk tomorrow p1 #groceries")'
            autoFocus
          />
          {showTemplates && (
            <div className="mt-2 rounded-lg border border-border bg-surface-secondary p-2">
              <p className="text-xs font-semibold text-on-surface-muted uppercase tracking-wider mb-2">
                Templates
              </p>
              {templates.length === 0 ? (
                <div className="px-2 py-2 text-sm text-on-surface-muted">
                  <p>No templates yet.</p>
                  {onManageTemplates && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onManageTemplates();
                      }}
                      className="mt-1 text-xs text-accent-foreground hover:underline"
                    >
                      Manage templates in Filters & Labels
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-1">
                  {templates.map((template) => (
                    <button
                      key={template.id}
                      onClick={() => void handleApplyTemplate(template)}
                      disabled={submitting}
                      className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-on-surface hover:bg-surface-tertiary disabled:opacity-50"
                    >
                      <span className="flex-1">{template.name}</span>
                      <span className="text-xs text-on-surface-muted truncate">
                        {template.title}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
