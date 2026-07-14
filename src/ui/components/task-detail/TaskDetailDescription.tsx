import { useState, useEffect, useRef } from "react";
import { Pencil } from "lucide-react";
import { MarkdownMessage } from "../chat/MarkdownMessage.js";
import type { Task } from "../../../core/types.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../../task-mutations.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "../TaskMutationFeedback.js";

interface TaskDetailDescriptionProps {
  description: string | null;
  onDescriptionChange: (description: string | null) => Promise<TaskMutationOutcome<Task>>;
  taskId: string;
}

export function TaskDetailDescription({
  description,
  onDescriptionChange,
  taskId,
}: TaskDetailDescriptionProps) {
  const [localDescription, setLocalDescription] = useState(description ?? "");
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const pendingRef = useRef(false);
  const scopedTaskIdRef = useRef(taskId);
  const committedDescriptionRef = useRef(description ?? "");

  // A task identity change owns a new editor workflow. Same-task refreshes only
  // synchronize the committed field while this editor is clean and idle.
  useEffect(() => {
    const nextDescription = description ?? "";
    if (scopedTaskIdRef.current !== taskId) {
      scopedTaskIdRef.current = taskId;
      committedDescriptionRef.current = nextDescription;
      pendingRef.current = false;
      setLocalDescription(nextDescription);
      setEditing(false);
      setPending(false);
      setError(null);
      return;
    }

    if (!pendingRef.current) {
      const previousCommitted = committedDescriptionRef.current;
      committedDescriptionRef.current = nextDescription;
      setLocalDescription((current) => (current === previousCommitted ? nextDescription : current));
    }
  }, [taskId, description, pending]);

  const handleBlur = async () => {
    const newDesc = localDescription || null;
    if (newDesc === description) {
      setEditing(false);
      return;
    }
    if (pendingRef.current) return;
    const requestTaskId = taskId;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    try {
      const outcome = await onDescriptionChange(newDesc);
      if (scopedTaskIdRef.current !== requestTaskId) return;
      if (isTaskMutationApplied(outcome)) setEditing(false);
      else {
        setError(outcome.message);
        requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }));
      }
    } catch (caught) {
      if (scopedTaskIdRef.current !== requestTaskId) return;
      setError(taskMutationThrownMessage(caught, "The description could not be saved."));
      requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }));
    } finally {
      if (scopedTaskIdRef.current === requestTaskId) {
        pendingRef.current = false;
        setPending(false);
      }
    }
  };

  const startEditing = () => setEditing(true);
  const shellClass = "min-h-[88px] rounded-xl border border-transparent px-0 py-2";

  return (
    <div className="relative group/desc">
      {editing ? (
        <div className={shellClass}>
          <textarea
            ref={textareaRef}
            aria-label="Description"
            value={localDescription}
            onChange={(e) => setLocalDescription(e.target.value)}
            onBlur={() => void handleBlur()}
            disabled={pending}
            aria-describedby={error ? `description-error-${taskId}` : undefined}
            autoFocus
            placeholder="Add a description..."
            className="block min-h-[56px] w-full resize-none border-none bg-transparent p-0 text-sm leading-6 text-on-surface placeholder-on-surface-muted focus:outline-none focus:ring-0"
          />
        </div>
      ) : localDescription ? (
        <div
          className={`${shellClass} prose-sm min-h-[88px] cursor-text text-sm text-on-surface`}
          onClick={startEditing}
        >
          <MarkdownMessage content={localDescription} />
        </div>
      ) : (
        <div
          role="button"
          tabIndex={0}
          aria-label="Description"
          onClick={startEditing}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              startEditing();
            }
          }}
          className={`${shellClass} w-full cursor-text text-left text-sm leading-6 text-on-surface-muted outline-none`}
        >
          <span>Add a description...</span>
        </div>
      )}
      <TaskMutationFeedback message={error} id={`description-error-${taskId}`} />
      {!editing && localDescription && (
        <button
          onClick={startEditing}
          className="absolute top-0 right-0 p-1 rounded-md text-on-surface-muted hover:text-on-surface hover:bg-surface-tertiary opacity-0 group-hover/desc:opacity-100 transition-opacity"
          title="Edit description"
        >
          <Pencil size={14} />
        </button>
      )}
    </div>
  );
}
