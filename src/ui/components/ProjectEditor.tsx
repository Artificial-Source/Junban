import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import type { ProjectDto, PatchProjectRequest } from "../api/client";
import { useWorkspace } from "../context/WorkspaceContext";
import { useCatalogMutations } from "../hooks/useCatalogMutations";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { colorName } from "../lib/colorNames";

const colors = [
  "#8a2be2",
  "#dc3545",
  "#e6a817",
  "#28a745",
  "#17a2b8",
  "#fd7e14",
  "#6f42c1",
  "#20c997",
  "#0d6efd",
  "#d63384",
];
const viewLabels = { list: "List", board: "Board", calendar: "Calendar" };
const field =
  "mt-1 block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-on-surface focus-visible:ring-2 focus-visible:ring-focus";

export function ProjectEditor({ project, onClose }: { project?: ProjectDto; onClose: () => void }) {
  const { catalog, settings } = useWorkspace();
  const { createProject, patchProject } = useCatalogMutations();
  const [original] = useState(project);
  const [name, setName] = useState(project?.name ?? "");
  const [color, setColor] = useState(project?.color ?? colors[0]!);
  const [icon, setIcon] = useState(project?.icon ?? "");
  const [parent, setParent] = useState(project?.parent_id ?? "");
  const [favorite, setFavorite] = useState(project?.favorite ?? false);
  const [archived, setArchived] = useState(project?.archived ?? false);
  const [view, setView] = useState<ProjectDto["view"]>(project?.view ?? "list");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDivElement>(null);
  useFocusTrap(dialog, true);
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (!pending) onClose();
    }
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  }, [onClose, pending]);

  const parents = useMemo(() => {
    const projects = catalog?.projects ?? [];
    const byId = new Map(projects.map((p) => [p.id, p]));
    return projects.filter((p) => {
      if (p.archived && p.id !== original?.parent_id) return false;
      if (!original) return true;
      let ancestor: ProjectDto | undefined = p;
      while (ancestor) {
        if (ancestor.id === original.id) return false;
        ancestor = ancestor.parent_id ? byId.get(ancestor.parent_id) : undefined;
      }
      return true;
    });
  }, [catalog?.projects, original]);

  async function save() {
    if (!name.trim() || pending) return;
    setPending(true);
    setError("");
    const values = {
      name: name.trim(),
      color,
      icon: icon.trim() || null,
      parent_id: parent || null,
      favorite,
      archived,
      view,
    };
    try {
      let saved;
      if (original) {
        // Do not overwrite fields another client changed while this editor was open.
        const patch: PatchProjectRequest = Object.fromEntries(
          Object.entries(values).filter(
            ([key, value]) => value !== (original[key as keyof typeof values] ?? null),
          ),
        );
        saved = !Object.keys(patch).length || (await patchProject(original.id, patch));
      } else {
        saved = await createProject(values);
      }
      if (saved) onClose();
      else setError("Could not save project. Your changes are still here.");
    } catch {
      setError("Could not save project. Your changes are still here.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={(e) => {
        if (!pending && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-editor-title"
        aria-busy={pending}
        className="max-h-full w-full max-w-md overflow-y-auto rounded-xl border border-border bg-surface shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <h2 id="project-editor-title" className="text-sm font-semibold text-on-surface">
            {original ? "Edit project" : "New Project"}
          </h2>
          <button
            type="button"
            disabled={pending}
            onClick={onClose}
            aria-label="Close"
            className="rounded p-1 text-on-surface-muted hover:bg-surface-tertiary"
          >
            <X size={16} />
          </button>
        </div>
        <form
          className="p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={pending} className="space-y-4 text-sm text-on-surface-secondary">
            <div className="grid grid-cols-[minmax(0,1fr)_5rem] gap-3">
              <label>
                Name
                <input
                  data-autofocus
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className={field}
                />
              </label>
              <label>
                Icon
                <input
                  value={icon}
                  onChange={(e) => setIcon(e.target.value)}
                  placeholder="Emoji"
                  className={field}
                />
              </label>
            </div>
            <fieldset>
              <legend>Color</legend>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {colors.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`Color ${colorName(c)}`}
                    aria-pressed={color === c}
                    onClick={() => setColor(c)}
                    style={{ backgroundColor: c }}
                    className={`h-6 w-6 rounded-full border-2 ${color === c ? "border-on-surface" : "border-transparent"}`}
                  />
                ))}
                <input
                  type="color"
                  aria-label="Custom color"
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                  className="h-7 w-9 rounded border border-border"
                />
              </div>
            </fieldset>
            <label className="block">
              Parent project
              <select className={field} value={parent} onChange={(e) => setParent(e.target.value)}>
                <option value="">No parent</option>
                {parents.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <fieldset>
              <legend>View</legend>
              <div className="mt-1 flex gap-2">
                {(["list", "board", "calendar"] as const)
                  .filter((v) => v !== "board" || settings?.workflow?.board_enabled !== false)
                  .map((v) => (
                    <button
                      type="button"
                      key={v}
                      aria-pressed={v === view}
                      onClick={() => setView(v)}
                      className={`rounded-md px-3 py-1.5 capitalize ${v === view ? "bg-accent-action text-on-accent-action" : "border border-border"}`}
                    >
                      {viewLabels[v]}
                    </button>
                  ))}
              </div>
            </fieldset>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={favorite}
                onChange={(e) => setFavorite(e.target.checked)}
              />
              Add to favorites
            </label>
            {original && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={archived}
                  onChange={(e) => setArchived(e.target.checked)}
                />
                Archive project
              </label>
            )}
            {error && (
              <p role="alert" className="text-sm text-error">
                {error}
              </p>
            )}
            <button
              type="submit"
              disabled={!name.trim()}
              className="w-full rounded-lg bg-accent-action px-4 py-2.5 font-medium text-on-accent-action hover:bg-accent-action-hover disabled:opacity-50"
            >
              {original ? "Save changes" : "Create Project"}
            </button>
          </fieldset>
        </form>
      </div>
    </div>
  );
}
