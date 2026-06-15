import { CompletionRing } from "../../components/CompletionRing.js";
import { ProjectIcon } from "../../components/ProjectIcon.js";
import type { Project as ProjectType } from "../../../core/types.js";

interface ProjectHeaderProps {
  project: ProjectType;
  taskCount: number;
  completedCount: number;
  totalForProgress: number;
}

export function ProjectHeader({
  project,
  taskCount,
  completedCount,
  totalForProgress,
}: ProjectHeaderProps) {
  return (
    <div className="flex items-center gap-3 mb-4 md:mb-6">
      <ProjectIcon
        icon={project.icon}
        color={project.color}
        size={24}
        iconClassName="h-6 w-6"
        textClassName="text-2xl leading-none"
        fallbackClassName="h-4 w-4 rounded-full"
      />
      <h1 className="text-xl md:text-2xl font-bold text-on-surface">{project.name}</h1>
      <span className="text-sm text-on-surface-muted">
        {taskCount} {taskCount === 1 ? "task" : "tasks"}
      </span>
      {totalForProgress > 0 && (
        <CompletionRing completed={completedCount} total={totalForProgress} />
      )}
    </div>
  );
}
