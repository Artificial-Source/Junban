/**
 * Project view: list or board layout with sections.
 * Preserves the legacy project header, section chrome, and task input.
 * Calendar style is absent until Phase 3.
 */
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { TaskInput } from "../components/TaskInput";
import { TaskList, TaskPagination } from "../components/TaskList";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { useViewTasks } from "../hooks/useViewTasks";
import { useTaskMutations } from "../hooks/useTaskMutations";
import { useCatalogMutations } from "../hooks/useCatalogMutations";
import { useHierarchyActions } from "../hooks/useHierarchyActions";
import { useWorkspace } from "../context/WorkspaceContext";
import { useToday } from "../hooks/useToday";
import { listTasks, TASK_PAGE_LIMIT } from "../api/client";
import type { ProjectDto, SectionDto, TagDto, TaskDto, TaskListParams } from "../api/client";
import { Board } from "./Board";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";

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
  const isBoard = props.forceBoard || props.project.view === "board";
  return <ProjectView key={`${props.project.id}:${isBoard}`} {...props} isBoard={isBoard} />;
}

// The exact-scope reorder endpoint accepts at most 500 sibling IDs.
const MAX_REORDER_SIBLINGS = 500;

async function readReorderSiblings(
  projectId: string,
  sectionId: string | null,
  parentId: string | null,
  signal: AbortSignal,
): Promise<TaskDto[]> {
  const params: TaskListParams = {
    view: "project",
    project_id: projectId,
    section_id: sectionId ?? "-",
    parent_id: parentId ?? "-",
    sort: "sort_order_asc",
    limit: TASK_PAGE_LIMIT,
  };
  const siblings: TaskDto[] = [];
  let cursor: string | undefined;
  let revision: number | undefined;
  for (let offset = 0; offset < MAX_REORDER_SIBLINGS; offset += TASK_PAGE_LIMIT) {
    const page = await listTasks({ ...params, cursor }, signal);
    if (revision !== undefined && revision !== page.revision) {
      throw new Error("Tasks changed while loading the order. Try the move again.");
    }
    revision = page.revision;
    for (const task of page.tasks) siblings.push(task);
    cursor = page.next_cursor ?? undefined;
    if (!cursor) return siblings;
  }
  throw new Error("This group has more than 500 siblings and cannot be reordered.");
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
  const { catalog } = useWorkspace();
  const { parseQuickEntry, createFromQuickEntry, moveTask, reorderTasks } = useTaskMutations();
  const { createSection, patchSection, deleteSection } = useCatalogMutations();
  const [addingSection, setAddingSection] = useState(false);
  const [sectionName, setSectionName] = useState("");
  const [sectionPending, setSectionPending] = useState(false);
  const [deleteSectionTarget, setDeleteSectionTarget] = useState<SectionDto | null>(null);
  const [reorderPending, setReorderPending] = useState(false);
  const [reorderError, setReorderError] = useState<string | null>(null);
  const reorderRequest = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => reorderRequest.current?.abort(), []);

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
  const { tasks: projectTasks, loading, error, reload, nextCursor } = query;
  const completedQuery = useViewTasks({
    view: "project",
    project_id: project.id,
    status: "completed",
    limit: TASK_PAGE_LIMIT,
  });
  const completedCount = completedQuery.tasks.length;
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
    if (!task || reorderRequest.current) return false;

    const sectionId = task.section_id ?? null;
    const parentId = task.parent_id ?? null;
    const movedIds = new Set(ids);
    const visibleOrder = (tasksBySection.get(sectionId) ?? [])
      .filter((row) => movedIds.has(row.id))
      .map((row) => row.id);
    const request = new AbortController();
    reorderRequest.current = request;
    setReorderPending(true);
    setReorderError(null);
    try {
      const siblings = await readReorderSiblings(project.id, sectionId, parentId, request.signal);
      if (request.signal.aborted) return false;
      // Apply the visible reorder to its existing slots only; hidden or unloaded
      // siblings keep their slots in the exact permutation required by the API.
      let matched = 0;
      const orderedIds = siblings.map((sibling) => {
        if (!movedIds.has(sibling.id)) return sibling.id;
        if (sibling.status !== "pending" || sibling.id !== visibleOrder[matched]) {
          throw new Error("The visible task order changed. Try the move again.");
        }
        return ids[matched++];
      });
      if (matched !== ids.length) {
        throw new Error("The visible task order changed. Try the move again.");
      }
      const result = await reorderTasks({
        ordered_ids: orderedIds,
        project_id: project.id,
        section_id: sectionId,
        parent_id: parentId,
      });
      if (!result && !request.signal.aborted) reload();
      return result !== null;
    } catch (error) {
      if (request.signal.aborted) return false;
      setReorderError(error instanceof Error ? error.message : "The tasks could not be reordered.");
      return false;
    } finally {
      reorderRequest.current = null;
      if (!request.signal.aborted) setReorderPending(false);
    }
  };

  const handleParseAndCreate = async (input: string): Promise<boolean> => {
    const parsed = await parseQuickEntry(input);
    const result = await createFromQuickEntry(parsed, { project_id: project.id });
    if (!result) {
      throw new Error("The task could not be created.");
    }
    return true;
  };

  const handleCreateSection = async () => {
    const name = sectionName.trim();
    if (!name || sectionPending) return;
    setSectionPending(true);
    try {
      const result = await createSection({ name, project_id: project.id });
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
      await deleteSection(deleteSectionTarget.id);
      setDeleteSectionTarget(null);
    } finally {
      setSectionPending(false);
    }
  };

  const projectName = () => project.name;
  const projectColor = () => project.color;

  if (loading) {
    return (
      <div>
        <ProjectHeader project={project} taskCount={0} completedCount={0} />
        <p className="mt-4 text-sm text-on-surface-muted" role="status">
          Loading…
        </p>
      </div>
    );
  }

  if (error && !nextCursor) {
    return (
      <div role="alert" className="rounded-lg border border-error/30 bg-error/5 p-4">
        <p className="text-sm font-medium text-error">Could not load project: {error}</p>
        <button
          onClick={reload}
          className="mt-2 rounded-md bg-accent-action px-3 py-1.5 text-sm text-on-accent-action"
        >
          Retry
        </button>
      </div>
    );
  }

  // Board view
  if (isBoard) {
    return (
      <div>
        <ProjectHeader
          project={project}
          taskCount={projectTasks.length}
          completedCount={completedCount}
          partial={Boolean(nextCursor)}
          moreCompleted={Boolean(completedQuery.nextCursor)}
        />
        <TaskInput
          onParseAndCreate={handleParseAndCreate}
          placeholder={`Add a task to ${project.name}...`}
          autoFocusTrigger={autoFocusTrigger}
        />
        <div className="mt-4">
          <Board
            project={project}
            tasks={projectTasks}
            sections={sections}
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
        <TaskPagination query={query} />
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
    );
  }

  // List view with sections
  return (
    <div>
      <ProjectHeader
        project={project}
        taskCount={projectTasks.length}
        completedCount={completedCount}
        partial={Boolean(nextCursor)}
        moreCompleted={Boolean(completedQuery.nextCursor)}
      />
      <TaskInput
        onParseAndCreate={handleParseAndCreate}
        placeholder={`Add a task to ${project.name}...`}
        autoFocusTrigger={autoFocusTrigger}
      />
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
      {sections.length === 0 ? (
        <TaskList
          tasks={unsectionedTasks}
          onToggle={onToggleTask}
          onSelect={onSelectTask}
          selectedTaskId={selectedTaskId}
          selectedTaskIds={selectedTaskIds}
          onMultiSelect={onMultiSelect}
          emptyMessage="No tasks in this project yet"
          emptyDescription="Add a task above to get started."
          todayKey={today}
          tagMap={tagMap}
          projectName={() => projectName()}
          projectColor={() => projectColor()}
          onIndent={indent}
          onOutdent={outdent}
          onReorder={handleReorder}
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
              partial={Boolean(nextCursor)}
              onToggle={onToggleTask}
              onSelect={onSelectTask}
              selectedTaskId={selectedTaskId}
              selectedTaskIds={selectedTaskIds}
              onMultiSelect={onMultiSelect}
              todayKey={today}
              tagMap={tagMap}
              onToggleCollapse={() => patchSection(section.id, { collapsed: !section.collapsed })}
              onRequestDelete={() => setDeleteSectionTarget(section)}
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

      {sections.length === 0 && (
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
      <TaskPagination query={query} />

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
  moreCompleted,
}: {
  project: ProjectDto;
  taskCount: number;
  completedCount: number;
  partial?: boolean;
  moreCompleted?: boolean;
}) {
  return (
    <div className="mb-4 md:mb-6">
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="h-3 w-3 rounded-full flex-shrink-0"
          style={{ backgroundColor: project.color }}
        />
        <h1 className="text-xl md:text-2xl font-bold text-on-surface">{project.name}</h1>
      </div>
      <p className="mt-1 text-sm text-on-surface-muted">
        {taskCount} {taskCount === 1 ? "task" : "tasks"}
        {partial && " loaded"}
        {completedCount > 0 && ` · ${completedCount}${moreCompleted ? "+" : ""} completed`}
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
  onIndent: (id: string) => Promise<boolean>;
  onOutdent: (id: string) => Promise<boolean>;
  onReorder: (ids: string[]) => Promise<boolean>;
}) {
  return (
    <div>
      <div className="flex items-center mb-1 px-1">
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
        <button
          type="button"
          onClick={onRequestDelete}
          aria-label={`Delete section ${section.name}`}
          className="ml-auto text-xs text-on-surface-muted hover:text-error transition-colors"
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
