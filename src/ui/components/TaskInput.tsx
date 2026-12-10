// Keep the prepared draft until its operation is confirmed, including when the response is lost.

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Plus } from "lucide-react";
import { ApiError } from "../api/client";
import type { ProjectDto } from "../api/types";
import { useWorkspace } from "../context/WorkspaceContext";
import { useFormDraft } from "../context/FormDrafts";
import { useQuickEntryPreview } from "../hooks/useQuickEntryPreview";
import { useTaskMutations, type PreparedCapture } from "../hooks/useTaskMutations";
import { formatMutationError, UNCONFIRMED_SAVE, useSaveRecovery } from "../hooks/useMutations";
import type { AppRoute } from "../hooks/useRouting";
import { QUICK_ENTRY_EXAMPLES } from "../lib/quickEntryExamples";
import { GettingStarted } from "./GettingStarted";
import {
  keepQuickEntryWords,
  QuickEntryPreview,
  quickEntryCatalogError,
} from "./QuickEntryPreview";

interface TaskInputProps {
  origin?: AppRoute | null;
  draftKey?: string;
  projectDefault?: ProjectDto | null;
  ownerDate?: string | null;
  todayDefault?: boolean;
  autoFocusTrigger?: number;
  active?: boolean;
  disabled?: boolean;
  showExamples?: boolean;
  firstRun?: boolean;
  onOpenAiSettings?: () => void;
  onBusyChange?: (busy: boolean) => void;
  onAdded?: () => void;
  onCheckList?: () => void;
}

const emptyCapture = {
  value: "",
  prepared: null as PreparedCapture | null,
  operationId: null as string | null,
  adding: false,
  checkFirst: false,
  error: null as string | null,
};

const REVIEW_HINT = "Check the details, then press Enter or Add task again.";

function captureError(error: unknown) {
  // The owner refuses to date a task on a day other than the one the details were shown for.
  return error instanceof ApiError && error.fields?.expected_as_of_date
    ? `The date changed before this was saved. ${REVIEW_HINT}`
    : formatMutationError(error);
}

