/**
 * Filters & Labels view: query bar, tags management, saved filters CRUD.
 * Preserves the legacy layout with query input, tag list, and saved filter list.
 */
import type { ToggleTask } from "../hooks/useTaskMutations";
import { useState, useMemo, useRef } from "react";
import { SlidersHorizontal, Hash, Plus, Trash2, Save, Pencil, ArrowLeft } from "lucide-react";
import type {
  MutationResponse,
  PatchSavedFilterRequest,
  TagDto,
  SavedFilterDto,
  ParsedFilterResponse,
} from "../api/client";
import { parseFilter } from "../api/client";
import { useWorkspace } from "../context/WorkspaceContext";
import { useCatalogMutations } from "../hooks/useCatalogMutations";
import { FilterCatalog, FilterResults } from "./FilterView";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { TemplatesSection } from "../components/TemplatesSection";
import { taskListParamsFromParsedFilter } from "../lib/filterQueryParams";
import { isVisualFixture } from "../lib/visualFixture";
import type { AppRoute } from "../hooks/useRouting";
import { VIEW_HEADING_ID } from "../lib/pageTitle";

interface FiltersLabelsProps {
  onSelectTask: (id: string) => void;
  selectedTaskId: string | null;
  selectedTaskIds?: Set<string>;
  onMultiSelect?: (
    id: string,
    event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
    orderedIds: string[],
  ) => void;
  onNavigate: (target: AppRoute) => void;
  onToggleTask: ToggleTask;
}

export function FiltersLabels(props: FiltersLabelsProps) {
  return (
    <FilterCatalog>
      <FilterManager {...props} />
    </FilterCatalog>
  );
}

