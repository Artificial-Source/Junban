import { useEffect, useRef, useState } from "react";
import { FileText } from "lucide-react";
import { ApiError, authenticatedJson, createTask } from "../api/client";
import { useWorkspace } from "../context/WorkspaceContext";
import { formatMutationError, UNCONFIRMED_SAVE } from "../hooks/useMutations";

interface Preview {
  title: string;
  priority?: number | null;
}
interface Row extends Preview {
  id: number;
  selected: boolean;
  due: string;
  description: string;
  unknown?: boolean;
}
const field =
  "w-full rounded-lg border border-border bg-surface px-2 py-1.5 text-sm text-on-surface";
const button =
  "rounded-lg border border-border px-3 py-2 text-sm text-on-surface-secondary disabled:opacity-50";

/** Mounted by the command palette on demand; no assistant or provider is involved. */
export function ExtractTasksModal({ onClose }: { onClose: () => void }) {
  const { catalog, catalogError, getMutationScope, submitMutation } = useWorkspace();
  const [text, setText] = useState("");
  const [project, setProject] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState(0);
  const [error, setError] = useState("");
  const scope = useRef<string | null>(null);
  const panel = useRef<HTMLDialogElement>(null);
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const dialog = panel.current!;
    dialog.showModal();
    const controller = new AbortController();
    lifetime.current = controller;
    return () => {
      controller.abort();
      dialog.close();
    };
  }, []);

  const selected = rows.filter((r) => r.selected && !r.unknown);
  const review = rows.length > 0;
  const change = (id: number, patch: Partial<Row>) =>
    setRows((current) => current.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  async function preview() {
    const signal = lifetime.current?.signal;
    scope.current = getMutationScope();
    if (!scope.current) {
      setError("Wait for the workspace to connect, then preview again.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const items = await authenticatedJson<Preview[]>("/api/v1/tasks/extract-preview", {
        method: "POST",
        body: { text },
        signal,
      });
      if (signal?.aborted) return;
      if (!items.length)
        setError(
          "No action items found. Try bullet points or lines beginning with an action, like ‘Send the agenda’.",
        );
      setRows(items.map((item, id) => ({ ...item, id, selected: true, due: "", description: "" })));
    } catch (e) {
      if (!signal?.aborted)
        setError(
          e instanceof ApiError && e.status === 413
            ? "These notes are too long. Paste a smaller section."
            : "Could not preview the notes. Try a smaller group of action items.",
        );
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }

  async function save() {
    const signal = lifetime.current?.signal;
    const reviewedScope = scope.current;
    if (!reviewedScope || reviewedScope !== getMutationScope()) {
      setError("Your workspace changed. Close this dialog and preview your notes again.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      for (const row of selected) {
        if (signal?.aborted) return;
        const body = {
          title: row.title.trim(),
          priority: row.priority ?? null,
          due_date: row.due || null,
          description: row.description,
          project_id: project || null,
        };
        const outcome = await submitMutation((id, epoch) => createTask(body, id, epoch), {
          scope: reviewedScope,
          undoLabel: "Create extracted task",
        });
        if (signal?.aborted) return;
        if (outcome.status !== "confirmed") {
          if (outcome.status === "outcome-unknown") {
            change(row.id, { unknown: true, selected: false });
            setError(UNCONFIRMED_SAVE);
          } else setError(formatMutationError(outcome.error));
          return;
        }
        setCreated((n) => n + 1);
        setRows((current) => current.filter((r) => r.id !== row.id));
      }
      if (!rows.some((r) => r.unknown)) onClose();
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }

  return (
    <dialog
      ref={panel}
      aria-labelledby="extract-tasks-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
      className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-xl border border-border bg-surface p-0 text-on-surface shadow-2xl backdrop:bg-black/40 backdrop:backdrop-blur-sm"
    >
      <div className="p-5">
        <h2
          id="extract-tasks-title"
          className="flex items-center gap-2 text-lg font-semibold text-on-surface"
        >
          <FileText size={20} aria-hidden="true" /> Extract tasks from text
        </h2>
        <p className="mb-4 text-sm text-on-surface-muted">
          Paste notes or an email and review the action items. No AI provider is used.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy) void (review ? save() : preview());
          }}
        >
          <fieldset disabled={busy} className="space-y-3">
            {!review && (
              <label className="block text-sm">
                Meeting notes or other text
                <textarea
                  className={field}
                  rows={6}
                  required
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
              </label>
            )}
            {review && (
              <>
                <label className="block text-sm">
                  Project
                  <select
                    className={field}
                    value={project}
                    onChange={(e) => setProject(e.target.value)}
                  >
                    <option value="">Inbox</option>
                    {catalog?.projects
                      .filter((p) => !p.archived)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                  </select>
                </label>
                {catalogError && <p role="status">Could not load projects.</p>}
                <div className="flex items-center justify-between text-sm">
                  <span>{selected.length} selected</span>
                  <button
                    type="button"
                    className="text-accent-foreground underline"
                    onClick={() => {
                      const select = rows.some((r) => !r.selected && !r.unknown);
                      setRows(rows.map((r) => ({ ...r, selected: select && !r.unknown })));
                    }}
                  >
                    {rows.some((r) => !r.selected && !r.unknown) ? "Select all" : "Deselect all"}
                  </button>
                </div>
                {rows.map((r) => (
                  <div key={r.id} className="space-y-2 rounded-lg bg-surface-secondary p-3">
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={r.selected}
                        disabled={r.unknown}
                        onChange={(e) => change(r.id, { selected: e.target.checked })}
                      />
                      {r.unknown ? `Check the list for ${r.title}` : `Select ${r.title}`}
                    </label>
                    <fieldset
                      disabled={!r.selected || r.unknown}
                      className="grid grid-cols-2 gap-2 text-xs"
                    >
                      <label className="col-span-2">
                        Title
                        <input
                          className={field}
                          required
                          maxLength={500}
                          value={r.title}
                          onChange={(e) => change(r.id, { title: e.target.value })}
                        />
                      </label>
                      <label>
                        Priority
                        <select
                          className={field}
                          value={r.priority ?? ""}
                          onChange={(e) =>
                            change(r.id, { priority: Number(e.target.value) || null })
                          }
                        >
                          <option value="">None</option>
                          {[1, 2, 3, 4].map((n) => (
                            <option key={n} value={n}>
                              P{n}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Due date
                        <input
                          type="date"
                          className={field}
                          value={r.due}
                          onChange={(e) => change(r.id, { due: e.target.value })}
                        />
                      </label>
                      <label className="col-span-2">
                        Description
                        <input
                          className={field}
                          value={r.description}
                          onChange={(e) => change(r.id, { description: e.target.value })}
                        />
                      </label>
                    </fieldset>
                  </div>
                ))}
              </>
            )}
            {created > 0 && <p role="status">{created} created</p>}
            {error && (
              <p role="alert" className="text-sm text-on-surface">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" className={button} onClick={onClose}>
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-accent-action px-3 py-2 text-sm text-on-accent-action disabled:opacity-50"
                disabled={
                  review ? !selected.length || selected.some((r) => !r.title.trim()) : !text.trim()
                }
              >
                {busy
                  ? "Working…"
                  : review
                    ? `Create ${selected.length} selected`
                    : "Preview tasks"}
              </button>
            </div>
          </fieldset>
        </form>
      </div>
    </dialog>
  );
}
