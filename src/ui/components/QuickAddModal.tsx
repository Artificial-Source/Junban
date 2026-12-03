/**
 * Quick Add modal with template selector and quick-entry parsing.
 * Preserves the legacy dialog layout and Escape/close semantics.
 * Templates with `{{variables}}` collect values in-modal before apply.
 */
import { useEffect, useRef, useCallback, useState, useId, useMemo } from "react";
import { X } from "lucide-react";
import { TaskInput } from "./TaskInput";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { useTaskMutations } from "../hooks/useTaskMutations";
import { formatMutationError, useSaveRecovery } from "../hooks/useMutations";
import { useWorkspace } from "../context/WorkspaceContext";
import { extractTemplateVariables } from "../lib/templateVariables";
import type { TemplateDto } from "../api/client";
import type { AppRoute } from "../hooks/useRouting";

interface QuickAddModalProps {
  open: boolean;
  onClose: () => void;
  origin?: AppRoute;
  /** Optional path to Settings → Templates when none exist yet. */
  onManageTemplates?: () => void;
}

export function QuickAddModal({ open, onClose, origin, onManageTemplates }: QuickAddModalProps) {
  const { catalog, mutationOperations, retryMutation, forgetMutation, refreshTaskViews } =
    useWorkspace();
  const { applyTemplate } = useTaskMutations();
  const [submitting, setSubmitting] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  const [showExamples, setShowExamples] = useState(false);
  const [captureBusy, setCaptureBusy] = useState(false);
  const busy = submitting || captureBusy;
  const [pendingTemplate, setPendingTemplate] = useState<TemplateDto | null>(null);
  const [variableValues, setVariableValues] = useState<Record<string, string>>({});
  const [variableError, setVariableError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<string | null>(null);
  const applying = useRef(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const examplesButton = useRef<HTMLButtonElement>(null);
  const templatesButton = useRef<HTMLButtonElement>(null);
  const [viewportHeight, setViewportHeight] = useState<number>();
  const variableFormId = useId();
  useFocusTrap(dialogRef, open);

  const templates = catalog?.templates ?? [];
  const pendingVariables = useMemo(
    () =>
      pendingTemplate
        ? extractTemplateVariables(pendingTemplate.title, pendingTemplate.description)
        : [],
    [pendingTemplate],
  );

  const resetVariableState = useCallback(() => {
    setPendingTemplate(null);
    setVariableValues({});
    setVariableError(null);
    setUnconfirmed(null);
  }, []);

  // Reset transient UI when the modal closes.
  useEffect(() => {
    if (!open) {
      setShowTemplates(!!pendingTemplate);
      setShowExamples(false);
    }
  }, [open, pendingTemplate]);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!open || !viewport) return;
    const update = () => setViewportHeight(viewport.scale === 1 ? viewport.height : undefined);
    update();
    viewport.addEventListener("resize", update);
    return () => viewport.removeEventListener("resize", update);
  }, [open]);

  useSaveRecovery(
    unconfirmed ? mutationOperations[unconfirmed] : undefined,
    !!unconfirmed && !submitting,
    () => {
      forgetMutation(unconfirmed!);
      resetVariableState();
      if (open) onClose();
    },
    () => {
      forgetMutation(unconfirmed!);
      setUnconfirmed(null);
      setVariableError("Couldn’t confirm the save. Check your list before applying again.");
    },
  );

  const commitTemplate = useCallback(
    async (template: TemplateDto, variables: Array<{ name: string; value: string }>) => {
      if (applying.current) return;
      applying.current = true;
      setSubmitting(true);
      setVariableError(null);
      try {
        const result = unconfirmed
          ? await retryMutation(unconfirmed)
          : await applyTemplate(template.id, variables);
        if (result.status === "outcome-unknown") {
          setUnconfirmed(result.operationId);
          setVariableError("Couldn’t confirm the save. Check your list before applying again.");
          return;
        }
        if (result.status === "rejected") {
          setVariableError(formatMutationError(result.error));
          return;
        }
        resetVariableState();
        onClose();
      } catch (err) {
        setVariableError(err instanceof Error ? err.message : "Could not apply template.");
      } finally {
        applying.current = false;
        setSubmitting(false);
      }
    },
    [applyTemplate, onClose, resetVariableState, retryMutation, unconfirmed],
  );

  const handleSelectTemplate = useCallback(
    (template: TemplateDto) => {
      const names = extractTemplateVariables(template.title, template.description);
      setPendingTemplate(template);
      if (names.length === 0) {
        void commitTemplate(template, []);
        return;
      }
      setVariableValues(Object.fromEntries(names.map((name) => [name, ""])));
      setVariableError(null);
    },
    [commitTemplate],
  );

  const handleApplyVariables = useCallback(() => {
    if (!pendingTemplate) return;
    const missing = pendingVariables.filter((name) => !variableValues[name]?.trim());
    if (missing.length > 0) {
      setVariableError("Fill in every template variable.");
      return;
    }
    void commitTemplate(
      pendingTemplate,
      pendingVariables.map((name) => ({ name, value: variableValues[name].trim() })),
    );
  }, [pendingTemplate, pendingVariables, variableValues, commitTemplate]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || busy || e.isComposing || e.defaultPrevented) return;
      e.preventDefault();
      if (unconfirmed || variableError) {
        onClose();
        return;
      }
      if (pendingTemplate) {
        resetVariableState();
        templatesButton.current?.focus();
        return;
      }
      if (showExamples) {
        setShowExamples(false);
        examplesButton.current?.focus();
        return;
      }
      onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [
    open,
    onClose,
    busy,
    pendingTemplate,
    resetVariableState,
    showExamples,
    unconfirmed,
    variableError,
  ]);

  const variablesComplete = pendingVariables.every(
    (name) => (variableValues[name] ?? "").trim().length > 0,
  );

  return (
    <div
      hidden={!open}
      className={`fixed inset-x-0 top-0 z-50 h-dvh items-start justify-center overflow-y-auto bg-black/40 p-3 pt-4 backdrop-blur-sm md:pt-[20vh] ${open ? "flex" : "hidden"}`}
      style={viewportHeight ? { height: viewportHeight } : undefined}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal={open ? true : undefined}
        aria-labelledby="quick-add-title"
        className="w-full max-w-lg rounded-xl border border-border bg-surface shadow-2xl motion-safe:animate-scale-fade-in"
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
              type="button"
              ref={examplesButton}
              onClick={() => setShowExamples((value) => !value)}
              disabled={busy}
              aria-expanded={showExamples}
              className="min-h-[44px] rounded-md px-2 text-xs text-accent-foreground hover:underline focus-visible:ring-2 focus-visible:ring-focus md:min-h-6 md:px-1"
            >
              Examples
            </button>
            <button
              type="button"
              ref={templatesButton}
              onClick={() => setShowTemplates((v) => !v)}
              disabled={busy}
              aria-expanded={showTemplates}
              className="min-h-[44px] rounded-md px-2 text-xs text-accent-foreground hover:underline focus-visible:ring-2 focus-visible:ring-focus md:min-h-6 md:px-1"
            >
              Templates
            </button>
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              aria-label="Close quick add"
              className="grid size-11 place-items-center rounded-md text-on-surface-muted transition-colors hover:bg-surface-tertiary hover:text-on-surface focus-visible:ring-2 focus-visible:ring-focus md:size-6"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className="px-4 pb-4">
          <TaskInput
            draftKey="quick-add"
            origin={origin}
            active={open}
            disabled={submitting}
            onAdded={onClose}
            onCheckList={onClose}
            onBusyChange={setCaptureBusy}
            showExamples={showExamples}
          />
          {showTemplates && (
            <div className="mt-2 rounded-lg border border-border bg-surface-secondary p-2">
              <fieldset disabled={busy}>
                <p className="text-xs font-semibold text-on-surface-muted uppercase tracking-wider mb-2">
                  Templates
                </p>
                {pendingTemplate ? (
                  <div className="space-y-3 px-1 py-1">
                    <div>
                      <p className="text-sm font-medium text-on-surface">{pendingTemplate.name}</p>
                      <p className="text-xs text-on-surface-muted truncate">
                        {pendingTemplate.title}
                      </p>
                    </div>
                    <form
                      id={variableFormId}
                      className="space-y-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleApplyVariables();
                      }}
                    >
                      {pendingVariables.map((name) => {
                        const fieldId = `${variableFormId}-${name}`;
                        return (
                          <div key={name} className="space-y-1">
                            <label
                              htmlFor={fieldId}
                              className="block text-xs font-medium text-on-surface-secondary"
                            >
                              {name}
                            </label>
                            <input
                              id={fieldId}
                              name={name}
                              type="text"
                              required
                              autoComplete="off"
                              value={variableValues[name] ?? ""}
                              readOnly={submitting || !!unconfirmed}
                              onChange={(e) => {
                                setVariableValues((prev) => ({ ...prev, [name]: e.target.value }));
                                if (variableError) setVariableError(null);
                              }}
                              className="w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-focus"
                            />
                          </div>
                        );
                      })}
                    </form>
                    {variableError && (
                      <p role="alert" className="text-xs text-error">
                        {variableError}
                      </p>
                    )}
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => {
                          if (!unconfirmed) return resetVariableState();
                          void refreshTaskViews().catch(() =>
                            setVariableError(
                              "Couldn’t refresh the list. Check it before applying again.",
                            ),
                          );
                          onClose();
                        }}
                        className="rounded-md border border-border px-2.5 py-1 text-xs font-medium text-on-surface-secondary hover:bg-surface disabled:opacity-50"
                      >
                        {unconfirmed ? "Check the list" : "Back"}
                      </button>
                      <button
                        type="submit"
                        form={variableFormId}
                        disabled={submitting || !variablesComplete}
                        className="rounded-md bg-accent-action px-2.5 py-1 text-xs font-medium text-on-accent-action disabled:opacity-50"
                      >
                        {unconfirmed ? "Apply again" : "Create task"}
                      </button>
                    </div>
                  </div>
                ) : templates.length === 0 ? (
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
                        Manage templates in Settings
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-1">
                    {templates.map((template) => (
                      <button
                        key={template.id}
                        onClick={() => handleSelectTemplate(template)}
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
              </fieldset>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