function FilterManager({
  onSelectTask,
  selectedTaskId,
  selectedTaskIds,
  onMultiSelect,
  onNavigate,
  onToggleTask,
}: FiltersLabelsProps) {
  const { catalog } = useWorkspace();
  const { createTag, deleteTag, createSavedFilter, patchSavedFilter, deleteSavedFilter } =
    useCatalogMutations();
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<SavedFilterDto | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const [savePending, setSavePending] = useState(false);
  const preservePhase2TemplateScene =
    __JUNBAN_QA__ && isVisualFixture(window.location.search, "phase-2");

  const [query, setQuery] = useState("");
  const [parsedFilter, setParsedFilter] = useState<ParsedFilterResponse | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const parseRun = useRef(0);
  const [showSaveDialog, setShowSaveDialog] = useState(false);
  const [filterName, setFilterName] = useState("");
  const [newTagName, setNewTagName] = useState("");
  const [newTagColor, setNewTagColor] = useState("#8a2be2");

  const tags = useMemo(
    () => [...(catalog?.tags ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
    [catalog],
  );

  const savedFilters = useMemo(
    () => [...(catalog?.saved_filters ?? [])].sort((a, b) => a.sort_order - b.sort_order),
    [catalog],
  );

  const handleParse = async () => {
    const run = ++parseRun.current;
    setParsedFilter(null);
    setParseError(null);
    if (!query.trim()) return;
    try {
      const result = await parseFilter({ input: query.trim() });
      if (run !== parseRun.current) return;
      setParsedFilter(result);
    } catch (err) {
      if (run !== parseRun.current) return;
      setParseError(err instanceof Error ? err.message : "Invalid filter query.");
    }
  };

  const handleSaveFilter = async () => {
    if (!filterName.trim() || !query.trim() || savePending) return;
    setSavePending(true);
    try {
      if (await createSavedFilter({ name: filterName.trim(), query: query.trim() })) {
        setFilterName("");
        setShowSaveDialog(false);
      }
    } finally {
      setSavePending(false);
    }
  };

  const handleCreateTag = async () => {
    if (!newTagName.trim()) return;
    if (await createTag({ name: newTagName.trim(), color: newTagColor })) setNewTagName("");
  };

  // Resolve names against the live catalog so list requests only carry UUIDs.
  const resolved = useMemo(
    () =>
      parsedFilter && catalog ? taskListParamsFromParsedFilter(parsedFilter.filter, catalog) : null,
    [parsedFilter, catalog],
  );
  const resolveError = resolved?.ok === false ? resolved.error : null;

  if (selectedTag) {
    const tag = tags.find((t) => t.id === selectedTag);
    return (
      <div>
        <button
          autoFocus
          onClick={() => {
            setSelectedTag(null);
            requestAnimationFrame(() =>
              document.getElementById(`open-label-${selectedTag}`)?.focus(),
            );
          }}
          className="mb-4 flex items-center gap-1.5 rounded text-sm text-on-surface-secondary hover:text-on-surface"
        >
          <ArrowLeft size={16} />
          Filters &amp; Labels
        </button>
        <h1
          id={VIEW_HEADING_ID}
          className="mb-4 flex items-center gap-2 text-xl font-bold text-on-surface md:text-2xl"
        >
          <Hash size={22} aria-hidden="true" />
          {tag?.name ?? "Label not found"}
        </h1>
        {tag && (
          <FilterResults
            params={{ tag_ids: tag.id }}
            onToggleTask={onToggleTask}
            onSelectTask={onSelectTask}
            selectedTaskId={selectedTaskId}
            selectedTaskIds={selectedTaskIds}
            onMultiSelect={onMultiSelect}
          />
        )}
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center gap-3 mb-4 md:mb-6">
        <SlidersHorizontal size={24} className="text-accent-foreground" />
        <h1 id={VIEW_HEADING_ID} className="text-xl md:text-2xl font-bold text-on-surface">
          Filters & Labels
        </h1>
      </div>

      {/* Query bar */}
      <div className="mb-6">
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={query}
            onChange={(e) => {
              parseRun.current += 1;
              setQuery(e.target.value);
              if (parseError) setParseError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleParse();
            }}
            placeholder='Filter tasks… (e.g., "p:1 overdue #work")'
            aria-label="Filter query"
            className="flex-1 px-3 py-2 border border-border rounded-lg bg-surface text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-focus"
          />
          <button
            onClick={() => void handleParse()}
            className="rounded-md bg-accent-action px-4 py-2 text-sm text-on-accent-action hover:bg-accent-action-hover"
          >
            Filter
          </button>
          {query.trim() && (
            <button
              onClick={() => setShowSaveDialog(true)}
              className="flex items-center gap-1.5 rounded-md border border-border px-3 py-2 text-sm text-on-surface-secondary hover:bg-surface-secondary"
            >
              <Save size={14} />
              Save
            </button>
          )}
        </div>
        {(parseError || resolveError) && (
          <p role="alert" className="mt-1 text-xs text-error">
            {parseError ?? resolveError}
          </p>
        )}
        {parsedFilter && resolved?.ok && (
          <p className="mt-1 text-xs text-on-surface-muted" aria-live="polite">
            Filter active: {parsedFilter.filter.statuses.join(", ") || "all statuses"}
            {parsedFilter.filter.priority && ` · P${parsedFilter.filter.priority}`}
            {parsedFilter.filter.overdue && " · overdue"}
            {parsedFilter.filter.project_name && ` · @${parsedFilter.filter.project_name}`}
            {(parsedFilter.filter.tag_names?.length ?? 0) > 0 &&
              ` · ${parsedFilter.filter.tag_names.map((name) => `#${name}`).join(" ")}`}
          </p>
        )}
      </div>

      {/* Save filter dialog */}
      {showSaveDialog && (
        <div className="mb-4 rounded-lg border border-border bg-surface-secondary p-4">
          <h3 className="text-sm font-semibold text-on-surface mb-2">Save Filter</h3>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={filterName}
              onChange={(e) => setFilterName(e.target.value)}
              placeholder="Filter name"
              className="flex-1 px-3 py-2 border border-border rounded-lg bg-surface text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-focus"
              aria-label="Filter name"
            />
            <button
              onClick={() => void handleSaveFilter()}
              disabled={savePending || !filterName.trim() || !query.trim()}
              className="rounded-md bg-accent-action px-4 py-2 text-sm text-on-accent-action disabled:opacity-50"
            >
              Save
            </button>
            <button
              onClick={() => setShowSaveDialog(false)}
              className="rounded-md border border-border px-3 py-2 text-sm text-on-surface-secondary"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Live results */}
      {resolved?.ok && (
        <div className="mb-6">
          <FilterResults
            params={resolved.params}
            showCount
            onToggleTask={onToggleTask}
            onSelectTask={onSelectTask}
            selectedTaskId={selectedTaskId}
            selectedTaskIds={selectedTaskIds}
            onMultiSelect={onMultiSelect}
          />
        </div>
      )}

      {/* Tags management */}
      <div className="mb-6">
        <h2 className="text-xs font-semibold text-on-surface-muted uppercase tracking-wider mb-2">
          Tags
        </h2>
        <div className="space-y-0.5">
          {tags.map((tag) => (
            <TagRow
              key={tag.id}
              tag={tag}
              onOpen={() => setSelectedTag(tag.id)}
              onDelete={() => void deleteTag(tag.id)}
            />
          ))}
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          <input
            type="text"
            value={newTagName}
            onChange={(e) => setNewTagName(e.target.value)}
            placeholder="New tag name"
            className="flex-1 px-3 py-1.5 border border-border rounded-lg bg-surface text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-focus"
            aria-label="New tag name"
          />
          <input
            type="color"
            value={newTagColor}
            onChange={(e) => setNewTagColor(e.target.value)}
            aria-label="Tag color"
            className="h-8 w-10 rounded border border-border"
          />
          <button
            aria-label="Add label"
            onClick={() => void handleCreateTag()}
            disabled={!newTagName.trim()}
            className="flex items-center gap-1 rounded-md bg-accent-action px-3 py-1.5 text-sm text-on-accent-action disabled:opacity-50"
          >
            <Plus size={14} />
          </button>
        </div>
      </div>

      {/* Saved filters */}
      <div className="mb-6">
        <h2 className="text-xs font-semibold text-on-surface-muted uppercase tracking-wider mb-2">
          Saved Filters
        </h2>
        <div className="space-y-0.5">
          {savedFilters.length === 0 ? (
            <p className="text-sm text-on-surface-muted">No saved filters yet.</p>
          ) : (
            savedFilters.map((filter) => (
              <SavedFilterRow
                key={filter.id}
                filter={filter}
                patchSavedFilter={patchSavedFilter}
                onClick={() => onNavigate({ name: "saved-filter", filterId: filter.id })}
                onDelete={() => setDeleting(filter)}
              />
            ))
          )}
        </div>
      </div>

      <ConfirmDialog
        open={!!deleting}
        title="Delete saved filter?"
        message={`Delete “${deleting?.name ?? ""}”? Its tasks will not be changed.`}
        confirmLabel="Delete filter"
        cancelLabel="Cancel"
        pending={deletePending}
        onCancel={() => setDeleting(null)}
        onConfirm={async () => {
          if (!deleting || deletePending) return;
          setDeletePending(true);
          try {
            if (await deleteSavedFilter(deleting.id)) setDeleting(null);
          } finally {
            setDeletePending(false);
          }
        }}
      />

      {/* The immutable Phase 2 scene retains its former location. Runtime ownership is Settings. */}
      {preservePhase2TemplateScene && (
        <TemplatesSection templates={catalog?.templates ?? []} tags={catalog?.tags ?? []} />
      )}
    </div>
  );
}

function TagRow({
  tag,
  onOpen,
  onDelete,
}: {
  tag: TagDto;
  onOpen: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-surface-secondary transition-colors">
      <button
        type="button"
        id={`open-label-${tag.id}`}
        onClick={onOpen}
        aria-label={`Open label ${tag.name}`}
        className="flex min-w-0 flex-1 items-center gap-2 rounded text-left"
      >
        <Hash size={14} className="text-on-surface-muted flex-shrink-0" />
        <span
          aria-hidden="true"
          className="h-2 w-2 rounded-full flex-shrink-0"
          style={{ backgroundColor: tag.color }}
        />
        <span className="truncate text-sm font-mono text-on-surface-secondary">{tag.name}</span>
      </button>
      <button
        onClick={onDelete}
        aria-label={`Delete tag ${tag.name}`}
        className="-m-[5px] flex size-6 shrink-0 items-center justify-center rounded text-on-surface-muted hover:text-error transition-colors"
      >
        <Trash2 size={14} />
      </button>
    </div>
  );
}

function SavedFilterRow({
  filter,
  patchSavedFilter,
  onClick,
  onDelete,
}: {
  filter: SavedFilterDto;
  patchSavedFilter: (
    id: string,
    patch: PatchSavedFilterRequest,
  ) => Promise<MutationResponse | null>;
  onClick: () => void;
  onDelete: () => void;
}) {
  const [draft, setDraft] = useState<{
    original: SavedFilterDto;
    name: string;
    query: string;
  } | null>(null);
  const [pending, setPending] = useState(false);
  if (draft)
    return (
      <form
        aria-label="Edit saved filter"
        className="space-y-2 rounded-lg border border-border bg-surface-secondary p-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (pending || !draft.name.trim() || !draft.query.trim()) return;
          setPending(true);
          try {
            const name = draft.name.trim();
            const query = draft.query.trim();
            if (
              (name === draft.original.name && query === draft.original.query) ||
              (await patchSavedFilter(filter.id, {
                name: name !== draft.original.name ? name : undefined,
                query: query !== draft.original.query ? query : undefined,
              }))
            )
              setDraft(null);
          } finally {
            setPending(false);
          }
        }}
      >
        <label className="block text-sm">
          Filter name
          <input
            autoFocus
            value={draft.name}
            required
            disabled={pending}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            className="mt-1 block w-full rounded-md border border-border bg-surface px-2 py-1.5"
          />
        </label>
        <label className="block text-sm">
          Filter query
          <input
            value={draft.query}
            required
            disabled={pending}
            onChange={(e) => setDraft({ ...draft, query: e.target.value })}
            className="mt-1 block w-full rounded-md border border-border bg-surface px-2 py-1.5"
          />
        </label>
        <div className="flex gap-2 text-sm">
          <button
            disabled={pending || !draft.name.trim() || !draft.query.trim()}
            className="rounded-md bg-accent-action px-3 py-1.5 text-on-accent-action disabled:opacity-50"
          >
            Save changes
          </button>
          <button type="button" disabled={pending} onClick={() => setDraft(null)}>
            Cancel
          </button>
        </div>
      </form>
    );
  return (
    <div className="flex items-center gap-1 rounded-lg pr-2 hover:bg-surface-secondary">
      <button
        onClick={onClick}
        className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 rounded-lg text-left hover:bg-surface-secondary transition-colors"
      >
        {filter.color && (
          <span
            aria-hidden="true"
            className="h-2 w-2 rounded-full flex-shrink-0"
            style={{ backgroundColor: filter.color }}
          />
        )}
        <span className="flex-1 text-sm text-on-surface">{filter.name}</span>
        <span className="text-xs text-on-surface-muted font-mono truncate">{filter.query}</span>
      </button>
      <button
        onClick={() => setDraft({ original: filter, name: filter.name, query: filter.query })}
        aria-label={`Edit filter ${filter.name}`}
        className="rounded p-1.5 text-on-surface-muted hover:text-on-surface"
      >
        <Pencil size={14} />
      </button>
      <button
        onClick={onDelete}
        aria-label={`Delete filter ${filter.name}`}
        className="rounded p-1.5 text-on-surface-muted hover:text-error"
      >
        <Trash2 size={14} />
      </button>
    </div>
  );
}