export function TaskInput({
  origin = null,
  draftKey,
  projectDefault = null,
  ownerDate = null,
  todayDefault = false,
  autoFocusTrigger,
  active = true,
  disabled = false,
  showExamples = false,
  firstRun = false,
  onOpenAiSettings,
  onBusyChange,
  onAdded,
  onCheckList,
}: TaskInputProps) {
  const {
    catalog,
    mutationOperations,
    showGettingStarted,
    dismissGettingStarted,
    refreshTaskViews,
  } = useWorkspace();
  const { prepareCapture } = useTaskMutations();
  const slot = draftKey ?? projectDefault?.id ?? origin?.name ?? "inline";
  const [draft, setDraft] = useFormDraft(
    `capture:${slot}`,
    emptyCapture,
    (d) => d.adding || !!d.prepared,
  );
  const { value, operationId, prepared, adding, error } = draft;
  const unconfirmed = prepared ? operationId : null;
  const [composing, setComposing] = useState(false);
  // The text whose details the user was asked to review instead of saving on the first Enter.
  const [reviewText, setReviewText] = useState<string | null>(null);
  const setError = (message: string | null) => setDraft((d) => ({ ...d, error: message }));
  const inputRef = useRef<HTMLInputElement>(null);
  const textRef = useRef(value);
  useLayoutEffect(() => {
    textRef.current = value;
  }, [value]);
  const version = useRef(0);
  const isComposing = useRef(false);
  const submitting = useRef(false);
  const id = useId();
  const previewDay = todayDefault ? ownerDate : undefined;
  const { visible, read, invalidate } = useQuickEntryPreview(
    value,
    composing || !active || adding || !!unconfirmed,
    previewDay,
  );
  const preview = visible && "parsed" in visible ? visible : null;
  const current = preview?.input === value && !!value.trim() && !composing ? preview : null;
  const projects = catalog?.projects ?? [];
  const tags = catalog?.tags ?? [];
  const canRetry = !!unconfirmed && mutationOperations[unconfirmed]?.canRetry === true;
  const canChooseExample = !value && !adding && !unconfirmed && !disabled;
  const catalogError = current
    ? quickEntryCatalogError(current.parsed, projects, tags, !!catalog)
    : null;
  const previewError =
    !composing && visible?.input === value && "error" in visible ? visible.error : null;
  const message =
    error ??
    (unconfirmed
      ? UNCONFIRMED_SAVE
      : draft.checkFirst
        ? "Couldn’t confirm the save. Check your list before adding again."
        : (previewError ?? catalogError));
  const hint = !message && reviewText === value ? REVIEW_HINT : null;

  useEffect(() => {
    if (active && (autoFocusTrigger ?? 0) > 0) inputRef.current?.focus();
  }, [active, autoFocusTrigger]);
  useLayoutEffect(
    () => () => {
      version.current++;
      invalidate();
    },
    [active, slot, previewDay, invalidate],
  );
  useSaveRecovery(
    unconfirmed ? mutationOperations[unconfirmed] : undefined,
    !!unconfirmed && !adding,
    () => {
      // A tag may precede the task. Resume from its receipt without another POST.
      if (prepared && !submitting.current) void save(prepared);
    },
    () => {
      if (unconfirmed) expire(unconfirmed);
    },
  );

  function expire(id: string) {
    setDraft((d) =>
      d.operationId === id && !d.checkFirst
        ? { ...emptyCapture, operationId: id, value: d.value, checkFirst: true }
        : d,
    );
  }

  function saved() {
    invalidate();
    if (showGettingStarted) dismissGettingStarted();
    if (inputRef.current && active) {
      if (onAdded) onAdded();
      else inputRef.current.focus();
    }
  }

  function update(text: string) {
    if (textRef.current === text) return;
    version.current++;
    invalidate();
    textRef.current = text;
    setDraft(text ? { ...emptyCapture, value: text } : emptyCapture);
  }

  function fillExample(text: string) {
    if (textRef.current || !canChooseExample) return;
    update(text);
    inputRef.current?.focus();
  }

  async function save(change: PreparedCapture) {
    submitting.current = true;
    setDraft((d) => ({
      ...d,
      operationId: d.prepared === change ? d.operationId : null,
      prepared: change,
      adding: true,
      error: null,
      checkFirst: false,
    }));
    onBusyChange?.(true);
    try {
      const result = await change.save();
      if (result.status === "unconfirmed") {
        setDraft((d) =>
          d.prepared === change ? { ...d, operationId: result.operationId, adding: false } : d,
        );
      } else if (result.status === "rejected") {
        setDraft((d) =>
          d.prepared === change
            ? { ...emptyCapture, value: d.value, error: captureError(result.error) }
            : d,
        );
      } else {
        // A streamed confirmation may have already settled this draft.
        setDraft((d) => (d.prepared === change ? emptyCapture : d));
      }
    } finally {
      submitting.current = false;
      onBusyChange?.(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !active ||
      disabled ||
      adding ||
      submitting.current ||
      isComposing.current ||
      !textRef.current.trim()
    )
      return;
    if (unconfirmed && !canRetry) return;
    submitting.current = true;
    setError(null);
    setReviewText(null);
    const requestedVersion = version.current;
    const text = textRef.current;
    try {
      let change = prepared;
      if (!change) {
        // The draft may have remained open past midnight without a list refresh.
        const scheduled = current?.parsed.due_date || current?.parsed.deadline;
        const fresh = todayDefault || !!scheduled;
        const result = fresh ? await read(text, true) : (current ?? (await read(text)));
        if (
          !result ||
          requestedVersion !== version.current ||
          isComposing.current ||
          !inputRef.current
        )
          return;
        if ("error" in result) {
          setError(result.error);
          inputRef.current.focus();
          return;
        }
        const parsed = result.parsed;
        const asOf = parsed.as_of_date ?? ownerDate;
        const effectiveDue = todayDefault ? asOf : null;
        if (
          parsed.tokens?.length &&
          (!current ||
            parsed.as_of_date !== current.parsed.as_of_date ||
            parsed.due_date !== current.parsed.due_date ||
            parsed.due_time?.time !== current.parsed.due_time?.time ||
            parsed.due_time?.time_zone !== current.parsed.due_time?.time_zone ||
            parsed.deadline !== current.parsed.deadline)
        ) {
          // The first gesture may fetch a preview, but must not save unreviewed metadata.
          setReviewText(text);
          return;
        }
        const invalid = quickEntryCatalogError(parsed, projects, tags, !!catalog);
        if (invalid) {
          setError(invalid);
          inputRef.current.focus();
          return;
        }
        if (todayDefault && !parsed.due_date && !effectiveDue) {
          setError("Couldn’t check today’s date. Try again when your tasks load.");
          return;
        }
        change = prepareCapture(
          {
            input: text,
            ...(todayDefault ? { today_default: true } : {}),
            ...(projectDefault ? { project_id: projectDefault.id } : {}),
            ...(fresh && parsed.as_of_date ? { expected_as_of_date: parsed.as_of_date } : {}),
          },
          origin,
          asOf,
          {
            onDispatch: (id) => setDraft((d) => (d.adding ? { ...d, operationId: id } : d)),
            onTaskSaved: (id) => {
              let matched = false;
              setDraft((d) => {
                if (d.operationId !== id) return d;
                matched = true;
                return emptyCapture;
              });
              if (matched && requestedVersion === version.current) saved();
            },
            onExpired: expire,
          },
        );
      }
      await save(change);
    } finally {
      submitting.current = false;
    }
  }

  return (
    <>
      {firstRun && showGettingStarted && onOpenAiSettings && (
        <GettingStarted
          onOpenAiSettings={onOpenAiSettings}
          canChooseExample={canChooseExample}
          onChooseExample={fillExample}
          onDismiss={() => {
            dismissGettingStarted();
            inputRef.current?.focus();
          }}
        />
      )}
      <form
        method="post"
        className="mb-4"
        onSubmit={(event) => void handleSubmit(event)}
        aria-label="Add a task"
      >
        <label htmlFor={id} className="mb-1 block text-xs font-medium text-on-surface-secondary">
          Task
        </label>
        <div className="flex flex-wrap items-stretch gap-2">
          <div className="relative min-w-0 flex-1">
            <Plus
              size={18}
              className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-on-surface-muted"
              aria-hidden="true"
            />
            <input
              ref={inputRef}
              id={id}
              data-autofocus
              name="task"
              type="text"
              autoComplete="off"
              enterKeyHint="done"
              value={value}
              onChange={(event) => update(event.currentTarget.value)}
              onCompositionStart={() => {
                isComposing.current = true;
                setComposing(true);
                version.current++;
                invalidate();
              }}
              onCompositionEnd={(event) => {
                isComposing.current = false;
                setComposing(false);
                update(event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  (isComposing.current ||
                    event.nativeEvent.isComposing ||
                    event.nativeEvent.keyCode === 229 ||
                    event.repeat)
                )
                  event.preventDefault();
              }}
              readOnly={disabled || adding || !!unconfirmed}
              aria-describedby={message ? `${id}-message` : hint ? `${id}-hint` : undefined}
              aria-invalid={previewError || catalogError ? true : undefined}
              placeholder="What needs doing?"
              className="w-full min-h-[44px] rounded-lg border border-border bg-surface py-2.5 ps-10 pe-3 text-on-surface placeholder-on-surface-muted focus:outline-none focus:ring-2 focus:ring-focus"
            />
          </div>
          <button
            type="submit"
            aria-busy={adding || undefined}
            disabled={
              disabled || adding || composing || !value.trim() || (!!unconfirmed && !canRetry)
            }
            className="min-h-[44px] rounded-md bg-accent-action px-3 text-sm font-medium text-on-accent-action hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 disabled:opacity-50"
          >
            {adding ? "Adding…" : unconfirmed && canRetry ? "Retry same change" : "Add task"}
          </button>
        </div>
        {preview && value.trim() && (
          <QuickEntryPreview
            input={preview.input}
            parsed={preview.parsed}
            dueDefault={todayDefault ? (preview.parsed.as_of_date ?? ownerDate) : null}
            projectDefault={projectDefault}
            projects={projects}
            tags={tags}
            catalogReady={!!catalog}
            disabled={disabled || adding || !!unconfirmed}
            stale={!current}
            onSelect={({ start, end }) => {
              inputRef.current?.focus();
              inputRef.current?.setSelectionRange(start, end);
            }}
            onKeep={(tokens) => {
              update(keepQuickEntryWords(textRef.current, tokens));
              inputRef.current?.focus();
            }}
          />
        )}
        {/* Rendered before it has text so screen readers announce the hint when it appears. */}
        <div role="status" aria-live="polite">
          {hint && (
            <p id={`${id}-hint`} className="mt-2 text-xs text-on-surface-secondary">
              {hint}
            </p>
          )}
        </div>
        {message && (
          <p
            id={`${id}-message`}
            role={error || unconfirmed || draft.checkFirst ? "alert" : undefined}
            className="mt-2 text-xs text-error"
          >
            {message}
          </p>
        )}
        {(unconfirmed || draft.checkFirst) && (
          <button
            type="button"
            className="min-h-11 rounded px-2 text-xs text-accent-foreground underline focus-visible:ring-2 focus-visible:ring-focus md:min-h-8"
            disabled={adding}
            onClick={() => {
              void refreshTaskViews().catch(() =>
                setError("Couldn’t refresh the list. Check it before adding again."),
              );
              onCheckList?.();
            }}
          >
            Check the list
          </button>
        )}
        {showExamples && (
          <div className="mt-2 flex flex-wrap gap-2">
            {QUICK_ENTRY_EXAMPLES.map((example) => (
              <button
                key={example}
                type="button"
                disabled={!canChooseExample}
                onClick={() => fillExample(example)}
                className="min-h-[44px] rounded-md border border-border bg-surface-secondary px-2 text-start font-mono text-xs text-on-surface-secondary hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50 md:min-h-7"
              >
                {example}
              </button>
            ))}
          </div>
        )}
      </form>
    </>
  );
}
