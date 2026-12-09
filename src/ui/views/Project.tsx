/**
 * Project view: list or board layout with sections.
 */
import { useMemo, useState, type ReactNode } from "react";
import { TaskInput } from "../components/TaskInput";
import { TaskList, TaskViewResults } from "../components/TaskList";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { useViewTasks } from "../hooks/useViewTasks";
import { useTaskMutations } from "../hooks/useTaskMutations";
import { useCatalogMutations } from "../hooks/useCatalogMutations";
import { useHierarchyActions } from "../hooks/useHierarchyActions";
import { useWorkspace } from "../context/WorkspaceContext";
import { useToday } from "../hooks/useToday";
import { TASK_PAGE_LIMIT } from "../api/client";
import type {
  MutationResponse,
  PatchSectionRequest,
  ProjectDto,
  SectionDto,
  TagDto,
  TaskDto,
} from "../api/client";
import { Board } from "./Board";
import {
  ArrowDownToLine,
  ArrowUpToLine,
  ChevronDown,
  ChevronRight,
  Pencil,
  Plus,
} from "lucide-react";
import { VIEW_HEADING_ID } from "../lib/pageTitle";

type MultiSelectHandler = (
  id: string,
  event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  orderedIds: string[],
) => void;

interface ProjectProps {
  project: ProjectDto;
  forceBoard?: boolean;
  onSelectTask: (id: string) => void;
  selectedTaskId: string | null;
  selectedTaskIds?: Set<string>;
  onMultiSelect?: MultiSelectHandler;
  autoFocusTrigger?: number;
  onToggleTask: (id: string) => Promise<boolean>;
}

export function Project(props: ProjectProps) {
  const { settings } = useWorkspace();
  const isBoard =
    settings?.workflow?.board_enabled !== false &&
    Boolean(props.forceBoard || props.project.view === "board");
  return <ProjectView key={`${props.project.id}:${isBoard}`} {...props} isBoard={isBoard} />;
}

