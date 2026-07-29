/**
 * Project view: list or board layout with sections.
 * Preserves the legacy project header, section chrome, and task input.
 * Calendar style is absent until Phase 3.
 */
import { useMemo } from "react";
import { TaskInput } from "../components/TaskInput";
import { TaskList } from "../components/TaskList";
import { useViewTasks } from "../hooks/useViewTasks";
import { useTaskMutations } from "../hooks/useTaskMutations";
import { useCatalogMutations } from "../hooks/useCatalogMutations";
import { useWorkspace } from "../context/WorkspaceContext";
import { useToday } from "../hooks/useToday";
import type { ProjectDto, SectionDto, TagDto } from "../api/client";
import { Board } from "./Board";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";

type MultiSelectHandler = (
  id: string,
  event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  orderedIds: string[],
) => void;

interface ProjectProps {
  project: ProjectDto;
  onSelectTask: (id: string) => void;
  selectedTaskId: string | null;
  selectedTaskIds?: Set<string>;
  onMultiSelect?: MultiSelectHandler;
  autoFocusTrigger?: number;
  onToggleTask: (id: string) => Promise<boolean>;
}

export function Project({
  project,
  onSelectTask,
  selectedTaskId,
  selectedTaskIds,
  onMultiSelect,
  autoFocusTrigger,
  onToggleTask,
}: ProjectProps) {
  const today = useToday();
  const { catalog } = useWorkspace();
  const { parseQuickEntry, createFromQuickEntry, moveTask, reorderTasks } = useTaskMutations();
  const { createSection, patchSection, deleteSection } = useCatalogMutations();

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

  const { tasks, loading, error, reload } = useViewTasks({
    view: "project",
    project_id: project.id,
    limit: 100,
  });

  const projectTasks = useMemo(() => tasks.filter((t) => t.status === "pending"), [tasks]);

  const completedCount = useMemo(
    () => tasks.filter((t) => t.status === "completed").length,
    [tasks],
  );

  const totalForProgress = projectTasks.length + completedCount;
  const isBoard = project.view === "board";

  const handleParseAndCreate = async (input: string): Promise<boolean> => {
    try {
      const parsed = await parseQuickEntry(input);
      const result = await createFromQuickEntry(parsed, { project_id: project.id });
      return result !== null;
    } catch {
      return false;
    }
  };

  const handleCreateSection = async () => {
    const name = prompt("Section name:");
    if (!name?.trim()) return;
    await createSection({ name: name.trim(), project_id: project.id });
  };

  const projectName = () => project.name;
  const projectColor = () => project.color;

  if (loading) {
    return (
      <div>
        <ProjectHeader project={project} taskCount={0} completedCount={0} totalForProgress={0} />
        <p className="mt-4 text-sm text-on-surface-muted" role="status">
          Loading…
        </p>
      </div>
    );
  }

  if (error) {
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
  if (isBoard && sections.length > 0) {
    return (
      <div>
        <ProjectHeader
          project={project}
          taskCount={projectTasks.length}
          completedCount={completedCount}
          totalForProgress={totalForProgress}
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
        <AddSectionButton onCreate={handleCreateSection} />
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
        totalForProgress={totalForProgress}
      />
      <TaskInput
        onParseAndCreate={handleParseAndCreate}
        placeholder={`Add a task to ${project.name}...`}
        autoFocusTrigger={autoFocusTrigger}
      />

      {/* Unsectioned tasks */}
      {sections.length === 0 ? (
        <TaskList
          tasks={projectTasks}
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
          onReorder={async (ids) => {
            const result = await reorderTasks({ ordered_ids: ids, project_id: project.id });
            return result !== null;
          }}
        />
      ) : (
        <div className="space-y-4">
          {/* Unsectioned tasks first */}
          {projectTasks.some((t) => !t.section_id) && (
            <TaskList
              tasks={projectTasks.filter((t) => !t.section_id)}
              onToggle={onToggleTask}
              onSelect={onSelectTask}
              selectedTaskId={selectedTaskId}
              selectedTaskIds={selectedTaskIds}
              onMultiSelect={onMultiSelect}
              emptyMessage=""
              todayKey={today}
              tagMap={tagMap}
              onReorder={async (ids) => {
                const result = await reorderTasks({ ordered_ids: ids, project_id: project.id });
                return result !== null;
              }}
            />
          )}
          {sections.map((section) => (
            <SectionGroup
              key={section.id}
              section={section}
              tasks={projectTasks.filter((t) => t.section_id === section.id)}
              onToggle={onToggleTask}
              onSelect={onSelectTask}
              selectedTaskId={selectedTaskId}
              selectedTaskIds={selectedTaskIds}
              onMultiSelect={onMultiSelect}
              todayKey={today}
              tagMap={tagMap}
              onToggleCollapse={() => patchSection(section.id, { collapsed: !section.collapsed })}
              onDeleteSection={() => void deleteSection(section.id)}
              onReorder={async (ids) => {
                const result = await reorderTasks({
                  ordered_ids: ids,
                  project_id: project.id,
                  section_id: section.id,
                });
                return result !== null;
              }}
            />
          ))}
          <AddSectionButton onCreate={handleCreateSection} />
        </div>
      )}
    </div>
  );
}

function ProjectHeader({
  project,
  taskCount,
  completedCount,
}: {
  project: ProjectDto;
  taskCount: number;
  completedCount: number;
  totalForProgress: number;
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
        {completedCount > 0 && ` · ${completedCount} completed`}
      </p>
    </div>
  );
}

function SectionGroup({
  section,
  tasks,
  onToggle,
  onSelect,
  selectedTaskId,
  selectedTaskIds,
  onMultiSelect,
  todayKey,
  tagMap,
  onToggleCollapse,
  onDeleteSection,
  onReorder,
}: {
  section: SectionDto;
  tasks: import("../api/client").TaskDto[];
  onToggle: (id: string) => Promise<boolean>;
  onSelect: (id: string) => void;
  selectedTaskId: string | null;
  selectedTaskIds?: Set<string>;
  onMultiSelect?: MultiSelectHandler;
  todayKey: string;
  tagMap: Map<string, TagDto>;
  onToggleCollapse: () => void;
  onDeleteSection: () => void;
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
        <span className="ml-2 text-xs text-on-surface-muted">{tasks.length}</span>
        <button
          type="button"
          onClick={onDeleteSection}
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
          emptyMessage="No tasks in this section"
          todayKey={todayKey}
          tagMap={tagMap}
          onReorder={onReorder}
        />
      )}
    </div>
  );
}

function AddSectionButton({ onCreate }: { onCreate: () => void }) {
  return (
    <button
      type="button"
      onClick={onCreate}
      className="flex items-center gap-1.5 text-sm text-on-surface-muted hover:text-on-surface transition-colors"
    >
      <Plus size={14} />
      Add section
    </button>
  );
}
