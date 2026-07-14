import { useState, useRef, useEffect } from "react";
import { ChevronDown, ChevronRight, Plus, Trash2, Check, X } from "lucide-react";
import { TaskList } from "../../components/TaskList.js";
import type { Task, Section } from "../../../core/types.js";
import type { TaskMutationOutcome } from "../../task-mutations.js";

/** Inline section name editor (used for renaming). */
function SectionNameEditor({
  initialName,
  onSave,
  onCancel,
}: {
  initialName: string;
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initialName);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const handleSubmit = () => {
    const trimmed = value.trim();
    if (trimmed && trimmed !== initialName) {
      onSave(trimmed);
    } else {
      onCancel();
    }
  };

  return (
    <div className="flex items-center gap-1">
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") handleSubmit();
          if (e.key === "Escape") onCancel();
        }}
        onBlur={handleSubmit}
        className="text-sm font-semibold text-on-surface bg-transparent border-b-2 border-accent-action outline-none px-0 py-0.5 w-40"
        maxLength={200}
      />
    </div>
  );
}

/** Section header with collapse toggle, editable name, and delete. */
export function ProjectSectionHeader({
  section,
  taskCount,
  onUpdate,
  onDelete,
}: {
  section: Section;
  taskCount: number;
  onUpdate: (id: string, data: { name?: string; isCollapsed?: boolean }) => void;
  onDelete: (id: string) => void;
}) {
  const [isEditing, setIsEditing] = useState(false);

  return (
    <div className="group flex items-center gap-2 py-2 px-1 mt-4 first:mt-0 border-b border-border/50">
      {/* Collapse/expand toggle */}
      <button
        onClick={() => onUpdate(section.id, { isCollapsed: !section.isCollapsed })}
        aria-label={section.isCollapsed ? "Expand section" : "Collapse section"}
        className="text-on-surface-muted hover:text-on-surface transition-colors flex-shrink-0"
      >
        {section.isCollapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
      </button>

      {/* Section name (click to edit) */}
      {isEditing ? (
        <SectionNameEditor
          initialName={section.name}
          onSave={(name) => {
            onUpdate(section.id, { name });
            setIsEditing(false);
          }}
          onCancel={() => setIsEditing(false)}
        />
      ) : (
        <button
          onClick={() => setIsEditing(true)}
          className="text-sm font-semibold text-on-surface hover:text-accent-foreground-hover transition-colors text-left"
        >
          {section.name}
        </button>
      )}

      {/* Task count */}
      <span className="text-xs text-on-surface-muted">{taskCount}</span>

      {/* Delete button (visible on hover) */}
      <button
        onClick={() => onDelete(section.id)}
        aria-label={`Delete section ${section.name}`}
        className="ml-auto text-on-surface-muted hover:text-error opacity-0 group-hover:opacity-100 transition-all duration-150 p-1 rounded hover:bg-error/10"
      >
        <Trash2 size={14} />
      </button>
    </div>
  );
}

/** "Add section" button at the bottom of the project. */
export function AddSectionButton({ onCreate }: { onCreate: (name: string) => void }) {
  const [isAdding, setIsAdding] = useState(false);
  const [name, setName] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isAdding) {
      inputRef.current?.focus();
    }
  }, [isAdding]);

  const handleSubmit = () => {
    const trimmed = name.trim();
    if (trimmed) {
      onCreate(trimmed);
      setName("");
      setIsAdding(false);
    }
  };

  const handleCancel = () => {
    setName("");
    setIsAdding(false);
  };

  if (!isAdding) {
    return (
      <button
        onClick={() => setIsAdding(true)}
        className="flex items-center gap-1.5 text-sm text-on-surface-muted hover:text-accent-foreground-hover transition-colors mt-4 py-2 px-1"
      >
        <Plus size={16} />
        Add section
      </button>
    );
  }

  return (
    <div className="flex items-center gap-2 mt-4 py-2 px-1">
      <input
        ref={inputRef}
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") handleSubmit();
          if (e.key === "Escape") handleCancel();
        }}
        placeholder="Section name..."
        className="text-sm bg-transparent border-b-2 border-accent-action outline-none px-0 py-0.5 text-on-surface placeholder-on-surface-muted/50 w-48"
        maxLength={200}
      />
      <button
        onClick={handleSubmit}
        aria-label="Confirm add section"
        className="p-1 rounded text-accent-foreground hover:bg-accent-action/10 transition-colors"
      >
        <Check size={16} />
      </button>
      <button
        onClick={handleCancel}
        aria-label="Cancel add section"
        className="p-1 rounded text-on-surface-muted hover:bg-surface-tertiary transition-colors"
      >
        <X size={16} />
      </button>
    </div>
  );
}

