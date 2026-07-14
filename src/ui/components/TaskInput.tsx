import React, { useState, useRef, useEffect, useId } from "react";
import { Plus, Flag, Hash, Calendar, FolderOpen, Repeat, Clock } from "lucide-react";
import type { ParsedTask } from "../../parser/task-parser.js";
import type { Task } from "../../core/types.js";
import type { ApplicationMutationOptions } from "../../application/operations.js";
import { formatRecurrenceLabel } from "./RecurrencePicker.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "./TaskMutationFeedback.js";
import { useGeneralSettings } from "../context/SettingsContext.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../task-mutations.js";

const PRIORITY_MAP: Record<string, number> = { p1: 1, p2: 2, p3: 3, p4: 4 };
const PRIORITY_DECORATION_CLASSES: Record<number, string> = {
  1: "text-priority-1",
  2: "text-priority-2",
  3: "text-priority-3",
  4: "text-priority-4",
};
const PREVIEW_TOKEN_CLASSES =
  "inline-flex items-center gap-1 rounded-md border border-accent-action bg-surface-tertiary px-1.5 py-0.5 text-on-surface-secondary";

interface TaskInputProps {
  onSubmit: (
    input: ParsedTask,
    submittedValue: string,
    mutation?: ApplicationMutationOptions,
  ) => void | TaskMutationOutcome<Task> | Promise<void | TaskMutationOutcome<Task>>;
  placeholder?: string;
  autoFocusTrigger?: number;
  defaultDueDate?: Date;
  autoFocus?: boolean;
  value?: string;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  inputAriaDescribedBy?: string;
}

let parseTaskLoader: Promise<typeof import("../../parser/task-parser.js")> | null = null;
let fallbackSubmissionId = 0;

function nextSubmissionId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `task-input-${Date.now()}-${++fallbackSubmissionId}`;
}

async function loadTaskParser() {
  if (!parseTaskLoader) {
    parseTaskLoader = import("../../parser/task-parser.js");
  }
  return parseTaskLoader;
}

