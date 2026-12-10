/**
 * Search modal with combobox/listbox semantics and keyboard navigation.
 * Uses the server search endpoint via listTasks with search param.
 */
import { useState, useEffect, useRef, useCallback, useMemo, useId } from "react";
import { Search, X } from "lucide-react";
import type { TaskDto, ProjectDto } from "../api/client";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { useWorkspace } from "../context/WorkspaceContext";
import { listTasks } from "../api/client";
import { calendarDayKey, formatDate } from "../lib/dates";
import { VIEW_HEADING_ID } from "../lib/pageTitle";

interface SearchModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectTask: (id: string) => void;
  page?: boolean;
}

export function SearchModal({ isOpen, onClose, onSelectTask, page = false }: SearchModalProps) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ query: string; tasks: TaskDto[]; error: boolean } | null>(
    null,
  );
  const [selectedIndex, setSelectedIndex] = useState(0);
  const term = query.trim();
  const current = result?.query === term ? result : null;
  const results = current?.tasks ?? [];
  const loading = Boolean(term && !current);
  const [attempt, setAttempt] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const changeQuery = (value: string) => {
    if (value.trim() !== term) setResult(null);
    setQuery(value);
    setSelectedIndex(0);
  };
  const { catalog } = useWorkspace();
  useFocusTrap(dialogRef, isOpen && !page);

  const projectMap = useMemo(() => {
    const map = new Map<string, ProjectDto>();
    for (const p of catalog?.projects ?? []) map.set(p.id, p);
    return map;
  }, [catalog]);

  useEffect(() => {
    if (!isOpen) {
      setQuery("");
      setResult(null);
      setSelectedIndex(0);
    }
  }, [isOpen]);

  // Debounced search
  useEffect(() => {
    if (!isOpen || !term) return;
    const controller = new AbortController();
    const debounce = window.setTimeout(async () => {
      try {
        const response = await listTasks({ search: term, limit: 20 }, controller.signal);
        if (!controller.signal.aborted)
          setResult({ query: term, tasks: response.tasks, error: false });
      } catch {
        if (!controller.signal.aborted) setResult({ query: term, tasks: [], error: true });
      }
    }, 200);
    return () => {
      window.clearTimeout(debounce);
      controller.abort();
    };
  }, [term, isOpen, attempt]);

  useEffect(() => {
    if (!listRef.current) return;
    listRef.current
      .querySelector<HTMLElement>(`[data-index="${selectedIndex}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [selectedIndex]);

  const handleSelect = useCallback(
    (task: TaskDto) => {
      onSelectTask(task.id);
      if (!page) onClose();
    },
    [onSelectTask, onClose, page],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      switch (e.key) {
        case "ArrowDown":
          e.preventDefault();
          setSelectedIndex((i) => Math.max(0, Math.min(i + 1, results.length - 1)));
          break;
        case "ArrowUp":
          e.preventDefault();
          setSelectedIndex((i) => Math.max(i - 1, 0));
          break;
        case "Enter":
          e.preventDefault();
          if (results[selectedIndex]) handleSelect(results[selectedIndex]);
          break;
      }
    },
    [results, selectedIndex, handleSelect],
  );

  if (!isOpen) return null;

  const today = calendarDayKey(new Date().toISOString())!;

  return (
    <div
      className={
        page
          ? "w-full px-6 py-8"
          : "fixed inset-0 z-50 flex items-start justify-center pt-8 md:pt-[15vh] bg-black/50 animate-fade-in"
      }
      role={page ? undefined : "dialog"}
      aria-modal={page ? undefined : true}
      aria-label={page ? undefined : "Search tasks"}
      onClick={page ? undefined : onClose}
    >
      {page && (
        <h1 id={VIEW_HEADING_ID} className="mb-4 text-lg font-semibold">
          Search tasks
        </h1>
      )}
      <div
        ref={dialogRef}
        className={
          page
            ? "w-full max-w-2xl overflow-hidden rounded-lg border border-border bg-surface"
            : "w-full max-w-md mx-3 md:mx-0 bg-surface rounded-xl shadow-2xl overflow-hidden border border-border animate-drop-fade-in"
        }
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(event) => {
          if (!page && event.key === "Escape") {
            event.preventDefault();
            onClose();
          }
        }}
      >
        <div className="flex items-center gap-3 px-4 border-b border-border">
          <Search size={16} className="text-on-surface-muted flex-shrink-0" />
          <input
            ref={inputRef}
            data-autofocus
            type="text"
            value={query}
            onKeyDown={handleKeyDown}
            onChange={(e) => changeQuery(e.target.value)}
            placeholder="Search tasks…"
            className="w-full py-3 bg-transparent text-sm text-on-surface placeholder-on-surface-muted focus:outline-none rounded-sm"
            role="combobox"
            aria-label="Search tasks"
            aria-autocomplete="list"
            aria-controls={`${id}-list`}
            aria-expanded={true}
            aria-activedescendant={
              results[selectedIndex] ? `${id}-result-${selectedIndex}` : undefined
            }
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                changeQuery("");
                inputRef.current?.focus();
              }}
              className="-m-1 flex size-6 shrink-0 items-center justify-center rounded text-on-surface-muted hover:text-on-surface"
            >
              <X size={16} />
            </button>
          )}
        </div>
        <div
          ref={listRef}
          id={`${id}-list`}
          role="listbox"
          aria-label="Search results"
          className="max-h-80 overflow-auto"
        >
          {loading && (
            <p className="px-4 py-3 text-sm text-on-surface-muted" role="status">
              Searching…
            </p>
          )}
          {current?.error && (
            <div className="flex items-center gap-2 px-4 py-3 text-sm text-error">
              <p role="alert">Could not search tasks.</p>
              <button
                type="button"
                className="underline"
                onClick={() => {
                  setResult(null);
                  setAttempt((previous) => previous + 1);
                  inputRef.current?.focus();
                }}
              >
                Retry
              </button>
            </div>
          )}
          {!loading && !current?.error && term && results.length === 0 && (
            <p className="px-4 py-3 text-sm text-on-surface-muted">No results found.</p>
          )}
          {!loading &&
            results.map((task, index) => {
              const project = task.project_id ? projectMap.get(task.project_id) : null;
              const dueDay = task.due_date ? calendarDayKey(task.due_date) : null;
              const isOverdue = dueDay !== null && task.status === "pending" && dueDay < today;
              return (
                <div
                  key={task.id}
                  data-index={index}
                  id={`${id}-result-${index}`}
                  role="option"
                  aria-selected={index === selectedIndex}
                  onClick={() => handleSelect(task)}
                  className={`flex items-center gap-2 px-4 py-2.5 cursor-pointer transition-colors ${
                    index === selectedIndex ? "bg-accent-action/10" : "hover:bg-surface-secondary"
                  }`}
                >
                  <span
                    className={`flex-1 text-sm truncate ${
                      task.status !== "pending"
                        ? "line-through text-on-surface-muted"
                        : "text-on-surface"
                    }`}
                  >
                    {task.title}
                  </span>
                  {project && (
                    <span className="flex items-center gap-1 text-xs text-on-surface-muted flex-shrink-0">
                      <span
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: project.color }}
                      />
                      {project.name}
                    </span>
                  )}
                  {task.due_date && (
                    <span
                      className={`text-xs flex-shrink-0 ${
                        isOverdue ? "text-error font-medium" : "text-on-surface-muted"
                      }`}
                    >
                      {formatDate(task.due_date)}
                    </span>
                  )}
                </div>
              );
            })}
        </div>
      </div>
    </div>
  );
}
