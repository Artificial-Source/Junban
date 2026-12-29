import { useCallback, useRef, useState, type RefCallback } from "react";
import { History, MessageSquare, Plus } from "lucide-react";
import {
  deleteComment as deleteCommentApi,
  generateOperationId,
  patchComment as patchCommentApi,
  type CommentDto,
  type TaskActivityDto,
} from "../../api/client";

export function TaskDiscussion({
  enabled,
  comments,
  loadingComments,
  activity,
  pending,
  newComment,
  setNewComment,
  commentEdits,
  setCommentEdit,
  onAddComment,
  reloadActivity,
  reloadCommentsAndActivity,
}: {
  enabled: boolean;
  comments: CommentDto[];
  loadingComments: boolean;
  activity: TaskActivityDto[];
  pending: boolean;
  newComment: string;
  setNewComment: (value: string) => void;
  commentEdits: Record<string, string>;
  setCommentEdit: (id: string, value?: string) => void;
  onAddComment: () => Promise<void>;
  reloadActivity: () => Promise<void>;
  reloadCommentsAndActivity: () => void;
}) {
  const [activeTab, setActiveTab] = useState<"comments" | "activity">("comments");
  const commentsButton = useRef<HTMLButtonElement>(null);
  const trackCommentRow = useCallback<RefCallback<HTMLDivElement>>((row) => {
    if (!row) return;
    // A live removal can unmount the focused editor. Hand off before the
    // browser moves focus to the document, only if this row still owns it.
    return () => {
      if (row.contains(row.ownerDocument.activeElement)) {
        commentsButton.current?.focus();
      }
    };
  }, []);
  if (!enabled) return null;
  return (
    <div className="border-t border-border pt-4">
      <div
        className="mb-3 flex min-w-0 flex-wrap gap-x-4 gap-y-1 border-b border-border"
        role="group"
        aria-label="Comments and activity"
      >
        <button
          type="button"
          ref={commentsButton}
          onClick={() => setActiveTab("comments")}
          aria-pressed={activeTab === "comments"}
          className={`flex items-center gap-1.5 pb-2 text-sm font-medium transition-colors ${
            activeTab === "comments"
              ? "border-b-2 border-accent-action text-on-surface"
              : "text-on-surface-muted hover:text-on-surface"
          }`}
        >
          <MessageSquare size={14} aria-hidden="true" />
          Comments
          {comments.length > 0 && (
            <span className="ml-0.5 text-xs text-on-surface-muted">({comments.length})</span>
          )}
        </button>
        <button
          type="button"
          onClick={() => {
            setActiveTab("activity");
            void reloadActivity();
          }}
          aria-pressed={activeTab === "activity"}
          className={`flex items-center gap-1.5 pb-2 text-sm font-medium transition-colors ${
            activeTab === "activity"
              ? "border-b-2 border-accent-action text-on-surface"
              : "text-on-surface-muted hover:text-on-surface"
          }`}
        >
          <History size={14} aria-hidden="true" />
          Activity
        </button>
      </div>

      {activeTab === "comments" ? (
        <div>
          {loadingComments ? (
            <p className="text-sm text-on-surface-muted" role="status">
              Loading comments…
            </p>
          ) : comments.length === 0 ? (
            <p className="text-sm text-on-surface-muted">No comments yet.</p>
          ) : (
            <div className="mb-3 space-y-2">
              {comments.map((comment) => (
                <CommentRow
                  key={comment.id}
                  ref={trackCommentRow}
                  comment={comment}
                  edit={commentEdits[comment.id]}
                  setEdit={(value) => setCommentEdit(comment.id, value)}
                  onReload={reloadCommentsAndActivity}
                />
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
              className="flex-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-focus"
              onKeyDown={(e) => {
                if (e.key === "Enter") void onAddComment();
              }}
            />
            <button
              type="button"
              onClick={() => void onAddComment()}
              disabled={pending || !newComment.trim()}
              aria-label="Add comment"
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
  );
}

function CommentRow({
  ref,
  comment,
  onReload,
  edit,
  setEdit,
}: {
  ref: RefCallback<HTMLDivElement>;
  comment: CommentDto;
  onReload: () => void;
  edit: string | undefined;
  setEdit: (value?: string) => void;
}) {
  return (
    <div ref={ref} className="rounded-md border border-border/50 p-2">
      {edit !== undefined ? (
        <div>
          <textarea
            value={edit}
            onChange={(e) => setEdit(e.target.value)}
            rows={3}
            className="w-full rounded border border-border px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-focus"
          />
          <div className="mt-1 flex gap-1">
            <button
              type="button"
              onClick={async () => {
                await patchCommentApi(comment.id, { content: edit.trim() }, generateOperationId());
                setEdit();
                void onReload();
              }}
              className="rounded bg-accent-action px-2 py-0.5 text-xs text-on-accent-action"
            >
              Save
            </button>
            <button
              type="button"
              onClick={() => setEdit()}
              className="rounded border border-border px-2 py-0.5 text-xs text-on-surface-secondary"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div>
          <p className="whitespace-pre-wrap text-sm text-on-surface">{comment.content}</p>
          <div className="mt-1 flex items-center gap-2 text-xs text-on-surface-muted">
            <span>{new Date(comment.created_at).toLocaleString()}</span>
            <button
              type="button"
              onClick={() => setEdit(comment.content)}
              className="text-on-surface-muted hover:text-on-surface"
            >
              Edit
            </button>
            <button
              type="button"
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
    <div className="border-b border-border/20 py-1 text-xs text-on-surface-muted">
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
