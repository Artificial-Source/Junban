/**
 * Full Phase 2 Task Detail Panel.
 * Preserves the legacy panel layout: title, description (Markdown), priority,
 * due date, deadline, someday, estimate/actual, dread, project, section,
 * parent/subtasks, tags, recurrence rule (text only), status, relations,
 * comments, paged activity, and undo.
 *
 * Reminders, recurrence generation controls, timeblocking, and planning
 * fields are absent until their owning phases.
 */
import { useState, useEffect, useRef, lazy, Suspense } from "react";
import {
  X,
  Trash2,
  Inbox as InboxIcon,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Plus,
  Undo2,
  Clock,
  Flag,
  Calendar,
  Tag as TagIcon,
} from "lucide-react";
import type { TaskDto, TagDto, CommentDto, TaskActivityDto } from "../api/client";
import { calendarDayKey, formatRelativeDate } from "../lib/dates";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { useTaskMutations } from "../hooks/useTaskMutations";
import { useComments, useRelations, useTaskActivity } from "../hooks/useTaskDetail";
import { useWorkspace } from "../context/WorkspaceContext";
import { TaskMutationFeedback } from "./TaskMutationFeedback";
import {
  createComment as createCommentApi,
  patchComment as patchCommentApi,
  deleteComment as deleteCommentApi,
  generateOperationId,
} from "../api/client";

// Lazy-load Markdown renderer to keep default bundle smaller.
const MarkdownPreview = lazy(() =>
  import("./MarkdownPreview").then((m) => ({ default: m.MarkdownPreview })),
);

interface TaskDetailPanelProps {
  task: TaskDto;
  allTasks: TaskDto[];
  onClose: () => void;
  onOpenFullPage: (taskId: string) => void;
  onNavigatePrev?: () => void;
  onNavigateNext?: () => void;
  hasPrev?: boolean;
  hasNext?: boolean;
}