function ProjectView({
  project,
  onSelectTask,
  selectedTaskId,
  selectedTaskIds,
  onMultiSelect,
  autoFocusTrigger,
  onToggleTask,
  isBoard,
}: ProjectProps & { isBoard: boolean }) {
  const today = useToday();
  const { catalog, settings } = useWorkspace();
  const showSections = settings?.workflow?.sections_enabled !== false;
  const { moveTask, reorderTasks } = useTaskMutations();
  const { createSection, patchSection, deleteSection } = useCatalogMutations();
  const [addingSection, setAddingSection] = useState(false);
  const [sectionName, setSectionName] = useState("");
  const [sectionPending, setSectionPending] = useState(false);
  const [deleteSectionTarget, setDeleteSectionTarget] = useState<SectionDto | null>(null);
  const [reorderPending, setReorderPending] = useState(false);
  const [reorderError, setReorderError] = useState<string | null>(null);

  const sections = useMemo(
    () =>
      (catalog?.sections ?? [])
        .filter((s) => s.project_id === project.id)
        .sort((a, b) => a.sort_order - b.sort_order),
    [catalog, project.id],
  );

  const tagMap = useMemo(() => {
    const map = new Map<string, TagDto>();
    for (const tag of catalog?.tags ?? []) map.set(tag.id, tag);
    return map;
  }, [catalog]);

  const query = useViewTasks({
    view: "project",
    project_id: project.id,
    status: "pending",
    sort: "sort_order_asc",
    limit: TASK_PAGE_LIMIT,
  });
  const { tasks: projectTasks, error, nextCursor, asOfDate } = query;
  const progress = catalog?.project_progress?.find((p) => p.project_id === project.id);
  const { indent, outdent } = useHierarchyActions(projectTasks);
  const { tasksById, tasksBySection } = useMemo(() => {
    const tasksById = new Map<string, TaskDto>();
    const tasksBySection = new Map<string | null, TaskDto[]>();
    for (const task of projectTasks) {
      tasksById.set(task.id, task);
      const sectionId = task.section_id ?? null;
      const sectionTasks = tasksBySection.get(sectionId);
      if (sectionTasks) sectionTasks.push(task);
      else tasksBySection.set(sectionId, [task]);
    }
    return { tasksById, tasksBySection };
  }, [projectTasks]);
  const unsectionedTasks = tasksBySection.get(null) ?? [];

  const handleReorder = async (ids: string[]): Promise<boolean> => {
    const task = tasksById.get(ids[0]);
    if (!task || reorderPending) return false;

    const sectionId = task.section_id ?? null;
    const parentId = task.parent_id ?? null;
    const movedIds = new Set(ids);
    const expectedOrder = (tasksBySection.get(sectionId) ?? [])
      .filter((row) => movedIds.has(row.id))
      .map((row) => row.id);
    setReorderPending(true);
    setReorderError(null);
    try {
      // The writer checks the visible order and applies it to the latest sibling slots.
      const result = await reorderTasks({
        ordered_ids: ids,
        expected_order: expectedOrder,
        project_id: project.id,
        section_id: sectionId,
        parent_id: parentId,
      });
      if (!result) {
        setReorderError("Could not reorder tasks. Try the move again.");
        query.reload();
      }
      return result !== null;
    } finally {
      setReorderPending(false);
    }
  };
  const handleCreateSection = async () => {
    const name = sectionName.trim();
    if (!name || sectionPending) return;
    setSectionPending(true);
    try {
      const result = await createSection({
        name,
        project_id: project.id,
        sort_order: (sections.at(-1)?.sort_order ?? -1) + 1,
      });
      if (result) {
        setSectionName("");
        setAddingSection(false);
      }
    } finally {
      setSectionPending(false);
    }
  };

  const handleDeleteSectionConfirmed = async () => {
    if (!deleteSectionTarget || sectionPending) return;
    setSectionPending(true);
    try {
      if (await deleteSection(deleteSectionTarget.id)) setDeleteSectionTarget(null);
    } finally {
      setSectionPending(false);
    }
  };

  const projectName = () => project.name;
  const projectColor = () => project.color;

  function sectionActions(section: SectionDto) {
    return (
      <SectionActions
        section={section}
        patchSection={patchSection}
        firstOrder={sections[0]!.sort_order}
        lastOrder={sections.at(-1)!.sort_order}
        first={section.id === sections[0]!.id}
        last={section.id === sections.at(-1)!.id}
      />
    );
  }

  const header = (
    <ProjectHeader
      project={project}
      taskCount={progress ? progress.total - progress.completed : projectTasks.length}
      completedCount={progress?.completed ?? 0}
      partial={!progress && Boolean(nextCursor)}
    />
  );

  // Board view
  if (isBoard) {
    return (
      <div>
        {header}
        <TaskInput
          origin={{ name: "project", projectId: project.id, layout: "board" }}
          projectDefault={project}
          ownerDate={asOfDate}
          autoFocusTrigger={autoFocusTrigger}
        />
        <TaskViewResults query={query}>
          <div className="mt-4">
            <Board
              project={project}
              tasks={projectTasks}
              partial={Boolean(nextCursor || error)}
              sections={showSections ? sections : []}
              showSections={showSections}
              sectionActions={sectionActions}
              onMoveTask={async (taskId, sectionId) => {
                const result = await moveTask(taskId, { section_id: sectionId, order: "keep" });
                return result !== null;
              }}
              onToggleTask={onToggleTask}
              onSelectTask={onSelectTask}
              selectedTaskId={selectedTaskId}
              tagMap={tagMap}
            />
          </div>
        </TaskViewResults>
        {showSections && (
          <AddSectionControl
            adding={addingSection}
            name={sectionName}
            pending={sectionPending}
            onStart={() => setAddingSection(true)}
            onNameChange={setSectionName}
            onSubmit={() => void handleCreateSection()}
            onCancel={() => {
              setAddingSection(false);
              setSectionName("");
            }}
          />
        )}
      </div>
    );
  }

  // List view with sections
  return (
    <div>
      {header}
      <TaskInput
        origin={{ name: "project", projectId: project.id, layout: "list" }}
        projectDefault={project}
        ownerDate={asOfDate}
        autoFocusTrigger={autoFocusTrigger}
      />
      <TaskViewResults query={query}>
        {reorderPending && (
          <p role="status" className="text-sm text-on-surface-muted">
            Reordering tasks…
          </p>
        )}
        {reorderError && (
          <p role="alert" className="text-sm text-error">
            {reorderError}
          </p>
        )}

        {/* Unsectioned tasks */}
        {!showSections || sections.length === 0 ? (
          <TaskList
            tasks={showSections ? unsectionedTasks : projectTasks}
            onToggle={onToggleTask}
            onSelect={onSelectTask}
            selectedTaskId={selectedTaskId}
            selectedTaskIds={selectedTaskIds}
            onMultiSelect={onMultiSelect}
            emptyMessage={nextCursor || error ? null : "No tasks in this project yet"}
            emptyDescription="Add a task above to get started."
            todayKey={today}
            tagMap={tagMap}
            projectName={() => projectName()}
            projectColor={() => projectColor()}
            onIndent={indent}
            onOutdent={outdent}
            onReorder={showSections ? handleReorder : undefined}
          />
        ) : (
          <div className="space-y-4">
            {/* Unsectioned tasks first */}
            {unsectionedTasks.length > 0 && (
              <SectionTaskList
                tasks={unsectionedTasks}
                onToggle={onToggleTask}
                onSelect={onSelectTask}
                selectedTaskId={selectedTaskId}
                selectedTaskIds={selectedTaskIds}
                onMultiSelect={onMultiSelect}
                todayKey={today}
                tagMap={tagMap}
                emptyMessage=""
                onIndent={indent}
                onOutdent={outdent}
                onReorder={handleReorder}
              />
            )}
            {sections.map((section) => (
              <SectionGroup
                key={section.id}
                section={section}
                tasks={tasksBySection.get(section.id) ?? []}
                partial={Boolean(nextCursor || error)}
                onToggle={onToggleTask}
                onSelect={onSelectTask}
                selectedTaskId={selectedTaskId}
                selectedTaskIds={selectedTaskIds}
                onMultiSelect={onMultiSelect}
                todayKey={today}
                tagMap={tagMap}
                onToggleCollapse={() => patchSection(section.id, { collapsed: !section.collapsed })}
                onRequestDelete={() => setDeleteSectionTarget(section)}
                actions={sectionActions(section)}
                onIndent={indent}
                onOutdent={outdent}
                onReorder={handleReorder}
              />
            ))}
            <AddSectionControl
              adding={addingSection}
              name={sectionName}
              pending={sectionPending}
              onStart={() => setAddingSection(true)}
              onNameChange={setSectionName}
              onSubmit={() => void handleCreateSection()}
              onCancel={() => {
                setAddingSection(false);
                setSectionName("");
              }}
            />
          </div>
        )}

        {showSections && sections.length === 0 && (
          <div className="mt-3">
            <AddSectionControl
              adding={addingSection}
              name={sectionName}
              pending={sectionPending}
              onStart={() => setAddingSection(true)}
              onNameChange={setSectionName}
              onSubmit={() => void handleCreateSection()}
              onCancel={() => {
                setAddingSection(false);
                setSectionName("");
              }}
            />
          </div>
        )}
      </TaskViewResults>

      <ConfirmDialog
        open={deleteSectionTarget !== null}
        title="Delete section?"
        message={
          deleteSectionTarget
            ? `Delete section "${deleteSectionTarget.name}"? Tasks in the section become unsectioned.`
            : ""
        }
        confirmLabel="Delete section"
        cancelLabel="Cancel"
        pending={sectionPending}
        onConfirm={() => void handleDeleteSectionConfirmed()}
        onCancel={() => setDeleteSectionTarget(null)}
      />
    </div>
  );
}

