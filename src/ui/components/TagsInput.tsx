import { useState, useRef, useEffect, useCallback } from "react";
import { X } from "lucide-react";
import {
  isTaskMutationApplied,
  isTaskMutationOutcome,
  type TaskMutationOutcome,
} from "../task-mutations.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "./TaskMutationFeedback.js";

interface TagsInputProps {
  value: string[];
  onChange: (
    tags: string[],
  ) => void | TaskMutationOutcome<unknown> | Promise<void | TaskMutationOutcome<unknown>>;
  suggestions?: string[];
  placeholder?: string;
  tagColors?: Record<string, string>;
}

export function TagsInput({
  value,
  onChange,
  suggestions = [],
  placeholder = "Add tag...",
  tagColors = {},
}: TagsInputProps) {
  const [inputValue, setInputValue] = useState("");
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(-1);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!pending && error) inputRef.current?.focus({ preventScroll: true });
  }, [error, pending]);

  const filtered = inputValue.trim()
    ? suggestions.filter(
        (s) => s.toLowerCase().includes(inputValue.toLowerCase()) && !value.includes(s),
      )
    : suggestions.filter((s) => !value.includes(s));

  // Close suggestions on click outside
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const commit = useCallback(
    async (nextTags: string[], failureDraft?: string) => {
      if (pendingRef.current) return;
      pendingRef.current = true;
      setPending(true);
      setError(null);
      if (failureDraft !== undefined) setInputValue(failureDraft);
      try {
        const outcome = await onChange(nextTags);
        if (isTaskMutationOutcome(outcome) && !isTaskMutationApplied(outcome)) {
          setError(outcome.message);
          requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
          return;
        }
        if (failureDraft !== undefined) setInputValue("");
        setHighlightIndex(-1);
        inputRef.current?.focus();
      } catch (caught) {
        setError(taskMutationThrownMessage(caught, "The labels could not be updated."));
        requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
      } finally {
        pendingRef.current = false;
        setPending(false);
      }
    },
    [onChange],
  );

  const addTag = useCallback(
    (tag: string) => {
      const trimmed = tag.trim().toLowerCase();
      if (!trimmed || value.includes(trimmed)) {
        setInputValue("");
        setHighlightIndex(-1);
        return;
      }
      void commit([...value, trimmed], tag);
    },
    [value, commit],
  );

  const removeTag = useCallback(
    (tag: string) => {
      void commit(value.filter((candidate) => candidate !== tag));
    },
    [value, commit],
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      if (highlightIndex >= 0 && highlightIndex < filtered.length) {
        addTag(filtered[highlightIndex]);
      } else if (inputValue.trim()) {
        addTag(inputValue);
      }
    } else if (e.key === "Backspace" && !inputValue && value.length > 0) {
      removeTag(value[value.length - 1]);
    } else if (e.key === "Escape") {
      setShowSuggestions(false);
      setHighlightIndex(-1);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightIndex((prev) => Math.min(prev + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightIndex((prev) => Math.max(prev - 1, -1));
    }
  };

  return (
    <div ref={containerRef} className="relative" aria-busy={pending || undefined}>
      <div className="flex flex-wrap gap-1.5 items-center p-1.5 bg-surface-secondary border border-border rounded-md min-h-[34px]">
        {value.map((tag) => {
          const color = tagColors[tag];
          return (
            <span
              key={tag}
              className="inline-flex items-center gap-1 rounded-full border border-accent-action bg-surface-tertiary px-2 py-0.5 font-mono text-xs text-on-surface-secondary"
            >
              {color && (
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: color }}
                />
              )}
              {tag}
              <button
                type="button"
                onClick={() => removeTag(tag)}
                disabled={pending}
                className="rounded text-on-surface-secondary transition-colors hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                aria-label={`Remove tag ${tag}`}
              >
                <X size={10} />
              </button>
            </span>
          );
        })}
        <input
          ref={inputRef}
          type="text"
          value={inputValue}
          disabled={pending}
          onChange={(e) => {
            setInputValue(e.target.value);
            setShowSuggestions(true);
            setHighlightIndex(-1);
          }}
          onFocus={() => setShowSuggestions(true)}
          onKeyDown={handleKeyDown}
          placeholder={value.length === 0 ? placeholder : ""}
          aria-label="Add tag"
          className="flex-1 min-w-[80px] text-sm bg-transparent border-none outline-none text-on-surface placeholder-on-surface-muted/50"
        />
      </div>

      <TaskMutationFeedback message={error} />

      {/* Suggestions dropdown */}
      {showSuggestions && filtered.length > 0 && (
        <div className="absolute z-50 mt-1 w-full bg-surface border border-border rounded-md shadow-lg max-h-32 overflow-auto">
          {filtered.slice(0, 10).map((suggestion, i) => (
            <button
              key={suggestion}
              onClick={() => addTag(suggestion)}
              disabled={pending}
              className={`w-full text-left px-3 py-1.5 text-sm transition-colors ${
                i === highlightIndex
                  ? "bg-accent-action/10 text-accent-foreground"
                  : "text-on-surface-secondary hover:bg-surface-secondary"
              }`}
            >
              {suggestion}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