export function TaskInput({
  onSubmit,
  placeholder,
  autoFocusTrigger,
  defaultDueDate,
  autoFocus = false,
  value: controlledValue,
  onValueChange,
  disabled = false,
  inputAriaDescribedBy,
}: TaskInputProps) {
  const [uncontrolledValue, setUncontrolledValue] = useState("");
  const value = controlledValue ?? uncontrolledValue;
  const controlled = controlledValue !== undefined;
  const [preview, setPreview] = useState<ParsedTask | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const submittingRef = useRef(false);
  const activeSubmissionRef = useRef<{ value: string; idempotencyKey: string } | null>(null);
  const errorId = useId();
  const { settings } = useGeneralSettings();

  useEffect(() => {
    if (!submitting && submitError) inputRef.current?.focus({ preventScroll: true });
  }, [submitError, submitting]);

  useEffect(() => {
    if (autoFocusTrigger && autoFocusTrigger > 0) {
      inputRef.current?.focus();
    }
  }, [autoFocusTrigger]);

  useEffect(() => {
    if (!value.trim()) {
      setPreview(null);
      return;
    }

    let cancelled = false;
    void loadTaskParser().then(({ parseTask }) => {
      if (!cancelled) {
        setPreview(parseTask(value));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [value]);

  useEffect(() => {
    const warmParser = () => {
      void loadTaskParser();
    };

    const input = inputRef.current;
    input?.addEventListener("focus", warmParser, { once: true });
    return () => {
      input?.removeEventListener("focus", warmParser);
    };
  }, []);

  const submitValue = async (submittedValue: string) => {
    if (disabled || submittingRef.current || !submittedValue.trim()) return;

    submittingRef.current = true;
    const retained = activeSubmissionRef.current;
    const submission =
      retained?.value === submittedValue
        ? retained
        : { value: submittedValue, idempotencyKey: nextSubmissionId() };
    activeSubmissionRef.current = submission;
    setSubmitting(true);
    setSubmitError(null);

    try {
      const { parseTask } = await loadTaskParser();
      const parsed = parseTask(submittedValue);
      // Apply default priority from settings if user didn't specify one.
      if (parsed.priority === null && settings.default_priority !== "none") {
        parsed.priority = PRIORITY_MAP[settings.default_priority] ?? null;
      }
      // Apply default due date if parser found none.
      if (parsed.dueDate === null && defaultDueDate) {
        parsed.dueDate = defaultDueDate;
      }
      const outcome = await onSubmit(parsed, submittedValue, {
        idempotencyKey: submission.idempotencyKey,
      });
      if (outcome && !isTaskMutationApplied(outcome)) {
        setSubmitError(outcome.message);
        requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
        return;
      }

      activeSubmissionRef.current = null;
      if (!controlled) setUncontrolledValue("");
    } catch (error) {
      setSubmitError(taskMutationThrownMessage(error, "The task could not be created."));
      requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitValue(value);
  };

  return (
    <form onSubmit={handleSubmit} className="mb-4" aria-busy={disabled || submitting || undefined}>
      <div className="relative">
        <div className="absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-muted">
          <Plus size={18} aria-hidden="true" />
        </div>
        <input
          ref={inputRef}
          data-autofocus={autoFocus ? "true" : undefined}
          type="text"
          value={value}
          onChange={(e) => {
            const nextValue = e.target.value;
            if (activeSubmissionRef.current?.value !== nextValue) {
              activeSubmissionRef.current = null;
              setSubmitError(null);
            }
            if (!controlled) setUncontrolledValue(nextValue);
            onValueChange?.(nextValue);
          }}
          disabled={disabled || submitting}
          aria-describedby={
            [inputAriaDescribedBy, submitError ? errorId : null].filter(Boolean).join(" ") ||
            undefined
          }
          placeholder={placeholder ?? 'Add a task... (e.g., "buy milk tomorrow p1 #groceries")'}
          className="w-full pl-10 pr-4 py-2.5 border border-border rounded-lg bg-surface text-on-surface placeholder-on-surface-muted focus:outline-none focus:ring-2 focus:ring-focus focus:border-transparent transition-shadow"
        />
      </div>
      <TaskMutationFeedback message={submitError} id={errorId} />
      {submitError && (
        <button
          type="button"
          onClick={() => void submitValue(value)}
          disabled={submitting}
          className="mt-1 rounded-md border border-border px-2.5 py-1 text-xs font-medium text-on-surface-secondary hover:bg-surface-secondary disabled:opacity-50"
        >
          Retry add
        </button>
      )}
      {preview && (
        <div className="flex flex-wrap items-center gap-1.5 mt-1.5 px-1 text-xs">
          <span className="text-on-surface-secondary">{preview.title}</span>
          {preview.priority && (
            <span
              data-testid="task-input-preview-priority"
              className={`${PREVIEW_TOKEN_CLASSES} font-medium`}
            >
              <Flag
                size={10}
                aria-hidden="true"
                className={PRIORITY_DECORATION_CLASSES[preview.priority]}
              />
              P{preview.priority}
            </span>
          )}
          {preview.dueDate && (
            <span data-testid="task-input-preview-due-date" className={PREVIEW_TOKEN_CLASSES}>
              <Calendar size={10} aria-hidden="true" className="text-accent-foreground" />
              {preview.dueDate.toLocaleDateString()}
            </span>
          )}
          {preview.tags.map((tag) => (
            <span key={tag} data-testid="task-input-preview-tag" className={PREVIEW_TOKEN_CLASSES}>
              <Hash size={10} aria-hidden="true" className="text-purple-500" />
              {tag}
            </span>
          ))}
          {preview.project && (
            <span data-testid="task-input-preview-project" className={PREVIEW_TOKEN_CLASSES}>
              <FolderOpen size={10} aria-hidden="true" className="text-success" />
              {preview.project}
            </span>
          )}
          {preview.recurrence && (
            <span
              data-testid="task-input-preview-recurrence"
              className={`${PREVIEW_TOKEN_CLASSES} font-medium`}
            >
              <Repeat size={10} aria-hidden="true" className="text-teal-500" />
              {formatRecurrenceLabel(preview.recurrence)}
            </span>
          )}
          {preview.estimatedMinutes != null && (
            <span
              data-testid="task-input-preview-duration"
              className={`${PREVIEW_TOKEN_CLASSES} font-medium`}
            >
              <Clock size={10} aria-hidden="true" className="text-sky-500" />
              {preview.estimatedMinutes < 60
                ? `${preview.estimatedMinutes}m`
                : `${Math.floor(preview.estimatedMinutes / 60)}h${preview.estimatedMinutes % 60 > 0 ? `${preview.estimatedMinutes % 60}m` : ""}`}
            </span>
          )}
        </div>
      )}
    </form>
  );
}