function ProjectHeader({
  project,
  taskCount,
  completedCount,
  partial,
}: {
  project: ProjectDto;
  taskCount: number;
  completedCount: number;
  partial?: boolean;
}) {
  return (
    <div className="mb-4 md:mb-6">
      <div className="flex items-center gap-3">
        {project.icon ? (
          <span aria-hidden="true">{project.icon}</span>
        ) : (
          <span
            aria-hidden="true"
            className="h-3 w-3 rounded-full flex-shrink-0"
            style={{ backgroundColor: project.color }}
          />
        )}
        <h1 id={VIEW_HEADING_ID} className="text-xl md:text-2xl font-bold text-on-surface">
          {project.name}
        </h1>
      </div>
      <p className="mt-1 text-sm text-on-surface-muted">
        {taskCount} {taskCount === 1 ? "task" : "tasks"}
        {partial && " loaded"}
        {completedCount > 0 && ` · ${completedCount} completed`}
      </p>
    </div>
  );
}

function SectionTaskList({
  tasks,
  onToggle,
  onSelect,
  selectedTaskId,
  selectedTaskIds,
  onMultiSelect,
  todayKey,
  tagMap,
  emptyMessage,
  onIndent,
  onOutdent,
  onReorder,
}: {
  tasks: TaskDto[];
  onToggle: (id: string) => Promise<boolean>;
  onSelect: (id: string) => void;
  selectedTaskId: string | null;
  selectedTaskIds?: Set<string>;
  onMultiSelect?: MultiSelectHandler;
  todayKey: string;
  tagMap: Map<string, TagDto>;
  emptyMessage: string;
  onIndent: (id: string) => Promise<boolean>;
  onOutdent: (id: string) => Promise<boolean>;
  onReorder: (ids: string[]) => Promise<boolean>;
}) {
  return (
    <TaskList
      tasks={tasks}
      onToggle={onToggle}
      onSelect={onSelect}
      selectedTaskId={selectedTaskId}
      selectedTaskIds={selectedTaskIds}
      onMultiSelect={onMultiSelect}
      emptyMessage={emptyMessage}
      todayKey={todayKey}
      tagMap={tagMap}
      onIndent={onIndent}
      onOutdent={onOutdent}
      onReorder={onReorder}
    />
  );
}

