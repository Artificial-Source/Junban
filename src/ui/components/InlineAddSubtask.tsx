import { useEffect, useId, useState, useRef } from "react";
import { Plus } from "lucide-react";
import type { Task } from "../../core/types.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../task-mutations.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "./TaskMutationFeedback.js";

interface InlineAddSubtaskProps {
  parentId: string;
  parentTitle: string;
  depth: number;
  onAdd: (parentId: string, title: string) => Promise<TaskMutationOutcome<Task>>;
}

export function InlineAddSubtask({ parentId, parentTitle, depth, onAdd }: InlineAddSubtaskProps) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();

  useEffect(() => {
    if (!pending && error) inputRef.current?.focus({ preventScroll: true });
  }, [error, pending]);

  const indentPadding = { paddingLeft: `${depth * 1.5 + 0.75}rem` };

  const handleSubmit = async () => {
    const trimmed = value.trim();
    if (!trimmed) {
      setEditing(false);
      return;
    }
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    try {
      const outcome = await onAdd(parentId, trimmed);
      if (isTaskMutationApplied(outcome)) {
        setValue("");
        setEditing(false);
      } else {
        setError(outcome.message);
        requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
      }
    } catch (caught) {
      setError(taskMutationThrownMessage(caught, "The sub-task could not be added."));
      requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  if (!editing) {
    return (
      <button
        type="button"
        aria-label={`Add sub-task under ${parentTitle}`}
        onClick={() => {
          setEditing(true);
          setTimeout(() => inputRef.current?.focus(), 0);
        }}
        style={indentPadding}
        className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-on-surface-muted hover:text-accent-foreground-hover transition-colors w-full text-left"
      >
        <Plus size={12} />
        Add sub-task
      </button>
    );
  }

  return (
    <div style={indentPadding} className="flex items-center gap-2 px-3 py-1.5">
      <div className="w-4 h-4 rounded-full border-2 border-on-surface-muted/40 flex-shrink-0" />
      <label htmlFor={inputId} className="sr-only">
        New sub-task title under {parentTitle}
      </label>
      <input
        id={inputId}
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void handleSubmit();
          if (e.key === "Escape" && !pending) {
            setValue("");
            setEditing(false);
          }
        }}
        onBlur={() => void handleSubmit()}
        disabled={pending}
        aria-describedby={error ? `inline-subtask-error-${parentId}` : undefined}
        placeholder="Sub-task title..."
        autoFocus
        className="flex-1 text-sm bg-transparent border-none outline-none text-on-surface placeholder-on-surface-muted/50"
      />
      <TaskMutationFeedback message={error} id={`inline-subtask-error-${parentId}`} />
    </div>
  );
}