export function TaskDetailPanel({
  task,
  allTasks,
  onClose,
  onOpenFullPage,
  onNavigatePrev,
  onNavigateNext,
  hasPrev,
  hasNext,
}: TaskDetailPanelProps) {
  const { catalog, mutationPhase, mutationError, undo, canUndo, undoStack } = useWorkspace();
  const { patchTask, deleteTask, completeTask, uncompleteTask, cancelTask, reopenTask } =
    useTaskMutations();
  const { comments, loading: commentsLoading, reload: reloadComments } = useComments(task.id);
  const { blocks, blockedBy } = useRelations(task.id);
  const { activity } = useTaskActivity(task.id);

  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description);
  const [editingDescription, setEditingDescription] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"comments" | "activity">("comments");
  const [newComment, setNewComment] = useState("");

  const titleRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, true);

  const project = catalog?.projects.find((p) => p.id === task.project_id) ?? null;
  const section = catalog?.sections.find((s) => s.id === task.section_id) ?? null;
  const taskTags = (catalog?.tags ?? []).filter((t) => task.tag_ids.includes(t.id));
  const subtasks = allTasks.filter((t) => t.parent_id === task.id);
  const parent = task.parent_id ? allTasks.find((t) => t.id === task.parent_id) : null;

  // Sync state when task identity changes
  useEffect(() => {
    setTitle(task.title);
    setDescription(task.description);
    setError(null);
    setEditingDescription(false);
  }, [task.id, task.title, task.description]);

  const dueDay = task.due_date ? calendarDayKey(task.due_date) : null;
  const today = calendarDayKey(new Date().toISOString()) ?? "";
  const isOverdue = dueDay !== null && task.status === "pending" && dueDay < today;
  const isCompleted = task.status === "completed";
  const isCancelled = task.status === "cancelled";

  const handleSave = async (field: string, value: unknown) => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const result = await patchTask(task.id, { [field]: value } as Record<
        string,
        unknown
      > as Parameters<typeof patchTask>[1]);
      if (!result) setError("Could not save changes.");
    } catch {
      setError("Could not save changes.");
    } finally {
      setPending(false);
    }
  };

  const handleDelete = async () => {
    if (pending) return;
    if (!confirm(`Delete "${task.title}"? This cannot be undone from the sidebar.`)) return;
    setPending(true);
    try {
      const result = await deleteTask(task.id);
      if (result) onClose();
      else setError("Could not delete the task.");
    } finally {
      setPending(false);
    }
  };

  const handleToggleComplete = async () => {
    if (pending) return;
    setPending(true);
    try {
      const result = isCompleted ? await uncompleteTask(task.id) : await completeTask(task.id);
      if (!result) setError("Could not update the task.");
    } finally {
      setPending(false);
    }
  };

  const handleAddComment = async () => {
    if (!newComment.trim() || pending) return;
    setPending(true);
    try {
      // Comments are created via the API directly
      const opId = generateOperationId();
      await createCommentApi(task.id, { content: newComment.trim() }, opId);
      setNewComment("");
      void reloadComments();
    } catch {
      setError("Could not add comment.");
    } finally {
      setPending(false);
    }
  };

  const projectName = project?.name ?? "Inbox";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-label={`Task: ${task.title}`}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="w-full max-w-2xl mx-4 bg-surface rounded-xl shadow-2xl border border-border animate-scale-fade-in overflow-hidden max-h-[calc(100dvh-4rem)] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-3 md:px-6">
          <span className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-on-surface-muted">
            {project ? (
              <>
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-full flex-shrink-0"
                  style={{ backgroundColor: project.color }}
                />
                <span className="truncate">{projectName}</span>
                {section && <span className="text-on-surface-muted">/ {section.name}</span>}
              </>
            ) : (
              <>
                <InboxIcon size={12} className="shrink-0" />
                <span className="truncate">Inbox</span>
              </>
            )}
          </span>
          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            {onNavigatePrev && hasPrev && (
              <button
                onClick={onNavigatePrev}
                aria-label="Previous task"
                className="min-h-7 min-w-7 rounded-md p-2 text-on-surface-muted hover:bg-surface-tertiary hover:text-on-surface"
              >
                <ChevronLeft size={16} />
              </button>
            )}
            {onNavigateNext && hasNext && (
              <button
                onClick={onNavigateNext}
                aria-label="Next task"
                className="min-h-7 min-w-7 rounded-md p-2 text-on-surface-muted hover:bg-surface-tertiary hover:text-on-surface"
              >
                <ChevronRight size={16} />
              </button>
            )}
            <button
              onClick={() => onOpenFullPage(task.id)}
              aria-label="Open full page"
              className="min-h-7 min-w-7 rounded-md p-2 text-on-surface-muted hover:bg-surface-tertiary hover:text-on-surface"
            >
              <ExternalLink size={16} />
            </button>
            <button
              onClick={onClose}
              aria-label="Close task details"
              className="min-h-7 min-w-7 rounded-md p-2 text-on-surface-muted hover:bg-surface-tertiary hover:text-on-surface"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Content */}
        <div className="overflow-y-auto px-5 pb-5 pt-4 flex-1">
          {/* Completion toggle + Title */}
          <div className="flex items-start gap-3 mb-4">
            <button
              type="button"
              onClick={() => void handleToggleComplete()}
              disabled={pending || isCancelled}
              aria-label={
                isCompleted ? `Mark task incomplete: ${task.title}` : `Complete task: ${task.title}`
              }
              className={`mt-1 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full border-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-60 ${
                isCompleted
                  ? "bg-success border-success"
                  : "border-accent-action hover:bg-accent-action/10"
              }`}
            >
              {isCompleted && (
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  className="text-surface"
                >
                  <path
                    d="M5 13l4 4L19 7"
                    stroke="currentColor"
                    strokeWidth={3}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </button>
            <div className="flex-1 min-w-0">
              <input
                ref={titleRef}
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                onBlur={() => title !== task.title && void handleSave("title", title.trim())}
                disabled={pending}
                aria-label="Task title"
                className={`w-full text-base font-medium bg-transparent border-none outline-none text-on-surface focus:ring-0 ${
                  isCompleted || isCancelled ? "line-through text-on-surface-muted" : ""
                }`}
              />
              {task.due_date && (
                <p
                  className={`text-xs flex items-center gap-1 mt-1 ${isOverdue ? "text-error font-medium" : "text-on-surface-muted"}`}
                >
                  <Calendar size={11} />
                  Due: {formatRelativeDate(task.due_date)}
                </p>
              )}
            </div>
          </div>

          {/* Description (Markdown) */}
          <div className="mb-4">
            <label className="block text-xs font-semibold text-on-surface-muted uppercase tracking-wider mb-1">
              Description
            </label>
            {editingDescription ? (
              <div>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  disabled={pending}
                  rows={5}
                  className="w-full px-3 py-2 border border-border rounded-lg bg-surface text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-focus resize-y"
                  aria-label="Edit description"
                  placeholder="Add a description… (Markdown supported)"
                />
                <div className="mt-1 flex gap-2">
                  <button
                    onClick={() => {
                      void handleSave("description", description);
                      setEditingDescription(false);
                    }}
                    disabled={pending}
                    className="rounded-md bg-accent-action px-3 py-1 text-xs text-on-accent-action disabled:opacity-50"
                  >
                    Save
                  </button>
                  <button
                    onClick={() => {
                      setDescription(task.description);
                      setEditingDescription(false);
                    }}
                    className="rounded-md border border-border px-3 py-1 text-xs text-on-surface-secondary"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div
                onClick={() => setEditingDescription(true)}
                className="cursor-text rounded-lg border border-border/50 p-3 text-sm text-on-surface hover:border-border transition-colors min-h-[60px]"
              >
                {task.description ? (
                  <Suspense fallback={<span className="text-on-surface-muted">Loading…</span>}>
                    <MarkdownPreview content={task.description} />
                  </Suspense>
                ) : (
                  <span className="text-on-surface-muted">Add a description…</span>
                )}
              </div>
            )}
          </div>

          {/* Metadata grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
            {/* Priority */}
            <DetailField label="Priority" icon={<Flag size={12} />}>
              <select
                value={task.priority ?? ""}
                onChange={(e) => {
                  const val = e.target.value ? parseInt(e.target.value, 10) : null;
                  void handleSave("priority", val);
                }}
                disabled={pending}
                className="w-full px-3 py-2 border border-border rounded-lg bg-surface text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-focus"
              >
                <option value="">None</option>
                <option value="1">P1 — Urgent</option>
                <option value="2">P2 — High</option>
                <option value="3">P3 — Medium</option>
                <option value="4">P4 — Low</option>
              </select>
            </DetailField>

            {/* Due date */}
            <DetailField label="Due Date" icon={<Calendar size={12} />}>
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={task.due_date ?? ""}
                  onChange={(e) => void handleSave("due_date", e.target.value || null)}
                  disabled={pending}
                  className="flex-1 px-3 py-2 border border-border rounded-lg bg-surface text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-focus"
                />
                {task.due_date && (
                  <button
                    onClick={() => void handleSave("due_date", null)}
                    disabled={pending}
                    aria-label="Clear due date"
                    className="px-2 py-2 text-xs text-on-surface-muted hover:text-on-surface border border-border rounded-lg"
                  >
                    Clear
                  </button>
                )}
              </div>
            </DetailField>

            {/* Deadline */}
            <DetailField label="Deadline" icon={<Clock size={12} />}>
              <input
                type="datetime-local"
                value={task.deadline ? task.deadline.slice(0, 16) : ""}
                onChange={(e) =>
                  void handleSave(
                    "deadline",
                    e.target.value ? new Date(e.target.value).toISOString() : null,
                  )
                }
                disabled={pending}
                className="w-full px-3 py-2 border border-border rounded-lg bg-surface text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-focus"
              />
            </DetailField>

            {/* Someday */}
            <DetailField label="Someday" icon={<Clock size={12} />}>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={task.someday}
                  onChange={(e) => void handleSave("someday", e.target.checked)}
                  disabled={pending}
                  className="h-4 w-4 rounded border-border"
                />
                <span className="text-sm text-on-surface">Park in Someday / Maybe</span>
              </label>
            </DetailField>

            {/* Estimated minutes */}
            <DetailField label="Estimated (min)">
              <input
                type="number"
                min={1}
                value={task.estimated_minutes ?? ""}
                onChange={(e) =>
                  void handleSave(
                    "estimated_minutes",
                    e.target.value ? parseInt(e.target.value, 10) : null,
                  )
                }
                disabled={pending}
                className="w-full px-3 py-2 border border-border rounded-lg bg-surface text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-focus"
              />
            </DetailField>

            {/* Actual minutes */}
            <DetailField label="Actual (min)">
              <input
                type="number"
                min={0}
                value={task.actual_minutes ?? ""}
                onChange={(e) =>
                  void handleSave(
                    "actual_minutes",
                    e.target.value ? parseInt(e.target.value, 10) : null,
                  )
                }
                disabled={pending}
                className="w-full px-3 py-2 border border-border rounded-lg bg-surface text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-focus"
              />
            </DetailField>

            {/* Dread level */}
            <DetailField label="Dread (1-5)">
              <select
                value={task.dread ?? ""}
                onChange={(e) =>
                  void handleSave("dread", e.target.value ? parseInt(e.target.value, 10) : null)
                }
                disabled={pending}
                className="w-full px-3 py-2 border border-border rounded-lg bg-surface text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-focus"
              >
                <option value="">None</option>
                <option value="1">1 — Low</option>
                <option value="2">2</option>
                <option value="3">3 — Medium</option>
                <option value="4">4</option>
                <option value="5">5 — High</option>
              </select>
            </DetailField>

            {/* Project */}
            <DetailField label="Project">
              <select
                value={task.project_id ?? ""}
                onChange={(e) => void handleSave("project_id", e.target.value || null)}
                disabled={pending}
                className="w-full px-3 py-2 border border-border rounded-lg bg-surface text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-focus"
              >
                <option value="">Inbox (no project)</option>
                {(catalog?.projects ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </DetailField>

            {/* Section (filtered by project) */}
            {task.project_id && (
              <DetailField label="Section">
                <select
                  value={task.section_id ?? ""}
                  onChange={(e) => void handleSave("section_id", e.target.value || null)}
                  disabled={pending}
                  className="w-full px-3 py-2 border border-border rounded-lg bg-surface text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-focus"
                >
                  <option value="">No section</option>
                  {(catalog?.sections ?? [])
                    .filter((s) => s.project_id === task.project_id)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                </select>
              </DetailField>
            )}

            {/* Recurrence rule (text only — no generation controls) */}
            <DetailField label="Recurrence Rule">
              <input
                type="text"
                value={task.recurrence_rule ?? ""}
                onChange={(e) => void handleSave("recurrence_rule", e.target.value || null)}
                disabled={pending}
                placeholder="e.g., FREQ=WEEKLY;BYDAY=MO"
                className="w-full px-3 py-2 border border-border rounded-lg bg-surface text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-focus font-mono"
              />
            </DetailField>

            {/* Status */}
            <DetailField label="Status">
              <div className="flex gap-2">
                {task.status === "pending" && (
                  <>
                    <button
                      onClick={() => void handleToggleComplete()}
                      disabled={pending}
                      className="flex-1 rounded-md bg-success/10 px-3 py-1.5 text-xs text-success hover:bg-success/20"
                    >
                      Complete
                    </button>
                    <button
                      onClick={() => void cancelTask(task.id)}
                      disabled={pending}
                      className="flex-1 rounded-md bg-error/10 px-3 py-1.5 text-xs text-error hover:bg-error/20"
                    >
                      Cancel
                    </button>
                  </>
                )}
                {task.status === "completed" && (
                  <button
                    onClick={() => void uncompleteTask(task.id)}
                    disabled={pending}
                    className="flex-1 rounded-md bg-surface-tertiary px-3 py-1.5 text-xs text-on-surface-secondary hover:bg-border"
                  >
                    Reopen
                  </button>
                )}
                {task.status === "cancelled" && (
                  <button
                    onClick={() => void reopenTask(task.id)}
                    disabled={pending}
                    className="flex-1 rounded-md bg-surface-tertiary px-3 py-1.5 text-xs text-on-surface-secondary hover:bg-border"
                  >
                    Restore
                  </button>
                )}
              </div>
            </DetailField>
          </div>

          {/* Tags */}
          <div className="mb-4">
            <label className="block text-xs font-semibold text-on-surface-muted uppercase tracking-wider mb-1">
              Tags
            </label>
            <div className="flex flex-wrap gap-1.5">
              {taskTags.map((tag) => (
                <span
                  key={tag.id}
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-surface-tertiary px-2 py-0.5 font-mono text-xs text-on-surface-secondary"
                >
                  <TagIcon size={10} />
                  {tag.name}
                  <button
                    onClick={() => {
                      const newTags = task.tag_ids.filter((id) => id !== tag.id);
                      void handleSave("tag_ids", newTags);
                    }}
                    aria-label={`Remove tag ${tag.name}`}
                    className="ml-0.5 text-on-surface-muted hover:text-error"
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
              <TagSelector
                catalogTags={catalog?.tags ?? []}
                selectedTagIds={task.tag_ids}
                onAdd={(tagId) => {
                  void handleSave("tag_ids", [...task.tag_ids, tagId]);
                }}
              />
            </div>
          </div>

          {/* Parent / Subtasks */}
          {(parent || subtasks.length > 0) && (
            <div className="mb-4">
              <label className="block text-xs font-semibold text-on-surface-muted uppercase tracking-wider mb-1">
                Hierarchy
              </label>
              {parent && (
                <div className="mb-2 text-sm text-on-surface-secondary">
                  Parent:{" "}
                  <button
                    onClick={() => onOpenFullPage(parent.id)}
                    className="text-accent-foreground hover:underline"
                  >
                    {parent.title}
                  </button>
                </div>
              )}
              {subtasks.length > 0 && (
                <div className="space-y-1">
                  <span className="text-xs text-on-surface-muted">Subtasks:</span>
                  {subtasks.map((sub) => (
                    <div key={sub.id} className="flex items-center gap-2 text-sm">
                      <button
                        onClick={() => void completeTask(sub.id)}
                        className={`h-4 w-4 rounded-full border-2 ${sub.status === "completed" ? "bg-success border-success" : "border-accent-action"}`}
                        aria-label={`Toggle subtask: ${sub.title}`}
                      />
                      <button
                        onClick={() => onOpenFullPage(sub.id)}
                        className={`flex-1 text-left hover:underline ${sub.status === "completed" ? "line-through text-on-surface-muted" : "text-on-surface"}`}
                      >
                        {sub.title}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Relations */}
          {(blocks.length > 0 || blockedBy.length > 0) && (
            <div className="mb-4">
              <label className="block text-xs font-semibold text-on-surface-muted uppercase tracking-wider mb-1">
                Relations
              </label>
              {blocks.length > 0 && (
                <div className="text-sm text-on-surface-secondary mb-1">
                  Blocks: {blocks.map((r) => r.to_task_id).join(", ")}
                </div>
              )}
              {blockedBy.length > 0 && (
                <div className="text-sm text-on-surface-secondary">
                  Blocked by: {blockedBy.map((r) => r.from_task_id).join(", ")}
                </div>
              )}
            </div>
          )}

          {/* Comments & Activity tabs */}
          <div className="mb-4">
            <div className="flex gap-2 border-b border-border mb-3">
              <button
                onClick={() => setActiveTab("comments")}
                aria-selected={activeTab === "comments"}
                role="tab"
                className={`px-3 py-1.5 text-sm font-medium border-b-2 transition-colors ${
                  activeTab === "comments"
                    ? "border-accent-action text-accent-foreground"
                    : "border-transparent text-on-surface-muted hover:text-on-surface"
                }`}
              >
                Comments
              </button>
              <button
                onClick={() => setActiveTab("activity")}
                aria-selected={activeTab === "activity"}
                role="tab"
                className={`px-3 py-1.5 text-sm font-medium border-b-2 transition-colors ${
                  activeTab === "activity"
                    ? "border-accent-action text-accent-foreground"
                    : "border-transparent text-on-surface-muted hover:text-on-surface"
                }`}
              >
                Activity
              </button>
            </div>

            {activeTab === "comments" ? (
              <div>
                {commentsLoading ? (
                  <p className="text-sm text-on-surface-muted" role="status">
                    Loading comments…
                  </p>
                ) : comments.length === 0 ? (
                  <p className="text-sm text-on-surface-muted">No comments yet.</p>
                ) : (
                  <div className="space-y-2 mb-3">
                    {comments.map((comment) => (
                      <CommentRow key={comment.id} comment={comment} onReload={reloadComments} />
                    ))}
                  </div>
                )}
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newComment}
                    onChange={(e) => setNewComment(e.target.value)}
                    placeholder="Add a comment…"
                    disabled={pending}
                    className="flex-1 px-3 py-2 border border-border rounded-lg bg-surface text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-focus"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handleAddComment();
                    }}
                  />
                  <button
                    onClick={() => void handleAddComment()}
                    disabled={pending || !newComment.trim()}
                    className="rounded-md bg-accent-action px-3 py-2 text-sm text-on-accent-action disabled:opacity-50"
                  >
                    <Plus size={16} />
                  </button>
                </div>
              </div>
            ) : (
              <div>
                {activity.length === 0 ? (
                  <p className="text-sm text-on-surface-muted">No activity yet.</p>
                ) : (
                  <div className="space-y-1">
                    {activity.map((entry) => (
                      <ActivityRow key={`${entry.revision}-${entry.sequence}`} entry={entry} />
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Error / feedback */}
          <TaskMutationFeedback
            state={
              mutationPhase === "outcome-unknown"
                ? "outcome-unknown"
                : mutationPhase === "error"
                  ? "error"
                  : error
                    ? "error"
                    : "idle"
            }
            message={mutationError ?? error}
          />
          {error && (
            <p role="alert" className="mb-3 text-xs text-error">
              {error}
            </p>
          )}

          {/* Actions */}
          <div className="flex items-center gap-2 pt-2 border-t border-border">
            {canUndo && undoStack[0] && (
              <button
                type="button"
                onClick={() => void undo()}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border text-sm text-on-surface-secondary hover:bg-surface-secondary transition-colors"
              >
                <Undo2 size={14} />
                Undo
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleDelete()}
              disabled={pending}
              aria-label="Delete task"
              className="ml-auto flex items-center gap-1.5 px-4 py-2 rounded-lg border border-error/30 text-error font-medium text-sm hover:bg-error/5 disabled:opacity-50 transition-colors"
            >
              <Trash2 size={14} />
              Delete
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function DetailField({
  label,
  icon,
  children,
}: {
  label: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="block text-xs font-semibold text-on-surface-muted uppercase tracking-wider mb-1 flex items-center gap-1">
        {icon}
        {label}
      </label>
      {children}
    </div>
  );
}

function TagSelector({
  catalogTags,
  selectedTagIds,
  onAdd,
}: {
  catalogTags: TagDto[];
  selectedTagIds: string[];
  onAdd: (tagId: string) => void;
}) {
  const available = catalogTags.filter((t) => !selectedTagIds.includes(t.id));
  if (available.length === 0) return null;
  return (
    <select
      onChange={(e) => {
        if (e.target.value) onAdd(e.target.value);
        e.target.value = "";
      }}
      aria-label="Add tag"
      defaultValue=""
      className="rounded-md border border-border bg-surface px-2 py-0.5 text-xs text-on-surface-secondary"
    >
      <option value="" disabled>
        + Add tag
      </option>
      {available.map((tag) => (
        <option key={tag.id} value={tag.id}>
          {tag.name}
        </option>
      ))}
    </select>
  );
}

function CommentRow({ comment, onReload }: { comment: CommentDto; onReload: () => void }) {
  const [editing, setEditing] = useState(false);
  const [content, setContent] = useState(comment.content);

  return (
    <div className="rounded-md border border-border/50 p-2">
      {editing ? (
        <div>
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={3}
            className="w-full px-2 py-1 border border-border rounded text-sm focus:outline-none focus:ring-2 focus:ring-focus"
          />
          <div className="mt-1 flex gap-1">
            <button
              onClick={async () => {
                await patchCommentApi(
                  comment.id,
                  { content: content.trim() },
                  generateOperationId(),
                );
                setEditing(false);
                void onReload();
              }}
              className="rounded bg-accent-action px-2 py-0.5 text-xs text-on-accent-action"
            >
              Save
            </button>
            <button
              onClick={() => {
                setContent(comment.content);
                setEditing(false);
              }}
              className="rounded border border-border px-2 py-0.5 text-xs text-on-surface-secondary"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div>
          <p className="text-sm text-on-surface whitespace-pre-wrap">{comment.content}</p>
          <div className="mt-1 flex items-center gap-2 text-xs text-on-surface-muted">
            <span>{new Date(comment.created_at).toLocaleString()}</span>
            <button
              onClick={() => setEditing(true)}
              className="text-on-surface-muted hover:text-on-surface"
            >
              Edit
            </button>
            <button
              onClick={async () => {
                await deleteCommentApi(comment.id, generateOperationId());
                void onReload();
              }}
              className="text-on-surface-muted hover:text-error"
            >
              Delete
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function ActivityRow({ entry }: { entry: TaskActivityDto }) {
  return (
    <div className="text-xs text-on-surface-muted py-1 border-b border-border/20">
      <span className="font-medium text-on-surface-secondary">{entry.action}</span>
      {entry.field && <span> · {entry.field}</span>}
      {entry.old_value && (
        <span>
          : {entry.old_value} → {entry.new_value}
        </span>
      )}
      <span className="ml-2">{new Date(entry.created_at).toLocaleString()}</span>
    </div>
  );
}