function SectionGroup({
  section,
  tasks,
  partial,
  onToggle,
  onSelect,
  selectedTaskId,
  selectedTaskIds,
  onMultiSelect,
  todayKey,
  tagMap,
  onToggleCollapse,
  onRequestDelete,
  actions,
  onIndent,
  onOutdent,
  onReorder,
}: {
  section: SectionDto;
  tasks: TaskDto[];
  partial: boolean;
  onToggle: (id: string) => Promise<boolean>;
  onSelect: (id: string) => void;
  selectedTaskId: string | null;
  selectedTaskIds?: Set<string>;
  onMultiSelect?: MultiSelectHandler;
  todayKey: string;
  tagMap: Map<string, TagDto>;
  onToggleCollapse: () => void;
  onRequestDelete: () => void;
  actions: ReactNode;
  onIndent: (id: string) => Promise<boolean>;
  onOutdent: (id: string) => Promise<boolean>;
  onReorder: (ids: string[]) => Promise<boolean>;
}) {
  return (
    <div>
      <div className="flex flex-wrap items-center gap-1 mb-1 px-1">
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-expanded={!section.collapsed}
          className="flex items-center gap-1 text-sm font-semibold text-on-surface-secondary hover:text-on-surface transition-colors"
        >
          {section.collapsed ? (
            <ChevronRight size={14} aria-hidden="true" />
          ) : (
            <ChevronDown size={14} aria-hidden="true" />
          )}
          {section.name}
        </button>
        <span className="ml-2 text-xs text-on-surface-muted">
          {tasks.length}
          {partial && " loaded"}
        </span>
        <div className="ml-auto">{actions}</div>
        <button
          type="button"
          onClick={onRequestDelete}
          aria-label={`Delete section ${section.name}`}
          className="px-1 text-xs text-on-surface-muted hover:text-error transition-colors"
        >
          Delete
        </button>
      </div>
      {!section.collapsed && (
        <TaskList
          tasks={tasks}
          onToggle={onToggle}
          onSelect={onSelect}
          selectedTaskId={selectedTaskId}
          selectedTaskIds={selectedTaskIds}
          onMultiSelect={onMultiSelect}
          emptyMessage={partial ? "No tasks loaded in this section" : "No tasks in this section"}
          todayKey={todayKey}
          tagMap={tagMap}
          onIndent={onIndent}
          onOutdent={onOutdent}
          onReorder={onReorder}
        />
      )}
    </div>
  );
}