interface SectionedTaskListProps {
  projectTasks: Task[];
  sortedSections: Section[];
  onToggleTask: (id: string) => Promise<TaskMutationOutcome<Task>>;
  onSelectTask: (id: string) => void;
  selectedTaskId: string | null;
  selectedTaskIds?: Set<string>;
  onMultiSelect?: (
    id: string,
    event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  ) => void;
  onReorder?: (orderedIds: string[]) => Promise<TaskMutationOutcome<void>>;
  onAddSubtask?: (parentId: string, title: string) => Promise<TaskMutationOutcome<Task>>;
  onUpdateDueDate?: (taskId: string, dueDate: string | null) => Promise<TaskMutationOutcome<Task>>;
  onUpdateSection?: (id: string, data: { name?: string; isCollapsed?: boolean }) => void;
  onDeleteSection?: (id: string) => void;
}

/** Renders task lists grouped by project sections. */
export function SectionedTaskList({
  projectTasks,
  sortedSections,
  onToggleTask,
  onSelectTask,
  selectedTaskId,
  selectedTaskIds,
  onMultiSelect,
  onReorder,
  onAddSubtask,
  onUpdateDueDate,
  onUpdateSection,
  onDeleteSection,
}: SectionedTaskListProps) {
  const noSectionTasks = projectTasks.filter((t) => t.sectionId === null);
  const tasksBySection = new Map<string, Task[]>();
  for (const section of sortedSections) {
    tasksBySection.set(
      section.id,
      projectTasks.filter((t) => t.sectionId === section.id),
    );
  }

  return (
    <div>
      {/* "No section" group */}
      {noSectionTasks.length > 0 && (
        <div>
          <div className="flex items-center gap-2 py-2 px-1 border-b border-border/50">
            <span className="text-sm font-semibold text-on-surface-muted">No section</span>
            <span className="text-xs text-on-surface-muted">{noSectionTasks.length}</span>
          </div>
          <TaskList
            tasks={noSectionTasks}
            onToggle={onToggleTask}
            onSelect={onSelectTask}
            selectedTaskId={selectedTaskId}
            emptyMessage=""
            selectedTaskIds={selectedTaskIds}
            onMultiSelect={onMultiSelect}
            onReorder={onReorder}
            onAddSubtask={onAddSubtask}
            onUpdateDueDate={onUpdateDueDate}
          />
        </div>
      )}

      {/* Section groups */}
      {sortedSections.map((section) => {
        const sectionTasks = tasksBySection.get(section.id) ?? [];
        return (
          <div key={section.id}>
            {onUpdateSection && onDeleteSection && (
              <ProjectSectionHeader
                section={section}
                taskCount={sectionTasks.length}
                onUpdate={onUpdateSection}
                onDelete={onDeleteSection}
              />
            )}
            {!section.isCollapsed && (
              <TaskList
                tasks={sectionTasks}
                onToggle={onToggleTask}
                onSelect={onSelectTask}
                selectedTaskId={selectedTaskId}
                emptyMessage="No tasks in this section."
                selectedTaskIds={selectedTaskIds}
                onMultiSelect={onMultiSelect}
                onReorder={onReorder}
                onAddSubtask={onAddSubtask}
                onUpdateDueDate={onUpdateDueDate}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