function SectionActions({
  section,
  patchSection,
  firstOrder,
  lastOrder,
  first,
  last,
}: {
  section: SectionDto;
  patchSection: (id: string, patch: PatchSectionRequest) => Promise<MutationResponse | null>;
  firstOrder: number;
  lastOrder: number;
  first: boolean;
  last: boolean;
}) {
  const [name, setName] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  async function update(patch: { name: string } | { sort_order: number }) {
    if (pending) return;
    setPending(true);
    try {
      if (await patchSection(section.id, patch)) setName(null);
    } finally {
      setPending(false);
    }
  }
  const action =
    "rounded p-1.5 text-on-surface-muted hover:bg-surface-tertiary hover:text-on-surface disabled:opacity-40";
  if (name !== null)
    return (
      <form
        className="flex flex-wrap items-center gap-2 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) void update({ name: name.trim() });
        }}
      >
        <input
          autoFocus
          aria-label="Section name"
          className="w-32 rounded border border-border bg-surface px-2 py-1"
          value={name}
          disabled={pending}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setName(null);
          }}
        />
        <button disabled={pending || !name.trim()} className="text-accent-foreground">
          Save
        </button>
        <button type="button" disabled={pending} onClick={() => setName(null)}>
          Cancel
        </button>
      </form>
    );
  return (
    <div className="flex items-center">
      <button
        type="button"
        className={action}
        title="Rename section"
        aria-label={`Rename section ${section.name}`}
        onClick={() => setName(section.name)}
      >
        <Pencil size={14} />
      </button>
      <button
        type="button"
        className={action}
        disabled={pending || first}
        title="Move to top"
        aria-label={`Move ${section.name} to top`}
        onClick={() => void update({ sort_order: firstOrder - 1 })}
      >
        <ArrowUpToLine size={14} />
      </button>
      <button
        type="button"
        className={action}
        disabled={pending || last}
        title="Move to bottom"
        aria-label={`Move ${section.name} to bottom`}
        onClick={() => void update({ sort_order: lastOrder + 1 })}
      >
        <ArrowDownToLine size={14} />
      </button>
    </div>
  );
}

function AddSectionControl({
  adding,
  name,
  pending,
  onStart,
  onNameChange,
  onSubmit,
  onCancel,
}: {
  adding: boolean;
  name: string;
  pending: boolean;
  onStart: () => void;
  onNameChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  if (!adding) {
    return (
      <button
        type="button"
        onClick={onStart}
        className="flex items-center gap-1.5 text-sm text-on-surface-muted hover:text-on-surface transition-colors"
      >
        <Plus size={14} />
        Add section
      </button>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface-secondary p-2">
      <label htmlFor="new-section-name" className="sr-only">
        Section name
      </label>
      <input
        id="new-section-name"
        type="text"
        value={name}
        onChange={(e) => onNameChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onSubmit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
        placeholder="Section name"
        disabled={pending}
        autoFocus
        className="min-w-[12rem] flex-1 px-3 py-1.5 border border-border rounded-lg bg-surface text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-focus"
      />
      <button
        type="button"
        onClick={onSubmit}
        disabled={pending || !name.trim()}
        className="rounded-md bg-accent-action px-3 py-1.5 text-sm text-on-accent-action disabled:opacity-50"
      >
        Add
      </button>
      <button
        type="button"
        onClick={onCancel}
        disabled={pending}
        className="rounded-md border border-border px-3 py-1.5 text-sm text-on-surface-secondary"
      >
        Cancel
      </button>
    </div>
  );
}
